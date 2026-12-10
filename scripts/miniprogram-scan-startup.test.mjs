import { loadMiniModule as loadActualDateModule } from './load-miniprogram-test-module.mjs'
const actualMiniFormat = loadActualDateModule(new URL('../miniprogram/utils/format.js', import.meta.url))
import assert from 'node:assert/strict'
import { liveMiniHarness } from './miniprogram-live-contract-harness.mjs'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'

const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b }); return { promise, resolve, reject } }
const flush = () => new Promise(resolve => setImmediate(resolve))
function fixture() {
  const storage = new Map(), calls = [], requests = new Map()
  const config = { wechatIdentityEnabled: true, identityTenantId: 'tenant', identityStoreId: 'store', wechatAppId: 'wx-test' }
  let login, id = 0
  const request = (path, options) => {
    calls.push({ path, options, token: storage.get('mbox.wechat.identity.accessToken.v1') })
    const pending = deferred(); requests.set(path, pending); return pending.promise
  }
  const authModule = { exports: {} }
  const wx = { getStorageSync: key => storage.get(key), setStorageSync: (key,value) => storage.set(key,value), removeStorageSync: key => storage.delete(key), login: options => { login=options } }
  vm.runInNewContext(readFileSync(new URL('../miniprogram/utils/auth.js',import.meta.url),'utf8'), {
    module: authModule, wx, require: name => { if (name === './format') return actualMiniFormat;
      if(name==='../config/index')return {getRuntimeConfig:()=>config}
      if(name==='./id')return {randomId:()=>`test-${++id}`}
      if(name==='./request')return {request, deviceKey:()=> 'test-device', storeWechatIdentityToken:value=>storage.set('mbox.wechat.identity.accessToken.v1',value), clearWechatIdentityToken:()=>storage.delete('mbox.wechat.identity.accessToken.v1'), clearReservationCookie:()=>undefined}
      throw Error(name)
    }
  })
  const auth = authModule.exports, apiModule={exports:{}}
  const session={tableToken:'test-table-token',scanNonce:'test-scan'}
  vm.runInNewContext(readFileSync(new URL('../miniprogram/utils/api.js',import.meta.url),'utf8'), {
    module:apiModule, wx, setTimeout, require:name=>{ if (name === './format') return actualMiniFormat;
      if(name==='./auth')return auth
      if(name==='./request')return {request,deviceKey:()=> 'test-device'}
      if(name==='./session')return {getTableSession:()=>session, rememberTableConnection:()=>undefined}
      if(name==='./table-request-scope')return {tableRequestScope:()=> 'test-scope'}
      if(name==='./id')return {randomId:()=>`test-${++id}`}
      if(name==='./recoverable-command'||name==='./recommendation-attribution')return {}
      throw Error(name)
    }
  })
  return {auth,api:apiModule.exports,storage,calls,requests,config,get login(){return login}}
}
const token='t'.repeat(64), expiry=()=>new Date(Date.now()+3600000).toISOString()
async function finishIdentity(f) {
  f.requests.get('/api/wechat/challenges').resolve({state:'state',nonce:'nonce'})
  await flush()
  f.login.success({code:'wx-code'})
  await flush()
  f.requests.get('/api/wechat/code-authentication').resolve({accessToken:token,expiresAt:expiry(),principal:{}})
  await flush()
}

test('cold scan overlaps wx.login and challenge instead of serial round trips',async()=>{
  const f=fixture(), pending=f.auth.ensureCustomerSession()
  assert.ok(f.login, 'wx.login must start before challenge response')
  assert.ok(f.requests.has('/api/wechat/challenges'))
  await finishIdentity(f)
  f.requests.get('/api/public/reservation/session').resolve({data:{expiresAt:expiry()}})
  await pending
  const authentication=f.calls.find(row=>row.path==='/api/wechat/code-authentication')
  assert.equal(authentication.options.data.state,'state')
  assert.equal(authentication.options.data.nonce,'nonce')
  assert.equal(authentication.options.data.code,'wx-code')
})

test('scan waits for verified identity but not the unrelated reservation session',async()=>{
  const f=fixture(), customer=f.auth.ensureCustomerSession(), scan=f.api.getGuestSession()
  await flush()
  assert.equal(f.requests.has('/api/guest/session/scan'),false)
  await finishIdentity(f)
  assert.ok(f.requests.has('/api/public/reservation/session'))
  assert.ok(f.requests.has('/api/guest/session/scan'),'slow reservation session must not block table scan')
  assert.equal(f.calls.filter(row=>row.path==='/api/wechat/challenges').length,1)
  assert.equal(f.calls.find(row=>row.path==='/api/guest/session/scan').token,token)
  f.requests.get('/api/guest/session/scan').resolve({data:{status:'active'}})
  await scan
  f.requests.get('/api/public/reservation/session').resolve({data:{expiresAt:expiry()}})
  await customer
})

test('valid cached identity scans without waiting for reservation renewal',async()=>{
  const f=fixture()
  f.storage.set('mbox.wechat.identity.accessToken.v1',token)
  f.storage.set('mbox.wechat.identity.expiresAt.v1',expiry())
  const customer=f.auth.ensureCustomerSession(),scan=f.api.getGuestSession()
  await flush()
  assert.equal(f.login,undefined)
  assert.ok(f.requests.has('/api/guest/session/scan'))
  f.requests.get('/api/guest/session/scan').resolve({data:{status:'active'}});await scan
  f.requests.get('/api/public/reservation/session').resolve({data:{expiresAt:expiry()}});await customer
})

test('identity failure retains existing scan fallback and a later attempt can retry',async()=>{
  const f=fixture(),scan=f.api.getGuestSession()
  f.requests.get('/api/wechat/challenges').reject(new Error('identity offline'))
  await flush()
  assert.ok(f.requests.has('/api/guest/session/scan'))
  assert.equal(f.calls.find(row=>row.path==='/api/guest/session/scan').token,undefined)
  f.requests.get('/api/guest/session/scan').resolve({data:{status:'waiting_for_table'}});await scan
  const retry=f.api.getGuestSession();await finishIdentity(f)
  assert.equal(f.calls.filter(row=>row.path==='/api/wechat/challenges').length,2)
  f.requests.get('/api/guest/session/scan').resolve({data:{status:'active'}});await retry
})

test('explicit member logout does not silently authenticate again on table scan',async()=>{
  const f=fixture();f.storage.set('mbox.membership.loggedOut.v1','1')
  const scan=f.api.getGuestSession();await flush()
  assert.equal(f.login,undefined)
  assert.equal(f.requests.has('/api/wechat/challenges'),false)
  assert.ok(f.requests.has('/api/guest/session/scan'))
  f.requests.get('/api/guest/session/scan').resolve({data:{status:'active'}});await scan
})


const cookieKey = 'mbox.http.cookie.reservation.v2'
function publicSessions(onRead, options = {}) {
  const freshCookie = 'mbox_reservation_session=fresh'
  let issued = 0, logins = 0
  const h = liveMiniHarness('miniprogram', async call => {
    if (call.path.endsWith('/challenges')) return {data:{state:'state',nonce:'nonce'}}
    if (call.path.endsWith('/code-authentication')) return {data:{
      accessToken:token, expiresAt:expiry(), principal:{principalId:'test-guest'},
    }}
    if (call.path.endsWith('/reservation/session')) {
      issued++
      if (options.onIssue) await options.onIssue()
      return {headers:options.omitCookie ? {} : {'Set-Cookie':freshCookie}, data:{data:{expiresAt:expiry()}}}
    }
    if (onRead) {
      const result = await onRead(call, h)
      if (result) return result
    }
    assert.equal(call.headers.cookie, freshCookie)
    return {data:{data:call.path.endsWith('/products') ? [{productId:'drink'}] : {loaded:true}}}
  }, {realAuth:true})
  Object.assign(h.config,{wechatIdentityEnabled:true,identityTenantId:'tenant',identityStoreId:'store',wechatAppId:'wx-test'})
  h.runtime.login = args => { logins++; args.success({code:'test-code'}) }
  h.storage.set('mbox.public.session.expiresAt',expiry())
  h.storage.set('mbox.wechat.identity.principal.v1',{principalId:'test-guest'})
  h.storage.set('mbox.public.identity.assertion','known-anonymous-assertion')
  return {...h, counts:()=>({issued,logins})}
}
const expiredCookie = {status:401,headers:{'Set-Cookie':'mbox_reservation_session=; Max-Age=0'},data:{error:{code:'RESERVATION_SESSION_INVALID'}}}

test('home and menu repair a missing cookie before either read, despite a cached expiry',async()=>{
  const h=publicSessions()
  h.storage.delete(cookieKey)
  const [home,menu]=await Promise.all([h.api.getMiniBootstrap(),h.api.getPublicMenu()])
  assert.equal(home.loaded,true)
  assert.equal(menu[0].productId,'drink')
  assert.deepEqual(h.counts(),{issued:1,logins:1})
  assert.equal(h.calls.filter(c=>c.path.endsWith('/products')||c.path.endsWith('/bootstrap')).length,2)
})

for(const late of [false,true])test(`overlapping public 401s renew once with late response = ${late}`,async()=>{
  const gate=deferred(), menuSent=deferred()
  const h=publicSessions(async call=>{
    if(call.headers.cookie==='mbox_reservation_session=fresh')return
    if(call.path.endsWith('/products')){menuSent.resolve();if(late)await gate.promise}
    else await menuSent.promise
    return expiredCookie
  })
  const menu=h.api.getPublicMenu()
  const home=await h.api.getMiniBootstrap()
  gate.resolve()
  assert.equal(home.loaded,true)
  assert.equal((await menu)[0].productId,'drink')
  assert.equal(h.storage.get(cookieKey),'mbox_reservation_session=fresh')
  assert.deepEqual(h.counts(),{issued:1,logins:1})
})

test('server success without a cookie stays retryable and sends no business request',async()=>{
  const h=publicSessions(undefined,{omitCookie:true})
  h.storage.delete(cookieKey)
  await assert.rejects(h.api.getMiniBootstrap(),{code:'RESERVATION_COOKIE_MISSING'})
  assert.equal(h.storage.has('mbox.public.session.expiresAt'),false)
  assert.equal(h.calls.some(c=>c.path.endsWith('/bootstrap')),false)
})

test('changing tables while renewal is pending discards the old menu without replay',async()=>{
  const issued=deferred(),release=deferred()
  const h=publicSessions(async()=>expiredCookie,{onIssue:()=>{issued.resolve();return release.promise}})
  const menu=h.api.getPublicMenu()
  await issued.promise
  h.load(h.root+'/utils/session.js').getTableSession().cartScope='other-visit'
  release.resolve()
  await assert.rejects(menu)
  assert.equal(h.calls.filter(c=>c.path.endsWith('/products')).length,1)
})

test('logging out during a shared renewal rejects both reads and preserves the new identity',async()=>{
  const issued=deferred(),release=deferred()
  const h=publicSessions(async()=>expiredCookie,{onIssue:()=>{issued.resolve();return release.promise}})
  const results=Promise.allSettled([h.api.getMiniBootstrap(),h.api.getPublicMenu()])
  await issued.promise
  const auth=h.load(h.root+'/utils/auth.js')
  auth.clearCustomerSession()
  auth.markMembershipLoggedOut()
  h.storage.set(cookieKey,'mbox_reservation_session=new-user')
  release.resolve()
  assert.ok((await results).every(result=>result.status==='rejected'))
  assert.equal(h.storage.get(cookieKey),'mbox_reservation_session=new-user')
  assert.equal(h.calls.filter(c=>c.path.endsWith('/products')||c.path.endsWith('/bootstrap')).length,2)
})
