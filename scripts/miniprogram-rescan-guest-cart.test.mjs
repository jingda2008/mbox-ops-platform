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
function guest(overrides={}, pollCart=false, adoptionTransport) {
  const h=createOrderPage({platform,realScan:true,pollCart,adoptionTransport,menuCount:2,overrides:{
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

test('lost checkout receipt followed by a successful original-key lookup survives repeated scans while bill is offline',async()=>{
  let submits=0,found=false
  const keys=[]
  const h=guest({getSharedCart:async()=>cart(submits?0:1,submits?2:1),
    getTableOrders:async()=>{if(submits)throw Error('bill offline');return []},
    getCheckoutStatus:async key=>{keys.push(key);return {order:found?{publicId:'ORIGINAL',paymentStatus:'unpaid',status:'submitted'}:null}},
    checkoutSharedCart:async(_input,key)=>{submits++;keys.push(key);throw Error('lost receipt')}})
  try{
    await start(h);await review(h);await h.page.confirmCheckout()
    assert.equal(h.page.data.checkoutLocked,true)
    found=true;await h.page.checkOriginalCheckout()
    for(let i=0;i<2;i++){
      h.app.onShow(scan);await h.page.scanReload.reload
      assert.equal(h.page.data.paymentStateReady,false)
      assert.equal(h.page.data.lookupOrder.id,'ORIGINAL')
      await h.page.confirmCheckout()
    }
    assert.equal(submits,1);assert.equal(new Set(keys).size,1)
    h.state.storage.set('mbox.wechat.identity.principal.v1',{principalId:'OTHER'})
    h.app.onShow(scan);await h.page.scanReload.reload
    assert.equal(h.page.data.lookupOrder,null)
  }finally{h.dispose()}
})

test('an older assisted-points read cannot erase the newer proposal',async()=>{
  const first=deferred(),second=deferred()
  let count=0,active=false
  const h=guest({getAssistedPointsProposal:()=>active?(++count===1?first.promise:second.promise):null})
  try{
    await start(h);active=true
    const a=h.page.readStaffPoints(),b=h.page.readStaffPoints()
    second.resolve({id:'NEW'});await b
    first.resolve(null);await a
    assert.equal(h.page.data.assistedPointsProposal.id,'NEW')
  }finally{h.dispose()}
})

for(const mode of ['recover','legacy-key','expired','other-member']){
  test('lost assisted-points receipt on rescan: '+mode,async()=>{
    const id='16000000-0000-4000-8000-000000000011',proposal={id,points:8}
    const keys=[],orders=[]
    let commits=0,receipt
    const transport=async(path,options)=>{
      assert.equal(path,'/api/guest/shared-cart/assisted-points');assert.equal(options.data.id,id)
      keys.push(options.headers['idempotency-key'])
      if(!receipt){
        commits++
        receipt={data:{cart:cart(1,1),notes:{},quote:{id:'QUOTE',generation:1,version:1,current:true,pointsUsed:8,
          subtotalMinor:800,payableMinor:0,discountMinor:800,expiresAt:new Date(Date.now()+(mode==='expired'?-60000:60000)).toISOString()}}}
        throw Error('original committed but receipt lost')
      }
      assert.equal(keys.at(-1),keys[0]);return receipt
    }
    const h=guest({getAssistedPointsProposal:async()=>commits?null:proposal,
      checkoutSharedCart:async(input,key)=>{orders.push(key);assert.equal(input.couponQuoteId,'QUOTE');assert.equal(input.pointsOnly,true)
        return {data:{order:{publicId:'O'},payment:null,pointsSettlement:true,pointsUsed:8,settlement:{payableAmountMinor:0},sharedCart:cart(0,2)}}}},false,transport)
    try{
      await start(h);await h.page.readStaffPoints()
      let legacyKey
      if(mode==='legacy-key'){
        await assert.rejects(h.commands.recoverableGuestCommand('adopt-assisted-points',{id},async key=>{
          legacyKey=key;throw Error('offline before delivery')
        }),/offline/)
      }
      await h.page.adoptStaffPoints()
      if(legacyKey)assert.equal(keys[0],legacyKey)
      if(mode==='other-member')h.state.storage.set('mbox.wechat.identity.principal.v1',{principalId:'OTHER'})
      h.app.onShow(scan);await h.page.scanReload.reload;await h.page.readStaffPoints()
      if(mode==='other-member'){
        assert.equal(h.page.data.assistedPointsProposal,null);assert.equal(keys.length,1);return
      }
      assert.equal(h.page.data.assistedPointsProposal.recovery,true)
      await Promise.all([h.page.adoptStaffPoints(),h.page.adoptStaffPoints()])
      assert.equal(commits,1);assert.equal(keys.length,2);assert.equal(orders.length,0);assert.equal(h.page.data.cartCount,1)
      if(mode==='expired'){
        assert.equal(h.page.data.checkoutConfirmVisible,false);assert.match(h.page.data.error,/报价已过期/);return
      }
      assert.equal(h.page.data.couponQuoteTotal,'¥0.00')
      h.app.onShow(scan);await h.page.scanReload.reload;await h.page.readStaffPoints()
      assert.equal(h.page.data.assistedPointsProposal.recovery,true)
      await h.page.adoptStaffPoints()
      assert.equal(keys.length,3);assert.equal(new Set(keys).size,1)
      assert.equal(orders.length,0)
      await Promise.all([h.page.confirmCheckout(),h.page.confirmCheckout()])
      assert.equal(orders.length,1)
    }finally{h.dispose()}
  })
}

test('peer add and decrease both sync after a slow checkout crosses the polling interval',{timeout:30000},async()=>{
  const sent=deferred(),release=deferred()
  let count=1,version=1,generation=1,submits=0
  const snapshot=()=>({...cart(count,version),generation})
  const api={getSharedCart:async()=>snapshot(),adjustSharedCart:async(_id,delta,g,v)=>{
    assert.equal(g,generation);assert.equal(v,version);count+=delta;version++;return snapshot()
  }}
  const a=guest({...api,checkoutSharedCart:async()=>{
    submits++;sent.resolve();await release.promise;count=0;version=0;generation=2
    return {data:{order:{publicId:'ORIGINAL'},payment:{publicId:'PAY'},settlement:{payableAmountMinor:800},sharedCart:snapshot()}}
  }},true),b=guest(api,true)
  async function sees(quantity){
    const end=Date.now()+8500
    while(a.page.data.cartCount!==quantity && Date.now()<end)await sleep(40)
    assert.equal(a.page.data.cartCount,quantity);assert.equal(a.page.data.cartVersion,version)
  }
  try{
    await Promise.all([start(a),start(b)]);await review(a)
    const write=a.page.confirmCheckout();await sent.promise;await sleep(5500)
    assert.equal(a.page.data.checkoutLocked,true)
    release.resolve();await write
    assert.equal(a.page.data.checkoutLocked,false)
    await b.page.refreshSharedCart();await b.page.addProduct(tap);await sees(1)
    await b.page.changeQuantity({currentTarget:{dataset:{id:'p-0',delta:-1}}});await sees(0)
    assert.equal(submits,1)
  }finally{release.resolve();a.dispose();b.dispose()}
})

for(const timing of ['reply while hidden','reply after return','tap before reply']){
  test('member resumes assisted confirmation without scanning: '+timing,async()=>{
    const entered=deferred(),release=deferred(),keys=[],orders=[]
    const proposal={id:'a0000000-0000-4000-8000-000000000001',points:8}
    let accepted=false,connections=0
    const transport=async(path,options)=>{
      assert.equal(path,'/api/guest/shared-cart/assisted-points')
      keys.push(options.headers['idempotency-key'])
      accepted=true;entered.resolve();await release.promise
      return {data:{cart:cart(1,1),notes:{},quote:{id:'ORIGINAL-QUOTE',generation:1,version:1,current:true,
        pointsUsed:8,subtotalMinor:800,payableMinor:0,expiresAt:new Date(Date.now()+60000).toISOString()}}}
    }
    const h=guest({getGuestSession:async()=>{connections++;h.session.rememberTableConnection(connection);return {data:connection}},
      getAssistedPointsProposal:async()=>accepted?null:proposal,checkoutSharedCart:async(input,key)=>{
        assert.equal(input.couponQuoteId,'ORIGINAL-QUOTE');orders.push(key)
        return {data:{order:{publicId:'ORIGINAL-ORDER'},payment:null,pointsSettlement:true,pointsUsed:8,settlement:{payableAmountMinor:0},sharedCart:cart(0,2)}}}},false,transport)
    try{
      await start(h);await h.page.readStaffPoints();const nonce=h.session.getTableSession().scanNonce
      const first=h.page.adoptStaffPoints();await entered.promise
      h.page.onHide()
      if(timing==='reply while hidden'){release.resolve();await first}
      await h.page.onShow();await h.page.readStaffPoints()
      assert.equal(h.page.data.busy,false);assert.equal(h.page.data.assistedPointsProposal.recovery,true)
      if(timing==='reply after return'){release.resolve();await first}
      const resumed=h.page.adoptStaffPoints()
      await h.page.adoptStaffPoints()
      if(timing==='tap before reply'){assert.equal(h.page.data.busy,true);release.resolve()}
      await Promise.all([resumed,first])
      assert.equal(h.session.getTableSession().scanNonce,nonce);assert.equal(connections,2)
      assert.equal(new Set(keys).size,1);assert.equal(h.page.data.busy,false)
      assert.equal(orders.length,0);assert.equal(h.page.data.couponQuote?.id,'ORIGINAL-QUOTE')
      await Promise.all([h.page.confirmCheckout(),h.page.confirmCheckout()])
      assert.equal(orders.length,1)
    }finally{release.resolve();h.dispose()}
  })
}

for(const phase of ['displayed','reading','adopting','quoted']){
  test('member change while disconnected clears previous member '+phase+' and prevents submission',async()=>{
    const late=deferred(),pending=deferred()
    const proposal={id:'ONLY-A',points:8,subtotal_minor:800,lines:[{name:'A的菜品',quantity:1}]}
    const principal='mbox.wechat.identity.principal.v1'
    let offline=false,delayRead=false,adopts=0,orders=0
    const quote={id:'QUOTE-A',generation:1,version:1,current:true,pointsUsed:8,payableMinor:0,expiresAt:new Date(Date.now()+60000).toISOString()}
    const h=guest({getAssistedPointsProposal:async()=>{if(offline)throw Error('offline');return delayRead?late.promise:proposal},
      adoptAssistedPointsProposal:async()=>{adopts++;if(phase==='adopting')await pending.promise;return {cart:cart(1,1),notes:{},quote}},
      checkoutSharedCart:async()=>{orders++;throw Error('unexpected order')}})
    try{
      h.state.storage.set(principal,{principalId:'A'});await start(h);await h.page.readStaffPoints()
      assert.equal(h.page.data.assistedPointsProposal.id,'ONLY-A')
      let inFlight
      if(phase==='reading'){delayRead=true;inFlight=h.page.readStaffPoints()}
      if(phase==='adopting')inFlight=h.page.adoptStaffPoints()
      if(phase==='quoted'){await h.page.adoptStaffPoints();assert.equal(h.page.data.couponQuote.id,'QUOTE-A')}
      const before=adopts
      h.page.onHide();h.state.storage.set(principal,{principalId:'B'});offline=true
      const returnToPage=h.page.onShow()
      assert.equal(h.page.data.assistedPointsProposal,null)
      assert.equal(h.page.data.couponQuote,null)
      late.resolve(proposal);pending.resolve();await Promise.all([returnToPage,inFlight]);await h.page.readStaffPoints()
      await h.page.adoptStaffPoints();await h.page.confirmCheckout()
      assert.equal(h.page.data.assistedPointsProposal,null);assert.equal(h.page.data.couponQuote,null)
      assert.equal(h.page.data.busy,false);assert.equal(adopts,before);assert.equal(orders,0)
    }finally{late.resolve(proposal);pending.resolve();h.dispose()}
  })
}

test('logging out while the order page is visible immediately clears the displayed member request',async()=>{
  const h=guest({getAssistedPointsProposal:async()=>({id:'MEMBER-A'}),adoptAssistedPointsProposal:()=>assert.fail('stale member confirmation')})
  try{
    h.state.storage.set('mbox.wechat.identity.principal.v1',{principalId:'A'})
    await start(h);await h.page.readStaffPoints();assert.equal(h.page.data.assistedPointsProposal.id,'MEMBER-A')
    h.auth.markMembershipLoggedOut()
    assert.equal(h.page.data.assistedPointsProposal,null)
    await h.page.adoptStaffPoints()
    assert.equal(h.page.data.checkoutConfirmVisible,false)
  }finally{h.dispose()}
})

test('expiry after offline confirmation removes recovery on return and permits a new staff proposal',async()=>{
  let expired=false,next=false,adoptions=0
  const h=guest({
    getAssistedPointsProposal:async saved=>{
      if(next)return {id:'new'}
      if(!expired)return {id:'original'}
      if(saved?.id==='original')throw Object.assign(Error('申请已失效'),{code:'ASSISTED_PROPOSAL_UNAVAILABLE'})
      return null
    },
    adoptAssistedPointsProposal:async()=>{adoptions++;throw Error('offline')},
    checkoutSharedCart:()=>assert.fail('unexpected checkout'),
  })
  try{
    await start(h);await h.page.readStaffPoints();await h.page.adoptStaffPoints()
    expired=true;h.page.onHide();await h.page.onShow();await h.page.readStaffPoints()
    assert.equal(h.page.data.assistedPointsProposal,null);assert.match(h.page.data.error,/联系服务员重新发起/)
    await h.page.adoptStaffPoints();await h.page.readStaffPoints()
    assert.equal(adoptions,1);assert.equal(h.page.data.assistedPointsProposal,null)
    next=true;await h.page.readStaffPoints();assert.equal(h.page.data.assistedPointsProposal.id,'new')
  }finally{h.dispose()}
})

test('peer edits invalidate the old proposal even when its late read arrives after cart synchronization',async()=>{
  const late=deferred()
  let quantity=1,version=1,delay=false,adopts=0
  const old={id:'old',cart_generation:'1',cart_version:'1'}
  const h=guest({getSharedCart:async()=>cart(quantity,version),getAssistedPointsProposal:async()=>delay?late.promise:old,
    adoptAssistedPointsProposal:async()=>{adopts++}})
  try{
    await start(h);await h.page.readStaffPoints()
    delay=true;const pending=h.page.readStaffPoints()
    quantity++;version++;await h.page.refreshSharedCart()
    assert.equal(h.page.data.assistedPointsProposal,null);assert.match(h.page.data.error,/联系服务员重新发起/)
    late.resolve(old);await pending;await h.page.adoptStaffPoints()
    assert.equal(h.page.data.assistedPointsProposal,null);assert.equal(adopts,0)
  }finally{late.resolve(old);h.dispose()}
})

test('a delivery failure with no network notification cannot submit an unverified legacy proposal',async()=>{
  let online=true,issued=true,adopts=0
  const h=guest({getAssistedPointsProposal:async()=>{
    if(!online)throw Object.assign(Error('offline'),{code:'NETWORK_ERROR'})
    return issued?{id:'legacy',cart_version:'1',cart_generation:'1'}:null
  },adoptAssistedPointsProposal:async()=>{adopts++}})
  try{
    await start(h);await h.page.readStaffPoints()
    online=false;await h.page.adoptStaffPoints()
    assert.equal(h.page.data.assistedPointsProposal,null);assert.equal(adopts,0)
    assert.equal(h.state.storage.has('mbox.guest.assisted-confirm.v1'),false)
    online=true;issued=false;await h.page.readStaffPoints()
    assert.equal(h.page.data.assistedPointsProposal,null);assert.match(h.page.data.error,/联系服务员重新发起/)
  }finally{h.dispose()}
})

test('changing the cart after reviewing a staff quote closes its old checkout sheet',async()=>{
  let version=1
  const h=guest({getSharedCart:async()=>cart(version,version),getAssistedPointsProposal:async()=>({id:'staff',cart_version:1,cart_generation:1}),
    adoptAssistedPointsProposal:async()=>({cart:cart(1,1),notes:{},quote:{id:'confirmed',current:true,version:1,generation:1,
      expiresAt:new Date(Date.now()+60000).toISOString(),pointsUsed:8,payableMinor:0}}),checkoutSharedCart:()=>assert.fail('stale checkout')})
  try{
    await start(h);await h.page.readStaffPoints();await h.page.adoptStaffPoints()
    assert.equal(h.page.data.checkoutConfirmVisible,true)
    version++;await h.page.refreshSharedCart();await h.page.confirmCheckout()
    assert.equal(h.page.data.checkoutConfirmVisible,false);assert.equal(h.page.data.couponQuote,null)
    assert.match(h.page.data.error,/联系服务员重新发起/)
  }finally{h.dispose()}
})


test('an inconclusive lookup keeps the original request; a confirmed rollback unlocks and waits for a fresh cart',async()=>{
  let lookup={},cartUnavailable=false
  const keys=[]
  const h=guest({
    getSharedCart:async()=>{if(cartUnavailable)throw Error('cart offline');return cart(1,1)},
    getCheckoutStatus:async()=>lookup,
    checkoutSharedCart:async(_input,key)=>{
      keys.push(key)
      if(keys.length===1)throw Error('lost response')
      cartUnavailable=true
      throw Object.assign(Error('原请求未提交'),{code:'NATIVE_BUSINESS_NOT_COMMITTED',commitDisposition:'not_committed',statusCode:409})
    },
  })
  try{
    await start(h);await review(h);await h.page.confirmCheckout()
    assert.equal(h.page.data.checkoutLocked,true)
    assert.equal(h.page.data.lookupMissing,false)
    await h.page.retryOriginalSubmission()
    assert.equal(keys.length,1)
    lookup={order:null}
    await h.page.checkOriginalCheckout()
    await h.page.retryOriginalSubmission()
    assert.deepEqual(keys,[keys[0],keys[0]])
    assert.equal(h.page.data.checkoutLocked,false)
    assert.equal(h.page.data.orderReady,false)
    assert.equal(h.state.storage.has('mbox.pending.guest.checkout.v1'),false)
    cartUnavailable=false
    await h.page.retryOrderLoad()
    assert.equal(h.page.data.orderReady,true)
    assert.equal(h.page.data.cartCount,1)
  }finally{h.dispose()}
})
