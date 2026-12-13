import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createOrderPage,sleep} from './test-support/order-performance-harness.mjs'

const cookie='mbox.http.cookie.reservation.v2'
const tap=code=>({currentTarget:{dataset:{code}}})
async function fixture(envVersion='release'){
  const h=createOrderPage({menuCount:1})
  const {runtime,page,menu,state}=h
  const calls=[]
  Object.assign(menu[0],{categoryCode:'911111',categoryName:'下午茶',categoryParentCode:'11123',categoryParentName:'会员福利'})
  runtime.getAccountInfoSync=()=>({miniProgram:{envVersion}})
  runtime.request=opts=>calls.push(opts)
  state.storage.set(cookie,'mbox_reservation_session=fixture')
  await page.onShow()
  return {...h,calls}
}
test('explicit parent and child taps differ from a product entering the viewport, add is confirmed, submit is independent',async()=>{
  const h=await fixture()
  const {page,calls,state}=h
  try {
    let visible
    page.createIntersectionObserver=()=>({relativeToViewport(){return this},observe(_,callback){visible=callback},disconnect(){}})
    assert.equal(calls.length,0)
    page.selectCategory(tap('11123'))
    assert.equal(page.data.visibleProducts.length,1)
    await sleep(205)
    visible({intersectionRatio:.3,dataset:{id:'p-0'}})
    visible({intersectionRatio:.7,dataset:{id:'p-0'}})
    visible({intersectionRatio:.8,dataset:{id:'p-0'}})
    page.selectSubcategory(tap('911111'))
    page.selectSubcategory(tap('911111'))
    await page.addProduct({currentTarget:{dataset:{id:'p-0'}}})
    assert.equal(page.data.cartCount,1)
    assert.equal(calls.length,0)
    page.menuInsights.close()
    assert.equal(calls.length,1)
    const batch=calls[0]
    assert.equal(batch.timeout,1800)
    assert.deepEqual(Array.from(batch.data.events,e=>[e.kind,e.key]),[['tap','11123'],['view','p-0'],['tap','911111'],['tap','911111'],['add','p-0']])
    assert.equal(batch.header.cookie,'mbox_reservation_session=fixture')
    await page.submitOrder(null,false)
    assert.equal(state.calls.filter(v=>v==='submit').length,1)
    batch.success({statusCode:401,header:{'set-cookie':'mbox_reservation_session=; Max-Age=0'}})
    await sleep(1)
    assert.equal(state.storage.get(cookie),'mbox_reservation_session=fixture')
    assert.equal(calls.length,1)
  }finally{h.dispose()}
})
test('no analytics login on missing session, no reporting in trial, offline or while checkout is busy',async()=>{
  for (const mode of ['no-cookie','trial','offline','busy']){
    const h=await fixture(mode==='trial'?mode:'release')
    try {
      if(mode==='no-cookie')h.state.storage.delete(cookie)
      if(mode==='offline')h.state.setConnected(false)
      h.page.selectCategory(tap('11123'))
      if(mode==='busy')h.page.data.busy=true
      h.page.onHide()
      assert.equal(h.calls.length,0,mode)
    }finally{h.dispose()}
  }
})
test('bounded batch and weak-network failure never trigger a retry or block the cart',async()=>{
  const h=await fixture()
  try {
    for(let i=0;i<120;i++)h.page.selectCategory(tap('11123'))
    h.page.menuInsights.close()
    assert.equal(h.calls[0].data.events.length,32)
    h.calls[0].fail({errMsg:'timeout'})
    await h.page.addProduct({currentTarget:{dataset:{id:'p-0'}}})
    assert.equal(h.page.data.cartCount,1)
    assert.equal(h.calls.length,1)
  }finally{h.dispose()}
})
test('while page remains open, a burst is delivered together and failed delivery does not retry',async()=>{
  const [first,second]=await Promise.all([fixture(),fixture()])
  try {
    for(const h of [first,second]){
      h.page.selectCategory(tap('11123'))
      h.page.selectSubcategory(tap('911111'))
    }
    second.page.menuInsights.close()
    second.calls[0].fail({errMsg:'offline'})
    await sleep(4150)
    assert.equal(first.calls.length,1)
    assert.equal(first.calls[0].data.events.length,2)
    assert.equal(second.calls.length,1)
    first.page.recordTicketTap({currentTarget:{dataset:{ticket:'late'}}})
    first.page.onHide()
    first.calls[0].success({statusCode:204})
    await sleep(1)
    assert.equal(first.calls.length,2)
    assert.deepEqual(Array.from(first.calls[1].data.events,e=>e.kind),['ticket_detail'])
  }finally{first.dispose();second.dispose()}
})
test('an explicit detail or bundle chooser counts once per tap, not a blocked tap or cart edit',async()=>{
  const h=await fixture()
  try {
    const {page,calls}=h
    const item={currentTarget:{dataset:{id:'p-0'}}}
    page.openProductDetail(item)
    page.closeProductDetail()
    page.setData({checkoutMemberInviteVisible:true})
    page.openProductDetail(item)
    page.setData({checkoutMemberInviteVisible:false})
    page.openProductDetail({currentTarget:{dataset:{id:'missing'}}})
    Object.assign(page.data.products[0],{productKind:'bundle',bundleChoiceGroups:[{id:'tea',options:[],selectionCount:1}]})
    await page.addProduct(item)
    assert.equal(page.data.detailProduct.selectionSource,'menu_add')
    page.closeProductDetail()
    await page.changeQuantity({currentTarget:{dataset:{id:'p-0',delta:1}}})
    page.onHide()
    assert.deepEqual(Array.from(calls[0].data.events,e=>e.kind),['detail','detail'])
  }finally{h.dispose()}
})
test('default navigation does not count as a tap, and merchant codes stay separate from shortcuts',async()=>{
  const h=await fixture()
  try {
    const {page,calls}=h
    page.selectCategory(tap('all'))
    page.selectCategory(tap('bundles'))
    page.selectCategory(tap('@tickets'))
    page.menuInsights.tap('all',true)
    page.menuInsights.tap('@category:all')
    page.onHide()
    assert.deepEqual(Array.from(calls[0].data.events,e=>[e.kind,e.key]),[
      ['shortcut','all'],['shortcut','bundles'],['shortcut','@tickets'],['shortcut','child_all'],['tap','all'],
    ])
  }finally{h.dispose()}
})
test('ticket-only list observes actual visibility, not the search or render; navigation flushes a distinct ticket tap',async()=>{
  const h=await fixture()
  try {
    let visible
    const {page,calls}=h
    page.createIntersectionObserver=()=>({relativeToViewport(){return this},observe(_,callback){visible=callback},disconnect(){}})
    page.ticketMenuRows=[{id:'t-1',name:'演出票',day:'2026-12-13'}]
    page.setData({products:[],selectedCategory:'all'})
    page.onSearchInput({detail:{value:'演出'}})
    assert.equal(page.data.visibleProducts.length,0)
    assert.equal(page.data.visibleTickets.length,1)
    await sleep(205)
    visible({intersectionRatio:0.49,dataset:{ticket:'t-1'}})
    visible({intersectionRatio:0.6,dataset:{ticket:'t-1'}})
    page.recordTicketTap({currentTarget:{dataset:{ticket:'t-1'}}})
    page.onHide()
    assert.deepEqual(Array.from(calls[0].data.events,e=>[e.kind,e.key]),[['ticket_view','t-1'],['ticket_detail','t-1']])
    assert.ok(!JSON.stringify(calls[0].data).includes('演出'))
  }finally{h.dispose()}
})
