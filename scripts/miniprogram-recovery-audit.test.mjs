import assert from 'node:assert/strict'
import nodeTest from 'node:test'
const test = (name, fn) => nodeTest(name, { timeout: 2000 }, fn)
import { liveMiniHarness } from './miniprogram-live-contract-harness.mjs'
const principal='mbox.wechat.identity.principal.v1'
function fixture(respond=async()=>({data:{data:{saved:true}}}),options={}) {
 const h=liveMiniHarness(process.env.MBOX_RESCAN_TEST_PACKAGE || 'miniprogram',respond,options);h.storage.set(principal,{principalId:'audit-a'})
 return {...h,command:h.load(h.root+'/utils/recoverable-command.js').recoverableGuestCommand}
}
const fail=status=>Object.assign(Error('unknown'),{statusCode:status,code:status?'HTTP_ERROR':'NETWORK_ERROR'})
for(const status of [400,401,403,404,422,500])test(`unknown command then ${status} retains original key after restart`,async()=>{
 const f=fixture(),keys=[];await assert.rejects(f.command('audit',{value:1},key=>{keys.push(key);throw fail()}))
 await assert.rejects(f.command('audit',{value:1},key=>{keys.push(key);throw fail(status)}))
 const g=fixture(undefined,{storage:f.storage});await g.command('audit',{value:1},async key=>{keys.push(key);return {data:{saved:true}}})
 assert.equal(new Set(keys).size,1)
})
test('pending operation cannot be replaced by changed input',async()=>{
 const f=fixture();let sent=0;await assert.rejects(f.command('audit',{value:1},()=>{sent++;throw fail()}))
 await assert.rejects(f.command('audit',{value:2},async()=>{sent++;return {ok:true}}));assert.equal(sent,1)
})
for(const mode of ['read','write','corrupt','empty'])test(`recovery ${mode} failure blocks transmission`,async()=>{
 const f=fixture();await assert.rejects(f.command('audit',{},()=>{throw fail()}));let sent=0
 if(mode==='read')f.runtime.getStorageSync=k=>{if(k.startsWith('mbox.command'))throw Error('storage unavailable');return f.storage.get(k)}
 if(mode==='write')f.state.storageFailure=true
 if(mode==='corrupt'||mode==='empty')for(const key of f.storage.keys())if(key.startsWith('mbox.command'))f.storage.set(key,mode==='empty'?'':{bad:true})
 const g=mode==='corrupt'||mode==='empty'?fixture(undefined,{storage:f.storage}):f
 await assert.rejects(g.command('audit',{},async()=>{sent++;return {ok:true}}));assert.equal(sent,0)
})
test('late command success cannot clear or report success under another identity',async()=>{
 const f=fixture();let done;const p=f.command('audit',{},()=>new Promise(resolve=>{done=resolve}));await new Promise(setImmediate)
 f.storage.set(principal,{principalId:'audit-b'});done({data:{saved:true}});await assert.rejects(p);assert.ok([...f.storage.keys()].some(k=>k.startsWith('mbox.command')))
})
test('empty success response keeps original command pending',async()=>{
 const f=fixture();await assert.rejects(f.command('audit',{},async()=>null));assert.ok([...f.storage.keys()].some(k=>k.startsWith('mbox.command')))
})
const cases=[
 ['declareCustomerPreference',[{key:'service.intensity',value:'quiet',polarity:'prefer'}]],
 ['withdrawCustomerPreferenceSource',['preference-one','withdraw']],
 ['createRedemption',['catalog-one']],['cancelRedemption',['redemption-one','cancel']],
 ['updateActivityRegistrationContact',['registration-one','13800000000']],
 ['revokeVerifiedPhone',['contact-one']],['updatePreferences',[{seatPreference:'quiet'},'test',{}]],
 ['withdrawProductRestriction',['restriction-one','withdraw']],['claimAnnualDailySnack',[]],
 ['cancelCustomerReservation',['reservation-one']],
 ['acknowledgeReservationPerformanceImpact',['impact-one','keep',null]],
]
for(const [method,args] of cases)test(`${method}: network loss then 503 then success retains exact key`,async()=>{
 let count=0;const f=fixture(async()=>++count===1?{networkError:true}:count===2?{status:503,data:{error:{code:'UNAVAILABLE'}}}:{data:{data:{saved:true}}})
 await assert.rejects(f.api[method](...args));await assert.rejects(f.api[method](...args));await f.api[method](...args)
 assert.equal(new Set(f.calls.map(c=>c.headers['idempotency-key'])).size,1)
})
test('public write must not renew and resend after identity switches',async()=>{
 const f=fixture(async()=>{f.storage.set(principal,{principalId:'audit-b'});return {status:401,data:{error:{code:'RESERVATION_SESSION_INVALID'}}}})
 await assert.rejects(f.api.updatePreferences({},'test',{}));assert.equal(f.calls.length,1)
})
for(const method of ['enrollMembership','replaceVerifiedPhone','startMembershipRecovery','verifyMembershipRecovery'])test(`${method}: damaged legacy journal blocks mutation`,async()=>{
 const f=fixture();const legacy={enrollMembership:'mbox.membership.enroll.attempt.v1',replaceVerifiedPhone:'mbox.verified.phone.replace.v1',startMembershipRecovery:'mbox.membership.recovery.attempt.v1',verifyMembershipRecovery:'mbox.membership.recovery.attempt.v1'}[method]
 f.storage.set(legacy,{idempotencyKey:'old-unknown-key'});await assert.rejects(f.api[method]('test','test','test'));assert.equal(f.calls.length,0);assert.ok(f.storage.has(legacy))
})
test('expired or future-dated generic journal is never resubmitted',async()=>{
 for(const delta of [-24*3600*1000,3600*1000]){
  const f=fixture();await assert.rejects(f.command('audit',{},()=>{throw fail()}));const key=[...f.storage.keys()].find(k=>k.startsWith('mbox.command.v2:'));const value=f.storage.get(key);f.storage.set(key,{...value,createdAt:Date.now()+delta});let calls=0
  await assert.rejects(f.command('audit',{},async()=>{calls++;return {ok:true}}));assert.equal(calls,0)
 }
})
test('different concurrent input is rejected while identical input shares original flight',async()=>{
 const f=fixture(),resolvers=[];let calls=0;const send=()=>{calls++;return new Promise(resolve=>{resolvers.push(resolve)})};const a=f.command('audit',{value:1},send);const b=f.command('audit',{value:1},send)
 assert.equal(a,b);const different=f.command('audit',{value:2},send);const denied=assert.rejects(different);await new Promise(setImmediate);resolvers.forEach(resolve=>resolve({ok:true}));await a;await denied;assert.equal(calls,1)
})
test('member pending intent survives table changes but isolates store',async()=>{
 const f=fixture();let first;await assert.rejects(f.command('audit',{},key=>{first=key;throw fail()},{customerOnly:true}))
 f.load(f.root+'/utils/session.js').getTableSession().cartScope='other-table';let restored
 await f.command('audit',{},async key=>{restored=key;return {ok:true}},{customerOnly:true});assert.equal(first,restored)
 await assert.rejects(f.command('audit',{},key=>{first=key;throw fail()},{customerOnly:true}));f.config.storeId='other-store'
 await f.command('audit',{},async key=>{assert.notEqual(key,first);return {ok:true}},{customerOnly:true})
})
test('late request cannot restore logged-out reservation cookie or return private response',async()=>{
 const f=fixture();const transport=f.load(f.root+'/utils/request.js');let pending
 f.runtime.request=input=>{pending=input};const action=transport.request('/api/public/mini/customer/profile',{requireTableSession:false})
 transport.clearReservationCookie();f.storage.set('mbox.http.cookie.reservation.v2','mbox_reservation_session=new-user')
 pending.success({statusCode:200,data:{data:{private:'old-user'}},header:{'set-cookie':'mbox_reservation_session=old-user'}})
 await assert.rejects(action,{code:'COMMAND_RECOVERY_SCOPE_CHANGED'});assert.equal(f.storage.get('mbox.http.cookie.reservation.v2'),'mbox_reservation_session=new-user')
})
test('cookie persistence failure rejects instead of leaving a permanently pending request',async()=>{
 const f=fixture();const transport=f.load(f.root+'/utils/request.js');let pending
 f.runtime.request=input=>{pending=input};const action=transport.request('/api/public/mini/customer/profile',{requireTableSession:false});f.state.storageFailure=true
 assert.doesNotThrow(()=>pending.success({statusCode:200,data:{data:{}},header:{'set-cookie':'mbox_reservation_session=test-cookie'}}));await assert.rejects(action)
})
for(const code of ['PRODUCT_UNAVAILABLE','SHARED_CART_VERSION_CONFLICT','CHECKOUT_COUPON_RECONFIRM_REQUIRED','GUEST_ORDER_DUPLICATE_CONFIRMATION_REQUIRED'])test(`checkout unknown then ${code} keeps original recovery`,async()=>{
 let turn=0;const f=fixture(async()=>++turn===1?{networkError:true}:{status:409,data:{error:{code}}})
 const p=f.page('order',['submitOrder'],{checkoutRecommendationAttribution:()=>null,CHECKOUT_ATTEMPT_KEY:'checkout-attempt',PENDING_PAYMENT_KEY:'payment',CHECKOUT_REJECTED_BEFORE_ORDER:new Set(['PRODUCT_UNAVAILABLE'])})
 Object.assign(p,{checkOriginalCheckout:async()=>{},isCurrentTableRequest:()=>true,recordOrderTiming(){},updateCart(){},invalidateCheckoutCoupons(){},recoverSharedCart:async()=>{},confirmDuplicateCheckout:async()=>{},couponCheckoutReady:()=>true,checkoutDraftMatches:()=>true})
 p.data={paymentStateReady:true,busy:false,cart:[]};const draft={tableScope:'table-one',expectedGeneration:2,expectedVersion:3}
 await p.submitOrder(null,false,null,{},draft);const original=f.storage.get('checkout-attempt');assert.ok(original)
 await p.submitOrder(null,false,original,{});assert.equal(p.data.checkoutLocked,true);assert.equal(f.storage.get('checkout-attempt').idempotencyKey,original.idempotencyKey);assert.equal(f.nativePayments.length,0)
})
test('reservation unknown followed by policy rejection remains pending',async()=>{
 let turn=0;const f=fixture(async call=>call.path.endsWith('/customer/profile')?{data:{data:{publicId:'customer-a'}}}:call.method==='GET'?{status:404,data:{error:{code:'RESERVATION_NOT_FOUND'}}}:++turn===1?{networkError:true}:{status:409,data:{error:{code:'RESERVATION_POLICY_CHANGED'}}})
 const input={customerName:'test',contact:'test',partySize:2,scheduledAt:'2030-01-01T12:00:00Z',reservationPolicyVersion:1}
 await assert.rejects(f.api.createCustomerReservation(input));await assert.rejects(f.api.recoverCustomerReservation());assert.ok(await f.api.getPendingCustomerReservation())
})
for(const result of [{},{data:null},{data:'unexpected'}])test(`malformed command receipt ${JSON.stringify(result)} preserves recovery`,async()=>{
 const f=fixture();await assert.rejects(f.command('audit',{},async()=>result));assert.ok([...f.storage.keys()].some(k=>k.startsWith('mbox.command')))
})
for(const mode of ['changed-orders','malformed-action'])test(`batch payment ${mode} retains original request without new payment`,async()=>{
 const f=fixture(async()=>mode==='changed-orders'?{networkError:true}:{data:{data:{}}})
 const p=f.page('account',['paySelectedOrders'],{isPresentableWechatJsapiAction:()=>false});p.data={selectedPublicIds:['order-a'],payingBatch:false};p.loadData=async()=>{}
 await p.paySelectedOrders();const key='mbox.table-batch-attempt:table-one',original=f.storage.get(key);assert.ok(original)
 if(mode==='changed-orders'){p.data.selectedPublicIds=['order-b'];await p.paySelectedOrders();assert.equal(f.calls.length,1)}
 assert.equal(f.storage.get(key).key,original.key);assert.equal(f.nativePayments.length,0)
})
test('distinct notification topics remain independent while unknown first topic retains its key',async()=>{
 const f=fixture(async call=>call.data.notificationType==='loyalty_points_credited'?{networkError:true}:{data:{data:{saved:true}}})
 const base={policyId:'policy',policyVersion:1,templateId:'template',expectedVersion:0,platformResult:'accept'}
 await assert.rejects(f.api.recordWechatNotificationAuthorization({...base,notificationType:'loyalty_points_credited'}))
 await f.api.recordWechatNotificationAuthorization({...base,notificationType:'loyalty_points_expiring'});assert.equal(f.calls.length,2)
})

import { pageFixture } from './miniprogram-full-page-fixture.mjs'
for(const state of ['settled','missing','unpaid'])test(`batch original readback ${state} releases only confirmed settled journal`,async()=>{
 const rows=state==='missing'?[]:[{publicId:'original',payableAmountMinor:state==='settled'?0:100,paymentAccess:state==='settled'?'not_required':'available',items:[]}]
 const f=pageFixture('account',{getTableOrders:async()=>rows}),p=f.page;p.onLoad({})
 const key='mbox.table-batch-attempt:'+JSON.stringify(f.state.session);f.state.storage.set(key,{ids:['original'],key:'original-request-key'})
 await p.loadData();assert.equal(f.state.storage.has(key),state!=='settled')
})

for(const [method,original,changed] of [
 ['claimChannelCoupon',['ABCDEFGH2345'],['DIFFERENT234']],
])test(`${method}: a lost response blocks edited intent and restores the original key across restart`,async()=>{
 let sent=0
 const respond=async()=>++sent===1?{networkError:true}:sent===2?{status:503,data:{error:{code:'UNAVAILABLE'}}}:{data:{data:{id:'original-record',claimId:'original-claim'}}}
 const f=fixture(respond)
 await assert.rejects(f.api[method](...original))
 await assert.rejects(f.api[method](...changed),{code:'COMMAND_RECOVERY_PENDING'})
 assert.equal(f.calls.length,1)
 await assert.rejects(f.api[method](...original))
 const g=fixture(respond,{storage:f.storage});await g.api[method](...original)
 const calls=[...f.calls,...g.calls]
 assert.equal(calls.length,3)
 assert.equal(new Set(calls.map(c=>c.headers['idempotency-key'])).size,1)
 assert.ok(![...g.storage.keys()].some(k=>k.startsWith('mbox.command.v2:')))
})
test('channel activation stops before mutation when the customer changes table during session verification',async()=>{
 let finish
 const f=fixture(call=>call.path.includes('/channel/activate')?{data:{data:{activationId:'should-not-happen'}}}:new Promise(resolve=>{finish=resolve}))
 const action=f.api.activateChannelCoupon('claim-original'),denied=assert.rejects(action)
 await new Promise(setImmediate)
 const table=f.load(f.root+'/utils/session.js').getTableSession();table.tableToken='table-b';table.cartScope='cart-b'
 finish({data:{data:{status:'active'}}});await denied
 assert.equal(f.calls.filter(c=>c.path.includes('/channel/activate')).length,0)
})

test('channel claim allows corrected input after a first explicitly uncommitted rejection',async()=>{
 let sent=0
 const f=fixture(async()=>++sent===1?{status:409,data:{error:{code:'CLAIM_LIMIT',message:'本批次已领完',commitDisposition:'not_committed'}}}:{data:{data:{claimId:'valid-coupon'}}})
 await assert.rejects(f.api.claimChannelCoupon('EXHAUSTED234'))
 await f.api.claimChannelCoupon('AVAILABLE234')
 assert.equal(f.calls.length,2)
 assert.notEqual(f.calls[0].headers['idempotency-key'],f.calls[1].headers['idempotency-key'])
})
test('channel claim never clears an unknown original attempt on a later uncommitted rejection',async()=>{
 let sent=0
 const f=fixture(async()=>++sent===1?{networkError:true}:{status:409,data:{error:{code:'CLAIM_LIMIT',commitDisposition:'not_committed'}}})
 await assert.rejects(f.api.claimChannelCoupon('ORIGINAL234'))
 await assert.rejects(f.api.claimChannelCoupon('ORIGINAL234'))
 await assert.rejects(f.api.claimChannelCoupon('DIFFERENT234'),{code:'COMMAND_RECOVERY_PENDING'})
 assert.equal(f.calls.length,2)
 assert.equal(f.calls[0].headers['idempotency-key'],f.calls[1].headers['idempotency-key'])
})

for(const [method,original,changed] of [
])test(`${method}: a first confirmed rollback allows a corrected deliberate operation`,async()=>{
 let sent=0
 const f=fixture(async()=>++sent===1?{status:409,data:{error:{code:'CHANNEL_NOT_COMMITTED',commitDisposition:'not_committed'}}}:{data:{data:{id:'valid-record'}}})
 await assert.rejects(f.api[method](...original));await f.api[method](...changed)
 assert.equal(f.calls.length,2);assert.notEqual(f.calls[0].headers['idempotency-key'],f.calls[1].headers['idempotency-key'])
})
test('channel activation allows a corrected coupon after a first confirmed rollback',async()=>{
 let sent=0
 const f=fixture(async call=>!call.path.includes('/channel/activate')?{data:{data:{status:'active'}}}:++sent===1?{status:409,data:{error:{code:'VERSION_CONFLICT',commitDisposition:'not_committed'}}}:{data:{data:{claimId:'valid-coupon',activationId:'valid-activation',visitId:'visit'}}})
 await assert.rejects(f.api.activateChannelCoupon('old-coupon'));await f.api.activateChannelCoupon('valid-coupon')
 const calls=f.calls.filter(c=>c.path.includes('/channel/activate'))
 assert.equal(calls.length,2);assert.notEqual(calls[0].headers['idempotency-key'],calls[1].headers['idempotency-key'])
})
test('uncommitted recovery handling stays opt-in for unrelated customer commands',async()=>{
 const f=fixture(async()=>({status:409,data:{error:{code:'CONFLICT',commitDisposition:'not_committed'}}}))
 await assert.rejects(f.api.updatePreferences({seatPreference:'quiet'},'first',{}))
 await assert.rejects(f.api.updatePreferences({seatPreference:'bar'},'second',{}),{code:'COMMAND_RECOVERY_PENDING'})
 assert.equal(f.calls.length,1)
})

for(const outcome of ['success','network-error'])test(`channel activation ${outcome} after table switch keeps the original table journal`,async()=>{
 let finish,hold=true
 const f=fixture(async call=>{
   if(!call.path.includes('/channel/activate'))return{data:{data:{status:'active'}}}
   if(hold)return new Promise(resolve=>{finish=resolve})
   return{data:{data:{claimId:'claim-original',activationId:'original-activation',visitId:'visit'}}}
 })
 const table=f.load(f.root+'/utils/session.js').getTableSession(),original={...table}
 const action=f.api.activateChannelCoupon('claim-original'),denied=assert.rejects(action)
 await new Promise(setImmediate)
 table.tableToken='table-b';table.cartScope='cart-b'
 finish(outcome==='success'?{data:{data:{claimId:'claim-original',activationId:'original-activation',visitId:'visit'}}}:{networkError:true});await denied
 assert.ok([...f.storage.keys()].some(k=>k.startsWith('mbox.command.v2:')))
 Object.assign(table,original);hold=false
 await f.api.activateChannelCoupon('claim-original')
 const writes=f.calls.filter(c=>c.path.includes('/channel/activate'))
 assert.equal(writes.length,2);assert.equal(writes[0].headers['idempotency-key'],writes[1].headers['idempotency-key'])
 assert.ok(![...f.storage.keys()].some(k=>k.startsWith('mbox.command.v2:')))
})

for(const [method,args] of [['claimChannelCoupon',['ABCDEFGH2345']]])test(`${method} retries only an existing server receipt after response loss`,async()=>{
 let sent=0;const f=fixture(async()=>++sent===1?{networkError:true}:{data:{data:{id:'original',claimId:'original'}}})
 await assert.rejects(f.api[method](...args));await f.api[method](...args)
 assert.equal(f.calls[0].headers['x-channel-recovery'],undefined)
 assert.equal(f.calls[1].headers['x-channel-recovery'],'1')
})
test('coupon activation recovery also requests receipt-only lookup',async()=>{
 let sent=0;const f=fixture(async call=>!call.path.includes('/channel/activate')?{data:{data:{status:'active'}}}:++sent===1?{networkError:true}:{data:{data:{claimId:'claim',activationId:'original',visitId:'visit'}}})
 await assert.rejects(f.api.activateChannelCoupon('claim'));await f.api.activateChannelCoupon('claim')
 const calls=f.calls.filter(c=>c.path.includes('/channel/activate'))
 assert.equal(calls[0].headers['x-channel-recovery'],undefined);assert.equal(calls[1].headers['x-channel-recovery'],'1')
})

test('missing channel receipt leaves the original journal blocked for manual verification',async()=>{
 let count=0;const f=fixture(async()=>++count===1?{networkError:true}:{status:409,data:{error:{code:'CHANNEL_RECEIPT',message:'原回执不可用'}}})
 await assert.rejects(f.api.claimChannelCoupon('ABCDEFGH2345'));await assert.rejects(f.api.claimChannelCoupon('ABCDEFGH2345'))
 await assert.rejects(f.api.claimChannelCoupon('DIFFERENT234'),{code:'COMMAND_RECOVERY_PENDING'})
 assert.equal(f.calls.length,2);assert.equal(f.calls[1].headers['x-channel-recovery'],'1')
 assert.ok([...f.storage.keys()].some(k=>k.startsWith('mbox.command.v2:')))
})

test('Mini Program no longer exports partner account or settlement operations',()=>{
 const f=fixture(async()=>({data:{data:{}}}))
 for(const name of ['getChannelPartner','getChannelHistory','getChannelPoster','acceptChannelInvitation','respondChannelStatement','getChannelStatement'])assert.equal(f.api[name],undefined)
})

for(const result of [{},{claimId:''},{claimId:7}])test(`channel claim malformed success ${JSON.stringify(result)} keeps the original receipt recovery`,async()=>{
 let sends=0
 const f=fixture(async()=>({data:{data:++sends===1?result:{claimId:'real-claim'}}}))
 await assert.rejects(f.api.claimChannelCoupon('ABCDEFGH2345'),{code:'CHANNEL_RECEIPT_INVALID'})
 await f.api.claimChannelCoupon('ABCDEFGH2345')
 assert.equal(f.calls[0].headers['idempotency-key'],f.calls[1].headers['idempotency-key'])
 assert.equal(f.calls[1].headers['x-channel-recovery'],'1')
})
for(const result of [{},{activationId:'id'},{claimId:'foreign',activationId:'id',visitId:'visit'},{claimId:'claim',activationId:'',visitId:'visit'},{claimId:'claim',activationId:'id',visitId:null}])test(`channel activation rejects incomplete or foreign receipt ${JSON.stringify(result)}`,async()=>{
 let sends=0
 const f=fixture(async call=>!call.path.includes('/channel/activate')?{data:{data:{status:'active'}}}:{data:{data:++sends===1?result:{claimId:'claim',activationId:'id',visitId:'visit'}}})
 await assert.rejects(f.api.activateChannelCoupon('claim'),{code:'CHANNEL_RECEIPT_INVALID'})
 await f.api.activateChannelCoupon('claim')
 const calls=f.calls.filter(c=>c.path.includes('/channel/activate'))
 assert.equal(calls[0].headers['idempotency-key'],calls[1].headers['idempotency-key'])
 assert.equal(calls[1].headers['x-channel-recovery'],'1')
 assert.ok(![...f.storage.keys()].some(k=>k.startsWith('mbox.command.v2:')))
})

test('channel recovery after restart is explicit, account scoped and never creates a request on a split table',async()=>{
 const respond=async call=>!call.path.includes('/channel/activate')?{data:{data:{status:'active'}}}:{networkError:true}
 const first=fixture(respond)
 await assert.rejects(first.api.activateChannelCoupon('claim'))
 const restored=fixture(respond,{storage:first.storage})
 const commands=restored.load(restored.root+'/utils/recoverable-command.js')
 assert.equal(commands.pendingGuestCommandMatches('channel.activate',{claimId:'claim'}),true)
 restored.storage.set(principal,{principalId:'account-b'})
 assert.equal(commands.pendingGuestCommandMatches('channel.activate',{claimId:'claim'}),false)
 await assert.rejects(restored.api.recoverChannelCoupon('claim'),{code:'COMMAND_RECOVERY_NOT_FOUND'})
 restored.storage.set(principal,{principalId:'audit-a'})
 restored.load(restored.root+'/utils/session.js').getTableSession().cartScope='split-session'
 assert.equal(commands.pendingGuestCommandMatches('channel.activate',{claimId:'claim'}),false)
 await assert.rejects(restored.api.recoverChannelCoupon('claim'),{code:'COMMAND_RECOVERY_NOT_FOUND'})
 assert.equal(restored.calls.filter(c=>c.path.includes('/channel/activate')).length,0)
 assert.ok([...restored.storage.keys()].some(k=>k.startsWith('mbox.command.v2:')))
})

test('explicit claim recovery survives restart and cannot issue again after its receipt is cleared',async()=>{
 const first=fixture(async()=>({networkError:true}))
 await assert.rejects(first.api.claimChannelCoupon('ABCDEFGH2345'))
 const restarted=fixture(async()=>({data:{data:{claimId:'original-claim'}}}),{storage:first.storage})
 assert.equal(restarted.load(restarted.root+'/utils/recoverable-command.js').pendingGuestCommandMatches('channel.claim',{code:'ABCDEFGH2345'},{customerOnly:true}),true)
 await restarted.api.recoverChannelClaim('ABCDEFGH2345')
 assert.equal(first.calls[0].headers['idempotency-key'],restarted.calls[0].headers['idempotency-key'])
 assert.equal(restarted.calls[0].headers['x-channel-recovery'],'1')
 await assert.rejects(restarted.api.recoverChannelClaim('ABCDEFGH2345'),{code:'COMMAND_RECOVERY_NOT_FOUND'})
 assert.equal(restarted.calls.length,1)
})

test('桌票首次明确余量不足可减桌重试，丢回执后保持原购买凭据',async()=>{
 const rejected={status:409,data:{error:{code:'TICKET_CAPACITY_FULL',message:'可售桌数已变更',commitDisposition:'not_committed'}}}
 const success={data:{data:{registrationPublicId:'T-one'}}}
 const responses=[rejected,success]
 const f=fixture(async()=>responses.shift())
 const intent={offerId:'offer-a',quantity:2,safetyVersion:'v1',refundVersion:'v01',termsAcknowledged:true}
 await assert.rejects(f.api.buyTableTickets(intent,'two-desks'))
 assert.equal((await f.api.buyTableTickets({...intent,quantity:1},'one-desk')).registrationPublicId,'T-one')
 assert.deepEqual(f.calls.map(c=>c.headers['idempotency-key']),['two-desks','one-desk'])
 const unknown=fixture(async()=>{throw Error('丢失回执')})
 await assert.rejects(unknown.api.buyTableTickets(intent,'original-buy'))
 const resumed=fixture(async()=>rejected,{storage:unknown.storage})
 await assert.rejects(resumed.api.buyTableTickets(intent,'new-attempt'))
 await assert.rejects(resumed.api.buyTableTickets({...intent,quantity:1},'one-desk'))
 assert.deepEqual(resumed.calls.map(c=>c.headers['idempotency-key']),['original-buy'])
})

test('用券复查桌次时核对信息已变化，发送绑定前停止',async()=>{
  const f=fixture(async()=>({data:{data:{status:'active'}}}))
  await assert.rejects(f.api.activateChannelCoupon('second',false,()=>false),/重新核对/)
  assert.equal(f.calls.filter(call=>call.path.includes('/channel/activate')).length,0)
})

test('refresh or reopen restores just the original batch and never initiates payment', async () => {
 const requests = []
 let settled = false
 const rows = ['first','second'].map((publicId,i) => ({publicId, round:i+1, status:'confirmed', paymentAccess:'available', payableAmountMinor:(i+1)*4000}))
 const {page:p} = pageFixture('account', {
   getTableOrders: async () => rows.map(r => settled && r.publicId==='first' ? {...r,paymentAccess:'not_required',payableAmountMinor:0} : r),
   payTableOrders: async (ids,key) => { requests.push({ids:Array.from(ids),key}); if(requests.length===1) throw Error('timeout'); settled=true; return {status:'resolved'} },
 })
 p.onLoad({})
 await p.loadData()
 p.togglePaymentOrder({currentTarget:{dataset:{id:'second'}}})
 await p.paySelectedOrders()
 await p.loadData()
 assert.deepEqual(Array.from(p.data.selectedPublicIds), ['first'])
 assert.equal(p.data.canResumeBatch, true)
 assert.match(p.data.originalAmountText,/40/)
 p.togglePaymentOrder({currentTarget:{dataset:{id:'second'}}})
 assert.equal(requests.length,1)
 await p.paySelectedOrders()
 assert.deepEqual(requests[1], requests[0])
 assert.equal(p.data.pendingBatch,false)
 assert.equal(p.data.selectedPublicIds.length,0)
})

test('registration history can retry an unavailable refund read without losing the paid receipt', async () => {
 let offline=true
 const row={publicId:'registration-4',activityTitle:'活动',paymentStatus:'paid'}
 const {page}=pageFixture('profile-activities',{
   getActivityRegistrationHistory:async()=>({items:[row]}),
   getActivityRegistrationPayment:async()=>{if(offline)throw Error('timeout');return {refundStatus:'processing'}},
 })
 page.onLoad({id:row.publicId});await page.load()
 assert.equal(page.data.selected.payment,'付款已确认')
 assert.equal(page.data.selected.progressUnavailable,true)
 offline=false
 await page.retry()
 assert.equal(page.data.selected.id,row.publicId)
 assert.equal(page.data.selected.progress,'退款处理中')
})

test('reservations retry the identical time and party before advancing', async () => {
 const requests=[]
 const {page}=pageFixture('reservations',{getReservationAvailability:async(...args)=>{
   requests.push(args);if(requests.length===1)throw Error('timeout');return {acceptingReservations:true}
 }})
 page.setData({step:1,reservationDate:'2026-12-25',reservationTime:'20:00',partySize:3})
 await page.checkAvailability()
 assert.equal(page.data.availabilityReadFailed,true)
 await page.nextStep()
 assert.deepEqual(requests[0],requests[1]);assert.equal(page.data.step,1)
 page.nextStep()
 assert.equal(page.data.step,2)
})

test('successful activity confirmation opens that registration even when the same event has other signups', async()=>{
 const {page,state}=pageFixture('community-detail')
 await page.showRegistrationOutcome({status:'confirmed',publicId:'registration-9'})
 assert.equal(state.calls.find(([action])=>action==='navigate')[1].url,'/pages/profile-activities/index?id=registration-9')
})

for(const status of ['active','already_active'])test('assisted points verifies the table member and rereads the proposal on '+status,async()=>{
 let verified=false,offline=false
 const f=fixture(async call=>{
   if(offline)return {networkError:true}
   if(call.path==='/api/guest/session/scan'){
     assert.equal(call.headers.authorization,'Bearer '+token)
     const scoped=call.data.expectedCartScope==='cart-a'
     if(scoped)verified=true
     return {data:{data:{status:scoped?status:'active',cartScope:'cart-a',table:{code:'A1'}}},
       headers:scoped && status==='already_active'?{}:{'set-cookie':'__Host-mbox_guest_session=bound-member; Path=/; Secure; HttpOnly'}}
   }
   assert.equal(call.path,'/api/guest/shared-cart/assisted-points')
   return {data:{data:{id:verified?'verified-member-proposal':'provisional'}}}
 },{realAuth:true})
 const token='member-with-verified-token-longer-than-32'
 f.config.wechatIdentityEnabled=true
 f.storage.set('mbox.wechat.identity.expiresAt.v1',new Date(Date.now()+3600000).toISOString())
 f.storage.set('mbox.wechat.identity.accessToken.v1',token)
 await f.api.getGuestSession()
 assert.equal((await f.api.getAssistedPointsProposal()).id,'verified-member-proposal')
 assert.equal(f.calls.filter(c=>c.path.endsWith('/assisted-points')).length,2)
 const first=f.calls.length
 f.storage.set(principal,{principalId:'member-b'});offline=true
 await assert.rejects(f.api.getAssistedPointsProposal())
 await assert.rejects(f.api.adoptAssistedPointsProposal('verified-member-proposal'))
 assert.equal(f.calls.slice(first).filter(c=>c.path.endsWith('/assisted-points')).length,0)
})

for(const backend of ['explicit expiry','old server','adopted','read failure'])test('missing staff proposal recovery: '+backend,async()=>{
 const saved={id:'16000000-0000-4000-8000-000000000011',requestKey:'original-request-key',createdAt:Date.now()}
 const f=fixture(async c=>{
   if(c.method==='GET'){
     assert.equal(c.query,'?previousId='+saved.id)
     if(backend==='read failure')return {networkError:true}
     return {data:{data:null,...(backend==='old server'?{}:{previousAdopted:backend==='adopted'})}}
   }
   assert.equal(c.data.id,saved.id);assert.equal(c.headers['idempotency-key'],saved.requestKey)
   return {status:409,data:{error:{code:'NATIVE_BUSINESS_NOT_COMMITTED',message:'当前会员、桌次或代点单已变化，请核对原单',commitDisposition:'not_committed'}}}
 })
 f.storage.set('mbox.http.cookie.guest.v2','__Host-mbox_guest_session=verified-member')
 f.storage.set('mbox.guest.member-binding.v1',{member:'audit-a',verified:true,confirmed:true})
 const read=f.api.getAssistedPointsProposal(saved,()=>true)
 if(backend==='adopted')assert.equal(await read,null)
 else await assert.rejects(read,{code:backend==='read failure'?'NETWORK_ERROR':'ASSISTED_PROPOSAL_UNAVAILABLE'})
 assert.equal(f.calls.filter(c=>c.method==='POST').length,backend==='old server'?1:0)
})


for(const previousAdopted of [true,false,undefined])test('reviewed staff quote uses a read-only status check: '+previousAdopted,async()=>{
 const saved={id:'16000000-0000-4000-8000-000000000011',requestKey:'original-request-key',quoteId:'already-reviewed'}
 const f=fixture(async c=>{
   assert.equal(c.method,'GET');assert.equal(c.query,'?previousId='+saved.id)
   return {data:{data:null,previousAdopted}}
 })
 f.storage.set('mbox.http.cookie.guest.v2','__Host-mbox_guest_session=verified-member')
 f.storage.set('mbox.guest.member-binding.v1',{member:'audit-a',verified:true,confirmed:true})
 const read=f.api.getAssistedPointsProposal(saved,()=>true)
 if(previousAdopted===false)await assert.rejects(read,{code:'ASSISTED_POINTS_REPLACED'})
 else assert.equal(await read,null)
 assert.equal(f.calls.length,1)
})
