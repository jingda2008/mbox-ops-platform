import { PaymentCapturePendingError, PaymentRepository } from './payment-repository.js'
import {lockCarryoverPaymentAdmission} from './carryover-payment-admission.js'
import { validateProductPaymentWindow } from './product-payment-window.js'
import { IdempotencyConflictError } from './command-executor.js'
import {normalizePaymentClientIp} from './payment-client-network.js'
import type {
  PaymentProviderSecretSource,
  ProviderPaymentObservation,
  ProviderRefundObservation,
} from '../../src/shared/payment-provider-contracts.js'
import type { RefundItem, SettlementChannel } from '../../src/shared/payment-contracts.js'
import type { OnlinePaymentAction, TerminalOnlinePaymentStatus } from '../../src/shared/online-payment-contracts.js'
import type { PostarHttpClient, PostarTransactionMetadataSource, PostarSftpBillSource } from '../../src/shared/postar-contracts.js'
import { PostarPaymentProviderAdapter, PostarPaymentRejectedError, PostarPaymentNotSubmittedError } from '../postar-adapter.js'
import type { NormalizedPaymentRuntimeConfig } from './normalized-runtime-config.js'
import {
  type AutomaticPaymentQueryOutcome,
  type AutomaticRefundQueryOutcome,
  PaymentProviderActionRepository,
  type PaymentPrincipal,
  type ProviderPaymentContext,
  type ProviderPresentation,
  WechatPaymentIdentityRequiredError,
} from './payment-provider-action-repository.js'
import type { ScopedPostgresTransactionRunner, StoreScope } from './transaction-runner.js'
import {
  VerifiedProviderObservationService,
  providerObservationEventId,
  type ProviderObservationRecorderPort,
} from './provider-verification-observation.js'

export type { OnlinePaymentAction } from '../../src/shared/online-payment-contracts.js'

export class OnlinePaymentAlreadyResolvedError extends Error {
  constructor(readonly context: ProviderPaymentContext, readonly paymentStatus: TerminalOnlinePaymentStatus) {
    super('原付款已经结束，请读取原订单的最新状态')
    this.name = 'OnlinePaymentAlreadyResolvedError'
  }
}

export interface CreateOnlinePaymentInput {
  scope: Readonly<StoreScope>
  paymentId: string
  principal: Readonly<PaymentPrincipal>
  clientIp: string
  operatorId: string
  customerAuthCode?: string
  idempotencyKey?: string
  /** Acquiring JSAPI channel. Defaults to WeChat; Alipay must be explicit. */
  jsapiPayWay?: 'wechat' | 'alipay'
}

export interface ActiveOnlinePaymentInput {
  scope: Readonly<StoreScope>
  orderId: string
  principal: Readonly<PaymentPrincipal>
}

export interface InitiatedOnlinePaymentStatusInput {
  scope: Readonly<StoreScope>
  paymentId: string
  principal: Readonly<PaymentPrincipal>
}

export interface QueryOnlinePaymentInput {
  scope: Readonly<StoreScope>
  paymentId: string
  queryBindingId: string
  principal: Readonly<PaymentPrincipal>
}

export interface CloseOnlinePaymentInput {
  scope: Readonly<StoreScope>
  paymentId: string
  closeBindingId: string
  principal: Readonly<PaymentPrincipal>
}

export interface CloseSystemOnlinePaymentInput {
  scope: Readonly<StoreScope>
  paymentId: string
  closeBindingId: string
}

export interface OnlinePaymentQueryResult {
  context: ProviderPaymentContext
  observation: ProviderPaymentObservation
  // A non-terminal "still processing" answer updates the durable mutable
  // reconciliation state only.  It is not duplicated into the immutable
  // verified-observation ledger on every poll.
  verifiedObservationId: string | null
  reusedVerifiedSuccess?: boolean
  observationIntegrationRef?: string
  /** A query does not reopen a locally closed historical attempt. */
  localPaymentStatus?: 'closed'
  businessDate?: string
}

export interface OnlinePaymentCloseResult extends OnlinePaymentQueryResult {}

export interface OnlineRefundResult {
  refundId: string
  refundPublicId: string
  merchantRefundId: string
  paymentPublicId: string
  originalProviderTransactionId: string
  amountMinor: number
  currency: string
  observation: ProviderRefundObservation
  verifiedObservationId: string | null
  /** Must match the immutable observation's integration authority when terminal. */
  observationIntegrationRef: string | null
}

interface RecoverableRefundObservationRow extends Record<string, unknown> {
  verified_observation_id: string
  integration_ref: string
  observed_status: 'refund_succeeded' | 'refund_failed'
  provider_transaction_id: string
  original_provider_transaction_id: string
  reported_amount_minor: string | number
  reported_currency: string
  occurred_at: string
}

interface RefundExecutionRow extends Record<string, unknown> {
  refund_id: string
  refund_public_id: string
  refund_status: string
  merchant_refund_id: string | null
  provider_submission_started_at: string | null
  provider_submission_state: 'not_started' | 'submitting' | 'submitted' | 'manual_review'
  amount_minor: string | number
  currency: string
  created_at: string
  payment_public_id: string
  payment_provider: string
  payment_method: string
  payment_status: string
  provider_transaction_id: string | null
  settlement_channel: 'wechat' | 'alipay' | 'unionpay' | null
  provider_snapshot: Readonly<Record<string, unknown>>
  refund_items: unknown
}

type OnlinePaymentAdapter = Pick<
  PostarPaymentProviderAdapter,
  'createPayment' | 'queryPayment' | 'closePayment' | 'requestRefund' | 'queryRefund'
>

/**
 * Narrow server-side bridge from the authoritative encrypted WeChat identity
 * store to the payment provider.  It intentionally returns only a payer ID
 * in process memory; callers must never expose or persist it in snapshots.
 */
export interface WechatPayerIdentityResolver {
  resolveMiniProgramPaymentPayer(customerId: string, appId: string): Promise<string | null>
}

/**
 * Symmetric Alipay buyerId resolver. Without a bound Alipay identity the guest
 * checkout must fail closed before any Postar createPayment call.
 */
export interface AlipayPayerIdentityResolver {
  resolveMiniProgramPaymentPayer(customerId: string, appId: string): Promise<string | null>
}

export class AlipayPaymentIdentityRequiredError extends Error {
  constructor(message = '请先完成支付宝授权后再发起支付') {
    super(message)
    this.name = 'AlipayPaymentIdentityRequiredError'
  }
}

export class OnlinePaymentUnavailableError extends Error {
  constructor(message = '线上支付尚未配置，请改用其他收款方式') {
    super(message)
    this.name = 'OnlinePaymentUnavailableError'
  }
}

export class OnlinePaymentUnknownError extends Error {
  readonly diagnostic: Readonly<ProviderFailureDiagnostic> | undefined
  constructor(cause?: unknown, operation: 'query' | 'close' = 'query') {
    super('支付结果暂时无法确认，请先查单，不要重复收款')
    this.name = 'OnlinePaymentUnknownError'
    // Keep only safe diagnostics, never the original message, URL, response or
    // nested error object that Fastify/loggers might otherwise serialize.
    this.diagnostic = cause === undefined ? undefined : providerFailureDiagnostic(cause, operation)
  }
}

/**
 * A refund command has already been moved to `processing`; returning a generic
 * server error tempts an employee to submit the same refund again. Keep the
 * distinction explicit so the only next action is an idempotent provider
 * query or a signed callback.
 */
export class OnlineRefundStatusUnknownError extends Error {
  constructor() {
    super('退款已进入渠道处理或结果暂时无法确认，请查询渠道结果，不要再次执行退款')
    this.name = 'OnlineRefundStatusUnknownError'
  }
}

export class OnlinePaymentService {
  private readonly adapter: OnlinePaymentAdapter | null
  private readonly secrets: PaymentProviderSecretSource | null
  private readonly providerObservations: ProviderObservationRecorderPort

  constructor(
    private readonly transactions: Pick<ScopedPostgresTransactionRunner, 'run'>,
    private readonly secret: string,
    private readonly config: Readonly<NormalizedPaymentRuntimeConfig> | null,
    adapterOverride?: OnlinePaymentAdapter,
    providerObservations?: ProviderObservationRecorderPort,
    private readonly wechatPayers: WechatPayerIdentityResolver | null = null,
    private readonly alipayPayers: AlipayPayerIdentityResolver | null = null,
    private readonly alipayAppId: string | null = null,
  ) {
    this.providerObservations = providerObservations
      ?? new VerifiedProviderObservationService(this.transactions)
    if (config === null) {
      this.adapter = null
      this.secrets = null
      return
    }
    this.secrets = environmentSecrets(config)
    this.adapter = adapterOverride ?? new PostarPaymentProviderAdapter({
      environment: config.environment,
      httpClient: fetchHttpClient(config.timeoutMs),
      metadataSource: runtimeMetadataSource(config),
      billSource: unsupportedBillSource(),
    })
  }

  assertAvailable(provider: 'postar' | 'simulation'): void {
    if (provider === 'simulation') return
    if (this.adapter === null || this.secrets === null || this.config === null) {
      throw new OnlinePaymentUnavailableError()
    }
  }

  async resolveActivePayment(input: Readonly<ActiveOnlinePaymentInput>): Promise<ProviderPaymentContext | null> {
    return this.transactions.run(input.scope, async (transaction) => (
      new PaymentProviderActionRepository(transaction, this.secret)
        .resolveActivePaymentForOrder(input.orderId, input.principal)
    ), { readOnly: true })
  }

  /** Reads the already-persisted outcome only. It never calls the provider. */
  async readInitiatedPaymentStatus(
    input: Readonly<InitiatedOnlinePaymentStatusInput>,
  ): Promise<ProviderPaymentContext> {
    return this.transactions.run(input.scope, async (transaction) => (
      new PaymentProviderActionRepository(transaction, this.secret)
        .resolveInitiatedPaymentStatus(input.paymentId, input.principal)
    ), { readOnly: true })
  }

  /** A lost HTTP response is recovered by reading the original command, never by issuing a collection. */
  async lookupStaffBarcode(scope: Readonly<StoreScope>, sessionId: string, employeeId: string, key: string, publicId: string) {
    return this.transactions.run(scope, async tx => {
      const result = await tx.query<{id: string}>(`
        WITH command AS (
          SELECT (response_snapshot #>> '{result,id}')::uuid AS payment_id
          FROM mbox.idempotency_records
          WHERE tenant_id = $1 AND store_id = $2 AND operation_scope = 'payment.initiate'
            AND idempotency_key = $4 AND status = 'completed'
        )
        SELECT p.id FROM mbox.payments p
        JOIN mbox.payment_provider_actions a
          ON (a.tenant_id, a.store_id, a.payment_id) = (p.tenant_id, p.store_id, p.id)
        WHERE p.tenant_id = $1 AND p.store_id = $2 AND p.method = 'auth_code'
          AND a.initiated_by_type = 'employee' AND a.initiated_by_ref = $3
          AND p.id = COALESCE((SELECT payment_id FROM command), (
            SELECT id FROM mbox.payments WHERE tenant_id = $1 AND store_id = $2 AND public_id = $5
          ))
          AND (EXISTS (SELECT 1 FROM command) OR a.request_idempotency_key = $4)
        LIMIT 1
      `, [scope.tenantId, scope.storeId, employeeId, key, publicId])
      if (!result.rows[0]) return null
      const payment = await new PaymentProviderActionRepository(tx, this.secret)
        .resolveInitiatedPaymentStatus(result.rows[0].id, {type:'employee', employeeId})
      if (payment.tableSessionId !== sessionId) return null
      return {id:payment.id, publicId:payment.publicId, amountMinor:payment.amountMinor, currency:payment.currency,
        status:payment.captureAwaitingPosting ? 'pending' : payment.status}
    }, {readOnly:true})
  }

  async recoverStaffBarcodeReceipt(scope: Readonly<StoreScope>, paymentId: string, employeeId: string, requestKey: string) {
    return this.transactions.run(scope, async transaction => {
      const payment = await new PaymentRepository(transaction).readStaffBarcodeReceipt(paymentId, employeeId, requestKey)
      if (!payment) return null
      const context = await new PaymentProviderActionRepository(transaction, this.secret)
        .resolvePaymentContext(paymentId, { type: 'employee', employeeId }, { lock: false })
      if (context.captureAwaitingPosting) return null
      const terminal = payment.status !== 'created' && payment.status !== 'pending' ? payment.status : undefined
      const action: OnlinePaymentAction = {
        paymentId, paymentPublicId: payment.publicId, orderPublicId: context.orderPublicId,
        payableKind: payment.payableKind, presentation: 'barcode', payload: null, expiresAt: payment.createdAt,
        status: terminal ? 'resolved' : 'unknown', terminalPaymentStatus: terminal,
      }
      return { payment, action }
    }, { readOnly: true })
  }

  async isGuestJsapiReady(
    scope: Readonly<StoreScope>,
    customerId: string,
  ): Promise<boolean> {
    void scope
    if (this.config?.wechat === null || this.config?.wechat === undefined
      || this.config.wechat.tradeType !== '8' || this.wechatPayers === null) return false
    return (await this.wechatPayers.resolveMiniProgramPaymentPayer(
      customerId,
      this.config.wechat.appId,
    )) !== null
  }

  async assertGuestJsapiReady(
    scope: Readonly<StoreScope>,
    customerId: string,
  ): Promise<'jsapi'> {
    if (!await this.isGuestJsapiReady(scope, customerId)) {
      throw new WechatPaymentIdentityRequiredError()
    }
    return 'jsapi'
  }

  async isGuestAlipayJsapiReady(
    scope: Readonly<StoreScope>,
    customerId: string,
  ): Promise<boolean> {
    void scope
    const appId = this.alipayAppId?.trim()
    if (!appId || this.alipayPayers === null) return false
    return (await this.alipayPayers.resolveMiniProgramPaymentPayer(customerId, appId)) !== null
  }

  async assertGuestAlipayJsapiReady(
    scope: Readonly<StoreScope>,
    customerId: string,
  ): Promise<'jsapi'> {
    if (!await this.isGuestAlipayJsapiReady(scope, customerId)) {
      throw new AlipayPaymentIdentityRequiredError()
    }
    return 'jsapi'
  }

  async query(input: Readonly<QueryOnlinePaymentInput>): Promise<OnlinePaymentQueryResult> {
    if (this.adapter === null || this.secrets === null || this.config === null) {
      throw new OnlinePaymentUnavailableError()
    }
    const context = await this.transactions.run(input.scope, async (transaction) => (
      new PaymentProviderActionRepository(transaction, this.secret)
        .resolvePaymentContext(input.paymentId, input.principal, { lock: false })
    ), { readOnly: true })
    if (context.provider !== 'postar') {
      throw new OnlinePaymentUnavailableError('当前付款不支持星驿主动查单')
    }
    const localHistoryClosed = context.status === 'closed' && input.principal.type === 'employee'
      && await this.transactions.run(input.scope, async transaction => {
        const result = await transaction.query<{ local_closed: boolean }>(`
          SELECT (payment.provider_snapshot->'localUnpresentedHistoryClosed'='true'::jsonb
            AND EXISTS(SELECT 1 FROM mbox.audit_events audit
              WHERE (audit.tenant_id,audit.store_id)=(payment.tenant_id,payment.store_id)
                AND audit.object_type='payment' AND audit.object_id=payment.id::text
                AND audit.action='payment.closed_debt_local_attempt_closed'
                AND audit.actor_type='employee')) AS local_closed
          FROM mbox.payments payment
          WHERE payment.tenant_id=$1::uuid AND payment.store_id=$2::uuid AND payment.id=$3::uuid
            AND payment.status='closed' AND payment.payable_kind IN ('order','order_batch')
        `, [input.scope.tenantId,input.scope.storeId,input.paymentId])
        return result.rows[0]?.local_closed === true
      }, { readOnly: true })
    // Only the staff entry may recover a completed query or inspect a proven
    // local historical close. Guest and other closed-payment admission stays
    // unchanged. The HTTP entry checks current reconciliation permission first.
    if (input.principal.type === 'employee') {
      const saved = await this.recoverStaffQuery(input, context, localHistoryClosed || ['created', 'pending'].includes(context.status))
      if (saved !== null) return saved
      if (['succeeded', 'partially_refunded', 'refunded'].includes(context.status)) {
        throw new OnlinePaymentAlreadyResolvedError(context, context.status as TerminalOnlinePaymentStatus)
      }
    }
    if (!['created', 'pending'].includes(context.status) && !localHistoryClosed) {
      throw new OnlinePaymentUnavailableError('这笔付款已有明确结果，无需重复查单')
    }
    const observation = await queryPaymentWithUnknownBoundary(this.adapter, {
      paymentIntentId: context.publicId,
      merchantId: this.config.merchantId,
      amount: context.amountMinor,
      currency: context.currency,
      providerTransactionId: context.providerTransactionId,
      orderDate: postarOrderDate(context.createdAt),
    }, this.secrets)
    if (observation.amount !== context.amountMinor || observation.currency !== context.currency) {
      throw new OnlinePaymentUnknownError()
    }
    const applyObservation = !localHistoryClosed || observation.status === 'succeeded'
    const verifiedObservationId = applyObservation && isTerminalPaymentObservation(observation.status)
      ? await this.providerObservations.recordPayment({
        scope: input.scope,
        provider: 'postar',
        verificationKind: 'active_query_binding',
        providerEventId: providerObservationEventId([
          'payment-query', input.queryBindingId, context.publicId, observation.providerTransactionId,
          observation.status, observation.amount, observation.currency, observation.occurredAt,
        ]),
        integrationRef: 'postar-active-query',
        paymentPublicId: context.publicId,
        providerTransactionId: observation.providerTransactionId,
        reportedAmountMinor: observation.amount,
        reportedCurrency: observation.currency,
        status: observation.status,
        settlementChannel: observation.settlementChannel,
        occurredAt: observation.occurredAt,
        evidence: paymentQueryEvidence(observation),
      })
      : null
    return { context, observation, verifiedObservationId,
      ...(localHistoryClosed && !applyObservation ? { localPaymentStatus: 'closed' as const } : {}) }
  }

  private async recoverStaffQuery(
    input: Readonly<QueryOnlinePaymentInput>, context: ProviderPaymentContext, allowUnconsumedSuccess: boolean,
  ): Promise<OnlinePaymentQueryResult | null> {
    const saved = await this.transactions.run(input.scope, async transaction => {
      const receipt = await transaction.query<{ payment_id: string | null }>(`
        SELECT response_snapshot->'result'->>'id' AS payment_id
        FROM mbox.idempotency_records
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND operation_scope='payment.provider-query'
          AND idempotency_key=$3 AND status='completed' AND expires_at>clock_timestamp()
      `, [input.scope.tenantId,input.scope.storeId,input.queryBindingId])
      if (receipt.rows[0] !== undefined && receipt.rows[0].payment_id !== context.id) {
        throw new IdempotencyConflictError('payment.provider-query', input.queryBindingId)
      }
      const result = await transaction.query<{
        id: string; observed_status: 'payment_succeeded' | 'payment_failed' | 'payment_closed'
        provider_transaction_id: string; reported_amount_minor: string | number; reported_currency: string
        settlement_channel: ProviderPaymentObservation['settlementChannel'] | null; occurred_at: string
      }>(`
        SELECT observation.id,observation.observed_status,observation.provider_transaction_id,
          observation.reported_amount_minor,observation.reported_currency,
          observation.settlement_channel,observation.occurred_at::text
        FROM mbox.verified_provider_observations observation
        LEFT JOIN mbox.idempotency_records receipt ON receipt.tenant_id=observation.tenant_id
          AND receipt.store_id=observation.store_id AND receipt.operation_scope='payment.provider-query'
          AND receipt.idempotency_key=observation.consumed_idempotency_key
          AND receipt.status='completed' AND receipt.expires_at>clock_timestamp()
          AND receipt.response_snapshot->'result'->>'id'=observation.payment_id::text
        WHERE observation.tenant_id=$1::uuid AND observation.store_id=$2::uuid
          AND observation.payment_id=$3::uuid AND observation.provider='postar'
          AND observation.verification_kind='active_query_binding' AND observation.integration_ref='postar-active-query'
          AND ((observation.consumed_operation='payment.provider-query' AND observation.consumed_at IS NOT NULL
            AND observation.consumed_idempotency_key=$4 AND receipt.id IS NOT NULL
            AND observation.observed_status IN ('payment_succeeded','payment_failed','payment_closed'))
          OR ($5::boolean AND observation.consumed_at IS NULL AND observation.observed_status='payment_succeeded'))
        ORDER BY (observation.consumed_at IS NOT NULL) DESC,observation.recorded_at,observation.id LIMIT 1
      `, [input.scope.tenantId,input.scope.storeId,input.paymentId,input.queryBindingId,allowUnconsumedSuccess])
      return result.rows[0]
    }, { readOnly: true })
    if (saved === undefined || Number(saved.reported_amount_minor)!==context.amountMinor
      || saved.reported_currency!==context.currency) return null
    // Return the exact immutable observation to the existing command journal;
    // it still validates the original HTTP fingerprint and decodes its receipt.
    // A previously verified, unconsumed success remains recoverable offline.
    return { context, verifiedObservationId: saved.id, observation: {
      paymentIntentId: context.publicId, providerTransactionId: saved.provider_transaction_id,
      status: saved.observed_status==='payment_succeeded' ? 'succeeded'
        : saved.observed_status==='payment_failed' ? 'failed' : 'closed',
      amount: Number(saved.reported_amount_minor), currency: saved.reported_currency,
      merchantId: this.config!.merchantId, occurredAt: new Date(saved.occurred_at).toISOString(),
      ...(saved.settlement_channel===null ? {} : { settlementChannel: saved.settlement_channel }),
    } }
  }

  /**
   * Closes an unpaid provider order only after an authoritative query still
   * reports it as pending/processing.  A success, failure or unknown result is
   * returned for normal state application; none of those states is silently
   * replaced with a new payment attempt.
   */
  async close(input: Readonly<CloseOnlinePaymentInput>): Promise<OnlinePaymentCloseResult> {
    if (this.adapter === null || this.secrets === null || this.config === null) {
      throw new OnlinePaymentUnavailableError()
    }
    const context = await this.transactions.run(input.scope, async (transaction) => (
      new PaymentProviderActionRepository(transaction, this.secret)
        .resolvePaymentContext(input.paymentId, input.principal, { lock: false })
    ), { readOnly: true })
    return this.closeResolvedContext(input.scope, context, input.closeBindingId)
  }

  /**
   * Background reconciliation deliberately has no guest or employee identity
   * to impersonate. It uses the exact same query-before-close path as the
   * caller-authorised flow, but resolves the payment under the store worker's
   * system authority.
   */
  async closeSystem(input: Readonly<CloseSystemOnlinePaymentInput>): Promise<OnlinePaymentCloseResult> {
    if (this.adapter === null || this.secrets === null || this.config === null) {
      throw new OnlinePaymentUnavailableError()
    }
    const context = await this.transactions.run(input.scope, async (transaction) => (
      new PaymentProviderActionRepository(transaction, this.secret)
        .resolvePaymentContextForSystem(input.paymentId, { lock: false })
    ), { readOnly: true })
    if ((context.captureAwaitingPosting || context.hasCollectedGuestOrder) && ['created','pending'].includes(context.status)) {
      const receipt = await this.findVerifiedSystemReceipt(input.scope, context, this.config.merchantId, context.hasCollectedGuestOrder)
      if (receipt) return receipt
      if (context.captureAwaitingPosting) throw new OnlinePaymentUnknownError()
    }
    return this.closeResolvedContext(input.scope, context, input.closeBindingId)
  }

  private async closeResolvedContext(
    scope: Readonly<StoreScope>,
    context: Readonly<ProviderPaymentContext>,
    closeBindingId: string,
  ): Promise<OnlinePaymentCloseResult> {
    const adapter = this.adapter
    const secrets = this.secrets
    const config = this.config
    if (adapter === null || secrets === null || config === null) throw new OnlinePaymentUnavailableError()
    if (context.provider !== 'postar') throw new OnlinePaymentUnavailableError('此渠道不支持安全关单')
    if (['succeeded','partially_refunded','refunded','failed'].includes(context.status)) throw new OnlinePaymentAlreadyResolvedError(context,context.status as TerminalOnlinePaymentStatus)
    if (!['created','pending','closed'].includes(context.status)) throw new OnlinePaymentUnavailableError('此原款状态不支持安全关单')
    const queried = await queryPaymentWithUnknownBoundary(adapter, {
      paymentIntentId: context.publicId,
      merchantId: config.merchantId,
      amount: context.amountMinor,
      currency: context.currency,
      providerTransactionId: context.providerTransactionId,
      orderDate: postarOrderDate(context.createdAt),
    }, secrets)
    if (queried.amount !== context.amountMinor || queried.currency !== context.currency) {
      throw new OnlinePaymentUnknownError()
    }
    let observation = queried
    if (queried.status === 'pending' || queried.status === 'processing') {
      const closePayment = adapter.closePayment
      if (closePayment === undefined) {
        throw new OnlinePaymentUnavailableError('当前支付通道不支持安全关单，请由收银核对后处理')
      }
      const close = await providerOperationWithUnknownBoundary(() => closePayment.call(
        adapter,
        {
          paymentIntentId: context.publicId,
          merchantId: config.merchantId,
        },
        { secrets },
      ), 'close')
      if (!close.closed || close.paymentIntentId !== context.publicId) throw new OnlinePaymentUnknownError()
      observation = { ...queried, status: 'closed', occurredAt: close.occurredAt }
    }
    const verifiedObservationId = isTerminalPaymentObservation(observation.status)
      ? await this.providerObservations.recordPayment({
      scope,
      provider: 'postar',
      // A close is accepted only after a bound provider query.  It belongs to
      // the existing verified-query authority, rather than inventing a new
      // database verification kind that the observation schema cannot audit.
      verificationKind: 'active_query_binding',
      providerEventId: providerObservationEventId([
        'payment-close', closeBindingId, context.publicId, observation.providerTransactionId,
        observation.status, observation.amount, observation.currency, observation.occurredAt,
      ]),
      integrationRef: 'postar-close-payment',
      paymentPublicId: context.publicId,
      providerTransactionId: observation.providerTransactionId,
      reportedAmountMinor: observation.amount,
      reportedCurrency: observation.currency,
      status: observation.status,
      settlementChannel: observation.settlementChannel,
      occurredAt: observation.occurredAt,
      evidence: paymentQueryEvidence(observation),
      })
      : null
    return { context, observation, verifiedObservationId }
  }

  async querySystem(input: Readonly<{
    scope: Readonly<StoreScope>
    paymentId: string
    queryBindingId: string
  }>): Promise<OnlinePaymentQueryResult> {
    if (this.adapter === null || this.secrets === null || this.config === null) {
      throw new OnlinePaymentUnavailableError()
    }
    const context = await this.transactions.run(input.scope, async (transaction) => (
      new PaymentProviderActionRepository(transaction, this.secret)
        .resolvePaymentContextForSystem(input.paymentId, { lock: false })
    ), { readOnly: true })
    if (context.provider !== 'postar') {
      throw new OnlinePaymentUnavailableError('当前付款不支持星驿主动查单')
    }
    if (!['created', 'pending'].includes(context.status)) {
      throw new OnlinePaymentUnavailableError('这笔付款已有明确结果，无需重复查单')
    }
    if (context.captureAwaitingPosting) {
      const saved = await this.findVerifiedSystemReceipt(input.scope, context, this.config.merchantId)
      if (saved) return saved
    }
    const observation = await queryPaymentWithUnknownBoundary(this.adapter, {
      paymentIntentId: context.publicId,
      merchantId: this.config.merchantId,
      amount: context.amountMinor,
      currency: context.currency,
      providerTransactionId: context.providerTransactionId,
      orderDate: postarOrderDate(context.createdAt),
    }, this.secrets)
    if (observation.amount !== context.amountMinor || observation.currency !== context.currency) {
      throw new OnlinePaymentUnknownError()
    }
    const verifiedObservationId = isTerminalPaymentObservation(observation.status)
      ? await this.providerObservations.recordPayment({
      scope: input.scope,
      provider: 'postar',
      verificationKind: 'active_query_binding',
      providerEventId: providerObservationEventId([
        'payment-query', input.queryBindingId, context.publicId, observation.providerTransactionId,
        observation.status, observation.amount, observation.currency, observation.occurredAt,
      ]),
      integrationRef: 'postar-active-query',
      paymentPublicId: context.publicId,
      providerTransactionId: observation.providerTransactionId,
      reportedAmountMinor: observation.amount,
      reportedCurrency: observation.currency,
      status: observation.status,
      settlementChannel: observation.settlementChannel,
      occurredAt: observation.occurredAt,
      evidence: paymentQueryEvidence(observation),
    })
      : null
    return { context, observation, verifiedObservationId }
  }

  private async findVerifiedSystemReceipt(
    scope: Readonly<StoreScope>, context: Readonly<ProviderPaymentContext>, merchantId: string, reuseSettledOrderClose = false,
  ): Promise<OnlinePaymentQueryResult | undefined> {
    // A bound, verified success is durable evidence. An application failure is
    // local recovery work; do not ask an unavailable channel to prove it again.
    const saved = await this.transactions.run(scope, async (transaction) => {
      const result = await transaction.query<{
        observed_status: 'payment_succeeded' | 'payment_closed' | 'payment_failed'
        id: string; integration_ref: string; provider_transaction_id: string; reported_amount_minor: string | number
        reported_currency: string; settlement_channel: ProviderPaymentObservation['settlementChannel'] | null
        occurred_at: string; business_date: string
      }>(`
        SELECT observation.id,observed_status,integration_ref,provider_transaction_id,reported_amount_minor,reported_currency,
          settlement_channel,occurred_at::text,
          (((occurred_at AT TIME ZONE store.timezone)-store.business_day_cutoff)::date)::text AS business_date
        FROM mbox.verified_provider_observations observation
        JOIN mbox.stores store ON store.tenant_id=observation.tenant_id AND store.id=observation.store_id
        WHERE observation.tenant_id=$1::uuid AND observation.store_id=$2::uuid AND payment_id=$3::uuid
          AND provider='postar' AND verification_kind='active_query_binding'
          AND ((observed_status='payment_succeeded' AND integration_ref IN ('postar-active-query','postar-close-payment'))
            OR ($4 AND integration_ref='postar-close-payment' AND observed_status IN ('payment_failed','payment_closed')
              AND EXISTS (
                SELECT 1 FROM mbox.orders o WHERE (o.tenant_id,o.store_id,o.id)=($1,$2,$5::uuid)
                  AND o.channel='guest_qr' AND o.settlement_mode='immediate_payment'
                  AND o.payment_status IN ('paid','partially_paid','refunded','partially_refunded')
              ) AND NOT EXISTS (
                SELECT 1 FROM mbox.verified_provider_observations success
                WHERE (success.tenant_id,success.store_id,success.payment_id)=($1,$2,$3)
                  AND success.observed_status='payment_succeeded'
              )))
          AND consumed_at IS NULL
        ORDER BY (observed_status='payment_succeeded') DESC,
          CASE WHEN observed_status='payment_succeeded' THEN recorded_at END ASC,recorded_at DESC,observation.id LIMIT 1
      `, [scope.tenantId,scope.storeId,context.id,reuseSettledOrderClose,context.orderId])
      return result.rows[0]
    }, { readOnly: true })
    if (saved !== undefined) {
      const status = saved.observed_status === 'payment_succeeded' ? 'succeeded'
        : saved.observed_status === 'payment_closed' ? 'closed' : 'failed'
      return {
        context, verifiedObservationId: saved.id, reusedVerifiedSuccess: status === 'succeeded', businessDate: saved.business_date,
        observationIntegrationRef: saved.integration_ref,
        observation: {
          paymentIntentId: context.publicId, providerTransactionId: saved.provider_transaction_id,
          status, amount: Number(saved.reported_amount_minor),
          currency: saved.reported_currency, merchantId,
          occurredAt: saved.occurred_at,
          ...(saved.settlement_channel === null ? {} : { settlementChannel: saved.settlement_channel }),
        },
      }
    }
    return undefined
  }

  listStalePendingPostarPaymentIds(
    scope: Readonly<StoreScope>,
    minAgeSeconds: number,
    limit: number,
  ): Promise<string[]> {
    return this.transactions.run(scope, async (transaction) => (
      new PaymentProviderActionRepository(transaction, this.secret)
        .listStalePendingPostarPaymentIds(minAgeSeconds, limit)
    ))
  }

  listStaleProcessingPostarRefundIds(
    scope: Readonly<StoreScope>,
    minAgeSeconds: number,
    limit: number,
  ): Promise<string[]> {
    return this.transactions.run(scope, async (transaction) => (
      new PaymentProviderActionRepository(transaction, this.secret)
        .listStaleProcessingPostarRefundIds(minAgeSeconds, limit)
    ))
  }

  recordAutomaticRefundQueryOutcome(
    scope: Readonly<StoreScope>,
    refundId: string,
    outcome: AutomaticRefundQueryOutcome,
    observedStatus?: string,
  ): Promise<void> {
    return this.transactions.run(scope, async (transaction) => (
      new PaymentProviderActionRepository(transaction, this.secret)
        .recordAutomaticRefundQueryOutcome(refundId, outcome, observedStatus)
    ))
  }

  listStaleGuestImmediateCheckoutPaymentCandidates(
    scope: Readonly<StoreScope>,
    minAgeSeconds: number,
    limit: number,
  ): Promise<Array<{ id: string; createdAt: string; operationallyAbandoned: boolean }>> {
    return this.transactions.run(scope, async (transaction) => (
      new PaymentProviderActionRepository(transaction, this.secret)
        .listStaleGuestImmediateCheckoutPaymentCandidates(minAgeSeconds, limit)
    ))
  }

  recordAutomaticPaymentQueryOutcome(
    scope: Readonly<StoreScope>,
    paymentId: string,
    outcome: AutomaticPaymentQueryOutcome,
    observedStatus?: string,
    forceReleased = false,
  ): Promise<void> {
    return this.transactions.run(scope, async (transaction) => (
      new PaymentProviderActionRepository(transaction, this.secret)
        .recordAutomaticPaymentQueryOutcome(paymentId, outcome, observedStatus, forceReleased)
    ))
  }

  async requestRefund(
    scope: Readonly<StoreScope>,
    refundId: string,
    queryBindingId: string,
  ): Promise<OnlineRefundResult> {
    const context = await this.refundContext(scope, refundId)
    const adapter = this.requireRefundAdapter()
    const settlementChannel = refundSettlementChannel(context)
    // Validate immutable local facts before recording a potentially sent request.
    safeMinor(context.amount_minor, '退款金额')
    refundItems(context)
    const claimed = await this.claimRefundSubmission(scope, context.refund_id)
    if (!claimed) return this.queryRefund(scope, refundId, queryBindingId)
    const claimedContext = await this.refundContext(scope, refundId)
    const providerRefundId = requireMerchantRefundId(claimedContext)
    try {
      const observation = await adapter.requestRefund({
        refundId: providerRefundId,
        paymentIntentId: claimedContext.payment_public_id,
        providerTransactionId: requireProviderTransactionId(claimedContext),
        amount: safeMinor(claimedContext.amount_minor, '退款金额'),
        currency: claimedContext.currency,
        items: refundItems(claimedContext),
        idempotencyKey: providerRefundId,
        settlementChannel,
      }, { secrets: this.secrets! })
      await this.recordRefundObservation(scope, claimedContext.refund_id, observation)
      if (observation.status === 'failed') {
        const verifiedObservationId = await this.recordVerifiedSubmitRejection(
          scope, claimedContext, observation, queryBindingId,
        )
        return onlineRefundResult(
          claimedContext, observation, verifiedObservationId, 'postar-refund-submit-rejection',
        )
      }
      // The refund endpoint only acknowledges submission. StarPay requires a
      // signed callback or refund query before any terminal result is trusted.
      return onlineRefundResult(claimedContext, observation, null, null)
    } catch (error) {
      // The channel may have accepted before the response/local write failed.
      // Retain the claim, merchant number and submission date across restarts;
      // the next execution queries this exact refund instead of resubmitting.
      if (error instanceof PostarPaymentRejectedError) throw error
      if (error instanceof OnlinePaymentUnavailableError) throw error
      throw new OnlineRefundStatusUnknownError()
    }
  }

  async queryRefund(
    scope: Readonly<StoreScope>,
    refundId: string,
    queryBindingId: string,
  ): Promise<OnlineRefundResult> {
    const context = await this.refundContext(scope, refundId)
    const recoverable = await this.recoverTerminalRefundObservation(scope, context)
    if (recoverable !== null) return recoverable
    const adapter = this.requireRefundAdapter()
    const providerRefundId = requireMerchantRefundId(context)
    try {
      const observation = await adapter.queryRefund({
        refundId: providerRefundId,
        providerRefundId,
        merchantId: this.config!.merchantId,
        originalProviderTransactionId: requireProviderTransactionId(context),
        amount: safeMinor(context.amount_minor, '退款金额'),
        currency: context.currency,
        refundDate: refundSubmissionDate(context),
      }, { secrets: this.secrets! })
      if (observation.amount !== safeMinor(context.amount_minor, '退款金额')
        || observation.currency !== context.currency
        || observation.originalProviderTransactionId !== context.provider_transaction_id) {
        throw new OnlinePaymentUnknownError()
      }
      await this.recordRefundObservation(scope, context.refund_id, observation)
      const verifiedObservationId = ['succeeded', 'failed'].includes(observation.status)
        ? await this.providerObservations.recordRefund({
          scope,
          provider: 'postar',
          verificationKind: 'active_query_binding',
          providerEventId: providerObservationEventId([
            'refund-query', queryBindingId, context.refund_id, observation.refundId,
            observation.providerRefundTransactionId, observation.status,
            observation.amount, observation.currency, observation.occurredAt,
          ]),
          integrationRef: 'postar-refund-active-query',
          refundPublicId: context.refund_public_id,
          providerTransactionId: observation.providerRefundTransactionId
            ?? requireMerchantRefundId(context),
          originalProviderTransactionId: observation.originalProviderTransactionId,
          reportedAmountMinor: observation.amount,
          reportedCurrency: observation.currency,
          status: observation.status,
          occurredAt: observation.occurredAt,
          evidence: refundQueryEvidence(observation),
        })
        : null
      return onlineRefundResult(
        context,
        observation,
        verifiedObservationId,
        verifiedObservationId === null ? null : 'postar-refund-active-query',
      )
    } catch (error) {
      if (error instanceof OnlinePaymentUnavailableError || error instanceof OnlineRefundStatusUnknownError) {
        throw error
      }
      throw new OnlineRefundStatusUnknownError()
    }
  }

  private recoverTerminalRefundObservation(
    scope: Readonly<StoreScope>,
    context: Readonly<RefundExecutionRow>,
  ): Promise<OnlineRefundResult | null> {
    return this.transactions.run(scope, async (transaction) => {
      const result = await transaction.query<RecoverableRefundObservationRow>(`
        SELECT observation.id AS verified_observation_id,
          observation.integration_ref,observation.observed_status,
          observation.provider_transaction_id,
          observation.original_provider_transaction_id,
          observation.reported_amount_minor,observation.reported_currency,
          observation.occurred_at::text
        FROM mbox.verified_provider_observations observation
        JOIN mbox.refunds refund
          ON refund.tenant_id=observation.tenant_id
         AND refund.store_id=observation.store_id
         AND refund.id=observation.refund_id
        JOIN mbox.payments payment
          ON payment.tenant_id=refund.tenant_id
         AND payment.store_id=refund.store_id
         AND payment.id=refund.payment_id
        WHERE observation.tenant_id=$1::uuid AND observation.store_id=$2::uuid
          AND refund.id=$3::uuid AND refund.status='processing'
          AND observation.subject_kind='refund'
          AND observation.consumed_at IS NULL
          AND observation.observed_status IN ('refund_succeeded','refund_failed')
          AND observation.provider='postar' AND payment.provider='postar'
          AND observation.reported_amount_minor=refund.amount_minor
          AND observation.reported_currency=refund.currency
          AND observation.original_provider_transaction_id=payment.provider_transaction_id
        ORDER BY observation.recorded_at,observation.id
        LIMIT 2
      `, [scope.tenantId, scope.storeId, context.refund_id])
      const first = result.rows[0]
      if (first === undefined) return null
      const conflicting = result.rows.slice(1).some((row) => (
        row.observed_status !== first.observed_status
        || row.provider_transaction_id !== first.provider_transaction_id
        || row.original_provider_transaction_id !== first.original_provider_transaction_id
        || safeMinor(row.reported_amount_minor, '已验证退款金额')
          !== safeMinor(first.reported_amount_minor, '已验证退款金额')
        || row.reported_currency !== first.reported_currency
      ))
      if (conflicting) throw new OnlineRefundStatusUnknownError()
      const succeeded = first.observed_status === 'refund_succeeded'
      return onlineRefundResult(context, {
        amount: safeMinor(first.reported_amount_minor, '已验证退款金额'),
        currency: first.reported_currency,
        occurredAt: first.occurred_at,
        providerRefundId: requireMerchantRefundId(context),
        providerRefundTransactionId: first.provider_transaction_id,
        originalProviderTransactionId: first.original_provider_transaction_id,
        refundId: requireMerchantRefundId(context),
        status: succeeded ? 'succeeded' : 'failed',
      }, first.verified_observation_id, first.integration_ref)
    }, { readOnly: true })
  }

  async create(input: Readonly<CreateOnlinePaymentInput>): Promise<OnlinePaymentAction> {
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString()
    const prepared = await this.transactions.run(input.scope, async (transaction) => {
      const carryover=input.principal.type==='employee'&&await lockCarryoverPaymentAdmission(transaction,input.paymentId,input.principal.employeeId)
      const repository = new PaymentProviderActionRepository(transaction, this.secret)
      const context = await repository.resolvePaymentContext(input.paymentId, input.principal)
      if (context.captureAwaitingPosting) throw new PaymentCapturePendingError()
      if (context.status !== 'pending' && context.status !== 'created') {
        if (['succeeded', 'partially_refunded', 'refunded', 'failed', 'closed'].includes(context.status)) {
          // The committed checkout receipt can contain an older pending snapshot.
          // Authorization has completed; do not claim or create another provider action.
          throw new OnlinePaymentAlreadyResolvedError(context, context.status as TerminalOnlinePaymentStatus)
        }
        throw new Error('这笔订单已经不处于待付款状态')
      }
      if (context.provider === 'simulation') {
        const presentation = providerPresentation(context.method)
        const claim = await repository.claim(
          input.paymentId,presentation,expiresAt,input.principal,input.idempotencyKey,
        )
        if (!claim.claimed) return { context, payerId: null, cached: claim, expiresAt:claim.expiresAt, simulated: true as const }
        const actionExpiresAt=carryover?expiresAt:await validateProductPaymentWindow(transaction,input.paymentId,expiresAt)
        const payload = { presentation: 'simulation' }
        await repository.complete(context.id, presentation, payload, actionExpiresAt, null)
        return { context, payerId: null, cached: null, expiresAt:actionExpiresAt, simulated: true as const }
      }
      if (context.provider !== 'postar') throw new OnlinePaymentUnavailableError()
      if (this.adapter === null || this.secrets === null || this.config === null) {
        throw new OnlinePaymentUnavailableError()
      }
      const presentation = providerPresentation(context.method)
      if (presentation === 'barcode' && !input.customerAuthCode?.trim()) {
        throw new OnlinePaymentUnavailableError('这笔订单正在由员工扫描付款码，请勿从桌码重复发起')
      }
      const claim = await repository.claim(
        input.paymentId,presentation,expiresAt,input.principal,input.idempotencyKey,
        presentation === 'barcode' ? input.customerAuthCode : undefined,
        presentation === 'jsapi' ? clientNetworkSnapshot(input.clientIp) : {},
      )
      if (!claim.claimed) {
        return { context, payerId: null, cached: claim, expiresAt:claim.expiresAt, simulated: false as const }
      }
      const actionExpiresAt=carryover?expiresAt:await validateProductPaymentWindow(transaction,input.paymentId,expiresAt)
      let payerId: string | null = null
      try {
        payerId = presentation === 'jsapi' ? await this.resolvePayerId(input) : null
      } catch (error) {
        // No provider request has been made at this point.  Do not leave an
        // unusable `creating` action merely because the identity preflight
        // failed; that would turn a recoverable refresh into a stuck payment.
        await repository.abandonUnsubmittedClaim(input.paymentId)
        throw error
      }
      return { context, payerId, cached: null, expiresAt:actionExpiresAt, simulated: false as const }
    })
    const presentation = providerPresentation(prepared.context.method)
    if (prepared.simulated) {
      return {
        paymentId: prepared.context.id,
        paymentPublicId: prepared.context.publicId,
        payableKind: prepared.context.payableKind,
        orderPublicId: prepared.context.orderPublicId,
        activityRegistrationPublicId: prepared.context.activityRegistrationPublicId,
        status: 'pending',
        presentation,
        expiresAt: prepared.expiresAt,
        payload: prepared.cached?.payload ?? { presentation: 'simulation' },
      }
    }
    if (this.adapter === null || this.secrets === null || this.config === null) throw new OnlinePaymentUnavailableError()
    if (prepared.cached !== null) {
      const cachedPresentation = clientPaymentPresentation(presentation, prepared.cached.payload)
      return {
        paymentId: prepared.context.id,
        paymentPublicId: prepared.context.publicId,
        payableKind: prepared.context.payableKind,
        orderPublicId: prepared.context.orderPublicId,
        activityRegistrationPublicId: prepared.context.activityRegistrationPublicId,
        status: 'pending',
        presentation: cachedPresentation,
        expiresAt: prepared.cached.expiresAt,
        payload: clientPaymentPayload(prepared.cached.payload),
      }
    }

    try {
      const jsapiPayWay = presentation === 'jsapi' ? (input.jsapiPayWay ?? 'wechat') : undefined
      const result = await this.adapter.createPayment({
        paymentIntentId: prepared.context.publicId,
        merchantId: this.config.merchantId,
        amount: prepared.context.amountMinor,
        currency: prepared.context.currency,
        expiresAt:prepared.expiresAt,
        presentation,
        payWay: jsapiPayWay,
        payerId: prepared.payerId ?? undefined,
        customerAuthCode: presentation === 'barcode' ? input.customerAuthCode : undefined,
        clientIp: trustedIp(input.clientIp),
        callbackUrl: this.config.callbackUrl,
        operatorId: safeOperator(input.operatorId),
        remark: providerRemark(prepared.context),
        wxAppid: jsapiPayWay === 'wechat' ? this.config.wechat?.appId : undefined,
        wechatTradeType: jsapiPayWay === 'wechat' ? this.config.wechat?.tradeType : undefined,
      }, { secrets: this.secrets })
      const clientPresentation = clientPaymentPresentation(presentation, result.paymentPayload)
      const clientPayload = clientPaymentPayload(result.paymentPayload) ?? result.paymentPayload
      await this.transactions.run(input.scope, async (transaction) => {
        await new PaymentProviderActionRepository(transaction, this.secret).complete(
          prepared.context.id,
          presentation,
          clientPayload,
          prepared.expiresAt,
          result.providerTransactionId,
        )
      })
      return {
        paymentId: prepared.context.id,
        paymentPublicId: prepared.context.publicId,
        payableKind: prepared.context.payableKind,
        orderPublicId: prepared.context.orderPublicId,
        activityRegistrationPublicId: prepared.context.activityRegistrationPublicId,
        status: 'pending',
        presentation: clientPresentation,
        expiresAt:prepared.expiresAt,
        payload: clientPayload,
      }
    } catch (error) {
      const code = safeErrorCode(error)
      try {
        await this.transactions.run(input.scope, async (transaction) => {
          const repository = new PaymentProviderActionRepository(transaction, this.secret)
          if (error instanceof PostarPaymentNotSubmittedError) await repository.markFailed(prepared.context.id, code, 'not_submitted')
          else if (error instanceof PostarPaymentRejectedError) await repository.markFailed(prepared.context.id, code)
          else await repository.markUnknown(prepared.context.id, code)
        })
      } catch {
        throw new OnlinePaymentUnknownError()
      }
      if (error instanceof PostarPaymentNotSubmittedError) throw new OnlinePaymentUnavailableError(error.message)
      if (error instanceof PostarPaymentRejectedError) throw error
      throw new OnlinePaymentUnknownError()
    }
  }

  private async resolvePayerId(input: Readonly<CreateOnlinePaymentInput>): Promise<string> {
    if (input.principal.type !== 'guest') {
      throw new WechatPaymentIdentityRequiredError()
    }
    const jsapiPayWay = input.jsapiPayWay ?? 'wechat'
    if (jsapiPayWay === 'alipay') {
      const appId = this.alipayAppId?.trim()
      if (!appId || this.alipayPayers === null) throw new AlipayPaymentIdentityRequiredError()
      const payer = await this.alipayPayers.resolveMiniProgramPaymentPayer(
        input.principal.customerId,
        appId,
      )
      if (payer === null) throw new AlipayPaymentIdentityRequiredError()
      return payer
    }
    if (this.config?.wechat === null || this.config?.wechat === undefined
      || this.config.wechat.tradeType !== '8' || this.wechatPayers === null) {
      throw new WechatPaymentIdentityRequiredError()
    }
    const payer = await this.wechatPayers.resolveMiniProgramPaymentPayer(
      input.principal.customerId,
      this.config.wechat.appId,
    )
    if (payer === null) throw new WechatPaymentIdentityRequiredError()
    return payer
  }

  private requireRefundAdapter(): OnlinePaymentAdapter {
    if (this.adapter === null || this.secrets === null || this.config === null) {
      throw new OnlinePaymentUnavailableError('线上退款尚未配置')
    }
    return this.adapter
  }

  private refundContext(scope: Readonly<StoreScope>, refundId: string): Promise<RefundExecutionRow> {
    return this.transactions.run(scope, async (transaction) => {
      const result = await transaction.query<RefundExecutionRow>(`
        SELECT refund.id AS refund_id, refund.public_id AS refund_public_id,
          refund.status AS refund_status, refund.merchant_refund_id,
          refund.provider_submission_started_at::text, refund.provider_submission_state,
          refund.amount_minor, refund.currency, refund.created_at::text,
          payment.public_id AS payment_public_id,
          payment.provider AS payment_provider, payment.method AS payment_method,
          payment.status AS payment_status, payment.provider_transaction_id,
          payment.settlement_channel, payment.provider_snapshot,
          COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
              'orderId', payment.order_id,
              'orderItemId', item.order_item_id,
              'amount', item.amount_minor
            ) ORDER BY item.order_item_id)
            FROM mbox.refund_items item
            WHERE item.tenant_id=refund.tenant_id AND item.store_id=refund.store_id
              AND item.refund_id=refund.id
          ), '[]'::jsonb) AS refund_items
        FROM mbox.refunds refund
        JOIN mbox.payments payment ON payment.tenant_id=refund.tenant_id
          AND payment.store_id=refund.store_id AND payment.id=refund.payment_id
        WHERE refund.tenant_id=$1::uuid AND refund.store_id=$2::uuid AND refund.id=$3::uuid
      `, [scope.tenantId, scope.storeId, refundId])
      const row = result.rows[0]
      if (row === undefined) throw new OnlinePaymentUnavailableError('退款记录不存在')
      if (row.refund_status !== 'processing') {
        throw new OnlinePaymentUnavailableError('退款须先由服务人员申请、另一位有权人员审核，批准后进入执行')
      }
      if (row.provider_submission_state === 'manual_review') {
        throw new OnlinePaymentUnavailableError('这笔历史退款缺少可证明的支付机构提交状态，必须人工复核')
      }
      if (row.payment_provider !== 'postar' || !['succeeded', 'partially_refunded'].includes(row.payment_status)) {
        throw new OnlinePaymentUnavailableError('这笔退款不属于可执行的星驿线上付款')
      }
      requireProviderTransactionId(row)
      refundSettlementChannel(row)
      return row
    }, { readOnly: true })
  }

  private recordRefundObservation(
    scope: Readonly<StoreScope>,
    refundId: string,
    observation: Readonly<ProviderRefundObservation>,
  ): Promise<void> {
    return this.transactions.run(scope, async (transaction) => {
      const updated = await transaction.query(`
        UPDATE mbox.refunds
        SET provider_submission_state='submitted',
          provider_snapshot=provider_snapshot || jsonb_build_object(
          'merchantRefundId', $4::text,
          'providerStatus', $5::text,
          'occurredAt', $6::text
        ), updated_at=clock_timestamp()
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
          AND status='processing'
          AND provider_submission_state IN ('submitting', 'submitted')
          AND merchant_refund_id=$4::text
      `, [
        scope.tenantId, scope.storeId, refundId,
        observation.refundId, observation.status, observation.occurredAt,
      ])
      if (updated.rowCount !== 1) throw new OnlinePaymentUnknownError()
    })
  }

  private recordVerifiedSubmitRejection(
    scope: Readonly<StoreScope>,
    context: Readonly<RefundExecutionRow>,
    observation: Readonly<ProviderRefundObservation>,
    queryBindingId: string,
  ): Promise<string> {
    return this.providerObservations.recordRefund({
      scope,
      provider: 'postar',
      verificationKind: 'active_query_binding',
      providerEventId: providerObservationEventId([
        'refund-submit-rejection', queryBindingId, context.refund_id, observation.refundId,
        observation.status, observation.amount, observation.currency, observation.occurredAt,
        observation.failureReason ?? '',
      ]),
      integrationRef: 'postar-refund-submit-rejection',
      refundPublicId: context.refund_public_id,
      providerTransactionId: observation.providerRefundTransactionId ?? observation.refundId,
      originalProviderTransactionId: observation.originalProviderTransactionId,
      reportedAmountMinor: observation.amount,
      reportedCurrency: observation.currency,
      status: 'failed',
      occurredAt: observation.occurredAt,
      evidence: refundQueryEvidence(observation),
    })
  }

  private claimRefundSubmission(scope: Readonly<StoreScope>, refundId: string): Promise<boolean> {
    return this.transactions.run(scope, async (transaction) => {
      const claimed = await transaction.query(`
        UPDATE mbox.refunds
        SET merchant_refund_id=$4::text,
          provider_submission_started_at=clock_timestamp(),
          provider_submission_state='submitting',
          provider_snapshot=provider_snapshot || jsonb_build_object(
          'merchantRefundId', $4::text,
          'providerStatus', 'submission_started',
          'occurredAt', clock_timestamp()::text
        ), updated_at=clock_timestamp()
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
          AND status='processing' AND provider_submission_state='not_started'
      `, [scope.tenantId, scope.storeId, refundId, merchantRefundId(refundId)])
      return claimed.rowCount === 1
    })
  }
}

function providerPresentation(method: string): ProviderPresentation {
  if (method === 'jsapi') return 'jsapi'
  if (method === 'native_qr') return 'qr'
  if (method === 'auth_code') return 'barcode'
  throw new OnlinePaymentUnavailableError('当前付款方式不是线上支付')
}

function clientPaymentPresentation(
  presentation: ProviderPresentation,
  payload: Readonly<Record<string, unknown>> | null | undefined,
): OnlinePaymentAction['presentation'] {
  if (payload && typeof payload.tradeNO === 'string' && payload.tradeNO.trim().length > 0
    && typeof payload.paySign !== 'string') {
    return 'alipay_jsapi'
  }
  if (payload?.presentation === 'alipay_jsapi') return 'alipay_jsapi'
  return presentation
}

function clientPaymentPayload(
  payload: Readonly<Record<string, unknown>> | null | undefined,
): Readonly<Record<string, unknown>> | null {
  if (payload === null || payload === undefined) return null
  if (typeof payload.tradeNO === 'string' && payload.tradeNO.trim().length > 0
    && typeof payload.paySign !== 'string') {
    return { presentation: 'alipay_jsapi', tradeNO: payload.tradeNO.trim() }
  }
  return payload
}

function providerRemark(context: Readonly<ProviderPaymentContext>): string {
  if (context.payableKind === 'activity_registration') {
    return `MBOX ACTIVITY ${context.activityRegistrationPublicId ?? context.publicId}`.slice(0, 60)
  }
  return `MBOX ${context.tableCode ?? 'TABLE'} ${context.orderPublicId ?? context.publicId}`.slice(0, 60)
}

function environmentSecrets(config: Readonly<NormalizedPaymentRuntimeConfig>): PaymentProviderSecretSource {
  return {
    async getSecret(name) {
      if (name === 'postar.agencyId') return config.agencyId
      if (name === 'postar.publicKey') return config.publicKey
      throw new OnlinePaymentUnavailableError('支付安全配置不完整')
    },
  }
}

function fetchHttpClient(timeoutMs: number): PostarHttpClient {
  return {
    async post(request) {
      const response = await fetch(request.url, {
        method: 'POST',
        headers: request.headers,
        body: Buffer.from(request.body),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const body = new Uint8Array(await response.arrayBuffer())
      if (body.byteLength > 1_048_576) throw new Error('星驿HTTP响应超过1MB限制')
      const headers: Record<string, string> = {}
      response.headers.forEach((value, key) => { headers[key] = value })
      return { status: response.status, headers, body }
    },
  }
}

function runtimeMetadataSource(config: Readonly<NormalizedPaymentRuntimeConfig>): PostarTransactionMetadataSource {
  const unavailable = async (): Promise<never> => { throw new Error('规范化支付查询尚未接入此适配器实例') }
  return {
    getPaymentMetadata: unavailable,
    getRefundMetadata: async (request) => ({
      merchantId: config.merchantId,
      tag: request.settlementChannel === 'wechat' ? '2'
        : request.settlementChannel === 'alipay' ? '1'
          : request.settlementChannel === 'unionpay' ? '9'
            : await unavailable(),
    }),
    getRefundQueryMetadata: unavailable,
  }
}

function merchantRefundId(refundId: string): string {
  const value = refundId.replaceAll('-', '')
  if (!/^[A-Fa-f0-9]{32}$/.test(value)) throw new OnlinePaymentUnavailableError('内部退款编号不能映射为支付机构退款单号')
  return value
}

function requireMerchantRefundId(context: Readonly<RefundExecutionRow>): string {
  if (!['submitting', 'submitted'].includes(context.provider_submission_state)) {
    throw new OnlinePaymentUnavailableError('退款尚未建立可查询的支付机构提交凭据')
  }
  const expected = merchantRefundId(context.refund_id)
  if (context.merchant_refund_id !== expected) {
    throw new OnlinePaymentUnavailableError('退款支付机构单号与内部退款记录不匹配')
  }
  return expected
}

function requireProviderTransactionId(context: Readonly<RefundExecutionRow>): string {
  const value = context.provider_transaction_id
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new OnlinePaymentUnavailableError('原支付缺少已绑定的星驿支付订单号')
  }
  return value
}

function refundSettlementChannel(context: Readonly<RefundExecutionRow>): Extract<SettlementChannel, 'wechat' | 'alipay' | 'unionpay'> {
  const channel = context.settlement_channel
  if (channel === 'wechat' || channel === 'alipay' || channel === 'unionpay') return channel
  throw new OnlinePaymentUnavailableError('原支付的结算渠道未被验签回执或主动查单确认，不能自动退款')
}

function refundSubmissionDate(context: Readonly<RefundExecutionRow>): string {
  const submittedAt = context.provider_submission_started_at
  if (typeof submittedAt !== 'string' || !Number.isFinite(Date.parse(submittedAt))) {
    throw new OnlinePaymentUnavailableError('退款缺少首次提交时间，不能猜测支付机构查询日期')
  }
  return postarOrderDate(submittedAt)
}

function refundItems(context: Readonly<RefundExecutionRow>): RefundItem[] {
  if (!Array.isArray(context.refund_items)) return []
  return context.refund_items.flatMap((value) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return []
    const row = value as Record<string, unknown>
    if (typeof row.orderId !== 'string' || typeof row.orderItemId !== 'string') return []
    const amount = safeMinor(row.amount as string | number, '退款分配金额')
    return [{ orderId: row.orderId, orderItemId: row.orderItemId, quantity: 1, unitPaidAmount: amount, amount }]
  })
}

function safeMinor(value: string | number, label: string): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new OnlinePaymentUnavailableError(`${label}无效`)
  return parsed
}

function onlineRefundResult(
  context: Readonly<RefundExecutionRow>,
  observation: ProviderRefundObservation,
  verifiedObservationId: string | null,
  observationIntegrationRef: string | null,
): OnlineRefundResult {
  return {
    refundId: context.refund_id,
    refundPublicId: context.refund_public_id,
    merchantRefundId: requireMerchantRefundId(context),
    paymentPublicId: context.payment_public_id,
    originalProviderTransactionId: requireProviderTransactionId(context),
    amountMinor: safeMinor(context.amount_minor, '退款金额'),
    currency: context.currency,
    observation,
    verifiedObservationId,
    observationIntegrationRef,
  }
}

function paymentQueryEvidence(observation: Readonly<ProviderPaymentObservation>) {
  return {
    providerStatus: observation.status,
    providerOrderId: observation.providerTransactionId,
    providerReportedAmountMinor: observation.providerReportedAmount ?? observation.amount,
    occurredAt: observation.occurredAt,
    ...(observation.settlementChannel === undefined
      ? {}
      : { channel: observation.settlementChannel }),
  }
}

function isTerminalPaymentObservation(status: ProviderPaymentObservation['status']): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'closed'
}

async function queryPaymentWithUnknownBoundary(
  adapter: Pick<OnlinePaymentAdapter, 'queryPayment'>,
  request: Parameters<OnlinePaymentAdapter['queryPayment']>[0],
  secrets: PaymentProviderSecretSource,
): Promise<ProviderPaymentObservation> {
  return providerOperationWithUnknownBoundary(() => adapter.queryPayment(request, { secrets }))
}

async function providerOperationWithUnknownBoundary<Result>(
  operation: () => Promise<Result>,
  kind: 'query' | 'close' = 'query',
): Promise<Result> {
  try {
    return await operation()
  } catch (error) {
    // A rejected, malformed or unreachable provider query/close response is
    // not evidence of success or failure. Keep the financial fact unknown so
    // callers and the background worker can release operations without
    // inventing a result.
    if (error instanceof OnlinePaymentUnknownError) throw error
    throw new OnlinePaymentUnknownError(error, kind)
  }
}

interface ProviderFailureDiagnostic {
  operation: 'query' | 'close'
  category: 'timeout' | 'network' | 'http' | 'provider_rejected' | 'invalid_response' | 'unknown'
  errorCode: string
  source?: string
  providerCode?: string
  httpStatus?: number
}

function providerFailureDiagnostic(error: unknown, operation: 'query' | 'close'): ProviderFailureDiagnostic {
  const outer = error instanceof Error ? error : new Error()
  const nested = outer.cause instanceof Error ? outer.cause : outer
  const rawCode = 'code' in nested && typeof nested.code === 'string' ? nested.code : ''
  const networkCode = /^(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|ABORT_ERR|UND_ERR_[A-Z_]+)$/.test(rawCode) ? rawCode : ''
  const timeout = /TIMEOUT|TIMEDOUT/.test(networkCode) || [outer.name,nested.name].some(name=>['TimeoutError','AbortError'].includes(name))
  const httpStatus = Number(outer.message.match(/^星驿HTTP响应异常: ([1-5][0-9]{2})$/)?.[1]) || undefined
  const rejected = outer instanceof PostarPaymentRejectedError
  const invalid = outer instanceof SyntaxError || /签名|缺失|无效|JSON|不匹配|必须|unmappable|未知星驿.*状态/i.test(outer.message)
  const source = outer.stack?.split('\n').slice(1).flatMap(line => (
    line.match(/\/server\/[A-Za-z0-9_./-]+\.(?:js|ts):[0-9]+:[0-9]+/g) ?? []
  )).slice(0,3).join(' <- ') || undefined
  return { operation, category: timeout ? 'timeout' : networkCode ? 'network' : httpStatus ? 'http' : rejected ? 'provider_rejected' : invalid ? 'invalid_response' : 'unknown',
    errorCode: networkCode || (httpStatus ? `HTTP_${httpStatus}` : rejected ? 'PROVIDER_REJECTED' : outer instanceof SyntaxError ? 'INVALID_JSON' : invalid ? 'INVALID_PROVIDER_RESPONSE' : 'PROVIDER_ERROR'), source,
    ...(httpStatus ? { httpStatus } : {}),
    ...(rejected ? { providerCode: outer.providerCode } : {}) }
}

function refundQueryEvidence(observation: Readonly<ProviderRefundObservation>) {
  return {
    providerStatus: observation.status,
    providerOrderId: observation.providerRefundTransactionId ?? observation.providerRefundId,
    merchantRefundId: observation.refundId,
    providerReportedAmountMinor: observation.amount,
    occurredAt: observation.occurredAt,
  }
}

function postarOrderDate(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) throw new OnlinePaymentUnknownError()
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value
  const result = `${part('year') ?? ''}${part('month') ?? ''}${part('day') ?? ''}`
  if (!/^\d{8}$/.test(result)) throw new OnlinePaymentUnknownError()
  return result
}

function unsupportedBillSource(): PostarSftpBillSource {
  return { async downloadBill(): Promise<never> { throw new Error('星驿SFTP账单尚未配置') } }
}

function trustedIp(value: string): string {
  try{return normalizePaymentClientIp(value)}catch{throw new OnlinePaymentUnavailableError('无法确认支付终端网络地址')}
}

function clientNetworkSnapshot(value: string): Readonly<Record<string, string>> {
  const normalized = trustedIp(value)
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalized)) {
    const octets = normalized.split('.')
    return { family: 'ipv4', maskedPrefix: `${octets[0]}.${octets[1]}.${octets[2]}.x`, source: 'trusted_request_ip' }
  }
  const groups = normalized.split(':').filter(Boolean).slice(0, 3)
  return { family: 'ipv6', maskedPrefix: `${groups.join(':')}::`, source: 'trusted_request_ip' }
}

function safeOperator(value: string): string {
  const normalized = value.replace(/[^A-Za-z0-9]/g, '').slice(0, 32)
  return normalized || 'MBOX'
}

function safeErrorCode(error: unknown): string {
  if (error instanceof PostarPaymentRejectedError || error instanceof PostarPaymentNotSubmittedError) return error.diagnosticCode
  const name = error instanceof Error ? error.name : 'UnknownError'
  return name.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 128) || 'UnknownError'
}
