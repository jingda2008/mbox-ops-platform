import { loadMiniModule as loadActualDateModule } from './load-miniprogram-test-module.mjs'
const actualMiniFormat = loadActualDateModule(new URL('../miniprogram/utils/format.js', import.meta.url))
import assert from 'node:assert/strict'
import nodeTest from 'node:test'
const test = (name, fn) => nodeTest(name, { timeout: 2000 }, fn)
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
const tick=()=>new Promise(setImmediate)
for(const phase of ['challenge','authenticate','reservation'])test(`logout during ${phase} cannot revive old identity`,async()=>{
 const storage=new Map(),requests=[];let finish
 const module={exports:{}}
 const response=path=>path.endsWith('challenges')?{state:'state',nonce:'nonce'}:path.endsWith('code-authentication')?{accessToken:'old-identity-token'.repeat(3),principal:{principalId:'old-user'},expiresAt:'2030-01-01T00:00:00Z'}:{data:{expiresAt:'2030-01-01T00:00:00Z'}}
 const wx={getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),removeStorageSync:k=>storage.delete(k),login:o=>o.success({code:'login-code'})}
 vm.runInNewContext(readFileSync('miniprogram/utils/auth.js','utf8'),{module,wx,require:name=>{ if (name === './format') return actualMiniFormat;
  if(name==='../config/index')return {getRuntimeConfig:()=>({wechatIdentityEnabled:true,identityTenantId:'tenant',identityStoreId:'store',wechatAppId:'app'})}
  if(name==='./id')return {randomId:()=> 'audit-random-key'}
  return {deviceKey:()=> 'audit-device',storeWechatIdentityToken:t=>storage.set('token',t),clearWechatIdentityToken:()=>storage.delete('token'),clearReservationCookie:()=>{},request:(path,options)=>{
   requests.push({path,options});const wait=phase==='challenge'?path.endsWith('challenges'):phase==='authenticate'?path.endsWith('code-authentication'):path.endsWith('/reservation/session')
   return wait?new Promise(resolve=>{finish=()=>resolve(response(path))}):Promise.resolve(response(path))
  }}
 }})
 const p=module.exports.ensureCustomerSession(false);await tick();module.exports.clearCustomerSession();module.exports.markMembershipLoggedOut();finish()
 await assert.rejects(p,{code:'COMMAND_RECOVERY_SCOPE_CHANGED'});assert.equal(storage.has('token'),false);assert.equal(storage.has('mbox.public.session.expiresAt'),false);assert.equal(storage.has('mbox.wechat.identity.principal.v1'),false)
})

function orderSampler(responses, renew = async () => {}) {
  let generation = 0
  let principal = 'customer-a'
  const timers = [], calls = [], renewals = []
  const wx = {
    getStorageSync: key => key === 'mbox.wechat.identity.principal.v1' ? { principalId: principal } : undefined,
    getNetworkType: options => options.success({networkType: 'wifi'}),
  }
  const auth = {
    getCustomerIdentityGeneration: () => generation,
    ensureCustomerSession: async (force, session) => {
      if (force) {
        renewals.push(session)
        await renew()
      }
      return {generation, revision: 1}
    },
    isCustomerSessionInvalid: error => error.statusCode === 401,
    isWechatIdentityUnavailable: () => false,
  }
  const transport = {request: async (path, options) => {
    assert.equal(path, '/api/public/mini/order-samples')
    assert.ok(options.isCurrentIdentity())
    calls.push({principal, data: structuredClone(options.data)})
    const status = responses.shift()
    if (status !== 204) throw Object.assign(Error('sample rejected'), {statusCode: status})
  }}
  function load(name, dependencies) {
    const module = {exports: {}}
    vm.runInNewContext(readFileSync('miniprogram/utils/' + name + '.js', 'utf8'), {
      module, wx, require: key => dependencies[key] || {},
      Math: Object.assign(Object.create(Math), { random: () => 0.0435874 }),
      setTimeout: fn => timers.push(fn),
    })
    return module.exports
  }
  const api = load('api', {'./auth': auth, './request': transport})
  const sampler = load('order-samples', {
    './api': api, '../config/index': {getRuntimeConfig: () => ({miniProgramVersion: '1.0.0-rc.345-ui.1', envVersion: 'develop'})},
  })
  return {calls, renewals, record: stage => sampler.record(stage, 123, true),
    next: async () => { assert.ok(timers.length); timers.shift()(); await tick() },
    changeCustomer: () => { principal = 'customer-b'; generation++ },
  }
}

test('order sampling renews the same customer session and resends the identical batch', async () => {
  const s = orderSampler([401, 204])
  s.record('menu')
  await s.next()
  assert.equal(s.renewals.length, 1)
  assert.equal(s.calls.length, 2)
  assert.deepEqual(s.calls[1], s.calls[0])
})

for (const status of [401, 408, 429, 503]) {
  test('order sampling retains the batch after a temporary ' + status, async () => {
    const failures = status === 401 ? [401, 401] : [status]
    const s = orderSampler([...failures, 204, 204])
    s.record('menu')
    await s.next()
    s.record('add')
    await s.next()
    await s.next()
    assert.deepEqual(s.calls.at(-2), s.calls[0])
    assert.equal(s.calls.at(-1).data.samples[0].stage, 'add')
  })
}

test('order sampling discards invalid data and preserves a subsequent valid batch', async () => {
  const s = orderSampler([400, 204])
  s.record('menu')
  await s.next()
  s.record('add')
  await s.next()
  assert.deepEqual(s.calls.map(call => call.data.samples[0].stage), ['menu', 'add'])
})

test('samples waiting for renewal cannot be submitted as a different customer', async () => {
  let finish
  const barrier = new Promise(resolve => { finish = resolve })
  const s = orderSampler([401, 204], () => barrier)
  s.record('menu')
  await s.next()
  s.changeCustomer()
  s.record('add')
  finish()
  await tick()
  await s.next()
  assert.deepEqual(s.calls.map(call => [call.principal, call.data.samples[0].stage]),
    [['customer-a', 'menu'], ['customer-b', 'add']])
})

test('an identity change before the first send discards previous queued samples', async () => {
  const s = orderSampler([204])
  s.record('menu')
  s.changeCustomer()
  s.record('add')
  await s.next()
  assert.equal(s.calls.length, 1)
  assert.deepEqual(s.calls[0].data.samples.map(sample => sample.stage), ['add'])
})
