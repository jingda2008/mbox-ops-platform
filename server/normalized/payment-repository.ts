import {pendingTicketDining,ticketDiningAvailableSql} from './pending-ticket-dining.js'
import {creditTableTicketGifts} from './table-ticket-gifts.js'
import {LoyaltyOperationalControlRepository} from './loyalty-operational-control-repository.js'
import { orderHasPendingTableCreditSql, unpostedCaptureSql, verifiedCaptureSql } from './verified-capture-sql.js'
import {readCarryoverDebt} from './carryover-debt.js'
import {ActivityServiceRepository} from './activity-service-repository.js'
import {localUnpresentedPaymentSql} from './closed-debt-recovery.js'
import {allocateOrderPayment} from '../../src/shared/order-payment-allocation.js'
import { randomUUID } from 'node:crypto'
import type { JsonObject } from './command-executor.js'
import type { ChannelPaymentStatus, SettlementChannel } from '../../src/shared/payment-contracts.js'
import { sanitizeProviderSnapshot } from './payment-security-policy.js'
import type { ScopedTransaction } from './transaction-runner.js'
import { lockBoundGuestTablePosition } from './guest-table-authority.js'
import { RecollectionAuthorizationRepository } from './recollection-authorization-repository.js'
import {
  ActivityRecollectionAuthorizationConflictError,
  ActivityRecollectionAuthorizationRepository,
} from './activity-recollection-authorization-repository.js'

export type PaymentProvider = 'wechat' | 'postar' | 'cash' | 'physical_pos' | 'external_manual' | 'simulation'
export type PaymentMethod = 'jsapi' | 'native_qr' | 'auth_code' | 'cash' | 'card' | 'manual'
export type AuthoritativeSettlementChannel = Extract<SettlementChannel, 'wechat' | 'alipay' | 'unionpay'>
export type PaymentStatus =
  | 'created'
  | 'pending'
  | 'succeeded'
  | 'failed'
  | 'closed'
  | 'partially_refunded'
  | 'refunded'

export interface Payment {
  id: string
  payableKind: 'order' | 'activity_registration' | 'order_batch' | 'table_prepayment'
  prepaidTableSessionId?:string|null
  orderBatchId?:string|null
  orderId: string | null
  activityRegistrationId: string | null
  /** Immutable activity-registration cycle; null for table orders. */
  activityRegistrationCycle: number | null
  publicId: string
  provider: PaymentProvider
  providerTransactionId: string | null
  settlementChannel: AuthoritativeSettlementChannel | null
  method: PaymentMethod
  amountMinor: number
  currency: string
  status: PaymentStatus
  providerSnapshot: JsonObject
  retryReleasedAt: string | null
  retryReleaseReason: string | null
  succeededAt: string | null
  createdAt: string
  updatedAt: string
}

export interface CreatePaymentForActivityRegistrationInput {
  activityRegistrationId: string
  publicId: string
  method: Extract<PaymentMethod, 'jsapi' | 'native_qr'>
  amountMinor: number
  currency: string
}

export interface RecordManualPaymentForActivityRegistrationInput {
  expectedAmountMinor?: number
  registrationPublicId: string
  publicId: string
  provider: Extract<PaymentProvider, 'cash' | 'physical_pos' | 'external_manual'>
  method: Extract<PaymentMethod, 'cash' | 'card' | 'manual'>
  evidence: JsonObject
  collectedByEmployeeId: string
}

export interface CreatePaymentForOrderInput {
  ticketDiningConfirmationId?:string
  amountMinor?:number
  orderId: string
  publicId: string
  provider: PaymentProvider
  method: PaymentMethod
  providerTransactionId?: string | null
  evidence?: JsonObject
  initialStatus?: 'created' | 'pending' | 'succeeded'
  principal:
    | { type: 'employee'; employeeId: string }
    | { type: 'guest'; tableSessionId: string; customerId: string; guestSessionId: string }
}

export interface CreatePaymentForOrdersInput extends Omit<CreatePaymentForOrderInput,'orderId'> {
 orderIds:readonly string[];amountMinor?:number;expectedOutstandingMinor?:number
}

export interface ApplyPaymentCallbackInput {
  paymentPublicId: string
  provider: Extract<PaymentProvider, 'wechat' | 'postar' | 'simulation'>
  providerTransactionId: string
  reportedAmountMinor: number
  reportedCurrency: string
  providerSnapshot?: JsonObject
  settlementChannel?: AuthoritativeSettlementChannel
  succeededAt?: string | null
}

export interface PaymentCallbackApplication {
  payment: Payment
  applied: boolean
}

export interface ApplyPaymentQueryResultInput extends ApplyPaymentCallbackInput {
  status: ChannelPaymentStatus
}

export interface ReleaseUnresolvedPaymentForRetryInput {
  paymentId: string
  employeeId: string
  reason: string
  idempotencyKey: string
}

interface PaymentRow extends Record<string, unknown> {
  prepaid_table_session_id?:string|null
  order_batch_id?:string|null
  id: string
  payable_kind: Payment['payableKind']
  order_id: string | null
  activity_registration_id: string | null
  activity_registration_cycle: number | null
  public_id: string
  provider: PaymentProvider
  provider_transaction_id: string | null
  settlement_channel: AuthoritativeSettlementChannel | null
  method: PaymentMethod
  amount_minor: string | number
  currency: string
  status: PaymentStatus
  provider_snapshot: JsonObject
  retry_released_at: string | null
  retry_release_reason: string | null
  succeeded_at: string | null
  created_at: string
  updated_at: string
}

interface OrderRow extends Record<string, unknown> {
  ticket_dining_review_available?:boolean
  ticket_dining_available?:boolean
  pending_table_credit?:boolean
  id: string
  table_session_id: string
  total_amount_minor: string | number
  currency: string
  status: string
}

interface SettlementRow extends Record<string, unknown> {
  collection_due_minor: string | number
  actual_receivable_minor?:string|number
  receivable_reduction_minor?: string | number
  has_unresolved_unpaid_stop?: boolean
  gross_paid_minor: string | number
  refunded_minor: string | number
  has_pending: boolean
}

interface PendingOnlinePaymentRow extends Record<string, unknown> {
  id: string
  public_id: string
  provider: Extract<PaymentProvider, 'wechat' | 'postar'>
  provider_transaction_id: string | null
  provider_action_state: 'creating' | 'ready' | 'unknown' | 'failed' | 'consumed' | null
  provider_order_created: boolean
}

export interface ClosedUnpresentedOnlinePayment {
  id: string
  publicId: string
  provider: Extract<PaymentProvider, 'wechat' | 'postar'>
}

export interface ClosedUnpresentedOnlineActivityPayment extends ClosedUnpresentedOnlinePayment {
  activityRegistrationId: string
}

const CAPTURED_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'succeeded',
  'partially_refunded',
  'refunded',
]

export class PaymentNotFoundError extends Error {
  constructor(id: string) {
    super(`Payment was not found: ${id}`)
    this.name = 'PaymentNotFoundError'
  }
}

export class OrderNotPayableError extends Error {
  constructor(readonly orderId: string, readonly reason: string) {
    super(`Order ${orderId} cannot be paid: ${reason}`)
    this.name = 'OrderNotPayableError'
  }
}

export class PaymentCapturePendingError extends Error {
  readonly code = 'PAYMENT_CAPTURE_PENDING'
  constructor() {
    super('渠道已确认付款，正在入账，请查询原付款')
    this.name = 'PaymentCapturePendingError'
  }
}

export class ManualCollectionBalanceChangedError extends Error {
  constructor(readonly legacyRequest: boolean) {
    super(legacyRequest ? '本次收款超过所选订单实际剩余应收，请刷新账单' : '本桌待收金额已变化，请核对最新账单和已登记收款后再办理。')
  }
}

export class PaymentEvidenceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PaymentEvidenceError'
  }
}

export class PaymentCallbackMismatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PaymentCallbackMismatchError'
  }
}

export class PaymentTransitionError extends Error {
  constructor(id: string, status: PaymentStatus) {
    super(`Payment ${id} cannot be marked succeeded from status ${status}`)
    this.name = 'PaymentTransitionError'
  }
}

/**
 * A provider may confirm an older activity payment after the registration was
 * reopened.  That money is real, but it must be refunded before the newer
 * cycle can collect another payment.  Treating it as merely a UI warning
 * would allow a cashier to create a second collection fact.
 */
export class ActivityPaymentLateSuccessRefundRequiredError extends Error {
  constructor(registrationId: string) {
    super(`Activity registration ${registrationId} has an earlier successful payment awaiting refund`)
    this.name = 'ActivityPaymentLateSuccessRefundRequiredError'
  }
}

export class PaymentRepository {
  private reusedOnlineAttempt = false
  get didReuseOnlineAttempt(): boolean { return this.reusedOnlineAttempt }

  constructor(private readonly transaction: ScopedTransaction) {}

  async readStaffBarcodeReceipt(paymentId: string, employeeId: string, requestKey: string): Promise<Payment | null> {
    const result = await this.transaction.query<PaymentRow>(`
      SELECT ${paymentColumns()} FROM mbox.payments
      WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND method='auth_code' AND provider='postar'
        AND EXISTS (SELECT 1 FROM mbox.payment_provider_actions action
          WHERE (action.tenant_id,action.store_id,action.payment_id)=(payments.tenant_id,payments.store_id,payments.id)
            AND action.initiated_by_type='employee' AND action.initiated_by_ref=$4
            AND action.presentation='barcode' AND action.request_idempotency_key=$5)
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, paymentId, employeeId, requestKey])
    return result.rows[0] ? mapPayment(result.rows[0]) : null
  }

  private async hasVerifiedReceipt(paymentId: string): Promise<boolean> {
    const result = await this.transaction.query(`SELECT 1 FROM mbox.payments payment
      WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND ${verifiedCaptureSql}`,
      [this.transaction.scope.tenantId, this.transaction.scope.storeId, paymentId])
    return Boolean(result.rowCount)
  }

  // Only permit a failed guest attempt to recover when its earlier terminal result
  // was itself a verified financial observation. Ordinary failed initiations stay final.
  private async isVerifiedGuestFailure(payment: PaymentRow): Promise<boolean> {
    if (payment.provider !== 'postar' || payment.method !== 'jsapi' || !payment.order_id) return false
    const evidence = await this.transaction.query(`
      SELECT 1 FROM mbox.verified_provider_observations
      WHERE tenant_id=$1 AND store_id=$2 AND payment_id=$3 AND provider='postar'
        AND verification_kind='active_query_binding' AND integration_ref='postar-close-payment'
        AND observed_status='payment_failed' AND consumed_operation='payment.provider-query'
        AND consumed_at IS NOT NULL LIMIT 1
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, payment.id])
    return Boolean(evidence.rowCount)
  }

  private async assertNoUnpostedOrderCapture(orderIds: readonly string[]): Promise<void> {
    const result = await this.transaction.query<{order_id:string}>(`SELECT payment.order_id
      FROM mbox.order_payment_facts payment
      WHERE payment.tenant_id=$1 AND payment.store_id=$2 AND payment.order_id=ANY($3::uuid[])
        AND ${unpostedCaptureSql} LIMIT 1`, [this.transaction.scope.tenantId, this.transaction.scope.storeId, orderIds])
    if (result.rows[0]) throw new PaymentCapturePendingError()
  }

  async findOrderIdForRetry(paymentId: string): Promise<string> {
    const selected = await this.transaction.query<{ order_id: string | null }>(`
      SELECT order_id
      FROM mbox.payments
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, paymentId])
    const row = selected.rows[0]
    if (row === undefined) throw new PaymentNotFoundError(paymentId)
    if (row.order_id === null) {
      throw new OrderNotPayableError(paymentId, 'only a table-order payment can be released for retry')
    }
    return row.order_id
  }

  /**
   * Locks the one online order payment that a staff member intends to query
   * and close before changing collection method.  This does not itself mark
   * the payment failed or make the order collectable: the provider result is
   * still the authority for that transition.
   */
  async prepareOrderPaymentForProviderClose(paymentId: string): Promise<Payment> {
    const selected = await this.transaction.query<PaymentRow>(`
      SELECT ${paymentColumns()}
      FROM mbox.payments
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
      FOR UPDATE
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, paymentId])
    const row = selected.rows[0]
    if (row === undefined) throw new PaymentNotFoundError(paymentId)
    if (!['order','order_batch','activity_registration','table_prepayment'].includes(row.payable_kind)) throw new OrderNotPayableError(paymentId, 'unsupported payable kind')
    if (!['postar', 'wechat'].includes(row.provider) || !['created', 'pending'].includes(row.status)) {
      throw new OrderNotPayableError(paymentId, 'payment already has a final result or is not an online payment')
    }
    if (await this.hasVerifiedReceipt(row.id)) throw new PaymentCapturePendingError()
    return mapPayment(row)
  }

  /**
   * Closes only payment rows that never left M-BOX. Once a provider action was
   * started, or a provider order/reference exists, the remote rail may still
   * capture money and must be queried or explicitly closed by that provider
   * before an in-person collection is allowed.
   */
  async closeUnpresentedOnlinePaymentsForManualCollection(
    orderId: string,
    employeeId: string,
  ): Promise<ClosedUnpresentedOnlinePayment[]> {
    const order = await this.lockOrder(orderId)
    if (order.status === 'draft' || order.status === 'cancelled') {
      throw new OrderNotPayableError(order.id, `status is ${order.status}`)
    }
    const selected = await this.transaction.query<PendingOnlinePaymentRow>(`
      SELECT payment.id, payment.public_id, payment.provider,
        payment.provider_transaction_id,
        provider_action.state AS provider_action_state,
        (payment.provider_snapshot ? 'providerOrderCreatedAt'
          OR payment.provider_snapshot ? 'providerOrderId') AS provider_order_created
      FROM mbox.payments payment
      LEFT JOIN mbox.payment_provider_actions provider_action
        ON provider_action.tenant_id = payment.tenant_id
       AND provider_action.store_id = payment.store_id
       AND provider_action.payment_id = payment.id
      WHERE payment.tenant_id = $1::uuid
        AND payment.store_id = $2::uuid
        AND payment.order_id = $3::uuid
        AND payment.provider IN ('wechat', 'postar')
        AND payment.status IN ('created', 'pending')
        AND payment.retry_released_at IS NULL
      ORDER BY payment.created_at, payment.id
      FOR UPDATE OF payment
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, orderId])
    if (selected.rows.length === 0) return []
    const unsafe = selected.rows.find((payment) => (
      payment.provider_transaction_id !== null
      || payment.provider_order_created
      || (payment.provider_action_state !== null && payment.provider_action_state !== 'failed')
    ))
    if (unsafe !== undefined) {
      throw new OrderNotPayableError(
        orderId,
        'online payment was presented or its provider result is unknown; query or close it before manual collection',
      )
    }
    await this.assertNoUnpostedOrderCapture([orderId])
    const ids = selected.rows.map((payment) => payment.id)
    const closed = await this.transaction.query<{ id: string }>(`
      UPDATE mbox.payments
      SET status = 'closed',
          provider_snapshot = provider_snapshot || jsonb_build_object(
            'providerStatus', 'closed',
            'closeReason', 'replaced_by_manual_collection_before_provider_submission',
            'closedByEmployeeId', $4::uuid,
            'closedAt', clock_timestamp()::text
          ),
          updated_at = clock_timestamp()
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND id = ANY($3::uuid[])
        AND status IN ('created', 'pending')
      RETURNING id
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, ids, employeeId])
    if (closed.rowCount !== ids.length) {
      throw new OrderNotPayableError(orderId, 'online payment changed while switching to manual collection')
    }
    return selected.rows.map((payment) => ({
      id: payment.id,
      publicId: payment.public_id,
      provider: payment.provider,
    }))
  }

  /**
   * Leaves an already-presented online attempt in place for late provider
   * callbacks, but releases it as the active collection attempt.  This is the
   * low-friction staff action used when the venue has no explicit success and
   * needs to switch method or try again.  It is deliberately not a failure,
   * cancellation, refund, or success assertion.
   */
  async releaseUnresolvedForRetry(
    input: Readonly<ReleaseUnresolvedPaymentForRetryInput>,
  ): Promise<Payment> {
    const reason = input.reason.trim()
    if (reason.length < 4 || reason.length > 500) {
      throw new TypeError('retry release reason must contain between 4 and 500 characters')
    }
    const orderId = await this.findOrderIdForRetry(input.paymentId)
    const order = await this.lockReceiptOrder(orderId)
    const selected = await this.transaction.query<PaymentRow>(`
      SELECT ${paymentColumns()}
      FROM mbox.payments
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
      FOR UPDATE
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, input.paymentId])
    const payment = selected.rows[0]
    if (payment === undefined) throw new PaymentNotFoundError(input.paymentId)
    if (payment.order_id !== order.id) throw new OrderNotPayableError(order.id, '原付款关联订单已变化，请刷新')
    if (order.status === 'draft' || order.status === 'cancelled') {
      throw new OrderNotPayableError(order.id, `status is ${order.status}`)
    }
    if (!['wechat', 'postar', 'simulation'].includes(payment.provider)
      || !['created', 'pending'].includes(payment.status)) {
      throw new OrderNotPayableError(order.id, 'payment is already final or is not an online payment')
    }
    await this.assertNoUnpostedOrderCapture([order.id])
    if (payment.retry_released_at !== null) {
      throw new OrderNotPayableError(order.id, 'payment was already released for a replacement collection')
    }
    const updated = await this.transaction.query<PaymentRow>(`
      UPDATE mbox.payments
      SET retry_released_at=clock_timestamp(),
          retry_released_by_employee_id=$4::uuid,
          retry_release_reason=$5::text,
          retry_release_idempotency_key=$6::text,
          provider_snapshot=provider_snapshot || jsonb_build_object(
            'retryReleasedAt',clock_timestamp()::text,
            'retryReleaseReason',$5::text
          ),
          updated_at=clock_timestamp()
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
        AND retry_released_at IS NULL AND status IN ('created','pending')
      RETURNING ${paymentColumns()}
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      payment.id,
      input.employeeId,
      reason,
      input.idempotencyKey,
    ])
    const released = onePayment(updated, `Payment ${payment.id} changed while releasing it for retry`)
    await this.syncOrderPaymentStatus(order.id)
    return released
  }

  async closeUnpresentedClosedDebtPayment(paymentId:string):Promise<Payment>{
    // The caller holds session -> order. This row lock conflicts with the
    // provider preparation SHARE lock; no provider action can be sent halfway.
    const args=[this.transaction.scope.tenantId,this.transaction.scope.storeId,paymentId]
    await this.transaction.query(`SELECT id FROM mbox.payments WHERE tenant_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE`,args)
    const proof=await this.transaction.query<{safe:boolean}>(`SELECT ${localUnpresentedPaymentSql()} AS safe FROM mbox.payments payment
      LEFT JOIN mbox.orders orders ON (orders.tenant_id,orders.store_id,orders.id)=(payment.tenant_id,payment.store_id,payment.order_id)
      LEFT JOIN mbox.order_payment_batches batch ON (batch.tenant_id,batch.store_id,batch.id)=(payment.tenant_id,payment.store_id,payment.order_batch_id)
      JOIN mbox.table_sessions session ON (session.tenant_id,session.store_id,session.id)=(payment.tenant_id,payment.store_id,COALESCE(batch.table_session_id,orders.table_session_id))
      WHERE payment.tenant_id=$1 AND payment.store_id=$2 AND payment.id=$3 AND session.status='closed'`,args)
    if(!proof.rows[0]?.safe)throw new OrderNotPayableError(paymentId,'原付款可能已外送或存在渠道结果，不能按本地未外送作废；请查询原付款')
    const result=await this.transaction.query<PaymentRow>(`UPDATE mbox.payments SET status='closed',
      provider_snapshot=provider_snapshot||'{"localUnpresentedHistoryClosed":true}'::jsonb,updated_at=clock_timestamp()
      WHERE tenant_id=$1 AND store_id=$2 AND id=$3 RETURNING ${paymentColumns()}`,args)
    return mapPayment(result.rows[0]!)
  }

  async createForTablePrepayment(input:Readonly<{tableSessionId:string;customerId:string;publicId:string;amountMinor:number;provider:PaymentProvider;method:PaymentMethod;evidence?:JsonObject;manualEmployeeId?:string}>):Promise<Payment>{
    if(!Number.isSafeInteger(input.amountMinor)||input.amountMinor<=0)throw new PaymentEvidenceError('预收款金额无效')
    const manual=['cash','physical_pos','external_manual'].includes(input.provider)
    if(manual){
      validateManualActivityInput({registrationPublicId:input.tableSessionId,publicId:input.publicId,provider:input.provider as 'cash'|'physical_pos'|'external_manual',method:input.method as 'cash'|'card'|'manual',evidence:input.evidence??{},collectedByEmployeeId:input.manualEmployeeId??''})
      const capability=input.provider==='cash'?'payment.manual.cash.record':input.provider==='physical_pos'?'payment.manual.pos.record':'payment.manual.external.record'
      if(!(await this.transaction.query<{allowed:boolean}>('SELECT mbox.employee_has_effective_permission($1,$2,$3,$4) allowed',[this.transaction.scope.tenantId,this.transaction.scope.storeId,input.manualEmployeeId,capability])).rows[0]?.allowed)throw new PaymentEvidenceError('无权登记本次线下预收款')
    }
    const session=(await this.transaction.query<{minimum_spend_mode:string;status:string}>(`SELECT minimum_spend_mode,status FROM mbox.table_sessions WHERE tenant_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,input.tableSessionId])).rows[0]
    if(session?.status!=='open'||session.minimum_spend_mode!=='prepaid')throw new PaymentEvidenceError('本桌未启用预收款或已经结束')
    // A still unresolved receipt must be resumed, not replaced by another charge.
    const unresolved=await this.transaction.query<PaymentRow>(`SELECT ${paymentColumns()} FROM mbox.payments WHERE tenant_id=$1 AND store_id=$2 AND prepaid_table_session_id=$3 AND mbox.canonical_customer_id(tenant_id,store_id,prepaid_customer_id)=mbox.canonical_customer_id(tenant_id,store_id,$4) AND status IN ('created','pending') ORDER BY created_at LIMIT 1`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,input.tableSessionId,input.customerId])
    if(unresolved.rows[0])return mapPayment(unresolved.rows[0])
    const captured=await this.transaction.query(`SELECT 1 FROM mbox.payments payment
      WHERE tenant_id=$1 AND store_id=$2 AND prepaid_table_session_id=$3
        AND mbox.canonical_customer_id(tenant_id,store_id,prepaid_customer_id)=mbox.canonical_customer_id(tenant_id,store_id,$4)
        AND ${unpostedCaptureSql} LIMIT 1`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,input.tableSessionId,input.customerId])
    if(captured.rowCount)throw new PaymentCapturePendingError()
    const result=await this.transaction.query<PaymentRow>(`INSERT INTO mbox.payments(tenant_id,store_id,payable_kind,prepaid_table_session_id,prepaid_customer_id,public_id,provider,method,amount_minor,currency,status,provider_snapshot,provider_transaction_id,succeeded_at)
      SELECT $1,$2,'table_prepayment',$3,$4,$5,$6,$7,$8,'CNY',$9,$10::jsonb,$11,CASE WHEN $9='succeeded' THEN clock_timestamp() ELSE NULL END RETURNING ${paymentColumns()}`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,input.tableSessionId,input.customerId,input.publicId,input.provider,input.method,input.amountMinor,manual?'succeeded':'created',JSON.stringify({...sanitizeProviderSnapshot(input.evidence),sharedTableConsent:'v1',differenceChargingEnabled:false}),manual?String(input.evidence?.receiptReference):null])
    return onePayment(result,'预收款创建失败')
  }

  async createForOrder(input: Readonly<CreatePaymentForOrderInput>): Promise<Payment> {
    this.reusedOnlineAttempt = false
    validateCreateInput(input)
    const order = await this.lockOrder(input.orderId)
    await this.assertOrderAccess(order, input.principal)
    if(order.pending_table_credit)throw new PaymentEvidenceError('本单已有待确认的桌次预付款，请先查询原付款，不能重复收款')
    const carryover=input.principal.type==='employee'?await readCarryoverDebt(this.transaction,order.id):null
    if (order.status === 'draft' || order.status === 'cancelled' && !carryover || carryover?.eligibility==='review_required') {
      throw new OrderNotPayableError(order.id, carryover?.reviewReason??`status is ${order.status}`)
    }

    const settlement = await this.readSettlement(order.id)
    assertUnpaidStopsSettled(order.id, settlement)
    // An unresolved attempt is a financial reconciliation concern, not a lock
    // on collection. The order lock and confirmed settlement still bound new attempts.
    const dueMinor = toSafeMinor(settlement.collection_due_minor, 'collectible balance')
    if(dueMinor<=0)throw new OrderNotPayableError(order.id,'the order has no outstanding balance')
    if(order.ticket_dining_review_available)await this.checkDiningCollection([order.id],false)
    const dining=order.ticket_dining_available?await pendingTicketDining(this.transaction,order.id):null
    if(input.ticketDiningConfirmationId && dining?.id!==input.ticketDiningConfirmationId)
      throw new PaymentEvidenceError('补款确认记录已更新，请刷新原单并核对顾客最新确认的金额')
    const supplementMinor=dining?toSafeMinor(dining.amount_minor,'confirmed dining supplement'):null
    const outstandingMinor = input.amountMinor??supplementMinor??dueMinor
    if(supplementMinor!==null && outstandingMinor!==supplementMinor)throw new PaymentEvidenceError('请按会员确认的原菜品补款金额单独收款')
    if(!Number.isSafeInteger(outstandingMinor)||outstandingMinor<=0||outstandingMinor>dueMinor||input.amountMinor!==undefined&&!carryover)throw new OrderNotPayableError(order.id,'收款金额超过剩余欠款或不支持单笔分次收款')
    if (outstandingMinor <= 0) {
      throw new OrderNotPayableError(order.id, 'the order has no outstanding balance')
    }
    if (settlement.has_pending) {
      const existing = await this.findReusableOnlineAttempt(input, [{ orderId: order.id, amountMinor: outstandingMinor }], order.currency)
      if (existing) return existing
    }
    await this.assertNoUnpostedOrderCapture([order.id])
    // A refund records money leaving the venue. It must not by itself reopen a
    // customer payment link: an explicit, short-lived cashier authorization is
    // locked and consumed together with the replacement payment below.
    const recollection = supplementMinor!==null ? {authorizationId:null} : await new RecollectionAuthorizationRepository(this.transaction).prepareForPayment({
      orderId: order.id,
      outstandingMinor,
      refundedMinor: toSafeMinor(settlement.refunded_minor, 'refunded'),
      currency: order.currency,
    })

    const status = input.initialStatus ?? 'created'
    const inserted = await this.transaction.query<PaymentRow>(`
      INSERT INTO mbox.payments (
        tenant_id, store_id, payable_kind, order_id, public_id, provider,
        provider_transaction_id, method, amount_minor, currency, status,
        provider_snapshot, succeeded_at
      ) VALUES (
        $1::uuid, $2::uuid, 'order', $3::uuid, $4, $5,
        $6, $7, $8::bigint, $9, $10,
        $11::jsonb,
        CASE WHEN $10 = 'succeeded' THEN clock_timestamp() ELSE NULL END
      )
      RETURNING ${paymentColumns()}
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      order.id,
      input.publicId,
      input.provider,
      input.providerTransactionId ?? null,
      input.method,
      outstandingMinor,
      order.currency,
      status,
      JSON.stringify({...sanitizeProviderSnapshot(input.evidence),...(dining?{ticketDiningApprovalId:dining.id}:{})}),
    ])
    const payment = onePayment(inserted, 'Creating a payment did not insert exactly one row')
    await new RecollectionAuthorizationRepository(this.transaction).consume(recollection.authorizationId, payment.id)
    return payment
  }

  /**
   * Records an in-store activity collection without turning the registration
   * into a synthetic order. A provider action that might already have reached
   * the rail is never replaced by cash/POS/manual collection.
   */
  async createForOrders(input:Readonly<CreatePaymentForOrdersInput>):Promise<Payment> {
    this.reusedOnlineAttempt = false
    if(!input.orderIds.length||input.orderIds.length>100||new Set(input.orderIds).size!==input.orderIds.length)throw new TypeError('请选择1至100笔不重复的同桌次订单')
    validateCreateInput({...input,orderId:input.orderIds[0]!})
    for(const id of input.orderIds)if(!/^[0-9a-f-]{36}$/i.test(id))throw new TypeError('订单编号无效')
    // Match callback/refund order lock ordering before locking the payment row.
    const orders=(await this.transaction.query<OrderRow&{submitted_at:string}>(`SELECT id,table_session_id,total_amount_minor,currency,status,COALESCE(submitted_at,created_at)::text AS submitted_at,
      to_regprocedure('mbox.ticket_dining_attention(uuid,uuid,uuid[])') IS NOT NULL AS ticket_dining_review_available,${orderHasPendingTableCreditSql} AS pending_table_credit FROM mbox.orders WHERE tenant_id=$1 AND store_id=$2 AND id=ANY($3::uuid[]) ORDER BY id FOR UPDATE`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,input.orderIds])).rows
    if(orders.length!==input.orderIds.length)throw new OrderNotPayableError('batch','an order was not found')
    if(orders.some(order=>order.table_session_id!==orders[0]!.table_session_id||order.currency!==orders[0]!.currency))throw new TypeError('合并付款只支持同一桌次、同一币种的订单')
    const balances=[]
    for(const order of orders){
      await this.assertOrderAccess(order,input.principal)
      if(order.pending_table_credit)throw new PaymentEvidenceError('所选订单已有待确认的桌次预付款，请先查询原付款')
      if(['draft','cancelled'].includes(order.status))throw new OrderNotPayableError(order.id,`status is ${order.status}`)
      const settled=await this.transaction.query('SELECT id FROM mbox.order_settlement_exception_events WHERE tenant_id=$1 AND store_id=$2 AND order_id=$3 LIMIT 1',[this.transaction.scope.tenantId,this.transaction.scope.storeId,order.id])
      if(settled.rowCount)throw new TypeError('所选订单已有财务结案记录，请移除该订单')
      const balance=await this.readSettlement(order.id)
      assertUnpaidStopsSettled(order.id,balance)
      const refunded=toSafeMinor(balance.refunded_minor,'refunded')
      balances.push({id:order.id,submittedAt:order.submitted_at,outstandingMinor:toSafeMinor(balance.collection_due_minor,'collectible balance'),refundedMinor:refunded,hasPending:balance.has_pending})
    }
    if(orders[0]?.ticket_dining_review_available)await this.checkDiningCollection(input.orderIds,true)
    const outstandingMinor=balances.reduce((sum,row)=>sum+row.outstandingMinor,0)
    if (input.initialStatus === 'succeeded' && (input.expectedOutstandingMinor !== undefined
      ? input.expectedOutstandingMinor !== outstandingMinor
      : input.amountMinor !== undefined && input.amountMinor > outstandingMinor)) {
      throw new ManualCollectionBalanceChangedError(input.expectedOutstandingMinor === undefined)
    }
    const amount=input.amountMinor??outstandingMinor
    const allocations=allocateOrderPayment(balances,amount)
    if (balances.some(balance => balance.hasPending)) {
      const existing = await this.findReusableOnlineAttempt(input, allocations, orders[0]!.currency)
      if (existing) return existing
    }
    await this.assertNoUnpostedOrderCapture(allocations.map(allocation => allocation.orderId))
    const authorizations=[]
    const recollections=new RecollectionAuthorizationRepository(this.transaction)
    for(const allocation of allocations){const balance=balances.find(row=>row.id===allocation.orderId)!;authorizations.push(await recollections.prepareForPayment({orderId:allocation.orderId,outstandingMinor:balance.outstandingMinor,refundedMinor:balance.refundedMinor,currency:orders[0]!.currency}))}
    const batchId=randomUUID(),scope=[this.transaction.scope.tenantId,this.transaction.scope.storeId]
    await this.transaction.query(`INSERT INTO mbox.order_payment_batches(id,tenant_id,store_id,table_session_id,created_by_employee_id,created_by_customer_id,amount_minor,currency) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[batchId,...scope,orders[0]!.table_session_id,input.principal.type==='employee'?input.principal.employeeId:null,input.principal.type==='guest'?input.principal.customerId:null,amount,orders[0]!.currency])
    for(const [position,allocation] of allocations.entries())await this.transaction.query(`INSERT INTO mbox.order_payment_allocations(tenant_id,store_id,batch_id,order_id,amount_minor,outstanding_at_creation_minor,position) VALUES($1,$2,$3,$4,$5,$6,$7)`,[...scope,batchId,allocation.orderId,allocation.amountMinor,balances.find(row=>row.id===allocation.orderId)!.outstandingMinor,position])
    const status=input.initialStatus??'created'
    const inserted=await this.transaction.query<PaymentRow>(`INSERT INTO mbox.payments(tenant_id,store_id,payable_kind,order_batch_id,public_id,provider,provider_transaction_id,method,amount_minor,currency,status,provider_snapshot,succeeded_at) VALUES($1,$2,'order_batch',$3,$4,$5,$6,$7,$8,$9,$10,$11,CASE WHEN $10='succeeded' THEN clock_timestamp() ELSE NULL END) RETURNING ${paymentColumns()}`,[...scope,batchId,input.publicId,input.provider,input.providerTransactionId??null,input.method,amount,orders[0]!.currency,status,JSON.stringify(sanitizeProviderSnapshot(input.evidence))])
    const payment=onePayment(inserted,'Creating batch payment did not insert one row')
    for(const authorization of authorizations)await recollections.consume(authorization.authorizationId,payment.id)
    return payment
  }

  private async checkDiningCollection(orderIds: readonly string[],batch: boolean) {
    const scope=[this.transaction.scope.tenantId,this.transaction.scope.storeId,orderIds]
    const issue=(await this.transaction.query<{step:string}>(`SELECT step FROM mbox.ticket_dining_collection_attention($1,$2,$3::uuid[])
      ORDER BY CASE WHEN step='details_missing' THEN 0 ELSE 1 END LIMIT 1`,scope)).rows[0]
    if(issue)throw new PaymentEvidenceError(issue.step==='details_missing'?'补款明细待核对，暂停收款':'原菜款或退菜记录已变化，请先让顾客确认最新明细')
    if(batch && (await this.transaction.query(`SELECT 1 FROM unnest($3::uuid[]) o
      CROSS JOIN LATERAL mbox.ticket_pending_dining($1,$2,o) d LIMIT 1`,scope)).rowCount){
      throw new PaymentEvidenceError('退票补款须在原餐单单独收款')
    }
  }

  private async findReusableOnlineAttempt(
    input: Readonly<CreatePaymentForOrderInput | CreatePaymentForOrdersInput>,
    allocations: readonly { orderId: string; amountMinor: number }[],
    currency: string,
  ): Promise<Payment | null> {
    if (!['postar', 'wechat'].includes(input.provider) || input.initialStatus === 'succeeded') return null
    // All selected orders are already locked in callback order. Compare the
    // immutable allocations, not just the table or total: partial/batch payments
    // must never reuse a QR for a different allocation. Explicit retry release
    // remains the audited way to replace an unresolved attempt.
    const expected = allocations.map(a => ({ order_id: a.orderId, amount_minor: a.amountMinor }))
      .sort((a, b) => a.order_id.localeCompare(b.order_id))
    const result = await this.transaction.query<PaymentRow>(`
      SELECT ${paymentColumns('p')} FROM mbox.payments p
      WHERE tenant_id=$1 AND store_id=$2 AND provider=$3 AND method=$4
        AND status IN ('created','pending') AND retry_released_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM mbox.audit_events h WHERE h.tenant_id=p.tenant_id AND h.store_id=p.store_id
          AND h.object_type='payment' AND h.object_id=p.id::text AND h.action='payment.historical_attempt.held')
        AND currency=$5 AND amount_minor=$6
        AND (order_id=ANY($7::uuid[]) OR EXISTS (
          SELECT 1 FROM mbox.order_payment_allocations a
          WHERE (a.tenant_id,a.store_id,a.batch_id)=(p.tenant_id,p.store_id,p.order_batch_id)
            AND a.order_id=ANY($7::uuid[])))
        AND (CASE WHEN order_id IS NOT NULL THEN jsonb_build_array(
          jsonb_build_object('order_id',order_id,'amount_minor',amount_minor))
          ELSE (SELECT jsonb_agg(jsonb_build_object('order_id',a.order_id,'amount_minor',a.amount_minor) ORDER BY a.order_id)
            FROM mbox.order_payment_allocations a
            WHERE (a.tenant_id,a.store_id,a.batch_id)=(p.tenant_id,p.store_id,p.order_batch_id)) END)=$8::jsonb
      ORDER BY created_at,id LIMIT 1
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, input.provider, input.method,
      currency, allocations.reduce((sum, a) => sum + a.amountMinor, 0),
      allocations.map(a => a.orderId), JSON.stringify(expected)])
    this.reusedOnlineAttempt = result.rows[0] !== undefined
    return result.rows[0] ? mapPayment(result.rows[0]) : null
  }

  async recordManualForActivityRegistration(
    input: Readonly<RecordManualPaymentForActivityRegistrationInput>,
  ): Promise<{ payment: Payment; supersededOnlinePayments: readonly ClosedUnpresentedOnlineActivityPayment[] }> {
    validateManualActivityInput(input)
    const registrationResult = await this.transaction.query<{
      id: string
      service_version: number
      requested_payment_method: string | null
      ticket_payment_expired: boolean
      status: string
      payment_status: string
      payment_id: string | null
      amount_due_minor: string | number
      paid_amount_minor: string | number
      currency: string
      activity_id: string
      activity_package_id: string | null
      party_size: number
      registration_cycle: number
    }>(`
      SELECT id,service_version,requested_payment_method,
        (service_version=4 AND LEAST(payment_due_at,seat_hold_expires_at)<=clock_timestamp()) AS ticket_payment_expired,
        status,payment_status,payment_id,amount_due_minor,paid_amount_minor,currency,
        activity_id,activity_package_id,party_size,registration_cycle
      FROM mbox.community_activity_registrations
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND public_id=$3
      FOR UPDATE
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, input.registrationPublicId])
    const registration = registrationResult.rows[0]
    if (registration === undefined) throw new OrderNotPayableError(input.registrationPublicId, 'activity registration was not found')

    if (registration.ticket_payment_expired)
      throw new OrderNotPayableError(registration.id, '购票单的付款时间已过，请勿收款，请顾客重新选票')
    if (registration.service_version === 4 && registration.requested_payment_method === 'cash' && input.provider !== 'cash')
      throw new OrderNotPayableError(registration.id, '该门票单选择了到店付现金，请核对原单')
    const isRefunded = registration.status === 'refunded' || registration.payment_status === 'refunded'
    if (isRefunded && [3,4].includes(registration.service_version)) throw new OrderNotPayableError(registration.id, '新版套餐退款记录不能重新收款，请新购一份；补偿退款保留原履约')
    const amountMinor = isRefunded
      ? toSafeMinor(registration.paid_amount_minor, 'refunded activity payment')
      : toSafeMinor(registration.amount_due_minor, 'activity amount due')
    if (input.expectedAmountMinor !== undefined && (!Number.isSafeInteger(input.expectedAmountMinor) || input.expectedAmountMinor !== amountMinor)) {
      throw new OrderNotPayableError(registration.id, 'activity amount changed since cashier confirmation')
    }
    if (amountMinor <= 0 || registration.currency.length !== 3) {
      throw new OrderNotPayableError(registration.id, 'activity registration has no collectible balance')
    }
    if (!isRefunded && (registration.status !== 'payment_pending' || registration.payment_status !== 'pending')) {
      throw new OrderNotPayableError(registration.id, 'activity registration is not awaiting payment')
    }

    await this.assertNoUnrefundedHistoricalActivityPayment(
      registration.id,
      registration.registration_cycle,
    )

    const recollection = await new ActivityRecollectionAuthorizationRepository(this.transaction).prepareForPayment({
      activityRegistrationId: registration.id,
      amountMinor,
      currency: registration.currency,
    })
    const supersededOnlinePayments = isRefunded
      ? []
      : await this.closeUnpresentedOnlineActivityPaymentsForManualCollection(
          registration.id,
          input.collectedByEmployeeId,
        )

    // A refund releases activity-package stock. Re-collecting the old price is
    // therefore not enough: the original activity/package capacity and every
    // package component must be held again before a new payment fact exists.
    // This all runs in the same transaction, so any capacity or stock failure
    // leaves both the authorization and registration safely refunded.
    if (isRefunded) await this.reserveActivityRecoveryCapacityAndInventory(registration)

    const reference = requiredEvidenceString(input.evidence, 'receiptReference')
    const inserted = await this.transaction.query<PaymentRow>(`
      INSERT INTO mbox.payments(
        tenant_id,store_id,payable_kind,order_id,activity_registration_id,activity_registration_cycle,public_id,
        provider,provider_transaction_id,method,amount_minor,currency,status,provider_snapshot,succeeded_at
      ) VALUES (
        $1::uuid,$2::uuid,'activity_registration',NULL,$3::uuid,$4,$5,$6,$7,$8,$9::bigint,$10,
        'succeeded',$11::jsonb,clock_timestamp()
      )
      RETURNING ${paymentColumns()}
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      registration.id,
      registration.registration_cycle,
      input.publicId,
      input.provider,
      reference,
      input.method,
      amountMinor,
      registration.currency,
      JSON.stringify(sanitizeProviderSnapshot(input.evidence)),
    ])
    const payment = onePayment(inserted, 'Creating an activity manual payment did not insert exactly one row')
    const linked = await this.transaction.query(`
      UPDATE mbox.community_activity_registrations
      SET payment_id=$4::uuid,status='confirmed',payment_status='paid',
        paid_amount_minor=$5::bigint,amount_due_minor=0,payment_due_at=NULL,
        seat_hold_expires_at=NULL,cancelled_at=NULL,
        updated_at=clock_timestamp()
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
        AND (
          (status='payment_pending' AND payment_status='pending' AND
            (service_version<>4 OR LEAST(payment_due_at,seat_hold_expires_at)>clock_timestamp()))
          OR (status='refunded' AND payment_status='refunded')
        )
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      registration.id,
      payment.id,
      amountMinor,
    ])
    if (linked.rowCount !== 1) throw new OrderNotPayableError(registration.id, 'activity registration changed while collecting')
    if(registration.service_version===4)await this.postTableTicketGifts(registration.id,payment.id)
    else await this.extendPaidActivityPackageReservationToActivityEnd(registration.id, payment.id)
    if (isRefunded) {
      await this.restoreActivityRegistrationContactForRecollection({
        registrationId: registration.id,
        registrationCycle: registration.registration_cycle,
        paymentId: payment.id,
      })
    }
    await new ActivityRecollectionAuthorizationRepository(this.transaction).consume(recollection.authorizationId, payment.id)
    return { payment, supersededOnlinePayments }
  }

  /** Re-acquires the original promised package without creating an order. */
  private async reserveActivityRecoveryCapacityAndInventory(registration: Readonly<{
    id: string
    activity_id: string
    activity_package_id: string | null
    party_size: number
    registration_cycle: number
  }>): Promise<void> {
    const activity = await this.transaction.query<{
      id: string; capacity: number; status: string; ends_at: string; registered_count: string | number
    }>(`
      SELECT activity.id,activity.capacity,activity.status,activity.ends_at::text,
        COALESCE((
          SELECT sum(active_registration.party_size)
          FROM mbox.community_activity_registrations active_registration
          WHERE active_registration.tenant_id=activity.tenant_id AND active_registration.store_id=activity.store_id
            AND active_registration.activity_id=activity.id
            AND active_registration.status IN ('reserved','payment_pending','confirmed','checked_in')
        ),0)::text AS registered_count
      FROM mbox.community_activities activity
      WHERE activity.tenant_id=$1::uuid AND activity.store_id=$2::uuid AND activity.id=$3::uuid
      FOR UPDATE OF activity
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, registration.activity_id])
    const activityRow = activity.rows[0]
    if (activityRow === undefined || !['published', 'full'].includes(activityRow.status)
      || new Date(activityRow.ends_at).getTime() <= Date.now()) {
      throw new ActivityRecollectionAuthorizationConflictError('活动已结束或不再可履约，不能恢复收款')
    }
    if (toSafeMinor(activityRow.registered_count, 'active activity registrations') + registration.party_size > activityRow.capacity) {
      throw new ActivityRecollectionAuthorizationConflictError('活动名额已被后续报名占满，不能恢复收款')
    }
    // `registration_cycle` is part of immutable promotion trigger facts.
    // A corrected cashier collection reopens the same attendance, rather than
    // manufacturing another attendance cycle and breaking those source facts.
    if (registration.activity_package_id === null) return

    const packageResult = await this.transaction.query<{
      id: string; capacity: number; registered_count: string | number
    }>(`
      SELECT package.id,package.capacity,COALESCE((
        SELECT sum(package_registration.party_size)
        FROM mbox.community_activity_registrations package_registration
        WHERE package_registration.tenant_id=package.tenant_id AND package_registration.store_id=package.store_id
          AND package_registration.activity_package_id=package.id
          AND package_registration.status IN ('reserved','payment_pending','confirmed','checked_in')
      ),0)::text AS registered_count
      FROM mbox.community_activity_packages package
      WHERE package.tenant_id=$1::uuid AND package.store_id=$2::uuid
        AND package.id=$3::uuid AND package.activity_id=$4::uuid
      FOR UPDATE OF package
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      registration.activity_package_id,
      registration.activity_id,
    ])
    const packageRow = packageResult.rows[0]
    if (packageRow === undefined) {
      throw new ActivityRecollectionAuthorizationConflictError('原活动套餐已不存在，不能恢复收款')
    }
    if (toSafeMinor(packageRow.registered_count, 'active package registrations') + registration.party_size > packageRow.capacity) {
      throw new ActivityRecollectionAuthorizationConflictError('原活动套餐名额已被后续报名占满，不能恢复收款')
    }

    const components = await this.transaction.query<{
      id: string; inventory_item_id: string; item_name: string; item_status: string; required_quantity: string
    }>(`
      SELECT component.id,component.inventory_item_id,item.name AS item_name,item.status AS item_status,
        (component.quantity * CASE WHEN component.per_participant THEN $4::numeric ELSE 1::numeric END)::text
          AS required_quantity
      FROM mbox.community_activity_package_components component
      JOIN mbox.inventory_items item
        ON item.tenant_id=component.tenant_id AND item.store_id=component.store_id
       AND item.id=component.inventory_item_id
      WHERE component.tenant_id=$1::uuid AND component.store_id=$2::uuid
        AND component.activity_package_id=$3::uuid
      ORDER BY component.inventory_item_id,component.id
      FOR KEY SHARE OF component,item
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      registration.activity_package_id,
      registration.party_size,
    ])
    for (const component of components.rows) {
      if (component.item_status !== 'active') {
        throw new ActivityRecollectionAuthorizationConflictError(`套餐物料“${component.item_name}”当前不可用，不能恢复收款`)
      }
      await this.transaction.query(`
        INSERT INTO mbox.inventory_balances(tenant_id,store_id,inventory_item_id)
        VALUES($1::uuid,$2::uuid,$3::uuid)
        ON CONFLICT(tenant_id,store_id,inventory_item_id) DO NOTHING
      `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, component.inventory_item_id])
      const held = await this.transaction.query(`
        UPDATE mbox.inventory_balances
        SET reserved_quantity=reserved_quantity+$4::numeric,updated_at=clock_timestamp()
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND inventory_item_id=$3::uuid
          AND on_hand_quantity-reserved_quantity>=$4::numeric
      `, [
        this.transaction.scope.tenantId,
        this.transaction.scope.storeId,
        component.inventory_item_id,
        component.required_quantity,
      ])
      if (held.rowCount !== 1) {
        throw new ActivityRecollectionAuthorizationConflictError(`套餐物料“${component.item_name}”库存不足，不能恢复收款`)
      }
      const reservation = await this.transaction.query<{ id: string }>(`
        INSERT INTO mbox.community_activity_package_inventory_reservations(
          tenant_id,store_id,registration_id,registration_cycle,package_component_id,
          inventory_item_id,quantity,status,expires_at
        ) VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5::uuid,$6::uuid,$7::numeric,'reserved',$8::timestamptz)
        ON CONFLICT(tenant_id,store_id,registration_id,registration_cycle,package_component_id)
        DO UPDATE SET
          inventory_item_id=EXCLUDED.inventory_item_id,quantity=EXCLUDED.quantity,
          status='reserved',expires_at=EXCLUDED.expires_at,movement_id=NULL,
          release_reason=NULL,released_at=NULL,consumed_at=NULL,updated_at=clock_timestamp()
        WHERE mbox.community_activity_package_inventory_reservations.status='released'
        RETURNING id
      `, [
        this.transaction.scope.tenantId,
        this.transaction.scope.storeId,
        registration.id,
        registration.registration_cycle,
        component.id,
        component.inventory_item_id,
        component.required_quantity,
        activityRow.ends_at,
      ])
      if (reservation.rowCount !== 1) {
        throw new ActivityRecollectionAuthorizationConflictError('原活动套餐库存预留状态异常，不能恢复收款')
      }
    }
  }

  /**
   * Refund processing deliberately inactivates the old-cycle contact purpose.
   * A confirmed recollection keeps the original attendance cycle, because that
   * cycle is referenced by immutable promotion facts. Restore the same
   * protected customer evidence as the next governed contact version; we never
   * expose or accept contact fields from the cashier request.
   */
  private async restoreActivityRegistrationContactForRecollection(input: Readonly<{
    registrationId: string
    registrationCycle: number
    paymentId: string
  }>): Promise<void> {
    const copied = await this.transaction.query<{ id: string }>(`
      WITH prior AS (
        SELECT contact.*
        FROM mbox.community_activity_registration_contact_versions contact
        WHERE contact.tenant_id=$1::uuid AND contact.store_id=$2::uuid
          AND contact.registration_id=$3::uuid AND contact.registration_cycle=$4
          AND contact.status='inactive'
        ORDER BY contact.version DESC,contact.id DESC LIMIT 1
        FOR SHARE
      )
      INSERT INTO mbox.community_activity_registration_contact_versions(
        tenant_id,store_id,public_id,registration_id,registration_cycle,version,status,
        supersedes_contact_version_id,contact_type,contact_hash,encrypted_contact,
        encryption_key_id,masked_contact,contact_source,created_by_customer_id,
        idempotency_key,request_sha256,captured_at
      )
      SELECT $1::uuid,$2::uuid,$5,$3::uuid,$4,prior.version+1,'active',
        prior.id,prior.contact_type,prior.contact_hash,prior.encrypted_contact,
        prior.encryption_key_id,prior.masked_contact,prior.contact_source,prior.created_by_customer_id,
        $6,prior.request_sha256,clock_timestamp()
      FROM prior
      RETURNING id
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      input.registrationId,
      input.registrationCycle,
      `ACV${randomUUID().replaceAll('-', '').toUpperCase()}`,
      `activity-recollect-${input.paymentId}`,
    ])
    if (copied.rowCount !== 1) {
      throw new ActivityRecollectionAuthorizationConflictError('原报名联系方式证据不可恢复，不能确认重新收款')
    }
  }

  private async closeUnpresentedOnlineActivityPaymentsForManualCollection(
    activityRegistrationId: string,
    employeeId: string,
  ): Promise<ClosedUnpresentedOnlineActivityPayment[]> {
    const selected = await this.transaction.query<PendingOnlinePaymentRow>(`
      SELECT payment.id,payment.public_id,payment.provider,payment.provider_transaction_id,
        provider_action.state AS provider_action_state,
        (payment.provider_snapshot ? 'providerOrderCreatedAt' OR payment.provider_snapshot ? 'providerOrderId')
          AS provider_order_created
      FROM mbox.payments payment
      LEFT JOIN mbox.payment_provider_actions provider_action
        ON provider_action.tenant_id=payment.tenant_id AND provider_action.store_id=payment.store_id
       AND provider_action.payment_id=payment.id
      WHERE payment.tenant_id=$1::uuid AND payment.store_id=$2::uuid
        AND payment.activity_registration_id=$3::uuid
        AND payment.provider IN ('wechat','postar') AND payment.status IN ('created','pending')
      ORDER BY payment.created_at,payment.id FOR UPDATE OF payment
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, activityRegistrationId])
    if (selected.rows.length === 0) return []
    const unsafe = selected.rows.find((payment) => (
      payment.provider_transaction_id !== null || payment.provider_order_created
      || payment.provider_action_state !== null
    ))
    if (unsafe !== undefined) {
      throw new OrderNotPayableError(activityRegistrationId, 'activity payment has a provider action; query or close it before manual collection')
    }
    const ids = selected.rows.map((payment) => payment.id)
    const closed = await this.transaction.query(`
      UPDATE mbox.payments
      SET status='closed',provider_snapshot=provider_snapshot || jsonb_build_object(
        'providerStatus','closed','closeReason','replaced_by_manual_activity_collection_before_provider_submission',
        'closedByEmployeeId',$4::uuid,'closedAt',clock_timestamp()::text
      ),updated_at=clock_timestamp()
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=ANY($3::uuid[])
        AND status IN ('created','pending')
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, ids, employeeId])
    if (closed.rowCount !== ids.length) {
      throw new OrderNotPayableError(activityRegistrationId, 'activity online payment changed while switching to manual collection')
    }
    return selected.rows.map((payment) => ({
      id: payment.id,
      publicId: payment.public_id,
      provider: payment.provider,
      activityRegistrationId,
    }))
  }

  async createForActivityRegistration(
    input: Readonly<CreatePaymentForActivityRegistrationInput>,
  ): Promise<Payment> {
    nonBlank('activityRegistrationId', input.activityRegistrationId)
    if (input.publicId.length < 8 || input.publicId.length > 128) {
      throw new TypeError('publicId must contain between 8 and 128 characters')
    }
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
      throw new TypeError('activity payment amount must be a positive safe integer')
    }
    if (!/^[A-Z]{3}$/.test(input.currency)) throw new TypeError('activity payment currency is invalid')
    const registration = await this.transaction.query<{
      id: string; amount_due_minor: string | number; currency: string; status: string; payment_id: string | null; registration_cycle: number
    }>(`
      SELECT id, amount_due_minor, currency, status, payment_id, registration_cycle
      FROM mbox.community_activity_registrations
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND requested_payment_method IS DISTINCT FROM 'cash'
      FOR UPDATE
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, input.activityRegistrationId])
    const row = registration.rows[0]
    if (row === undefined || row.status !== 'payment_pending' || row.payment_id !== null) {
      throw new OrderNotPayableError(input.activityRegistrationId, 'activity registration is not awaiting a new payment')
    }
    if (toSafeMinor(row.amount_due_minor, 'activity amount due') !== input.amountMinor
      || row.currency !== input.currency) {
      throw new OrderNotPayableError(input.activityRegistrationId, 'activity amount or currency changed')
    }
    await this.assertNoUnrefundedHistoricalActivityPayment(row.id, row.registration_cycle)
    const inserted = await this.transaction.query<PaymentRow>(`
      INSERT INTO mbox.payments (
        tenant_id, store_id, payable_kind, order_id, activity_registration_id, activity_registration_cycle,
        public_id, provider, method, amount_minor, currency, status, provider_snapshot
      ) VALUES (
        $1::uuid, $2::uuid, 'activity_registration', NULL, $3::uuid, $4,
        $5, 'postar', $6, $7::bigint, $8, 'pending',
        jsonb_build_object('source', 'community_activity_registration')
      )
      RETURNING ${paymentColumns()}
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      input.activityRegistrationId,
      row.registration_cycle,
      input.publicId,
      input.method,
      input.amountMinor,
      input.currency,
    ])
    const payment = onePayment(inserted, 'Creating an activity payment did not insert exactly one row')
    const linked = await this.transaction.query(`
      UPDATE mbox.community_activity_registrations
      SET payment_id=$4::uuid, updated_at=clock_timestamp()
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
        AND status='payment_pending' AND payment_status='pending' AND payment_id IS NULL
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, input.activityRegistrationId, payment.id])
    if (linked.rowCount !== 1) throw new Error('Activity registration lost its payment link transition')
    return payment
  }

  /**
   * Do not infer that an older cycle is harmless just because the current
   * registration points at a newer payment.  A late signed success is a real
   * collection until its refund has completed; legacy rows whose cycle cannot
   * be proven during migration are deliberately handled the same way.
   */
  async assertNoUnrefundedHistoricalActivityPayment(
    registrationId: string,
    currentRegistrationCycle: number,
  ): Promise<void> {
    // Cycle one cannot have a prior collection for this registration.  Apart
    // from avoiding an unnecessary lock, this keeps the guard focused on the
    // only lifecycle in which an older payment can be mistaken for a current
    // one: a reopened registration.
    const unposted = await this.transaction.query(`SELECT 1 FROM mbox.payments payment
      WHERE payment.tenant_id=$1 AND payment.store_id=$2 AND payment.activity_registration_id=$3
        AND ${unpostedCaptureSql} LIMIT 1`, [this.transaction.scope.tenantId, this.transaction.scope.storeId, registrationId])
    if (unposted.rowCount) throw new PaymentCapturePendingError()
    if (currentRegistrationCycle <= 1) return
    const unresolved = await this.transaction.query<{ id: string }>(`
      SELECT payment.id
      FROM mbox.payments payment
      WHERE payment.tenant_id=$1::uuid AND payment.store_id=$2::uuid
        AND payment.activity_registration_id=$3::uuid
        AND payment.status IN ('succeeded','partially_refunded')
        AND (
          payment.activity_registration_cycle IS NULL
          OR payment.activity_registration_cycle<$4::integer
        )
        AND COALESCE((
          SELECT SUM(refund.amount_minor)
          FROM mbox.refunds refund
          WHERE refund.tenant_id=payment.tenant_id AND refund.store_id=payment.store_id
            AND refund.payment_id=payment.id AND refund.status='succeeded'
        ), 0) < payment.amount_minor
      LIMIT 1
      FOR UPDATE OF payment
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      registrationId,
      currentRegistrationCycle,
    ])
    if (unresolved.rows[0] !== undefined) {
      throw new ActivityPaymentLateSuccessRefundRequiredError(registrationId)
    }
  }

  async applySucceededCallback(
    input: Readonly<ApplyPaymentCallbackInput>,
  ): Promise<PaymentCallbackApplication> {
    validateCallbackInput(input)
    const paymentOrder = await this.transaction.query<{
      id: string; prepaid_table_session_id?:string|null; order_batch_id?:string|null; payable_kind: Payment['payableKind']; order_id: string | null; activity_registration_id: string | null
    }>(`
      SELECT id, payable_kind, order_batch_id, order_id, activity_registration_id, (to_jsonb(payments)->>'prepaid_table_session_id') AS prepaid_table_session_id
      FROM mbox.payments
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND public_id = $3
        AND provider = $4
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      input.paymentPublicId,
      input.provider,
    ])
    const reference = paymentOrder.rows[0]
    const paymentId = reference?.id
    if (reference === undefined || paymentId === undefined) {
      throw new PaymentNotFoundError(input.paymentPublicId)
    }
    await this.lockPayable(reference)
    const selected = await this.transaction.query<PaymentRow>(`
      SELECT ${paymentColumns()}
      FROM mbox.payments
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND id = $3::uuid
      FOR UPDATE
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, paymentId])
    const payment = selected.rows[0]
    if (payment === undefined) throw new PaymentNotFoundError(input.paymentPublicId)
    verifyCallback(payment, input)
    if (CAPTURED_PAYMENT_STATUSES.includes(payment.status)) {
      return { payment: await this.enrichSettlementChannel(payment, input.settlementChannel), applied: false }
    }
    if (payment.status === 'failed' && !(await this.isVerifiedGuestFailure(payment))) {
      throw new PaymentTransitionError(payment.id, payment.status)
    }

    const updated = await this.transaction.query<PaymentRow>(`
      UPDATE mbox.payments
      SET status = 'succeeded',
          provider_transaction_id = $4,
          provider_snapshot = provider_snapshot || $5::jsonb,
          succeeded_at = COALESCE($6::timestamptz, clock_timestamp()),
          settlement_channel = COALESCE(settlement_channel, $7),
          updated_at = clock_timestamp()
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND id = $3::uuid
        -- A signed callback received after a successful remote close is an
        -- exceptional late capture, but it is still a real financial fact.
        -- Never throw it away: record it, reconcile it, and let the normal
        -- refund/over-collection workflow handle any replacement collection.
        AND status IN ('created', 'pending', 'closed', 'failed')
      RETURNING ${paymentColumns()}
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      payment.id,
      input.providerTransactionId,
      JSON.stringify(sanitizeProviderSnapshot({
        ...input.providerSnapshot,
        ...(payment.status === 'closed' ? { lateSuccessAfterClose: true } : {}),
      })),
      input.succeededAt ?? null,
      input.settlementChannel ?? null,
    ])
    return {
      payment: onePayment(updated, `Payment ${payment.id} lost its callback transition`),
      applied: true,
    }
  }

  async applyProviderQueryResult(
    input: Readonly<ApplyPaymentQueryResultInput>,
  ): Promise<PaymentCallbackApplication> {
    validateCallbackInput(input)
    const paymentOrder = await this.transaction.query<{
      id: string; prepaid_table_session_id?:string|null; order_batch_id?:string|null; payable_kind: Payment['payableKind']; order_id: string | null; activity_registration_id: string | null
    }>(`
      SELECT id, payable_kind, order_batch_id, order_id, activity_registration_id, (to_jsonb(payments)->>'prepaid_table_session_id') AS prepaid_table_session_id
      FROM mbox.payments
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid
        AND public_id = $3 AND provider = $4
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      input.paymentPublicId,
      input.provider,
    ])
    const reference = paymentOrder.rows[0]
    const paymentId = reference?.id
    if (reference === undefined || paymentId === undefined) {
      throw new PaymentNotFoundError(input.paymentPublicId)
    }
    await this.lockPayable(reference)
    const selected = await this.transaction.query<PaymentRow>(`
      SELECT ${paymentColumns()}
      FROM mbox.payments
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND id = $3::uuid
      FOR UPDATE
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, paymentId])
    const stored = selected.rows[0]
    if (stored === undefined) throw new PaymentNotFoundError(input.paymentPublicId)
    verifyCallback(stored, input)
    if (CAPTURED_PAYMENT_STATUSES.includes(stored.status)) {
      return { payment: await this.enrichSettlementChannel(stored, input.settlementChannel), applied: false }
    }

    // The observation writer takes a SHARE lock on this receipt. Re-read its evidence
    // after acquiring FOR UPDATE so an older negative query cannot win during posting.
    if (input.status !== 'succeeded' && await this.hasVerifiedReceipt(paymentId)) {
      return { payment: mapPayment(stored), applied: false }
    }

    const nextStatus: PaymentStatus = input.status === 'succeeded'
      ? 'succeeded'
      : input.status === 'failed'
        ? 'failed'
        : input.status === 'closed'
          ? 'closed'
          : 'pending'
    if (stored.status === 'failed' || stored.status === 'closed') {
      if (nextStatus === 'succeeded' && (stored.status === 'closed' || await this.isVerifiedGuestFailure(stored))) {
        // A bound provider result wins over a previously accepted close. This
        // is rare, but rejecting it would lose a confirmed collection and can
        // leave a re-opened registration/order with an invisible overpayment.
      } else if (stored.status !== nextStatus) {
        throw new PaymentTransitionError(stored.id, stored.status)
      } else {
        return { payment: mapPayment(stored), applied: false }
      }
    }
    const snapshot = sanitizeProviderSnapshot({
      ...input.providerSnapshot,
      providerStatus: input.status,
      queryObservedAt: input.succeededAt ?? null,
      ...(stored.status === 'closed' && nextStatus === 'succeeded'
        ? { lateSuccessAfterClose: true }
        : {}),
    })
    const updated = await this.transaction.query<PaymentRow>(`
      UPDATE mbox.payments
      SET status = $4,
          provider_transaction_id = $5,
          provider_snapshot = provider_snapshot || $6::jsonb,
          succeeded_at = CASE
            WHEN $4 = 'succeeded' THEN COALESCE($7::timestamptz, clock_timestamp())
            ELSE succeeded_at
          END,
          settlement_channel = COALESCE(settlement_channel, $8),
          updated_at = clock_timestamp()
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND id = $3::uuid
        AND status IN ('created', 'pending', 'closed', 'failed')
      RETURNING ${paymentColumns()}
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      stored.id,
      nextStatus,
      input.providerTransactionId,
      JSON.stringify(snapshot),
      input.succeededAt ?? null,
      input.settlementChannel ?? null,
    ])
    const payment = onePayment(updated, `Payment ${stored.id} lost its provider query transition`)
    if (nextStatus === 'succeeded') {
      await this.consumeProviderAction(payment.id)
    } else if (nextStatus === 'failed' || nextStatus === 'closed') {
      await this.transaction.query(`
        UPDATE mbox.payment_provider_actions
        SET state = 'failed', ciphertext = NULL, nonce = NULL, auth_tag = NULL,
            last_error_code = $4, updated_at = clock_timestamp()
        WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND payment_id = $3::uuid
          AND state IN ('creating', 'ready', 'unknown')
      `, [
        this.transaction.scope.tenantId,
        this.transaction.scope.storeId,
        payment.id,
        `provider-query:${input.status}`,
      ])
    }
    return { payment, applied: true }
  }

  async hasSettledConsumption(orderId:string):Promise<boolean> {
    const result=await this.transaction.query<{settled:boolean}>(
      'SELECT mbox.order_consumption_settled($1::uuid,$2::uuid,$3::uuid) AS settled',
      [this.transaction.scope.tenantId,this.transaction.scope.storeId,orderId])
    return result.rows[0]?.settled===true
  }

  async consumeProviderAction(paymentId: string): Promise<void> {
    await this.transaction.query(`
      UPDATE mbox.payment_provider_actions
      SET state = 'consumed', ciphertext = NULL, nonce = NULL, auth_tag = NULL,
          consumed_at = COALESCE(consumed_at, clock_timestamp()),
          last_error_code = NULL, updated_at = clock_timestamp()
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND payment_id = $3::uuid
        AND state IN ('creating', 'ready', 'unknown', 'failed', 'consumed')
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, paymentId])
  }

  private async enrichSettlementChannel(
    payment: PaymentRow,
    settlementChannel: AuthoritativeSettlementChannel | undefined,
  ): Promise<Payment> {
    if (settlementChannel === undefined || payment.settlement_channel !== null) return mapPayment(payment)
    const updated = await this.transaction.query<PaymentRow>(`
      UPDATE mbox.payments
      SET settlement_channel=$4, updated_at=clock_timestamp()
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
        AND settlement_channel IS NULL
      RETURNING ${paymentColumns()}
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      payment.id,
      settlementChannel,
    ])
    return onePayment(updated, `Payment ${payment.id} lost its settlement-channel enrichment`)
  }

  async syncOrderPaymentStatus(orderId: string): Promise<string> {
    const order = await this.lockOrder(orderId)
    const settlement = await this.readSettlement(order.id)
    const total = (await readCarryoverDebt(this.transaction,order.id))?.receivableMinor??effectiveOrderTotal(order, settlement)
    const grossPaid = toSafeMinor(settlement.gross_paid_minor, 'gross paid')
    const refunded = toSafeMinor(settlement.refunded_minor, 'refunded')
    const netPaid = grossPaid - refunded
    // A full goods return can reduce both net receipts and the current receivable to zero.
    // Funds-only corrections retain the settled order. Closed tables retain their original operating history.
    const fullReturnAtZero = total === 0 && Number(order.total_amount_minor) > 0 && refunded > 0 && netPaid === 0 && (await this.transaction.query(`
      SELECT 1 FROM mbox.table_sessions session
      WHERE (session.tenant_id,session.store_id,session.id)=($1,$2,$3) AND session.status<>'closed'
        AND EXISTS (SELECT 1 FROM mbox.order_refund_facts fact JOIN mbox.refunds refund
          ON (refund.tenant_id,refund.store_id,refund.id)=(fact.tenant_id,fact.store_id,fact.id)
          WHERE (fact.tenant_id,fact.store_id,fact.order_id)=($1,$2,$4)
            AND fact.status='succeeded' AND (refund.purpose IS NULL OR refund.purpose='return_goods')
          HAVING sum(fact.amount_minor)>=$5::bigint)
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, order.table_session_id, order.id, order.total_amount_minor])).rowCount === 1
    const paymentStatus = netPaid >= total && !fullReturnAtZero
        ? 'paid'
        : refunded > 0 && netPaid <= 0
          ? 'refunded'
          : refunded > 0
            ? 'partially_refunded'
            : netPaid > 0
              ? 'partially_paid'
              : 'unpaid'

    const updated = await this.transaction.query<{ payment_status: string }>(`
      UPDATE mbox.orders
      SET payment_status = $4
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND id = $3::uuid
      RETURNING payment_status
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, order.id, paymentStatus])
    const row = updated.rows[0]
    if (updated.rowCount !== 1 || row === undefined) {
      throw new Error(`Order ${order.id} payment status was not updated`)
    }
    return row.payment_status
  }

  private async postTableTicketGifts(registrationId:string,paymentId:string){
        // Payment and tickets survive a gift failure. The original payment fact is retried by the promotion worker.
        await this.transaction.query('SAVEPOINT table_ticket_gift')
        try{
          const control=await new LoyaltyOperationalControlRepository(this.transaction).state('points_accrual',true)
          if(control.state!=='paused')await creditTableTicketGifts(this.transaction,registrationId,paymentId)
        }catch{
          await this.transaction.query('ROLLBACK TO SAVEPOINT table_ticket_gift')
        }
        await this.transaction.query('RELEASE SAVEPOINT table_ticket_gift')
  }

  async syncActivityRegistrationPaymentStatus(payment: Readonly<Pick<Payment,
    'payableKind' | 'activityRegistrationId' | 'id' | 'amountMinor' | 'succeededAt' | 'status'>>): Promise<void> {
    if(payment.payableKind==='table_prepayment')return
    if (payment.payableKind !== 'activity_registration' || payment.activityRegistrationId === null) {
      throw new TypeError('payment does not target an activity registration')
    }
    if (payment.status === 'succeeded' || payment.status === 'partially_refunded') {
      // A late callback is not a late payment. Compare the verified channel time
      // with the original held deadline, and keep real funds even when fulfilment is no longer valid.
      const service = (await this.transaction.query<{status:string;service_version:number;lost_desk:boolean;deadline:string|null}>(`
        SELECT r.status,r.service_version,EXISTS (
          SELECT 1 FROM mbox.table_ticket_purchases p JOIN mbox.table_ticket_offers o ON o.id=p.offer_id
          WHERE (p.tenant_id,p.store_id,p.registration_id)=(r.tenant_id,r.store_id,r.id)
            AND o.draft_table_ids IS NOT NULL AND NOT o.allow_waitlist AND r.status='payment_pending'
            AND r.refund_policy_snapshot->>'inventoryMode' IS DISTINCT FROM 'quota'
            AND p.quantity<>(SELECT count(*) FROM (
              SELECT l.id FROM mbox.reservation_table_locks l WHERE (l.tenant_id,l.store_id)=(p.tenant_id,p.store_id)
                AND ((l.id=p.original_lock_id AND l.status='confirmed') OR (l.status='held' AND EXISTS (
                  SELECT 1 FROM mbox.scoped_ticket_hold_identity h
                  WHERE (h.tenant_id,h.store_id,h.registration_id,h.reservation_lock_id)=(p.tenant_id,p.store_id,p.registration_id,l.id))))
              ORDER BY l.id FOR UPDATE OF l) retained)
        ) AS lost_desk,LEAST(r.payment_due_at,(SELECT action.expires_at FROM mbox.payment_provider_actions action
          WHERE action.tenant_id=r.tenant_id AND action.store_id=r.store_id AND action.payment_id=$4 LIMIT 1))::text deadline
        FROM mbox.community_activity_registrations r WHERE r.tenant_id=$1 AND r.store_id=$2 AND r.id=$3
          AND r.payment_id=$4 AND r.service_version IN(3,4) FOR UPDATE OF r`,
        [this.transaction.scope.tenantId,this.transaction.scope.storeId,payment.activityRegistrationId,payment.id])).rows[0];
      if(service && (service.lost_desk || service.status==='cancelled' || (service.status==='payment_pending' && service.deadline!==null
        && Date.parse(payment.succeededAt??new Date().toISOString())>=Date.parse(service.deadline)))){
        await this.transaction.query(`UPDATE mbox.community_activity_registrations SET status='cancelled',payment_status='paid',
          paid_amount_minor=LEAST(fee_amount_minor,$4::bigint),amount_due_minor=0,cancelled_at=COALESCE(cancelled_at,clock_timestamp()),
          payment_due_at=NULL,seat_hold_expires_at=NULL WHERE tenant_id=$1 AND store_id=$2 AND id=$3`,
          [this.transaction.scope.tenantId,this.transaction.scope.storeId,payment.activityRegistrationId,payment.amountMinor]);
        await this.transaction.query(`UPDATE mbox.payments SET provider_snapshot=provider_snapshot||'{"activityLateCaptureRefundRequired":true}'::jsonb
          WHERE tenant_id=$1 AND store_id=$2 AND id=$3`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,payment.id]);
        return;
      }
      const updated = await this.transaction.query(`
        UPDATE mbox.community_activity_registrations
        SET status='confirmed', payment_status='paid',
          paid_amount_minor=LEAST(fee_amount_minor, $4::bigint), amount_due_minor=0,
          payment_due_at=NULL, seat_hold_expires_at=NULL, updated_at=clock_timestamp()
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
          AND status='payment_pending' AND payment_status='pending' AND payment_id=$5::uuid
      `, [
        this.transaction.scope.tenantId,
        this.transaction.scope.storeId,
        payment.activityRegistrationId,
        payment.amountMinor,
        payment.id,
      ])
      if (updated.rowCount !== 1) {
        const current = await this.transaction.query<{
          status: string
          payment_status: string
          payment_id: string | null
        }>(`
          SELECT status,payment_status,payment_id::text
          FROM mbox.community_activity_registrations
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
        `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, payment.activityRegistrationId])
        // A provider can exceptionally deliver a signed success after M-BOX
        // accepted a remote close and the customer reopened the same
        // registration.  The old collection must be reconciled, but it must
        // not overwrite the newer registration/payment link.  The payment
        // outcome makes that fact visible for refund/over-collection review.
        if (current.rows[0]?.payment_id !== payment.id || current.rows[0]?.status !== 'payment_pending') return
        if (current.rows[0]?.payment_status !== 'paid') {
          throw new Error('Activity registration lost its payment confirmation transition')
        }
      }
      if(service?.service_version===4){
        await this.postTableTicketGifts(payment.activityRegistrationId,payment.id)
        return
      }
      await this.extendPaidActivityPackageReservationToActivityEnd(payment.activityRegistrationId, payment.id)
      await new ActivityServiceRepository(this.transaction).dispatchPaidAddon(payment.activityRegistrationId)
      return
    }
    if (payment.status === 'failed' || payment.status === 'closed') {
      await this.transaction.query(`
        UPDATE mbox.community_activity_registrations
        SET status='cancelled', payment_status='expired', amount_due_minor=0,
          payment_due_at=NULL, seat_hold_expires_at=NULL,
          cancelled_at=COALESCE(cancelled_at, clock_timestamp()), updated_at=clock_timestamp()
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
          AND status='payment_pending' AND payment_status='pending' AND payment_id=$4::uuid
      `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, payment.activityRegistrationId, payment.id])
    }
  }

  async syncActivityRegistrationRefundStatus(paymentId: string): Promise<void> {
    const result = await this.transaction.query<{activity_registration_id:string|null;status:PaymentStatus}>(`
      SELECT activity_registration_id,status FROM mbox.payments
      WHERE tenant_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE`,
      [this.transaction.scope.tenantId,this.transaction.scope.storeId,paymentId])
    const payment = result.rows[0]
    if (!payment?.activity_registration_id && (await this.transaction.query<{ok:boolean}>("SELECT payable_kind='table_prepayment' ok FROM mbox.payments WHERE tenant_id=$1 AND store_id=$2 AND id=$3",[this.transaction.scope.tenantId,this.transaction.scope.storeId,paymentId])).rows[0]?.ok)return
    if (!payment?.activity_registration_id) throw new TypeError('payment does not target an activity registration')
    if (!['partially_refunded','refunded'].includes(payment.status)) return
    const compensation = (await this.transaction.query<{activity_disposition:string}>(`
      SELECT activity_disposition FROM mbox.refunds WHERE tenant_id=$1 AND store_id=$2 AND payment_id=$3
        AND status='succeeded' AND activity_disposition IS NOT NULL
      ORDER BY completed_at DESC,id DESC LIMIT 1`,
      [this.transaction.scope.tenantId,this.transaction.scope.storeId,paymentId])).rows[0]
    if (compensation) {
      // Keep the original reserved seats and immutable admission/production facts. Only money was returned.
      await this.transaction.query(`UPDATE mbox.community_activity_registrations
        SET service_refund_disposition=$5,payment_status=CASE WHEN $6='refunded' THEN 'refunded' ELSE 'paid' END,
          amount_due_minor=0,updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND payment_id=$4 AND service_version=3`,
        [this.transaction.scope.tenantId,this.transaction.scope.storeId,payment.activity_registration_id,paymentId,compensation.activity_disposition,payment.status])
      return
    }
    if (payment.status !== 'refunded') return
    await this.transaction.query(`UPDATE mbox.community_activity_registrations
      SET status='refunded',payment_status='refunded',amount_due_minor=0,
        cancelled_at=COALESCE(cancelled_at,clock_timestamp()),updated_at=clock_timestamp()
      WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND payment_id=$4 AND payment_status='paid'`,
      [this.transaction.scope.tenantId,this.transaction.scope.storeId,payment.activity_registration_id,paymentId])
  }

  /**
   * A pending registration's package stock follows its payment deadline. Once
   * paid, the same stock must remain held through the activity's fulfilment
   * window. Terminal or refund-in-flight reservations are deliberately left
   * untouched; their own workflow remains the only authority to release them.
   */
  private async extendPaidActivityPackageReservationToActivityEnd(
    registrationId: string,
    paymentId: string,
  ): Promise<void> {
    await this.transaction.query(`
      UPDATE mbox.community_activity_package_inventory_reservations reservation
      SET expires_at=activity.ends_at,updated_at=clock_timestamp()
      FROM mbox.community_activity_registrations registration
      JOIN mbox.community_activities activity
        ON activity.tenant_id=registration.tenant_id AND activity.store_id=registration.store_id
       AND activity.id=registration.activity_id
      WHERE reservation.tenant_id=$1::uuid AND reservation.store_id=$2::uuid
        AND reservation.registration_id=registration.id
        AND reservation.registration_cycle=registration.registration_cycle
        AND reservation.status='reserved'
        AND reservation.expires_at<activity.ends_at
        AND registration.id=$3::uuid AND registration.payment_id=$4::uuid
        AND registration.status='confirmed' AND registration.payment_status='paid'
        AND activity.ends_at>clock_timestamp()
        AND NOT EXISTS (
          SELECT 1 FROM mbox.refunds refund
          WHERE refund.tenant_id=registration.tenant_id AND refund.store_id=registration.store_id
            AND refund.payment_id=registration.payment_id
            AND refund.status IN ('requested','approved','processing')
        )
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      registrationId,
      paymentId,
    ])
  }

  private async lockPayable(reference: Readonly<{
    prepaid_table_session_id?:string|null; order_batch_id?:string|null; payable_kind: Payment['payableKind']; order_id: string | null; activity_registration_id: string | null
  }>): Promise<void> {
    if(reference.payable_kind==='table_prepayment'&&reference.prepaid_table_session_id){
      const locked=await this.transaction.query('SELECT id FROM mbox.table_sessions WHERE tenant_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE',[this.transaction.scope.tenantId,this.transaction.scope.storeId,reference.prepaid_table_session_id])
      if(locked.rowCount!==1)throw new PaymentNotFoundError('prepayment session missing')
      return
    }
    if(reference.payable_kind==='order_batch'&&reference.order_batch_id){
      // Staff recovery and table operations lock the session before orders.
      // Provider results must use that order too: syncing payment_status later
      // takes the closure-fact session lock inside the database trigger.
      const session=await this.transaction.query<{id:string}>(`SELECT session.id FROM mbox.order_payment_batches batch
        JOIN mbox.table_sessions session ON (session.tenant_id,session.store_id,session.id)=(batch.tenant_id,batch.store_id,batch.table_session_id)
        WHERE batch.tenant_id=$1 AND batch.store_id=$2 AND batch.id=$3 FOR UPDATE OF session`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,reference.order_batch_id])
      if(session.rowCount!==1)throw new PaymentNotFoundError('batch session missing')
      const locked=await this.transaction.query<{id:string;table_session_id:string}>(`SELECT o.id,o.table_session_id FROM mbox.orders o JOIN mbox.order_payment_allocations a ON a.tenant_id=o.tenant_id AND a.store_id=o.store_id AND a.order_id=o.id WHERE a.tenant_id=$1 AND a.store_id=$2 AND a.batch_id=$3 ORDER BY o.id FOR UPDATE OF o`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,reference.order_batch_id])
      if(!locked.rowCount)throw new PaymentNotFoundError('batch allocation missing')
      if(locked.rows.some(order=>!session.rows.some(row=>row.id===order.table_session_id)))throw new OrderNotPayableError(reference.order_batch_id,'order table changed; retry the verified payment result')
      return
    }
    if (reference.payable_kind === 'order' && reference.order_id !== null) {
      // Provider callbacks have no employee access pre-lock. Keep the same
      // parent-first order as refunds, closure and the batch path above.
      await this.lockReceiptOrder(reference.order_id)
      return
    }
    if (reference.payable_kind === 'activity_registration' && reference.activity_registration_id !== null) {
      const locked = await this.transaction.query(`
        SELECT id FROM mbox.community_activity_registrations
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid FOR UPDATE
      `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, reference.activity_registration_id])
      if (locked.rowCount !== 1) throw new PaymentNotFoundError(reference.activity_registration_id)
      return
    }
    throw new PaymentNotFoundError('invalid payable target')
  }

  private async lockReceiptOrder(orderId: string): Promise<OrderRow> {
    const session = await this.transaction.query<{id:string}>(`SELECT session.id
      FROM mbox.orders original JOIN mbox.table_sessions session
        ON (session.tenant_id,session.store_id,session.id)=(original.tenant_id,original.store_id,original.table_session_id)
      WHERE original.tenant_id=$1 AND original.store_id=$2 AND original.id=$3
      FOR SHARE OF session`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,orderId])
    if(session.rowCount!==1)throw new PaymentNotFoundError('order session missing')
    const order=await this.lockOrder(orderId)
    if(order.table_session_id!==session.rows[0]!.id)throw new OrderNotPayableError(orderId,'order table changed; retry the verified payment result')
    return order
  }

  private async lockOrder(orderId: string): Promise<OrderRow> {
    const result = await this.transaction.query<OrderRow>(`
      SELECT id, table_session_id, total_amount_minor, currency, status,
        ${ticketDiningAvailableSql} AS ticket_dining_available,to_regprocedure('mbox.ticket_dining_attention(uuid,uuid,uuid[])') IS NOT NULL AS ticket_dining_review_available,
        ${orderHasPendingTableCreditSql} AS pending_table_credit
      FROM mbox.orders
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND id = $3::uuid
      FOR UPDATE
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, orderId])
    const row = result.rows[0]
    if (row === undefined) throw new OrderNotPayableError(orderId, 'order was not found')
    return row
  }

  private async assertOrderAccess(
    order: Readonly<OrderRow>,
    principal: Readonly<CreatePaymentForOrderInput['principal']>,
  ): Promise<void> {
    if (principal.type === 'employee') return
    if (order.table_session_id !== principal.tableSessionId) {
      throw new OrderNotPayableError(order.id, 'order does not belong to the authenticated table session')
    }
    if (!await lockBoundGuestTablePosition(this.transaction,{
      tableSessionId:principal.tableSessionId,customerId:principal.customerId,
      actorRef:`guest-session:${principal.guestSessionId}`,
    })) {
      throw new OrderNotPayableError(order.id, 'customer is not linked to the authenticated table session')
    }
  }

  private async readSettlement(orderId: string): Promise<SettlementRow> {
    const result = await this.transaction.query<SettlementRow>(`
      SELECT
        mbox.order_collection_due_amount_for_mode($1::uuid,$2::uuid,$3::uuid,true)::text AS collection_due_minor,
        mbox.order_receivable_amount($1,$2,$3)::text AS actual_receivable_minor,
        -- Read after the order lock, in the same fresh statement as payment facts.
        -- A concurrent partial stop must commit before this amount is collected.
        COALESCE((SELECT SUM(adjustment.amount_minor) FROM mbox.item_receivable_adjustment_facts adjustment
          WHERE adjustment.tenant_id=$1 AND adjustment.store_id=$2 AND adjustment.order_id=$3),0)::text AS receivable_reduction_minor,
        EXISTS(SELECT 1 FROM mbox.item_after_sales_cases pending_stop
          WHERE pending_stop.tenant_id=$1 AND pending_stop.store_id=$2 AND pending_stop.order_id=$3
            AND COALESCE(pending_stop.resolved_kind,pending_stop.kind)='unpaid_stop'
            AND NOT EXISTS(SELECT 1 FROM mbox.item_receivable_adjustment_facts adjustment
              WHERE adjustment.tenant_id=pending_stop.tenant_id AND adjustment.store_id=pending_stop.store_id
                AND adjustment.case_id=pending_stop.id)
            AND EXISTS(SELECT 1 FROM mbox.order_item_quantity_units unit
              WHERE unit.tenant_id=pending_stop.tenant_id AND unit.store_id=pending_stop.store_id
                AND (unit.held_by_case_id=pending_stop.id OR unit.stopped_by_case_id=pending_stop.id))) AS has_unresolved_unpaid_stop,
        COALESCE(SUM(p.amount_minor) FILTER (
          WHERE p.status IN ('succeeded', 'partially_refunded', 'refunded')
        ), 0)::text AS gross_paid_minor,
        COALESCE((SELECT SUM(r.amount_minor) FROM mbox.order_refund_facts r
          WHERE r.tenant_id=$1 AND r.store_id=$2 AND r.order_id=$3 AND r.status='succeeded'),0)::text AS refunded_minor,
        COALESCE(BOOL_OR(
          p.status IN ('created', 'pending') AND p.retry_released_at IS NULL
        ), false) AS has_pending
      FROM mbox.order_payment_facts AS p
      WHERE p.tenant_id = $1::uuid
        AND p.store_id = $2::uuid
        AND p.order_id = $3::uuid
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, orderId])
    return result.rows[0] ?? { collection_due_minor: '0', gross_paid_minor: '0', refunded_minor: '0', has_pending: false }
  }
}

function assertUnpaidStopsSettled(orderId:string,settlement:SettlementRow):void {
  // Only this order is affected. Withdrawal/rejection alone does not resume goods;
  // keep their unsettled price out of new collections until disposition or resume.
  if(settlement.has_unresolved_unpaid_stop)throw new OrderNotPayableError(orderId,'unpaid item stop requires settlement')
}

function effectiveOrderTotal(order: OrderRow, settlement: SettlementRow): number {
  if(settlement.actual_receivable_minor!=null)return toSafeMinor(settlement.actual_receivable_minor,'current order receivable')
  const original = toSafeMinor(order.total_amount_minor, 'original order total')
  const reduction = toSafeMinor(settlement.receivable_reduction_minor ?? 0, 'stopped item receivable')
  if (!Number.isSafeInteger(reduction) || reduction > original) throw new PaymentEvidenceError('Stopped item receivable does not match the original order')
  return original - reduction
}

function paymentColumns(alias = 'payments'): string { return `
  id, payable_kind, order_batch_id, order_id, activity_registration_id, activity_registration_cycle, public_id,
  provider, provider_transaction_id, settlement_channel, method,
  amount_minor, currency, status, provider_snapshot,
  retry_released_at::text, retry_release_reason,
  succeeded_at::text, created_at::text, updated_at::text,
  (to_jsonb(${alias})->>'prepaid_table_session_id') AS prepaid_table_session_id
` }

function verifyCallback(payment: PaymentRow, input: Readonly<ApplyPaymentCallbackInput>): void {
  if (payment.provider !== input.provider) {
    throw new PaymentCallbackMismatchError('Payment callback provider does not match the payment')
  }
  if (toSafeMinor(payment.amount_minor, 'stored payment amount') !== input.reportedAmountMinor) {
    throw new PaymentCallbackMismatchError('Payment callback amount does not match the order-derived payment amount')
  }
  if (payment.currency !== input.reportedCurrency) {
    throw new PaymentCallbackMismatchError('Payment callback currency does not match the payment')
  }
  if (payment.provider_transaction_id !== null
    && payment.provider_transaction_id !== input.providerTransactionId) {
    throw new PaymentCallbackMismatchError('Payment callback transaction id conflicts with the stored transaction')
  }
  if (input.settlementChannel !== undefined
    && payment.settlement_channel !== null
    && payment.settlement_channel !== input.settlementChannel) {
    throw new PaymentCallbackMismatchError('Payment callback settlement channel conflicts with the stored payment')
  }
}

function validateCreateInput(input: Readonly<CreatePaymentForOrderInput>): void {
  nonBlank('orderId', input.orderId)
  if (input.publicId.length < 8 || input.publicId.length > 128) {
    throw new TypeError('publicId must contain between 8 and 128 characters')
  }
  const evidence = input.evidence ?? {}
  if (input.principal.type === 'guest') {
    nonBlank('tableSessionId', input.principal.tableSessionId)
    nonBlank('customerId', input.principal.customerId)
  } else {
    nonBlank('employeeId', input.principal.employeeId)
  }
  if (input.provider === 'cash') {
    if (input.method !== 'cash') throw new PaymentEvidenceError('Cash payments must use the cash method')
    requireEvidence(evidence, ['receiptReference', 'collectedByEmployeeId'], 'cash')
    if (input.initialStatus !== 'succeeded') {
      throw new PaymentEvidenceError('Cash payments must be recorded as already collected')
    }
  } else if (input.provider === 'physical_pos') {
    if (input.method !== 'card' && input.method !== 'manual') {
      throw new PaymentEvidenceError('Physical POS payments must use card or manual method')
    }
    requireEvidence(
      evidence,
      ['terminalId', 'receiptReference', 'collectedByEmployeeId'],
      'physical POS',
    )
    if (input.initialStatus !== 'succeeded') {
      throw new PaymentEvidenceError('Physical POS payments must be recorded as already collected')
    }
  } else if (input.provider === 'external_manual') {
    if (input.method !== 'manual') {
      throw new PaymentEvidenceError('External manual payments must use the manual method')
    }
    requireEvidence(
      evidence,
      ['externalMethodCode', 'receiptReference', 'collectionNote', 'collectedByEmployeeId'],
      'external manual payment',
    )
    if (input.initialStatus !== 'succeeded') {
      throw new PaymentEvidenceError('External manual payments must be recorded as already collected')
    }
  } else if (input.method === 'cash' || input.method === 'card') {
    throw new PaymentEvidenceError('Online providers cannot use cash or card manual methods')
  }
}

function validateManualActivityInput(input: Readonly<RecordManualPaymentForActivityRegistrationInput>): void {
  nonBlank('registrationPublicId', input.registrationPublicId)
  nonBlank('collectedByEmployeeId', input.collectedByEmployeeId)
  if (input.publicId.length < 8 || input.publicId.length > 128) {
    throw new TypeError('publicId must contain between 8 and 128 characters')
  }
  if (input.evidence.collectedByEmployeeId !== input.collectedByEmployeeId) {
    throw new PaymentEvidenceError('Activity payment collector must match the acting employee')
  }
  if (input.provider === 'cash') {
    if (input.method !== 'cash') throw new PaymentEvidenceError('Cash payments must use the cash method')
    requireEvidence(input.evidence, ['receiptReference', 'collectedByEmployeeId'], 'cash')
    return
  }
  if (input.provider === 'physical_pos') {
    if (input.method !== 'card' && input.method !== 'manual') {
      throw new PaymentEvidenceError('Physical POS payments must use card or manual method')
    }
    requireEvidence(input.evidence, ['terminalId', 'receiptReference', 'collectedByEmployeeId'], 'physical POS')
    return
  }
  if (input.method !== 'manual') {
    throw new PaymentEvidenceError('External manual payments must use the manual method')
  }
  requireEvidence(
    input.evidence,
    ['externalMethodCode', 'receiptReference', 'collectionNote', 'collectedByEmployeeId'],
    'external manual payment',
  )
}

function validateCallbackInput(input: Readonly<ApplyPaymentCallbackInput>): void {
  nonBlank('paymentPublicId', input.paymentPublicId)
  nonBlank('providerTransactionId', input.providerTransactionId)
  if (!Number.isSafeInteger(input.reportedAmountMinor) || input.reportedAmountMinor <= 0) {
    throw new TypeError('reportedAmountMinor must be a positive safe integer')
  }
  if (!/^[A-Z]{3}$/.test(input.reportedCurrency)) {
    throw new TypeError('reportedCurrency must be a three-letter uppercase currency code')
  }
  if (input.settlementChannel !== undefined
    && !['wechat', 'alipay', 'unionpay'].includes(input.settlementChannel)) {
    throw new TypeError('settlementChannel is invalid')
  }
}

function requireEvidence(evidence: JsonObject, keys: readonly string[], label: string): void {
  for (const key of keys) {
    if (typeof evidence[key] !== 'string' || evidence[key].trim().length === 0) {
      throw new PaymentEvidenceError(`${label} evidence requires ${key}`)
    }
  }
}

function requiredEvidenceString(evidence: JsonObject, key: string): string {
  const value = evidence[key]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new PaymentEvidenceError(`payment evidence requires ${key}`)
  }
  return value.trim()
}

function onePayment(
  result: { rows: PaymentRow[]; rowCount: number | null },
  message: string,
): Payment {
  const row = result.rows[0]
  if (result.rowCount !== 1 || row === undefined) throw new Error(message)
  return mapPayment(row)
}

function mapPayment(row: PaymentRow): Payment {
  return {
    id: row.id,
    payableKind: row.payable_kind,
    prepaidTableSessionId:row.prepaid_table_session_id??null,
    ...(row.order_batch_id?{orderBatchId:row.order_batch_id}:{}),
    orderId: row.order_id,
    activityRegistrationId: row.activity_registration_id,
    activityRegistrationCycle: row.activity_registration_cycle === null
      ? null
      : Number(row.activity_registration_cycle),
    publicId: row.public_id,
    provider: row.provider,
    providerTransactionId: row.provider_transaction_id,
    settlementChannel: row.settlement_channel ?? null,
    method: row.method,
    amountMinor: toSafeMinor(row.amount_minor, 'payment amount'),
    currency: row.currency,
    status: row.status,
    providerSnapshot: sanitizeProviderSnapshot(row.provider_snapshot),
    retryReleasedAt: row.retry_released_at ?? null,
    retryReleaseReason: row.retry_release_reason ?? null,
    succeededAt: row.succeeded_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toSafeMinor(value: string | number, label: string): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(parsed)) throw new RangeError(`${label} exceeds safe integer range`)
  return parsed
}

function nonBlank(name: string, value: string): void {
  if (value.trim().length === 0) throw new TypeError(`${name} must not be blank`)
}
