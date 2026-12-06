import type {ActivityRefundHold} from '../../src/shared/activity-service.js'
import {ticketDiningAvailableSql} from './pending-ticket-dining.js'
import {pendingTablePaymentSql,sessionMoneySql} from './session-money-sql.js'
import {readRefundApprovalLimits} from './refund-approval-limits.js'
import {pendingTabReviewSql} from './carryover-tab-review.js'
import {carryoverDebtSql} from './carryover-debt.js'
import { bulkOrderNeedsCollectionSql, bulkOrderFinancialAttentionSql, orderCollectionBalancesSql } from './order-collection-balances-sql.js'
import {readCheckoutPoints,type CheckoutPointsView} from './checkout-points-view.js'
import {closedDebtEligibilitySql,localUnpresentedPaymentSql} from './closed-debt-recovery.js'
import {canonicalTableCode} from '../../src/shared/table-code-alias.js'
import {historyTableIdSql} from './history-table-filter.js'
import {approvedFailedRefundReservesSql,currentRefundAttemptSql,failedActivityRefundReservesSql} from './refund-attempt-sql.js'
import {settledPackageCompensationSql,packageAdmittedCountSql,packageRefundHoldSql} from './activity-package-summary-sql.js'
import {fullyWaivedQuantityItemSql,unreservedOrderExcessSql} from './quantity-late-capture-refund.js'
import type {
  CashierPaymentMethod as PaymentMethod,
  CashierPaymentProvider as PaymentProvider,
  CashierPaymentStatus as PaymentStatus,
  CashierRefundStatus as RefundStatus,
  CashierWorkbenchItem,
  CashierClosableUnpresentedPayment,
  CashierWorkbenchActivityRegistration,
  CashierWorkbenchKdsStatus,
  CashierWorkbenchKdsTask,
  CashierWorkbenchOrder,
  CashierWorkbenchPayment,
  CashierWorkbenchRefund,
  CashierWorkbenchView,
} from '../../src/shared/cashier-workbench-contracts.js'
import type { ScopedPostgresTransactionRunner, StoreScope } from './transaction-runner.js'
import {cashierCouponRefundReviewCountSql} from './checkout-coupon-refund-review-repository.js'

export interface CashierWorkbenchQueryInput {
  scope: Readonly<StoreScope>
  employeeId: string
  businessDate: string
  capabilities: readonly string[]
  query?: string
  areaId?: string
  paymentState?: 'unpaid' | 'processing' | 'completed' | 'refunded'
  activityFilter?: 'unpaid' | 'requested' | 'processing'
  limit: number
  page?:number
  collectionScope?:'workbench'|'unsettled'|'history'
  fromDate?:string
  toDate?:string
}

interface OrderRow extends Record<string, unknown> {
  carryover_collection_allowed?:boolean
  tab_review_basis?:NonNullable<CashierWorkbenchOrder['carryoverReview']>['basis']
  tab_review_pending?:boolean
  tab_review_decision?:CashierWorkbenchOrder['carryoverReviewDecision']
  matched_count?:string
  matched_due_minor?:string
  points?:CheckoutPointsView
  carryover_followups?:CashierWorkbenchOrder['carryoverFollowups']
  carryover_debt?:{eligibility:string;receivableMinor:number;reviewReason:string|null}|null
  closed_debt_eligible?:boolean
  closed_debt_pending_payment_ids?:string[]
  closable_unpresented_payments?:CashierClosableUnpresentedPayment[]
  persistent_due_minor?:string|number
  coupon_refund_review_count?:number
  uncollectible_review?:boolean
  id: string
  public_id: string
  table_code: string
  area_id: string
  area_name: string
  table_session_id: string
  table_session_status: CashierWorkbenchOrder['tableSessionStatus']
  channel: string
  status: string
  payment_status: string
  dining_review?: CashierWorkbenchOrder['ticketDiningReview']
  ticket_dining_id?: string | null
  ticket_dining_minor?: string | number | null
  collection_due_minor: string | number
  effective_amount_minor?: string | number
  total_amount_minor: string | number
  currency: string
  submitted_at: string | null
  created_at: string
  business_date: string
}

interface ItemRow extends Record<string, unknown> {
  refund_components?:CashierWorkbenchItem['refundComponents']
  product_id?: string
  unit_states?: NonNullable<CashierWorkbenchItem['ticketPortions']>['states']
  ticket_item_minor?: string | number | null
  fully_waived_quantity?:boolean
  id: string
  order_id: string
  product_name: string
  quantity: number
  total_amount_minor: string | number
  status: string
}

interface PaymentRow extends Record<string, unknown> {
  original_amount_minor?:string|number
  original_order_public_ids?:string[]
  payable_kind?:string
  unreserved_excess_minor?:string|number
  id: string
  order_id: string
  public_id: string
  provider: PaymentProvider
  method: PaymentMethod
  provider_transaction_id: string | null
  provider_action_state: CashierWorkbenchPayment['providerActionState']
  retry_released_at: string | null
  retry_release_reason: string | null
  amount_minor: string | number
  currency: string
  status: PaymentStatus
  provider_snapshot: Readonly<Record<string, unknown>>
  cancelled_after_attempt?:boolean
  succeeded_at: string | null
  created_at: string
}

interface RefundRow extends Record<string, unknown> {
  superseded?: boolean
  after_sales_case?:CashierWorkbenchRefund['afterSalesCase']
  approved_failed_amount_reserved?:boolean
  purpose?: import('../../src/shared/refund-purpose.js').RefundPurpose|null
  order_id?:string
  id: string
  payment_id: string
  public_id: string
  provider_refund_id: string | null
  amount_minor: string | number
  currency: string
  status: RefundStatus
  provider_submission_state: 'not_started' | 'submitting' | 'submitted' | 'manual_review'
  reason: string
  requested_by_employee_id: string
  requested_by_employee_name: string
  approved_by_employee_id: string | null
  approved_by_employee_name: string | null
  decision_reason: string | null
  receipt_reference: string | null
  completed_at: string | null
  created_at: string
}

interface RefundAllocationRow extends Record<string, unknown> {
  refund_id: string
  order_item_id: string
  amount_minor: string | number
}

interface KdsTaskRow extends Record<string, unknown> {
  id: string
  order_item_id: string
  refundable_order_item_id: string
  station_code: 'bar' | 'kitchen'
  status: CashierWorkbenchKdsStatus
  quantity: number
}

interface SettlementExceptionRow extends Record<string, unknown> {
  order_id: string
  reason_code: 'manager_comp' | 'uncollectible' | 'test_cleanup' | 'automatic_cutoff' | 'customer_left'
  settled_amount_minor: string | number
  occurred_at: string
  reason_note?: string
  employee_name?: string|null
}

interface RecollectionAuthorizationRow extends Record<string, unknown> {
  id: string
  order_id: string
  amount_minor: string | number
  expires_at: string
}

interface ActivityRegistrationRow extends Record<string, unknown> {
  reserved_seats: number
  compensation_retries: CashierWorkbenchActivityRegistration['compensationRetries'] | null
  refund_hold: ActivityRefundHold | null
  admitted_count: number | null
  compensation_minor: string | number | null
  admission_ticket_no: string | null
  cash_ticket_pending: boolean
  cash_ticket_due_at: string | null
  service_version: number
  service_refund_disposition: 'retain_fulfillment' | 'stop_unstarted' | null
  activity_refund_reserved_minor: string | number
  refund_activity_disposition: 'retain_fulfillment' | 'stop_unstarted' | null
  refund_activity_customer_confirmed: boolean
  id: string
  public_id: string
  activity_public_id: string
  activity_title: string
  starts_at: string
  party_size: number
  status: string
  payment_status: string
  amount_due_minor: string | number
  paid_amount_minor: string | number
  currency: string
  payment_id: string | null
  payment_public_id: string | null
  payment_provider: PaymentProvider | null
  payment_method: PaymentMethod | null
  payment_provider_transaction_id: string | null
  payment_provider_action_state: CashierWorkbenchPayment['providerActionState']
  payment_retry_released_at: string | null
  payment_retry_release_reason: string | null
  payment_amount_minor: string | number | null
  payment_currency: string | null
  payment_status_value: PaymentStatus | null
  payment_succeeded_at: string | null
  payment_created_at: string | null
  refund_id: string | null
  refund_ticket_no: string | null
  refund_public_id: string | null
  refund_provider_refund_id: string | null
  refund_amount_minor: string | number | null
  refund_currency: string | null
  refund_status: RefundStatus | null
  refund_provider_submission_state: CashierWorkbenchRefund['providerSubmissionState'] | null
  refund_reason: string | null
  refund_requested_by_customer_id?: string | null
  refund_requested_by_employee_id: string | null
  refund_requested_by_employee_name: string | null
  refund_approved_by_employee_id: string | null
  refund_approved_by_employee_name: string | null
  refund_decision_reason: string | null
  refund_receipt_reference: string | null
  refund_completed_at: string | null
  refund_created_at: string | null
  recollection_authorization_id: string | null
  recollection_authorization_amount_minor: string | number | null
  recollection_authorization_expires_at: string | null
  late_success_payments: unknown
}

const CAPTURED_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'succeeded',
  'partially_refunded',
  'refunded',
]
const RESERVING_REFUND_STATUSES: readonly RefundStatus[] = [
  'requested',
  'approved',
  'processing',
  'succeeded',
]
const WORKBENCH_CAPABILITIES = [
  'payment.history.collect',
  'reconciliation.view',
  'reconciliation.manage',
  'payment.settlement.view',
  'payment.manual.cash.record',
  'payment.manual.pos.record',
  'payment.manual.external.record',
  'refund.request',
  'refund.approve',
  'refund.execute',
  'payment.recollect.authorize',
  'community.activity.cashier',
  'business_day.close',
] as const

const STORE_WIDE_WORKBENCH_CAPABILITIES = [
  'reconciliation.view',
  'reconciliation.manage',
  'payment.settlement.view',
  'payment.collect.all_tables',
  'refund.approve',
  'refund.execute',
  'business_day.close',
] as const

export class PostgresCashierWorkbenchQuery {
  constructor(private readonly transactions: Pick<ScopedPostgresTransactionRunner,'run'>) {}

  get(input: Readonly<CashierWorkbenchQueryInput>): Promise<CashierWorkbenchView> {
    validateInput(input)
    const normalizedQuery = input.query?.trim() ?? ''
    const searchedAmountMinor = parseAmountSearchMinor(normalizedQuery)
    const canViewStoreWide = STORE_WIDE_WORKBENCH_CAPABILITIES.some((capability) =>
      input.capabilities.includes(capability),
    )
    const byTicketNumber=/^[a-z][0-9]{6}$/i.test(normalizedQuery)
    const canUseActivityCashier = input.capabilities.includes('community.activity.cashier')
      && ((input.collectionScope??'workbench')==='workbench' || byTicketNumber)
    return this.transactions.run(input.scope, async (transaction) => {
      // Statistics refreshes can push this RLS-heavy interactive read above
      // JIT's cost threshold, spending seconds compiling a millisecond query.
      // SET LOCAL restores pooled connections on both commit and rollback.
      await transaction.query('SET LOCAL jit = off')
      const refundApprovalLimits=input.capabilities.includes('refund.approve')?await readRefundApprovalLimits(transaction,input.employeeId):{}
      const schema=(await transaction.query<{present:boolean;direct:boolean;ticket_dining:boolean;dining_attention:boolean}>(`SELECT to_regclass('mbox.order_carryover_reviews') IS NOT NULL AS present, to_regprocedure('mbox.employee_can_collect_carryover(uuid,uuid,uuid,uuid)') IS NOT NULL AS direct, ${ticketDiningAvailableSql} AS ticket_dining, to_regprocedure('mbox.ticket_dining_attention(uuid,uuid,uuid[])') IS NOT NULL AS dining_attention`)).rows[0]
      const ticketDiningAvailable=schema?.ticket_dining===true
      const reviewSchema=schema?.present===true
      const directCollectionSchema=schema?.direct===true
      const pendingReview=reviewSchema?pendingTabReviewSql('orders'):'false'
      const tabReviewBasis=reviewSchema ? "CASE WHEN session.status='closed' AND orders.status='cancelled' AND orders.channel='staff_assisted' AND orders.settlement_mode='table_tab' THEN mbox.carryover_tab_review_basis(orders.tenant_id,orders.store_id,orders.id) END" : 'NULL::jsonb'
      const scopedLookup = Boolean(normalizedQuery || input.areaId || input.fromDate || input.toDate)
      const lookupOrders = `
        table_filter AS (SELECT ${historyTableIdSql('$4','$11')} AS id),
        lookup_orders AS MATERIALIZED (
          SELECT orders.id FROM mbox.orders orders
          JOIN mbox.table_sessions session ON (session.tenant_id,session.store_id,session.id)=(orders.tenant_id,orders.store_id,orders.table_session_id)
          JOIN mbox.tables table_row ON (table_row.tenant_id,table_row.store_id,table_row.id)=(session.tenant_id,session.store_id,session.table_id)
          JOIN mbox.areas area ON (area.tenant_id,area.store_id,area.id)=(table_row.tenant_id,table_row.store_id,table_row.area_id)
          CROSS JOIN table_filter
          WHERE orders.tenant_id=$1 AND orders.store_id=$2 AND orders.status<>'draft'
            AND ($8::uuid IS NULL OR area.id=$8::uuid)
            AND ($15::date IS NULL OR orders.business_date >= $15::date)
            AND ($16::date IS NULL OR orders.business_date <= $16::date)
            AND ($4::text = '' OR CASE WHEN table_filter.id IS NOT NULL THEN table_row.id=table_filter.id
            ELSE orders.public_id ILIKE '%' || $4 || '%'
            OR orders.table_session_id::text=$4
            OR table_row.code ILIKE '%' || $4 || '%'
            OR area.name ILIKE '%' || $4 || '%'
            OR ($10::bigint IS NOT NULL AND orders.total_amount_minor=$10::bigint)
            OR orders.id IN (
              SELECT searched_payment.order_id FROM mbox.order_payment_facts AS searched_payment
              WHERE searched_payment.tenant_id = $1 AND searched_payment.store_id = $2
                AND (
                  searched_payment.public_id ILIKE '%' || $4 || '%'
                  OR searched_payment.provider_transaction_id ILIKE '%' || $4 || '%'
                )
            )
            OR orders.id IN (
              SELECT searched_refund_payment.order_id
              FROM mbox.refunds AS searched_refund
              JOIN mbox.order_payment_facts AS searched_refund_payment
                ON searched_refund_payment.tenant_id = searched_refund.tenant_id
               AND searched_refund_payment.store_id = searched_refund.store_id
               AND searched_refund_payment.id = searched_refund.payment_id AND (searched_refund.order_id=searched_refund_payment.order_id OR (searched_refund.order_id IS NULL AND searched_refund_payment.payable_kind='order'))
              WHERE searched_refund.tenant_id = $1 AND searched_refund.store_id = $2
                AND (
                  searched_refund.public_id ILIKE '%' || $4 || '%'
                  OR searched_refund.provider_refund_id ILIKE '%' || $4 || '%'
                )
            )
            END)
        ),`
      const orderQuery = `
        WITH ${lookupOrders} ${orderCollectionBalancesSql(scopedLookup ? 'lookup' : 'store')}, cashier_recent_captured_orders AS MATERIALIZED (
          -- Read the shared payment facts once. Repeating this union for every
          -- settled historical order makes queue reads grow with old receipts.
          SELECT DISTINCT recent_captured.order_id FROM mbox.order_payment_facts recent_captured
          WHERE recent_captured.tenant_id=$1::uuid AND recent_captured.store_id=$2::uuid
            AND recent_captured.status IN ('succeeded','partially_refunded','refunded')
            AND recent_captured.succeeded_at>=clock_timestamp()-INTERVAL '6 hours'
            ${scopedLookup ? 'AND recent_captured.order_id IN (SELECT id FROM lookup_orders)' : ''}
        ), cashier_pending_refund_orders AS MATERIALIZED (
          SELECT DISTINCT carryover_payment.order_id FROM mbox.refunds carryover_refund
          JOIN LATERAL (
            SELECT payment.order_id FROM mbox.order_payment_facts payment
            WHERE (payment.tenant_id,payment.store_id,payment.id)=(carryover_refund.tenant_id,carryover_refund.store_id,carryover_refund.payment_id)
              AND (carryover_refund.order_id=payment.order_id OR (carryover_refund.order_id IS NULL AND payment.payable_kind='order')) OFFSET 0
          ) carryover_payment ON true
          WHERE carryover_refund.tenant_id=$1 AND carryover_refund.store_id=$2
            AND carryover_refund.status IN ('requested','approved','processing','failed')
            AND ${currentRefundAttemptSql('carryover_refund')}
        ), dining_reviews AS MATERIALIZED (
          ${schema?.dining_attention ? `SELECT DISTINCT ON(order_id) order_id,
            jsonb_build_object('ticket',ticket,'step',step,'previousMinor',previous_minor,'currentMinor',current_minor) AS review
            FROM mbox.ticket_dining_collection_attention($1,$2,NULL)
            ORDER BY order_id,CASE step WHEN 'details_missing' THEN 0 WHEN 'amount_changed' THEN 1 ELSE 2 END,case_id`
          : 'SELECT NULL::uuid AS order_id,NULL::jsonb AS review WHERE false'}
        )
        SELECT orders.id, orders.public_id, table_row.code AS table_code,
          area.id AS area_id,area.name AS area_name,
          session.id AS table_session_id, session.status AS table_session_status,
          orders.channel, orders.status, orders.payment_status,
          ${tabReviewBasis} AS tab_review_basis,
          ${directCollectionSchema?"CASE WHEN session.status='closed' THEN mbox.employee_can_collect_carryover(orders.tenant_id,orders.store_id,$6::uuid,orders.id) ELSE false END":'NULL::boolean'} AS carryover_collection_allowed,
          ${pendingReview} AS tab_review_pending,
          exception_review.eligible AS uncollectible_review,
          ${reviewSchema ? `(SELECT jsonb_build_object('amountMinor',decision.amount_minor,'reason',decision.reason,'createdAt',decision.created_at,'employeeName',employee.display_name)
            FROM mbox.order_carryover_review_decisions decision
            LEFT JOIN mbox.employees employee ON (employee.tenant_id,employee.store_id,employee.id)=(decision.tenant_id,decision.store_id,decision.employee_id)
            WHERE (decision.tenant_id,decision.store_id,decision.order_id)=(orders.tenant_id,orders.store_id,orders.id))` : 'NULL::jsonb'} AS tab_review_decision,
          count(*) OVER()::text AS matched_count,sum(CASE WHEN dr.order_id IS NULL THEN orders.amount ELSE 0 END) OVER()::text AS matched_due_minor,
          (SELECT jsonb_build_object('eligibility',mbox.carryover_collection_eligibility(d.tenant_id,d.store_id,d.order_id),'receivableMinor',d.receivable_minor,'reviewReason',COALESCE(d.review_reason,'存在退款或关桌后金额调整，请核对原单及实收后处理')) FROM mbox.order_carryover_debts d WHERE (d.tenant_id,d.store_id,d.order_id)=(orders.tenant_id,orders.store_id,orders.id)) AS carryover_debt,
          CASE WHEN session.status='closed' THEN ${closedDebtEligibilitySql()} ELSE false END AS closed_debt_eligible,
          CASE WHEN session.status='closed' THEN ARRAY(SELECT payment.id FROM mbox.order_payment_facts payment WHERE (payment.tenant_id,payment.store_id,payment.order_id)=(orders.tenant_id,orders.store_id,orders.id)
            AND (payment.status IN ('created','pending') OR EXISTS(SELECT 1 FROM mbox.verified_provider_observations observation WHERE (observation.tenant_id,observation.store_id,observation.payment_id)=(payment.tenant_id,payment.store_id,payment.id)
              AND observation.observed_status='payment_succeeded' AND observation.consumed_at IS NULL))) END AS closed_debt_pending_payment_ids,
          COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'paymentId',payment.id,'payableKind',payment.payable_kind,
            'totalAmountMinor',payment.amount_minor,'currency',payment.currency,
            'orderIds',CASE WHEN payment.payable_kind='order' THEN jsonb_build_array(orders.id) ELSE (
              SELECT jsonb_agg(allocation.order_id ORDER BY allocation.position)
              FROM mbox.order_payment_allocations allocation
              WHERE (allocation.tenant_id,allocation.store_id,allocation.batch_id)=(payment.tenant_id,payment.store_id,payment.order_batch_id)) END,
            'orderPublicIds',CASE WHEN payment.payable_kind='order' THEN jsonb_build_array(orders.public_id) ELSE (
              SELECT jsonb_agg(original.public_id ORDER BY allocation.position)
              FROM mbox.order_payment_allocations allocation
              JOIN mbox.orders original ON (original.tenant_id,original.store_id,original.id)=(allocation.tenant_id,allocation.store_id,allocation.order_id)
              WHERE (allocation.tenant_id,allocation.store_id,allocation.batch_id)=(payment.tenant_id,payment.store_id,payment.order_batch_id)) END
            ) ORDER BY payment.id)
            FROM mbox.order_payment_facts fact
            -- Keep this lookup keyed to the selected order's payment fact. Under
            -- RLS, flattening the join can repeatedly scan all historical
            -- payments for every closed session in the cashier queue.
            JOIN LATERAL (SELECT payment.* FROM mbox.payments payment
              WHERE (payment.tenant_id,payment.store_id,payment.id)=(fact.tenant_id,fact.store_id,fact.id)
              OFFSET 0) payment ON true
            WHERE (fact.tenant_id,fact.store_id,fact.order_id)=(orders.tenant_id,orders.store_id,orders.id)
              AND session.status='closed' AND ${localUnpresentedPaymentSql()}
          ),'[]'::jsonb) AS closable_unpresented_payments,
          dr.review AS dining_review,dining.id AS ticket_dining_id,dining.amount_minor AS ticket_dining_minor,
          orders.amount AS persistent_due_minor,
          orders.total_amount_minor, orders.effective_minor AS effective_amount_minor, orders.currency,
          CASE WHEN ${carryoverDebtSql('orders')} THEN orders.amount
            ELSE mbox.order_collection_due_amount_for_mode(orders.tenant_id,orders.store_id,orders.id,true) END AS collection_due_minor,
          orders.submitted_at::text, orders.created_at::text,
          orders.business_date::text,${cashierCouponRefundReviewCountSql} AS coupon_refund_review_count
        FROM collection_balances AS orders
        LEFT JOIN dining_reviews dr ON dr.order_id=orders.id
        LEFT JOIN LATERAL ${ticketDiningAvailable?'mbox.ticket_pending_dining(orders.tenant_id,orders.store_id,orders.id)':'(SELECT NULL::uuid AS id,NULL::bigint AS amount_minor WHERE false)'} dining ON true
        -- Materialized balances can have very different cardinality across stores.
        -- Keep the visit lookup keyed so an underestimated queue cannot rescan
        -- every table and visit for each matching order.
        JOIN LATERAL (
          SELECT visit.id, visit.status, visit.table_id, visit.closed_at
          FROM mbox.table_sessions visit
          WHERE (visit.tenant_id,visit.store_id,visit.id)=($1,$2,orders.table_session_id)
          OFFSET 0
        ) session ON true
        JOIN LATERAL (
          SELECT t.id,t.code,t.area_id FROM mbox.tables t
          WHERE (t.tenant_id,t.store_id,t.id)=($1,$2,session.table_id) OFFSET 0
        ) table_row ON true
        JOIN mbox.areas area ON (area.tenant_id,area.store_id,area.id)=($1,$2,table_row.area_id)
        CROSS JOIN LATERAL (SELECT CASE WHEN orders.business_date<$3::date AND session.status='closed'
          AND orders.status='cancelled' AND orders.payment_status='unpaid'
          AND orders.amount>0 AND orders.amount=orders.delivered_minor
          AND orders.carryover_eligibility IS NULL AND orders.adjustment_count=0
          AND orders.effective_minor=orders.total_amount_minor AND orders.received_minor=0
          THEN NOT EXISTS (SELECT 1 FROM mbox.order_items item
            WHERE (item.tenant_id,item.store_id,item.order_id)=(orders.tenant_id,orders.store_id,orders.id)
              AND item.status NOT IN ('delivered','cancelled'))
          AND NOT EXISTS (SELECT 1 FROM mbox.order_payment_facts payment
            WHERE (payment.tenant_id,payment.store_id,payment.order_id)=(orders.tenant_id,orders.store_id,orders.id))
          AND NOT EXISTS (SELECT 1 FROM mbox.order_refund_facts refund
            WHERE (refund.tenant_id,refund.store_id,refund.order_id)=(orders.tenant_id,orders.store_id,orders.id))
          ELSE false END AS eligible OFFSET 0) exception_review
        WHERE orders.tenant_id = $1::uuid
          AND orders.store_id = $2::uuid
          AND (
            $13::text IN('unsettled','history') OR orders.business_date = $3::date
            -- Explicit lookup/status filtering is global across earlier
            -- business days, while the routine queue below contains
            -- unresolved work only.
            OR (($4::text <> '' OR $9::text IS NOT NULL)
              AND orders.business_date < $3::date)
            OR (orders.business_date < $3::date AND (
              dr.order_id IS NOT NULL OR ${pendingReview} OR exception_review.eligible OR ${bulkOrderFinancialAttentionSql('orders')} OR
              ${cashierCouponRefundReviewCountSql}>0 OR
              ${bulkOrderNeedsCollectionSql('orders')}
              -- Keep a just-collected carryover visible long enough for the
              -- cashier to verify it on this or another terminal. Older
              -- terminal history remains in the dedicated history search.
              OR EXISTS (
                SELECT 1 FROM cashier_recent_captured_orders recent_captured
                WHERE recent_captured.order_id=orders.id
              )
              OR EXISTS (SELECT 1 FROM cashier_pending_refund_orders pending_refund WHERE pending_refund.order_id=orders.id)
            ))
          )
          AND orders.status <> 'draft'
          -- Cancelled guest self-checkouts never become a cashier work item
          -- unless the provider later proves money was captured.  That rare
          -- late capture is intentionally retained here for refund handling.
          AND (
            orders.status <> 'cancelled'
            OR dr.order_id IS NOT NULL OR $13::text='history' OR ${carryoverDebtSql('orders')} OR ${pendingReview} OR exception_review.eligible
            OR ($4::text<>'' AND orders.channel='staff_assisted' AND orders.settlement_mode='table_tab')
            OR EXISTS (
              SELECT 1 FROM mbox.order_payment_facts abandoned_payment
              WHERE abandoned_payment.tenant_id=orders.tenant_id
                AND abandoned_payment.store_id=orders.store_id
                AND abandoned_payment.order_id=orders.id
                AND abandoned_payment.status IN ('succeeded','partially_refunded','refunded')
            )
          )
          AND EXISTS (
            SELECT 1 FROM mbox.employees AS workbench_employee
            WHERE workbench_employee.tenant_id=$1
              AND workbench_employee.store_id=$2
              AND workbench_employee.id=$6::uuid
              AND workbench_employee.status='active'
          )
          AND (
            $7::boolean
            OR ($12::boolean AND (${carryoverDebtSql('orders')} OR (${tabReviewBasis}) IS NOT NULL))
            OR EXISTS (
              SELECT 1 FROM mbox.table_assignments AS workbench_assignment
              WHERE workbench_assignment.tenant_id=$1
                AND workbench_assignment.store_id=$2
                AND workbench_assignment.table_id=session.table_id
                AND workbench_assignment.employee_id=$6::uuid
                AND workbench_assignment.assignment_type IN ('primary','backup')
                AND workbench_assignment.starts_at<=clock_timestamp()
                AND (workbench_assignment.ends_at IS NULL
                  OR workbench_assignment.ends_at>clock_timestamp())
            )
          )
          AND (
            $9::text IS NULL
            OR ($9='unpaid' AND (${bulkOrderNeedsCollectionSql('orders')} OR ${pendingReview} OR (${tabReviewBasis}) IS NOT NULL OR exception_review.eligible))
            OR ($9='processing' AND EXISTS (SELECT 1 FROM mbox.order_payment_facts p
                WHERE (p.tenant_id,p.store_id,p.order_id)=(orders.tenant_id,orders.store_id,orders.id)
                  AND ${pendingTablePaymentSql}))
            OR ($9='completed' AND (orders.payment_status='paid'
              OR (orders.total_amount_minor=0 AND orders.status NOT IN ('draft','cancelled'))))
            OR ($9='refunded' AND orders.payment_status IN ('partially_refunded','refunded'))
          )
          -- When staff explicitly check a channel attempt, keep its original
          -- visible even if another receipt already covered the order.
          AND ($13::text<>'unsettled' OR $9::text='processing'
            OR dr.order_id IS NOT NULL OR ${bulkOrderNeedsCollectionSql('orders')} OR ${pendingReview} OR exception_review.eligible)
        ORDER BY ${bulkOrderNeedsCollectionSql('orders')} DESC,
          (orders.id IN (SELECT order_id FROM cashier_recent_captured_orders)) DESC,
          (orders.business_date = $3::date) DESC,
          COALESCE(orders.submitted_at, orders.created_at) DESC, orders.id DESC
        LIMIT $5 OFFSET $14
      `
      const orderParams = [
        input.scope.tenantId,
        input.scope.storeId,
        input.businessDate,
        normalizedQuery,
        input.limit,
        input.employeeId,
        canViewStoreWide,
        input.areaId ?? null,
        input.paymentState ?? null,
        searchedAmountMinor,
        canonicalTableCode(normalizedQuery),
        input.capabilities.includes('payment.history.collect'),
        input.collectionScope??'workbench',(input.page??0)*input.limit,input.fromDate??null,input.toDate??null,
      ]
      const orderResult=await transaction.query<OrderRow>(orderQuery,orderParams)
      const totals=orderResult.rows[0]??((input.page??0)>0?(await transaction.query<OrderRow>(orderQuery,orderParams.map((value,index)=>index===4?1:index===13?0:value))).rows[0]:undefined)
      const activityResult = canUseActivityCashier
        ? await transaction.query<ActivityRegistrationRow>(`
            SELECT registration.id,registration.public_id,registration.admission_ticket_no,registration.service_version,
              (registration.requested_payment_method='cash' AND registration.service_version=4 AND registration.payment_status='pending') AS cash_ticket_pending,
              registration.payment_due_at::text AS cash_ticket_due_at,registration.service_refund_disposition,
              ${settledPackageCompensationSql} AS compensation_minor,registration.reserved_seats,
              ${packageAdmittedCountSql} AS admitted_count,${packageRefundHoldSql} AS refund_hold,
              CASE WHEN registration.admission_ticket_no IS NOT NULL THEN (
                SELECT jsonb_agg(jsonb_build_object('id',r.id,'publicId',r.public_id,'status',r.status,'amountMinor',r.amount_minor,
                  'lateSuccess',r.status='succeeded' AND r.provider_snapshot ? 'lateSuccessObservationId',
                  'submissionState',r.provider_submission_state,'merchantRefundId',r.merchant_refund_id,
                  'providerReference',r.provider_refund_id,'previousPublicId',prior.public_id,'evidence',r.ticket_retry_evidence,
                  'canRetry',CASE WHEN r.status='failed' THEN mbox.package_refund_failure_verified(r.tenant_id,r.store_id,r.id) ELSE false END)
                  ORDER BY (r.status='succeeded' AND r.provider_snapshot ? 'lateSuccessObservationId') DESC,r.created_at DESC,r.id)
                FROM mbox.refunds r LEFT JOIN mbox.refunds prior
                  ON (prior.tenant_id,prior.store_id,prior.id)=(r.tenant_id,r.store_id,r.ticket_retry_of)
                WHERE (r.tenant_id,r.store_id,r.payment_id)=(registration.tenant_id,registration.store_id,registration.payment_id)
                  AND r.activity_disposition IS NOT NULL AND (
                    (r.status='succeeded' AND r.provider_snapshot ? 'lateSuccessObservationId') OR
                    ((r.status='failed' OR r.ticket_retry_of IS NOT NULL) AND r.status<>'cancelled'
                      AND NOT EXISTS (SELECT 1 FROM mbox.refunds successor WHERE successor.ticket_retry_of=r.id)))
              ) END AS compensation_retries,
              (SELECT COALESCE(SUM(reserved.amount_minor),0) FROM mbox.refunds reserved
               WHERE (reserved.tenant_id,reserved.store_id,reserved.payment_id)=(registration.tenant_id,registration.store_id,registration.payment_id)
                AND (reserved.status IN('requested','approved','processing','succeeded') OR ${failedActivityRefundReservesSql('reserved')})) AS activity_refund_reserved_minor,
              refund.activity_disposition AS refund_activity_disposition,refund.activity_customer_confirmed AS refund_activity_customer_confirmed,
              activity.public_id AS activity_public_id,activity.title AS activity_title,
              activity.starts_at::text,registration.party_size,registration.status,registration.payment_status,
              registration.amount_due_minor,registration.paid_amount_minor,registration.currency,
              payment.id AS payment_id,payment.public_id AS payment_public_id,
              payment.provider AS payment_provider,payment.method AS payment_method,
              payment.provider_transaction_id AS payment_provider_transaction_id,
              provider_action.state AS payment_provider_action_state,
              payment.retry_released_at::text AS payment_retry_released_at,
              payment.retry_release_reason AS payment_retry_release_reason,
              payment.amount_minor AS payment_amount_minor,payment.currency AS payment_currency,
              payment.status AS payment_status_value,payment.succeeded_at::text AS payment_succeeded_at,
              payment.created_at::text AS payment_created_at,
              refund.id AS refund_id,refund.public_id AS refund_public_id,refund.ticket_no AS refund_ticket_no,
              refund.provider_refund_id AS refund_provider_refund_id,refund.amount_minor AS refund_amount_minor,
              refund.currency AS refund_currency,refund.status AS refund_status,
              refund.provider_submission_state AS refund_provider_submission_state,refund.reason AS refund_reason,
              refund.requested_by_employee_id AS refund_requested_by_employee_id,
              refund.requested_by_customer_id AS refund_requested_by_customer_id,
              requester.display_name AS refund_requested_by_employee_name,
              refund.approved_by_employee_id AS refund_approved_by_employee_id,
              approver.display_name AS refund_approved_by_employee_name,
              refund.decision_reason AS refund_decision_reason,
              NULLIF(refund.provider_snapshot ->> 'receiptReference','') AS refund_receipt_reference,
              refund.completed_at::text AS refund_completed_at,refund.created_at::text AS refund_created_at,
              recollection.id AS recollection_authorization_id,
              recollection.amount_minor AS recollection_authorization_amount_minor,
              recollection.expires_at::text AS recollection_authorization_expires_at,
              late_payments.payments AS late_success_payments
            FROM mbox.community_activity_registrations registration
            JOIN mbox.community_activities activity
              ON activity.tenant_id=registration.tenant_id AND activity.store_id=registration.store_id
             AND activity.id=registration.activity_id
            LEFT JOIN mbox.payments payment
              ON payment.tenant_id=registration.tenant_id AND payment.store_id=registration.store_id
             AND payment.id=registration.payment_id
            LEFT JOIN mbox.payment_provider_actions provider_action
              ON provider_action.tenant_id=payment.tenant_id AND provider_action.store_id=payment.store_id
             AND provider_action.payment_id=payment.id
            LEFT JOIN LATERAL (
              SELECT candidate.*,issued.ticket_no FROM mbox.refunds candidate
              LEFT JOIN mbox.table_ticket_refund_requests ticket_case
                ON (ticket_case.tenant_id,ticket_case.store_id,ticket_case.refund_id)=(candidate.tenant_id,candidate.store_id,candidate.id)
              LEFT JOIN mbox.table_tickets issued
                ON (issued.tenant_id,issued.store_id,issued.id,issued.registration_id)=(candidate.tenant_id,candidate.store_id,ticket_case.ticket_id,registration.id)
              WHERE candidate.tenant_id=registration.tenant_id AND candidate.store_id=registration.store_id
                AND candidate.payment_id=registration.payment_id
                ${byTicketNumber ? 'AND (registration.admission_ticket_no=upper($4) OR issued.ticket_no=upper($4))' : ''}
              ORDER BY candidate.created_at DESC,candidate.id DESC LIMIT 1
            ) refund ON true
            LEFT JOIN mbox.employees requester
              ON requester.tenant_id=refund.tenant_id AND requester.store_id=refund.store_id
             AND requester.id=refund.requested_by_employee_id
            LEFT JOIN mbox.employees approver
              ON approver.tenant_id=refund.tenant_id AND approver.store_id=refund.store_id
             AND approver.id=refund.approved_by_employee_id
            LEFT JOIN LATERAL (
              SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'publicId',candidate.public_id,
                'amountMinor',candidate.amount_minor,
                'remainingRefundableMinor',candidate.remaining_refundable_minor,
                'currency',candidate.currency,
                'succeededAt',candidate.succeeded_at,
                'refundStatus',candidate.refund_status,
                'payment',jsonb_build_object(
                  'id',candidate.id,'publicId',candidate.public_id,'provider',candidate.provider,'method',candidate.method,
                  'providerTransactionId',candidate.provider_transaction_id,'providerActionState',NULL,
                  'retryReleasedAt',candidate.retry_released_at,'retryReleaseReason',candidate.retry_release_reason,
                  'amountMinor',candidate.amount_minor,'currency',candidate.currency,'status',candidate.status,
                  'succeededAt',candidate.succeeded_at,'createdAt',candidate.created_at,
                  'reservedRefundAmountMinor',candidate.reserved_refund_minor,
                  'remainingRefundableMinor',GREATEST(0,candidate.amount_minor-candidate.reserved_refund_minor),
                  'refundableItems','[]'::jsonb,'refunds',candidate.refunds
                )
              ) ORDER BY candidate.succeeded_at DESC,candidate.created_at DESC,candidate.id DESC),'[]'::jsonb) AS payments
              FROM (
                SELECT candidate.id,candidate.public_id,candidate.amount_minor,candidate.currency,
                  candidate.provider,candidate.method,candidate.provider_transaction_id,candidate.status,
                  candidate.retry_released_at::text,candidate.retry_release_reason,
                  (SELECT COALESCE(SUM(r.amount_minor),0) FROM mbox.refunds r
                    WHERE r.tenant_id=candidate.tenant_id AND r.store_id=candidate.store_id AND r.payment_id=candidate.id
                      AND r.status IN ('requested','approved','processing','succeeded')) AS reserved_refund_minor,
                  COALESCE((SELECT jsonb_build_array(jsonb_build_object(
                    'id',r.id,'publicId',r.public_id,'paymentId',r.payment_id,'providerRefundId',r.provider_refund_id,
                    'amountMinor',r.amount_minor,'currency',r.currency,'status',r.status,'providerSubmissionState',r.provider_submission_state,
                    'reason',r.reason,'requestedByEmployeeId',r.requested_by_employee_id,'requestedByCustomerId',r.requested_by_customer_id,'requestedByEmployeeName',CASE WHEN r.requested_by_customer_id IS NOT NULL THEN '顾客本人' ELSE COALESCE(e.display_name,'已离职员工') END,
                    'approvedByEmployeeId',r.approved_by_employee_id,'approvedByEmployeeName',NULL,'decisionReason',r.decision_reason,
                    'receiptReference',NULLIF(r.provider_snapshot->>'receiptReference',''),'completedAt',r.completed_at::text,'createdAt',r.created_at::text,'allocations','[]'::jsonb
                  )) FROM mbox.refunds r LEFT JOIN mbox.employees e ON e.tenant_id=r.tenant_id AND e.store_id=r.store_id AND e.id=r.requested_by_employee_id
                    WHERE r.tenant_id=candidate.tenant_id AND r.store_id=candidate.store_id AND r.payment_id=candidate.id
                    ORDER BY r.created_at DESC,r.id DESC LIMIT 1),'[]'::jsonb) AS refunds,
                  candidate.succeeded_at::text AS succeeded_at,candidate.created_at,
                  candidate.amount_minor-COALESCE((
                    SELECT SUM(succeeded_refund.amount_minor)
                    FROM mbox.refunds succeeded_refund
                    WHERE succeeded_refund.tenant_id=candidate.tenant_id
                      AND succeeded_refund.store_id=candidate.store_id
                      AND succeeded_refund.payment_id=candidate.id
                      AND succeeded_refund.status='succeeded'
                  ),0) AS remaining_refundable_minor,
                  (
                    SELECT latest_refund.status
                    FROM mbox.refunds latest_refund
                    WHERE latest_refund.tenant_id=candidate.tenant_id
                      AND latest_refund.store_id=candidate.store_id
                      AND latest_refund.payment_id=candidate.id
                    ORDER BY latest_refund.created_at DESC,latest_refund.id DESC
                    LIMIT 1
                  ) AS refund_status
                FROM mbox.payments candidate
                WHERE candidate.tenant_id=registration.tenant_id AND candidate.store_id=registration.store_id
                  AND candidate.activity_registration_id=registration.id
                  AND (
                    candidate.activity_registration_cycle IS NULL
                    OR candidate.activity_registration_cycle<registration.registration_cycle
                  )
                  AND candidate.status IN ('succeeded','partially_refunded')
                  AND candidate.provider_snapshot @> '{"lateSuccessAfterClose":true}'::jsonb
                  AND candidate.amount_minor>COALESCE((
                    SELECT SUM(succeeded_refund.amount_minor)
                    FROM mbox.refunds succeeded_refund
                    WHERE succeeded_refund.tenant_id=candidate.tenant_id
                      AND succeeded_refund.store_id=candidate.store_id
                      AND succeeded_refund.payment_id=candidate.id
                      AND succeeded_refund.status='succeeded'
                  ),0)
              ) candidate
            ) late_payments ON true
            LEFT JOIN LATERAL (
              SELECT recollection_authorization.*
              FROM mbox.activity_registration_recollection_authorizations recollection_authorization
              WHERE recollection_authorization.tenant_id=registration.tenant_id
                AND recollection_authorization.store_id=registration.store_id
                AND recollection_authorization.activity_registration_id=registration.id
                AND recollection_authorization.status='active'
                AND recollection_authorization.expires_at>clock_timestamp()
              ORDER BY recollection_authorization.created_at DESC,recollection_authorization.id DESC LIMIT 1
            ) recollection ON true
            WHERE registration.tenant_id=$1::uuid AND registration.store_id=$2::uuid
              AND (
                EXISTS (
                  SELECT 1 FROM mbox.reconciliation_entries activity_reconciliation
                  WHERE activity_reconciliation.tenant_id=registration.tenant_id
                    AND activity_reconciliation.store_id=registration.store_id
                    AND activity_reconciliation.payment_id=registration.payment_id
                    AND activity_reconciliation.business_date=$3::date
                )
                OR registration.status='payment_pending'
                OR registration.payment_status='pending'
                OR refund.status IN ('requested','approved','processing')
                OR jsonb_array_length(late_payments.payments)>0
                OR recollection.id IS NOT NULL
                -- A deliberate cashier lookup may retrieve an older completed
                -- activity payment for refund handling; routine loads remain
                -- constrained to daily reconciliation and unresolved facts.
                OR $4::text <> ''
              )
              AND (
                ${byTicketNumber ? `registration.admission_ticket_no=upper($4) OR EXISTS(SELECT 1 FROM mbox.table_tickets ticket
                  WHERE (ticket.tenant_id,ticket.store_id,ticket.registration_id)=(registration.tenant_id,registration.store_id,registration.id)
                    AND ticket.ticket_no=upper($4))` : `$4::text=''
                OR registration.public_id ILIKE '%' || $4 || '%'
                OR activity.public_id ILIKE '%' || $4 || '%'
                OR activity.title ILIKE '%' || $4 || '%'
                OR payment.public_id ILIKE '%' || $4 || '%'
                OR late_payments.payments::text ILIKE '%' || $4 || '%'
                OR refund.public_id ILIKE '%' || $4 || '%'
                OR refund.provider_refund_id ILIKE '%' || $4 || '%'`}
              )
              AND (${byTicketNumber?'true':'false'} OR ${historyTableIdSql('$4','$6')} IS NULL)
              AND ($7::text IS NULL
                OR ($7='unpaid' AND (registration.status='payment_pending' OR registration.payment_status='pending'))
                OR ($7='requested' AND refund.status='requested')
                OR ($7='processing' AND refund.status IN ('approved','processing')))
            ORDER BY (registration.status='payment_pending') DESC,
              COALESCE(payment.succeeded_at,registration.created_at) DESC,registration.id DESC
            LIMIT $5
          `, [
            input.scope.tenantId,
            input.scope.storeId,
            input.businessDate,
            normalizedQuery,
            input.limit,
            canonicalTableCode(normalizedQuery),
            byTicketNumber ? null : input.activityFilter ?? null,
          ])
        : { rows: [] as ActivityRegistrationRow[] }
      // A table lookup includes its current visit even when no original matches the page or payment filter.
      const withTableMoney = async (view:CashierWorkbenchView):Promise<CashierWorkbenchView> => {
        if (!normalizedQuery || (input.collectionScope ?? 'workbench')!=='workbench') return view
        const result = await transaction.query<NonNullable<CashierWorkbenchView['selectedTable']> & Record<string,unknown>>(`
          SELECT t.code AS "tableCode",session.id AS "sessionId",session.business_date::text AS "businessDate",
            jsonb_build_object('grossCollectedAmountMinor',money.gross_collected_minor,
              'refundedAmountMinor',money.refunded_amount_minor,'outstandingAmountMinor',money.due_minor,
              'unpaidOrderCount',money.unpaid_order_count,'pendingPaymentCount',money.pending_payment_count,
              'prepaidReceivedMinor',money.prepaid_received,'prepaidAvailableMinor',money.prepaid_available,
              'cashAmountMinor',money.cash_minor,'cashPaymentCount',money.cash_count) AS money
          FROM mbox.table_sessions session JOIN mbox.tables t
            ON (t.tenant_id,t.store_id,t.id)=(session.tenant_id,session.store_id,session.table_id)
          CROSS JOIN LATERAL (${sessionMoneySql}) money
          WHERE (session.tenant_id,session.store_id)=($1,$2)
            AND session.table_id=${historyTableIdSql('$3','$4')} AND session.status IN ('open','closing')
            AND EXISTS (SELECT 1 FROM mbox.employees actor WHERE (actor.tenant_id,actor.store_id,actor.id)=($1,$2,$5)
              AND actor.status='active' AND ($6::boolean OR EXISTS (SELECT 1 FROM mbox.table_assignments a
                WHERE (a.tenant_id,a.store_id,a.table_id,a.employee_id)=(session.tenant_id,session.store_id,session.table_id,actor.id)
                  AND a.assignment_type IN ('primary','backup') AND a.starts_at<=statement_timestamp()
                  AND (a.ends_at IS NULL OR a.ends_at>statement_timestamp()))))
        `,[input.scope.tenantId,input.scope.storeId,normalizedQuery,canonicalTableCode(normalizedQuery),input.employeeId,canViewStoreWide])
        return result.rows[0] ? {...view,selectedTable:result.rows[0]} : view
      }
      const orderIds = orderResult.rows.map((row) => row.id)
      if (!orderIds.length) {
        return withTableMoney(assembleView(
          input, normalizedQuery, [], [], [], [], [], [], [], [], activityResult.rows,totals,refundApprovalLimits,
        ))
      }

      // Read the same confirmed proposal as the order header, including any merchant share.
      const diningIds = orderResult.rows.flatMap(order => order.ticket_dining_id ? [order.ticket_dining_id] : [])
      const itemResult = await transaction.query<ItemRow>(`
          ${diningIds.length ? `WITH dining_items AS (
            SELECT c.order_id, coalesce(q.tab_item_id, m.order_item_id) AS item_id,
              sum(coalesce(line."customerMinor", line."usedMinor")) AS amount_minor,
              (jsonb_agg(line."unitStates") FILTER (WHERE line."unitStates" IS NOT NULL))->0 AS unit_states
            FROM mbox.ticket_dining_collections c
            CROSS JOIN LATERAL jsonb_to_recordset(c.line_snapshot)
              AS line("portionId" uuid, "customerMinor" bigint, "usedMinor" bigint, "unitStates" jsonb)
            JOIN mbox.checkout_coupon_order_links link USING (tenant_id, store_id, order_id)
            JOIN mbox.checkout_coupon_quote_lines q ON (q.tenant_id,q.store_id,q.quote_id,q.portion_id)
              = (c.tenant_id,c.store_id,link.quote_id,line."portionId")
            LEFT JOIN mbox.checkout_portion_order_items m ON (m.tenant_id,m.store_id,m.quote_id,m.portion_id)
              = (q.tenant_id,q.store_id,q.quote_id,q.portion_id)
            WHERE (c.tenant_id,c.store_id)=($1,$2) AND c.id=ANY($4::uuid[])
            GROUP BY c.order_id, coalesce(q.tab_item_id, m.order_item_id)
          )` : ''}
          SELECT item.id, item.order_id, item.product_id,
            ${diningIds.length ? 'dining_items.unit_states' : 'NULL::jsonb'} AS unit_states,
            ${diningIds.length ? 'dining_items.amount_minor' : 'NULL::bigint'} AS ticket_item_minor,
            COALESCE(NULLIF(item.product_snapshot ->> 'name', ''), product.name) AS product_name,
            item.quantity, item.total_amount_minor, item.status,${fullyWaivedQuantityItemSql('item')} AS fully_waived_quantity
          FROM mbox.order_items AS item
          ${diningIds.length ? 'LEFT JOIN dining_items ON (dining_items.order_id,dining_items.item_id)=(item.order_id,item.id)' : ''}
          JOIN mbox.products AS product
            ON product.tenant_id = item.tenant_id
           AND product.store_id = item.store_id
           AND product.id = item.product_id
          WHERE item.tenant_id = $1::uuid
            AND item.store_id = $2::uuid
            AND item.order_id = ANY($3::uuid[])
            AND item.parent_order_item_id IS NULL
          ORDER BY item.created_at, item.id
        `, [input.scope.tenantId, input.scope.storeId, orderIds, ...(diningIds.length ? [diningIds] : [])])
      const paymentResult = await transaction.query<PaymentRow>(`
          WITH selected_cashier_payments AS MATERIALIZED (
            SELECT * FROM mbox.order_payment_facts
            WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND order_id=ANY($3::uuid[])
          )
          SELECT payment.id, payment.order_id, payment.public_id, payment.provider,
            payment.method, payment.provider_transaction_id,
            provider_action.state AS provider_action_state,
            payment.retry_released_at::text AS retry_released_at,
            payment.retry_release_reason,
            payment.amount_minor, payment.currency, payment.status,payment.provider_snapshot,
            original.amount_minor AS original_amount_minor,original.payable_kind,
            CASE WHEN original.order_id IS NOT NULL THEN ARRAY(SELECT public_id FROM mbox.orders WHERE tenant_id=original.tenant_id AND store_id=original.store_id AND id=original.order_id)
              ELSE ARRAY(SELECT o.public_id FROM mbox.order_payment_allocations a JOIN mbox.orders o ON o.tenant_id=a.tenant_id AND o.store_id=a.store_id AND o.id=a.order_id
                WHERE a.tenant_id=original.tenant_id AND a.store_id=original.store_id AND a.batch_id=original.order_batch_id ORDER BY a.position) END AS original_order_public_ids,
            CASE WHEN payment.provider_snapshot->'lateSuccessAfterClose'='true'::jsonb THEN ${unreservedOrderExcessSql('payment')} ELSE 0 END::text AS unreserved_excess_minor,
            payment.succeeded_at::text, payment.created_at::text,
            EXISTS(SELECT 1 FROM mbox.order_cancellation_events cancellation WHERE cancellation.tenant_id=payment.tenant_id AND cancellation.store_id=payment.store_id AND cancellation.order_id=payment.order_id AND cancellation.occurred_at<=payment.succeeded_at) AS cancelled_after_attempt
          FROM selected_cashier_payments payment
          JOIN LATERAL (
            SELECT original.* FROM mbox.payments original
            WHERE original.tenant_id=payment.tenant_id AND original.store_id=payment.store_id AND original.id=payment.id OFFSET 0
          ) original ON true
          LEFT JOIN mbox.payment_provider_actions provider_action
            ON provider_action.tenant_id = payment.tenant_id
           AND provider_action.store_id = payment.store_id
           AND provider_action.payment_id = payment.id
          WHERE payment.tenant_id = $1::uuid
            AND payment.store_id = $2::uuid
            AND payment.order_id = ANY($3::uuid[])
          ORDER BY payment.created_at DESC, payment.id DESC
        `, [input.scope.tenantId, input.scope.storeId, orderIds])
      const refundResult = await transaction.query<RefundRow>(`
          SELECT refund.id, refund.payment_id, COALESCE(refund.order_id,payment.order_id) AS order_id, refund.public_id, refund.provider_refund_id,
            refund.amount_minor, refund.currency, refund.status, refund.provider_submission_state,refund.purpose,
            ${approvedFailedRefundReservesSql('refund')} AS approved_failed_amount_reserved,
            (refund.status='failed' AND NOT ${currentRefundAttemptSql('refund')}) AS superseded,
            (SELECT jsonb_build_object('caseId',link.case_id,'status',target.status,'orderItemId',(
              SELECT unit.order_item_id FROM mbox.item_after_sales_case_units selected JOIN mbox.order_item_quantity_units unit
                ON unit.tenant_id=selected.tenant_id AND unit.store_id=selected.store_id AND unit.id=selected.unit_id
              WHERE selected.tenant_id=link.tenant_id AND selected.store_id=link.store_id AND selected.case_id=link.case_id
              ORDER BY unit.unit_index,unit.id LIMIT 1))
             FROM mbox.item_after_sales_case_refunds link JOIN mbox.item_after_sales_cases target
               ON target.tenant_id=link.tenant_id AND target.store_id=link.store_id AND target.id=link.case_id
             WHERE link.tenant_id=refund.tenant_id AND link.store_id=refund.store_id AND link.refund_id=refund.id) AS after_sales_case,
            refund.reason,
            refund.requested_by_employee_id,
            requester.display_name AS requested_by_employee_name,
            refund.approved_by_employee_id,
            approver.display_name AS approved_by_employee_name,
            refund.decision_reason,
            NULLIF(refund.provider_snapshot ->> 'receiptReference', '') AS receipt_reference,
            refund.completed_at::text, refund.created_at::text
          FROM mbox.refunds AS refund
          JOIN mbox.order_payment_facts AS payment
            ON payment.tenant_id = refund.tenant_id
           AND payment.store_id = refund.store_id
           AND payment.id = refund.payment_id AND (refund.order_id=payment.order_id OR (refund.order_id IS NULL AND payment.payable_kind='order'))
          JOIN mbox.employees AS requester
            ON requester.tenant_id = refund.tenant_id
           AND requester.store_id = refund.store_id
           AND requester.id = refund.requested_by_employee_id
          LEFT JOIN mbox.employees AS approver
            ON approver.tenant_id = refund.tenant_id
           AND approver.store_id = refund.store_id
           AND approver.id = refund.approved_by_employee_id
          WHERE refund.tenant_id = $1::uuid
            AND refund.store_id = $2::uuid
            AND payment.order_id = ANY($3::uuid[])
          ORDER BY refund.created_at DESC, refund.id DESC
        `, [input.scope.tenantId, input.scope.storeId, orderIds])
      const refundIds = refundResult.rows.map((row) => row.id)
      const allocationResult = refundIds.length === 0
        ? { rows: [] as RefundAllocationRow[] }
        : await transaction.query<RefundAllocationRow>(`
            SELECT refund_id, order_item_id, amount_minor
            FROM mbox.refund_items
            WHERE tenant_id = $1::uuid
              AND store_id = $2::uuid
              AND refund_id = ANY($3::uuid[])
            ORDER BY created_at, id
          `, [input.scope.tenantId, input.scope.storeId, refundIds])
      const kdsResult = await transaction.query<KdsTaskRow>(`
          SELECT task.id, task.order_item_id,
            COALESCE(item.parent_order_item_id, item.id) AS refundable_order_item_id,
            task.station_code, task.status, task.quantity
          FROM mbox.kds_tasks AS task
          JOIN mbox.order_items AS item
            ON item.tenant_id = task.tenant_id
           AND item.store_id = task.store_id
           AND item.id = task.order_item_id
          WHERE task.tenant_id = $1::uuid
            AND task.store_id = $2::uuid
            AND item.order_id = ANY($3::uuid[])
          ORDER BY task.created_at, task.id
        `, [input.scope.tenantId, input.scope.storeId, orderIds])
      const settlementExceptionResult = await transaction.query<SettlementExceptionRow>(`
          SELECT event.order_id,event.reason_code,event.settled_amount_minor,event.occurred_at::text,event.reason_note,employee.display_name AS employee_name
          FROM mbox.order_settlement_exception_events event LEFT JOIN mbox.employees employee
            ON (employee.tenant_id,employee.store_id,employee.id)=(event.tenant_id,event.store_id,event.actor_employee_id)
          WHERE event.tenant_id=$1::uuid AND event.store_id=$2::uuid AND event.order_id=ANY($3::uuid[])
          ORDER BY event.occurred_at,event.id
        `, [input.scope.tenantId, input.scope.storeId, orderIds])
      const recollectionResult = await transaction.query<RecollectionAuthorizationRow>(`
          SELECT id,order_id,amount_minor,expires_at::text
          FROM mbox.order_recollection_authorizations
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND order_id=ANY($3::uuid[])
            AND status='active' AND expires_at>clock_timestamp()
            AND amount_minor=mbox.order_collection_due_amount_for_mode(tenant_id,store_id,order_id,true)
          ORDER BY created_at DESC,id DESC
        `, [input.scope.tenantId, input.scope.storeId, orderIds])

      const points=await readCheckoutPoints(transaction,orderIds)
      for(const row of orderResult.rows)if(points.has(row.id))row.points=points.get(row.id)
      const followupOrders=orderResult.rows.filter(row=>row.table_session_status==='closed'&&row.business_date<input.businessDate)
      if(input.capabilities.includes('reconciliation.view')&&followupOrders.length){
        const followups=await transaction.query<{order_id:string;records:NonNullable<CashierWorkbenchOrder['carryoverFollowups']>}>(`
          SELECT source.order_id,jsonb_agg(entry.record ORDER BY entry.occurred_at DESC,entry.id DESC) AS records
          FROM unnest($3::uuid[]) AS source(order_id)
          CROSS JOIN LATERAL (
            SELECT event.id,event.occurred_at,jsonb_build_object(
              'id',event.id,'recordedAt',event.occurred_at,'recordedBy',employee.display_name,'note',event.reason,
              'status',event.after_snapshot->>'status','outstandingMinor',event.after_snapshot->'outstandingMinor') AS record
            FROM mbox.audit_events event
            LEFT JOIN mbox.employees employee ON (employee.tenant_id,employee.store_id,employee.id)=(event.tenant_id,event.store_id,event.actor_employee_id)
            WHERE event.tenant_id=$1 AND event.store_id=$2 AND event.object_type='order' AND event.object_id=source.order_id::text
              AND event.action='payment.carryover_followup.recorded'
            ORDER BY event.occurred_at DESC,event.id DESC LIMIT 5
          ) entry GROUP BY source.order_id
        `,[input.scope.tenantId,input.scope.storeId,followupOrders.map(row=>row.id)])
        const byOrder=new Map(followups.rows.map(row=>[row.order_id,row.records]))
        for(const order of followupOrders)order.carryover_followups=byOrder.get(order.id)
      }
      const quantityRefundOrderIds = input.capabilities.includes('refund.request') ? orderResult.rows
        .filter(order=>order.points?.state==='consumed'&&(order.table_session_status==='open'||order.table_session_status==='closing'))
        .map(order=>order.id) : []
      if(quantityRefundOrderIds.length){
        const components = await transaction.query<{parent_id:string;components:CashierWorkbenchItem['refundComponents']}>(`
          SELECT child.parent_order_item_id AS parent_id,
            jsonb_agg(jsonb_build_object('id',child.id,'name',coalesce(nullif(child.product_snapshot->>'name',''),catalog.name),
              'quantity',child.quantity,'status',child.status) ORDER BY child.created_at,child.id) AS components
          FROM mbox.order_items child JOIN mbox.products catalog
            ON (catalog.tenant_id,catalog.store_id,catalog.id)=(child.tenant_id,child.store_id,child.product_id)
          WHERE child.tenant_id=$1 AND child.store_id=$2 AND child.order_id=ANY($3::uuid[])
            AND child.parent_order_item_id IS NOT NULL
          GROUP BY child.parent_order_item_id`,[input.scope.tenantId,input.scope.storeId,quantityRefundOrderIds])
        const byParent = new Map(components.rows.map(row=>[row.parent_id,row.components]))
        for(const row of itemResult.rows)row.refund_components=byParent.get(row.id)
      }
      return withTableMoney(assembleView(
        input,
        normalizedQuery,
        orderResult.rows,
        itemResult.rows,
        paymentResult.rows,
        refundResult.rows,
        allocationResult.rows,
        kdsResult.rows,
        settlementExceptionResult.rows,
        recollectionResult.rows,
        activityResult.rows,totals,refundApprovalLimits,
      ))
    }, { readOnly: true, isolation: 'repeatable-read' })
  }
}

function assembleView(
  input: Readonly<CashierWorkbenchQueryInput>,
  query: string,
  orderRows: readonly OrderRow[],
  itemRows: readonly ItemRow[],
  paymentRows: readonly PaymentRow[],
  refundRows: readonly RefundRow[],
  allocationRows: readonly RefundAllocationRow[],
  kdsTaskRows: readonly KdsTaskRow[],
  settlementExceptionRows: readonly SettlementExceptionRow[],
  recollectionRows: readonly RecollectionAuthorizationRow[],
  activityRows: readonly ActivityRegistrationRow[],
  totals:OrderRow|undefined,
  refundApprovalLimits:Record<string,number>,
): CashierWorkbenchView {
  const itemsByOrder = group(itemRows, (row) => row.order_id)
  const paymentsByOrder = group(paymentRows, (row) => row.order_id)
  const approvedFailedAmountIds=new Set(refundRows.filter(row=>row.approved_failed_amount_reserved===true).map(row=>row.id))
  const refundsByPayment = group(refundRows, (row) => row.payment_id)
  const allocationsByRefund = group(allocationRows, (row) => row.refund_id)
  const kdsByOrderItem = group(kdsTaskRows, (row) => row.refundable_order_item_id)
  const settlementExceptionByOrder = new Map(settlementExceptionRows.map((row) => [row.order_id, row]))
  const recollectionByOrder = new Map(recollectionRows.map((row) => [row.order_id, row]))
  const succeededRefundAmountByItem = new Map<string, number>()
  const succeededRefundIds = new Set(refundRows.filter((refund) => refund.status === 'succeeded').map((refund) => refund.id))
  for (const allocation of allocationRows) {
    if (!succeededRefundIds.has(allocation.refund_id)) continue
    succeededRefundAmountByItem.set(
      allocation.order_item_id,
      (succeededRefundAmountByItem.get(allocation.order_item_id) ?? 0) + asSafeMinor(allocation.amount_minor, 'succeeded refund allocation'),
    )
  }
  const orders = orderRows.map((order): CashierWorkbenchOrder => {
    const rows = itemsByOrder.get(order.id) ?? []
    const items = rows.map(mapItem)
    if (!order.dining_review && order.ticket_dining_minor != null) {
      const amounts = rows.map(row => asSafeMinor(row.ticket_item_minor ?? 0, 'confirmed dining item'))
      // A legacy snapshot can lack the original portion mapping. Never turn unknown amounts into a waiver.
      if (sumMinor(amounts) === asSafeMinor(order.ticket_dining_minor, 'confirmed dining supplement')) {
        // Number equal dishes in the same stable order as the original order lines.
        const totals = new Map<string, number>()
        const numbered = new Map<string, number>()
        for (const row of rows) {
          if (row.product_id) totals.set(row.product_id, (totals.get(row.product_id) ?? 0) + row.quantity)
        }
        items.forEach((item, index) => {
          item.ticketSupplementMinor = amounts[index]!
          const row = rows[index]!
          if (!row.product_id) return
          const total = totals.get(row.product_id)!
          if (total < 2) return
          const first = (numbered.get(row.product_id) ?? 0) + 1
          numbered.set(row.product_id, first + item.quantity - 1)
          item.ticketPortions = {first, total, ...(row.unit_states?.length === item.quantity ? {states:row.unit_states} : {})}
        })
      }
    }
    const payments = (paymentsByOrder.get(order.id) ?? []).map((payment) => {
      const refunds = (refundsByPayment.get(payment.id) ?? []).filter(refund=>refund.order_id===undefined||refund.order_id===order.id).map((refund) => mapRefund(
        refund,
        allocationsByRefund.get(refund.id) ?? [],
      ))
      const reservingRefunds = refunds.filter((refund) => RESERVING_REFUND_STATUSES.includes(refund.status)||approvedFailedAmountIds.has(refund.id))
      const reservedRefundAmountMinor = sumMinor(reservingRefunds.map((refund) => refund.amountMinor))
      const reservedByItem = new Map<string, number>()
      for (const refund of reservingRefunds) {
        for (const allocation of refund.allocations) {
          reservedByItem.set(
            allocation.orderItemId,
            (reservedByItem.get(allocation.orderItemId) ?? 0) + allocation.amountMinor,
          )
        }
      }
      const captured = CAPTURED_PAYMENT_STATUSES.includes(payment.status)
      const paymentRemaining = captured
        ? Math.max(0, asSafeMinor(payment.amount_minor, 'payment amount') - reservedRefundAmountMinor)
        : 0
      return {
        id: payment.id,
        publicId: payment.public_id,
        provider: payment.provider,
        method: payment.method,
        providerTransactionId: payment.provider_transaction_id,
        providerActionState: payment.provider_action_state,
        ...(payment.provider_snapshot?.localUnpresentedHistoryClosed === true
          ? { localUnpresentedHistoryClosed: true } : {}),
        retryReleasedAt: payment.retry_released_at,
        retryReleaseReason: payment.retry_release_reason,
        amountMinor: asSafeMinor(payment.amount_minor, 'payment amount'),
        ...(payment.original_amount_minor===undefined?{}:{originalAmountMinor:asSafeMinor(payment.original_amount_minor,'whole original payment'),originalOrderPublicIds:payment.original_order_public_ids??[],payableKind:payment.payable_kind}),
        currency: payment.currency,
        status: payment.status,
        succeededAt: payment.succeeded_at,
        createdAt: payment.created_at,
        reservedRefundAmountMinor,
        remainingRefundableMinor: paymentRemaining,
        refundableItems: items.map((item) => {
          const reserved = reservedByItem.get(item.id) ?? 0
          const supplementCaps=payment.provider_snapshot?.ticketDiningItemCaps
          const itemPaid=supplementCaps && typeof supplementCaps==='object'
            ? asSafeMinor(Number((supplementCaps as Record<string,unknown>)[item.id]??0),'supplement item amount')
            : item.totalAmountMinor
          const fundsOnly=payment.provider_snapshot?.lateSuccessAfterClose===true&&(itemsByOrder.get(order.id)??[]).some(original=>original.id===item.id&&original.fully_waived_quantity===true)
          return {
            ...item,
            ...(fundsOnly?{fundsOnly:true}:{}),
            reservedRefundAmountMinor: reserved,
            remainingRefundableMinor: fundsOnly&&captured?Math.min(Math.max(0,item.totalAmountMinor-reserved),paymentRemaining,asSafeMinor(payment.unreserved_excess_minor??0,'unreserved excess')):captured && (item.status !== 'cancelled'
              || payment.provider_snapshot.guestCheckoutAbandoned === true || payment.cancelled_after_attempt===true)
              ? Math.min(Math.max(0, itemPaid - reserved), paymentRemaining)
              : 0,
          }
        }),
        refunds,
      }
    })
    const grossPaidMinor = payments
      .filter((payment) => CAPTURED_PAYMENT_STATUSES.includes(payment.status))
      .reduce((sum, payment) => sum + payment.amountMinor, 0)
    const refundedMinor = payments.reduce((sum, payment) => sum + payment.refunds
      .filter((refund) => refund.status === 'succeeded')
      .reduce((refundSum, refund) => refundSum + refund.amountMinor, 0), 0)
    const originalAmountMinor = asSafeMinor(order.total_amount_minor, 'original order total')
    const totalAmountMinor = asSafeMinor(order.carryover_debt?.receivableMinor ?? order.effective_amount_minor ?? order.total_amount_minor, 'effective order total')
    const netCollectedMinor = grossPaidMinor - refundedMinor
    return {
      id: order.id,
      ...(order.tab_review_basis || order.tab_review_pending ? {carryoverReview:{basis:order.tab_review_basis??null,
        canCollect:!!order.tab_review_basis&&order.carryover_collection_allowed===true,
        canConfirm:!!order.tab_review_basis && ['payment.history.collect','reconciliation.view'].every(code=>input.capabilities.includes(code))}} : {}),
      ...(order.tab_review_decision?{carryoverReviewDecision:order.tab_review_decision}:{}),
      ...(order.carryover_followups?{carryoverFollowups:order.carryover_followups}:{}),
      ...(order.uncollectible_review?{uncollectibleReview:true}:{}),
      ...(Number(order.coupon_refund_review_count)>0?{couponRefundReviewCount:Number(order.coupon_refund_review_count)}:{}),
      publicId: order.public_id,
      tableCode: order.table_code,
      areaId: order.area_id,
      areaName: order.area_name,
      tableSessionId: order.table_session_id,
      tableSessionStatus: order.table_session_status,
      ...(order.table_session_status==='closed'?{closedDebtRecovery:{
        ...(order.carryover_debt?{kind:'consumption' as const,reviewReason:order.carryover_debt.reviewReason}:{}),
        ...(order.ticket_dining_id?{kind:'ticket_dining' as const,confirmationId:order.ticket_dining_id}:{}),
        status:order.dining_review?'ineligible':order.ticket_dining_id?((order.closed_debt_pending_payment_ids?.length??0)>0?'pending_payment':
          ['payment.collect.all_tables','payment.recollect.authorize'].every(capability=>input.capabilities.includes(capability))?'available':'permission_required'):order.carryover_debt?(Number(order.persistent_due_minor)<=0?'settled':order.carryover_debt.eligibility!=='confirmed'?'ineligible':!(order.carryover_collection_allowed??input.capabilities.includes('payment.history.collect'))?'permission_required':'available'):!order.closed_debt_eligible?'ineligible':Number(order.persistent_due_minor)<=0?'settled':
          (order.closed_debt_pending_payment_ids?.length??0)>0?'pending_payment':
          !['payment.collect.all_tables','payment.recollect.authorize'].every(capability=>input.capabilities.includes(capability))?'permission_required':
          recollectionByOrder.has(order.id)?'available':'authorization_required',
        originalBusinessDate:order.business_date,
        closableUnpresentedPaymentIds:order.closed_debt_eligible&&['payment.initiate.staff','reconciliation.view','payment.collect.all_tables','payment.recollect.authorize'].every(capability=>input.capabilities.includes(capability))?(order.closable_unpresented_payments??[]).map(payment=>payment.paymentId):[],
        closableUnpresentedPayments:order.closed_debt_eligible&&['payment.initiate.staff','reconciliation.view','payment.collect.all_tables','payment.recollect.authorize'].every(capability=>input.capabilities.includes(capability))?order.closable_unpresented_payments??[]:[],
        pendingPaymentIds:order.closed_debt_pending_payment_ids??[],
      } satisfies NonNullable<CashierWorkbenchOrder['closedDebtRecovery']>}:{}),
      ...(order.points?{points:order.points}:{}),
      channel: order.channel,
      status: order.status,
      paymentStatus: netCollectedMinor >= totalAmountMinor && (order.status !== 'cancelled'||!!order.carryover_debt) ? 'paid' : order.payment_status === 'pending' ? (refundedMinor > 0 ? (netCollectedMinor > 0 ? 'partially_refunded' : 'refunded') : grossPaidMinor > 0 ? 'partially_paid' : 'unpaid') : order.payment_status,
      totalAmountMinor,
      originalAmountMinor,
      stoppedAmountMinor: Math.max(0,originalAmountMinor - totalAmountMinor),
      ...(totalAmountMinor>originalAmountMinor?{receivableIncreaseMinor:totalAmountMinor-originalAmountMinor}:{}),
      ...(order.dining_review?{ticketDiningReview:order.dining_review}:{}),
      ...(!order.dining_review && order.ticket_dining_minor!=null?{ticketDiningConfirmationId:order.ticket_dining_id??undefined,confirmedTicketDiningMinor:asSafeMinor(order.ticket_dining_minor,'confirmed dining supplement')}:{}),
      outstandingAmountMinor: order.dining_review ? 0 : asSafeMinor(order.ticket_dining_minor??order.collection_due_minor, 'collectible balance'),
      ...(order.persistent_due_minor==null?{}:{accountingOutstandingMinor:asSafeMinor(order.persistent_due_minor,'booking balance')}),
      overCollectedAmountMinor: order.carryover_debt?.eligibility==='review_required'?0:Math.max(0, netCollectedMinor - totalAmountMinor),
      currency: order.currency,
      submittedAt: order.submitted_at,
      createdAt: order.created_at,
      businessDate: order.business_date,
      carryover: order.business_date < input.businessDate,
      settlementException: !order.carryover_debt && settlementExceptionByOrder.has(order.id)
        ? {
            reasonCode: settlementExceptionByOrder.get(order.id)!.reason_code,
            settledAmountMinor: asSafeMinor(
              settlementExceptionByOrder.get(order.id)!.settled_amount_minor,
              'settlement exception amount',
            ),
            occurredAt: settlementExceptionByOrder.get(order.id)!.occurred_at,
            reasonNote:settlementExceptionByOrder.get(order.id)!.reason_note,
            employeeName:settlementExceptionByOrder.get(order.id)!.employee_name,
          }
        : null,
      recollectionAuthorization: recollectionByOrder.has(order.id)
        ? {
            id: recollectionByOrder.get(order.id)!.id,
            amountMinor: asSafeMinor(recollectionByOrder.get(order.id)!.amount_minor, 'recollection authorization amount'),
            expiresAt: recollectionByOrder.get(order.id)!.expires_at,
          }
        : null,
      items,
      kdsTasks: items.flatMap((item): CashierWorkbenchKdsTask[] => (
        (kdsByOrderItem.get(item.id) ?? []).map((task) => ({
          id: task.id,
          orderItemId: task.order_item_id,
          stationCode: task.station_code,
          status: task.status,
          quantity: task.quantity,
          succeededRefundAmountMinor: succeededRefundAmountByItem.get(task.refundable_order_item_id) ?? 0,
        }))
      )),
      payments,
    }
  })
  const activityRegistrations = activityRows.map(mapActivityRegistration)
  return {
    businessDate: input.businessDate,
    pagination:{page:input.page??0,pageSize:input.limit,totalCount:asSafeMinor(totals?.matched_count??orderRows.length,'matched order count'),totalOutstandingMinor:asSafeMinor(totals?.matched_due_minor??0,'matched outstanding')},
    query,
    actions: {...actions(input.capabilities),refundApprovalLimits},
    summary: {
      orderCount: orders.length,
      ...(orders.some(order=>(order.couponRefundReviewCount??0)>0)?{couponRefundReviewCount:orders.reduce((sum,order)=>sum+(order.couponRefundReviewCount??0),0)}:{}),
      capturedPaymentCount: new Set(paymentRows.filter(payment => CAPTURED_PAYMENT_STATUSES.includes(payment.status)).map(payment => payment.id)).size,
      requestedRefundCount: refundRows.filter((refund) => refund.status === 'requested').length,
      processingRefundCount: refundRows.filter((refund) => refund.status === 'approved' || refund.status === 'processing').length,
      carryoverOrderCount: orders.filter((order) => order.carryover === true).length,
      carryoverPendingPaymentCount: 0, // Old unknown attempts live in financial review, not the business queue.
      activityPendingPaymentCount: activityRegistrations.filter((registration) => (
        registration.status === 'payment_pending' || registration.paymentStatus === 'pending'
      )).length,
      activityRequestedRefundCount: activityRegistrations.filter((registration) => (
        registration.payment?.refunds.some((refund) => refund.status === 'requested')
      )).length,
      activityProcessingRefundCount: activityRegistrations.filter((registration) => (
        registration.payment?.refunds.some((refund) => (
          refund.status === 'approved' || refund.status === 'processing'
        ))
      )).length,
    },
    orders,
    activityRegistrations,
  }
}

function actions(capabilities: readonly string[]) {
  const set = new Set(capabilities)
  return {
    supportsGuardedClosedDebtCollection: true,
    supportsGuardedActivityCashier: true,
    supportsProviderClose: true,
    canInitiateOnlinePayment: set.has('payment.initiate.staff'),
    canQueryOnlinePayment: set.has('payment.query'),
    onlinePaymentProvider: null,
    canRecordManualCash: set.has('payment.manual.cash.record'),
    canRecordManualPos: set.has('payment.manual.pos.record'),
    canRecordManualExternal: set.has('payment.manual.external.record'),
    canRequestRefund: set.has('refund.request'),
    canApproveRefund: set.has('refund.approve'),
    canExecuteRefund: set.has('refund.execute'),
    canAuthorizeRecollection: set.has('payment.recollect.authorize'),
    canUseActivityCashier: set.has('community.activity.cashier'),
    canViewReconciliation: set.has('reconciliation.view'),
    canManageKdsException: set.has('kds.exception.manage'),
  }
}

function mapItem(row: ItemRow): CashierWorkbenchItem {
  return {
    ...(row.refund_components?.length ? {refundComponents:row.refund_components} : {}),
    id: row.id,
    productName: row.product_name,
    quantity: row.quantity,
    totalAmountMinor: asSafeMinor(row.total_amount_minor, 'order item total'),
    status: row.status,
  }
}

function mapRefund(
  row: RefundRow,
  allocations: readonly RefundAllocationRow[],
): CashierWorkbenchRefund {
  return {
    ...(row.purpose?{purpose:row.purpose}:{}),
    afterSalesCase:row.after_sales_case??null,
    ...(row.superseded ? {superseded:true} : {}),
    id: row.id,
    publicId: row.public_id,
    paymentId: row.payment_id,
    providerRefundId: row.provider_refund_id,
    amountMinor: asSafeMinor(row.amount_minor, 'refund amount'),
    currency: row.currency,
    status: row.status,
    providerSubmissionState: row.provider_submission_state,
    reason: row.reason,
    requestedByEmployeeId: row.requested_by_employee_id,
    requestedByEmployeeName: row.requested_by_employee_name,
    approvedByEmployeeId: row.approved_by_employee_id,
    approvedByEmployeeName: row.approved_by_employee_name,
    decisionReason: row.decision_reason,
    receiptReference: row.receipt_reference,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    allocations: allocations.map((allocation) => ({
      orderItemId: allocation.order_item_id,
      amountMinor: asSafeMinor(allocation.amount_minor, 'refund allocation amount'),
    })),
  }
}

function mapActivityRegistration(row: ActivityRegistrationRow): CashierWorkbenchActivityRegistration {
  return {
    ...(row.compensation_retries && {compensationRetries:row.compensation_retries}),
    ...(row.refund_hold && {refundHold:row.refund_hold}),
    ...(row.admitted_count!=null && {admittedCount:row.admitted_count,reservedSeats:row.reserved_seats}),
    compensationMinor:row.compensation_minor==null?null:asSafeMinor(row.compensation_minor,'settled compensation'),
    id: row.id, ticketNo:row.admission_ticket_no??null, cashTicketPending: row.cash_ticket_pending===true, cashTicketDueAt: row.cash_ticket_pending ? row.cash_ticket_due_at : null, serviceVersion: row.service_version, serviceRefundDisposition: row.service_refund_disposition,
    publicId: row.public_id,
    activityPublicId: row.activity_public_id,
    activityTitle: row.activity_title,
    startsAt: row.starts_at,
    partySize: row.party_size,
    status: row.status,
    paymentStatus: row.payment_status,
    amountDueMinor: asSafeMinor(row.amount_due_minor, 'activity amount due'),
    paidAmountMinor: asSafeMinor(row.paid_amount_minor, 'activity paid amount'),
    currency: row.currency,
    payment: row.payment_id === null ? null : mapActivityPayment(row),
    lateSuccessPayments: parseLateSuccessPayments(row.late_success_payments),
    recollectionAuthorization: row.recollection_authorization_id === null
      ? null
      : {
          id: row.recollection_authorization_id,
          amountMinor: asSafeMinor(
            requireMinor(row.recollection_authorization_amount_minor, 'activity recollection authorization amount'),
            'activity recollection authorization amount',
          ),
          expiresAt: requireText(row.recollection_authorization_expires_at, 'activity recollection authorization expiry'),
        },
  }
}

function mapActivityPayment(row: ActivityRegistrationRow): CashierWorkbenchPayment {
  const id = requireText(row.payment_id, 'activity payment id')
  const amountMinor = asSafeMinor(requireMinor(row.payment_amount_minor, 'activity payment amount'), 'activity payment amount')
  const status = requireValue(row.payment_status_value, 'activity payment status')
  const refunds: CashierWorkbenchRefund[] = row.refund_id === null
    ? []
    : [{
        id: row.refund_id, activityDisposition: row.refund_activity_disposition, activityCustomerConfirmed: row.refund_activity_customer_confirmed,
        publicId: requireText(row.refund_public_id, 'activity refund public id'),
        ...(row.refund_ticket_no ? {ticketNo:row.refund_ticket_no} : {}),
        paymentId: id,
        providerRefundId: row.refund_provider_refund_id,
        amountMinor: asSafeMinor(requireMinor(row.refund_amount_minor, 'activity refund amount'), 'activity refund amount'),
        currency: requireText(row.refund_currency, 'activity refund currency'),
        status: requireValue(row.refund_status, 'activity refund status'),
        providerSubmissionState: requireValue(
          row.refund_provider_submission_state,
          'activity refund provider submission state',
        ),
        reason: requireText(row.refund_reason, 'activity refund reason'),
        requestedByEmployeeId: row.refund_requested_by_employee_id,
        requestedByCustomerId: row.refund_requested_by_customer_id??null,
        requestedByEmployeeName: row.refund_requested_by_customer_id?'顾客本人':row.refund_requested_by_employee_name ?? '已离职员工',
        approvedByEmployeeId: row.refund_approved_by_employee_id,
        approvedByEmployeeName: row.refund_approved_by_employee_name,
        decisionReason: row.refund_decision_reason,
        receiptReference: row.refund_receipt_reference,
        completedAt: row.refund_completed_at,
        createdAt: requireText(row.refund_created_at, 'activity refund created time'),
        allocations: [],
      }]
  const reservedRefundAmountMinor = asSafeMinor(row.activity_refund_reserved_minor ?? sumMinor(refunds.filter(refund => RESERVING_REFUND_STATUSES.includes(refund.status)).map(refund => refund.amountMinor)), 'activity reserved refunds')
  return {
    id,
    publicId: requireText(row.payment_public_id, 'activity payment public id'),
    provider: requireValue(row.payment_provider, 'activity payment provider'),
    method: requireValue(row.payment_method, 'activity payment method'),
    providerTransactionId: row.payment_provider_transaction_id,
    providerActionState: row.payment_provider_action_state,
    retryReleasedAt: row.payment_retry_released_at,
    retryReleaseReason: row.payment_retry_release_reason,
    amountMinor,
    originalAmountMinor:amountMinor,payableKind:'activity_registration',originalOrderPublicIds:[],
    currency: requireText(row.payment_currency, 'activity payment currency'),
    status,
    succeededAt: row.payment_succeeded_at,
    createdAt: requireText(row.payment_created_at, 'activity payment created time'),
    reservedRefundAmountMinor,
    remainingRefundableMinor: CAPTURED_PAYMENT_STATUSES.includes(status)
      ? Math.max(0, amountMinor - reservedRefundAmountMinor)
      : 0,
    refundableItems: [],
    refunds,
  }
}

function requireText(value: string | null, label: string): string {
  if (value === null || value.length === 0) throw new RangeError(`${label} is missing`)
  return value
}

function requireMinor(value: string | number | null, label: string): string | number {
  if (value === null) throw new RangeError(`${label} is missing`)
  return value
}

function requireValue<T>(value: T | null, label: string): T {
  if (value === null) throw new RangeError(`${label} is missing`)
  return value
}

function parseLateSuccessPayments(
  value: unknown,
): NonNullable<CashierWorkbenchActivityRegistration['lateSuccessPayments']> {
  const entries = Array.isArray(value) ? value : []
  return entries.map((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new RangeError('late activity payment entry is invalid')
    }
    const source = entry as Record<string, unknown>
    const publicId = source.publicId
    const currency = source.currency
    const succeededAt = source.succeededAt
    if (typeof publicId !== 'string' || publicId.length === 0) {
      throw new RangeError('late activity payment public id is missing')
    }
    if (typeof currency !== 'string' || currency.length !== 3) {
      throw new RangeError('late activity payment currency is invalid')
    }
    if (succeededAt !== null && typeof succeededAt !== 'string') {
      throw new RangeError('late activity payment success time is invalid')
    }
    return {
      publicId,
      amountMinor: asUnknownSafeMinor(source.amountMinor, 'late activity payment amount'),
      remainingRefundableMinor: asUnknownSafeMinor(
        source.remainingRefundableMinor,
        'late activity payment remaining refundable amount',
      ),
      currency,
      succeededAt,
      refundStatus: asRefundStatus(source.refundStatus),
      ...(source.payment === undefined ? {} : { payment: source.payment as CashierWorkbenchPayment }),
    }
  })
}

function asUnknownSafeMinor(value: unknown, label: string): number {
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new RangeError(`${label} is missing`)
  }
  return asSafeMinor(value, label)
}

function asRefundStatus(value: unknown): RefundStatus | null {
  if (value === null) return null
  if (value === 'requested' || value === 'approved' || value === 'rejected'
    || value === 'processing' || value === 'succeeded' || value === 'failed' || value === 'cancelled') {
    return value
  }
  throw new RangeError('late activity payment refund status is invalid')
}

function group<Row>(rows: readonly Row[], key: (row: Row) => string): Map<string, Row[]> {
  const grouped = new Map<string, Row[]>()
  for (const row of rows) grouped.set(key(row), [...(grouped.get(key(row)) ?? []), row])
  return grouped
}

function validateInput(input: Readonly<CashierWorkbenchQueryInput>): void {
  if(input.page!==undefined&&(!Number.isSafeInteger(input.page)||input.page<0||input.page>100000))throw new TypeError('账款页码无效')
  if(input.fromDate&&input.toDate&&input.fromDate>input.toDate)throw new TypeError('起始营业日不能晚于结束营业日')
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  if (!uuid.test(input.scope.tenantId) || !uuid.test(input.scope.storeId) || !uuid.test(input.employeeId)) {
    throw new TypeError('cashier workbench scope or employee is invalid')
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.businessDate)) {
    throw new TypeError('cashier workbench businessDate is invalid')
  }
  if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) {
    throw new TypeError('cashier workbench limit must be between 1 and 100')
  }
  if ((input.query?.trim().length ?? 0) > 64) throw new TypeError('cashier workbench query is too long')
  if (input.areaId !== undefined && !uuid.test(input.areaId)) {
    throw new TypeError('cashier workbench areaId is invalid')
  }
  if (input.activityFilter !== undefined && !['unpaid', 'requested', 'processing'].includes(input.activityFilter)) {
    throw new TypeError('cashier activity filter is invalid')
  }
  if (input.paymentState !== undefined
    && !['unpaid', 'processing', 'completed', 'refunded'].includes(input.paymentState)) {
    throw new TypeError('cashier workbench paymentState is invalid')
  }
  if (!input.capabilities.some((capability) => WORKBENCH_CAPABILITIES.includes(
    capability as typeof WORKBENCH_CAPABILITIES[number],
  ))) {
    throw new TypeError('cashier workbench requires a financial capability')
  }
}

export function parseAmountSearchMinor(value: string): number | null {
  const matched = value.trim().match(/^(?:¥|￥)?\s*(\d{1,10})(?:\.(\d{1,2}))?\s*(?:元)?$/)
  if (matched === null) return null
  const yuan = Number(matched[1])
  const cents = Number((matched[2] ?? '').padEnd(2, '0'))
  const amount = yuan * 100 + cents
  return Number.isSafeInteger(amount) ? amount : null
}

function asSafeMinor(value: string | number, label: string): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(parsed)) throw new RangeError(`${label} exceeds safe integer range`)
  return parsed
}

function sumMinor(values: readonly number[]): number {
  return values.reduce((sum, value) => {
    const next = sum + value
    if (!Number.isSafeInteger(next)) throw new RangeError('cashier workbench amount exceeds safe integer range')
    return next
  }, 0)
}
