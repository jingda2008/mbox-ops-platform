import { appendAuditEvent } from './command-executor.js'
import type { ActivityContactProtectionKeyring } from './personal-contact-protection.js'
import {DiningTicketRequiredError} from './ticket-dining-session.js'
import {authorizeSponsor,identifySponsor,revokeSponsor,sponsorshipBoard,sponsorOrderReceipt} from './points-sponsorship.js'
import {DuplicateSponsorOrder} from './sponsor-order-review.js'
import {sponsorList,sponsorDetails,settleSponsorBatch} from './sponsor-cashier.js'
import {offerTabPoints} from './existing-tab-points.js'
import {CheckoutCartPricingError} from './checkout-cart-pricing.js'
import {staffPointsProposal} from './assisted-points-proposal.js'
import type {OriginalReceiptSummary} from '../../src/shared/cashier-workbench-contracts.js'
import { ChannelPricingRepository } from './channel-pricing-repository.js'
import {IdempotencyReceiptUnavailableError} from './command-executor.js'
import { reauthorizingCommands } from './staff-authorized-command.js'
import {TablePrepaymentError} from './table-prepayment-repository.js'
import {TableMinimumSpendNotMetError} from './table-minimum-spend.js'
import { ProductSaleQuantityUnavailableError } from './product-sale-quantity-repository.js'
import {nativePhysicalExecutor,isNativePhysicalKey,NativePhysicalNotCommittedError} from './native-physical-command.js'
import {QuantityRemakeCommandService} from './quantity-remake-command-service.js'
import {pickupWorkflowApiPlugin} from './pickup-workflow-api.js'
import {orderReceivableSql} from './order-collection-sql.js'
import {lockQuantityTaskOrders} from './quantity-task-lock.js'
import {executeQuantityKdsAction} from './quantity-kds-action.js'
import {ItemQuantityConflict} from './order-item-quantity-plan.js'
import { synchronizeRefundedCancelledItem } from './refunded-fulfillment-repair.js'
import {pendingTablePaymentSql} from './session-money-sql.js'
import { createHash, randomUUID } from 'node:crypto'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import type {
  CommandExecution,
  CommandOutcome,
  JsonCodec,
  JsonObject,
  NormalizedCommandExecutor,
} from './command-executor.js'
import {
  AssistedOrderContextDeniedError,
  AssistedOrderContextRepository,
} from './assisted-order-context.js'
import {
  IdempotencyConflictError,
  IdempotencyInProgressError,
  IdempotencyRecordError,
} from './command-executor.js'
import type {
  CommerceCommandService,
  SubmittedCommerceResult,
} from './commerce-command-service.js'
import type {
  FulfillmentQueryService,
} from './fulfillment-query-service.js'
import {
  FULFILLMENT_VIEW_ALL_PERMISSION,
  KDS_DELIVER_PERMISSION,
  KDS_EXCEPTION_MANAGE_PERMISSION,
  KDS_PREPARE_PERMISSION,
} from './fulfillment-query-service.js'
import {
  InventoryBalanceMissingError,
  InventoryRepository,
  InventoryRecipeMissingError,
  InsufficientInventoryError,
} from './inventory-repository.js'
import { FulfillmentCapacityUnavailableError } from './fulfillment-capacity-repository.js'
import {
  KdsAuthorizationError,
  NormalizedKdsAuthorization,
} from './kds-authorization-policy.js'
import {
  KdsRepository,
  KdsTransitionError,
  type KdsStatus,
  type KdsTask,
} from './kds-repository.js'
import {
  OrderDeliveryBlockedError,
  OrderProductUnavailableError,
  OrderRepository,
  TableSessionUnavailableForOrderError,
  type OrderItem,
} from './order-repository.js'
import { PricingAuthorizationDeniedError } from './pricing-authorization-policy.js'
import {
  NormalizedAuthenticationRequiredError,
  NormalizedStoreUnavailableError,
  TrustedStoreScopeError,
} from './normalized-request-context.js'
import {
  StaffAccessDeniedError,
  StaffAccessRepository,
  StaffNotFoundError,
} from './staff-access-repository.js'
import {
  assertEmployeeTableSessionAccess,
  assertEmployeeTableSessionReadAccess,
  EmployeeTableAccessDeniedError,
} from './employee-table-access.js'
import { StaffSessionNotFoundError } from './staff-session-repository.js'
import type {
  ScopedPostgresTransactionRunner,
  ScopedTransaction,
  StoreScope,
} from './transaction-runner.js'

export interface CommerceKdsRequestContext {
  scope: Readonly<StoreScope>
  employeeId: string
  staffSessionId: string
  deviceAccessLeaseId: string
  businessDate: string
}

type CommerceCommandPort = Pick<CommerceCommandService, 'submitOrder'>
type FulfillmentQueryPort = Pick<FulfillmentQueryService, 'getStaffWorkQueue'>
type CommandExecutorPort = Pick<NormalizedCommandExecutor, 'execute'>
type StaffAccessTransactionPort = Pick<ScopedPostgresTransactionRunner, 'run'>
type KdsRepositoryPort = Pick<KdsRepository, 'accept' | 'startPreparing' | 'markReady' | 'cancel' | 'fail' | 'create'>
type OrderRepositoryPort = Pick<OrderRepository, 'markDelivered'>

export interface CommerceKdsApiOptions {
  orderContactProtection?: ActivityContactProtectionKeyring
  threeScreenWorkflowEnabled?:boolean
  quantityActionsEnabled?:boolean
  commerce: CommerceCommandPort
  fulfillmentQuery: FulfillmentQueryPort
  commandExecutor: CommandExecutorPort
  staffAccessTransactions: StaffAccessTransactionPort
  resolveContext(request: FastifyRequest): Promise<CommerceKdsRequestContext> | CommerceKdsRequestContext
  createKdsRepository(transaction: ScopedTransaction): KdsRepositoryPort
  createOrderRepository(transaction: ScopedTransaction): OrderRepositoryPort
  resolveOpenTableSessionId?: (
    scope: Readonly<StoreScope>,
    tableId: string,
  ) => Promise<string | null>
  onlinePaymentAvailable?: boolean
  resolveOnlinePaymentAvailable?: (scope: Readonly<StoreScope>) => Promise<boolean>
  onlinePaymentProvider?: 'postar' | 'simulation' | null
}

type KdsAction =
  | 'accept'
  | 'start'
  | 'complete'
  | 'completeAndDeliver'
  | 'pickUp'
  | 'pickupAndDeliver'
  | 'deliver'
  | 'fail'

interface KdsCommandTarget {
  productionAllowed: boolean
  quantityManaged?:boolean
  task: KdsTask
  orderItemId: string
  orderId: string
  tableSessionId: string
  tableId: string
  tableCode: string
  productId: string
  productName: string
  specification: string
  fulfillmentNote: string
  queuedAt: string
}

interface KdsActionResult {
  deliveredAt?: string | null
  deliveredBy?: string | null
  affectedUnitIds?:string[]
  affectedQuantity?:number
  task: KdsTask
  target: KdsCommandTarget
  orderItem: OrderItem | null
  fulfillmentStatus: 'pending' | 'in_progress' | 'ready' | 'delivered' | 'cancelled' | 'failed'
  exceptionEvidence: JsonObject | null
}

interface KdsExceptionReason {
  code: string
  note: string
}

interface ApiErrorBody {
  error: {
    code: string
    message: string
    referenceId?: string
    conflictingOrderId?:string
  }
}

interface KdsTaskLockRow extends Record<string, unknown> {
  id: string
  order_item_id: string
  remake_of_task_id: string | null
  station_code: 'bar' | 'kitchen' | 'cashier'
  status: KdsStatus
  priority: number
  quantity: number
  assigned_employee_id: string | null
  due_at: string | null
  next_action_at: string
  accepted_at: string | null
  ready_at: string | null
  cancelled_at: string | null
  created_at: string
}

interface KdsTargetDetailRow extends Record<string, unknown> {
  production_allowed: boolean
  quantity_managed?:boolean
  order_item_id: string
  order_id: string
  table_session_id: string
  table_id: string
  table_code: string
  product_id: string
  product_name: string
  specification: string
  product_snapshot: JsonObject
  fulfillment_note: string | null
}

export class CommerceKdsRequestError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 400,
  ) {
    super(message)
    this.name = 'CommerceKdsRequestError'
  }
}

class CommerceKdsCapabilityError extends Error {
  constructor(public readonly capability: string) {
    super(`当前员工缺少操作权限：${capability}`)
    this.name = 'CommerceKdsCapabilityError'
  }
}

class CommerceKdsActorBindingError extends Error {
  constructor() {
    super('请求中的员工身份与当前登录员工不一致')
    this.name = 'CommerceKdsActorBindingError'
  }
}

class KdsTaskNotFoundError extends Error {
  constructor(taskId: string) {
    super(`KDS任务不存在：${taskId}`)
    this.name = 'KdsTaskNotFoundError'
  }
}

export interface StaffTablePaymentOrderView {
  id: string
  publicId: string
  currency: string
  paymentStatus: string
  outstandingAmountMinor: number
  hasOnlinePaymentInProgress: boolean
  unresolvedOnlinePaymentId: string | null
  unresolvedPayment?: {id: string; publicId: string; amountMinor: number; currency: string}
}

export type StaffTableOrderItemFulfillmentStatus =
  | 'delivered'
  | 'ready_for_delivery'
  | 'preparing'
  | 'pending'
  | 'awaiting_payment'
  | 'not_required'
  | 'cancelled'
  | 'attention'

export interface StaffTableOrderDetailView {
  hasCallContact?:boolean
  originalMinor?:number
  receipts?: OriginalReceiptSummary[]
  releasedAt?: string
  printReceipts?: Array<{station:string; acceptedAt:string}>
  productionMessage?: string
  collectionSettled?: boolean
  outstandingAmountMinor?: number
  publicId: string
  paymentStatus?: string
  totalAmountMinor?: number
  stoppedAmountMinor?:number
  receivableIncreaseMinor?:number
  replacementSource?:{orderPublicId:string;orderItemId:string}
  items: Array<{
    id: string
    productName: string
    quantity: number
    pointsMinor?:number
    unitPriceMinor?: number
    totalAmountMinor?: number
    includedInBundle?: boolean
    refundedAmountMinor?: number
    quantities?:{total:number;held:number;stopped:number;ready:number;delivered:number;pending:number}
    fulfillmentStation: 'bar' | 'kitchen' | 'cashier' | 'none'
    fulfillmentStatus: StaffTableOrderItemFulfillmentStatus
  }>
}

interface StaffTableOrderDetailRow extends Record<string, unknown> {
  released_at?:string
  print_receipts?:StaffTableOrderDetailView['printReceipts']
  production_message?: string
  production_paused?: boolean
  receipts?: OriginalReceiptSummary[]
  collection_settled?: boolean
  outstanding_amount_minor?: string | number
  order_id: string
  order_public_id: string
  replacement_source?:{orderPublicId:string;orderItemId:string}|null
  original_minor?:string; points_minor?:string
  order_status: string
  order_fulfillment_state: string
  order_payment_status: string
  refunded_amount_minor: string | number
  quantity_facts?:{total:number;held:number;stopped:number;ready:number;delivered:number;pending:number}|null
  item_id: string
  product_name: string
  quantity: string | number
  fulfillment_station: 'bar' | 'kitchen' | 'cashier' | 'none'
  item_status: 'submitted' | 'accepted' | 'preparing' | 'ready' | 'delivered' | 'cancelled'
  kds_status: KdsStatus | null
}

/**
 * Read-only item progress for one active table session.  Item delivery is
 * authoritative: a ready KDS task is explicitly still waiting to be served.
 */
export async function listTableOrderDetailsForSession(
  transaction: ScopedTransaction,
  tableSessionId: string,
): Promise<StaffTableOrderDetailView[]> {
  const result = await transaction.query<StaffTableOrderDetailRow>(`
    WITH balances AS MATERIALIZED (
      SELECT o.*, (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'publicId',p.public_id,'paidAt',p.succeeded_at,'provider',p.provider,'amountMinor',p.amount_minor,'shared',p.payable_kind IN ('order_batch','table_prepayment'),
        'refundMinor',COALESCE((SELECT sum(r.amount_minor) FROM mbox.order_refund_facts r WHERE
          (r.tenant_id,r.store_id,r.order_id,r.payment_id)=(o.tenant_id,o.store_id,o.id,p.id) AND r.status='succeeded'),0))
        ORDER BY p.created_at,p.id),'[]'::jsonb) FROM mbox.order_payment_facts p WHERE
          (p.tenant_id,p.store_id,p.order_id)=(o.tenant_id,o.store_id,o.id)
          AND p.status IN ('succeeded','partially_refunded','refunded')) AS receipts,
        mbox.order_consumption_settled(o.tenant_id,o.store_id,o.id) AS collection_settled,
        mbox.order_collection_due_amount_for_mode(o.tenant_id,o.store_id,o.id,true) AS outstanding_amount_minor
      FROM mbox.orders o WHERE (o.tenant_id,o.store_id,o.table_session_id)=($1,$2,$3)
    ), production AS (
      SELECT o.*, (o.settlement_mode='immediate_payment' AND o.fulfillment_state='active'
        AND o.status IN ('submitted','confirmed','fulfilling') AND NOT o.collection_settled
        AND o.outstanding_amount_minor>0 AND mbox.order_collection_due_amount(o.tenant_id,o.store_id,o.id)>0
        AND EXISTS (SELECT 1 FROM mbox.order_items i WHERE (i.tenant_id,i.store_id,i.order_id)=(o.tenant_id,o.store_id,o.id)
          AND i.fulfillment_station IN ('bar','kitchen') AND i.status NOT IN ('cancelled','delivered'))) AS production_paused
      FROM balances o
    ), originals AS MATERIALIZED (
      SELECT o.*, (SELECT jsonb_agg(jsonb_build_object('station',j.station_code,'acceptedAt',j.printed_at) ORDER BY j.printed_at,j.id)
        FROM mbox.print_jobs j WHERE (j.tenant_id,j.store_id)=(o.tenant_id,o.store_id)
          AND j.print_snapshot->>'kind' IN ('bar_production','kitchen_production')
          AND j.print_snapshot->>'ticketReference'=o.public_id AND j.reprint_of_job_id IS NULL
          AND j.printed_at IS NOT NULL AND j.status='printed') AS print_receipts,
        CASE WHEN o.status='cancelled' THEN NULL
        WHEN o.production_paused THEN '本单尚欠款，已暂停制作。请收银核对原单差额'
        WHEN o.fulfillment_state='active' AND o.collection_settled
          AND EXISTS (SELECT 1 FROM mbox.order_items i JOIN mbox.kds_tasks k ON (k.tenant_id,k.store_id,k.order_item_id)=(i.tenant_id,i.store_id,i.id)
            WHERE (i.tenant_id,i.store_id,i.order_id)=(o.tenant_id,o.store_id,o.id) AND i.fulfillment_station IN ('bar','kitchen') AND k.status NOT IN ('cancelled','failed'))
          AND NOT EXISTS (SELECT 1 FROM mbox.order_items i WHERE (i.tenant_id,i.store_id,i.order_id)=(o.tenant_id,o.store_id,o.id)
            AND i.fulfillment_station IN ('bar','kitchen') AND i.status<>'cancelled' AND NOT EXISTS (
              SELECT 1 FROM mbox.kds_tasks k WHERE (k.tenant_id,k.store_id,k.order_item_id)=(i.tenant_id,i.store_id,i.id) AND k.status NOT IN ('cancelled','failed')))
          THEN '已结清，已送制作'
        WHEN o.total_amount_minor>0 AND o.channel='staff_assisted' AND o.created_by_employee_id IS NOT NULL AND o.settlement_mode='table_tab'
          AND o.outstanding_amount_minor>0 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(o.receipts) receipt WHERE (receipt->>'refundMinor')::bigint>0) THEN '员工挂桌账，未收齐，可制作'
        END AS production_message FROM production o
    )
    SELECT order_header.status IN ('submitted','confirmed','fulfilling') AND order_header.payment_status<>'refunded'
      AND EXISTS (SELECT 1 FROM mbox.guest_order_call_contacts c
        WHERE (c.tenant_id,c.store_id,c.order_id)=(order_header.tenant_id,order_header.store_id,order_header.id)) AS has_call_contact,
      order_header.production_paused,order_header.receipts,order_header.collection_settled,order_header.outstanding_amount_minor,order_header.production_message,order_header.id AS order_id,order_header.public_id AS order_public_id,
      order_header.fulfillment_activated_at::text AS released_at,order_header.print_receipts,
      order_header.status AS order_status,order_header.fulfillment_state AS order_fulfillment_state,
      order_header.payment_status AS order_payment_status,
      order_header.total_amount_minor AS order_total_amount_minor,
      (SELECT jsonb_build_object('orderPublicId',original.public_id,'orderItemId',(
          SELECT min(unit.order_item_id::text) FROM mbox.item_after_sales_case_units selected JOIN mbox.order_item_quantity_units unit
            ON unit.tenant_id=selected.tenant_id AND unit.store_id=selected.store_id AND unit.id=selected.unit_id
          WHERE selected.tenant_id=link.tenant_id AND selected.store_id=link.store_id AND selected.case_id=link.case_id))
        FROM mbox.item_after_sales_replacement_orders link JOIN mbox.item_after_sales_cases source ON source.tenant_id=link.tenant_id AND source.store_id=link.store_id AND source.id=link.case_id
        JOIN mbox.orders original ON original.tenant_id=source.tenant_id AND original.store_id=source.store_id AND original.id=source.order_id
        WHERE link.tenant_id=order_header.tenant_id AND link.store_id=order_header.store_id AND link.order_id=order_header.id) AS replacement_source,
      order_header.total_amount_minor-(${orderReceivableSql('order_header')}) AS stopped_amount_minor,
      COALESCE((SELECT sum(ri.amount_minor) FROM mbox.refund_items ri JOIN mbox.refunds r
        ON r.tenant_id=ri.tenant_id AND r.store_id=ri.store_id AND r.id=ri.refund_id
        WHERE ri.tenant_id=item.tenant_id AND ri.store_id=item.store_id AND ri.order_item_id=item.id
          AND r.status='succeeded'),0) AS refunded_amount_minor,
      (SELECT CASE WHEN count(*)>0 THEN jsonb_build_object('total',count(*),'held',count(*) FILTER(WHERE unit.held_by_case_id IS NOT NULL AND NOT unit.operationally_stopped),
        'stopped',count(*) FILTER(WHERE unit.operationally_stopped),'ready',count(*) FILTER(WHERE unit.production_state='ready' AND unit.held_by_case_id IS NULL AND NOT unit.operationally_stopped),
        'delivered',count(*) FILTER(WHERE unit.production_state='delivered'),'pending',count(*) FILTER(WHERE unit.production_state<>'delivered' AND NOT unit.operationally_stopped)) END FROM mbox.order_item_quantity_units unit
        WHERE unit.tenant_id=item.tenant_id AND unit.store_id=item.store_id AND unit.order_item_id=item.id) AS quantity_facts,
      item.id AS item_id,order_header.subtotal_amount_minor AS original_minor,
      (SELECT q.discount_minor FROM mbox.checkout_portion_order_items m JOIN mbox.checkout_coupon_quote_lines q
        USING(tenant_id,store_id,quote_id,portion_id) JOIN mbox.checkout_point_holds h USING(tenant_id,store_id,quote_id)
        WHERE (m.tenant_id,m.store_id,m.order_item_id)=(item.tenant_id,item.store_id,item.id) AND h.status='consumed') AS points_minor,
      COALESCE(NULLIF(item.product_snapshot->>'name',''),product.name,'商品') AS product_name,
      item.quantity,item.unit_price_minor,item.total_amount_minor,item.parent_order_item_id,item.fulfillment_station,item.status AS item_status,kds.status AS kds_status
    FROM originals order_header
    JOIN mbox.order_items item
      ON item.tenant_id=order_header.tenant_id AND item.store_id=order_header.store_id
     AND item.order_id=order_header.id
    LEFT JOIN mbox.products product
      ON product.tenant_id=item.tenant_id AND product.store_id=item.store_id
     AND product.id=item.product_id
    LEFT JOIN LATERAL (
      SELECT task.status
      FROM mbox.kds_tasks task
      WHERE task.tenant_id=item.tenant_id AND task.store_id=item.store_id
        AND task.order_item_id=item.id
      ORDER BY CASE task.status
        WHEN 'ready' THEN 0
        WHEN 'preparing' THEN 1
        WHEN 'accepted' THEN 2
        WHEN 'pending' THEN 3
        WHEN 'failed' THEN 4
        WHEN 'cancelled' THEN 5
        ELSE 6
      END,task.created_at DESC,task.id DESC
      LIMIT 1
    ) kds ON true
    WHERE order_header.tenant_id=$1::uuid AND order_header.store_id=$2::uuid
      AND order_header.table_session_id=$3::uuid AND order_header.status<>'draft'
      AND (order_header.status<>'cancelled' OR order_header.payment_status IN ('refunded','partially_refunded'))
    ORDER BY order_header.created_at DESC,order_header.id DESC,item.created_at,item.id
  `, [transaction.scope.tenantId, transaction.scope.storeId, tableSessionId])
  const orders = new Map<string, StaffTableOrderDetailView>()
  for (const row of result.rows) {
    const order = orders.get(row.order_id) ?? {
      publicId: row.order_public_id,
      ...(row.released_at ? {releasedAt:new Date(row.released_at).toISOString()}:{}),
      ...(row.print_receipts ? {printReceipts:row.print_receipts}:{}),
      ...(row.has_call_contact === true ? {hasCallContact:true} : {}),
      originalMinor:row.original_minor==null?undefined:Number(row.original_minor),
      ...(row.replacement_source?{replacementSource:row.replacement_source}:{}),
      ...(typeof row.collection_settled === 'boolean' ? {collectionSettled:row.collection_settled,outstandingAmountMinor:Number(row.outstanding_amount_minor)} : {}),
      ...(row.receipts ? {receipts:row.receipts} : {}),
      ...(row.production_message ? {productionMessage:row.production_message} : {}),
      paymentStatus: row.order_payment_status,
      totalAmountMinor: row.order_total_amount_minor == null ? undefined : Number(row.order_total_amount_minor),
      ...(Number(row.stopped_amount_minor??0)>0?{stoppedAmountMinor:Number(row.stopped_amount_minor)}:Number(row.stopped_amount_minor??0)<0?{receivableIncreaseMinor:-Number(row.stopped_amount_minor)}:{}),
      items: [],
    }
    order.items.push({
      id: row.item_id,
      productName: row.product_name,
      quantity: Number(row.quantity),
      pointsMinor:row.points_minor==null?undefined:Number(row.points_minor),
      unitPriceMinor: row.unit_price_minor == null ? undefined : Number(row.unit_price_minor),
      totalAmountMinor: row.total_amount_minor == null ? undefined : Number(row.total_amount_minor),
      includedInBundle: row.parent_order_item_id != null,
      refundedAmountMinor: row.refunded_amount_minor == null ? undefined : Number(row.refunded_amount_minor),
      ...(row.quantity_facts?{quantities:row.quantity_facts}:{}),
      fulfillmentStation: row.fulfillment_station,
      fulfillmentStatus: tableOrderItemFulfillmentStatus(row),
    })
    orders.set(row.order_id, order)
  }
  return [...orders.values()]
}

function tableOrderItemFulfillmentStatus(row: StaffTableOrderDetailRow): StaffTableOrderItemFulfillmentStatus {
  if (row.item_status === 'delivered') return 'delivered'
  if (row.item_status === 'cancelled' || row.order_status === 'cancelled') return 'cancelled'
  if (row.fulfillment_station === 'none') return 'not_required'
  if (row.order_fulfillment_state === 'awaiting_payment') return 'awaiting_payment'
  if (row.order_fulfillment_state !== 'active') return 'attention'
  if (row.production_paused) return 'attention'
  if (row.kds_status === 'ready') return 'ready_for_delivery'
  if (row.kds_status === 'preparing' || row.kds_status === 'accepted') return 'preparing'
  if (row.kds_status === 'pending' || row.kds_status === null) return 'pending'
  return 'attention'
}

export async function listTablePaymentOrdersForSession(
  transaction: ScopedTransaction,
  tableSessionId: string,
  excludedOrderIds: string[] = [],
): Promise<StaffTablePaymentOrderView[]> {
  const result = await transaction.query<{
    id: string
    public_id: string
    currency: string
    payment_status: string
    outstanding_amount_minor: string | number
    has_online_payment_in_progress: boolean | null
    unresolved_online_payment_id: string | null
    pending_public_id: string | null
    pending_amount: string | null
  }>(`
    SELECT order_header.id,order_header.public_id,order_header.currency,order_header.payment_status,
      mbox.order_collection_due_amount_for_mode(order_header.tenant_id,order_header.store_id,order_header.id,true)
        AS outstanding_amount_minor,
      pending.has_online_payment_in_progress,
      pending.unresolved_online_payment_id, pending.pending_public_id, pending.pending_amount
    FROM mbox.orders order_header
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(refund_row.amount_minor) FILTER (WHERE refund_row.status='succeeded'),0)::bigint
        AS refunded_amount_minor
      FROM mbox.order_refund_facts refund_row
      WHERE refund_row.tenant_id=order_header.tenant_id AND refund_row.store_id=order_header.store_id
        AND refund_row.order_id=order_header.id
    ) refund ON true
    LEFT JOIN LATERAL (
      SELECT payment.id AS unresolved_online_payment_id, original.public_id AS pending_public_id, original.amount_minor::text AS pending_amount,
        true AS has_online_payment_in_progress
      FROM mbox.order_payment_facts payment
      JOIN mbox.payments original ON (original.tenant_id,original.store_id,original.id)=(payment.tenant_id,payment.store_id,payment.id)
      WHERE payment.tenant_id=order_header.tenant_id AND payment.store_id=order_header.store_id
        AND payment.order_id=order_header.id AND payment.status='pending'
        AND payment.provider IN ('wechat','postar','simulation')
        AND payment.retry_released_at IS NULL
      ORDER BY payment.created_at DESC,payment.id DESC
      LIMIT 1
    ) pending ON true
    LEFT JOIN LATERAL (
      SELECT EXISTS(
        SELECT 1 FROM mbox.order_recollection_authorizations recollection_authorization
        WHERE recollection_authorization.tenant_id=order_header.tenant_id
          AND recollection_authorization.store_id=order_header.store_id
          AND recollection_authorization.order_id=order_header.id
          AND recollection_authorization.status='active'
          AND recollection_authorization.expires_at>clock_timestamp()
          AND recollection_authorization.amount_minor=mbox.order_collection_due_amount_for_mode(order_header.tenant_id,order_header.store_id,order_header.id,true)
      ) AS active
    ) recollection ON true
    WHERE order_header.tenant_id=$1::uuid AND order_header.store_id=$2::uuid
      AND order_header.table_session_id=$3::uuid AND order_header.status<>'cancelled'
      AND NOT (order_header.id=ANY($4::uuid[]))
      AND mbox.order_collection_due_amount_for_mode(order_header.tenant_id,order_header.store_id,order_header.id,true)>0
      -- A server can collect only an ordinary unpaid balance, or a balance
      -- that a cashier explicitly reopened after a completed refund.
      AND (refund.refunded_amount_minor=0 OR recollection.active)
    ORDER BY order_header.created_at DESC,order_header.id DESC
    LIMIT 20
  `, [transaction.scope.tenantId, transaction.scope.storeId, tableSessionId, excludedOrderIds])
  return result.rows.map((row) => ({
    id: row.id,
    publicId: row.public_id,
    currency: row.currency,
    paymentStatus: row.payment_status,
    outstandingAmountMinor: Number(row.outstanding_amount_minor),
    hasOnlinePaymentInProgress: row.has_online_payment_in_progress === true,
    unresolvedOnlinePaymentId: row.unresolved_online_payment_id,
    ...(row.unresolved_online_payment_id && row.pending_public_id && row.pending_amount ? {unresolvedPayment:{
      id:row.unresolved_online_payment_id, publicId:row.pending_public_id, amountMinor:Number(row.pending_amount), currency:row.currency,
    }} : {}),
  }))
}

export async function listTablePendingReview(transaction: ScopedTransaction, tableSessionId: string) {
  const attempts = await transaction.query<{
    id: string; publicId: string; amountMinor: string; currency: string; orderIds: string[]; orderLabels: string[]
  }>(`
    SELECT payment.id, payment.public_id AS "publicId", payment.amount_minor::text AS "amountMinor",
      payment.currency, array_agg(DISTINCT o.id) AS "orderIds", array_agg(DISTINCT o.public_id ORDER BY o.public_id) AS "orderLabels"
    FROM mbox.orders o
    JOIN mbox.order_payment_facts p ON (p.tenant_id,p.store_id,p.order_id)=(o.tenant_id,o.store_id,o.id)
    JOIN mbox.payments payment ON (payment.tenant_id,payment.store_id,payment.id)=(p.tenant_id,p.store_id,p.id)
    WHERE (o.tenant_id,o.store_id,o.table_session_id)=($1,$2,$3) AND ${pendingTablePaymentSql}
    GROUP BY payment.id,payment.public_id,payment.amount_minor,payment.currency,payment.created_at
    ORDER BY payment.created_at,payment.id
  `, [transaction.scope.tenantId,transaction.scope.storeId,tableSessionId])
  const pendingOrders = new Set(attempts.rows.flatMap(attempt => attempt.orderIds))
  const orders = await listTablePaymentOrdersForSession(transaction, tableSessionId, [...pendingOrders])
  return {
    attempts: attempts.rows.map(({orderIds: _ids, amountMinor, ...attempt}) => ({...attempt, amountMinor: Number(amountMinor)})),
    collectibleOrders: orders,
  }
}

export const commerceKdsApiPlugin: FastifyPluginAsync<CommerceKdsApiOptions> = async (
  app,
  options,
) => {
  await app.register(pickupWorkflowApiPlugin,{resolveContext:options.resolveContext,staffAccessTransactions:options.staffAccessTransactions,commandExecutor:options.commandExecutor,enabled:options.threeScreenWorkflowEnabled===true})
  app.get('/commerce/assisted-order-access', async (request, reply) => handleCommerceRoute(reply, async () => {
    const context = await resolveContext(options, request)
    const access = await resolveStaffAccess(options, context)
    const canCreateOrder = access.permissions.includes('order.create')
    const onlinePaymentAvailable = options.resolveOnlinePaymentAvailable === undefined
      ? options.onlinePaymentAvailable === true
      : await options.resolveOnlinePaymentAvailable(context.scope)
    const hasPaymentInitiationPermission = access.permissions.includes('payment.initiate.staff')
    const onlinePaymentProvider = options.onlinePaymentProvider ?? null
    const paymentInitiationBlockReason = !hasPaymentInitiationPermission
      ? 'permission_required'
      : onlinePaymentProvider === null
        ? 'provider_not_configured'
        : !onlinePaymentAvailable
          ? 'online_payment_unavailable'
          : null
    const giftLimit = canCreateOrder && access.permissions.includes('order.gift')
      ? access.approvalLimits.find((limit) => limit.code === 'order.gift') ?? null
      : null
    return reply.send({
      data: {
        canCreateOrder,
        canReleaseMinimumSpend:access.permissions.includes('order.minimum_spend.release'),
        employeeId: context.employeeId,
        canInitiatePayment: paymentInitiationBlockReason === null,
        paymentInitiationBlockReason,
        canQueryOnlinePayment: access.permissions.includes('reconciliation.view'),
        onlinePaymentProvider,
        manualCollection: {
          canRecordCash: access.permissions.includes('payment.manual.cash.record'),
          canRecordPos: access.permissions.includes('payment.manual.pos.record'),
          canRecordExternal: access.permissions.includes('payment.manual.external.record'),
        },
        gift: giftLimit === null ? null : {
          enabled: giftLimit.allowFullGift,
          maximumAmountMinor: giftLimit.amountMinor,
          currency: giftLimit.currency,
        },
      },
    })
  }))

  // This is deliberately a narrow, table-bound read model instead of exposing
  // the cashier workbench to every server who may initiate a payment.  The
  // payment command repeats both the capability and table-scope checks in its
  // write transaction; this route only makes the correct existing order easy
  // to select from the table page.
  app.get('/commerce/table-sessions/:tableSessionId/payment-orders', async (request, reply) => handleCommerceRoute(reply, async () => {
    const context = await resolveContext(options, request)
    const collectionPermissions = [
      'payment.initiate.staff',
      'payment.manual.cash.record',
      'payment.manual.pos.record',
      'payment.manual.external.record',
    ] as const
    await requireAnyPermission(options, context, collectionPermissions)
    const tableSessionId = readUuid(
      readRequiredString(readObject(request.params, '路由参数').tableSessionId, 'tableSessionId', 64),
      'tableSessionId',
    )
    const review = (request.query as {view?: string} | undefined)?.view === 'review'
    const data = await options.staffAccessTransactions.run(context.scope, async (transaction) => {
      await assertEmployeeTableSessionReadAccess(transaction, {
        employeeId: context.employeeId,
        tableSessionId,
        includeTableViewAll: false,
        allTablePermissionCodes: ['payment.collect.all_tables'],
      })
      if (review) {
        return listTablePendingReview(transaction, tableSessionId)
      }
      return listTablePaymentOrdersForSession(transaction, tableSessionId)
    }, review ? {readOnly: true, isolation: 'repeatable-read'} : {readOnly: true})
    return reply.send({ data })
  }))

  // This is a deliberately read-only, low-sensitivity view: no price, payment
  // or guest identity is returned.  Any employee allowed to execute service
  // may inspect an active table's delivery progress; mutations keep their
  // stricter table responsibility checks.
  app.get('/commerce/table-sessions/:tableSessionId/order-details', async (request, reply) => handleCommerceRoute(reply, async () => {
    const context = await resolveContext(options, request)
    await requireAnyPermission(options, context, ['service.execute', 'order.view'])
    const tableSessionId = readUuid(
      readRequiredString(readObject(request.params, '路由参数').tableSessionId, 'tableSessionId', 64),
      'tableSessionId',
    )
    const data = await options.staffAccessTransactions.run(context.scope, async (transaction) => {
      await assertEmployeeTableSessionReadAccess(transaction, {
        employeeId: context.employeeId,
        tableSessionId,
        includeTableViewAll: false,
        allTablePermissionCodes: ['service.execute', 'order.view'],
      })
      return listTableOrderDetailsForSession(transaction, tableSessionId)
    }, { readOnly: true })
    return reply.send({ data })
  }))

  app.post<{Params:{tableSessionId:string;orderId:string}}>('/commerce/table-sessions/:tableSessionId/orders/:orderId/call-contact', async (request,reply) => handleCommerceRoute(reply,async () => {
    reply.header('cache-control','no-store')
    const context = await resolveContext(options,request)
    const tableSessionId = readUuid(request.params.tableSessionId,'tableSessionId')
    await requireAnyPermission(options,context,['service.execute','order.view'])
    const contact = await options.staffAccessTransactions.run(context.scope,async tx => {
      await assertEmployeeTableSessionAccess(tx,{employeeId:context.employeeId,tableSessionId})
      return revealOrderCallContact(tx,context,options,request.params.orderId,tableSessionId)
    })
    return reply.send({data:{contact}})
  }))

  app.post<{Params:{orderId:string}}>('/commerce/orders/:orderId/after-sales-call-contact', async (request,reply) => handleCommerceRoute(reply,async () => {
    reply.header('cache-control','no-store')
    const context = await resolveContext(options,request)
    const data = await options.staffAccessTransactions.run(context.scope,async tx => {
      const access = await new StaffAccessRepository(tx).assertPermission(context.employeeId,'order.history.all')
      if (!access.permissions.includes('refund.request')) throw new CommerceKdsCapabilityError('refund.request')
      if (readObject(request.body,'请求正文').action === 'end') {
        const deleted = await tx.query<{order_id:string}>(`
          DELETE FROM mbox.guest_order_call_contacts c USING mbox.orders o
          WHERE (c.tenant_id,c.store_id,c.order_id)=(o.tenant_id,o.store_id,o.id)
            AND (o.tenant_id,o.store_id,o.public_id)=($1,$2,$3) RETURNING c.order_id
        `,[tx.scope.tenantId,tx.scope.storeId,request.params.orderId])
        if (deleted.rows[0]) await appendAuditEvent(tx,{actor:{type:'employee',employeeId:context.employeeId},
          action:'order.call_contact.ended',objectType:'order',objectId:deleted.rows[0].order_id,
          businessDate:context.businessDate,reason:'本单电话联系需求已结束'})
        return {ended:true}
      }
      return {contact:await revealOrderCallContact(tx,context,options,request.params.orderId,null)}
    })
    return reply.send({data})
  }))

  app.post('/commerce/assisted-order-contexts', async (request, reply) => handleCommerceRoute(reply, async () => {
    const context = await resolveContext(options, request)
    const body = readObject(request.body, '请求正文')
    assertActorBinding(body, context.employeeId)
    const tableSessionId = await readTableSessionId(options, context.scope, body)
    const issued = await options.staffAccessTransactions.run(context.scope, async (transaction) => (
      new AssistedOrderContextRepository(transaction).issue({
        employeeId: context.employeeId,
        staffSessionId: context.staffSessionId,
        deviceAccessLeaseId: context.deviceAccessLeaseId,
        tableSessionId,
      })
    ))
    return reply.code(201).send({ data: issued })
  }))

  app.post('/commerce/sponsored-tabs',async(request,reply)=>handleCommerceRoute(reply,async()=>{
    const ctx=await resolveContext(options,request),b=readObject(request.body,'代付原账')
    assertActorBinding(b,ctx.employeeId)
    const data=await options.staffAccessTransactions.run(ctx.scope,async tx=>{
      if(b.action==='list')return sponsorList(tx,ctx,readOptionalString(b.orderNo,'原单号',128)??undefined)
      const id=readUuid(readRequiredString(b.id,'授权',64),'授权')
      if(b.action==='details')return sponsorDetails(tx,ctx,id)
      if((b.action!=='settle'&&b.action!=='recover')||!Array.isArray(b.selected)||b.selected.length>50)throw new CheckoutCartPricingError('请逐笔选择原挂账')
      const selected=b.selected.map(item=>{
        const t=readObject(item,'原单')
        return {orderNo:readRequiredString(t.orderNo,'原单号',128),version:readRequiredString(t.version,'原单版本',64)}
      })
      return settleSponsorBatch(tx,ctx,id,selected,b.consent===true,readIdempotencyKey(request,b),b.action==='recover')
    })
    return reply.header('cache-control','private, no-store').send({data})
  }))

  app.post('/commerce/points-sponsorship',async(request,reply)=>handleCommerceRoute(reply,async()=>{
    const ctx=await resolveContext(options,request),b=readObject(request.body,'会员代付')
    assertActorBinding(b,ctx.employeeId)
    const session=readUuid(readRequiredString(b.tableSessionId,'桌次',64),'桌次')
    const data=await options.staffAccessTransactions.run(ctx.scope,async tx=>{
      if(b.action==='order-result')return sponsorOrderReceipt(tx,ctx.employeeId,session,readUuid(readRequiredString(b.id,'授权',64),'授权'),readIdempotencyKey(request,b))
      if(b.action==='board'||b.action==='option')return sponsorshipBoard(tx,ctx.employeeId,session,b.action==='option')
      if(b.action==='revoke')return revokeSponsor(tx,ctx,session,readUuid(readRequiredString(b.id,'授权',64),'授权'),readIdempotencyKey(request,b))
      const number=readRequiredString(b.number,'手机号或会员号',80)
      if(b.action==='identify')return identifySponsor(tx,ctx.employeeId,session,number,options.orderContactProtection)
      if(b.action!=='authorize'||!Array.isArray(b.tables)||b.tables.length>100)throw new CheckoutCartPricingError('请核对本次代付桌次')
      return authorizeSponsor(tx,ctx,session,{number,memberNo:readRequiredString(b.memberNo,'会员号',80),
        who:readRequiredString(b.who,'可加单人',80),cap:readInteger(b.cap,'积分上限',1,2147483647),
        consent:b.consent===true,hours:readInteger(b.hours,'授权时长',1,24),
        tables:b.tables.map(row=>{const t=readObject(row,'代付桌')
          return {id:readUuid(readRequiredString(t.id,'桌次',64),'桌次'),code:readRequiredString(t.code,'桌号',100),version:readRequiredString(t.version,'桌次版本',30)}
        })},options.orderContactProtection,readIdempotencyKey(request,b))
    })
    return reply.header('cache-control','private, no-store').send({data})
  }))

  app.post('/commerce/existing-tab-points',async(request,reply)=>handleCommerceRoute(reply,async()=>{
    const ctx=await resolveContext(options,request),body=readObject(request.body,'原挂桌单用分')
    const data=await options.staffAccessTransactions.run(ctx.scope,tx=>offerTabPoints(tx,ctx.employeeId,readRequiredString(body.orderNo,'原单号',100),
      readRequiredString(body.memberNo,'会员号',80),body.points===null?null:readInteger(body.points,'积分',1,2147483647),readRequiredString(body.requestKey,'请求号',100),options.orderContactProtection))
    return reply.header('cache-control','no-store').send({data})
  }))
  app.post('/commerce/shared-cart-points',async(request,reply)=>handleCommerceRoute(reply,async()=>{
    const ctx=await resolveContext(options,request),body=readObject(request.body,'本桌购物车用分')
    assertActorBinding(body,ctx.employeeId)
    const points=body.points===null?null:readInteger(body.points,'积分',1,2147483647)
    const shared=points===null?{}:{reviewId:readRequiredString(body.reviewId,'购物车核对号',64)}
    const result=await options.staffAccessTransactions.run(ctx.scope,tx=>staffPointsProposal(tx,ctx.employeeId,
      readUuid(readRequiredString(body.tableSessionId,'桌次',64),'桌次'),readRequiredString(body.memberNo,'会员号',80),[],points,shared,options.orderContactProtection))
    return reply.header('cache-control','no-store').send({data:result})
  }))
  app.post('/commerce/assisted-points',async(request,reply)=>handleCommerceRoute(reply,async()=>{
    const ctx=await resolveContext(options,request),body=readObject(request.body,'代客用分')
    assertActorBinding(body,ctx.employeeId)
    const input=readOrderInput(body)
    if(input.orderMode!=='paid'||input.settlementMode!=='immediate_payment'||body.channelQuoteId)
      throw new CommerceKdsRequestError('POINTS_TENDER_INVALID','请从本次待结餐饮单核对积分')
    const result=await options.staffAccessTransactions.run(ctx.scope,tx=>staffPointsProposal(tx,ctx.employeeId,
      readUuid(readRequiredString(body.tableSessionId,'桌次',64),'桌次'),readRequiredString(body.memberNo,'会员号',80),
      input.lines,body.points===null?null:readInteger(body.points,'积分',1,2147483647),undefined,options.orderContactProtection))
    return reply.header('cache-control','no-store').send({data:result})
  }))
  app.post('/commerce/channel-quote', async (request, reply) => handleCommerceRoute(reply, async () => {
    const context=await resolveContext(options,request),body=readObject(request.body,'请求正文')
    assertActorBinding(body,context.employeeId)
    const tableSessionId=readUuid(readRequiredString(body.tableSessionId,'tableSessionId',64),'tableSessionId'),input=readOrderInput(body)
    if(input.orderMode!=='paid')throw new CommerceKdsRequestError('CHANNEL_NO_STACK','渠道优惠不能与员工赠送叠加')
    const data=await options.staffAccessTransactions.run(context.scope,tx=>new ChannelPricingRepository(tx).prepare({tableSessionId,channel:'staff_assisted',actorRef:`employee:${context.employeeId}`,lines:input.lines}))
    return reply.send({data})
  }))

  app.post('/commerce/orders', async (request, reply) => handleCommerceRoute(reply, async () => {
    const context = await resolveContext(options, request)
    await requirePermission(options, context, 'order.create')
    const body = readObject(request.body, '请求正文')
    assertActorBinding(body, context.employeeId)
    const idempotencyKey = readIdempotencyKey(request, body)
    // Distinct wire mode makes older nodes reject this tender instead of silently opening an unpaid tab.
    const sponsored=body.settlementMode==='sponsored_points'
    if(sponsored!==(body.sponsorship!==undefined))throw new CheckoutCartPricingError('请重新选择代付会员和结算方式')
    const input = readOrderInput(sponsored?{...body,settlementMode:'table_tab'}:body)
    const channelQuoteId=readOptionalUuid(body.channelQuoteId,'channelQuoteId')
    if(channelQuoteId&&input.orderMode==='gift')throw new CommerceKdsRequestError('CHANNEL_NO_STACK','渠道优惠不能与员工赠送叠加')
    const pricingAuthorization = channelQuoteId ? {sourceType:'channel_quote' as const,sourceId:channelQuoteId} : input.orderMode === 'gift'
      ? await resolveEmployeeGiftAuthorization(options, context)
      : undefined
    const sponsor=body.sponsorship===undefined?null:readObject(body.sponsorship,'会员代付')
    if(sponsor&&(!Array.isArray(sponsor.reviewed)||sponsor.reviewed.length!==input.lines.length))
      throw new CheckoutCartPricingError('请使用支持逐项核对的员工端重新确认菜品')
    const reviewed=(Array.isArray(sponsor?.reviewed)?sponsor.reviewed:[]).map(item=>{
      const r=readObject(item,'代付菜品')
      return {productId:readUuid(readRequiredString(r.productId,'菜品',64),'菜品'),quantity:readInteger(r.quantity,'份数',1,999),
        name:readRequiredString(r.name,'品名',256),specification:readOptionalString(r.specification,'规格',512)??'',
        unitPriceMinor:readInteger(r.unitPriceMinor,'原价',1,2147483647)}
    })
    const repeatOf=readOptionalString(sponsor?.repeatOf,'重复单号',128)
    if(sponsor&&(pricingAuthorization||input.settlementMode!=='table_tab'||body.replacementCaseId))
      throw new CheckoutCartPricingError('会员代付不能叠加优惠、换品或其他支付')
    const assistedToken = readAssistedOrderContextToken(request, body)
    const execution = await options.commerce.submitOrder({
      scope: context.scope,
      actor: { type: 'employee', employeeId: context.employeeId },
      businessDate: context.businessDate,
      idempotencyKey,
      tableSessionId: readOptionalUuid(body.tableSessionId, 'tableSessionId') ?? undefined,
      publicId: readOptionalString(body.publicId, 'publicId', 128)
        ?? deterministicPublicId(context.scope, idempotencyKey),
      channel: 'staff_assisted',
      replacementCaseId:readOptionalUuid(body.replacementCaseId,'replacementCaseId')??undefined,
      replacementPreviousOrderId:readOptionalUuid(body.replacementPreviousOrderId,'replacementPreviousOrderId')??undefined,
      lines: input.lines,
      note: input.orderMode === 'gift'
        ? giftOrderNote(input.giftReason!, input.note)
        : input.note,
      settlementMode: input.orderMode === 'gift' ? 'table_tab' : input.settlementMode,
      createdByEmployeeId: context.employeeId,
      ...(sponsor?{sponsorship:{id:readUuid(readRequiredString(sponsor.id,'授权',64),'授权'),points:readInteger(sponsor.points,'代付积分',1,2147483647),reviewed,...(repeatOf?{repeatOf}:{})}}:{}),
      assistedOrderContext: {
        token: assistedToken,
        employeeId: context.employeeId,
        staffSessionId: context.staffSessionId,
        deviceAccessLeaseId: context.deviceAccessLeaseId,
      },
      pricingAuthorization,
      kdsOverride: input.kdsOverride,
    })
    return reply.code(execution.replayed ? 200 : 201).send(commerceResponse(execution, input.orderMode))
  }))

  app.get('/commerce/fulfillment', async (request, reply) => handleCommerceRoute(reply, async () => {
    const context = await resolveContext(options, request)
    const access = await requireAnyPermission(options, context, [
      'order.view',
      KDS_PREPARE_PERMISSION,
      KDS_DELIVER_PERMISSION,
      KDS_EXCEPTION_MANAGE_PERMISSION,
      FULFILLMENT_VIEW_ALL_PERMISSION,
    ])
    const view = await options.fulfillmentQuery.getStaffWorkQueue(
      context.scope,
      context.employeeId,
      context.businessDate,
      {staffSessionId:context.staffSessionId,deviceAccessLeaseId:context.deviceAccessLeaseId},
      access,
    )
    return reply.send({ data: view })
  }))

  for (const kdsPath of ['kds', 'native-kds']) {
  app.post<{ Params: { taskId: string } }>(
    `/commerce/${kdsPath}/:taskId/actions`,
    async (request, reply) => handleCommerceRoute(reply, async () => {
      const context = await resolveContext(options, request)
      const body = readObject(request.body, '请求正文')
      assertActorBinding(body, context.employeeId)
      const action = readKdsAction(body.action)
      if (action === 'completeAndDeliver') {
        throw new CommerceKdsRequestError(
          'KDS_COMBINED_ACTION_DISABLED',
          '制作完成和送达必须由实际岗位分别确认',
          409,
        )
      }
      if (action === 'pickUp') {
        throw new CommerceKdsRequestError(
          'KDS_PICKUP_ACTION_UNSUPPORTED',
          '规范化流程不单独记录取货，请在实际送达后确认送达',
          409,
        )
      }
      const deliveryAction = action === 'deliver' || action === 'pickupAndDeliver'
      await requirePermission(
        options,
        context,
        deliveryAction ? KDS_DELIVER_PERMISSION : KDS_PREPARE_PERMISSION,
      )
      const taskId = readUuid(request.params.taskId, 'taskId')
      const reason = action === 'fail' ? readExceptionReason(body) : null
      const quantity=body.quantity===undefined?undefined:Number(body.quantity)
      if(quantity!==undefined&&(!Number.isSafeInteger(quantity)||quantity<1||quantity>999))throw new CommerceKdsRequestError('KDS_QUANTITY_INVALID','请选择1至999的实际份数',400)
      const idempotencyKey = readIdempotencyKey(request, body)
      if(kdsPath==='native-kds'&&!isNativePhysicalKey(idempotencyKey))throw new CommerceKdsRequestError('NATIVE_PHYSICAL_KEY_INVALID','请保留原生原操作编号',400)
      const execution = await executeKdsAction(
        options,
        context,
        taskId,
        action,
        idempotencyKey,
        request.id,
        reason,
        quantity,
      )
      return reply.send(kdsResponse(execution))
    }),
  )

  app.post<{ Params: { taskId: string } }>(
    `/commerce/${kdsPath}/:taskId/manager-cancel`,
    async (request, reply) => handleCommerceRoute(reply, async () => {
      const context = await resolveContext(options, request)
      const body = readObject(request.body, '请求正文')
      assertActorBinding(body, context.employeeId)
      const taskId = readUuid(request.params.taskId, 'taskId')
      const idempotencyKey = readIdempotencyKey(request, body)
      if(kdsPath==='native-kds'&&!isNativePhysicalKey(idempotencyKey))throw new CommerceKdsRequestError('NATIVE_PHYSICAL_KEY_INVALID','请保留原生原操作编号',400)
      const reason = readExceptionReason(body)
      const execution = await executeManagerCancellation(
        options,
        context,
        taskId,
        idempotencyKey,
        request.id,
        reason,
      )
      return reply.send(kdsResponse(execution))
    }),
  )

  // A failed production task must not disappear from the operating loop. An
  // administrator can grant this narrow capability to a bartender, server or
  // manager; the API records the decision and creates a new KDS task rather
  // than reopening and rewriting the failed historical task.
  app.post<{ Params: { taskId: string } }>(
    `/commerce/${kdsPath}/:taskId/remake`,
    async (request, reply) => handleCommerceRoute(reply, async () => {
      const context = await resolveContext(options, request)
      const body = readObject(request.body, '请求正文')
      assertActorBinding(body, context.employeeId)
      const taskId = readUuid(request.params.taskId, 'taskId')
      const reason = readExceptionReason(body)
      const idempotencyKey = readIdempotencyKey(request, body)
      if(kdsPath==='native-kds'&&!isNativePhysicalKey(idempotencyKey))throw new CommerceKdsRequestError('NATIVE_PHYSICAL_KEY_INVALID','请保留原生原操作编号',400)
      if(body.quantity!==undefined){
        if(typeof body.quantity!=='number'||!Number.isSafeInteger(body.quantity)||body.quantity<1||body.quantity>999)throw new TypeError('请选择1至999的实际重做份数')
        if(typeof body.originalGoodsLost!=='boolean')throw new TypeError('请确认原实物是否已无法交付')
        const result=await new QuantityRemakeCommandService(options.commandExecutor,options.quantityActionsEnabled===true).create({...context,taskId,quantity:body.quantity,originalGoodsLost:body.originalGoodsLost,reason:reason.note,idempotencyKey,replayOnly:request.headers['x-mbox-replay-only']==='true'})
        return reply.send({data:result.value,replayed:result.replayed})
      }
      const execution = await executeKdsRemake(
        options,
        context,
        taskId,
        idempotencyKey,
        request.id,
        reason,
      )
      return reply.send(kdsResponse(execution))
    }),
  )
  }
}

async function executeKdsAction(
  options: CommerceKdsApiOptions,
  context: CommerceKdsRequestContext,
  taskId: string,
  action: Exclude<KdsAction, 'completeAndDeliver' | 'pickUp'>,
  idempotencyKey: string,
  requestId: string,
  reason: KdsExceptionReason | null,
  quantity?:number,
): Promise<CommandExecution<KdsActionResult>> {
  const commands = isNativePhysicalKey(idempotencyKey) ? nativePhysicalExecutor(options.commandExecutor, context, async transaction => {
    const target = await lockKdsCommandTarget(transaction, taskId)
    await new NormalizedKdsAuthorization().assertCanActOnTask({transaction, ...context,
      action: action === 'pickupAndDeliver' || action === 'deliver' ? 'deliver' : action, stationCode: target.task.stationCode, tableId: target.tableId})
  }) : options.commandExecutor
  return reauthorizingCommands(commands).execute({
    scope: context.scope,
    operationScope: 'commerce.kds.action',
    idempotencyKey,
    requestFingerprint: JSON.stringify({ taskId, action, employeeId: context.employeeId, reason, ...(quantity===undefined?{}:{quantity}) }),
    resultCodec: kdsActionResultCodec,
  }, async transaction => {
    // A previously committed command can still recover through the executor.
    // New delivery facts must use the shared pickup receipt and its exact parts.
    const sharedPickupRequired=(action==='deliver'||action==='pickupAndDeliver')&&(options.threeScreenWorkflowEnabled||(await transaction.query<{found:boolean}>(`SELECT EXISTS(SELECT 1 FROM mbox.pickup_devices WHERE tenant_id=$1 AND store_id=$2 AND enabled) AS found`,[context.scope.tenantId,context.scope.storeId])).rows[0]?.found===true)
    if(sharedPickupRequired) {
      throw new CommerceKdsRequestError('SHARED_PICKUP_REQUIRED','请在吧台取餐屏确认取走，手机会自动同步，无需再次确认',409)
    }
    return performKdsAction(transaction, options, context, taskId, action, idempotencyKey, requestId, reason, quantity)
  }, async transaction => {
    const target = await lockKdsCommandTarget(transaction, taskId)
    await new NormalizedKdsAuthorization().assertCanActOnTask({transaction, ...context,
      action: action === 'pickupAndDeliver' || action === 'deliver' ? 'deliver' : action, stationCode: target.task.stationCode, tableId: target.tableId})
  })
}

/** Shared atomic transition; callers must acquire all parent locks before a multi-order action. */
export async function performKdsAction(
  transaction: ScopedTransaction,
  options: Pick<CommerceKdsApiOptions, 'createKdsRepository' | 'createOrderRepository' | 'quantityActionsEnabled'>,
  context: CommerceKdsRequestContext,
  taskId: string,
  action: Exclude<KdsAction, 'completeAndDeliver' | 'pickUp'>,
  idempotencyKey: string,
  requestId: string,
  reason: KdsExceptionReason | null,
  quantity?: number,
  unitIds?: string[],
): Promise<CommandOutcome<KdsActionResult>> {
    const target = await lockKdsCommandTarget(transaction, taskId)
    await new NormalizedKdsAuthorization().assertCanActOnTask({
      transaction,
      employeeId: context.employeeId,
      staffSessionId: context.staffSessionId,
      deviceAccessLeaseId: context.deviceAccessLeaseId,
      action: action === 'pickupAndDeliver' || action === 'deliver' ? 'deliver' : action,
      stationCode: target.task.stationCode,
      tableId: target.tableId,
    })
    if (['accept','start','complete'].includes(action) && !target.productionAllowed) {
      throw new CommerceKdsRequestError('ORDER_PRODUCTION_BLOCKED','本单待核对，已拦截制作。请联系值班经理核对原单。',409)
    }
    const kds = options.createKdsRepository(transaction)
    const order = options.createOrderRepository(transaction)
    const transitionInput = (suffix: string) => ({
      taskId,
      actorEmployeeId: context.employeeId,
      eventIdempotencyKey: `${idempotencyKey}:${suffix}`,
      metadata: { requestId, source: 'http_api' },
    })

    let task = target.task
    let orderItem: OrderItem | null = null
    let exceptionEvidence: JsonObject | null = null
    let quantityOutcome:Awaited<ReturnType<typeof executeQuantityKdsAction>>|null=null
    if(quantity!==undefined&&options.quantityActionsEnabled===false&&!target.quantityManaged)throw new CommerceKdsRequestError('QUANTITY_BATCH_NOT_ENABLED','暂不新增数量制作批次，已有批次可继续原操作',409)
    if((target.quantityManaged||quantity!==undefined)&&action==='fail')throw new ItemQuantityConflict('QUANTITY_UNAVAILABLE','该商品已按份数处理，请保留当前数量并从商品售后记录实际处置，不能整行作废')
    if((target.quantityManaged||quantity!==undefined)&&['start','complete','deliver','pickupAndDeliver'].includes(action)){
      quantityOutcome=await executeQuantityKdsAction(transaction,{task,action:action as 'start'|'complete'|'deliver'|'pickupAndDeliver',employeeId:context.employeeId,quantity,unitIds,eventKey:`${idempotencyKey}:quantity`})
      task=quantityOutcome.task
    } else if (action === 'accept') {
      task = await kds.accept(transitionInput('accept'))
    } else if (action === 'start') {
      if (task.status === 'pending') task = await kds.accept(transitionInput('accept'))
      const inventory = new InventoryRepository(transaction)
      await inventory.consumeOrderItemReservations(target.orderItemId, {
        createdByEmployeeId: context.employeeId,
        reason: 'KDS开始制作，消费已确认订单的库存预留',
        metadata: { kdsTaskId: task.id, requestId, source: 'kds_production_start' },
      })
      await inventory.consumeRemakeMaterials(task.id, {
        createdByEmployeeId: context.employeeId,
        originalTaskId: task.remakeOfTaskId,
        reason: 'KDS开始制作，消费重新制作预留的追加物料',
        metadata: { kdsTaskId: task.id, requestId, source: 'kds_remake_production_start' },
      })
      task = await kds.startPreparing(transitionInput('start'))
    } else if (action === 'complete') {
      if (task.status === 'pending') task = await kds.accept(transitionInput('accept'))
      if (task.status === 'accepted') {
        const inventory = new InventoryRepository(transaction)
        await inventory.consumeOrderItemReservations(target.orderItemId, {
          createdByEmployeeId: context.employeeId,
          reason: 'KDS开始制作，消费已确认订单的库存预留',
          metadata: { kdsTaskId: task.id, requestId, source: 'kds_production_start' },
        })
        await inventory.consumeRemakeMaterials(task.id, {
          createdByEmployeeId: context.employeeId,
          originalTaskId: task.remakeOfTaskId,
          reason: 'KDS开始制作，消费重新制作预留的追加物料',
          metadata: { kdsTaskId: task.id, requestId, source: 'kds_remake_production_start' },
        })
        task = await kds.startPreparing(transitionInput('start'))
      }
      task = await kds.markReady(transitionInput('complete'))
    } else if (action === 'fail') {
      task = await kds.fail({
        ...transitionInput('fail'),
        metadata: { requestId, source: 'http_api', reasonCode: reason!.code, reasonNote: reason!.note },
      })
      await new InventoryRepository(transaction).releaseRemakeMaterials(
        task.id,
        `重新制作任务未开始即失败：${reason!.note}`,
      )
      const exceptionId = await insertKdsException(transaction, target, context.employeeId, 'production_failed', reason!, [
        'manager_review', 'inventory_review', 'remake_or_cancel_decision',
      ])
      exceptionEvidence = {
        id: exceptionId,
        exceptionId,
        type: 'reported',
        exceptionKind: 'production_rejection',
        reasonCode: reason!.code,
        reasonNote: reason!.note,
        orderId: target.orderId,
        orderItemId: target.orderItemId,
        kdsTaskId: task.id,
        originalOrderItemId: target.orderItemId,
        originalKdsTaskId: task.id,
        actorId: context.employeeId,
        actorRoleId: 'normalized_employee',
        occurredAt: new Date().toISOString(),
        managerDisposition: null,
        remakeKdsTaskId: null,
        financialTruth: 'unchanged_pending_review',
        inventoryTruth: 'unchanged_pending_review',
        requiredActions: ['manager_review', 'inventory_review', 'remake_or_cancel_decision'],
      }
    } else {
      if (task.status !== 'ready') {
        throw new CommerceKdsRequestError(
          'KDS_NOT_READY_FOR_DELIVERY',
          '该出品尚未制作完成，不能确认送达',
          409,
        )
      }
      orderItem = await order.markDelivered(target.orderItemId, context.employeeId)
    }

    const result: KdsActionResult = {
      task,
      target,
      orderItem,
      ...((action==='deliver'||action==='pickupAndDeliver')?{deliveredAt:new Date().toISOString(),deliveredBy:context.employeeId}:{}),
      fulfillmentStatus: quantityOutcome?.fulfillmentStatus??fulfillmentStatus(task, orderItem),
      ...(quantityOutcome?{affectedQuantity:quantityOutcome.quantity,affectedUnitIds:quantityOutcome.unitIds}:{}),
      exceptionEvidence,
    }
    const actionName = action === 'pickupAndDeliver' ? 'deliver' : action
    return {
      result,
      auditEvents: [{
        actor: { type: 'employee', employeeId: context.employeeId },
        action: `kds.${actionName}`,
        objectType: 'kds_task',
        objectId: task.id,
        businessDate: context.businessDate,
        afterData: kdsActionResultToJson(result),
        requestId,
      }],
      outboxMessages: [...(quantityOutcome?.batch?[{aggregateType:'delivery_batch',aggregateId:quantityOutcome.batch.id,aggregateVersion:1,eventType:'delivery.batch.ready.v1',payload:{...quantityOutcome.batch}}]:[]),{
        ...(quantityOutcome?{businessEventKey:`quantity-kds:${task.id}:${idempotencyKey}`} : {}),
        aggregateType: 'kds_task',
        aggregateId: task.id,
        aggregateVersion: kdsVersion(result.fulfillmentStatus),
        eventType: `kds.${quantityOutcome?'quantity.':''}${actionName}.v1`,
        payload: kdsActionResultToJson(result),
        headers: { requestId },
      }],
    }

}

async function executeManagerCancellation(
  options: CommerceKdsApiOptions,
  context: CommerceKdsRequestContext,
  taskId: string,
  idempotencyKey: string,
  requestId: string,
  reason: KdsExceptionReason,
): Promise<CommandExecution<KdsActionResult>> {
  const commands = isNativePhysicalKey(idempotencyKey) ? nativePhysicalExecutor(options.commandExecutor, context, async transaction => {
    const target = await lockKdsCommandTarget(transaction, taskId)
    await new NormalizedKdsAuthorization().assertCanActOnTask({transaction, ...context,
      action: 'manager_cancel', stationCode: target.task.stationCode, tableId: target.tableId})
  }) : options.commandExecutor
  return reauthorizingCommands(commands).execute({
    scope: context.scope,
    operationScope: 'commerce.kds.manager_cancel',
    idempotencyKey,
    requestFingerprint: JSON.stringify({ taskId, employeeId: context.employeeId, reason }),
    resultCodec: kdsActionResultCodec,
  }, async (transaction) => {
    const target = await lockKdsCommandTarget(transaction, taskId)
    if(target.quantityManaged)throw new ItemQuantityConflict('QUANTITY_UNAVAILABLE','该商品已有按份数处置记录，请从商品售后处理所选数量，不能整行取消或重做')
    await new NormalizedKdsAuthorization().assertCanActOnTask({
      transaction,
      employeeId: context.employeeId,
      staffSessionId: context.staffSessionId,
      deviceAccessLeaseId: context.deviceAccessLeaseId,
      action: 'manager_cancel',
      stationCode: target.task.stationCode,
      tableId: target.tableId,
    })
    // A previous business day's table session can already be closed while a
    // legacy KDS task is still active.  Bind the one permitted terminal write
    // to this exact, already-authorized manager command.  Migration 162 reads
    // this transaction-local marker; ordinary KDS actions cannot use it to
    // create or advance work on a closed table.
    await transaction.query(
      `SELECT set_config('app.kds_manager_cancel_task_id',$1,true)`,
      [taskId],
    )
    const task = target.task.status==='failed' ? await terminalizeFailedTask(transaction,target,context.employeeId,idempotencyKey,reason) : await options.createKdsRepository(transaction).cancel({
      taskId,
      actorEmployeeId: context.employeeId,
      eventIdempotencyKey: `${idempotencyKey}:manager-cancel`,
      metadata: {
        requestId,
        source: 'manager_exception_api',
        reasonCode: reason.code,
        reasonNote: reason.note,
        financialTruth: 'unchanged_pending_review',
        inventoryTruth: 'unchanged_pending_review',
      },
    })
    await synchronizeRefundedCancelledItem(transaction, target.orderItemId)
    await new InventoryRepository(transaction).releaseRemakeMaterials(
      task.id,
      `重新制作任务被终止：${reason.note}`,
    )
    const exceptionId = await insertKdsException(
      transaction,
      target,
      context.employeeId,
      'manager_cancelled',
      reason,
      ['financial_review', 'inventory_review', 'guest_communication'],
    )
    const result: KdsActionResult = {
      task,
      target,
      orderItem: null,
      fulfillmentStatus: 'cancelled',
      exceptionEvidence: {
        id: exceptionId,
        exceptionId,
        type: 'manager_disposition',
        exceptionKind: 'production_rejection',
        reasonCode: reason.code,
        reasonNote: reason.note,
        orderId: target.orderId,
        orderItemId: target.orderItemId,
        kdsTaskId: task.id,
        originalOrderItemId: target.orderItemId,
        originalKdsTaskId: task.id,
        actorId: context.employeeId,
        actorRoleId: 'normalized_employee',
        occurredAt: new Date().toISOString(),
        managerDisposition: 'cancelled',
        remakeKdsTaskId: null,
        financialTruth: 'unchanged_pending_review',
        inventoryTruth: 'unchanged_pending_review',
        requiredActions: ['financial_review', 'inventory_review', 'guest_communication'],
      },
    }
    const evidence = kdsActionResultToJson(result)
    return {
      result,
      auditEvents: [{
        actor: { type: 'employee', employeeId: context.employeeId },
        action: 'kds.manager_cancelled',
        objectType: 'kds_task',
        objectId: task.id,
        businessDate: context.businessDate,
        afterData: evidence,
        requestId,
      }],
      outboxMessages: [{
        aggregateType: 'kds_task',
        aggregateId: task.id,
        aggregateVersion: 4,
        eventType: 'kds.manager_cancelled.v1',
        payload: evidence,
        headers: { requestId },
      }],
    }
  }, async transaction => {
    const target = await lockKdsCommandTarget(transaction, taskId)
    await new NormalizedKdsAuthorization().assertCanActOnTask({transaction, ...context,
      action: 'manager_cancel', stationCode: target.task.stationCode, tableId: target.tableId})
  })
}

async function executeKdsRemake(
  options: CommerceKdsApiOptions,
  context: CommerceKdsRequestContext,
  taskId: string,
  idempotencyKey: string,
  requestId: string,
  reason: KdsExceptionReason,
): Promise<CommandExecution<KdsActionResult>> {
  const commands = isNativePhysicalKey(idempotencyKey) ? nativePhysicalExecutor(options.commandExecutor, context, async transaction => {
    const target = await lockKdsCommandTarget(transaction, taskId)
    await new NormalizedKdsAuthorization().assertCanActOnTask({transaction, ...context,
      action: 'manager_remake', stationCode: target.task.stationCode, tableId: target.tableId})
  }) : options.commandExecutor
  return reauthorizingCommands(commands).execute({
    scope: context.scope,
    operationScope: 'commerce.kds.remake',
    idempotencyKey,
    requestFingerprint: JSON.stringify({ taskId, employeeId: context.employeeId, reason }),
    resultCodec: kdsActionResultCodec,
  }, async (transaction) => {
    const target = await lockKdsCommandTarget(transaction, taskId)
    if(target.quantityManaged)throw new ItemQuantityConflict('QUANTITY_UNAVAILABLE','该商品已有按份数处置记录，请从商品售后处理所选数量，不能整行取消或重做')
    if (target.task.status !== 'failed') {
      throw new CommerceKdsRequestError(
        'KDS_REMAKE_NOT_AVAILABLE',
        '只有制作失败的出品可以重新制作；已取消的出品请先由收银或值班同事确认后续处理。',
        409,
      )
    }
    await new NormalizedKdsAuthorization().assertCanActOnTask({
      transaction,
      employeeId: context.employeeId,
      staffSessionId: context.staffSessionId,
      deviceAccessLeaseId: context.deviceAccessLeaseId,
      action: 'manager_remake',
      stationCode: target.task.stationCode,
      tableId: target.tableId,
    })
    const exception = await transaction.query<{ id: string; reason_code: string; reason_note: string }>(`
      SELECT exception.id,exception.reason_code,exception.reason_note
      FROM mbox.kds_exceptions AS exception
      WHERE exception.tenant_id=$1::uuid AND exception.store_id=$2::uuid
        AND exception.kds_task_id=$3::uuid AND exception.status IN ('open','remediating')
      ORDER BY exception.occurred_at DESC, exception.id DESC
      LIMIT 1
      FOR UPDATE OF exception
    `, [transaction.scope.tenantId, transaction.scope.storeId, taskId])
    const exceptionRow = exception.rows[0]
    if (exceptionRow === undefined) {
      throw new CommerceKdsRequestError('KDS_EXCEPTION_NOT_FOUND', '没有找到这项制作失败的异常记录，请刷新后重试', 409)
    }
    const exceptionId = exceptionRow.id
    const item = await transaction.query<{ status: string }>(`
      SELECT item.status
      FROM mbox.order_items AS item
      WHERE item.tenant_id=$1::uuid AND item.store_id=$2::uuid AND item.id=$3::uuid
      FOR UPDATE OF item
    `, [transaction.scope.tenantId, transaction.scope.storeId, target.orderItemId])
    if (item.rows[0] === undefined || item.rows[0].status === 'delivered' || item.rows[0].status === 'cancelled') {
      throw new CommerceKdsRequestError('KDS_REMAKE_ITEM_CLOSED', '对应商品已送达或已取消，不能重新制作', 409)
    }
    const remake = await options.createKdsRepository(transaction).create({
      orderItemId: target.orderItemId,
      remakeOfTaskId: taskId,
      stationCode: target.task.stationCode,
      quantity: target.task.quantity,
      priority: target.task.priority,
      dueAt: target.task.dueAt,
      eventIdempotencyKey: `${idempotencyKey}:remake-created`,
    })
    const remakeReservations = await new InventoryRepository(transaction).reserveRemakeMaterials({
      orderItemId: target.orderItemId,
      originalTaskId: taskId,
      remakeTaskId: remake.id,
    })
    // The failed task remains in the append-only event/exception history, but
    // is terminally replaced so it does not remain an active KDS blocker once
    // the replacement task is delivered.
    const superseded = await transaction.query(`
      UPDATE mbox.kds_tasks
      SET status='cancelled',cancelled_at=clock_timestamp(),updated_at=clock_timestamp()
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='failed'
    `, [transaction.scope.tenantId, transaction.scope.storeId, taskId])
    if (superseded.rowCount !== 1) throw new CommerceKdsRequestError('KDS_REMAKE_CHANGED', '原制作任务状态已变化，请刷新后重试', 409)
    const supersededEvent = await transaction.query(`
      INSERT INTO mbox.kds_task_events(
        tenant_id,store_id,kds_task_id,event_type,from_status,to_status,actor_employee_id,metadata,idempotency_key
      ) VALUES($1::uuid,$2::uuid,$3::uuid,'task.remade','failed','cancelled',$4::uuid,$5::jsonb,$6)
    `, [
      transaction.scope.tenantId,
      transaction.scope.storeId,
      taskId,
      context.employeeId,
      JSON.stringify({ remakeTaskId: remake.id, remakeInventoryReservations: remakeReservations.map((item) => item.id) }),
      `${idempotencyKey}:remake-superseded`,
    ])
    if (supersededEvent.rowCount !== 1) throw new Error('KDS remake history event was not recorded')
    const resolved = await transaction.query(`
      UPDATE mbox.kds_exceptions
      SET status='resolved', financial_truth_status='no_action_required', inventory_truth_status='no_action_required',
        resolved_by_employee_id=$4::uuid, resolved_at=clock_timestamp(),
        resolution_note=$5
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status IN ('open','remediating')
    `, [
      transaction.scope.tenantId,
      transaction.scope.storeId,
      exceptionId,
      context.employeeId,
      `重新制作：${reason.note}；原失败：${exceptionRow.reason_code} ${exceptionRow.reason_note}`,
    ])
    if (resolved.rowCount !== 1) throw new CommerceKdsRequestError('KDS_EXCEPTION_CHANGED', '出品异常已被其他同事处理，请刷新后确认', 409)
    const result: KdsActionResult = {
      task: remake,
      target,
      orderItem: null,
      fulfillmentStatus: 'pending',
      exceptionEvidence: {
        id: exceptionId,
        exceptionId,
        type: 'remade',
        exceptionKind: 'production_rejection',
        reasonCode: reason.code,
        reasonNote: reason.note,
        orderId: target.orderId,
        orderItemId: target.orderItemId,
        kdsTaskId: remake.id,
        originalOrderItemId: target.orderItemId,
        originalKdsTaskId: taskId,
        actorId: context.employeeId,
        actorRoleId: 'normalized_employee',
        occurredAt: new Date().toISOString(),
        managerDisposition: 'remade',
        remakeKdsTaskId: remake.id,
        remakeInventoryReservations: remakeReservations.map((item) => ({
          inventoryItemId: item.inventoryItemId,
          quantity: item.quantity,
        })),
        financialTruth: 'no_action_required',
        inventoryTruth: 'no_action_required',
        requiredActions: [],
      },
    }
    const evidence = kdsActionResultToJson(result)
    return {
      result,
      auditEvents: [{
        actor: { type: 'employee', employeeId: context.employeeId },
        action: 'kds.exception_remade',
        objectType: 'kds_exception',
        objectId: exceptionId,
        businessDate: context.businessDate,
        afterData: evidence,
        requestId,
      }],
      outboxMessages: [{
        aggregateType: 'kds_task',
        aggregateId: remake.id,
        aggregateVersion: 1,
        eventType: 'kds.exception.remade.v1',
        payload: evidence,
        headers: { requestId },
      }],
    }
  }, async transaction => {
    const target = await lockKdsCommandTarget(transaction, taskId)
    await new NormalizedKdsAuthorization().assertCanActOnTask({transaction, ...context,
      action: 'manager_remake', stationCode: target.task.stationCode, tableId: target.tableId})
  })
}

/** A failed task is terminal in the generic repository. Only this already-authorized
 * manager path may end it, retaining its failure event and unresolved money/stock facts. */
async function terminalizeFailedTask(transaction:ScopedTransaction,target:KdsCommandTarget,employeeId:string,key:string,reason:KdsExceptionReason){
  const updated=await transaction.query<{cancelled_at:string}>(`UPDATE mbox.kds_tasks SET status='cancelled',cancelled_at=clock_timestamp(),updated_at=clock_timestamp()
    WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND status='failed' RETURNING cancelled_at::text`,[transaction.scope.tenantId,transaction.scope.storeId,target.task.id])
  if(updated.rowCount!==1)throw new ItemQuantityConflict('QUANTITY_UNAVAILABLE','原失败任务已经变化，请刷新核对')
  await transaction.query(`INSERT INTO mbox.kds_task_events(tenant_id,store_id,kds_task_id,event_type,from_status,to_status,actor_employee_id,metadata,idempotency_key)
    VALUES($1,$2,$3,'task.manager_cancelled','failed','cancelled',$4,$5::jsonb,$6)`,[transaction.scope.tenantId,transaction.scope.storeId,target.task.id,employeeId,JSON.stringify({reasonCode:reason.code,reasonNote:reason.note,financialTruth:'unchanged_pending_review',inventoryTruth:'unchanged_pending_review'}),key+':manager-cancel'])
  await transaction.query(`UPDATE mbox.kds_exceptions SET status='remediating',required_actions='["financial_review","inventory_review","guest_communication"]'::jsonb,
    resolution_note=$4 WHERE tenant_id=$1 AND store_id=$2 AND kds_task_id=$3 AND status IN ('open','remediating')`,[transaction.scope.tenantId,transaction.scope.storeId,target.task.id,'主管确认不再重做：'+reason.note+'；原财务及库存仍待复核'])
  return {...target.task,status:'cancelled' as const,cancelledAt:updated.rows[0]!.cancelled_at}
}

async function insertKdsException(
  transaction: ScopedTransaction,
  target: KdsCommandTarget,
  employeeId: string,
  kind: 'production_failed' | 'manager_cancelled',
  reason: KdsExceptionReason,
  requiredActions: readonly string[],
): Promise<string> {
  const id = randomUUID()
  const inserted = await transaction.query(`
    INSERT INTO mbox.kds_exceptions (
      id, tenant_id, store_id, kds_task_id, order_item_id, exception_type,
      reason_code, reason_note, status, financial_truth_status,
      inventory_truth_status, required_actions, reported_by_employee_id
    ) VALUES (
      $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6,
      $7, $8, 'open', 'unchanged_pending_review',
      'unchanged_pending_review', $9::jsonb, $10::uuid
    )
  `, [
    id,
    transaction.scope.tenantId,
    transaction.scope.storeId,
    target.task.id,
    target.orderItemId,
    kind,
    reason.code,
    reason.note,
    JSON.stringify(requiredActions),
    employeeId,
  ])
  if (inserted.rowCount !== 1) throw new Error('KDS exception evidence was not recorded')
  return id
}

async function lockKdsCommandTarget(
  transaction: ScopedTransaction,
  taskId: string,
): Promise<KdsCommandTarget> {
  await lockQuantityTaskOrders(transaction,[taskId])
  // Lock the authoritative task by its scoped unique key after its parent locks. Keeping the
  // descriptive joins out of this statement prevents PostgreSQL from choosing
  // a tenant-wide nested-loop plan as a store accumulates orders.
  const selectedTask = await transaction.query<KdsTaskLockRow>(`
    SELECT task.id, task.order_item_id, task.remake_of_task_id, task.station_code, task.status,
      task.priority, task.quantity, task.assigned_employee_id,
      task.due_at::text, task.next_action_at::text,
      task.accepted_at::text, task.ready_at::text, task.cancelled_at::text,
      task.created_at::text
    FROM mbox.kds_tasks AS task
    WHERE task.tenant_id = $1::uuid
      AND task.store_id = $2::uuid
      AND task.id = $3::uuid
    FOR UPDATE OF task
  `, [transaction.scope.tenantId, transaction.scope.storeId, taskId])
  const taskRow = selectedTask.rows[0]
  if (selectedTask.rowCount !== 1 || taskRow === undefined) throw new KdsTaskNotFoundError(taskId)

  const selectedDetail = await transaction.query<KdsTargetDetailRow>(`
    SELECT EXISTS(SELECT 1 FROM mbox.order_item_quantity_units unit WHERE unit.tenant_id=item.tenant_id AND unit.store_id=item.store_id AND unit.order_item_id=item.id) AS quantity_managed,
      mbox.order_production_allowed(ordering.tenant_id,ordering.store_id,ordering.id) AS production_allowed,
      item.id AS order_item_id, ordering.id AS order_id,
      ordering.table_session_id, table_session.table_id,
      venue_table.code AS table_code, item.product_id,
      COALESCE(item.product_snapshot ->> 'name', product.name) AS product_name,
      COALESCE(
        NULLIF(item.product_snapshot ->> 'specification', ''),
        NULLIF(item.product_snapshot -> 'source' ->> 'specification', ''),
        ''
      ) AS specification,
      item.product_snapshot, ordering.note AS fulfillment_note
    FROM mbox.order_items AS item
    JOIN mbox.orders AS ordering
      ON ordering.tenant_id = item.tenant_id
     AND ordering.store_id = item.store_id
     AND ordering.id = item.order_id
    JOIN mbox.table_sessions AS table_session
      ON table_session.tenant_id = ordering.tenant_id
     AND table_session.store_id = ordering.store_id
     AND table_session.id = ordering.table_session_id
    JOIN mbox.tables AS venue_table
      ON venue_table.tenant_id = table_session.tenant_id
     AND venue_table.store_id = table_session.store_id
     AND venue_table.id = table_session.table_id
    JOIN mbox.products AS product
      ON product.tenant_id = item.tenant_id
     AND product.store_id = item.store_id
     AND product.id = item.product_id
    WHERE item.tenant_id = $1::uuid
      AND item.store_id = $2::uuid
      AND item.id = $3::uuid
  `, [transaction.scope.tenantId, transaction.scope.storeId, taskRow.order_item_id])
  const detailRow = selectedDetail.rows[0]
  if (selectedDetail.rowCount !== 1 || detailRow === undefined) throw new KdsTaskNotFoundError(taskId)
  return {
    productionAllowed:detailRow.production_allowed,
    quantityManaged:detailRow.quantity_managed===true,
    orderItemId: detailRow.order_item_id,
    orderId: detailRow.order_id,
    tableSessionId: detailRow.table_session_id,
    tableId: detailRow.table_id,
    tableCode: detailRow.table_code,
    productId: detailRow.product_id,
    productName: detailRow.product_name,
    specification: detailRow.specification,
    fulfillmentNote: detailRow.fulfillment_note ?? '',
    queuedAt: taskRow.created_at,
    task: {
      id: taskRow.id,
      orderItemId: taskRow.order_item_id,
      remakeOfTaskId: taskRow.remake_of_task_id,
      stationCode: taskRow.station_code,
      status: taskRow.status,
      priority: taskRow.priority,
      quantity: taskRow.quantity,
      assignedEmployeeId: taskRow.assigned_employee_id,
      dueAt: taskRow.due_at,
      nextActionAt: taskRow.next_action_at,
      acceptedAt: taskRow.accepted_at,
      readyAt: taskRow.ready_at,
      cancelledAt: taskRow.cancelled_at,
    },
  }
}

async function requirePermission(
  options: CommerceKdsApiOptions,
  context: CommerceKdsRequestContext,
  permission: string,
): Promise<void> {
  const access = await resolveStaffAccess(options, context)
  if (!access.permissions.includes(permission)) throw new CommerceKdsCapabilityError(permission)
}

async function revealOrderCallContact(tx:ScopedTransaction, context:CommerceKdsRequestContext,
  options:CommerceKdsApiOptions, orderPublicId:string, tableSessionId:string|null) {
  const row = (await tx.query<{id:string;encrypted:Buffer;hash:string;key:string}>(`
    SELECT o.id,c.encrypted_contact AS encrypted,c.contact_hash AS hash,c.encryption_key_id AS key
    FROM mbox.guest_order_call_contacts c JOIN mbox.orders o
      ON (o.tenant_id,o.store_id,o.id)=(c.tenant_id,c.store_id,c.order_id)
    WHERE (o.tenant_id,o.store_id,o.public_id)=($1,$2,$4)
      AND ($3::uuid IS NULL OR (o.table_session_id=$3
      AND o.status IN ('submitted','confirmed','fulfilling') AND o.payment_status<>'refunded'))
    FOR SHARE OF o
  `,[context.scope.tenantId,context.scope.storeId,tableSessionId,orderPublicId])).rows[0]
  if (!row || !options.orderContactProtection) throw new CommerceKdsRequestError('ORDER_CONTACT_UNAVAILABLE','本单联系电话已不可用',404)
  const value = options.orderContactProtection.reveal({encryptedContact:row.encrypted,contactHash:row.hash,encryptionKeyId:row.key})
  await appendAuditEvent(tx,{actor:{type:'employee',employeeId:context.employeeId},action:'order.call_contact.viewed',objectType:'order',objectId:row.id,businessDate:context.businessDate,reason:tableSessionId ? '联系顾客处理本单出品' : '联系顾客处理原单售后'})
  return value
}

async function requireAnyPermission(
  options: CommerceKdsApiOptions,
  context: CommerceKdsRequestContext,
  permissions: readonly string[],
) {
  const access = await resolveStaffAccess(options, context)
  if (!permissions.some((permission) => access.permissions.includes(permission))) {
    throw new CommerceKdsCapabilityError(permissions.join(' | '))
  }
  return access
}

function resolveStaffAccess(
  options: CommerceKdsApiOptions,
  context: CommerceKdsRequestContext,
) {
  return options.staffAccessTransactions.run(context.scope, async (transaction) => (
    new StaffAccessRepository(transaction).resolve(context.employeeId)
  ), { readOnly: true })
}

async function readTableSessionId(
  options: CommerceKdsApiOptions,
  scope: Readonly<StoreScope>,
  body: JsonObject,
): Promise<string> {
  const tableSessionId = readOptionalString(body.tableSessionId, 'tableSessionId', 80)
  if (tableSessionId !== null) return readUuid(tableSessionId, 'tableSessionId')
  const tableId = readOptionalString(body.tableId, 'tableId', 80)
  if (tableId === null) {
    throw new CommerceKdsRequestError(
      'TABLE_SESSION_REQUIRED',
      '请选择已开台的桌次后再下单',
    )
  }
  if (!options.resolveOpenTableSessionId) {
    throw new CommerceKdsRequestError(
      'TABLE_SESSION_REQUIRED',
      '当前订单接口需要桌次编号，请刷新桌台后重试',
      409,
    )
  }
  const resolved = await options.resolveOpenTableSessionId(scope, tableId)
  if (resolved === null) {
    throw new CommerceKdsRequestError(
      'TABLE_NOT_OPEN',
      '桌台尚未开台或已经翻台，请先开台后再下单',
      409,
    )
  }
  return readUuid(resolved, 'tableSessionId')
}

function readOrderInput(body: JsonObject) {
  const source = body.items ?? body.lines
  if (!Array.isArray(source) || source.length < 1 || source.length > 50) {
    throw new CommerceKdsRequestError('ORDER_ITEMS_INVALID', '订单商品数量必须在1至50项之间')
  }
  const seen = new Set<string>()
  const lines = source.map((value, index) => {
    const line = readObject(value, `items[${index}]`)
    const productId = readUuid(readRequiredString(line.productId, `items[${index}].productId`, 80), `items[${index}].productId`)
    if (seen.has(productId)) {
      throw new CommerceKdsRequestError(
        'ORDER_DUPLICATE_PRODUCT',
        '购物车中有重复商品，请先合并数量再提交',
      )
    }
    seen.add(productId)
    const quantity = readInteger(line.quantity, `items[${index}].quantity`, 1, 999)
    const note = readOptionalString(line.note, `items[${index}].note`, 300)
    const bundleSelections=readBundleSelections(line.bundleSelections,`items[${index}].bundleSelections`,quantity)
    return { productId, quantity, note, ...(bundleSelections.length>0?{ bundleSelections }: {}) }
  })
  const settlementMode = readOptionalString(body.settlementMode, 'settlementMode', 32)
  if (settlementMode !== null && !['immediate_payment', 'table_tab'].includes(settlementMode)) {
    throw new CommerceKdsRequestError('SETTLEMENT_MODE_INVALID', '结算方式无效')
  }
  const orderMode = readOptionalString(body.orderMode, 'orderMode', 16) ?? 'paid'
  if (!['paid', 'gift'].includes(orderMode)) {
    throw new CommerceKdsRequestError('ORDER_MODE_INVALID', '订单类型无效')
  }
  const giftReason = readOptionalString(body.giftReason, 'giftReason', 200)
  if (orderMode === 'gift' && (giftReason?.length ?? 0) < 2) {
    throw new CommerceKdsRequestError('GIFT_REASON_REQUIRED', '请填写至少2个字的赠送原因')
  }
  return {
    lines,
    note: readOptionalString(body.fulfillmentNote ?? body.note, 'fulfillmentNote', 500),
    settlementMode: (settlementMode ?? 'immediate_payment') as 'immediate_payment' | 'table_tab',
    orderMode: orderMode as 'paid' | 'gift',
    giftReason,
    kdsOverride: readKdsOverride(body.kdsOverride),
  }
}

function readBundleSelections(value:unknown,label:string,maxUnits:number){
  if(value===undefined||value===null)return []
  if(!Array.isArray(value)||value.length>maxUnits) {
    throw new CommerceKdsRequestError('BUNDLE_SELECTION_INVALID',`${label}与套餐数量不一致`)
  }
  return value.map((rawUnit,unitIndex)=>{
    const unit=readObject(rawUnit,`${label}[${unitIndex}]`)
    if(!Array.isArray(unit.groups)||unit.groups.length<1||unit.groups.length>20) {
      throw new CommerceKdsRequestError('BUNDLE_SELECTION_INVALID','套餐选择组无效')
    }
    return { groups:unit.groups.map((rawGroup,groupIndex)=>{
      const group=readObject(rawGroup,`${label}[${unitIndex}].groups[${groupIndex}]`)
      if(!Array.isArray(group.productIds)||group.productIds.length<1||group.productIds.length>20) {
        throw new CommerceKdsRequestError('BUNDLE_SELECTION_INVALID','套餐所选菜品无效')
      }
      return { groupId:readUuid(readRequiredString(group.groupId,'groupId',80),'groupId'),
        productIds:group.productIds.map((productId)=>readUuid(
          readRequiredString(productId,'selectedProductId',80),'selectedProductId',
        )) }
    }) }
  })
}

async function resolveEmployeeGiftAuthorization(
  options: CommerceKdsApiOptions,
  context: CommerceKdsRequestContext,
) {
  return options.staffAccessTransactions.run(context.scope, async (transaction) => {
    const repository = new StaffAccessRepository(transaction)
    await repository.assertPermission(context.employeeId, 'order.gift')
    const authority = await repository.resolveApprovalAuthority(context.employeeId, 'order.gift')
    if (authority === null || authority.amountMinor === null || authority.amountMinor < 1
      || !authority.allowFullGift || authority.calculationMode !== 'full_gift') {
      throw new CommerceKdsRequestError(
        'GIFT_LIMIT_UNAVAILABLE',
        '当前岗位未配置可用的商品赠送额度，请联系店长或管理员',
        403,
      )
    }
    return { sourceType: 'employee' as const, sourceId: authority.id }
  }, { readOnly: true })
}

function giftOrderNote(reason: string, fulfillmentNote: string | null): string {
  return fulfillmentNote === null
    ? `赠送原因：${reason}`
    : `赠送原因：${reason}\n出品备注：${fulfillmentNote}`
}

function readKdsAction(value: unknown): KdsAction {
  if (typeof value !== 'string' || ![
    'accept', 'start', 'complete', 'completeAndDeliver', 'pickUp',
    'pickupAndDeliver', 'deliver', 'fail',
  ].includes(value)) {
    throw new CommerceKdsRequestError('KDS_ACTION_INVALID', 'KDS操作无效')
  }
  return value as KdsAction
}

function submissionProductionMessage(result: SubmittedCommerceResult, mode: 'paid' | 'gift'): string {
  const items = result.order.items.filter(i => i.fulfillmentStation === 'bar' || i.fulfillmentStation === 'kitchen')
  const sent = items.length > 0 && items.every(i => result.kdsTasks.some(k => k.orderItemId === i.id))
  if (result.paymentNextStep.status === 'required') return result.order.totalAmountMinor === 0 ? '零应收，待核验制作凭据' : '待收款，未送制作'
  const payment = mode === 'gift' && result.order.totalAmountMinor === 0 ? '赠送已核准'
    : result.paymentNextStep.status === 'settled' ? '已结清'
    : result.order.totalAmountMinor === 0 ? '本单零应收' : '已挂桌账，未收齐'
  return payment + (sent ? '，已送制作' : items.length ? '，请核对制作任务' : '，无需制作')
}

function commerceResponse(
  execution: CommandExecution<SubmittedCommerceResult>,
  orderMode: 'paid' | 'gift' = 'paid',
) {
  const order = execution.value.order
  const kdsByItem = new Map(execution.value.kdsTasks.map((task) => [task.orderItemId, task]))
  return {
    id: order.id,
    productionMessage: submissionProductionMessage(execution.value,orderMode),
    tableSessionId: order.tableSessionId,
    publicId: order.publicId,
    channel: order.channel,
    settlementMode: order.settlementMode,
    status: order.status,
    paymentStatus: order.paymentStatus,
    subtotalAmountMinor: order.subtotalAmountMinor,
    discountAmountMinor: order.discountAmountMinor,
    totalAmountMinor: order.totalAmountMinor,
    currency: order.currency,
    orderMode,
    items: order.items.map((item) => {
      const source = isJsonObject(item.productSnapshot.source) ? item.productSnapshot.source : {}
      const task = kdsByItem.get(item.id)
      return {
        id: item.id,
        skuId: item.productId,
        productId: item.productId,
        name: typeof item.productSnapshot.name === 'string' ? item.productSnapshot.name : '',
        specification: typeof source.specification === 'string' ? source.specification : '',
        quantity: item.quantity,
        unitListPriceAmount: item.unitPriceMinor,
        unitSalePriceAmount: Math.max(0, item.unitPriceMinor - Math.floor(item.discountAmountMinor / item.quantity)),
        unitCostAmount: readMoney(item.costSnapshot.unitCostAmount),
        stationId: item.fulfillmentStation,
        configVersion: readVersion(source.configVersion),
        fulfillmentStatus: compatibleItemStatus(item, task),
        kdsTaskId: task?.id ?? null,
        addedBy: order.createdByEmployeeId ?? 'system',
        addedAt: item.createdAt,
        note: item.note,
        productSnapshot: item.productSnapshot,
      }
    }),
    fulfillmentNote: order.note ?? '',
    amounts: {
      grossAmount: order.subtotalAmountMinor,
      discountAmount: orderMode === 'gift' ? 0 : order.discountAmountMinor,
      giftAmount: orderMode === 'gift' ? order.discountAmountMinor : 0,
      payableAmount: order.paymentStatus==='paid'?execution.value.paymentNextStep.amountMinor:order.totalAmountMinor,
    },
    revision: 1,
    createdBy: order.createdByEmployeeId ?? 'system',
    createdAt: order.createdAt,
    submittedBy: order.createdByEmployeeId,
    submittedAt: order.submittedAt,
    fulfilledAt: null,
    paymentNextStep: execution.value.paymentNextStep,
    kdsTasks: execution.value.kdsTasks,
    inventoryConsumptions: execution.value.inventoryConsumptions,
    meta: { replayed: execution.replayed },
  }
}

function kdsResponse(execution: CommandExecution<KdsActionResult>) {
  const result = execution.value
  const task = result.task
  return {
    id: task.id,
    orderId: result.target.orderId,
    orderItemId: result.target.orderItemId,
    tableSessionId: result.target.tableSessionId,
    tableCode: result.target.tableCode,
    stationId: task.stationCode,
    stationCode: task.stationCode,
    itemName: result.target.productName,
    productId: result.target.productId,
    specification: result.target.specification,
    quantity: task.quantity,
    ...(result.affectedQuantity===undefined?{}:{affectedQuantity:result.affectedQuantity}),
    ...(result.affectedUnitIds ? {affectedUnitIds:result.affectedUnitIds} : {}),
    fulfillmentNote: result.target.fulfillmentNote,
    status: compatibleKdsStatus(result),
    normalizedStatus: task.status,
    priority: task.priority,
    dueAt: task.dueAt,
    workstation: null,
    productionSla: { targetSeconds: 0, dueAt: task.dueAt },
    pickupSla: null,
    deliveryServiceTask: null,
    remakeOf: task.remakeOfTaskId,
    exceptionEvents: result.exceptionEvidence === null ? [] : [result.exceptionEvidence],
    queuedAt: result.target.queuedAt,
    startedAt: task.acceptedAt,
    startedBy: task.assignedEmployeeId,
    completedAt: task.readyAt,
    completedBy: task.readyAt === null ? null : task.assignedEmployeeId,
    pickedUpAt: null,
    pickedUpBy: null,
    deliveredAt: result.deliveredAt ?? null,
    deliveredBy: result.deliveredBy ?? null,
    fulfillmentStatus: result.fulfillmentStatus,
    deliveredOrderItem: result.orderItem === null ? null : publicDeliveryItem(result.orderItem),
    meta: { replayed: execution.replayed },
  }
}

function compatibleKdsStatus(result: KdsActionResult) {
  if (result.fulfillmentStatus === 'delivered') return 'delivered'
  if (result.task.status === 'pending') return 'queued'
  if (result.task.status === 'accepted' || result.task.status === 'preparing') return 'preparing'
  if (result.task.status === 'ready') return 'completed'
  return result.task.status
}

function fulfillmentStatus(
  task: KdsTask,
  orderItem: OrderItem | null,
): KdsActionResult['fulfillmentStatus'] {
  if (orderItem?.status === 'delivered') return 'delivered'
  if (task.status === 'ready') return 'ready'
  if (task.status === 'cancelled') return 'cancelled'
  if (task.status === 'failed') return 'failed'
  if (task.status === 'accepted' || task.status === 'preparing') return 'in_progress'
  return 'pending'
}

function kdsVersion(status: KdsActionResult['fulfillmentStatus']): number {
  if (status === 'pending') return 1
  if (status === 'in_progress') return 2
  if (status === 'ready') return 3
  return 4
}

const kdsActionResultCodec: JsonCodec<KdsActionResult> = {
  encode: kdsActionResultToJson,
  decode: (value) => {
    if (!isJsonObject(value) || !isJsonObject(value.task) || !isJsonObject(value.target)) {
      throw new TypeError('Stored KDS action result is invalid')
    }
    if (typeof value.task.id !== 'string' || typeof value.fulfillmentStatus !== 'string') {
      throw new TypeError('Stored KDS action result is incomplete')
    }
    return value as unknown as KdsActionResult
  },
}

function kdsActionResultToJson(result: KdsActionResult): JsonObject {
  return {
    deliveredAt: result.deliveredAt ?? null,
    deliveredBy: result.deliveredBy ?? null,
    ...(result.affectedQuantity===undefined?{}:{affectedQuantity:result.affectedQuantity}),
    ...(result.affectedUnitIds ? {affectedUnitIds:result.affectedUnitIds} : {}),
    task: kdsTaskToJson(result.task),
    target: {
      orderItemId: result.target.orderItemId,
      orderId: result.target.orderId,
      tableSessionId: result.target.tableSessionId,
      tableId: result.target.tableId,
      tableCode: result.target.tableCode,
      productId: result.target.productId,
      productName: result.target.productName,
      specification: result.target.specification,
      fulfillmentNote: result.target.fulfillmentNote,
      queuedAt: result.target.queuedAt,
      task: kdsTaskToJson(result.target.task),
    },
    orderItem: result.orderItem === null ? null : orderItemToJson(result.orderItem),
    fulfillmentStatus: result.fulfillmentStatus,
    exceptionEvidence: result.exceptionEvidence,
  }
}

/** Delivery acknowledgements contain fulfillment facts; cost evidence belongs to cost-authorized queries. */
function publicDeliveryItem(item: OrderItem) {
  return {
    id: item.id, orderId: item.orderId, productId: item.productId,
    quantity: item.quantity, unitPriceMinor: item.unitPriceMinor,
    discountAmountMinor: item.discountAmountMinor, totalAmountMinor: item.totalAmountMinor,
    currency: item.currency, fulfillmentStation: item.fulfillmentStation,
    productSnapshot: item.productSnapshot, status: item.status, note: item.note, createdAt: item.createdAt,
  }
}

function kdsTaskToJson(task: KdsTask): JsonObject {
  return {
    id: task.id,
    orderItemId: task.orderItemId,
    stationCode: task.stationCode,
    status: task.status,
    priority: task.priority,
    quantity: task.quantity,
    assignedEmployeeId: task.assignedEmployeeId,
    dueAt: task.dueAt,
    nextActionAt: task.nextActionAt,
    acceptedAt: task.acceptedAt,
    readyAt: task.readyAt,
    cancelledAt: task.cancelledAt,
  }
}

function orderItemToJson(item: OrderItem): JsonObject {
  return {
    id: item.id,
    orderId: item.orderId,
    productId: item.productId,
    quantity: item.quantity,
    unitPriceMinor: item.unitPriceMinor,
    discountAmountMinor: item.discountAmountMinor,
    totalAmountMinor: item.totalAmountMinor,
    currency: item.currency,
    fulfillmentStation: item.fulfillmentStation,
    productSnapshot: item.productSnapshot,
    costSnapshot: item.costSnapshot,
    status: item.status,
    note: item.note,
    createdAt: item.createdAt,
  }
}

function deterministicPublicId(scope: Readonly<StoreScope>, idempotencyKey: string): string {
  return `order-${createHash('sha256')
    .update(`${scope.tenantId}:${scope.storeId}:${idempotencyKey}`)
    .digest('hex')
    .slice(0, 24)}`
}

async function resolveContext(
  options: CommerceKdsApiOptions,
  request: FastifyRequest,
): Promise<CommerceKdsRequestContext> {
  const context = await options.resolveContext(request)
  readUuid(context.scope.tenantId, 'tenantId')
  readUuid(context.scope.storeId, 'storeId')
  readUuid(context.employeeId, 'employeeId')
  readUuid(context.staffSessionId, 'staffSessionId')
  readUuid(context.deviceAccessLeaseId, 'deviceAccessLeaseId')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(context.businessDate)) {
    throw new CommerceKdsRequestError('BUSINESS_DATE_INVALID', '营业日格式无效', 500)
  }
  return context
}

function readAssistedOrderContextToken(request: FastifyRequest, body: JsonObject): string {
  const raw = request.headers['x-assisted-order-context']
  if (Array.isArray(raw)) {
    throw new CommerceKdsRequestError('ASSISTED_CONTEXT_INVALID', '协助点单授权格式无效')
  }
  const header = raw?.trim() || null
  const bodyToken = readOptionalString(body.assistedOrderContextToken, 'assistedOrderContextToken', 256)
  if (header !== null && bodyToken !== null && header !== bodyToken) {
    throw new CommerceKdsRequestError('ASSISTED_CONTEXT_INVALID', '协助点单授权不一致')
  }
  const token = header ?? bodyToken
  if (token === null || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
    throw new CommerceKdsRequestError('ASSISTED_CONTEXT_REQUIRED', '请先从当前桌台进入协助点单')
  }
  return token
}

function readKdsOverride(value: unknown) {
  if (value === undefined || value === null) return undefined
  const override = readObject(value, 'kdsOverride')
  return {
    priority: readOptionalInteger(override.priority, 'kdsOverride.priority', 0, 1_000),
    dueAt: readOptionalIsoTimestamp(override.dueAt, 'kdsOverride.dueAt'),
    reason: readRequiredString(override.reason, 'kdsOverride.reason', 300),
  }
}

function readExceptionReason(body: JsonObject): KdsExceptionReason {
  return {
    code: readRequiredString(body.reasonCode, 'reasonCode', 64),
    note: readRequiredString(body.reasonNote ?? body.reason, 'reasonNote', 500),
  }
}

function readOptionalUuid(value: unknown, name: string): string | null {
  const text = readOptionalString(value, name, 80)
  return text === null ? null : readUuid(text, name)
}

function compatibleItemStatus(item: OrderItem, task: KdsTask | undefined) {
  if (item.status === 'delivered') return 'delivered'
  if (!task) return 'draft'
  if (task.status === 'pending') return 'queued'
  if (task.status === 'accepted' || task.status === 'preparing') return 'preparing'
  if (task.status === 'ready') return 'completed'
  return 'draft'
}

function readMoney(value: unknown): number {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0
}

function readVersion(value: unknown): number {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : 1
}

function assertActorBinding(body: JsonObject, employeeId: string): void {
  const actorId = readOptionalString(body.actorId, 'actorId', 80)
  if (actorId !== null && actorId !== employeeId) throw new CommerceKdsActorBindingError()
}

function readIdempotencyKey(request: FastifyRequest, body: JsonObject): string {
  const rawHeader = request.headers['idempotency-key']
  if (Array.isArray(rawHeader)) {
    throw new CommerceKdsRequestError('IDEMPOTENCY_KEY_INVALID', '提交标识不能重复')
  }
  const header = rawHeader?.trim() || null
  const bodyValue = readOptionalString(body.idempotencyKey, 'idempotencyKey', 128)
  if (header !== null && bodyValue !== null && header !== bodyValue) {
    throw new CommerceKdsRequestError(
      'IDEMPOTENCY_KEY_CONFLICT',
      '请求头与正文中的提交标识不一致',
    )
  }
  const key = header ?? bodyValue
  if (key === null || key.length < 8 || key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new CommerceKdsRequestError(
      'IDEMPOTENCY_KEY_INVALID',
      '请提供8至128位有效提交标识',
    )
  }
  return key
}

function readObject(value: unknown, name: string): JsonObject {
  if (!isJsonObject(value)) throw new CommerceKdsRequestError('REQUEST_INVALID', `${name}格式无效`)
  return value
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readRequiredString(value: unknown, name: string, maxLength: number): string {
  const normalized = readOptionalString(value, name, maxLength)
  if (normalized === null) throw new CommerceKdsRequestError('REQUEST_INVALID', `${name}不能为空`)
  return normalized
}

function readOptionalString(value: unknown, name: string, maxLength: number): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw new CommerceKdsRequestError('REQUEST_INVALID', `${name}必须是文本`)
  const normalized = value.trim()
  if (normalized.length < 1 || normalized.length > maxLength) {
    throw new CommerceKdsRequestError('REQUEST_INVALID', `${name}长度无效`)
  }
  return normalized
}

function readInteger(value: unknown, name: string, min: number, max: number): number {
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max) {
    throw new CommerceKdsRequestError('REQUEST_INVALID', `${name}必须是${min}至${max}之间的整数`)
  }
  return Number(value)
}

function readOptionalInteger(value: unknown, name: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined
  return readInteger(value, name, min, max)
}

function readOptionalIsoTimestamp(value: unknown, name: string): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new CommerceKdsRequestError('REQUEST_INVALID', `${name}必须是有效时间`)
  }
  return new Date(value).toISOString()
}

function readUuid(value: string, name: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new CommerceKdsRequestError('REQUEST_INVALID', `${name}格式无效`)
  }
  return value
}

export async function handleCommerceRoute(
  reply: FastifyReply,
  operation: () => Promise<FastifyReply>,
): Promise<FastifyReply> {
  try {
    return await operation()
  } catch (error) {
    if(error instanceof NativePhysicalNotCommittedError)return reply.code(409).send({error:{code:'NATIVE_PHYSICAL_NOT_COMMITTED',message:error.message,commitDisposition:'not_committed'}})
    const mapped = mapError(error)
    if (mapped.statusCode === 403 && reply.request.routeOptions.url?.includes('/kds/')) {
      const referenceId = safeReferenceId(reply.request.id)
      mapped.body.error.referenceId = referenceId
      const params = reply.request.params as { taskId?: unknown }
      reply.request.log.warn({ event: 'kds_action_denied', referenceId,
        reasonCode: mapped.body.error.code,
        action: error instanceof KdsAuthorizationError ? error.action : undefined,
        taskId: typeof params?.taskId === 'string' ? safeReferenceId(params.taskId) : undefined,
      }, 'KDS action rejected; task remains available for recovery')
    }
    if (mapped.statusCode >= 500) {
      const referenceId = safeReferenceId(reply.request.id)
      mapped.body.error.referenceId = referenceId
      reply.request.log.error({ errorCode: safeErrorCode(error), referenceId }, 'normalized commerce request failed')
    }
    return reply.code(mapped.statusCode).send(mapped.body)
  }
}

function safeReferenceId(value: string): string {
  const normalized = value.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 64)
  return normalized.length > 0 ? normalized : 'unknown-request'
}

function safeErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code.slice(0, 64)
  }
  return error instanceof Error ? error.name.slice(0, 64) : 'UNKNOWN_ERROR'
}

function mapError(error: unknown): { statusCode: number; body: ApiErrorBody } {
  if (error instanceof ProductSaleQuantityUnavailableError) return apiError(409, 'PRODUCT_SALE_QUANTITY_UNAVAILABLE', error.reason)
  if (error instanceof NormalizedAuthenticationRequiredError || error instanceof StaffSessionNotFoundError) {
    return apiError(401, 'AUTH_REQUIRED', '登录信息无效或已过期，请重新登录')
  }
  if (error instanceof TrustedStoreScopeError || error instanceof NormalizedStoreUnavailableError) {
    return apiError(403, 'STORE_ACCESS_FORBIDDEN', error.message)
  }
  if (error instanceof CommerceKdsActorBindingError) {
    return apiError(403, 'ACTOR_BINDING_FORBIDDEN', error.message)
  }
  if (error instanceof CommerceKdsCapabilityError || error instanceof StaffAccessDeniedError) {
    return apiError(403, 'STAFF_ACCESS_FORBIDDEN', '当前员工无权执行此操作')
  }
  if (error instanceof EmployeeTableAccessDeniedError) {
    return apiError(403, 'TABLE_ACCESS_FORBIDDEN', error.message)
  }
  if (error instanceof StaffNotFoundError) {
    return apiError(403, 'STAFF_ACCESS_FORBIDDEN', '当前员工无权执行此操作')
  }
  if (error instanceof KdsAuthorizationError) {
    return apiError(403, error.code, ({
      KDS_SESSION_INVALID: '当前设备的登录授权已过期，请重新验证登录后处理原任务',
      KDS_STATION_FORBIDDEN: '这项出品不在当前岗位范围，请由对应吧台或后厨处理',
      KDS_TABLE_FORBIDDEN: '当前账号无权处理这张桌的出品异常',
      KDS_ACTOR_INACTIVE: '当前员工账号不可用，请联系当班管理人员',
      KDS_DELIVER_FORBIDDEN: '当前岗位没有送达确认权限，请由有权人员接手',
      KDS_PREPARE_FORBIDDEN: '当前岗位没有制作确认权限，请由有权人员接手',
      KDS_EXCEPTION_FORBIDDEN: '当前岗位没有出品异常处置权限，请由有权人员接手',
    })[error.code])
  }
  if (error instanceof AssistedOrderContextDeniedError) {
    return apiError(403, error.code, error.message)
  }
  if (error instanceof DuplicateSponsorOrder) return {statusCode:409,body:{error:{code:'SPONSOR_REPEAT',message:error.message,conflictingOrderId:error.orderNo}}}
  if (error instanceof CheckoutCartPricingError) return apiError(409,'POINTS_REVIEW_REQUIRED',error.message)
  if (error instanceof CommerceKdsRequestError) {
    return apiError(error.statusCode, error.code, error.message)
  }
  if (error instanceof TypeError) return apiError(400, 'REQUEST_INVALID', error.message)
  if (error instanceof KdsTaskNotFoundError) return apiError(404, 'KDS_TASK_NOT_FOUND', error.message)
  if(error instanceof TablePrepaymentError)return apiError(409,error.code,error.message)
  if (error instanceof DiningTicketRequiredError) return apiError(409,'DINING_TICKET_REQUIRED',error.message)
  if (error instanceof TableMinimumSpendNotMetError) return apiError(409, 'TABLE_MINIMUM_SPEND_NOT_MET', error.message)
  if (error instanceof OrderProductUnavailableError) {
    return apiError(409, 'ORDER_PRODUCT_UNAVAILABLE', error.message)
  }
  if (error instanceof TableSessionUnavailableForOrderError) {
    return apiError(409, 'TABLE_SESSION_UNAVAILABLE', '桌次未开台或已经结束，请刷新后重试')
  }
  if (error instanceof InventoryRecipeMissingError) return apiError(409,'INVENTORY_RECIPE_MISSING',`订单商品 ${error.orderItemId} 缺少有效库存配方；请在商品配置中补齐配方后重试`)
  if (error instanceof InventoryBalanceMissingError) return apiError(409,'INVENTORY_BALANCE_MISSING',`物料 ${error.inventoryItemId} 缺少库存余额记录；请由库存负责人核对入库初始化`)
  if (error instanceof InsufficientInventoryError) {
    return apiError(409, 'INVENTORY_INSUFFICIENT', `库存物料 ${error.itemName??error.sku}（${error.sku}） 不足：可用 ${error.availableQuantity}，本次需要 ${error.requiredQuantity}（${error.baseUnit??'原记录未留存单位'}）；请调整数量或核对库存`)
  }
  if (error instanceof FulfillmentCapacityUnavailableError) {
    return apiError(409, error.code, error.message)
  }
  if (error instanceof PricingAuthorizationDeniedError) {
    return apiError(403, 'PRICING_AUTHORIZATION_DENIED', error.userMessage)
  }
  if (error instanceof ItemQuantityConflict) return apiError(409,error.code,error.message)
  if (error instanceof KdsTransitionError) {
    return apiError(409, 'KDS_TRANSITION_CONFLICT', `任务 ${error.taskId} 当前${fulfillmentStateLabel(error.currentStatus)}，不能${fulfillmentStateLabel(error.targetStatus)}${error.assignedElsewhere?'；该任务已由其他员工接单':''}。请刷新任务后选择可用操作`)
  }
  if (error instanceof OrderDeliveryBlockedError) {
    return apiError(409, 'ORDER_ITEM_NOT_READY', `商品 ${error.orderItemId} 当前${fulfillmentStateLabel(error.currentStatus)}，本次未登记送达；请刷新核对制作状态和本人操作权限`)
  }
  if (error instanceof IdempotencyReceiptUnavailableError) return apiError(409, 'IDEMPOTENCY_RECEIPT_UNAVAILABLE', '原操作回执不可用，请核对原记录，勿重新提交')
  if (error instanceof IdempotencyConflictError) {
    return apiError(409, 'IDEMPOTENCY_CONFLICT', '同一个提交标识不能用于不同操作')
  }
  if (error instanceof IdempotencyInProgressError) {
    return apiError(409, 'IDEMPOTENCY_IN_PROGRESS', '该操作正在处理中，请稍后刷新')
  }
  if (error instanceof IdempotencyRecordError) {
    return apiError(500, 'IDEMPOTENCY_STORAGE_ERROR', '请求处理记录异常，请稍后重试')
  }
  return apiError(500, 'INTERNAL_ERROR', '服务暂时不可用，请稍后重试')
}

function apiError(statusCode: number, code: string, message: string) {
  return { statusCode, body: { error: { code, message } } }
}

function fulfillmentStateLabel(value:string|undefined):string{return ({pending:'待接单',submitted:'已提交',accepted:'已接单',preparing:'制作中',ready:'制作完成',delivered:'已送达',cancelled:'已取消',failed:'制作失败'} as Record<string,string>)[value??'']??'状态未能读取'}
