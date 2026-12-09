import {hasRecoverableProductionBatch} from './kitchen-production-query.js'
import { StaffAccessRepository, type EffectiveStaffAccess } from './staff-access-repository.js'
import {
  ScopedPostgresTransactionRunner,
  type ScopedTransaction,
  type StoreScope,
} from './transaction-runner.js'
import { KDS_EXCEPTION_MANAGE_CAPABILITY, hasActiveKdsSession } from './kds-authorization-policy.js'

export const FULFILLMENT_VIEW_ALL_PERMISSION = 'fulfillment.view_all'
export const KDS_PREPARE_PERMISSION = 'kds.prepare'
export const KDS_DELIVER_PERMISSION = 'kds.deliver'
export const KDS_EXCEPTION_MANAGE_PERMISSION = KDS_EXCEPTION_MANAGE_CAPABILITY
export const KDS_STATION_SCOPE = 'kds.station_codes'

export type FulfillmentStation = 'bar' | 'kitchen' | 'cashier'
export type FulfillmentKdsStatus = 'pending' | 'accepted' | 'preparing' | 'ready' | 'failed'

export interface FulfillmentWorkItem {
  productionScreen?: 'bar' | 'kitchen'
  quantities?: {total:number;unmade:number;started:number;ready:number;delivered:number;held:number;stopped:number}
  taskId: string
  businessDate: string
  carryover: boolean
  stationCode: FulfillmentStation
  kdsStatus: FulfillmentKdsStatus
  failureReason?:string|null
  priority: number
  overdue: boolean
  deliveryNoticeVersion?:number
  readyForDelivery: boolean
  deliveryUnbatchedQuantity?:number
  canPrepare: boolean
  canDeliver: boolean
  canRemake: boolean
  canManagerCancel?: boolean
  dueAt: string | null
  nextActionAt: string
  createdAt: string
  order: {
    id: string
    publicId: string
    channel: 'guest_qr' | 'staff_assisted' | 'cashier' | 'reservation' | 'integration'
    status: 'submitted' | 'confirmed' | 'fulfilling' | 'completed'
    note: string | null
  }
  item: {
    id: string
    productId: string
    productName: string
    quantity: number
    unitPriceMinor?: number
    totalAmountMinor?: number
    includedInBundle?: boolean
    status: 'submitted' | 'accepted' | 'preparing' | 'ready' | 'delivered'
    note: string | null
  }
  table: {
    id: string
    code: string
    assignmentType: 'primary' | 'backup' | null
  }
  attentionMessages: string[]
}

export interface FulfillmentStaffView {
  actor: {
    employeeId: string
    employeeCode: string
    displayName: string
    roleCodes: string[]
    permissions: string[]
    allowedStations: FulfillmentStation[]
    canViewAll: boolean
    kitchenBatchBoardEnabled?:boolean
    threeScreenWorkflowEnabled?:boolean
    pickupDeviceConfigured?:boolean
    sharedPickupActive?:boolean
    threeScreenRecoveryAvailable?:boolean
    supportsNativePhysicalRecovery?: boolean
    actionSessionValid?: boolean
  }
  generatedAt: string
  workItems: FulfillmentWorkItem[]
}

interface FulfillmentRow extends Record<string, unknown> {
  production_screen?: 'bar' | 'kitchen' | null
  remake_batch_id?:string|null
  quantity_facts?: FulfillmentWorkItem['quantities'] | null
  failure_reason?:string|null
  task_id: string
  business_date: string
  carryover: boolean
  station_code: FulfillmentStation
  kds_status: FulfillmentKdsStatus
  priority: number
  overdue: boolean
  delivery_notice_version?:number
  ready_for_delivery: boolean
  can_prepare: boolean
  can_deliver: boolean
  can_remake: boolean
  can_manager_cancel?: boolean
  due_at: string | null
  next_action_at: string
  task_created_at: string
  order_id: string
  order_public_id: string
  order_channel: FulfillmentWorkItem['order']['channel']
  order_status: FulfillmentWorkItem['order']['status']
  order_note: string | null
  order_item_id: string
  product_id: string
  product_name: string
  quantity: number
  delivery_unbatched_quantity?:number
  unit_price_minor: string
  total_amount_minor: string
  parent_order_item_id: string | null
  item_status: FulfillmentWorkItem['item']['status']
  item_note: string | null
  table_id: string
  table_code: string
  assignment_type: FulfillmentWorkItem['table']['assignmentType']
  generated_at: string
}

export class FulfillmentQueryService {
  constructor(private readonly transactions: ScopedPostgresTransactionRunner,private readonly kitchenBatchBoardEnabled=false,private readonly threeScreenWorkflowEnabled=false) {}

  getStaffWorkQueue(
    scope: Readonly<StoreScope>,
    employeeId: string,
    businessDate: string,
    actionSession?: { staffSessionId: string; deviceAccessLeaseId: string },
    requestAccess?: EffectiveStaffAccess,
  ): Promise<FulfillmentStaffView> {
    if (employeeId.trim().length === 0) throw new TypeError('employeeId must not be blank')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) throw new TypeError('businessDate must be YYYY-MM-DD')

    return this.transactions.run(scope, async (transaction) => {
      await transaction.query('SET LOCAL jit = off')
      const access = requestAccess?.employeeId === employeeId ? requestAccess : await new StaffAccessRepository(transaction).resolve(employeeId)
      const actionSessionValid = actionSession === undefined || await hasActiveKdsSession({transaction,employeeId,...actionSession})
      const canViewAll = access.permissions.includes(FULFILLMENT_VIEW_ALL_PERMISSION)
      const canPrepare = access.permissions.includes(KDS_PREPARE_PERMISSION)
      const canDeliver = access.permissions.includes(KDS_DELIVER_PERMISSION)
      const canManageExceptions = access.permissions.includes(KDS_EXCEPTION_MANAGE_PERMISSION)
      const canManageAllTables = canViewAll || access.permissions.includes('table.view_all')
      const scopedStations = resolveFulfillmentAllowedStations(access.dataScopes)
      const allowedStations = canPrepare ? scopedStations : []
      const kitchenRecovery=canPrepare&&allowedStations.includes('kitchen')&&!this.kitchenBatchBoardEnabled
        && await hasRecoverableProductionBatch(transaction,'kitchen')
      const barRecovery=canPrepare&&allowedStations.includes('bar')&&!this.threeScreenWorkflowEnabled
        && await hasRecoverableProductionBatch(transaction,'bar')
      const pickupDeviceConfigured=(await transaction.query<{found:boolean}>(
        `SELECT EXISTS(SELECT 1 FROM mbox.pickup_devices WHERE tenant_id=$1 AND store_id=$2 AND enabled) AS found`,
        [scope.tenantId,scope.storeId])).rows[0]?.found===true
      const sharedPickupActive=this.threeScreenWorkflowEnabled||pickupDeviceConfigured
      const rows = await readFulfillmentRows(transaction, {
        employeeId,
        businessDate,
        canViewAll: canViewAll && (!canPrepare || scopedStations.length === 0),
        canPrepare,
        canDeliver,
        canManageExceptions,
        canManageAllTables,
        exceptionAllowedStations: scopedStations,
        allowedStations,
      })

      return {
        actor: {...mapActor(access, allowedStations, canViewAll), supportsNativePhysicalRecovery:true, threeScreenWorkflowEnabled:this.threeScreenWorkflowEnabled, pickupDeviceConfigured, sharedPickupActive, threeScreenRecoveryAvailable:barRecovery||sharedPickupActive, kitchenBatchBoardEnabled:canPrepare&&allowedStations.includes('kitchen')&&(this.kitchenBatchBoardEnabled||kitchenRecovery), ...(actionSession ? {actionSessionValid} : {})},
        generatedAt: rows[0]?.generated_at ?? new Date().toISOString(),
        workItems: rows.map(row => { const item = mapWorkItem(row); return actionSessionValid ? item : { ...item, canPrepare:false, canDeliver:false, canRemake:false, canManagerCancel:false, attentionMessages:[...item.attentionMessages,'当前设备会话已失效，请恢复登录后继续原任务'] } }),
      }
    }, { isolation: 'repeatable-read', readOnly: true })
  }
}

async function readFulfillmentRows(
  transaction: ScopedTransaction,
  access: Readonly<{
    employeeId: string
    businessDate: string
    canViewAll: boolean
    canPrepare: boolean
    canDeliver: boolean
    canManageExceptions: boolean
    canManageAllTables: boolean
    exceptionAllowedStations: readonly FulfillmentStation[]
    allowedStations: readonly FulfillmentStation[]
  }>,
): Promise<FulfillmentRow[]> {
  const result = await transaction.query<FulfillmentRow>(`
    SELECT
      task.id AS task_id,
      CASE WHEN task.station_code IN ('bar','kitchen') AND task.remake_of_task_id IS NULL
        AND EXISTS(SELECT 1 FROM mbox.kitchen_production_units part
          JOIN mbox.order_item_quantity_units unit ON (unit.tenant_id,unit.store_id,unit.id)=(part.tenant_id,part.store_id,part.unit_id)
          WHERE part.tenant_id=task.tenant_id AND part.store_id=task.store_id AND part.kds_task_id=task.id
            AND unit.production_state='started' AND unit.held_by_case_id IS NULL AND NOT unit.operationally_stopped)
        THEN task.station_code END AS production_screen,
      (SELECT count(*)::integer FROM mbox.delivery_batch_items notice
        WHERE notice.tenant_id=task.tenant_id AND notice.store_id=task.store_id AND notice.kds_task_id=task.id) AS delivery_notice_version,
      remake.id AS remake_batch_id,
      (SELECT COALESCE(e.metadata->>'reasonNote',e.metadata->>'reason',e.metadata->>'reasonCode')
       FROM mbox.kds_task_events e WHERE e.tenant_id=task.tenant_id AND e.store_id=task.store_id AND e.kds_task_id=task.id AND e.to_status='failed'
       ORDER BY e.occurred_at DESC,e.id DESC LIMIT 1) AS failure_reason,
      customer_order.business_date::text AS business_date,
      (customer_order.business_date < $8::date) AS carryover,
      task.station_code,
      task.status AS kds_status,
      task.priority,
      (task.due_at IS NOT NULL AND task.due_at < transaction_timestamp()) AS overdue,
      (CASE WHEN portions.total>0 THEN portions.ready>0 ELSE task.status='ready' END) AS ready_for_delivery,
      CASE WHEN portions.total>0 THEN jsonb_build_object('total',portions.total,'unmade',portions.unmade,'started',portions.started,'ready',portions.ready,'delivered',portions.delivered,'held',portions.held,'stopped',portions.stopped) END AS quantity_facts,
      (
        $6::boolean
        AND task.station_code = ANY($5::text[])
        AND task.status IN ('pending', 'accepted', 'preparing')
        AND (portions.total=0 OR portions.unmade+portions.started>0)
      ) AS can_prepare,
      (
        $7::boolean
        AND (CASE WHEN portions.total>0 THEN portions.ready>0 ELSE task.status='ready' END)
      ) AS can_deliver,
      (
        $9::boolean
        AND task.status = 'failed' AND portions.total=0
        AND task.station_code = ANY($11::text[])
        AND ($10::boolean OR assignment.assignment_type IS NOT NULL)
      ) AS can_remake,
      ($9::boolean AND task.status IN ('pending','accepted','preparing','failed') AND portions.total=0
        AND (cardinality($11::text[]) = 0 OR task.station_code = ANY($11::text[]))
        AND ($10::boolean OR assignment.assignment_type IS NOT NULL)) AS can_manager_cancel,
      task.due_at::text,
      task.next_action_at::text,
      task.created_at::text AS task_created_at,
      customer_order.id AS order_id,
      customer_order.public_id AS order_public_id,
      customer_order.channel AS order_channel,
      customer_order.status AS order_status,
      customer_order.note AS order_note,
      item.id AS order_item_id,
      item.product_id,
      product.name AS product_name,
      CASE WHEN remake.id IS NOT NULL THEN task.quantity ELSE item.quantity END AS quantity,
      CASE WHEN EXISTS(SELECT 1 FROM mbox.print_source_jobs legacy WHERE legacy.tenant_id=task.tenant_id AND legacy.store_id=task.store_id AND legacy.aggregate_id=task.id AND legacy.ticket_kind='delivery') THEN 0
        WHEN portions.total>0 THEN CASE WHEN COALESCE((SELECT sum(part.quantity) FROM mbox.delivery_batch_items part WHERE part.tenant_id=task.tenant_id AND part.store_id=task.store_id AND part.kds_task_id=task.id),0)<>(CASE WHEN remake.id IS NOT NULL THEN (SELECT count(*) FROM mbox.delivery_batch_remake_units assigned WHERE assigned.tenant_id=task.tenant_id AND assigned.store_id=task.store_id AND assigned.kds_task_id=task.id) ELSE (SELECT count(*) FROM mbox.delivery_batch_quantity_units assigned WHERE assigned.tenant_id=task.tenant_id AND assigned.store_id=task.store_id AND assigned.kds_task_id=task.id) END) THEN 0 ELSE portions.unbatched END
        ELSE GREATEST(0,task.quantity-COALESCE((SELECT sum(part.quantity) FROM mbox.delivery_batch_items part WHERE part.tenant_id=task.tenant_id AND part.store_id=task.store_id AND part.kds_task_id=task.id),0)) END::integer AS delivery_unbatched_quantity,
      item.unit_price_minor::text,
      item.total_amount_minor::text,
      item.parent_order_item_id,
      item.status AS item_status,
      item.note AS item_note,
      venue_table.id AS table_id,
      venue_table.code AS table_code,
      assignment.assignment_type,
      transaction_timestamp()::text AS generated_at
    FROM mbox.kds_tasks AS task
    JOIN mbox.order_items AS item
      ON item.tenant_id = task.tenant_id
      AND item.store_id = task.store_id
      AND item.id = task.order_item_id
    JOIN mbox.orders AS customer_order
      ON customer_order.tenant_id = item.tenant_id
      AND customer_order.store_id = item.store_id
      AND customer_order.id = item.order_id
    JOIN mbox.table_sessions AS session
      ON session.tenant_id = customer_order.tenant_id
      AND session.store_id = customer_order.store_id
      AND session.id = customer_order.table_session_id
    JOIN mbox.tables AS venue_table
      ON venue_table.tenant_id = session.tenant_id
      AND venue_table.store_id = session.store_id
      AND venue_table.id = session.table_id
    JOIN mbox.products AS product
      ON product.tenant_id = item.tenant_id
      AND product.store_id = item.store_id
      AND product.id = item.product_id
    LEFT JOIN mbox.quantity_remake_batches remake ON remake.tenant_id=task.tenant_id AND remake.store_id=task.store_id AND remake.kds_task_id=task.id
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS total,
        count(*) FILTER(WHERE unit.held_by_case_id IS NULL AND NOT unit.operationally_stopped AND unit.production_state='unmade')::int AS unmade,
        count(*) FILTER(WHERE unit.held_by_case_id IS NULL AND NOT unit.operationally_stopped AND unit.production_state='started')::int AS started,
        count(*) FILTER(WHERE unit.held_by_case_id IS NULL AND NOT unit.operationally_stopped AND unit.production_state='ready')::int AS ready,
        count(*) FILTER(WHERE NOT unit.operationally_stopped AND unit.production_state='delivered')::int AS delivered,
        count(*) FILTER(WHERE unit.held_by_case_id IS NOT NULL AND NOT unit.operationally_stopped)::int AS held,
        count(*) FILTER(WHERE unit.operationally_stopped)::int AS stopped,
        count(*) FILTER(WHERE unit.held_by_case_id IS NULL AND NOT unit.operationally_stopped AND unit.production_state='ready'
          AND NOT unit.batched)::int AS unbatched
      FROM (
        SELECT original.production_state,original.held_by_case_id,
          original.operationally_stopped OR EXISTS(SELECT 1 FROM mbox.quantity_remake_units replacement WHERE replacement.tenant_id=original.tenant_id AND replacement.store_id=original.store_id AND replacement.unit_id=original.id) AS operationally_stopped,
          EXISTS(SELECT 1 FROM mbox.delivery_batch_quantity_units selected WHERE selected.tenant_id=original.tenant_id AND selected.store_id=original.store_id AND selected.unit_id=original.id) AS batched
        FROM mbox.order_item_quantity_units original WHERE original.tenant_id=item.tenant_id AND original.store_id=item.store_id AND original.order_item_id=item.id AND remake.id IS NULL
        UNION ALL
        SELECT part.production_state,original.held_by_case_id,part.cancelled_at IS NOT NULL OR original.operationally_stopped AS operationally_stopped,
          EXISTS(SELECT 1 FROM mbox.delivery_batch_remake_units selected WHERE selected.tenant_id=part.tenant_id AND selected.store_id=part.store_id AND selected.remake_unit_id=part.id) AS batched
        FROM mbox.quantity_remake_units part JOIN mbox.order_item_quantity_units original ON original.tenant_id=part.tenant_id AND original.store_id=part.store_id AND original.id=part.unit_id
        WHERE part.tenant_id=item.tenant_id AND part.store_id=item.store_id AND part.batch_id=remake.id
      ) unit
    ) portions ON true
    LEFT JOIN LATERAL (
      SELECT table_assignment.assignment_type
      FROM mbox.table_assignments AS table_assignment
      WHERE table_assignment.tenant_id = venue_table.tenant_id
        AND table_assignment.store_id = venue_table.store_id
        AND table_assignment.table_id = venue_table.id
        AND table_assignment.employee_id = $3::uuid
        AND table_assignment.assignment_type IN ('primary', 'backup')
        AND table_assignment.starts_at <= transaction_timestamp()
        AND (
          table_assignment.ends_at IS NULL
          OR table_assignment.ends_at > transaction_timestamp()
        )
      ORDER BY CASE table_assignment.assignment_type WHEN 'primary' THEN 0 ELSE 1 END,
        table_assignment.starts_at DESC,
        table_assignment.id
      LIMIT 1
    ) AS assignment ON true
    WHERE task.tenant_id = $1::uuid
      AND task.store_id = $2::uuid
      AND task.status IN ('pending', 'accepted', 'preparing', 'ready', 'failed')
      AND (
        task.status <> 'failed'
        OR EXISTS (
          SELECT 1
          FROM mbox.kds_exceptions AS exception
          WHERE exception.tenant_id = task.tenant_id
            AND exception.store_id = task.store_id
            AND exception.kds_task_id = task.id
            AND exception.status IN ('open', 'remediating')
        )
      )
      AND (item.status IN ('submitted', 'accepted', 'preparing', 'ready') OR remake.id IS NOT NULL AND item.status='delivered')
      AND mbox.order_production_allowed(customer_order.tenant_id,customer_order.store_id,customer_order.id)
      AND (customer_order.status IN ('submitted', 'confirmed', 'fulfilling') OR remake.id IS NOT NULL AND customer_order.status='completed')
      AND (remake.id IS NULL OR session.status IN ('open','closing') AND portions.unmade+portions.started+portions.ready+portions.held>0)
      AND (
        $4::boolean
        OR task.station_code = ANY($5::text[])
        OR (
          $7::boolean
          AND (CASE WHEN portions.total>0 THEN portions.ready>0 ELSE task.status='ready' END)
        )
        OR (
          $9::boolean
          AND task.status IN ('pending','accepted','preparing','failed')
          AND (cardinality($11::text[]) = 0 OR task.station_code = ANY($11::text[]))
          AND ($10::boolean OR assignment.assignment_type IS NOT NULL)
        )
      )
    ORDER BY
      (task.due_at IS NOT NULL AND task.due_at < transaction_timestamp()) DESC,
      (task.status = 'ready') DESC,
      (assignment.assignment_type IN ('primary', 'backup')) DESC,
      task.priority DESC,
      COALESCE(task.due_at, task.next_action_at, task.created_at),
      task.created_at,
      task.id
  `, [
    transaction.scope.tenantId,
    transaction.scope.storeId,
    access.employeeId,
    access.canViewAll,
    [...access.allowedStations],
    access.canPrepare,
    access.canDeliver,
    access.businessDate,
    access.canManageExceptions,
    access.canManageAllTables,
    [...access.exceptionAllowedStations],
  ])
  return result.rows
}

export function resolveFulfillmentAllowedStations(
  scopes: readonly { key: string; effect: 'include' | 'exclude'; value: unknown }[],
): Array<Exclude<FulfillmentStation, 'cashier'>> {
  type PreparatoryStation = Exclude<FulfillmentStation, 'cashier'>
  const relevant = scopes.filter((scope) => scope.key === KDS_STATION_SCOPE)
  const included = new Set<PreparatoryStation>()
  const excluded = new Set<PreparatoryStation>()

  for (const scope of relevant) {
    const target = scope.effect === 'include' ? included : excluded
    for (const station of readStations(scope.value)) target.add(station)
  }

  return [...included].filter((station) => !excluded.has(station)).toSorted()
}

function readStations(value: unknown): Array<Exclude<FulfillmentStation, 'cashier'>> {
  const candidates = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? [value]
      : value !== null && typeof value === 'object' && !Array.isArray(value) && 'stationCodes' in value
        ? value.stationCodes
        : []
  if (!Array.isArray(candidates)) return []
  return candidates.filter((candidate): candidate is Exclude<FulfillmentStation, 'cashier'> => (
    candidate === 'bar' || candidate === 'kitchen'
  ))
}

function mapActor(
  access: EffectiveStaffAccess,
  allowedStations: readonly FulfillmentStation[],
  canViewAll: boolean,
): FulfillmentStaffView['actor'] {
  return {
    employeeId: access.employeeId,
    employeeCode: access.employeeCode,
    displayName: access.displayName,
    roleCodes: [...access.roleCodes],
    permissions: [...access.permissions],
    allowedStations: [...allowedStations],
    canViewAll,
  }
}

function mapWorkItem(row: FulfillmentRow): FulfillmentWorkItem {
  const attentionMessages = [row.order_note, row.item_note]
    .filter((note): note is string => note !== null && note.trim().length > 0)
  if(row.production_screen)attentionMessages.unshift(`本单已在${row.production_screen==='kitchen'?'后厨':'酒水'}制作屏开做；如仍显示旧版“制作完成”，请用浏览器刷新整个页面，再进入“制作中”继续，不要重新开做。`)
  if(row.remake_batch_id)attentionMessages.unshift(`重做 ${row.quantity} 份，原单金额不变，按本批实际数量制作和取送`)
  return {
    ...(row.quantity_facts?{quantities:row.quantity_facts}:{}),
    ...(row.production_screen?{productionScreen:row.production_screen}:{}),
    taskId: row.task_id,
    businessDate: row.business_date,
    carryover: row.carryover,
    stationCode: row.station_code,
    kdsStatus: row.kds_status,
    failureReason:row.failure_reason??null,
    priority: row.priority,
    overdue: row.overdue,
    readyForDelivery: row.ready_for_delivery,
    deliveryNoticeVersion:row.delivery_notice_version,
    deliveryUnbatchedQuantity:row.delivery_unbatched_quantity,
    canPrepare: row.can_prepare,
    canDeliver: row.can_deliver,
    canRemake: row.can_remake,
    canManagerCancel: row.can_manager_cancel === true,
    dueAt: row.due_at,
    nextActionAt: row.next_action_at,
    createdAt: row.task_created_at,
    order: {
      id: row.order_id,
      publicId: row.order_public_id,
      channel: row.order_channel,
      status: row.order_status,
      note: row.order_note,
    },
    item: {
      id: row.order_item_id,
      productId: row.product_id,
      productName: row.remake_batch_id?`重做：${row.product_name}`:row.product_name,
      quantity: row.quantity,
      ...(!row.remake_batch_id&&row.unit_price_minor !== undefined ? {
        unitPriceMinor: checkedAmount(row.unit_price_minor),
        totalAmountMinor: checkedAmount(row.total_amount_minor),
        includedInBundle: row.parent_order_item_id !== null,
      } : {}),
      status: row.item_status,
      note: row.item_note,
    },
    table: {
      id: row.table_id,
      code: row.table_code,
      assignmentType: row.assignment_type,
    },
    attentionMessages,
  }
}

function checkedAmount(value: string): number {
  const amount = Number(value)
  if (!Number.isSafeInteger(amount) || amount < 0) throw new TypeError('Invalid fulfillment sale amount')
  return amount
}
