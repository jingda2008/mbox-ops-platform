import {collectionHandoffEligible,unresolvedUnpaidStop} from './guest-collection-handoff.js'
import {readCheckoutPoints,type CheckoutPointsView} from './checkout-points-view.js'
import {orderReceivableSql} from './order-collection-sql.js'
import type { ScopedTransaction } from './transaction-runner.js'

export interface GuestTableOrderItemView {
  pointsDiscountMinor?:number
  progressText?:string
  note?: string | null
  id: string
  productId: string
  name: string
  quantity: number
  unitPriceMinor: number
  totalAmountMinor: number
  components: { name: string; quantity: number; progressText?:string }[]
  status: 'submitted' | 'accepted' | 'preparing' | 'ready' | 'delivered' | 'cancelled'
}

export interface GuestTableOrderView {
  tableServiceEnded?: boolean
  refundedAmountMinor?: number
  netCollectedMinor?: number
  points?:CheckoutPointsView
  receivableReductionMinor?:number
  receivableIncreaseMinor?:number
  settlementReviewRequired?:boolean
  canRevokeCallContact?: boolean
  publicId: string
  tableCode?: string
  businessDate?: string
  round: number
  channel: 'guest_qr' | 'staff_assisted' | 'cashier' | 'reservation' | 'integration'
  sourceText: string
  status: 'submitted' | 'confirmed' | 'fulfilling' | 'completed' | 'cancelled'
  visibility: 'shared' | 'private'
  isMine: boolean
  createdAt: string
  canRequestCollectionHelp?: boolean
  productionReleasedAt?: string | null
  paidAt: string | null
  totalAmountMinor: number
  subtotalAmountMinor: number
  discountAmountMinor: number
  paymentStatus: 'unpaid' | 'pending' | 'partially_paid' | 'paid' | 'partially_refunded' | 'refunded'
  paymentAccess: 'available' | 'staff_collecting' | 'payment_in_progress' | 'status_review' | 'not_required'
  payableAmountMinor: number
  currency: string
  pricingKind: 'none' | 'discount' | 'gift'
  pricingLabel: string | null
  items: GuestTableOrderItemView[]
}

interface GuestTableOrderRow extends Record<string, unknown> {
  refunded_amount_minor?: string | number
  gross_paid_minor?: string | number
  receivable_reduction_minor?:string|number
  has_unresolved_unpaid_stop?:boolean
  settled_turnover?: boolean
  closed_item_progress?: string | null
  quantity_facts?:GuestQuantityFacts|null
  item_note: string | null
  collection_help?: boolean
  fulfillment_activated_at?: string | null
  has_call_contact?: boolean
  public_id: string
  round_number: number
  channel: GuestTableOrderView['channel']
  order_status: GuestTableOrderView['status']
  visibility: GuestTableOrderView['visibility']
  is_mine: boolean
  sponsored?: boolean
  order_created_at: string
  paid_at: string | null
  total_amount_minor: string | number
  subtotal_amount_minor: string | number
  discount_amount_minor: string | number
  payment_status: GuestTableOrderView['paymentStatus']
  payment_access: GuestTableOrderView['paymentAccess']
  payable_amount_minor: string | number
  currency: string
  pricing_kind: GuestTableOrderView['pricingKind']
  product_id: string
  item_id: string
  unit_price_minor: string | number
  item_total_amount_minor: string | number
  components: Array<{name:string;quantity:number;quantity_facts?:GuestQuantityFacts|null;closed_item_progress?:string|null}>
  product_name: string
  quantity: number
  item_status: GuestTableOrderItemView['status']
}

export async function loadGuestTableOrders(
  transaction: ScopedTransaction,
  tableSessionId: string,
  customerId: string,
  recoveryOrderId?: string,
): Promise<GuestTableOrderView[]> {
  return loadOrderDetails(transaction, tableSessionId, customerId, undefined, recoveryOrderId)
}

/** The identity comes from the authenticated self context, never a query param.
 * History includes own orders and proven payments from this member's authorization. Merely
 * sharing a table must not grant permanent access to another guest's history. */
export async function loadGuestCustomerOrderHistory(transaction: ScopedTransaction, customerId: string, beforePublicId?: string): Promise<GuestTableOrderView[]> {
  return (await loadOrderDetails(transaction, null, customerId, beforePublicId)).reverse()
}

async function loadOrderDetails(transaction: ScopedTransaction, tableSessionId: string | null, customerId: string, beforePublicId?: string, recoveryOrderId?: string): Promise<GuestTableOrderView[]> {
  // At most 30 orders from any one merged identity can appear in the customer's
  // next 30. Seek each owner's timeline before merging them in global order.
  const orderSource = tableSessionId === null ? `family owner
    CROSS JOIN LATERAL (
      SELECT own.* FROM (
        (SELECT o.* FROM mbox.orders o WHERE o.tenant_id=$1 AND o.store_id=$2 AND o.created_by_customer_id=owner.id
         AND o.status<>'draft' AND ($5::text IS NULL OR (o.created_at,o.id)<(SELECT created_at,id FROM history_cursor))
         ORDER BY o.created_at DESC,o.id DESC LIMIT 30)
        UNION ALL
        SELECT o.* FROM paid_by_member p JOIN mbox.orders o ON o.id=p.order_id
        WHERE p.customer_id=owner.id AND o.created_by_customer_id IS NULL
      ) own
      WHERE own.tenant_id=$1 AND own.store_id=$2
        AND own.status<>'draft'
        AND ($5::text IS NULL OR (own.created_at,own.id)<(SELECT created_at,id FROM history_cursor))
      ORDER BY own.created_at DESC,own.id DESC LIMIT 30
    ) ordering` : 'mbox.orders ordering'
  const result = await transaction.query<GuestTableOrderRow>(`
    WITH RECURSIVE family(id) AS (
      SELECT mbox.canonical_customer_id($1::uuid,$2::uuid,$4::uuid)
      UNION SELECT c.id FROM mbox.customers c JOIN family f ON c.merged_into_customer_id=f.id
      WHERE c.tenant_id=$1 AND c.store_id=$2
    ), paid_by_member AS (
      SELECT x.order_id,b.customer_id,l.table_code FROM mbox.sponsored_orders x
      JOIN mbox.tab_points_requests b ON b.id=x.request_id AND b.order_id=x.order_id AND b.state='applied'
      JOIN mbox.points_sponsorship_tables l ON l.sponsor_id=x.sponsor_id AND l.table_session_id=x.table_session_id
      JOIN mbox.checkout_coupon_order_links paid ON paid.order_id=x.order_id
      JOIN mbox.checkout_point_holds hold ON hold.quote_id=paid.quote_id AND hold.status='consumed'
        AND hold.customer_id=b.customer_id AND hold.points=b.points
      WHERE x.tenant_id=$1 AND x.store_id=$2 AND b.customer_id IN (SELECT id FROM family)
    ), ${tableSessionId===null?`history_cursor AS (
      SELECT c.id,c.created_at FROM mbox.orders c WHERE c.tenant_id=$1 AND c.store_id=$2 AND c.public_id=$5
        AND (c.created_by_customer_id IN (SELECT id FROM family) OR c.id IN(SELECT order_id FROM paid_by_member))
    ),`:''} selected_orders AS (
      SELECT ordering.*,coalesce((SELECT table_code FROM paid_by_member WHERE order_id=ordering.id),venue_table.code) AS original_table_code FROM ${orderSource}
      JOIN mbox.table_sessions original_session ON original_session.tenant_id=ordering.tenant_id
        AND original_session.store_id=ordering.store_id AND original_session.id=ordering.table_session_id
      JOIN mbox.tables venue_table ON venue_table.tenant_id=original_session.tenant_id
        AND venue_table.store_id=original_session.store_id AND venue_table.id=original_session.table_id
      WHERE ordering.tenant_id=$1 AND ordering.store_id=$2
        ${tableSessionId===null?'':`AND (
          ordering.created_by_customer_id IN(SELECT id FROM family) OR ordering.id IN(SELECT order_id FROM paid_by_member)
          OR (NOT EXISTS(SELECT 1 FROM mbox.sponsored_orders x WHERE x.order_id=ordering.id)
            AND (NOT EXISTS(SELECT 1 FROM mbox.points_sponsorship_tables l WHERE l.table_session_id=$3)
              OR (ordering.channel<>'guest_qr' AND ordering.created_by_customer_id IS NULL
                AND ordering.payment_status='unpaid' AND ordering.settlement_mode='table_tab')))
        )`}
        ${tableSessionId === null ? 'ORDER BY ordering.created_at DESC,ordering.id DESC LIMIT 30'
          : recoveryOrderId ? "AND ordering.table_session_id=$3 AND ordering.status<>'draft' AND (ordering.status<>'cancelled' OR (ordering.public_id=$5 AND ordering.created_by_customer_id IN (SELECT id FROM family)))" : "AND ordering.table_session_id=$3 AND ordering.status NOT IN ('draft','cancelled')"}
    ), order_balances AS MATERIALIZED (
      SELECT ordering.id, ordering.tenant_id, ordering.store_id,
        ordering.public_id, ordering.original_table_code, ordering.business_date, ordering.channel, ordering.status,
        ordering.payment_status, ordering.created_by_customer_id,
        ordering.status <> 'cancelled' AND ordering.payment_status IN ('paid','partially_refunded')
          AND NOT (ordering.total_amount_minor>0 AND refunds.goods_returned_minor>=ordering.total_amount_minor
            AND receipt.gross_paid_minor=refunds.refunded_amount_minor)
          AND EXISTS (SELECT 1 FROM mbox.table_customer_left_turnover_events closed
            WHERE (closed.tenant_id,closed.store_id,closed.table_session_id) =
                  (ordering.tenant_id,ordering.store_id,ordering.table_session_id)) AS settled_turnover,
        ${tableSessionId === null ? 'false' : `CASE WHEN ordering.created_by_customer_id IN (SELECT id FROM family) THEN
          (${collectionHandoffEligible('ordering')}) ELSE false END`} AS collection_help,
        ordering.created_at, ordering.fulfillment_activated_at, ordering.currency, ordering.total_amount_minor,
        ordering.subtotal_amount_minor, ordering.discount_amount_minor,
        ordering.total_amount_minor-(${orderReceivableSql('ordering')}) AS receivable_reduction_minor,
        ${unresolvedUnpaidStop('ordering')} AS has_unresolved_unpaid_stop,
        receipt.paid_at, receipt.gross_paid_minor,
        COALESCE(pricing_authorization.kind, 'none') AS pricing_kind,
        mbox.order_collection_due_amount_for_mode(ordering.tenant_id,ordering.store_id,ordering.id,true) AS payable_amount_minor,
        refunds.refunded_amount_minor, refunds.goods_returned_minor
      FROM selected_orders AS ordering
      CROSS JOIN LATERAL (
        SELECT COALESCE(sum(fact.amount_minor),0) AS refunded_amount_minor,
          COALESCE(sum(fact.amount_minor) FILTER (WHERE refund.purpose IS NULL OR refund.purpose='return_goods'),0) AS goods_returned_minor
        FROM mbox.order_refund_facts fact JOIN mbox.refunds refund
          ON (refund.tenant_id,refund.store_id,refund.id)=(fact.tenant_id,fact.store_id,fact.id)
        WHERE (fact.tenant_id,fact.store_id,fact.order_id)=(ordering.tenant_id,ordering.store_id,ordering.id)
          AND fact.status='succeeded'
      ) refunds
      CROSS JOIN LATERAL (
        SELECT max(payment.succeeded_at) AS paid_at, COALESCE(sum(payment.amount_minor),0) AS gross_paid_minor
        FROM mbox.order_payment_facts payment
        WHERE (payment.tenant_id,payment.store_id,payment.order_id)=(ordering.tenant_id,ordering.store_id,ordering.id)
          AND payment.status IN ('succeeded','partially_refunded','refunded')
      ) receipt
      LEFT JOIN mbox.pricing_authorizations AS pricing_authorization
        ON pricing_authorization.tenant_id = ordering.tenant_id
       AND pricing_authorization.store_id = ordering.store_id
       AND pricing_authorization.order_id = ordering.id
       AND pricing_authorization.status = 'consumed'
      WHERE ordering.tenant_id = $1::uuid
        AND ordering.store_id = $2::uuid
        AND ($3::uuid IS NULL OR ordering.table_session_id = $3::uuid)
    ), table_orders AS (
      SELECT ordering.*,
        CASE
          WHEN $3::uuid IS NULL OR ordering.status='cancelled' THEN 'not_required'
          WHEN ordering.has_unresolved_unpaid_stop THEN 'status_review'
          WHEN ordering.payable_amount_minor = 0 THEN 'not_required'
          -- A completed refund is not a public invitation to charge again.
          -- Only a live, cashier-issued recollection authorization may expose
          -- this amount to the table payment flow.
          WHEN ordering.refunded_amount_minor > 0 AND NOT recollection.active THEN 'status_review'
          ELSE 'available'
        END AS payment_access
      FROM order_balances AS ordering
      LEFT JOIN LATERAL (
        SELECT EXISTS(
          SELECT 1 FROM mbox.order_recollection_authorizations recollection_authorization
          WHERE recollection_authorization.tenant_id=ordering.tenant_id AND recollection_authorization.store_id=ordering.store_id
            AND recollection_authorization.order_id=ordering.id AND recollection_authorization.status='active'
            AND recollection_authorization.expires_at>clock_timestamp()
            AND recollection_authorization.amount_minor=ordering.payable_amount_minor
        ) AS active
      ) recollection ON true
    ), visible_orders_unbounded AS (
      SELECT ordering.*,
        row_number() OVER (ORDER BY ordering.created_at, ordering.id)::integer AS round_number
      FROM table_orders AS ordering
    ), visible_orders AS (
      SELECT *
      FROM visible_orders_unbounded AS ordering
      ORDER BY ordering.created_at DESC, ordering.id DESC
      LIMIT CASE WHEN $3::uuid IS NULL THEN 30 ELSE 2147483647 END
    )
    SELECT ordering.public_id, ordering.original_table_code, ordering.business_date::text, ordering.round_number,
      ${tableSessionId === null ? `EXISTS (SELECT 1 FROM mbox.guest_order_call_contacts c
        WHERE (c.tenant_id,c.store_id,c.order_id)=(ordering.tenant_id,ordering.store_id,ordering.id)) AS has_call_contact,` : ''}
      ordering.channel, ordering.status AS order_status, ordering.settled_turnover,
      CASE WHEN $3::uuid IS NULL OR ordering.id IN(SELECT order_id FROM paid_by_member) THEN 'private' ELSE 'shared' END AS visibility,
      (COALESCE(ordering.created_by_customer_id IN (SELECT id FROM family), false) OR ordering.id IN(SELECT order_id FROM paid_by_member)) AS is_mine,
      ordering.id IN(SELECT order_id FROM paid_by_member) AS sponsored,
      ordering.created_at::text AS order_created_at,
      ordering.collection_help,ordering.fulfillment_activated_at::text, ordering.paid_at::text,ordering.total_amount_minor::text,
      ordering.subtotal_amount_minor::text,ordering.discount_amount_minor::text,
      CASE WHEN ordering.payment_status='paid' AND ordering.total_amount_minor>0 AND ordering.goods_returned_minor>=ordering.total_amount_minor
        AND ordering.gross_paid_minor=ordering.refunded_amount_minor
        THEN 'refunded' ELSE ordering.payment_status END AS payment_status,
      ordering.gross_paid_minor::text, ordering.refunded_amount_minor::text, ordering.payment_access,ordering.receivable_reduction_minor::text,ordering.has_unresolved_unpaid_stop,
      ordering.payable_amount_minor::text, ordering.currency, ordering.pricing_kind,
      item.product_id, COALESCE(NULLIF(item.product_snapshot ->> 'name', ''), product.name) AS product_name,
      item.id AS item_id, item.quantity, item.status AS item_status, item.note AS item_note,
      item.unit_price_minor::text, item.total_amount_minor::text AS item_total_amount_minor,
      point_line.discount_minor::text AS points_discount_minor,
      ${guestQuantityFactsSql('item')} AS quantity_facts,
      ${closedItemProgressSql('item')} AS closed_item_progress,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('name',child.product_snapshot->>'name','quantity',child.quantity,'quantity_facts',${guestQuantityFactsSql('child')},'closed_item_progress',${closedItemProgressSql('child')})
        ORDER BY child.created_at,child.id) FROM mbox.order_items child
        WHERE child.tenant_id=item.tenant_id AND child.store_id=item.store_id
          AND child.order_id=item.order_id AND child.parent_order_item_id=item.id), '[]'::jsonb) AS components
    FROM visible_orders AS ordering
    JOIN mbox.order_items AS item
      ON item.tenant_id = $1::uuid
     AND item.store_id = $2::uuid
     AND item.order_id = ordering.id
     AND item.parent_order_item_id IS NULL
    LEFT JOIN mbox.checkout_portion_order_items mapped
      ON (mapped.tenant_id,mapped.store_id,mapped.order_item_id)=(item.tenant_id,item.store_id,item.id)
    LEFT JOIN mbox.checkout_coupon_quote_lines point_line
      ON (point_line.tenant_id,point_line.store_id,point_line.quote_id,point_line.portion_id)
        =(mapped.tenant_id,mapped.store_id,mapped.quote_id,mapped.portion_id)
    JOIN mbox.products AS product
      ON product.tenant_id = item.tenant_id
     AND product.store_id = item.store_id
     AND product.id = item.product_id
    ORDER BY ordering.created_at, ordering.id, item.created_at, item.id
  `, [transaction.scope.tenantId, transaction.scope.storeId, tableSessionId, customerId, ...(tableSessionId === null ? [beforePublicId ?? null] : recoveryOrderId ? [recoveryOrderId] : [])])

  const orders = new Map<string, GuestTableOrderView>()
  for (const row of result.rows) {
    let order = orders.get(row.public_id)
    if (order === undefined) {
      order = {
        publicId: row.public_id,
        ...(row.settled_turnover ? {tableServiceEnded:true} : {}),
        ...(row.has_call_contact && !row.sponsored ? {canRevokeCallContact:true} : {}),
        round: Number(row.round_number),
        channel: row.channel,
        sourceText: orderSourceText(row.channel),
        status: row.order_status,
        visibility: row.visibility,
        isMine: row.is_mine,
        tableCode: String(row.original_table_code ?? ''),
        businessDate: String(row.business_date ?? ''),
        createdAt: timestamp(row.order_created_at),
        ...(row.collection_help !== undefined ? {canRequestCollectionHelp:!row.sponsored && row.collection_help && row.payment_access==='available'} : {}),
        ...(row.fulfillment_activated_at ? {productionReleasedAt:timestamp(row.fulfillment_activated_at)} : {}),
        paidAt: row.paid_at === null ? null : timestamp(row.paid_at),
        totalAmountMinor: safeMinor(row.total_amount_minor),
        subtotalAmountMinor: safeMinor(row.subtotal_amount_minor),
        discountAmountMinor: safeMinor(row.discount_amount_minor),
        ...(row.receivable_reduction_minor===undefined?{}:{receivableReductionMinor:Math.max(0,Number(row.receivable_reduction_minor)),...(Number(row.receivable_reduction_minor)<0?{receivableIncreaseMinor:safeMinor(-Number(row.receivable_reduction_minor))}:{})}),
        ...(row.has_unresolved_unpaid_stop===undefined?{}:{settlementReviewRequired:row.has_unresolved_unpaid_stop}),
        ...(Number(row.refunded_amount_minor) > 0 ? {
          refundedAmountMinor: safeMinor(row.refunded_amount_minor!),
          netCollectedMinor: safeMinor(row.gross_paid_minor!) - safeMinor(row.refunded_amount_minor!),
        } : {}),
        paymentStatus: row.payment_status,
        paymentAccess: row.sponsored?'not_required':row.payment_access,
        payableAmountMinor: row.sponsored||row.payment_access==='status_review'||row.payment_access==='not_required'||row.order_status==='cancelled'?0:safeMinor(row.payable_amount_minor),
        currency: row.currency,
        pricingKind: row.pricing_kind,
        pricingLabel: row.pricing_kind === 'gift'
          ? '门店赠送'
          : row.pricing_kind === 'discount' ? '优惠' : null,
        items: [],
      }
      orders.set(row.public_id, order)
    }
    order.items.push({
      note: row.item_note || null,
      id: row.item_id,
      productId: row.product_id,
      name: row.product_name,
      quantity: Number(row.quantity),
      unitPriceMinor: safeMinor(row.unit_price_minor),
      ...(row.points_discount_minor == null ? {} : {pointsDiscountMinor:safeMinor(String(row.points_discount_minor))}),
      totalAmountMinor: safeMinor(row.item_total_amount_minor),
      components: row.components.map(component=>({name:component.name,quantity:component.quantity,
        ...quantityProgress(component.quantity_facts,component.closed_item_progress)})),
      ...quantityProgress(row.quantity_facts,row.closed_item_progress),
      status: row.item_status,
    })
  }
  const points=await readCheckoutPoints(transaction,[...orders.keys()],true)
  for(const [key,value] of points){const order=orders.get(key);if(order){order.points=value;order.pricingLabel='积分抵扣 '+value.used+' 分'+(value.restored?'，已返还 '+value.restored+' 分，恢复可用 '+value.credited+' 分'+(value.restored>value.credited?'（'+(value.restored-value.credited)+' 分原批次已过期）':''):'')}}
  return [...orders.values()]
}

// Older unportioned orders have no per-unit history. Only an employee's original
// KDS receipt proves preparation. A closed visit by itself proves neither delivery nor return.
function closedItemProgressSql(item: 'item' | 'child') {
  return `CASE WHEN ordering.settled_turnover AND ${item}.status='cancelled' THEN
    CASE WHEN EXISTS (SELECT 1 FROM mbox.audit_events audit
      WHERE (audit.tenant_id,audit.store_id,audit.object_type,audit.object_id) =
            (${item}.tenant_id,${item}.store_id,'order_item',${item}.id::text)
        AND audit.action='order_item.refund_fulfillment_cancelled') THEN '已退菜'
    ELSE (SELECT CASE
      WHEN bool_or(event.to_status='cancelled' AND event.metadata->>'source'='confirmed_refund') THEN '已退菜'
      WHEN bool_or(event.to_status='cancelled') THEN '已取消'
      WHEN bool_or(event.to_status='ready' AND event.actor_employee_id IS NOT NULL) THEN '已出品'
      WHEN ${item}.product_snapshot->>'productKind'='bundle' THEN '已收台'
      ELSE '已收台 · 未确认出品' END
      FROM mbox.kds_tasks task JOIN mbox.kds_task_events event
        ON (event.tenant_id,event.store_id,event.kds_task_id)=(task.tenant_id,task.store_id,task.id)
      WHERE (task.tenant_id,task.store_id,task.order_item_id)=(${item}.tenant_id,${item}.store_id,${item}.id)
        AND task.remake_of_task_id IS NULL)
    END END`
}

interface GuestQuantityFacts {turnoverClosed?:number;turnoverReady?:number;remakePreparing?:number;remakeReady?:number;remakeDelivered?:number;remakePending?:number;redelivery?:number;total:number;held:number;stopped:number;preparing:number;ready:number;delivered:number}
function guestQuantityFactsSql(item:'item'|'child'){
  return `(SELECT CASE WHEN count(*)>0 THEN jsonb_build_object('total',count(*),
    'held',count(*) FILTER(WHERE unit.held_by_case_id IS NOT NULL AND NOT unit.operationally_stopped),
    'stopped',count(*) FILTER(WHERE unit.operationally_stopped),
    'turnoverClosed',count(*) FILTER(WHERE unit.stopped_by_case_id IS NULL AND unit.closed_by_turnover_event_id IS NOT NULL),
    'turnoverReady',count(*) FILTER(WHERE unit.stopped_by_case_id IS NULL AND unit.closed_by_turnover_event_id IS NOT NULL
      AND latest.id IS NULL AND unit.production_state='ready'),
    'preparing',count(*) FILTER(WHERE latest.id IS NULL AND unit.production_state IN ('unmade','started') AND unit.held_by_case_id IS NULL AND NOT unit.operationally_stopped),
    'ready',count(*) FILTER(WHERE latest.id IS NULL AND unit.production_state='ready' AND unit.held_by_case_id IS NULL AND NOT unit.operationally_stopped),
    'delivered',count(*) FILTER(WHERE unit.production_state='delivered'),
    'remakePreparing',count(*) FILTER(WHERE latest.cancelled_at IS NULL AND latest.production_state IN ('unmade','started') AND unit.held_by_case_id IS NULL AND NOT unit.operationally_stopped),
    'remakeReady',count(*) FILTER(WHERE latest.cancelled_at IS NULL AND latest.production_state='ready' AND unit.held_by_case_id IS NULL AND NOT unit.operationally_stopped),
    'remakeDelivered',count(*) FILTER(WHERE latest.cancelled_at IS NULL AND latest.production_state='delivered'),
    'remakePending',count(*) FILTER(WHERE latest.cancelled_at IS NOT NULL AND NOT unit.operationally_stopped),
    'redelivery',count(*) FILTER(WHERE EXISTS(SELECT 1 FROM mbox.quantity_redelivery_units part WHERE part.tenant_id=unit.tenant_id AND part.store_id=unit.store_id AND part.unit_id=unit.id AND part.outcome IS NULL))) END FROM mbox.order_item_quantity_units unit
    LEFT JOIN LATERAL(SELECT part.id,part.production_state,part.cancelled_at FROM mbox.quantity_remake_units part WHERE part.tenant_id=unit.tenant_id AND part.store_id=unit.store_id AND part.unit_id=unit.id ORDER BY part.generation DESC LIMIT 1) latest ON true
    WHERE unit.tenant_id=${item}.tenant_id AND unit.store_id=${item}.store_id AND unit.order_item_id=${item}.id)`
}
function quantityProgress(facts:GuestQuantityFacts|null|undefined, closedProgress?:string|null):{progressText?:string}{
  if(!facts)return closedProgress ? {progressText:closedProgress} : {}
  if(closedProgress==='已退菜')return {progressText:closedProgress}
  const closed = closedProgress && closedProgress!=='已取消' ? facts.turnoverClosed??0 : 0
  const readyBeforeClose = closed ? facts.turnoverReady??0 : 0
  const parts:Array<[string,number]>=[['暂停',facts.held],['已停止',facts.stopped-closed],['已出品',readyBeforeClose],['已收台',closed-readyBeforeClose],['准备中',facts.preparing],['已备齐',facts.ready],['已送达记录',facts.delivered],['待补送',facts.redelivery??0],['重新准备中',facts.remakePreparing??0],['重做已备齐',facts.remakeReady??0],['重做已送达',facts.remakeDelivered??0],['门店处理中',facts.remakePending??0]]
  if(!Number.isSafeInteger(facts.total)||facts.total<1||parts.some(([,count])=>!Number.isSafeInteger(count)||count<0||count>facts.total))throw new Error('原商品数量进度无效')
  return {progressText:parts.filter(([,count])=>count>0).map(([label,count])=>`${label} ${count} 份`).join(' · ')}
}

function safeMinor(value: string | number): number {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error('订单金额无效')
  return parsed
}

function timestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value)
}

function orderSourceText(channel: GuestTableOrderView['channel'] | string): string {
  return ({
    guest_qr: '顾客扫码点单',
    staff_assisted: '服务员协助点单',
    cashier: '门店收银下单',
    reservation: '预约订单',
    integration: '第三方订单',
  } as Record<string, string>)[channel] || '点单来源待确认'
}
