import {reconcileLatePackageSuccess} from './package-compensation-retry.js'
import {ActivityServiceError,assertActivityUnusedRefund} from './activity-service-repository.js'
import {approvedFailedRefundReservesSql,failedActivityRefundReservesSql} from './refund-attempt-sql.js'
import {fullyWaivedQuantityItemSql,unreservedOrderExcessSql} from './quantity-late-capture-refund.js'
import type { JsonObject } from './command-executor.js'
import type { PaymentProvider } from './payment-repository.js'
import type { ScopedTransaction } from './transaction-runner.js'
import {REFUND_PURPOSES,type RefundPurpose} from '../../src/shared/refund-purpose.js'

export type RefundStatus =
  | 'requested'
  | 'approved'
  | 'rejected'
  | 'processing'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export interface RefundAllocation {
  orderItemId: string
  amountMinor: number
}

export interface Refund {
  purpose?: RefundPurpose
  id: string
  paymentId: string
  orderId: string | null
  activityRegistrationId: string | null
  paymentProvider: PaymentProvider
  publicId: string
  providerRefundId: string | null
  amountMinor: number
  currency: string
  status: RefundStatus
  reason: string
  requestedByEmployeeId: string | null
  requestedByCustomerId?: string | null
  approvedByEmployeeId: string | null
  decisionReason: string | null
  allocations: RefundAllocation[]
  providerSnapshot: JsonObject
  completedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface RequestRefundInput {
  /** Internal coordinator only; verified against the original approved case and exact allocations. */
  quantityRetryOf?: string
  purpose?: RefundPurpose
  paymentId: string
  publicId: string
  reason: string
  requestedByEmployeeId: string
  allocations: readonly RefundAllocation[]
  requestEvidence?: JsonObject
}

export type ActivityRefundDisposition = 'retain_fulfillment' | 'stop_unstarted'

export interface RequestActivityRefundInput {
  amountMinor?: number
  disposition?: ActivityRefundDisposition
  customerConfirmed?: boolean
  paymentId: string
  publicId: string
  reason: string
  requestedByEmployeeId?: string
  requestedByCustomerId?: string
  requestEvidence?: JsonObject
}

export interface CompleteManualRefundInput {
  refundId: string
  succeeded: boolean
  receiptReference: string
  providerSnapshot?: JsonObject
}

export interface CompleteProviderRefundInput {
  verifiedObservationId?: string
  refundPublicId: string
  provider: Extract<PaymentProvider, 'wechat' | 'postar'>
  providerRefundId: string
  originalProviderTransactionId: string
  reportedAmountMinor: number
  reportedCurrency: string
  succeeded: boolean
  providerSnapshot?: JsonObject
}

export interface RefundCompletionApplication {
  refund: Refund
  applied: boolean
}

interface RefundStoredRow extends Record<string, unknown> {
  purpose?: RefundPurpose | null
  id: string
  payment_id: string
  public_id: string
  provider_refund_id: string | null
  amount_minor: string | number
  currency: string
  status: RefundStatus
  reason: string
  requested_by_employee_id: string | null
  requested_by_customer_id?: string | null
  approved_by_employee_id: string | null
  decision_reason: string | null
  provider_snapshot: JsonObject
  provider_submission_state: 'not_started' | 'submitting' | 'submitted' | 'manual_review'
  completed_at: string | null
  created_at: string
  updated_at: string
}

interface RefundRow extends RefundStoredRow {
  order_id: string | null
  activity_registration_id: string | null
  payment_provider: PaymentProvider
  payment_provider_transaction_id: string | null
  allocations: unknown
}

interface PaymentForRefundRow extends Record<string, unknown> {
  id: string
  prepaid_table_session_id?:string|null; order_batch_id?:string|null; payable_kind: 'order' | 'activity_registration' | 'order_batch' | 'table_prepayment'
  order_id: string | null
  activity_registration_id: string | null
  provider: PaymentProvider
  provider_transaction_id: string | null
  amount_minor: string | number
  currency: string
  status: string
  provider_snapshot: JsonObject
}

interface OrderItemRow extends Record<string, unknown> {
  id: string
  total_amount_minor: string | number
  currency: string
  status: string
}

interface ExistingRefundTotalRow extends Record<string, unknown> {
  reserved_total_minor: string | number
}

interface ExistingRefundAllocationRow extends Record<string, unknown> {
  order_item_id: string
  reserved_amount_minor: string | number
}

interface RefundAllocationRow extends Record<string, unknown> {
  order_item_id: string
  amount_minor: string | number
}

export const RESERVING_REFUND_STATUSES: readonly RefundStatus[] = [
  'requested',
  'approved',
  'processing',
  'succeeded',
]
// Activity compensation has no item-after-sales case; its approved failed request
// keeps the original amount reserved until the existing refund workflow resolves it.
const ACTIVITY_REFUND_RESERVES_AMOUNT_SQL = `(status=ANY($4::text[]) OR ${failedActivityRefundReservesSql('refunds')})`

export class RefundNotFoundError extends Error {
  constructor(id: string) {
    super(`Refund was not found: ${id}`)
    this.name = 'RefundNotFoundError'
  }
}

export class RefundLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RefundLimitError'
  }
}

export class RefundApprovalRequiredError extends Error {
  constructor(id: string, status: RefundStatus) {
    super(`Refund ${id} requires human approval before execution; current status is ${status}`)
    this.name = 'RefundApprovalRequiredError'
  }
}

export class RefundTransitionError extends Error {
  constructor(id: string, from: RefundStatus, to: RefundStatus) {
    super(`Refund ${id} cannot transition from ${from} to ${to}`)
    this.name = 'RefundTransitionError'
  }
}

export class RefundCallbackMismatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RefundCallbackMismatchError'
  }
}

export class RefundRepository {
  constructor(private readonly transaction: ScopedTransaction) {}

  async request(input: Readonly<RequestRefundInput>): Promise<Refund> {
    if(input.purpose!==undefined&&!REFUND_PURPOSES.includes(input.purpose))throw new RefundLimitError('请选择有效退款用途')
    validateRequest(input)
    const payment = await this.lockPayment(input.paymentId)
    if (!['succeeded', 'partially_refunded'].includes(payment.status)) {
      throw new RefundLimitError(`Payment ${payment.id} is not refundable from status ${payment.status}`)
    }
    if (payment.order_id === null && payment.payable_kind!=='order_batch'&&payment.payable_kind!=='table_prepayment') {
      throw new RefundLimitError('Activity payments require the full activity refund workflow')
    }

    const allocations = normalizeAllocations(input.allocations)
    const amountMinor = allocations.reduce((sum, allocation) => sum + allocation.amountMinor, 0)
    const retryOf=input.quantityRetryOf??null
    if(retryOf!==null)await this.validateQuantityRetry(input,payment,allocations,amountMinor)
    let orderId=payment.order_id
    if(payment.payable_kind==='order_batch'||payment.payable_kind==='table_prepayment'){
      const targets=(await this.transaction.query<{order_id:string}>(`SELECT DISTINCT order_id FROM mbox.order_items WHERE tenant_id=$1 AND store_id=$2 AND id=ANY($3::uuid[])`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,allocations.map(item=>item.orderItemId)])).rows
      if(targets.length!==1)throw new RefundLimitError('每次退款请选择同一原订单的商品，不同原订单分别退款')
      orderId=targets[0]!.order_id
      const capacity=(await this.transaction.query<{amount_minor:string;reserved:string}>(`SELECT a.amount_minor::text,COALESCE((SELECT sum(r.amount_minor) FROM mbox.refunds r WHERE r.tenant_id=a.tenant_id AND r.store_id=a.store_id AND r.payment_id=$4 AND r.order_id=a.order_id AND (r.status=ANY($5::text[]) OR ${approvedFailedRefundReservesSql('r')}) AND r.id IS DISTINCT FROM $7::uuid),0)::text AS reserved FROM ${payment.payable_kind==='table_prepayment'?'mbox.table_prepayment_allocations':'mbox.order_payment_allocations'} a WHERE a.tenant_id=$1 AND a.store_id=$2 AND a.${payment.payable_kind==='table_prepayment'?'payment_id':'batch_id'}=$3 AND a.order_id=$6`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,payment.payable_kind==='table_prepayment'?payment.id:payment.order_batch_id,payment.id,RESERVING_REFUND_STATUSES,orderId,retryOf])).rows[0]
      if(!capacity||amountMinor+Number(capacity.reserved)>Number(capacity.amount_minor))throw new RefundLimitError('退款超过该原订单在本次合并付款中的可退分摊金额')
    }
    if(orderId===null)throw new RefundLimitError('退款缺少原订单归属')

    const lateBatchCapture=payment.payable_kind==='order_batch'&&(await this.transaction.query<{ok:boolean}>(`SELECT EXISTS(SELECT 1 FROM mbox.orders o JOIN mbox.order_cancellation_events event ON event.tenant_id=o.tenant_id AND event.store_id=o.store_id AND event.order_id=o.id JOIN mbox.payments p ON p.tenant_id=o.tenant_id AND p.store_id=o.store_id AND p.id=$4 WHERE o.tenant_id=$1 AND o.store_id=$2 AND o.id=$3 AND o.status='cancelled' AND event.occurred_at<=p.succeeded_at) AS ok`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,orderId,payment.id])).rows[0]?.ok===true
    const items = await this.lockOrderItems(orderId, allocations.map((item) => item.orderItemId))
    let quantityLateCaptureItems:readonly string[]=[]
    if(payment.provider_snapshot?.lateSuccessAfterClose===true&&['price_adjustment','duplicate_payment'].includes(input.purpose??'')&&items.some(item=>item.status==='cancelled')){
      quantityLateCaptureItems=(await this.transaction.query<{id:string}>(`SELECT item.id FROM mbox.order_items item
        WHERE item.tenant_id=$1 AND item.store_id=$2 AND item.order_id=$3 AND item.id=ANY($4::uuid[])
          AND ${fullyWaivedQuantityItemSql('item')} AND ${unreservedOrderExcessSql('item')}>=$5`,[
        this.transaction.scope.tenantId,this.transaction.scope.storeId,orderId,allocations.map(item=>item.orderItemId),amountMinor,
      ])).rows.map(item=>item.id)
    }
    validateItems(items, allocations, payment.currency, {
      // An abandoned guest checkout can receive a late provider capture after
      // all its lines were correctly cancelled.  It remains refundable, but
      // only when the payment command has explicitly marked that protected
      // reconciliation path; normal cancelled order lines are still barred.
      allowCancelledItems: payment.provider_snapshot?.guestCheckoutAbandoned === true || lateBatchCapture || retryOf!==null,
      allowedCancelledItemIds:quantityLateCaptureItems,
    })

    const existingTotal = await this.transaction.query<ExistingRefundTotalRow>(`
      SELECT COALESCE(SUM(refund.amount_minor), 0)::text AS reserved_total_minor
      FROM mbox.refunds refund
      WHERE refund.tenant_id = $1::uuid
        AND refund.store_id = $2::uuid
        AND refund.payment_id = $3::uuid
        AND (refund.status = ANY($4::text[]) OR ${approvedFailedRefundReservesSql('refund')})
        AND refund.id IS DISTINCT FROM $5::uuid
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      payment.id,
      RESERVING_REFUND_STATUSES,
      retryOf,
    ])
    const existingAllocations = await this.transaction.query<ExistingRefundAllocationRow>(`
      SELECT refund_item.order_item_id,
        SUM(refund_item.amount_minor)::text AS reserved_amount_minor
      FROM mbox.refund_items refund_item
      JOIN mbox.refunds refund
        ON refund.tenant_id = refund_item.tenant_id
        AND refund.store_id = refund_item.store_id
        AND refund.id = refund_item.refund_id
      WHERE refund.tenant_id = $1::uuid
        AND refund.store_id = $2::uuid
        AND refund.payment_id = $3::uuid
        AND (refund.status = ANY($4::text[]) OR ${approvedFailedRefundReservesSql('refund')})
        AND refund_item.order_item_id = ANY($5::uuid[])
        AND refund.id IS DISTINCT FROM $6::uuid
      GROUP BY refund_item.order_item_id
      ORDER BY refund_item.order_item_id
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      payment.id,
      RESERVING_REFUND_STATUSES,
      allocations.map((allocation) => allocation.orderItemId),
      retryOf,
    ])
    if(payment.provider_snapshot?.ticketDiningCollection){
      const result=await this.transaction.query<{caps:Record<string,number>}>(
        `SELECT mbox.ticket_dining_item_caps(c.tenant_id,c.store_id,c.id) caps
         FROM mbox.ticket_dining_collections c JOIN mbox.table_ticket_refund_requests f
           ON(f.tenant_id,f.store_id,f.id)=(c.tenant_id,c.store_id,c.case_id)
         WHERE c.tenant_id=$1 AND c.store_id=$2 AND c.payment_id=$3 AND f.status='refunded' FOR SHARE OF f,c`,
        [this.transaction.scope.tenantId,this.transaction.scope.storeId,payment.id])
      const caps=result.rows[0]?.caps
      if(!caps || input.purpose!=='return_goods')throw new RefundLimitError('请先核对原票售后结果，按补收时的菜品办理退菜')
      for(const item of items)item.total_amount_minor=caps[item.id]??0
    }
    validateRefundCapacity(
      payment,
      items,
      allocations,
      amountMinor,
      existingTotal.rows[0]?.reserved_total_minor ?? 0,
      existingAllocations.rows,
    )

    const snapshot: JsonObject = {
      requestEvidence: input.requestEvidence ?? {},
    }
    const inserted = await this.transaction.query<RefundStoredRow>(`
      INSERT INTO mbox.refunds (
        tenant_id, store_id, payment_id, public_id, amount_minor, currency,
        status, reason, requested_by_employee_id, provider_snapshot,order_id,purpose
      ) VALUES (
        $1::uuid, $2::uuid, $3::uuid, $4, $5::bigint, $6,
        'requested', $7, $8::uuid, $9::jsonb,$10::uuid,$11
      )
      RETURNING ${REFUND_BASE_COLUMNS}
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      payment.id,
      input.publicId,
      amountMinor,
      payment.currency,
      input.reason.trim(),
      input.requestedByEmployeeId,
      JSON.stringify(snapshot),orderId,input.purpose??null,
    ])
    const row = inserted.rows[0]
    if (inserted.rowCount !== 1 || row === undefined) {
      throw new Error('Creating a refund request did not insert exactly one row')
    }
    const insertedAllocations = await this.transaction.query<RefundAllocationRow>(`
      INSERT INTO mbox.refund_items (
        tenant_id, store_id, refund_id, order_item_id, amount_minor, currency
      )
      SELECT $1::uuid, $2::uuid, $3::uuid, allocation.order_item_id,
        allocation.amount_minor, $4
      FROM unnest($5::uuid[], $6::bigint[]) AS allocation(order_item_id, amount_minor)
      RETURNING order_item_id, amount_minor
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      row.id,
      payment.currency,
      allocations.map((allocation) => allocation.orderItemId),
      allocations.map((allocation) => allocation.amountMinor),
    ])
    if (insertedAllocations.rowCount !== allocations.length) {
      throw new Error('Creating refund item allocations did not insert every item')
    }
    return mapRefund({
      ...row,
      order_id: orderId,
      activity_registration_id: null,
      payment_provider: payment.provider,
      payment_provider_transaction_id: payment.provider_transaction_id,
      allocations: insertedAllocations.rows.map(allocationRowToJson),
    })
  }

  async requestActivity(input: Readonly<RequestActivityRefundInput>): Promise<Refund> {
    validateActivityRequest(input)
    const payment = await this.lockPayment(input.paymentId)
    if (payment.payable_kind !== 'activity_registration' || payment.activity_registration_id === null) {
      throw new RefundLimitError('Payment does not belong to an activity registration')
    }
    if (!['succeeded', 'partially_refunded'].includes(payment.status)) {
      throw new RefundLimitError(`Payment ${payment.id} is not refundable from status ${payment.status}`)
    }
    if ((await this.transaction.query('SELECT 1 FROM mbox.table_ticket_purchases WHERE tenant_id=$1 AND store_id=$2 AND registration_id=$3 AND NOT mbox.unissued_late_ticket_payment($1,$2,$4)',
      [this.transaction.scope.tenantId,this.transaction.scope.storeId,payment.activity_registration_id,payment.id])).rowCount)
      throw new ActivityServiceError('请从原票号核算票款与赠分','TICKET_SELECTION_REQUIRED',409)
    if(input.requestedByCustomerId) {
      const owner=await this.transaction.query(`SELECT r.id FROM mbox.community_activity_registrations r
        WHERE r.tenant_id=$1 AND r.store_id=$2 AND r.id=$3 AND ((r.service_version=3 AND r.payment_status='paid' AND r.status IN('confirmed','checked_in'))
            OR mbox.unissued_late_ticket_payment(r.tenant_id,r.store_id,r.payment_id))
          AND mbox.canonical_customer_id(r.tenant_id,r.store_id,r.customer_id)=mbox.canonical_customer_id($1,$2,$4)
        FOR UPDATE`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,payment.activity_registration_id,input.requestedByCustomerId])
      if(owner.rowCount!==1||payment.status!=='succeeded')throw new ActivityServiceError('仅能申请本人的未使用整份套餐退订，请联系门店核对原单','ACTIVITY_REFUND_NOT_ALLOWED')
    }
    if (input.disposition) {
      if (!input.requestedByEmployeeId || input.requestedByCustomerId || input.customerConfirmed !== true
          || !Number.isSafeInteger(input.amountMinor) || input.amountMinor! <= 0)
        throw new ActivityServiceError('补偿退款须由授权员工填写金额并确认已与顾客核对', 'ACTIVITY_COMPENSATION_CONFIRMATION_REQUIRED', 400)
      const registration = (await this.transaction.query<{service_version:number;status:string;remaining_unstarted:boolean}>(`
        SELECT r.service_version,r.status,
          EXISTS(SELECT 1 FROM mbox.activity_service_lines line WHERE (line.tenant_id,line.store_id,line.registration_id)=(r.tenant_id,r.store_id,r.id)
            AND line.status='active' AND line.quantity>line.started_quantity+line.stopped_quantity) OR (jsonb_array_length(r.service_items_snapshot)>0 AND NOT EXISTS(SELECT 1 FROM mbox.activity_service_lines line WHERE (line.tenant_id,line.store_id,line.registration_id)=(r.tenant_id,r.store_id,r.id))) AS remaining_unstarted
        FROM mbox.community_activity_registrations r
        WHERE r.tenant_id=$1 AND r.store_id=$2 AND r.id=$3 FOR UPDATE OF r`,
        [this.transaction.scope.tenantId,this.transaction.scope.storeId,payment.activity_registration_id])).rows[0]
      if (registration?.service_version !== 3 || !['confirmed','checked_in'].includes(registration.status))
        throw new ActivityServiceError('此报名不能使用新版补偿退款，请按原售后规则核对','ACTIVITY_COMPENSATION_NOT_ALLOWED')
      if (input.disposition === 'stop_unstarted' && registration.remaining_unstarted)
        throw new ActivityServiceError('请先在原餐号停止本份未做菜品，再提交补偿退款；已制作和已取走记录保留','ACTIVITY_COMPENSATION_STOP_REQUIRED')
    } else {
      if (input.amountMinor !== undefined || input.customerConfirmed !== undefined)
        throw new ActivityServiceError('部分退款必须明确补偿处理方式和顾客确认','ACTIVITY_COMPENSATION_DISPOSITION_REQUIRED',400)
      const compensation = await this.transaction.query(`SELECT 1 FROM mbox.refunds
        WHERE tenant_id=$1 AND store_id=$2 AND payment_id=$3
          AND ${ACTIVITY_REFUND_RESERVES_AMOUNT_SQL} AND activity_disposition IS NOT NULL LIMIT 1`,
        [this.transaction.scope.tenantId,this.transaction.scope.storeId,payment.id,RESERVING_REFUND_STATUSES])
      if (compensation.rowCount)
        throw new ActivityServiceError('原单已有补偿退款，请继续明确保留履约或停止未做的售后方案，不能按普通整份退订处理','ACTIVITY_COMPENSATION_DISPOSITION_REQUIRED')
      await assertActivityUnusedRefund(this.transaction,payment.activity_registration_id)
    }
    const existing = await this.transaction.query<ExistingRefundTotalRow & {failed_hold:boolean}>(`
      SELECT COALESCE(SUM(amount_minor), 0)::text AS reserved_total_minor,
        coalesce(bool_or(${failedActivityRefundReservesSql('refunds')} OR (ticket_retry_of IS NOT NULL AND status IN ('requested','approved','processing'))),false) AND EXISTS (
          SELECT 1 FROM mbox.community_activity_registrations reg
          WHERE reg.tenant_id=$1 AND reg.store_id=$2 AND reg.id=$5 AND reg.admission_ticket_no IS NOT NULL
        ) AS failed_hold
      FROM mbox.refunds
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND payment_id=$3::uuid
        AND ${ACTIVITY_REFUND_RESERVES_AMOUNT_SQL}
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      payment.id,
      RESERVING_REFUND_STATUSES,
      payment.activity_registration_id,
    ])
    const remainingMinor = toSafeMinor(payment.amount_minor, 'activity payment amount')
      - toSafeMinor(existing.rows[0]?.reserved_total_minor ?? 0, 'activity refund reserved amount')
    const amountMinor = input.disposition ? input.amountMinor! : remainingMinor
    if (amountMinor > remainingMinor) throw new RefundLimitError('Activity refund exceeds the remaining original payment balance')
    if (existing.rows[0]?.failed_hold) throw new ActivityServiceError('原退款正在核对或重试，请查看原案进度，暂停新申请','ACTIVITY_REFUND_REVIEW_REQUIRED',409)
    if(input.requestedByCustomerId && amountMinor!==toSafeMinor(payment.amount_minor,'activity payment amount')) throw new ActivityServiceError('原单已有退款申请，请查看处理状态，不要重复申请','ACTIVITY_REFUND_PENDING')
    if (amountMinor <= 0) throw new RefundLimitError('Activity payment has no refundable balance')
    const inserted = await this.transaction.query<RefundStoredRow>(`
      INSERT INTO mbox.refunds (
        tenant_id, store_id, payment_id, public_id, amount_minor, currency,
        status, reason, requested_by_employee_id, provider_snapshot, requested_by_customer_id, activity_disposition, activity_customer_confirmed
      ) VALUES (
        $1::uuid, $2::uuid, $3::uuid, $4, $5::bigint, $6,
        'requested', $7, $8::uuid, $9::jsonb, $10::uuid, $11, $12
      ) RETURNING ${REFUND_BASE_COLUMNS}
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      payment.id,
      input.publicId,
      amountMinor,
      payment.currency,
      input.reason.trim(),
      input.requestedByEmployeeId??null,
      JSON.stringify({ requestEvidence: input.requestEvidence ?? {}, targetKind: 'activity_registration' }),
      input.requestedByCustomerId??null,
      input.disposition??null, input.customerConfirmed===true,
    ])
    const row = inserted.rows[0]
    if (inserted.rowCount !== 1 || row === undefined) {
      throw new Error('Creating an activity refund request did not insert exactly one row')
    }
    return mapRefund({
      ...row,
      order_id: null,
      activity_registration_id: payment.activity_registration_id,
      payment_provider: payment.provider,
      payment_provider_transaction_id: payment.provider_transaction_id,
      allocations: [],
    })
  }

  async approve(refundId: string, approverEmployeeId: string, decisionReason: string): Promise<Refund> {
    const current = await this.lockRefund(refundId)
    if (current.status !== 'requested') {
      throw new RefundTransitionError(current.id, current.status, 'approved')
    }
    if (current.requested_by_employee_id === approverEmployeeId) {
      throw new RefundTransitionError(current.id, current.status, 'approved')
    }
    return this.transition(current, 'approved', approverEmployeeId, decisionReason)
  }

  async reject(refundId: string, approverEmployeeId: string, decisionReason: string): Promise<Refund> {
    const current = await this.lockRefund(refundId)
    if (current.status !== 'requested') {
      throw new RefundTransitionError(current.id, current.status, 'rejected')
    }
    if (current.requested_by_employee_id === approverEmployeeId) {
      throw new RefundTransitionError(current.id, current.status, 'rejected')
    }
    return this.transition(current, 'rejected', approverEmployeeId, decisionReason)
  }

  async beginExecution(refundId: string): Promise<Refund> {
    const current = await this.lockRefund(refundId)
    if (current.status === 'processing' && current.provider_submission_state === 'not_started') {
      return mapRefund(current)
    }
    if (current.status !== 'approved' || current.approved_by_employee_id === null) {
      throw new RefundApprovalRequiredError(current.id, current.status)
    }
    return this.transition(
      current,
      'processing',
      current.approved_by_employee_id,
      current.decision_reason ?? 'approved',
    )
  }

  async completeManualExecution(input: Readonly<CompleteManualRefundInput>): Promise<Refund> {
    const current = await this.lockRefund(input.refundId)
    if (current.payment_provider !== 'cash'
      && current.payment_provider !== 'physical_pos'
      && current.payment_provider !== 'external_manual') {
      throw new RefundCallbackMismatchError('Online-provider refunds require a verified provider callback or query')
    }
    const reference = input.receiptReference.trim() || (current.payment_provider === 'cash' ? `CASH-REFUND-${current.id}` : '')
    if (!reference) throw new RefundCallbackMismatchError('请填写原线下工具的真实退款凭证号')
    return this.completeLocked(current, {
      succeeded: input.succeeded,
      providerRefundId: reference,
      providerSnapshot: { ...input.providerSnapshot, receiptReference: reference },
    })
  }

  async completeProviderExecution(
    input: Readonly<CompleteProviderRefundInput>,
  ): Promise<RefundCompletionApplication> {
    validateProviderCompletion(input)
    const current = await this.lockRefundByPublicId(input.refundPublicId)
    verifyProviderCompletion(current, input)
    const target: RefundStatus = input.succeeded ? 'succeeded' : 'failed'
    if (current.status === target && current.provider_refund_id === input.providerRefundId) {
      return { refund: mapRefund(current), applied: false }
    }
    if (current.status === 'failed' && input.succeeded && current.activity_registration_id && input.verifiedObservationId
      && await reconcileLatePackageSuccess(this.transaction,current.id,input.verifiedObservationId,input.providerRefundId,input.refundPublicId)) {
      const refund = await this.completeLocked(current, {
        succeeded: true, providerRefundId: input.providerRefundId,
        providerSnapshot: {...input.providerSnapshot, originalFailureReference:current.provider_refund_id,
          lateSuccessObservationId:input.verifiedObservationId},
      }, 'failed')
      return {refund, applied:true}
    }
    if (current.status === 'succeeded' || current.status === 'failed') {
      throw new RefundCallbackMismatchError(
        `Refund ${current.id} terminal result conflicts with the verified provider callback`,
      )
    }
    return {
      refund: await this.completeLocked(current, {
        succeeded: input.succeeded,
        providerRefundId: input.providerRefundId,
        providerSnapshot: input.providerSnapshot,
      }),
      applied: true,
    }
  }

  private async completeLocked(
    current: RefundRow,
    input: { succeeded: boolean; providerRefundId: string; providerSnapshot?: JsonObject },
    expectedStatus: 'processing' | 'failed' = 'processing',
  ): Promise<Refund> {
    if (current.status !== expectedStatus) {
      throw new RefundTransitionError(current.id, current.status, input.succeeded ? 'succeeded' : 'failed')
    }
    if (input.providerRefundId.trim().length === 0) throw new TypeError('Refund result requires providerRefundId')
    const target: RefundStatus = input.succeeded ? 'succeeded' : 'failed'
    const updated = await this.transaction.query<RefundRow>(`
      UPDATE mbox.refunds AS r
      SET status = $4,
          provider_refund_id = $5,
          provider_snapshot = r.provider_snapshot || $6::jsonb,
          completed_at = clock_timestamp(),
          updated_at = clock_timestamp()
      FROM mbox.payments AS p
      WHERE r.tenant_id = $1::uuid
        AND r.store_id = $2::uuid
        AND r.id = $3::uuid
        AND r.status = $7
        AND p.tenant_id = r.tenant_id
        AND p.store_id = r.store_id
        AND p.id = r.payment_id
      RETURNING ${JOINED_REFUND_COLUMNS}
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      current.id,
      target,
      input.providerRefundId,
      JSON.stringify(input.providerSnapshot ?? {}), expectedStatus,
    ])
    const row = updated.rows[0]
    if (updated.rowCount !== 1 || row === undefined) {
      throw new RefundTransitionError(current.id, current.status, target)
    }
    return mapRefund(row)
  }

  async syncPaymentRefundStatus(paymentId: string): Promise<Refund['status'] | PaymentRefundStatus> {
    const payment = await this.lockPayment(paymentId)
    const totals = await this.transaction.query<{ refunded_minor: string | number }>(`
      SELECT COALESCE(SUM(amount_minor), 0)::text AS refunded_minor
      FROM mbox.refunds
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND payment_id = $3::uuid
        AND status = 'succeeded'
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, payment.id])
    const refunded = toSafeMinor(totals.rows[0]?.refunded_minor ?? 0, 'refunded total')
    const paid = toSafeMinor(payment.amount_minor, 'payment amount')
    const status: PaymentRefundStatus = refunded >= paid
      ? 'refunded'
      : refunded > 0
        ? 'partially_refunded'
        : 'succeeded'
    const updated = await this.transaction.query<{ status: PaymentRefundStatus }>(`
      UPDATE mbox.payments
      SET status = $4
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND id = $3::uuid
      RETURNING status
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, payment.id, status])
    if (updated.rowCount !== 1 || updated.rows[0] === undefined) {
      throw new Error(`Payment ${payment.id} refund status was not updated`)
    }
    return updated.rows[0].status
  }

  private async lockPayment(paymentId: string): Promise<PaymentForRefundRow> {
    const reference = await this.transaction.query<{
      prepaid_table_session_id?:string|null; order_batch_id?:string|null; payable_kind: 'order' | 'activity_registration' | 'order_batch' | 'table_prepayment'; order_id: string | null; activity_registration_id: string | null
    }>(`
      SELECT payable_kind, (to_jsonb(payments)->>'prepaid_table_session_id') AS prepaid_table_session_id, order_batch_id, order_id, activity_registration_id
      FROM mbox.payments
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND id = $3::uuid
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, paymentId])
    const target = reference.rows[0]
    if (target === undefined) throw new RefundNotFoundError(paymentId)
    await this.lockPaymentTarget(target)
    const result = await this.transaction.query<PaymentForRefundRow>(`
      SELECT id, payable_kind, (to_jsonb(payments)->>'prepaid_table_session_id') AS prepaid_table_session_id, order_batch_id, order_id, activity_registration_id,
        provider, provider_transaction_id, amount_minor, currency, status,provider_snapshot
      FROM mbox.payments
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND id = $3::uuid
      FOR UPDATE
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, paymentId])
    const row = result.rows[0]
    if (row === undefined) throw new RefundNotFoundError(paymentId)
    if (row.payable_kind !== target.payable_kind || row.order_id !== target.order_id
      || row.activity_registration_id !== target.activity_registration_id
      || (row.order_batch_id ?? null) !== (target.order_batch_id ?? null)) {
      throw new RefundLimitError('退款原付款归属已变化，请重新核对')
    }
    return row
  }

  private async lockOrderItems(orderId: string, itemIds: readonly string[]): Promise<OrderItemRow[]> {
    const result = await this.transaction.query<OrderItemRow>(`
      SELECT id, total_amount_minor, currency, status
      FROM mbox.order_items
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND order_id = $3::uuid
        AND id = ANY($4::uuid[])
      ORDER BY id
      FOR UPDATE
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, orderId, [...itemIds]])
    return result.rows
  }

  private async validateQuantityRetry(input:Readonly<RequestRefundInput>,payment:PaymentForRefundRow,allocations:readonly RefundAllocation[],amountMinor:number){
    if(input.purpose!=='return_goods')throw new RefundLimitError('退款重试必须沿用原商品申请')
    const verified=(await this.transaction.query<{valid:boolean}>(`SELECT EXISTS(
      SELECT 1 FROM mbox.refunds original
      JOIN mbox.item_after_sales_case_refunds link ON link.tenant_id=original.tenant_id AND link.store_id=original.store_id AND link.refund_id=original.id
      JOIN mbox.item_after_sales_cases target ON target.tenant_id=link.tenant_id AND target.store_id=link.store_id AND target.id=link.case_id
      WHERE original.tenant_id=$1 AND original.store_id=$2 AND original.id=$3 AND original.payment_id=$4
        AND original.requested_by_employee_id=$5 AND original.amount_minor=$6 AND original.currency=$8
        AND original.purpose='return_goods' AND target.status='approved'
        AND target.requested_by_employee_id=original.requested_by_employee_id
        AND target.decided_by_employee_id=original.approved_by_employee_id
        AND mbox.quantity_refund_retry_eligible(original.tenant_id,original.store_id,original.id)
        AND (SELECT jsonb_agg(jsonb_build_object('orderItemId',item.order_item_id,'amountMinor',item.amount_minor) ORDER BY item.order_item_id)
          FROM mbox.refund_items item WHERE item.tenant_id=original.tenant_id AND item.store_id=original.store_id AND item.refund_id=original.id)=$7::jsonb
      ) AS valid`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,input.quantityRetryOf,payment.id,input.requestedByEmployeeId,amountMinor,JSON.stringify(allocations),payment.currency])).rows[0]?.valid
    if(!verified)throw new RefundLimitError('退款重试必须匹配原审核、失败凭证和原付款金额分摊')
  }

  private async lockRefund(refundId: string): Promise<RefundRow> {
    const reference = await this.transaction.query<{
      payment_id:string; prepaid_table_session_id?:string|null; order_batch_id?:string|null; payable_kind: 'order' | 'activity_registration' | 'order_batch' | 'table_prepayment'; order_id: string | null; activity_registration_id: string | null
    }>(`
      SELECT p.id AS payment_id, p.payable_kind, (to_jsonb(p)->>'prepaid_table_session_id') AS prepaid_table_session_id, p.order_batch_id, p.order_id, p.activity_registration_id
      FROM mbox.refunds AS r
      JOIN mbox.payments AS p
        ON p.tenant_id = r.tenant_id
       AND p.store_id = r.store_id
       AND p.id = r.payment_id
      WHERE r.tenant_id = $1::uuid
        AND r.store_id = $2::uuid
        AND r.id = $3::uuid
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, refundId])
    const target = reference.rows[0]
    if (target === undefined) throw new RefundNotFoundError(refundId)
    await this.lockPaymentTarget(target)
    const result = await this.transaction.query<RefundRow>(`
      SELECT ${JOINED_REFUND_COLUMNS}
      FROM mbox.refunds AS r
      JOIN mbox.payments AS p
        ON p.tenant_id = r.tenant_id
       AND p.store_id = r.store_id
       AND p.id = r.payment_id
      WHERE r.tenant_id = $1::uuid
        AND r.store_id = $2::uuid
        AND r.id = $3::uuid
        AND p.id=$4::uuid AND p.payable_kind=$5
        AND p.order_batch_id IS NOT DISTINCT FROM $6::uuid
        AND p.order_id IS NOT DISTINCT FROM $7::uuid
        AND p.activity_registration_id IS NOT DISTINCT FROM $8::uuid
      FOR UPDATE OF r, p
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, refundId,
      target.payment_id,target.payable_kind,target.order_batch_id??null,target.order_id,target.activity_registration_id])
    const row = result.rows[0]
    if (row === undefined) throw new RefundNotFoundError(refundId)
    return row
  }

  private async lockRefundByPublicId(refundPublicId: string): Promise<RefundRow> {
    const reference = await this.transaction.query<{ id: string }>(`
      SELECT id
      FROM mbox.refunds
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND (
          public_id = $3
          OR provider_refund_id = $3
          OR merchant_refund_id = $3
        )
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, refundPublicId])
    const refundId = reference.rows[0]?.id
    if (refundId === undefined) throw new RefundNotFoundError(refundPublicId)
    return this.lockRefund(refundId)
  }

  private async lockOrder(orderId: string): Promise<void> {
    // A refund's later status projection takes this closure-fact SHARE lock.
    // Take it before the order, matching batch capture and table closure's
    // parent-first order. SHARE is sufficient: refunds do not mutate a session.
    const session = await this.transaction.query<{ id: string }>(`
      SELECT session.id FROM mbox.orders ordering
      JOIN mbox.table_sessions session
        ON (session.tenant_id,session.store_id,session.id)
          =(ordering.tenant_id,ordering.store_id,ordering.table_session_id)
      WHERE ordering.tenant_id=$1::uuid AND ordering.store_id=$2::uuid
        AND ordering.id=$3::uuid FOR SHARE OF session
    `,[this.transaction.scope.tenantId,this.transaction.scope.storeId,orderId])
    if (session.rowCount !== 1) throw new RefundNotFoundError(orderId)
    const locked = await this.transaction.query<{ id: string; table_session_id: string }>(`
      SELECT id, table_session_id
      FROM mbox.orders
      WHERE tenant_id = $1::uuid
        AND store_id = $2::uuid
        AND id = $3::uuid
      FOR UPDATE
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, orderId])
    if (locked.rowCount !== 1) throw new RefundNotFoundError(orderId)
    if (locked.rows[0]?.table_session_id !== session.rows[0]?.id) {
      throw new RefundLimitError('退款原订单桌次已变化，请重新核对原付款')
    }
  }

  private async lockPaymentTarget(target: Readonly<{
    prepaid_table_session_id?:string|null; order_batch_id?:string|null; payable_kind: 'order' | 'activity_registration' | 'order_batch' | 'table_prepayment'; order_id: string | null; activity_registration_id: string | null
  }>): Promise<void> {
    if(target.payable_kind==='table_prepayment'&&target.prepaid_table_session_id){
      const locked=await this.transaction.query('SELECT id FROM mbox.table_sessions WHERE tenant_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE',[this.transaction.scope.tenantId,this.transaction.scope.storeId,target.prepaid_table_session_id])
      if(locked.rowCount!==1)throw new RefundNotFoundError('prepayment session missing')
      return
    }
    if(target.payable_kind==='order_batch'&&target.order_batch_id){
      const session=await this.transaction.query<{id:string}>(`SELECT session.id FROM mbox.order_payment_batches batch
        JOIN mbox.table_sessions session ON (session.tenant_id,session.store_id,session.id)=(batch.tenant_id,batch.store_id,batch.table_session_id)
        WHERE batch.tenant_id=$1 AND batch.store_id=$2 AND batch.id=$3 FOR SHARE OF session`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,target.order_batch_id])
      if(session.rowCount!==1)throw new RefundNotFoundError('batch session missing')
      const orders=await this.transaction.query<{id:string;table_session_id:string}>(`SELECT o.id,o.table_session_id FROM mbox.orders o JOIN mbox.order_payment_allocations a ON a.tenant_id=o.tenant_id AND a.store_id=o.store_id AND a.order_id=o.id WHERE a.tenant_id=$1 AND a.store_id=$2 AND a.batch_id=$3 ORDER BY o.id FOR UPDATE OF o`,[this.transaction.scope.tenantId,this.transaction.scope.storeId,target.order_batch_id])
      if(!orders.rowCount)throw new RefundNotFoundError('batch allocation missing')
      if(orders.rows.some(order=>order.table_session_id!==session.rows[0]?.id)){
        throw new RefundLimitError('退款原批次存在不同桌次的订单，请重新核对原付款')
      }
      return
    }
    if (target.payable_kind === 'order' && target.order_id !== null) {
      await this.lockOrder(target.order_id)
      return
    }
    if (target.payable_kind === 'activity_registration' && target.activity_registration_id !== null) {
      const locked = await this.transaction.query(`
        SELECT id FROM mbox.community_activity_registrations
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid FOR UPDATE
      `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, target.activity_registration_id])
      if (locked.rowCount !== 1) throw new RefundNotFoundError(target.activity_registration_id)
      return
    }
    throw new RefundNotFoundError('invalid payment target')
  }

  private async transition(
    current: RefundRow,
    target: Extract<RefundStatus, 'approved' | 'rejected' | 'processing'>,
    approverEmployeeId: string,
    decisionReason: string,
  ): Promise<Refund> {
    const normalizedDecisionReason = decisionReason.trim()
    if (normalizedDecisionReason.length < 2 || normalizedDecisionReason.length > 1_000) {
      throw new TypeError('Refund decision reason must contain between 2 and 1000 characters')
    }
    const expected = target === 'processing' ? 'approved' : 'requested'
    const updated = await this.transaction.query<RefundRow>(`
      UPDATE mbox.refunds AS r
      SET status = $4,
          approved_by_employee_id = CASE
            WHEN $4 IN ('approved', 'rejected') THEN $5::uuid
            ELSE approved_by_employee_id
          END,
          decision_reason = CASE
            WHEN $4 IN ('approved', 'rejected') THEN $7
            ELSE decision_reason
          END,
          updated_at = clock_timestamp()
      FROM mbox.payments AS p
      WHERE r.tenant_id = $1::uuid
        AND r.store_id = $2::uuid
        AND r.id = $3::uuid
        AND r.status = $6
        AND p.tenant_id = r.tenant_id
        AND p.store_id = r.store_id
        AND p.id = r.payment_id
      RETURNING ${JOINED_REFUND_COLUMNS}
    `, [
      this.transaction.scope.tenantId,
      this.transaction.scope.storeId,
      current.id,
      target,
      approverEmployeeId,
      expected,
      normalizedDecisionReason,
    ])
    const row = updated.rows[0]
    if (updated.rowCount !== 1 || row === undefined) {
      throw new RefundTransitionError(current.id, current.status, target)
    }
    return mapRefund(row)
  }
}

type PaymentRefundStatus = 'succeeded' | 'partially_refunded' | 'refunded'

// Historical money commands also run while reconstructing pre-extension
// upgrade fixtures. Read the optional customer actor without requiring that
// column; current activity requests still persist and return the real actor.
const REFUND_BASE_COLUMNS = `
  id, payment_id, public_id, provider_refund_id, amount_minor, currency,
  status, reason, purpose, requested_by_employee_id,
  to_jsonb(refunds)->>'requested_by_customer_id' AS requested_by_customer_id,
  approved_by_employee_id, decision_reason,
  provider_snapshot, provider_submission_state, completed_at::text, created_at::text, updated_at::text
`

const JOINED_REFUND_COLUMNS = `
  r.id, r.payment_id, COALESCE(r.order_id,p.order_id) AS order_id, p.activity_registration_id,
  p.provider AS payment_provider,
  p.provider_transaction_id AS payment_provider_transaction_id,
  r.public_id, r.provider_refund_id, r.amount_minor, r.currency,
  r.status, r.reason, r.purpose, r.requested_by_employee_id,
  to_jsonb(r)->>'requested_by_customer_id' AS requested_by_customer_id,
  r.approved_by_employee_id, r.decision_reason,
  r.provider_snapshot, r.provider_submission_state, r.completed_at::text, r.created_at::text, r.updated_at::text,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'orderItemId', refund_item.order_item_id,
      'amountMinor', refund_item.amount_minor
    ) ORDER BY refund_item.order_item_id)
    FROM mbox.refund_items refund_item
    WHERE refund_item.tenant_id = r.tenant_id
      AND refund_item.store_id = r.store_id
      AND refund_item.refund_id = r.id
  ), '[]'::jsonb) AS allocations
`

function validateRequest(input: Readonly<RequestRefundInput>): void {
  if (input.paymentId.trim().length === 0) throw new TypeError('paymentId must not be blank')
  if (input.publicId.length < 8 || input.publicId.length > 128) {
    throw new TypeError('publicId must contain between 8 and 128 characters')
  }
  if (input.reason.trim().length === 0) throw new TypeError('refund reason must not be blank')
  if (input.requestedByEmployeeId.trim().length === 0) {
    throw new TypeError('requestedByEmployeeId must not be blank')
  }
  if (input.allocations.length === 0) {
    throw new TypeError('refund requires at least one order item allocation')
  }
}

function validateActivityRequest(input: Readonly<RequestActivityRefundInput>): void {
  if (input.paymentId.trim().length === 0) throw new TypeError('paymentId must not be blank')
  if (input.publicId.length < 8 || input.publicId.length > 128) {
    throw new TypeError('publicId must contain between 8 and 128 characters')
  }
  if (input.reason.trim().length < 2 || input.reason.trim().length > 1_000) {
    throw new TypeError('activity refund reason must contain between 2 and 1000 characters')
  }
  if (input.disposition !== undefined && !['retain_fulfillment','stop_unstarted'].includes(input.disposition)) throw new TypeError('Invalid activity refund disposition')
  if (Number(Boolean(input.requestedByEmployeeId?.trim()))+Number(Boolean(input.requestedByCustomerId?.trim()))!==1) throw new TypeError('Activity refund requires one real requester')
}

function normalizeAllocations(allocations: readonly RefundAllocation[]): RefundAllocation[] {
  const byItem = new Map<string, number>()
  for (const allocation of allocations) {
    if (allocation.orderItemId.trim().length === 0) throw new TypeError('orderItemId must not be blank')
    if (!Number.isSafeInteger(allocation.amountMinor) || allocation.amountMinor <= 0) {
      throw new TypeError('refund allocation amount must be a positive safe integer')
    }
    byItem.set(allocation.orderItemId, (byItem.get(allocation.orderItemId) ?? 0) + allocation.amountMinor)
  }
  return [...byItem.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([orderItemId, amountMinor]) => ({ orderItemId, amountMinor }))
}

function validateItems(
  items: readonly OrderItemRow[],
  allocations: readonly RefundAllocation[],
  currency: string,
  options: Readonly<{ allowCancelledItems: boolean;allowedCancelledItemIds?:readonly string[] }> = { allowCancelledItems: false },
): void {
  if (items.length !== allocations.length) {
    throw new RefundLimitError('One or more refund allocations do not belong to the payment order')
  }
  const byId = new Map(items.map((item) => [item.id, item]))
  for (const allocation of allocations) {
    const item = byId.get(allocation.orderItemId)
    if (item === undefined) throw new RefundLimitError(`Order item ${allocation.orderItemId} was not found`)
    if (item.status === 'cancelled' && !options.allowCancelledItems&&!options.allowedCancelledItemIds?.includes(item.id)) {
      throw new RefundLimitError(`Order item ${item.id} is cancelled`)
    }
    if (item.currency !== currency) throw new RefundLimitError(`Order item ${item.id} has a currency mismatch`)
  }
}

function validateRefundCapacity(
  payment: PaymentForRefundRow,
  items: readonly OrderItemRow[],
  allocations: readonly RefundAllocation[],
  amountMinor: number,
  reservedTotalValue: string | number,
  existingAllocations: readonly ExistingRefundAllocationRow[],
): void {
  const paymentAmount = toSafeMinor(payment.amount_minor, 'payment amount')
  const reservedTotal = toSafeMinor(reservedTotalValue, 'existing refund amount')
  if (reservedTotal + amountMinor > paymentAmount) {
    throw new RefundLimitError('Cumulative refunds cannot exceed the captured payment amount')
  }

  const existingByItem = new Map(existingAllocations.map((allocation) => [
    allocation.order_item_id,
    toSafeMinor(allocation.reserved_amount_minor, 'existing order item refund amount'),
  ]))
  const itemById = new Map(items.map((item) => [item.id, item]))
  for (const allocation of allocations) {
    const item = itemById.get(allocation.orderItemId)!
    const itemTotal = toSafeMinor(item.total_amount_minor, 'order item total')
    if ((existingByItem.get(item.id) ?? 0) + allocation.amountMinor > itemTotal) {
      throw new RefundLimitError(`Cumulative refund exceeds order item ${item.id} paid amount`)
    }
  }
}

function readAllocations(value: unknown): RefundAllocation[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((allocation) => {
    if (typeof allocation !== 'object' || allocation === null || Array.isArray(allocation)) return []
    const itemId = allocation.orderItemId
    const amount = allocation.amountMinor
    return typeof itemId === 'string' && typeof amount === 'number' && Number.isSafeInteger(amount)
      ? [{ orderItemId: itemId, amountMinor: amount }]
      : []
  })
}

function allocationRowToJson(row: RefundAllocationRow): JsonObject {
  return {
    orderItemId: row.order_item_id,
    amountMinor: toSafeMinor(row.amount_minor, 'refund allocation amount'),
  }
}

function mapRefund(row: RefundRow): Refund {
  return {
    ...(row.purpose?{purpose:row.purpose}:{}),
    id: row.id,
    paymentId: row.payment_id,
    orderId: row.order_id,
    activityRegistrationId: row.activity_registration_id,
    paymentProvider: row.payment_provider,
    publicId: row.public_id,
    providerRefundId: row.provider_refund_id,
    amountMinor: toSafeMinor(row.amount_minor, 'refund amount'),
    currency: row.currency,
    status: row.status,
    reason: row.reason,
    requestedByEmployeeId: row.requested_by_employee_id,
    requestedByCustomerId: row.requested_by_customer_id??null,
    approvedByEmployeeId: row.approved_by_employee_id,
    decisionReason: row.decision_reason,
    allocations: readAllocations(row.allocations),
    providerSnapshot: row.provider_snapshot,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function validateProviderCompletion(input: Readonly<CompleteProviderRefundInput>): void {
  if (input.refundPublicId.trim().length === 0) throw new TypeError('refundPublicId must not be blank')
  if (input.providerRefundId.trim().length === 0) throw new TypeError('providerRefundId must not be blank')
  if (input.originalProviderTransactionId.trim().length === 0) {
    throw new TypeError('originalProviderTransactionId must not be blank')
  }
  if (!Number.isSafeInteger(input.reportedAmountMinor) || input.reportedAmountMinor <= 0) {
    throw new TypeError('reportedAmountMinor must be a positive safe integer')
  }
  if (!/^[A-Z]{3}$/.test(input.reportedCurrency)) throw new TypeError('reportedCurrency is invalid')
}

function verifyProviderCompletion(
  refund: Readonly<RefundRow>,
  input: Readonly<CompleteProviderRefundInput>,
): void {
  if (refund.payment_provider !== input.provider) {
    throw new RefundCallbackMismatchError('Refund callback provider does not match the original payment')
  }
  if (refund.payment_provider_transaction_id !== input.originalProviderTransactionId) {
    throw new RefundCallbackMismatchError('Refund callback original transaction does not match the payment')
  }
  if (toSafeMinor(refund.amount_minor, 'refund amount') !== input.reportedAmountMinor) {
    throw new RefundCallbackMismatchError('Refund callback amount does not match the approved refund')
  }
  if (refund.currency !== input.reportedCurrency) {
    throw new RefundCallbackMismatchError('Refund callback currency does not match the approved refund')
  }
}

function toSafeMinor(value: string | number, label: string): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(parsed)) throw new RangeError(`${label} exceeds safe integer range`)
  return parsed
}
