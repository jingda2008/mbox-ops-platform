import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { filterFulfillmentQueue, tableFinancialLabel, tableDiningPaidLabel, ActionList, filterMemberBenefitTasks, memberBenefitTaskCount, normalizeMemberBenefitScanCode, prioritizeActionFact, splitReservationLoadResults, StaffActionsPanel } from './StaffActionsPanel'
import { ConfirmationDialogProvider } from '../ConfirmationDialog'
import type { StaffActionsApiPort } from './staff-actions-api'
import type { StaffFulfillmentData, StaffOperationsData, StaffReservation } from './types'

describe('StaffActionsPanel', () => {
  it('keeps every queued task reachable and separates prepared work from delivery', () => {
    const tasks = Array.from({ length: 60 }, (_, index) => ({
      taskId: `task-${index}`, readyForDelivery: index >= 40,
      table: { code: index === 32 ? 'B05' : 'A01' }, item: { productName: '气泡水' },
    })) as StaffFulfillmentData['workItems']
    const production = filterFulfillmentQueue(tasks, 'production', '')
    expect(production).toHaveLength(40)
    expect(prioritizeActionFact(production, null, item => item.taskId, 48)).toHaveLength(40)
    expect(filterFulfillmentQueue(tasks, 'delivery', '')).toHaveLength(20)
    expect(filterFulfillmentQueue(tasks, 'production', ' b05 ').map(item => item.taskId)).toEqual(['task-32'])
    tasks[32]!.order={publicId:'original-bar-ticket-32',note:null}
    expect(filterFulfillmentQueue(tasks,'production','ORIGINAL-BAR-TICKET-32').map(row=>row.taskId)).toEqual(['task-32'])
    tasks[32]!.readyForDelivery = true
    expect(filterFulfillmentQueue(tasks, 'production', 'b05')).toHaveLength(0)
    expect(filterFulfillmentQueue(tasks, 'delivery', 'b05')).toHaveLength(1)
  })

  it('keeps complete table matching separate from product-name matches in fulfillment',()=>{
    const rows=[{taskId:'one',readyForDelivery:true,table:{code:'W1'},item:{productName:'气泡水'}},
      {taskId:'ten',readyForDelivery:true,table:{code:'W10'},item:{productName:'W1套餐'}}] as StaffFulfillmentData['workItems']
    expect(filterFulfillmentQueue(rows,'delivery','W01').map(row=>row.taskId)).toEqual(['one'])
    expect(filterFulfillmentQueue(rows,'delivery','W1').map(row=>row.taskId)).toEqual(['one'])
    expect(filterFulfillmentQueue(rows,'delivery','套餐').map(row=>row.taskId)).toEqual(['ten'])
  })
  it('distinguishes confirmed refunds from a settled bill', () => {
    expect(tableFinancialLabel('refunded')).toBe('已退款')
    expect(tableFinancialLabel('partially_refunded')).toBe('已结清 · 含退款')
    expect(tableFinancialLabel('cancelled')).toBe('已取消')
    expect(tableFinancialLabel('unpaid')).toBe('待支付')
    expect(tableFinancialLabel('paid')).toBe('已结清')
  })
  it('keeps the final paid-order confirmation as a flat WeChat-green action', () => {
    const css = readFileSync(new URL('./staff-actions-panel.css', import.meta.url), 'utf8')
    const rule = css.match(/\.staff-order-sheet \.menu-cart-drawer-footer > \.menu-submit-button:not\(:disabled\) \{([^}]+)\}/)?.[1]

    expect(rule).toContain('background: #07c160')
    expect(rule).toContain('border-color: #07c160')
    expect(rule).toContain('color: #fff')
    expect(rule).toContain('box-shadow: none')
  })

  it('keeps the member-code input itself touch-sized on phone task pages', () => {
    const css = readFileSync(new URL('./staff-actions-panel.css', import.meta.url), 'utf8')

    expect(css).toMatch(/\.staff-member-benefit-tools input \{[^}]*min-height:\s*44px;/)
  })

  it('keeps the optional open-table scene scoped to table.open and touch-sized', () => {
    const source = readFileSync(new URL('./StaffActionsPanel.tsx', import.meta.url), 'utf8')
    const css = readFileSync(new URL('./staff-actions-panel.css', import.meta.url), 'utf8')

    expect(source).toContain("hasPermission(props.permissions, 'table.open')")
    expect(source).toContain('客群场景（可选）')
    expect(source).toContain('guestProfileSnapshot: recommendationSceneSnapshot(openTableRecommendationScene)')
    expect(css).toMatch(/\.staff-open-table-scene select \{[^}]*min-height:\s*42px;/)
  })

  it('keeps a one-tap table collection entry while preserving the full table action sheet', () => {
    const source = readFileSync(new URL('./StaffActionsPanel.tsx', import.meta.url), 'utf8')
    const css = readFileSync(new URL('./staff-actions-panel.css', import.meta.url), 'utf8')

    expect(source).toContain('staff-table-quick-payment')
    expect(source).toContain('setTablePaymentOpen(true)')
    expect(source).toContain("'payment.manual.cash.record'")
    expect(css).toMatch(/\.staff-table-quick-payment \{[^}]*min-height:\s*44px/)
    expect(css).toMatch(/\.staff-session-actions \.is-payment \{[^}]*grid-column:\s*1 \/ -1/)
  })

  it('shows financial table states, a pending-payment filter and an all-tables alert badge', () => {
    const source = readFileSync(new URL('./StaffActionsPanel.tsx', import.meta.url), 'utf8')
    const css = readFileSync(new URL('./staff-actions-panel.css', import.meta.url), 'utf8')

    expect(source).toContain("tableScope === 'unpaid'")
    expect(source).toContain('按区域筛选桌台')
    expect(source).toContain('tableFinancialLabel(table.activeSession.financialState)')
    expect(source).toContain('staff-table-attention-badge')
    expect(source).toContain('桌有支付或退款异常')
    expect(css).toContain('.staff-table-tile.is-financial-unpaid')
    expect(css).toContain('.staff-table-tile.is-financial-payment_exception')
    expect(source).toContain('staff-table-spend')
    expect(source).toContain('tableDiningPaidLabel(session)')
    expect(source).toContain('tableDiningPaidLabel(table.activeSession)')
  })

  it('shows the current dining payment after cash and point returns on both table views', () => {
    const refunded = {diningOriginalMinor:8000, netCollectedAmountMinor:0, diningPoints:0}
    expect(tableDiningPaidLabel(refunded)).toBe('餐饮净实付（含积分） ¥0.00')
    expect(tableDiningPaidLabel({netCollectedAmountMinor:1250, diningPoints:30})).toBe('餐饮净实付（含积分） ¥42.50')
    expect(tableDiningPaidLabel({netCollectedAmountMinor:0})).toBe('餐饮净实付待更新')
  })

  it('announces newly arriving service or fulfillment facts on the desktop workbench', () => {
    const source = readFileSync(new URL('./StaffActionsPanel.tsx', import.meta.url), 'utf8')

    expect(source).toContain('新增 ${newFulfillment.length} 项出品')
    expect(source).toContain('新增 ${newService.length} 项桌台服务')
    expect(source).toContain('previous === null')
  })

  it('lets an exception manager close verified carryover tasks in one audited batch', () => {
    const source = readFileSync(new URL('./StaffActionsPanel.tsx', import.meta.url), 'utf8')
    const css = readFileSync(new URL('./staff-actions-panel.css', import.meta.url), 'utf8')

    expect(source).toContain('cancelAllCarryoverFulfillment')
    expect(source).toContain("permissions.includes('kds.exception.manage')")
    expect(source).toContain('至少4个字的现场核对原因')
    expect(source).toContain('await api.cancelKdsTask(item.taskId,reason)')
    expect(css).toMatch(/@media \(max-width: 720px\) \{ \.staff-carryover-bulk-panel \{ grid-template-columns: 1fr;/)
  })

  it('shows read-only served and unserved item detail directly after selecting an active table', () => {
    const source = readFileSync(new URL('./StaffActionsPanel.tsx', import.meta.url), 'utf8')
    const css = readFileSync(new URL('./staff-actions-panel.css', import.meta.url), 'utf8')

    expect(source).toContain("hasPermission(permissions, 'service.execute')")
    expect(source).toContain('<TableOrderStatusPanel')
    expect(source).toContain("!selectedTable.activeSession.id.startsWith('optimistic-')")
    expect(source).toContain('{props.orderStatusPanel}')
    expect(css).toMatch(/\.staff-table-order-status-item \{[^}]*grid-template-columns:\s*minmax\(0,1fr\) auto auto/)
  })

  it('keeps physical turnover separate from financial follow-up', () => {
    const source = readFileSync(new URL('./StaffActionsPanel.tsx', import.meta.url), 'utf8')

    expect(source).toContain('顾客离店，立即翻台')
    expect(source).toContain('确认立即翻台')
    expect(source).toContain('财务后续处理不阻断物理翻台')
    expect(source).toContain('付款、退款和对账后续会原样保留给收银处理')
  })

  it('uses a dismissible table dialog on the actual staff-app route and keeps its narrow-screen bounds', () => {
    const source = readFileSync(new URL('./StaffActionsPanel.tsx', import.meta.url), 'utf8')
    const css = readFileSync(new URL('./staff-actions-panel.css', import.meta.url), 'utf8')
    const app = readFileSync(new URL('../NormalizedStaffApp.tsx', import.meta.url), 'utf8')

    expect(app).toContain("isStaffActionsTab(staffRoute)")
    expect(app).toContain('<StaffActionsPanel')
    expect(app).toContain('initialTab={staffRoute}')
    expect(source).toContain('tableActionDialogOpen')
    expect(source).toContain('className="staff-table-action-overlay"')
    expect(source).toContain('aria-modal="true"')
    expect(source).toContain('aria-label="关闭桌台操作"')
    expect(source).toContain("event.target === event.currentTarget")
    expect(source).toContain("event.key === 'Escape'")
    expect(source).toContain("window.removeEventListener('keydown', onKeyDown)")
    expect(source).toContain("event.key !== 'Tab'")
    expect(source).toContain('last.focus()')
    expect(source).toContain('resetTableActionState(true)')
    expect(css).toMatch(/\.staff-table-action-overlay \{[^}]*z-index:\s*70;/)
    expect(css).toMatch(/\.staff-table-action-dialog \{[^}]*max-height:\s*min\(92dvh, 760px\);[^}]*overflow-y:\s*auto;/)
    expect(css).toMatch(/@media \(max-width: 560px\) \{[\s\S]*?\.staff-table-action-dialog \{[^}]*max-height:\s*96dvh;/)
  })

  it('restores the same table dialog after a layered action closes and frontloads the protected customer-left route', () => {
    const source = readFileSync(new URL('./StaffActionsPanel.tsx', import.meta.url), 'utf8')

    expect(source).toContain('secondaryTableSessionIdRef')
    expect(source).toContain('const returnToTableActionDialog')
    expect(source).toContain('selectedTable?.activeSession?.id === sessionId')
    expect(source).toContain('onClose={() => returnToTableActionDialog(() => setTablePaymentOpen(false))}')
    expect(source).toContain('onClose={() => returnToTableActionDialog(() => setOrderSheetMode(null))}')
    expect(source).toContain("hasPermission(props.permissions, 'table.turnover_unsettled')")
    expect(source).toContain('查看桌账/收款')
    expect(source).toContain('财务待跟进不阻断翻台')
    expect(source.indexOf('staff-turnover-exception')).toBeLessThan(source.indexOf('{props.orderStatusPanel}'))
    expect(source).toContain("props.closeIssue === null && hasPermission(props.permissions, 'table.close')")
    expect(source).toContain('memberBenefitsPanel')
  })

  it('renders a compact honest loading state before authoritative data arrives', () => {
    const api: StaffActionsApiPort = {
      loadOperations: vi.fn(() => new Promise<StaffOperationsData>(() => undefined)),
      loadFulfillment: vi.fn(() => new Promise<StaffFulfillmentData>(() => undefined)),
      loadReservations: vi.fn(() => new Promise<StaffReservation[]>(() => undefined)),
      loadTableAssignments: vi.fn(), loadTableAssignmentOptions: vi.fn(),
      assignTables: vi.fn(), endTableAssignment: vi.fn(),
      openTable: vi.fn(), updateGuestCount: vi.fn(), closeTable: vi.fn(), transferTable: vi.fn(),
      acknowledgeComplaint: vi.fn(), completeServiceTask: vi.fn(), runKdsAction: vi.fn(), cancelKdsTask: vi.fn(), actOnReservation: vi.fn(),
      loadAssistedOrderAccess: vi.fn(), loadAssistedOrderCatalog: vi.fn(),
      issueAssistedOrderContext: vi.fn(), submitAssistedOrder: vi.fn(), createOnlinePayment: vi.fn(),
      loadOnlinePaymentStatus: vi.fn(), queryOnlinePayment: vi.fn(),
    }
    const html = renderToStaticMarkup(createElement(
      ConfirmationDialogProvider,
      null,
      createElement(StaffActionsPanel, { api }),
    ))

    expect(html).toContain('正在读取现场')
    expect(html).not.toContain('操作成功')
    expect(html).not.toContain('Runtime' + 'State')
    expect(html).not.toContain('/api/' + 'bootstrap')
  })

  it('renders the empty state when every conditional action is false', () => {
    const html = renderToStaticMarkup(createElement(
      ActionList,
      { empty: '当前没有需要制作或配送的出品' },
      false,
      false,
    ))

    expect(html).toContain('当前没有需要制作或配送的出品')
    expect(html).toContain('staff-actions-empty')
  })

  it('keeps service and fulfillment cards focusable and targets an exact blocker fact', () => {
    const source = readFileSync(new URL('./StaffActionsPanel.tsx', import.meta.url), 'utf8')

    expect(source).toContain('data-action-fact-id={task.id}')
    expect(source).toContain('data-action-fact-id={item.taskId}')
    expect(source).toContain('initialFactId===null')
    expect(source).toContain('scrollIntoView')
    expect(source).toContain("closest('button,input,select,textarea,a')")
    expect(source).toContain("['Enter',' '].includes(event.key)")
  })

  it('keeps a routed blocker fact visible even when it ranks below the first eight actions', () => {
    const actions = Array.from({ length: 12 }, (_, index) => ({ id: `task-${index + 1}` }))

    expect(prioritizeActionFact(actions, 'task-10', (item) => item.id).map((item) => item.id)).toEqual([
      'task-10', 'task-1', 'task-2', 'task-3', 'task-4', 'task-5', 'task-6', 'task-7',
    ])
  })

  it('keeps the reservation list when the secondary priority queue read fails', () => {
    const reservations = [{ id: 'reservation-1' } as StaffReservation]
    const priorityFailure = new Error('priority queue unavailable')

    const result = splitReservationLoadResults(
      { status: 'fulfilled', value: reservations },
      { status: 'rejected', reason: priorityFailure },
    )

    expect(result.reservations).toEqual(reservations)
    expect(result.reservationError).toBeNull()
    expect(result.priorityQueue).toBeNull()
    expect(result.priorityError).toBe(priorityFailure)
  })

  it('keeps member benefit holds visible on tasks and table scope and supports member-code lookup', () => {
    const tasks = {
      annualGifts: [{
        reservationId:'gift-1',benefitId:'benefit-1',customerId:'customer-1',tableSessionId:'session-1',
        tableCode:'A01',memberNo:'MBX-1001',customerName:'王女士',ruleKind:'birthday' as const,title:'生日礼遇',
        quantity:1,reservedAt:'2026-08-25T01:00:00Z',expiresAt:'2026-08-25T01:15:00Z',
        originalProductId:'product-1',originalProductName:'无酒精特调',allowedProducts:[],
      }],
      dailySnacks: [{
        id:'snack-1',claimCode:'DSN-ABCDEFGHIJ',benefitId:'benefit-2',benefitReservationId:'reservation-2',
        quantity:1,status:'reserved' as const,expiresAt:'2026-08-25T01:15:00Z',redeemedByEmployeeName:null,
        redeemedAt:null,fulfilledAt:null,title:'每日点心',tableCode:'B02',tableSessionId:'session-2',memberNo:'MBX-2002',
      }],
    }

    expect(memberBenefitTaskCount(filterMemberBenefitTasks(tasks,'MBX-1001'))).toBe(1)
    expect(normalizeMemberBenefitScanCode('MBOX_MEMBER_V1:MBX-1001')).toBe('MBX-1001')
    expect(filterMemberBenefitTasks(tasks,'MBOX_CLAIM_V1:DSN-ABCDEFGHIJ').dailySnacks).toHaveLength(1)
    expect(filterMemberBenefitTasks(tasks,'', 'session-2').dailySnacks[0]?.claimCode).toBe('DSN-ABCDEFGHIJ')
    tasks.annualGifts[0]!.tableCode='A5'
    tasks.dailySnacks[0]!.claimCode='DSN-A5-COLLISION'
    expect(filterMemberBenefitTasks(tasks,'a5').annualGifts).toHaveLength(1)
    expect(filterMemberBenefitTasks(tasks,'a5').dailySnacks).toHaveLength(0)
    expect(filterMemberBenefitTasks(tasks,'A05').annualGifts).toHaveLength(1)
    const source = readFileSync(new URL('./StaffActionsPanel.tsx', import.meta.url), 'utf8')
    expect(source).toContain('扫描会员码或点心核销码')
    expect(source).toContain('会员权益待办')
    expect(source).toContain('selectedTable.activeSession.id')
  })
})
