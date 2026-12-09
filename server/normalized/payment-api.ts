import { GuestTableTransferredError } from './guest-session-repository.js'
import {registerStaffTableCreditApi} from './staff-table-credit-api.js'
import { ProductSaleQuantityUnavailableError } from './product-sale-quantity-repository.js'
import { readCashierTodoSummary } from './cashier-todo-summary.js'
import {RefundRequiresCaseDecisionError} from './refund-case-decision.js'
import { InventoryReturnCostProjectionBusyError } from './inventory-return-cost-projection.js'
import { safePaymentErrorCode, safePaymentErrorLocation } from './pending-online-payment-reconciliation.js'
import {REFUND_PURPOSES,type RefundPurpose} from '../../src/shared/refund-purpose.js'
import { createHash, randomUUID } from 'node:crypto'
import { Transform } from 'node:stream'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import type { AuditActor, CommandExecution, JsonObject, JsonValue } from './command-executor.js'
import {
  IdempotencyConflictError,
  IdempotencyInProgressError,
  IdempotencyRecordError,
} from './command-executor.js'
import { HistoricalCollectionChangedError, type PaymentCommandService } from './payment-command-service.js'
import type { CashierWorkbenchView } from '../../src/shared/cashier-workbench-contracts.js'
import type { CashierWorkbenchQueryInput } from './cashier-workbench-query.js'
import {
  OrderNotPayableError, PaymentCapturePendingError,
  PaymentCallbackMismatchError,
  PaymentEvidenceError,
  ManualCollectionBalanceChangedError,
  PaymentNotFoundError,
  PaymentTransitionError,
  type Payment,
  type PaymentProvider,
} from './payment-repository.js'
import {
  PaymentAuthorizationError,
  sanitizeClientPaymentHints,
  sanitizeClientRefundEvidence,
  sanitizeProviderSnapshot,
} from './payment-security-policy.js'
import { ReconciliationConflictError, type ReconciliationEntry } from './reconciliation-repository.js'
import {
  RefundApprovalRequiredError,
  RefundCallbackMismatchError,
  RefundLimitError,
  RefundNotFoundError,
  RefundTransitionError,
  type Refund,
  type RefundAllocation,
} from './refund-repository.js'
import {
  NormalizedAuthenticationRequiredError,
  NormalizedStoreUnavailableError,
  TrustedStoreScopeError,
} from './normalized-request-context.js'
import { StaffAccessDeniedError, StaffNotFoundError } from './staff-access-repository.js'
import { StaffSessionNotFoundError } from './staff-session-repository.js'
import type { ScopedPostgresTransactionRunner, StoreScope } from './transaction-runner.js'
import type {
  OnlinePaymentAction,
  OnlinePaymentQueryResult,
  OnlinePaymentService,
} from './online-payment-service.js'
import type { OnlineRefundResult } from './online-payment-service.js'
import {
  OnlinePaymentAlreadyResolvedError,
  OnlinePaymentUnavailableError,
  OnlinePaymentUnknownError,
  OnlineRefundStatusUnknownError,
} from './online-payment-service.js'
import {
  ProviderPaymentInProgressError,
  ProviderPaymentMethodConflictError,
  ProviderPaymentStatusAccessError,
  ProviderPaymentUnknownError,
  WechatPaymentIdentityRequiredError,
} from './payment-provider-action-repository.js'
import { PostarPaymentRejectedError } from '../postar-adapter.js'
import type { ProviderObservationRecorderPort } from './provider-verification-observation.js'
import { requireGuestSessionIdFromActorRef } from './guest-table-authority.js'
import {
  UnpaidOrderCancellationConflictError,
  UnpaidOrderCancellationForbiddenError,
  UnpaidOrderCancellationNotFoundError,
  type CancelUnpaidOrderInput,
  type CancelUnpaidOrderResult,
} from './order-cancellation-repository.js'
import {
  OrderSettlementExceptionConflictError,
  OrderSettlementExceptionForbiddenError,
  OrderSettlementExceptionNotFoundError,
  type SettleCancelledUnpaidOrderInput,
  type SettleCancelledUnpaidOrderResult,
} from './order-settlement-exception-repository.js'
import {
  RecollectionAuthorizationConflictError,
  RecollectionAuthorizationRequiredError,
} from './recollection-authorization-repository.js'
import {
  ActivityRecollectionAuthorizationConflictError,
  ActivityRecollectionAuthorizationRequiredError,
} from './activity-recollection-authorization-repository.js'

type PaymentCommandPort = Pick<
  PaymentCommandService,
  | 'initiate'
  | 'recordManual'
  | 'recordManualActivity'
  | 'recordSucceededCallback'
  | 'recordProviderQueryResult'
  | 'requestRefund'
  | 'approveRefund'
  | 'rejectRefund'
  | 'beginRefundExecution'
  | 'recordProviderRefundResult'
  | 'recordManualRefundResult'
  | 'confirmCarryoverReview'
  | 'recordCarryoverFollowup'
  | 'authorizeRecollection'
  | 'authorizeActivityRecollection'
  | 'releaseUnresolvedForRetry'
  | 'authorizeProviderCloseForReplacement'
  | 'closeUnpresentedClosedDebtPayment'
>

type OnlinePaymentProvider = Extract<PaymentProvider, 'wechat' | 'postar' | 'simulation'>

export interface PaymentApiActorContext {
  scope: Readonly<StoreScope>
  actor: AuditActor
  businessDate: string
  tableSessionId?: string
  customerId?: string
}

export interface PaymentApiStaffContext extends PaymentApiActorContext {
  actor: Extract<AuditActor, { type: 'employee' }>
  employeeId: string
  capabilities: readonly string[]
}

export interface TrustedProviderMerchantIdentity {
  provider: Extract<OnlinePaymentProvider, 'wechat' | 'postar'>
  agencyId: string
  merchantId: string
  scope: Readonly<StoreScope>
  integrationRef: string
}

export interface ProviderVerificationInput {
  provider: OnlinePaymentProvider
  headers: Readonly<Record<string, string | string[] | undefined>>
  rawBody: Buffer
  body: unknown
}

export interface VerifiedPaymentCallback {
  merchant: TrustedProviderMerchantIdentity
  eventId: string
  businessIdentity: string
  paymentPublicId: string
  providerTransactionId: string
  amountMinor: number
  currency: string
  settlementChannel?: 'wechat' | 'alipay' | 'unionpay'
  occurredAt: string
  evidence?: JsonObject
}

export interface VerifiedRefundCallback {
  merchant: TrustedProviderMerchantIdentity
  eventId: string
  businessIdentity: string
  refundPublicId: string
  provider: Extract<OnlinePaymentProvider, 'wechat' | 'postar'>
  succeeded: boolean
  providerRefundId: string
  originalProviderTransactionId: string
  amountMinor: number
  currency: string
  occurredAt: string
  evidence?: JsonObject
}

export interface VerifiedFeeNotification {
  merchant: TrustedProviderMerchantIdentity
  eventId: string
  merchantOrderId: string
  providerOrderId: string
  amountMinor: number
  netAmountMinor: number
  feeMinor: number
  occurredAt: string
  evidenceHash: string
}

export type VerifiedProviderNotification =
  | { kind: 'payment'; value: VerifiedPaymentCallback }
  | { kind: 'refund'; value: VerifiedRefundCallback }
  | { kind: 'refund_processing'; value: VerifiedRefundCallback }
  | { kind: 'fee'; value: VerifiedFeeNotification }

export interface PaymentProviderVerifier {
  verifyNotification?(input: Readonly<ProviderVerificationInput>): Promise<VerifiedProviderNotification>
  verifyPaymentCallback(input: Readonly<ProviderVerificationInput>): Promise<VerifiedPaymentCallback>
  verifyRefundCallback(input: Readonly<ProviderVerificationInput>): Promise<VerifiedRefundCallback>
}

export interface ReconciliationListInput {
  scope: Readonly<StoreScope>
  employeeId: string
  businessDate: string
  entryType?: 'payment' | 'refund' | 'fee' | 'adjustment'
  cursor?: string
  limit: number
}

export interface ReconciliationListResult {
  entries: readonly ReconciliationEntry[]
  nextCursor: string | null
}

export interface ReconciliationQueryPort {
  list(input: Readonly<ReconciliationListInput>): Promise<ReconciliationListResult>
}

export interface CashierWorkbenchQueryPort {
  get(input: Readonly<CashierWorkbenchQueryInput>): Promise<CashierWorkbenchView>
}

export interface OrderCancellationPort {
  cancel(input: Readonly<CancelUnpaidOrderInput>): Promise<CancelUnpaidOrderResult>
}

export interface OrderSettlementExceptionPort {
  settle(input: Readonly<SettleCancelledUnpaidOrderInput>): Promise<SettleCancelledUnpaidOrderResult>
}

export interface PaymentApiOptions {
  commands: PaymentCommandPort
  transactions?: Pick<ScopedPostgresTransactionRunner, 'run'>
  providerVerifier: PaymentProviderVerifier
  providerObservations: ProviderObservationRecorderPort
  reconciliationQuery: ReconciliationQueryPort
  cashierWorkbenchQuery: CashierWorkbenchQueryPort
  orderCancellation: OrderCancellationPort
  orderSettlementException: OrderSettlementExceptionPort
  onlinePayments?: Pick<
    OnlinePaymentService,
    'create' | 'query' | 'querySystem' | 'assertAvailable' | 'resolveActivePayment'
    | 'requestRefund' | 'queryRefund' | 'listStalePendingPostarPaymentIds' | 'close'
  > & Partial<Pick<OnlinePaymentService, 'readInitiatedPaymentStatus' | 'recoverStaffBarcodeReceipt' | 'lookupStaffBarcode'>>
  resolveOnlinePaymentAvailable?: (scope: Readonly<StoreScope>) => Promise<boolean>
  onlinePaymentProvider?: 'postar' | 'simulation' | null
  resolveActorContext(request: FastifyRequest): Promise<PaymentApiActorContext> | PaymentApiActorContext
  resolveStaffContext(request: FastifyRequest): Promise<PaymentApiStaffContext> | PaymentApiStaffContext
  resolveProviderBusinessDate(
    merchant: Readonly<TrustedProviderMerchantIdentity>,
  ): Promise<string> | string
  createPublicId?: (kind: 'payment' | 'refund') => string
}

interface ApiErrorBody {
  error: { code: string; message: string; retryable?: boolean }
}

export class PaymentProviderVerificationError extends Error {
  constructor(message = '支付机构通知验签失败',
    readonly reason: 'signature_invalid' | 'merchant_unbound' | 'invalid_payload' | 'unsupported_notification' = 'signature_invalid') {
    super(message)
    this.name = 'PaymentProviderVerificationError'
  }
}

class PaymentApiRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PaymentApiRequestError'
  }
}

class PaymentActorBindingError extends Error {
  constructor() {
    super('请求中的员工身份与当前登录员工不一致')
    this.name = 'PaymentActorBindingError'
  }
}

const rawBodySymbol = Symbol('payment-callback-raw-body')
type RequestWithRawBody = FastifyRequest & { [rawBodySymbol]?: Buffer }

export const paymentApiPlugin: FastifyPluginAsync<PaymentApiOptions> = async (app, options) => {
  registerStaffTableCreditApi(app,options)
  const createPublicId = options.createPublicId ?? defaultPublicId
  app.addHook('preParsing', (request, _reply, payload, done) => {
    const chunks: Buffer[] = []
    const capture = new Transform({
      transform(chunk: Buffer | string, encoding, callback) {
        const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding)
        chunks.push(value)
        callback(null, value)
      },
      flush(callback) {
        ;(request as RequestWithRawBody)[rawBodySymbol] = Buffer.concat(chunks)
        callback()
      },
    })
    done(null, payload.pipe(capture))
  })

  app.post('/payments', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveActorContext(options, request)
    const body = readObject(request.body, '请求正文')
    assertActorBinding(body, context.actor)
    const provider = readOnlineProvider(body.provider)
    const method = readOnlineMethod(body.method)
    assertOnlineMethod(provider, method)
    if (options.resolveOnlinePaymentAvailable !== undefined
      && !(await options.resolveOnlinePaymentAvailable(context.scope))) {
      throw new OnlinePaymentUnavailableError('门店已暂停线上支付，请改用现场收款')
    }
    options.onlinePayments?.assertAvailable(provider === 'simulation' ? 'simulation' : 'postar')
    const idempotencyKey = readIdempotencyKey(request)
    const publicId = readOptionalString(body.publicId, 'publicId', 128, 8)
      ?? (options.createPublicId ? createPublicId('payment')
        : `P${createHash('sha256').update(`${context.scope.tenantId}:${context.scope.storeId}:${idempotencyKey}`).digest('hex').slice(0, 32)}`)
    const providerSnapshot = sanitizeClientPaymentHints(
      readOptionalJsonObject(body.providerSnapshot, 'providerSnapshot'),
    )
    const {orderId,orderIds,amountMinor}=readOrderCollection(body)
    const ticketDiningConfirmationId=body.ticketDiningConfirmationId===undefined?undefined:readUuid(body.ticketDiningConfirmationId,'补款确认记录')
    if(ticketDiningConfirmationId && orderIds)throw new TypeError('退票补款须在原餐单单独收款')
    const expectedOutstandingMinor=body.expectedOutstandingMinor===undefined?undefined:readInteger(body.expectedOutstandingMinor,'确认剩余欠款',1,Number.MAX_SAFE_INTEGER)
    const carryoverCollection=readDirectCarryoverCollection(body)
    assertActorPaymentMethod(context.actor, method)
    const customerAuthCode = method === 'auth_code'
      ? readString(body.customerAuthCode, 'customerAuthCode', 32, 16)
      : undefined
    const customerAuthCodeHash = customerAuthCode === undefined
      ? null
      : createHash('sha256').update('mbox:payment-auth-code:v1:').update(customerAuthCode).digest('hex')
    const principal = paymentInitiationPrincipal(context)
    const execution = await options.commands.initiate({
        ...metadata(request, context, idempotencyKey, {
          orderId, orderIds:orderIds??null, amountMinor:amountMinor??null,
          ...(expectedOutstandingMinor===undefined?{}:{expectedOutstandingMinor}),
          ...(ticketDiningConfirmationId?{ticketDiningConfirmationId}:{}),
          ...(carryoverCollection===undefined?{}:{carryoverCollection}),
          publicId,
          provider,
          method,
          customerAuthCodeHash,
          providerSnapshot: providerSnapshot ?? null,
          principal: principalToJson(principal),
        }),
        orderId, orderIds, amountMinor,
        ...(expectedOutstandingMinor===undefined?{}:{expectedOutstandingMinor}),
          ...(ticketDiningConfirmationId?{ticketDiningConfirmationId}:{}),
          ...(carryoverCollection===undefined?{}:{carryoverCollection}),
        publicId,
        provider,
        method,
        providerSnapshot,
        principal,
      })
    let payment = execution.value
    let action: OnlinePaymentAction | null = null
    if (options.onlinePayments) {
      try {
        action = await options.onlinePayments.create({
          scope: context.scope, paymentId: payment.id, principal, clientIp: request.ip,
          operatorId: context.actor.type === 'employee' ? context.actor.employeeId : 'MBOXGUEST',
          idempotencyKey, ...(customerAuthCode === undefined ? {} : { customerAuthCode }),
        })
      } catch (error) {
        if (principal.type !== 'employee' || method !== 'auth_code' || !options.onlinePayments.recoverStaffBarcodeReceipt
          || !(error instanceof OnlinePaymentAlreadyResolvedError || error instanceof OnlinePaymentUnknownError
            || error instanceof ProviderPaymentUnknownError || error instanceof ProviderPaymentInProgressError)) throw error
        // A signed callback can commit before the synchronous submission returns.
        // Read only the original employee's bound attempt. Never resubmit to the provider.
        const receipt = await options.onlinePayments.recoverStaffBarcodeReceipt(context.scope, payment.id, principal.employeeId, idempotencyKey)
        if (!receipt) throw error
        payment = receipt.payment
        action = receipt.action
      }
    }
    // This association is returned only after the original command fingerprint and
    // the locked, immutable payment allocations have been checked by initiate.
    const response=paymentExecutionResponse({...execution, value: payment},action)
    return reply.code(execution.replayed ? 200 : 201).send({...response,meta:{...response.meta,requestBinding:{
      protocol:1,idempotencyKey,requestedPublicId:publicId,paymentId:execution.value.id,
      paymentPublicId:execution.value.publicId,orderIds:orderIds??[orderId],amountMinor:execution.value.amountMinor,
      provider,method,employeeId:context.actor.type==='employee'?context.actor.employeeId:null,
    }}})
  }))

  app.post<{Params:{paymentId:string}}>('/payments/:paymentId/close-unpresented-history',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await resolveStaffContext(options,request)
    const body=readObject(request.body,'请求正文');assertActorBinding(body,context.actor)
    const paymentId=readUuid(request.params.paymentId,'paymentId'),reason=readString(body.reason,'reason',500,4),key=readIdempotencyKey(request)
    const execution=await options.commands.closeUnpresentedClosedDebtPayment({...metadata(request,context,key,{paymentId,reason}),paymentId,reason})
    return reply.code(execution.replayed?200:201).send(executionResponse(execution))
  }))

  // A dedicated path fails closed against older nodes during a rolling deployment.
  for (const path of ['/payments/manual', '/payments/manual/closed-debt']) app.post(path, async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveStaffContext(options, request)
    const body = readObject(request.body, '请求正文')
    assertActorBinding(body, context.actor)
    const provider = readManualProvider(body.provider)
    const method = readManualMethod(body.method)
    assertManualMethod(provider, method)
    const idempotencyKey = readIdempotencyKey(request)
    const evidence: JsonObject = {
      // Existing clients keep their supplied receipt and replay fingerprint.
      // New cash forms omit it; the same attempt always gets the same number.
      receiptReference: provider === 'cash' && (body.receiptReference === undefined || typeof body.receiptReference==='string' && body.receiptReference.trim()==='')
        ? `CASH-${createHash('sha256').update(`${context.scope.tenantId}:${context.scope.storeId}:${idempotencyKey}`).digest('hex')}`
        : readString(body.receiptReference, 'receiptReference', 256, 3),
      collectedByEmployeeId: context.employeeId,
      ...(body.terminalId === undefined
        ? {}
        : { terminalId: readString(body.terminalId, 'terminalId', 128) }),
      ...(provider === 'external_manual'
        ? {
            externalMethodCode: readExternalManualMethodCode(body.externalMethodCode),
            collectionNote: readString(body.collectionNote, 'collectionNote', 500, 2),
          }
        : {}),
    }
    const publicId = readOptionalString(body.publicId, 'publicId', 128, 8)
      ?? (options.createPublicId ? createPublicId('payment')
        : `P${createHash('sha256').update(`${context.scope.tenantId}:${context.scope.storeId}:${idempotencyKey}`).digest('hex').slice(0, 32)}`)
    const {orderId,orderIds,amountMinor}=readOrderCollection(body)
    const ticketDiningConfirmationId=body.ticketDiningConfirmationId===undefined?undefined:readUuid(body.ticketDiningConfirmationId,'补款确认记录')
    if(ticketDiningConfirmationId && orderIds)throw new TypeError('退票补款须在原餐单单独收款')
    const expectedOutstandingMinor=body.expectedOutstandingMinor===undefined?undefined:readInteger(body.expectedOutstandingMinor,'确认剩余欠款',1,Number.MAX_SAFE_INTEGER)
    const carryoverCollection=readDirectCarryoverCollection(body)
    if (path === '/payments/manual/closed-debt' && body.closedDebtGuard === undefined) throw new TypeError('历史补收必须确认原欠款金额和授权')
    const closedDebtGuard = body.closedDebtGuard === undefined ? undefined : (() => {
      if (orderIds !== undefined || amountMinor !== undefined) throw new TypeError('历史欠款只支持原单全额补收')
      const guard = readObject(body.closedDebtGuard, '历史欠款确认')
      return {amountMinor: readInteger(guard.amountMinor, '确认欠款金额', 1, Number.MAX_SAFE_INTEGER), authorizationId: readUuid(guard.authorizationId, '原重新收款授权')}
    })()
    const execution = await options.commands.recordManual({
      ...metadata(request, context, idempotencyKey, {
        orderId, orderIds:orderIds??null, amountMinor:amountMinor??null,
          ...(expectedOutstandingMinor===undefined?{}:{expectedOutstandingMinor}),
          ...(ticketDiningConfirmationId?{ticketDiningConfirmationId}:{}),
          ...(carryoverCollection===undefined?{}:{carryoverCollection}),
        ...(closedDebtGuard === undefined ? {} : {closedDebtGuard}),
        publicId,
        provider,
        method,
        evidence,
      }),
      orderId, orderIds, amountMinor,
        ...(expectedOutstandingMinor===undefined?{}:{expectedOutstandingMinor}),
          ...(ticketDiningConfirmationId?{ticketDiningConfirmationId}:{}),
          ...(carryoverCollection===undefined?{}:{carryoverCollection}),
      ...(closedDebtGuard === undefined ? {} : {closedDebtGuard}),
      publicId,
      provider,
      method,
      evidence,
    })
    return reply.code(execution.replayed ? 200 : 201).send(executionResponse(execution))
  }))

  /**
   * Activities deliberately use a separate payable kind from table orders.
   * Keep their staff-only manual collection endpoint beside the general
   * cashier endpoints so cash/POS/other money is never recorded as an order.
   */
  app.post<{ Params: { registrationPublicId: string } }>(
    '/activity-registrations/:registrationPublicId/manual-collections',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request)
      requireStaffCapability(context, 'community.activity.cashier')
      const body = readObject(request.body, '请求正文')
      assertActorBinding(body, context.actor)
      const expectedAmountMinor = body.expectedAmountMinor === undefined ? undefined : readInteger(body.expectedAmountMinor, 'expectedAmountMinor', 1, Number.MAX_SAFE_INTEGER)
      const provider = readManualProvider(body.provider)
      const method = readManualMethod(body.method)
      assertManualMethod(provider, method)
      const idempotencyKey = readIdempotencyKey(request)
      const evidence: JsonObject = {
        receiptReference: provider === 'cash' && (body.receiptReference === undefined || typeof body.receiptReference==='string' && body.receiptReference.trim()==='')
          ? `CASH-ACTIVITY-${createHash('sha256').update(`${context.scope.tenantId}:${context.scope.storeId}:${idempotencyKey}`).digest('hex')}`
          : readString(body.receiptReference, 'receiptReference', 256, 3),
        collectedByEmployeeId: context.employeeId,
        ...(body.terminalId === undefined
          ? {}
          : { terminalId: readString(body.terminalId, 'terminalId', 128) }),
        ...(provider === 'external_manual'
          ? {
              externalMethodCode: readExternalManualMethodCode(body.externalMethodCode),
              collectionNote: readString(body.collectionNote, 'collectionNote', 500, 2),
            }
          : {}),
      }
      const registrationPublicId = readString(
        request.params.registrationPublicId,
        'registrationPublicId',
        128,
        8,
      )
      const publicId = readOptionalString(body.publicId, 'publicId', 128, 8)
        ?? await defaultCommandPublicId(options, context.scope, 'payment.activity.manual-record', idempotencyKey, 'payment')
      const execution = await options.commands.recordManualActivity({
        ...metadata(request, context, idempotencyKey, {
          registrationPublicId,
          ...(expectedAmountMinor === undefined ? {} : { expectedAmountMinor }),
          publicId,
          provider,
          method,
          evidence,
        }),
        registrationPublicId,
        expectedAmountMinor,
        publicId,
        provider,
        method,
        evidence,
      })
      return reply.code(execution.replayed ? 200 : 201).send(executionResponse(execution))
    }),
  )

  app.post<{ Params: { orderId: string } }>('/orders/:orderId/carryover-review', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveStaffContext(options, request)
    requireStaffCapability(context, 'payment.history.collect')
    requireStaffCapability(context, 'reconciliation.view')
    const body = readObject(request.body, '请求正文')
    assertActorBinding(body, context.actor)
    const orderId = readUuid(request.params.orderId, 'orderId')
    const amountMinor = readInteger(body.amountMinor, '确认欠款金额', 0, Number.MAX_SAFE_INTEGER)
    const reason = readString(body.reason, '核对依据', 500, 4)
    const basis = readObject(body.basis, '原单核对依据') as JsonObject
    if (body.confirmed !== true) throw new TypeError('请确认实际消费、未收金额及原单依据')
    const execution = await options.commands.confirmCarryoverReview({
      ...metadata(request, context, readIdempotencyKey(request), {orderId,amountMinor,basis,reason}),
      orderId,amountMinor,basis,reason,
    })
    return reply.code(execution.replayed ? 200 : 201).send(executionResponse(execution))
  }))

  app.post<{ Params: { orderId: string } }>('/orders/:orderId/carryover-followup', async(request,reply)=>handleRoute(reply,async()=>{
    const context=await resolveStaffContext(options,request)
    requireStaffCapability(context,'reconciliation.view')
    if(!context.capabilities.includes('payment.history.collect'))requireStaffCapability(context,'reconciliation.manage')
    const body=readObject(request.body,'请求正文')
    assertActorBinding(body,context.actor)
    const orderId=readUuid(request.params.orderId,'orderId')
    const note=readString(body.note,'跟进说明',500,4)
    const execution=await options.commands.recordCarryoverFollowup({
      ...metadata(request,context,readIdempotencyKey(request),{orderId,note}),orderId,note,
    })
    return reply.code(execution.replayed?200:201).send(executionResponse(execution))
  }))

  app.post<{ Params: { orderId: string } }>('/orders/:orderId/recollection-authorizations', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveStaffContext(options, request)
    const body = readObject(request.body, '请求正文')
    assertActorBinding(body, context.actor)
    const orderId = readUuid(request.params.orderId, 'orderId')
    const reason = readString(body.reason, 'reason', 500, 4)
    const idempotencyKey = readIdempotencyKey(request)
    const execution = await options.commands.authorizeRecollection({
      ...metadata(request, context, idempotencyKey, { orderId, reason }),
      orderId,
      reason,
    })
    return reply.code(execution.replayed ? 200 : 201).send(executionResponse(execution))
  }))

  app.post<{ Params: { registrationPublicId: string } }>(
    '/activity-registrations/:registrationPublicId/recollection-authorizations',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request)
      requireStaffCapability(context, 'community.activity.cashier')
      const body = readObject(request.body, '请求正文')
      assertActorBinding(body, context.actor)
      const registrationPublicId = readString(
        request.params.registrationPublicId,
        'registrationPublicId',
        128,
        8,
      )
      const reason = readString(body.reason, 'reason', 500, 4)
      const idempotencyKey = readIdempotencyKey(request)
      const execution = await options.commands.authorizeActivityRecollection({
        ...metadata(request, context, idempotencyKey, { registrationPublicId, reason }),
        registrationPublicId,
        reason,
      })
      return reply.code(execution.replayed ? 200 : 201).send(executionResponse(execution))
    }),
  )

  app.post<{ Params: { paymentId: string } }>(
    '/payments/:paymentId/retry-release',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request)
      const body = readOptionalObject(request.body)
      assertActorBinding(body, context.actor)
      const paymentId = readUuid(request.params.paymentId, 'paymentId')
      const reason = readOptionalString(body.reason, 'reason', 500, 4)
        ?? '未收到明确成功结果，保留原支付待核对并改用其他方式收款'
      const idempotencyKey = readIdempotencyKey(request)
      const execution = await options.commands.releaseUnresolvedForRetry({
        ...metadata(request, context, idempotencyKey, { paymentId, reason }),
        paymentId,
        reason,
      })
      return reply.send(executionResponse(execution))
    }),
  )

  app.post<{Params:{paymentId:string}}>('/payments/:paymentId/provider-close',async(request,reply)=>handleRoute(reply,async()=>{
    if(!options.onlinePayments) throw new OnlinePaymentUnavailableError()
    const context=await resolveStaffContext(options,request)
    requireStaffCapability(context,'payment.initiate.staff');requireStaffCapability(context,'reconciliation.view')
    const body=readObject(request.body,'请求正文');assertActorBinding(body,context.actor)
    const paymentId=readUuid(request.params.paymentId,'paymentId'),reason=readString(body.reason,'reason',500,4)
    const expectedAmountMinor=readPositiveMinor(body.expectedAmountMinor,'原付款整笔金额')
    const key=readIdempotencyKey(request)
    await options.commands.authorizeProviderCloseForReplacement({...metadata(request,context,key,{paymentId,reason,expectedAmountMinor}),paymentId,reason,expectedAmountMinor})
    let closed:OnlinePaymentQueryResult
    try { closed=await options.onlinePayments.close({scope:context.scope,paymentId,closeBindingId:key,principal:paymentInitiationPrincipal(context)}) }
    catch(error) {
      if(!(error instanceof OnlinePaymentAlreadyResolvedError)) throw error
      return reply.send({data:{id:error.context.id,publicId:error.context.publicId,status:error.paymentStatus,amountMinor:error.context.amountMinor,currency:error.context.currency},meta:{replayed:false,resultSource:'local_payment',providerClosed:false}})
    }
    // A provider success wins the race: apply money instead of pretending to close it.
    // Observation id supplies a stable recovery key even across a callback/query race.
    const execution=await recordOnlinePaymentObservation(options,request,context,closed,
      `provider-close-${closed.verifiedObservationId ?? createHash('sha256').update(key).digest('hex')}`,'postar-staff-close')
    if(!execution) throw new OnlinePaymentUnknownError()
    return reply.send({...executionResponse(execution),meta:{replayed:execution.replayed,providerClosed:closed.observation.status==='closed'}})
  }))

  app.post<{ Params: { paymentId: string } }>(
    '/payments/:paymentId/provider-query',
    async (request, reply) => handleRoute(reply, async () => {
      if (options.onlinePayments === undefined) throw new OnlinePaymentUnavailableError()
      let context = await resolveActorContext(options, request)
      // Guests may query only their own payment through the bound table-session
      // principal. Staff use the same verified provider path, but only staff
      // expressly allowed to view reconciliation may inspect cross-day results.
      if (context.actor.type === 'employee') {
        const staffContext = await resolveStaffContext(options, request)
        requireStaffCapability(staffContext, 'reconciliation.view')
        context = staffContext
      }
      const paymentId = readUuid(request.params.paymentId, 'paymentId')
      const idempotencyKey = readIdempotencyKey(request)
      const principal = paymentInitiationPrincipal(context)
      let queried: OnlinePaymentQueryResult
      try {
        queried = await options.onlinePayments.query({
          scope: context.scope, paymentId, queryBindingId: idempotencyKey, principal,
        })
      } catch (error) {
        if (!(error instanceof OnlinePaymentAlreadyResolvedError) || context.actor.type !== 'employee') throw error
        // This is a current local read, not a new provider observation or a
        // command receipt. Expired/new keys must never be labelled replayed.
        return reply.send({
          data: { id: error.context.id, publicId: error.context.publicId,
            status: error.paymentStatus, amountMinor: error.context.amountMinor, currency: error.context.currency,
            queryResultSource: 'local_payment' },
          meta: { replayed: false, resultSource: 'local_payment', providerQueried: false },
        })
      }
      const execution = await recordOnlinePaymentObservation(
        options,
        request,
        context,
        queried,
        idempotencyKey,
        'postar-active-query',
      )
      if (execution !== null) return reply.send(executionResponse(execution))
      return reply.send({
        data: { publicId: queried.context.publicId, status: queried.localPaymentStatus ?? 'pending',
          ...(queried.localPaymentStatus === undefined ? {} : {
            queryObservation: { status: queried.observation.status, occurredAt: queried.observation.occurredAt },
          }) },
        meta: { replayed: false, ...(queried.localPaymentStatus === undefined ? {} : { localStatusRetained: true }) },
        provider: {
          status: queried.observation.status,
          occurredAt: queried.observation.occurredAt,
        },
      })
    }),
  )

  app.get<{Querystring: {sessionId: string; publicId: string}}>('/payments/staff-barcode-receipt', async (request, reply) => handleRoute(reply, async () => {
    const ctx = await resolveStaffContext(options, request)
    if (!ctx.capabilities.includes('payment.initiate.staff')) throw new PaymentAuthorizationError('无权核对本次收款')
    if (!options.onlinePayments?.lookupStaffBarcode) throw new OnlinePaymentUnavailableError()
    const receipt = await options.onlinePayments.lookupStaffBarcode(ctx.scope, readUuid(request.query.sessionId, 'sessionId'),
      ctx.employeeId, readIdempotencyKey(request), readString(request.query.publicId, 'publicId', 128, 8))
    reply.header('cache-control', 'private, no-store')
    return reply.send({data:receipt})
  }))

  app.get<{ Params: { paymentId: string } }>(
    '/payments/:paymentId/status',
    async (request, reply) => handleRoute(reply, async () => {
      if (options.onlinePayments?.readInitiatedPaymentStatus === undefined) {
        throw new OnlinePaymentUnavailableError()
      }
      const context = await resolveActorContext(options, request)
      const paymentId = readUuid(request.params.paymentId, 'paymentId')
      const principal = paymentInitiationPrincipal(context)
      // Polling is a passive local read. Provider queries are deliberately
      // limited to explicit staff/guest query actions and the reconciliation
      // worker, so a busy client cannot amplify channel traffic or keep the
      // payment sheet/table hostage to a slow external response.
      const payment = await options.onlinePayments.readInitiatedPaymentStatus({
        scope: context.scope,
        paymentId,
        principal,
      })
      reply.header('cache-control', 'private, no-store')
      reply.header('pragma', 'no-cache')
      return reply.send({ data: { id: payment.id, status: displayPaymentStatus(payment.status) } })
    }),
  )

  app.post<{ Params: { provider: string } }>(
    '/payments/providers/:provider/callback',
    async (request, reply) => handleRoute(reply, async () => {
      const provider = readCallbackProvider(request.params.provider)
      return receiveProviderNotification(options, request, reply, provider, 'payment')
    }),
  )

  app.post<{ Params: { paymentId: string } }>(
    '/payments/:paymentId/refunds',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request)
      const body = readObject(request.body, '请求正文')
      assertActorBinding(body, context.actor)
      const paymentId = readUuid(request.params.paymentId, 'paymentId')
      const reason = readString(body.reason, 'reason', 1_000, 2)
      const allocations = readRefundAllocations(body.allocations)
      if(body.purpose!==undefined&&(typeof body.purpose!=='string'||!REFUND_PURPOSES.includes(body.purpose as RefundPurpose)))throw new PaymentApiRequestError('请选择有效退款用途')
      const purpose=body.purpose as RefundPurpose|undefined
      const requestEvidence = sanitizeClientRefundEvidence(
        readOptionalJsonObject(body.requestEvidence, 'requestEvidence'),
      )
      const idempotencyKey = readIdempotencyKey(request)
      const publicId = readOptionalString(body.publicId, 'publicId', 128, 8)
        ?? await defaultCommandPublicId(options, context.scope, 'refund.request', idempotencyKey, 'refund')
      const execution = await options.commands.requestRefund({
        ...metadata(request, context, idempotencyKey, {
          paymentId,
          publicId,
          reason,
          allocations: allocations.map((allocation) => ({ ...allocation })),
          ...(purpose?{purpose}:{}),
          requestEvidence: requestEvidence ?? null,
        }),
        paymentId,
        publicId,
        reason,
        allocations,
        ...(purpose?{purpose}:{}),
        requestEvidence,
      })
      return reply.code(execution.replayed ? 200 : 201).send(executionResponse(execution))
    }),
  )

  app.post<{ Params: { refundId: string } }>(
    '/refunds/:refundId/approve',
    async (request, reply) => refundDecisionRoute(request, reply, options, 'approve'),
  )
  app.post<{ Params: { refundId: string } }>(
    '/refunds/:refundId/reject',
    async (request, reply) => refundDecisionRoute(request, reply, options, 'reject'),
  )
  app.post<{ Params: { refundId: string } }>(
    '/refunds/:refundId/execute',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request)
      const body = readOptionalObject(request.body)
      assertActorBinding(body, context.actor)
      const refundId = readUuid(request.params.refundId, 'refundId')
      const idempotencyKey = readIdempotencyKey(request)
      const execution = await options.commands.beginRefundExecution({
        ...metadata(request, context, idempotencyKey, { refundId }),
        refundId,
      })
      if (execution.value.paymentProvider !== 'postar') return reply.send(executionResponse(execution))
      if (options.onlinePayments === undefined) throw new OnlinePaymentUnavailableError('线上退款执行尚未配置')
      const providerQueryBindingId = providerResultIdempotencyKey(idempotencyKey)
      let provider: OnlineRefundResult
      let terminal: CommandExecution<Refund> | null
      try {
        provider = await options.onlinePayments.requestRefund(
          context.scope,
          refundId,
          providerQueryBindingId,
        )
        terminal = await applyTerminalRefundObservation(
          options, request, context, provider, providerQueryBindingId,
        )
      } catch (error) {
        if (
          error instanceof OnlinePaymentUnavailableError
          || error instanceof OnlineRefundStatusUnknownError
          || error instanceof PostarPaymentRejectedError
          || error instanceof RefundCallbackMismatchError
          || error instanceof RefundTransitionError
        ) {
          throw error
        }
        request.log.warn({
          operation: 'postar_refund_execute_outcome_unknown',
          refundRef: createHash('sha256').update(refundId).digest('hex').slice(0, 16),
          errorName: safeErrorName(error),
        }, 'Refund result requires a provider query')
        throw new OnlineRefundStatusUnknownError()
      }
      return reply.send(terminal === null
        ? { ...executionResponse(execution), provider: publicRefundObservation(provider) }
        : { ...executionResponse(terminal), provider: publicRefundObservation(provider) })
    }),
  )

  app.post<{ Params: { refundId: string } }>(
    '/refunds/:refundId/provider-query',
    async (request, reply) => handleRoute(reply, async () => {
      if (options.onlinePayments === undefined) throw new OnlinePaymentUnavailableError('线上退款查询尚未配置')
      const context = await resolveStaffContext(options, request)
      requireStaffCapability(context, 'refund.execute')
      const body = readOptionalObject(request.body)
      assertActorBinding(body, context.actor)
      const refundId = readUuid(request.params.refundId, 'refundId')
      const idempotencyKey = readIdempotencyKey(request)
      const provider = await options.onlinePayments.queryRefund(context.scope, refundId, idempotencyKey)
      const terminal = await applyTerminalRefundObservation(options, request, context, provider, idempotencyKey)
      return reply.send({
        data: terminal?.value ?? { status: 'processing' },
        meta: { replayed: terminal?.replayed ?? false },
        provider: publicRefundObservation(provider),
      })
    }),
  )

  app.post<{ Params: { refundId: string } }>(
    '/refunds/:refundId/manual-result',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request)
      const body = readObject(request.body, '请求正文')
      assertActorBinding(body, context.actor)
      const refundId = readUuid(request.params.refundId, 'refundId')
      const succeeded = readBoolean(body.succeeded, 'succeeded')
      const receiptReference = body.receiptReference === undefined ? '' : readString(body.receiptReference, 'receiptReference', 256)
      const providerSnapshot: JsonObject = {
        receiptReference,
        collectedByEmployeeId: context.employeeId,
        resultCode: succeeded ? 'SUCCESS' : 'FAILED',
      }
      const idempotencyKey = readIdempotencyKey(request)
      const execution = await options.commands.recordManualRefundResult({
        ...metadata(request, context, idempotencyKey, {
          refundId,
          succeeded,
          receiptReference,
          providerSnapshot: providerSnapshot ?? null,
        }),
        refundId,
        succeeded,
        receiptReference,
        providerSnapshot,
      })
      return reply.send(executionResponse(execution))
    }),
  )

  app.post<{ Params: { provider: string } }>(
    '/refunds/providers/:provider/callback',
    async (request, reply) => handleRoute(reply, async () => {
      const provider = readCallbackProvider(request.params.provider)
      return receiveProviderNotification(options, request, reply, provider, 'refund')
    }),
  )

  app.get('/reconciliation', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveStaffContext(options, request)
    requireStaffCapability(context, 'reconciliation.view')
    const query = readObject(request.query, '查询参数')
    const businessDate = query.businessDate === undefined
      ? context.businessDate
      : readBusinessDate(query.businessDate)
    const entryType = readOptionalEntryType(query.entryType)
    const cursor = readOptionalString(query.cursor, 'cursor', 512)
    const result = await options.reconciliationQuery.list({
      scope: context.scope,
      employeeId: context.employeeId,
      businessDate,
      ...(entryType === undefined ? {} : { entryType }),
      ...(cursor === null ? {} : { cursor }),
      limit: query.limit === undefined ? 50 : readInteger(query.limit, 'limit', 1, 200),
    })
    return reply.send({ data: result.entries, meta: { nextCursor: result.nextCursor } })
  }))

  app.get('/payments/workbench/todo-summary', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveStaffContext(options, request)
    requireAnyStaffCapability(context, ['reconciliation.view', 'reconciliation.manage', 'payment.settlement.view', 'payment.history.collect',
      'payment.manual.cash.record', 'payment.manual.pos.record', 'payment.manual.external.record',
      'refund.request', 'refund.approve', 'refund.execute', 'community.activity.cashier', 'business_day.close'])
    if (!options.transactions) throw new Error('待办汇总读取暂不可用')
    const data = await options.transactions.run(context.scope,
      tx => readCashierTodoSummary(tx, context.employeeId, context.capabilities), { readOnly: true, isolation: 'repeatable-read' })
    return reply.send({ data })
  }))

  app.get('/payments/workbench', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveStaffContext(options, request)
    requireAnyStaffCapability(context, [
      'reconciliation.view',
      'reconciliation.manage',
      'payment.settlement.view',
      'payment.history.collect',
      'payment.manual.cash.record',
      'payment.manual.pos.record',
      'payment.manual.external.record',
      'refund.request',
      'refund.approve',
      'refund.execute',
      'community.activity.cashier',
      'business_day.close',
    ])
    const query = readObject(request.query, '查询参数')
    // Workbench refresh is read-only. Reconciliation runs out of band; opening
    // or filtering the cashier page must never wait for a payment provider.
    const workbenchInput = {
      scope: context.scope,
      employeeId: context.employeeId,
      businessDate: context.businessDate,
      capabilities: context.capabilities,
      query: readOptionalString(query.query, 'query', 64) ?? undefined,
      page:query.page===undefined?0:readInteger(query.page,'page',0,100000),
      collectionScope:query.collectionScope===undefined?'workbench':readCollectionScope(query.collectionScope),
      fromDate:query.fromDate===undefined?(query.currentDayOnly==='true'?context.businessDate:undefined):readBusinessDate(query.fromDate),
      toDate:query.toDate===undefined?(query.currentDayOnly==='true'?context.businessDate:undefined):readBusinessDate(query.toDate),
      areaId: query.areaId === undefined ? undefined : readUuid(query.areaId, 'areaId'),
      paymentState: readOptionalPaymentState(query.paymentState),
      activityFilter: readOptionalActivityFilter(query.activityFilter),
      limit: query.limit === undefined ? 50 : readInteger(query.limit, 'limit', 1, 100),
    } satisfies Parameters<typeof options.cashierWorkbenchQuery.get>[0]
    const [result, onlinePaymentEnabled] = await Promise.all([
      options.cashierWorkbenchQuery.get(workbenchInput),
      options.onlinePaymentProvider != null && (options.resolveOnlinePaymentAvailable?.(context.scope) ?? true),
    ])
    return reply.send({ data: {
      ...result,
      actions: {
        ...result.actions,
        canInitiateOnlinePayment: result.actions.canInitiateOnlinePayment && onlinePaymentEnabled,
        onlinePaymentProvider: onlinePaymentEnabled ? options.onlinePaymentProvider ?? null : null,
      },
    } })
  }))

  app.post<{ Params: { orderId: string } }>('/orders/:orderId/cancel-unpaid', async (request, reply) => (
    handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request)
      if (!context.capabilities.includes('order.cancel_unpaid')) {
        throw new UnpaidOrderCancellationForbiddenError('Employee lacks unpaid order cancellation permission')
      }
      const body = readObject(request.body, '请求正文')
      assertActorBinding(body, context.actor)
      const result = await options.orderCancellation.cancel({
        scope: context.scope,
        orderId: readUuid(request.params.orderId, 'orderId'),
        employeeId: context.employeeId,
        businessDate: context.businessDate,
        reasonCode: readUnpaidCancellationReason(body.reasonCode),
        reasonNote: readString(body.reasonNote, 'reasonNote', 500, 4),
        idempotencyKey: readIdempotencyKey(request),
      })
      return reply.send({ data: result, meta: { replayed: result.replayed } })
    })
  ))

  app.post<{ Params: { orderId: string } }>('/orders/:orderId/settle-exception', async (request, reply) => (
    handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request)
      if (!context.capabilities.includes('order.settle_exception')) {
        throw new OrderSettlementExceptionForbiddenError('Employee lacks order settlement exception permission')
      }
      const body = readObject(request.body, '请求正文')
      assertActorBinding(body, context.actor)
      const result = await options.orderSettlementException.settle({
        scope: context.scope,
        orderId: readUuid(request.params.orderId, 'orderId'),
        employeeId: context.employeeId,
        businessDate: context.businessDate,
        reasonCode: readSettlementExceptionReason(body.reasonCode),
        reasonNote: readString(body.reasonNote, 'reasonNote', 500, 4),
        idempotencyKey: readIdempotencyKey(request),
      })
      return reply.send({ data: result, meta: { replayed: result.replayed } })
    })
  ))
}

function readUnpaidCancellationReason(value: unknown): CancelUnpaidOrderInput['reasonCode'] {
  const result = readString(value, 'reasonCode', 32)
  if (!['duplicate_order', 'guest_left', 'test_cleanup', 'other'].includes(result)) {
    throw new PaymentApiRequestError('未付款订单取消原因无效')
  }
  return result as CancelUnpaidOrderInput['reasonCode']
}

function readSettlementExceptionReason(value: unknown): SettleCancelledUnpaidOrderInput['reasonCode'] {
  const result = readString(value, 'reasonCode', 32)
  if (!['manager_comp', 'uncollectible', 'test_cleanup'].includes(result)) {
    throw new PaymentApiRequestError('异常结清原因无效')
  }
  return result as SettleCancelledUnpaidOrderInput['reasonCode']
}

async function refundDecisionRoute(
  request: FastifyRequest<{ Params: { refundId: string } }>,
  reply: FastifyReply,
  options: PaymentApiOptions,
  decision: 'approve' | 'reject',
): Promise<FastifyReply> {
  return handleRoute(reply, async () => {
    const context = await resolveStaffContext(options, request)
    const body = readOptionalObject(request.body)
    assertActorBinding(body, context.actor)
    const refundId = readUuid(request.params.refundId, 'refundId')
    const decisionReason = readString(body.reason, 'reason', 1_000, 2)
    const idempotencyKey = readIdempotencyKey(request)
    const input = {
      ...metadata(request, context, idempotencyKey, { refundId, decision, decisionReason }),
      refundId,
      decisionReason,
    }
    const execution = decision === 'approve'
      ? await options.commands.approveRefund(input)
      : await options.commands.rejectRefund(input)
    return reply.send(executionResponse(execution))
  })
}

async function resolveActorContext(
  options: PaymentApiOptions,
  request: FastifyRequest,
): Promise<PaymentApiActorContext> {
  return validateContext(await options.resolveActorContext(request))
}

async function resolveStaffContext(
  options: PaymentApiOptions,
  request: FastifyRequest,
): Promise<PaymentApiStaffContext> {
  const context = await options.resolveStaffContext(request)
  validateContext(context)
  readUuid(context.employeeId, 'employeeId')
  if (context.actor.type !== 'employee' || context.actor.employeeId !== context.employeeId) {
    throw new PaymentActorBindingError()
  }
  if (
    !Array.isArray(context.capabilities)
    || context.capabilities.some((capability) => typeof capability !== 'string')
  ) {
    throw new PaymentApiRequestError('员工权限上下文无效')
  }
  return context
}

function requireStaffCapability(context: PaymentApiStaffContext, capability: string): void {
  if (!context.capabilities.includes(capability)) {
    throw new PaymentAuthorizationError(`Employee lacks financial capability: ${capability}`)
  }
}

function requireAnyStaffCapability(
  context: PaymentApiStaffContext,
  capabilities: readonly string[],
): void {
  if (!capabilities.some((capability) => context.capabilities.includes(capability))) {
    throw new PaymentAuthorizationError('Employee lacks a cashier workbench capability')
  }
}

async function verifiedProviderContext(
  options: PaymentApiOptions,
  merchant: Readonly<TrustedProviderMerchantIdentity>,
): Promise<PaymentApiActorContext> {
  readUuid(merchant.scope.tenantId, 'tenantId')
  readUuid(merchant.scope.storeId, 'storeId')
  readString(merchant.agencyId, 'agencyId', 128)
  readString(merchant.merchantId, 'merchantId', 128)
  readString(merchant.integrationRef, 'integrationRef', 256)
  const businessDate = readBusinessDate(await options.resolveProviderBusinessDate(merchant))
  return {
    scope: merchant.scope,
    actor: { type: 'integration', ref: merchant.integrationRef },
    businessDate,
  }
}

function assertVerifiedMerchantProvider(
  merchant: Readonly<TrustedProviderMerchantIdentity>,
  provider: Extract<OnlinePaymentProvider, 'wechat' | 'postar'>,
): void {
  if (merchant.provider !== provider) throw new PaymentProviderVerificationError()
}

function validateContext<Context extends PaymentApiActorContext>(context: Context): Context {
  readUuid(context.scope.tenantId, 'tenantId')
  readUuid(context.scope.storeId, 'storeId')
  readBusinessDate(context.businessDate)
  if (context.actor.type === 'employee') readUuid(context.actor.employeeId, 'employeeId')
  if (context.actor.type !== 'employee' && context.actor.ref !== undefined) {
    readString(context.actor.ref, 'actor.ref', 256)
  }
  return context
}

async function verifyPaymentCallback(
  options: PaymentApiOptions,
  request: FastifyRequest,
  provider: OnlinePaymentProvider,
): Promise<VerifiedPaymentCallback> {
  try {
    return await options.providerVerifier.verifyPaymentCallback({
      provider,
      headers: request.headers,
      rawBody: readCapturedRawBody(request),
      body: request.body,
    })
  } catch (error) {
    if (error instanceof PaymentProviderVerificationError) throw error
    throw new PaymentProviderVerificationError()
  }
}

function readCapturedRawBody(request: FastifyRequest): Buffer {
  const rawBody = (request as RequestWithRawBody)[rawBodySymbol]
  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
    throw new PaymentProviderVerificationError('支付机构通知缺少原始报文')
  }
  return rawBody
}

async function verifyRefundCallback(
  options: PaymentApiOptions,
  request: FastifyRequest,
  provider: OnlinePaymentProvider,
): Promise<VerifiedRefundCallback> {
  try {
    return await options.providerVerifier.verifyRefundCallback({
      provider,
      headers: request.headers,
      rawBody: readCapturedRawBody(request),
      body: request.body,
    })
  } catch (error) {
    if (error instanceof PaymentProviderVerificationError) throw error
    throw new PaymentProviderVerificationError()
  }
}

function verifiedSnapshot(
  evidence: JsonObject | undefined,
  eventId: string,
  occurredAt: string,
): JsonObject {
  return sanitizeProviderSnapshot({
    ...(evidence ?? {}),
    eventId: readString(eventId, 'eventId', 256),
    occurredAt: readTimestamp(occurredAt, 'occurredAt'),
  })
}

async function defaultCommandPublicId(
  options: PaymentApiOptions, scope: Readonly<StoreScope>, operationScope: string,
  idempotencyKey: string, kind: 'payment' | 'refund',
): Promise<string> {
  // Older releases stored a random ID in both the receipt and fingerprint.
  // Recover only that ID here: the command executor still authenticates the
  // complete original actor, route and payload fingerprint before replaying.
  const previous = options.transactions && await options.transactions.run(scope, async transaction => {
    const row = (await transaction.query<{ public_id: string | null }>(`
      SELECT response_snapshot->'result'->>'publicId' AS public_id
      FROM mbox.idempotency_records
      WHERE tenant_id=$1 AND store_id=$2 AND operation_scope=$3
        AND idempotency_key=$4 AND status='completed'
    `, [scope.tenantId, scope.storeId, operationScope, idempotencyKey])).rows[0]
    return row?.public_id
  }, { readOnly: true })
  if (typeof previous === 'string' && previous.length >= 8 && previous.length <= 128) return previous
  if (options.createPublicId) return options.createPublicId(kind)
  return `${kind === 'refund' ? 'R' : 'P'}${createHash('sha256')
    .update(`${scope.tenantId}:${scope.storeId}:${operationScope}:${idempotencyKey}`).digest('hex').slice(0, 32)}`
}

function metadata(
  request: FastifyRequest,
  context: PaymentApiActorContext,
  idempotencyKey: string,
  payload: JsonObject,
) {
  return {
    scope: context.scope,
    actor: context.actor,
    businessDate: context.businessDate,
    idempotencyKey,
    requestFingerprint: stableStringify({
      method: request.method,
      path: request.routeOptions.url ?? request.url.split('?')[0] ?? request.url,
      tenantId: context.scope.tenantId,
      storeId: context.scope.storeId,
      actor: actorToJson(context.actor),
      payload,
    }),
  }
}

/** Applies a provider observation through the same verified command path for
 * both a normal query and the query-and-close-before-replacement action. */
async function recordOnlinePaymentObservation(
  options: PaymentApiOptions,
  request: FastifyRequest,
  context: PaymentApiActorContext,
  result: Pick<OnlinePaymentQueryResult, 'context' | 'observation' | 'verifiedObservationId'>,
  idempotencyKey: string,
  integrationRef: string,
): Promise<CommandExecution<Payment> | null> {
  if (result.verifiedObservationId === null) return null
  const observed = result.observation
  const actor: AuditActor = { type: 'integration', ref: integrationRef }
  const providerSnapshot = sanitizeProviderSnapshot({
    providerStatus: observed.status,
    providerReportedAmountMinor: observed.providerReportedAmount ?? observed.amount,
    occurredAt: observed.occurredAt,
    receivedAt: new Date().toISOString(),
    ...(observed.settlementChannel === undefined ? {} : { channel: observed.settlementChannel }),
  })
  return options.commands.recordProviderQueryResult({
    ...metadata(request, { ...context, actor }, idempotencyKey, {
      paymentPublicId: result.context.publicId,
      provider: 'postar',
      providerTransactionId: observed.providerTransactionId,
      status: observed.status,
      amountMinor: observed.amount,
      currency: observed.currency,
      settlementChannel: observed.settlementChannel ?? null,
    }),
    paymentPublicId: result.context.publicId,
    verifiedObservationId: result.verifiedObservationId,
    provider: 'postar',
    providerTransactionId: readString(observed.providerTransactionId, 'providerTransactionId', 256),
    reportedAmountMinor: readPositiveMinor(observed.amount, 'amountMinor'),
    reportedCurrency: readCurrency(observed.currency),
    settlementChannel: observed.settlementChannel,
    status: observed.status,
    providerSnapshot,
    occurredAt: readTimestamp(observed.occurredAt, 'occurredAt'),
  })
}

function actorToJson(actor: AuditActor): JsonObject {
  return actor.type === 'employee'
    ? {
        type: actor.type,
        employeeId: actor.employeeId,
        ...(actor.ref === undefined ? {} : { ref: actor.ref }),
      }
    : {
        type: actor.type,
        ...(actor.ref === undefined ? {} : { ref: actor.ref }),
      }
}

function assertActorBinding(body: JsonObject, actor: AuditActor): void {
  if (body.actorId === undefined) return
  if (actor.type !== 'employee' || body.actorId !== actor.employeeId) {
    throw new PaymentActorBindingError()
  }
}

function readIdempotencyKey(request: FastifyRequest): string {
  const value = request.headers['idempotency-key']
  if (Array.isArray(value) || typeof value !== 'string') {
    throw new PaymentApiRequestError('缺少Idempotency-Key请求头')
  }
  return readPatternString(value, 'Idempotency-Key', /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/)
}

function providerIdempotencyKey(
  provider: OnlinePaymentProvider,
  kind: 'payment' | 'refund',
  eventId: string,
): string {
  const normalizedEventId = readString(eventId, 'eventId', 256)
  const digest = createHash('sha256')
    .update(`${provider}:${kind}:${normalizedEventId}`, 'utf8')
    .digest('hex')
  return `provider:${provider}:${kind}:${digest}`
}

function executionResponse<Value>(execution: CommandExecution<Value>) {
  return { data: execution.value, meta: { replayed: execution.replayed } }
}

function paymentExecutionResponse(
  execution: CommandExecution<Payment>,
  action: OnlinePaymentAction | null,
) {
  return {
    data: {
      ...execution.value,
      providerAction: action,
    },
    meta: { replayed: execution.replayed },
  }
}

function displayPaymentStatus(status: string): 'pending' | 'succeeded' | 'failed' | 'closed' {
  if (status === 'created' || status === 'pending') return 'pending'
  if (status === 'succeeded' || status === 'partially_refunded' || status === 'refunded') return 'succeeded'
  if (status === 'failed') return 'failed'
  return 'closed'
}

function defaultPublicId(kind: 'payment' | 'refund'): string {
  return `${kind === 'payment' ? 'P' : 'R'}${randomUUID().replaceAll('-', '')}`
}

async function applyTerminalRefundObservation(
  options: PaymentApiOptions,
  request: FastifyRequest,
  context: PaymentApiStaffContext,
  result: OnlineRefundResult,
  idempotencyKey: string,
) {
  const observed = result.observation
  if (observed.status === 'processing') return null
  if (observed.status === 'succeeded' && result.verifiedObservationId === null) return null
  if (result.verifiedObservationId === null) return null
  const actor: AuditActor = {
    type: 'integration',
    ref: result.observationIntegrationRef ?? 'postar-refund-active-query',
  }
  const providerSnapshot: JsonObject = {
    merchantRefundId: result.merchantRefundId,
    providerStatus: observed.status,
    providerReportedAmountMinor: observed.amount,
    occurredAt: observed.occurredAt,
    receivedAt: new Date().toISOString(),
    ...(observed.failureReason === undefined ? {} : { failureReason: observed.failureReason }),
  }
  return options.commands.recordProviderRefundResult({
    ...metadata(request, { ...context, actor }, idempotencyKey, {
      merchantRefundId: result.merchantRefundId,
      providerRefundTransactionId: observed.providerRefundTransactionId,
      status: observed.status,
      amountMinor: observed.amount,
      currency: observed.currency,
    }),
    refundPublicId: result.merchantRefundId,
    verifiedObservationId: result.verifiedObservationId,
    provider: 'postar',
    succeeded: observed.status === 'succeeded',
    providerRefundId: observed.providerRefundTransactionId ?? result.merchantRefundId,
    originalProviderTransactionId: result.originalProviderTransactionId,
    reportedAmountMinor: observed.amount,
    reportedCurrency: observed.currency,
    providerSnapshot,
    occurredAt: observed.occurredAt,
  })
}

function publicRefundObservation(result: OnlineRefundResult) {
  return {
    status: result.observation.status,
    amountMinor: result.observation.amount,
    currency: result.observation.currency,
    occurredAt: result.observation.occurredAt,
  }
}

function providerResultIdempotencyKey(value: string): string {
  return `refund-result-${createHash('sha256').update(value).digest('hex')}`
}

function paymentInitiationPrincipal(
  context: Readonly<PaymentApiActorContext>,
): { type: 'employee'; employeeId: string } | {
  type: 'guest'; tableSessionId: string; customerId: string; guestSessionId: string
} {
  if (context.actor.type === 'employee') {
    return { type: 'employee', employeeId: context.actor.employeeId }
  }
  if (context.actor.type !== 'guest') {
    throw new PaymentAuthorizationError('Only authenticated guests or employees may initiate payment')
  }
  return {
    type: 'guest',
    tableSessionId: readUuid(context.tableSessionId, 'tableSessionId'),
    customerId: readUuid(context.customerId, 'customerId'),
    guestSessionId: requireGuestSessionIdFromActorRef(context.actor.ref),
  }
}

function principalToJson(
  principal: { type: 'employee'; employeeId: string } | {
    type: 'guest'; tableSessionId: string; customerId: string; guestSessionId: string
  },
): JsonObject {
  return principal.type === 'employee'
    ? { type: principal.type, employeeId: principal.employeeId }
    : {
        type: principal.type,
        tableSessionId: principal.tableSessionId,
        customerId: principal.customerId,
        guestSessionId: principal.guestSessionId,
      }
}

function assertActorPaymentMethod(actor: Readonly<AuditActor>, method: Payment['method']): void {
  if (actor.type === 'employee' && method === 'jsapi') {
    throw new PaymentApiRequestError('员工协助收款请选择客人扫码或扫描客人付款码')
  }
  if (actor.type === 'guest' && method === 'auth_code') {
    throw new PaymentAuthorizationError('客人端不能发起扫描付款码收款')
  }
  if (actor.type === 'guest' && method === 'native_qr') {
    throw new OnlinePaymentUnavailableError(
      '顾客小程序仅支持微信内支付；收银二维码请由员工在收银设备上发起',
    )
  }
}

function providerAcknowledgement(): JsonObject {
  return { rspCod: '000000', rspMsg: 'success' }
}

function readOnlineProvider(value: unknown): OnlinePaymentProvider {
  if (value === 'wechat' || value === 'postar' || value === 'simulation') return value
  throw new PaymentApiRequestError('provider必须是wechat、postar或simulation')
}

function readCallbackProvider(value: unknown): Extract<OnlinePaymentProvider, 'wechat' | 'postar'> {
  if (value === 'wechat' || value === 'postar') return value
  throw new PaymentProviderVerificationError('不支持的支付机构通知')
}

function readManualProvider(value: JsonValue | undefined): 'cash' | 'physical_pos' | 'external_manual' {
  if (value === 'cash' || value === 'physical_pos' || value === 'external_manual') return value
  throw new PaymentApiRequestError('人工收款provider必须是cash、physical_pos或external_manual')
}

function readExternalManualMethodCode(
  value: JsonValue | undefined,
): 'bank_transfer' | 'mobile_wallet' | 'stored_value_voucher' | 'corporate_account' | 'other' {
  if (value === 'bank_transfer'
    || value === 'mobile_wallet'
    || value === 'stored_value_voucher'
    || value === 'corporate_account'
    || value === 'other') return value
  throw new PaymentApiRequestError('系统外收款方式无效')
}

function readOnlineMethod(value: JsonValue | undefined): 'jsapi' | 'native_qr' | 'auth_code' {
  if (value === 'jsapi' || value === 'native_qr' || value === 'auth_code') return value
  throw new PaymentApiRequestError('线上支付method必须是jsapi、native_qr或auth_code')
}

function readManualMethod(value: JsonValue | undefined): 'cash' | 'card' | 'manual' {
  if (value === 'cash' || value === 'card' || value === 'manual') return value
  throw new PaymentApiRequestError('人工收款method必须是cash、card或manual')
}

function assertOnlineMethod(
  provider: OnlinePaymentProvider,
  method: 'jsapi' | 'native_qr' | 'auth_code',
): void {
  if (provider === 'wechat' && method === 'auth_code') return
  if (provider === 'wechat' || provider === 'postar' || provider === 'simulation') return
  throw new PaymentApiRequestError('支付机构与支付方式不匹配')
}

function assertManualMethod(
  provider: 'cash' | 'physical_pos' | 'external_manual',
  method: 'cash' | 'card' | 'manual',
): void {
  if (provider === 'cash' && method !== 'cash') {
    throw new PaymentApiRequestError('现金收款必须使用cash方式')
  }
  if (provider === 'physical_pos' && method === 'cash') {
    throw new PaymentApiRequestError('物理POS不能使用cash方式')
  }
  if (provider === 'external_manual' && method !== 'manual') {
    throw new PaymentApiRequestError('系统外收款必须使用manual方式')
  }
}

function readRefundAllocations(value: JsonValue | undefined): RefundAllocation[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 200) {
    throw new PaymentApiRequestError('allocations必须是1至200项退款明细')
  }
  return value.map((item, index) => {
    const row = readObject(item, `allocations[${index}]`)
    return {
      orderItemId: readUuid(row.orderItemId, `allocations[${index}].orderItemId`),
      amountMinor: readPositiveMinor(row.amountMinor, `allocations[${index}].amountMinor`),
    }
  })
}

function readOptionalEntryType(
  value: unknown,
): 'payment' | 'refund' | 'fee' | 'adjustment' | undefined {
  if (value === undefined) return undefined
  if (value === 'payment' || value === 'refund' || value === 'fee' || value === 'adjustment') {
    return value
  }
  throw new PaymentApiRequestError('entryType无效')
}

function readOptionalPaymentState(
  value: JsonValue | undefined,
): CashierWorkbenchQueryInput['paymentState'] {
  if (value === undefined || value === null || value === '') return undefined
  if (value === 'unpaid' || value === 'processing' || value === 'completed' || value === 'refunded') return value
  throw new PaymentApiRequestError('paymentState 必须是 unpaid、processing、completed 或 refunded')
}

function readObject(value: unknown, label: string): JsonObject {
  if (!isJsonObject(value)) throw new PaymentApiRequestError(`${label}必须是JSON对象`)
  return value
}

function readOptionalObject(value: unknown): JsonObject {
  if (value === undefined || value === null) return {}
  return readObject(value, '请求正文')
}

function readOptionalJsonObject(value: JsonValue | undefined, label: string): JsonObject | undefined {
  if (value === undefined) return undefined
  return readObject(value, label)
}

function readString(value: unknown, label: string, maximum: number, minimum = 1): string {
  if (typeof value !== 'string') throw new PaymentApiRequestError(`${label}格式无效`)
  const normalized = value.trim()
  if (normalized.length < minimum || normalized.length > maximum) {
    throw new PaymentApiRequestError(`${label}长度必须为${minimum}至${maximum}个字符`)
  }
  return normalized
}

function readOptionalString(
  value: unknown,
  label: string,
  maximum: number,
  minimum = 1,
): string | null {
  if (value === undefined || value === null || value === '') return null
  return readString(value, label, maximum, minimum)
}

function readPatternString(value: unknown, label: string, pattern: RegExp): string {
  const normalized = readString(value, label, 128, 8)
  if (!pattern.test(normalized)) throw new PaymentApiRequestError(`${label}格式无效`)
  return normalized
}

function readUuid(value: unknown, label: string): string {
  const normalized = readString(value, label, 64)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalized)) {
    throw new PaymentApiRequestError(`${label}必须是UUID`)
  }
  return normalized
}

function readTimestamp(value: unknown, label: string): string {
  const normalized = readString(value, label, 64)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(normalized)) {
    throw new PaymentApiRequestError(`${label}必须是UTC ISO时间`)
  }
  if (!Number.isFinite(Date.parse(normalized))) throw new PaymentApiRequestError(`${label}不是有效时间`)
  return normalized
}

function readBusinessDate(value: unknown): string {
  const normalized = readString(value, 'businessDate', 10, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized) || !Number.isFinite(Date.parse(`${normalized}T00:00:00Z`))) {
    throw new PaymentApiRequestError('businessDate必须使用YYYY-MM-DD格式')
  }
  return normalized
}

function readCurrency(value: unknown): string {
  const normalized = readString(value, 'currency', 3, 3).toUpperCase()
  if (!/^[A-Z]{3}$/.test(normalized)) throw new PaymentApiRequestError('currency无效')
  return normalized
}

function readPositiveMinor(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new PaymentApiRequestError(`${label}必须是正整数分`)
  }
  return value as number
}

function readInteger(value: unknown, label: string, minimum: number, maximum: number): number {
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (!Number.isSafeInteger(parsed) || (parsed as number) < minimum || (parsed as number) > maximum) {
    throw new PaymentApiRequestError(`${label}必须是${minimum}至${maximum}的整数`)
  }
  return parsed as number
}

function readBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new PaymentApiRequestError(`${label}必须是布尔值`)
  return value
}

function isJsonObject(value: unknown): value is JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.values(value).every(isJsonValue)
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || ['boolean', 'number', 'string'].includes(typeof value)) return true
  if (Array.isArray(value)) return value.every(isJsonValue)
  return isJsonObject(value)
}

function stableStringify(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (isJsonObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key]!)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

async function handleRoute(
  reply: FastifyReply,
  operation: () => Promise<FastifyReply>,
): Promise<FastifyReply> {
  try {
    return await operation()
  } catch (error) {
    const mapped = mapError(error)
    if (error instanceof PaymentProviderVerificationError) {
      const raw = (reply.request as RequestWithRawBody)[rawBodySymbol]
      reply.log.warn({ event: 'provider_notification_rejected', reason: error.reason,
        detail: error.message, requestId: reply.request.id, route: reply.request.routeOptions.url,
        bodyBytes: raw?.length, bodySha256: raw ? createHash('sha256').update(raw).digest('hex') : undefined,
      }, 'Provider notification rejected')
    }
    if(error instanceof RefundRequiresCaseDecisionError) reply.log.info({event:"refund_case_decision_required",command:reply.request.routeOptions.url,tenantId:error.scope.tenantId,storeId:error.scope.storeId,stage:"refund_decision_guard",refundId:error.refundId,caseId:error.caseId,errorCode:error.code,requestId:reply.request.id},"Refund decision belongs to the original after-sales case")
    if (mapped.statusCode >= 500) reply.log.error({
      event: 'payment_command_failed', requestId:reply.request.id, command:reply.request.routeOptions.url, constraint:safePaymentConstraint(error), errorCode: safePaymentErrorCode(error),errorLocation:safePaymentErrorLocation(error),
    }, 'Payment command failed; verified evidence remains available for reconciliation')
    if(mapped.statusCode>=500)mapped.body.error.message+=` 错误编号：${reply.request.id}`
    return reply.code(mapped.statusCode).send(mapped.body)
  }
}

function mapError(error: unknown): { statusCode: number; body: ApiErrorBody } {
  if (error instanceof GuestTableTransferredError) return apiError(409, error.code, error.message)
  if (error instanceof Error && 'code' in error && error.code==='P0001'
    && error.message.startsWith('原菜款或退菜记录已变化')) {
    return apiError(409,'TICKET_DINING_AMOUNT_CHANGED','原菜款或退菜记录已变化。请回到原票核对补款并重新确认，本次收款未登记。','not_committed')
  }
  if (error instanceof ProductSaleQuantityUnavailableError) return apiError(409, 'PRODUCT_SALE_QUANTITY_UNAVAILABLE', error.reason)
  if (error instanceof InventoryReturnCostProjectionBusyError) {
    return { statusCode: 503, body: { error: { code: error.code, message: error.message, retryable: true } } }
  }
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505'
    && 'constraint' in error && ['payments_provider_transaction_uq', 'refunds_provider_refund_uq'].includes(String(error.constraint))) {
    return apiError(409, 'FINANCIAL_REFERENCE_CONFLICT', '该收退款凭证已有记录，请核对原付款或退款结果；不要重复收付或另编凭证号')
  }

  if (error instanceof NormalizedAuthenticationRequiredError || error instanceof StaffSessionNotFoundError) {
    return apiError(401, 'AUTH_REQUIRED', '登录信息无效或已过期，请重新登录')
  }
  if (error instanceof PaymentProviderVerificationError) {
    const errors = {
      signature_invalid: [401, 'PROVIDER_SIGNATURE_INVALID', '支付机构通知验签失败'],
      merchant_unbound: [401, 'PROVIDER_MERCHANT_UNBOUND', '支付机构商户未绑定'],
      invalid_payload: [400, 'PROVIDER_NOTIFICATION_INVALID', '支付机构通知字段或格式无效'],
      unsupported_notification: [422, 'PROVIDER_NOTIFICATION_UNSUPPORTED', '暂不支持该支付机构通知类型或状态'],
    } as const
    const [status, code, message] = errors[error.reason]
    return apiError(status, code, message)
  }
  if (
    error instanceof PaymentAuthorizationError
    || error instanceof StaffAccessDeniedError
    || error instanceof StaffNotFoundError
    || error instanceof ProviderPaymentStatusAccessError
  ) {
    if (error instanceof PaymentAuthorizationError && error.refundReviewBlock) {
      const messages = {
        self: '发起人不能审核或驳回自己的退款，请交给另一名已配置复核权限和额度的员工处理',
        permission: '当前员工没有退款复核权限，请联系管理员在“退款复核”中配置权限和额度',
        limit_missing: '当前员工未配置有效退款复核额度，请联系管理员在“退款复核”中配置所属岗位的单次额度',
        limit_exceeded: '本次退款超过当前员工的复核额度，请交给额度足够的其他员工处理，或由管理员调整额度',
      }
      return apiError(403, 'FINANCIAL_ACTION_FORBIDDEN', messages[error.refundReviewBlock])
    }
    return apiError(403, 'FINANCIAL_ACTION_FORBIDDEN', '当前员工无权执行此财务操作')
  }
  if (error instanceof TrustedStoreScopeError || error instanceof NormalizedStoreUnavailableError) {
    return apiError(403, 'STORE_ACCESS_FORBIDDEN', error.message)
  }
  if (error instanceof PaymentActorBindingError) {
    return apiError(403, 'ACTOR_BINDING_FORBIDDEN', error.message)
  }
  if (error instanceof PaymentNotFoundError) return apiError(404, 'PAYMENT_NOT_FOUND', error.message)
  if (error instanceof UnpaidOrderCancellationNotFoundError) {
    return apiError(404, 'ORDER_NOT_FOUND', '订单不存在或不属于当前门店')
  }
  if (error instanceof UnpaidOrderCancellationForbiddenError) {
    return apiError(403, 'ORDER_CANCEL_FORBIDDEN', '当前岗位无权取消未付款订单')
  }
  if (error instanceof UnpaidOrderCancellationConflictError) {
    return apiError(409, 'ORDER_CANCEL_CONFLICT', '订单已有付款、退款或状态已变化，请刷新后按实际状态处理')
  }
  if (error instanceof OrderSettlementExceptionNotFoundError) {
    return apiError(404, 'ORDER_NOT_FOUND', '订单不存在或不属于当前门店')
  }
  if (error instanceof OrderSettlementExceptionForbiddenError) {
    return apiError(403, 'ORDER_SETTLEMENT_EXCEPTION_FORBIDDEN', '当前岗位无权异常结清已送达未付款订单')
  }
  if (error instanceof OrderSettlementExceptionConflictError) {
    return apiError(409, 'ORDER_SETTLEMENT_EXCEPTION_CONFLICT', '订单仍有未完成出品、付款或退款，请先按实际状态处理')
  }
  if (error instanceof RefundRequiresCaseDecisionError) return apiError(409,error.code,error.message)
  if (error instanceof RefundNotFoundError) return apiError(404, 'REFUND_NOT_FOUND', error.message)
  if (error instanceof PaymentCapturePendingError) return apiError(409, error.code, error.message)
  if (error instanceof OrderNotPayableError) return apiError(409, 'ORDER_NOT_PAYABLE', error.reason==='unpaid item stop requires settlement'?'本单有停止菜品尚未核定减免，请在商品售后待办处理后收款；其他订单可单独收款':error.reason==='the order has no outstanding balance'?'本单已足额收清，不能再次收款':error.reason==='status is cancelled'?'订单已取消，不能收款':error.reason==='status is draft'?'订单仍为草稿，请先提交订单':'当前订单未通过收款条件校验，请刷新订单核对桌次、归属和待收金额')
  if (error instanceof ManualCollectionBalanceChangedError) {
    return apiError(error.legacyRequest ? 400 : 409, error.legacyRequest ? 'PAYMENT_REQUEST_INVALID' : 'COLLECTION_BALANCE_CHANGED', error.message, 'not_committed')
  }
  if (error instanceof HistoricalCollectionChangedError) {
    return apiError(409, 'HISTORICAL_COLLECTION_CHANGED', error.message, 'not_committed')
  }
  if (error instanceof RecollectionAuthorizationRequiredError) {
    return apiError(409, 'REFUND_RECOLLECTION_AUTHORIZATION_REQUIRED', error.message)
  }
  if (error instanceof RecollectionAuthorizationConflictError) {
    return apiError(409, 'REFUND_RECOLLECTION_AUTHORIZATION_CONFLICT', error.message)
  }
  if (error instanceof ActivityRecollectionAuthorizationRequiredError) {
    return apiError(409, 'ACTIVITY_REFUND_RECOLLECTION_AUTHORIZATION_REQUIRED', error.message)
  }
  if (error instanceof ActivityRecollectionAuthorizationConflictError) {
    return apiError(409, 'ACTIVITY_REFUND_RECOLLECTION_AUTHORIZATION_CONFLICT', error.message)
  }
  if (error instanceof ProviderPaymentInProgressError) {
    return apiError(409, 'PAYMENT_IN_PROGRESS', error.message)
  }
  if (error instanceof ProviderPaymentMethodConflictError) {
    return apiError(409, 'PAYMENT_METHOD_LOCKED', error.message)
  }
  if (error instanceof ProviderPaymentUnknownError || error instanceof OnlinePaymentUnknownError) {
    return apiError(409, 'PAYMENT_STATUS_UNKNOWN', error.message)
  }
  if (error instanceof OnlineRefundStatusUnknownError) {
    return apiError(409, 'REFUND_STATUS_UNKNOWN', error.message)
  }
  if (error instanceof WechatPaymentIdentityRequiredError) {
    return apiError(409, 'WECHAT_IDENTITY_REQUIRED', error.message)
  }
  if (error instanceof OnlinePaymentUnavailableError) {
    return apiError(503, 'ONLINE_PAYMENT_UNAVAILABLE', error.message)
  }
  if (error instanceof PostarPaymentRejectedError) {
    if (error.reason === 'IP_RISK_REJECTED') {
      return apiError(409, 'PAYMENT_NETWORK_REJECTED',
        '当前网络未通过支付渠道验证，本次没有发起扣款。请切换网络或改用扫码、POS、现金收款')
    }
    return apiError(409, 'PROVIDER_PAYMENT_REJECTED', '支付机构未受理本次付款，请核对后重试')
  }
  if (error instanceof PaymentCallbackMismatchError) {
    return apiError(409, 'PAYMENT_CALLBACK_MISMATCH', error.message)
  }
  if (error instanceof PaymentTransitionError) {
    return apiError(409, 'PAYMENT_TRANSITION_CONFLICT', error.message)
  }
  if (error instanceof RefundApprovalRequiredError) {
    return apiError(409, 'REFUND_APPROVAL_REQUIRED', '退款必须先由有权限且非申请人的员工审批')
  }
  if (error instanceof RefundLimitError) return apiError(409, 'REFUND_LIMIT_CONFLICT', error.message)
  if (error instanceof RefundCallbackMismatchError) {
    return apiError(409, 'REFUND_CALLBACK_MISMATCH', error.message)
  }
  if (error instanceof RefundTransitionError) {
    return apiError(409, 'REFUND_TRANSITION_CONFLICT', error.message)
  }
  if (error instanceof ReconciliationConflictError) {
    return apiError(409, 'RECONCILIATION_CONFLICT', error.message)
  }
  if (error instanceof IdempotencyConflictError) {
    return apiError(409, 'IDEMPOTENCY_CONFLICT', error.message)
  }
  if (error instanceof IdempotencyInProgressError) {
    return apiError(409, 'IDEMPOTENCY_IN_PROGRESS', error.message)
  }
  if (error instanceof IdempotencyRecordError) {
    return apiError(500, 'IDEMPOTENCY_STORAGE_ERROR', '请求处理记录异常，请稍后重试')
  }
  if (
    error instanceof PaymentApiRequestError
    || error instanceof PaymentEvidenceError
    || error instanceof TypeError
  ) {
    return apiError(400, 'PAYMENT_REQUEST_INVALID', error.message)
  }
  return apiError(500, 'PAYMENT_INTERNAL_ERROR', '收退款处理异常，请刷新查看原记录；仍有异常请联系管理员。')
}

function safeErrorName(error: unknown): string {
  const value = error instanceof Error ? error.name : 'UnknownError'
  return value.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 96) || 'UnknownError'
}

function apiError(statusCode: number, code: string, message: string, commitDisposition?: 'not_committed') {
  return { statusCode, body: { error: { code, message, ...(commitDisposition === undefined ? {} : {commitDisposition}) } } }
}

function readOrderCollection(body:Record<string,unknown>):{orderId:string;orderIds?:string[];amountMinor?:number}{
 const orderIds=body.orderIds===undefined?undefined:(()=>{if(!Array.isArray(body.orderIds)||body.orderIds.length<1||body.orderIds.length>100)throw new TypeError('请选择1至100笔本桌订单');const ids=body.orderIds.map(value=>readUuid(value,'orderIds'));if(new Set(ids).size!==ids.length)throw new TypeError('同一订单不能重复选择');return ids.sort()})()
 const orderId=body.orderId===undefined&&orderIds?orderIds[0]!:readUuid(body.orderId,'orderId')
 if(orderIds&&!orderIds.includes(orderId))throw new TypeError('当前订单必须包含在所选订单中')
 const amountMinor=body.amountMinor===undefined?undefined:readInteger(body.amountMinor,'收款金额（分）',1,Number.MAX_SAFE_INTEGER)
 return {orderId,orderIds:orderIds??(amountMinor===undefined||body.expectedOutstandingMinor!==undefined?undefined:[orderId]),amountMinor}
}

function safePaymentConstraint(error:unknown):string|undefined{
  if(typeof error!=="object"||error===null||!("constraint" in error))return undefined
  const value=error.constraint
  return typeof value==='string'&&/^[a-z][a-z0-9_]{0,95}$/.test(value)?value:undefined
}

async function applyVerifiedPayment(options: PaymentApiOptions, request: FastifyRequest, reply: FastifyReply, provider: Extract<OnlinePaymentProvider, 'wechat' | 'postar'>, verified: VerifiedPaymentCallback): Promise<FastifyReply> {
  assertVerifiedMerchantProvider(verified.merchant, provider)
  const context = await verifiedProviderContext(options, verified.merchant)
  const idempotencyKey = providerIdempotencyKey(provider, 'payment', verified.businessIdentity)
  const actor: AuditActor = { type: 'integration', ref: verified.merchant.integrationRef }
  const providerSnapshot = verifiedSnapshot(verified.evidence, verified.eventId, verified.occurredAt)
  const verifiedObservationId = await options.providerObservations.recordPayment({
    scope: context.scope,
    provider,
    verificationKind: 'callback_signature',
    providerEventId: verified.eventId,
    integrationRef: verified.merchant.integrationRef,
    paymentPublicId: verified.paymentPublicId,
    providerTransactionId: verified.providerTransactionId,
    reportedAmountMinor: verified.amountMinor,
    reportedCurrency: verified.currency,
    status: 'succeeded',
    settlementChannel: verified.settlementChannel,
    occurredAt: verified.occurredAt,
    evidence: providerSnapshot,
  })
  await options.commands.recordSucceededCallback({
    ...metadata(request, { ...context, actor }, idempotencyKey, {
      paymentPublicId: verified.paymentPublicId,
      provider,
      providerTransactionId: verified.providerTransactionId,
      reportedAmountMinor: verified.amountMinor,
      reportedCurrency: verified.currency,
      occurredAt: verified.occurredAt,
      providerSnapshot,
      verifiedObservationId,
    }),
    verifiedObservationId,
    paymentPublicId: readString(verified.paymentPublicId, 'paymentPublicId', 128, 8),
    provider,
    providerTransactionId: readString(
      verified.providerTransactionId,
      'providerTransactionId',
      256,
    ),
    reportedAmountMinor: readPositiveMinor(verified.amountMinor, 'amountMinor'),
    reportedCurrency: readCurrency(verified.currency),
    settlementChannel: verified.settlementChannel,
    providerSnapshot,
    occurredAt: readTimestamp(verified.occurredAt, 'occurredAt'),
  }).catch((error: unknown) => {
    reply.log.error({event:'verified_payment_callback_apply_failed',paymentPublicId:verified.paymentPublicId,
      verifiedObservationId,errorCode:safePaymentErrorCode(error),errorLocation:safePaymentErrorLocation(error)}, 'Verified payment callback could not be applied')
    throw error
  })
  return reply.send(providerAcknowledgement())
}

async function applyVerifiedRefund(options: PaymentApiOptions, request: FastifyRequest, reply: FastifyReply, provider: Extract<OnlinePaymentProvider, 'wechat' | 'postar'>, verified: VerifiedRefundCallback, processing = false): Promise<FastifyReply> {
  assertVerifiedMerchantProvider(verified.merchant, provider)
  if (verified.provider !== provider) throw new PaymentProviderVerificationError()
  const context = await verifiedProviderContext(options, verified.merchant)
  const idempotencyKey = providerIdempotencyKey(provider, 'refund', verified.businessIdentity)
  const actor: AuditActor = { type: 'integration', ref: verified.merchant.integrationRef }
  const providerSnapshot = verifiedSnapshot(verified.evidence, verified.eventId, verified.occurredAt)
  const verifiedObservationId = await options.providerObservations.recordRefund({
    scope: context.scope,
    provider,
    verificationKind: 'callback_signature',
    providerEventId: verified.eventId,
    integrationRef: verified.merchant.integrationRef,
    refundPublicId: verified.refundPublicId,
    providerTransactionId: verified.providerRefundId,
    originalProviderTransactionId: verified.originalProviderTransactionId,
    reportedAmountMinor: verified.amountMinor,
    reportedCurrency: verified.currency,
    status: processing ? 'processing' : verified.succeeded ? 'succeeded' : 'failed',
    occurredAt: verified.occurredAt,
    evidence: providerSnapshot,
  })
  if (processing) return reply.send(providerAcknowledgement())
  await options.commands.recordProviderRefundResult({
    ...metadata(request, { ...context, actor }, idempotencyKey, {
      refundPublicId: verified.refundPublicId,
      provider,
      succeeded: verified.succeeded,
      providerRefundId: verified.providerRefundId,
      originalProviderTransactionId: verified.originalProviderTransactionId,
      reportedAmountMinor: verified.amountMinor,
      reportedCurrency: verified.currency,
      providerSnapshot,
      verifiedObservationId,
      occurredAt: verified.occurredAt,
    }),
    verifiedObservationId,
    refundPublicId: readString(verified.refundPublicId, 'refundPublicId', 128, 8),
    provider,
    succeeded: verified.succeeded,
    providerRefundId: readString(verified.providerRefundId, 'providerRefundId', 256),
    originalProviderTransactionId: readString(
      verified.originalProviderTransactionId,
      'originalProviderTransactionId',
      256,
    ),
    reportedAmountMinor: readPositiveMinor(verified.amountMinor, 'amountMinor'),
    reportedCurrency: readCurrency(verified.currency),
    providerSnapshot,
    occurredAt: readTimestamp(verified.occurredAt, 'occurredAt'),
  })
  return reply.send(providerAcknowledgement())
}

async function receiveProviderNotification(
  options: PaymentApiOptions, request: FastifyRequest, reply: FastifyReply,
  provider: Extract<OnlinePaymentProvider, 'wechat' | 'postar'>, routeKind: 'payment' | 'refund',
): Promise<FastifyReply> {
  const notification = options.providerVerifier.verifyNotification
    ? await options.providerVerifier.verifyNotification({
      provider, headers: request.headers, rawBody: readCapturedRawBody(request), body: request.body,
    })
    : routeKind === 'payment'
      ? { kind: 'payment' as const, value: await verifyPaymentCallback(options, request, provider) }
      : { kind: 'refund' as const, value: await verifyRefundCallback(options, request, provider) }
  if (notification.kind === 'payment') {
    return applyVerifiedPayment(options, request, reply, provider, notification.value)
  }
  if (notification.kind === 'refund' || notification.kind === 'refund_processing') {
    return applyVerifiedRefund(options, request, reply, provider, notification.value, notification.kind === 'refund_processing')
  }
  const fee = notification.value
  assertVerifiedMerchantProvider(fee.merchant, provider)
  if (!options.providerObservations.recordFee) throw new Error('Fee notification persistence unavailable')
  const receiptId = await options.providerObservations.recordFee({ ...fee, scope: fee.merchant.scope,
    integrationRef: fee.merchant.integrationRef })
  reply.log.info({ event: 'provider_fee_notification_recorded', receiptId, eventId: fee.eventId,
    requestId: request.id }, 'Verified fee receipt persisted without changing payment status')
  return reply.send(providerAcknowledgement())
}

function readOptionalActivityFilter(value: unknown): CashierWorkbenchQueryInput['activityFilter'] {
  if (value === undefined || value === '') return undefined
  if (value === 'unpaid' || value === 'requested' || value === 'processing') return value
  throw new PaymentApiRequestError('请选择有效活动待办类型')
}

function readCollectionScope(value:unknown):'workbench'|'unsettled'|'history'{
  if(value==='workbench'||value==='unsettled'||value==='history')return value
  throw new PaymentApiRequestError('账款查询范围无效')
}

function readDirectCarryoverCollection(body:Record<string,unknown>):{basis:JsonObject;receivableMinor:number}|undefined{
  if(body.carryoverCollection===undefined)return undefined
  const collection=readObject(body.carryoverCollection,'原单收款金额')
  if(body.expectedOutstandingMinor===undefined||body.orderIds!==undefined)throw new TypeError('请按单确认原单收款金额')
  const basis=readOptionalJsonObject(collection.basis,'原单金额依据')
  if(!basis)throw new TypeError('请刷新原单金额依据')
  return {basis,receivableMinor:readInteger(collection.receivableMinor,'原单应收金额',1,Number.MAX_SAFE_INTEGER)}
}
