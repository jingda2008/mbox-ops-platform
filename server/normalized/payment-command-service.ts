import {settleTableCreditOrders} from './table-credit-settlement.js'
import {confirmCarryoverTabReview,pendingTabReviewSql,prepareDirectCarryoverCollection,type DirectCarryoverCollection} from './carryover-tab-review.js'
import {canRecordCarryoverFollowup} from '../../src/shared/cashier-workbench-contracts.js'
import {StaffAccessDeniedError,StaffAccessRepository} from './staff-access-repository.js'
import {readCarryoverDebt} from './carryover-debt.js'
import {CheckoutPointsRepository} from './checkout-points-repository.js'
import {lockClosedDebtRecovery,lockClosedDebtPaymentTargets,assertClosedDebtWritable} from './closed-debt-recovery.js'
import { hashRequestFingerprint, IdempotencyConflictError, NativeCommandNotCommittedError } from './command-executor.js'
import {assertStandaloneRefundDecision} from './refund-case-decision.js'
import {ItemAfterSalesProgressRepository} from './item-after-sales-progress-repository.js'
import { RefundFulfillmentRepository } from './refund-fulfillment-repository.js'
import type {RefundPurpose} from '../../src/shared/refund-purpose.js'
import type {
  AuditActor,
  CommandExecution,
  CommandOutcome,
  JsonCodec,
  JsonObject,
  NormalizedCommandExecutor,
  OutboxMessage,
} from './command-executor.js'
import type { ChannelPaymentStatus } from '../../src/shared/payment-contracts.js'
import {
  PaymentRepository,
  type Payment,
  type AuthoritativeSettlementChannel,
  type PaymentMethod,
  type PaymentProvider,
} from './payment-repository.js'
import {
  assertCarryoverCollectionScope,
  paymentBusinessEventKey,
  sanitizeClientPaymentHints,
  sanitizeClientRefundEvidence,
  sanitizeProviderSnapshot,
  type PaymentCapabilityAuthorizationPort,
} from './payment-security-policy.js'
import { ReconciliationRepository } from './reconciliation-repository.js'
import {
  RefundRepository,
  type Refund,
  type RefundAllocation,
} from './refund-repository.js'
import type { ScopedTransaction, StoreScope } from './transaction-runner.js'
import {
  PaymentFulfillmentRepository,
  type PaymentFulfillmentActivation,
  type PaymentFulfillmentRelease,
} from './payment-fulfillment-repository.js'
import { RecommendationFinancialAttributionRepository } from './recommendation-financial-attribution-repository.js'
import { LoyaltyAccrualRepository } from './loyalty-accrual-repository.js'
import { ExperiencePlanActivationRepository } from './experience-plan-activation-repository.js'
import {
  RejectingProviderObservationAuthority,
  type ProviderObservationAuthorityPort,
} from './provider-verification-observation.js'
import {
  RecollectionAuthorizationRepository,
  RecollectionAuthorizationConflictError,
  type OrderRecollectionAuthorization,
} from './recollection-authorization-repository.js'
import {
  ActivityRecollectionAuthorizationRepository,
  type ActivityRecollectionAuthorization,
} from './activity-recollection-authorization-repository.js'

interface CommandMetadata {
  scope: Readonly<StoreScope>
  actor: AuditActor
  businessDate: string
  idempotencyKey: string
  requestFingerprint: string
}

export interface InitiatePaymentCommand extends CommandMetadata {
  carryoverCollection?: DirectCarryoverCollection
  expectedOutstandingMinor?:number
  ticketDiningConfirmationId?:string
  orderIds?:readonly string[]
  amountMinor?:number
  orderId: string
  publicId: string
  provider: Extract<PaymentProvider, 'wechat' | 'postar' | 'simulation'>
  method: Extract<PaymentMethod, 'jsapi' | 'native_qr' | 'auth_code'>
  providerSnapshot?: JsonObject
  principal:
    | { type: 'employee'; employeeId: string }
    | { type: 'guest'; tableSessionId: string; customerId: string; guestSessionId: string }
}

// Thrown only inside the rolled-back mutation, before a payment is inserted.
export class HistoricalCollectionChangedError extends Error {}

export interface RecordManualPaymentCommand extends CommandMetadata {
  carryoverCollection?: DirectCarryoverCollection
  expectedOutstandingMinor?:number
  ticketDiningConfirmationId?:string
  closedDebtGuard?: Readonly<{ amountMinor: number; authorizationId: string }>
  orderIds?:readonly string[]
  amountMinor?:number
  orderId: string
  publicId: string
  provider: Extract<PaymentProvider, 'cash' | 'physical_pos' | 'external_manual'>
  method: Extract<PaymentMethod, 'cash' | 'card' | 'manual'>
  evidence: JsonObject
}

export interface RecordManualActivityPaymentCommand extends CommandMetadata {
  expectedAmountMinor?: number
  registrationPublicId: string
  publicId: string
  provider: Extract<PaymentProvider, 'cash' | 'physical_pos' | 'external_manual'>
  method: Extract<PaymentMethod, 'cash' | 'card' | 'manual'>
  evidence: JsonObject
}

export interface PaymentCallbackCommand extends CommandMetadata {
  verifiedObservationId: string
  paymentPublicId: string
  provider: Extract<PaymentProvider, 'wechat' | 'postar'>
  providerTransactionId: string
  reportedAmountMinor: number
  reportedCurrency: string
  settlementChannel?: AuthoritativeSettlementChannel
  providerSnapshot?: JsonObject
  occurredAt: string
}

export interface PaymentProviderQueryResultCommand extends PaymentCallbackCommand {
  status: ChannelPaymentStatus
}

export interface RequestRefundCommand extends CommandMetadata {
  purpose?: RefundPurpose
  paymentId: string
  publicId: string
  reason: string
  allocations: readonly RefundAllocation[]
  requestEvidence?: JsonObject
}

export interface RequestActivityRefundCommand extends CommandMetadata {
  amountMinor?: number
  disposition?: 'retain_fulfillment' | 'stop_unstarted'
  customerConfirmed?: boolean
  paymentId: string
  publicId: string
  reason: string
  requestEvidence?: JsonObject
}

export interface ApproveRefundCommand extends CommandMetadata {
  refundId: string
  decisionReason: string
}

export interface RejectRefundCommand extends CommandMetadata {
  refundId: string
  decisionReason: string
}

export interface BeginRefundExecutionCommand extends CommandMetadata {
  refundId: string
}

export interface RecordProviderRefundResultCommand extends CommandMetadata {
  verifiedObservationId: string
  refundPublicId: string
  provider: Extract<PaymentProvider, 'wechat' | 'postar'>
  providerRefundId: string
  originalProviderTransactionId: string
  reportedAmountMinor: number
  reportedCurrency: string
  succeeded: boolean
  providerSnapshot?: JsonObject
  occurredAt: string
}

export interface RecordManualRefundResultCommand extends CommandMetadata {
  refundId: string
  succeeded: boolean
  receiptReference: string
  providerSnapshot?: JsonObject
}

export interface AuthorizeRecollectionCommand extends CommandMetadata {
  orderId: string
  reason: string
}

export interface AuthorizeActivityRecollectionCommand extends CommandMetadata {
  registrationPublicId: string
  reason: string
}

export interface ReleaseUnresolvedPaymentForRetryCommand extends CommandMetadata {
  paymentId: string
  reason: string
}

/**
 * Authorizes the staff-side, provider-backed close operation.  The command is
 * intentionally only an audited permission and table-scope decision: a
 * remote provider query/close must happen outside the database transaction,
 * and only its verified result may change the payment status.
 */
export interface AuthorizeProviderCloseForReplacementCommand extends CommandMetadata {
  expectedAmountMinor?: number
  paymentId: string
  reason: string
}

export class PaymentCommandService {
  constructor(
    private readonly commands: Pick<NormalizedCommandExecutor, 'execute'>,
    private readonly authorization: PaymentCapabilityAuthorizationPort,
    private readonly providerObservations: ProviderObservationAuthorityPort = new RejectingProviderObservationAuthority(),
    private readonly options: Readonly<{ printTicketSources?: boolean }> = {},
  ) {}

  initiate(input: Readonly<InitiatePaymentCommand>): Promise<CommandExecution<Payment>> {
    return this.commands.execute(command(input, 'payment.initiate', paymentCodec), (transaction) => (
      this.initiateInTransaction(transaction, input)
    ),async transaction=>{
      if(input.expectedOutstandingMinor===undefined)return
      const employeeId=requireEmployee(input.actor,'Historical payment initiation')
      if(input.principal.type!=='employee'||input.principal.employeeId!==employeeId)throw new TypeError('Historical collector must match actor')
      await this.authorization.assertEmployeeCapability({transaction,employeeId,capability:'payment.initiate.staff'})
      await assertCarryoverCollectionScope(transaction,employeeId,input.orderId)
    })
  }

  async initiateInTransaction(
    transaction: ScopedTransaction,
    input: Readonly<InitiatePaymentCommand>,
  ): Promise<CommandOutcome<Payment>> {
      const orderIds=input.orderIds??[input.orderId]
      const providerHints = sanitizeClientPaymentHints(input.providerSnapshot)
      if (input.principal.type === 'employee') {
        const employeeId = requireEmployee(input.actor, 'Staff payment initiation')
        if (employeeId !== input.principal.employeeId) {
          throw new TypeError('Payment initiation principal must match the employee actor')
        }
        await this.authorization.assertEmployeeCapability({
          transaction,
          employeeId,
          capability: 'payment.initiate.staff',
        })
        for(const orderId of orderIds)await this.authorization.assertEmployeeOrderAccess({
          transaction,
          employeeId,
          orderId,
          allowClosedDebtRecovery:input.orderIds===undefined,
        })
      } else if (input.actor.type !== 'guest') {
        throw new TypeError('Guest payment initiation requires a guest actor')
      }
      if(input.carryoverCollection){
        if(input.principal.type!=='employee'||input.orderIds!==undefined)throw new TypeError('Direct carryover collection requires one staff order')
        await prepareDirectCarryoverCollection(transaction,{orderId:input.orderId,employeeId:input.principal.employeeId,provider:input.provider,collection:input.carryoverCollection})
      }
      const recovery=input.principal.type==='employee'&&input.orderIds===undefined?await lockClosedDebtRecovery(transaction,input.orderId):null
      if(recovery){
        if(!recovery.carryover)throw new HistoricalCollectionChangedError('原退款重收历史单仍须使用受控线下补收')
        assertClosedDebtWritable(recovery)
        assertExpectedCarryoverBalance(input,recovery)
      }
      if(!recovery)for(const orderId of orderIds)await new PaymentFulfillmentRepository(transaction).ensureReservationBeforePayment(orderId)
      const payments = new PaymentRepository(transaction)
      const payment = await (input.orderIds?payments.createForOrders.bind(payments):payments.createForOrder.bind(payments))({
        orderIds,amountMinor:input.amountMinor,ticketDiningConfirmationId:input.ticketDiningConfirmationId,
        orderId: input.orderId,
        publicId: input.publicId,
        provider: input.provider,
        method: input.method,
        evidence: recovery&&input.actor.type==='employee'?{...providerHints,collectedByEmployeeId:input.actor.employeeId}:providerHints,
        initialStatus: 'pending',
        principal: input.principal,
      })
      if (payments.didReuseOnlineAttempt) return noOpOutcome(payment)
      for(const orderId of orderIds)await payments.syncOrderPaymentStatus(orderId)
      return paymentOutcome(transaction, input, payment, 'payment.initiated', 1, undefined, undefined, this.options.printTicketSources === true)
  }

  releaseUnresolvedForRetry(
    input: Readonly<ReleaseUnresolvedPaymentForRetryCommand>,
  ): Promise<CommandExecution<Payment>> {
    const employeeId = requireEmployee(input.actor, 'Unresolved payment retry release')
    return this.commands.execute(command(input, 'payment.unresolved-retry-release', paymentCodec), async (transaction) => {
      await this.authorization.assertEmployeeCapability({
        transaction,
        employeeId,
        capability: 'payment.initiate.staff',
      })
      const payments = new PaymentRepository(transaction)
      const orderId = await payments.findOrderIdForRetry(input.paymentId)
      await this.authorization.assertEmployeeOrderAccess({ transaction, employeeId, orderId, allowClosedDebtRecovery:true })
      const payment = await payments.releaseUnresolvedForRetry({
        paymentId: input.paymentId,
        employeeId,
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
      })
      return {
        result: payment,
        auditEvents: [{
          actor: input.actor,
          action: 'payment.unresolved_retry_released',
          objectType: 'payment',
          objectId: payment.id,
          businessDate: input.businessDate,
          afterData: paymentToJson(payment),
          reason: payment.retryReleaseReason ?? input.reason,
        }],
        outboxMessages: [{
          // A client idempotency key may be 128 characters.  It is already
          // enforced by the command executor, and this transition can happen
          // at most once for one payment, so it must not be appended to the
          // bounded outbox business key.
          businessEventKey: `payment:unresolved-retry-release:${payment.id}`,
          aggregateType: 'payment',
          aggregateId: payment.id,
          aggregateVersion: 2,
          eventType: 'payment.unresolved_retry_released.v1',
          payload: paymentToJson(payment),
        }],
      }
    })
  }

  authorizeProviderCloseForReplacement(
    input: Readonly<AuthorizeProviderCloseForReplacementCommand>,
  ): Promise<CommandExecution<Payment>> {
    const employeeId = requireEmployee(input.actor, 'Provider close before replacement collection')
    return this.commands.execute(command(input, 'payment.provider-close-authorize', paymentCodec), async (transaction) => {
      await this.authorization.assertEmployeeCapability({
        transaction,
        employeeId,
        capability: 'payment.initiate.staff',
      })
      await this.authorization.assertEmployeeCapability({
        transaction,
        employeeId,
        capability: 'reconciliation.view',
      })
      const payments = new PaymentRepository(transaction)
      const payment = await payments.prepareOrderPaymentForProviderClose(input.paymentId)
      if(input.expectedAmountMinor!==undefined && payment.amountMinor!==input.expectedAmountMinor) throw new TypeError('原付款整笔金额已变化，请重新核对')
      if(payment.payableKind==='activity_registration') {
        await this.authorization.assertEmployeeCapability({transaction,employeeId,capability:'community.activity.cashier'})
      } else if(payment.payableKind==='table_prepayment'){
        await this.authorization.assertEmployeeCapability({transaction,employeeId,capability:'payment.collect.all_tables'})
      } else {
        const targets=payment.orderId ? [{id:payment.orderId}] : (await transaction.query<{id:string}>(`
          SELECT order_id AS id FROM mbox.order_payment_allocations WHERE tenant_id=$1 AND store_id=$2 AND batch_id=$3 ORDER BY order_id`,
          [input.scope.tenantId,input.scope.storeId,payment.orderBatchId])).rows
        if(!targets.length) throw new TypeError('原合并付款缺少订单关联')
        for(const target of targets) await this.authorization.assertEmployeeOrderAccess({transaction,employeeId,orderId:target.id,allowClosedDebtRecovery:payment.payableKind==='order'})
      }
      return {
        result: payment,
        auditEvents: [{
          actor: input.actor,
          action: 'payment.provider_close_authorized',
          objectType: 'payment',
          objectId: payment.id,
          businessDate: input.businessDate,
          afterData: paymentToJson(payment),
          reason: input.reason,
        }],
        outboxMessages: [],
      }
    })
  }

  closeUnpresentedClosedDebtPayment(input:Readonly<AuthorizeProviderCloseForReplacementCommand>):Promise<CommandExecution<Payment>>{
    const employeeId=requireEmployee(input.actor,'Close unpresented historical payment')
    return this.commands.execute(command(input,'payment.closed-debt-local-close',paymentCodec),async transaction=>{
      const targets=await lockClosedDebtPaymentTargets(transaction,input.paymentId)
      if(targets.orders.some(order=>!order.eligible||order.outstandingAmountMinor<0)||!targets.orders.some(order=>order.outstandingAmountMinor>0))throw new RecollectionAuthorizationConflictError('原付款全部订单没有共同满足条件的历史欠款')
      const payments=new PaymentRepository(transaction)
      const payment=await payments.closeUnpresentedClosedDebtPayment(input.paymentId)
      for(const order of targets.orders)await payments.syncOrderPaymentStatus(order.orderId)
      return {result:payment,auditEvents:[{actor:input.actor,action:'payment.closed_debt_local_attempt_closed',objectType:'payment',objectId:payment.id,
        businessDate:input.businessDate,reason:input.reason,afterData:{...(payment.payableKind==='order'?{orderId:targets.orders[0]!.orderId,originalBusinessDate:targets.orders[0]!.originalBusinessDate}:{}),
          tableSessionId:targets.tableSessionId,closedAt:targets.orders[0]!.closedAt,payableKind:payment.payableKind,
          orders:targets.orders.map(order=>({orderId:order.orderId,publicId:order.publicId,originalBusinessDate:order.originalBusinessDate,allocationAmountMinor:order.allocationAmountMinor,outstandingAmountMinor:order.outstandingAmountMinor})),
          localOnly:true,providerContacted:false,amountMinor:payment.amountMinor,currency:payment.currency}}],outboxMessages:[]}
    },async transaction=>{
      for(const capability of ['payment.initiate.staff','reconciliation.view','payment.collect.all_tables','payment.recollect.authorize'] as const)await this.authorization.assertEmployeeCapability({transaction,employeeId,capability})
      // Current scoped permissions are checked even for exact receipt recovery;
      // current outstanding/provider state are mutation-only requirements.
      await lockClosedDebtPaymentTargets(transaction,input.paymentId)
    })
  }

  recordManual(input: Readonly<RecordManualPaymentCommand>): Promise<CommandExecution<Payment>> {
    const employeeId = requireEmployee(input.actor, 'Manual payment recording')
    const evidence = sanitizeProviderSnapshot(input.evidence)
    if (evidence.collectedByEmployeeId !== employeeId) {
      throw new TypeError('Manual payment evidence collector must match the acting employee')
    }
    return this.commands.execute(command(input, 'payment.manual-record', paymentCodec), async (transaction) => {
      const orderIds=input.orderIds??[input.orderId]
      for(const orderId of orderIds)await this.authorization.assertEmployeeOrderAccess({transaction,employeeId,orderId,allowClosedDebtRecovery:input.orderIds===undefined})
      if(input.carryoverCollection){
        if(input.orderIds!==undefined)throw new TypeError('Direct carryover collection requires one order')
        await prepareDirectCarryoverCollection(transaction,{orderId:input.orderId,employeeId,provider:input.provider,collection:input.carryoverCollection})
      }
      const recovery=input.orderIds===undefined?await lockClosedDebtRecovery(transaction,input.orderId):null
      if(recovery){
        assertClosedDebtWritable(recovery)
        if(recovery.ticketDiningId){
          await this.authorization.assertEmployeeCapability({transaction,employeeId,capability:'payment.collect.all_tables'})
          await this.authorization.assertEmployeeCapability({transaction,employeeId,capability:'payment.recollect.authorize'})
          if(!input.closedDebtGuard)throw new HistoricalCollectionChangedError('请刷新原票补款，核对会员确认的金额后在原订单收款')
        }
        if(recovery.carryover)assertExpectedCarryoverBalance(input,recovery)
      }
      // Mutation-only: a successful original receipt remains replayable after settlement.
      if(input.closedDebtGuard){
        if(input.orderIds!==undefined || input.amountMinor!==undefined || !recovery
          || !Number.isSafeInteger(input.closedDebtGuard.amountMinor) || input.closedDebtGuard.amountMinor<=0
          || recovery.outstandingAmountMinor!==input.closedDebtGuard.amountMinor
          || !recovery.authorizationId || recovery.authorizationId!==input.closedDebtGuard.authorizationId){
          throw new HistoricalCollectionChangedError('历史欠款金额或重新收款授权已变化，请刷新原单；尚未登记本次收款')
        }
      }
      const fulfillment = new PaymentFulfillmentRepository(transaction)
      if(!recovery)for(const orderId of orderIds)await fulfillment.ensureReservationBeforePayment(orderId)
      const payments = new PaymentRepository(transaction)
      const reference = requiredEvidenceString(evidence, 'receiptReference')
      const payment = await (input.orderIds?payments.createForOrders.bind(payments):payments.createForOrder.bind(payments))({
        orderIds,amountMinor:input.amountMinor,ticketDiningConfirmationId:input.ticketDiningConfirmationId,
        orderId: input.orderId,
        publicId: input.publicId,
        provider: input.provider,
        method: input.method,
        providerTransactionId: reference,
        evidence,
        expectedOutstandingMinor: input.expectedOutstandingMinor,
        initialStatus: 'succeeded',
        principal: { type: 'employee', employeeId },
      })
      // This records funds already collected under the original invoice. New-sale
      // qualification belongs before a provider action, never before recording cash truth.
      const occurredAt=payment.succeededAt
      if (occurredAt===null) throw new Error('Manual payment did not return an authoritative settlement time')
      await new ReconciliationRepository(transaction).append({
        paymentId: payment.id,
        entryType: 'payment',
        provider: payment.provider,
        providerReference: reference,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        businessDate: input.businessDate,
        occurredAt,
        evidenceSnapshot: evidence,
      })
      if(payment.payableKind==='order_batch')return this.batchPaymentOutcome(transaction,input,payment,'payment.manual_recorded',1,undefined,occurredAt)
      if (payment.orderId === null) throw new Error('Manual payment lost its order target')
      await payments.syncOrderPaymentStatus(payment.orderId)
      if (!recovery?.carryover && await payments.hasSettledConsumption(payment.orderId)) {
        await new RecommendationFinancialAttributionRepository(transaction).recordPaidForOrder({
          paymentId: payment.id,
          orderId: payment.orderId,
          actorRef: `payment:${payment.id}`,
        })
        await new LoyaltyAccrualRepository(transaction).recordPaidOrder({
          paymentId: payment.id,
          orderId: payment.orderId,
          occurredAt,
        })
      }
      const activation = recovery?undefined:await fulfillment.activatePaidOrder(payment.orderId, {
        createdByEmployeeId: employeeId,
        metadata: { paymentId: payment.id, paymentProvider: payment.provider },
        paymentId: payment.id,
      })
      const outcome = await paymentOutcome(
        transaction,
        input,
        payment,
        'payment.manual_recorded',
        1,
        undefined,
        activation,
        this.options.printTicketSources === true,
      )
      if(recovery)return {...outcome,auditEvents:[...outcome.auditEvents,{actor:input.actor,action:'payment.closed_debt_recovered',objectType:'payment',objectId:payment.id,businessDate:input.businessDate,
        afterData:{orderId:recovery.orderId,tableSessionId:recovery.tableSessionId,originalBusinessDate:recovery.originalBusinessDate,closedAt:recovery.closedAt,
          authorizationId:recovery.authorizationId,amountMinor:payment.amountMinor,currency:payment.currency,collectionBusinessDate:input.businessDate}}]}
      return outcome
    },async transaction=>{
      await this.authorization.assertEmployeeCapability({
        transaction,
        employeeId,
        capability: input.provider === 'cash'
          ? 'payment.manual.cash.record'
          : input.provider === 'physical_pos'
            ? 'payment.manual.pos.record'
            : 'payment.manual.external.record',
      })
      const orderIds=input.orderIds??[input.orderId]
      for(const orderId of orderIds){
        // A current collector may recover their exact prior receipt even after
        // ordinary table closure. This grants no new write: the handler below
        // independently requires the closed-debt qualifications.
        const ownReceipt=await transaction.query<{historical:boolean}>(`SELECT EXISTS(SELECT 1 FROM mbox.audit_events audit
            WHERE audit.tenant_id=payment.tenant_id AND audit.store_id=payment.store_id AND audit.object_id=payment.id::text
              AND audit.action='payment.closed_debt_recovered') AS historical FROM mbox.order_payment_facts payment
          JOIN mbox.payments original ON (original.tenant_id,original.store_id,original.id)=(payment.tenant_id,payment.store_id,payment.id)
          WHERE payment.tenant_id=$1 AND payment.store_id=$2 AND payment.order_id=$3 AND payment.public_id=$4
            AND original.provider_snapshot->>'collectedByEmployeeId'=$5`,[input.scope.tenantId,input.scope.storeId,orderId,input.publicId,employeeId])
        if(ownReceipt.rowCount){
          if(await readCarryoverDebt(transaction,orderId))await assertCarryoverCollectionScope(transaction,employeeId,orderId)
          else if(ownReceipt.rows[0]?.historical)for(const capability of ['payment.collect.all_tables','payment.recollect.authorize'] as const)await this.authorization.assertEmployeeCapability({transaction,employeeId,capability})
          continue
        }
        await this.authorization.assertEmployeeOrderAccess({
        transaction,
        employeeId,
        orderId,
        allowClosedDebtRecovery: input.orderIds === undefined,
      })
      }
    })
  }

  recordManualActivity(input: Readonly<RecordManualActivityPaymentCommand>): Promise<CommandExecution<Payment>> {
    const employeeId = requireEmployee(input.actor, 'Manual activity payment recording')
    const evidence = sanitizeProviderSnapshot(input.evidence)
    if (evidence.collectedByEmployeeId !== employeeId) {
      throw new TypeError('Manual activity payment evidence collector must match the acting employee')
    }
    return this.commands.execute({ ...command(input, 'payment.activity.manual-record', paymentCodec), retainReceipt: true }, async (transaction) => {
      const result = await new PaymentRepository(transaction).recordManualForActivityRegistration({
        expectedAmountMinor: input.expectedAmountMinor,
        registrationPublicId: input.registrationPublicId,
        publicId: input.publicId,
        provider: input.provider,
        method: input.method,
        evidence,
        collectedByEmployeeId: employeeId,
      })
      const occurredAt = result.payment.succeededAt
      if (occurredAt === null) throw new Error('Manual activity payment did not return an authoritative settlement time')
      const reference = evidence.receiptReference
      if (typeof reference !== 'string' || reference.trim().length === 0) {
        throw new TypeError('Manual activity payment receipt reference is required')
      }
      await new ReconciliationRepository(transaction).append({
        paymentId: result.payment.id,
        entryType: 'payment',
        provider: result.payment.provider,
        providerReference: reference.trim(),
        amountMinor: result.payment.amountMinor,
        currency: result.payment.currency,
        businessDate: input.businessDate,
        occurredAt,
        evidenceSnapshot: evidence,
      })
      const outcome = await paymentOutcome(
        transaction,
        input,
        result.payment,
        'payment.activity_manual_recorded',
        1,
        undefined,
        undefined,
        this.options.printTicketSources === true,
      )
      if (result.supersededOnlinePayments.length === 0) return outcome
      return {
        ...outcome,
        auditEvents: [
          ...result.supersededOnlinePayments.map((superseded) => ({
            actor: input.actor,
            action: 'payment.activity_unpresented_closed_for_manual',
            objectType: 'payment',
            objectId: superseded.id,
            businessDate: input.businessDate,
            afterData: {
              publicId: superseded.publicId,
              provider: superseded.provider,
              status: 'closed',
              registrationPublicId: input.registrationPublicId,
              replacementPaymentId: result.payment.id,
            },
            reason: '尚未向支付渠道发起，改为活动现场收款',
          })),
          ...outcome.auditEvents,
        ],
        outboxMessages: [
          ...result.supersededOnlinePayments.map((superseded) => ({
            aggregateType: 'payment',
            aggregateId: superseded.id,
            aggregateVersion: 2,
            eventType: 'payment.activity_unpresented_closed_for_manual.v1',
            payload: {
              id: superseded.id,
              publicId: superseded.publicId,
              provider: superseded.provider,
              status: 'closed',
              registrationPublicId: input.registrationPublicId,
              replacementPaymentId: result.payment.id,
            },
          })),
          ...outcome.outboxMessages,
        ],
      }
    }, async transaction => {
      await this.authorization.assertEmployeeCapability({ transaction, employeeId,
        capability: input.provider === 'cash' ? 'payment.manual.cash.record'
          : input.provider === 'physical_pos' ? 'payment.manual.pos.record' : 'payment.manual.external.record' })
      await this.authorization.assertEmployeeCapability({ transaction, employeeId, capability: 'community.activity.cashier' })
      await retainCompletedFinancialReceipt(transaction, input, 'payment.activity.manual-record')
    }).catch(rethrowFinancialCommandError)
  }

  confirmCarryoverReview(input: Readonly<CommandMetadata & {orderId:string;amountMinor:number;basis:JsonObject;reason:string}>): Promise<CommandExecution<JsonObject>> {
    const employeeId = requireEmployee(input.actor, 'Carryover tab review')
    const codec: JsonCodec<JsonObject> = {encode: value => value, decode: value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid review receipt')
      return value as JsonObject
    }}
    return this.commands.execute({...command(input, 'payment.carryover_review.confirm', codec), retainReceipt:true, rejectExpiredReceipt:true}, async transaction => {
      const result = await confirmCarryoverTabReview(transaction, {...input, employeeId})
      return {result, auditEvents:[{actor:input.actor,action:'payment.carryover_review_confirmed',objectType:'order',objectId:input.orderId,
        businessDate:input.businessDate,afterData:result,reason:input.reason}],outboxMessages:[]}
    }, async transaction => {
      for (const capability of ['payment.history.collect','reconciliation.view'] as const) {
        await this.authorization.assertEmployeeCapability({transaction,employeeId,capability})
      }
    }).catch(rethrowFinancialCommandError)
  }

  recordCarryoverFollowup(input: Readonly<CommandMetadata & {orderId:string;note:string}>): Promise<CommandExecution<JsonObject>> {
    const employeeId=requireEmployee(input.actor,'Carryover follow-up')
    const note=input.note.trim()
    if(note.length<4||note.length>500)throw new TypeError('跟进说明须填写4至500字')
    const authorize=async(transaction:ScopedTransaction)=>{
      const access=await new StaffAccessRepository(transaction).resolve(employeeId)
      if(!canRecordCarryoverFollowup(access.permissions))throw new StaffAccessDeniedError('当前账号没有跨日欠款跟进权限')
    }
    const codec:JsonCodec<JsonObject>={encode:value=>value,decode:value=>value as JsonObject}
    return this.commands.execute({...command(input,'payment.carryover_followup.record',codec),retainReceipt:true},async transaction=>{
      const recovery=await lockClosedDebtRecovery(transaction,input.orderId)
      if(!recovery||recovery.originalBusinessDate>=input.businessDate)throw new RecollectionAuthorizationConflictError('请从跨日已关桌原单登记跟进')
      const pendingReview=(await transaction.query<{pending:boolean}>(`
        SELECT (${pendingTabReviewSql('ordering')} OR mbox.carryover_tab_review_basis(ordering.tenant_id,ordering.store_id,ordering.id) IS NOT NULL) AS pending
        FROM mbox.orders ordering
        WHERE (ordering.tenant_id,ordering.store_id,ordering.id)=($1,$2,$3)
      `,[transaction.scope.tenantId,transaction.scope.storeId,input.orderId])).rows[0]?.pending
      if(recovery.outstandingAmountMinor<=0&&!pendingReview)throw new RecollectionAuthorizationConflictError('原单已没有跨日应收或待核对挂账，请刷新查看历史')
      const status=recovery.eligible&&recovery.outstandingAmountMinor>0&&recovery.pendingPaymentIds.length===0
        ? 'awaiting_collection':'finance_review'
      const result:JsonObject={orderId:input.orderId,status,outstandingMinor:recovery.outstandingAmountMinor}
      return {result,auditEvents:[{actor:input.actor,action:'payment.carryover_followup.recorded',objectType:'order',objectId:input.orderId,
        businessDate:input.businessDate,afterData:result,reason:note}],outboxMessages:[]}
    },authorize).catch(rethrowFinancialCommandError)
  }

  authorizeRecollection(
    input: Readonly<AuthorizeRecollectionCommand>,
  ): Promise<CommandExecution<OrderRecollectionAuthorization>> {
    const employeeId = requireEmployee(input.actor, 'Refund recollection authorization')
    return this.commands.execute(command(input, 'payment.recollection.authorize', recollectionCodec), async (transaction) => {
      const recovery=await lockClosedDebtRecovery(transaction,input.orderId)
      if(recovery)assertClosedDebtWritable(recovery)
      const authorization = await new RecollectionAuthorizationRepository(transaction).authorize({
        orderId: input.orderId,
        employeeId,
        reason: input.reason,
      })
      return {
        result: authorization,
        auditEvents: [{
          actor: input.actor,
          action: 'payment.recollection_authorized',
          objectType: 'order_recollection_authorization',
          objectId: authorization.id,
          businessDate: input.businessDate,
          afterData: recollectionToJson(authorization),
          reason: authorization.reason,
        }],
        outboxMessages: [{
          aggregateType: 'order_recollection_authorization',
          aggregateId: authorization.id,
          aggregateVersion: 1,
          eventType: 'payment.recollection_authorized.v1',
          payload: recollectionToJson(authorization),
        }],
      }
    },async transaction=>{
      await this.authorization.assertEmployeeCapability({
        transaction,
        employeeId,
        capability: 'payment.recollect.authorize',
      })
      if(await lockClosedDebtRecovery(transaction,input.orderId))await this.authorization.assertEmployeeOrderAccess({transaction,employeeId,orderId:input.orderId,allowClosedDebtRecovery:true})
    })
  }

  authorizeActivityRecollection(
    input: Readonly<AuthorizeActivityRecollectionCommand>,
  ): Promise<CommandExecution<ActivityRecollectionAuthorization>> {
    const employeeId = requireEmployee(input.actor, 'Activity refund recollection authorization')
    return this.commands.execute(command(input, 'payment.activity_recollection.authorize', activityRecollectionCodec), async (transaction) => {
      await this.authorization.assertEmployeeCapability({
        transaction,
        employeeId,
        capability: 'payment.recollect.authorize',
      })
      await this.authorization.assertEmployeeCapability({
        transaction,
        employeeId,
        capability: 'community.activity.cashier',
      })
      const authorization = await new ActivityRecollectionAuthorizationRepository(transaction).authorize({
        activityRegistrationPublicId: input.registrationPublicId,
        employeeId,
        reason: input.reason,
      })
      return {
        result: authorization,
        auditEvents: [{
          actor: input.actor,
          action: 'payment.activity_recollection_authorized',
          objectType: 'activity_registration_recollection_authorization',
          objectId: authorization.id,
          businessDate: input.businessDate,
          afterData: activityRecollectionToJson(authorization),
          reason: authorization.reason,
        }],
        outboxMessages: [{
          aggregateType: 'activity_registration_recollection_authorization',
          aggregateId: authorization.id,
          aggregateVersion: 1,
          eventType: 'payment.activity_recollection_authorized.v1',
          payload: activityRecollectionToJson(authorization),
        }],
      }
    })
  }

  recordSucceededCallback(input: Readonly<PaymentCallbackCommand>): Promise<CommandExecution<Payment>> {
    const providerSnapshot = sanitizeProviderSnapshot(input.providerSnapshot)
    const integrationRef = requireIntegrationRef(input.actor, 'Payment callback')
    return this.commands.execute({ ...command(input, 'payment.callback', paymentCodec), retryOnConflict: 2 }, async (transaction) => {
      await this.providerObservations.consume({
        transaction,
        observationId: input.verifiedObservationId,
        operation: 'payment.callback',
        idempotencyKey: input.idempotencyKey,
        integrationRef,
        provider: input.provider,
        subjectPublicId: input.paymentPublicId,
        providerTransactionId: input.providerTransactionId,
        reportedAmountMinor: input.reportedAmountMinor,
        reportedCurrency: input.reportedCurrency,
        observedStatus: 'payment_succeeded',
        settlementChannel: input.settlementChannel,
      })
      const payments = new PaymentRepository(transaction)
      const application = await payments.applySucceededCallback({
        paymentPublicId: input.paymentPublicId,
        provider: input.provider,
        providerTransactionId: input.providerTransactionId,
        reportedAmountMinor: input.reportedAmountMinor,
        reportedCurrency: input.reportedCurrency,
        settlementChannel: input.settlementChannel,
        providerSnapshot,
        succeededAt: input.occurredAt,
      })
      const payment = application.payment
      await payments.consumeProviderAction(payment.id)
      if (!application.applied) return noOpOutcome(payment)
      await new ReconciliationRepository(transaction).append({
        paymentId: payment.id,
        entryType: 'payment',
        provider: payment.provider,
        providerReference: input.providerTransactionId,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        businessDate: input.businessDate,
        occurredAt: input.occurredAt,
        evidenceSnapshot: providerSnapshot,
      })
      if(payment.payableKind==='order_batch')return this.batchPaymentOutcome(transaction,input,payment,'payment.succeeded',2,paymentBusinessEventKey('succeeded',payment.provider,input.providerTransactionId),input.occurredAt)
      if(payment.payableKind==='table_prepayment'){
        const messages=await settleTableCreditOrders(transaction,payment.id,input.occurredAt)
        const outcome=await paymentOutcome(transaction,input,payment,'payment.succeeded',2,paymentBusinessEventKey('succeeded',payment.provider,input.providerTransactionId))
        return {...outcome,outboxMessages:[...outcome.outboxMessages,...messages]}
      }
      let activation: PaymentFulfillmentActivation | undefined
      if (payment.orderId === null) {
        await payments.syncActivityRegistrationPaymentStatus(payment)
      } else {
        await payments.syncOrderPaymentStatus(payment.orderId)
        activation = await new PaymentFulfillmentRepository(transaction).activatePaidOrder(payment.orderId, {
          metadata: { paymentId: payment.id, paymentProvider: payment.provider },
          paymentId: payment.id,
        })
        // A late provider success after a guest abandons checkout is still a
        // real financial fact, but it must not create loyalty, recommendation
        // attribution or a fulfilment task for an operationally cancelled
        // order. Table-tab orders remain financially attributable even though
        // no immediate-payment fulfilment transition is required.
        if (activation.financialAttributionEligible && await payments.hasSettledConsumption(payment.orderId)) {
          await new RecommendationFinancialAttributionRepository(transaction).recordPaidForOrder({
            paymentId: payment.id,
            orderId: payment.orderId,
            actorRef: `payment:${payment.id}`,
          })
          await new LoyaltyAccrualRepository(transaction).recordPaidOrder({
            paymentId: payment.id,
            orderId: payment.orderId,
            occurredAt: input.occurredAt,
          })
        }
      }
      return await paymentOutcome(
        transaction,
        input,
        payment,
        'payment.succeeded',
        2,
        paymentBusinessEventKey(
          'succeeded',
          payment.provider,
          input.providerTransactionId,
        ),
        activation,
        this.options.printTicketSources === true,
      )
    })
  }

  recordProviderQueryResult(
    input: Readonly<PaymentProviderQueryResultCommand>,
  ): Promise<CommandExecution<Payment>> {
    const providerSnapshot = sanitizeProviderSnapshot(input.providerSnapshot)
    const integrationRef = requireIntegrationRef(input.actor, 'Payment provider query')
    return this.commands.execute({ ...command(input, 'payment.provider-query', paymentCodec), retryOnConflict: 2 }, async (transaction) => {
      await this.providerObservations.consume({
        transaction,
        observationId: input.verifiedObservationId,
        operation: 'payment.provider-query',
        idempotencyKey: input.idempotencyKey,
        integrationRef,
        provider: input.provider,
        subjectPublicId: input.paymentPublicId,
        providerTransactionId: input.providerTransactionId,
        reportedAmountMinor: input.reportedAmountMinor,
        reportedCurrency: input.reportedCurrency,
        observedStatus: input.status === 'succeeded'
          ? 'payment_succeeded'
          : input.status === 'failed'
            ? 'payment_failed'
            : input.status === 'closed'
              ? 'payment_closed'
              : 'payment_pending',
        settlementChannel: input.settlementChannel,
      })
      const payments = new PaymentRepository(transaction)
      const application = await payments.applyProviderQueryResult({
        paymentPublicId: input.paymentPublicId,
        provider: input.provider,
        providerTransactionId: input.providerTransactionId,
        reportedAmountMinor: input.reportedAmountMinor,
        reportedCurrency: input.reportedCurrency,
        settlementChannel: input.settlementChannel,
        providerSnapshot,
        succeededAt: input.occurredAt,
        status: input.status,
      })
      const payment = application.payment
      if (!application.applied) return noOpOutcome(payment)
      if (input.status === 'succeeded') {
        await new ReconciliationRepository(transaction).append({
          paymentId: payment.id,
          entryType: 'payment',
          provider: payment.provider,
          providerReference: input.providerTransactionId,
          amountMinor: payment.amountMinor,
          currency: payment.currency,
          businessDate: input.businessDate,
          occurredAt: input.occurredAt,
          evidenceSnapshot: providerSnapshot,
        })
      }
      if(payment.payableKind==='order_batch')return this.batchPaymentOutcome(transaction,input,payment,input.status==='succeeded'?'payment.succeeded':input.status==='failed'||input.status==='closed'?'payment.provider_failed':'payment.provider_pending',input.status==='succeeded'?2:1,input.status==='succeeded'?paymentBusinessEventKey('succeeded',payment.provider,input.providerTransactionId):undefined,input.occurredAt)
      if(payment.payableKind==='table_prepayment'&&input.status==='succeeded'){
        const messages=await settleTableCreditOrders(transaction,payment.id,input.occurredAt)
        const outcome=await paymentOutcome(transaction,input,payment,'payment.succeeded',2,paymentBusinessEventKey('succeeded',payment.provider,input.providerTransactionId))
        return {...outcome,outboxMessages:[...outcome.outboxMessages,...messages]}
      }
      let fulfillmentResult: PaymentFulfillmentActivation | PaymentFulfillmentRelease | undefined
      if (payment.orderId === null) {
        await payments.syncActivityRegistrationPaymentStatus(payment)
      } else {
        await payments.syncOrderPaymentStatus(payment.orderId)
        const fulfillment = new PaymentFulfillmentRepository(transaction)
        fulfillmentResult = input.status === 'succeeded'
          ? await fulfillment.activatePaidOrder(payment.orderId, {
              metadata: { paymentId: payment.id, paymentProvider: payment.provider },
              paymentId: payment.id,
            })
          : input.status === 'failed' || input.status === 'closed'
            ? await fulfillment.releaseAfterDefinitiveFailure(
                payment.orderId,
                `verified provider result: ${input.status}`,
              )
            : undefined
        if (input.status === 'succeeded' && await payments.hasSettledConsumption(payment.orderId)
          && fulfillmentResult !== undefined
          && 'financialAttributionEligible' in fulfillmentResult
          && fulfillmentResult.financialAttributionEligible) {
          await new RecommendationFinancialAttributionRepository(transaction).recordPaidForOrder({
            paymentId: payment.id,
            orderId: payment.orderId,
            actorRef: `payment:${payment.id}`,
          })
          await new LoyaltyAccrualRepository(transaction).recordPaidOrder({
            paymentId: payment.id,
            orderId: payment.orderId,
            occurredAt: input.occurredAt,
          })
        }
      }
      const action = input.status === 'succeeded'
        ? 'payment.succeeded'
        : input.status === 'failed' || input.status === 'closed'
          ? 'payment.provider_failed'
          : 'payment.provider_pending'
      return await paymentOutcome(
        transaction,
        input,
        payment,
        action,
        input.status === 'succeeded' ? 2 : 1,
        input.status === 'succeeded'
          ? paymentBusinessEventKey('succeeded', payment.provider, input.providerTransactionId)
          : undefined,
        fulfillmentResult,
        this.options.printTicketSources === true,
      )
    })
  }

  private async batchPaymentOutcome(transaction:ScopedTransaction,input:Readonly<CommandMetadata>,payment:Payment,action:string,version:number,businessKey:string|undefined,occurredAt:string):Promise<CommandOutcome<Payment>> {
    if(!payment.orderBatchId)throw new Error('Batch payment missing batch target')
    const orders=(await transaction.query<{order_id:string;session_status:string;order_status:string;fulfillment_state:string}>(`SELECT allocation.order_id,session.status session_status,orders.status order_status,orders.fulfillment_state
      FROM mbox.order_payment_allocations allocation JOIN mbox.orders orders ON (orders.tenant_id,orders.store_id,orders.id)=(allocation.tenant_id,allocation.store_id,allocation.order_id)
      JOIN mbox.table_sessions session ON (session.tenant_id,session.store_id,session.id)=(orders.tenant_id,orders.store_id,orders.table_session_id)
      WHERE allocation.tenant_id=$1 AND allocation.store_id=$2 AND allocation.batch_id=$3 ORDER BY allocation.order_id`,[transaction.scope.tenantId,transaction.scope.storeId,payment.orderBatchId])).rows
    const result=await paymentOutcome(transaction,input,payment,action,version,businessKey)
    for(const row of orders){
      await new PaymentRepository(transaction).syncOrderPaymentStatus(row.order_id)
      const fulfillment=new PaymentFulfillmentRepository(transaction)
      // A closed table's late capture remains money, but cannot reactivate
      // production, inventory or an experience already fulfilled on the table.
      const activation=row.session_status==='closed'?undefined:payment.status==='succeeded'?await fulfillment.activatePaidOrder(row.order_id,{paymentId:payment.id,metadata:{paymentId:payment.id,paymentProvider:payment.provider},...(input.actor.type==='employee'?{createdByEmployeeId:input.actor.employeeId}:{})}):payment.status==='failed'||payment.status==='closed'?await fulfillment.releaseAfterDefinitiveFailure(row.order_id,`verified provider result: ${payment.status}`):undefined
      const financiallyEligible=row.session_status==='closed'?row.order_status!=='draft'&&row.order_status!=='cancelled'&&row.fulfillment_state!=='cancelled':activation&&'financialAttributionEligible' in activation&&activation.financialAttributionEligible
      if(payment.status==='succeeded'&&financiallyEligible&&await new PaymentRepository(transaction).hasSettledConsumption(row.order_id)){
        await new RecommendationFinancialAttributionRepository(transaction).recordPaidForOrder({paymentId:payment.id,orderId:row.order_id,actorRef:`payment:${payment.id}`})
        await new LoyaltyAccrualRepository(transaction).recordPaidOrder({paymentId:payment.id,orderId:row.order_id,occurredAt})
      }
      const effects=await paymentOutcome(transaction,input,payment,action,version,businessKey,activation)
      result.auditEvents=[...(result.auditEvents??[]),...(effects.auditEvents??[]).filter(event=>event.objectType==='order')]
      result.outboxMessages=[...(result.outboxMessages??[]),...(effects.outboxMessages??[]).filter(event=>event.aggregateType==='order')]
    }
    return result
  }

  requestRefund(input: Readonly<RequestRefundCommand>): Promise<CommandExecution<Refund>> {
    const employeeId = requireEmployee(input.actor, 'Refund request')
    const requestEvidence = sanitizeClientRefundEvidence(input.requestEvidence)
    return this.commands.execute({ ...command(input, 'refund.request', refundCodec), retainReceipt: true }, async (transaction) => {
      const refund = await new RefundRepository(transaction).request({
        paymentId: input.paymentId,
        publicId: input.publicId,
        reason: input.reason,
        requestedByEmployeeId: employeeId,
        allocations: input.allocations,
        purpose: input.purpose,
        requestEvidence,
      })
      await this.authorization.assertRefundRequestLimit({
        transaction,
        employeeId,
        refundId: refund.id,
      })
      return refundOutcome(input, refund, 'refund.requested', 1)
    }, async transaction => {
      await this.authorization.assertEmployeeCapability({ transaction, employeeId, capability: 'refund.request' })
      await retainCompletedFinancialReceipt(transaction, input, 'refund.request')
    }).catch(rethrowFinancialCommandError)
  }

  requestActivityRefund(input: Readonly<RequestActivityRefundCommand>): Promise<CommandExecution<Refund>> {
    const employeeId = requireEmployee(input.actor, 'Activity refund request')
    const requestEvidence = sanitizeClientRefundEvidence(input.requestEvidence)
    return this.commands.execute(command(input, 'refund.activity-request', refundCodec), async (transaction) => {
      await this.authorization.assertEmployeeCapability({
        transaction,
        employeeId,
        capability: 'refund.request',
      })
      const refund = await new RefundRepository(transaction).requestActivity({
        paymentId: input.paymentId,
        publicId: input.publicId,
        reason: input.reason,
        requestedByEmployeeId: employeeId,
        requestEvidence,
        amountMinor: input.amountMinor,
        disposition: input.disposition,
        customerConfirmed: input.customerConfirmed,
      })
      await this.authorization.assertRefundRequestLimit({
        transaction,
        employeeId,
        refundId: refund.id,
      })
      return refundOutcome(input, refund, 'refund.activity_requested', 1)
    })
  }

  approveRefund(input: Readonly<ApproveRefundCommand>): Promise<CommandExecution<Refund>> {
    const employeeId = requireEmployee(input.actor, 'Refund approval')
    return this.commands.execute({ ...command(input, 'refund.approve', refundCodec), authorizeReplay: transaction => this.authorization.assertRefundApproval({ transaction, employeeId, refundId: input.refundId }) }, async (transaction) => {
      await this.authorization.assertRefundApproval({ transaction, employeeId, refundId: input.refundId })
      await assertStandaloneRefundDecision(transaction,input.refundId)
      let refund = await new RefundRepository(transaction).approve(
        input.refundId,
        employeeId,
        input.decisionReason,
      )
      if (refund.paymentProvider === 'postar') {
        refund = await new RefundRepository(transaction).beginExecution(refund.id)
        await transaction.query(`
          UPDATE mbox.refunds SET auto_execute_requested_at=clock_timestamp()
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
        `,[transaction.scope.tenantId,transaction.scope.storeId,refund.id])
      }
      return refundOutcome(input, refund, 'refund.approved', 2, input.decisionReason)
    })
  }

  rejectRefund(input: Readonly<RejectRefundCommand>): Promise<CommandExecution<Refund>> {
    const employeeId = requireEmployee(input.actor, 'Refund rejection')
    return this.commands.execute({ ...command(input, 'refund.reject', refundCodec), authorizeReplay: transaction => this.authorization.assertRefundApproval({ transaction, employeeId, refundId: input.refundId }) }, async (transaction) => {
      await this.authorization.assertRefundApproval({ transaction, employeeId, refundId: input.refundId })
      await assertStandaloneRefundDecision(transaction,input.refundId)
      const refund = await new RefundRepository(transaction).reject(
        input.refundId,
        employeeId,
        input.decisionReason,
      )
      return refundOutcome(input, refund, 'refund.rejected', 2, input.decisionReason)
    })
  }

  beginRefundExecution(
    input: Readonly<BeginRefundExecutionCommand>,
  ): Promise<CommandExecution<Refund>> {
    const employeeId = requireEmployee(input.actor, 'Refund execution')
    return this.commands.execute(command(input, 'refund.execute', refundCodec), async (transaction) => {
      await this.authorization.assertEmployeeCapability({
        transaction,
        employeeId,
        capability: 'refund.execute',
      })
      const refund = await new RefundRepository(transaction).beginExecution(input.refundId)
      return refundOutcome(input, refund, 'refund.execution_requested', 3)
    })
  }

  recordProviderRefundResult(
    input: Readonly<RecordProviderRefundResultCommand>,
  ): Promise<CommandExecution<Refund>> {
    const providerSnapshot = sanitizeProviderSnapshot(input.providerSnapshot)
    const integrationRef = requireIntegrationRef(input.actor, 'Refund provider result')
    return this.commands.execute({ ...command(input, 'refund.result', refundCodec), retryOnConflict: 2 }, async (transaction) => {
      await this.providerObservations.consume({
        transaction,
        observationId: input.verifiedObservationId,
        operation: 'refund.result',
        idempotencyKey: input.idempotencyKey,
        integrationRef,
        provider: input.provider,
        subjectPublicId: input.refundPublicId,
        providerTransactionId: input.providerRefundId,
        originalProviderTransactionId: input.originalProviderTransactionId,
        reportedAmountMinor: input.reportedAmountMinor,
        reportedCurrency: input.reportedCurrency,
        observedStatus: input.succeeded ? 'refund_succeeded' : 'refund_failed',
      })
      const refunds = new RefundRepository(transaction)
      const application = await refunds.completeProviderExecution({
        verifiedObservationId: input.verifiedObservationId,
        refundPublicId: input.refundPublicId,
        provider: input.provider,
        succeeded: input.succeeded,
        providerRefundId: input.providerRefundId,
        originalProviderTransactionId: input.originalProviderTransactionId,
        reportedAmountMinor: input.reportedAmountMinor,
        reportedCurrency: input.reportedCurrency,
        providerSnapshot,
      })
      const refund = application.refund
      if (!application.applied) return noOpOutcome(refund)
      if (refund.status === 'succeeded') {
        await new ReconciliationRepository(transaction).append({
          paymentId: refund.paymentId,
          refundId: refund.id,
          entryType: 'refund',
          provider: refund.paymentProvider,
          providerReference: refund.providerRefundId!,
          amountMinor: -refund.amountMinor,
          currency: refund.currency,
          businessDate: input.businessDate,
          occurredAt: input.occurredAt,
          evidenceSnapshot: providerSnapshot,
        })
        await refunds.syncPaymentRefundStatus(refund.paymentId)
        const payments = new PaymentRepository(transaction)
        if (refund.orderId === null) await payments.syncActivityRegistrationRefundStatus(refund.paymentId)
        else {
          const orderPaymentStatus = await payments.syncOrderPaymentStatus(refund.orderId)
          if (orderPaymentStatus !== 'paid') {
            await new RefundFulfillmentRepository(transaction).synchronize(refund.orderId, refund.id)
          }
          // Whole-package returns can close without per-unit cases. Restore
          // from that closure before reversing points earned by the sale.
          await new CheckoutPointsRepository(transaction).restoreRefund(refund.orderId, refund.id)
          await new LoyaltyAccrualRepository(transaction).reverseSucceededRefund({
            refundId: refund.id,
            paymentId: refund.paymentId,
            orderId: refund.orderId,
            occurredAt: input.occurredAt,
          })

          // Returning an overcollection leaves the order fully paid.  The
          // payment/refund ledgers still record both money movements, but the
          // sale, recommendation and experience facts must remain a
          // single fulfilled order regardless of which duplicate payment was
          // chosen for the refund.
          await new RecommendationFinancialAttributionRepository(transaction).recordRefundedForOrder({
            refundId: refund.id,
            paymentId: refund.paymentId,
            orderId: refund.orderId,
            actorRef: `refund:${refund.id}`,
          })
          if (orderPaymentStatus !== 'paid') {
            await new ExperiencePlanActivationRepository(transaction)
              .cancelAfterFullRefund(refund.orderId,refund.paymentId)
          }
        }
      }
      if(refund.orderId)await new ItemAfterSalesProgressRepository(transaction).synchronizeRefund(refund.orderId,refund.id)
      return refundOutcome(
        input,
        refund,
        refund.status === 'succeeded' ? 'refund.succeeded' : 'refund.failed',
        4,
        undefined,
        transaction,
        this.options.printTicketSources === true,
      )
    })
  }

  recordManualRefundResult(
    input: Readonly<RecordManualRefundResultCommand>,
  ): Promise<CommandExecution<Refund>> {
    const employeeId = requireEmployee(input.actor, 'Manual refund result')
    const providerSnapshot = sanitizeProviderSnapshot(input.providerSnapshot)
    return this.commands.execute(command(input, 'refund.manual-result', refundCodec), async (transaction) => {
      await this.authorization.assertEmployeeCapability({
        transaction,
        employeeId,
        capability: 'refund.execute',
      })
      const refunds = new RefundRepository(transaction)
      const refund = await refunds.completeManualExecution({
        refundId: input.refundId,
        succeeded: input.succeeded,
        receiptReference: input.receiptReference,
        providerSnapshot,
      })
      if (refund.status === 'succeeded') {
        // `completeManualExecution` writes refunds.completed_at with
        // clock_timestamp(). Never accept an employee/device completion time
        // for a financial fact or a business-day reconciliation entry.
        const occurredAt = refund.completedAt
        if (occurredAt === null) throw new Error('Manual refund lacks an authoritative completion time')
        await new ReconciliationRepository(transaction).append({
          paymentId: refund.paymentId,
          refundId: refund.id,
          entryType: 'refund',
          provider: refund.paymentProvider,
          providerReference: refund.providerRefundId!,
          amountMinor: -refund.amountMinor,
          currency: refund.currency,
          businessDate: input.businessDate,
          occurredAt,
          evidenceSnapshot: {...providerSnapshot, receiptReference: refund.providerRefundId!},
        })
        await refunds.syncPaymentRefundStatus(refund.paymentId)
        const payments = new PaymentRepository(transaction)
        if (refund.orderId === null) await payments.syncActivityRegistrationRefundStatus(refund.paymentId)
        else {
          const orderPaymentStatus = await payments.syncOrderPaymentStatus(refund.orderId)
          if (orderPaymentStatus !== 'paid') {
            await new RefundFulfillmentRepository(transaction).synchronize(refund.orderId, refund.id)
          }
          // Whole-package returns can close without per-unit cases. Restore
          // from that closure before reversing points earned by the sale.
          await new CheckoutPointsRepository(transaction).restoreRefund(refund.orderId, refund.id)
          await new LoyaltyAccrualRepository(transaction).reverseSucceededRefund({
            refundId: refund.id,
            paymentId: refund.paymentId,
            orderId: refund.orderId,
            occurredAt,
          })

          await new RecommendationFinancialAttributionRepository(transaction).recordRefundedForOrder({
            refundId: refund.id,
            paymentId: refund.paymentId,
            orderId: refund.orderId,
            actorRef: `refund:${refund.id}`,
          })
          if (orderPaymentStatus !== 'paid') {
            await new ExperiencePlanActivationRepository(transaction)
              .cancelAfterFullRefund(refund.orderId,refund.paymentId)
          }
        }
      }
      if(refund.orderId)await new ItemAfterSalesProgressRepository(transaction).synchronizeRefund(refund.orderId,refund.id)
      return refundOutcome(
        input,
        refund,
        refund.status === 'succeeded' ? 'refund.manual_succeeded' : 'refund.manual_failed',
        4,
        undefined,
        transaction,
        this.options.printTicketSources === true,
      )
    })
  }
}

function rethrowFinancialCommandError(error: unknown): never {
  // Permanent receipts use the native executor's rollback wrapper, but these
  // established financial commands retain their original typed error contract.
  throw error instanceof NativeCommandNotCommittedError ? error.original : error
}

async function retainCompletedFinancialReceipt(
  transaction: ScopedTransaction, input: Readonly<CommandMetadata>, operationScope: string,
): Promise<void> {
  const row = (await transaction.query<{ request_sha256: string; status: string }>(`
    SELECT request_sha256,status FROM mbox.idempotency_records
    WHERE tenant_id=$1 AND store_id=$2 AND operation_scope=$3 AND idempotency_key=$4
    FOR UPDATE
  `, [input.scope.tenantId, input.scope.storeId, operationScope, input.idempotencyKey])).rows[0]
  if (row?.status !== 'completed') return
  if (row.request_sha256 !== hashRequestFingerprint(input.requestFingerprint)) {
    throw new IdempotencyConflictError(operationScope, input.idempotencyKey)
  }
  // Promote surviving old receipts before the generic 24-hour reclaim logic.
  // Deleted historical receipts cannot be reconstructed from a random ID.
  await transaction.query(`UPDATE mbox.idempotency_records SET expires_at='infinity'::timestamptz
    WHERE tenant_id=$1 AND store_id=$2 AND operation_scope=$3 AND idempotency_key=$4`,
  [input.scope.tenantId, input.scope.storeId, operationScope, input.idempotencyKey])
}

function command<Result>(
  input: Readonly<CommandMetadata>,
  operationScope: string,
  resultCodec: JsonCodec<Result>,
) {
  validateBusinessDate(input.businessDate)
  return {
    scope: input.scope,
    operationScope,
    idempotencyKey: input.idempotencyKey,
    requestFingerprint: input.requestFingerprint,
    resultCodec,
  }
}

async function paymentOutcome(
  _transaction: import('./transaction-runner.js').ScopedTransaction,
  input: Readonly<CommandMetadata>,
  payment: Payment,
  action: string,
  version: number,
  businessEventKey?: string,
  fulfillment?: PaymentFulfillmentActivation | PaymentFulfillmentRelease,
  _printTicketSources = false,
): Promise<CommandOutcome<Payment>> {
  const snapshot = paymentToJson(payment)
  const fulfillmentChanged = fulfillment !== undefined && (
    ('activated' in fulfillment && fulfillment.activated)
    || ('released' in fulfillment && fulfillment.released)
  )
  const fulfillmentEvent = !fulfillmentChanged
    ? null
    : 'activated' in fulfillment
      ? {
          action: 'order.fulfillment_activated_after_payment',
          eventType: 'order.fulfillment_activated_after_payment.v1',
          payload: {
            orderId: fulfillment.orderId,
            inventoryMovementCount: fulfillment.inventoryConsumptions.length,
            kdsTaskCount: fulfillment.kdsTasks.length,
          } as JsonObject,
        }
      : {
          action: 'order.fulfillment_reservation_released',
          eventType: 'order.fulfillment_reservation_released.v1',
          payload: {
            orderId: fulfillment.orderId,
            reservationCount: fulfillment.reservationCount,
          } as JsonObject,
        }
  const paymentOutbox: OutboxMessage = {
    businessEventKey,
    aggregateType: 'payment',
    aggregateId: payment.id,
    aggregateVersion: version,
    eventType: `${action}.v1`,
    payload: snapshot,
  }
  const fulfillmentOutbox: OutboxMessage | null = fulfillmentEvent === null ? null : {
    businessEventKey: `fulfillment:${fulfillmentEvent.action}:${fulfillment!.orderId}`,
    aggregateType: 'order',
    aggregateId: fulfillment!.orderId,
    aggregateVersion: 2,
    eventType: fulfillmentEvent.eventType,
    payload: fulfillmentEvent.payload,
  }
  return {
    result: payment,
    auditEvents: [{
      actor: input.actor,
      action,
      objectType: 'payment',
      objectId: payment.id,
      businessDate: input.businessDate,
      afterData: snapshot,
    }, ...(fulfillmentEvent === null ? [] : [{
      actor: input.actor,
      action: fulfillmentEvent.action,
      objectType: 'order',
      objectId: fulfillment!.orderId,
      businessDate: input.businessDate,
      afterData: fulfillmentEvent.payload,
    }])],
    outboxMessages: [
      paymentOutbox,
      ...(fulfillmentOutbox === null ? [] : [fulfillmentOutbox]),
    ],
  }
}

async function refundOutcome(
  input: Readonly<CommandMetadata>,
  refund: Refund,
  action: string,
  version: number,
  auditReason?: string,
  _transaction?: import('./transaction-runner.js').ScopedTransaction,
  _printTicketSources = false,
): Promise<CommandOutcome<Refund>> {
  const snapshot = refundToJson(refund)
  const refundOutbox: OutboxMessage = {
    aggregateType: 'refund',
    aggregateId: refund.id,
    aggregateVersion: version,
    eventType: `${action}.v1`,
    payload: snapshot,
  }
  return {
    result: refund,
    auditEvents: [{
      actor: input.actor,
      action,
      objectType: 'refund',
      objectId: refund.id,
      businessDate: input.businessDate,
      afterData: snapshot,
      reason: auditReason ?? refund.reason,
    }],
    outboxMessages: [refundOutbox],
  }
}

const paymentCodec: JsonCodec<Payment> = {
  encode: paymentToJson,
  decode: (value) => decodeObject<Payment>(value, ['id', 'payableKind', 'publicId', 'provider', 'status']),
}

const refundCodec: JsonCodec<Refund> = {
  encode: refundToJson,
  decode: (value) => decodeObject<Refund>(value, ['id', 'paymentId', 'publicId', 'status']),
}

const recollectionCodec: JsonCodec<OrderRecollectionAuthorization> = {
  encode: recollectionToJson,
  decode: (value) => decodeObject<OrderRecollectionAuthorization>(value, ['id', 'publicId', 'orderId']),
}

const activityRecollectionCodec: JsonCodec<ActivityRecollectionAuthorization> = {
  encode: activityRecollectionToJson,
  decode: (value) => decodeObject<ActivityRecollectionAuthorization>(
    value,
    ['id', 'publicId', 'activityRegistrationId', 'sourceRefundId'],
  ),
}

function paymentToJson(payment: Payment): JsonObject {
  return { ...payment, providerSnapshot: sanitizeProviderSnapshot(payment.providerSnapshot) }
}

function refundToJson(refund: Refund): JsonObject {
  return {
    ...refund,
    allocations: refund.allocations.map((allocation) => ({ ...allocation })),
    providerSnapshot: sanitizeProviderSnapshot(refund.providerSnapshot),
  }
}

function activityRecollectionToJson(value: ActivityRecollectionAuthorization): JsonObject {
  return {
    id: value.id,
    publicId: value.publicId,
    activityRegistrationId: value.activityRegistrationId,
    sourceRefundId: value.sourceRefundId,
    amountMinor: value.amountMinor,
    currency: value.currency,
    reason: value.reason,
    authorizedByEmployeeId: value.authorizedByEmployeeId,
    expiresAt: value.expiresAt,
    createdAt: value.createdAt,
  }
}

function recollectionToJson(authorization: OrderRecollectionAuthorization): JsonObject {
  return {
    id: authorization.id,
    publicId: authorization.publicId,
    orderId: authorization.orderId,
    amountMinor: authorization.amountMinor,
    currency: authorization.currency,
    reason: authorization.reason,
    authorizedByEmployeeId: authorization.authorizedByEmployeeId,
    expiresAt: authorization.expiresAt,
    createdAt: authorization.createdAt,
  }
}

function decodeObject<Result>(value: unknown, required: readonly string[]): Result {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('Stored command result is invalid')
  }
  const record = value as Record<string, unknown>
  for (const key of required) {
    if (typeof record[key] !== 'string') throw new TypeError(`Stored command result lacks ${key}`)
  }
  return value as Result
}

function requireEmployee(actor: AuditActor, action: string): string {
  if (actor.type !== 'employee') throw new TypeError(`${action} requires an employee actor`)
  return actor.employeeId
}

function requireIntegrationRef(actor: AuditActor, action: string): string {
  if (
    actor.type !== 'integration'
    || actor.ref === undefined
    || actor.ref.trim().length === 0
  ) {
    throw new TypeError(`${action} requires an identified integration and verified observation`)
  }
  return actor.ref
}

function noOpOutcome<Result>(result: Result): CommandOutcome<Result> {
  return { result, auditEvents: [], outboxMessages: [] }
}

function requiredEvidenceString(evidence: JsonObject, key: string): string {
  const value = evidence[key]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`Payment evidence requires ${key}`)
  }
  return value
}

function validateBusinessDate(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new TypeError('businessDate must use YYYY-MM-DD')
}

function assertExpectedCarryoverBalance(input:{expectedOutstandingMinor?:number},recovery:{outstandingAmountMinor:number}):void {
  if(!Number.isSafeInteger(input.expectedOutstandingMinor)||input.expectedOutstandingMinor!==recovery.outstandingAmountMinor)
    throw new HistoricalCollectionChangedError('历史欠款金额已变化或未确认，请刷新原账单；本次尚未收款')
}
