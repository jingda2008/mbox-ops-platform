import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {createOrderPage, deferred, sleep} from './test-support/order-performance-harness.mjs'

const platform = process.env.MBOX_RESCAN_TEST_PACKAGE || 'miniprogram'
const scan = {path:'pages/order/index',query:{scene:'abcdefgh01234567abcdefgh01234567'}}
const connection = {status:'active',cartProtocolVersion:2,cartScope:'isolated_table_visit_001',table:{code:'BAR3',displayName:'吧台3'}}
const tap = {currentTarget:{dataset:{id:'p-0'}}}
const payKey = 'mbox.pending.guest.payment.v1'
function cart(quantity, version) {
  return {generation:1,version,totalAmountMinor:800*quantity,lines:quantity ? [
    {productId:'p-0',name:'商品0',quantity,unitPriceMinor:800,subtotalAmountMinor:800*quantity,available:true,portionIds:Array.from({length:quantity},(_,i)=>'PORTION-'+i)},
  ] : []}
}
function guest(overrides={}, pollCart=false) {
  const h=createOrderPage({platform,realScan:true,pollCart,menuCount:2,overrides:{
    getGuestSession:async()=>{h.session.rememberTableConnection(connection);return {data:connection}},
    getSharedCart:async()=>cart(1,1),getCheckoutPoints:async()=>({ticketCheckout:false}),
    getCustomerBenefitWallet:async()=>({items:[],nextCursor:null}),checkCheckoutCouponAvailability:async()=>({available:false}),
    prepareSharedCartUpgrade:async()=>({status:'not_offered'}),getAssistedPointsProposal:async()=>null,...overrides,
  }})
  return h
}
async function start(h) {
  h.app.onShow(scan)
  await h.page.onShow()
  await h.page.orderExtrasPending
  assert.equal(h.page.data.orderReady,true)
}
async function review(h) {
  await h.page.openCheckout()
  await h.page.walletCheck?.promise
  assert.equal(h.page.data.checkoutConfirmVisible,true)
}

test('warm scan refreshes a disabled points sheet without a tap or page onShow, requiring a new confirmation',async()=>{
  const first=deferred()
  let previews=0,writes=0
  const h=guest({getCheckoutPoints:async()=>++previews===1?first.promise:{ticketCheckout:false},
    checkoutSharedCart:async()=>{writes++;return {data:{order:{publicId:'original'},settlement:{payableAmountMinor:800},sharedCart:cart(0,2)}}}})
  try {
    await start(h);await review(h)
    assert.equal(h.page.data.ticketPreviewLoading,true)
    h.app.onShow(scan)
    const loading=h.page.scanReload.reload
    first.resolve({ticketCheckout:false})
    await loading
    assert.equal(h.page.data.checkoutConfirmVisible,false)
    assert.equal(h.page.data.ticketPreviewLoading,false)
    assert.equal(h.page.data.cartCount,1)
    await h.page.confirmCheckout()
    assert.equal(writes,0)
    await review(h)
    await Promise.all([h.page.confirmCheckout(),h.page.confirmCheckout()])
    assert.equal(writes,1)
  } finally {first.resolve({ticketCheckout:false});h.dispose()}
})

for (const method of ['addProduct','changeQuantity']) {
  test('a stale '+method+' event refreshes and never changes an unverified table', async()=>{
    let reads=0,writes=0
    const h=guest({getSharedCart:async()=>cart(++reads,reads),adjustSharedCart:async()=>{writes++;return cart(9,9)}})
    try {
      await start(h)
      // The native app has processed the scan but has no page stack yet.
      h.app.globalData.tableSession=h.session.applyLaunchSession({...scan,forceTableScan:true},{isDevelopment:false})
      await h.page[method]({currentTarget:{dataset:{id:'p-0',delta:-1}}})
      assert.equal(h.page.data.cartCount,2)
      assert.match(h.page.data.success,/购物车已刷新/)
      assert.equal(writes,0)
    } finally {h.dispose()}
  })
}

test('two warm scans during a slow cart read display the newest cart even if the old response finishes last',async()=>{
  const slow=deferred(),started=deferred()
  let reads=0
  const h=guest({getSharedCart:async()=>{if(++reads===2){started.resolve();return slow.promise}return cart(reads,reads)}})
  try {
    await start(h);h.app.onShow(scan)
    const first=h.page.scanReload.reload
    await started.promise;h.app.onShow(scan)
    const newest=h.page.scanReload.reload
    await Promise.all([newest,h.page.onShow()])
    slow.resolve(cart(2,2));await first
    assert.equal(reads,3);assert.equal(h.page.data.cartCount,3);assert.equal(h.page.data.orderReady,true)
    assert.equal(h.state.calls.includes('submit'),false)
  } finally {slow.resolve(cart(2,2));h.dispose()}
})

test('rescan restores the original unpaid order on an offline bill and resolves it after reconnecting without a second order',async()=>{
  let created=0,bill='before'
  const h=guest({getSharedCart:async()=>cart(created?0:1,created?2:1),
    getTableOrders:async order=>{if(bill==='offline') throw Error('offline')
      if(bill==='paid'){assert.equal(order,'ORDER-ONE');return [{publicId:order,isMine:true,paymentStatus:'paid',status:'submitted',paymentAccess:'settled'}]}return []},
    checkoutSharedCart:async()=>{created++;return {data:{order:{publicId:'ORDER-ONE'},payment:{publicId:'PAYMENT-ONE'},settlement:{payableAmountMinor:800},sharedCart:cart(0,2)}}}})
  try {
    await start(h);await review(h)
    await Promise.all([h.page.confirmCheckout(),h.page.confirmCheckout()])
    const key=h.state.storage.get(payKey).retryIdempotencyKey
    bill='offline';h.app.onShow(scan);await h.page.scanReload.reload
    assert.equal(h.page.data.paymentStateReady,false)
    assert.equal(h.page.data.pendingPayment.orderPublicId,'ORDER-ONE')
    assert.equal(h.page.data.pendingPayment.canContinue,false)
    assert.equal(h.state.storage.get(payKey).retryIdempotencyKey,key)
    const markup=readFileSync(resolve(platform,'pages/order/index.wxml'),'utf8')
    assert.match(markup,/pendingPayment\.orderPublicId && !paymentStateReady[^\n]*account\/index\?order={{pendingPayment\.orderPublicId}}/)
    await h.page.confirmCheckout()
    bill='paid';await h.page.onShow()
    assert.equal(h.state.storage.has(payKey),false)
    assert.equal(h.page.data.paymentResult.kind,'success')
    assert.equal(created,1)
  } finally {h.dispose()}
})
for(const change of ['turnover','identity','other-table']){
  test(change+' cannot restore the prior payment bookmark',async()=>{
    const h=guest()
    try {
      await start(h)
      h.state.storage.set(payKey,{orderPublicId:'PRIOR',tableScope:h.session.tableSessionCacheScope()})
      const next=change==='other-table'?{path:scan.path,query:{scene:'12345678abcdefgh12345678abcdefgh'}}:scan
      h.app.globalData.tableSession=h.session.applyLaunchSession({...next,forceTableScan:true},{isDevelopment:false})
      if(change==='identity') h.state.storage.set('mbox.wechat.identity.principal.v1',{principalId:'OTHER'})
      h.session.rememberTableConnection(change==='turnover'?{...connection,cartScope:'different_visit_0002'}:connection)
      assert.equal(h.state.storage.has(payKey),false)
    }finally{h.dispose()}
  })
}

test('two foreground devices see one another add and reduce through the normal shared-cart poll',{timeout:20000},async()=>{
  let count=0,version=0
  const api={getSharedCart:async()=>cart(count,version),adjustSharedCart:async(_id,delta,g,v)=>{
    assert.equal(g,1);assert.equal(v,version);count+=delta;return cart(count,++version)
  }}
  const a=guest(api,true),b=guest(api,true)
  async function sees(h,quantity){
    const end=Date.now()+7400
    while(h.page.data.cartCount!==quantity && Date.now()<end)await sleep(40)
    assert.equal(h.page.data.cartCount,quantity)
    assert.equal(h.page.data.cartTotal,quantity?'¥8.00':'¥0.00')
    assert.equal(h.page.data.cartVersion,version)
  }
  try{
    await Promise.all([start(a),start(b)])
    await a.page.addProduct(tap);await sees(b,1)
    await b.page.changeQuantity({currentTarget:{dataset:{id:'p-0',delta:-1}}});await sees(a,0)
    assert.equal(version,2)
  }finally{a.dispose();b.dispose()}
})

test('a member confirms the staff points proposal and double-tapping checkout uses the reviewed quote only once',async()=>{
  const submitted=[],adoptions=[]
  const proposal={id:'PROPOSAL-1',points:8,lines:[{productId:'p-0',name:'商品0',quantity:1}]}
  const h=guest({getSharedCart:async()=>cart(1,1), getAssistedPointsProposal:async()=>proposal,
    adoptAssistedPointsProposal:async id=>{adoptions.push(id);return {cart:cart(1,1),notes:{},quote:{
      id:'QUOTE-1',current:true,pointsUsed:8,payableMinor:0,subtotalMinor:800,discountMinor:800,generation:1,version:1,expiresAt:new Date(Date.now()+60000).toISOString()}}},
    checkoutSharedCart:async(input,key)=>{submitted.push({input,key});return {data:{order:{publicId:'POINTS-ORDER'},pointsSettlement:true,
      pointsUsed:8,payment:null,settlement:{payableAmountMinor:0},sharedCart:cart(0,2)}}}})
  try {
    await start(h);await h.page.readStaffPoints()
    h.page.checkoutLineNotes={'PORTION-0':'少冰'}
    await Promise.all([h.page.adoptStaffPoints(),h.page.adoptStaffPoints()])
    assert.deepEqual(adoptions,['PROPOSAL-1'])
    assert.equal(h.page.data.cartCount,1)
    assert.equal(h.page.checkoutLineNotes['PORTION-0'],'少冰')
    assert.equal(h.page.data.couponQuoteTotal,'¥0.00')
    assert.equal(submitted.length,0)
    await Promise.all([h.page.confirmCheckout(),h.page.confirmCheckout()])
    assert.equal(submitted.length,1)
    assert.equal(submitted[0].input.pointsOnly,true)
    assert.equal(submitted[0].input.couponQuoteId,'QUOTE-1')
  } finally {h.dispose()}
})
