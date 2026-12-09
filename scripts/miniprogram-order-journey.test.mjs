import assert from 'node:assert/strict'
import test from 'node:test'
import {createOrderPage,deferred,sleep} from './test-support/order-performance-harness.mjs'
import {pageFixture} from './miniprogram-full-page-fixture.mjs'

const tap=id=>({currentTarget:{dataset:{id}}})
test('first page allows a verified add while later pages load, preserving the accepted cart revision', async()=>{
  const first=deferred(),rest=deferred()
  const h=createOrderPage({overrides:{getMenu:async opts=>{opts.onFirstPage(h.menu.slice(0,100));first.resolve();await rest.promise;return h.menu}}})
  try {
    const load=h.page.preparePage()
    await first.promise
    for(let n=0;n<100&&!h.page.data.firstPageAddReady;n++)await sleep(2)
    assert.equal(h.page.data.firstPageAddReady,true)
    assert.equal(h.page.data.orderReady,false)
    await h.page.addProduct(tap('p-0'))
    assert.equal(h.page.data.cartCount,1)
    await h.page.openCheckout()
    assert.equal(h.state.calls.includes('submit'),false)
    rest.resolve();await load
    assert.equal(h.page.data.cartVersion,1)
    assert.equal(h.page.data.cartCount,1)
  }finally{rest.resolve();h.dispose()}
})

test('lost reply reads the original order, coalesces help and never submits a new order', async()=>{
  let result=null,posts=0,lookups=0,helps=0
  const h=createOrderPage({overrides:{
    checkoutSharedCart:async()=>{posts++;throw Error('lost')},getCheckoutStatus:async()=>{lookups++;return {order:result}},
    createServiceTask:async(input,key)=>{assert.match(input.detail,/提交时间/);assert.match(key,/checkout-help/);helps++;return {data:{status:'created'}}},
  }})
  try {
    await h.page.preparePage();await h.page.addProduct(tap('p-0'));await h.page.submitOrder(null,false)
    assert.equal(h.page.data.lookupMissing,true)
    await Promise.all([h.page.requestCheckoutHelp(),h.page.requestCheckoutHelp()])
    await h.page.requestCheckoutHelp()
    assert.equal(helps,1)
    result={publicId:'ORD-LOCAL-1',paymentStatus:'paid',status:'completed'}
    await h.page.openCheckout()
    assert.match(h.page.data.success,/ORD-LOCAL-1.*已付款/)
    assert.equal(h.page.data.checkoutLocked,false)
    assert.deepEqual([posts,lookups],[1,2])
  }finally{h.dispose()}
})

test('a pending original payment shows its status and opens the original bill',async()=>{
  const h=createOrderPage({overrides:{checkoutSharedCart:async()=>{throw Error('lost')},
    getCheckoutStatus:async()=>({order:{publicId:'ORD-PENDING',paymentStatus:'pending',status:'submitted'}})}})
  try {
    await h.page.preparePage();await h.page.addProduct(tap('p-0'));await h.page.submitOrder(null,false)
    assert.equal(h.page.data.lookupOrder.id,'ORD-PENDING')
    assert.equal(h.page.data.lookupOrder.state,'付款确认中')
    assert.equal(h.page.data.checkoutLocked,false)
  }finally{h.dispose()}
})

test('cross category search preserves the selected category and labels other results',async()=>{
  const h=createOrderPage()
  try{
    await h.page.preparePage()
    const cat=h.page.data.categories.find(c=>c.code==='beer') || h.page.data.categories.find(c=>c.code==='snack')
    assert.ok(cat)
    h.page.setData({selectedCategory:cat.code,searchText:'商品'});h.page.applyFilters()
    const outside=h.page.data.visibleProducts.findIndex(p=>!!p.searchCategory)
    assert.ok(outside>0)
    assert.ok(h.page.data.visibleProducts.slice(outside).every(p=>p.searchCategory))
    h.page.clearMenuSearch();assert.equal(h.page.data.selectedCategory,cat.code)
    assert.ok(h.page.data.visibleProducts.every(p=>!p.searchCategory))
  }finally{h.dispose()}
})
test('bundle choices expose group counts and locate the first unfilled group',()=>{
  const {page,state}=pageFixture('order')
  page.setData({detailProduct:{bundleChoiceGroups:[{id:'drink',name:'饮料',selectionCount:2,options:['a','b','c'].map(productId=>({productId,available:true}))},
    {id:'meal',name:'主食',selectionCount:1,options:[{productId:'d',available:true}]}]}})
  const choose=(group,product)=>page.selectBundleChoice({currentTarget:{dataset:{group,product}}})
  choose('drink','a');assert.equal(page.data.detailProduct.missingChoice.remaining,1)
  choose('drink','b');choose('drink','c');assert.equal(page.data.detailProduct.bundleChoiceGroups[0].selectedCount,2)
  assert.ok(state.calls.some(([kind])=>kind==='toast'));page.locateBundleChoice();assert.equal(page.data.choiceScrollTarget,'choice-meal')
  choose('meal','d');assert.equal(page.data.detailSelectionsComplete,true)
})

test('selecting an offered alternative rechecks the same party and clears stale slots on failure',async()=>{
  let calls=0
  const {page}=pageFixture('reservations',{getReservationAvailability:async(at,count)=>{
    assert.equal(count,4);calls++
    if(calls===1)return {acceptingReservations:false,nearbySlots:['2026-12-15T12:30:00Z']}
    assert.equal(at,'2026-12-15T20:30:00+08:00');throw Error('offline')
  }})
  page.setData({partySize:4,reservationDate:'2026-12-15',reservationTime:'20:00'})
  await page.checkAvailability();assert.equal(page.data.availability.nearbySlots[0],'20:30')
  page.chooseNearbySlot({currentTarget:{dataset:{time:'20:30'}}});await sleep(1)
  assert.equal(page.data.availability,null);assert.equal(page.data.availabilityReadFailed,true)
  assert.equal(calls,2)
})

test('coupon entry targets the selected wallet item, including an older paginated API',async()=>{
  const ids=[],target='coupon-2'
  const {page}=pageFixture('order',{getCustomerBenefitWallet:async(cursor,id)=>{
    ids.push([cursor,id])
    const current=cursor?target:'coupon-1'
    return {items:[{id:current,state:'available',quantityAvailable:1,pricePromise:{fixedPriceMinor:500,products:[{id:current+'-dish'}]}}],nextCursor:cursor?null:'next'}
  }})
  page.currentTableRequest=()=>({scope:'x'});page.isCurrentTableRequest=()=>true
  page.setData({orderReady:true})
  await page.openIssuedCouponEntry(target)
  assert.deepEqual(ids,[[undefined,target],['next',target]])
  assert.deepEqual(Array.from(page.data.couponProducts,p=>p.id),['coupon-2-dish'])
})

test('history pagination keeps previous orders visible and sends the selected order to contact',async()=>{
  const next=deferred()
  const {page,state}=pageFixture('account',{getCustomerOrderHistory:async cursor=>cursor?next.promise:Array.from({length:30},(_,i)=>({publicId:'ORD-'+i,items:[]}))})
  page.historyMode=true;await page.loadData()
  const more=page.loadMoreHistory()
  assert.equal(page.data.loading,false);assert.equal(page.data.loadingMore,true);assert.equal(page.data.orders.length,30)
  page.contactOrder(tap('ORD-1'))
  assert.ok(state.calls.some(([kind,opts])=>kind==='navigate'&&opts.url.endsWith('order=ORD-1')))
  next.resolve([{publicId:'ORD-31',items:[]}]);await more
  assert.equal(page.data.orders.length,31)
})
