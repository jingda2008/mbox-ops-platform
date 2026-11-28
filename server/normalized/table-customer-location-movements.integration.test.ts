import {GuestSessionRepository} from './guest-session-repository.js'
import {TableServiceRepository} from './table-service-repository.js'
import { assertRuntimeDatabasePool } from './runtime-database-identity.js'
import { createHash, randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runNormalizedMigrations } from '../migrate-normalized.js'
import { NormalizedCommandExecutor } from './command-executor.js'
import { tableManagementApiPlugin } from './table-management-api.js'
import { TableManagementCommandService } from './table-management-repository.js'
import { ScopedPostgresTransactionRunner,type PostgresPool } from './transaction-runner.js'

const databaseUrl = process.env.TEST_NORMALIZED_DATABASE_URL
const runtimeDatabaseUrl = process.env.TEST_NORMALIZED_RUNTIME_DATABASE_URL
const integration = databaseUrl && runtimeDatabaseUrl ? describe : describe.skip

integration('table customer location movements', () => {
  const tenantId=randomUUID()
  const storeId=randomUUID()
  const areaId=randomUUID()
  const employeeId=randomUUID()
  const unauthorizedEmployeeId=randomUUID()
  const roleId=randomUUID()
  const tables=Array.from({ length: 70 }, () => randomUUID())
  let pool: Pool
  let runtime: Pool

  beforeAll(async () => {
    await runNormalizedMigrations(databaseUrl!)
    pool=new Pool({ connectionString: databaseUrl, max: 8 })
    runtime = new Pool({ connectionString: runtimeDatabaseUrl, max: 16 })
    await assertRuntimeDatabasePool(runtime, runtimeDatabaseUrl!)
    await pool.query(`INSERT INTO mbox.tenants(id,code,name) VALUES($1,$2,'Location Tenant')`,
      [tenantId,`location-${tenantId.slice(0,8)}`])
    await pool.query(`INSERT INTO mbox.stores(id,tenant_id,code,name) VALUES($1,$2,$3,'Location Store')`,
      [storeId,tenantId,`location-${storeId.slice(0,8)}`])
    await pool.query(`INSERT INTO mbox.areas(id,tenant_id,store_id,code,name,area_type,sort_order)
      VALUES($1,$2,$3,'MAIN','主区','indoor',1)`,[areaId,tenantId,storeId])
    await pool.query(`INSERT INTO mbox.employees(id,tenant_id,store_id,employee_code,display_name)
      VALUES($1,$2,$3,'manager','李艳')`,[employeeId,tenantId,storeId])
    await pool.query(`INSERT INTO mbox.employees(id,tenant_id,store_id,employee_code,display_name)
      VALUES($1,$2,$3,'unassigned','未授权员工')`,[unauthorizedEmployeeId,tenantId,storeId])
    await pool.query(`INSERT INTO mbox.roles(id,tenant_id,store_id,code,name)
      VALUES($1,$2,$3,'STORE_MANAGER','店长')`,[roleId,tenantId,storeId])
    await pool.query(`INSERT INTO mbox.employee_roles(tenant_id,store_id,employee_id,role_id,starts_at)
      VALUES($1,$2,$3,$4,'2026-01-01T00:00:00Z')`,[tenantId,storeId,employeeId,roleId])
    await pool.query(`INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name)
      VALUES($1,$2,'table.transfer','转桌'),($1,$2,'table.participation.manage','跨桌顾客管理')
      ON CONFLICT(tenant_id,store_id,code) DO UPDATE SET name=EXCLUDED.name`,[tenantId,storeId])
    await pool.query(`INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id)
      SELECT $1,$2,$3,id FROM mbox.staff_permission_definitions
      WHERE tenant_id=$1 AND store_id=$2 AND code IN ('table.transfer','table.participation.manage')
      ON CONFLICT DO NOTHING`,[tenantId,storeId,roleId])
    await pool.query(`INSERT INTO mbox.tables(id,tenant_id,store_id,area_id,code,display_name,capacity)
      SELECT id,$4,$5,$6,code,code,capacity FROM unnest(
        $1::uuid[],$2::text[],$3::integer[]
      ) AS seeded(id,code,capacity)`,[
      tables,tables.map((_,index) => `T${String(index+1).padStart(2,'0')}`),
      tables.map((_,index) => index===14 ? 1 : 8),tenantId,storeId,areaId,
    ])
  })

  afterAll(async () => { await runtime?.end(); await pool?.end() })

  it.each([false,true])('merges every identity without inflating headcount and preserves settled commerce (native=%s)',async(native)=>{
    const offset=native?64:62
    await pool.query('UPDATE mbox.tables SET capacity=3 WHERE id=$1',[tables[offset+1]])
    const source=await createSession(tables[offset]!,2),target=await createSession(tables[offset+1]!,1,unauthorizedEmployeeId)
    const credential=await createCredential(tables[offset]!),customers:string[]=[],tokens:string[]=[]
    for(let i=0;i<3;i++){
      const customer=await createCustomer(`full-merge-${native}-${i}`);customers.push(customer)
      await ensurePosition(credential,source,customer)
      tokens.push(await createGuestSession(source,customer,tables[offset]!))
    }
    const targetCustomer=await createCustomer('target-organizer')
    await linkParticipant(target,targetCustomer,'primary')
    const targetToken=await createGuestSession(target,targetCustomer,tables[offset+1]!)
    const participants=(await pool.query<{public_id:string}>('SELECT public_id FROM mbox.table_session_customer_participations WHERE table_session_id=$1 AND left_at IS NULL',[source])).rows.map(row=>row.public_id)
    const order=randomUUID(),payment=randomUUID()
    await pool.query(`INSERT INTO mbox.orders(id,tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,subtotal_amount_minor,discount_amount_minor,total_amount_minor)
      VALUES($1,$2,$3,$4,$5,'guest_qr','submitted','unpaid',100,0,100)`,[order,tenantId,storeId,source,`merge-order-${randomUUID()}`])
    const runner=new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool),app=Fastify()
    await app.register(tableManagementApiPlugin,{transactions:runner,commands:new TableManagementCommandService(new NormalizedCommandExecutor(runner)),resolveContext:()=>({scope:{tenantId,storeId},employeeId,businessDate:'2026-08-16'})})
    const key=native?`native-participants-${randomUUID()}`:randomUUID()
    const body={employeeId,movementKind:'participant_merge',targetTableId:tables[offset+1],targetTableSessionId:target,movedGuestCount:2,participantPublicIds:participants,reason:'全员确认并桌',...(native?{nativeGuard:{sourceTableId:tables[offset],sourceLocationVersion:0,sourceGuestCount:2,targetGuestCount:1,targetCapacity:3}}:{movementGuard:{movementRevision:'0',sourceTableId:tables[offset],sourceLocationVersion:0,sourceGuestCount:2,targetGuestCount:1,targetCapacity:3}})}
    const request={method:'POST' as const,url:`/table-management/sessions/${source}/${native?'native-participant-movements':'participant-movements'}`,headers:{'idempotency-key':key},payload:body}
    const snapshot=async()=>(await pool.query('SELECT to_jsonb(s) fact FROM mbox.table_sessions s WHERE id=ANY($1::uuid[]) ORDER BY id',[[source,target]])).rows
    try {
      const preview=await app.inject({...request,url:`/table-management/sessions/${source}/participant-movements/preview`})
      expect(preview.statusCode,preview.body).toBe(200)
      expect(preview.json().data).toMatchObject({movedGuestCount:2,selectedParticipantCount:3,projectedGuestCount:3,requiresCapacityOverride:false})
      expect(preview.json().data.blockers.some((b:{code:string})=>b.code==='ORDER_UNSETTLED')).toBe(true)
      const before=await snapshot()
      const blocked=await app.inject(request);expect(blocked.statusCode,blocked.body).toBe(409)
      expect(await snapshot()).toEqual(before)
      expect((await pool.query('SELECT count(*)::int n FROM mbox.table_customer_movement_events WHERE source_table_session_id=$1',[source])).rows[0].n).toBe(0)
      // Local fixture settles the original order; the movement itself must not touch commerce.
      await pool.query("UPDATE mbox.orders SET payment_status='paid' WHERE id=$1",[order])
      await pool.query(`INSERT INTO mbox.payments(id,tenant_id,store_id,order_id,public_id,provider,provider_transaction_id,method,amount_minor,status,succeeded_at)
        VALUES($1,$2,$3,$4,$5,'cash',$6,'cash',100,'succeeded',clock_timestamp())`,[payment,tenantId,storeId,order,randomUUID(),randomUUID()])
      const commerce=async()=>(await pool.query('SELECT to_jsonb(o) order_fact,to_jsonb(p) payment_fact FROM mbox.orders o JOIN mbox.payments p ON p.order_id=o.id WHERE o.id=$1',[order])).rows
      const commerceBefore=await commerce()
      const missing=await app.inject({...request,payload:{...body,participantPublicIds:participants.slice(0,2)}})
      expect(missing.statusCode,missing.body).toBe(409)
      expect(await snapshot()).toEqual(before)
      const first=await app.inject(request);expect(first.statusCode,first.body).toBe(200)
      expect(first.json().data).toMatchObject({targetTableSessionId:target,movedParticipantCount:3,revokedGuestSessionCount:3,targetGuestCountBefore:1,targetGuestCountAfter:3})
      const replay=await app.inject(request);expect(replay.json()).toEqual({...first.json(),meta:{replayed:true}})
      await pool.query('DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key=$3',[tenantId,storeId,key])
      const recovered=await app.inject(request);expect(recovered.json()).toEqual({...first.json(),meta:{replayed:true}})
      expect(await commerce()).toEqual(commerceBefore)
      expect((await pool.query('SELECT status,guest_count,primary_service_employee_id FROM mbox.table_sessions WHERE id=$1',[source])).rows[0]).toEqual({status:'closed',guest_count:2,primary_service_employee_id:employeeId})
      expect((await pool.query('SELECT status,guest_count,primary_service_employee_id FROM mbox.table_sessions WHERE id=$1',[target])).rows[0]).toEqual({status:'open',guest_count:3,primary_service_employee_id:unauthorizedEmployeeId})
      const event=first.json().data.eventId
      expect((await pool.query('SELECT moved_guest_count,moved_participant_count,source_guest_count_before FROM mbox.table_customer_movement_events WHERE id=$1',[event])).rows[0]).toEqual({moved_guest_count:2,moved_participant_count:3,source_guest_count_before:2})
      expect((await pool.query('SELECT count(*)::int n FROM mbox.table_session_customer_participations WHERE table_session_id=$1 AND left_at IS NULL',[target])).rows[0].n).toBe(4)
      expect((await pool.query('SELECT count(*)::int n FROM mbox.guest_sessions WHERE id=ANY($1::uuid[]) AND revoked_at IS NOT NULL',[tokens])).rows[0].n).toBe(3)
      expect((await pool.query('SELECT revoked_at FROM mbox.guest_sessions WHERE id=$1',[targetToken])).rows[0].revoked_at).toBeNull()
      expect((await pool.query('SELECT count(*)::int n FROM mbox.audit_events WHERE object_id=$1',[event])).rows[0].n).toBe(1)
      expect((await pool.query('SELECT count(*)::int n FROM mbox.outbox_messages WHERE aggregate_id=$1',[event])).rows[0].n).toBe(1)
    }finally{await app.close()}
  })

  it.each(['headcount','new-scan'] as const)('revalidates a full merge after preview when %s changes',async(change)=>{
    const offset=change==='headcount'?66:68
    const source=await createSession(tables[offset]!,2),target=await createSession(tables[offset+1]!,1),credential=await createCredential(tables[offset]!)
    for(let i=0;i<3;i++)await ensurePosition(credential,source,await createCustomer(`merge-race-${change}-${i}`))
    const participants=(await pool.query<{public_id:string}>('SELECT public_id FROM mbox.table_session_customer_participations WHERE table_session_id=$1 AND left_at IS NULL',[source])).rows.map(row=>row.public_id)
    const runner=new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool),app=Fastify()
    await app.register(tableManagementApiPlugin,{transactions:runner,commands:new TableManagementCommandService(new NormalizedCommandExecutor(runner)),resolveContext:()=>({scope:{tenantId,storeId},employeeId,businessDate:'2026-08-16'})})
    const payload={movementKind:'participant_merge',targetTableId:tables[offset+1],targetTableSessionId:target,movedGuestCount:2,participantPublicIds:participants}
    try{
      const preview=await app.inject({method:'POST',url:`/table-management/sessions/${source}/participant-movements/preview`,payload})
      expect(preview.statusCode,preview.body).toBe(200)
      if(change==='headcount')await pool.query('UPDATE mbox.table_sessions SET guest_count=3 WHERE id=$1',[source])
      else await ensurePosition(credential,source,await createCustomer('merge-late-scan'))
      const response=await app.inject({method:'POST',url:`/table-management/sessions/${source}/participant-movements`,headers:{'idempotency-key':randomUUID()},payload:{...payload,movementGuard:preview.json().data.movementGuard}})
      expect(response.statusCode,response.body).toBe(409)
      expect((await pool.query('SELECT status FROM mbox.table_sessions WHERE id=$1',[source])).rows[0].status).toBe('open')
      expect((await pool.query('SELECT guest_count FROM mbox.table_sessions WHERE id=$1',[target])).rows[0].guest_count).toBe(1)
      expect((await pool.query('SELECT count(*)::int n FROM mbox.table_customer_movement_events WHERE source_table_session_id=$1',[source])).rows[0].n).toBe(0)
    }finally{await app.close()}
  })

  it.each(['transfer','participants'] as const)('rechecks revoked permissions before %s cached and durable receipts',async(kind)=>{
    const offset=kind==='transfer'?54:56
    const source=await createSession(tables[offset]!,2)
    const runner=new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool),app=Fastify()
    await app.register(tableManagementApiPlugin,{transactions:runner,commands:new TableManagementCommandService(new NormalizedCommandExecutor(runner)),resolveContext:()=>({scope:{tenantId,storeId},employeeId,businessDate:'2026-08-16'})})
    const key=randomUUID()
    const permissionCode=kind==='transfer'?'table.transfer':'table.participation.manage'
    const operationScope=kind==='transfer'?'table.transfer':'table.participation.move'
    const payload=kind==='transfer'?{targetTableId:tables[offset+1],expectedSourceTableId:tables[offset],expectedLocationVersion:0}:{movementKind:'participant_merge',targetTableId:tables[offset+1],targetTableSessionId:await createSession(tables[offset+1]!,1),movedGuestCount:2,participantPublicIds:[],reason:'顾客确认并桌',movementGuard:{movementRevision:'0',sourceTableId:tables[offset],sourceLocationVersion:0,sourceGuestCount:2,targetGuestCount:1,targetCapacity:8}}
    const send=()=>app.inject({method:'POST',url:`/table-management/sessions/${source}/${kind==='transfer'?'transfer':'participant-movements'}`,headers:{'idempotency-key':key},payload})
    const deny=randomUUID()
    try {
      const first=await send();expect(first.statusCode,first.body).toBe(200)
      await denyPermission(deny,permissionCode)
      const cached=await send();expect(cached.statusCode,cached.body).toBe(403)
      await pool.query('DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND operation_scope=$3 AND idempotency_key=$4',[tenantId,storeId,operationScope,key])
      const durableDenied=await send();expect(durableDenied.statusCode,durableDenied.body).toBe(403)
      await pool.query('DELETE FROM mbox.employee_permission_overrides WHERE id=$1',[deny])
      const restored=await send();expect(restored.statusCode,restored.body).toBe(200)
      expect(restored.json()).toEqual({...first.json(),meta:{replayed:true}})
      const eventId=first.json().data.eventId
      expect((await pool.query('SELECT count(*)::int n FROM mbox.audit_events WHERE object_id=$1',[eventId])).rows[0].n).toBe(1)
      expect((await pool.query('SELECT count(*)::int n FROM mbox.outbox_messages WHERE aggregate_id=$1',[eventId])).rows[0].n).toBe(1)
    } finally {
      await pool.query('DELETE FROM mbox.employee_permission_overrides WHERE id=$1',[deny])
      await app.close()
    }
  })

  it('returns 403 and rolls back when whole-transfer permission is revoked after the initial check',async()=>{
    const source=await createSession(tables[58]!,2),deny=randomUUID(),key=randomUUID()
    const before=(await pool.query('SELECT to_jsonb(s) fact FROM mbox.table_sessions s WHERE id=$1',[source])).rows
    const runner=new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool),app=Fastify()
    const commands=new TableManagementCommandService(new NormalizedCommandExecutor(runner),{capture:async()=>{
      await denyPermission(deny,'table.transfer')
      return {}
    }})
    await app.register(tableManagementApiPlugin,{transactions:runner,commands,resolveContext:()=>({scope:{tenantId,storeId},employeeId,businessDate:'2026-08-16'})})
    try {
      const response=await app.inject({method:'POST',url:`/table-management/sessions/${source}/transfer`,headers:{'idempotency-key':key},payload:{targetTableId:tables[59],expectedSourceTableId:tables[58],expectedLocationVersion:0}})
      expect(response.statusCode,response.body).toBe(403)
      expect((await pool.query('SELECT to_jsonb(s) fact FROM mbox.table_sessions s WHERE id=$1',[source])).rows).toEqual(before)
      expect((await pool.query('SELECT count(*)::int n FROM mbox.table_customer_movement_events WHERE source_table_session_id=$1',[source])).rows[0].n).toBe(0)
      expect((await pool.query('SELECT count(*)::int n FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key=$3',[tenantId,storeId,key])).rows[0].n).toBe(0)
    } finally {
      await pool.query('DELETE FROM mbox.employee_permission_overrides WHERE id=$1',[deny])
      await app.close()
    }
  })

  it('allows guests to leave a paused source table for an available destination',async()=>{
    const source=await createSession(tables[60]!,2)
    await pool.query("UPDATE mbox.tables SET status='paused' WHERE id=$1",[tables[60]])
    const runner=new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool),app=Fastify()
    await app.register(tableManagementApiPlugin,{transactions:runner,commands:new TableManagementCommandService(new NormalizedCommandExecutor(runner)),resolveContext:()=>({scope:{tenantId,storeId},employeeId,businessDate:'2026-08-16'})})
    try {
      const response=await app.inject({method:'POST',url:`/table-management/sessions/${source}/transfer`,headers:{'idempotency-key':randomUUID()},payload:{targetTableId:tables[61],expectedSourceTableId:tables[60],expectedLocationVersion:0}})
      expect(response.statusCode,response.body).toBe(200)
      expect((await pool.query('SELECT table_id,location_version FROM mbox.table_sessions WHERE id=$1',[source])).rows[0]).toEqual({table_id:tables[61],location_version:'1'})
      expect((await pool.query('SELECT count(*)::int n FROM mbox.table_customer_movement_events WHERE source_table_session_id=$1',[source])).rows[0].n).toBe(1)
    } finally {await app.close()}
  })

  async function denyPermission(id:string,code:string) {
    await pool.query(`INSERT INTO mbox.employee_permission_overrides(id,tenant_id,store_id,employee_id,permission_id,effect,reason,configured_by_employee_id)
      SELECT $1,$2,$3,$4,id,'deny','本地撤权回归',$4 FROM mbox.staff_permission_definitions WHERE tenant_id=$2 AND store_id=$3 AND code=$5`,[id,tenantId,storeId,employeeId,code])
  }

  it('transfers every scanned identity when their count exceeds the declared party size', async () => {
    const source=await createSession(tables[49]!,2)
    const credential=await createCredential(tables[49]!)
    const guestSessions:string[]=[]
    const customers:string[]=[]
    for(let index=0;index<3;index++) {
      const customer=await createCustomer(`whole-extra-identity-${index}`)
      customers.push(customer)
      await ensurePosition(credential,source,customer)
      guestSessions.push(await createGuestSession(source,customer,tables[49]!))
    }
    const orderId=randomUUID(),paymentId=randomUUID()
    await pool.query(`INSERT INTO mbox.orders(
      id,tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,
      subtotal_amount_minor,discount_amount_minor,total_amount_minor
    ) VALUES($1,$2,$3,$4,$5,'guest_qr','submitted','paid',100,0,100)`,
    [orderId,tenantId,storeId,source,`order-${randomUUID()}`])
    await pool.query(`INSERT INTO mbox.payments(
      id,tenant_id,store_id,order_id,public_id,provider,provider_transaction_id,
      method,amount_minor,status,succeeded_at
    ) VALUES($1,$2,$3,$4,$5,'cash',$6,'cash',100,'succeeded',clock_timestamp())`,
    [paymentId,tenantId,storeId,orderId,`payment-${randomUUID()}`,`cash-${randomUUID()}`])
    const commerceBefore=await pool.query(`SELECT to_jsonb(o) AS order_fact,to_jsonb(p) AS payment_fact
      FROM mbox.orders o JOIN mbox.payments p ON p.order_id=o.id WHERE o.id=$1`,[orderId])
    const runner=new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool)
    const app=Fastify()
    await app.register(tableManagementApiPlugin,{
      transactions:runner,commands:new TableManagementCommandService(new NormalizedCommandExecutor(runner)),
      resolveContext:()=>({scope:{tenantId,storeId},employeeId,businessDate:'2026-08-16'}),
    })
    try {
      const key=randomUUID()
      const request={method:'POST' as const,url:`/table-management/sessions/${source}/transfer`,
        headers:{'idempotency-key':key},payload:{targetTableId:tables[50],
          expectedSourceTableId:tables[49],expectedLocationVersion:0}}
      const stale=await app.inject({...request,payload:{...request.payload,expectedLocationVersion:1}})
      expect(stale.statusCode).toBe(409)
      expect((await pool.query('SELECT table_id,location_version FROM mbox.table_sessions WHERE id=$1',[source])).rows[0])
        .toEqual({table_id:tables[49],location_version:'0'})
      const response=await app.inject(request)
      expect(response.statusCode,response.body).toBe(200)
      const replay=await app.inject(request)
      expect(replay.json()).toEqual({...response.json(),meta:{replayed:true}})
      await pool.query(`DELETE FROM mbox.idempotency_records
        WHERE tenant_id=$1 AND store_id=$2 AND operation_scope='table.transfer' AND idempotency_key=$3`,
      [tenantId,storeId,key])
      const recovered=await app.inject(request)
      expect(recovered.statusCode,recovered.body).toBe(200)
      expect(recovered.json()).toEqual({...response.json(),meta:{replayed:true}})
      const eventId=response.json().data.eventId
      const event=(await pool.query(`SELECT moved_guest_count,moved_participant_count,revoked_guest_session_count
        FROM mbox.table_customer_movement_events WHERE id=$1`,[eventId])).rows[0]
      expect(event).toEqual({moved_guest_count:2,moved_participant_count:3,revoked_guest_session_count:3})
      const counts=(await pool.query(`SELECT
        (SELECT count(*)::int FROM mbox.table_customer_movement_members WHERE movement_event_id=$1) members,
        (SELECT count(*)::int FROM mbox.table_session_transfer_events WHERE table_session_id=$2) transfers,
        (SELECT count(*)::int FROM mbox.audit_events WHERE object_id=$1::text AND action='table.session.transferred') audits,
        (SELECT count(*)::int FROM mbox.outbox_messages WHERE aggregate_id=$1::uuid AND message_type='table.session.transferred.v1') outbox`,
      [eventId,source])).rows[0]
      expect(counts).toEqual({members:3,transfers:1,audits:1,outbox:1})
    } finally { await app.close() }
    expect((await pool.query(`SELECT table_id,guest_count,location_version,primary_service_employee_id
      FROM mbox.table_sessions WHERE id=$1`,[source])).rows[0])
      .toEqual({table_id:tables[50],guest_count:2,location_version:'1',primary_service_employee_id:employeeId})
    const positions=(await pool.query(`SELECT customer_id,table_id,left_reason_code,left_at
      FROM mbox.table_session_customer_participations WHERE table_session_id=$1`,[source])).rows
    expect(positions).toHaveLength(6)
    expect(positions.filter(row=>row.left_at===null).map(row=>row.customer_id).sort()).toEqual(customers.sort())
    expect(positions.filter(row=>row.left_at===null).every(row=>row.table_id===tables[50])).toBe(true)
    expect(positions.filter(row=>row.left_at!==null).every(row=>row.left_reason_code==='whole_table_transfer')).toBe(true)
    const oldToken=guestSessions[0]!
    const authenticate=(device:string,now=new Date())=>runner.run({tenantId,storeId},tx=>new GuestSessionRepository(tx).authenticate({
      tokenHash:digest(`token-${oldToken}`),deviceHash:digest(device),invalidPrincipalHash:digest('transfer-denied'),now:now.toISOString(),
    }))
    expect(await authenticate(`device-${oldToken}`)).toEqual({status:'transferred',destination:'T51'})
    expect((await authenticate('someone-else')).status).toBe('invalid')
    expect((await authenticate(`device-${oldToken}`,new Date(Date.now()+7200000))).status).not.toBe('transferred')
    const tokens=(await pool.query('SELECT revoked_at,revoke_reason FROM mbox.guest_sessions WHERE id=ANY($1::uuid[])',[guestSessions])).rows
    expect(tokens.every(row=>row.revoked_at!==null&&row.revoke_reason==='table_location_changed')).toBe(true)
    expect((await pool.query(`SELECT to_jsonb(o) AS order_fact,to_jsonb(p) AS payment_fact
      FROM mbox.orders o JOIN mbox.payments p ON p.order_id=o.id WHERE o.id=$1`,[orderId])).rows).toEqual(commerceBefore.rows)
  })

  it('still rejects partial split and merge when selected identities exceed the explicitly moved headcount', async () => {
    const source=await createSession(tables[51]!,3)
    const target=await createSession(tables[53]!,1)
    const participantIds:string[]=[]
    for(let index=0;index<2;index++)participantIds.push(await linkParticipant(source,await createCustomer(`partial-count-${index}`),'guest'))
    for(const kind of ['participant_split','participant_merge']) {
      await expect(runtimeMovement({kind,sourceSessionId:source,
        targetSessionId:kind==='participant_merge'?target:null,
        targetTableId:kind==='participant_merge'?tables[53]!:tables[52]!,movedGuestCount:1,
        participantIds,roles:['companion','companion'],confirmations:['confirmed','confirmed'],
        key:`partial-count-${randomUUID()}`,splitPublicId:randomUUID()})).rejects.toMatchObject({code:'40001'})
    }
    expect((await pool.query('SELECT guest_count FROM mbox.table_sessions WHERE id=$1',[source])).rows[0].guest_count).toBe(3)
    expect((await pool.query('SELECT count(*)::int n FROM mbox.table_customer_movement_events WHERE source_table_session_id=$1',[source])).rows[0].n).toBe(0)
  })

  it('moves an unscanned whole table and rejects direct runtime evidence or location writes', async () => {
    const source=await createSession(tables[0]!,2)
    const result=await runtimeMovement({
      kind:'whole_table_transfer',sourceSessionId:source,targetSessionId:null,targetTableId:tables[1]!,
      movedGuestCount:2,participantIds:[],roles:[],confirmations:[],key:`whole-${randomUUID()}`,
    })
    expect(result.moved_participant_count).toBe(0)
    const priorTableHistory=await new ScopedPostgresTransactionRunner(runtime).run({tenantId,storeId},tx=>new TableServiceRepository(tx).sessions(tables[0]!,0))
    expect(priorTableHistory.sessions.some(row=>row.id===source&&row.primaryId===employeeId)).toBe(true)
    const current=await pool.query(`SELECT table_id,location_version,current_location_movement_event_id,primary_service_employee_id
      FROM mbox.table_sessions WHERE id=$1`,[source])
    expect(current.rows[0]).toMatchObject({
      table_id:tables[1],location_version:'1',current_location_movement_event_id:result.movement_event_id,primary_service_employee_id:employeeId,
    })
    const client=await runtimeClient()
    try {
      await expect(client.query(`UPDATE mbox.table_sessions SET table_id=$1 WHERE id=$2`,[tables[0],source]))
        .rejects.toMatchObject({ code:'42501' })
    } finally { await rollback(client) }
    const evidenceClient=await runtimeClient()
    try {
      await expect(evidenceClient.query(`INSERT INTO mbox.table_customer_movement_events(
        tenant_id,store_id,public_id,movement_kind,source_table_session_id,source_table_id,
        target_table_session_id,target_table_id,moved_guest_count,moved_participant_count,
        moved_by_employee_id,reason,idempotency_key,request_fingerprint,location_version
      ) VALUES($1,$2,'forged-movement','whole_table_transfer',$3,$4,$3,$5,2,0,$6,'伪造换桌',
        'forged-key-123',repeat('a',64),2)`,[tenantId,storeId,source,tables[1],tables[0],employeeId]))
        .rejects.toMatchObject({ code:'42501' })
    } finally { await rollback(evidenceClient) }
  })

  it('splits explicit participants into a newly opened real-count session and revokes their old token', async () => {
    const source=await createSession(tables[2]!,3)
    const customer=await createCustomer('split')
    const credential=await createCredential(tables[2]!)
    const participation=await ensurePosition(credential,source,customer)
    const guestSession=await createGuestSession(source,customer,tables[2]!)
    const result=await runtimeMovement({
      kind:'participant_split',sourceSessionId:source,targetSessionId:null,targetTableId:tables[3]!,
      movedGuestCount:1,participantIds:[participation],roles:['companion'],confirmations:['confirmed'],
      key:`split-${randomUUID()}`,splitPublicId:`split-${randomUUID()}`,
    })
    const state=await pool.query(`SELECT id,table_id,guest_count,status,primary_service_employee_id FROM mbox.table_sessions
      WHERE id=ANY($1::uuid[]) ORDER BY id`,[[source,result.target_table_session_id]])
    expect(state.rows.find((row) => row.id===source)).toMatchObject({ guest_count:2,status:'open' })
    expect(state.rows.find((row) => row.id===result.target_table_session_id))
      .toMatchObject({ table_id:tables[3],guest_count:1,status:'open',primary_service_employee_id:employeeId })
    const token=await pool.query(`SELECT revoked_at,revoke_reason FROM mbox.guest_sessions WHERE id=$1`,[guestSession])
    expect(token.rows[0]?.revoked_at).not.toBeNull()
    expect(token.rows[0]?.revoke_reason).toBe('table_location_changed')
    const runner=new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool)
    const outcome=await runner.run({tenantId,storeId},tx=>new GuestSessionRepository(tx).authenticate({
      tokenHash:digest(`token-${guestSession}`),deviceHash:digest(`device-${guestSession}`),
      invalidPrincipalHash:digest('split-visit'),now:new Date().toISOString(),
    }))
    expect(outcome).toEqual({status:'ended'})
    const segments=await pool.query(`SELECT table_id,left_reason_code,left_at FROM mbox.table_session_customer_participations
      WHERE customer_id=$1 ORDER BY location_started_at`,[customer])
    expect(segments.rows).toHaveLength(2)
    expect(segments.rows[0]).toMatchObject({ table_id:tables[2],left_reason_code:'participant_split' })
    expect(segments.rows[1]).toMatchObject({ table_id:tables[3],left_at:null })
  })

  it('fully merges an unscanned source group, preserves historical guest count, and releases its table', async () => {
    const source=await createSession(tables[4]!,2)
    const target=await createSession(tables[5]!,3)
    await runtimeMovement({
      kind:'participant_merge',sourceSessionId:source,targetSessionId:target,targetTableId:tables[5]!,
      movedGuestCount:2,participantIds:[],roles:[],confirmations:[],key:`merge-${randomUUID()}`,
    })
    const sessions=await pool.query(`SELECT id,guest_count,status FROM mbox.table_sessions
      WHERE id=ANY($1::uuid[])`,[[source,target]])
    expect(sessions.rows.find((row) => row.id===source)).toMatchObject({ guest_count:2,status:'closed' })
    expect(sessions.rows.find((row) => row.id===target)).toMatchObject({ guest_count:5,status:'open' })
    const replacement=await createSession(tables[4]!,1)
    expect(replacement).toMatch(/[0-9a-f-]{36}/)
  })

  it('keeps the target organizer when identified participants fully or partially merge', async () => {
    const source=await createSession(tables[20]!,2)
    const target=await createSession(tables[21]!,1)
    const sourceOrganizer=await createCustomer('merge-source-organizer')
    const sourceCompanion=await createCustomer('merge-source-companion')
    const targetOrganizer=await createCustomer('merge-target-organizer')
    const sourceOrganizerPosition=await linkParticipant(source,sourceOrganizer,'primary')
    const sourceCompanionPosition=await linkParticipant(source,sourceCompanion,'guest')
    await linkParticipant(target,targetOrganizer,'primary')
    await expect(runtimeMovement({
      kind:'participant_merge',sourceSessionId:source,targetSessionId:target,
      targetTableId:tables[21]!,movedGuestCount:2,participantIds:[sourceOrganizerPosition],
      roles:['organizer'],confirmations:['confirmed'],key:`identified-incomplete-${randomUUID()}`,
    })).rejects.toMatchObject({ code:'22023' })
    const before=await pool.query(`SELECT id,status,guest_count FROM mbox.table_sessions
      WHERE id=ANY($1::uuid[])`,[[source,target]])
    expect(before.rows.find((row) => row.id===source)).toMatchObject({ status:'open',guest_count:2 })
    expect(before.rows.find((row) => row.id===target)).toMatchObject({ status:'open',guest_count:1 })

    const merged=await runtimeMovement({
      kind:'participant_merge',sourceSessionId:source,targetSessionId:target,
      targetTableId:tables[21]!,movedGuestCount:2,
      participantIds:[sourceOrganizerPosition,sourceCompanionPosition],
      roles:['organizer','companion'],confirmations:['confirmed','confirmed'],
      key:`identified-complete-${randomUUID()}`,
    })
    const targetRoles=await pool.query(`SELECT customer_id,participation_role
      FROM mbox.table_session_customer_participations
      WHERE table_session_id=$1 AND table_id=$2 AND left_at IS NULL ORDER BY customer_id`,
    [target,tables[21]])
    expect(targetRoles.rows.filter((row) => row.participation_role==='organizer')).toHaveLength(1)
    expect(targetRoles.rows.find((row) => row.customer_id===sourceOrganizer))
      .toMatchObject({ participation_role:'companion' })
    const roleEvidence=await pool.query(`SELECT source_role,target_role
      FROM mbox.table_customer_movement_members WHERE movement_event_id=$1
        AND source_participation_id=$2`,[merged.movement_event_id,sourceOrganizerPosition])
    expect(roleEvidence.rows[0]).toEqual({ source_role:'organizer',target_role:'companion' })

    const partialSource=await createSession(tables[22]!,2)
    const partialTarget=await createSession(tables[23]!,1)
    const partialOrganizer=await createCustomer('partial-source-organizer')
    const partialTargetOrganizer=await createCustomer('partial-target-organizer')
    const partialPosition=await linkParticipant(partialSource,partialOrganizer,'primary')
    await linkParticipant(partialTarget,partialTargetOrganizer,'primary')
    const forgedConfirmationKey=`forged-confirmation-${randomUUID()}`
    await expect(runtimeMovement({
      kind:'participant_merge',sourceSessionId:partialSource,targetSessionId:partialTarget,
      targetTableId:tables[23]!,movedGuestCount:1,participantIds:[partialPosition],
      roles:['organizer'],confirmations:['corrected'],key:forgedConfirmationKey,
    })).rejects.toMatchObject({ code:'22023' })
    const forgedEvidence=await pool.query(`SELECT count(*)::integer AS count
      FROM mbox.table_customer_movement_events WHERE tenant_id=$1 AND store_id=$2
        AND idempotency_key=$3`,[tenantId,storeId,forgedConfirmationKey])
    expect(forgedEvidence.rows[0]?.count).toBe(0)
    const partial=await runtimeMovement({
      kind:'participant_merge',sourceSessionId:partialSource,targetSessionId:partialTarget,
      targetTableId:tables[23]!,movedGuestCount:1,participantIds:[partialPosition],
      roles:['organizer'],confirmations:['confirmed'],key:`partial-organizer-${randomUUID()}`,
    })
    const partialRole=await pool.query(`SELECT target_role FROM mbox.table_customer_movement_members
      WHERE movement_event_id=$1 AND source_participation_id=$2`,
    [partial.movement_event_id,partialPosition])
    expect(partialRole.rows[0]?.target_role).toBe('companion')
  })

  it('splits identified participants with additional unscanned companions while leaving the source open', async () => {
    const source=await createSession(tables[24]!,3)
    const customer=await createCustomer('split-unscanned-companions')
    const participation=await linkParticipant(source,customer,'guest')
    const moved=await runtimeMovement({
      kind:'participant_split',sourceSessionId:source,targetSessionId:null,targetTableId:tables[25]!,
      movedGuestCount:2,participantIds:[participation],roles:['companion'],confirmations:['confirmed'],
      key:`split-unscanned-${randomUUID()}`,splitPublicId:`split-unscanned-${randomUUID()}`,
    })
    const sessions=await pool.query(`SELECT id,status,guest_count FROM mbox.table_sessions
      WHERE id=ANY($1::uuid[])`,[[source,moved.target_table_session_id]])
    expect(sessions.rows.find((row) => row.id===source)).toMatchObject({ status:'open',guest_count:1 })
    expect(sessions.rows.find((row) => row.id===moved.target_table_session_id))
      .toMatchObject({ status:'open',guest_count:2 })
    expect(moved.moved_participant_count).toBe(1)
  })

  it('blocks full merge on unfinished KDS work and never migrates historical commerce references', async () => {
    const source=await createSession(tables[26]!,1)
    const target=await createSession(tables[27]!,1)
    const productId=randomUUID(),nonPhysicalProductId=randomUUID(),orderId=randomUUID()
    const itemId=randomUUID(),nonPhysicalItemId=randomUUID(),taskId=randomUUID(),paymentId=randomUUID()
    const inventoryItemId=randomUUID(),reservationId=randomUUID()
    await pool.query(`INSERT INTO mbox.products(
      id,tenant_id,store_id,code,name,category_code,fulfillment_station,product_snapshot
    ) VALUES($1,$2,$3,$4,'待出品饮品','drink','bar','{}')`,
    [productId,tenantId,storeId,`KDS-${randomUUID().slice(0,8)}`])
    await pool.query(`INSERT INTO mbox.products(
      id,tenant_id,store_id,code,name,category_code,fulfillment_station,product_snapshot
    ) VALUES($1,$2,$3,$4,'无物理出品服务','service','none','{}')`,
    [nonPhysicalProductId,tenantId,storeId,`NONE-${randomUUID().slice(0,8)}`])
    await pool.query(`INSERT INTO mbox.orders(
      id,tenant_id,store_id,table_session_id,public_id,created_by_employee_id,channel,status,payment_status,
      subtotal_amount_minor,discount_amount_minor,total_amount_minor
    ) VALUES($1,$2,$3,$4,$5,(SELECT id FROM mbox.employees WHERE tenant_id=$2 AND store_id=$3 ORDER BY id LIMIT 1),'staff_assisted','submitted','paid',100,0,100)`,
    [orderId,tenantId,storeId,source,`order-${randomUUID()}`])
    await pool.query(`INSERT INTO mbox.order_items(
      id,tenant_id,store_id,order_id,product_id,quantity,unit_price_minor,
      discount_amount_minor,total_amount_minor,fulfillment_station,product_snapshot,status
    ) VALUES($1,$2,$3,$4,$5,1,100,0,100,'bar','{}','submitted')`,
    [itemId,tenantId,storeId,orderId,productId])
    await pool.query(`INSERT INTO mbox.order_items(
      id,tenant_id,store_id,order_id,product_id,quantity,unit_price_minor,
      discount_amount_minor,total_amount_minor,fulfillment_station,product_snapshot,status
    ) VALUES($1,$2,$3,$4,$5,1,0,0,0,'none','{}','submitted')`,
    [nonPhysicalItemId,tenantId,storeId,orderId,nonPhysicalProductId])
    await pool.query(`INSERT INTO mbox.kds_tasks(
      id,tenant_id,store_id,order_item_id,station_code,status,quantity
    ) VALUES($1,$2,$3,$4,'bar','pending',1)`,[taskId,tenantId,storeId,itemId])
    await pool.query(`INSERT INTO mbox.payments(
      id,tenant_id,store_id,order_id,public_id,provider,provider_transaction_id,
      method,amount_minor,status,succeeded_at
    ) VALUES($1,$2,$3,$4,$5,'cash',$6,'cash',100,'succeeded',clock_timestamp())`,
    [paymentId,tenantId,storeId,orderId,`payment-${randomUUID()}`,`cash-${randomUUID()}`])
    const command={ kind:'participant_merge',sourceSessionId:source,targetSessionId:target,
      targetTableId:tables[27]!,movedGuestCount:1,participantIds:[] as string[],
      roles:[] as string[],confirmations:[] as string[] }
    await expect(runtimeMovement({ ...command,key:`kds-blocked-${randomUUID()}` }))
      .rejects.toMatchObject({ code:'55000' })
    const blockedState=await pool.query(`SELECT id,status,guest_count FROM mbox.table_sessions
      WHERE id=ANY($1::uuid[])`,[[source,target]])
    expect(blockedState.rows.find((row) => row.id===source)).toMatchObject({ status:'open',guest_count:1 })
    expect(blockedState.rows.find((row) => row.id===target)).toMatchObject({ status:'open',guest_count:1 })
    await pool.query(`UPDATE mbox.order_items SET status='delivered' WHERE id=$1`,[itemId])
    await pool.query(`UPDATE mbox.kds_tasks SET status='ready',ready_at=clock_timestamp() WHERE id=$1`,[taskId])
    await pool.query(`INSERT INTO mbox.inventory_items(
      id,tenant_id,store_id,sku,name,item_type,base_unit
    ) VALUES($1,$2,$3,$4,'并桌库存占用','ingredient','g')`,
    [inventoryItemId,tenantId,storeId,`MOVE-${randomUUID().slice(0,8)}`])
    await pool.query(`INSERT INTO mbox.inventory_order_reservations(
      id,tenant_id,store_id,order_id,order_item_id,inventory_item_id,quantity,status,expires_at
    ) VALUES($1,$2,$3,$4,$5,$6,1,'reserved',clock_timestamp()+interval '10 minutes')`,
    [reservationId,tenantId,storeId,orderId,itemId,inventoryItemId])
    await expect(runtimeMovement({ ...command,key:`inventory-blocked-${randomUUID()}` }))
      .rejects.toMatchObject({ code:'55000' })
    await pool.query(`UPDATE mbox.inventory_order_reservations
      SET status='released',expires_at=NULL,released_at=clock_timestamp(),release_reason='并桌前已取消占用'
      WHERE id=$1`,[reservationId])
    await runtimeMovement({ ...command,key:`kds-resolved-${randomUUID()}` })
    const immutableReferences=await pool.query(`SELECT
      (SELECT table_session_id FROM mbox.orders WHERE id=$1) AS order_session_id,
      (SELECT order_id FROM mbox.order_items WHERE id=$2) AS item_order_id,
      (SELECT order_item_id FROM mbox.kds_tasks WHERE id=$3) AS task_item_id,
      (SELECT order_id FROM mbox.payments WHERE id=$4) AS payment_order_id`,
    [orderId,itemId,taskId,paymentId])
    expect(immutableReferences.rows[0]).toEqual({
      order_session_id:source,item_order_id:orderId,task_item_id:itemId,payment_order_id:orderId,
    })
  })

  it('allows a settled partial refund but blocks while the refund is still processing', async () => {
    const source=await createSession(tables[28]!,1)
    const target=await createSession(tables[29]!,1)
    const productId=randomUUID(),orderId=randomUUID(),itemId=randomUUID(),taskId=randomUUID()
    const paymentId=randomUUID(),refundId=randomUUID()
    await pool.query(`INSERT INTO mbox.products(
      id,tenant_id,store_id,code,name,category_code,fulfillment_station,product_snapshot
    ) VALUES($1,$2,$3,$4,'部分退款饮品','drink','bar','{}')`,
    [productId,tenantId,storeId,`REF-${randomUUID().slice(0,8)}`])
    await pool.query(`INSERT INTO mbox.orders(
      id,tenant_id,store_id,table_session_id,public_id,created_by_employee_id,channel,status,payment_status,
      subtotal_amount_minor,discount_amount_minor,total_amount_minor
    ) VALUES($1,$2,$3,$4,$5,(SELECT id FROM mbox.employees WHERE tenant_id=$2 AND store_id=$3 ORDER BY id LIMIT 1),'staff_assisted','submitted','partially_refunded',100,0,100)`,
    [orderId,tenantId,storeId,source,`order-${randomUUID()}`])
    await pool.query(`INSERT INTO mbox.order_items(
      id,tenant_id,store_id,order_id,product_id,quantity,unit_price_minor,
      discount_amount_minor,total_amount_minor,fulfillment_station,product_snapshot,status
    ) VALUES($1,$2,$3,$4,$5,1,100,0,100,'bar','{}','delivered')`,
    [itemId,tenantId,storeId,orderId,productId])
    await pool.query(`INSERT INTO mbox.kds_tasks(
      id,tenant_id,store_id,order_item_id,station_code,status,quantity,ready_at
    ) VALUES($1,$2,$3,$4,'bar','ready',1,clock_timestamp())`,[taskId,tenantId,storeId,itemId])
    await pool.query(`INSERT INTO mbox.payments(
      id,tenant_id,store_id,order_id,public_id,provider,provider_transaction_id,
      method,amount_minor,status,succeeded_at
    ) VALUES($1,$2,$3,$4,$5,'cash',$6,'cash',100,'partially_refunded',clock_timestamp())`,
    [paymentId,tenantId,storeId,orderId,`payment-${randomUUID()}`,`cash-${randomUUID()}`])
    await pool.query(`INSERT INTO mbox.refunds(
      id,tenant_id,store_id,payment_id,public_id,amount_minor,status,reason,
      requested_by_employee_id,approved_by_employee_id,decision_reason
    ) VALUES($1,$2,$3,$4,$5,40,'processing','顾客确认部分退款',$6,$7,'领班审核通过')`,
    [refundId,tenantId,storeId,paymentId,`refund-${randomUUID()}`,employeeId,unauthorizedEmployeeId])
    const command={ kind:'participant_merge',sourceSessionId:source,targetSessionId:target,
      targetTableId:tables[29]!,movedGuestCount:1,participantIds:[] as string[],
      roles:[] as string[],confirmations:[] as string[] }
    await expect(runtimeMovement({ ...command,key:`refund-processing-${randomUUID()}` }))
      .rejects.toMatchObject({ code:'55000' })
    await pool.query(`UPDATE mbox.refunds SET status='succeeded',provider_refund_id=$2,
      completed_at=clock_timestamp() WHERE id=$1`,[refundId,`refund-provider-${randomUUID()}`])
    await runtimeMovement({ ...command,key:`refund-settled-${randomUUID()}` })
    const references=await pool.query(`SELECT
      (SELECT table_session_id FROM mbox.orders WHERE id=$1) AS order_session_id,
      (SELECT order_id FROM mbox.payments WHERE id=$2) AS payment_order_id,
      (SELECT payment_id FROM mbox.refunds WHERE id=$3) AS refund_payment_id`,
    [orderId,paymentId,refundId])
    expect(references.rows[0]).toEqual({
      order_session_id:source,payment_order_id:orderId,refund_payment_id:paymentId,
    })
  })

  it('rejects unauthorized actors and serializes identical idempotent movements', async () => {
    const unauthorizedSource=await createSession(tables[7]!,1)
    await expect(runtimeMovement({
      kind:'whole_table_transfer',sourceSessionId:unauthorizedSource,targetSessionId:null,
      targetTableId:tables[8]!,movedGuestCount:1,participantIds:[],roles:[],confirmations:[],
      key:`unauthorized-${randomUUID()}`,actorEmployeeId:unauthorizedEmployeeId,
    })).rejects.toMatchObject({ code:'42501' })
    const unchanged=await pool.query(`SELECT table_id,location_version FROM mbox.table_sessions WHERE id=$1`,
      [unauthorizedSource])
    expect(unchanged.rows[0]).toMatchObject({ table_id:tables[7],location_version:'0' })

    const source=await createSession(tables[9]!,1)
    const command={
      kind:'whole_table_transfer',sourceSessionId:source,targetSessionId:null,targetTableId:tables[10]!,
      movedGuestCount:1,participantIds:[] as string[],roles:[] as string[],confirmations:[] as string[],
      key:`concurrent-${randomUUID()}`,
    }
    const [first,second]=await Promise.all([runtimeMovement(command),runtimeMovement(command)])
    expect(second.movement_event_id).toBe(first.movement_event_id)
    const events=await pool.query(`SELECT count(*)::integer AS count FROM mbox.table_customer_movement_events
      WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key=$3`,[tenantId,storeId,command.key])
    expect(events.rows[0]?.count).toBe(1)

    const originalEvent=first.movement_event_id
    await runtimeMovement({ ...command,targetTableId:tables[18]!,key:`second-${randomUUID()}` })
    await expect(pool.query(`UPDATE mbox.table_sessions SET location_version=1 WHERE id=$1`,[source]))
      .rejects.toMatchObject({ code:'23514' })
    await expect(pool.query(`UPDATE mbox.table_sessions
      SET table_id=$1,current_location_movement_event_id=$2,location_version=1 WHERE id=$3`,
    [tables[10],originalEvent,source])).rejects.toMatchObject({ code:'23514' })
  })

  it('blocks selected customers with unsettled orders and requires an explicit capacity override', async () => {
    const blockedSource=await createSession(tables[11]!,2)
    const blockedCustomer=await createCustomer('blocked-order')
    const blockedCredential=await createCredential(tables[11]!)
    const blockedParticipation=await ensurePosition(blockedCredential,blockedSource,blockedCustomer)
    await pool.query(`INSERT INTO mbox.orders(
      tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,
      subtotal_amount_minor,discount_amount_minor,total_amount_minor,created_by_customer_id
    ) VALUES($1,$2,$3,$4,'guest_qr','completed','unpaid',100,0,100,$5)`,
    [tenantId,storeId,blockedSource,`order-${randomUUID()}`,blockedCustomer])
    await expect(runtimeMovement({
      kind:'participant_split',sourceSessionId:blockedSource,targetSessionId:null,
      targetTableId:tables[12]!,movedGuestCount:1,participantIds:[blockedParticipation],
      roles:['companion'],confirmations:['confirmed'],key:`blocked-${randomUUID()}`,
      splitPublicId:`blocked-split-${randomUUID()}`,
    })).rejects.toMatchObject({ code:'55000' })

    const capacitySource=await createSession(tables[13]!,3)
    const capacityCustomer=await createCustomer('capacity')
    const capacityCredential=await createCredential(tables[13]!)
    const capacityParticipation=await ensurePosition(capacityCredential,capacitySource,capacityCustomer)
    const base={
      kind:'participant_split',sourceSessionId:capacitySource,targetSessionId:null,
      targetTableId:tables[14]!,movedGuestCount:2,participantIds:[capacityParticipation],
      roles:['companion'],confirmations:['confirmed'],splitPublicId:`capacity-${randomUUID()}`,
    }
    await expect(runtimeMovement({ ...base,key:`capacity-denied-${randomUUID()}` }))
      .rejects.toMatchObject({ code:'23514' })
    const accepted=await runtimeMovement({
      ...base,key:`capacity-accepted-${randomUUID()}`,capacityOverrideReason:'顾客确认临时加座',
    })
    const target=await pool.query(`SELECT guest_count,capacity_at_open,capacity_override_reason
      FROM mbox.table_sessions WHERE id=$1`,[accepted.target_table_session_id])
    expect(target.rows[0]).toMatchObject({
      guest_count:2,capacity_at_open:1,capacity_override_reason:'顾客确认临时加座',
    })
  })

  it('prevents canonical customers from holding two table positions, including concurrent scans', async () => {
    const firstSession=await createSession(tables[15]!,2)
    const secondSession=await createSession(tables[16]!,2)
    const firstCredential=await createCredential(tables[15]!)
    const secondCredential=await createCredential(tables[16]!)
    const customer=await createCustomer('double-position')
    await ensurePosition(firstCredential,firstSession,customer)
    await expect(ensurePosition(secondCredential,secondSession,customer)).resolves.toEqual(expect.any(String))

    const racingCustomer=await createCustomer('racing-position')
    const attempts=await Promise.allSettled([
      ensurePosition(firstCredential,firstSession,racingCustomer),
      ensurePosition(secondCredential,secondSession,racingCustomer),
    ])
    expect(attempts.filter((attempt) => attempt.status==='fulfilled')).toHaveLength(2)
    expect(attempts.filter((attempt) => attempt.status==='rejected')).toHaveLength(0)
    const active=await pool.query(`SELECT count(*)::integer AS count
      FROM mbox.table_session_customer_participations
      WHERE tenant_id=$1 AND store_id=$2 AND customer_id=$3 AND left_at IS NULL`,
    [tenantId,storeId,racingCustomer])
    expect(active.rows[0]?.count).toBe(1)

    const aliasSource=await createCustomer('alias-source')
    const aliasTarget=await createCustomer('alias-target')
    await pool.query(`UPDATE mbox.customers SET status='merged',merged_into_customer_id=$1 WHERE id=$2`,
      [aliasTarget,aliasSource])
    const aliasAttempts=await Promise.allSettled([
      ensurePosition(firstCredential,firstSession,aliasSource),
      ensurePosition(secondCredential,secondSession,aliasTarget),
    ])
    expect(aliasAttempts.filter((attempt) => attempt.status==='fulfilled')).toHaveLength(2)
    expect(aliasAttempts.filter((attempt) => attempt.status==='rejected')).toHaveLength(0)
    const aliasActive=await pool.query(`SELECT count(*)::integer AS count
      FROM mbox.table_session_customer_participations participation
      WHERE participation.tenant_id=$1 AND participation.store_id=$2 AND participation.left_at IS NULL
        AND mbox.canonical_customer_id(
          participation.tenant_id,participation.store_id,participation.customer_id
        )=$3`,[tenantId,storeId,aliasTarget])
    expect(aliasActive.rows[0]?.count).toBe(1)

    const sameTableSource=await createCustomer('same-table-source')
    const sameTableTarget=await createCustomer('same-table-target')
    await ensurePosition(firstCredential,firstSession,sameTableSource)
    await ensurePosition(firstCredential,firstSession,sameTableTarget)
    await pool.query(`UPDATE mbox.customers SET status='merged',merged_into_customer_id=$1 WHERE id=$2`,
      [sameTableTarget,sameTableSource])
    const consolidated=await pool.query(`SELECT customer_id,left_at,left_reason_code
      FROM mbox.table_session_customer_participations
      WHERE customer_id=ANY($1::uuid[]) ORDER BY customer_id`,[[sameTableSource,sameTableTarget]])
    expect(consolidated.rows.filter((row) => row.left_at===null)).toHaveLength(1)
    expect(consolidated.rows.find((row) => row.customer_id===sameTableSource))
      .toMatchObject({ left_reason_code:'identity_merged' })
    await ensurePosition(firstCredential,firstSession,sameTableSource)
    const stableAliases=await pool.query(`SELECT count(*)::integer AS count
      FROM mbox.table_session_customers
      WHERE tenant_id=$1 AND store_id=$2 AND table_session_id=$3
        AND customer_id=ANY($4::uuid[])`,[tenantId,storeId,firstSession,[sameTableSource,sameTableTarget]])
    expect(stableAliases.rows[0]?.count).toBe(2)

    const differentSource=await createCustomer('different-source')
    const differentTarget=await createCustomer('different-target')
    await ensurePosition(firstCredential,firstSession,differentSource)
    await ensurePosition(secondCredential,secondSession,differentTarget)
    await expect(pool.query(`UPDATE mbox.customers
      SET status='merged',merged_into_customer_id=$1 WHERE id=$2`,[differentTarget,differentSource]))
      .rejects.toMatchObject({ code:'55000' })
  })

  it('serializes a bound guest write guard with whole-table movement and rejects an old token afterwards', async () => {
    const source=await createSession(tables[17]!,1)
    const customer=await createCustomer('guest-write')
    const credential=await createCredential(tables[17]!)
    await ensurePosition(credential,source,customer)
    const guestSession=await createGuestSession(source,customer,tables[17]!)
    const guardClient=await runtimeClient()
    const guard=await guardClient.query<{ participation_id: string | null }>(`
      SELECT mbox.lock_active_table_guest_session_position($1,$2,$3) AS participation_id
    `,[source,customer,guestSession])
    expect(guard.rows[0]?.participation_id).not.toBeNull()
    let moved=false
    const moving=runtimeMovement({
      kind:'whole_table_transfer',sourceSessionId:source,targetSessionId:null,
      targetTableId:tables[19]!,movedGuestCount:1,participantIds:[],roles:[],confirmations:[],
      key:`guarded-move-${randomUUID()}`,
    }).then((value) => { moved=true; return value })
    await pause(40)
    expect(moved).toBe(false)
    await guardClient.query('COMMIT')
    guardClient.release()
    await moving
    const staleClient=await runtimeClient()
    try {
      const stale=await staleClient.query<{ participation_id: string | null }>(`
        SELECT mbox.lock_active_table_guest_session_position($1,$2,$3) AS participation_id
      `,[source,customer,guestSession])
      expect(stale.rows[0]?.participation_id).toBeNull()
      await staleClient.query('COMMIT')
    } finally { staleClient.release() }
  })

  it('serializes customer-family merges with partial movement blocker evaluation', async () => {
    const source=await createSession(tables[30]!,2)
    const target=await createSession(tables[31]!,1)
    const sourceCustomer=await createCustomer('movement-identity-source')
    const mergedTarget=await createCustomer('movement-identity-target')
    const participation=await linkParticipant(source,sourceCustomer,'guest')
    await pool.query(`INSERT INTO mbox.orders(
      tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,
      subtotal_amount_minor,discount_amount_minor,total_amount_minor,created_by_customer_id
    ) VALUES($1,$2,$3,$4,'guest_qr','completed','unpaid',100,0,100,$5)`,
    [tenantId,storeId,source,`order-${randomUUID()}`,sourceCustomer])

    const identityClient=await pool.connect()
    await identityClient.query('BEGIN')
    await identityClient.query(`SELECT pg_advisory_xact_lock(hashtextextended(
      'table-customer-movement:'||$1::text||':'||$2::text,0
    ))`,[tenantId,storeId])
    await identityClient.query(`UPDATE mbox.customers SET status='merged',merged_into_customer_id=$1
      WHERE tenant_id=$2 AND store_id=$3 AND id=$4`,
    [mergedTarget,tenantId,storeId,sourceCustomer])
    let movementSettled=false
    const moving=runtimeMovement({
      kind:'participant_merge',sourceSessionId:source,targetSessionId:target,
      targetTableId:tables[31]!,movedGuestCount:1,participantIds:[participation],
      roles:['companion'],confirmations:['confirmed'],key:`identity-race-${randomUUID()}`,
    }).finally(() => { movementSettled=true })
    await pause(50)
    expect(movementSettled).toBe(false)
    await identityClient.query('COMMIT')
    identityClient.release()
    await expect(moving).rejects.toMatchObject({ code:'55000' })
    const state=await pool.query(`SELECT
      (SELECT count(*)::integer FROM mbox.table_customer_movement_events
       WHERE source_table_session_id=$1) AS event_count,
      (SELECT guest_count FROM mbox.table_sessions WHERE id=$1) AS source_guest_count,
      (SELECT guest_count FROM mbox.table_sessions WHERE id=$2) AS target_guest_count`,[source,target])
    expect(state.rows[0]).toEqual({ event_count:0,source_guest_count:2,target_guest_count:1 })
  })

  it('keeps merge preview capacity aligned with capacity_at_open and rejects inactive target areas', async () => {
    const runner=new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool)
    const app=Fastify()
    await app.register(tableManagementApiPlugin,{
      transactions:runner,
      commands:{} as never,
      resolveContext:() => ({ scope:{ tenantId,storeId },employeeId,businessDate:'2026-08-16',
        capabilities:['table.participation.manage'] }),
    })
    try {
      await pool.query(`UPDATE mbox.tables SET capacity=1 WHERE id=$1`,[tables[33]])
      const highSource=await createSession(tables[32]!,1)
      const lowSnapshotTarget=await createSession(tables[33]!,1)
      await pool.query(`UPDATE mbox.tables SET capacity=8 WHERE id=$1`,[tables[33]])
      const missingReason=await app.inject({ method:'POST',
        url:`/table-management/sessions/${highSource}/participant-movements/preview`,payload:{
          movementKind:'participant_merge',targetTableId:tables[33],
          targetTableSessionId:lowSnapshotTarget,movedGuestCount:1,participantPublicIds:[],
        } })
      expect(missingReason.statusCode).toBe(422)
      const withReason=await app.inject({ method:'POST',
        url:`/table-management/sessions/${highSource}/participant-movements/preview`,payload:{
          movementKind:'participant_merge',targetTableId:tables[33],
          targetTableSessionId:lowSnapshotTarget,movedGuestCount:1,participantPublicIds:[],
          capacityOverrideReason:'顾客确认加座并检查通道',
        } })
      expect(withReason.statusCode).toBe(200)
      expect(withReason.json().data).toMatchObject({
        targetCapacity:1,projectedGuestCount:2,requiresCapacityOverride:true,
      })

      await pool.query(`UPDATE mbox.tables SET capacity=8 WHERE id=$1`,[tables[35]])
      const lowSource=await createSession(tables[34]!,1)
      const highSnapshotTarget=await createSession(tables[35]!,1)
      await pool.query(`UPDATE mbox.tables SET capacity=1 WHERE id=$1`,[tables[35]])
      const noReason=await app.inject({ method:'POST',
        url:`/table-management/sessions/${lowSource}/participant-movements/preview`,payload:{
          movementKind:'participant_merge',targetTableId:tables[35],
          targetTableSessionId:highSnapshotTarget,movedGuestCount:1,participantPublicIds:[],
        } })
      expect(noReason.statusCode).toBe(200)
      expect(noReason.json().data).toMatchObject({
        targetCapacity:8,projectedGuestCount:2,requiresCapacityOverride:false,
      })

      await pool.query(`UPDATE mbox.areas SET status='paused' WHERE id=$1`,[areaId])
      const inactiveArea=await app.inject({ method:'POST',
        url:`/table-management/sessions/${lowSource}/participant-movements/preview`,payload:{
          movementKind:'participant_merge',targetTableId:tables[35],
          targetTableSessionId:highSnapshotTarget,movedGuestCount:1,participantPublicIds:[],
        } })
      expect(inactiveArea.statusCode).toBe(409)
      await pool.query(`UPDATE mbox.areas SET status='active' WHERE id=$1`,[areaId])
    } finally {
      await app.close()
      await pool.query(`UPDATE mbox.areas SET status='active' WHERE id=$1`,[areaId])
    }
  })

  it('replays the complete permanent movement result after outer idempotency expiry without duplicate facts', async () => {
    const source=await createSession(tables[36]!,2)
    const customer=await createCustomer('delayed-replay')
    const participation=await linkParticipant(source,customer,'guest')
    await createGuestSession(source,customer,tables[36]!)
    const commandService=new TableManagementCommandService(new NormalizedCommandExecutor(
      new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool),
    ))
    const idempotencyKey=`delayed-replay-${randomUUID()}`
    const command={ scope:{ tenantId,storeId },actor:{ type:'employee' as const,employeeId },
      businessDate:'2026-08-16',idempotencyKey,requestFingerprint:`fingerprint-${idempotencyKey}`,
      reason:'顾客确认拆桌',movementKind:'participant_split' as const,
      sourceTableSessionId:source,targetTableSessionId:null,targetTableId:tables[37]!,
      movedGuestCount:1,participantPublicIds:[
        (await pool.query<{ public_id:string }>(`SELECT public_id FROM mbox.table_session_customer_participations
          WHERE id=$1`,[participation])).rows[0]!.public_id,
      ],capacityOverrideReason:null }
    const first=await commandService.moveParticipants(command)
    expect(first.value.revokedGuestSessionCount).toBe(1)
    await pool.query(`UPDATE mbox.idempotency_records
      SET created_at=clock_timestamp()-interval '2 days',
          expires_at=clock_timestamp()-interval '1 day'
      WHERE tenant_id=$1 AND store_id=$2 AND operation_scope='table.participation.move'
        AND idempotency_key=$3`,[tenantId,storeId,idempotencyKey])
    const delayed=await commandService.moveParticipants(command)
    expect(delayed.value).toEqual(first.value)
    expect(delayed.replayed).toBe(true)
    const facts=await pool.query(`SELECT
      (SELECT count(*)::integer FROM mbox.table_customer_movement_events
       WHERE id=$3::uuid) AS movement_count,
      (SELECT revoked_guest_session_count FROM mbox.table_customer_movement_events
       WHERE id=$3::uuid) AS revoked_count,
      (SELECT count(*)::integer FROM mbox.audit_events
       WHERE tenant_id=$1 AND store_id=$2 AND object_id=$3::text
         AND action='table.participation.moved') AS audit_count,
      (SELECT count(*)::integer FROM mbox.outbox_messages
       WHERE tenant_id=$1 AND store_id=$2 AND aggregate_id=$3::uuid
         AND message_type='table.participation.moved.v1') AS outbox_count`,
    [tenantId,storeId,first.value.eventId])
    expect(facts.rows[0]).toEqual({ movement_count:1,revoked_count:1,audit_count:1,outbox_count:1 })
  })

  it('namespaces cross-route movement keys and preserves every over-capacity event snapshot', async () => {
    const commandService=new TableManagementCommandService(new NormalizedCommandExecutor(
      new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool),
    ))
    const sharedKey=`shared-route-${randomUUID()}`
    const transferSource=await createSession(tables[38]!,1)
    const transferCommand={ scope:{ tenantId,storeId },
      actor:{ type:'employee',employeeId },businessDate:'2026-08-16',
      idempotencyKey:sharedKey,requestFingerprint:`transfer-${sharedKey}`,
      reason:'顾客确认整桌换桌',tableSessionId:transferSource,targetTableId:tables[39]!,
      capacityOverrideReason:null }
    const originalTransfer=await commandService.transfer(transferCommand)
    await pool.query(`UPDATE mbox.tables SET code=CASE id WHEN $1 THEN 'RENAMED_SOURCE'
      WHEN $2 THEN 'RENAMED_TARGET' END WHERE id=ANY($3::uuid[])`,
    [tables[38],tables[39],[tables[38],tables[39]]])
    await pool.query(`UPDATE mbox.idempotency_records
      SET created_at=clock_timestamp()-interval '2 days',
          expires_at=clock_timestamp()-interval '1 day'
      WHERE tenant_id=$1 AND store_id=$2 AND operation_scope='table.transfer'
        AND idempotency_key=$3`,[tenantId,storeId,sharedKey])
    const replayedTransfer=await commandService.transfer(transferCommand)
    expect(replayedTransfer.value).toEqual(originalTransfer.value)
    expect(replayedTransfer.replayed).toBe(true)
    const transferFacts=await pool.query(`SELECT
      (SELECT count(*)::integer FROM mbox.audit_events
       WHERE tenant_id=$1 AND store_id=$2 AND object_id=$3::text
         AND action='table.session.transferred') AS audit_count,
      (SELECT count(*)::integer FROM mbox.outbox_messages
       WHERE tenant_id=$1 AND store_id=$2 AND aggregate_id=$3::uuid
         AND message_type='table.session.transferred.v1') AS outbox_count`,
    [tenantId,storeId,originalTransfer.value.eventId])
    expect(transferFacts.rows[0]).toEqual({ audit_count:1,outbox_count:1 })
    await pool.query(`UPDATE mbox.tables SET capacity=1 WHERE id=$1`,[tables[40]])
    const target=await createSession(tables[40]!,1)
    const sourceOne=await createSession(tables[41]!,1)
    const sourceTwo=await createSession(tables[42]!,1)
    const first=await commandService.moveParticipants({ scope:{ tenantId,storeId },
      actor:{ type:'employee',employeeId },businessDate:'2026-08-16',
      idempotencyKey:sharedKey,requestFingerprint:`participant-${sharedKey}`,
      reason:'顾客确认全员并桌',movementKind:'participant_merge',
      sourceTableSessionId:sourceOne,targetTableSessionId:target,targetTableId:tables[40]!,
      movedGuestCount:1,participantPublicIds:[],capacityOverrideReason:'第一次加座并检查通道' })
    const second=await runtimeMovement({
      kind:'participant_merge',sourceSessionId:sourceTwo,targetSessionId:target,
      targetTableId:tables[40]!,movedGuestCount:1,participantIds:[],roles:[],confirmations:[],
      key:`participant_merge:${sharedKey}-second`,capacityOverrideReason:'第二次加座并再次检查通道',
    })
    const evidence=await pool.query(`SELECT id,target_capacity_at_movement,
      target_guest_count_before,target_guest_count_after,capacity_override_reason
      FROM mbox.table_customer_movement_events WHERE id=ANY($1::uuid[]) ORDER BY occurred_at,id`,
    [[first.value.eventId,second.movement_event_id]])
    expect(evidence.rows).toEqual([
      { id:first.value.eventId,target_capacity_at_movement:1,target_guest_count_before:1,
        target_guest_count_after:2,capacity_override_reason:'第一次加座并检查通道' },
      { id:second.movement_event_id,target_capacity_at_movement:1,target_guest_count_before:2,
        target_guest_count_after:3,capacity_override_reason:'第二次加座并再次检查通道' },
    ])
    const namespaced=await pool.query<{ idempotency_key:string }>(`SELECT idempotency_key
      FROM mbox.table_customer_movement_events
      WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key IN ($3,$4) ORDER BY idempotency_key`,
    [tenantId,storeId,`participant_merge:${sharedKey}`,`whole_table_transfer:${sharedKey}`])
    expect(namespaced.rows.map((row) => row.idempotency_key)).toEqual([
      `participant_merge:${sharedKey}`,`whole_table_transfer:${sharedKey}`,
    ])
  })

  it('native personnel movement recovers permanent receipt after cache deletion and authorizes cached replay',async()=>{
    const source=await createSession(tables[43]!,2),customer=await createCustomer('native-movement')
    const participation=await linkParticipant(source,customer,'guest')
    const participant=(await pool.query<{public_id:string}>('SELECT public_id FROM mbox.table_session_customer_participations WHERE id=$1',[participation])).rows[0]!.public_id
    const runner=new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool)
    let actor=employeeId
    const app=Fastify()
    await app.register(tableManagementApiPlugin,{transactions:runner,commands:new TableManagementCommandService(new NormalizedCommandExecutor(runner)),resolveContext:async()=>({scope:{tenantId,storeId},employeeId:actor,businessDate:'2026-08-16'})})
    const key=`native-participants-${randomUUID()}`
    const body={employeeId,movementKind:'participant_split',targetTableId:tables[44],targetTableSessionId:null,movedGuestCount:1,participantPublicIds:[participant],reason:'现场确认拆桌',nativeGuard:{sourceTableId:tables[43],sourceLocationVersion:0,sourceGuestCount:2,targetGuestCount:0,targetCapacity:8}}
    const send=()=>app.inject({method:'POST',url:`/table-management/sessions/${source}/native-participant-movements`,headers:{'x-idempotency-key':key},payload:body})
    try {
      const first=await send();expect(first.statusCode,first.body).toBe(200)
      expect(first.json()).toMatchObject({data:{movedParticipantCount:1,targetGuestCountBefore:0,targetGuestCountAfter:1},meta:{replayed:false}})
      await pool.query("DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND operation_scope='table.participation.move.native' AND idempotency_key=$3",[tenantId,storeId,key])
      const recovered=await send();expect(recovered.statusCode,recovered.body).toBe(200)
      expect(recovered.json()).toEqual({...first.json(),meta:{replayed:true}})
      const counts=(await pool.query(`SELECT count(*)::int n FROM mbox.audit_events WHERE tenant_id=$1 AND store_id=$2 AND object_id=$3`,[tenantId,storeId,first.json().data.eventId])).rows[0]
      expect(counts.n).toBe(1)
      actor=unauthorizedEmployeeId
      const another=await send();expect(another.statusCode).toBe(400)
      actor=employeeId
      const permission=(await pool.query("SELECT id FROM mbox.staff_permission_definitions WHERE tenant_id=$1 AND store_id=$2 AND code='table.participation.manage'",[tenantId,storeId])).rows[0].id
      const deny=randomUUID()
      await pool.query("INSERT INTO mbox.employee_permission_overrides(id,tenant_id,store_id,employee_id,permission_id,effect,reason,configured_by_employee_id) VALUES($1,$2,$3,$4,$5,'deny','原生恢复撤权验证',$4)",[deny,tenantId,storeId,employeeId,permission])
      try { expect((await send()).statusCode).toBe(403) } finally { await pool.query('DELETE FROM mbox.employee_permission_overrides WHERE id=$1',[deny]) }
    } finally { await app.close() }
  })

  it('native stale source guard proves rollback while unknown key conflicts stay ambiguous',async()=>{
    const source=await createSession(tables[45]!,2),customer=await createCustomer('native-stale')
    const participation=await linkParticipant(source,customer,'guest')
    const participant=(await pool.query<{public_id:string}>('SELECT public_id FROM mbox.table_session_customer_participations WHERE id=$1',[participation])).rows[0]!.public_id
    const runner=new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool),app=Fastify()
    await app.register(tableManagementApiPlugin,{transactions:runner,commands:new TableManagementCommandService(new NormalizedCommandExecutor(runner)),resolveContext:async()=>({scope:{tenantId,storeId},employeeId,businessDate:'2026-08-16'})})
    const key=`native-participants-${randomUUID()}`
    const body={employeeId,movementKind:'participant_split',targetTableId:tables[46],targetTableSessionId:null,movedGuestCount:1,participantPublicIds:[participant],reason:'现场确认拆桌',nativeGuard:{sourceTableId:tables[45],sourceLocationVersion:0,sourceGuestCount:3,targetGuestCount:0,targetCapacity:8}}
    const send=()=>app.inject({method:'POST',url:`/table-management/sessions/${source}/native-participant-movements`,headers:{'x-idempotency-key':key},payload:body})
    try {
      const denied=await send();expect(denied.statusCode,denied.body).toBe(409)
      expect(denied.json().error).toMatchObject({code:'TABLE_PARTICIPANT_NOT_COMMITTED',commitDisposition:'not_committed'})
      expect((await pool.query('SELECT guest_count FROM mbox.table_sessions WHERE id=$1',[source])).rows[0].guest_count).toBe(2)
      body.nativeGuard.sourceGuestCount=2
      const success=await send();expect(success.statusCode,success.body).toBe(200)
      await pool.query("DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND operation_scope='table.participation.move.native' AND idempotency_key=$3",[tenantId,storeId,key])
      body.reason='不同内容不能冒充原请求'
      const conflict=await send();expect(conflict.statusCode).toBe(409)
      expect(conflict.json().error.commitDisposition).toBeUndefined()
    } finally { await app.close() }
  })

  async function createSession(tableId: string,guestCount: number,primaryEmployeeId=employeeId) {
    const id=randomUUID()
    await pool.query(`INSERT INTO mbox.table_sessions(
      id,tenant_id,store_id,table_id,public_id,business_date,guest_count,capacity_at_open,
      guest_profile_snapshot,status,opened_by_employee_id,primary_service_employee_id
    ) SELECT $1,$2,$3,venue_table.id,$4,'2026-08-16',$5,venue_table.capacity,'{}','open',$6,$6
      FROM mbox.tables venue_table WHERE venue_table.id=$7`,
    [id,tenantId,storeId,`session-${randomUUID()}`,guestCount,primaryEmployeeId,tableId])
    return id
  }

  async function createCustomer(label: string) {
    const id=randomUUID()
    await pool.query(`INSERT INTO mbox.customers(id,tenant_id,store_id,public_id)
      VALUES($1,$2,$3,$4)`,[id,tenantId,storeId,`${label}-${randomUUID()}`])
    return id
  }

  async function createCredential(tableId: string) {
    const hash=createHash('sha256').update(randomUUID()).digest('hex')
    await pool.query(`INSERT INTO mbox.table_qr_credentials(
      tenant_id,store_id,table_id,qr_version,credential_hash,status
    ) SELECT $1,$2,venue_table.id,venue_table.qr_version,$3,'active'
      FROM mbox.tables venue_table WHERE venue_table.id=$4`,[tenantId,storeId,hash,tableId])
    return hash
  }

  async function ensurePosition(credentialHash: string,tableSessionId: string,customerId: string) {
    const client=await runtimeClient()
    try {
      const result=await client.query<{ id: string }>(`
        SELECT mbox.ensure_scanned_table_customer_position($1::char(64),$2::uuid,$3::uuid) AS id
      `,[credentialHash,tableSessionId,customerId])
      await client.query('COMMIT')
      return result.rows[0]!.id
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally { client.release() }
  }

  async function createGuestSession(tableSessionId: string,customerId: string,tableId: string) {
    const id=randomUUID()
    await pool.query(`INSERT INTO mbox.guest_sessions(
      id,tenant_id,store_id,session_kind,customer_id,table_session_id,token_hash,device_hash,
      scopes,issued_at,expires_at
    ) VALUES($1,$2,$3,'table',$4,$5,$6,$7,ARRAY['guest.session.read'],clock_timestamp(),clock_timestamp()+interval '1 hour')`,
    [id,tenantId,storeId,customerId,tableSessionId,digest(`token-${id}`),digest(`device-${id}`)])
    await pool.query(`INSERT INTO mbox.guest_session_events(
      tenant_id,store_id,guest_session_id,table_id,table_session_id,event_type,outcome
    ) VALUES($1,$2,$3,$4,$5,'guest_session.issued','succeeded')`,
    [tenantId,storeId,id,tableId,tableSessionId])
    return id
  }

  async function linkParticipant(tableSessionId:string,customerId:string,relationship:'primary'|'guest') {
    await pool.query(`INSERT INTO mbox.table_session_customers(
      tenant_id,store_id,table_session_id,customer_id,relationship,linked_by_employee_id
    ) VALUES($1,$2,$3,$4,$5,$6)`,
    [tenantId,storeId,tableSessionId,customerId,relationship,employeeId])
    const result=await pool.query<{ id:string }>(`SELECT participation.id
      FROM mbox.table_session_customer_participations participation
      JOIN mbox.table_sessions session ON session.tenant_id=participation.tenant_id
        AND session.store_id=participation.store_id AND session.id=participation.table_session_id
      WHERE participation.tenant_id=$1 AND participation.store_id=$2
        AND participation.table_session_id=$3 AND participation.customer_id=$4
        AND participation.table_id=session.table_id AND participation.left_at IS NULL`,
    [tenantId,storeId,tableSessionId,customerId])
    return result.rows[0]!.id
  }

  async function runtimeMovement(input: {
    kind: string; sourceSessionId: string; targetSessionId: string | null; targetTableId: string
    movedGuestCount: number; participantIds: string[]; roles: string[]; confirmations: string[]
    key: string; splitPublicId?: string; capacityOverrideReason?: string
    actorEmployeeId?: string
  }) {
    const client=await runtimeClient()
    try {
      const fingerprint=digest(JSON.stringify(input))
      const result=await client.query<{
        movement_event_id: string; target_table_session_id: string
        moved_participant_count: number; revoked_guest_session_count: number
      }>(`SELECT * FROM mbox.execute_table_customer_movement(
        $1,$2::uuid,$3::uuid,$4::uuid,$5,$6::uuid[],$7::text[],$8::text[],$9::uuid,
        '现场顾客换桌确认',$10,$11::char(64),$12,$13,'{}'
      )`,[input.kind,input.sourceSessionId,input.targetSessionId,input.targetTableId,input.movedGuestCount,
        input.participantIds,input.roles,input.confirmations,input.actorEmployeeId??employeeId,
        input.key,fingerprint,input.splitPublicId??null,input.capacityOverrideReason??null])
      await client.query('COMMIT')
      return result.rows[0]!
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally { client.release() }
  }

  async function runtimeClient() {
    const client=await pool.connect()
    await client.query('BEGIN')
    await client.query('SET LOCAL ROLE mbox_runtime')
    await client.query(`SELECT set_config('app.tenant_id',$1,true),set_config('app.store_id',$2,true)`,
      [tenantId,storeId])
    return client
  }
})

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

async function rollback(client: PoolClient) {
  try { await client.query('ROLLBACK') } finally { client.release() }
}

function pause(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve,milliseconds))
}
