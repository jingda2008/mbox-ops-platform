import { GuestSessionService, GuestTableTransferredError } from './guest-session-repository.js'
import {createHash,createCipheriv,generateKeyPairSync} from 'node:crypto'
import {SocialAccountRepository} from './social-account-repository.js'
import type {RuntimeDatabaseIdentity} from './runtime-database-identity.js'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import type { FastifyPluginAsync } from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { approvedReviewPrivacyPolicy } from './approved-privacy-policy.js'
import {
  NORMALIZED_LOG_REDACTION_PATHS,
  NORMALIZED_MIN_SCHEMA_VERSION,
  createNormalizedApp,
  type NormalizedLifecycleController,
} from './normalized-app.js'
import {
  NORMALIZED_SCHEMA_FLAVOR,
  NormalizedRuntimeConfigurationError,
  type NormalizedRuntimeConfig,
} from './normalized-runtime-config.js'
import { DEVICE_ACCESS_COOKIE, STAFF_SESSION_COOKIE } from './normalized-request-context.js'
import type {
  PostgresPool,
  PostgresPoolClient,
  PostgresQueryResult,
} from './transaction-runner.js'

const config: NormalizedRuntimeConfig = {
  nodeEnv: 'test',
  deploymentTier: 'validation',
  databaseUrl: 'postgresql://unused/normalized',
  tenantId: '11111111-1111-4111-8111-111111111111',
  storeId: '22222222-2222-4222-8222-222222222222',
  secret: '0123456789abcdef0123456789abcdef',
  metricsToken: 'normalized-metrics-token-0123456789abcdef',
  payment: null,
  wechatIdentity: null,
  alipayPhone: null,
  guestPaymentMode: 'simulation',
  inventoryEnforcementMode: 'audit_only',
  guestOrderSafetyPolicy: {
    duplicateWindowSeconds: 45,
    maxOrdersPerCustomerPerMinute: 5,
    maxOrdersPerTablePerMinute: 20,
  },
  commitSha: 'abcdef1234567890',
  releaseImageDigest: null,
  schemaFlavor: NORMALIZED_SCHEMA_FLAVOR,
  host: '127.0.0.1',
  port: 3_000,
  poolMax: 4,
  workerPoolMax: 2,
  trustProxyHops: 0,
  staticDir: null,
  startWorkers: false,
}

const productionConfig = {...config, deploymentTier: 'production' as const,
  personalContactProtection: {activeKeyId:'test-key',activeKey:Buffer.alloc(32,7),lookupKey:Buffer.alloc(32,8),legacyPhoneLookupKey:Buffer.alloc(32,9),previousKeys:[]},
  payment: {provider:'postar' as const,environment:'test' as const,agencyId:'test-agency',merchantId:'test-merchant',
    publicKey:generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'pem'}).toString(),
    callbackUrl:'https://example.invalid/payment',timeoutMs:1000,wechat:null},
}

describe('createNormalizedApp', () => {
  it('returns the verified table destination across guest features after a move', async () => {
    const runtime = await createNormalizedApp({ config, pool: fakePool(), logger: false })
    const moved = new GuestTableTransferredError('A11')
    const auth = vi.spyOn(GuestSessionService.prototype, 'authenticate').mockRejectedValue(moved)
    const headers = { 'x-mbox-guest-device': 'original-device', 'x-mbox-guest-session': 'a'.repeat(48) }
    try {
      for (const [method, url] of [
        ['GET', '/api/guest/shared-cart'],
        ['GET', '/api/guest/service-requests'],
        ['GET', '/api/guest/customer/benefits'],
        ['GET', '/api/guest/performances/today'],
        ['POST', '/api/guest/song-requests'],
        ['GET', '/api/guest/experience/recommendations/configuration'],
        ['POST', '/api/guest/checkout/upgrade-offers'],
        ['POST', '/api/guest/channel/activate'],
        ['GET', '/api/payments/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/status'],
      ] as const) {
        const response = await runtime.app.inject({ method, url, headers })
        expect(response.statusCode, url).toBe(409)
        expect(response.json().error, url).toEqual({ code: 'GUEST_TABLE_TRANSFERRED', message: moved.message })
      }
    } finally {
      auth.mockRestore()
      await runtime.app.close()
    }
  })

  it('returns 401 for missing or expired staff credentials on every audited read route',async()=>{
    const runtime=await createNormalizedApp({config,pool:fakePool({deviceLeaseValid:true,businessClockAvailable:true}),logger:false})
    try{
      for(const path of ['/api/native/commercial-ops/native-capabilities','/api/native/commercial-ops/owner-finance',
        '/api/staff/native-waitlist-capabilities','/api/staff/reservation-intake','/api/commercial-ops/profit',
        '/api/commercial-ops/costs','/api/commercial-ops/cash-handovers','/api/commercial-ops/employee-sales',
        '/api/commercial-ops/vouchers','/api/commercial-ops/owner-finance']){
        for(const cookie of ['', `${DEVICE_ACCESS_COOKIE}=${'d'.repeat(48)}; ${STAFF_SESSION_COOKIE}=${'s'.repeat(48)}`]){
          const response=await runtime.app.inject({url:path+'?startDate=2026-10-01&endDate=2026-10-11',headers:cookie?{cookie}:{}})
          expect(response.statusCode,path+' '+cookie).toBe(401)
        }
      }
    }finally{await runtime.app.close()}
  })
  it('rejects an unsafe production login before registering routes and closes its pool',async()=>{
    const pool=fakePool({databaseIdentity:{session_user:'postgres',current_user:'postgres',login:true,runtime_member:true,
      row_security:true,unsafe_attributes:true,unexpected_membership:true,owns_objects:true,can_create:true,unsafe_definer:true}})
    await expect(createNormalizedApp({config:{...productionConfig,databaseUrl:'postgresql://postgres:secret@db/mbox'},pool,logger:false})).rejects.toMatchObject({code:'RUNTIME_DATABASE_IDENTITY_UNSAFE'})
    expect(pool.end).toHaveBeenCalledOnce()
  })
  it('rechecks a verified production identity in readiness after unsafe privilege drift',async()=>{
    const identity:RuntimeDatabaseIdentity={session_user:'mbox_app',current_user:'mbox_app',login:true,runtime_member:true,
      row_security:true,unsafe_attributes:false,unexpected_membership:false,owns_objects:false,can_create:false,unsafe_definer:false}
    const runtime=await createNormalizedApp({config:{...productionConfig,databaseUrl:'postgresql://mbox_app:secret@db/mbox'},pool:fakePool({databaseIdentity:identity}),logger:false})
    try{
      expect((await runtime.app.inject('/api/ready')).statusCode).toBe(200)
      identity.unsafe_attributes=true
      const response=await runtime.app.inject('/api/ready')
      expect(response.statusCode).toBe(503);expect(response.json().reason).toBe('database_identity_unsafe')
      expect(response.body).not.toContain('mbox_app');expect(response.body).not.toContain('secret')
    }finally{await runtime.app.close()}
  })
  it('wires the fixed callback to the durable handler using the verified receiver',async()=>{
    const appId='wxServiceMain01',key=Buffer.alloc(32,7),token='CallbackToken',stamp=String(Math.floor(Date.now()/1000)),nonce='main-callback'
    const xml=`<xml><CreateTime>${stamp}</CreateTime><MsgType>event</MsgType><Event>unsubscribe</Event><FromUserName>test-recipient</FromUserName></xml>`
    const data=Buffer.from(xml),length=Buffer.alloc(4);length.writeUInt32BE(data.length)
    const raw=Buffer.concat([Buffer.alloc(16,3),length,data,Buffer.from(appId)]),padding=32-raw.length%32,cipher=createCipheriv('aes-256-cbc',key,key.subarray(0,16));cipher.setAutoPadding(false)
    const encrypted=Buffer.concat([cipher.update(Buffer.concat([raw,Buffer.alloc(padding,padding)])),cipher.final()]).toString('base64')
    const signature=createHash('sha1').update([token,stamp,nonce,encrypted].sort().join('')).digest('hex')
    const durable=vi.spyOn(SocialAccountRepository.prototype,'ingestConfiguredEvent').mockResolvedValue(true)
    const runtime=await createNormalizedApp({config:{...config,wechatServiceAccountCallback:{appId,token,encodingAesKey:key.toString('base64').slice(0,-1)}},pool:fakePool(),logger:false})
    try{
      const request={method:'POST' as const,url:`/api/wechat/service-account/callback?timestamp=${stamp}&nonce=${nonce}&msg_signature=${signature}`,headers:{'content-type':'text/xml'},payload:`<xml><Encrypt><![CDATA[${encrypted}]]></Encrypt></xml>`}
      expect((await runtime.app.inject(request)).body).toBe('success');expect(durable).toHaveBeenCalledWith(appId,xml)
      durable.mockRejectedValueOnce(new Error('storage unavailable'))
      expect((await runtime.app.inject(request)).statusCode).toBe(503)
      expect((await runtime.app.inject({...request,url:request.url.replace(signature,'0'.repeat(40))})).statusCode).toBe(403)
      expect(durable).toHaveBeenCalledTimes(2)
    }finally{await runtime.app.close();durable.mockRestore()}
  })

  it('maps missing or expired notification sessions to 401 on the actual registered routes',async()=>{
    const runtime=await createNormalizedApp({config:{...config,wechatIdentity:{appId:'wxformalidentity',appSecret:'wechat-app-secret-for-test-only',stateSecret:'wechat-state-secret-for-test-only-1234567890',encryptionKeyVersion:1,encryptionKey:Buffer.alloc(32,7)}},pool:fakePool(),logger:false})
    try{
      for(const route of ['/public/mini/wechat-notification-authorizations','/public/mini/wechat-member-service-notification-authorizations',
        '/public/mini/wechat-notification-prompt?context=order_checkout','/public/reservation/performance-notification-authorizations']){
        for(const cookie of ['', 'mbox_reservation_session=expired']){
          for(const method of route.includes('prompt?')?['GET'] as const:['GET','POST'] as const){
            const response=await runtime.app.inject({method,url:'/api'+route,headers:{cookie},...(method==='POST'?{payload:{}}:{})})
            expect(response.statusCode,`${method} ${route} ${response.body}`).toBe(401)
            expect(response.json().error.code).toBe('AUTHENTICATION_REQUIRED')
          }
        }
      }
    }finally{await runtime.app.close()}
  })
  it('classifies malformed JSON without exposing the payload and preserves empty-body compatibility', async () => {
    const received = vi.fn()
    const probe: FastifyPluginAsync<Record<string, unknown>> = async (app) => {
      app.route({ method: ['POST', 'PATCH', 'DELETE'], url: '/json-probe', handler: async request => {
        received(request.body)
        return { body: request.body ?? null }
      } })
      app.get('/failure-probe', async () => { throw new Error('test internal failure') })
    }
    const runtime = await createNormalizedApp({ config, pool: fakePool(), logger: false,
      injectedPlugins: [{ name: 'json-probe', plugin: probe, prefix: '/api' }],
    })
    try {
      for (const payload of ['{"privateContact":"do-not-reflect",', '  ', '{"x":NaN}']) {
        const response = await runtime.app.inject({ method: 'POST', url: '/api/json-probe',
          headers: { 'content-type': 'application/json' }, payload })
        expect(response.statusCode).toBe(400)
        expect(response.json()).toEqual({ error: { code: 'REQUEST_JSON_INVALID', message: '请求内容不是有效的 JSON，请重试' } })
        expect(response.body).not.toContain('do-not-reflect')
      }
      expect(received).not.toHaveBeenCalled()
      for (const method of ['DELETE', 'PATCH'] as const) {
        const empty = await runtime.app.inject({ method, url: '/api/json-probe', headers: { 'content-type': 'application/json' } })
        expect(empty.statusCode).toBe(200)
        expect(empty.json()).toEqual({ body: null })
      }
      const valid = await runtime.app.inject({ method: 'POST', url: '/api/json-probe', payload: { value: '正常' } })
      expect(valid.json()).toEqual({ body: { value: '正常' } })
      const oversized = await runtime.app.inject({ method: 'POST', url: '/api/json-probe',
        headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ text: 'x'.repeat(1048576) }) })
      expect(oversized.statusCode).toBe(413)
      const internal = await runtime.app.inject({ method: 'GET', url: '/api/failure-probe' })
      expect(internal.statusCode).toBe(500)
    } finally { await runtime.app.close() }
  })

  it('serves only published agreement copy without customer login while personal routes remain protected', async () => {
    const pool = fakePool()
    const runtime = await createNormalizedApp({ config, pool, logger: false })
    try {
      const headers = { 'x-mbox-store-id': 'other-store', cookie: 'mbox_reservation_session=expired' }
      const privacy = await runtime.app.inject({ method: 'GET', url: '/api/public/mini/privacy-policy?storeId=other-store', headers })
      expect(privacy.statusCode).toBe(200)
      expect(privacy.json()).toEqual({
        data: approvedReviewPrivacyPolicy(),
        meta: { published: false, source: 'approved-review-copy' },
      })
      expect(privacy.headers['cache-control']).toBe('no-store')
      expect(privacy.headers['set-cookie']).toBeUndefined()
      const terms = await runtime.app.inject({ method: 'GET', url: '/api/public/mini/membership-terms?storeId=other-store', headers })
      expect(terms.statusCode).toBe(200)
      expect(terms.json()).toEqual({ data: null, meta: { published: false } })
      expect(terms.headers['cache-control']).toBe('no-store')
      expect(terms.headers['set-cookie']).toBeUndefined()
      expect(pool.queries.some(query => query.includes('privacy_policy_releases'))).toBe(true)
      expect(pool.queries.some(query => query.includes('membership_terms_versions'))).toBe(true)
      for (const path of ['bootstrap', 'loyalty']) {
        const response = await runtime.app.inject({ method: 'GET', url: `/api/public/mini/${path}` })
        expect(response.statusCode).toBe(401)
      }
      const consent = await runtime.app.inject({ method: 'PUT', url: '/api/public/mini/annual-benefits/birthday-consent', payload: {} })
      expect(consent.statusCode).toBe(401)
      const dietary = await runtime.app.inject({ method: 'PATCH', url: '/api/public/mini/wechat-preferences', payload: {} })
      expect(dietary.statusCode).toBe(401)
    } finally { await runtime.app.close() }
  })

  it('redacts contact plaintext and one-use phone authorization codes from defensive logs', () => {
    expect(NORMALIZED_LOG_REDACTION_PATHS).toEqual(expect.arrayContaining([
      'body.contactValue', 'body.phoneAuthorizationCode',
    ]))
  })

  it('uses only the configured direct reverse-proxy hop to resolve the customer IP', async () => {
    const clientIpProbe: FastifyPluginAsync<Record<string, unknown>> = async (app) => {
      app.get('/client-ip', async (request) => ({ clientIp: request.ip }))
    }
    const direct = await createNormalizedApp({
      config: { ...config, trustProxyHops: 0 }, pool: fakePool(), logger: false,
      injectedPlugins: [{ name: 'direct-ip-probe', plugin: clientIpProbe, prefix: '/api' }],
    })
    const proxied = await createNormalizedApp({
      config: { ...config, trustProxyHops: 1 }, pool: fakePool(), logger: false,
      injectedPlugins: [{ name: 'proxied-ip-probe', plugin: clientIpProbe, prefix: '/api' }],
    })

    const forged = await direct.app.inject({
      method: 'GET', url: '/api/client-ip', headers: { 'x-forwarded-for': '203.0.113.42' },
    })
    const forwarded = await proxied.app.inject({
      method: 'GET', url: '/api/client-ip', headers: { 'x-forwarded-for': '203.0.113.42' },
    })
    const forgedOuterHop = await proxied.app.inject({
      method: 'GET', url: '/api/client-ip',
      headers: { 'x-forwarded-for': '198.51.100.90, 203.0.113.42' },
    })

    expect(forged.json().clientIp).not.toBe('203.0.113.42')
    expect(forwarded.json()).toEqual({ clientIp: '203.0.113.42' })
    expect(forgedOuterHop.json()).toEqual({ clientIp: '203.0.113.42' })
    await Promise.all([direct.app.close(), proxied.app.close()])
  })

  it('keeps a contract migration candidate read-only and visibly non-writable',async()=>{
    const mutation:FastifyPluginAsync<Record<string,unknown>>=async(app)=>{
      app.post('/mutation',async()=>({ written:true }))
    }
    const runtime=await createNormalizedApp({
      config:{ ...config,runtimeRole:'contract_candidate' },pool:fakePool(),logger:false,
      injectedPlugins:[{ name:'candidate-mutation-probe',plugin:mutation,prefix:'/api' }],
    })
    const blocked=await runtime.app.inject({ method:'POST',url:'/api/mutation' })
    expect(blocked.statusCode).toBe(503)
    expect(blocked.json()).toEqual({ error:{
      code:'CONTRACT_CANDIDATE_READ_ONLY',message:'系统正在完成安全升级，暂不接受写入操作。',
    } })
    const live=await runtime.app.inject({ method:'GET',url:'/api/live' })
    expect(live.json()).toMatchObject({ runtimeRole:'contract_candidate',writeEnabled:false })
    await runtime.app.close()
  })

  it('subscribes to idle database client errors so they cannot crash the service', async () => {
    let listener: ((error: unknown) => void) | undefined
    const pool: InspectablePool = {
      ...fakePool(),
      on: vi.fn((_event: 'error', nextListener: (error: unknown) => void) => {
        listener = nextListener
      }),
    }
    const runtime = await createNormalizedApp({ config, pool, logger: false })

    expect(pool.on).toHaveBeenCalledWith('error', expect.any(Function))
    expect(() => listener?.(Object.assign(new Error('connection terminated'), { code: '57P01' }))).not.toThrow()
    await runtime.app.close()
  })

  it('registers the normalized system and domain routes without legacy dependencies', async () => {
    const pool = fakePool()
    const extension: FastifyPluginAsync<Record<string, unknown>> = async (app) => {
      app.get('/probe', async () => ({ ok: true }))
    }
    const runtime = await createNormalizedApp({
      config,
      pool,
      logger: false,
      injectedPlugins: [{ name: 'customer-table-side', plugin: extension, prefix: '/api/extensions' }],
    })
    const routes = [
      ['GET', '/api/live'],
      ['GET', '/api/ready'],
      ['GET', '/api/version'],
      ['GET', '/api/metrics'],
      ['GET', '/api/operations'],
      ['GET', '/api/staff/workspace'],
      ['GET', '/api/catalog/products'],
      ['POST', '/api/commerce/orders'],
      ['POST', '/api/payments'],
      ['POST', '/api/guest/reservations'],
      ['GET', '/api/guest/menu/products'],
      ['GET', '/api/inventory'],
      ['GET', '/api/table-management/tables'],
      ['GET', '/api/notifications'],
      ['GET', '/api/ai/capabilities'],
      ['GET', '/api/hardware/devices'],
      ['POST', '/api/public/reservation/session'],
      ['GET', '/api/public/reservation/availability'],
      ['GET', '/api/public/mini/menu/products'],
      ['POST', '/api/public/reservations'],
      ['GET', '/api/staff/reservation-intake'],
      ['GET', '/api/extensions/probe'],
    ] as const
    for (const [method, url] of routes) {
      expect(runtime.app.hasRoute({ method, url }), `${method} ${url}`).toBe(true)
    }

    const live = await runtime.app.inject({ method: 'GET', url: '/api/live' })
    expect(live.statusCode).toBe(200)
    expect(live.json()).toEqual({
      status: 'live',
      commitSha: config.commitSha,
      releaseImageDigest: null,
      schemaFlavor: NORMALIZED_SCHEMA_FLAVOR,
      deploymentTier: 'validation',
      inventoryEnforcementMode: 'audit_only',
      runtimeRole:'normal',
      writeEnabled:true,
    })
    const version = await runtime.app.inject({ method: 'GET', url: '/api/version' })
    expect(version.statusCode).toBe(200)
    expect(version.json()).toEqual({
      commitSha: config.commitSha,
      releaseImageDigest: null,
      schemaFlavor: NORMALIZED_SCHEMA_FLAVOR,
      deploymentTier: 'validation',
      inventoryEnforcementMode: 'audit_only',
      runtimeRole:'normal',
      writeEnabled:true,
    })
    await runtime.app.close()

    const source = await readFile(new URL('./normalized-app.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/RuntimeState|runtime_states|RuntimeRepository|repository\.mutate|mutationTail/)
  })

  it('registers formal WeChat challenge and code authentication routes only when identity is configured', async () => {
    const disabled = await createNormalizedApp({ config, pool: fakePool(), logger: false })
    expect(disabled.app.hasRoute({ method: 'POST', url: '/api/wechat/challenges' })).toBe(false)
    await disabled.app.close()

    const enabled = await createNormalizedApp({
      config: {
        ...config,
        wechatIdentity: {
          appId: 'wxformalidentity',
          appSecret: 'wechat-app-secret-for-test-only',
          stateSecret: 'wechat-state-secret-for-test-only-1234567890',
          encryptionKeyVersion: 1,
          encryptionKey: Buffer.alloc(32, 7),
        },
      },
      pool: fakePool(),
      logger: false,
    })
    expect(enabled.app.hasRoute({ method: 'POST', url: '/api/wechat/challenges' })).toBe(true)
    expect(enabled.app.hasRoute({ method: 'POST', url: '/api/wechat/code-authentication' })).toBe(true)
    expect(enabled.app.hasRoute({ method: 'POST', url: '/api/wechat/logout' })).toBe(true)
    await enabled.app.close()
  })

  it('checks the database schema and trusted store before reporting ready', async () => {
    const pool = fakePool({
      ready: { schema_flavor: NORMALIZED_SCHEMA_FLAVOR, schema_version: NORMALIZED_MIN_SCHEMA_VERSION, store_active: true },
    })
    const runtime = await createNormalizedApp({ config, pool, logger: false })
    const response = await runtime.app.inject({ method: 'GET', url: '/api/ready' })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      status: 'ready',
      schemaVersion: NORMALIZED_MIN_SCHEMA_VERSION,
      commitSha: config.commitSha,
      releaseImageDigest: null,
      schemaFlavor: NORMALIZED_SCHEMA_FLAVOR,
      deploymentTier: 'validation',
      inventoryEnforcementMode: 'audit_only',
      runtimeRole:'normal',
      writeEnabled:true,
    })
    expect(pool.queries.some((query) => query.includes('normalized_schema_metadata'))).toBe(true)
    expect(pool.queries).toHaveLength(2)
    expect(pool.queries.every((query)=>query.includes("set_config('app.tenant_id'")
      && query.includes("set_config('app.store_id'"))).toBe(true)
    const keyProbe=pool.queries.find((query)=>query.includes('oldest_rank'))
    expect(keyProbe).toContain('newest_rank')
    await runtime.app.inject({method:'GET',url:'/api/ready'})
    expect(pool.queries.filter((query)=>query.includes('oldest_rank'))).toHaveLength(1)
    await runtime.app.close()
  })

  it('uses one request-time database round trip after the startup key probe is cached', async () => {
    const pool = fakePool({ queryDelayMs: 1_200 })
    const runtime = await createNormalizedApp({ config, pool, logger: false })
    const startedAt = performance.now()
    const response = await runtime.app.inject({ method: 'GET', url: '/api/ready' })
    const elapsedMs = performance.now() - startedAt

    expect(response.statusCode).toBe(200)
    expect(pool.queries).toHaveLength(2)
    expect(elapsedMs).toBeGreaterThanOrEqual(1_100)
    expect(elapsedMs).toBeLessThan(3_000)
    await runtime.app.close()
  })

  it('sets application security headers and protects normalized metrics with a bearer token', async () => {
    const runtime = await createNormalizedApp({ config, pool: fakePool(), logger: false })
    const live = await runtime.app.inject({ method: 'GET', url: '/api/live' })
    expect(live.headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'cross-origin-embedder-policy': 'credentialless',
      'cross-origin-opener-policy': 'same-origin-allow-popups',
      'cross-origin-resource-policy': 'same-site',
    })
    expect(live.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(live.headers['permissions-policy']).toContain('microphone=(self)')
    expect(live.headers['strict-transport-security']).toBeUndefined()

    const rejected = await runtime.app.inject({ method: 'GET', url: '/api/metrics' })
    expect(rejected.statusCode).toBe(401)
    expect(rejected.body).not.toContain(config.metricsToken ?? '')

    const accepted = await runtime.app.inject({
      method: 'GET',
      url: '/api/metrics',
      headers: { authorization: `Bearer ${config.metricsToken}` },
    })
    expect(accepted.statusCode).toBe(200)
    expect(accepted.headers['content-type']).toContain('text/plain')
    expect(accepted.body).toContain('mbox_runtime_info{')
    expect(accepted.body).toContain('deployment_tier="validation"')
    expect(accepted.body).toContain('mbox_database_pool_acquisitions_total{outcome="success"}')
    expect(accepted.body).not.toContain(config.metricsToken ?? '')
    await runtime.app.close()
  })

  it('adds HSTS when the optimized runtime is used in the controlled validation tier', async () => {
    const runtime = await createNormalizedApp({
      config: { ...config, nodeEnv: 'production' },
      pool: fakePool(),
      logger: false,
    })
    const response = await runtime.app.inject({ method: 'GET', url: '/api/live' })
    expect(response.headers['strict-transport-security']).toContain('max-age=31536000')
    await runtime.app.close()
  })

  it('does not report ready until configured workers have completed a healthy cycle', async () => {
    const pool = fakePool({
      ready: { schema_flavor: NORMALIZED_SCHEMA_FLAVOR, schema_version: NORMALIZED_MIN_SCHEMA_VERSION, store_active: true },
    })
    const workerHealth = {
      snapshot: vi.fn(() => ({
        status: 'starting' as const,
        lastCompletedAt: null,
        failures: [] as string[],
        integrationWorkersEnabled: false,
        adapterCapabilities: [] as string[],
      })),
    }
    const runtime = await createNormalizedApp({ config, pool, logger: false, workerHealth })
    const starting = await runtime.app.inject({ method: 'GET', url: '/api/ready' })
    expect(starting.statusCode).toBe(503)
    expect(starting.json()).toMatchObject({ status: 'not_ready', reason: 'workers_unavailable' })

    workerHealth.snapshot.mockReturnValue({
      status: 'healthy',
      lastCompletedAt: '2026-08-12T00:00:01.000Z',
      failures: [],
      integrationWorkersEnabled: false,
      adapterCapabilities: [],
    })
    const healthy = await runtime.app.inject({ method: 'GET', url: '/api/ready' })
    expect(healthy.statusCode).toBe(200)
    expect(healthy.json()).toMatchObject({
      status: 'ready',
      workers: { status: 'healthy', integrationWorkersEnabled: false },
    })
    await runtime.app.close()
  })

  it('does not report ready when normalized migrations are older than registered plugins', async () => {
    expect(NORMALIZED_MIN_SCHEMA_VERSION).toBe('378')
    const pool = fakePool({
      ready: { schema_flavor: NORMALIZED_SCHEMA_FLAVOR, schema_version: '227', store_active: true },
    })
    const runtime = await createNormalizedApp({ config, pool, logger: false })
    const response = await runtime.app.inject({ method: 'GET', url: '/api/ready' })
    expect(response.statusCode).toBe(503)
    expect(response.json()).toMatchObject({ status: 'not_ready', reason: 'normalized_schema_outdated' })
    await runtime.app.close()
  })

  it('returns a stable 503 without leaking database failures', async () => {
    const pool = fakePool({ failure: new Error('password=do-not-leak host=private-db') })
    const runtime = await createNormalizedApp({ config, pool, logger: false })
    const response = await runtime.app.inject({ method: 'GET', url: '/api/ready' })
    expect(response.statusCode).toBe(503)
    expect(response.json()).toMatchObject({ status: 'not_ready', reason: 'database_unavailable' })
    expect(response.body).not.toContain('do-not-leak')
    expect(response.body).not.toContain('private-db')
    await runtime.app.close()
  })

  it('returns DEVICE_ACCESS_REQUIRED when staff login has no device lease', async () => {
    const runtime = await createNormalizedApp({ config, pool: fakePool(), logger: false })
    const response = await runtime.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { employeeCode: 'LIYAN', pin: '1234' },
    })

    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({
      error: {
        code: 'DEVICE_ACCESS_REQUIRED',
        message: '当前设备尚未完成门店验证，或验证已失效，请重新验证',
      },
    })
    expect(response.body).not.toContain('lease')
    expect(response.body).not.toContain('credential')
    await runtime.app.close()
  })

  it('returns DEVICE_ACCESS_REQUIRED for an expired or unknown device lease', async () => {
    const runtime = await createNormalizedApp({
      config,
      pool: fakePool({ deviceLeaseValid: false }),
      logger: false,
    })
    const opaqueLease = 'invalid-device-lease-token'.padEnd(43, 'x')
    const response = await runtime.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { cookie: `${DEVICE_ACCESS_COOKIE}=${opaqueLease}` },
      payload: { employeeCode: 'LIYAN', pin: '1234' },
    })

    expect(response.statusCode).toBe(401)
    expect(response.json().error.code).toBe('DEVICE_ACCESS_REQUIRED')
    expect(response.body).not.toContain(opaqueLease)
    await runtime.app.close()
  })

  it('keeps invalid employee identity or PIN generic when the device lease is valid', async () => {
    const runtime = await createNormalizedApp({
      config,
      pool: fakePool({ deviceLeaseValid: true }),
      logger: false,
    })
    const opaqueLease = 'valid-device-lease-token'.padEnd(43, 'v')
    const response = await runtime.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { cookie: `${DEVICE_ACCESS_COOKIE}=${opaqueLease}` },
      payload: { employeeCode: 'UNKNOWN', pin: '9999' },
    })

    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({
      error: { code: 'AUTH_REQUIRED', message: '登录信息无效或已过期，请重新登录' },
    })
    expect(response.body).not.toContain('UNKNOWN')
    expect(response.body).not.toContain('9999')
    await runtime.app.close()
  })

  it('starts explicitly configured controllers and stops them before closing the pool', async () => {
    const events: string[] = []
    const pool = fakePool({ events })
    const controller: NormalizedLifecycleController = {
      start: vi.fn(() => { events.push('worker:start') }),
      stop: vi.fn(() => { events.push('worker:stop') }),
    }
    const runtime = await createNormalizedApp({
      config: { ...config, startWorkers: true },
      pool,
      logger: false,
      lifecycleControllers: [controller],
    })
    expect(controller.start).toHaveBeenCalledOnce()
    await runtime.app.close()
    expect(controller.stop).toHaveBeenCalledOnce()
    expect(events).toEqual(['worker:start', 'worker:stop', 'pool:end'])
  })

  it('fails closed when workers are enabled without an execution adapter', async () => {
    await expect(createNormalizedApp({
      config: { ...config, startWorkers: true },
      pool: fakePool(),
      logger: false,
    })).rejects.toBeInstanceOf(NormalizedRuntimeConfigurationError)
  })

  it('cleans up a partially started worker set when a later controller fails', async () => {
    const events: string[] = []
    const pool = fakePool({ events })
    const first: NormalizedLifecycleController = {
      start: () => { events.push('first:start') },
      stop: () => { events.push('first:stop') },
    }
    const second: NormalizedLifecycleController = {
      start: () => { throw new Error('worker startup failed') },
      stop: () => { events.push('second:stop') },
    }
    await expect(createNormalizedApp({
      config: { ...config, startWorkers: true },
      pool,
      logger: false,
      lifecycleControllers: [first, second],
    })).rejects.toThrow('worker startup failed')
    expect(events).toEqual(['first:start', 'first:stop', 'pool:end'])
  })

  it('keeps the independent server and package scripts off the legacy entrypoint', async () => {
    const serverSource = await readFile(new URL('../normalized-server.ts', import.meta.url), 'utf8')
    const packageJson = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as {
      scripts: Record<string, string>
    }
    const normalizedTsconfig = JSON.parse(
      await readFile(new URL('../../tsconfig.normalized-server.json', import.meta.url), 'utf8'),
    ) as { compilerOptions: { outDir: string }; files: string[] }
    expect(serverSource).toContain("./normalized/normalized-app.js")
    expect(serverSource).not.toMatch(/server\/index|RuntimeState|RuntimeRepository/)
    expect(packageJson.scripts.dev).toContain('npm:dev:api')
    expect(packageJson.scripts['dev:api']).toBe('tsx watch server/normalized-server.ts')
    expect(packageJson.scripts['dev:normalized']).toBe('tsx watch server/normalized-server.ts')
    expect(packageJson.scripts['dev:api:legacy']).toBeUndefined()
    expect(packageJson.scripts.build).toBe('npm run build:normalized')
    expect(packageJson.scripts['build:normalized']).toContain('tsconfig.normalized-server.json')
    expect(packageJson.scripts['build:normalized']).not.toContain('tsconfig.server.json')
    expect(normalizedTsconfig.files).toContain('server/normalized-server.ts')
    expect(normalizedTsconfig.compilerOptions.outDir).toBe('dist-normalized')
    expect(packageJson.scripts['start:normalized']).toBe('node dist-normalized/server/normalized-server.js')
    expect(packageJson.scripts.start).toBe('node dist-normalized/server/normalized-server.js')
    expect(packageJson.scripts['start:legacy']).toBeUndefined()
    expect(Object.values(packageJson.scripts).join('\n')).not.toContain('server/index.ts')
    expect(Object.values(packageJson.scripts).join('\n')).not.toContain('dist-server/server/index.js')
  })

  it('serves direct SPA routes from the normalized image without hiding unknown APIs', async () => {
    const staticDir = await mkdtemp(resolve(tmpdir(), 'mbox-normalized-static-'))
    const nativeUpdatesDir = await realpath(await mkdtemp(resolve(tmpdir(), 'mbox-normalized-native-')))
    const nativeFeed = { schemaVersion: 1, channel: 'stable', releases: [] }
    await writeFile(resolve(nativeUpdatesDir, 'stable.json'), JSON.stringify(nativeFeed))
    await writeFile(resolve(staticDir, 'index.html'), '<!doctype html><title>normalized shell</title>')
    await mkdir(resolve(staticDir, 'menu', 'items'), { recursive: true })
    await writeFile(resolve(staticDir, 'menu', 'items', 'public.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
    const runtime = await createNormalizedApp({
      config: { ...config, staticDir, nativeUpdatesDir },
      pool: fakePool(),
      logger: false,
    })
    try {
      for (const url of ['/guest?table=W01', '/reserve', '/member', '/mini-preview', '/staff/live']) {
        const response = await runtime.app.inject({
          method: 'GET', url, headers: { accept: 'text/html' },
        })
        expect(response.statusCode, url).toBe(200)
        expect(response.body).toContain('normalized shell')
        expect(response.headers['cache-control']).toBe('no-store')
      }
      const api = await runtime.app.inject({
        method: 'GET', url: '/api/does-not-exist', headers: { accept: 'text/html' },
      })
      expect(api.statusCode).toBe(404)
      expect(api.json()).toEqual({
        error: { code: 'ROUTE_NOT_FOUND', message: '请求的页面或接口不存在' },
      })

      const nativeManifest = await runtime.app.inject('/native-updates/staff/stable.json')
      expect(nativeManifest.statusCode).toBe(200)
      expect(nativeManifest.json()).toEqual(nativeFeed)
      expect(nativeManifest.headers['cache-control']).toBe('no-store')
      const missingNativeManifest = await runtime.app.inject({
        url: '/native-updates/staff/preview.json', headers: { accept: 'text/html' },
      })
      expect(missingNativeManifest.statusCode).toBe(404)
      expect(missingNativeManifest.json().error.code).toBe('NATIVE_UPDATE_NOT_FOUND')
      expect(missingNativeManifest.body).not.toContain('normalized shell')

      const menuImage = await runtime.app.inject({
        method: 'GET', url: '/menu/items/public.jpg?revision=1',
      })
      expect(menuImage.statusCode).toBe(200)
      expect(menuImage.headers['content-type']).toBe('image/jpeg')
      expect(menuImage.headers['cross-origin-resource-policy']).toBe('cross-origin')

      const unpublishedPublicAsset = await runtime.app.inject({
        method: 'GET', url: '/api/public/media-assets/MA00000000000000000000000000000000',
      })
      expect(unpublishedPublicAsset.statusCode).toBe(404)
      expect(unpublishedPublicAsset.headers['cross-origin-resource-policy']).toBe('cross-origin')

      const staffAsset = await runtime.app.inject({
        method: 'GET', url: '/api/staff/media-assets/MA00000000000000000000000000000000',
      })
      expect(staffAsset.headers['cross-origin-resource-policy']).toBe('same-site')
    } finally {
      await runtime.app.close()
      await rm(staticDir, { recursive: true, force: true })
      await rm(nativeUpdatesDir, { recursive: true, force: true })
    }
  })
})

interface FakePoolOptions {
  databaseIdentity?:RuntimeDatabaseIdentity
  ready?: { schema_flavor: string; schema_version: string; store_active: boolean }
  failure?: Error
  events?: string[]
  businessClockAvailable?: boolean
  deviceLeaseValid?: boolean
  queryDelayMs?: number
}

type InspectablePool = PostgresPool & { queries: string[] }

function fakePool(options: FakePoolOptions = {}): InspectablePool {
  const queries: string[] = []
  const client: PostgresPoolClient = {
    async query<Row extends Record<string, unknown> = Record<string, unknown>>(
      text: string,
    ): Promise<PostgresQueryResult<Row>> {
      queries.push(text)
      if(options.businessClockAvailable && text.includes('mbox.current_operating_business_date(tenant_id,id)'))return {rows:[{business_date:'2026-10-11',timezone:'Asia/Shanghai',cutoff:'06:00:00'} as unknown as Row],rowCount:1}
      if(text.includes('WITH reachable AS MATERIALIZED'))return {rows:options.databaseIdentity?[options.databaseIdentity as Row]:[],rowCount:options.databaseIdentity?1:0}
      if (options.queryDelayMs) await new Promise((resolveDelay) => setTimeout(resolveDelay, options.queryDelayMs))
      if (text.includes('normalized_schema_metadata')) {
        if (options.failure) throw options.failure
        const ready = options.ready ?? {
          schema_flavor: NORMALIZED_SCHEMA_FLAVOR,
          schema_version: NORMALIZED_MIN_SCHEMA_VERSION,
          store_active: true,
        }
        return { rows: [ready as Row], rowCount: 1 }
      }
      if (text.includes('UPDATE mbox.store_device_access_leases AS dl')) {
        if (options.deviceLeaseValid !== true) return { rows: [], rowCount: 0 }
        return {
          rows: [{
            id: '55555555-5555-4555-8555-555555555555',
            business_date: '2026-08-11',
            device_key_hash: 'd'.repeat(64),
            expires_at: '2026-08-12T06:00:00.000Z',
          } as Row],
          rowCount: 1,
        }
      }
      if (text.includes('INSERT INTO mbox.staff_login_rate_limits')) {
        return {
          rows: [{ attempt_count: 1, expires_at: '2026-08-11T12:10:00.000Z' } as Row],
          rowCount: 1,
        }
      }
      if (text.includes('AS valid') && text.includes('store_device_access_leases')) {
        return { rows: [{ valid: options.deviceLeaseValid === true } as Row], rowCount: 1 }
      }
      return { rows: [], rowCount: 0 }
    },
    release: vi.fn(),
  }
  return {
    queries,
    connect: vi.fn(async () => client),
    end: vi.fn(async () => { options.events?.push('pool:end') }),
  }
}
