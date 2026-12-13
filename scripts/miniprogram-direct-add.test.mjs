import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile} from 'node:fs/promises'
import {createOrderPage} from './test-support/order-performance-harness.mjs'
import {pageFixture} from './miniprogram-full-page-fixture.mjs'
const event=id=>({currentTarget:{dataset:{id}}})
for(const kind of ['single','bundle']) {
 test(`menu plus adds ${kind} without opening details`,async()=>{
  const h=createOrderPage();h.menu[0].productKind=kind
  try {await h.page.preparePage();await h.page.addProduct(event('p-0'));assert.equal(h.page.data.cartCount,1);assert.equal(h.page.data.detailProduct,null);assert.equal(h.state.calls.filter(x=>x==='add').length,1)}finally{h.dispose()}
 })
}
test('configurable bundle requires choices and only adds after explicit confirmation',async()=>{
 const h=createOrderPage();Object.assign(h.menu[0],{productKind:'bundle',bundleChoiceGroups:[{id:'choice',name:'饮品',selectionCount:1,options:[{productId:'p-1',name:'饮品一',available:true}]}]})
 try {await h.page.preparePage();await h.page.addProduct(event('p-0'));assert.equal(h.page.data.cartCount,0);assert.equal(h.page.data.detailSelectionsComplete,false);await h.page.confirmBundleProduct();assert.equal(h.state.calls.includes('add'),false);h.page.selectBundleChoice({currentTarget:{dataset:{group:'choice',product:'p-1'}}});assert.equal(h.page.data.detailSelectionsComplete,true);await h.page.confirmBundleProduct();assert.equal(h.page.data.cartCount,1);assert.equal(h.page.data.detailProduct,null)}finally{h.dispose()}
})
test('menu action area does not bubble into detail, and choice actions are visibly named',async()=>{
 const source=await readFile('miniprogram/pages/order/index.wxml','utf8')
 const start=source.indexOf('class="section product-section"')
 assert.notEqual(start,-1)
 const active=source.slice(start,source.indexOf('<view wx:if="{{recommendationQuestionVisible && recommendationQuestion}}"',start))
 const card=active.match(/<block wx:for="\{\{visibleProducts\}\}"[^>]*>\s*(<view class="product-row [^>]+>)/)?.[1]
 assert.ok(card);assert.doesNotMatch(card,/bindtap="openProductDetail"/)
 const action=active.match(/<button [^>]*catchtap="addProduct"[^>]*>[\s\S]*?<\/button>/)?.[0]
 assert.ok(action)
 const minus=active.match(/<button [^>]*catchtap="changeQuantity"[^>]*>/)?.[0]
 assert.ok(minus)
 assert.match(active,/<text class="product-count">\{\{cartQuantityByProduct\[item.productId\]\}\}<\/text>/)
 assert.doesNotMatch(active,/product-table-label|product-table-count/)
 assert.match(active,/class="product-minus-face" aria-hidden="true"><\/view>/)
 assert.match(active,/<block wx:if="\{\{cartQuantityByProduct\[item.productId\]\}\}">\s*<button class="product-minus-action"/)
 assert.match(minus,/data-id="\{\{item.productId\}\}" data-delta="-1" data-source="menu"/)
 assert.match(minus,/data-generation="\{\{cartGeneration\}\}" data-version="\{\{cartVersion\}\}"/)
 assert.match(minus,/disabled="\{\{busy \|\| cartSyncing \|\| !orderReady \|\| cartWritesFrozen \|\| checkoutLocked\}\}"/)
 assert.match(action,/item.bundleChoiceGroups.length \? 'product-choice-action' : 'product-add-action'/)
 assert.match(action,/aria-label="\{\{item.selectionActionText\}\}：\{\{item.name\}\}"/)
 assert.match(action,/<block wx:if="\{\{item.bundleChoiceGroups.length\}\}">选规格<\/block>/)
 assert.match(action,/<view wx:elif="\{\{!cartSyncing \|\| cartUpdatingProductId !== item.productId\}\}" class="product-add-face" aria-hidden="true"><\/view>/)
 assert.match(source,/class="product-detail-mask sheet-mask" style="bottom: \{\{\(customTabBarHeight \|\| 50\) \+ 1\}\}px"/)
})

test('pending checkout explains blocked menu, cart quantity and bundle actions', async () => {
  const {page,state} = pageFixture('order')
  page.setData({checkoutLocked:true})
  for (const action of ['addProduct','changeQuantity','confirmBundleProduct']) {
    assert.equal(await page[action](event('p-0')), false)
  }
  assert.deepEqual(state.calls.map(([name,options]) => [name,options.title]), Array(3).fill(['toast','上一笔结果待确认，请点「查看原订单」']))
  assert.equal(page.data.checkoutLocked,true)
})

function minusTap(page) {
  return {currentTarget:{dataset:{
    id:'p-0', delta:'-1', source:'menu', generation:page.data.cartGeneration, version:page.data.cartVersion,
  }}}
}

function sharedMenuCart() {
  let cart = {generation:1,version:0,totalAmountMinor:0,lines:[]}
  const writes = []
  const api = {
    getSharedCart:async()=>cart,
    adjustSharedCart:async(productId,delta,generation,version)=>{
      if(generation!==cart.generation || version!==cart.version) {
        throw Object.assign(new Error('cart changed'),{code:'SHARED_CART_VERSION_CONFLICT'})
      }
      writes.push(delta)
      const quantity=(cart.lines[0]?.quantity||0)+delta
      const line={productId,name:'测试商品',quantity,available:true,unitPriceMinor:800,
        subtotalAmountMinor:quantity*800,portionIds:Array.from({length:quantity},(_,i)=>'unit-'+i)}
      cart={generation,version:version+1,totalAmountMinor:quantity*800,lines:quantity?[line]:[]}
      return cart
    },
  }
  return {api,writes}
}

test('menu stepper follows the shared quantity down to zero and ignores repeated or stale taps',async()=>{
  const {api,writes}=sharedMenuCart()
  const h=createOrderPage({overrides:api})
  const {page}=h
  try {
    await page.preparePage()
    await page.addProduct(event('p-0'))
    await page.addProduct(event('p-0'))
    const before=minusTap(page)
    assert.equal(page.data.cartQuantityByProduct['p-0'],2)
    const change=page.changeQuantity(before)
    assert.equal(page.data.cartDecreasingProductId,'p-0')
    assert.equal(page.data.cartUpdatingProductId,'')
    await Promise.all([change,page.changeQuantity(before)])
    assert.equal(page.data.cartDecreasingProductId,'')
    assert.equal(page.data.cartQuantityByProduct['p-0'],1)
    assert.equal(page.data.cartTotalCompact,'¥8')
    await page.changeQuantity(before)
    assert.deepEqual(writes,[1,1,-1])
    await page.changeQuantity(minusTap(page))
    assert.equal(page.data.cartQuantityByProduct['p-0'],undefined)
    assert.equal(page.data.cartCount,0)
    assert.equal(page.data.cartTotalCompact,'¥0')
    assert.equal(page.data.checkoutConfirmVisible,false)
    assert.deepEqual(writes,[1,1,-1,-1])
  } finally { h.dispose() }
})

test('a second device changing the shared cart refreshes a stale menu minus without repeating the write',async()=>{
  const {api,writes}=sharedMenuCart()
  const a=createOrderPage({overrides:api}),b=createOrderPage({overrides:api})
  try {
    await a.page.preparePage()
    await a.page.addProduct(event('p-0'))
    await b.page.preparePage()
    const before=minusTap(b.page)
    await a.page.addProduct(event('p-0'))
    await b.page.changeQuantity(before)
    assert.deepEqual(writes,[1,1])
    assert.equal(b.page.data.cartQuantityByProduct['p-0'],2)
    assert.equal(b.page.data.cartTotalCompact,'¥16')
    assert.match(b.page.data.error,/同桌购物车已经更新/)
    await b.page.changeQuantity(minusTap(b.page))
    await a.page.refreshSharedCart(true)
    assert.equal(a.page.data.cartQuantityByProduct['p-0'],1)
    assert.deepEqual(writes,[1,1,-1])
  } finally { a.dispose();b.dispose() }
})

test('menu minus respects locks and sends notes or multiple configurable portions to cart review',async()=>{
  const {api,writes}=sharedMenuCart()
  const h=createOrderPage({overrides:api})
  const {page}=h
  try {
    await page.preparePage()
    await page.addProduct(event('p-0'))
    await page.addProduct(event('p-0'))
    let reviews=0
    page.openCartDetails=()=>{reviews++}
    const minus=minusTap(page)
    for (const key of ['busy','cartSyncing','cartWritesFrozen','checkoutLocked','orderReady']) {
      page.setData({[key]:key!=='orderReady'})
      await page.changeQuantity(minus)
      page.setData({[key]:key==='orderReady'})
    }
    assert.equal(reviews,0)
    const input=note=>page.onLineNoteInput({currentTarget:{dataset:{portion:'unit-1'}},detail:{value:note}})
    input('少冰')
    await page.changeQuantity(minus)
    assert.equal(reviews,1)
    assert.equal(page.data.cart[0].noteUnits[1].note,'少冰')
    input('')
    const product=page.data.products.find(item=>item.productId==='p-0')
    product.bundleChoiceGroups=[{id:'choice'}]
    await page.changeQuantity(minus)
    assert.equal(reviews,2)
    assert.deepEqual(writes,[1,1])
    // The existing confirmed cart action must still work after opening the review.
    await page.changeQuantity({currentTarget:{dataset:{id:'p-0',delta:'-1'}}})
    assert.deepEqual(writes,[1,1,-1])
  } finally { h.dispose() }
})
