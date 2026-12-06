import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup as renderMarkup } from 'react-dom/server'
import {ConfirmationDialogProvider} from './ConfirmationDialog'
const renderToStaticMarkup=(element:Parameters<typeof renderMarkup>[0])=>renderMarkup(createElement(ConfirmationDialogProvider,null,element))
import { describe, expect, it, vi } from 'vitest'
import type { StaffAuthView } from '../normalized-api'
import type {
  CashierWorkbenchPayment,
  CashierWorkbenchRefund,
  CashierWorkbenchView,
} from '../shared/cashier-workbench-contracts'
import {
  businessDayFactNavigation,
  CashierAfterSalesWorkbenchView,
  mayRequestLateSuccessRefund,
  paymentQueryNotice,
} from './CashierAfterSalesWorkbench'
import { CashierMutationCoordinator, createIdempotencyKey, mutationSignature } from './cashier-mutation'

const employeeId = '33333333-3333-4333-8333-333333333333'
const otherEmployeeId = '44444444-4444-4444-8444-444444444444'

describe('CashierAfterSalesWorkbenchView', () => {
  it('makes a fully refunded original collectible only with a current amount-matched approval', () => {
    const entry = payment('postar',[{...refund('refund-321','succeeded',employeeId),amountMinor:32100}])
    entry.status='refunded'
    entry.amountMinor=32100
    const view=workbench([entry])
    const order=view.orders[0]!
    Object.assign(order,{totalAmountMinor:32100,outstandingAmountMinor:32100,paymentStatus:'refunded'})
    const authorized={id:'approved-321',amountMinor:32100,expiresAt:new Date(Date.now()+60_000).toISOString()}
    for(const grant of [undefined,null,{...authorized,amountMinor:32000},{...authorized,expiresAt:new Date(0).toISOString()}]) {
      order.recollectionAuthorization=grant
      const html=render(view)
      expect(html).toContain('查看退款记录</button>')
      expect(html).not.toContain('>收款</button>')
      expect(html).not.toContain('登记现金收款</button>')
    }
    order.recollectionAuthorization=authorized
    expect(render(view)).toContain('>收款</button>')
    expect(render(view)).toContain('登记现金收款')
  })

  it('keeps a settled receipt distinct from an unresolved earlier scan', () => {
    const pending={...payment('postar',[]),status:'pending' as const,providerActionState:'unknown' as const,succeededAt:null}
    const view=workbench([payment('cash',[]),pending])
    const html=render(view)
    expect(html).toContain('查询原付款</button>')
    expect(html).not.toContain('>收款</button>')
    expect(html).toContain('净收 ¥68.00')
  })

  it('keeps a replaced failure in the receipt history without sending staff to handle it again', () => {
    const prior = refund('older-failure', 'failed', employeeId)
    const view = workbench([payment('cash', [prior])])
    expect(render(view)).toContain('核对退款失败</button>')
    prior.superseded = true
    const html = render(view)
    expect(html).not.toContain('核对退款失败</button>')
    expect(html).toContain('原尝试失败，已有后续退款记录')
  })

  it('keeps a different actual receipt visible on a collapsed paid order', () => {
    const entry = payment('cash', [])
    entry.amountMinor = 4_800
    const view = workbench([entry])
    const html = render(view, auth().permissions, null)
    expect(html).toContain('<small>已收</small><strong>¥48.00</strong>')
    expect(html).not.toContain('class="cashier-order-detail"')
  })

  it('shows both the remainder and the actual receipt on a collapsed partially paid order', () => {
    const entry = { ...payment('cash', []), amountMinor: 4_800 }
    const view = workbench([entry])
    Object.assign(view.orders[0]!, { paymentStatus: 'partially_paid', outstandingAmountMinor: 2_000, tableSessionStatus: 'open' })
    const html = render(view, auth().permissions, null)
    expect(html).toContain('<small>待收</small><strong>¥20.00</strong><small>已收 ¥48.00</small>')
    expect(html).not.toContain('class="cashier-order-detail"')
  })

  it.each([undefined, {}, {CNY: 0}, {CNY: 999}, {USD: 50000}])('does not offer approval or rejection when the current currency limit cannot cover the refund: %j', limits => {
    const view=workbench([payment('cash',[refund('requested-other','requested',otherEmployeeId)])])
    view.actions.refundApprovalLimits=limits
    const html=render(view)
    expect(html).not.toContain('>复核通过</button>')
    expect(html).not.toContain('>复核驳回</button>')
    expect(html).not.toContain('去复核')
    expect(html).toContain('复核额度')
  })
  it('offers a refund exactly at the live approval limit, but never self approval',()=>{
    const view=workbench([payment('cash',[refund('requested-other','requested',otherEmployeeId)])])
    view.actions.refundApprovalLimits={CNY:view.orders[0]!.payments[0]!.refunds[0]!.amountMinor}
    expect(render(view)).toContain('复核通过')
    expect(render(view)).toContain('去复核')
    view.orders[0]!.payments[0]!.refunds[0]!.requestedByEmployeeId=employeeId
    expect(render(view)).not.toContain('>复核通过</button>')
    expect(render(view)).not.toContain('去复核')
    expect(render(view)).toContain('待其他员工复核')
  })

  it.each(['pending','accepted','preparing'] as const)('offers collection before production finishes: %s',status=>{
    const view=workbench([])
    Object.assign(view.orders[0]!,{paymentStatus:'unpaid',outstandingAmountMinor:6800,tableSessionStatus:'open'})
    view.orders[0]!.items[0]!.status='submitted'
    view.orders[0]!.kdsTasks=[{id:'unfinished-task',orderItemId:'item-1',stationCode:'bar',status,quantity:1,succeededRefundAmountMinor:0}]
    const html=render(view)
    for(const label of ['出示付款二维码','扫顾客付款码','登记现金收款','登记实体POS收款'])expect(html).toContain(label)
  })
  it('labels the confirmed ticket supplement with the amount still to collect',()=>{
    const view=workbench([])
    Object.assign(view.orders[0]!,{paymentStatus:'unpaid',outstandingAmountMinor:6800,confirmedTicketDiningMinor:6800,tableSessionStatus:'open'})
    const order=view.orders[0]!
    order.receivableIncreaseMinor=6800
    const html=render(view)
    expect(html).toMatch(/cashier-ticket-amount[^>]*>[\s\S]*?顾客待补收 ¥(?:<!-- -->)?68\.00/)
    expect(html).not.toContain('套餐按单点价补差')
    expect(html).toContain('补收明细待核对')
    const made=order.items[0]!
    made.ticketSupplementMinor=6800
    order.items.push({...made,id:'unmade',productName:'薯条',status:'submitted',ticketSupplementMinor:0})
    expect(render(view)).toMatch(/本次补收 ¥(?:<!-- -->)?68\.00/)
    expect(render(view)).toMatch(/薯条[\s\S]*?无需补收/)
    const pending={...payment('postar',[]),status:'pending' as const}
    order.payments.push(pending)
    expect(render(view)).toContain('待核对原收款')
    expect(render(view)).not.toContain('顾客待补收')
    expect(render(view)).not.toContain('本次补收')
  })
  it.each([
    ['amount_changed',9600,14400,'原确认补收 ¥96.00','当前可核算菜款 ¥144.00'],
    ['awaiting_confirmation',null,14400,'待顾客确认补款','已发给顾客确认 ¥144.00'],
    ['details_missing',null,null,'补款明细待核对','请核对原餐单和积分记录'],
  ] as const)('blocks every tender while the ticket bill is under review: %s',(step,previousMinor,currentMinor,title,description)=>{
    const view=workbench([])
    view.orders[0]!.ticketDiningReview={ticket:'original-ticket',step,previousMinor,currentMinor}
    const html=render(view).replaceAll('<!-- -->','')
    for(const label of ['暂停收款',title,description])expect(html).toContain(label)
    for(const label of ['顾客待补收','无需补收','出示付款二维码','登记现金收款','登记实体POS收款'])expect(html).not.toContain(label)
  })
  it('shows the confirmed charge against the specific completed portion of a two-portion dish',()=>{
    const view=workbench([]),order=view.orders[0]!,item=order.items[0]!
    Object.assign(order,{confirmedTicketDiningMinor:4800,outstandingAmountMinor:4800,paymentStatus:'partially_paid'})
    Object.assign(item,{quantity:2,ticketSupplementMinor:4800,ticketPortions:{first:1,total:2,states:['unfinished','made']}})
    const html=render(view).replaceAll('<!-- -->','')
    expect(html).toMatch(/第 1 份 · 未制作完成<\/span><strong>无需补收/)
    expect(html).toMatch(/第 2 份 · 制作完成<\/span><strong[^>]*>本次补收 ¥48.00/)
    expect(html).toContain('顾客待补收 ¥48.00')
  })
  it.each([[9600,'48.00','48.00'],[9599,'48.00','47.99']] as const)('shows the two completed shares of a three-portion dish for %i cents', (total,first,last)=>{
    const view=workbench([]),order=view.orders[0]!,item=order.items[0]!
    Object.assign(order,{confirmedTicketDiningMinor:total,outstandingAmountMinor:total,paymentStatus:'partially_paid'})
    Object.assign(item,{quantity:3,ticketSupplementMinor:total,ticketPortions:{first:1,total:3,states:['made','unfinished','made']}})
    const html=render(view).replaceAll('<!-- -->','')
    expect(html).toContain(`顾客待补收 ¥${(total/100).toFixed(2)}`)
    expect(html).toContain(`第 1 份 · 制作完成</span><strong class="cashier-ticket-supplement">本次补收 ¥${first}</strong>`)
    expect(html).toContain('第 2 份 · 未制作完成</span><strong>无需补收</strong>')
    expect(html).toContain(`第 3 份 · 制作完成</span><strong class="cashier-ticket-supplement">本次补收 ¥${last}</strong>`)
  })
  it('explains unavailable collection methods instead of hiding the unpaid collection panel',()=>{
    const view=workbench([])
    Object.assign(view.orders[0]!,{paymentStatus:'unpaid',outstandingAmountMinor:6800,tableSessionStatus:'open'})
    Object.assign(view.actions,{canInitiateOnlinePayment:false,canRecordManualCash:false,canRecordManualPos:false,canRecordManualExternal:false})
    const html=render(view)
    expect(html).toContain('收款方式暂不可用')
    expect(html).toContain('无需先完成制作')
    expect(html).not.toContain('登记现金收款')
  })
  it.each([true,false])('separates a pending staff tab review from collectible debt, with confirmation permission %s',canConfirm=>{
    const view=closedDebtWorkbench('ineligible')
    Object.assign(view.orders[0]!,{status:'cancelled',outstandingAmountMinor:0,carryoverReview:{canConfirm,basis:{
      orderId:'order-1',tableSessionId:'closed-original-session',originalBusinessDate:'2026-08-12',closedAt:'2026-08-13T06:00:00+08:00',
      cancellationId:'cancel-1',maximumAmountMinor:6800,currency:'CNY',orderNote:'别出',reason:'跨日核对',
    }}})
    const html=render(view)
    expect(html).toContain('挂账待核对')
    expect(html).toContain('原单备注：别出')
    expect(html).not.toContain('出示付款二维码')
    expect(html).not.toContain('补收继续关联原订单')
    expect(html).not.toContain('当前可收 ¥0.00')
    if(canConfirm)expect(html).toContain('确认仍欠金额（元；无欠款填0）')
    else expect(html).toContain('请交给具备“收取历史欠款”和财务查看权限的员工核对')
  })
  it('explains an unpaid cancelled closed order with no retained debt without promising collection or a refund', () => {
    const view = closedDebtWorkbench('ineligible')
    Object.assign(view.orders[0]!, { status: 'cancelled', outstandingAmountMinor: 0, totalAmountMinor: 131_400 })
    view.orders[0]!.items[0]!.status = 'cancelled'
    view.orders[0]!.kdsTasks = [{
      id: 'cancelled-task', orderItemId: 'item-1', stationCode: 'bar', status: 'cancelled',
      quantity: 1, succeededRefundAmountMinor: 0,
    }]
    const html = render(view)
    expect(html).toContain('<small>原单</small><strong>¥1314.00</strong>')
    expect(html).toContain('已取消 · 未收款')
    expect(html).toContain('当前可收 ¥0.00')
    expect(html).toContain('没有保留可补收欠款，因此不能发起支付或退款')
    expect(html).toContain('关联出品任务均已取消')
    for (const text of ['补收继续关联原订单', '出示付款二维码', '登记现金收款', '出品任务仍在等待', '请先在上方「收款与退款」完成退款']) expect(html).not.toContain(text)
  })

  it('retains collection for a closed cancelled order with confirmed consumption debt', () => {
    const view = closedDebtWorkbench('available')
    view.orders[0]!.status = 'cancelled'
    view.orders[0]!.closedDebtRecovery!.kind = 'consumption'
    const html = render(view)
    expect(html).toContain('出示付款二维码')
    expect(html).toContain('扫顾客付款码')
    expect(html).toContain('补收继续关联原订单')
    expect(html).not.toContain('已取消 · 未收款')
    expect(html).not.toContain('当前可收 ¥0.00')
  })

  it('keeps an unresolved payment visible even when the cancelled order currently has no balance', () => {
    const pending = { ...payment('postar', []), status: 'pending' as const, succeededAt: null, remainingRefundableMinor: 0 }
    const view = closedDebtWorkbench('pending_payment', [pending])
    Object.assign(view.orders[0]!, { status: 'cancelled', outstandingAmountMinor: 0 })
    const html = render(view)
    expect(html).toContain('查询渠道结果')
    expect(html).not.toContain('已取消 · 未收款')
    expect(html).not.toContain('本单没有支付记录')
  })
  it('shows the cash ticket order number and cash collection button at the till',()=>{
    vi.stubGlobal('window',{location:{search:'?registrationId=activity-registration-1'}})
    try{
      const view=workbench([])
      view.actions.canUseActivityCashier=true
      view.actions.canRecordManualCash=true
      view.activityRegistrations=[{...activityRegistration([]),serviceVersion:4,cashTicketPending:true}]
      const html=render(view)
      expect(html).toContain('门票待收现金')
      expect(html).toContain('ACTIVITY-REGISTRATION-0001')
      expect(html).toContain('登记现金')
      expect(html).not.toContain('登记实体POS')
    }finally{vi.unstubAllGlobals()}
  })

  it.each([1, 3])('explains the actual refund entry for activity service version %s without changing staff review rules', (serviceVersion) => {
    vi.stubGlobal('window', { location: { search: '?registrationId=activity-registration-1' } })
    try {
      const view = workbench([])
      view.actions.canUseActivityCashier = true
      view.activityRegistrations = [{ ...activityRegistration([]), serviceVersion }]
      const html = render(view)
      expect(html).not.toContain('顾客端没有自助退款入口')
      expect(html).toContain('员工代办的退款须由另一名有权限的员工复核')
      if (serviceVersion === 3) {
        expect(html).toContain('顾客可在小程序申请符合条件的整份退订，申请统一进入本页审核')
        expect(html).not.toContain('旧版报名如需退款，请联系门店办理')
      } else {
        expect(html).toContain('旧版报名如需退款，请联系门店办理')
        expect(html).not.toContain('顾客可在小程序申请符合条件的整份退订')
      }
    } finally { vi.unstubAllGlobals() }
  })

  it('shows activity compensation arrangement and customer confirmation to the independent reviewer without allowing self approval',()=>{
    const own={...refund('activity-compensation','requested',employeeId),activityDisposition:'stop_unstarted' as const,activityCustomerConfirmed:true}
    const html=render(workbench([payment('wechat',[own])]))
    expect(html).toContain('停止尚未制作部分（须已由管理者停妥）');expect(html).toContain('顾客确认：已记录确认')
    expect(html).toContain('发起人不能审核或驳回自己的退款');expect(html).not.toContain('>复核通过</button>')
    const other={...own,requestedByEmployeeId:otherEmployeeId,activityDisposition:'retain_fulfillment' as const,activityCustomerConfirmed:false}
    const review=render(workbench([payment('wechat',[other])]))
    expect(review).toContain('按原约定继续履约');expect(review).toContain('尚无确认记录，请先核对');expect(review).toContain('复核通过')
  })

  it('shows original items, remaining capacity and separates requester from approver', () => {
    const html = render(workbench([
      payment('postar', [
        refund('refund-own', 'requested', employeeId),
        refund('refund-other', 'requested', otherEmployeeId),
      ]),
    ]))

    expect(html).toContain('原订单商品')
    expect(html).toContain('精酿啤酒')
    expect(html).toContain('剩余可退 ¥68.00')
    expect(html).toContain('发起人不能审核或驳回自己的退款')
    expect(html).toContain('无人可处理时，请联系管理员配置“退款复核”')
    expect(html).toContain('复核说明')
    expect(html).toContain('复核驳回')
    expect(html).toContain('复核通过')
  })

  it('never renders a manual success action for an online refund in processing', () => {
    const html = render(workbench([
      payment('postar', [refund('refund-online', 'processing', otherEmployeeId)]),
    ]))

    expect(html).toContain('待支付渠道回传结果')
    expect(html).toContain('本页不能把线上退款手工改成成功')
    expect(html).toContain('查询退款渠道结果')
    expect(html).toContain('不会再次提交退款')
    expect(html).not.toContain('登记已退')
    expect(html).not.toContain('退款凭证号')
    expect(html).toContain('退款处理中，尚未确认到账')
  })

  it('labels an approved refund as awaiting execution instead of already returned funds', () => {
    const html = render(workbench([payment('postar', [refund('refund-approved', 'approved', otherEmployeeId)])]))
    expect(html).toContain('退款已批准，待执行，尚未确认到账')
    expect(html).not.toContain('最近退款：已退款')
  })

  it('keeps prior-day unresolved refunds visibly separated from current turnover', () => {
    const view = workbench([payment('postar', [refund('refund-carryover', 'requested', otherEmployeeId)])])
    view.query = ''
    view.summary.carryoverOrderCount = 1
    view.orders[0]!.businessDate = '2026-08-12'
    view.orders[0]!.carryover = true
    const html = render(view)

    expect(html).toContain('跨日待处理')
    expect(html).toContain('2026-08-12')
    expect(html).toContain('不会并入今日营业额')
  })

  it('takes an authorized cashier from a carryover order to the exact open table for customer-left turnover', () => {
    const view = workbench([payment('postar', [])])
    view.orders[0]!.businessDate = '2026-08-12'
    view.orders[0]!.carryover = true
    view.orders[0]!.tableSessionId = 'table-session-carryover'
    view.orders[0]!.tableSessionStatus = 'closing'
    const html = render(view, ['reconciliation.view', 'table.close', 'table.turnover_unsettled'])

    expect(html).toContain('顾客已离店，去翻台')
  })

  it('shows a controlled KDS disposition only after a linked refund has succeeded and the task has not started', () => {
    const view = workbench([payment('postar', [refund('refund-kds', 'succeeded', otherEmployeeId)])])
    view.orders[0]!.kdsTasks = [{
      id: 'kds-1', orderItemId: 'item-1', stationCode: 'bar', status: 'accepted', quantity: 1,
      succeededRefundAmountMinor: 6_800,
    }]
    const allowed = render(view, ['reconciliation.view', 'kds.exception.manage'])
    const deniedView = { ...view, actions: { ...view.actions, canManageKdsException: false } }
    const denied = render(deniedView, ['reconciliation.view'])

    expect(allowed).toContain('关联出品')
    expect(allowed).toContain('退款成功不等于自动取消制作')
    expect(allowed).toContain('核对退款后处理出品')
    expect(denied).toContain('没有“处理出品异常”权限')
    expect(denied).not.toContain('核对退款后处理出品')
  })

  it('does not offer cancellation for a refund that is not provider-confirmed or a task already in production', () => {
    const view = workbench([payment('postar', [refund('refund-kds', 'processing', otherEmployeeId)])])
    view.orders[0]!.kdsTasks = [{
      id: 'kds-1', orderItemId: 'item-1', stationCode: 'bar', status: 'preparing', quantity: 1,
      succeededRefundAmountMinor: 0,
    }]
    const html = render(view, ['reconciliation.view', 'kds.exception.manage'])

    expect(html).toContain('出品状态：制作中')
    expect(html).toContain('尚无关联退款成功记录')
    expect(html).not.toContain('核对退款后处理出品')
  })

  it('tells cashier-only staff to have a manager request the refund first', () => {
    const view = workbench([payment('postar', [])])
    view.orders[0]!.paymentStatus = 'paid'
    view.actions.canRequestRefund = false
    view.actions.canApproveRefund = true
    view.actions.canExecuteRefund = true
    const html = render(view, ['reconciliation.view', 'refund.approve', 'refund.execute'])

    expect(html).toContain('本岗位不能直接发起退款')
    expect(html).toContain('请店长或服务员登录后在本页发起')
    expect(html).not.toContain('选择原商品发起退款')
    expect(html).not.toContain('不能从这里终止任务')
  })

  it('guides request-capable staff to start refunds before KDS cancellation', () => {
    const view = workbench([payment('postar', [])])
    view.orders[0]!.paymentStatus = 'paid'
    view.orders[0]!.kdsTasks = [{
      id: 'kds-1', orderItemId: 'item-1', stationCode: 'bar', status: 'pending', quantity: 1,
      succeededRefundAmountMinor: 0,
    }]
    const html = render(view, ['reconciliation.view', 'refund.request'])

    expect(html).toContain('请先在下方「收款与退款」点击「选择原商品发起退款」')
    expect(html).not.toContain('不能从这里终止任务')
  })

  it('offers a no-repeat provider query for an older payment still awaiting a channel result', () => {
    const view = workbench([payment('postar', [])])
    view.orders[0]!.businessDate = '2026-08-12'
    view.orders[0]!.carryover = true
    view.orders[0]!.payments[0]!.status = 'pending'
    view.orders[0]!.payments[0]!.providerActionState = 'ready'
    view.summary.carryoverPendingPaymentCount = 1
    const html = render(view)

    expect(html).toContain('待查渠道')
    expect(html).toContain('查询渠道结果')
    expect(html).toContain('不会再次扣款')
  })

  it('supports global order, table and amount search plus region and payment-state filters', () => {
    const html = renderToStaticMarkup(createElement(CashierAfterSalesWorkbenchView, {
      auth: auth(), view: workbench([]), phase: 'ready' as const, message: null,
      busyKey: null, notice: null, areaId: 'area-indoor', paymentState: 'processing' as const,
      areaOptions: [{ id: 'area-indoor', name: '室内区' }, { id: 'area-outdoor', name: '外摆区' }],
      onSearch: vi.fn(), onAreaId: vi.fn(), onPaymentState: vi.fn(), onReload: vi.fn(),
      onMutation: vi.fn(async () => true),
    }))

    expect(html).toContain('桌号、票号（如 A000001）、单号或金额')
    expect(html).toContain('全部区域')
    expect(html).toContain('室内区')
    expect(html).toContain('外摆区')
    expect(html).toContain('付款待核对')
    expect(html).toContain('已退款')
    const css = readFileSync(new URL('./cashier-after-sales-workbench.css', import.meta.url), 'utf8')
    const source = readFileSync(new URL('./CashierAfterSalesWorkbench.tsx', import.meta.url), 'utf8')
    expect(css).toMatch(/\.cashier-workbench-filters select \{[^}]*min-height:\s*44px/)
    expect(source).toContain("new URLSearchParams({ limit: '100',collectionScope,page:String(debtPage) })")
    expect(html).not.toContain('待复核')
    expect(html).not.toContain('请及时复核或执行')
  })

  it('allows direct cash for an ordinary unpaid order and an unpresented online record', () => {
    const direct = workbench([])
    direct.orders[0]!.paymentStatus = 'unpaid'
    direct.orders[0]!.outstandingAmountMinor = 6_800
    const directHtml = render(direct)
    expect(directHtml).toContain('登记现金收款')
    expect(directHtml).toContain('出示付款二维码')
    expect(directHtml).toContain('扫顾客付款码')
    expect(directHtml).not.toContain('入口已锁定')

    const unpresented = payment('postar', [])
    unpresented.status = 'pending'
    unpresented.succeededAt = null
    unpresented.providerTransactionId = null
    unpresented.providerActionState = null
    const view = workbench([unpresented])
    view.orders[0]!.paymentStatus = 'unpaid'
    view.orders[0]!.outstandingAmountMinor = 6_800
    const html = render(view)
    expect(html).toContain('登记现金收款')
  })

  it('keeps a presented online attempt visible while offering an explicit non-blocking retry release', () => {
    const pending = payment('postar', [])
    pending.status = 'pending'
    pending.succeededAt = null
    pending.providerActionState = 'ready'
    const view = workbench([pending])
    view.orders[0]!.paymentStatus = 'unpaid'
    view.orders[0]!.outstandingAmountMinor = 6_800
    const html = render(view)
    expect(html).toContain('尚无明确结果')
    expect(html).toContain('请先查询原付款')
    expect(html).toContain('原记录会保留')
    expect(html).toContain('查询渠道结果')
    expect(html).toContain('登记现金收款</button>')
  })

  it('keeps a retry-released payment visible for audit without blocking another collection', () => {
    const released = payment('postar', [])
    released.status = 'pending'
    released.succeededAt = null
    released.providerActionState = 'ready'
    released.retryReleasedAt = '2026-08-13T12:03:00.000Z'
    released.retryReleaseReason = '顾客未确认到账，保留原支付待核对并重新收款'
    const view = workbench([released])
    view.orders[0]!.paymentStatus = 'unpaid'
    view.orders[0]!.outstandingAmountMinor = 6_800

    const html = render(view)
    expect(html).toContain('PAYMENT-postar')
    expect(html).toContain('出示付款二维码')
    expect(html).toContain('登记现金收款')
    expect(html).not.toContain('保留旧单待核对，继续收款')
  })

  it('offers only manual collection for eligible closed debt and distinguishes the current receipt day from the original order', () => {
    const view = closedDebtWorkbench('available')
    const html = render(view)
    expect(html).toContain('已关桌订单补收')
    expect(html).toContain('原营业日 2026-08-12')
    expect(html).toContain('按当前营业日入账')
    expect(html).toContain('原桌次保持关闭')
    for (const label of ['登记现金收款', '登记实体POS收款', '登记其他线下收款']) expect(html).toContain(label)
    expect(html).not.toContain('出示付款二维码')
    expect(html).not.toContain('扫顾客付款码')
    expect(html).not.toContain('不会并入今日营业额')
    expect(html).not.toContain('顾客已离店，去翻台')
  })

  it.each([null, 'failed', 'ready'] as const)('queries the original closed-debt pending payment with action %s even after retry release', (providerActionState) => {
    const pending = payment('postar', [])
    Object.assign(pending, { status: 'pending', succeededAt: null, providerActionState,
      retryReleasedAt: '2026-08-13T12:03:00.000Z' })
    const view = closedDebtWorkbench('pending_payment', [pending])
    // A refund or an old authorization must not bypass the pending-payment gate.
    pending.refunds = [refund('closed-original-refund', 'succeeded', otherEmployeeId)]
    view.actions.canAuthorizeRecollection = true
    const html = render(view)
    expect(html).toContain('已放开重试的原付款也必须先核对')
    expect(html).toContain('查询渠道结果')
    expect(html).toContain('不会再次扣款')
    for (const label of ['登记现金收款', '登记实体POS收款', '登记其他线下收款', '出示付款二维码', '扫顾客付款码', '重新收款原因', '可直接继续收款']) expect(html).not.toContain(label)
    view.actions.canQueryOnlinePayment = false
    const denied = render(view)
    expect(denied).not.toContain('查询渠道结果</button>')
    expect(denied).toContain('交给具备渠道查单权限的财务核对')
  })

  it('shows historical local-close query only for its exact marker and existing staff query permissions', () => {
    const original = payment('postar', [])
    Object.assign(original, {status:'closed',providerActionState:null,localUnpresentedHistoryClosed:true})
    const view = closedDebtWorkbench('authorization_required',[original])
    expect(render(view)).toContain('仍可核对渠道迟到结果')
    expect(render(view)).toContain('查询渠道结果')
    expect(render(view)).not.toContain('出示付款二维码')
    original.localUnpresentedHistoryClosed=false
    expect(render(view)).not.toContain('查询渠道结果')
    original.localUnpresentedHistoryClosed=true;view.actions.canQueryOnlinePayment=false
    expect(render(view)).not.toContain('查询渠道结果')
    view.actions.canQueryOnlinePayment=true;view.actions.canViewReconciliation=false
    expect(render(view)).not.toContain('查询渠道结果')
  })

  it('distinguishes local readback and unresolved channel observations from a new receipt', () => {
    expect(paymentQueryNotice({queryResultSource:'local_payment',status:'succeeded'},'fallback')).toContain('本次未重新请求渠道')
    expect(paymentQueryNotice({status:'closed',queryObservation:{status:'processing'}},'fallback')).toContain('原付款保持本地作废，渠道仍在处理中')
    expect(paymentQueryNotice({status:'closed',queryObservation:{status:'failed'}},'fallback')).toContain('未执行退款或新增收款')
    expect(paymentQueryNotice({status:'succeeded'},'fallback')).toBe('fallback')
  })

  it.each([
    ['permission_required', '当前账号没有处理已关桌欠款的权限'],
    ['ineligible', '本单不在受控历史补收范围'],
    [undefined, '历史补收资格尚未确认'],
  ] as const)('fails closed with a clear handoff when recovery is %s', (status, guidance) => {
    const view = closedDebtWorkbench('available')
    if (status === undefined) delete view.orders[0]!.closedDebtRecovery
    else view.orders[0]!.closedDebtRecovery!.status = status
    const html = render(view)
    expect(html).toContain(guidance)
    for (const label of ['登记现金收款', '登记实体POS收款', '登记其他线下收款', '出示付款二维码', '扫顾客付款码']) expect(html).not.toContain(label)
  })

  it('requires a historical authorization before exposing collection and preserves each manual-method permission', () => {
    const view = closedDebtWorkbench('authorization_required')
    view.orders[0]!.recollectionAuthorization = null
    view.actions.canAuthorizeRecollection = true
    const html = render(view)
    expect(html).toContain('已关桌订单补收授权')
    expect(html).toContain('重新收款原因')
    expect(html).not.toContain('登记现金收款')
    expect(html).not.toContain('出示付款二维码')

    view.orders[0]!.closedDebtRecovery!.status = 'available'
    view.actions.canRecordManualCash = false
    view.actions.canRecordManualExternal = false
    const posOnly = render(view)
    expect(posOnly).toContain('登记实体POS收款')
    expect(posOnly).not.toContain('登记现金收款')
    expect(posOnly).not.toContain('登记其他线下收款')
    view.actions.canRecordManualPos = false
    expect(render(view)).toContain('当前账号没有人工收款登记权限')
    view.orders[0]!.closedDebtRecovery!.status = 'settled'
    view.orders[0]!.outstandingAmountMinor = 0
    expect(render(view)).not.toContain('登记现金收款')
  })

  it('offers local void for the exact server-approved historical payment independently of provider query permission', () => {
    const pending = payment('postar', [])
    Object.assign(pending, { status: 'pending', succeededAt: null, providerActionState: null, providerTransactionId: null })
    const view = closedDebtWorkbench('pending_payment', [pending])
    expect(render(view)).not.toContain('作废未外送付款</button>')
    view.orders[0]!.closedDebtRecovery!.closableUnpresentedPaymentIds = ['another-payment']
    expect(render(view)).not.toContain('作废未外送付款</button>')
    view.orders[0]!.closedDebtRecovery!.closableUnpresentedPaymentIds = [pending.id]
    const allowed = render(view)
    expect(allowed).toContain('作废未外送付款</button>')
    expect(allowed).toContain('只作废本地付款记录，不会退款')
    expect(allowed).not.toContain('登记现金收款')
    view.actions.canQueryOnlinePayment = false
    expect(render(view)).toContain('作废未外送付款</button>')
    view.orders[0]!.closedDebtRecovery!.closableUnpresentedPaymentIds = []
    expect(render(view)).not.toContain('作废未外送付款</button>')
    view.orders[0]!.closedDebtRecovery!.closableUnpresentedPaymentIds = [pending.id]
    view.actions.canQueryOnlinePayment = true
    view.orders[0]!.tableSessionStatus = 'open'
    expect(render(view)).not.toContain('作废未外送付款</button>')
  })

  it.each([1,2])('shows the entire server-approved %s-order historical batch, not just this allocation', (count) => {
    const pending = payment('postar', [])
    Object.assign(pending, { status: 'pending', succeededAt: null, providerActionState: null, amountMinor: 1000 })
    const view = closedDebtWorkbench('pending_payment', [pending])
    Object.assign(view.orders[0]!.closedDebtRecovery!, {
      closableUnpresentedPaymentIds: [pending.id],
      closableUnpresentedPayments: [{paymentId:pending.id,payableKind:'order_batch',totalAmountMinor:count===1?1000:3000,currency:'CNY',orderIds:['order-1','other-original-order'].slice(0,count),orderPublicIds:['ORDER-VIP1-0001','ORDER-VIP1-0002'].slice(0,count)}],
    })
    const html = render(view)
    expect(html).toContain(count===1?'整笔合并付款 ¥10.00':'整笔合并付款 ¥30.00')
    expect(html).toContain('ORDER-VIP1-0001')
    if(count===2)expect(html).toContain('ORDER-VIP1-0002')
    expect(html).toContain('作废整个合并付款')
    expect(html).not.toContain('登记现金收款')
    view.orders[0]!.closedDebtRecovery!.closableUnpresentedPaymentIds = []
    expect(render(view)).not.toContain('作废整个合并付款</button>')
  })

  it('keeps every remaining late activity payment visible as a collection blocker and lets terminal refund attempts be requested again', () => {
    const view = workbench([])
    view.actions.canUseActivityCashier = true
    view.activityRegistrations = [activityRegistration([
      lateSuccessPayment('PAYMENT-LATE-FAILED', 'failed'),
      lateSuccessPayment('PAYMENT-LATE-REJECTED', 'rejected'),
      lateSuccessPayment('PAYMENT-LATE-PENDING', 'requested'),
    ])]
    const html = render(view)

    expect(html).toContain('旧款待退款 3 笔')
    expect(mayRequestLateSuccessRefund(view.activityRegistrations[0]!.lateSuccessPayments![0]!, true)).toBe(true)
    expect(mayRequestLateSuccessRefund(view.activityRegistrations[0]!.lateSuccessPayments![1]!, true)).toBe(true)
    expect(mayRequestLateSuccessRefund(view.activityRegistrations[0]!.lateSuccessPayments![2]!, true)).toBe(false)
    expect(mayRequestLateSuccessRefund(view.activityRegistrations[0]!.lateSuccessPayments![0]!, false)).toBe(false)
  })

  it('offers a controlled unpaid-order cancellation without pretending delivered facts disappear', () => {
    const view = workbench([])
    view.orders[0]!.paymentStatus = 'unpaid'
    view.orders[0]!.businessDate = '2026-08-12'
    view.orders[0]!.carryover = true
    const html = render(view, ['reconciliation.view', 'order.cancel_unpaid'])

    expect(html).toContain('处理未付款订单')
    expect(html).toContain('前一营业日尚未闭环的收款或退款事项')
    expect(html).toContain('不能申请退款')
  })

  it('keeps unpaid cancellation reachable after a failed payment attempt', () => {
    const failedPayment = payment('postar', [])
    failedPayment.status = 'failed'
    failedPayment.succeededAt = null
    const view = workbench([failedPayment])
    view.orders[0]!.paymentStatus = 'unpaid'
    const html = render(view, ['reconciliation.view', 'order.cancel_unpaid'])

    expect(html).toContain('处理未付款订单')
    expect(html).toContain('支付失败')
  })

  it('separates delivered unpaid exception settlement from ordinary cancellation', () => {
    const view = workbench([])
    view.orders[0]!.status = 'cancelled'
    view.orders[0]!.paymentStatus = 'unpaid'
    view.orders[0]!.settlementException = null
    const allowed = render(view, ['reconciliation.view', 'order.settle_exception'])
    const denied = render(view, ['reconciliation.view'])

    expect(allowed).toContain('异常结清已送达金额')
    expect(allowed).not.toContain('处理未付款订单')
    expect(denied).not.toContain('异常结清已送达金额')
  })

  it('shows a completed exception as an audit fact rather than a payment', () => {
    const view = workbench([])
    view.orders[0]!.status = 'cancelled'
    view.orders[0]!.paymentStatus = 'unpaid'
    view.orders[0]!.settlementException = {
      reasonCode: 'uncollectible', settledAmountMinor: 6_800, occurredAt: '2026-08-13T13:00:00.000Z',
      reasonNote:'已核对顾客离开且无法收回',employeeName:'值班经理',
    }
    const html = render(view, ['reconciliation.view', 'order.settle_exception'])

    expect(html).toContain('已异常结清 ¥68.00，未登记实收。')
    expect(html).toContain('已核对顾客离开且无法收回')
    expect(html).toContain('值班经理')
    expect(html).not.toContain('异常结清已送达金额')
  })

  it('generates cash refund references while preserving external POS evidence', () => {
    const cashHtml = render(workbench([
      payment('cash', [refund('refund-cash', 'processing', otherEmployeeId)]),
    ]))
    const posHtml = render(workbench([
      payment('physical_pos', [refund('refund-pos', 'processing', otherEmployeeId)]),
    ]))

    expect(cashHtml).not.toContain('现金退款凭证号')
    expect(cashHtml).toContain('系统自动生成现金退款编号')
    expect(cashHtml).toContain('登记已退')
    expect(posHtml).toContain('POS退款小票/交易号')
    expect(posHtml).toContain('登记已退')
  })

  it('binds refund retry identity to the exact action and payload', () => {
    const body = { reason: '商品未出品', allocations: [{ orderItemId: 'item-1', amountMinor: 1_000 }] }
    expect(mutationSignature('refund-request-payment-1', body)).toBe(mutationSignature('refund-request-payment-1', structuredClone(body)))
    expect(mutationSignature('refund-request-payment-1', body)).not.toBe(mutationSignature('refund-request-payment-1', { ...body, reason: '重复点单' }))
    expect(createIdempotencyKey('refund-request-payment-1')).toMatch(/^cashier:refund-request-payment-1:/)
  })

  it('reuses the exact key and body after an uncertain failure', () => {
    const coordinator = new CashierMutationCoordinator()
    expect(coordinator.hasPending()).toBe(false)
    const firstBody = { succeeded: true, receiptReference: 'POS-1001', occurredAt: '2026-08-13T12:00:00.000Z' }
    const first = coordinator.prepare('refund-manual-success-refund-1', firstBody)
    coordinator.fail(first.signature, true)
    expect(coordinator.hasPending()).toBe(true)

    const retry = coordinator.prepare('refund-manual-success-refund-1', {
      ...firstBody,
      occurredAt: '2026-08-13T12:00:10.000Z',
    })
    expect(retry.idempotencyKey).toBe(first.idempotencyKey)
    expect(retry.body).toEqual(firstBody)

    coordinator.complete(retry.signature)
    expect(coordinator.hasPending()).toBe(false)
    const nextOperation = coordinator.prepare('refund-manual-success-refund-1', {
      ...firstBody,
      occurredAt: '2026-08-13T12:00:20.000Z',
    })
    expect(nextOperation.idempotencyKey).not.toBe(first.idempotencyKey)
  })

  it.each(['manual-payment-cash-order-1','cashier-online-payment-native_qr-order-1'])('recovers the original collection after refreshed debt changes the request body: %s',action=>{
    const coordinator=new CashierMutationCoordinator()
    const original={orderId:'order-1',expectedOutstandingMinor:6800,amountMinor:2000,carryoverCollection:{receivableMinor:6800,basis:{orderId:'order-1'}}}
    const first=coordinator.prepare(action,original)
    const refreshed={orderId:'order-1',expectedOutstandingMinor:4800,amountMinor:2000}
    const retry=coordinator.prepare(action,refreshed)
    expect(retry).toEqual(first)
    expect(retry.body).toEqual(original)
    coordinator.complete(retry.signature)
    expect(coordinator.prepare(action,refreshed).idempotencyKey).not.toBe(first.idempotencyKey)
  })

  it('does not reuse an idempotency key after a definite rejection', () => {
    const coordinator = new CashierMutationCoordinator()
    const body = { reason: '金额不符' }
    const first = coordinator.prepare('refund-reject-refund-1', body)
    coordinator.fail(first.signature, false)
    const retry = coordinator.prepare('refund-reject-refund-1', body)
    expect(retry.idempotencyKey).not.toBe(first.idempotencyKey)
  })

  it('shows the controlled prior-day closure action only to authorized staff',()=>{
    const allowed=renderToStaticMarkup(createElement(CashierAfterSalesWorkbenchView,{
      auth:{...auth(),permissions:['reconciliation.view','business_day.close']},
      view:workbench([]),phase:'ready' as const,message:null,busyKey:null,notice:null,
      onSearch:vi.fn(),onReload:vi.fn(),onMutation:vi.fn(async()=>true),
      onClosePendingBusinessDays:vi.fn(async()=>undefined),
      onNavigate:vi.fn(),
      businessDayClosure:{businessDays:[{businessDayId:'day-1',businessDate:'2026-08-12',
        status:'awaiting_close' as const,closedTableSessions:[],blockers:[{
          tableSessionId:'table-session-1',tableCode:'VIP1',code:'PAYMENT_PENDING',count:2,
          label:'仍有待确认付款',resolution:'请先确认付款终态',
          target:{route:'/staff/payments' as const,focus:'payments' as const,
            tableSessionId:'table-session-1',tableCode:'VIP1',query:'VIP1'},
          facts:[{type:'payment' as const,id:'payment-1',reference:'PAYMENT-VIP1-0001',
            title:'付款结果待确认',status:'pending',statusLabel:'待处理',amountMinor:6800,
            quantityText:null,orderId:'order-1',orderPublicId:'ORDER-VIP1-0001',
            employeeRelationLabel:'收款发起人',relatedEmployeeName:'李艳',
            actionRoute:'/staff/payments?tableSessionId=table-session-1'}],
        }]}],closedBusinessDayCount:0,closedTableSessionCount:0,blockedTableSessionCount:1},
    }))
    const denied=render(workbench([]),['reconciliation.view'])
    expect(allowed).toContain('检查并结束')
    expect(allowed).toContain('VIP1')
    expect(allowed).toContain('请先确认付款终态')
    expect(allowed).toContain('aria-label="查看VIP1仍有待确认付款2项明细"')
    expect(allowed).toContain('付款结果待确认')
    expect(allowed).toContain('PAYMENT-VIP1-0001')
    expect(allowed).toContain('收款发起人')
    expect(allowed).toContain('李艳')
    expect(allowed).toContain('¥68.00')
    expect(allowed).toContain('打开收银与退款核对')
    expect(denied).not.toContain('检查并结束')
  })

  it('keeps exact blocker facts visible but does not pretend close-only staff can operate another module',()=>{
    const html=renderToStaticMarkup(createElement(CashierAfterSalesWorkbenchView,{
      auth:{...auth(),permissions:['business_day.close']},view:workbench([]),phase:'ready' as const,
      message:null,busyKey:null,notice:null,onSearch:vi.fn(),onReload:vi.fn(),
      onMutation:vi.fn(async()=>true),onNavigate:vi.fn(),
      businessDayClosure:{businessDays:[{businessDayId:'day-2',businessDate:'2026-08-12',
        status:'awaiting_close' as const,closedTableSessions:[],blockers:[{
          tableSessionId:'table-session-2',tableCode:'L01',code:'INVENTORY_RESERVED' as const,count:1,
          label:'库存预留',resolution:'请先释放库存预留',
          target:{route:'/staff/payments' as const,focus:'inventory' as const,
            tableSessionId:'table-session-2',tableCode:'L01',query:'L01'},
          facts:[{type:'inventory_reservation' as const,id:'inventory-hold-1',reference:'ORDER-L01-0001',
            title:'金酒库存',status:'reserved',statusLabel:'已预留',amountMinor:null,quantityText:'50 ml',
            orderId:'order-2',orderPublicId:'ORDER-L01-0001',employeeRelationLabel:'处理分派',
            relatedEmployeeName:null,actionRoute:'/staff/inventory?factId=inventory-hold-1'}],
        }]}],closedBusinessDayCount:0,closedTableSessionCount:0,blockedTableSessionCount:1},
    }))
    expect(html).toContain('金酒库存')
    expect(html).toContain('50 ml')
    expect(html).toContain('处理分派')
    expect(html).toContain('待分派')
    expect(html).toContain('请交给具备“库存与酒水上架”入口权限的同事继续处理')
    expect(html).not.toContain('打开库存核对')
  })

  it('opens a cashier blocker by exact order instead of table code or a same-route no-op',()=>{
    expect(businessDayFactNavigation({
      type:'payment',id:'payment-1',reference:'PAYMENT-VIP1-0001',title:'付款结果待确认',
      status:'pending',statusLabel:'待处理',amountMinor:6800,quantityText:null,
      orderId:'order-exact-1',orderPublicId:'ORDER-EXACT-0001',employeeRelationLabel:'收款发起人',
      relatedEmployeeName:'李艳',actionRoute:'/staff/payments?tableSessionId=old-session&factId=payment-1',
    })).toEqual({kind:'cashier_order',orderId:'order-exact-1',query:'ORDER-EXACT-0001'})
  })

  it('carries the exact non-cashier blocker fact into the target module',()=>{
    const fact={
      type:'inventory_reservation' as const,id:'inventory-hold-1',reference:'ORDER-L01-0001',
      title:'金酒库存',status:'reserved',statusLabel:'已预留',amountMinor:null,quantityText:'50 ml',
      orderId:'order-2',orderPublicId:'ORDER-L01-0001',employeeRelationLabel:'处理分派',
      relatedEmployeeName:null,actionRoute:'/staff/inventory?factId=inventory-hold-1',
    }
    expect(businessDayFactNavigation(fact)).toEqual({
      kind:'route',route:fact.actionRoute,context:{businessDayBlockerFact:fact},
    })
  })
})

function render(view: CashierWorkbenchView, permissions = auth().permissions, expandedOrderId: string | null = 'order-1'): string {
  return renderToStaticMarkup(createElement(CashierAfterSalesWorkbenchView, {
    auth: { ...auth(), permissions },
    view,
    phase: 'ready',
    message: null,
    busyKey: null,
    notice: null,
    initialExpandedOrderId: expandedOrderId,
    onSearch: vi.fn(),
    onReload: vi.fn(),
    onMutation: vi.fn(async () => true),
    onCreateOnlinePayment: vi.fn(async () => null),
  }))
}

function auth(): StaffAuthView {
  return {
    session: {
      id: 'session-1',
      employeeId,
      issuedAt: '2026-08-13T12:00:00.000Z',
      expiresAt: '2026-08-13T18:00:00.000Z',
      onlineLeaseUntil: '2026-08-13T12:02:00.000Z',
      isOnline: true,
    },
    employee: { id: employeeId, code: 'liyan', displayName: '李艳', roleCodes: ['store_manager'] },
    permissions: ['reconciliation.view', 'refund.request', 'refund.approve', 'refund.execute'],
    deniedPermissions: [],
  }
}

function workbench(payments: CashierWorkbenchPayment[]): CashierWorkbenchView {
  return {
    businessDate: '2026-08-13',
    query: 'VIP1',
    actions: {
      canInitiateOnlinePayment: true,
      canQueryOnlinePayment: true,
      onlinePaymentProvider: 'postar',
      canRecordManualCash: true,
      canRecordManualPos: true,
      canRecordManualExternal: true,
      canRequestRefund: true,
      canApproveRefund: true,
      refundApprovalLimits: { CNY: 200000 },
      canExecuteRefund: true,
      canViewReconciliation: true,
      canManageKdsException: true,
    },
    summary: {
      orderCount: 1,
      capturedPaymentCount: payments.length,
      requestedRefundCount: payments.flatMap((entry) => entry.refunds).filter((entry) => entry.status === 'requested').length,
      processingRefundCount: payments.flatMap((entry) => entry.refunds).filter((entry) => entry.status === 'processing').length,
    },
    orders: [{
      id: 'order-1',
      publicId: 'ORDER-VIP1-0001',
      tableCode: 'VIP1',
      areaId: 'area-1',
      areaName: '大厅',
      channel: 'staff_assisted',
      status: 'submitted',
      paymentStatus: 'paid',
      totalAmountMinor: 6_800,
      outstandingAmountMinor: 0,
      currency: 'CNY',
      submittedAt: '2026-08-13T12:00:00.000Z',
      createdAt: '2026-08-13T11:59:00.000Z',
      items: [{ id: 'item-1', productName: '精酿啤酒', quantity: 1, totalAmountMinor: 6_800, status: 'delivered' }],
      kdsTasks: [],
      payments,
    }],
  }
}

function closedDebtWorkbench(status: NonNullable<CashierWorkbenchView['orders'][number]['closedDebtRecovery']>['status'], payments: CashierWorkbenchPayment[] = []): CashierWorkbenchView {
  const view = workbench(payments)
  Object.assign(view.orders[0]!, {
    tableSessionStatus: 'closed', tableSessionId: 'closed-original-session', businessDate: '2026-08-12', carryover: true,
    outstandingAmountMinor: 1_000, paymentStatus: 'unpaid',
    recollectionAuthorization: { id: 'closed-auth', amountMinor: 1_000, expiresAt: '2026-08-13T12:30:00.000Z' },
    closedDebtRecovery: { status, originalBusinessDate: '2026-08-12', pendingPaymentIds: payments.filter(payment => payment.status === 'pending' || payment.status === 'created').map(payment => payment.id) },
  })
  return view
}

function payment(
  provider: CashierWorkbenchPayment['provider'],
  refunds: CashierWorkbenchRefund[],
): CashierWorkbenchPayment {
  return {
    id: `payment-${provider}`,
    publicId: `PAYMENT-${provider}`,
    provider,
    method: provider === 'cash' ? 'cash' : provider === 'physical_pos' ? 'card' : provider === 'external_manual' ? 'manual' : 'native_qr',
    providerTransactionId: `TX-${provider}`,
    providerActionState: provider === 'postar' || provider === 'wechat' ? 'consumed' : null,
    retryReleasedAt: null,
    retryReleaseReason: null,
    amountMinor: 6_800,
    currency: 'CNY',
    status: 'succeeded',
    succeededAt: '2026-08-13T12:02:00.000Z',
    createdAt: '2026-08-13T12:01:00.000Z',
    reservedRefundAmountMinor: 0,
    remainingRefundableMinor: 6_800,
    refundableItems: [{
      id: 'item-1',
      productName: '精酿啤酒',
      quantity: 1,
      totalAmountMinor: 6_800,
      status: 'delivered',
      reservedRefundAmountMinor: 0,
      remainingRefundableMinor: 6_800,
    }],
    refunds,
  }
}

function activityRegistration(
  lateSuccessPayments: NonNullable<CashierWorkbenchView['activityRegistrations']>[number]['lateSuccessPayments'],
): NonNullable<CashierWorkbenchView['activityRegistrations']>[number] {
  return {
    id: 'activity-registration-1',
    publicId: 'ACTIVITY-REGISTRATION-0001',
    activityPublicId: 'ACTIVITY-0001',
    activityTitle: '超嗨会员之夜',
    startsAt: '2026-08-13T20:00:00.000Z',
    partySize: 2,
    status: 'payment_pending',
    paymentStatus: 'pending',
    amountDueMinor: 6_800,
    paidAmountMinor: 0,
    currency: 'CNY',
    payment: null,
    lateSuccessPayments,
    recollectionAuthorization: null,
  }
}

function lateSuccessPayment(
  publicId: string,
  refundStatus: 'requested' | 'rejected' | 'failed' | 'cancelled' | 'succeeded' | null,
) {
  return {
    publicId,
    amountMinor: 6_800,
    remainingRefundableMinor: 6_800,
    currency: 'CNY',
    succeededAt: '2026-08-12T23:58:00.000Z',
    refundStatus,
  }
}

function refund(
  id: string,
  status: CashierWorkbenchRefund['status'],
  requestedByEmployeeId: string,
): CashierWorkbenchRefund {
  return {
    id,
    publicId: id.toUpperCase(),
    paymentId: 'payment-1',
    providerRefundId: null,
    amountMinor: 1_000,
    currency: 'CNY',
    status,
    providerSubmissionState: status === 'processing' ? 'submitted' : 'not_started',
    reason: '商品未出品',
    requestedByEmployeeId,
    requestedByEmployeeName: requestedByEmployeeId === employeeId ? '李艳' : 'Tom',
    approvedByEmployeeId: status === 'processing' ? employeeId : null,
    approvedByEmployeeName: status === 'processing' ? '李艳' : null,
    decisionReason: status === 'processing' ? '核对无误' : null,
    receiptReference: null,
    completedAt: null,
    createdAt: '2026-08-13T12:05:00.000Z',
    allocations: [{ orderItemId: 'item-1', amountMinor: 1_000 }],
  }
}
