import {readFileSync} from 'node:fs'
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

test('the table menu stays browsable when an earlier cart read failed', async () => {
  const catalog = deferred()
  const h = createOrderPage({overrides:{
    getMenu: async options => { await catalog.promise; options.onFirstPage(h.menu.slice(0,10)); return h.menu },
    getSharedCart: async () => { throw Object.assign(Error('unavailable'), {statusCode:503}) },
  }})
  try {
    await h.page.preparePage()
    catalog.resolve()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.page.data.products.length, h.menu.length)
    assert.ok(h.page.data.visibleProducts.length)
    assert.equal(h.page.data.orderReady, false)
    assert.equal(h.page.data.firstPageAddReady, false)
    assert.equal(await h.page.addProduct(tap('p-0')), false)
  } finally { catalog.resolve(); h.dispose() }
})

test('an accepted add with a lost reply reads the shared cart before another tap', async () => {
  const readback = deferred(), writeStarted = deferred()
  let posts = 0
  const h = createOrderPage({overrides:{
    getSharedCart: async () => posts ? readback.promise : h.state.cart,
    adjustSharedCart: async () => {
      posts++
      writeStarted.resolve()
      throw Object.assign(Error('response lost'), {code:'NETWORK_ERROR'})
    },
  }})
  try {
    await h.page.preparePage()
    const adding = h.page.addProduct(tap('p-0'))
    await writeStarted.promise
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.page.data.orderReady, false)
    await h.page.addProduct(tap('p-0'))
    assert.equal(posts, 1)
    readback.resolve({generation:1,version:1,totalAmountMinor:800,lines:[{productId:'p-0',name:'商品0',quantity:1,unitPriceMinor:800,subtotalAmountMinor:800,available:true}]})
    await adding
    assert.equal(h.page.data.cartCount, 1)
    assert.equal(h.page.data.orderReady, true)
  } finally { readback.resolve(h.state.cart); h.dispose() }
})

test('a server price change invalidates the open detail and leaves unrelated details alone', async () => {
  const h = createOrderPage()
  try {
    await h.page.preparePage()
    h.page.openProductDetail(tap('p-0'))
    await h.page.refreshMenuWindow(h.page.currentTableRequest())
    assert.equal(h.page.data.detailProduct.productId,'p-0')
    h.menu[0].amountMinor = 1300
    await h.page.refreshMenuWindow(h.page.currentTableRequest())
    assert.equal(h.page.data.detailProduct,null)
    assert.equal(h.page.data.products.find(p=>p.productId==='p-0').amountMinor,1300)
  } finally { h.dispose() }
})

test('a verified original checkout is accessible while the menu is still loading', async () => {
  const catalog = deferred(), started = deferred()
  let reads = 0, writes = 0
  const h = createOrderPage({overrides:{
    checkoutSharedCart: async () => { writes++; throw Error('unexpected resubmission') },
    getMenu: async () => { started.resolve(); await catalog.promise; return h.menu },
    getCheckoutStatus: async key => { assert.equal(key,'original-only'); reads++; return {order:null} },
  }})
  h.state.storage.set('mbox.pending.guest.checkout.v1',{tableScope:'test-qr-a:test-cart-scope-a',idempotencyKey:'original-only',expectedVersion:0,expectedGeneration:1})
  try {
    const loading = h.page.preparePage()
    await started.promise
    assert.equal(h.page.data.checkoutLocked,true)
    await h.page.openCheckout()
    assert.equal(reads,1)
    assert.equal(h.page.data.lookupMissing,true)
    await h.page.retryOriginalSubmission()
    assert.equal(writes,0)
    catalog.resolve(); await loading
  } finally { catalog.resolve(); h.dispose() }
})

test('WeChat bill confirmation completes while the optional notification panel is open', async () => {
  const notification = deferred(), promptOpened = deferred()
  let bills = 0, nativeCalls = 0
  const {page,wx,state} = pageFixture('order',{getTableOrders:async id=>{
    bills++; return [{publicId:id,paymentStatus:'paid',payableAmountMinor:0}]
  }})
  const request = page.beginTableRequest(state.session)
  const pending = {orderPublicId:'order-a',paymentPublicId:'payment-a',tableScope:JSON.stringify(state.session),retryIdempotencyKey:'retry-a'}
  state.storage.set('mbox.pending.guest.payment.v1',pending)
  page.data.pendingPayment = pending
  wx.requestPayment = args => { nativeCalls++; args.success() }
  page.offerOrderNotifications = () => { promptOpened.resolve(); return notification.promise }
  const action = {status:'pending',presentation:'jsapi',payload:{timeStamp:'1',nonceStr:'x',package:'prepay_id=x',signType:'RSA',paySign:'test'}}
  const paying = page.handlePaymentAction(action,request)
  try {
    await promptOpened.promise
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(bills,1)
    assert.equal(page.data.paymentResult?.kind,'success')
    assert.equal(nativeCalls,1)
  } finally { notification.resolve(); await paying }
})

test('menu refresh replaces a recommendation price and drops a sold-out suggestion', async () => {
  const h = createOrderPage()
  try {
    await h.page.preparePage()
    h.page.setData({recommendations: [{productId:'p-0',amountMinor:800,priceText:'¥8.00',separateAmountMinor:1600,savingsAmountMinor:800,savingsText:'旧优惠'}, {productId:'p-1'}]})
    h.menu[0].amountMinor = 2000
    h.menu[1].available = false
    await h.page.refreshMenuWindow(h.page.currentTableRequest())
    assert.equal(h.page.data.recommendations.length,1)
    assert.equal(h.page.data.recommendations[0].priceText,h.page.data.products.find(p=>p.productId==='p-0').priceText)
    assert.equal(h.page.data.recommendations[0].savingsText,'')
  } finally { h.dispose() }
})

test('an older refresh cannot replace the snapshot of the displayed menu', async () => {
  const old = deferred(), started = deferred()
  let reads = 0
  const h = createOrderPage({overrides:{getMenu:async options => {
    if (!options.onUnchanged) return h.menu
    const version = ++reads
    if (version === 1) { started.resolve(); await old.promise }
    options.onSnapshot({revision:version})
    return h.menu.map(item => ({...item,amountMinor:version*1000}))
  }}})
  try {
    await h.page.preparePage()
    const first = h.page.refreshMenuWindow(h.page.currentTableRequest())
    await started.promise
    await h.page.refreshMenuWindow(h.page.currentTableRequest())
    old.resolve(); await first
    assert.equal(h.page.menuSnapshot.value.revision,2)
    assert.equal(h.page.data.products[0].amountMinor,2000)
  } finally { old.resolve(); h.dispose() }
})

test('after a lost add reply checkout stays blocked offline and recovers on a fresh cart read', async () => {
  let offline = false, writes = 0, reads = 0
  const h = createOrderPage({overrides:{
    adjustSharedCart: async () => { writes++; offline=true; throw Object.assign(Error('gateway'),{statusCode:504}) },
    getSharedCart: async () => { reads++; if (offline) throw Error('offline'); return h.state.cart },
  }})
  try {
    await h.page.preparePage()
    await h.page.addProduct(tap('p-1'))
    assert.equal(h.page.data.orderReady,false)
    await h.page.addProduct(tap('p-1'))
    await h.page.openCheckout()
    assert.equal(writes,1)
    assert.equal(h.page.data.checkoutConfirmVisible,false)
    offline=false
    const before = reads
    await Promise.all([h.page.retryOrderLoad(),h.page.retryOrderLoad()])
    assert.equal(reads-before,1)
    assert.equal(h.state.calls.filter(call=>call==='menu').length,1)
    assert.equal(h.page.data.orderReady,true)
    assert.equal(h.page.data.cartCount,0)
  } finally { h.dispose() }
})

for (const operation of ['remove', 'clear']) {
  test('lost ' + operation + ' reply reconciles once with the current table cart', async () => {
    let writes = 0
    const mutate = async () => {
      writes++
      h.state.cart = {generation:1,version:2,lines:[],totalAmountMinor:0}
      throw Object.assign(Error('lost acknowledgement'), {code:'NETWORK_ERROR'})
    }
    const h = createOrderPage({overrides:{clearSharedCart:mutate, removeSharedCartLine:mutate}})
    h.page.dialogs = {showModal: options => options.success({confirm:true}),showToast:()=>{}}
    try {
      await h.page.preparePage()
      await h.page.addProduct(tap('p-0'))
      assert.equal(h.page.data.cartCount,1)
      if (operation === 'clear') await h.page.clearCart()
      else await h.page.removeCartLine(tap('p-0'))
      assert.equal(h.page.data.cartCount,0)
      assert.equal(h.page.data.cartVersion,2)
      assert.equal(writes,1)
    } finally { h.dispose() }
  })
}

test('rejecting a cart clear preserves any original checkout recorded while the request was in flight', async () => {
  const reply = deferred(), started = deferred()
  const h = createOrderPage({overrides:{clearSharedCart:() => { started.resolve(); return reply.promise }}})
  h.page.dialogs = {showModal: options => options.success({confirm:true}),showToast:()=>{}}
  try {
    await h.page.preparePage()
    await h.page.addProduct(tap('p-0'))
    const clearing = h.page.clearCart()
    await started.promise
    const attempt = {tableScope:'test-qr-a:test-cart-scope-a', idempotencyKey:'other-checkout'}
    h.state.storage.set('mbox.pending.guest.checkout.v1',attempt)
    h.page.setData({checkoutLocked:true})
    reply.reject(Object.assign(Error('expired identity'),{code:'WECHAT_IDENTITY_REQUIRED'}))
    await clearing
    assert.equal(h.state.storage.get('mbox.pending.guest.checkout.v1'),attempt)
    assert.equal(h.page.data.checkoutLocked,true)
  } finally { h.dispose() }
})

test('a sole store child is visible without a redundant all button',async()=>{
  const h=createOrderPage({menuCount:2})
  try {
    const group={categoryParentCode:'soft',categoryParentName:'软饮',categoryCode:'soda',categoryName:'气泡水',categoryButtonLabels:{en:'Soda'},categoryParentButtonLabels:{en:'Soft drinks'}}
    for(const product of h.menu) Object.assign(product,group)
    await h.page.preparePage()
    h.page.selectCategory({currentTarget:{dataset:{code:'soft'}}})
    assert.deepEqual(Array.from(h.page.data.subcategories, c => c.code), ['soda'])
    assert.equal(h.page.data.visibleProducts.length,2)
    assert.equal(h.page.data.categories.find(row=>row.code==='soft').buttonLabels.en,'Soft drinks')
    Object.assign(h.menu[1],{categoryParentCode:null,categoryParentName:null,categoryCode:'soft',categoryName:'软饮'})
    await h.page.preparePage()
    h.page.selectCategory({currentTarget:{dataset:{code:'soft'}}})
    assert.deepEqual(Array.from(h.page.data.subcategories,row=>row.code),['all','soda'])
    assert.equal(h.page.data.subcategories[1].buttonLabels.en,'Soda')
    h.page.selectSubcategory({currentTarget:{dataset:{code:'soda'}}})
    assert.equal(h.page.data.visibleProducts.length,1)
  } finally {h.dispose()}
})

test('a configured bundle is reachable through its only child and the complete bundle catalogue', async () => {
  const select = code => ({currentTarget:{dataset:{code}}})
  for (const browseOnly of [true, false]) {
    const h = createOrderPage({menuCount:3})
    try {
      Object.assign(h.menu[0], {
        name:'下午茶套餐', productKind:'bundle', categoryCode:'tea', categoryName:'下午茶',
        categoryParentCode:'benefits', categoryParentName:'会员福利',
        categoryParentButtonLabels:{en:'Member Benefits'}, categoryButtonLabels:{en:'Afternoon Tea'},
        available:false, availabilityStatus:'scheduled', availableFrom:'12:00', availableUntil:'18:00',
      })
      Object.assign(h.menu[1], {productKind:'bundle', categoryCode:'bundles', categoryName:'组合甄选'})
      if (browseOnly) await h.page.loadBrowseData('')
      else await h.page.preparePage()
      const page = h.page
      assert.equal(page.data.browseOnly, browseOnly)
      const ids = () => Array.from(page.data.visibleProducts, product => product.productId)
      assert.equal(ids().filter(id => id === 'p-0').length, 1)
      const root = page.data.categories.find(category => category.code === 'benefits')
      assert.equal(root.name, '会员福利')
      assert.equal(root.buttonLabels.en, 'Member Benefits')
      page.selectCategory(select(root.code))
      const child = page.data.subcategories.find(category => category.code === 'tea')
      assert.equal(child.name, '下午茶')
      assert.equal(child.buttonLabels.en, 'Afternoon Tea')
      page.selectSubcategory(select(child.code))
      assert.deepEqual(ids(), ['p-0'])
      assert.equal(page.data.visibleProducts[0].available, false)
      page.selectCategory(select('bundles'))
      assert.deepEqual(ids().sort(), ['p-0','p-1'])
      page.selectCategory(select('all'))
      assert.deepEqual(ids().sort(), ['p-0','p-1','p-2'])
    } finally { h.dispose() }
  }
})

test('store category codes and names remain separate from shortcuts and legacy fallback groups', async () => {
  const rows = [
    {categoryCode:'123', categoryName:'其他', categorySortOrder:200},
    {categoryParentCode:'other', categoryParentName:'其他烈酒', categoryCode:'gin', categoryName:'金酒'},
    {productKind:'bundle', categoryCode:'bundles', categoryName:'组合甄选', categorySortOrder:2},
    {categoryCode:'all', categoryName:'精选', categorySortOrder:4},
    {categoryParentCode:'recommendation', categoryParentName:'推荐酒单', categoryCode:'daily', categoryName:'当日精选'},
    {categoryCode:'wmls', categoryName:'wmls', categorySortOrder:1},
    {categoryCode:'constructor', categoryName:''},
    {categoryCode:'cocktail', categoryName:'cocktail'},
  ]
  const select = code => ({currentTarget:{dataset:{code}}})
  for (const browse of [true, false]) {
    const h = createOrderPage({menuCount:rows.length})
    try {
      rows.forEach((row, i) => Object.assign(h.menu[i], row))
      if (browse) await h.page.loadBrowseData()
      else await h.page.preparePage()
      const page = h.page
      const roots = page.data.categories
      assert.equal(new Set(Array.from(roots, row => row.code)).size, roots.length)
      for (const [code, name, id] of [
        ['123','其他','p-0'], ['other','其他烈酒','p-1'], ['bundles','组合甄选','p-2'],
        ['@category:all','精选','p-3'], ['@category:recommendation','推荐酒单','p-4'],
        ['wmls','wmls','p-5'], ['@uncategorized','未分类','p-6'], ['cocktails','鸡尾酒','p-7'],
      ]) {
        assert.equal(roots.find(row => row.code === code)?.name, name)
        page.selectCategory(select(code))
        assert.deepEqual(Array.from(page.data.visibleProducts, row => row.productId), [id])
      }
      page.selectCategory(select('all'))
      assert.equal(page.data.visibleProducts.length, rows.length)
    } finally { h.dispose() }
  }
})

test('ticket category buttons, date filter and cross-category search use the store hierarchy and language', async () => {
  const select = code => ({currentTarget:{dataset:{code}}})
  const base = {id:'friday', name:'整桌座位', startsAt:'2026-12-11T12:00:00Z', endsAt:'2026-12-11T14:00:00Z',
    priceMinor:8000, remaining:1, categoryCode:'all', categoryName:'周五现场', categoryButtonLabels:{en:'Friday Live'},
    categoryParentCode:'show', categoryParentName:'门票', categoryParentButtonLabels:{en:'Tickets'}, topCategorySortOrder:4}
  for (const browse of [false,true]) {
    let offers = [base, {...base,id:'saturday',startsAt:'2026-12-12T12:00:00Z',endsAt:'2026-12-12T14:00:00Z',
      categoryCode:null,categoryName:null,categoryButtonLabels:null,categoryParentCode:null,categoryParentName:null,categoryParentButtonLabels:null}]
    const h = createOrderPage({menuCount:1,overrides:{getTableTicketOffers:async()=>offers}})
    try {
      Object.assign(h.menu[0],{categoryCode:'house',categoryName:'店内饮品',categoryButtonLabels:{en:'House Drinks'}})
      if (browse) await h.page.loadBrowseData('')
      else await h.page.preparePage()
      const page = h.page
      await page.loadTableTicketOffers()
      assert.equal(page.data.categories.find(r => r.code === 'show').buttonLabels.en,'Tickets')
      assert.equal(page.data.categories.find(r => r.code === 'show').sortOrder,4)
      page.selectCategory(select('show'))
      assert.deepEqual(Array.from(page.data.visibleTickets,r=>r.id), ['friday','saturday'])
      assert.deepEqual(Array.from(page.data.subcategories,r=>r.code), ['all','@category:all'])
      assert.equal(page.data.subcategories[1].buttonLabels.en,'Friday Live')
      page.selectSubcategory(select('@category:all'))
      assert.deepEqual(Array.from(page.data.visibleTickets,r=>r.id), ['friday'])
      page.selectCategory(select('show'))
      page.chooseTicketDay({currentTarget:{dataset:{day:'2026-12-12'}}})
      assert.deepEqual(Array.from(page.data.visibleTickets,r=>r.id), ['saturday'])
      page.setData({uiLanguage:'en',uiMenuDescriptions:{}})
      page.selectCategory(select('house'))
      page.onSearchInput({detail:{value:'Friday Live'}})
      assert.deepEqual(Array.from(page.data.visibleTickets,r=>[r.id,r.searchCategory]), [['friday','Friday Live']])
      page.clearMenuSearch()
      page.selectCategory(select('show'))
      page.onSearchInput({detail:{value:'House Drinks'}})
      assert.deepEqual(Array.from(page.data.visibleProducts,r=>[r.productId,r.searchCategory]), [['p-0','House Drinks']])
      page.clearMenuSearch()
      offers = [{...base, categoryParentName:'演出活动'}]
      await page.loadTableTicketOffers()
      assert.equal(page.data.categories.find(r=>r.code==='show').name,'演出活动')
      assert.notEqual(page.data.ticketCategoryCode,'show')
    } finally { h.dispose() }
  }
})

test('recovering network retries failed photos without disturbing the cart, filters or loaded images',async()=>{
  const h=createOrderPage({menuCount:3})
  try {
    await h.page.preparePage()
    const page=h.page,first=page.data.products[0],second=page.data.products[1]
    const event={type:'error',currentTarget:{dataset:{id:first.productId,imageIndex:0,loadGeneration:page.data.menuImageGeneration}}}
    page.productImageFailed(event);page.productImageFailed(event)
    assert.equal(page.data.visibleProducts[0].imageFailed,true)
    const version=page.data.cartVersion,category=page.data.selectedCategory,other=second.listImageUrl
    page.retryFailedMenuImages()
    assert.equal(page.data.products[0].imageFailed,false)
    assert.equal(page.data.visibleProducts[0].imageFailed,false)
    assert.match(page.data.visibleProducts[0].listImageUrl,/menu-thumbnail/)
    assert.equal(second.listImageUrl,other)
    assert.equal(page.data.cartVersion,version)
    assert.equal(page.data.selectedCategory,category)
  } finally {h.dispose()}
})

test('ticket date remains binding during cross-category search and can be cleared without losing the query', () => {
  const {page} = pageFixture('order')
  page.ticketMenuRows = [
    {id:'one', day:'2026-12-11', name:'冬季演出'},
    {id:'two', day:'2026-12-12', name:'冬季演出特别场'},
  ]
  page.setData({selectedCategory:page.data.ticketCategoryCode, selectedSubcategory:'all',
    products:[{productId:'drink', name:'演出特饮', categoryCode:'drink', available:true}]})
  page.chooseTicketDay({currentTarget:{dataset:{day:'2026-12-11'}}})
  page.onSearchInput({detail:{value:'演出'}})
  assert.deepEqual(Array.from(page.data.visibleTickets, t => t.id), ['one'])
  assert.equal(page.data.visibleProducts[0].productId, 'drink')
  page.onSearchInput({detail:{value:'特别场'}})
  assert.equal(page.data.visibleTickets.length, 0)
  page.chooseTicketDay({currentTarget:{dataset:{day:''}}})
  assert.equal(page.data.searchText, '特别场')
  assert.deepEqual(Array.from(page.data.visibleTickets, t => t.id), ['two'])
})

test('both menu templates keep search and remove the availability switch in all languages', () => {
  for (const view of ['index', 'localized']) {
    const markup = readFileSync(new URL('../miniprogram/pages/order/' + view + '.wxml', import.meta.url), 'utf8')
    assert.doesNotMatch(markup, /onlyAvailable|toggleOnlyAvailable|available-filter|只看现在可点|查看详情了解内容/)
    assert.equal(markup.match(/bindinput="onSearchInput"/g)?.length, 2)
    assert.equal(markup.match(/bindtap="clearMenuSearch"/g)?.length, 2)
  }
})

for (const mode of ['browse', 'table']) {
  test(mode + ' keeps sold out items, schedules and ticket states visible through search and reset', async () => {
    const h = createOrderPage({menuCount:4})
    try {
      Object.assign(h.menu[0], {available:false, availabilityStatus:'scheduled', availableFrom:'18:00', availableUntil:'02:00'})
      Object.assign(h.menu[1], {name:'售罄测试商品', available:false, availabilityStatus:'inventory_unavailable'})
      h.menu[2].specification = '330 ml'
      if (mode === 'browse') await h.page.loadBrowseData()
      else await h.page.preparePage()
      h.page.ticketMenuRows = [{id:'sold',saleText:'已停售'}, {id:'open',saleText:''}]
      h.page.selectCategory({currentTarget:{dataset:{code:'all'}}})
      const before = Array.from(h.page.data.visibleProducts)
      assert.equal(typeof h.page.toggleOnlyAvailable, 'undefined')
      assert.equal('onlyAvailable' in h.page.data, false)
      assert.equal(before.length, 4)
      assert.equal(before.find(p => p.productId === 'p-0').salesTimeText, '18:00–次日02:00')
      assert.equal(before.find(p => p.productId === 'p-0').scheduledDisplay, true)
      assert.equal(before.find(p => p.productId === 'p-1').availabilityText, '已售罄')
      assert.equal(before.find(p => p.productId === 'p-2').specification, '330 ml')
      assert.deepEqual(Array.from(h.page.data.visibleTickets, t => t.id), ['sold','open'])
      h.page.onSearchInput({detail:{value:'售罄测试商品'}})
      assert.deepEqual(Array.from(h.page.data.visibleProducts, p => p.productId), ['p-1'])
      assert.equal(h.page.data.visibleProducts[0].available, false)
      h.page.clearMenuSearch()
      assert.deepEqual(Array.from(h.page.data.visibleProducts, p => p.productId), before.map(p => p.productId))
      assert.deepEqual(Array.from(h.page.data.visibleTickets, t => t.id), ['sold','open'])
    } finally { h.dispose() }
  })
}

test('a table cart updates the product quantity and subtotal together and ignores an older reply', async () => {
  const h = createOrderPage()
  try {
    await h.page.preparePage()
    await h.page.addProduct(tap('p-0'))
    const {cart,cartVersion,cartGeneration} = h.page.data
    assert.equal(h.page.data.cartQuantityByProduct['p-0'], 1)
    const cartState = {generation:cartGeneration, version:cartVersion+1, totalAmountMinor:2400}
    h.page.updateCart([cart[0], {...cart[0],quantity:2,subtotalAmountMinor:1600}], cartState)
    assert.equal(h.page.data.cartQuantityByProduct['p-0'], 3)
    assert.equal(h.page.data.cartTotalCompact, '¥24')
    assert.equal(h.page.updateCart([], {...cartState,version:cartVersion}), false)
    assert.equal(h.page.data.cartQuantityByProduct['p-0'], 3)
    h.page.updateCart([], {...cartState,version:cartVersion+2,totalAmountMinor:0})
    assert.equal(h.page.data.cartQuantityByProduct['p-0'], undefined)
    assert.equal(h.page.data.cartTotalCompact, '¥0')
  } finally { h.dispose() }
})

function rescannedCartFixture(overrides = {}) {
  let visit = 'test-cart-scope-a'
  const h = createOrderPage({ overrides: {
    getGuestSession: async () => {
      h.state.calls.push('identity')
      h.state.session.cartScope = visit
      return { data: { status: 'active', cartProtocolVersion: 2, table: { code: h.state.session.tableCode } } }
    },
    checkCheckoutCouponAvailability: async () => ({ available: false }),
    getCheckoutPoints: async () => ({ ticketCheckout: false }),
    prepareSharedCartUpgrade: async () => ({ status: 'not_offered' }),
    ...overrides,
  } })
  function scan({ code = 'A01', cartScope = visit, connected = false } = {}) {
    visit = cartScope
    h.state.session = { ...h.state.session, tableCode: code,
      scanNonce: h.state.session.scanNonce + '-next', cartScope: connected ? visit : '' }
  }
  return { ...h, scan }
}

for (const entry of ['openCheckout', 'openCartDetails', 'confirmCheckout']) {
  for (const connected of [false, true]) {
    test('rescan refreshes ' + entry + ' once and requires fresh confirmation, already connected=' + connected, async () => {
      const writes = []
      const accepted = deferred()
      const h = rescannedCartFixture({ checkoutSharedCart: async (input, key) => {
        writes.push({ input, key })
        await accepted.promise
        return { data: { order: { publicId: 'ORDER-1' }, settlement: { payableAmountMinor: 1600 },
          sharedCart: { generation: 2, version: 0, totalAmountMinor: 0, lines: [] } } }
      } })
      try {
        await h.page.preparePage()
        await h.page.addProduct(tap('p-0'))
        if (entry === 'confirmCheckout') await h.page.openCheckout()
        const added = h.state.cart.lines[0]
        h.state.cart = { ...h.state.cart, version: 2, totalAmountMinor: 1600, lines: [
          added, { ...added, productId: 'p-1', name: h.menu[1].name },
        ] }
        h.scan({ connected })
        await Promise.all([h.page[entry](), h.page[entry](), h.page.confirmCheckout()])
        assert.equal(h.state.calls.filter(s => s === 'identity').length, 2)
        assert.equal(h.state.calls.filter(s => s === 'cart').length, 2)
        assert.equal(h.page.data.checkoutConfirmVisible, false)
        assert.equal(h.page.data.cartCount, 2)
        assert.equal(h.page.data.cartTotal, '¥16.00')
        assert.match(h.page.data.success, /购物车已刷新/)
        await h.page.confirmCheckout() // A queued tap from the dismissed sheet.
        assert.equal(writes.length, 0)
        await h.page.openCheckout()
        await h.page.walletCheck?.promise
        const pay = h.page.confirmCheckout()
        await h.page.confirmCheckout()
        accepted.resolve()
        await pay
        assert.equal(writes.length, 1)
        assert.equal(writes[0].input.expectedVersion, 2)
        assert.ok(writes[0].key)
      } finally { accepted.resolve(); h.dispose() }
    })
  }
}

test('rescan with an unknown checkout reads only the original key', async () => {
  const writes = [], lookups = []
  let original = null
  const h = rescannedCartFixture({
    checkoutSharedCart: async (_input, key) => { writes.push(key); throw Error('lost checkout reply') },
    getCheckoutStatus: async key => { lookups.push(key); return { order: original } },
  })
  try {
    await h.page.preparePage()
    await h.page.addProduct(tap('p-0'))
    await h.page.submitOrder(null, false)
    assert.equal(h.page.data.checkoutLocked, true)
    h.scan()
    original = { publicId: 'ORIGINAL', paymentStatus: 'paid', status: 'submitted' }
    await Promise.all([h.page.openCheckout(), h.page.openCheckout()])
    assert.equal(h.page.data.lookupOrder.id, 'ORIGINAL')
    assert.equal(h.page.data.checkoutConfirmVisible, false)
    assert.equal(writes.length, 1)
    assert.deepEqual(lookups, [writes[0], writes[0]])
  } finally { h.dispose() }
})

test('rescan during confirmation invalidates the old click even after reconnecting to the same visit', async () => {
  const untilReady = deferred()
  const h = rescannedCartFixture()
  try {
    await h.page.preparePage()
    await h.page.addProduct(tap('p-0'))
    await h.page.openCheckout()
    await h.page.walletCheck?.promise
    h.page.checkoutUpgradeReady = () => untilReady.promise
    const pending = h.page.confirmCheckout()
    assert.equal(h.page.data.busy, true)
    h.scan({ connected: true })
    untilReady.resolve(true)
    await pending
    assert.equal(h.page.data.checkoutConfirmVisible, false)
    assert.match(h.page.data.success, /购物车已刷新/)
    assert.equal(h.state.calls.includes('submit'), false)
  } finally { untilReady.resolve(true); h.dispose() }
})

test('scanning another table loads only its empty cart and discards the old confirmation', async () => {
  const h = rescannedCartFixture()
  try {
    await h.page.preparePage()
    await h.page.addProduct(tap('p-0'))
    await h.page.openCheckout()
    h.state.cart = { generation: 1, version: 0, totalAmountMinor: 0, lines: [] }
    h.scan({ code: 'B02', cartScope: 'other-visit' })
    await h.page.confirmCheckout()
    assert.equal(h.page.data.table.code, 'B02')
    assert.equal(h.page.data.cartCount, 0)
    assert.equal(h.page.data.checkoutConfirmVisible, false)
    assert.equal(h.state.calls.includes('submit'), false)
  } finally { h.dispose() }
})

test('a rescan while the order is being created looks up the committed order without a second POST', async () => {
  const reply = deferred(), sent = deferred()
  const writes = [], lookups = []
  const h = rescannedCartFixture({
    checkoutSharedCart: async (_input, key) => { writes.push(key); sent.resolve(); await reply.promise; throw Error('reply lost') },
    getCheckoutStatus: async key => { lookups.push(key); return { order: { publicId: 'ORDER-1', paymentStatus: 'paid', status: 'submitted' } } },
  })
  try {
    await h.page.preparePage()
    await h.page.addProduct(tap('p-0'))
    await h.page.openCheckout()
    await h.page.walletCheck?.promise
    const paying = h.page.confirmCheckout()
    await sent.promise
    h.scan()
    await h.page.confirmCheckout()
    reply.resolve()
    await paying
    assert.equal(h.page.data.lookupOrder?.id, 'ORDER-1')
    assert.equal(h.page.data.checkoutConfirmVisible, false)
    assert.equal(writes.length, 1)
    assert.deepEqual(lookups, writes)
  } finally { reply.resolve(); h.dispose() }
})

test('an unavailable cart after a rescan leaves the checkout closed and supports a read retry', async () => {
  let failCart = false
  const h = rescannedCartFixture({ getSharedCart: async () => {
    if (failCart) throw Object.assign(Error('unavailable'), { code: 'SHARED_CART_UNAVAILABLE' })
    return h.state.cart
  } })
  try {
    await h.page.preparePage()
    await h.page.addProduct(tap('p-0'))
    await h.page.openCheckout()
    failCart = true
    h.scan()
    await h.page.confirmCheckout()
    assert.equal(h.page.data.orderReady, false)
    assert.equal(h.page.data.checkoutConfirmVisible, false)
    assert.ok(h.page.data.error)
    failCart = false
    await h.page.retryOrderLoad()
    assert.equal(h.page.data.orderReady, true)
    assert.equal(h.page.data.cartCount, 1)
    assert.equal(h.state.calls.includes('submit'), false)
  } finally { h.dispose() }
})

for (const switched of [false,true]) test('pending points checkout protects the owner and keeps a read-only cart after '+(switched?'member change':'logout'),async()=>{
  const principal='mbox.wechat.identity.principal.v1'
  const pending='mbox.pending.guest.checkout.v1'
  const late=deferred(),poll=deferred(),sent=[]
  let quantity=1,reads=0
  const scan = {path:'pages/order/index',query:{scene:'abcdefgh01234567abcdefgh01234567'}}
  const connection = {status:'active',cartProtocolVersion:2,cartScope:'isolated_table_visit_001',table:{code:'BAR3',displayName:'吧台3'}}
  function cart(quantity) {
    return {generation:1,version:quantity,totalAmountMinor:800*quantity,lines:[
      {productId:'p-0',name:'商品0',quantity,unitPriceMinor:800,subtotalAmountMinor:800*quantity,available:true,
        portionIds:Array.from({length:quantity},(_,i)=>'PORTION-'+i)},
    ]}
  }
  const h=createOrderPage({realScan:true,pollCart:true,menuCount:2,overrides:{
    getGuestSession:async()=>{h.session.rememberTableConnection(connection);return {data:connection}},
    getCheckoutPoints:async()=>({ticketCheckout:false}),
    getCustomerBenefitWallet:async()=>({items:[],nextCursor:null}),checkCheckoutCouponAvailability:async()=>({available:false}),
    prepareSharedCartUpgrade:async()=>({status:'not_offered'}),
    getSharedCart:async()=>{if(quantity===2)poll.resolve();return cart(quantity)},
    getAssistedPointsProposal:async()=>({id:'REQUEST-A',cart_generation:1,cart_version:1,expires_at:new Date(Date.now()+60000).toISOString()}),
    adoptAssistedPointsProposal:async()=>({cart:cart(1),notes:{},quote:{id:'QUOTE-A',generation:1,version:1,current:true,pointsUsed:8,payableMinor:0,expiresAt:new Date(Date.now()+60000).toISOString()}}),
    getCheckoutStatus:async()=>++reads===2?late.promise:{order:null},
    checkoutSharedCart:async(_input,key)=>{
      sent.push(key)
      if(sent.length===1)throw Error('lost response')
      throw Object.assign(Error('本次未提交'),{code:'ASSISTED_POINTS_REPLACED',commitDisposition:'not_committed',statusCode:409})
    },
  }})
  const {page,state:{storage}}=h
  try {
    storage.set(principal,{principalId:'A'})
    h.app.onShow(scan);await page.onShow();await page.orderExtrasPending;await page.readStaffPoints();await page.adoptStaffPoints();await page.confirmCheckout()
    assert.equal(page.data.checkoutLocked,true)
    assert.equal(page.data.lookupMissing,true)
    const lookup=page.checkOriginalCheckout()
    assert.equal(reads,2)
    h.auth.clearCustomerSession();h.auth.markMembershipLoggedOut()
    if(switched){storage.set(principal,{principalId:'B'});h.auth.clearMembershipLoggedOut()}
    late.resolve({order:null});await lookup
    assert.equal(page.data.lookupMissing,false)
    page.onHide();await page.onShow();await page.orderExtrasPending
    h.app.onShow(scan);await page.scanReload.reload;await page.openCheckout()
    assert.equal(page.data.lookupMissing,false)
    assert.match(page.data.lookupText,/切回.*会员.*服务员/)
    await page.retryOriginalSubmission();await page.retryCheckout()
    assert.equal(reads,2)
    assert.equal(sent.length,1)
    quantity=2
    page.stopSharedCartPolling();page.scheduleSharedCartPoll(1)
    await Promise.race([poll.promise,sleep(500)]);await sleep(0)
    assert.equal(page.data.cartCount,2)
    assert.equal(page.data.checkoutLocked,true)
    assert.equal(storage.get(pending).idempotencyKey,sent[0])
    page.onHide();storage.set(principal,{principalId:'A'});h.auth.clearMembershipLoggedOut()
    await page.onShow();await page.openCheckout()
    assert.equal(page.data.lookupMissing,true)
    await page.retryOriginalSubmission()
    assert.equal(page.data.checkoutLocked,false)
    assert.equal(page.data.cartCount,2)
    assert.equal(storage.has(pending),false)
    assert.deepEqual(sent,[sent[0],sent[0]])
  } finally {h.dispose()}
})
