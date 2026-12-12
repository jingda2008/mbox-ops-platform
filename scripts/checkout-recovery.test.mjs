import test from 'node:test'
import assert from 'node:assert/strict'
import {loadMiniModule} from './load-miniprogram-test-module.mjs'
const {decideRecovery} = loadMiniModule(new URL('../miniprogram/pages/order/checkout-recovery.js',import.meta.url))
const attempt = Object.freeze({idempotencyKey:'original',expectedGeneration:1,expectedVersion:0,tableScope:'a'})
test('lookup distinguishes not found from invalid, unpaid, pending, cancelled and refunded receipts',()=>{
  const lookup=order=>decideRecovery(attempt,{type:'lookup',order})
  assert.equal(lookup(null).action,'missing')
  for(const bad of [undefined,{}, {publicId:''}])assert.equal(lookup(bad).action,'incomplete')
  for(const [paymentStatus,state] of Object.entries({paid:'已付款',pending:'付款确认中',unpaid:'待付款',partially_paid:'部分付款',refunded:'已退款',partially_refunded:'部分退款'})){
    const order={publicId:'A',paymentStatus}
    assert.equal(lookup(order).state,state)
    assert.equal(lookup({...order,status:'cancelled'}).state,'已取消')
  }
})
test('retry requires the same visit and persisted generation and version',()=>{
  const retry=(a,tableScope='a')=>decideRecovery(a,{type:'retry'},{tableScope}).action
  assert.equal(retry(attempt),'reuse')
  assert.equal(retry(attempt,'b'),'discard')
  assert.equal(retry({...attempt,expectedVersion:null}),'discard')
  assert.equal(retry(null),'discard')
})
test('only explicit rollback can release an uncertain original submission',()=>{
  const rollback={statusCode:409,commitDisposition:'not_committed',code:'NATIVE_BUSINESS_NOT_COMMITTED'}
  const fail=(error,context={},a=attempt)=>decideRecovery(a,{type:'submissionError',error},{recovering:true,submitMeasured:false,...context}).action
  assert.equal(fail(rollback),'reloadCart')
  assert.equal(fail(rollback,{submitMeasured:true}),'verify')
  assert.equal(fail({...rollback,statusCode:500}),'verify')
  assert.equal(fail({...rollback,commitDisposition:undefined}),'verify')
  const replaced={...rollback,code:'ASSISTED_POINTS_REPLACED'}
  assert.equal(fail(replaced),'verify')
  assert.equal(fail(replaced,{},{...attempt,staffPointsOwner:'member'}),'reloadCart')
  for(const [code,action] of Object.entries({GUEST_ORDER_DUPLICATE_CONFIRMATION_REQUIRED:'confirmDuplicate',SHARED_CART_VERSION_CONFLICT:'cartConflict',
    CHECKOUT_COUPON_RECONFIRM_REQUIRED:'requote',CHECKOUT_UPGRADE_EXPIRED:'reviewUpgrade',PRODUCT_UNAVAILABLE:'rejected'})){
    assert.equal(fail({code}),'verify')
    assert.equal(fail({code},{recovering:false}),action)
  }
})
