import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {createOrderPage,deferred,sleep} from './order-performance-harness.mjs'
import {liveMiniHarness} from '../miniprogram-live-contract-harness.mjs'

export async function checkAssistedPointsJourney({clientRoot,product,send,propose,expire,legacy,clickOrder='original',loseDenial=false}) {
  const platform=resolve(clientRoot || process.env.MBOX_RESCAN_TEST_PACKAGE || 'miniprogram')
  const scan={path:'pages/order/index',query:{scene:'abcdefgh01234567abcdefgh01234567'}}
  const connection={status:'active',cartProtocolVersion:2,cartScope:'isolated_table_visit_001',table:{code:'BAR3'}}
  const calls=[]
  const offline=[false,false]
  let lostReceipt=null
  let bCanLookUp=false
  let droppedDenials=0
  const rejectedKeys=[]
  const simultaneousArrivals=new Set()
  const bothSubmitted=deferred()
  function device(actor){
    const net=liveMiniHarness(platform,async input=>{
      if(offline[actor] || (loseDenial && actor===1 && lostReceipt && !bCanLookUp && input.path.endsWith('/checkout-status')))return {networkError:true}
      if(clickOrder==='simultaneous' && input.path.endsWith('/points-settlement')){
        simultaneousArrivals.add(actor)
        if(simultaneousArrivals.size===2)bothSubmitted.resolve()
        await bothSubmitted.promise
      }
      const response=await send(actor,input.path+input.query,input.method,input.data,input.headers['idempotency-key'])
      calls.push({actor,path:input.path,method:input.method,status:response.statusCode})
      const data=response.json()
      if(loseDenial && actor===0 && input.path.endsWith('/points-settlement')){
        assert.equal(data.error?.code,'ASSISTED_POINTS_REPLACED')
        assert.equal(data.error?.commitDisposition,'not_committed')
        rejectedKeys.push(input.headers['idempotency-key'])
        if(droppedDenials<2){
          droppedDenials++
          return {networkError:true}
        }
      }
      if(actor===1 && clickOrder!=='original' && input.path.endsWith('/points-settlement') && data.data?.order && !lostReceipt){
        lostReceipt=data.data.order.publicId
        return {networkError:true}
      }
      return {status:response.statusCode,data}
    })
    const member='member-'+actor
    net.storage.set('mbox.wechat.identity.principal.v1',{principalId:member})
    net.storage.set('mbox.http.cookie.guest.v2','__Host-mbox_guest_session=isolated-'+actor)
    net.storage.set('mbox.guest.member-binding.v1',{member,verified:true,confirmed:true})
    const settlements=[]
    const h=createOrderPage({platform,realScan:true,pollCart:true,menuCount:2,overrides:{
      getMenu:async()=>[{productId:product,name:'测试饮品',productKind:'single',amountMinor:39000,currency:'CNY',available:true,categoryCode:'drink'}],
      getGuestSession:async()=>{h.session.rememberTableConnection(connection);return {data:connection}},
      getCheckoutStatus:net.api.getCheckoutStatus,
      getTableOrders:async()=>{if(lostReceipt)throw Error('桌账暂时离线');return []},
      getSharedCart:net.api.getSharedCart,adjustSharedCart:net.api.adjustSharedCart,
      getAssistedPointsProposal:net.api.getAssistedPointsProposal,adoptAssistedPointsProposal:net.api.adoptAssistedPointsProposal,
      getCheckoutPoints:async()=>({ticketCheckout:false}),checkCheckoutCouponAvailability:async()=>({available:false}),
      getCustomerBenefitWallet:async()=>({items:[]}),prepareSharedCartUpgrade:async()=>({status:'not_offered'}),
      checkoutSharedCart:async(input,key)=>{
        const result=await net.api.checkoutSharedCart(input,key)
        settlements.push({input,key,id:result.data.order.publicId})
        return result
      },
    }})
    h.state.storage.set('mbox.wechat.identity.principal.v1',{principalId:member})
    return {h,net,settlements}
  }
  const a=device(0),b=device(1)
  const read=()=>a.h.page.readStaffPoints()
  const edit=async(delta,quantity)=>{
    assert.ok(await b.h.page.adjustSharedCart(product,delta))
    const deadline=Date.now()+8000
    while(a.h.page.data.cartCount!==quantity && Date.now()<deadline)await sleep(50)
    assert.deepEqual([a.h.page.data.cartCount,b.h.page.data.cartCount],[quantity,quantity])
  }
  const countPosts=()=>calls.filter(c=>c.path.endsWith('/assisted-points') && c.method==='POST').length
  try{
    for(const {h} of [a,b]){
      h.app.onShow(scan);await h.page.onShow();await h.page.orderExtrasPending
      assert.ok(h.page.data.orderReady)
    }
    if(!legacy)await edit(1,1)
    if(clickOrder!=='original'){
      await propose(0)
      await read()
      await a.h.page.adoptStaffPoints()
      assert.equal(a.h.page.data.checkoutConfirmVisible,true)
      await propose(1)
      const clickA=async()=>{
        await a.h.page.confirmCheckout()
        if(!loseDenial)return
        const page=a.h.page,storage=a.h.state.storage,key='mbox.pending.guest.checkout.v1'
        assert.equal(page.data.checkoutLocked,true)
        assert.equal(page.data.lookupMissing,true)
        await page.retryOriginalSubmission()
        // The second lost reply still has an unknown result on this phone.
        assert.equal(page.data.checkoutLocked,true)
        assert.equal(page.data.lookupMissing,true)
        assert.equal(storage.get(key)?.idempotencyKey,rejectedKeys[0])
        a.h.app.onShow(scan)
        await page.scanReload.reload
        await page.checkOriginalCheckout()
        const since=calls.length
        await page.retryOriginalSubmission()
        assert.equal(page.data.checkoutLocked,false)
        assert.equal(page.data.orderReady,true)
        assert.equal(storage.has(key),false)
        assert.equal(page.data.lookupMissing,false)
        assert.deepEqual(rejectedKeys,[rejectedKeys[0],rejectedKeys[0],rejectedKeys[0]])
        assert.ok(calls.slice(since).some(c=>c.actor===0 && c.method==='GET' && c.path.endsWith('/shared-cart')))
      }
      if(clickOrder==='A first'){
        // A clicks before B even reads the replacement.
        await clickA()
        assert.equal(a.h.page.data.checkoutConfirmVisible,false,a.h.page.data.error)
      }else if(clickOrder==='refresh'){
        const deadline=Date.now()+8000
        while(a.h.page.data.checkoutConfirmVisible && Date.now()<deadline)await sleep(50)
        assert.equal(a.h.page.data.checkoutConfirmVisible,false)
        assert.equal(a.h.page.data.couponQuote,null)
        await clickA()
      }
      await b.h.page.readStaffPoints()
      await b.h.page.adoptStaffPoints()
      assert.equal(b.h.page.data.checkoutConfirmVisible,true)
      const clickB=()=>Promise.all([b.h.page.confirmCheckout(),b.h.page.confirmCheckout()])
      if(clickOrder==='simultaneous')await Promise.all([clickA(),clickB()])
      else {
        await clickB()
        if(clickOrder==='B first')await clickA()
      }
      assert.equal(a.h.page.data.checkoutConfirmVisible,false,a.h.page.data.error)
      assert.equal(a.h.page.data.checkoutLocked,false,a.h.page.data.error)
      const aResponses=calls.filter(c=>c.actor===0 && c.path.endsWith('/points-settlement')).map(c=>c.status)
      assert.deepEqual(aResponses,clickOrder==='refresh'?[]:loseDenial?[409,409,409]:[409])
      assert.ok(lostReceipt,'B settlement must commit before its response is lost')
      if(loseDenial){
        assert.equal(b.h.page.data.checkoutLocked,true)
        assert.ok(!b.h.page.data.lookupOrder)
        bCanLookUp=true
      }
      b.h.app.onShow(scan)
      await b.h.page.scanReload.reload
      await b.h.page.checkOriginalCheckout()
      assert.equal(b.h.page.data.lookupOrder?.id,lostReceipt)
      assert.equal(calls.filter(c=>c.actor===1 && c.path.endsWith('/points-settlement')).length,1)
      if(loseDenial){
        await edit(1,1)
        await edit(-1,0)
        assert.ok(await a.h.page.adjustSharedCart(product,1))
        const deadline=Date.now()+8000
        while(b.h.page.data.cartCount!==1 && Date.now()<deadline)await sleep(50)
        assert.equal(b.h.page.data.cartCount,1)
      }
      return {orderId:lostReceipt,originalOrderRecovered:true,aResponses,bSubmits:1,...(loseDenial?{droppedDenials,synchronizedQuantities:[1,0,1]}:{})}
    }
    const stale=await propose()
    await read()
    assert.equal(a.h.page.data.assistedPointsProposal.id,stale)
    assert.equal(!!a.h.page.data.assistedPointsProposal.expires_at,!legacy)
    await edit(1,legacy?1:2)
    assert.equal(a.h.page.data.assistedPointsProposal,null)
    assert.match(a.h.page.data.error,/联系服务员重新发起/)
    await read();await a.h.page.adoptStaffPoints()
    assert.equal(a.h.page.data.assistedPointsProposal,null)
    if(!legacy){await propose();await read();assert.ok(a.h.page.data.assistedPointsProposal)}
    await edit(-1,legacy?0:1)
    await read();assert.equal(a.h.page.data.assistedPointsProposal,null)
    const expiring=await propose()
    await read();assert.equal(a.h.page.data.assistedPointsProposal.id,expiring)
    offline[0]=true;a.h.state.setConnected(false)
    await expire(expiring);await a.h.page.adoptStaffPoints();await read()
    assert.equal(a.h.page.data.assistedPointsProposal,null)
    assert.equal(countPosts(),0)
    offline[0]=false;a.h.state.setConnected(true);await read()
    assert.equal(a.h.page.data.assistedPointsProposal,null)
    const fresh=await propose()
    await read();assert.equal(a.h.page.data.assistedPointsProposal.id,fresh)
    await b.h.page.readStaffPoints();assert.equal(b.h.page.data.assistedPointsProposal,null)
    await Promise.all([a.h.page.adoptStaffPoints(),a.h.page.adoptStaffPoints()])
    assert.equal(a.h.page.data.couponQuote?.pointsUsed,390,a.h.page.data.error)
    assert.equal(a.h.page.data.checkoutConfirmVisible,true)
    await Promise.all([a.h.page.confirmCheckout(),a.h.page.confirmCheckout()])
    const d=a.h.page.data
    assert.equal(a.settlements.length,1,JSON.stringify({error:d.error,couponError:d.couponError,pointsError:d.pointsError,
      busy:d.busy,ready:d.orderReady,cart:d.cartCount,available:d.cart[0]?.available,quote:d.couponQuote?.id,invite:d.checkoutMemberInviteVisible,
      ticketLoading:d.ticketPreviewLoading,pointsLoading:d.pointsLoading,couponLoading:d.couponLoading,locked:d.checkoutLocked,success:d.success,last:calls.slice(-3)}))
    const placed=a.settlements[0]
    const replay=await a.net.api.checkoutSharedCart(placed.input,placed.key)
    assert.equal(replay.data.order.publicId,placed.id)
    await b.h.page.refreshSharedCart()
    assert.equal(b.h.page.data.cartCount,0)
    return {orderId:placed.id,originalOrderRecovered:replay.data.order.publicId===placed.id,uiSubmits:a.settlements.length,confirmedPoints:390}
  }finally{a.h.dispose();b.h.dispose()}
}
