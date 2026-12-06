import {tableSearchMatcher} from '../../shared/table-search.js'
import type {
  StaffActionPermission,
  StaffActionTable,
  StaffActionTableSession,
  StaffFulfillmentItem,
  StaffServiceTask,
} from './types.js'

const SERVICE_PRIORITY: Record<StaffServiceTask['priority'], number> = {
  urgent: 4,
  high: 3,
  normal: 2,
  low: 1,
}

export type StaffUnifiedAction =
  | { kind: 'service'; key: string; task: StaffServiceTask }
  | { kind: 'fulfillment'; key: string; item: StaffFulfillmentItem }

/**
 * These are deliberately broad, non-identifying staff observations.  The
 * persisted value is mapped to the smaller occasion vocabulary accepted by
 * the existing recommendation service.
 */
export const OPEN_TABLE_RECOMMENDATION_SCENES = [
  { value: 'unsure', label: '不确定（按常规服务）' },
  { value: 'brothers', label: '兄弟' },
  { value: 'business', label: '商务' },
  { value: 'date', label: '情侣' },
  { value: 'friends', label: '闺蜜' },
  { value: 'solo', label: '单人' },
] as const

export type OpenTableRecommendationScene = (typeof OPEN_TABLE_RECOMMENDATION_SCENES)[number]['value']
export type RecommendationOccasion = 'friends' | 'business' | 'date' | 'other'

const RECOMMENDATION_OCCASION_BY_OPEN_TABLE_SCENE: Readonly<Record<
  OpenTableRecommendationScene,
  RecommendationOccasion
>> = {
  brothers: 'friends',
  business: 'business',
  date: 'date',
  friends: 'friends',
  solo: 'other',
  unsure: 'other',
}

export function recommendationSceneSnapshot(
  scene: OpenTableRecommendationScene,
): Readonly<{ recommendationScene: RecommendationOccasion }> {
  return { recommendationScene: RECOMMENDATION_OCCASION_BY_OPEN_TABLE_SCENE[scene] }
}

export function hasPermission(permissions: readonly string[], permission: StaffActionPermission): boolean {
  return permissions.includes(permission)
}

export function requiresCapacityReason(table: Pick<StaffActionTable, 'capacity'>, guestCount: number | null): boolean {
  return guestCount !== null && Number.isSafeInteger(guestCount) && guestCount > table.capacity
}

export function validateOpenTableInput(
  table: Pick<StaffActionTable, 'capacity'>,
  guestCountText: string,
  capacityReason: string,
): { guestCount: number; capacityOverrideReason?: string } | { error: string } {
  const guestCount = Number(guestCountText)
  if (!/^\d+$/.test(guestCountText.trim()) || !Number.isSafeInteger(guestCount) || guestCount < 1 || guestCount > 200) {
    return { error: '请先选择或输入实际到店人数' }
  }
  if (guestCount > table.capacity && capacityReason.trim().length === 0) {
    return { error: `人数超过桌台容量${table.capacity}人，请填写加座说明` }
  }
  return {
    guestCount,
    ...(guestCount > table.capacity ? { capacityOverrideReason: capacityReason.trim() } : {}),
  }
}

export function actionableServiceTasks(
  tasks: readonly StaffServiceTask[],
  actorId: string,
): StaffServiceTask[] {
  return tasks
    .filter((task) => task.status === 'pending' || task.status === 'acknowledged' || task.status === 'in_progress')
    .toSorted((left, right) => {
      const priority = SERVICE_PRIORITY[right.priority] - SERVICE_PRIORITY[left.priority]
      if (priority !== 0) return priority
      const leftMine = left.assignedToActor || left.assignedEmployeeId === actorId || left.backupEmployeeId === actorId ? 1 : 0
      const rightMine = right.assignedToActor || right.assignedEmployeeId === actorId || right.backupEmployeeId === actorId ? 1 : 0
      if (leftMine !== rightMine) return rightMine - leftMine
      return eventTime(left.dueAt ?? left.createdAt) - eventTime(right.dueAt ?? right.createdAt)
    })
}

export function actionableFulfillmentItems(items: readonly StaffFulfillmentItem[]): StaffFulfillmentItem[] {
  return visibleFulfillmentItems(items).filter((item) => item.canPrepare || item.canDeliver || item.canRemake)
}

export function visibleFulfillmentItems(items: readonly StaffFulfillmentItem[]): StaffFulfillmentItem[] {
  return items.toSorted((left, right) => {
    if (left.overdue !== right.overdue) return left.overdue ? -1 : 1
    const leftActionable = left.canPrepare || left.canDeliver || left.canRemake ? 1 : 0
    const rightActionable = right.canPrepare || right.canDeliver || right.canRemake ? 1 : 0
    if (leftActionable !== rightActionable) return rightActionable - leftActionable
    const leftReady = left.canDeliver && left.readyForDelivery ? 1 : 0
    const rightReady = right.canDeliver && right.readyForDelivery ? 1 : 0
    if (leftReady !== rightReady) return rightReady - leftReady
    if (left.priority !== right.priority) return right.priority - left.priority
    return eventTime(left.dueAt ?? left.nextActionAt ?? left.createdAt)
      - eventTime(right.dueAt ?? right.nextActionAt ?? right.createdAt)
  })
}

export function unifiedActionQueue(
  serviceTasks: readonly StaffServiceTask[],
  fulfillmentItems: readonly StaffFulfillmentItem[],
  actorId: string,
): StaffUnifiedAction[] {
  const actions: StaffUnifiedAction[] = [
    ...actionableServiceTasks(serviceTasks, actorId).map((task) => ({
      kind: 'service' as const, key: `service:${task.id}`, task,
    })),
    ...actionableFulfillmentItems(fulfillmentItems).map((item) => ({
      kind: 'fulfillment' as const, key: `fulfillment:${item.taskId}`, item,
    })),
  ]
  return actions.toSorted((left, right) => {
    const rank = unifiedActionRank(left) - unifiedActionRank(right)
    if (rank !== 0) return rank
    return unifiedActionTime(left) - unifiedActionTime(right)
  })
}

function unifiedActionRank(action: StaffUnifiedAction): number {
  if (action.kind === 'service') {
    if (action.task.interactionMode === 'manager_resolution'
      || action.task.taskType.includes('safety')) return 0
    if (action.task.priority === 'urgent') return 1
    if (action.task.assignedToActor) return 4
    return action.task.priority === 'high' ? 5 : 6
  }
  if (action.item.canRemake && action.item.kdsStatus === 'failed') return 1
  if (action.item.overdue) return 2
  if (action.item.readyForDelivery && action.item.canDeliver) {
    return action.item.table.assignmentType === null ? 5 : 3
  }
  return 8
}

function unifiedActionTime(action: StaffUnifiedAction): number {
  return action.kind === 'service'
    ? eventTime(action.task.dueAt ?? action.task.createdAt)
    : eventTime(action.item.dueAt ?? action.item.nextActionAt ?? action.item.createdAt)
}

export function fulfillmentAction(item: StaffFulfillmentItem, queue?:'production'|'delivery'): 'complete' | 'deliver' | 'remake' | null {
  if (item.canRemake && item.kdsStatus === 'failed') return 'remake'
  if(queue==='production'&&item.canPrepare)return 'complete'
  if (item.canDeliver && item.readyForDelivery && (item.kdsStatus === 'ready'||item.quantities)) return 'deliver'
  if(queue==='delivery')return null
  if (item.canPrepare && item.kdsStatus !== 'ready') return 'complete'
  return null
}

const TABLE_MOOD_PRESENTATION: Readonly<Record<string, { symbol: string; label: string }>> = Object.freeze({
  happy: { symbol: '☺', label: '开心' },
  excited: { symbol: '✦', label: '兴奋' },
  listening: { symbol: '♫', label: '听歌' },
  social: { symbol: '✧', label: '想互动' },
  celebrating: { symbol: '★', label: '庆祝' },
  quiet: { symbol: '☾', label: '安静' },
  tired: { symbol: '·', label: '有点累' },
  uncomfortable: { symbol: '!', label: '不太舒服' },
})

export function tableMoodPresentation(code: string): { symbol: string; label: string } {
  return TABLE_MOOD_PRESENTATION[code] ?? { symbol: '·', label: '客人状态' }
}

export function tableGroups(tables: readonly StaffActionTable[]): Array<{ area: string; tables: StaffActionTable[] }> {
  const groups = new Map<string, StaffActionTable[]>()
  for (const table of tables) {
    const current = groups.get(table.areaName) ?? []
    current.push(table)
    groups.set(table.areaName, current)
  }
  return [...groups.entries()].map(([area, values]) => ({
    area,
    tables: values.toSorted((left, right) => left.code.localeCompare(right.code, 'zh-CN', { numeric: true })),
  }))
}

export type StaffTableScope = 'attention' | 'unpaid' | 'mine' | 'all'

export interface StaffTableFinancialSummary {
  paymentDue: number
  refunds: number
  refundActions: number
  refundsProcessing: number
  exceptions: number
}

export function hasTableOutstandingPayment(session: StaffActionTableSession): boolean {
  return session.outstandingAmountMinor === undefined
    ? session.unpaidOrderCount > 0
    : session.outstandingAmountMinor > 0
}

export function hasTablePendingPayment(session: StaffActionTableSession): boolean {
  return session.pendingPaymentCount > 0 || session.financialState === 'payment_pending'
}

function needsTablePaymentAttention(session: StaffActionTableSession): boolean {
  return hasTableOutstandingPayment(session) || hasTablePendingPayment(session)
}

export function staffTableFinancialSummary(
  tables: readonly StaffActionTable[],
): StaffTableFinancialSummary {
  return tables.reduce<StaffTableFinancialSummary>((summary, table) => {
    const session = table.activeSession
    if (session === null) return summary
    if (needsTablePaymentAttention(session)) summary.paymentDue += 1
    if (session.refundAttentionCount > 0) summary.refunds += 1
    if ((session.refundActionCount ?? session.refundAttentionCount) > 0) summary.refundActions += 1
    if ((session.refundProcessingCount ?? 0) > 0) summary.refundsProcessing += 1
    if (session.financialState === 'refund_pending'
      || session.financialState === 'payment_exception') summary.exceptions += 1
    return summary
  }, { paymentDue: 0, refunds: 0, refundActions: 0, refundsProcessing: 0, exceptions: 0 })
}

export function visibleStaffTables(
  tables: readonly StaffActionTable[],
  scope: StaffTableScope,
  query: string,
  attentionTableIds: ReadonlySet<string> = new Set(),
): StaffActionTable[] {
  const matches = tableSearchMatcher(query,tables.map(table=>table.code))
  return tables.filter((table) => {
    const matchesQuery = matches(table.code,table.displayName,table.areaName)
    if (!matchesQuery) return false
    if (scope === 'all') return true
    if (scope === 'unpaid') return table.activeSession !== null && needsTablePaymentAttention(table.activeSession)
    if (scope === 'mine') return table.assignedToActor
    return table.activeSession !== null || table.assignedToActor || attentionTableIds.has(table.id)
  })
}

export function guidanceForPermission(permission: StaffActionPermission): string {
  if (permission === 'table.open') return '当前账号只能查看桌台，请联系店长或有开台权限的同事处理。'
  if (permission === 'table.close') return '关台会结束本桌服务，请联系店长或有翻台权限的同事处理。'
  if (permission === 'table.turnover_unsettled') return '顾客离店立即翻台会保留付款、退款与对账后续，请联系具备该权限的同事处理。'
  if (permission === 'table.transfer') return '转桌需要有转桌权限的同事处理，系统会保留原桌次和责任记录。'
  if (permission === 'guest.cart.freeze') return '锁定共享购物车需要负责本桌的服务人员或值班经理处理。'
  if (permission === 'service.execute') return '这项服务需要负责服务的同事或值班经理处理。'
  if (permission === 'kds.prepare') return '当前账号没有该出品站点的制作权限，请由对应制作岗位处理。'
  return '当前账号没有送达确认权限，请由负责本桌或候补服务员确认送达。'
}

function eventTime(value: string): number {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : Number.MAX_SAFE_INTEGER
}

export function prioritizeActionFact<T>(
  items: readonly T[],
  factId: string | null,
  identify: (item: T) => string,
  limit = 8,
): T[] {
  if (!Number.isSafeInteger(limit) || limit < 1) return []
  if (factId === null) return items.slice(0, limit)
  const target = items.find((item) => identify(item) === factId)
  if (target === undefined) return items.slice(0, limit)
  return [target, ...items.filter((item) => identify(item) !== factId).slice(0, limit - 1)]
}
