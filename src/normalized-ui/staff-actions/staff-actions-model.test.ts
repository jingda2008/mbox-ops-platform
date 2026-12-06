import { describe, expect, it } from 'vitest'
import {
  actionableFulfillmentItems,
  actionableServiceTasks,
  fulfillmentAction,
  recommendationSceneSnapshot,
  requiresCapacityReason,
  staffTableFinancialSummary,
  tableMoodPresentation,
  unifiedActionQueue,
  validateOpenTableInput,
  visibleFulfillmentItems,
  visibleStaffTables,
} from './staff-actions-model'
import type { StaffActionTable, StaffFulfillmentItem, StaffServiceTask } from './types'

const table: StaffActionTable = {
  id: 'table-1', code: 'VIP1', displayName: 'VIP1', areaId: 'area-1', areaName: '室内', capacity: 4,
  status: 'available', assignedToActor: true, activeSession: null,
}

describe('staff actions model', () => {
  it('never invents a default guest count and requires an audited reason above capacity', () => {
    expect(validateOpenTableInput(table, '', '')).toEqual({ error: '请先选择或输入实际到店人数' })
    expect(validateOpenTableInput(table, '6', '')).toEqual({ error: '人数超过桌台容量4人，请填写加座说明' })
    expect(validateOpenTableInput(table, '6', '现场加椅，通道已确认')).toEqual({
      guestCount: 6,
      capacityOverrideReason: '现场加椅，通道已确认',
    })
    expect(requiresCapacityReason(table, 4)).toBe(false)
    expect(requiresCapacityReason(table, 5)).toBe(true)
  })

  it('maps optional open-table scenes to the existing recommendation occasion vocabulary', () => {
    expect(recommendationSceneSnapshot('brothers')).toEqual({ recommendationScene: 'friends' })
    expect(recommendationSceneSnapshot('friends')).toEqual({ recommendationScene: 'friends' })
    expect(recommendationSceneSnapshot('business')).toEqual({ recommendationScene: 'business' })
    expect(recommendationSceneSnapshot('date')).toEqual({ recommendationScene: 'date' })
    expect(recommendationSceneSnapshot('solo')).toEqual({ recommendationScene: 'other' })
    expect(recommendationSceneSnapshot('unsure')).toEqual({ recommendationScene: 'other' })
  })

  it('puts urgent service work before assigned ordinary work while hiding terminal work', () => {
    const tasks: StaffServiceTask[] = [
      serviceTask({ id: 'normal', priority: 'normal', assignedEmployeeId: null }),
      serviceTask({ id: 'table-mine', priority: 'low', assignedToActor: true }),
      serviceTask({ id: 'mine', priority: 'low', assignedEmployeeId: 'employee-1' }),
      serviceTask({ id: 'urgent', priority: 'urgent', assignedEmployeeId: null }),
    ]
    expect(actionableServiceTasks(tasks, 'employee-1').map((task) => task.id)).toEqual(['urgent', 'normal', 'table-mine', 'mine'])
  })

  it('keeps an urgent complaint first in a 120-task backlog without filtering ordinary work or changing task authority', () => {
    const tasks = Array.from({ length: 119 }, (_, index) => serviceTask({ id: `normal-${index}`, priority: 'normal', assignedEmployeeId: 'employee-1', assignedToActor: true }))
    const complaint = serviceTask({ id: 'urgent-complaint', taskType: 'guest.complaint', interactionMode: 'manager_resolution', priority: 'urgent', assignedEmployeeId: null, assignedToActor: false })
    const ordered = actionableServiceTasks([...tasks, complaint], 'employee-1')
    expect(ordered).toHaveLength(120)
    expect(ordered[0]).toBe(complaint)
    expect(new Set(ordered.map(task => task.id)).size).toBe(120)
    expect(ordered[1]).toBe(tasks[0])
  })

  it('keeps every visible KDS item inspectable while reserving the action queue for executable work', () => {
    const items: StaffFulfillmentItem[] = [
      fulfillmentItem({ taskId: 'prepare', canPrepare: true, kdsStatus: 'pending' }),
      fulfillmentItem({ taskId: 'deliver', canDeliver: true, readyForDelivery: true, kdsStatus: 'ready' }),
      fulfillmentItem({ taskId: 'overdue', canPrepare: true, overdue: true, kdsStatus: 'preparing' }),
      fulfillmentItem({ taskId: 'readonly' }),
    ]
    const actionable = actionableFulfillmentItems(items)
    expect(actionable.map((item) => item.taskId)).toEqual(['overdue', 'deliver', 'prepare'])
    expect(visibleFulfillmentItems(items).map((item) => item.taskId)).toEqual(['overdue', 'deliver', 'prepare', 'readonly'])
    expect(fulfillmentAction(actionable[0]!)).toBe('complete')
    expect(fulfillmentAction(actionable[1]!)).toBe('deliver')
    expect(fulfillmentAction(items[3]!)).toBeNull()
  })

  it('keeps a failed production task actionable when the current employee has remake permission', () => {
    const failed = fulfillmentItem({ taskId: 'failed', kdsStatus: 'failed', canRemake: true })

    expect(fulfillmentAction(failed)).toBe('remake')
    expect(actionableFulfillmentItems([failed])).toEqual([failed])
  })

  it('presents guest mood as a compact table marker instead of an action', () => {
    expect(tableMoodPresentation('happy')).toEqual({ symbol: '☺', label: '开心' })
    expect(tableMoodPresentation('quiet')).toEqual({ symbol: '☾', label: '安静' })
    expect(tableMoodPresentation('unknown')).toEqual({ symbol: '·', label: '客人状态' })
  })

  it('keeps the table workspace quiet by default while search can still find any table', () => {
    const active = { ...table, id: 'active', code: 'W01', assignedToActor: false, activeSession: {
      id: 'session-1', guestCount: 2, capacityAtOpen:4, status: 'open' as const,
      openedAt: '2026-08-11T12:00:00.000Z', latestMood: null, guestCartWritesFrozen: false,
      financialState: 'unpaid' as const, orderCount: 1, unpaidOrderCount: 1,
      pendingPaymentCount: 0, refundAttentionCount: 0,
    } }
    const assigned = { ...table, id: 'assigned', code: 'VIP1', assignedToActor: true }
    const quiet = { ...table, id: 'quiet', code: 'A01', assignedToActor: false }
    const attention = new Set(['quiet'])

    expect(visibleStaffTables([active, assigned, quiet], 'attention', '', attention).map((item) => item.code))
      .toEqual(['W01', 'VIP1', 'A01'])
    expect(visibleStaffTables([active, assigned, quiet], 'mine', '', attention).map((item) => item.code))
      .toEqual(['VIP1'])
    expect(visibleStaffTables([active, assigned, quiet], 'all', 'a01', attention).map((item) => item.code))
      .toEqual(['A01'])
    expect(visibleStaffTables([active, assigned, quiet], 'unpaid', '', attention).map((item) => item.code))
      .toEqual(['W01'])
    const refundOnly = {
      ...active,
      activeSession: { ...active.activeSession, financialState: 'refund_pending' as const, unpaidOrderCount: 0 },
    }
    expect(visibleStaffTables([refundOnly], 'unpaid', '', attention)).toEqual([])
  })

  it('resolves complete and legacy codes before area text while keeping responsibility filters',()=>{
    const rows=[{...table,id:'one',code:'W1',assignedToActor:false},{...table,id:'ten',code:'W10',areaName:'W1旁边',assignedToActor:true}]
    expect(visibleStaffTables(rows,'all','w1').map(row=>row.id)).toEqual(['one'])
    expect(visibleStaffTables(rows,'all','w01').map(row=>row.id)).toEqual(['one'])
    expect(visibleStaffTables(rows,'mine','w1')).toEqual([])
    expect(visibleStaffTables(rows,'all','W').map(row=>row.id)).toEqual(['one','ten'])
  })
  it('counts each financially affected table once without treating a provider query as table state', () => {
    const withSession = (id: string, financialState: NonNullable<StaffActionTable['activeSession']>['financialState'],
      unpaidOrderCount: number, pendingPaymentCount: number, refundAttentionCount: number,
      refundActionCount?: number, refundProcessingCount?: number): StaffActionTable => ({
      ...table,
      id,
      activeSession: {
        id: `session-${id}`, guestCount: 2, capacityAtOpen: 4, status: 'open',
        openedAt: '2026-09-07T12:00:00.000Z', latestMood: null, guestCartWritesFrozen: false,
        financialState, orderCount: 1, unpaidOrderCount, pendingPaymentCount, refundAttentionCount,
        ...(refundActionCount === undefined ? {} : { refundActionCount }),
        ...(refundProcessingCount === undefined ? {} : { refundProcessingCount }),
      },
    })
    const captureOnly = withSession('late', 'payment_exception', 0, 0, 0)
    expect(visibleStaffTables([captureOnly], 'unpaid', '')).toEqual([])
    const rows = [
      withSession('unpaid', 'unpaid', 1, 0, 0),
      withSession('processing', 'payment_pending', 0, 2, 0),
      withSession('settled-with-pending-attempt', 'paid', 0, 1, 0),
      withSession('refund-with-receivable', 'refund_pending', 1, 0, 1),
      withSession('payment-error', 'payment_exception', 0, 0, 0),
      withSession('refund', 'refund_pending', 0, 0, 2),
      withSession('refund-processing', 'refund_pending', 0, 0, 1, 0, 1),
      withSession('paid', 'paid', 0, 0, 0),
      table,
    ]
    const remaining = visibleStaffTables(rows, 'unpaid', '')
    expect(remaining.map(row => row.id)).toEqual(['unpaid','processing','settled-with-pending-attempt','refund-with-receivable'])
    expect(staffTableFinancialSummary(rows)).toEqual({
      paymentDue: remaining.length, refunds: 3, refundActions: 2, refundsProcessing: 1, exceptions: 4,
    })
  })

  it('builds one busy-time queue: complaint, overdue, delivery, assigned service, production', () => {
    const complaint = serviceTask({ id: 'complaint', taskType: 'guest.complaint', interactionMode: 'manager_resolution' })
    const assigned = serviceTask({ id: 'assigned', assignedToActor: true })
    const overdue = fulfillmentItem({ taskId: 'overdue', overdue: true, canPrepare: true })
    const delivery = fulfillmentItem({
      taskId: 'delivery', kdsStatus: 'ready', readyForDelivery: true, canDeliver: true,
      table: { id: 'table-1', code: 'VIP1', assignmentType: 'backup' },
    })
    const supportDelivery = fulfillmentItem({
      taskId: 'support-delivery', kdsStatus: 'ready', readyForDelivery: true, canDeliver: true,
    })
    const production = fulfillmentItem({ taskId: 'production', canPrepare: true })

    expect(unifiedActionQueue([assigned, complaint], [production, supportDelivery, delivery, overdue], 'employee-1')
      .map((action) => action.key)).toEqual([
        'service:complaint', 'fulfillment:overdue', 'fulfillment:delivery',
        'service:assigned', 'fulfillment:support-delivery', 'fulfillment:production',
      ])
  })
})

function serviceTask(input: Partial<StaffServiceTask>): StaffServiceTask {
  return {
    id: 'task', taskType: 'water', tableId: 'table-1', tableCode: 'VIP1', tableSessionId: 'session-1', title: '送水',
    detail: null, priority: 'normal', status: 'pending', assignedEmployeeId: null, backupEmployeeId: null,
    assignedToActor: false, interactionMode: 'quick_complete',
    dueAt: '2026-08-11T12:10:00.000Z', createdAt: '2026-08-11T12:00:00.000Z', ...input,
  }
}

function fulfillmentItem(input: Partial<StaffFulfillmentItem>): StaffFulfillmentItem {
  return {
    taskId: 'kds-1', stationCode: 'bar', kdsStatus: 'pending', priority: 1, overdue: false,
    readyForDelivery: false, canPrepare: false, canDeliver: false, canRemake: false, dueAt: null,
    nextActionAt: '2026-08-11T12:05:00.000Z', createdAt: '2026-08-11T12:00:00.000Z',
    item: { productName: '鸡尾酒', quantity: 1, note: null },
    order: { publicId: 'order-1', note: null },
    table: { id: 'table-1', code: 'VIP1', assignmentType: null }, attentionMessages: [], ...input,
  }
}
