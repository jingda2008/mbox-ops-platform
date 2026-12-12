import test from 'node:test'
import assert from 'node:assert/strict'
import {loadMiniModule} from './load-miniprogram-test-module.mjs'
const {resolveCartSnapshot} = loadMiniModule(new URL('../miniprogram/pages/order/cart-snapshot.js',import.meta.url))
const current = {scope:'a', couponScope:'a', noteScope:'a:2', generation:2, version:6, notes:{left:'少冰',removed:'多冰'}}
const lines = [{productId:'p',quantity:1,subtotalAmountMinor:500,portionIds:['left']},
  {productId:'p',quantity:2,subtotalAmountMinor:1000,portionIds:['new','last']}]
const read=(generation,version,scope='a',items=lines,totalAmountMinor=0) =>
  resolveCartSnapshot(current, {lines:items,sharedCart:{generation,version,totalAmountMinor}}, {scope})

test('stale reads never overwrite accepted revisions, new visits and generations are independent',()=>{
  assert.equal(read(1,9).accepted,false)
  assert.equal(read(2,5).accepted,false)
  for(const value of [read(1,0,'b'),read(3,0)]) {
    assert.equal(value.accepted,true)
    assert.equal(value.checkoutCartChanged,true)
    assert.equal(value.clearNotes,true)
    assert.equal(value.cart[0].noteUnits[0].note,'')
  }
})
test('zero server amount is authoritative, equal revisions are usable, notes follow physical portions',()=>{
  const value=read(2,6)
  assert.equal(value.total,0)
  assert.equal(value.cartCount,3)
  assert.equal(value.cartQuantityByProduct.p,3)
  assert.equal(value.checkoutCartChanged,false)
  assert.equal(value.retainedNotes.left,'少冰')
  assert.equal(value.retainedNotes.removed,undefined)
  assert.equal(value.cart[1].noteUnits[1].label,'第2份备注')
  assert.equal(lines[0].noteUnits,undefined)
  assert.equal(current.notes.removed,'多冰')
  assert.equal(read(2,7,'a',lines,-1).total,1500)
  assert.equal(read(2,7,'a',[]).clearNotes,true)
  assert.equal(read(2,7,'a',lines,1200).total,1200)
})
