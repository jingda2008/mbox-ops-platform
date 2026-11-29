import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { fixture } = require('./miniprogram-state-fixture.cjs')
function tabFixture() {
  let definition
  const routes = []
  const page = {route:'pages/home/index',data:{},setData(patch){Object.assign(this.data,patch)}}
  const wx = { getWindowInfo:()=>({screenHeight:844,safeArea:{bottom:810}}), switchTab:({url})=>routes.push(url) }
  vm.runInNewContext(readFileSync(new URL('../miniprogram/custom-tab-bar/index.js', import.meta.url), 'utf8'), {
    Component: value => definition = value, getCurrentPages: () => [page], wx,
  })
  const bar = { ...definition.methods, data: structuredClone(definition.data), setData(patch) { Object.assign(this.data,patch) } }
  return {bar,routes,page,wx}
}
test('menu tab opens directly without checking or requesting a phone', () => {
  const {bar,routes}=tabFixture()
  bar.refresh()
  bar.switchTab({currentTarget:{dataset:{index:2}}})
  assert.deepEqual(routes,['/pages/order/index'])
})
function orderFixture() {
  const h=fixture('order'); h.page.setData({membershipStatus:'nonmember',membershipTerms:{version:1}})
  h.page.loadCheckoutUpgrade=()=>{}; return h
}
test('checkout invites once when a dish detail invitation has not already appeared', async () => {
  const h=orderFixture(); assert.equal(h.page.data.checkoutMemberInviteVisible,false)
  await h.page.openCheckout(); assert.equal(h.page.data.checkoutMemberInviteVisible,true); assert.equal(h.page.data.checkoutConfirmVisible,false); assert.equal(h.state.calls.length,0)
  await h.page.skipCheckoutMembership(); assert.equal(h.page.data.checkoutMemberInviteVisible,false); assert.equal(h.page.data.checkoutConfirmVisible,true); assert.equal(h.state.calls.length,0)
  h.page.closeCheckoutConfirm(); await h.page.openCheckout(); assert.equal(h.page.data.checkoutMemberInviteVisible,false)
})
test('first detail tap with an empty cart invites once and resumes the selected dish', async () => {
  for (const choice of ['skip','decline','join']) {
    const h = orderFixture()
    h.api.getMiniLoyaltyPolicy = async () => ({earningPolicy:{redemptionPaused:false},ruleDisplay:{redemption:'1 积分可抵 1 元餐费。'}})
    h.api.enrollMembership = async () => ({membership:{memberNo:'example'}})
    const cart = h.page.data.cart
    h.page.updateCart([])
    const tap = {currentTarget:{dataset:{id:'p1'}}}
    h.page.openProductDetail(tap)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.page.data.checkoutMemberInviteVisible,true)
    h.page.updateCart([])
    assert.equal(h.page.data.checkoutMemberInviteVisible,true)
    assert.equal(h.page.data.inviteRedemption,'1 积分可抵 1 元餐费。')
    if (choice === 'skip') await h.page.skipCheckoutMembership()
    else await h.page.joinFromCheckout({detail:choice === 'join' ? {code:'allowed-test-code'} : {errMsg:'getPhoneNumber:fail user deny'}})
    assert.equal(h.page.data.checkoutMemberInviteVisible,false)
    assert.equal(h.page.data.detailProduct.productId,'p1')
    assert.equal(h.page.data.checkoutConfirmVisible,false)
    assert.equal(h.page.data.membershipStatus,choice === 'join' ? 'member' : 'nonmember')
    h.page.closeProductDetail()
    h.page.openProductDetail(tap)
    assert.equal(h.page.data.checkoutMemberInviteVisible,false)
    h.page.closeProductDetail()
    h.page.updateCart(cart)
    await h.page.openCheckout()
    assert.equal(h.page.data.checkoutMemberInviteVisible,false)
    assert.equal(h.page.data.checkoutConfirmVisible,true)
    assert.equal(h.state.calls.length,0)
  }
})
test('two visitors opening the same table receive independent invitations and retain their own choices', async () => {
  const a = orderFixture(), b = orderFixture()
  // Even on one device sharing storage, changing the customer keeps the choices separate.
  b.state.storage = a.state.storage
  for (const [h, customer] of [[a,'customer-a'],[b,'customer-b'],[a,'customer-a']]) {
    h.state.storage.set('mbox.wechat.identity.principal.v1',{principalId:customer})
    h.api.getMiniBootstrap = async () => ({membership:null,membershipTerms:{version:1}})
    await h.page.loadOrderExtra('membership',h.page.currentTableRequest())
    if (h === a && h.page.lastOrderInvite) {
      assert.equal(h.page.data.menuInviteAvailable,false)
      continue
    }
    assert.equal(h.page.data.menuInviteAvailable,true)
    h.page.openMenuMembershipInvite()
    assert.equal(h.page.data.checkoutMemberInviteVisible,true)
    await h.page.skipCheckoutMembership()
    assert.equal(h.page.data.checkoutConfirmVisible,false)
    h.page.openProductDetail({currentTarget:{dataset:{id:'p1'}}})
    assert.equal(h.page.data.checkoutMemberInviteVisible,false)
    assert.equal(h.state.calls.length,0)
  }
})
test('slow or unknown identity opens the dish without an invitation or delayed interruption', () => {
  for (const membershipStatus of ['unknown','member']) {
    const h = orderFixture()
    h.page.setData({membershipStatus})
    h.page.openProductDetail({currentTarget:{dataset:{id:'p1'}}})
    assert.equal(h.page.data.detailProduct.productId,'p1')
    assert.equal(h.page.data.checkoutMemberInviteVisible,false)
  }
})
test('member, unknown identity, frozen cart, empty cart never receive checkout invitation', async () => {
  for (const data of [{membershipStatus:'member'},{membershipStatus:'unknown'},{cartWritesFrozen:true},{cart:[]}]) {
    const h=orderFixture();h.page.setData(data); await h.page.openCheckout();assert.equal(h.page.data.checkoutMemberInviteVisible,false)
  }
})
test('phone dismissal does not suppress the distinct checkout membership invitation', async () => {
  const h=orderFixture();h.state.storage.set('mbox.membership.invite.dismissed.until.v1',Date.now()+86400000)
  await h.page.openCheckout();assert.equal(h.page.data.checkoutMemberInviteVisible,true)
})
test('native phone confirmation joins on the order page and resumes cart confirmation once', async () => {
  const h=orderFixture(), enrollments=[]
  let finish
  h.api.enrollMembership=(...input)=>{enrollments.push(input);return new Promise(resolve=>{finish=resolve})}
  h.wx.navigateTo=()=>assert.fail('enrollment should stay on the order page')
  await h.page.openCheckout()
  const cart=JSON.stringify(h.page.data.cart),event={detail:{code:'phone-test-code'}}
  const joining=h.page.joinFromCheckout(event)
  await h.page.joinFromCheckout(event);await h.page.skipCheckoutMembership()
  assert.deepEqual(enrollments,[[1,'mini_menu','phone-test-code']])
  finish({membership:{memberNo:'test-member'}});await joining
  assert.equal(h.page.data.checkoutMemberInviteVisible,false)
  assert.equal(h.page.data.checkoutConfirmVisible,true)
  assert.equal(h.page.data.membershipStatus,'member')
  assert.equal(JSON.stringify(h.page.data.cart),cart);assert.equal(h.state.calls.length,0)
})
test('declining native phone authorization continues checkout without enrolling',async () => {
  const h=orderFixture()
  h.api.enrollMembership=()=>assert.fail('declined')
  await h.page.openCheckout()
  await h.page.joinFromCheckout({detail:{errMsg:'getPhoneNumber:fail user deny'}})
  assert.equal(h.page.data.checkoutConfirmVisible,true)
  assert.equal(h.page.data.membershipStatus,'nonmember')
  assert.equal(h.state.calls.length,0)
})
test('a late enrollment cannot open checkout on a different table', async () => {
  const h=orderFixture();let finish
  h.api.enrollMembership=()=>new Promise(resolve=>{finish=resolve})
  await h.page.openCheckout()
  const joining=h.page.joinFromCheckout({detail:{code:'phone-test-code'}})
  h.page.onHide();h.state.session={tableCode:'W21',tableToken:'other',cartScope:'other'};h.page.beginTableRequest()
  finish({membership:{memberNo:'test-member'}});await joining
  assert.equal(h.page.data.checkoutConfirmVisible,false);assert.equal(h.state.calls.length,0)
})
test('points preview uses only eligible cart amounts and an active per-order rule',async()=>{
  const h=orderFixture(),policy={pointsNumerator:1,pointsDenominatorMinor:2000,pointsRoundingScope:'order',accrualPaused:false}
  h.api.getMiniLoyaltyPolicy=async()=>({earningPolicy:policy})
  const cart={generation:1,version:2,eligibleMenuAmountMinor:9800,totalAmountMinor:12800}
  h.page.updateCart(h.page.data.cart,cart)
  await h.page.openCheckout()
  await h.page.loadCheckoutEarningPolicy(h.page.currentTableRequest())
  assert.equal(h.page.data.invitePoints,4)
  h.page.updateCart(h.page.data.cart,{...cart,version:3,eligibleMenuAmountMinor:1000})
  assert.equal(h.page.data.invitePoints,0)
  policy.accrualPaused=true
  h.page.updateCart(h.page.data.cart,{...cart,version:4})
  assert.equal(h.page.data.invitePoints,0)
})
test('ordinary checkout and cart details do not fetch the membership invitation estimate', async () => {
  const h = orderFixture()
  h.page.setData({membershipStatus:'member'})
  let reads = 0
  h.api.getMiniLoyaltyPolicy = async () => { reads++; return {} }
  await h.page.openCheckout()
  assert.equal(h.page.data.checkoutConfirmVisible,true)
  h.page.closeCheckoutConfirm()
  h.page.openCartDetails()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.page.data.checkoutMemberInviteVisible,false)
  assert.equal(reads,0)
})
test('custom tab keeps five direct navigation targets', () => {
  const app=JSON.parse(readFileSync(new URL('../miniprogram/app.json',import.meta.url)));assert.equal(app.tabBar.custom,true);assert.equal(app.tabBar.list.length,5)
  const markup=readFileSync(new URL('../miniprogram/custom-tab-bar/index.wxml',import.meta.url),'utf8');assert.match(markup,/bindtap="switchTab"/);assert.doesNotMatch(markup,/getPhoneNumber/)
})

test('rapid submit taps cannot stack checkout under the membership invitation', async () => {
  const h=orderFixture(); await Promise.all([h.page.openCheckout(),h.page.openCheckout()])
  assert.equal(h.page.data.checkoutMemberInviteVisible,true);assert.equal(h.page.data.checkoutConfirmVisible,false);assert.equal(h.state.calls.length,0)
})

 test('tab and page reserve the same iPhone safe area; invalid device dimensions do not collapse layout', async()=>{
   const h=tabFixture();await h.bar.refresh();assert.equal(h.bar.data.safeBottom,34);assert.equal(h.page.data.customTabBarHeight,84)
   h.wx.getWindowInfo=()=>({screenHeight:700,safeArea:{bottom:720}});await h.bar.refresh();assert.equal(h.bar.data.safeBottom,0);assert.equal(h.page.data.customTabBarHeight,50)
 })

test('a changed agreement allows a fresh deliberate enrollment and keeps the original checkout', async () => {
  const h = orderFixture()
  const received = []
  h.api.enrollMembership = async (version, _source, code) => {
    received.push([version, code])
    if (version === 1) throw Object.assign(new Error('条款已经更新'), { code: 'MEMBERSHIP_TERMS_STALE' })
    return { membership: { memberNo: 'test-member' } }
  }
  await h.page.openCheckout()
  const cart = JSON.stringify(h.page.data.cart)
  await h.page.joinFromCheckout({ detail: { code: 'demo-first-authorization' } })
  assert.equal(h.page.data.checkoutStaleTermsVersion, 1)
  h.api.getMembershipTerms = async () => null
  await h.page.refreshCheckoutTerms()
  await h.page.joinFromCheckout({ detail: { code: 'too-early' } })
  assert.equal(h.page.data.checkoutStaleTermsVersion, 1)
  h.api.getMembershipTerms = async () => ({ version: 2 })
  await h.page.refreshCheckoutTerms()
  assert.deepEqual(received, [[1, 'demo-first-authorization']])
  await h.page.joinFromCheckout({ detail: { code: 'demo-fresh-authorization' } })
  assert.deepEqual(received, [[1, 'demo-first-authorization'], [2, 'demo-fresh-authorization']])
  assert.equal(h.page.data.checkoutConfirmVisible, true)
  assert.equal(JSON.stringify(h.page.data.cart), cart)
})

test('a slow agreement refresh can be skipped without reopening an invitation', async () => {
  const h = orderFixture()
  await h.page.openCheckout()
  h.page.setData({ checkoutStaleTermsVersion: 1 })
  let finish
  h.api.getMembershipTerms = () => new Promise(resolve => { finish = resolve })
  const updating = h.page.refreshCheckoutTerms()
  await h.page.skipCheckoutMembership()
  finish({version: 2})
  await updating
  assert.equal(h.page.data.checkoutConfirmVisible, true)
  assert.equal(h.page.data.checkoutMemberInviteVisible, false)
})
