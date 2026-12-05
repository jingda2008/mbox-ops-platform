import {currentRefundAttemptSql} from './refund-attempt-sql.js'
import {resolveFulfillmentAllowedStations} from './fulfillment-query-service.js'
import {sessionMoneySql} from './session-money-sql.js'
import { orderReceivableSql } from './order-collection-sql.js'
import type { JsonObject } from './command-executor.js'
import { orderHistoryAccess } from './order-history-access.js'
import { readOperatingHistory, type OperatingHistoryFilter } from './operating-history-query.js'
import type { ServiceTaskStatus } from './service-task-repository.js'
import {
  StaffAccessDeniedError,
  StaffAccessRepository,
  StaffNotFoundError as AccessStaffNotFoundError,
} from './staff-access-repository.js'
import {
  ScopedPostgresTransactionRunner,
  type ScopedTransaction,
  type StoreScope,
} from './transaction-runner.js'

export interface StaffAccessView {
  id: string
  employeeCode: string
  displayName: string
  roleCodes: string[]
  roleNames: string[]
  capabilities: string[]
}

export interface OperationsTableView {
  id: string
  code: string
  displayName: string
  areaId: string
  legacyTicketOpenBlocked?: boolean
  ticketTableHeld?: boolean
  areaName: string
  capacity: number
  status: 'available' | 'paused' | 'retired'
  assignedToActor: boolean
  activeSession: null | {
    locationVersion: number
    id: string
    publicId: string
    businessDate: string
    guestCount: number
    capacityAtOpen: number
    guestProfileSnapshot: JsonObject
    guestCartWritesFrozen: boolean
    latestMood: null | {
      code: string
      occurredAt: string
    }
    financialState: 'no_order' | 'unpaid' | 'payment_pending' | 'paid' | 'refunded' | 'partially_refunded' | 'cancelled' | 'refund_pending' | 'payment_exception'
    orderCount: number
    unpaidOrderCount: number
    pendingPaymentCount: number
    refundAttentionCount: number
    refundActionCount: number
    refundProcessingCount: number
    refundedAmountMinor: number
    grossCollectedAmountMinor?: number
    outstandingAmountMinor?: number
    cashAmountMinor?: number
    prepaidReceivedMinor?: number
    prepaidAvailableMinor?: number
    cashPaymentCount?: number
    netCollectedAmountMinor: number
    diningOriginalMinor?:number
    diningPoints?:number
    diningRestoredPoints?:number
    diningTicket?:boolean
    orderAmountMinor: number
    status: 'open' | 'closing'
    openedAt: string
  }
}

export interface OperationsTaskView {
  sessionClosed: boolean
  assignedEmployeeName: string | null
  id: string
  publicId: string
  tableId: string
  tableCode: string
  tableSessionId: string
  taskType: string
  title: string
  detail: string | null
  priority: 'low' | 'normal' | 'high' | 'urgent'
  status: 'pending' | 'acknowledged' | 'in_progress'
  source: 'guest' | 'employee' | 'sop' | 'ai' | 'system'
  requestedRoleCode: string | null
  assignedEmployeeId: string | null
  backupEmployeeId: string | null
  assignedToActor: boolean
  collectionOrder?: { id: string; publicId: string }
  originalOrderItemId?:string|null
  interactionMode: 'quick_complete' | 'manager_resolution'
  dueAt: string | null
  escalateAt: string | null
  createdAt: string
}

export interface StaffOperationsView {
  store: {
    id: string
    code: string
    name: string
    timezone: string
    businessDayCutoff: string
  }
  actor: StaffAccessView
  tables: OperationsTableView[]
  tasks: OperationsTaskView[]
}

interface StoreRow extends Record<string, unknown> {
  id: string
  code: string
  name: string
  timezone: string
  business_day_cutoff: string
}

interface TableRow extends Record<string, unknown> {
  id: string
  code: string
  display_name: string
  area_id: string
  legacy_ticket_open_blocked: boolean
  ticket_table_held: boolean
  area_name: string
  capacity: number
  status: OperationsTableView['status']
  assigned_to_actor: boolean
  location_version: number | null
  session_id: string | null
  session_public_id: string | null
  business_date: string | null
  guest_count: number | null
  capacity_at_open: number | null
  guest_profile_snapshot: JsonObject | null
  guest_cart_writes_frozen: boolean | null
  mood_code: string | null
  mood_occurred_at: string | null
  financial_state: 'no_order' | 'unpaid' | 'payment_pending' | 'paid' | 'refunded' | 'partially_refunded' | 'cancelled' | 'refund_pending' | 'payment_exception'
  order_count: number | null
  unpaid_order_count: number | null
  pending_payment_count: number | null
  refund_attention_count: number | null
  refund_action_count: number | null
  refund_processing_count: number | null
  refunded_amount_minor: string | number | null
  gross_collected_minor: string | number | null
  due_minor: number | string | null
  cash_minor: number | string | null
  prepaid_received: string | number | null
  prepaid_available: string | number | null
  cash_count: number | null
  original_minor?:string; points_restored?:string; points_used?:string; dining_ticket?:boolean
  order_amount_minor: string | number | null
  session_status: 'open' | 'closing' | null
  opened_at: string | null
}

interface TaskRow<Status extends ServiceTaskStatus> extends Record<string, unknown> {
  session_closed: boolean
  assigned_employee_name: string | null
  id: string
  public_id: string
  table_id: string
  table_code: string
  table_session_id: string
  collection_order?: { id: string; publicId: string } | null
  task_type: string
  title: string
  detail: string | null
  priority: OperationsTaskView['priority']
  status: Status
  source: OperationsTaskView['source']
  requested_role_code: string | null
  assigned_employee_id: string | null
  backup_employee_id: string | null
  assigned_to_actor: boolean
  original_order_item_id?:string|null
  interaction_mode: OperationsTaskView['interactionMode']
  due_at: string | null
  escalate_at: string | null
  created_at: string
}

export class StaffNotFoundError extends Error {
  constructor(employeeId: string) {
    super(`Active employee was not found: ${employeeId}`)
    this.name = 'StaffNotFoundError'
  }
}

export class OperationsQueryService {
  constructor(private readonly transactions: ScopedPostgresTransactionRunner) {}

  getNativeServiceEmployees(scope:Readonly<StoreScope>,employeeId:string){
    return this.transactions.run(scope,async tx=>{
      const access=await new StaffAccessRepository(tx).assertPermission(employeeId,'service.execute')
      if(!access.permissions.includes('service.manage'))return []
      const rows=await tx.query<{id:string;name:string;canManage:boolean}>(`SELECT id,display_name AS name,mbox.employee_has_effective_permission(tenant_id,store_id,id,'service.manage') AS "canManage" FROM mbox.employees WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND status='active' AND mbox.employee_has_effective_permission(tenant_id,store_id,id,'service.execute') ORDER BY display_name,id`,[scope.tenantId,scope.storeId]);return rows.rows
    },{readOnly:true})
  }

  getManualDayEndPreview(scope: Readonly<StoreScope>, employeeId: string, businessDate: string) {
    return this.transactions.run(scope,async transaction=>{
      await new StaffAccessRepository(transaction).assertPermission(employeeId,'business_day.close')
      return readOperatingHistory(transaction,{businessDate,table:'',employee:'',page:0})
    },{isolation:'repeatable-read',readOnly:true})
  }

  getOperatingHistory(scope: Readonly<StoreScope>, employeeId: string, filter: OperatingHistoryFilter) {
    return this.transactions.run(scope,async transaction=>{
      const access = await new StaffAccessRepository(transaction).resolve(employeeId)
      if (!access.permissions.some(permission => ['reconciliation.view','order.history.view','order.history.all'].includes(permission))) {
        throw new StaffAccessDeniedError('当前账号没有订单历史查询权限')
      }
      const clock = await transaction.query<{business_date:string}>(
        'SELECT mbox.current_operating_business_date($1::uuid,$2::uuid)::text AS business_date', [scope.tenantId,scope.storeId])
      if (!clock.rows[0]) throw new Error('门店营业日暂不可用')
      // For interactive pages the compilation cost can exceed the actual indexed reads.
      // SET LOCAL ends with this read-only transaction, including on failure.
      if (!filter.exportAll && filter.view !== 'summary') await transaction.query('SET LOCAL jit = off')
      const stations=resolveFulfillmentAllowedStations(access.dataScopes)
      return readOperatingHistory(transaction,{...filter,...orderHistoryAccess(access.permissions,clock.rows[0].business_date),includeCallContact:!filter.workKind && !filter.exportAll && access.permissions.includes('order.history.all') && access.permissions.includes('refund.request'),
        includeStockReturnWork:access.permissions.includes('inventory.receive')&&!filter.workKind,
        sharedDeliveryScope:filter.workKind==='delivered'?{employeeId,canViewAllTables:access.permissions.includes('table.view_all')||access.permissions.includes('fulfillment.view_all')}:undefined,
        ...(filter.workKind?{allowFinancialSummary:false,workEmployeeId:employeeId,workStations:filter.workKind==='prepared'?stations:undefined}:{})})
    },{isolation:'repeatable-read',readOnly:true})
  }

  getStaffView(
    scope: Readonly<StoreScope>,
    employeeId: string,
  ): Promise<StaffOperationsView> {
    if (employeeId.trim().length === 0) throw new TypeError('employeeId must not be blank')
    return this.transactions.run(scope, async (transaction) => {
      const store = await readStore(transaction)
      const actor = await readStaffAccess(transaction, employeeId)
      if (actor === null) throw new StaffNotFoundError(employeeId)
      const includeAllTables = actor.capabilities.includes('table.view_all')
      const tables = await readTables(transaction, employeeId, includeAllTables)
      const tasks = await readTasks(
        transaction,
        employeeId,
        actor.roleCodes,
        includeAllTables,
        actor.capabilities.includes('service.manage'),
      )
      return { store, actor, tables, tasks }
    }, { isolation: 'repeatable-read', readOnly: true })
  }

  getServiceTaskReceipt(scope: Readonly<StoreScope>, employeeId: string, taskId: string) {
    return this.transactions.run(scope, async transaction => {
      const actor = await readStaffAccess(transaction, employeeId)
      if (!actor) throw new StaffNotFoundError(employeeId)
      const result = await readTasks<ServiceTaskStatus>(transaction, employeeId, actor.roleCodes, actor.capabilities.includes('table.view_all'),
        actor.capabilities.includes('service.manage'), { taskId, includeClosed: true })
      const task = result[0]
      if (!task) return null
      return { publicId: task.publicId, tableCode: task.tableCode, title: task.title, status: task.status }
    }, { readOnly: true })
  }
}

async function readStore(transaction: ScopedTransaction): Promise<StaffOperationsView['store']> {
  const result = await transaction.query<StoreRow>(`
    SELECT id, code, name, timezone, business_day_cutoff::text
    FROM mbox.stores
    WHERE tenant_id = $1::uuid AND id = $2::uuid AND status = 'active'
  `, [transaction.scope.tenantId, transaction.scope.storeId])
  const row = result.rows[0]
  if (result.rowCount !== 1 || row === undefined) throw new Error('Active store was not found')
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    timezone: row.timezone,
    businessDayCutoff: row.business_day_cutoff,
  }
}

async function readStaffAccess(
  transaction: ScopedTransaction,
  employeeId: string,
): Promise<StaffAccessView | null> {
  try {
    const access = await new StaffAccessRepository(transaction).resolve(employeeId)
    return {
      id: access.employeeId,
      employeeCode: access.employeeCode,
      displayName: access.displayName,
      roleCodes: access.roleCodes,
      roleNames: access.roleNames,
      capabilities: access.permissions,
    }
  } catch (error) {
    if (error instanceof AccessStaffNotFoundError || error instanceof StaffAccessDeniedError) return null
    throw error
  }
}

export async function readTables(
  transaction: ScopedTransaction,
  employeeId: string,
  includeAllTables: boolean,
): Promise<OperationsTableView[]> {
  const result = await transaction.query<TableRow>(`
    WITH legacy_slots AS MATERIALIZED (
      SELECT slot.* FROM mbox.legacy_ticket_slots($1,$2) slot
      WHERE slot.starts_at<=statement_timestamp()
        AND mbox.table_ticket_area_remaining($1,$2,slot.area_id,slot.starts_at,slot.ends_at)<=0
    )
    SELECT venue_table.id, venue_table.code, venue_table.display_name,
      venue_table.area_id, area.name AS area_name, mbox.current_ticket_table_hold(venue_table.tenant_id,venue_table.store_id,venue_table.id) AS ticket_table_held,
      (session.id IS NULL AND EXISTS(SELECT 1 FROM legacy_slots slot WHERE slot.area_id=venue_table.area_id
        AND NOT EXISTS(SELECT 1 FROM mbox.reservation_table_locks l WHERE (l.tenant_id,l.store_id,l.table_id)=($1,$2,venue_table.id)
          AND l.status IN('held','confirmed') AND l.reserved_during && tstzrange(slot.starts_at,slot.ends_at,'[)')))) AS legacy_ticket_open_blocked, venue_table.capacity, venue_table.status,
      EXISTS (
        SELECT 1 FROM mbox.table_assignments assignment
        WHERE assignment.tenant_id = venue_table.tenant_id
          AND assignment.store_id = venue_table.store_id
          AND assignment.table_id = venue_table.id
          AND assignment.employee_id = $3::uuid
          AND assignment.starts_at <= clock_timestamp()
          AND (assignment.ends_at IS NULL OR assignment.ends_at > clock_timestamp())
      ) AS assigned_to_actor,
      session.location_version, session.id AS session_id, session.public_id AS session_public_id,
      session.business_date::text, session.guest_count, session.capacity_at_open,
      session.guest_profile_snapshot, session.guest_cart_writes_frozen,
      latest_mood.mood_code, latest_mood.mood_occurred_at,
      CASE
        WHEN COALESCE(finance.payment_exception_count,0)>0 THEN 'payment_exception'
        WHEN COALESCE(finance.refund_attention_count,0)>0 THEN 'refund_pending'
        WHEN COALESCE(money.pending_payment_count,0)>0 AND money.due_minor>0 THEN 'payment_pending'
        WHEN COALESCE(money.unpaid_order_count,0)>0 THEN 'unpaid'
        WHEN COALESCE(money.refunded_amount_minor,0)>0 AND money.refunded_amount_minor>=money.gross_collected_minor THEN 'refunded'
        WHEN COALESCE(money.refunded_amount_minor,0)>0 THEN 'partially_refunded'
        WHEN COALESCE(finance.order_count,0)>0 THEN 'paid'
        WHEN COALESCE(finance.cancelled_order_count,0)>0 THEN 'cancelled'
        ELSE 'no_order'
      END AS financial_state,
      finance.order_count,money.unpaid_order_count,money.pending_payment_count,
      finance.refund_attention_count,finance.refund_action_count,finance.refund_processing_count,
      money.prepaid_received,money.prepaid_available,money.due_minor,money.cash_minor,money.cash_count,finance.order_amount_minor, sale.original_minor,sale.points_used,sale.points_restored,mbox.session_dining_ticket(session.tenant_id,session.store_id,session.id) IS NOT NULL AS dining_ticket, money.refunded_amount_minor, money.gross_collected_minor,
      session.status AS session_status, session.opened_at::text
    FROM mbox.tables venue_table
    JOIN mbox.areas area
      ON area.tenant_id = venue_table.tenant_id
      AND area.store_id = venue_table.store_id
      AND area.id = venue_table.area_id
    LEFT JOIN mbox.table_sessions session
      ON session.tenant_id = venue_table.tenant_id
      AND session.store_id = venue_table.store_id
      AND session.table_id = venue_table.id
      AND session.status IN ('open', 'closing')
    LEFT JOIN LATERAL (
      SELECT sum(o.subtotal_amount_minor) AS original_minor, sum(h.points-h.restored_points) AS points_used, sum(h.restored_points) AS points_restored
      FROM mbox.orders o LEFT JOIN mbox.checkout_coupon_order_links l ON (l.tenant_id,l.store_id,l.order_id)=(o.tenant_id,o.store_id,o.id)
      LEFT JOIN mbox.checkout_point_holds h ON (h.tenant_id,h.store_id,h.quote_id)=(l.tenant_id,l.store_id,l.quote_id) AND h.status='consumed'
      WHERE (o.tenant_id,o.store_id,o.table_session_id)=(session.tenant_id,session.store_id,session.id) AND o.status NOT IN ('draft','cancelled')
    ) sale ON session.id IS NOT NULL
    LEFT JOIN LATERAL (
      SELECT behavior.behavior_code AS mood_code,
        behavior.occurred_at::text AS mood_occurred_at
      FROM mbox.guest_behavior_events behavior
      WHERE behavior.tenant_id = venue_table.tenant_id
        AND behavior.store_id = venue_table.store_id
        AND behavior.table_session_id = session.id
        AND behavior.behavior_type = 'guest.mood.selected'
        AND behavior.behavior_code IS NOT NULL
      ORDER BY behavior.occurred_at DESC, behavior.id DESC
      LIMIT 1
    ) latest_mood ON session.id IS NOT NULL
    LEFT JOIN LATERAL (
      SELECT
        (SELECT count(*)::integer FROM mbox.orders ordering
          WHERE ordering.tenant_id=session.tenant_id AND ordering.store_id=session.store_id
            AND ordering.table_session_id=session.id AND ordering.status NOT IN ('draft','cancelled')) AS order_count,
        (SELECT COALESCE(sum(${orderReceivableSql('ordering')}),0)::bigint FROM mbox.orders ordering
          WHERE ordering.tenant_id=session.tenant_id AND ordering.store_id=session.store_id
            AND ordering.table_session_id=session.id AND ordering.status NOT IN ('draft','cancelled')) AS order_amount_minor,
        (SELECT count(*)::integer FROM mbox.orders ordering WHERE ordering.tenant_id=session.tenant_id
          AND ordering.store_id=session.store_id AND ordering.table_session_id=session.id AND ordering.status='cancelled') AS cancelled_order_count,
        (SELECT count(*)::integer FROM mbox.refunds refund
          JOIN mbox.order_payment_facts payment ON payment.tenant_id=refund.tenant_id
            AND payment.store_id=refund.store_id AND payment.id=refund.payment_id AND (refund.order_id=payment.order_id OR (refund.order_id IS NULL AND payment.payable_kind='order'))
          JOIN mbox.orders ordering ON ordering.tenant_id=payment.tenant_id
            AND ordering.store_id=payment.store_id AND ordering.id=payment.order_id
          WHERE ordering.tenant_id=session.tenant_id AND ordering.store_id=session.store_id
            AND ordering.table_session_id=session.id
            AND refund.status IN ('requested','approved','processing','failed') AND ${currentRefundAttemptSql('refund')}) AS refund_attention_count,
        (SELECT count(*)::integer FROM mbox.refunds refund
          JOIN mbox.order_payment_facts payment ON payment.tenant_id=refund.tenant_id
            AND payment.store_id=refund.store_id AND payment.id=refund.payment_id AND (refund.order_id=payment.order_id OR (refund.order_id IS NULL AND payment.payable_kind='order'))
          JOIN mbox.orders ordering ON ordering.tenant_id=payment.tenant_id
            AND ordering.store_id=payment.store_id AND ordering.id=payment.order_id
          WHERE ordering.tenant_id=session.tenant_id AND ordering.store_id=session.store_id
            AND ordering.table_session_id=session.id
            AND refund.status IN ('requested','approved','failed') AND ${currentRefundAttemptSql('refund')}) AS refund_action_count,
        (SELECT count(*)::integer FROM mbox.refunds refund
          JOIN mbox.order_payment_facts payment ON payment.tenant_id=refund.tenant_id
            AND payment.store_id=refund.store_id AND payment.id=refund.payment_id AND (refund.order_id=payment.order_id OR (refund.order_id IS NULL AND payment.payable_kind='order'))
          JOIN mbox.orders ordering ON ordering.tenant_id=payment.tenant_id
            AND ordering.store_id=payment.store_id AND ordering.id=payment.order_id
          WHERE ordering.tenant_id=session.tenant_id AND ordering.store_id=session.store_id
            AND ordering.table_session_id=session.id
            AND refund.status='processing') AS refund_processing_count,
        (SELECT count(*)::integer FROM mbox.guest_immediate_checkout_late_capture_refund_followups followup
            JOIN mbox.orders ordering ON ordering.tenant_id=followup.tenant_id
              AND ordering.store_id=followup.store_id AND ordering.id=followup.order_id
            WHERE ordering.tenant_id=session.tenant_id AND ordering.store_id=session.store_id
              AND ordering.table_session_id=session.id
              AND followup.amount_minor>COALESCE((SELECT sum(completed_refund.amount_minor)
                FROM mbox.refunds completed_refund
                WHERE completed_refund.tenant_id=followup.tenant_id
                  AND completed_refund.store_id=followup.store_id
                  AND completed_refund.payment_id=followup.payment_id
                  AND completed_refund.status='succeeded'),0))
          + (SELECT count(*)::integer FROM mbox.orders unfulfilled
             WHERE (unfulfilled.tenant_id,unfulfilled.store_id,unfulfilled.table_session_id)
                 =(session.tenant_id,session.store_id,session.id)
               AND unfulfilled.settlement_mode='immediate_payment' AND unfulfilled.status<>'cancelled'
               AND unfulfilled.fulfillment_state='cancelled'
               AND EXISTS (SELECT 1 FROM mbox.order_payment_facts receipt
                 WHERE (receipt.tenant_id,receipt.store_id,receipt.order_id)
                     =(unfulfilled.tenant_id,unfulfilled.store_id,unfulfilled.id)
                   AND receipt.status IN ('succeeded','partially_refunded')
                   AND receipt.amount_minor>COALESCE((SELECT sum(r.amount_minor) FROM mbox.order_refund_facts r
                     WHERE (r.tenant_id,r.store_id,r.order_id,r.payment_id)
                         =(receipt.tenant_id,receipt.store_id,receipt.order_id,receipt.id)
                       AND r.status='succeeded'),0))) AS payment_exception_count
    ) finance ON session.id IS NOT NULL
    LEFT JOIN LATERAL (${sessionMoneySql}) money ON session.id IS NOT NULL
    WHERE venue_table.tenant_id = $1::uuid
      AND venue_table.store_id = $2::uuid
      AND venue_table.status <> 'retired'
      AND area.status = 'active'
      AND ($4::boolean OR EXISTS (
        SELECT 1 FROM mbox.table_assignments visible_assignment
        WHERE visible_assignment.tenant_id = venue_table.tenant_id
          AND visible_assignment.store_id = venue_table.store_id
          AND visible_assignment.table_id = venue_table.id
          AND visible_assignment.employee_id = $3::uuid
          AND visible_assignment.starts_at <= clock_timestamp()
          AND (visible_assignment.ends_at IS NULL OR visible_assignment.ends_at > clock_timestamp())
      ))
    ORDER BY area.sort_order, venue_table.code
  `, [transaction.scope.tenantId, transaction.scope.storeId, employeeId, includeAllTables])
  return result.rows.map(mapTable)
}

async function readTasks<Status extends ServiceTaskStatus = OperationsTaskView['status']>(
  transaction: ScopedTransaction,
  employeeId: string,
  roleCodes: readonly string[],
  includeAllTables: boolean,
  canManageService: boolean,
  target?: { taskId: string; tableSessionId?: string; includeClosed?: boolean },
): Promise<Array<Omit<OperationsTaskView, 'status'> & { status: Status }>> {
  const result = await transaction.query<TaskRow<Status>>(`
    SELECT task.id, task.public_id, session.table_id, session.status='closed' AS session_closed, venue_table.code AS table_code,
      task.table_session_id, task.task_type, task.title, task.detail, task.priority,
      CASE WHEN task.task_type='guest.payment_handoff' THEN jsonb_build_object(
        'id',task.request_snapshot->>'orderId','publicId',task.request_snapshot->>'orderPublicId') END AS collection_order,
      task.status, task.source, task.requested_role_code, task.assigned_employee_id,
      task.backup_employee_id, assignee.display_name AS assigned_employee_name,
      (SELECT original.order_item_id::text FROM mbox.quantity_redeliveries original WHERE original.tenant_id=task.tenant_id AND original.store_id=task.store_id AND original.service_task_id=task.id) AS original_order_item_id,
      (
        task.assigned_employee_id = $3::uuid
        OR task.backup_employee_id = $3::uuid
        OR EXISTS (
          SELECT 1 FROM mbox.table_assignments responsibility
          WHERE responsibility.tenant_id = task.tenant_id
            AND responsibility.store_id = task.store_id
            AND responsibility.table_id = session.table_id
            AND responsibility.employee_id = $3::uuid
            AND responsibility.starts_at <= clock_timestamp()
            AND (responsibility.ends_at IS NULL OR responsibility.ends_at > clock_timestamp())
        )
      ) AS assigned_to_actor,
      CASE WHEN task.task_type = 'guest.complaint'
        THEN 'manager_resolution' ELSE 'quick_complete' END AS interaction_mode,
      task.due_at::text, task.escalate_at::text, task.created_at::text
    FROM mbox.service_tasks task
    LEFT JOIN mbox.employees assignee ON task.task_type='guest.complaint'
      AND (assignee.tenant_id,assignee.store_id,assignee.id)=(task.tenant_id,task.store_id,task.assigned_employee_id)
    JOIN mbox.table_sessions session
      ON session.tenant_id=task.tenant_id AND session.store_id=task.store_id
      AND session.id=task.table_session_id
    JOIN mbox.tables venue_table
      ON venue_table.tenant_id = session.tenant_id
      AND venue_table.store_id = session.store_id
      AND venue_table.id = session.table_id
    WHERE task.tenant_id = $1::uuid
      AND task.store_id = $2::uuid
      AND ($9::boolean OR task.status IN ('pending', 'acknowledged', 'in_progress'))
      AND ($7::uuid IS NULL OR task.id=$7::uuid)
      AND ($8::uuid IS NULL OR (task.table_session_id=$8::uuid AND session.status IN ('open','closing')))
      AND (task.task_type <> 'guest.complaint' OR $6::boolean)
      AND (
        $5::boolean
        OR task.assigned_employee_id = $3::uuid
        OR task.backup_employee_id = $3::uuid
        OR (task.assigned_employee_id IS NULL AND task.requested_role_code = ANY($4::text[]))
        OR (task.task_type='goods.redelivery'
          AND mbox.employee_has_effective_permission(task.tenant_id,task.store_id,$3::uuid,'kds.deliver'))
        OR (NOT $9::boolean AND EXISTS (
          SELECT 1 FROM mbox.table_assignments assignment
          WHERE assignment.tenant_id = task.tenant_id
            AND assignment.store_id = task.store_id
            AND assignment.table_id = session.table_id
            AND assignment.employee_id = $3::uuid
            AND assignment.starts_at <= clock_timestamp()
            AND (assignment.ends_at IS NULL OR assignment.ends_at > clock_timestamp())
        ))
      )
    ORDER BY
      CASE task.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
      task.due_at NULLS LAST,
      task.created_at,
      task.id
  `, [
    transaction.scope.tenantId,
    transaction.scope.storeId,
    employeeId,
    [...roleCodes],
    includeAllTables,
    canManageService,
    target?.taskId ?? null,
    target?.tableSessionId ?? null,
    target?.includeClosed ?? false,
  ])
  return result.rows.map((row) => ({
    id: row.id,
    publicId: row.public_id,
    tableId: row.table_id,
    tableCode: row.table_code,
    tableSessionId: row.table_session_id,
    sessionClosed: row.session_closed,
    assignedEmployeeName: row.assigned_employee_name,
    taskType: row.task_type,
    title: row.title,
    detail: row.detail,
    priority: row.priority,
    status: row.status,
    source: row.source,
    requestedRoleCode: row.requested_role_code,
    assignedEmployeeId: row.assigned_employee_id,
    backupEmployeeId: row.backup_employee_id,
    assignedToActor: row.assigned_to_actor,
    ...(row.collection_order ? {collectionOrder:row.collection_order} : {}),
    originalOrderItemId:row.original_order_item_id??null,
    interactionMode: row.interaction_mode,
    dueAt: row.due_at,
    escalateAt: row.escalate_at,
    createdAt: row.created_at,
  }))
}

function mapTable(row: TableRow): OperationsTableView {
  return {
    id: row.id,
    code: row.code,
    displayName: row.display_name,
    areaId: row.area_id,
    areaName: row.area_name,
    ticketTableHeld: row.ticket_table_held,
    legacyTicketOpenBlocked: row.legacy_ticket_open_blocked,
    capacity: row.capacity,
    status: row.status,
    assignedToActor: row.assigned_to_actor,
    activeSession: row.session_id === null ? null : {
      locationVersion: Number(row.location_version ?? 0),
      id: row.session_id,
      publicId: row.session_public_id!,
      businessDate: row.business_date!,
      guestCount: row.guest_count!,
      capacityAtOpen: row.capacity_at_open!,
      guestProfileSnapshot: row.guest_profile_snapshot ?? {},
      guestCartWritesFrozen: row.guest_cart_writes_frozen ?? false,
      latestMood: row.mood_code === null || row.mood_occurred_at === null
        ? null
        : { code: row.mood_code, occurredAt: row.mood_occurred_at },
      financialState: row.financial_state ?? 'no_order',
      orderCount: row.order_count ?? 0,
      unpaidOrderCount: row.unpaid_order_count ?? 0,
      pendingPaymentCount: row.pending_payment_count ?? 0,
      refundAttentionCount: row.refund_attention_count ?? 0,
      refundActionCount: row.refund_action_count ?? 0,
      refundProcessingCount: row.refund_processing_count ?? 0,
      refundedAmountMinor: safeMinor(row.refunded_amount_minor),
      ...(row.due_minor != null ? {grossCollectedAmountMinor:safeMinor(row.gross_collected_minor), outstandingAmountMinor:safeMinor(row.due_minor), prepaidReceivedMinor:safeMinor(row.prepaid_received),prepaidAvailableMinor:safeMinor(row.prepaid_available),cashAmountMinor:safeMinor(row.cash_minor), cashPaymentCount:row.cash_count ?? 0} : {}),
      netCollectedAmountMinor: safeMinor(row.gross_collected_minor) - safeMinor(row.refunded_amount_minor),
      diningTicket:row.dining_ticket===true,
      diningOriginalMinor:safeMinor(row.original_minor??0),
      diningRestoredPoints:safeMinor(row.points_restored??0),
      diningPoints:safeMinor(row.points_used??0),
      orderAmountMinor: safeMinor(row.order_amount_minor),
      status: row.session_status!,
      openedAt: row.opened_at!,
    },
  }
}

function safeMinor(value: string | number | null): number {
  const amount=Number(value??0)
  return Number.isSafeInteger(amount)&&amount>=0?amount:0
}

/** Push uses the same current task visibility as the workbench, with an exact original table session. */
export async function readNativePushTaskTarget(transaction: ScopedTransaction, employeeId: string, taskId: string, tableSessionId: string) {
  const actor = await readStaffAccess(transaction, employeeId)
  if (!actor || !['service.view','service.execute','service.manage','complaint.handle'].some(p => actor.capabilities.includes(p))) return null
  const tasks = await readTasks(transaction, employeeId, actor.roleCodes, actor.capabilities.includes('table.view_all'), actor.capabilities.includes('service.manage'), { taskId, tableSessionId })
  return tasks[0] ?? null
}
