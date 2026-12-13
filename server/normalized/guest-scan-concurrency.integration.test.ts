import {grantFixtureStaffPermissions} from './staff-permission.test-helper.js'
import {hashOpaqueToken} from './staff-session-repository.js'
import {createNormalizedApp} from './normalized-app.js'
import {loadNormalizedRuntimeConfig} from './normalized-runtime-config.js'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runNormalizedMigrations } from '../migrate-normalized.js'
import { CustomerRepository } from './customer-repository.js'
import { GuestSessionService, hashTableQrCredential } from './guest-session-repository.js'
import { assertRuntimeDatabasePool } from './runtime-database-identity.js'
import { ScopedPostgresTransactionRunner } from './transaction-runner.js'

const adminUrl = process.env.TEST_NORMALIZED_DATABASE_URL
const runtimeUrl = process.env.TEST_NORMALIZED_RUNTIME_DATABASE_URL
const integration = adminUrl && runtimeUrl ? describe : describe.skip
const secret = 'local-scan-concurrency-fixture-secret-at-least-32-characters'
integration('guest scans preserve identity and location under contention', () => {
  let admin: Pool, runtime: Pool, runner: ScopedPostgresTransactionRunner, service: GuestSessionService
  beforeAll(async () => {
    await runNormalizedMigrations(adminUrl!)
    admin = new Pool({ connectionString: adminUrl, max: 4 })
    runtime = new Pool({ connectionString: runtimeUrl, max: 16, application_name: 'mbox-scan-concurrency-regression' })
    await assertRuntimeDatabasePool(runtime, runtimeUrl!)
    runner = new ScopedPostgresTransactionRunner(runtime)
    service = new GuestSessionService(runner, { resolveAnonymous: async ({ transaction, identityHash, publicId }) => {
      const value = await new CustomerRepository(transaction).createAnonymous({ identityHash, publicId })
      return { customerId: value.customer.id }
    } }, secret)
  })
  afterAll(async () => { await runtime?.end(); await admin?.end() })
  async function fixture(tableCount: number, customerCount = 0) {
    const tenantId = randomUUID(), storeId = randomUUID(), areaId = randomUUID(), scope = { tenantId, storeId }
    await admin.query("INSERT INTO mbox.tenants(id,code,name) VALUES($1,$2,'Scan regression')", [tenantId,tenantId])
    await admin.query("INSERT INTO mbox.stores(id,tenant_id,code,name,timezone,business_day_cutoff) VALUES($1,$2,$3,'Scan regression','Asia/Shanghai','06:00')", [storeId,tenantId,storeId])
    await admin.query("INSERT INTO mbox.areas(id,tenant_id,store_id,code,name,area_type) VALUES($1,$2,$3,'A','A','indoor')", [areaId,tenantId,storeId])
    const businessDate = (await runner.run(scope, tx => tx.query<{ date: string }>('SELECT mbox.current_operating_business_date($1,$2)::text AS date',[tenantId,storeId]))).rows[0]!.date
    const tables: Array<{ tableId: string; sessionId: string; token: string }> = []
    for (let i=0;i<tableCount;i++) {
      const tableId=randomUUID(),sessionId=randomUUID(),token=`scan-fixture-${randomUUID()}`
      await admin.query("INSERT INTO mbox.tables(id,tenant_id,store_id,area_id,code,display_name,capacity,qr_version) VALUES($1,$2,$3,$4,$5,$5,12,1)", [tableId,tenantId,storeId,areaId,`T${i}`])
      await admin.query('INSERT INTO mbox.table_qr_credentials(tenant_id,store_id,table_id,qr_version,credential_hash) VALUES($1,$2,$3,1,$4)', [tenantId,storeId,tableId,hashTableQrCredential(secret,scope,token)])
      await admin.query("INSERT INTO mbox.table_sessions(id,tenant_id,store_id,table_id,public_id,business_date,guest_count,status) VALUES($1,$2,$3,$4,$5,$6,12,'open')", [sessionId,tenantId,storeId,tableId,sessionId,businessDate])
      tables.push({tableId,sessionId,token})
    }
    const customers: string[] = []
    for (let i=0;i<customerCount;i++) {
      const id=randomUUID();customers.push(id)
      await admin.query('INSERT INTO mbox.customers(id,tenant_id,store_id,public_id) VALUES($1,$2,$3,$4)', [id,tenantId,storeId,id])
    }
    return { scope, businessDate, tables, customers }
  }
  async function orderingApplication(scope: {tenantId:string; storeId:string}, station: 'none' | 'bar' = 'none') {
    const { tenantId, storeId } = scope
    const config = loadNormalizedRuntimeConfig({ NODE_ENV:'test', DATABASE_URL:runtimeUrl,
      MBOX_TENANT_ID:tenantId, MBOX_STORE_ID:storeId, MBOX_NORMALIZED_SECRET:secret,
      MBOX_GUEST_PAYMENT_MODE:'simulation' })
    const product = randomUUID()
    const staff = [randomUUID(), randomUUID(), randomUUID()]
    for (const id of staff) await admin.query('INSERT INTO mbox.employees(id,tenant_id,store_id,employee_code,display_name) VALUES($1,$2,$3,$4,$4)',[id,tenantId,storeId,id])
    await admin.query("INSERT INTO mbox.store_commerce_policies(tenant_id,store_id,online_payment_enabled,reason,updated_by_employee_id) VALUES($1,$2,true,'隔离模拟支付',$3) ON CONFLICT(tenant_id,store_id) DO UPDATE SET online_payment_enabled=true",[tenantId,storeId,staff[0]])
    await admin.query(`INSERT INTO mbox.loyalty_policy_versions(tenant_id,store_id,policy_code,version,status,points_numerator,points_denominator_minor,growth_numerator,growth_denominator_minor,rounding_mode,points_validity_months,effective_from,drafted_by_employee_id,approved_by_employee_id,approved_at,published_by_employee_id,published_at,publication_mode,reason,points_rounding_scope,cash_redemption_enabled)
      VALUES($1,$2,'BASE',1,'published',1,1000,1,100,'floor',18,now()-interval '1 day',$3,$4,now(),$5,now(),'separated','隔离测试','order',true)`,[tenantId,storeId,...staff])
    await admin.query("INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,fulfillment_station,inventory_control_mode) VALUES($1,$2,$3,'TEST','测试饮品','drink',$4,'not_managed')",[product,tenantId,storeId,station])
    await admin.query("INSERT INTO mbox.product_prices(tenant_id,store_id,product_id,price_type,amount_minor,currency,valid_from) VALUES($1,$2,$3,'standard',39000,'CNY',now()-interval '1 day')",[tenantId,storeId,product])
    await admin.query("INSERT INTO mbox.customer_experience_features(tenant_id,store_id,feature_code,rollout_state,reason) VALUES($1,$2,'checkout_upgrade','enabled','隔离测试') ON CONFLICT(tenant_id,store_id,feature_code) DO UPDATE SET rollout_state='enabled'",[tenantId,storeId])
    const application = await createNormalizedApp({ config:{...config,startWorkers:false}, logger:false })
    return { product, application }
  }
  async function fundMember(scope: {tenantId:string;storeId:string}, customer:string) {
    const { tenantId, storeId } = scope
    const membership = randomUUID()
    await admin.query("INSERT INTO mbox.customer_memberships(id,tenant_id,store_id,customer_id,member_no,level,status) VALUES($1,$2,$3,$4,$5,'member','active')",[membership,tenantId,storeId,customer,'MBX'+membership.replaceAll('-','').slice(0,12).toUpperCase()])
    await admin.query('INSERT INTO mbox.loyalty_accounts(tenant_id,store_id,membership_id,customer_id,available_points) VALUES($1,$2,$3,$4,1600)',[tenantId,storeId,membership,customer])
    await admin.query("INSERT INTO mbox.loyalty_point_lots(tenant_id,store_id,membership_id,customer_id,source_type,source_id,original_points,remaining_points,available_at,expires_at) VALUES($1,$2,$3,$4,'legacy_balance','fixture',1600,1600,now()-interval '1 day',now()+interval '1 year')",[tenantId,storeId,membership,customer])
    return membership
  }
  const clients = [{ version: 'current', clientRoot: process.env.MBOX_RESCAN_TEST_PACKAGE || 'miniprogram' }]
  if (process.env.MBOX_COMPAT_MINIPROGRAM) {
    clients.push({ version: 'previous', clientRoot: process.env.MBOX_COMPAT_MINIPROGRAM })
  }
  describe.each(clients)('$version Mini Program against the candidate API', ({ clientRoot }) => {
    // Every case owns a separate tenant, client VM and app. Keep the timed
    // rescan probes and the other lock-sensitive tests sequential.
    it.concurrent.each([
      ...['original','A first','B first','simultaneous','refresh'].map(clickOrder=>({clickOrder,loseDenial:false})),
      ...['A first','B first','simultaneous'].map(clickOrder=>({clickOrder,loseDenial:true})),
    ])('settles only the designated member after staff reissue: $clickOrder, lost denial $loseDenial',async({clickOrder,loseDenial})=>{
      const legacy=process.env.MBOX_TEST_LEGACY_STAFF_POINTS==='1'
      const f=await fixture(1,2),table=f.tables[0]!,{tenantId,storeId}=f.scope
      await admin.query('UPDATE mbox.table_sessions SET guest_cart_protocol_version=2 WHERE id=$1',[table.sessionId])
      const {product,application}=await orderingApplication(f.scope, 'bar')
      try{
        const memberships=await Promise.all(f.customers.map(customer=>fundMember(f.scope,customer)))
        const guestHeaders=await Promise.all(f.customers.map(async customerId=>{
          const device='device-'+customerId
          const scan=await service.scanTable({scope:f.scope,businessDate:f.businessDate,tableQrToken:table.token,customerId,deviceFingerprint:device})
          if(scan.status!=='active')throw Error('expected active guest')
          return {'x-mbox-guest-session':scan.sessionToken,'x-mbox-guest-device':device}
        }))
        const employee=(await admin.query('SELECT id FROM mbox.employees WHERE store_id=$1 LIMIT 1',[storeId])).rows[0].id
        await grantFixtureStaffPermissions(admin,f.scope,[employee],['order.create','payment.collect.all_tables','table.view_all'])
        const credential=randomUUID(),lease=randomUUID(),token=randomUUID()
        await admin.query("INSERT INTO mbox.store_daily_credentials(id,tenant_id,store_id,business_date,credential_hash,valid_from,valid_until,configured_by_employee_id) VALUES($1,$2,$3,$4,'scrypt$fixture',now()-interval '1 hour',now()+interval '8 hours',$5)",[credential,tenantId,storeId,f.businessDate,employee])
        await admin.query("INSERT INTO mbox.store_device_access_leases(id,tenant_id,store_id,daily_credential_id,business_date,device_key_hash,lease_token_hash,issued_at,expires_at) VALUES($1,$2,$3,$4,$5,repeat('a',64),repeat('b',64),now()-interval '1 hour',now()+interval '8 hours')",[lease,tenantId,storeId,credential,f.businessDate])
        await admin.query("INSERT INTO mbox.staff_sessions(tenant_id,store_id,employee_id,device_access_lease_id,session_token_hash,issued_at,expires_at,online_lease_until) VALUES($1,$2,$3,$4,$5,now(),now()+interval '6 hours',now()+interval '30 minutes')",[tenantId,storeId,employee,lease,hashOpaqueToken(token)])

        const memberNumbers=await Promise.all(memberships.map(async id=>(await admin.query('SELECT member_no FROM mbox.customer_memberships WHERE id=$1',[id])).rows[0].member_no))
        const staff=(memberNo:string,points:number|null,reviewId?:string)=>application.app.inject({method:'POST',
          url:legacy?'/api/commerce/assisted-points':'/api/commerce/shared-cart-points',headers:{authorization:'Bearer '+token},
          payload:{tableSessionId:table.sessionId,memberNo,points,...(legacy?{items:[{productId:product,quantity:1}]}:{reviewId})}})
        const harnessPath='../../scripts/test-support/assisted-points-journey.mjs'
        const {checkAssistedPointsJourney}=await import(harnessPath)
        const result=await checkAssistedPointsJourney({clientRoot,legacy,product,clickOrder,loseDenial,
          send:(actor:number,url:string,method:'GET'|'POST',payload:Record<string,unknown>|undefined,key?:string)=>application.app.inject({
            method,url,headers:{...guestHeaders[actor],...(key?{'idempotency-key':key}:{})},...(payload?{payload}:{})}),
          expire:(id:string)=>admin.query("UPDATE mbox.assisted_points_proposals SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[id]),
          propose:async(actor=0)=>{
            const preview=await staff(memberNumbers[actor],null);expect(preview.statusCode,preview.body).toBe(200)
            const sent=await staff(memberNumbers[actor],390,preview.json().data.reviewId);expect(sent.statusCode,sent.body).toBe(200)
            return sent.json().data.id
          }})
        const orders=(await admin.query('SELECT public_id,payment_status,created_by_customer_id FROM mbox.orders WHERE table_session_id=$1',[table.sessionId])).rows
        const balances=await Promise.all(memberships.map(async id=>(await admin.query('SELECT available_points FROM mbox.loyalty_accounts WHERE membership_id=$1',[id])).rows[0].available_points))
        const debits=(await admin.query("SELECT membership_id,points_delta FROM mbox.loyalty_point_ledger WHERE store_id=$1 AND entry_type='redeem'",[storeId])).rows
        const payer=clickOrder==='original'?0:1
        expect(orders).toEqual([{public_id:result.orderId,payment_status:'paid',created_by_customer_id:f.customers[payer]}])
        expect(balances).toEqual(payer===0?[1210,1600]:[1600,1210])
        expect(debits).toEqual([{membership_id:memberships[payer],points_delta:-390}])
        const tickets=await admin.query(`SELECT task.station_code,task.quantity,task.status
          FROM mbox.orders o JOIN mbox.order_items item ON item.order_id=o.id
          JOIN mbox.kds_tasks task ON task.order_item_id=item.id
          WHERE o.table_session_id=$1 AND o.public_id=$2 AND item.product_id=$3`,
          [table.sessionId,result.orderId,product])
        expect(tickets.rows).toEqual([{station_code:'bar',quantity:1,status:'pending'}])
        console.log('staff_points_journey',JSON.stringify({legacy,clickOrder,loseDenial,...result,orders:orders.length,debits:debits.length,balances}))
      }finally{await application.app.close()}
    },45000)
    it.each([false,true])('recovers the original order and cart after the first rescan response is lost (legacy %s)',async legacy=>{
      const f=await fixture(1),table=f.tables[0]!
      await admin.query('UPDATE mbox.table_sessions SET guest_cart_protocol_version=2 WHERE id=$1',[table.sessionId])
      const {product,application}=await orderingApplication(f.scope)
      try{
        const harnessPath='../../scripts/test-support/rapid-rescan-recovery.mjs'
        const {checkRapidScan}=await import(harnessPath)
        await checkRapidScan(clientRoot,
          (url:string,method:'POST'|'GET',headers:Record<string,string>,payload?:Record<string,unknown>)=>
            application.app.inject({method,url,headers,...(payload?{payload}:{})}),table.token,product,legacy)
        expect((await admin.query('SELECT count(*)::int n FROM mbox.orders WHERE table_session_id=$1',[table.sessionId])).rows[0].n).toBe(1)
        if(!legacy)expect((await admin.query('SELECT count(*)::int n FROM mbox.guest_sessions WHERE table_session_id=$1',[table.sessionId])).rows[0].n).toBe(1)
      }finally{await application.app.close()}
    },25000)
  })
  it('saves a consenting guest phone for one paid order and allows restricted after-sales contact until withdrawal',async () => {
    const f = await fixture(1,2), table = f.tables[0]!, owner = f.customers[0]!
    const { tenantId,storeId } = f.scope
    const config = loadNormalizedRuntimeConfig({NODE_ENV:'test',DATABASE_URL:runtimeUrl,MBOX_TENANT_ID:tenantId,
      MBOX_STORE_ID:storeId,MBOX_NORMALIZED_SECRET:secret,MBOX_GUEST_PAYMENT_MODE:'simulation'})
    let exchanges = 0
    const app = await createNormalizedApp({config:{...config,startWorkers:false},logger:false,
      recoveryPhoneAuthorization:{verify:async ({customerId,provider,authorizationCode}) => {
        expect([customerId,provider,authorizationCode]).toEqual([owner,'wechat','test-one-use-code'])
        exchanges++
        return {e164Phone:'+8613800000000',providerReference:'fixture',verifiedAt:new Date().toISOString()}
      }}})
    try {
      const headers = await Promise.all(f.customers.map(async customerId => {
        const deviceFingerprint = 'device-'+customerId
        const scan = await service.scanTable({scope:f.scope,businessDate:f.businessDate,customerId,deviceFingerprint,tableQrToken:table.token})
        if (scan.status!=='active') throw new Error('expected active table')
        return {'x-mbox-guest-session':scan.sessionToken,'x-mbox-guest-device':deviceFingerprint}
      }))
      const id=randomUUID(), url='/api/guest/orders/'+id+'/call-contact'
      const call=(who:number,post=false)=>app.app.inject({method:post?'POST':'GET',url,headers:headers[who]!,
        ...(post?{payload:{phoneAuthorizationCode:'test-one-use-code'}}:{})})
      await admin.query(`INSERT INTO mbox.orders(id,tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,
        subtotal_amount_minor,total_amount_minor,created_by_customer_id,submitted_at)
        VALUES($1::uuid,$2,$3,$4,$1::text,'guest_qr','submitted','unpaid',500,500,$5,clock_timestamp())`,[id,tenantId,storeId,table.sessionId,owner])
      const product=randomUUID()
      await admin.query("INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,fulfillment_station,inventory_control_mode) VALUES($1,$2,$3,'CALL','饮品','drink','none','not_managed')",[product,tenantId,storeId])
      await admin.query(`INSERT INTO mbox.order_items(tenant_id,store_id,order_id,product_id,quantity,unit_price_minor,total_amount_minor,fulfillment_station,product_snapshot)
        VALUES($1,$2,$3,$4,1,500,500,'none','{"name":"饮品"}')`,[tenantId,storeId,id,product])
      expect((await call(0)).json().data).toEqual({available:false,authorized:false})
      await admin.query(`INSERT INTO mbox.payments(tenant_id,store_id,order_id,public_id,provider,provider_transaction_id,method,amount_minor,currency,status,succeeded_at)
        VALUES($1,$2,$3,$4,'simulation',$4,'native_qr',500,'CNY','succeeded',clock_timestamp())`,[tenantId,storeId,id,randomUUID()])
      const eligible=await call(0)
      expect(eligible.json().data,eligible.body).toEqual({available:true,authorized:false})
      expect((await call(1,true)).statusCode).toBe(409)
      expect((await call(0,true)).json().data).toEqual({authorized:true})
      expect((await call(0,true)).json().data).toEqual({authorized:true})
      expect(exchanges).toBe(1)
      expect((await call(0)).json().data).toEqual({available:true,authorized:true})
      expect((await call(1)).json().data).toEqual({available:false,authorized:false})
      const counts=await admin.query('SELECT (SELECT count(*) FROM mbox.guest_order_call_contacts WHERE order_id=$1) AS contacts,(SELECT count(*) FROM mbox.customer_memberships WHERE customer_id=$2) AS memberships',[id,owner])
      expect(counts.rows[0]).toEqual({contacts:'1',memberships:'0'})
      const employee=randomUUID(), role=randomUUID(), credential=randomUUID(), lease=randomUUID(), token=randomUUID()
      await admin.query("INSERT INTO mbox.employees(id,tenant_id,store_id,employee_code,display_name) VALUES($1,$2,$3,'contact-test','本桌服务员')",[employee,tenantId,storeId])
      await admin.query("INSERT INTO mbox.roles(id,tenant_id,store_id,code,name) VALUES($1,$2,$3,'CALL_TEST','服务员')",[role,tenantId,storeId])
      await admin.query("INSERT INTO mbox.employee_roles(tenant_id,store_id,employee_id,role_id,starts_at) VALUES($1,$2,$3,$4,now()-interval '1 hour')",[tenantId,storeId,employee,role])
      const permission=await admin.query("INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name,category) VALUES($1,$2,'service.execute','服务','operations') ON CONFLICT(tenant_id,store_id,code) DO UPDATE SET name=EXCLUDED.name RETURNING id",[tenantId,storeId])
      await admin.query("INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id) VALUES($1,$2,$3,$4)",[tenantId,storeId,role,permission.rows[0].id])
      await admin.query("INSERT INTO mbox.store_daily_credentials(id,tenant_id,store_id,business_date,credential_hash,valid_from,valid_until,configured_by_employee_id) VALUES($1,$2,$3,$4,'scrypt$fixture',now()-interval '1 hour',now()+interval '8 hours',$5)",[credential,tenantId,storeId,f.businessDate,employee])
      await admin.query("INSERT INTO mbox.store_device_access_leases(id,tenant_id,store_id,daily_credential_id,business_date,device_key_hash,lease_token_hash,issued_at,expires_at) VALUES($1,$2,$3,$4,$5,repeat('a',64),repeat('b',64),now()-interval '1 hour',now()+interval '8 hours')",[lease,tenantId,storeId,credential,f.businessDate])
      await admin.query("INSERT INTO mbox.staff_sessions(tenant_id,store_id,employee_id,device_access_lease_id,session_token_hash,issued_at,expires_at,online_lease_until) VALUES($1,$2,$3,$4,$5,now(),now()+interval '6 hours',now()+interval '30 minutes')",[tenantId,storeId,employee,lease,hashOpaqueToken(token)])
      const viewContact=()=>app.app.inject({method:'POST',url:`/api/commerce/table-sessions/${table.sessionId}/orders/${id}/call-contact`,headers:{authorization:'Bearer '+token},payload:{}})
      expect((await viewContact()).statusCode).toBe(403)
      await admin.query("INSERT INTO mbox.table_assignments(tenant_id,store_id,table_id,employee_id,role_id,reason) VALUES($1,$2,$3,$4,$5,'本桌服务')",[tenantId,storeId,table.tableId,employee,role])
      const revealed=await viewContact()
      expect(revealed.json().data,revealed.body).toEqual({contact:'+8613800000000'})
      expect(revealed.headers['cache-control']).toBe('no-store')
      expect((await admin.query("SELECT actor_employee_id FROM mbox.audit_events WHERE object_id=$1 AND action='order.call_contact.viewed'",[id])).rows).toEqual([{actor_employee_id:employee}])
      await admin.query("UPDATE mbox.orders SET status='completed',completed_at=clock_timestamp() WHERE id=$1",[id])
      const stored = await admin.query('SELECT * FROM mbox.guest_order_call_contacts WHERE order_id=$1',[id])
      expect(stored.rows).toHaveLength(1)
      expect(stored.rows[0].encrypted_contact.toString()).not.toContain('13800000000')
      expect((await call(0,true)).statusCode).toBe(409)
      expect((await viewContact()).statusCode).toBe(404)
      const historical = (action?:string) => app.app.inject({method:'POST',
        url:`/api/commerce/orders/${id}/after-sales-call-contact`,headers:{authorization:'Bearer '+token},payload:action?{action}:{}})
      expect((await historical()).statusCode).toBe(403)
      for (const perm of ['order.history.all','refund.request']) {
        const definition=await admin.query("INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name,category) VALUES($1,$2,$3,$3,'operations') ON CONFLICT(tenant_id,store_id,code) DO UPDATE SET name=EXCLUDED.name RETURNING id",[tenantId,storeId,perm])
        await admin.query('INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[tenantId,storeId,role,definition.rows[0].id])
      }
      expect((await historical()).json().data).toEqual({contact:'+8613800000000'})
      const selfHeaders=await Promise.all(f.customers.map(async customer=>{
        const session=randomUUID(), device='device-'+customer
        await admin.query(`INSERT INTO mbox.reservation_guest_sessions(tenant_id,store_id,customer_id,token_hash,device_hash,identity_provider,identity_subject_hash,scopes,issued_at,expires_at)
          VALUES($1,$2,$3,$4,$5,'anonymous',$4,ARRAY['guest.reservation.read'],now(),now()+interval '1 hour')`,[tenantId,storeId,customer,hashOpaqueToken(session),hashOpaqueToken(device)])
        return {'x-mbox-reservation-session':session,'x-mbox-guest-device':device}
      }))
      const history=()=>app.app.inject({method:'GET',url:'/api/public/mini/customer/orders',headers:selfHeaders[0]!})
      const revoke=(who:number)=>app.app.inject({method:'DELETE',url:`/api/public/mini/customer/orders/${id}/call-contact`,headers:selfHeaders[who]!})
      const receipt=await history()
      expect(receipt.json().data,receipt.body).toEqual([expect.objectContaining({publicId:id,canRevokeCallContact:true})])
      expect((await revoke(1)).statusCode).toBe(200)
      expect((await historical()).statusCode).toBe(200)
      expect((await revoke(0)).statusCode).toBe(200)
      expect((await historical()).statusCode).toBe(404)
      expect((await revoke(0)).statusCode).toBe(200)
      expect((await history()).json().data[0]).not.toHaveProperty('canRevokeCallContact')

    } finally {await app.app.close()}
  })
  it.each(['VIP7', 'VIP8'])('%s can place a second order after quote notes or an upgrade lock wait', async name => {
    const f = await fixture(1, 1)
    const { tenantId, storeId } = f.scope
    const { product, application } = await orderingApplication(f.scope)
    try {
      const table = f.tables[0]!
      const customer = f.customers[0]!
      const membership = await fundMember(f.scope,customer)
      const deviceFingerprint = 'simulation-device-' + name
      await admin.query('UPDATE mbox.tables SET code=$2, display_name=$2 WHERE id=$1',[table.tableId,name])
      await admin.query('UPDATE mbox.table_sessions SET guest_cart_protocol_version=2 WHERE id=$1',[table.sessionId])
      const scan = await service.scanTable({scope:f.scope,businessDate:f.businessDate,customerId:customer,deviceFingerprint,tableQrToken:table.token})
      if(scan.status !== 'active') throw new Error('Expected a new test guest')
      const call = async (path:string, payload?:Record<string,unknown>, key=randomUUID()) => application.app.inject({
        method:payload ? 'POST' : 'GET', url:'/api/guest/shared-cart'+path,
        headers:{'x-mbox-guest-device':deviceFingerprint,'x-mbox-guest-session':scan.sessionToken,'idempotency-key':key},
        ...(payload ? {payload} : {}),
      })
      const read = async (path:string,payload?:Record<string,unknown>,key?:ReturnType<typeof randomUUID>) => {
        const response = await call(path,payload,key)
        expect([200,201],name+' '+path+' '+response.body).toContain(response.statusCode)
        return response.json().data
      }
      const version = (cart:{generation:number;version:number}) => ({expectedGeneration:cart.generation,expectedVersion:cart.version})
      const empty = await read('')
      const firstCart = await read('/lines',{...version(empty),productId:product,delta:1})
      const firstQuote = await read('/points-quote',{...version(firstCart),points:390})
      await read('/points-settlement',{...version(firstCart),couponQuoteId:firstQuote.id})
      const next = await read('')
      expect(next.lines).toHaveLength(0)
      let cart = await read('/lines',{...version(next),productId:product,delta:2})
      if (name === 'VIP8') {
        const wrongDevice = await application.app.inject({
          method:'POST', url:'/api/guest/shared-cart/upgrade-opportunity', payload:version(cart),
          headers:{'x-mbox-guest-device':'another-test-device','x-mbox-guest-session':scan.sessionToken,'idempotency-key':randomUUID()},
        })
        expect(wrongDevice.statusCode,wrongDevice.body).toBe(401)
        const blocker = await admin.connect()
        try {
          await blocker.query('BEGIN')
          await blocker.query('SELECT id FROM mbox.table_sessions WHERE id=$1 FOR UPDATE',[table.sessionId])
          const started = performance.now()
          const fallback = setTimeout(() => { void blocker.query('ROLLBACK') },2500)
          try {
            expect(await read('/upgrade-opportunity',version(cart))).toBeNull()
            expect(performance.now()-started,'optional offer waited for guest authentication').toBeLessThan(1500)
          } finally { clearTimeout(fallback) }
        } finally { await blocker.query('ROLLBACK'); blocker.release() }
        cart = await read('/lines',{...version(cart),productId:product,delta:1})
      }
      if (name === 'VIP7') {
        const invalid = await call('/checkout',{...version(cart),lineNotes:[{portionId:randomUUID(),note:'少冰'}]})
        expect(invalid.statusCode,invalid.body).toBe(409)
        expect(invalid.json().error.code).toBe('CART_NOTE_STALE')
        const retained = await read('')
        expect(retained.version).toBe(cart.version)
        expect(retained.lines[0].quantity).toBe(2)
      }
      const points = name === 'VIP7' ? 410 : 1170
      const quote = await read('/points-quote',{...version(cart),points})
      expect(quote).toMatchObject({subtotalMinor:name === 'VIP7'?78000:117000,pointsUsed:points,payableMinor:name === 'VIP7'?37000:0})
      const payload = {...version(cart),couponQuoteId:quote.id,lineNotes:[{portionId:cart.lines[0].portionIds[0],note:'少冰'}]}
      const key = randomUUID(), path = name === 'VIP7' ? '/checkout' : '/points-settlement'
      const placed = await read(path,payload,key)
      const replay = await read(path,payload,key)
      expect(replay.order.publicId).toBe(placed.order.publicId)
      const orders = await admin.query('SELECT id FROM mbox.orders WHERE table_session_id=$1',[table.sessionId])
      expect(orders.rowCount).toBe(2)
      const facts = await admin.query(`SELECT i.note, (SELECT count(*)::int FROM mbox.payments p WHERE p.order_id=o.id) payments,
        (SELECT max(amount_minor)::int FROM mbox.payments p WHERE p.order_id=o.id) amount
        FROM mbox.order_items i JOIN mbox.orders o ON o.id=i.order_id WHERE o.public_id=$1 AND i.note=$2`,[placed.order.publicId,'少冰'])
      expect(facts.rows).toEqual([{note:'少冰',payments:name==='VIP7'?1:0,amount:name==='VIP7'?37000:null}])
      expect((await admin.query('SELECT available_points FROM mbox.loyalty_accounts WHERE membership_id=$1',[membership])).rows[0].available_points).toBe(1600-390-points)
    } finally { await application.app.close() }
  },20000)
  const clientTimeoutMs = JSON.parse(readFileSync(new URL('../../miniprogram/config/runtime-config.production.json',import.meta.url),'utf8')).mbox.requestTimeoutMs as number
  it.each([
    {holdMs:1200,points:390}, {holdMs:clientTimeoutMs + 1000,points:390}, {holdMs:1200,points:200},
  ])('reconciles four occupied tables with a $holdMs ms hold and $points points per checkout', async ({holdMs,points}) => {
    const settlementPath = points === 390 ? '/points-settlement' : '/checkout'
    const guestsPerTable = 4
    const f = await fixture(4, 4 * guestsPerTable)
    const { product, application } = await orderingApplication(f.scope)
    const cartVersion = (cart: {generation:number;version:number}) =>
      ({expectedGeneration:cart.generation,expectedVersion:cart.version})
    const sleep = (ms:number) => new Promise(resolve => setTimeout(resolve,ms))
    try {
      const tables = await Promise.all(f.tables.map(async (table, tableIndex) => {
        await admin.query('UPDATE mbox.table_sessions SET guest_cart_protocol_version=2 WHERE id=$1',[table.sessionId])
        const members = await Promise.all(Array.from({length:guestsPerTable}, async (_,index) => {
          const customerId = f.customers[tableIndex * guestsPerTable + index]!
          const deviceFingerprint = 'device-' + customerId
          const membership = await fundMember(f.scope,customerId)
          const scan = await service.scanTable({scope:f.scope,businessDate:f.businessDate,
            tableQrToken:table.token,customerId,deviceFingerprint})
          if (scan.status !== 'active') throw new Error('Expected a distinct guest session')
          const call = (path:string, payload?:Record<string,unknown>, key = randomUUID()) =>
            application.app.inject({method:payload?'POST':'GET',url:'/api/guest/shared-cart'+path,
              headers:{'x-mbox-guest-session':scan.sessionToken,'x-mbox-guest-device':deviceFingerprint,'idempotency-key':key},
              ...(payload ? {payload} : {})})
          const read = async (path:string, payload?:Record<string,unknown>, key?:ReturnType<typeof randomUUID>) => {
            const res = await call(path,payload,key)
            expect([200,201],path+' '+res.body).toContain(res.statusCode)
            return res.json().data
          }
          return { call, read, membership }
        }))
        return { table, members }
      }))
      const add = (version:{generation:number;version:number}) => ({...cartVersion(version),productId:product,delta:1})
      const prepared = await Promise.all(tables.map(async ({members,table}, tableIndex) => {
        const first=members[0]!, second=members[1]!, third=members[2]!, fourth=members[3]!
        const empty = await first.read('')
        const adds = await Promise.all(members.map(member => member.call('/lines',add(empty))))
        expect(adds.filter(r => r.statusCode === 200)).toHaveLength(1)
        for (const [index,result] of adds.entries()) {
          if (result.statusCode === 200) continue
          expect(result.statusCode,result.body).toBe(409)
          expect(result.json().error.code).toBe('SHARED_CART_VERSION_CONFLICT')
          const member = members[index]!
          await member.read('/lines',add(await member.read('')))
        }
        const reviewed = await first.read('')
        expect(reviewed.lines[0].quantity).toBe(4)
        // Two tables isolate simultaneous checkout. The other two also race a third guest adding a portion.
        const keys = [randomUUID(),randomUUID()] as const
        const payload = cartVersion(reviewed)
        const [payA,payB,extra,offer] = await Promise.all([
          first.call('/checkout',payload,keys[0]),second.call('/checkout',payload,keys[1]),
          tableIndex < 2 ? undefined : third.call('/lines',add(reviewed)),fourth.call('/upgrade-opportunity',payload),
        ])
        expect(offer.statusCode,offer.body).toBe(200)
        // Two fresh checkout keys may never both succeed. A positive add that arrives
        // after submission, however, belongs to the next empty cart.
        const payments = [payA,payB]
        const paid = payments.findIndex(r=>r.statusCode===201)
        expect(payments.filter(r=>r.statusCode===201).length).toBeLessThanOrEqual(1)
        for (const res of payments.filter(r=>r.statusCode!==201)) {
          expect(res.statusCode,res.body).toBe(409)
          expect(res.json().error.code).toBe('SHARED_CART_VERSION_CONFLICT')
        }
        if (extra && extra.statusCode!==200) {
          expect(extra.statusCode,extra.body).toBe(409)
          expect(extra.json().error.code).toBe('SHARED_CART_VERSION_CONFLICT')
        }
        if (paid >= 0) {
          const replay = await members[paid]!.read('/checkout',payload,keys[paid])
          expect(replay.order.publicId).toBe(payments[paid]!.json().data.order.publicId)
        } else {
          expect(extra?.statusCode).toBe(200)
          const updated = await first.read('')
          expect(updated).toMatchObject({generation:reviewed.generation, version:reviewed.version+1, lines:[{productId:product,quantity:5}]})
          expect(extra!.json().data).toMatchObject({cartPublicId:updated.cartPublicId,version:updated.version,lines:updated.lines})
          await first.read('/checkout',cartVersion(updated))
        }
        // Also force the late arrival once per scenario, independent of scheduler timing.
        const lateAdd = tableIndex===0 ? await third.read('/lines',add(reviewed))
          : paid>=0 && extra?.statusCode===200 ? extra.json().data : undefined
        const recorded = await admin.query(`SELECT o.total_amount_minor AS amount,p.amount_minor AS payment
          FROM mbox.orders o LEFT JOIN mbox.payments p ON p.order_id=o.id WHERE o.table_session_id=$1`,[table.sessionId])
        expect(recorded.rows.map(r=>[Number(r.amount),Number(r.payment)])).toEqual([[39000*(paid>=0?4:5),39000*(paid>=0?4:5)]])
        const next = await fourth.read('')
        expect(next.generation).toBe(reviewed.generation+1)
        if (tableIndex===0 || (paid>=0 && extra?.statusCode===200)) {
          expect(next).toMatchObject({version:1,lines:[{productId:product,quantity:1}]})
          expect(lateAdd).toMatchObject({cartPublicId:next.cartPublicId,generation:next.generation,version:1,lines:next.lines})
        } else {
          expect(next.lines).toHaveLength(0)
        }
        const cart = lateAdd ? next : await fourth.read('/lines',add(next))
        const quote = await fourth.read('/points-quote',{...cartVersion(cart),points})
        return { cart, settlement:{...cartVersion(cart),couponQuoteId:quote.id}, customer:fourth,
          mixedWinner:paid<0?'add':lateAdd?'checkout-then-add':'checkout' }
      }))
      // Hold only T0's cart row, and establish the PostgreSQL blocker chain before sending controls.
      const holder = await admin.connect()
      const finished: Record<string,number> = {}
      const durations: Record<string,number> = {}
      const errors: unknown[] = []
      const checkoutKeys = [randomUUID(),randomUUID()] as const
      const orderIds:string[] = []
      let inFlightReplayOrder: string | undefined
      const submit = async (index:0|1) => {
        const attempt = prepared[index]!
        const response = await attempt.customer.read(settlementPath,attempt.settlement,checkoutKeys[index])
        orderIds[index] = response.order.publicId
      }
      let chain: string[] = []
      let releaseAt = 0
      let clientTimedOut = false
      const pending: Promise<unknown>[] = []
      const started = performance.now()
      const track = (name:string, request:Promise<unknown>) => {
        const dispatched = performance.now()
        pending.push(request.then(() => {
          finished[name]=Math.round(performance.now()-started)
          durations[name]=Math.round(performance.now()-dispatched)
        }, error => {errors.push(error)}))
      }
      try {
        await holder.query('BEGIN')
        const holderPid = (await holder.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
        const locked = await holder.query("SELECT id FROM mbox.guest_shared_carts WHERE table_session_id=$1 AND status='open' FOR UPDATE",[tables[0]!.table.sessionId])
        expect(locked.rowCount).toBe(1)
        const ordinary = prepared[2]!, adding = prepared[3]!
        track('hotPoints',submit(0))
        let waitingPid:number|undefined
        for (let i=0;i<150 && !waitingPid;i++) {
          waitingPid=(await admin.query('SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',[holderPid])).rows[0]?.pid
          if(!waitingPid) await sleep(10)
        }
        expect(waitingPid,'the hot checkout must have reached the held row').toBeTruthy()
        // Identity rewrites must still be excluded while an admitted sale holds its cart.
        const movement = await admin.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS allowed',
          ['table-customer-movement:'+f.scope.tenantId+':'+f.scope.storeId])
        expect(movement.rows[0].allowed).toBe(false)
        // Simulate the client ending its wait while the already dispatched server transaction continues.
        const deadline = setTimeout(() => {clientTimedOut=true},clientTimeoutMs)
        track('otherPoints',submit(1).finally(()=>clearTimeout(deadline)))
        track('otherCash',ordinary.customer.read('/checkout',cartVersion(ordinary.cart)))
        track('otherAdd',adding.customer.read('/lines',add(adding.cart)))
        if (holdMs > clientTimeoutMs) {
          track('hotRetry',sleep(clientTimeoutMs).then(async () => {
            const hot = prepared[0]!
            const response = await hot.customer.call(settlementPath,hot.settlement,checkoutKeys[0])
            expect(response.statusCode,response.body).toBe(200)
            expect(response.json().meta.replayed).toBe(true)
            inFlightReplayOrder = response.json().data.order.publicId
          }))
        }
        await sleep(holdMs)
        chain=(await admin.query(`SELECT wait_event, query LIKE '%table-customer-movement:%' AS store_movement_lock
          FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))`,[waitingPid])).rows.map(r=>
          r.store_movement_lock ? 'store table-customer-movement' : String(r.wait_event))
      } finally {
        releaseAt=Math.round(performance.now()-started)
        await holder.query('ROLLBACK')
        holder.release()
        await Promise.all(pending)
      }
      console.info('multi_table_cart_simulation',JSON.stringify({holdMs,points,mixed:prepared.map(p=>p.mixedWinner),releaseAt,finished,durations,clientTimedOut,chain,errors:errors.map(String)}))
      expect(errors).toEqual([])
      expect(finished.otherPoints).toBeLessThan(releaseAt)
      expect(clientTimedOut).toBe(false)
      if (holdMs > clientTimeoutMs) expect(inFlightReplayOrder).toBe(orderIds[0])
      for (const index of [0,1] as const) {
        const attempt = prepared[index]!
        const replay = await attempt.customer.call(settlementPath,attempt.settlement,checkoutKeys[index])
        expect(replay.statusCode,replay.body).toBe(200)
        expect(replay.json().meta.replayed).toBe(true)
        expect(replay.json().data.order.publicId).toBe(orderIds[index])
        const stale = await attempt.customer.call(settlementPath,attempt.settlement)
        expect(stale.statusCode,stale.body).toBe(409)
        const debits = await admin.query(`SELECT source_id,points_delta FROM mbox.loyalty_point_ledger
          WHERE tenant_id=$1 AND store_id=$2 AND membership_id=$3 AND entry_type='redeem'`,
          [f.scope.tenantId,f.scope.storeId,attempt.customer.membership])
        expect(debits.rows).toEqual([{source_id:attempt.settlement.couponQuoteId,points_delta:-points}])
      }
      expect(finished.otherAdd).toBeLessThan(releaseAt)
      expect(finished.otherCash).toBeLessThan(releaseAt)
      for (const [index,{table,members}] of tables.entries()) {
        const count=await admin.query('SELECT count(*)::int AS orders FROM mbox.orders WHERE table_session_id=$1',[table.sessionId])
        expect(count.rows[0].orders).toBe(index<3?2:1)
        for (const [memberIndex,member] of members.entries()) {
          const balance=await admin.query('SELECT available_points FROM mbox.loyalty_accounts WHERE membership_id=$1',[member.membership])
          expect(balance.rows[0].available_points).toBe(index<2 && memberIndex===3?1600-points:1600)
        }
        const cart=await members[0]!.read('')
        expect(cart.lines.length).toBe(index===3?1:0)
        if(index===3)expect(cart.lines[0].quantity).toBe(2)
      }
    } finally { await application.app.close() }
  },30000)
  for (const scenario of [
    { name: 'twelve anonymous devices at the same table', tables: 1, guests: 12, known: false },
    { name: 'twelve anonymous devices at different tables', tables: 12, guests: 12, known: false },
    { name: 'twelve existing customers at different tables', tables: 12, guests: 12, known: true },
    { name: '120 anonymous devices at thirty tables', tables: 30, guests: 120, known: false },
  ]) it(scenario.name, async () => {
    const f=await fixture(scenario.tables,scenario.known?scenario.guests:0)
    const result=await Promise.allSettled(Array.from({length:scenario.guests},(_,i)=>service.scanTable({
      scope:f.scope,businessDate:f.businessDate,tableQrToken:f.tables[i%f.tables.length]!.token,
      deviceFingerprint:`scan-${f.scope.storeId}-${i}`, ...(scenario.known?{customerId:f.customers[i]}:{}),
    })))
    const failed=result.filter(r=>r.status==='rejected').map(r=>String(r.reason?.code??r.reason?.name))
    expect(failed).toEqual([])
    for(const row of result)if(row.status==='fulfilled')expect(['active','already_active']).toContain(row.value.status)
    const facts=await admin.query(`SELECT (SELECT count(*)::int FROM mbox.guest_sessions WHERE tenant_id=$1 AND store_id=$2 AND revoked_at IS NULL) AS sessions,
      (SELECT count(*)::int FROM mbox.table_session_customer_participations WHERE tenant_id=$1 AND store_id=$2 AND left_at IS NULL) AS positions`, [f.scope.tenantId,f.scope.storeId])
    expect(facts.rows[0]).toEqual({sessions:scenario.guests,positions:scenario.guests})
  },30_000)
  it('concurrent rescans of one canonical customer preserve one current location and revoke the old table token', async () => {
    const f=await fixture(2,1),customerId=f.customers[0]!
    const result=await Promise.all([0,1].map(i=>service.scanTable({ scope:f.scope,businessDate:f.businessDate,
      tableQrToken:f.tables[i]!.token,deviceFingerprint:`same-customer-device-${i}`,customerId })))
    expect(result.every(row=>row.status==='active')).toBe(true)
    const positions=(await admin.query('SELECT table_session_id FROM mbox.table_session_customer_participations WHERE tenant_id=$1 AND store_id=$2 AND customer_id=$3 AND left_at IS NULL', [f.scope.tenantId,f.scope.storeId,customerId])).rows
    expect(positions).toHaveLength(1)
    const sessions=(await admin.query('SELECT table_session_id FROM mbox.guest_sessions WHERE tenant_id=$1 AND store_id=$2 AND customer_id=$3 AND revoked_at IS NULL', [f.scope.tenantId,f.scope.storeId,customerId])).rows
    expect(sessions).toEqual(positions)
    expect((await admin.query('SELECT count(*)::int AS n FROM mbox.guest_table_rescan_events WHERE tenant_id=$1 AND store_id=$2', [f.scope.tenantId,f.scope.storeId])).rows[0]?.n).toBe(1)
  },30_000)
  it('rechecks a QR revoked after discovery before it signs a guest session', async () => {
    const f=await fixture(1),target=f.tables[0]!
    let revoked=false
    const hookedRunner={run: (scope: Parameters<typeof runner.run>[0], operation: (tx: import('./transaction-runner.js').ScopedTransaction) => Promise<unknown>, options: import('./transaction-runner.js').TransactionOptions) => runner.run(scope, async tx => {
      const hooked={...tx,query:async(text:string,values?:readonly unknown[])=>{
        const result=await tx.query(text,values)
        if(!revoked&&text.includes('FROM mbox.table_qr_credentials AS qr')) {
          revoked=true
          await admin.query("UPDATE mbox.table_qr_credentials SET status='revoked',retired_at=clock_timestamp() WHERE tenant_id=$1 AND store_id=$2 AND table_id=$3",[f.scope.tenantId,f.scope.storeId,target.tableId])
        }
        return result
      }} as import('./transaction-runner.js').ScopedTransaction
      return operation(hooked)
    },options)} as ScopedPostgresTransactionRunner
    const guarded=new GuestSessionService(hookedRunner,{resolveAnonymous:async({transaction,identityHash,publicId})=>({customerId:(await new CustomerRepository(transaction).createAnonymous({identityHash,publicId})).customer.id})},secret)
    const result=await guarded.scanTable({scope:f.scope,businessDate:f.businessDate,tableQrToken:target.token,deviceFingerprint:'revoked-discovery-device'})
    expect(revoked).toBe(true)
    expect(result.status).toBe('invalid_qr')
    expect((await admin.query('SELECT count(*)::int AS n FROM mbox.guest_sessions WHERE tenant_id=$1 AND store_id=$2',[f.scope.tenantId,f.scope.storeId])).rows[0]?.n).toBe(0)
  })

  it('waits for an actual canonical identity merge before issuing concurrent table sessions', async () => {
    const f=await fixture(2,2),source=f.customers[0]!,target=f.customers[1]!
    for(const customer of [source,target])await admin.query("INSERT INTO mbox.customer_tags(tenant_id,store_id,customer_id,tag,visibility) VALUES($1,$2,$3,'staff-note','staff'),($1,$2,$3,'shared-tag',$4)",[f.scope.tenantId,f.scope.storeId,customer,customer===source?'staff':'public'])
    await admin.query("INSERT INTO mbox.customer_preferences(tenant_id,store_id,customer_id,preference_key,preference_value) VALUES($1,$2,$3,'quiet','true'::jsonb)",[f.scope.tenantId,f.scope.storeId,source])
    await admin.query("INSERT INTO mbox.customer_identities(tenant_id,store_id,customer_id,identity_kind,identity_hash) VALUES($1,$2,$3,'anonymous',$4)",[f.scope.tenantId,f.scope.storeId,source,'a'.repeat(64)])
    let locked!:()=>void,release!:()=>void
    const lockHeld=new Promise<void>(r=>{locked=r}),continueMerge=new Promise<void>(r=>{release=r})
    const merge=runner.run(f.scope,async tx=>{
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`table-customer-movement:${f.scope.tenantId}:${f.scope.storeId}`])
      locked();await continueMerge
      return new CustomerRepository(tx).merge(source,target)
    })
    await lockHeld
    const scans=[source,target].map((customerId,i)=>service.scanTable({scope:f.scope,businessDate:f.businessDate,
      tableQrToken:f.tables[i]!.token,deviceFingerprint:`merging-customer-${i}`,customerId}))
    try {
      let waiting=0
      for(let n=0;n<100&&waiting===0;n++) {
        waiting=Number((await admin.query("SELECT count(*) AS n FROM pg_stat_activity WHERE application_name='mbox-scan-concurrency-regression' AND wait_event='advisory'")).rows[0]?.n)
        if(!waiting)await new Promise(r=>setTimeout(r,10))
      }
      expect(waiting).toBeGreaterThan(0)
    } finally { release() }
    expect((await merge).id).toBe(target)
    expect((await admin.query('SELECT tag,visibility,source FROM mbox.customer_tags WHERE tenant_id=$1 AND store_id=$2 AND customer_id=$3 ORDER BY tag',[f.scope.tenantId,f.scope.storeId,target])).rows).toEqual([{tag:'shared-tag',visibility:'public',source:'merge'},{tag:'staff-note',visibility:'staff',source:'merge'}])
    expect((await admin.query('SELECT customer_id FROM mbox.customer_identities WHERE tenant_id=$1 AND store_id=$2',[f.scope.tenantId,f.scope.storeId])).rows).toEqual([{customer_id:target}])
    expect((await admin.query('SELECT preference_value FROM mbox.customer_preferences WHERE tenant_id=$1 AND store_id=$2 AND customer_id=$3',[f.scope.tenantId,f.scope.storeId,target])).rows).toEqual([{preference_value:true}])
    const values=await Promise.all(scans)
    expect(values.every(row=>row.status==='active')).toBe(true)
    for (const value of values) if (value.status==='active') expect(value.session.customerId).toBe(target)
    const positions=await admin.query('SELECT count(*)::int AS n FROM mbox.table_session_customer_participations WHERE tenant_id=$1 AND store_id=$2 AND left_at IS NULL',[f.scope.tenantId,f.scope.storeId])
    expect(positions.rows[0]?.n).toBe(1)
    const current=await admin.query('SELECT count(*)::int AS n FROM mbox.guest_sessions WHERE tenant_id=$1 AND store_id=$2 AND revoked_at IS NULL',[f.scope.tenantId,f.scope.storeId])
    expect(current.rows[0]?.n).toBe(1)
    const currentId=(await admin.query('SELECT id FROM mbox.guest_sessions WHERE tenant_id=$1 AND store_id=$2 AND revoked_at IS NULL',[f.scope.tenantId,f.scope.storeId])).rows[0]?.id
    const currentIndex=values.findIndex(value=>value.status==='active'&&value.session.id===currentId)
    const latest=values[currentIndex]!
    if(latest.status!=='active')throw new Error('current guest session missing')
    const authenticated=await service.authenticate({scope:f.scope,sessionToken:latest.sessionToken,deviceFingerprint:`merging-customer-${currentIndex}`})
    expect(authenticated.customerId).toBe(target)
  },30_000)

  it('keeps QR and tag identity updates denied and hides foreign customers and tags', async () => {
    const f=await fixture(1,1),other=await fixture(1,1)
    await admin.query("INSERT INTO mbox.customer_tags(tenant_id,store_id,customer_id,tag) VALUES($1,$2,$3,'private-note')",[f.scope.tenantId,f.scope.storeId,f.customers[0]])
    expect((await runtime.query('SELECT id FROM mbox.customer_tags')).rows).toEqual([])
    await expect(runner.run(f.scope,tx=>tx.query("UPDATE mbox.table_qr_credentials SET status='revoked',retired_at=clock_timestamp() WHERE table_id=$1",[f.tables[0]!.tableId]))).rejects.toMatchObject({code:'42501'})
    await expect(runner.run(f.scope,tx=>tx.query('UPDATE mbox.customer_tags SET customer_id=$1',[f.customers[0]]))).rejects.toMatchObject({code:'42501'})
    await runner.run(other.scope,async tx=>{
      for(const table of ['customers','customer_tags','table_qr_credentials'])expect((await tx.query(`SELECT id FROM mbox.${table} WHERE tenant_id=$1 AND store_id=$2`,[f.scope.tenantId,f.scope.storeId])).rows).toEqual([])
      expect((await tx.query("UPDATE mbox.customer_tags SET source='forbidden' WHERE tenant_id=$1 AND store_id=$2",[f.scope.tenantId,f.scope.storeId])).rowCount).toBe(0)
    })
    await expect(runner.run(other.scope,tx=>new CustomerRepository(tx).merge(f.customers[0]!,other.customers[0]!))).rejects.toThrow()
    expect((await admin.query('SELECT source FROM mbox.customer_tags WHERE tenant_id=$1 AND store_id=$2',[f.scope.tenantId,f.scope.storeId])).rows).toEqual([{source:'profile'}])
  })

})
