import {failedActivityRefundReservesSql} from './refund-attempt-sql.js'
import { unpostedCaptureSql } from './verified-capture-sql.js'
import { createHash } from 'node:crypto'
import type { AuditActor, JsonObject } from './command-executor.js'
import type { PublicCustomerExperienceContext, StaffCustomerExperienceContext } from './customer-experience-service.js'
import { CustomerExperienceRequestError } from './customer-experience-repository.js'
import type { OnlinePaymentAction, OnlinePaymentService } from './online-payment-service.js'
import { OnlinePaymentUnavailableError, OnlinePaymentUnknownError } from './online-payment-service.js'
import { WechatPaymentIdentityRequiredError } from './payment-provider-action-repository.js'
import { PostarPaymentRejectedError } from '../postar-adapter.js'
import type { PaymentCommandService } from './payment-command-service.js'
import type { ScopedPostgresTransactionRunner, ScopedTransaction } from './transaction-runner.js'
import { PaymentRepository } from './payment-repository.js'
import { RESERVING_REFUND_STATUSES } from './refund-repository.js'

export type ActivityPaymentResolutionState =
  | 'not_required' | 'action_required' | 'pending' | 'unknown'
  | 'confirmed' | 'failed' | 'expired'
  | 'refund_requested' | 'refunding' | 'refunded'

export type ActivityPaymentAllowedAction =
  | 'start_payment' | 'query_payment' | 'cancel_registration'

export type ActivityRefundRequestBlockReason =
  | 'legacy_registration' | 'payment_not_refundable' | 'registration_not_active'
  | 'contact_store' | 'rights_used' | 'active_addons' | 'refund_in_progress' | 'compensation_review_required'

export interface PublicActivityPaymentState {
  registrationPublicId: string
  registrationStatus: string
  paymentPublicId: string | null
  resolutionState: ActivityPaymentResolutionState
  paymentStatus: string
  amountDueMinor: number
  paidAmountMinor: number
  currency: string
  expiresAt: string | null
  allowedActions: ActivityPaymentAllowedAction[]
  refundStatus: string | null
  refundPublicId: string | null
  refundRejectionReason: string | null
  canRequestFullRefund: boolean
  refundRequestBlockReason: ActivityRefundRequestBlockReason | null
  serviceRefundDisposition: 'retain_fulfillment' | 'stop_unstarted' | null
}

export interface PublicActivityProviderAction {
  paymentPublicId: string
  status: 'pending' | 'unknown' | 'failed'
  presentation: 'jsapi'
  expiresAt: string
  payload: Readonly<Record<string, string>> | null
}

interface ActivityPaymentRow extends Record<string, unknown> {
  registration_id: string
  registration_public_id: string
  registration_status: string
  registration_cycle: number
  payment_status: string
  amount_due_minor: string | number
  paid_amount_minor: string | number
  currency: string
  seat_hold_expires_at: string | null
  activity_starts_at: string
  payment_id: string | null
  payment_public_id: string | null
  payment_method: string | null
  capture_awaiting_posting?: boolean
  authoritative_payment_status: string | null
  provider_action_state: 'creating' | 'ready' | 'unknown' | 'failed' | 'consumed' | null
  refund_status: string | null
  refund_public_id: string | null
  refund_decision_reason: string | null
  cash_ticket_pending?: boolean
  staff_handles_order: boolean
  service_version: number
  service_refund_disposition: 'retain_fulfillment' | 'stop_unstarted' | null
  refund_rights_used: boolean
  refund_active_addons: boolean
  refund_amount_reserved: boolean
  refund_compensation_reserved: boolean
}

type ActivityOnlinePayments = Pick<OnlinePaymentService, 'create' | 'query' | 'close'>
type ActivityPaymentCommands = Pick<
  PaymentCommandService,
  'recordProviderQueryResult' | 'requestActivityRefund'
>

export class ActivityPaymentService {
  constructor(
    private readonly transactions: Pick<ScopedPostgresTransactionRunner, 'run'>,
    private readonly commands: ActivityPaymentCommands,
    private readonly onlinePayments: ActivityOnlinePayments,
  ) {}

  get(context: PublicCustomerExperienceContext, registrationPublicId: string) {
    return this.transactions.run(context.scope, async (transaction) => (
      view(await ownedActivityPayment(transaction, context.customerId, registrationPublicId))
    ), { readOnly: true })
  }

  async createAction(
    context: PublicCustomerExperienceContext,
    input: Readonly<{ registrationPublicId: string; clientIp: string; idempotencyKey: string }>,
  ): Promise<{ payment: PublicActivityPaymentState; providerAction: PublicActivityProviderAction | null }> {
    const current = await this.transactions.run(context.scope, async (transaction) => (
      ownedActivityPayment(transaction, context.customerId, input.registrationPublicId)
    ), { readOnly: true })
    const before = view(current)
    if (!before.allowedActions.includes('start_payment')) {
      return { payment: before, providerAction: null }
    }
    await this.transactions.run(context.scope, (transaction) => (
      new PaymentRepository(transaction).assertNoUnrefundedHistoricalActivityPayment(
        current.registration_id,
        current.registration_cycle,
      )
    ))
    if (current.payment_id === null) throw invalidActivityPayment('报名缺少权威支付对象')
    if (current.payment_method !== 'jsapi') {
      throw new CustomerExperienceRequestError(
        '这笔历史报名付款方式不能在小程序继续支付，请联系收银协助处理。报名和名额仍会保留。',
        'ACTIVITY_PAYMENT_METHOD_UNSUPPORTED',
        409,
      )
    }
    try {
      const action = await this.onlinePayments.create({
        scope: context.scope,
        paymentId: current.payment_id,
        principal: { type: 'guest', tableSessionId: null, customerId: context.customerId },
        clientIp: input.clientIp,
        operatorId: 'MBOXACTIVITY',
        idempotencyKey: input.idempotencyKey,
      })
      return { payment: await this.get(context, input.registrationPublicId), providerAction: publicProviderAction(action) }
    } catch (error) {
      if (error instanceof WechatPaymentIdentityRequiredError) {
        throw new CustomerExperienceRequestError(error.message, 'WECHAT_IDENTITY_REQUIRED', 409)
      }
      if (error instanceof PostarPaymentRejectedError) throw publicActivityPaymentRejection(error)
      if (error instanceof OnlinePaymentUnavailableError) {
        throw new CustomerExperienceRequestError(
          '活动付款服务配置异常，本次没有发起扣款。请联系门店处理。',
          'ACTIVITY_PAYMENT_CONFIGURATION_UNAVAILABLE',
          503,
        )
      }
      if (error instanceof OnlinePaymentUnknownError) {
        throw new CustomerExperienceRequestError(
          '付款结果确认中，请先查询付款状态，不要重复报名或重复付款。',
          'ACTIVITY_PAYMENT_RESULT_UNKNOWN',
          409,
        )
      }
      throw error
    }
  }

  async query(
    context: PublicCustomerExperienceContext,
    input: Readonly<{ registrationPublicId: string; idempotencyKey: string }>,
  ): Promise<PublicActivityPaymentState> {
    const current = await this.transactions.run(context.scope, async (transaction) => (
      ownedActivityPayment(transaction, context.customerId, input.registrationPublicId)
    ), { readOnly: true })
    const before = view(current)
    if (!before.allowedActions.includes('query_payment')) return before
    if (current.payment_id === null) throw invalidActivityPayment('报名缺少权威支付对象')
    let queried: Awaited<ReturnType<ActivityOnlinePayments['query']>>
    try {
      queried = await this.onlinePayments.query({
        scope: context.scope,
        paymentId: current.payment_id,
        queryBindingId: input.idempotencyKey,
        principal: { type: 'guest', tableSessionId: null, customerId: context.customerId },
      })
    } catch (error) {
      if (error instanceof OnlinePaymentUnknownError || error instanceof OnlinePaymentUnavailableError) return before
      throw error
    }
    return this.applyObservedPayment(context, input.registrationPublicId, queried, input.idempotencyKey)
  }

  /**
   * Before a customer abandons a paid-registration hold, authoritatively query
   * and, when still unpaid, close the single provider order.  A late success
   * therefore becomes a payment/refund workflow instead of being mistaken for
   * a safely cancellable registration.
   */
  async prepareCancellation(
    context: PublicCustomerExperienceContext,
    input: Readonly<{ registrationPublicId: string; idempotencyKey: string }>,
  ): Promise<PublicActivityPaymentState> {
    const current = await this.transactions.run(context.scope, async (transaction) => (
      ownedActivityPayment(transaction, context.customerId, input.registrationPublicId)
    ), { readOnly: true })
    if (current.payment_id === null || current.provider_action_state === null) return view(current)
    const before = view(current)
    if (!['action_required', 'pending', 'unknown'].includes(before.resolutionState)) return before
    let closed: Awaited<ReturnType<ActivityOnlinePayments['close']>>
    try {
      closed = await this.onlinePayments.close({
        scope: context.scope,
        paymentId: current.payment_id,
        closeBindingId: closeBinding(input.idempotencyKey),
        principal: { type: 'guest', tableSessionId: null, customerId: context.customerId },
      })
    } catch (error) {
      if (error instanceof OnlinePaymentUnknownError || error instanceof OnlinePaymentUnavailableError) {
        throw new CustomerExperienceRequestError(
          '支付结果暂时无法确认，请先查询付款状态后再取消报名',
          'ACTIVITY_PAYMENT_RESULT_UNKNOWN',
          409,
        )
      }
      if (error instanceof PostarPaymentRejectedError) {
        // A rejected close can mean the remote rail completed between the
        // query and close calls. Query once more and apply only that bound
        // result; never surface a provider exception as a 500 or assume it
        // means the customer did not pay.
        try {
          const queried = await this.onlinePayments.query({
            scope: context.scope,
            paymentId: current.payment_id,
            queryBindingId: closeBinding(input.idempotencyKey),
            principal: { type: 'guest', tableSessionId: null, customerId: context.customerId },
          })
          return this.applyObservedPayment(
            context,
            input.registrationPublicId,
            queried,
            closeBinding(input.idempotencyKey),
          )
        } catch (retryError) {
          if (!(retryError instanceof OnlinePaymentUnknownError)
            && !(retryError instanceof OnlinePaymentUnavailableError)
            && !(retryError instanceof PostarPaymentRejectedError)) throw retryError
          throw new CustomerExperienceRequestError(
            '支付结果暂时无法确认，请先查询付款状态后再取消报名',
            'ACTIVITY_PAYMENT_RESULT_UNKNOWN',
            409,
          )
        }
      }
      throw error
    }
    return this.applyObservedPayment(context, input.registrationPublicId, closed, closeBinding(input.idempotencyKey))
  }

  private async applyObservedPayment(
    context: PublicCustomerExperienceContext,
    registrationPublicId: string,
    queried: Awaited<ReturnType<ActivityOnlinePayments['query']>>,
    idempotencyKey: string,
  ): Promise<PublicActivityPaymentState> {
    const observed = queried.observation
    if (queried.verifiedObservationId === null) {
      return this.transactions.run(context.scope, async (transaction) => view(
        await ownedActivityPayment(transaction, context.customerId, registrationPublicId),
      ), { readOnly: true })
    }
    const actor: AuditActor = { type: 'integration', ref: 'postar-active-query' }
    const providerSnapshot: JsonObject = {
      providerStatus: observed.status,
      providerReportedAmountMinor: observed.providerReportedAmount ?? observed.amount,
      occurredAt: observed.occurredAt,
      receivedAt: new Date().toISOString(),
      ...(observed.settlementChannel === undefined ? {} : { channel: observed.settlementChannel }),
    }
    await this.commands.recordProviderQueryResult({
      scope: context.scope,
      actor,
      businessDate: context.businessDate,
      idempotencyKey,
      requestFingerprint: fingerprint({
        registrationPublicId,
        paymentPublicId: queried.context.publicId,
        status: observed.status,
        providerTransactionId: observed.providerTransactionId,
        amount: observed.amount,
        currency: observed.currency,
      }),
      verifiedObservationId: queried.verifiedObservationId,
      paymentPublicId: queried.context.publicId,
      provider: 'postar',
      providerTransactionId: observed.providerTransactionId,
      reportedAmountMinor: observed.amount,
      reportedCurrency: observed.currency,
      settlementChannel: observed.settlementChannel,
      status: observed.status,
      providerSnapshot,
      occurredAt: observed.occurredAt,
    })
    return this.get(context, registrationPublicId)
  }

  async requestRefund(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ registrationPublicId: string; paymentPublicId?: string | null; expectedPaymentPublicId?: string | null; reason: string; idempotencyKey: string; amountMinor?:number; disposition?:'retain_fulfillment'|'stop_unstarted';customerConfirmed?:boolean }>,
  ) {
    const payment = await this.transactions.run(context.scope, async (transaction) => (
      staffActivityPayment(transaction, input.registrationPublicId, input.paymentPublicId ?? null, input.expectedPaymentPublicId ?? null)
    ), { readOnly: true })
    if (payment.payment_id === null) {
      throw new CustomerExperienceRequestError('只有已成功支付的活动报名可以发起退款', 'ACTIVITY_REFUND_NOT_ALLOWED', 409)
    }
    return this.commands.requestActivityRefund({
      scope: context.scope,
      actor: { type: 'employee', employeeId: context.employeeId },
      businessDate: context.businessDate,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      paymentId: payment.payment_id,
      publicId: deterministicProviderRefundPublicId(context.scope.storeId, input.idempotencyKey),
      reason: input.reason, amountMinor: input.amountMinor, disposition: input.disposition, customerConfirmed: input.customerConfirmed,
      requestEvidence: {
        registrationPublicId: input.registrationPublicId,
        ...(input.paymentPublicId === undefined || input.paymentPublicId === null
          ? {}
          : { lateSuccessPaymentPublicId: input.paymentPublicId }),
      },
    })
  }
}

async function ownedActivityPayment(
  transaction: ScopedTransaction,
  customerId: string,
  registrationPublicId: string,
): Promise<ActivityPaymentRow> {
  const result = await transaction.query<ActivityPaymentRow>(`
    WITH RECURSIVE ancestry AS (
      SELECT id, merged_into_customer_id FROM mbox.customers
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
      UNION ALL
      SELECT parent.id, parent.merged_into_customer_id
      FROM mbox.customers parent JOIN ancestry child ON child.merged_into_customer_id=parent.id
      WHERE parent.tenant_id=$1::uuid AND parent.store_id=$2::uuid
    ), canonical AS (
      SELECT id FROM ancestry WHERE merged_into_customer_id IS NULL LIMIT 1
    ), family AS (
      SELECT id FROM canonical
      UNION ALL
      SELECT child.id FROM mbox.customers child JOIN family parent ON child.merged_into_customer_id=parent.id
      WHERE child.tenant_id=$1::uuid AND child.store_id=$2::uuid
    )
    SELECT (registration.requested_payment_method='cash' AND registration.service_version=4 AND registration.payment_status='pending') AS cash_ticket_pending,
      registration.id AS registration_id,
      registration.public_id AS registration_public_id,
      registration.status AS registration_status,
      registration.registration_cycle,
      registration.payment_status,
      registration.amount_due_minor, registration.paid_amount_minor,
      registration.currency, registration.seat_hold_expires_at::text,
      activity.starts_at::text AS activity_starts_at,
      payment.id AS payment_id, payment.public_id AS payment_public_id,
      payment.method AS payment_method,
      payment.status AS authoritative_payment_status, ${unpostedCaptureSql} AS capture_awaiting_posting,
      provider_action.state AS provider_action_state,
      latest_refund.status AS refund_status, latest_refund.public_id AS refund_public_id,
      latest_refund.decision_reason AS refund_decision_reason,
      (registration.service_version IN (3,4) OR registration.purchase_kind IS NOT NULL OR registration.fee_amount_minor > 0) AS staff_handles_order,
      registration.service_version, registration.service_refund_disposition,
      EXISTS (
        SELECT 1 FROM mbox.activity_admission_batches batch
        WHERE (batch.tenant_id,batch.store_id,batch.registration_id)=(registration.tenant_id,registration.store_id,registration.id)
      ) OR EXISTS (
        SELECT 1 FROM mbox.activity_service_lines line
        WHERE (line.tenant_id,line.store_id,line.registration_id)=(registration.tenant_id,registration.store_id,registration.id)
      ) OR EXISTS (
        SELECT 1 FROM mbox.activity_meals meal
        WHERE (meal.tenant_id,meal.store_id,meal.registration_id)=(registration.tenant_id,registration.store_id,registration.id)
      ) AS refund_rights_used,
      EXISTS (
        SELECT 1 FROM mbox.community_activity_registrations child
        WHERE (child.tenant_id,child.store_id,child.parent_registration_id)=(registration.tenant_id,registration.store_id,registration.id)
          AND child.status IN ('payment_pending','confirmed','checked_in')
          AND (child.payment_status IN ('pending','paid')
            OR (child.payment_status='not_required' AND child.fee_amount_minor=0)
            OR child.service_refund_disposition IS NOT NULL)
      ) AS refund_active_addons,
      refund_reservations.amount_reserved AS refund_amount_reserved,
      refund_reservations.compensation_reserved AS refund_compensation_reserved
    FROM mbox.community_activity_registrations registration
    JOIN mbox.community_activities activity
      ON activity.tenant_id=registration.tenant_id AND activity.store_id=registration.store_id
     AND activity.id=registration.activity_id
    LEFT JOIN mbox.payments payment
      ON payment.tenant_id=registration.tenant_id AND payment.store_id=registration.store_id
     AND payment.id=registration.payment_id AND payment.payable_kind='activity_registration'
    LEFT JOIN mbox.payment_provider_actions provider_action
      ON provider_action.tenant_id=payment.tenant_id AND provider_action.store_id=payment.store_id
     AND provider_action.payment_id=payment.id
    LEFT JOIN LATERAL (
      SELECT refund.status, refund.public_id, refund.decision_reason
      FROM mbox.refunds refund
      WHERE refund.tenant_id=payment.tenant_id AND refund.store_id=payment.store_id
        AND refund.payment_id=payment.id
      ORDER BY refund.created_at DESC, refund.id DESC LIMIT 1
    ) latest_refund ON true
    LEFT JOIN LATERAL (
      SELECT count(*) > 0 AS amount_reserved,
        COALESCE(bool_or(refund.activity_disposition IS NOT NULL), false) AS compensation_reserved
      FROM mbox.refunds refund
      WHERE refund.tenant_id=payment.tenant_id AND refund.store_id=payment.store_id
        AND refund.payment_id=payment.id
        AND (refund.status=ANY($5::text[])
          OR ${failedActivityRefundReservesSql('refund')})
    ) refund_reservations ON true
    WHERE registration.tenant_id=$1::uuid AND registration.store_id=$2::uuid
      AND registration.public_id=$4 AND registration.customer_id IN (SELECT id FROM family)
  `, [transaction.scope.tenantId, transaction.scope.storeId, customerId, registrationPublicId, RESERVING_REFUND_STATUSES])
  const row = result.rows[0]
  if (row === undefined) throw new CustomerExperienceRequestError('没有找到本人的活动报名', 'ACTIVITY_REGISTRATION_NOT_FOUND', 404)
  return row
}

async function staffActivityPayment(
  transaction: ScopedTransaction,
  registrationPublicId: string,
  lateSuccessPaymentPublicId: string | null,
  expectedPaymentPublicId: string | null = null,
) {
  const result = await transaction.query<ActivityPaymentRow>(`
    SELECT (registration.requested_payment_method='cash' AND registration.service_version=4 AND registration.payment_status='pending') AS cash_ticket_pending,
      registration.id AS registration_id, registration.public_id AS registration_public_id,
      registration.status AS registration_status, registration.payment_status,
      registration.amount_due_minor, registration.paid_amount_minor, registration.currency,
      registration.seat_hold_expires_at::text, activity.starts_at::text AS activity_starts_at,
      payment.id AS payment_id, payment.public_id AS payment_public_id,
      payment.status AS authoritative_payment_status, ${unpostedCaptureSql} AS capture_awaiting_posting,
      provider_action.state AS provider_action_state, latest_refund.status AS refund_status, latest_refund.public_id AS refund_public_id
    FROM mbox.community_activity_registrations registration
    JOIN mbox.community_activities activity ON activity.tenant_id=registration.tenant_id
      AND activity.store_id=registration.store_id AND activity.id=registration.activity_id
    LEFT JOIN mbox.payments payment ON payment.tenant_id=registration.tenant_id
      AND payment.store_id=registration.store_id
      AND (
        ($4::text IS NULL AND $5::text IS NULL AND payment.id=registration.payment_id)
        OR ($5::text IS NOT NULL AND payment.public_id=$5::text AND payment.activity_registration_id=registration.id AND payment.payable_kind='activity_registration')
        OR (
          $4::text IS NOT NULL AND payment.public_id=$4::text
          AND payment.activity_registration_id=registration.id
          AND (
            payment.activity_registration_cycle IS NULL
            OR payment.activity_registration_cycle<registration.registration_cycle
          )
        )
      )
    LEFT JOIN mbox.payment_provider_actions provider_action ON provider_action.tenant_id=payment.tenant_id
      AND provider_action.store_id=payment.store_id AND provider_action.payment_id=payment.id
    LEFT JOIN LATERAL (
      SELECT refund.status, refund.public_id FROM mbox.refunds refund
      WHERE refund.tenant_id=payment.tenant_id AND refund.store_id=payment.store_id AND refund.payment_id=payment.id
      ORDER BY refund.created_at DESC, refund.id DESC LIMIT 1
    ) latest_refund ON true
    WHERE registration.tenant_id=$1::uuid AND registration.store_id=$2::uuid
      AND registration.public_id=$3
  `, [transaction.scope.tenantId, transaction.scope.storeId, registrationPublicId, lateSuccessPaymentPublicId, expectedPaymentPublicId])
  const row = result.rows[0]
  if (row === undefined) throw new CustomerExperienceRequestError('活动报名不存在', 'ACTIVITY_REGISTRATION_NOT_FOUND', 404)
  return row
}

function view(row: Readonly<ActivityPaymentRow>): PublicActivityPaymentState {
  const resolutionState = resolution(row)
  const refundRequestBlockReason = fullRefundRequestBlockReason(row)
  const cancellable = !row.staff_handles_order && Date.parse(row.activity_starts_at) > Date.now()
    && ['not_required', 'action_required', 'pending', 'failed'].includes(resolutionState)
  const allowedActions: ActivityPaymentAllowedAction[] = row.cash_ticket_pending ? [] : resolutionState === 'action_required'
    ? ['start_payment', ...(cancellable ? ['cancel_registration' as const] : [])]
    // Reopening the same ready JSAPI action is safe and does not create a new
    // provider order.  Unknown still stays query-only: a late success must
    // never be raced by another collection method.
    : resolutionState === 'pending'
      ? ['start_payment', 'query_payment', ...(cancellable ? ['cancel_registration' as const] : [])]
      : resolutionState === 'unknown'
        ? ['query_payment']
      : cancellable ? ['cancel_registration'] : []
  return {
    registrationPublicId: row.registration_public_id,
    registrationStatus: row.registration_status,
    paymentPublicId: row.payment_public_id,
    resolutionState,
    paymentStatus: row.payment_status,
    amountDueMinor: minor(row.amount_due_minor),
    paidAmountMinor: minor(row.paid_amount_minor),
    currency: row.currency,
    expiresAt: row.seat_hold_expires_at,
    allowedActions,
    refundStatus: row.refund_status,
    refundPublicId: row.refund_public_id ?? null,
    refundRejectionReason: row.refund_status === 'rejected' ? row.refund_decision_reason ?? null : null,
    canRequestFullRefund: refundRequestBlockReason === null,
    refundRequestBlockReason,
    serviceRefundDisposition: row.service_refund_disposition ?? null,
  }
}

/** Read-only mirror of requestActivity's customer guards and assertActivityUnusedRefund.
 * This is a display hint from one database snapshot; the command still locks and
 * rechecks every fact, including reservations created after this response.
 */
function fullRefundRequestBlockReason(row: Readonly<ActivityPaymentRow>): ActivityRefundRequestBlockReason | null {
  if (row.service_version !== 3) return 'legacy_registration'
  if (row.refund_compensation_reserved || row.service_refund_disposition) return 'compensation_review_required'
  if (!row.payment_id || row.payment_status !== 'paid' || row.authoritative_payment_status !== 'succeeded') return 'payment_not_refundable'
  if (!['confirmed', 'checked_in'].includes(row.registration_status)) return 'registration_not_active'
  if (row.refund_rights_used) return 'rights_used'
  if (row.refund_active_addons) return 'active_addons'
  if (row.refund_amount_reserved) return 'refund_in_progress'
  return row.staff_handles_order ? 'contact_store' : null
}

function resolution(row: Readonly<ActivityPaymentRow>): ActivityPaymentResolutionState {
  if (row.refund_status === 'requested') return 'refund_requested'
  if (row.refund_status === 'approved' || row.refund_status === 'processing') return 'refunding'
  if (row.refund_status === 'succeeded' || row.registration_status === 'refunded'
    || row.authoritative_payment_status === 'refunded') return 'refunded'
  if (row.payment_status === 'not_required') return 'not_required'
  if (row.payment_status === 'paid' || row.authoritative_payment_status === 'succeeded'
    || row.authoritative_payment_status === 'partially_refunded') return 'confirmed'
  if (row.capture_awaiting_posting) return 'unknown'
  if (row.payment_status === 'expired' || row.authoritative_payment_status === 'closed') return 'expired'
  if (row.authoritative_payment_status === 'failed' || row.provider_action_state === 'failed') return 'failed'
  if (row.provider_action_state === 'unknown') return 'unknown'
  if (row.provider_action_state === 'creating' || row.provider_action_state === 'ready') return 'pending'
  if (row.cash_ticket_pending || row.authoritative_payment_status === 'created' || row.authoritative_payment_status === 'pending') return 'action_required'
  return 'unknown'
}

function publicProviderAction(action: Readonly<OnlinePaymentAction>): PublicActivityProviderAction {
  if (action.status === 'resolved') throw invalidActivityPayment('原付款已经结束，请刷新报名付款状态')
  if (action.presentation !== 'jsapi') throw invalidActivityPayment('活动顾客入口仅支持微信小程序支付')
  if (action.status !== 'pending') return {
    paymentPublicId: action.paymentPublicId,
    status: action.status,
    presentation: action.presentation,
    expiresAt: action.expiresAt,
    payload: null,
  }
  const source = action.payload ?? {}
  const payload = strictStrings(source, ['timeStamp', 'nonceStr', 'package', 'signType', 'paySign'])
  return {
    paymentPublicId: action.paymentPublicId,
    status: action.status,
    presentation: action.presentation,
    expiresAt: action.expiresAt,
    payload,
  }
}

function strictStrings(source: Readonly<Record<string, unknown>>, keys: readonly string[]): Record<string, string> {
  const result: Record<string, string> = {}
  for (const key of keys) {
    const value = source[key]
    if (typeof value !== 'string' || value.trim().length === 0) throw invalidActivityPayment('支付参数不完整')
    result[key] = value
  }
  return result
}

function closeBinding(idempotencyKey: string) {
  return `activity-close-${createHash('sha256').update(idempotencyKey).digest('hex')}`
}

function invalidActivityPayment(message: string) {
  return new CustomerExperienceRequestError(message, 'ACTIVITY_PAYMENT_INVALID_STATE', 409)
}

function publicActivityPaymentRejection(error: Readonly<PostarPaymentRejectedError>) {
  if (error.reason === 'APPID_OPENID_MISMATCH' || error.reason === 'OPENID_INVALID') {
    return new CustomerExperienceRequestError(
      '微信付款身份未通过验证，本次没有发起扣款。请刷新微信身份后重新报名。',
      'ACTIVITY_PAYMENT_WECHAT_IDENTITY_REJECTED',
      409,
    )
  }
  if (error.reason === 'IP_RISK_REJECTED') {
    return new CustomerExperienceRequestError(
      '当前网络未通过支付安全验证，本次没有发起扣款。请切换本地网络后重新报名。',
      'ACTIVITY_PAYMENT_NETWORK_REJECTED',
      409,
    )
  }
  if (error.reason === 'MERCHANT_APPID_NOT_LINKED'
    || error.reason === 'MERCHANT_VERIFICATION_REQUIRED'
    || error.reason === 'MINIPROGRAM_PAYMENT_RESTRICTED') {
    return new CustomerExperienceRequestError(
      '活动付款服务配置异常，本次没有发起扣款。请联系门店处理。',
      'ACTIVITY_PAYMENT_CONFIGURATION_UNAVAILABLE',
      409,
    )
  }
  return new CustomerExperienceRequestError(
    '支付通道未能受理本次付款，本次没有发起扣款。请稍后重新报名或联系门店。',
    'ACTIVITY_PAYMENT_PROVIDER_REJECTED',
    409,
  )
}

function minor(value: string | number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw invalidActivityPayment('活动支付金额无效')
  return parsed
}

function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function deterministicProviderRefundPublicId(storeId: string, key: string): string {
  return `AR${createHash('sha256').update(`${storeId}:${key}`).digest('hex').slice(0, 32)}`
}
