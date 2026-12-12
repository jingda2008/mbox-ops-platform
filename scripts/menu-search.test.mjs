import test from 'node:test'
import assert from 'node:assert/strict'
import { loadMiniModule } from './load-miniprogram-test-module.mjs'
import { createOrderPage } from './test-support/order-performance-harness.mjs'
const {buildSearchIndex, selectMenuRows} = loadMiniModule(new URL('../miniprogram/pages/order/menu-search.js',import.meta.url))
const filters = {selectedCategory:'a', selectedSubcategory:'all', ticketCategoryCode:'@tickets', ticketDay:'2026-12-13'}

test('search keeps matching categories first and uses current product data and translated names', () => {
  const products = [{productId:'2',name:'乙',categoryCode:'b',categoryName:'B',categorySortOrder:2,aliases:['Fizz']},
    {productId:'1',name:'甲',categoryCode:'a',categoryName:'A',categorySortOrder:1,available:true,amountMinor:300}]
  const view = {...filters, uiProducts:{1:['甲','Apple Fizz'],2:['旧名','stale']}}
  const index = buildSearchIndex(products,[],view)
  const rows = selectMenuRows(index, [products[0],{...products[1],available:false,amountMinor:500}], [],view,'fizz')
  assert.deepEqual(Array.from(rows.visibleProducts,p=>p.productId),['1','2'])
  assert.equal(rows.visibleProducts[0].amountMinor,500)
  assert.equal(rows.visibleProducts[0].available,false)
  assert.equal(rows.visibleProducts[1].searchCategory,'B')
  assert.equal(selectMenuRows(index,products,[],view,'stale').visibleProducts.length,0)
})
test('same title on different days and cross-category search preserve ticket visibility and position',()=>{
  const products = [{productId:'1',available:true,name:'甜酒'}]
  const tickets = ['2026-12-12','2026-12-13'].map((day,id)=>({id,day,title:'现场'}))
  const index = buildSearchIndex(products,tickets,filters)
  const found = selectMenuRows(index,products,tickets,{...filters,selectedCategory:'@tickets'},'现场')
  assert.equal(found.ticketsFirst,true)
  assert.deepEqual(Array.from(found.visibleTickets,t=>t.id),[1])
  assert.equal(selectMenuRows(index,products,tickets,filters,'现场').visibleTickets.length,2)
  assert.equal(selectMenuRows(null,products,tickets,{...filters,selectedCategory:'all'},'').leadTicketAfter,0)
})
test('first paint skips indexing, subsequent input reuses it and a new catalogue or language invalidates it',async()=>{
  const h=createOrderPage()
  try {
    await h.page.preparePage()
    assert.ok(!h.page.menuSearch)
    const type = value => h.page.onSearchInput({detail:{value}})
    type('商品')
    const initial=h.page.menuSearch
    type('商品1')
    assert.equal(h.page.menuSearch,initial)
    h.page.data.uiProducts = {'p-0':['商品0','Soda']}
    type('soda')
    assert.notEqual(h.page.menuSearch,initial)
    assert.equal(h.page.data.visibleProducts[0].productId,'p-0')
    h.page.setMenuCatalog([{name:'新品',productId:'p-0'}])
    type('soda')
    assert.equal(h.page.data.visibleProducts.length,0)
    type('新品')
    assert.equal(h.page.data.visibleProducts.length,1)
  } finally { h.dispose() }
})
