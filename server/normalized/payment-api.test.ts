import {RefundRequiresCaseDecisionError} from './refund-case-decision.js'
import { InventoryReturnCostProjectionBusyError } from './inventory-return-cost-projection.js'
import { createHash, generateKeyPairSync, constants, privateEncrypt } from 'node:crypto'
import { PostarRsaPaymentProviderVerifier, canonicalPostarSignString } from './postar-provider-verifier.js'
import type { JsonObject } from './command-executor.js'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IdempotencyConflictError } from './command-executor.js'
import {
  paymentApiPlugin,
  PaymentProviderVerificationError,
  type PaymentApiOptions,
} from './payment-api.js'
import type { Payment } from './payment-repository.js'
import { OrderNotPayableError } from './payment-repository.js'
import { PaymentAuthorizationError } from './payment-security-policy.js'
import type { ReconciliationEntry } from './reconciliation-repository.js'
import { RefundApprovalRequiredError, type Refund } from './refund-repository.js'
import type { CashierWorkbenchView } from '../../src/shared/cashier-workbench-contracts.js'
import { OnlineRefundStatusUnknownError } from './online-payment-service.js'

const tenantId = '11111111-1111-4111-8111-111111111111'
const storeId = '22222222-2222-4222-8222-222222222222'
const employeeId = '33333333-3333-4333-8333-333333333333'
const verifiedPaymentObservationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
const verifiedRefundObservationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'
const requesterId = '44444444-4444-4444-8444-444444444444'
const paymentId = '55555555-5555-4555-8555-555555555555'
const refundId = '66666666-6666-4666-8666-666666666666'
const orderId = '77777777-7777-4777-8777-777777777777'
const orderItemId = '88888888-8888-4888-8888-888888888888'
const tableSessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const customerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const guestSessionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

const trustedMerchant = {
  provider: 'postar' as const,
  agencyId: 'FWH000030224',
  merchantId: '60000001067349',
  scope: { tenantId, storeId },
  integrationRef: 'postar-payment-callback',
}

const payment: Payment = {
  id: paymentId,
  payableKind: 'order',
  orderId,
  activityRegistrationId: null,
  activityRegistrationCycle: null,
  publicId: 'payment-public-0001',
  provider: 'postar',
  providerTransactionId: null,
  settlementChannel: null,
  method: 'native_qr',
  amountMinor: 8_800,
  currency: 'CNY',
  status: 'pending',
  providerSnapshot: {},
  retryReleasedAt: null,
  retryReleaseReason: null,
  succeededAt: null,
  createdAt: '2026-08-11T12:00:00.000Z',
  updatedAt: '2026-08-11T12:00:00.000Z',
}

const refund: Refund = {
  id: refundId,
  paymentId,
  orderId,
  paymentProvider: 'postar',
  publicId: 'refund-public-0001',
  providerRefundId: null,
  amountMinor: 1_000,
  currency: 'CNY',
  status: 'requested',
  reason: '客人退回一项未出品商品',
  requestedByEmployeeId: requesterId,
  approvedByEmployeeId: null,
  decisionReason: null,
  allocations: [{ orderItemId, amountMinor: 1_000 }],
  providerSnapshot: {},
  completedAt: null,
  createdAt: '2026-08-11T12:10:00.000Z',
  updatedAt: '2026-08-11T12:10:00.000Z',
}

const reconciliationEntry: ReconciliationEntry = {
  id: '99999999-9999-4999-8999-999999999999',
  paymentId,
  refundId: null,
  entryType: 'payment',
  provider: 'postar',
  providerReference: 'POSTAR-TX-0001',
  amountMinor: 8_800,
  currency: 'CNY',
  businessDate: '2026-08-11',
  occurredAt: '2026-08-11T12:05:00.000Z',
  evidenceSnapshot: { signatureVerified: true },
  createdAt: '2026-08-11T12:05:00.000Z',
}

const cashierWorkbench: CashierWorkbenchView = {
  businessDate: '2026-08-11',
  query: 'VIP1',
  actions: {
    canInitiateOnlinePayment: false,
    canQueryOnlinePayment: false,
    onlinePaymentProvider: null,
    canRecordManualCash: false,
    canRecordManualPos: false,
    canRecordManualExternal: false,
    canRequestRefund: false,
    canApproveRefund: false,
    canExecuteRefund: false,
    canViewReconciliation: true,
    canManageKdsException: false,
  },
  summary: {
    orderCount: 1,
    capturedPaymentCount: 1,
    requestedRefundCount: 1,
    processingRefundCount: 0,
  },
  orders: [],
}

const apps: FastifyInstance[] = []

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
})

function fixture(overrides: Partial<PaymentApiOptions> = {}, logs?:string[]) {
  const commands = {
    confirmCarryoverReview: vi.fn(async () => ({value:{orderId,amountMinor:1000},replayed:false})),
    recordCarryoverFollowup: vi.fn(async () => ({value:{orderId,status:'awaiting_collection'},replayed:false})),
    initiate: vi.fn(async (
      _input: Parameters<PaymentApiOptions['commands']['initiate']>[0],
    ) => ({ value: payment, replayed: false })),
    recordManual: vi.fn(async () => ({ value: { ...payment, status: 'succeeded' as const }, replayed: false })),
    recordManualActivity: vi.fn(async () => ({ value: { ...payment, status: 'succeeded' as const }, replayed: false })),
    recordSucceededCallback: vi.fn(async (
      _input: Parameters<PaymentApiOptions['commands']['recordSucceededCallback']>[0],
    ) => ({
      value: {
        ...payment,
        providerTransactionId: 'POSTAR-TX-0001',
        status: 'succeeded' as const,
      },
      replayed: false,
    })),
    recordProviderQueryResult: vi.fn(async (input: { status: Payment['status']; providerTransactionId: string }) => ({
      value: {
        ...payment,
        providerTransactionId: input.providerTransactionId,
        status: input.status,
      },
      replayed: false,
    })),
    requestRefund: vi.fn(async () => ({ value: refund, replayed: false })),
    approveRefund: vi.fn(async () => ({
      value: { ...refund, status: 'approved' as const, approvedByEmployeeId: employeeId },
      replayed: false,
    })),
    rejectRefund: vi.fn(async () => ({
      value: { ...refund, status: 'rejected' as const, approvedByEmployeeId: employeeId },
      replayed: false,
    })),
    beginRefundExecution: vi.fn(async () => ({
      value: { ...refund, status: 'processing' as const, approvedByEmployeeId: employeeId },
      replayed: false,
    })),
    recordProviderRefundResult: vi.fn(async (
      _input: Parameters<PaymentApiOptions['commands']['recordProviderRefundResult']>[0],
    ) => ({
      value: {
        ...refund,
        status: 'succeeded' as const,
        approvedByEmployeeId: employeeId,
        decisionReason: '同意退回未出品商品',
        providerRefundId: 'POSTAR-REFUND-0001',
      },
      replayed: false,
    })),
    recordManualRefundResult: vi.fn(async (
      _input: Parameters<PaymentApiOptions['commands']['recordManualRefundResult']>[0],
    ) => ({
      value: {
        ...refund,
        status: 'succeeded' as const,
        approvedByEmployeeId: employeeId,
        providerRefundId: 'POSTAR-REFUND-0001',
      },
      replayed: false,
    })),
    authorizeActivityRecollection: vi.fn(async () => ({
      value: {
        id: 'aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaa1', publicId: 'activity-recollect-0001',
        activityRegistrationId: 'bbbbbbb1-bbbb-4bbb-8bbb-bbbbbbbbbbb1', sourceRefundId: refundId,
        amountMinor: 1000, currency: 'CNY', reason: '顾客确认改用现金付款',
        authorizedByEmployeeId: employeeId, expiresAt: '2026-08-11T13:00:00.000Z', createdAt: '2026-08-11T12:30:00.000Z',
      }, replayed: false,
    })),
    releaseUnresolvedForRetry: vi.fn(async () => ({
      value: {
        ...payment,
        retryReleasedAt: '2026-08-11T12:10:00.000Z',
        retryReleaseReason: '顾客未确认到账，重新发起收款',
      },
      replayed: false,
    })),
    authorizeProviderCloseForReplacement: vi.fn(async () => ({ value: payment, replayed: false })),
  }
  const providerVerifier = {
    verifyPaymentCallback: vi.fn(async () => ({
      eventId: 'postar-payment-event-0001',
      merchant: trustedMerchant,
      businessIdentity: 'postar-payment-business-0001',
      paymentPublicId: payment.publicId,
      providerTransactionId: 'POSTAR-TX-0001',
      amountMinor: 8_800,
      currency: 'CNY',
      settlementChannel: 'wechat' as const,
      occurredAt: '2026-08-11T12:05:00.000Z',
      evidence: {
        tradeState: 'SUCCESS',
        signature: 'must-not-pass-through',
        customerOpenId: 'must-not-pass-through',
      },
    })),
    verifyRefundCallback: vi.fn(async () => ({
      eventId: 'postar-refund-event-0001',
      merchant: trustedMerchant,
      businessIdentity: 'postar-refund-business-0001',
      refundPublicId: refund.publicId,
      provider: 'postar' as const,
      succeeded: true,
      providerRefundId: 'POSTAR-REFUND-0001',
      originalProviderTransactionId: 'POSTAR-TX-0001',
      amountMinor: 1_000,
      currency: 'CNY',
      occurredAt: '2026-08-11T12:20:00.000Z',
      evidence: { refundState: 'SUCCESS' },
    })),
  }
  const reconciliationQuery = {
    list: vi.fn(async () => ({ entries: [reconciliationEntry], nextCursor: null })),
  }
  const cashierWorkbenchQuery = {
    get: vi.fn(async () => cashierWorkbench),
  }
  const orderCancellation = {
    cancel: vi.fn(async () => ({
      eventId: '55555555-5555-4555-8555-555555555555',
      orderPublicId: 'ORDER-VIP1-0001',
      sourceBusinessDate: '2026-08-10',
      actionBusinessDate: '2026-08-11',
      deliveredItemCount: 1,
      cancelledItemCount: 0,
      cancelledKdsTaskCount: 0,
      releasedInventoryReservationCount: 0,
      occurredAt: '2026-08-11T12:30:00.000Z',
      replayed: false,
    })),
  }
  const orderSettlementException = {
    settle: vi.fn(async () => ({
      eventId: '66666666-6666-4666-8666-666666666666',
      orderPublicId: 'ORDER-VIP1-0001',
      sourceBusinessDate: '2026-08-10',
      actionBusinessDate: '2026-08-11',
      settledAmountMinor: 1_000,
      occurredAt: '2026-08-11T12:31:00.000Z',
      replayed: false,
    })),
  }
  const providerObservations = {
    recordPayment: vi.fn(async () => verifiedPaymentObservationId),
    recordRefund: vi.fn(async () => verifiedRefundObservationId),
  }
  const options: PaymentApiOptions = {
    commands,
    providerVerifier,
    providerObservations,
    reconciliationQuery,
    cashierWorkbenchQuery,
    orderCancellation,
    orderSettlementException,
    resolveActorContext: () => ({
      scope: { tenantId, storeId },
      actor: { type: 'guest', ref: `guest-session:${guestSessionId}` },
      businessDate: '2026-08-11',
      tableSessionId,
      customerId,
    }),
    resolveStaffContext: () => ({
      scope: { tenantId, storeId },
      actor: { type: 'employee', employeeId },
      employeeId,
      businessDate: '2026-08-11',
      capabilities: ['reconciliation.view'],
    }),
    resolveProviderBusinessDate: () => '2026-08-11',
    createPublicId: (kind) => `${kind}-generated-0001`,
    ...overrides,
  }
  const app = Fastify(logs?{logger:{stream:{write:(line:string)=>{logs.push(line)}}}}:{})
  apps.push(app)
  app.register(paymentApiPlugin, { ...options, prefix: '/api' })
  return {
    app, options, commands, providerVerifier, providerObservations,
    reconciliationQuery, cashierWorkbenchQuery, orderCancellation, orderSettlementException,
  }
}

describe('paymentApiPlugin', () => {
  const callbackKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  function signedCallback(fields: JsonObject) {
    const digest = createHash('sha256').update(canonicalPostarSignString(fields)).digest('hex')
    return { ...fields, sign: privateEncrypt({ key: callbackKeys.privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(digest)).toString('base64') }
  }
  function callbackFixture(logs?: string[]) {
    const recordFee = vi.fn(async () => 'verified-fee-receipt')
    const recordPayment = vi.fn(async () => verifiedPaymentObservationId)
    const recordRefund = vi.fn(async () => verifiedRefundObservationId)
    return { ...fixture({ providerVerifier: new PostarRsaPaymentProviderVerifier({ bindings: [{
      agencyId: trustedMerchant.agencyId, merchantId: trustedMerchant.merchantId,
      scope: trustedMerchant.scope, publicKey: callbackKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    }] }), providerObservations: { recordFee, recordPayment, recordRefund } }, logs), recordFee, recordPayment, recordRefund }
  }
  const callbackFields = { AGET_ID: trustedMerchant.agencyId, CUST_ID: trustedMerchant.merchantId,
    THREE_ORDER_NO: payment.publicId, ORDER_NO: 'POSTAR-TX-0001', TXAMT: '8800',
    NETR_AMT: '8800', CUST_FEE: '0', ORDER_TIME: '20260811200506', NOTIFY_TYPE: '01' }

  it.each(['payments', 'refunds'])('persists signed fees on the %s URL without issuing a financial command', async (route) => {
    const value = callbackFixture()
    const payload = signedCallback(callbackFields)
    for (let n = 0; n < 2; n++) {
      const response = await value.app.inject({ method: 'POST', url: `/api/${route}/providers/postar/callback`, payload })
      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual({ rspCod: '000000', rspMsg: 'success' })
    }
    expect(value.recordFee).toHaveBeenCalledTimes(2)
    expect(value.recordFee.mock.calls[0]).toEqual(value.recordFee.mock.calls[1])
    expect(value.commands.recordSucceededCallback).not.toHaveBeenCalled()
    expect(value.commands.recordProviderRefundResult).not.toHaveBeenCalled()
    expect(value.recordPayment).not.toHaveBeenCalled()
    expect(value.recordRefund).not.toHaveBeenCalled()
  })

  it('does not acknowledge a fee when durable storage fails', async () => {
    const value = callbackFixture()
    value.recordFee.mockRejectedValueOnce(new Error('database unavailable'))
    const response = await value.app.inject({ method: 'POST', url: '/api/payments/providers/postar/callback', payload: signedCallback(callbackFields) })
    expect(response.statusCode).toBe(500)
    expect(response.json()).not.toHaveProperty('rspMsg')
    expect(value.commands.recordSucceededCallback).not.toHaveBeenCalled()
  })

  it.each(['3', '4', '5'])('routes refund status %s from the payment URL to refund authority only', async (status) => {
    const value = callbackFixture()
    const response = await value.app.inject({ method: 'POST', url: '/api/payments/providers/postar/callback', payload: signedCallback({
      ...callbackFields, NOTIFY_TYPE: '00', ORDER_STATUS: status, TXAMT: '-1000',
      THREE_ORDER_NO: refund.publicId, ORDER_NO: 'POSTAR-REFUND-0001', OLD_ORDER_NO: 'POSTAR-TX-0001',
    }) })
    expect(response.statusCode).toBe(200)
    expect(value.recordRefund).toHaveBeenCalledWith(expect.objectContaining({ status: status === '5' ? 'processing' : status === '4' ? 'succeeded' : 'failed' }))
    expect(value.commands.recordProviderRefundResult).toHaveBeenCalledTimes(status === '5' ? 0 : 1)
    expect(value.commands.recordSucceededCallback).not.toHaveBeenCalled()
  })

  it('continues to process signed successful payments on the shared dispatcher', async () => {
    const value = callbackFixture()
    const response = await value.app.inject({ method: 'POST', url: '/api/payments/providers/postar/callback', payload: signedCallback({
      ...callbackFields, NOTIFY_TYPE: '00', ORDER_STATUS: '1', PAY_CHANNEL: '2',
    }) })
    expect(response.statusCode).toBe(200)
    expect(value.commands.recordSucceededCallback).toHaveBeenCalledTimes(1)
    expect(value.recordFee).not.toHaveBeenCalled()
  })

  it('classifies malformed signed notifications separately and logs only redacted diagnostics', async () => {
    const logs: string[] = []
    const value = callbackFixture(logs)
    const payload = signedCallback({ ...callbackFields, NOTIFY_TYPE: 'unknown', OPEN_ID: 'private-openid' })
    const response = await value.app.inject({ method: 'POST', url: '/api/payments/providers/postar/callback', payload })
    expect(response.statusCode).toBe(400)
    expect(response.json().error.code).toBe('PROVIDER_NOTIFICATION_INVALID')
    expect(logs.join('')).toContain('provider_notification_rejected')
    expect(logs.join('')).toContain('invalid_payload')
    expect(logs.join('')).not.toContain('private-openid')
    expect(logs.join('')).not.toContain(payload.sign)
    expect(value.recordFee).not.toHaveBeenCalled()
  })

  it('rejects tampered fee data with 401 and unsupported signed states with 422', async () => {
    const value = callbackFixture()
    const url = '/api/payments/providers/postar/callback'
    expect((await value.app.inject({ method: 'POST', url, payload: { ...signedCallback(callbackFields), CUST_FEE: '99' } })).statusCode).toBe(401)
    expect((await value.app.inject({ method: 'POST', url, payload: signedCallback({ ...callbackFields, NOTIFY_TYPE: '00', ORDER_STATUS: 'unknown' }) })).statusCode).toBe(422)
    expect(value.recordFee).not.toHaveBeenCalled()
    expect(value.commands.recordSucceededCallback).not.toHaveBeenCalled()
  })

  it('releases an unresolved online attempt locally without depending on provider query or close', async () => {
    const query = vi.fn(async () => { throw new Error('provider query must not run') })
    const close = vi.fn(async () => { throw new Error('provider close must not run') })
    const value = fixture({
      onlinePayments: {
        assertAvailable: vi.fn(), resolveActivePayment: vi.fn(), create: vi.fn(), query, close,
      },
    })
    const response = await value.app.inject({
      method: 'POST',
      url: `/api/payments/${paymentId}/retry-release`,
      headers: { 'idempotency-key': 'payment-retry-release-api-0001' },
      payload: { reason: '顾客未确认到账，重新发起收款' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      data: {
        id: paymentId,
        status: 'pending',
        retryReleasedAt: '2026-08-11T12:10:00.000Z',
      },
      meta: { replayed: false },
    })
    expect(value.commands.releaseUnresolvedForRetry).toHaveBeenCalledWith(expect.objectContaining({
      paymentId,
      reason: '顾客未确认到账，重新发起收款',
      idempotencyKey: 'payment-retry-release-api-0001',
    }))
    expect(close).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
  })

  it.each([false,true])('keeps the provider-safe default payment number stable for the same retry (manual=%s)', async (manual) => {
    const value = fixture({createPublicId:undefined})
    for (const key of ['same-payment-operation','same-payment-operation','new-payment-operation']) {
      const response = await value.app.inject({method:'POST',url:manual?'/api/payments/manual':'/api/payments',
        headers:{'idempotency-key':key},payload:manual
          ?{orderId,provider:'physical_pos',method:'card',receiptReference:'POS-RETRY-001',terminalId:'POS-01'}
          :{orderId,provider:'postar',method:'jsapi'}})
      expect(response.statusCode).toBe(201)
    }
    const [first,retry,next] = (manual?value.commands.recordManual.mock.calls:value.commands.initiate.mock.calls).map(call=>call[0])
    expect(first!.publicId).toMatch(/^P[a-f0-9]{32}$/)
    expect(retry!.publicId).toBe(first!.publicId)
    expect(retry!.requestFingerprint).toBe(first!.requestFingerprint)
    expect(next!.publicId).not.toBe(first!.publicId)
  })

  it('generates cash references without manual input and keeps them stable on retry', async () => {
    const value = fixture({ createPublicId: undefined })
    for (const key of ['cash-auto-attempt-1', 'cash-auto-attempt-1', 'cash-auto-attempt-2']) {
      const result = await value.app.inject({ method: 'POST', url: '/api/payments/manual',
        headers: { 'idempotency-key': key }, payload: { orderId, provider: 'cash', method: 'cash' } })
      expect(result.statusCode).toBe(201)
    }
    const inputs = value.commands.recordManual.mock.calls.map(call => call[0])
    expect(inputs[0]!.evidence.receiptReference).toMatch(/^CASH-[a-f0-9]{64}$/)
    expect(inputs[1]!.requestFingerprint).toBe(inputs[0]!.requestFingerprint)
    expect(inputs[2]!.evidence.receiptReference).not.toBe(inputs[0]!.evidence.receiptReference)
    const missingPos = await value.app.inject({ method: 'POST', url: '/api/payments/manual',
      headers: { 'idempotency-key': 'pos-missing-reference' }, payload: { orderId, provider: 'physical_pos', method: 'card', terminalId: 'POS-01' } })
    expect(missingPos.statusCode).toBe(400)
  })

  it('accepts an older cash form blank receipt as the same automatic receipt while rejecting a blank POS receipt',async()=>{
    const value=fixture({createPublicId:undefined})
    for(const receiptReference of [undefined,'','   ']){
      const result=await value.app.inject({method:'POST',url:'/api/payments/manual',headers:{'idempotency-key':'old-cash-form-same-attempt'},payload:{orderId,provider:'cash',method:'cash',...(receiptReference===undefined?{}:{receiptReference})}})
      expect(result.statusCode).toBe(201)
    }
    const calls=value.commands.recordManual.mock.calls.map(call=>call[0])
    expect(new Set(calls.map(call=>call.requestFingerprint)).size).toBe(1)
    expect(new Set(calls.map(call=>call.evidence.receiptReference)).size).toBe(1)
    const invalid=await value.app.inject({method:'POST',url:'/api/payments/manual',headers:{'idempotency-key':'pos-form-blank'},payload:{orderId,provider:'physical_pos',method:'card',terminalId:'POS-01',receiptReference:'   '}})
    expect(invalid.statusCode).toBe(400)
  })

  it('reports a duplicate external financial reference as a recoverable conflict', async () => {
    const value = fixture()
    value.commands.recordManual.mockRejectedValueOnce(Object.assign(new Error('duplicate'), {
      code: '23505', constraint: 'payments_provider_transaction_uq',
    }))
    const result = await value.app.inject({ method: 'POST', url: '/api/payments/manual',
      headers: { 'idempotency-key': 'pos-duplicate-reference' },
      payload: { orderId, provider: 'physical_pos', method: 'card', terminalId: 'POS-01', receiptReference: 'POS-1234' } })
    expect(result.statusCode).toBe(409)
    expect(result.json().error.code).toBe('FINANCIAL_REFERENCE_CONFLICT')
  })

  it('initiates an online payment with a server-resolved actor and idempotency boundary', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/payments',
      headers: { 'idempotency-key': 'payment-init-0001' },
      payload: {
        orderId,
        provider: 'postar',
        method: 'jsapi',
      providerSnapshot: { channel: 'QR' },
      },
    })

    expect(response.statusCode).toBe(201)
    expect(response.json()).toEqual({ data: { ...payment, providerAction: null }, meta: { replayed: false,requestBinding:{protocol:1,idempotencyKey:'payment-init-0001',requestedPublicId:'payment-generated-0001',paymentId:payment.id,paymentPublicId:payment.publicId,orderIds:[orderId],amountMinor:payment.amountMinor,provider:'postar',method:'jsapi',employeeId:null} } })
    expect(value.commands.initiate).toHaveBeenCalledWith(expect.objectContaining({
      scope: { tenantId, storeId },
      actor: { type: 'guest', ref: `guest-session:${guestSessionId}` },
      businessDate: '2026-08-11',
      idempotencyKey: 'payment-init-0001',
      orderId,
      publicId: 'payment-generated-0001',
      provider: 'postar',
      method: 'jsapi',
      principal: { type: 'guest', tableSessionId, customerId, guestSessionId },
      providerSnapshot: { channel: 'QR' },
    }))
    const initiatedCommand = value.commands.initiate.mock.calls[0]?.[0]
    expect(initiatedCommand).toBeDefined()
    expect(initiatedCommand?.requestFingerprint).toContain(orderId)
  })

  it('binds a scanned customer payment code to both command and provider-action idempotency without storing it raw', async () => {
    const customerAuthCode = '134567890123456789'
    const onlinePayments = {
      assertAvailable: vi.fn(), resolveActivePayment: vi.fn(), query: vi.fn(),
      create: vi.fn(async () => ({
        paymentId,paymentPublicId:payment.publicId,orderPublicId:'OORDER0001',status:'pending' as const,
        presentation:'barcode' as const,expiresAt:'2026-08-11T12:05:00.000Z',payload:{ status:'submitted' },
      })),
    }
    const value = fixture({
      resolveActorContext: () => ({
        scope: { tenantId, storeId },actor: { type: 'employee',employeeId },businessDate: '2026-08-11',
      }),
      onlinePayments,
    })
    const response = await value.app.inject({
      method:'POST',url:'/api/payments',headers:{ 'idempotency-key':'barcode-payment-0001' },
      payload:{ orderId,provider:'postar',method:'auth_code',customerAuthCode },
    })

    expect(response.statusCode).toBe(201)
    expect(onlinePayments.create).toHaveBeenCalledWith(expect.objectContaining({
      paymentId,idempotencyKey:'barcode-payment-0001',customerAuthCode,
    }))
    const initiated = value.commands.initiate.mock.calls[0]?.[0]
    expect(initiated?.requestFingerprint).not.toContain(customerAuthCode)
    expect(initiated?.requestFingerprint).toContain(createHash('sha256')
      .update('mbox:payment-auth-code:v1:').update(customerAuthCode).digest('hex'))
  })

  it('cancels an unpaid order only through the scoped staff command', async () => {
    const value = fixture({
      resolveStaffContext: () => ({
        scope: { tenantId, storeId },
        actor: { type: 'employee', employeeId },
        employeeId,
        businessDate: '2026-08-11',
        capabilities: ['reconciliation.view', 'order.cancel_unpaid'],
      }),
    })
    const response = await value.app.inject({
      method: 'POST',
      url: `/api/orders/${orderId}/cancel-unpaid`,
      headers: { 'idempotency-key': 'cancel-unpaid-order-0001' },
      payload: { reasonCode: 'guest_left', reasonNote: '客人离店，现场确认未付款' },
    })

    expect(response.statusCode).toBe(200)
    expect(value.orderCancellation.cancel).toHaveBeenCalledWith(expect.objectContaining({
      scope: { tenantId, storeId }, orderId, employeeId,
      businessDate: '2026-08-11', reasonCode: 'guest_left',
      reasonNote: '客人离店，现场确认未付款', idempotencyKey: 'cancel-unpaid-order-0001',
    }))
  })

  it('rejects unpaid cancellation without the dedicated permission', async () => {
    const value = fixture({
      resolveStaffContext: () => ({
        scope: { tenantId, storeId },
        actor: { type: 'employee', employeeId },
        employeeId,
        businessDate: '2026-08-11',
        capabilities: ['reconciliation.view'],
      }),
    })
    const response = await value.app.inject({
      method: 'POST',
      url: `/api/orders/${orderId}/cancel-unpaid`,
      headers: { 'idempotency-key': 'cancel-unpaid-order-denied-0001' },
      payload: { reasonCode: 'guest_left', reasonNote: '客人离店，现场确认未付款' },
    })

    expect(response.statusCode).toBe(403)
    expect(value.orderCancellation.cancel).not.toHaveBeenCalled()
  })

  it('records a delivered unpaid settlement exception only through the dedicated manager command', async () => {
    const value = fixture({
      resolveStaffContext: () => ({
        scope: { tenantId, storeId }, actor: { type: 'employee', employeeId }, employeeId,
        businessDate: '2026-08-11', capabilities: ['reconciliation.view', 'order.settle_exception'],
      }),
    })
    const response = await value.app.inject({
      method: 'POST', url: `/api/orders/${orderId}/settle-exception`,
      headers: { 'idempotency-key': 'settle-exception-order-0001' },
      payload: { reasonCode: 'manager_comp', reasonNote: '店长确认本单免单结清' },
    })
    expect(response.statusCode).toBe(200)
    expect(value.orderSettlementException.settle).toHaveBeenCalledWith(expect.objectContaining({
      scope: { tenantId, storeId }, orderId, employeeId, businessDate: '2026-08-11',
      reasonCode: 'manager_comp', reasonNote: '店长确认本单免单结清',
      idempotencyKey: 'settle-exception-order-0001',
    }))
  })

  it('rejects settlement exception without its dedicated permission', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST', url: `/api/orders/${orderId}/settle-exception`,
      headers: { 'idempotency-key': 'settle-exception-denied-0001' },
      payload: { reasonCode: 'manager_comp', reasonNote: '店长确认本单免单结清' },
    })
    expect(response.statusCode).toBe(403)
    expect(value.orderSettlementException.settle).not.toHaveBeenCalled()
  })

  it('rejects a new online payment when the store operating policy is closed', async () => {
    const value = fixture({ resolveOnlinePaymentAvailable: vi.fn(async () => false) })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/payments',
      headers: { 'idempotency-key': 'payment-policy-closed-0001' },
      payload: { orderId, provider: 'postar', method: 'native_qr' },
    })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toMatchObject({ error: { code: 'ONLINE_PAYMENT_UNAVAILABLE' } })
    expect(value.commands.initiate).not.toHaveBeenCalled()
  })

  it('keeps verified callbacks and human refund handling available after new payment initiation is closed', async () => {
    const resolveOnlinePaymentAvailable = vi.fn(async () => false)
    const value = fixture({ resolveOnlinePaymentAvailable })

    const callback = await value.app.inject({
      method: 'POST',
      url: '/api/payments/providers/postar/callback',
      payload: { delivery: 'in-flight-payment-after-policy-close' },
    })
    const refundRequest = await value.app.inject({
      method: 'POST',
      url: `/api/payments/${paymentId}/refunds`,
      headers: { 'idempotency-key': 'refund-after-policy-close-0001' },
      payload: {
        reason: '支付开关关闭后继续处理已收款订单退款',
        allocations: [{ orderItemId, amountMinor: 1_000 }],
      },
    })

    expect(callback.statusCode).toBe(200)
    expect(refundRequest.statusCode).toBe(201)
    expect(value.commands.recordSucceededCallback).toHaveBeenCalledOnce()
    expect(value.commands.requestRefund).toHaveBeenCalledOnce()
    expect(resolveOnlinePaymentAvailable).not.toHaveBeenCalled()
  })

  it('does not resume an old unknown payment after the order is no longer collectible', async () => {
    const action = {
      paymentId, paymentPublicId: payment.publicId, orderPublicId: 'OORDER0001',
      status: 'pending' as const, presentation: 'qr' as const,
      expiresAt: '2026-08-11T12:05:00.000Z',
      payload: { qrCodeUrl: 'https://pay.example.test/order/1' },
    }
    const onlinePayments = {
      assertAvailable: vi.fn(),
      resolveActivePayment: vi.fn(async () => ({
        id: payment.id, orderId: payment.orderId, orderPublicId: 'OORDER0001',
        publicId: payment.publicId, provider: payment.provider, providerTransactionId: null,
        method: payment.method,
        amountMinor: payment.amountMinor, currency: payment.currency, status: payment.status,
        tableSessionId, tableCode: 'W01', createdAt: payment.createdAt,
      })),
      create: vi.fn(async () => action),
      query: vi.fn(),
    }
    const value = fixture({
      resolveActorContext: () => ({
        scope: { tenantId, storeId }, actor: { type: 'employee', employeeId }, businessDate: '2026-08-11',
      }),
      commands: {
        ...fixtureCommands(),
        initiate: vi.fn(async () => { throw new OrderNotPayableError(orderId, 'the order has no outstanding balance') }),
      },
      onlinePayments,
    })
    const response = await value.app.inject({
      method: 'POST', url: '/api/payments',
      headers: { 'idempotency-key': 'payment-resume-0001' },
      payload: { orderId, provider: 'postar', method: 'native_qr' },
    })

    expect(response.statusCode).toBe(409)
    expect(response.json()).toMatchObject({error:{code:'ORDER_NOT_PAYABLE'}})
    expect(onlinePayments.create).not.toHaveBeenCalled()
    expect(onlinePayments.resolveActivePayment).not.toHaveBeenCalled()
  })

  it('blocks a new collection of any method only when the command reports no collectible balance', async () => {
    const value = fixture({
      resolveActorContext: () => ({
        scope: { tenantId, storeId }, actor: { type: 'employee', employeeId }, businessDate: '2026-08-11',
      }),
      commands: {
        ...fixtureCommands(),
        initiate: vi.fn(async () => { throw new OrderNotPayableError(orderId, 'the order has no outstanding balance') }),
      },
      onlinePayments: {
        assertAvailable: vi.fn(),
        resolveActivePayment: vi.fn(async () => ({
          id: payment.id, orderId: payment.orderId, orderPublicId: 'OORDER0001',
          publicId: payment.publicId, provider: payment.provider, providerTransactionId: null,
          method: 'native_qr' as const,
          amountMinor: payment.amountMinor, currency: payment.currency, status: payment.status,
          tableSessionId, tableCode: 'W01', createdAt: payment.createdAt,
        })),
        create: vi.fn(),
        query: vi.fn(),
      },
    })
    const response = await value.app.inject({
      method: 'POST', url: '/api/payments',
      headers: { 'idempotency-key': 'payment-switch-0001' },
      payload: { orderId, provider: 'postar', method: 'auth_code', customerAuthCode: '134567890123456789' },
    })

    expect(response.statusCode).toBe(409)
    expect(response.json()).toMatchObject({ error: { code: 'ORDER_NOT_PAYABLE' } })
  })

  it('keeps guest and employee payment methods inside their real operating channels', async () => {
    const guest = fixture()
    const guestResponse = await guest.app.inject({
      method: 'POST', url: '/api/payments',
      headers: { 'idempotency-key': 'guest-forged-barcode-0001' },
      payload: { orderId, provider: 'postar', method: 'auth_code', customerAuthCode: '134567890123456789' },
    })
    expect(guestResponse.statusCode).toBe(403)
    expect(guest.commands.initiate).not.toHaveBeenCalled()

    const guestQr = await guest.app.inject({
      method: 'POST', url: '/api/payments',
      headers: { 'idempotency-key': 'guest-forged-native-qr-0001' },
      payload: { orderId, provider: 'postar', method: 'native_qr' },
    })
    expect(guestQr.statusCode).toBe(503)
    expect(guestQr.json()).toMatchObject({ error: { code: 'ONLINE_PAYMENT_UNAVAILABLE' } })
    expect(guest.commands.initiate).not.toHaveBeenCalled()

    const employee = fixture({ resolveActorContext: () => ({
      scope: { tenantId, storeId }, actor: { type: 'employee', employeeId }, businessDate: '2026-08-11',
    }) })
    const employeeResponse = await employee.app.inject({
      method: 'POST', url: '/api/payments',
      headers: { 'idempotency-key': 'staff-forged-jsapi-0001' },
      payload: { orderId, provider: 'postar', method: 'jsapi' },
    })
    expect(employeeResponse.statusCode).toBe(400)
    expect(employee.commands.initiate).not.toHaveBeenCalled()

    const employeeQr = await employee.app.inject({
      method: 'POST', url: '/api/payments',
      headers: { 'idempotency-key': 'staff-native-qr-0001' },
      payload: { orderId, provider: 'postar', method: 'native_qr' },
    })
    expect(employeeQr.statusCode).toBe(201)
    expect(employee.commands.initiate).toHaveBeenCalledWith(expect.objectContaining({
      principal: { type: 'employee', employeeId }, method: 'native_qr',
    }))
  })

  it('actively queries a signed provider result and applies it through the command boundary', async () => {
    const query = vi.fn(async () => ({
      context: {
        id: payment.id,
        orderId: payment.orderId,
        orderPublicId: 'OORDER0001',
        publicId: payment.publicId,
        provider: payment.provider,
        providerTransactionId: null,
        method: payment.method,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        status: payment.status,
        tableSessionId,
        tableCode: 'W01',
        createdAt: payment.createdAt,
      },
      observation: {
        paymentIntentId: payment.publicId,
        providerTransactionId: 'POSTAR-TX-0001',
        status: 'succeeded' as const,
        amount: payment.amountMinor,
        providerReportedAmount: payment.amountMinor,
        currency: payment.currency,
        settlementChannel: 'wechat' as const,
        merchantId: trustedMerchant.merchantId,
        occurredAt: '2026-08-11T12:05:00.000Z',
      },
      verifiedObservationId: verifiedPaymentObservationId,
    }))
    const value = fixture({
      onlinePayments: {
        assertAvailable: vi.fn(),
        resolveActivePayment: vi.fn(),
        create: vi.fn(),
        query,
      },
    })
    const response = await value.app.inject({
      method: 'POST',
      url: `/api/payments/${paymentId}/provider-query`,
      headers: { 'idempotency-key': 'provider-query-0001' },
      payload: {},
    })

    expect(response.statusCode).toBe(200)
    expect(query).toHaveBeenCalledWith(expect.objectContaining({
      paymentId,
      queryBindingId: 'provider-query-0001',
      principal: { type: 'guest', tableSessionId, customerId, guestSessionId },
    }))
    expect(value.commands.recordProviderQueryResult).toHaveBeenCalledWith(expect.objectContaining({
      actor: { type: 'integration', ref: 'postar-active-query' },
      paymentPublicId: payment.publicId,
      providerTransactionId: 'POSTAR-TX-0001',
      status: 'succeeded',
      settlementChannel: 'wechat',
      providerSnapshot: expect.objectContaining({
        providerReportedAmountMinor: payment.amountMinor,
      }),
      verifiedObservationId: verifiedPaymentObservationId,
    }))
  })

  it('lets a reconciliation-authorized employee query an unresolved payment without relying on a guest session', async () => {
    const query = vi.fn(async () => ({
      context: {
        id: payment.id, orderId: payment.orderId, orderPublicId: 'OORDER0001',
        publicId: payment.publicId, provider: payment.provider, providerTransactionId: null,
        method: payment.method, amountMinor: payment.amountMinor, currency: payment.currency,
        status: 'pending' as const, tableSessionId, tableCode: 'W01', createdAt: payment.createdAt,
      },
      observation: {
        paymentIntentId: payment.publicId, providerTransactionId: 'POSTAR-TX-0002',
        status: 'pending' as const, amount: payment.amountMinor,
        providerReportedAmount: payment.amountMinor, currency: payment.currency,
        settlementChannel: 'wechat' as const, merchantId: trustedMerchant.merchantId,
        occurredAt: '2026-08-11T12:06:00.000Z',
      },
      verifiedObservationId: verifiedPaymentObservationId,
    }))
    const value = fixture({
      resolveActorContext: () => ({
        scope: { tenantId, storeId }, actor: { type: 'employee', employeeId }, businessDate: '2026-08-11',
      }),
      onlinePayments: { assertAvailable: vi.fn(), resolveActivePayment: vi.fn(), create: vi.fn(), query },
    })
    const response = await value.app.inject({
      method: 'POST', url: `/api/payments/${paymentId}/provider-query`,
      headers: { 'idempotency-key': 'staff-provider-query-0001' }, payload: {},
    })

    expect(response.statusCode).toBe(200)
    expect(query).toHaveBeenCalledWith(expect.objectContaining({
      principal: { type: 'employee', employeeId },
    }))
  })

  it.each(['closed','succeeded'] as const)('applies verified provider close outcome %s without inventing a failed payment',async(status)=>{
    const close=vi.fn(async()=>({context:{id:paymentId,publicId:payment.publicId,amountMinor:8800,currency:'CNY'},
      observation:{status,providerTransactionId:'POSTAR-ORIGINAL',amount:8800,currency:'CNY',occurredAt:'2026-08-11T12:05:00Z'},verifiedObservationId:verifiedPaymentObservationId}))
    const value=fixture({resolveStaffContext:()=>({scope:{tenantId,storeId},actor:{type:'employee',employeeId},employeeId,businessDate:'2026-08-11',capabilities:['payment.initiate.staff','reconciliation.view']}),
      onlinePayments:{assertAvailable:vi.fn(),resolveActivePayment:vi.fn(),create:vi.fn(),query:vi.fn(),querySystem:vi.fn(),requestRefund:vi.fn(),queryRefund:vi.fn(),listStalePendingPostarPaymentIds:vi.fn(),close} as never})
    const response=await value.app.inject({method:'POST',url:`/api/payments/${paymentId}/provider-close`,headers:{'idempotency-key':'native-close-original-0001'},payload:{expectedAmountMinor:8800,reason:'顾客明确取消扫码'}})
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({data:{id:paymentId,status},meta:{providerClosed:status==='closed'}})
    expect(value.commands.authorizeProviderCloseForReplacement).toHaveBeenCalledWith(expect.objectContaining({paymentId,expectedAmountMinor:8800,reason:'顾客明确取消扫码'}))
    expect(value.commands.recordProviderQueryResult).toHaveBeenCalledWith(expect.objectContaining({verifiedObservationId:verifiedPaymentObservationId,status,idempotencyKey:`provider-close-${verifiedPaymentObservationId}`}))
    expect(close).toHaveBeenCalledWith(expect.objectContaining({paymentId,closeBindingId:'native-close-original-0001'}))
  })
  it('does not contact the provider when close authority was revoked',async()=>{
    const close=vi.fn()
    const value=fixture({resolveStaffContext:()=>({scope:{tenantId,storeId},actor:{type:'employee',employeeId},employeeId,businessDate:'2026-08-11',capabilities:['reconciliation.view']}),
      onlinePayments:{assertAvailable:vi.fn(),resolveActivePayment:vi.fn(),create:vi.fn(),query:vi.fn(),querySystem:vi.fn(),requestRefund:vi.fn(),queryRefund:vi.fn(),listStalePendingPostarPaymentIds:vi.fn(),close} as never})
    expect((await value.app.inject({method:'POST',url:`/api/payments/${paymentId}/provider-close`,headers:{'idempotency-key':'native-close-revoked-0001'},payload:{expectedAmountMinor:8800,reason:'顾客明确取消扫码'}})).statusCode).toBe(403)
    expect(close).not.toHaveBeenCalled();expect(value.commands.authorizeProviderCloseForReplacement).not.toHaveBeenCalled()
  })

  it('refuses staff provider query without reconciliation permission', async () => {
    const value = fixture({
      resolveActorContext: () => ({
        scope: { tenantId, storeId }, actor: { type: 'employee', employeeId }, businessDate: '2026-08-11',
      }),
      resolveStaffContext: () => ({
        scope: { tenantId, storeId }, actor: { type: 'employee', employeeId }, employeeId,
        businessDate: '2026-08-11', capabilities: ['payment.manual.cash.record'],
      }),
      onlinePayments: { assertAvailable: vi.fn(), resolveActivePayment: vi.fn(), create: vi.fn(), query: vi.fn() },
    })
    const response = await value.app.inject({
      method: 'POST', url: `/api/payments/${paymentId}/provider-query`,
      headers: { 'idempotency-key': 'staff-provider-query-denied-0001' }, payload: {},
    })

    expect(response.statusCode).toBe(403)
  })

  it('lets the assisting employee passively refresh only their own persisted payment outcome', async () => {
    const readInitiatedPaymentStatus = vi.fn(async () => ({
      id: payment.id,
      payableKind: 'order' as const,
      orderId: payment.orderId,
      orderPublicId: 'OORDER0001',
      activityRegistrationId: null,
      activityRegistrationPublicId: null,
      publicId: payment.publicId,
      provider: payment.provider,
      providerTransactionId: 'POSTAR-TX-0001',
      method: payment.method,
      amountMinor: payment.amountMinor,
      currency: payment.currency,
      status: 'succeeded',
      customerId: null,
      tableSessionId,
      tableCode: 'W01',
      createdAt: payment.createdAt,
    }))
    const query = vi.fn()
    const value = fixture({
      resolveActorContext: () => ({
        scope: { tenantId, storeId }, actor: { type: 'employee', employeeId }, businessDate: '2026-08-11',
      }),
      resolveStaffContext: () => ({
        scope: { tenantId, storeId }, actor: { type: 'employee', employeeId }, employeeId,
        businessDate: '2026-08-11', capabilities: ['payment.initiate.staff'],
      }),
      onlinePayments: {
        assertAvailable: vi.fn(), resolveActivePayment: vi.fn(), create: vi.fn(), query,
        readInitiatedPaymentStatus, requestRefund: vi.fn(), queryRefund: vi.fn(),
      },
    })
    const response = await value.app.inject({ method: 'GET', url: `/api/payments/${paymentId}/status` })

    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('private, no-store')
    expect(response.headers.pragma).toBe('no-cache')
    expect(response.json()).toEqual({ data: { id: paymentId, status: 'succeeded' } })
    expect(readInitiatedPaymentStatus).toHaveBeenCalledWith({
      scope: { tenantId, storeId }, paymentId, principal: { type: 'employee', employeeId },
    })
    expect(query).not.toHaveBeenCalled()
  })

  it('accepts guarded original historical collection without changing old payloads and rejects partial or malformed guards', async () => {
    const value=fixture()
    const base={orderId,provider:'cash',method:'cash',closedDebtGuard:{amountMinor:1000,authorizationId:orderId}}
    const post=(payload:object)=>value.app.inject({method:'POST',url:'/api/payments/manual/closed-debt',headers:{'idempotency-key':'guarded-history-one'},payload})
    expect((await post(base)).statusCode).toBe(201)
    expect(value.commands.recordManual).toHaveBeenCalledWith(expect.objectContaining({closedDebtGuard:base.closedDebtGuard,orderId,orderIds:undefined,amountMinor:undefined}))
    for(const payload of [{orderId,provider:'cash',method:'cash'},{...base,amountMinor:1000},{...base,orderIds:[orderId]},{...base,closedDebtGuard:{amountMinor:0,authorizationId:orderId}},{...base,closedDebtGuard:{amountMinor:1000,authorizationId:'wrong'}}]) expect((await post(payload)).statusCode).toBe(400)
    expect(value.commands.recordManual).toHaveBeenCalledTimes(1)
    value.commands.recordManual.mockRejectedValueOnce(Object.assign(new Error('原菜款或退菜记录已变化，请核对原售后'),{code:'P0001'}))
    const changed=await post(base)
    expect(changed.statusCode).toBe(409)
    expect(changed.json().error).toMatchObject({code:'TICKET_DINING_AMOUNT_CHANGED',commitDisposition:'not_committed'})
    await value.app.close()
  })
  it('records cash or physical POS evidence with the authenticated employee, not a body actor', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/payments/manual',
      headers: { 'idempotency-key': 'manual-pos-0001' },
      payload: {
        orderId,
        provider: 'physical_pos',
        method: 'card',
        receiptReference: 'POS-RECEIPT-0001',
        terminalId: 'POS-01',
        occurredAt: '2026-08-11T12:04:00.000Z',
      },
    })

    expect(response.statusCode).toBe(201)
    expect(value.commands.recordManual).toHaveBeenCalledWith(expect.objectContaining({
      actor: { type: 'employee', employeeId },
      evidence: {
        receiptReference: 'POS-RECEIPT-0001',
        terminalId: 'POS-01',
        collectedByEmployeeId: employeeId,
      },
    }))
    expect(value.commands.recordManual).not.toHaveBeenCalledWith(expect.objectContaining({
      occurredAt:expect.anything(),
    }))

    const forged = await value.app.inject({
      method: 'POST',
      url: '/api/payments/manual',
      headers: { 'idempotency-key': 'manual-pos-0002' },
      payload: {
        actorId: requesterId,
        orderId,
        provider: 'physical_pos',
        method: 'card',
        receiptReference: 'POS-RECEIPT-0002',
        occurredAt: '2026-08-11T12:04:00.000Z',
      },
    })
    expect(forged.statusCode).toBe(403)
    expect(forged.json()).toMatchObject({ error: { code: 'ACTOR_BINDING_FORBIDDEN' } })
    expect(value.commands.recordManual).toHaveBeenCalledTimes(1)
  })

  it('binds historical partial collection and the confirmed balance to the authenticated command fingerprint',async()=>{
    const value=fixture()
    const base={orderId,provider:'cash',method:'cash',amountMinor:400,expectedOutstandingMinor:1000}
    const post=(body:unknown,key='history-partial-one')=>value.app.inject({method:'POST',url:'/api/payments/manual',headers:{'idempotency-key':key},payload:body})
    expect((await post(base)).statusCode).toBe(201)
    expect(value.commands.recordManual).toHaveBeenCalledWith(expect.objectContaining({orderId,orderIds:undefined,amountMinor:400,expectedOutstandingMinor:1000,actor:{type:'employee',employeeId}}))
    const first=value.commands.recordManual.mock.calls[0]![0].requestFingerprint
    expect((await post({...base,expectedOutstandingMinor:900},'history-partial-two')).statusCode).toBe(201)
    expect(value.commands.recordManual.mock.calls[1]![0].requestFingerprint).not.toBe(first)
    for(const expectedOutstandingMinor of [0,-1,1.5,'one-thousand',Number.MAX_SAFE_INTEGER+1])expect((await post({...base,expectedOutstandingMinor})).statusCode).toBe(400)
    expect(value.commands.recordManual).toHaveBeenCalledTimes(2)
    await value.app.close()
  })

  it('records activity cash only through the activity cashier capability and does not accept attendee data', async () => {
    const value = fixture({
      resolveStaffContext: async () => ({
        scope: { tenantId, storeId }, actor: { type: 'employee', employeeId }, employeeId,
        businessDate: '2026-08-11',
        capabilities: [
          'community.activity.cashier', 'payment.manual.cash.record',
          'payment.manual.pos.record', 'payment.manual.external.record',
        ],
      }),
    })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/activity-registrations/activity-registration-0001/manual-collections',
      headers: { 'idempotency-key': 'activity-manual-cash-0001' },
      payload: {
        provider: 'cash', method: 'cash', receiptReference: 'ACT-CASH-0001', expectedAmountMinor:2000,
        contact: '13800138000', occurredAt: '1999-01-01T00:00:00.000Z',
      },
    })
    expect(response.statusCode).toBe(201)
    expect(value.commands.recordManualActivity).toHaveBeenCalledWith(expect.objectContaining({
      registrationPublicId: 'activity-registration-0001', provider: 'cash', method: 'cash', expectedAmountMinor:2000,
      evidence: { receiptReference: 'ACT-CASH-0001', collectedByEmployeeId: employeeId },
    }))
    expect(JSON.stringify(value.commands.recordManualActivity.mock.calls[0]?.[0])).not.toContain('13800138000')
    expect(JSON.stringify(value.commands.recordManualActivity.mock.calls[0]?.[0])).not.toContain('1999-01-01')

    const pos = await value.app.inject({
      method: 'POST', url: '/api/activity-registrations/activity-registration-0002/manual-collections',
      headers: { 'idempotency-key': 'activity-manual-pos-0001' },
      payload: { provider: 'physical_pos', method: 'card', receiptReference: 'ACT-POS-0001', terminalId: 'POS-01' },
    })
    const external = await value.app.inject({
      method: 'POST', url: '/api/activity-registrations/activity-registration-0003/manual-collections',
      headers: { 'idempotency-key': 'activity-manual-external-0001' },
      payload: {
        provider: 'external_manual', method: 'manual', receiptReference: 'ACT-EXT-0001',
        externalMethodCode: 'bank_transfer', collectionNote: '已核对门店对公账户到账记录',
      },
    })
    expect(pos.statusCode).toBe(201)
    expect(external.statusCode).toBe(201)
    expect(value.commands.recordManualActivity).toHaveBeenNthCalledWith(2, expect.objectContaining({
      provider: 'physical_pos', evidence: expect.objectContaining({ terminalId: 'POS-01' }),
    }))
    expect(value.commands.recordManualActivity).toHaveBeenNthCalledWith(3, expect.objectContaining({
      provider: 'external_manual', evidence: expect.objectContaining({ externalMethodCode: 'bank_transfer' }),
    }))
  })

  it('requires the activity cashier capability before creating activity recollection authority', async () => {
    const value = fixture()
    const denied = await value.app.inject({
      method: 'POST',
      url: '/api/activity-registrations/activity-registration-0001/recollection-authorizations',
      headers: { 'idempotency-key': 'activity-recollect-0001' },
      payload: { reason: '顾客确认改用现金付款' },
    })
    expect(denied.statusCode).toBe(403)
    expect(value.commands.authorizeActivityRecollection).not.toHaveBeenCalled()
  })

  it('requires typed evidence for an authorized system-external collection', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/payments/manual',
      headers: { 'idempotency-key': 'manual-external-0001' },
      payload: {
        orderId,
        provider: 'external_manual',
        method: 'manual',
        externalMethodCode: 'bank_transfer',
        receiptReference: 'BANK-RECEIPT-0001',
        collectionNote: '已核对门店对公账户到账记录',
        occurredAt: '2026-08-11T12:04:00.000Z',
      },
    })

    expect(response.statusCode).toBe(201)
    expect(value.commands.recordManual).toHaveBeenCalledWith(expect.objectContaining({
      actor: { type: 'employee', employeeId },
      provider: 'external_manual',
      method: 'manual',
      evidence: {
        receiptReference: 'BANK-RECEIPT-0001',
        collectedByEmployeeId: employeeId,
        externalMethodCode: 'bank_transfer',
        collectionNote: '已核对门店对公账户到账记录',
      },
    }))
  })

  it('never trusts callback body verification flags and calls no command when server verification fails', async () => {
    const verifier = {
      verifyPaymentCallback: vi.fn(async () => {
        throw new PaymentProviderVerificationError('星驿商户未绑定门店')
      }),
      verifyRefundCallback: vi.fn(),
    }
    const value = fixture({ providerVerifier: verifier })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/payments/providers/postar/callback',
      payload: {
        paymentId,
        signatureVerified: true,
        providerTransactionId: 'FORGED',
      },
    })

    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({
      error: { code: 'PROVIDER_SIGNATURE_INVALID', message: '支付机构通知验签失败' },
    })
    expect(value.commands.recordSucceededCallback).not.toHaveBeenCalled()
  })

  it('derives callback idempotency from the verified provider event and strips sensitive evidence', async () => {
    const value = fixture()
    const first = await value.app.inject({
      method: 'POST',
      url: '/api/payments/providers/postar/callback',
      headers: {
        authorization: 'provider-secret-header',
        'content-type': 'application/json',
      },
      payload: '{"any" : "untrusted-provider-body"}',
    })
    const second = await value.app.inject({
      method: 'POST',
      url: '/api/payments/providers/postar/callback',
      payload: { delivery: 2 },
    })

    expect(first.statusCode).toBe(200)
    expect(second.statusCode).toBe(200)
    const firstCommand = value.commands.recordSucceededCallback.mock.calls[0]?.[0]
    const secondCommand = value.commands.recordSucceededCallback.mock.calls[1]?.[0]
    expect(firstCommand).toBeDefined()
    expect(secondCommand).toBeDefined()
    expect(firstCommand?.idempotencyKey).toBe(secondCommand?.idempotencyKey)
    expect(firstCommand).toMatchObject({
      actor: { type: 'integration', ref: 'postar-payment-callback' },
      paymentPublicId: payment.publicId,
      provider: 'postar',
      providerTransactionId: 'POSTAR-TX-0001',
      reportedAmountMinor: 8_800,
      reportedCurrency: 'CNY',
      settlementChannel: 'wechat',
      verifiedObservationId: verifiedPaymentObservationId,
      providerSnapshot: {
        tradeState: 'SUCCESS',
        eventId: 'postar-payment-event-0001',
        occurredAt: '2026-08-11T12:05:00.000Z',
      },
    })
    expect(JSON.stringify(firstCommand)).not.toContain('provider-secret-header')
    expect(JSON.stringify(firstCommand)).not.toContain('must-not-pass-through')
    expect(value.providerVerifier.verifyPaymentCallback).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'postar',
      rawBody: Buffer.from('{"any" : "untrusted-provider-body"}'),
      headers: expect.objectContaining({ authorization: 'provider-secret-header' }),
    }))
  })

  it('keeps the original refund receipt retryable when cost projection is busy', async () => {
    const value = fixture()
    value.commands.recordManualRefundResult.mockRejectedValueOnce(new InventoryReturnCostProjectionBusyError())
    const request = { method: 'POST' as const, url: `/api/refunds/${refundId}/manual-result`,
      headers: { 'idempotency-key': 'refund-cost-busy-original' },
      payload: { succeeded: true, receiptReference: 'CASH-ALREADY-RETURNED' } }
    const busy = await value.app.inject(request)
    expect(busy.statusCode).toBe(503)
    expect(busy.json()).toMatchObject({ error: { code: 'INVENTORY_RETURN_COST_RETRY', retryable: true } })
    const recovered = await value.app.inject(request)
    expect(recovered.statusCode).toBe(200)
    const calls = value.commands.recordManualRefundResult.mock.calls
    expect(calls[0]![0].idempotencyKey).toBe(calls[1]![0].idempotencyKey)
    expect(calls[0]![0].requestFingerprint).toBe(calls[1]![0].requestFingerprint)
  })

  it('keeps refund request, human decision and execution as separate HTTP commands', async () => {
    const value = fixture({
      onlinePayments: {
        create: vi.fn(), query: vi.fn(), assertAvailable: vi.fn(), resolveActivePayment: vi.fn(),
        requestRefund: vi.fn(async () => ({
          refundId, refundPublicId: refund.publicId,
          merchantRefundId: refundId.replaceAll('-', ''),
          paymentPublicId: payment.publicId,
          originalProviderTransactionId: 'POSTAR-TX-0001',
          amountMinor: refund.amountMinor, currency: refund.currency,
          observation: {
            refundId: refundId.replaceAll('-', ''),
            providerRefundId: refundId.replaceAll('-', ''),
            providerRefundTransactionId: null,
            originalProviderTransactionId: 'POSTAR-TX-0001',
            status: 'processing', amount: refund.amountMinor, currency: refund.currency,
            occurredAt: '2026-08-11T12:20:00.000Z',
          },
          verifiedObservationId: null,
        })),
        queryRefund: vi.fn(),
      },
    })
    const requested = await value.app.inject({
      method: 'POST',
      url: `/api/payments/${paymentId}/refunds`,
      headers: { 'idempotency-key': 'refund-request-0001' },
      payload: {
        reason: '客人退回一项未出品商品',
        purpose: 'return_goods',
        allocations: [{ orderItemId, amountMinor: 1_000 }],
        requestEvidence: {
          reasonCode: 'NOT_PRODUCED',
          signatureVerified: true,
          providerStatus: 'SUCCESS',
        },
      },
    })
    const approved = await value.app.inject({
      method: 'POST',
      url: `/api/refunds/${refundId}/approve`,
      headers: { 'idempotency-key': 'refund-approve-0001' },
      payload: { reason: '商品未出品，同意退款' },
    })
    const executed = await value.app.inject({
      method: 'POST',
      url: `/api/refunds/${refundId}/execute`,
      headers: { 'idempotency-key': 'refund-execute-0001' },
    })

    expect(requested.statusCode).toBe(201)
    expect(approved.statusCode).toBe(200)
    expect(executed.statusCode).toBe(200)
    expect(value.commands.requestRefund).toHaveBeenCalledWith(expect.objectContaining({
      actor: { type: 'employee', employeeId },
      paymentId,
      allocations: [{ orderItemId, amountMinor: 1_000 }],
      purpose: 'return_goods',
      requestEvidence: { reasonCode: 'NOT_PRODUCED' },
    }))
    expect(value.commands.approveRefund).toHaveBeenCalledWith(expect.objectContaining({ refundId }))
    expect(value.commands.beginRefundExecution).toHaveBeenCalledWith(expect.objectContaining({ refundId }))
    expect(value.commands.approveRefund).toHaveBeenCalledWith(expect.objectContaining({
      refundId,
      decisionReason: '商品未出品，同意退款',
    }))
    expect(value.commands.recordProviderRefundResult).not.toHaveBeenCalled()
    expect(value.commands.recordManualRefundResult).not.toHaveBeenCalled()
  })

  it.each(['approve','reject'] as const)('returns a controlled original-case conflict for ordinary %s',async decision=>{
    const logs:string[]=[],value=fixture({},logs)
    value.commands[decision==='approve'?'approveRefund':'rejectRefund'].mockRejectedValueOnce(new RefundRequiresCaseDecisionError(refundId,orderItemId,{tenantId,storeId}))
    const response=await value.app.inject({method:'POST',url:`/api/refunds/${refundId}/${decision}`,headers:{'idempotency-key':`case-route-${decision}`},payload:{reason:'核对原商品售后申请'}})
    expect(response.statusCode).toBe(409)
    expect(response.json().error).toEqual({code:'REFUND_REQUIRES_CASE_DECISION',message:'这笔退款属于商品售后，请进入原售后单审批。'})
    expect(value.commands.beginRefundExecution).not.toHaveBeenCalled()
    const recorded=logs.map(line=>JSON.parse(line)).find(line=>line.event==='refund_case_decision_required')
    expect(recorded).toMatchObject({level:30,tenantId,storeId,command:`/api/refunds/:refundId/${decision}`,stage:'refund_decision_guard',refundId,caseId:orderItemId,errorCode:'REFUND_REQUIRES_CASE_DECISION',requestId:expect.any(String)})
  })
  it('does not misclassify arbitrary database constraints or disclose their contents',async()=>{
    const value=fixture()
    value.commands.approveRefund.mockRejectedValueOnce(Object.assign(new Error('sensitive SQL and provider key'),{code:'23514',constraint:'unrelated_guard'}))
    const response=await value.app.inject({method:'POST',url:`/api/refunds/${refundId}/approve`,headers:{'idempotency-key':'case-unrelated-error'},payload:{reason:'核对原商品售后申请'}})
    expect(response.statusCode).toBe(500)
    expect(response.json().error.code).toBe('PAYMENT_INTERNAL_ERROR')
    expect(response.json().error.message).toContain('错误编号：')
    expect(response.body).not.toMatch(/sensitive|SQL|provider key|unrelated_guard|23514|REFUND_REQUIRES_CASE_DECISION/)
  })

  it('rejects an unknown refund purpose before requesting any refund',async()=>{
    const value=fixture()
    const response=await value.app.inject({method:'POST',url:`/api/payments/${paymentId}/refunds`,
      headers:{'idempotency-key':'refund-bad-purpose-0001'},payload:{reason:'用途校验测试',purpose:'automatic_stock_increase',
        allocations:[{orderItemId,amountMinor:1000}]}})
    expect(response.statusCode).toBe(400)
    expect(value.commands.requestRefund).not.toHaveBeenCalled()
  })

  it('closes a refund as failed when the provider synchronously rejects execute', async () => {
    const merchantRefundId = refundId.replaceAll('-', '')
    const requestRefund = vi.fn(async () => ({
      refundId, refundPublicId: refund.publicId, merchantRefundId,
      paymentPublicId: payment.publicId,
      originalProviderTransactionId: 'POSTAR-TX-0001',
      amountMinor: refund.amountMinor, currency: refund.currency,
      observation: {
        refundId: merchantRefundId, providerRefundId: merchantRefundId,
        providerRefundTransactionId: null,
        originalProviderTransactionId: 'POSTAR-TX-0001',
        status: 'failed' as const, amount: refund.amountMinor, currency: refund.currency,
        failureReason: '021000: 商户余额不足',
        occurredAt: '2026-08-11T12:20:00.000Z',
      },
      verifiedObservationId: verifiedRefundObservationId,
      observationIntegrationRef: 'postar-refund-submit-rejection',
    }))
    const value = fixture({
      onlinePayments: {
        create: vi.fn(), query: vi.fn(), assertAvailable: vi.fn(), resolveActivePayment: vi.fn(),
        requestRefund, queryRefund: vi.fn(),
      },
    })
    await value.app.inject({
      method: 'POST',
      url: `/api/refunds/${refundId}/approve`,
      headers: { 'idempotency-key': 'refund-approve-failed-0001' },
      payload: { reason: '商品未出品，同意退款' },
    })
    const executed = await value.app.inject({
      method: 'POST',
      url: `/api/refunds/${refundId}/execute`,
      headers: { 'idempotency-key': 'refund-execute-failed-0001' },
    })

    expect(executed.statusCode).toBe(200)
    expect(value.commands.recordProviderRefundResult).toHaveBeenCalledWith(expect.objectContaining({
      succeeded: false,
      verifiedObservationId: verifiedRefundObservationId,
      actor: { type: 'integration', ref: 'postar-refund-submit-rejection' },
      providerSnapshot: expect.objectContaining({ failureReason: '021000: 商户余额不足' }),
    }))
  })

  it('writes a terminal refund only from a bound provider query', async () => {
    const merchantRefundId = refundId.replaceAll('-', '')
    const queryRefund = vi.fn(async () => ({
      refundId, refundPublicId: refund.publicId, merchantRefundId,
      paymentPublicId: payment.publicId,
      originalProviderTransactionId: 'POSTAR-TX-0001',
      amountMinor: refund.amountMinor, currency: refund.currency,
      observation: {
        refundId: merchantRefundId, providerRefundId: merchantRefundId,
        providerRefundTransactionId: 'POSTAR-REFUND-TX-0001',
        originalProviderTransactionId: 'POSTAR-TX-0001',
        status: 'succeeded' as const, amount: refund.amountMinor, currency: refund.currency,
        occurredAt: '2026-08-11T12:21:00.000Z',
      },
      verifiedObservationId: verifiedRefundObservationId,
    }))
    const onlinePayments = {
      create: vi.fn(), query: vi.fn(), assertAvailable: vi.fn(), resolveActivePayment: vi.fn(),
      requestRefund: vi.fn(), queryRefund,
    }
    const value = fixture({
      onlinePayments,
      resolveStaffContext: () => ({
        scope: { tenantId, storeId }, actor: { type: 'employee' as const, employeeId },
        employeeId, businessDate: '2026-08-11', capabilities: ['refund.execute'],
      }),
    })
    const response = await value.app.inject({
      method: 'POST', url: `/api/refunds/${refundId}/provider-query`,
      headers: { 'idempotency-key': 'refund-provider-query-0001' },
    })

    expect(response.statusCode).toBe(200)
    expect(queryRefund).toHaveBeenCalledWith(
      { tenantId, storeId }, refundId, 'refund-provider-query-0001',
    )
    expect(value.commands.recordProviderRefundResult).toHaveBeenCalledWith(expect.objectContaining({
      refundPublicId: merchantRefundId,
      providerRefundId: 'POSTAR-REFUND-TX-0001',
      originalProviderTransactionId: 'POSTAR-TX-0001',
      reportedAmountMinor: refund.amountMinor,
      verifiedObservationId: verifiedRefundObservationId,
    }))
    expect(response.json().provider).toEqual({
      status: 'succeeded', amountMinor: refund.amountMinor, currency: 'CNY',
      occurredAt: '2026-08-11T12:21:00.000Z',
    })
  })

  it('keeps a submitted online refund in the safe query-only path when its execution outcome is unknown', async () => {
    const value = fixture({
      onlinePayments: {
        create: vi.fn(), query: vi.fn(), assertAvailable: vi.fn(), resolveActivePayment: vi.fn(),
        requestRefund: vi.fn(async () => { throw new Error('provider transport response could not be classified') }),
        queryRefund: vi.fn(),
      },
    })
    const response = await value.app.inject({
      method: 'POST', url: `/api/refunds/${refundId}/execute`,
      headers: { 'idempotency-key': 'refund-execute-outcome-unknown-0001' },
    })

    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual({
      error: {
        code: 'REFUND_STATUS_UNKNOWN',
        message: new OnlineRefundStatusUnknownError().message,
      },
    })
    expect(value.commands.beginRefundExecution).toHaveBeenCalledOnce()
    expect(value.commands.recordProviderRefundResult).not.toHaveBeenCalled()
  })

  it.each([
    ['self', '发起人不能审核或驳回'],
    ['permission', '没有退款复核权限'],
    ['limit_missing', '未配置有效退款复核额度'],
    ['limit_exceeded', '超过当前员工的复核额度'],
  ] as const)('explains refund review block %s for approval and rejection', async (block, expected) => {
    for (const action of ['approve', 'reject'] as const) {
      const value = fixture({ commands: { ...fixtureCommands(),
        [action === 'approve' ? 'approveRefund' : 'rejectRefund']: vi.fn(async () => {
          throw new PaymentAuthorizationError('internal diagnostic', block)
        }),
      } })
      const response = await value.app.inject({ method: 'POST', url: `/api/refunds/${refundId}/${action}`,
        headers: { 'idempotency-key': `refund-review-${block}-${action}` }, payload: { reason: '复核配置验证' } })
      expect(response.statusCode).toBe(403)
      expect(response.json().error.message).toContain(expected)
      expect(response.json().error.message).not.toContain('internal diagnostic')
    }
  })

  it('preserves authorization and approval guards from the payment command service', async () => {
    const deniedApproval = fixture({
      commands: {
        ...fixtureCommands(),
        approveRefund: vi.fn(async () => {
          throw new PaymentAuthorizationError('Refund requester cannot approve the same refund')
        }),
      },
    })
    const approval = await deniedApproval.app.inject({
      method: 'POST',
      url: `/api/refunds/${refundId}/approve`,
      headers: { 'idempotency-key': 'refund-self-approve-0001' },
      payload: { reason: '申请人与审批人冲突' },
    })
    expect(approval.statusCode).toBe(403)
    expect(approval.json()).toEqual({
      error: { code: 'FINANCIAL_ACTION_FORBIDDEN', message: '当前员工无权执行此财务操作' },
    })

    const notApproved = fixture({
      commands: {
        ...fixtureCommands(),
        beginRefundExecution: vi.fn(async () => {
          throw new RefundApprovalRequiredError(refundId, 'requested')
        }),
      },
    })
    const execution = await notApproved.app.inject({
      method: 'POST',
      url: `/api/refunds/${refundId}/execute`,
      headers: { 'idempotency-key': 'refund-execute-early-0001' },
    })
    expect(execution.statusCode).toBe(409)
    expect(execution.json()).toEqual({
      error: {
        code: 'REFUND_APPROVAL_REQUIRED',
        message: '退款必须先由有权限且非申请人的员工审批',
      },
    })
  })

  it('records only a verified provider refund result after execution has begun', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/refunds/providers/postar/callback',
      payload: { status: 'untrusted' },
    })

    expect(response.statusCode).toBe(200)
    expect(value.commands.recordProviderRefundResult).toHaveBeenCalledWith(expect.objectContaining({
      actor: { type: 'integration', ref: 'postar-payment-callback' },
      refundPublicId: refund.publicId,
      provider: 'postar',
      succeeded: true,
      providerRefundId: 'POSTAR-REFUND-0001',
      originalProviderTransactionId: 'POSTAR-TX-0001',
      reportedAmountMinor: 1_000,
      reportedCurrency: 'CNY',
      verifiedObservationId: verifiedRefundObservationId,
      providerSnapshot: {
        refundState: 'SUCCESS',
        eventId: 'postar-refund-event-0001',
        occurredAt: '2026-08-11T12:20:00.000Z',
      },
    }))
  })

  it('binds a manual refund result to the employee and receipt evidence', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: `/api/refunds/${refundId}/manual-result`,
      headers: { 'idempotency-key': 'refund-manual-result-0001' },
      payload: {
        succeeded: true,
        receiptReference: 'POS-REFUND-RECEIPT-0001',
        occurredAt: '2026-08-11T12:22:00.000Z',
        providerSnapshot: { signatureVerified: true, secret: 'must-be-ignored' },
      },
    })

    expect(response.statusCode).toBe(200)
    expect(value.commands.recordManualRefundResult).toHaveBeenCalledWith(expect.objectContaining({
      actor: { type: 'employee', employeeId },
      refundId,
      succeeded: true,
      receiptReference: 'POS-REFUND-RECEIPT-0001',
      providerSnapshot: {
        receiptReference: 'POS-REFUND-RECEIPT-0001',
        collectedByEmployeeId: employeeId,
        resultCode: 'SUCCESS',
      },
    }))
    // Frontend time is not a financial source. The command derives the
    // reconciliation time from refunds.completed_at written by PostgreSQL.
    expect(value.commands.recordManualRefundResult).not.toHaveBeenCalledWith(expect.objectContaining({
      occurredAt: expect.anything(),
    }))
    expect(JSON.stringify(value.commands.recordManualRefundResult.mock.calls[0]?.[0])).not.toContain('must-be-ignored')
  })

  it('keeps cash collection and cash refund execution independent of every online adapter',async()=>{
    const requestRefund=vi.fn(async()=>{throw new Error('online channel must not run')})
    const create=vi.fn(async()=>{throw new Error('online channel must not run')})
    const query=vi.fn(async()=>{throw new Error('online channel must not run')})
    const value=fixture({onlinePayments:{requestRefund,create,query} as never})
    value.commands.beginRefundExecution.mockResolvedValue({value:{...refund,paymentProvider:'cash',status:'processing',approvedByEmployeeId:employeeId},replayed:false})
    const collected=await value.app.inject({method:'POST',url:'/api/payments/manual',headers:{'idempotency-key':'cash-offline-only-collect'},
      payload:{orderId,provider:'cash',method:'cash',receiptReference:'CASH-COLLECT-LOCAL-TEST'}})
    expect(collected.statusCode).toBe(201)
    const started=await value.app.inject({method:'POST',url:`/api/refunds/${refundId}/execute`,headers:{'idempotency-key':'cash-offline-only-start'},payload:{}})
    expect(started.statusCode).toBe(200)
    const completed=await value.app.inject({method:'POST',url:`/api/refunds/${refundId}/manual-result`,headers:{'idempotency-key':'cash-offline-only-result'},
      payload:{succeeded:true,receiptReference:'CASH-REFUND-LOCAL-TEST'}})
    expect(completed.statusCode).toBe(200)
    expect(create).not.toHaveBeenCalled();expect(query).not.toHaveBeenCalled();expect(requestRefund).not.toHaveBeenCalled()
    expect(value.commands.recordManualRefundResult).toHaveBeenCalledWith(expect.objectContaining({actor:{type:'employee',employeeId},receiptReference:'CASH-REFUND-LOCAL-TEST'}))
  })

  it('lists scoped reconciliation evidence without accepting client employee or store scope', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'GET',
      url: `/api/reconciliation?businessDate=2026-08-11&entryType=payment&limit=20&employeeId=${requesterId}`,
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ data: [reconciliationEntry], meta: { nextCursor: null } })
    expect(value.reconciliationQuery.list).toHaveBeenCalledWith({
      scope: { tenantId, storeId },
      employeeId,
      businessDate: '2026-08-11',
      entryType: 'payment',
      limit: 20,
    })
  })

  it('does not expose reconciliation evidence to staff without the view capability', async () => {
    const value = fixture({
      resolveStaffContext: () => ({
        scope: { tenantId, storeId },
        actor: { type: 'employee', employeeId },
        employeeId,
        businessDate: '2026-08-11',
        capabilities: [],
      }),
    })
    const response = await value.app.inject({
      method: 'GET',
      url: '/api/reconciliation?businessDate=2026-08-11',
    })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ error: { code: 'FINANCIAL_ACTION_FORBIDDEN' } })
    expect(value.reconciliationQuery.list).not.toHaveBeenCalled()
  })

  it('returns the current business day cashier workbench from trusted staff scope', async () => {
    const querySystem = vi.fn()
    const value = fixture({
      onlinePayments: {
        assertAvailable: vi.fn(), resolveActivePayment: vi.fn(), create: vi.fn(), query: vi.fn(),
        querySystem, requestRefund: vi.fn(), queryRefund: vi.fn(),
        listStalePendingPostarPaymentIds: vi.fn(), close: vi.fn(),
      } as never,
    })
    const response = await value.app.inject({
      method: 'GET',
      url: `/api/payments/workbench?query=VIP1&areaId=${tableSessionId}&paymentState=processing&limit=25&businessDate=2020-01-01`,
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ data: cashierWorkbench })
    expect(value.cashierWorkbenchQuery.get).toHaveBeenCalledWith({
      scope: { tenantId, storeId },
      employeeId,
      businessDate: '2026-08-11',
      capabilities: ['reconciliation.view'],
      query: 'VIP1',
      areaId: tableSessionId,
      paymentState: 'processing',
      limit: 25,page:0,collectionScope:'workbench',fromDate:undefined,toDate:undefined,
    })
    expect(querySystem).not.toHaveBeenCalled()
  })

  it('does not expose the cashier workbench without a financial capability', async () => {
    const value = fixture({
      resolveStaffContext: () => ({
        scope: { tenantId, storeId },
        actor: { type: 'employee', employeeId },
        employeeId,
        businessDate: '2026-08-11',
        capabilities: ['dashboard.view'],
      }),
    })
    const response = await value.app.inject({ method: 'GET', url: '/api/payments/workbench' })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ error: { code: 'FINANCIAL_ACTION_FORBIDDEN' } })
    expect(value.cashierWorkbenchQuery.get).not.toHaveBeenCalled()
  })

  it('does not expose store-wide after-sales data to staff who can only initiate payment', async () => {
    const value = fixture({
      resolveStaffContext: () => ({
        scope: { tenantId, storeId },
        actor: { type: 'employee', employeeId },
        employeeId,
        businessDate: '2026-08-11',
        capabilities: ['payment.initiate.staff'],
      }),
    })
    const response = await value.app.inject({ method: 'GET', url: '/api/payments/workbench' })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ error: { code: 'FINANCIAL_ACTION_FORBIDDEN' } })
    expect(value.cashierWorkbenchQuery.get).not.toHaveBeenCalled()
  })

  it('lets a refund requester open the same workbench needed to choose the authoritative payment', async () => {
    const value = fixture({
      resolveStaffContext: () => ({
        scope: { tenantId, storeId },
        actor: { type: 'employee', employeeId },
        employeeId,
        businessDate: '2026-08-11',
        capabilities: ['refund.request'],
      }),
    })
    const response = await value.app.inject({ method: 'GET', url: '/api/payments/workbench' })

    expect(response.statusCode).toBe(200)
    expect(value.cashierWorkbenchQuery.get).toHaveBeenCalledWith(expect.objectContaining({
      employeeId, capabilities: ['refund.request'],
    }))
  })

  it('requires explicit review confirmation and both current financial permissions', async () => {
    const commands=fixtureCommands()
    const value=fixture({commands,resolveStaffContext:()=>({scope:{tenantId,storeId},actor:{type:'employee',employeeId},employeeId,
      businessDate:'2026-08-11',capabilities:['payment.history.collect','reconciliation.view']})})
    const request={method:'POST' as const,url:`/api/orders/${orderId}/carryover-review`,headers:{'idempotency-key':'review-one'},
      payload:{amountMinor:1000,basis:{orderId},reason:'现场核对原挂账',confirmed:true}}
    expect((await value.app.inject({...request,payload:{...request.payload,confirmed:false}})).statusCode).toBe(400)
    expect(commands.confirmCarryoverReview).not.toHaveBeenCalled()
    expect((await value.app.inject(request)).statusCode).toBe(201)
    expect(commands.confirmCarryoverReview).toHaveBeenCalledWith(expect.objectContaining({orderId,amountMinor:1000,actor:{type:'employee',employeeId}}))
    const denied=fixture()
    expect((await denied.app.inject(request)).statusCode).toBe(403)
    expect(denied.commands.confirmCarryoverReview).not.toHaveBeenCalled()
  })

  it('records a note against the original order with the current employee and financial scope',async()=>{
    const commands=fixtureCommands()
    const value=fixture({commands,resolveStaffContext:()=>({scope:{tenantId,storeId},actor:{type:'employee',employeeId},employeeId,
      businessDate:'2026-08-11',capabilities:['reconciliation.view','reconciliation.manage']})})
    const request={method:'POST' as const,url:`/api/orders/${orderId}/carryover-followup`,headers:{'idempotency-key':'followup-one'},
      payload:{note:'原款未到账，下班交接继续核对'}}
    expect((await value.app.inject({...request,payload:{note:'未收'}})).statusCode).toBe(400)
    expect(commands.recordCarryoverFollowup).not.toHaveBeenCalled()
    expect((await value.app.inject(request)).statusCode).toBe(201)
    expect(commands.recordCarryoverFollowup).toHaveBeenCalledWith(expect.objectContaining({orderId,note:request.payload.note,actor:{type:'employee',employeeId}}))
    expect(commands.recordManual).not.toHaveBeenCalled()
    expect(commands.confirmCarryoverReview).not.toHaveBeenCalled()
    const denied=fixture()
    expect((await denied.app.inject(request)).statusCode).toBe(403)
  })

  it('maps malformed requests and idempotency conflicts to stable errors', async () => {
    const value = fixture()
    const malformed = await value.app.inject({
      method: 'POST',
      url: '/api/payments',
      payload: { orderId: 'not-an-id', provider: 'postar', method: 'native_qr' },
    })
    expect(malformed.statusCode).toBe(400)
    expect(malformed.json()).toMatchObject({ error: { code: 'PAYMENT_REQUEST_INVALID' } })

    const conflict = fixture({
      commands: {
        ...fixtureCommands(),
        requestRefund: vi.fn(async () => {
          throw new IdempotencyConflictError('refund.request', 'refund-request-conflict')
        }),
      },
    })
    const duplicate = await conflict.app.inject({
      method: 'POST',
      url: `/api/payments/${paymentId}/refunds`,
      headers: { 'idempotency-key': 'refund-request-conflict' },
      payload: {
        reason: '重复请求',
        allocations: [{ orderItemId, amountMinor: 100 }],
      },
    })
    expect(duplicate.statusCode).toBe(409)
    expect(duplicate.json()).toMatchObject({ error: { code: 'IDEMPOTENCY_CONFLICT' } })
  })

  it('strips client-supplied trusted evidence before initiating payment', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/payments',
      headers: { 'idempotency-key': 'payment-init-hints-0001' },
      payload: {
        orderId,
        provider: 'postar',
        method: 'jsapi',
        providerSnapshot: {
          channel: 'QR',
          signatureVerified: true,
          providerStatus: 'SUCCESS',
          eventId: 'forged-event',
        },
      },
    })

    expect(response.statusCode).toBe(201)
    expect(value.commands.initiate).toHaveBeenCalledWith(expect.objectContaining({
      providerSnapshot: { channel: 'QR' },
    }))
    expect(JSON.stringify(value.commands.initiate.mock.calls[0]?.[0])).not.toContain('forged-event')
  })

  it('fails closed for unsupported callback providers before executing commands', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/payments/providers/simulation/callback',
      payload: { sign: 'forged' },
    })

    expect(response.statusCode).toBe(401)
    expect(value.providerVerifier.verifyPaymentCallback).not.toHaveBeenCalled()
    expect(value.commands.recordSucceededCallback).not.toHaveBeenCalled()
  })

  it('uses only the verified merchant binding to select callback store context', async () => {
    const foreignStoreId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const resolveProviderBusinessDate = vi.fn(() => '2026-08-11')
    const value = fixture({
      providerVerifier: {
        verifyPaymentCallback: vi.fn(async () => ({
          merchant: { ...trustedMerchant, scope: { tenantId, storeId: foreignStoreId } },
          eventId: 'verified-event',
          businessIdentity: 'verified-business-identity',
          paymentPublicId: payment.publicId,
          providerTransactionId: 'POSTAR-TX-0001',
          amountMinor: 8_800,
          currency: 'CNY',
          occurredAt: '2026-08-11T12:05:00.000Z',
        })),
        verifyRefundCallback: vi.fn(),
      },
      resolveProviderBusinessDate,
    })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/payments/providers/postar/callback',
      payload: { tenantId, storeId, CUST_ID: 'attacker-supplied' },
    })

    expect(response.statusCode).toBe(200)
    expect(resolveProviderBusinessDate).toHaveBeenCalledWith(expect.objectContaining({
      scope: { tenantId, storeId: foreignStoreId },
    }))
    expect(value.commands.recordSucceededCallback).toHaveBeenCalledWith(expect.objectContaining({
      scope: { tenantId, storeId: foreignStoreId },
    }))
  })
})

function fixtureCommands(): PaymentApiOptions['commands'] {
  return {
    confirmCarryoverReview: vi.fn(async () => ({value:{orderId,amountMinor:1000},replayed:false})),
    recordCarryoverFollowup: vi.fn(async () => ({value:{orderId,status:'awaiting_collection'},replayed:false})),
    initiate: vi.fn(async () => ({ value: payment, replayed: false })),
    recordManual: vi.fn(async () => ({ value: payment, replayed: false })),
    recordManualActivity: vi.fn(async () => ({ value: payment, replayed: false })),
    recordSucceededCallback: vi.fn(async () => ({ value: payment, replayed: false })),
    recordProviderQueryResult: vi.fn(async () => ({ value: payment, replayed: false })),
    requestRefund: vi.fn(async () => ({ value: refund, replayed: false })),
    approveRefund: vi.fn(async () => ({ value: refund, replayed: false })),
    rejectRefund: vi.fn(async () => ({ value: refund, replayed: false })),
    beginRefundExecution: vi.fn(async () => ({ value: refund, replayed: false })),
    recordProviderRefundResult: vi.fn(async () => ({ value: refund, replayed: false })),
    recordManualRefundResult: vi.fn(async () => ({ value: refund, replayed: false })),
    authorizeActivityRecollection: vi.fn(async () => ({
      value: {
        id: 'aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaa1', publicId: 'activity-recollect-0001',
        activityRegistrationId: 'bbbbbbb1-bbbb-4bbb-8bbb-bbbbbbbbbbb1', sourceRefundId: refundId,
        amountMinor: 1000, currency: 'CNY', reason: '顾客确认改用现金付款',
        authorizedByEmployeeId: employeeId, expiresAt: '2026-08-11T13:00:00.000Z', createdAt: '2026-08-11T12:30:00.000Z',
      }, replayed: false,
    })),
    releaseUnresolvedForRetry: vi.fn(async () => ({ value: payment, replayed: false })),
    authorizeProviderCloseForReplacement: vi.fn(async () => ({ value: payment, replayed: false })),
  }
}
