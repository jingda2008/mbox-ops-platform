import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const PENDING_PAYMENT_KEY = 'mbox.pending.guest.payment.v1'
const CHECKOUT_ATTEMPT_KEY = 'mbox.pending.guest.checkout.v1'
const PENDING_GUEST_PAYMENT_ABANDONMENT_KEY = 'mbox.pending.guest.payment.abandon.v1'
function harness(platform, getOrders, submitService) {
  const file = new URL(`../${platform}/pages/order/index.js`, import.meta.url)
  const source = readFileSync(file, 'utf8')
  const tree = ts.createSourceFile(file.pathname, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const pageNode = tree.statements.find((node) => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) && node.expression.expression.getText(tree) === 'Page').expression.arguments[0]
  const names = ['handlePaymentAction','requestPaymentHandoff','confirmPaymentOutcome','restoreResolvedPayment','applyOrderPaymentState','refreshOrderPaymentState','loadActiveData']
  const methods = pageNode.properties.filter((node) => names.includes(node.name?.getText(tree)))
  const storage = new Map()
  let orderSource = getOrders
  let nativeCalls = 0, abandonCalls = 0, presents = 0
  const runtime = { getStorageSync: (key) => storage.get(key), setStorageSync: (key,value) => storage.set(key,value), removeStorageSync: (key) => storage.delete(key),
    requestPayment: () => { nativeCalls++ }, tradePay: () => { nativeCalls++ } }
  const formatModule={exports:{}}
  vm.runInNewContext(readFileSync(new URL('../'+platform+'/utils/format.js',import.meta.url),'utf8').replace(/export\s*\{([^}]*)\}/g,'module.exports = {$1}'),{module:formatModule,Date})
  const resultDeclaration=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='orderPaymentResult')
  const orderPaymentResult=resultDeclaration ? vm.runInNewContext('('+resultDeclaration.getText(tree)+')') : undefined
  const serviceCalls=[]
  const identityHelpers = platform === 'miniprogram' ? tree.statements.filter(node =>
    (ts.isFunctionDeclaration(node) && ['currentStaffPointsOwner','otherPointsMember'].includes(node.name?.text)) ||
    (ts.isVariableStatement(node) && node.declarationList.declarations.some(d => d.name.getText(tree) === 'ORIGINAL_POINTS_MEMBER'))
  ).map(node=>node.getText(tree)).join('\n') : ''
  const actions = vm.runInNewContext(`${identityHelpers}\n({${methods.map((node) => node.getText(tree)).join(',')}})`, {
    dateTime: formatModule.exports.dateTime, orderPaymentResult,
    reportCheckoutChoice:()=>{},setTimeout:fn=>queueMicrotask(fn),createServiceTask:async body=>{
      serviceCalls.push(body)
      return submitService ? submitService(body) : {data:{status:'created'}}
    },
    wx: runtime, runtime, PENDING_PAYMENT_KEY, CHECKOUT_ATTEMPT_KEY, PENDING_GUEST_PAYMENT_ABANDONMENT_KEY,
    tableSessionCacheScope: () => 'original-scope', getTableOrders: () => orderSource(),
    getMenu: async () => [], getSharedCart: async () => ({}), menuProducts: () => [], menuCategoryState: () => ({}), sharedCartView: () => [], menuRecommendations: () => [],
    isPresentableWechatJsapiAction: () => { presents++; return false },
    isPresentableAlipayTradeAction: () => { presents++; return false },
    isRetryableGuestPaymentAbandonment: () => false, randomId: () => 'unused', money: (value) => String(value),
  })
  const request = {}
  const original = { orderPublicId: 'original-order', paymentPublicId: 'original-payment', tableScope: 'original-scope', amountText: '80.00', checkoutKind: 'guest_immediate_payment' }
  const page = { ...actions, data: { pendingPayment: original, checkoutLocked: true },
    currentTableRequest: () => request, isCurrentTableRequest: (value) => value === request,
    setData(value) { Object.assign(this.data,value) },
    showMenuBeforeCart() {}, updateCart() {}, applyFilters() {}, recordOrderTiming() {}, loadOrderExtras() {}, startSharedCartPolling() {}, startMenuWindowRefresh() {}, startServicePolling() {},
    queuePendingGuestPaymentAbandonment: () => { abandonCalls++; return {} },
    executePendingGuestPaymentAbandonment: () => { abandonCalls++ },
  }
  storage.set(PENDING_PAYMENT_KEY, original)
  storage.set(CHECKOUT_ATTEMPT_KEY, { tableScope: original.tableScope })
  storage.set(PENDING_GUEST_PAYMENT_ABANDONMENT_KEY, { tableScope: original.tableScope, orderPublicId: original.orderPublicId })
  return { page, storage, request, serviceCalls, async refresh(orders) { orderSource = async () => orders; if (platform === 'miniprogram') page.applyOrderPaymentState(orders); else await page.loadActiveData(request) }, counts: () => ({ nativeCalls, abandonCalls, presents }) }
}

for (const platform of ['miniprogram','alipay-miniprogram']) {
  test(`${platform}: terminal checkout recovery never re-presents or abandons the original payment`, async () => {
    for (const terminalPaymentStatus of ['succeeded','partially_refunded','refunded','failed','closed']) {
      let reads = 0
      const state = harness(platform, async () => { reads++; return [{ publicId: 'original-order', paymentStatus: terminalPaymentStatus === 'succeeded' ? 'paid' : 'unpaid', payableAmountMinor: 0 }] })
      await state.page.handlePaymentAction({ status: 'resolved', terminalPaymentStatus, payload: null })
      assert.equal(reads, 1)
      assert.deepEqual(state.counts(), { nativeCalls: 0, abandonCalls: 0, presents: 0 })
      assert.equal(state.page.data.pendingPayment.orderPublicId, 'original-order')
      assert.equal(state.page.data.pendingPayment.paymentPublicId, 'original-payment')
      assert.equal(state.page.data.pendingPayment.canContinue, false)
      assert.equal(state.page.data.checkoutLocked, false)
      assert.equal(state.storage.has(CHECKOUT_ATTEMPT_KEY), false)
      assert.equal(state.storage.has(PENDING_GUEST_PAYMENT_ABANDONMENT_KEY), false)
      assert.equal(state.page.data.paymentResult.canRetry, false)
      assert.doesNotMatch(state.page.data.paymentResult.copy, /没有发起扣款|重新选购|重新付款/)
      await state.refresh([{ publicId: 'original-order', paymentStatus: 'refunded', payableAmountMinor: 0 }])
      assert.equal(state.page.data.paymentResult.title, platform === 'miniprogram' ? '本单已退款' : '原订单账单已更新')
    }
  })

  test(`${platform}: failed or missing original-order readback retains durable recovery`, async () => {
    for (const getOrders of [async () => { throw new Error('offline') }, async () => [], async () => [{ publicId: 'other-order' }]]) {
      const state = harness(platform,getOrders)
      await state.page.handlePaymentAction({ status: 'resolved', terminalPaymentStatus: 'succeeded', payload: null })
      assert.equal(state.storage.get(PENDING_PAYMENT_KEY).orderPublicId, 'original-order')
      assert.equal(state.storage.get(PENDING_PAYMENT_KEY).paymentPresentationState, 'resolved')
      assert.match(state.page.data.paymentResult.copy, /恢复信息已保留/)
      assert.equal(state.page.data.paymentResult.canRetry, false)
      assert.equal(state.page.data.paymentStateReady, false)
      await state.refresh([])
      assert.equal(state.storage.get(PENDING_PAYMENT_KEY).orderPublicId, 'original-order')
      assert.equal(state.page.data.pendingPayment.canContinue, false)
      assert.deepEqual(state.counts(), { nativeCalls: 0, abandonCalls: 0, presents: 0 })
    }
  })

  test(`${platform}: late recovery response cannot overwrite another table`, async () => {
    let resolve
    const state = harness(platform, () => new Promise((done) => { resolve = done }))
    const result = state.page.handlePaymentAction({ status: 'resolved', terminalPaymentStatus: 'succeeded', payload: null })
    state.page.isCurrentTableRequest = () => false
    state.page.data.paymentResult = { title: 'new-table' }
    resolve([{ publicId: 'original-order', paymentStatus: 'paid', payableAmountMinor: 0 }])
    await result
    assert.equal(state.page.data.paymentResult.title, 'new-table')
  })
}

test('WeChat bill refresh and payment return distinguish review, partial payment, refund, cancellation and paid fulfillment', async () => {
  for (const [status,paymentStatus,paymentAccess,released,title,retained] of [
    ['submitted','unpaid','status_review',null,'款项待核对',true],
    ['submitted','partially_paid','available',null,'本单已部分收款',true],
    ['submitted','partially_refunded','not_required',null,'本单已部分退款',false],
    ['submitted','refunded','not_required',null,'本单已退款',false],
    ['cancelled','unpaid','not_required',null,'原订单已取消',false],
    ['submitted','paid','not_required',null,'付款成功',false],
    ['submitted','paid','not_required','2026-12-03T12:01:00Z','付款成功',false],
  ]) {
    const bill={publicId:'original-order',isMine:true,status,paymentStatus,paymentAccess,payableAmountMinor:0,productionReleasedAt:released}
    for (const mode of ['refresh','return']) {
      const state=harness('miniprogram',async()=>[bill])
      if (mode==='refresh') await state.refresh([bill])
      else await state.page.confirmPaymentOutcome(state.page.data.pendingPayment,state.request)
      assert.equal(state.page.data.paymentResult.title,title)
      assert.equal(state.storage.has(PENDING_PAYMENT_KEY),retained)
      assert.equal(state.page.data.paymentResult.copy.includes('已放行出品'),Boolean(released))
      assert.equal(state.counts().nativeCalls,0)
    }
  }
})

test('WeChat network refusal hands the original order to staff once on two taps', async()=>{
  const state=harness('miniprogram',async()=>[])
  await state.page.handlePaymentAction({status:'failed',failureCode:'network_rejected'},state.request)
  await Promise.all([state.page.requestPaymentHandoff(),state.page.requestPaymentHandoff()])
  assert.deepEqual(JSON.parse(JSON.stringify(state.serviceCalls)),[{requestType:'call_staff',relatedOrderPublicId:'original-order'}])
  assert.equal(state.page.data.paymentResult.title,'已请店员收款')
  assert.equal(state.storage.get(PENDING_PAYMENT_KEY).handoffRequested,true)
  assert.equal(state.counts().nativeCalls,0)
})

test('a settled zero-price order is distinct from a missing or withheld collectible balance', async()=>{
  const state=harness('miniprogram',async()=>[])
  const original={publicId:'original-order',status:'submitted',paymentStatus:'unpaid',paymentAccess:'not_required'}
  await state.refresh([original])
  assert.equal(state.storage.has(PENDING_PAYMENT_KEY),true)
  await state.refresh([{...original,payableAmountMinor:0,totalAmountMinor:0}])
  assert.equal(state.page.data.paymentResult.title,'本单无需付款')
  assert.equal(state.storage.has(PENDING_PAYMENT_KEY),false)
})

test('a late cashier handoff acknowledgement keeps a newer paid result and cannot recreate the pending order', async () => {
  let accept
  const handoff = new Promise(resolve => { accept = resolve })
  const state = harness('miniprogram', async () => [], () => handoff)
  await state.page.handlePaymentAction({ status:'failed', failureCode:'network_rejected' },state.request)
  const sending = state.page.requestPaymentHandoff()
  await state.refresh([{publicId:'original-order',isMine:true,status:'confirmed',paymentStatus:'paid',payableAmountMinor:0}])
  accept({data:{status:'created'}})
  await sending
  assert.equal(state.page.data.paymentResult.title,'付款成功')
  assert.equal(state.storage.has(PENDING_PAYMENT_KEY),false)
  assert.equal(state.counts().nativeCalls,0)
})

test('WeChat readback shows a partial goods refund on a settled order and respects a later recollection', async () => {
  const order = { publicId: 'original-order', status: 'submitted', paymentStatus: 'paid',
    payableAmountMinor: 0, totalAmountMinor: 45000, refundedAmountMinor: 26400 }
  for (const [netCollectedMinor, title] of [[18600, '本单已部分退款'], [45000, '付款成功']]) {
    const state = harness('miniprogram', async () => [])
    await state.refresh([{ ...order, netCollectedMinor }])
    assert.equal(state.page.data.paymentResult.title, title)
    assert.equal(state.counts().nativeCalls, 0)
  }
})
