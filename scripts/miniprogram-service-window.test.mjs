import assert from 'node:assert/strict'
import test from 'node:test'
import {createOrderPage,deferred} from './test-support/order-performance-harness.mjs'
for(const platform of ['miniprogram','alipay-miniprogram']) {
 test(`${platform}: minute refresh updates availability without resetting the page or dropping cart portions`,async()=>{
  let read=0
  const h=createOrderPage({platform,overrides:{getMenu:async()=>[{productId:'p-0',name:'限时菜品',amountMinor:800,available:read++===0,unavailableReason:'本时段已结束'}]}})
  try {
   await h.page.preparePage();await h.page.addProduct({currentTarget:{dataset:{id:'p-0'}}})
   const request=h.page.currentTableRequest(),cartCount=h.page.data.cartCount
   assert.ok(h.page.menuWindowTimer)
   assert.equal(await h.page.refreshMenuWindow(request),true)
   assert.equal(h.page.data.products[0].available,false)
   assert.equal(h.page.data.cartCount,cartCount)
   assert.equal(h.page.currentTableRequest().generation,request.generation)
   h.page.stopMenuWindowRefresh();assert.equal(h.page.menuWindowTimer,null)
  } finally {h.dispose()}
 })
 test(`${platform}: a boundary refresh from the previous table cannot change the new menu`,async()=>{
  const h=createOrderPage({platform});try{
   await h.page.preparePage();const old=h.page.currentTableRequest()
   h.state.session={tableCode:'B02',tableToken:'new-token',cartScope:'new-scope',scanNonce:'new'}
   await h.page.preparePage();const before=h.page.data.products
   assert.equal(await h.page.refreshMenuWindow(old),false);assert.equal(h.page.data.products,before)
  } finally{h.dispose()}
 })
}
for(const platform of ['miniprogram','alipay-miniprogram']) {
 test(`${platform}: failed minute refresh retains menu and original payment, explicit retry clears the warning`,async()=>{
  let fail=false
  const h=createOrderPage({platform,overrides:{getMenu:async()=>{if(fail)throw Error('offline');return [{productId:'p-0',name:'原菜',amountMinor:800,available:true}]}}})
  try{
   await h.page.preparePage();await h.page.addProduct({currentTarget:{dataset:{id:'p-0'}}})
   const products=h.page.data.products,cartCount=h.page.data.cartCount,original={key:'unknown-payment',orderId:'original-order'}
   h.page.checkoutOperation=original;fail=true
   assert.equal(await h.page.refreshMenuWindow(h.page.currentTableRequest()),false)
   assert.equal(h.page.data.menuUpdatePending,true);assert.equal(h.page.data.products,products);assert.equal(h.page.data.cartCount,cartCount);assert.equal(h.page.checkoutOperation,original)
   fail=false;await h.page.retryMenuWindow()
   assert.equal(h.page.data.menuUpdatePending,false);assert.equal(h.page.data.menuUpdateBusy,false);assert.ok(h.page.data.menuUpdatedAt);assert.equal(h.page.checkoutOperation,original)
  }finally{h.dispose()}
 })
 test(`${platform}: a late failed refresh cannot put the new table into stale state`,async()=>{
  const pending=deferred();let failLater=false
  const h=createOrderPage({platform,overrides:{getMenu:async()=>failLater?pending.promise:[{productId:'p-0',name:'菜',amountMinor:800,available:true}]}})
  try{
   await h.page.preparePage();failLater=true;const old=h.page.refreshMenuWindow(h.page.currentTableRequest())
   failLater=false;h.state.session={tableCode:'B02',tableToken:'new-token',cartScope:'new-scope',scanNonce:'new'};await h.page.preparePage()
   pending.reject(Error('old offline'));await old;assert.equal(h.page.data.menuUpdatePending,false)
  }finally{h.dispose()}
 })
 test(`${platform}: scheduled item uses authoritative full-window explanation instead of old daily hours`,async()=>{
  const h=createOrderPage({platform,overrides:{getMenu:async()=>[{productId:'p-0',name:'菜',amountMinor:800,available:false,availabilityStatus:'scheduled',availableFrom:'18:00',availableUntil:'23:00',availabilityDetail:'供应日期尚未开始。2026-11-01 周日 20:00–22:00。请改选其他商品。'}]}})
  try{await h.page.preparePage();assert.match(h.page.data.products[0].availabilityDetail,/2026-11-01/);assert.doesNotMatch(h.page.data.products[0].availabilityDetail,/18:00/)}finally{h.dispose()}
 })
 test(`${platform}: an older failed read cannot restore the warning after a newer successful check`,async()=>{
  const pending=deferred();let oldRead=false
  const h=createOrderPage({platform,overrides:{getMenu:async()=>oldRead?pending.promise:[{productId:'p-0',name:'菜',amountMinor:800,available:true}]}})
  try{
   await h.page.preparePage();oldRead=true;const old=h.page.refreshMenuWindow(h.page.currentTableRequest())
   oldRead=false;await h.page.retryMenuWindow();pending.reject(Error('old offline'));await old
   assert.equal(h.page.data.menuUpdatePending,false);assert.equal(h.page.data.menuUpdateBusy,false)
  }finally{h.dispose()}
 })
 test(`${platform}: leaving and returning releases only the old read busy flag so menu checking remains usable`,async()=>{
  const pending=deferred();let oldRead=false
  const h=createOrderPage({platform,overrides:{getMenu:async()=>oldRead?pending.promise:[{productId:'p-0',name:'菜',amountMinor:800,available:true}]}})
  try{
   await h.page.preparePage();oldRead=true;const old=h.page.retryMenuWindow();assert.equal(h.page.data.menuUpdateBusy,true)
   h.page.onHide();oldRead=false;await h.page.onShow();assert.equal(h.page.data.menuUpdateBusy,false)
   pending.reject(Error('hidden offline'));await old;assert.equal(h.page.data.menuUpdatePending,false)
  }finally{h.dispose()}
 })
}

for(const platform of ['miniprogram','alipay-miniprogram']) {
 test(`${platform}: scheduled cards show selling time without hiding dates or enabling early orders`,async()=>{
  const products=[
   {productId:'p-0',name:'龙舌兰日出',amountMinor:9800,available:false,availabilityStatus:'scheduled',supplyDescription:'供应条件（北京时间，须同时满足）：每天 18:00–次日02:00',availabilityDetail:'本时段已结束。供应条件（北京时间，须同时满足）：每天 18:00–次日02:00。请核对供应时间或选择其他商品。'},
   {productId:'p-1',name:'限定款',amountMinor:9800,available:false,availabilityStatus:'scheduled',availableFrom:'18:00',availableUntil:'02:00',supplyDescription:'供应条件（北京时间，须同时满足）：2026-11-10至2026-11-20 周五、周六 20:00–次日01:00'},
   {productId:'p-2',name:'售罄款',amountMinor:9800,available:false,availabilityStatus:'inventory_unavailable',availableFrom:'18:00',availableUntil:'02:00'},
  ]
  const h=createOrderPage({platform,overrides:{getMenu:async()=>products}})
  try{
   await h.page.preparePage()
   const [daily,dated,soldOut]=h.page.data.products
   assert.equal(daily.salesTimeText,'18:00–次日02:00');assert.equal(daily.scheduledDisplay,true);assert.equal(daily.available,false)
   assert.equal(dated.salesTimeText,'2026-11-10至2026-11-20 周五、周六 20:00–次日01:00')
   assert.equal(soldOut.scheduledDisplay,false);assert.equal(soldOut.availabilityDetail,'这款暂时售罄')
   await h.page.addProduct({currentTarget:{dataset:{id:'p-0'}}});assert.equal(h.page.data.cartCount,0)
  }finally{h.dispose()}
 })
}

test("WeChat table menu puts orderable limited hours first and keeps the customer's selection across a boundary", async () => {
  const tea = {productId:'tea', name:'双人下午茶', categoryCode:'tea', categoryName:'下午茶', categorySortOrder:90,
    productKind:'single', amountMinor:6800, availableFrom:'14:00', availableUntil:'17:00', sortOrder:90}
  const wine = {productId:'wine', name:'红酒', categoryCode:'drinks', categoryName:'酒水', categorySortOrder:1,
    productKind:'bundle', amountMinor:12000, available:true, sortOrder:1}
  const dayDrink = {...wine, productKind:'single', productId:'day', name:'全天饮品',
    supplyDescription:'供应条件（北京时间，须同时满足）：每天 00:00–次日00:00'}
  const late = {...tea, productId:'late', name:'夜宵', categoryCode:'late', categoryName:'夜宵',
    availableFrom:null, availableUntil:null, supplyDescription:'供应条件（北京时间，须同时满足）：周三 20:00–次日02:00'}
  let afternoon = true
  const menu = () => [wine, dayDrink, {...tea, available:afternoon}, {...late, available:!afternoon},
    {...tea, productId:'sold', name:'售罄款', available:false, availabilityStatus:'inventory_unavailable', sortOrder:0}]
  const h = createOrderPage({overrides:{getMenu:async () => menu(), getPublicMenu:async () => menu()}})
  const ids = () => Array.from(h.page.data.visibleProducts, p => p.productId)
  try {
    await h.page.loadBrowseData()
    assert.equal(ids()[0], 'wine')
    h.page.selectCategory({currentTarget:{dataset:{code:'drinks'}}})
    h.page.onSearchInput({detail:{value:'酒'}})
    await h.page.preparePage()
    assert.equal(h.page.data.selectedCategory, 'all')
    assert.equal(h.page.data.searchText, '')
    assert.deepEqual(ids().slice(0, 3), ['tea','wine','day'])
    assert.deepEqual(Array.from(h.page.data.categories.slice(0, 2), c => c.code), ['all','tea'])
    h.page.selectCategory({currentTarget:{dataset:{code:'tea'}}})
    assert.deepEqual(ids(), ['tea','sold'])
    afternoon = false
    await h.page.refreshMenuWindow(h.page.currentTableRequest())
    assert.equal(h.page.data.selectedCategory, 'tea')
    assert.ok(h.page.data.visibleProducts.every(p => !p.available))
    h.page.selectCategory({currentTarget:{dataset:{code:'all'}}})
    assert.deepEqual(ids().slice(0, 3), ['late','wine','day'])
    assert.equal(h.page.data.categories[1].code, 'late')
    h.page.onSearchInput({detail:{value:'双人下午茶'}})
    assert.deepEqual(ids(), ['tea'])
    assert.equal(h.page.data.visibleProducts[0].available, false)
  } finally { h.dispose() }
})

test('WeChat paginated first paint and completion each rank the received dishes while the shared cart is offline', async () => {
  const rest = deferred(), cart = deferred(), firstRender = deferred(), fullRender = deferred()
  const rows = [{productId:'future', name:'未开售', available:false, sortOrder:0},
    {productId:'regular', name:'常规', available:true, sortOrder:1},
    {productId:'tea', name:'下午茶', available:true, availableFrom:'14:00', availableUntil:'17:00', sortOrder:2}]
  const h = createOrderPage({overrides:{
    getMenu:async ({onFirstPage}) => { onFirstPage(rows.slice(0,2)); await rest.promise; return rows },
    getSharedCart:() => cart.promise,
  }})
  const setData = h.page.setData
  h.page.setData = (patch, callback) => {
    setData(patch, callback)
    if (patch.visibleProducts?.length === 2) firstRender.resolve()
    if (patch.visibleProducts?.length === 3) fullRender.resolve()
  }
  try {
    const loading = h.page.preparePage()
    await firstRender.promise
    assert.equal(h.page.data.visibleProducts[0].productId, 'regular')
    assert.equal(h.page.data.orderReady, false)
    rest.resolve()
    await fullRender.promise
    assert.deepEqual(Array.from(h.page.data.visibleProducts, p => p.productId), ['tea','regular','future'])
    cart.resolve(h.state.cart)
    await loading
    assert.equal(h.page.data.orderReady, true)
  } finally { rest.resolve(); cart.resolve(h.state.cart); h.dispose() }
})

test('WeChat preserves the negotiated server order and uses structured tiers for category priority', async () => {
  const rows = [
    {productId:'special',name:'今日主推',categoryCode:'special',categoryName:'主推',categorySortOrder:9,menuTier:0,menuPosition:1,sortOrder:99,available:true},
    {productId:'regular',name:'店内常规',categoryCode:'all-day',categoryName:'饮品',menuTier:1,menuPosition:2,sortOrder:2,available:true},
    {productId:'bundle',name:'套餐',categoryCode:'all-day',categoryName:'饮品',productKind:'bundle',menuTier:1,menuPosition:3,sortOrder:1,available:true},
  ]
  const h=createOrderPage({overrides:{getMenu:async()=>rows}})
  try {
    await h.page.preparePage()
    assert.deepEqual(Array.from(h.page.data.visibleProducts,p=>p.productId),['special','regular','bundle'])
    assert.equal(h.page.data.categories[1].code,'special')
    assert.equal(h.page.data.orderReady,true)
  } finally { h.dispose() }
})
