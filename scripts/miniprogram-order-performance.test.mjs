import assert from 'node:assert/strict'
import test from 'node:test'
import {createOrderPage, deferred, sleep} from './test-support/order-performance-harness.mjs'

for(const platform of ['miniprogram','alipay-miniprogram']) {
 test(`${platform}: stalled optional content and images do not block menu, adding or authority submit`,async()=>{
  const never=()=>new Promise(()=>{})
  const h=createOrderPage({platform,overrides:{getTodayPerformances:never,getMiniBootstrap:never,getCustomerBenefits:never,getRecommendationConfiguration:never,getWechatNotificationPrompt:never,getAlipayNotificationPrompt:never,getServiceRequests:never}})
  try{
   await Promise.race([h.page.preparePage(),sleep(200).then(()=>{throw Error('core blocked')})])
   assert.equal(h.page.data.orderReady,true);assert.equal(h.page.data.visibleProducts.length,180)
   await h.page.addProduct({currentTarget:{dataset:{id:'p-0'}}})
   assert.equal(h.page.data.cartCount,1);assert.equal(h.page.data.cartTotal,'¥8.00')
   await h.page.submitOrder(null,false)
   assert.equal(h.state.calls.filter(x=>x==='submit').length,1)
  }finally{h.dispose()}
 })
 test(`${platform}: menu is visible before cart but cannot mutate until cart is confirmed`,{timeout:5000},async()=>{
  const cart=deferred();const h=createOrderPage({platform,delays:{identity:40,menu:40},overrides:{getSharedCart:()=>cart.promise}})
  const visible=deferred(),setData=h.page.setData
  h.page.setData=(patch,callback)=>{setData(patch,callback);if(patch.loading===false)visible.resolve()}
  // This is a response-ordering invariant, not a 20ms host-performance budget.
  // Keep the cart pending until the actual menu render has been observed.
  try{const load=h.page.preparePage();await visible.promise;assert.equal(h.page.data.loading,false);assert.equal(h.page.data.visibleProducts.length,180);assert.equal(h.page.data.orderReady,false)
   await h.page.addProduct({currentTarget:{dataset:{id:'p-0'}}});assert.equal(h.state.calls.includes('add'),false)
   cart.resolve(h.state.cart);await load;assert.equal(h.page.data.orderReady,true)
  }finally{h.dispose()}
 })
 test(`${platform}: old table menu and optional responses cannot replace a new scan`,async()=>{
  const old=deferred();const optional=deferred();let n=0;const h=createOrderPage({platform,overrides:{getMenu:()=>++n===1?old.promise:Promise.resolve([{productId:'new',name:'新桌商品',amountMinor:800,available:true}]),getTodayPerformances:()=>optional.promise}})
  try{const a=h.page.preparePage();await sleep(10);h.state.session={tableCode:'B02',tableToken:'test-b',cartScope:'scope-b',scanNonce:'scan-b'};await h.page.preparePage();old.resolve([{productId:'old',name:'旧商品'}]);optional.resolve(null);await a;await sleep(5);assert.equal(h.page.data.table.code,'B02');assert.equal(h.page.data.products[0].productId,'new')
  }finally{h.dispose()}
 })
 test(`${platform}: image failures preserve all products, searchable last item, price and valid writes`,async()=>{
  const h=createOrderPage({platform});try{await h.page.preparePage();let event={type:'error',currentTarget:{dataset:{id:'p-0',imageIndex:0,loadGeneration:h.page.data.menuImageGeneration}}};h.page.productImageFailed(event);h.page.productImageFailed(event)
   assert.equal(h.page.data.products.length,180);h.page.onSearchInput({detail:{value:'最后一款'}});assert.equal(h.page.data.visibleProducts.length,1);assert.equal(h.page.data.visibleProducts[0].productId,'p-179')
   await h.page.addProduct({currentTarget:{dataset:{id:'p-179'}}});assert.equal(h.page.data.cartCount,1)
  }finally{h.dispose()}
 })
 test(`${platform}: delayed old-table image errors do not alter the new menu`,async()=>{
  const h=createOrderPage({platform});try{await h.page.preparePage();const old=h.page.data.menuImageGeneration;h.state.session={tableCode:'B02',tableToken:'test-b',cartScope:'scope-b',scanNonce:'scan-b'};await h.page.preparePage();const before=h.page.data.products[0].listImageUrl
   h.page.productImageFailed({type:'error',currentTarget:{dataset:{id:'p-0',imageIndex:0,loadGeneration:old}}});assert.equal(h.page.data.products[0].listImageUrl,before);assert.equal(Boolean(h.page.data.products[0].imageFailed),false)
  }finally{h.dispose()}
 })
 test(`${platform}: failed bill read permits selection but blocks new payment until recovery`,async()=>{
  const h=createOrderPage({platform,overrides:{getTableOrders:async()=>{throw Error('offline')}}});try{await h.page.preparePage();assert.equal(h.page.data.orderReady,true);await h.page.addProduct({currentTarget:{dataset:{id:'p-0'}}});await h.page.submitOrder(null,false);assert.equal(h.state.calls.includes('submit'),false);assert.equal(h.page.data.cartCount,1)
  }finally{h.dispose()}
 })
 test(`${platform}: failed optional module retries alone without reloading cart`,async()=>{
  let calls=0;const h=createOrderPage({platform,overrides:{getTodayPerformances:async()=>{if(!calls++)throw Error('temporary');return null}}});try{await h.page.preparePage();await h.page.orderExtrasPending;assert.ok(h.page.data.performanceError);const cartReads=h.state.calls.filter(x=>x==='cart').length;await h.page.retryPerformance();assert.equal(h.page.data.performanceError,'');assert.equal(h.state.calls.filter(x=>x==='cart').length,cartReads)
  }finally{h.dispose()}
 })
 test(`${platform}: disabled recommendations stay quiet while normal ordering remains usable`,async()=>{
  let calls=0,sends=0;const h=createOrderPage({platform,overrides:{getRecommendationConfiguration:async()=>{calls++;throw Object.assign(new Error('disabled'),{code:'RECOMMENDATION_FEATURE_NOT_ENABLED'})},recommendExperience:async()=>{sends++;return {recommendations:[]}}}})
  try{
   await h.page.preparePage();await h.page.orderExtrasPending
   assert.equal(h.page.recommendationFeatureDisabled,true);assert.equal(Boolean(h.page.orderExtraErrors.recommendation),false)
   await h.page.onRecommend();await h.page.recommend('shake')
   assert.equal(calls,1);assert.equal(sends,0);assert.equal(h.page.data.orderReady,true)
   await h.page.addProduct({currentTarget:{dataset:{id:'p-0'}}});assert.equal(h.page.data.cartCount,1)
  }finally{h.dispose()}
 })
 test(`${platform}: recommendation configuration retries without reloading essential data`,async()=>{
  let n=0;const h=createOrderPage({platform,overrides:{getRecommendationConfiguration:async()=>{if(!n++)throw Error('temporary');return {inputConfiguration:{version:1,questions:[]}}}}});try{await h.page.preparePage();await h.page.orderExtrasPending;assert.equal(h.page.orderExtraErrors.recommendation,true);const reads=h.state.calls.filter(x=>['menu','cart','orders'].includes(x)).length;await h.page.onRecommend();assert.equal(Boolean(h.page.orderExtraErrors.recommendation),false);assert.equal(h.state.calls.filter(x=>['menu','cart','orders'].includes(x)).length,reads)}finally{h.dispose()}
 })
 test(`${platform}: uncompleted first-screen images count as failures without storing identifiers in statistics`,async()=>{
  const h=createOrderPage({platform});try{await h.page.preparePage();h.page.menuDisplayStartedAt=Date.now()-15001;const result=h.page.getOrderPerformance();assert.equal(result.first_screen_image.count,4);assert.equal(result.first_screen_image.failureRate,1);assert.equal(result.first_screen_image.p95Ms,null);assert.equal(h.page.getOrderPerformance().first_screen_image.count,4);assert.doesNotMatch(JSON.stringify(result),/p-0|test-qr|example\.test/)}finally{h.dispose()}
 })
 test(`${platform}: diagnostics are bounded numerical summaries without customer or table identifiers`,()=>{
  const h=createOrderPage({platform});try{for(let i=0;i<100;i++)h.page.recordOrderTiming('add',Date.now(),i%3!==0);h.page.recordOrderTiming('test-private-id',Date.now(),true);const s=h.page.getOrderPerformance();assert.equal(s.add.count,60);assert.equal(s.add.failures,20);assert.deepEqual(Object.keys(s),['add']);assert.doesNotMatch(JSON.stringify(s),/table|customer|test-qr|product/)}finally{h.dispose()}
 })
}

test('Alipay retains its real payment-disabled guard while menu and selection remain available',async()=>{
 const h=createOrderPage({platform:'alipay-miniprogram',alipayPaymentEnabled:false});try{await h.page.preparePage();await h.page.addProduct({currentTarget:{dataset:{id:'p-0'}}});assert.equal(h.page.data.cartCount,1);await h.page.submitOrder(null,false);assert.equal(h.state.calls.includes('submit'),false);assert.match(h.page.data.error,/支付宝在线支付后端适配尚未接通/)}finally{h.dispose()}
})

// Hold the bill promise unresolved: a rejected request alone cannot reproduce SYS-211.
async function prepareWechatWithoutBill(h) {
  await Promise.race([
    h.page.preparePage(),
    sleep(200).then(() => { throw new Error('selection is still waiting for the table bill') }),
  ])
}
const addFirstProduct = h => h.page.addProduct({ currentTarget: { dataset: { id: 'p-0' } } })
const paymentKey = 'mbox.pending.guest.payment.v1'
const checkoutKey = 'mbox.pending.guest.checkout.v1'
const paymentScope = h => `${h.state.session.tableToken}:${h.state.session.cartScope}`
const pendingOrder = (publicId, extra = {}) => ({
  publicId, isMine: true, channel: 'guest_qr', payableAmountMinor: 800,
  paymentStatus: 'pending', paymentAccess: 'status_review', ...extra,
})

test('WeChat SYS-211: slow bill permits adding; concurrent submit reuses the read and sends one checkout', async () => {
  const bill = deferred()
  const checkout = deferred()
  let reads = 0
  const h = createOrderPage({ overrides: {
    getTableOrders: () => { reads++; return bill.promise },
    checkoutSharedCart: async () => { h.state.calls.push('submit'); return checkout.promise },
  } })
  try {
    await prepareWechatWithoutBill(h)
    assert.equal(h.page.data.orderReady, true)
    assert.equal(h.page.data.paymentStateReady, false)
    await addFirstProduct(h)
    assert.equal(h.page.data.cartCount, 1)
    const first = h.page.submitOrder(null, false)
    const second = h.page.submitOrder(null, false)
    await sleep(0)
    assert.equal(reads, 1)
    assert.equal(h.state.calls.includes('submit'), false)
    bill.resolve([])
    await sleep(0)
    assert.equal(h.state.calls.filter(x => x === 'submit').length, 1)
    checkout.resolve({ data: { order: { publicId: 'new-checkout' }, settlement: { payableAmountMinor: 800 }, sharedCart: { generation: 2, version: 0, lines: [] } } })
    await Promise.all([first, second])
    assert.equal(h.state.calls.filter(x => x === 'submit').length, 1)
  } finally { h.dispose() }
})

test('WeChat SYS-211: delayed bill failure preserves cart and checkout retries after payment recovery', async () => {
  const bill = deferred()
  let recovered = false
  const h = createOrderPage({ overrides: { getTableOrders: () => recovered ? Promise.resolve([]) : bill.promise } })
  try {
    await prepareWechatWithoutBill(h)
    await addFirstProduct(h)
    const submit = h.page.submitOrder(null, false)
    bill.reject(new Error('timeout'))
    await submit
    assert.equal(h.page.data.paymentStateReady, false)
    assert.equal(h.page.data.cartCount, 1)
    assert.equal(h.state.calls.includes('submit'), false)
    assert.match(h.page.data.error, /付款状态暂未确认/)
    recovered = true
    await h.page.submitOrder(null, false)
    assert.equal(h.state.calls.filter(x => x === 'submit').length, 1)
  } finally { h.dispose() }
})

for (const reload of ['new table', 'same table']) {
  test(`WeChat SYS-211: late bill from ${reload} reload cannot overwrite current payment or cart`, async () => {
    const oldBill = deferred()
    let reads = 0
    const h = createOrderPage({ overrides: { getTableOrders: () => ++reads === 1 ? oldBill.promise : Promise.resolve([pendingOrder('current-order')]) } })
    try {
      await prepareWechatWithoutBill(h)
      const oldRead = h.page.orderPaymentRead.promise
      if (reload === 'new table') h.state.session = { tableCode: 'B02', tableToken: 'test-b', cartScope: 'scope-b', scanNonce: 'scan-b' }
      await h.page.preparePage()
      if (h.page.orderPaymentRead) await h.page.orderPaymentRead.promise
      await addFirstProduct(h)
      oldBill.resolve([pendingOrder('old-order')])
      await oldRead
      assert.equal(h.page.data.pendingPayment.orderPublicId, 'current-order')
      assert.equal(h.page.data.cartCount, 1)
      assert.equal(h.page.data.paymentStateReady, true)
    } finally { h.dispose() }
  })
}

test('WeChat SYS-211: a confirmed old bill does not authorize checkout during a new table load', async () => {
  const bill = deferred()
  let reads = 0
  const h = createOrderPage({ overrides: { getTableOrders: () => ++reads === 1 ? Promise.resolve([]) : bill.promise } })
  try {
    await h.page.preparePage()
    if (h.page.orderPaymentRead) await h.page.orderPaymentRead.promise
    assert.equal(h.page.data.paymentStateReady, true)
    h.state.session = { tableCode: 'B02', tableToken: 'test-b', cartScope: 'scope-b', scanNonce: 'scan-b' }
    await prepareWechatWithoutBill(h)
    assert.equal(h.page.data.paymentStateReady, false)
    await addFirstProduct(h)
    const submit = h.page.submitOrder(null, false)
    await sleep(0)
    assert.equal(h.state.calls.includes('submit'), false)
    bill.reject(new Error('timeout'))
    await submit
    assert.equal(h.state.calls.includes('submit'), false)
  } finally { h.dispose() }
})

for (const access of ['payment_in_progress', 'status_review']) {
  test(`WeChat SYS-211: delayed ${access} restores own payment without losing new cart items`, async () => {
    const bill = deferred()
    const h = createOrderPage({ overrides: { getTableOrders: () => bill.promise } })
    try {
      const stored = { orderPublicId: 'own-order', tableScope: paymentScope(h), amountText: '¥8.00', paymentPresentationState: 'result_unknown' }
      h.state.storage.set(paymentKey, stored)
      await prepareWechatWithoutBill(h)
      const read = h.page.orderPaymentRead.promise
      assert.equal(h.state.storage.get(paymentKey), stored)
      assert.equal(h.page.data.pendingPayment.canContinue, false)
      await addFirstProduct(h)
      bill.resolve([pendingOrder('neighbor-order', { isMine: false }), pendingOrder('own-order', { paymentAccess: access })])
      await read
      assert.equal(h.page.data.pendingPayment.orderPublicId, 'own-order')
      assert.equal(h.page.data.pendingPayment.canContinue, false)
      assert.equal(h.page.data.cartCount, 1)
      assert.equal(h.page.data.cartVersion, 1)
    } finally { h.dispose() }
  })
}

test('WeChat SYS-211: delayed paid result clears recovery only after confirmation and retains selection', async () => {
  const bill = deferred()
  const h = createOrderPage({ overrides: { getTableOrders: () => bill.promise } })
  try {
    h.state.storage.set(paymentKey, { orderPublicId: 'paid-order', tableScope: paymentScope(h), amountText: '¥8.00' })
    await prepareWechatWithoutBill(h)
    const read = h.page.orderPaymentRead.promise
    assert.ok(h.state.storage.has(paymentKey))
    await addFirstProduct(h)
    bill.resolve([pendingOrder('paid-order', { paymentStatus: 'paid', paymentAccess: 'not_required', payableAmountMinor: 0 })])
    await read
    assert.equal(h.state.storage.has(paymentKey), false)
    assert.equal(h.page.data.pendingPayment, null)
    assert.equal(h.page.data.paymentResult.kind, 'success')
    assert.equal(h.page.data.cartCount, 1)
  } finally { h.dispose() }
})

test('WeChat SYS-211: checkout recovery keeps its idempotency key and a late empty bill cannot erase the new payment', async () => {
  const bill = deferred()
  const keys = []
  const h = createOrderPage({ overrides: {
    getTableOrders: () => bill.promise,
    checkoutSharedCart: async (_input, key) => {
      keys.push(key)
      return { data: { order: { publicId: 'test-order' }, settlement: { payableAmountMinor: 800 }, sharedCart: { generation: 2, version: 0, lines: [] } } }
    },
  } })
  try {
    const attempt = { expectedGeneration: 1, expectedVersion: 0, tableScope: paymentScope(h), idempotencyKey: 'original-checkout-attempt' }
    h.state.storage.set(checkoutKey, attempt)
    await prepareWechatWithoutBill(h)
    const read = h.page.orderPaymentRead.promise
    assert.equal(h.page.data.checkoutLocked, true)
    await h.page.retryCheckout()
    assert.deepEqual(keys, ['original-checkout-attempt'])
    const pending = h.state.storage.get(paymentKey)
    assert.equal(pending.orderPublicId, 'test-order')
    bill.resolve([])
    await read
    assert.equal(h.state.storage.get(paymentKey), pending)
    assert.equal(h.page.data.pendingPayment.orderPublicId, 'test-order')
  } finally { h.dispose() }
})

test('WeChat SYS-211: frozen cart remains read only while bill is pending', async () => {
  const bill = deferred()
  const h = createOrderPage({ overrides: { getTableOrders: () => bill.promise } })
  h.state.cart.guestWritesFrozen = true
  try {
    await prepareWechatWithoutBill(h)
    await addFirstProduct(h)
    assert.equal(h.page.data.cartWritesFrozen, true)
    assert.equal(h.state.calls.includes('add'), false)
  } finally { h.dispose() }
})

test('WeChat SYS-211: a failed cart read cannot be unlocked by a successful bill', async () => {
  const bill = deferred()
  const h = createOrderPage({ overrides: { getTableOrders: () => bill.promise, getSharedCart: async () => { throw new Error('cart unavailable') } } })
  try {
    await h.page.preparePage()
    bill.resolve([])
    await sleep(0)
    await addFirstProduct(h)
    assert.equal(h.page.data.orderReady, false)
    assert.equal(h.state.calls.includes('add'), false)
  } finally { h.dispose() }
})

test('WeChat SYS-211: leaving the page discards a late bill response', async () => {
  const bill = deferred()
  const h = createOrderPage({ overrides: { getTableOrders: () => bill.promise } })
  try {
    await prepareWechatWithoutBill(h)
    const read = h.page.orderPaymentRead.promise
    h.page.onHide()
    bill.resolve([pendingOrder('hidden-page-order')])
    await read
    assert.equal(h.page.data.paymentStateReady, false)
    assert.equal(h.page.data.pendingPayment, null)
  } finally { h.dispose() }
})

test('WeChat scans keep the rendered menu when the shared cart arrives', async () => {
  const cart = deferred()
  const visible = deferred()
  let pointsReads = 0
  const h = createOrderPage({overrides: {
    getSharedCart: () => cart.promise,
    getTabPoints: async () => { pointsReads++; return [{id:'my-pending-tab'}] },
    getTableTicketOffers: async () => [],
  }})
  const setData = h.page.setData
  let catalogWrites = 0, renderedLists = 0
  h.page.setData = (patch, callback) => {
    setData(patch, callback)
    if (patch.products) catalogWrites++
    if (patch.visibleProducts?.length) { renderedLists++; visible.resolve() }
  }
  try {
    const load = h.page.onShow()
    await visible.promise
    assert.equal(h.page.data.orderReady, false)
    assert.equal(pointsReads, 1)
    assert.equal(h.page.data.tabPoints[0].id, 'my-pending-tab')
    assert.ok(h.state.configReads < 10, 'image URL construction must not read runtime settings for each menu item')
    h.page.onSearchInput({detail: {value: '最后一款'}})
    const product = h.page.data.visibleProducts[0]
    h.page.productImageFailed({type: 'error', currentTarget: {dataset: {
      id: product.productId, imageIndex: 0, loadGeneration: h.page.data.menuImageGeneration,
    }}})
    assert.equal(catalogWrites, 0)
    const beforeCart = renderedLists
    assert.ok(beforeCart > 0)
    cart.resolve(h.state.cart)
    await load
    assert.equal(catalogWrites, 0)
    assert.equal(renderedLists, beforeCart, 'cart settlement must not resend the displayed menu')
    assert.equal(h.page.data.visibleProducts.length, 1)
    assert.equal(h.page.data.visibleProducts[0].listImageUrl, product.imageUrl)
    assert.equal(h.page.data.orderReady, true)
    assert.equal(pointsReads, 1)
    const timing = h.page.getOrderPerformance()
    for (const stage of ['table_session', 'menu_read', 'cart_read', 'ready']) {
      assert.equal(timing[stage].count, 1)
      assert.equal(timing[stage].failures, 0)
    }
    await h.page.addProduct({currentTarget: {dataset: {id: product.productId}}})
    assert.equal(h.page.data.cartCount, 1)
  } finally { h.dispose() }
})

test('WeChat slow old-tab points do not block adding and a late read cannot replace a refreshed or hidden list', async () => {
  const pending = [deferred(), deferred(), deferred()]
  let reads = 0
  const h = createOrderPage({overrides: {
    getTabPoints: () => pending[reads++].promise,
    getTableTicketOffers: async () => [],
    getAssistedPointsProposal: async () => null,
  }})
  try {
    await h.page.onShow()
    await addFirstProduct(h)
    assert.equal(h.page.data.cartCount, 1)
    assert.equal(reads, 1)
    const refresh = h.page.readTabPoints({})
    pending[1].resolve([{id:'current'}])
    await refresh
    pending[0].resolve([{id:'old'}])
    await sleep(0)
    assert.equal(h.page.data.tabPoints[0].id, 'current')
    const late = h.page.readTabPoints({})
    h.page.onHide()
    pending[2].resolve([{id:'late'}])
    await late
    assert.equal(h.page.data.tabPoints.length, 0)
  } finally { h.dispose() }
})

test('WeChat table lineup uses the business date and renders while the shared cart is pending', {timeout: 5000}, async () => {
  const cart = deferred()
  const rendered = deferred()
  const lateShow = {id: 'late', performerStageName: '午夜场', startsAt: '2026-12-01T00:10:00+08:00', endsAt: '2026-12-01T01:15:00+08:00'}
  let dailyView = {localDate: '2026-11-30', current: null, next: lateShow, schedules: [lateShow]}
  const scopes = []
  const h = createOrderPage({overrides: {
    getSharedCart: () => cart.promise,
    getTodayPerformances: async options => { scopes.push(options.atTable); return dailyView },
  }})
  const setData = h.page.setData
  h.page.setData = (patch, callback) => {
    setData(patch, callback)
    if (patch.performance?.state) rendered.resolve()
  }
  try {
    const load = h.page.preparePage()
    await rendered.promise
    assert.equal(h.page.data.orderReady, false)
    assert.deepEqual(scopes, [true])
    const late = {id: 'late', name: '午夜场', startTime: '00:10', endTime: '01:15', startsNextDay: true, crossesMidnight: false}
    assert.deepEqual(structuredClone(h.page.data.performance.featured), late)
    assert.deepEqual(structuredClone(h.page.data.performance.lineup), [late])
    assert.equal(h.page.data.performance.dateLabel, '12/01')
    assert.equal(h.page.data.performance.state, '下一场')
    assert.equal(h.page.data.lineupExpanded, false)
    h.page.toggleLineup()
    assert.equal(h.page.data.lineupExpanded, true)
    h.page.toggleLineup()
    assert.equal(h.page.data.lineupExpanded, false)
    cart.resolve(h.state.cart)
    await load
    const liveShow = {id: 'live', performerStageName: '现场爵士', startsAt: '2026-11-30T23:20:00+08:00', endsAt: '2026-12-01T00:05:00+08:00'}
    dailyView = {...dailyView, current: liveShow, schedules: [liveShow, lateShow]}
    await h.page.retryPerformance()
    assert.equal(h.page.data.performance.state, '正在演出')
    assert.deepEqual(structuredClone(h.page.data.performance.featured), {
      id: 'live', name: '现场爵士', startTime: '23:20', endTime: '00:05', startsNextDay: false, crossesMidnight: true,
    })
    dailyView = {...dailyView, current: null, phase: 'between'}
    await h.page.retryPerformance()
    assert.equal(h.page.data.performance.state, '下一场')
    assert.deepEqual(structuredClone(h.page.data.performance.featured), late)
    dailyView = {...dailyView, current: null, next: null}
    await h.page.retryPerformance()
    assert.equal(h.page.data.performance.state, '本晚已结束')
    assert.equal(h.page.data.performance.featured, null)
    assert.deepEqual(structuredClone(h.page.data.performance.lineup).at(-1), late)
    dailyView = {...dailyView, schedules: []}
    await h.page.retryPerformance()
    assert.equal(h.page.data.performance.state, '暂无演出安排')
  } finally { h.dispose() }
})

test('WeChat drops the finished performer at the boundary and reads the next business day only after the final show', {timeout: 5000}, async () => {
  const ended = {id: 'last', performerStageName: '末场艺人', startsAt: '2026-11-30T23:45:00+08:00', endsAt: '2026-12-01T00:30:00+08:00'}
  const upcoming = {id: 'next', performerStageName: '下一位艺人', startsAt: '2026-12-01T20:30:00+08:00', endsAt: '2026-12-01T21:15:00+08:00'}
  const nextReadStarted = deferred()
  const nextDay = deferred()
  let todayReads = 0
  const h = createOrderPage({overrides: {
    getTodayPerformances: async () => {
      const first = todayReads++ === 0
      return {localDate: '2026-11-30', phase: first ? 'live' : 'ended', current: first ? ended : null, next: null, remainingSeconds: first ? 0 : null, schedules: [ended]}
    },
    getReservationPerformances: async date => {nextReadStarted.resolve(date); return nextDay.promise},
  }})
  try {
    await h.page.preparePage()
    await h.page.orderExtrasPending
    assert.equal(h.page.data.performance.featured.name, '末场艺人')
    const nextVisible = deferred()
    const setData = h.page.setData
    h.page.setData = (patch, callback) => {
      setData(patch, callback)
      if (patch.performance?.featured?.id === upcoming.id) nextVisible.resolve()
    }
    assert.equal(await nextReadStarted.promise, '2026-12-01')
    assert.equal(h.page.data.performance.state, '本晚已结束')
    assert.equal(h.page.data.performance.featured, null)
    nextDay.resolve({localDate: '2026-12-01', phase: 'upcoming', current: null, next: upcoming, startsInSeconds: 72000, schedules: [upcoming]})
    await nextVisible.promise
    assert.equal(h.page.data.performance.dateLabel, '12/01')
    assert.equal(h.page.data.performance.featured.name, '下一位艺人')
    assert.equal(h.page.data.lineupExpanded, false)
    assert.equal(todayReads, 2)
  } finally { h.dispose() }
})

test('WeChat previews menu rows before the next page, preserves search and waits for confirmed cart before adding', async () => {
  const preview = deferred(), rest = deferred(), cart = deferred()
  const h = createOrderPage({ overrides: {
    getMenu: ({ onFirstPage }) => {
      onFirstPage(h.menu.slice(0, 100))
      preview.resolve()
      return rest.promise
    },
    getSharedCart: () => cart.promise,
  } })
  try {
    const loading = h.page.preparePage()
    await preview.promise
    assert.equal(h.page.data.menuLoadingMore, true)
    assert.equal(h.page.data.visibleProducts.length, 100)
    assert.equal(h.page.data.orderReady, false)
    await h.page.addProduct({ currentTarget: { dataset: { id: 'p-0' } } })
    assert.equal(h.state.calls.includes('add'), false)
    const generation = h.page.data.menuImageGeneration
    h.page.productImageFailed({type: 'error', currentTarget: {dataset: {id: 'p-0', imageIndex: 0, loadGeneration: generation}}})
    const thumbnail = h.page.data.products[0].listImageUrl
    assert.equal(thumbnail, h.page.data.products[0].imageUrl)
    h.page.onSearchInput({ detail: { value: '最后一款' } })
    assert.equal(h.page.data.visibleProducts.length, 0)
    const last = h.menu[h.menu.length - 1]
    rest.resolve(h.menu.map(p => p === last ? { ...p, available: false } : p))
    await Promise.resolve()
    cart.resolve(h.state.cart)
    await loading
    assert.equal(h.page.data.menuLoadingMore, false)
    assert.equal(h.page.data.products[0].listImageUrl, thumbnail)
    assert.equal(h.page.data.menuImageGeneration, generation)
    assert.equal(h.page.data.visibleProducts[0].productId, last.productId)
    assert.equal(h.page.data.orderReady, true)
    await h.page.addProduct({ currentTarget: { dataset: { id: last.productId } } })
    assert.equal(h.state.calls.includes('add'), false)
    await h.page.addProduct({ currentTarget: { dataset: { id: 'p-0' } } })
    assert.equal(h.page.data.cartCount, 1)
  } finally { h.dispose() }
})

test('WeChat discards incomplete menu previews on failure in browse and active sessions', async () => {
  for (const browse of [true, false]) {
    let previewShown = false
    const route = browse ? 'getPublicMenu' : 'getMenu'
    const h = createOrderPage({ overrides: { [route]: async ({ onFirstPage }) => {
      onFirstPage(h.menu.slice(0, 100))
      previewShown = h.page.data.menuLoadingMore && h.page.data.visibleProducts.length === 100
      h.page.openProductDetail({ currentTarget: { dataset: { id: 'p-0' } } })
      throw Object.assign(new Error('menu changed'), { code: 'MENU_CATALOG_CHANGED' })
    } } })
    try {
      if (browse) h.state.session = {}
      await h.page.preparePage()
      assert.equal(previewShown, true)
      assert.equal(h.page.data.menuLoadingMore, false)
      assert.equal(h.page.data.orderReady, false)
      assert.equal(h.page.data.browseCatalogLoaded, false)
      assert.equal(h.page.data.visibleProducts.length, 0)
      assert.equal(h.page.data.detailProduct, null)
      assert.ok(h.page.data.error)
    } finally { h.dispose() }
  }
})

test('WeChat ignores late table menu pages after an expired cart switches to public prices', async () => {
  const preview = deferred(), rest = deferred(), cart = deferred()
  const product = { productId: 'same', name: '商品', amountMinor: 500, available: true }
  const h = createOrderPage({ overrides: {
    getMenu: ({ onFirstPage }) => {
      onFirstPage([product])
      preview.resolve()
      return rest.promise
    },
    getSharedCart: () => cart.promise,
    getPublicMenu: async () => [{ ...product, amountMinor: 800 }],
  } })
  try {
    const loading = h.page.preparePage()
    await preview.promise
    cart.reject(Object.assign(new Error('expired'), { code: 'GUEST_SESSION_INVALID' }))
    await loading
    rest.resolve([product])
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.page.data.browseOnly, true)
    assert.equal(h.page.data.orderReady, false)
    assert.equal(h.page.data.products[0].amountMinor, 800)
  } finally { h.dispose() }
})

test('WeChat recovers a disconnected cart read once without submitting or replaying cart writes', async () => {
  let reads = 0
  const h = createOrderPage({ overrides: { getSharedCart: async () => {
    if (++reads === 1) throw Object.assign(new Error('disconnected'), {code:'NETWORK_ERROR'})
    return h.state.cart
  } } })
  try {
    await h.page.preparePage()
    assert.equal(reads, 2)
    assert.equal(h.page.data.orderReady, true)
    assert.equal(h.state.calls.includes('submit'), false)
    assert.equal(h.state.calls.includes('add'), false)
  } finally { h.dispose() }
})

test('WeChat abandons a cart retry when the table view is invalidated', async () => {
  let reads = 0
  const failed = deferred()
  const h = createOrderPage({ overrides: { getSharedCart: async () => {
    reads++; failed.resolve(); throw Object.assign(new Error('disconnected'), {code:'NETWORK_ERROR'})
  } } })
  try {
    const ready = h.page.preparePage()
    await failed.promise
    await sleep(0)
    h.page.invalidateTableRequests()
    await ready
    assert.equal(reads, 1)
    assert.equal(h.page.data.orderReady, false)
  } finally { h.dispose() }
})

test('WeChat refreshes a foreground cart after one temporary disconnection', async () => {
  let reads = 0
  const h = createOrderPage({ overrides: { getSharedCart: async () => {
    reads += 1
    if (reads === 2) throw Object.assign(new Error('disconnected'), { code: 'NETWORK_ERROR' })
    return h.state.cart
  } } })
  try {
    await h.page.preparePage()
    assert.equal(await h.page.refreshSharedCart(true), true)
    assert.equal(reads, 3)
    assert.equal(h.page.data.orderReady, true)
    assert.ok(!h.state.calls.includes('add') && !h.state.calls.includes('submit'))
  } finally { h.dispose() }
})

for (const [code, expectedReads] of [['NETWORK_ERROR', 2], ['GUEST_SESSION_INVALID', 1]]) {
  test('WeChat bounds cart reads on ' + code, async () => {
    let reads = 0
    const h = createOrderPage({ overrides: { getSharedCart: async () => {
      reads += 1
      throw Object.assign(new Error(code), { code })
    } } })
    try {
      await h.page.preparePage()
      assert.equal(reads, expectedReads)
      assert.equal(h.page.data.orderReady, false)
      assert.ok(!h.state.calls.includes('add') && !h.state.calls.includes('submit'))
    } finally { h.dispose() }
  })
}

test('WeChat restores only the last complete same-table menu for browsing during an interrupted reload', async () => {
  let offline = false
  const h = createOrderPage({overrides:{getMenu: async ({onFirstPage}) => {
    if (!offline) return [{productId:'last',name:'已确认的菜单',amountMinor:500,available:true}]
    onFirstPage?.([{productId:'partial',name:'未加载完整',amountMinor:800,available:true}])
    throw Object.assign(new Error('offline'), {code:'MENU_CATALOG_INCOMPLETE',causeCode:'NETWORK_ERROR'})
  }}})
  try {
    await h.page.preparePage()
    offline = true
    await h.page.preparePage()
    assert.deepEqual(Array.from(h.page.data.visibleProducts,p => p.productId),['last'])
    assert.match(h.page.data.error,/上次加载的菜单/)
    assert.equal(h.page.data.orderReady,false)
    await h.page.addProduct({currentTarget:{dataset:{id:'last'}}})
    assert.equal(h.state.calls.includes('add'),false)
    h.state.session={tableCode:'B02',tableToken:'test-qr-b',scanNonce:'scan-b',cartScope:'test-cart-scope-b'}
    await h.page.preparePage()
    assert.equal(h.page.data.visibleProducts.length,0)
    offline = false
    await h.page.preparePage()
    assert.equal(h.page.data.orderReady,true)
  } finally { h.dispose() }
})

test('WeChat starts the bill, menu and cart ahead of optional lineup, without serializing reads', async () => {
  const cart = deferred(), menu = deferred(), lineup = deferred()
  const calls = []
  const h = createOrderPage({overrides: {
    getTableOrders: async () => { calls.push('bill'); return [] },
    getMenu: () => { calls.push('menu'); return menu.promise },
    getSharedCart: () => { calls.push('cart'); return cart.promise },
    getTodayPerformances: () => { calls.push('lineup'); return lineup.promise },
  }})
  try {
    const load = h.page.preparePage()
    for (let n=0; n<100 && calls.length<4; n++) await sleep(2)
    assert.deepEqual(calls, ['bill','menu','cart','lineup'])
    assert.equal(h.page.data.orderReady, false)
    cart.resolve(h.state.cart)
    menu.resolve(h.menu)
    await load
    assert.equal(h.page.data.orderReady, true)
  } finally { lineup.resolve(null); h.dispose() }
})

test('WeChat transmits each menu once per page and revalidates only within the same visit', async () => {
  for (const browse of [false, true]) {
    const route = browse ? 'getPublicMenu' : 'getMenu'
    const second = deferred(), previous = [], sent = []
    const h = createOrderPage({menuCount:198, overrides:{[route]: async options => {
      previous.push(options.previous)
      if (previous.length === 2) await second.promise
      if (!options.previous) options.onFirstPage(h.menu.slice(0,100))
      const rows = h.menu.map((item,index) => index ? item : {...item, amountMinor:previous.length*800})
      options.onSnapshot({rows,digests:['a'.repeat(24),'b'.repeat(24)]})
      return rows
    }}})
    const write = h.page.setData
    h.page.setData = (patch,callback) => {
      if (patch.products?.length) sent.push('duplicate')
      if (patch.visibleProducts?.length) sent.push(patch.visibleProducts.length)
      write(patch,callback)
    }
    try {
      if (browse) h.state.session = {}
      await h.page.preparePage()
      assert.deepEqual(sent,[100,198])
      const next = h.page.preparePage()
      for(let n=0;n<100&&previous.length<2;n++)await sleep(2)
      assert.equal(previous[1].digests.length,2)
      assert.equal(h.page.data.firstPageAddReady, false)
      assert.equal(h.page.data.orderReady, false)
      assert.equal(h.page.data.loading, true)
      second.resolve()
      await next
      assert.equal(h.page.data.products[0].amountMinor,1600)
      assert.equal(h.page.data.visibleProducts[0].amountMinor,1600)
      assert.equal(h.page.data.orderReady,!browse)
      if (browse) h.state.storage.set('mbox.wechat.identity.principal.v1',{principalId:'another-member'})
      else h.state.session = {...h.state.session,scanNonce:'new-scan'}
      await h.page.preparePage()
      assert.equal(previous[2],null)
    } finally { second.resolve(); h.dispose() }
  }
})
