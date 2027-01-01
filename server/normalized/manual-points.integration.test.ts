import {ScryptCredentialHasher} from './staff-auth-command-service.js'
import {PostgresStaffLoginRateLimiter} from './staff-login-rate-limiter.js'
import {randomUUID} from 'node:crypto'
import Fastify from 'fastify'
import {Pool} from 'pg'
import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest'
import {runNormalizedMigrations} from '../migrate-normalized.js'
import {ScopedPostgresTransactionRunner} from './transaction-runner.js'
import {registerManualPointsRoutes} from './manual-points-api.js'
import {ManualPointsService} from './manual-points-service.js'
import {createActivityContactProtectionKeyring} from './personal-contact-protection.js'
import {NormalizedCommandExecutor} from './command-executor.js'
import {LoyaltyOperationalControlRepository} from './loyalty-operational-control-repository.js'
import {LoyaltyOperationalControlService} from './loyalty-operational-control-service.js'
const adminUrl=process.env.TEST_NORMALIZED_DATABASE_URL,runtimeUrl=process.env.TEST_NORMALIZED_RUNTIME_DATABASE_URL
const integration=adminUrl&&runtimeUrl?describe:describe.skip
const id={tenant:randomUUID(),store:randomUUID(),requester:randomUUID(),reviewer:randomUUID(),third:randomUUID(),role:randomUUID(),policy:randomUUID()}
const scope={tenantId:id.tenant,storeId:id.store}
integration('manual points independent review with real restricted PostgreSQL LOGIN',()=>{
 let pool:Pool,runtime:Pool,runner:ScopedPostgresTransactionRunner,service:ManualPointsService,actor=id.requester
 const testPassword='0123456'
 const activityContactProtection=createActivityContactProtectionKeyring(null,'manual-points-integration-test-secret')
 let ownerGiftAuth:import('./manual-points-service.js').OwnerGiftAuth
 const app=Fastify(),ctx=(employeeId=actor)=>({scope,employeeId,actorRef:`employee:${employeeId}`,businessDate:'2026-10-15'})
 beforeAll(async()=>{
  await runNormalizedMigrations(adminUrl!);pool=new Pool({connectionString:adminUrl});runtime=new Pool({connectionString:runtimeUrl});runner=new ScopedPostgresTransactionRunner(runtime);ownerGiftAuth={hash:await new ScryptCredentialHasher().hash(testPassword),limiter:new PostgresStaffLoginRateLimiter(runner,randomUUID())}
  service=new ManualPointsService(runner,ownerGiftAuth,activityContactProtection)
  expect((await runtime.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=session_user')).rows[0]).toEqual({rolsuper:false,rolbypassrls:false})
  await pool.query("INSERT INTO mbox.tenants(id,code,name) VALUES($1,$2,'Manual points test')",[id.tenant,'manual-'+id.tenant])
  await pool.query("INSERT INTO mbox.stores(id,tenant_id,code,name) VALUES($1,$2,'manual-store','Manual points store')",[id.store,id.tenant])
  for(const e of [id.requester,id.reviewer,id.third])await pool.query("INSERT INTO mbox.employees(id,tenant_id,store_id,employee_code,display_name,status) VALUES($1,$2,$3,$4,'Synthetic reviewer','active')",[e,id.tenant,id.store,e])
  await pool.query("INSERT INTO mbox.roles(id,tenant_id,store_id,code,name) VALUES($1,$2,$3,'MANUAL_TEST','Review')",[id.role,id.tenant,id.store])
  for(const e of [id.requester,id.reviewer,id.third])await pool.query("INSERT INTO mbox.employee_roles(tenant_id,store_id,employee_id,role_id,starts_at) VALUES($1,$2,$3,$4,clock_timestamp()-interval '1 hour')",[id.tenant,id.store,e,id.role])
  for(const code of ['loyalty.adjust.manual','loyalty.accrual.approve','loyalty.operations.control']){
   const p=(await pool.query("INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name,category) VALUES($1,$2,$3,$3,'finance') ON CONFLICT(tenant_id,store_id,code) DO UPDATE SET name=EXCLUDED.name RETURNING id",[id.tenant,id.store,code])).rows[0].id
   await pool.query('INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id) VALUES($1,$2,$3,$4)',[id.tenant,id.store,id.role,p])
  }
  await pool.query("INSERT INTO mbox.role_approval_limits(tenant_id,store_id,role_id,approval_code,amount_minor,currency) VALUES($1,$2,$3,'loyalty.adjust.manual',10000,'CNY')",[id.tenant,id.store,id.role])
  await pool.query(`INSERT INTO mbox.loyalty_policy_versions(id,tenant_id,store_id,policy_code,version,status,points_numerator,points_denominator_minor,growth_numerator,growth_denominator_minor,rounding_mode,points_validity_months,effective_from,drafted_by_employee_id,approved_by_employee_id,approved_at,published_by_employee_id,published_at,publication_mode,reason) VALUES($1,$2,$3,'BASE',1,'published',1,1000,1,100,'floor',18,'2026-08-01',$4,$5,'2026-08-01',$6,'2026-08-02','separated','人工积分审核测试规则')`,[id.policy,id.tenant,id.store,id.requester,id.reviewer,id.third])
  await app.register(async a=>registerManualPointsRoutes(a,{transactions:runner,ownerGiftAuth,activityContactProtection,resolveStaffContext:()=>ctx()}),{prefix:'/api'});await app.ready()
 })
 afterAll(async()=>{await app.close();await runtime?.end();await pool?.end()})
 const post=(kind:string,payload:object,key=randomUUID())=>app.inject({method:'POST',url:'/api/staff/loyalty/manual-points/'+kind,headers:{'idempotency-key':key},payload})
 async function member(debt=0){const customer=randomUUID(),membership=randomUUID(),account=randomUUID(),memberNo='MBX'+membership.replaceAll('-','').slice(0,16).toUpperCase()
  await pool.query("INSERT INTO mbox.customers(id,tenant_id,store_id,public_id,status) VALUES($1,$2,$3,$4,'active')",[customer,id.tenant,id.store,customer])
  await pool.query("INSERT INTO mbox.customer_memberships(id,tenant_id,store_id,customer_id,member_no,level,status) VALUES($1,$2,$3,$4,$5,'member','active')",[membership,id.tenant,id.store,customer,memberNo])
  await pool.query('INSERT INTO mbox.loyalty_accounts(id,tenant_id,store_id,membership_id,customer_id,pending_recovery_points) VALUES($1,$2,$3,$4,$5,$6)',[account,id.tenant,id.store,membership,customer,debt]);return {customer,membership,account,memberNo}
 }
 async function request(memberNo:string,pointsDelta=10){actor=id.requester;const body={memberNo,pointsDelta,reason:'经核对的人工补发依据'},response=await post('requests',body);expect(response.statusCode).toBe(200);return response.json().data.requestId as string}
 const decision=(requestId:string,decision:'approve'|'reject'='approve')=>({requestId,decision,reason:'复核原会员与补发依据'})
 it('does not credit before review; rejects self-review; commits one ledger under concurrent approvals and retains permanent replay',async()=>{
  const m=await member(),requestId=await request(m.memberNo)
  expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE id=$1',[m.account])).rows[0].available_points).toBe(0)
  const self=await post('decisions',decision(requestId));expect(self.statusCode).toBe(409);expect(self.json().error.code).toBe('MANUAL_POINTS_SELF_APPROVAL')
  const key=randomUUID(),input=decision(requestId)
  const outcomes=await Promise.allSettled([service.decide(ctx(id.reviewer),input,key),service.decide(ctx(id.third),input,randomUUID())]);expect(outcomes.filter(o=>o.status==='fulfilled')).toHaveLength(1)
  const ledger=await pool.query("SELECT points_delta,created_by_employee_id FROM mbox.loyalty_point_ledger WHERE source_id=$1",[requestId]);expect(ledger.rows).toHaveLength(1);expect(ledger.rows[0].points_delta).toBe(10)
  if(outcomes[0].status==='fulfilled')expect((await service.decide(ctx(id.reviewer),input,key)).replayed).toBe(true)
  expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE id=$1',[m.account])).rows[0].available_points).toBe(10)
 })
 it('binds request replay to employee and payload; rejects revoked replay without duplicating the request',async()=>{
  const m=await member(),input={memberNo:m.memberNo,pointsDelta:5,reason:'原消费以外关怀补偿'},key=randomUUID();actor=id.requester
  const first=await post('requests',input,key);expect(first.statusCode).toBe(200);expect((await post('requests',input,key)).json().meta.replayed).toBe(true)
  expect((await post('requests',{...input,pointsDelta:6},key)).statusCode).toBe(409)
  actor=id.reviewer;expect((await post('requests',input,key)).statusCode).toBe(409)
  await pool.query("UPDATE mbox.employee_roles SET ends_at=clock_timestamp()-interval '1 second' WHERE employee_id=$1",[id.requester]);actor=id.requester
  expect((await post('requests',input,key)).statusCode).toBe(403)
  await pool.query('UPDATE mbox.employee_roles SET ends_at=NULL WHERE employee_id=$1',[id.requester])
 })
 it('uses approved amount authority and permits rejection without credit',async()=>{
  const m=await member(),requestId=await request(m.memberNo,101);actor=id.reviewer
  const result=await post('decisions',decision(requestId));expect(result.statusCode).toBe(409);expect(result.json().error.code).toBe('MANUAL_POINTS_LIMIT')
  expect((await post('decisions',decision(requestId,'reject'))).json().data.status).toBe('rejected')
  expect((await pool.query('SELECT count(*)::int AS n FROM mbox.loyalty_point_ledger WHERE source_id=$1',[requestId])).rows[0].n).toBe(0)
 })
 it('repays old debt first and reports the actual available delta with the original policy expiry',async()=>{
  const m=await member(4),requestId=await request(m.memberNo,10);actor=id.reviewer
  const r=await post('decisions',decision(requestId));expect(r.statusCode).toBe(200);expect(r.json().data).toMatchObject({pointsDelta:10,availableDelta:6,balance:6,pendingRecoveryPoints:0})
  const lots=await pool.query('SELECT original_points,remaining_points,expires_at IS NOT NULL AS expires FROM mbox.loyalty_point_lots WHERE membership_id=$1',[m.membership]);expect(lots.rows).toEqual([{original_points:6,remaining_points:6,expires:true}])
  const board=await app.inject('/api/staff/loyalty/manual-points');expect(board.statusCode).toBe(200);expect(board.headers['cache-control']).toContain('no-store');expect(board.json().data.items.find((r:{id:string})=>r.id===requestId)).toMatchObject({status:'approved',availableDelta:6})
 })
 it('deducts only existing lots and rolls back an insufficient debit',async()=>{
  const m=await member(),credit=await request(m.memberNo,10);actor=id.reviewer;expect((await post('decisions',decision(credit))).statusCode).toBe(200)
  actor=id.requester;expect((await post('requests',{memberNo:m.memberNo,pointsDelta:-11,reason:'超额扣减申请预检'})).json().error.code).toBe('MANUAL_POINTS_BALANCE')
  const pendingLarge=await request(m.memberNo,-8)
  const valid=await request(m.memberNo,-4);actor=id.reviewer;expect((await post('decisions',decision(valid))).json().data).toMatchObject({balance:6,availableDelta:-4})
  expect((await post('decisions',decision(pendingLarge))).json().error.code).toBe('MANUAL_POINTS_BALANCE')
 })
 it('requires an active member, validates strict bodies and isolates another store',async()=>{
  actor=id.requester;expect((await post('requests',{memberNo:'missing',pointsDelta:3,reason:'有效申请原因'})).json().error.code).toBe('MANUAL_POINTS_MEMBER')
  expect((await post('requests',{memberNo:'x',pointsDelta:0,reason:'有效申请原因'})).statusCode).toBe(400)
  expect((await post('requests',{memberNo:'x',pointsDelta:3,reason:'有效申请原因',approved:true})).statusCode).toBe(400)
  const foreign=await runner.run({tenantId:randomUUID(),storeId:randomUUID()},tx=>tx.query('SELECT id FROM mbox.loyalty_manual_requests'));expect(foreign.rowCount).toBe(0)
 })
 it('prevents mutation or deletion of the original request by the runtime role',async()=>{
  await expect(runner.run(scope,tx=>tx.query('UPDATE mbox.loyalty_manual_requests SET points_delta=99'))).rejects.toMatchObject({code:'42501'})
  await expect(runner.run(scope,tx=>tx.query('DELETE FROM mbox.loyalty_manual_receipts'))).rejects.toMatchObject({code:'42501'})
 })
 it('enforces independent review even on direct inserts and rolls back a failure after ledger creation',async()=>{
  const m=await member(),requestId=await request(m.memberNo),input=decision(requestId),key=randomUUID()
  await expect(runner.run(scope,tx=>tx.query("INSERT INTO mbox.loyalty_manual_decisions(tenant_id,store_id,request_id,decision,decided_by_employee_id,reason) VALUES($1,$2,$3,'rejected',$4,'不能自行驳回审核')",[id.tenant,id.store,requestId,id.requester]))).rejects.toMatchObject({code:'23514'})
  const faulty=new ManualPointsService({run:(s,work,options)=>runner.run(s,tx=>work({...tx,query:(sql,values)=>{if(sql.startsWith('INSERT INTO mbox.loyalty_manual_receipts'))throw new Error('injected receipt failure');return tx.query(sql,values)}}),options)})
  await expect(faulty.decide(ctx(id.reviewer),input,key)).rejects.toThrow('injected receipt failure')
  expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE id=$1',[m.account])).rows[0].available_points).toBe(0)
  expect((await pool.query('SELECT count(*)::int AS n FROM mbox.loyalty_point_ledger WHERE source_id=$1',[requestId])).rows[0].n).toBe(0)
  expect((await service.decide(ctx(id.reviewer),input,key)).value.balance).toBe(10)
 })
 it('fails closed on missing authority, paused accrual and a deactivated member',async()=>{
  const m=await member(),requestId=await request(m.memberNo);actor=id.reviewer
  await pool.query("UPDATE mbox.role_approval_limits SET enabled=false WHERE tenant_id=$1 AND approval_code='loyalty.adjust.manual'",[id.tenant])
  expect((await post('decisions',decision(requestId))).json().error.code).toBe('MANUAL_POINTS_LIMIT')
  await pool.query("UPDATE mbox.role_approval_limits SET enabled=true WHERE tenant_id=$1 AND approval_code='loyalty.adjust.manual'",[id.tenant])
  const controls=new LoyaltyOperationalControlService(runner,new NormalizedCommandExecutor(runner))
  await controls.set(ctx(),{capability:'points_accrual',operation:'pause',reason:'隔离应急暂停测试',reviewAt:null,expectedVersion:0,idempotencyKey:randomUUID()})
  expect((await post('decisions',decision(requestId))).json().error.code).toBe('MANUAL_POINTS_PAUSED')
  actor=id.requester;expect((await post('requests',{memberNo:m.memberNo,pointsDelta:5,reason:'暂停期间新申请'})).json().error.code).toBe('MANUAL_POINTS_PAUSED')
  await controls.set(ctx(id.reviewer),{capability:'points_accrual',operation:'resume',reason:'隔离应急恢复测试',reviewAt:null,expectedVersion:1,idempotencyKey:randomUUID()})
  await pool.query("UPDATE mbox.customer_memberships SET status='suspended' WHERE id=$1",[m.membership]);actor=id.reviewer
  expect((await post('decisions',decision(requestId))).json().error.code).toBe('MANUAL_POINTS_MEMBER')
  expect((await post('decisions',decision(requestId,'reject'))).json().data.status).toBe('rejected')
 })
 it('does not approve an old request under newly published points rules',async()=>{
  const m=await member(),requestId=await request(m.memberNo)
  const next=randomUUID(),effective=new Date().toISOString()
  const publisher=await pool.connect()
  try{
  await publisher.query('BEGIN');await publisher.query('SET CONSTRAINTS mbox.loyalty_policy_versions_no_published_overlap_excl DEFERRED')
  await publisher.query(`INSERT INTO mbox.loyalty_policy_versions(id,tenant_id,store_id,policy_code,version,status,points_numerator,points_denominator_minor,growth_numerator,growth_denominator_minor,rounding_mode,points_validity_months,effective_from,drafted_by_employee_id,approved_by_employee_id,approved_at,published_by_employee_id,published_at,publication_mode,reason)
   SELECT $1,tenant_id,store_id,policy_code,2,status,points_numerator,points_denominator_minor,growth_numerator,growth_denominator_minor,rounding_mode,12,$2,drafted_by_employee_id,approved_by_employee_id,approved_at,published_by_employee_id,clock_timestamp(),publication_mode,'隔离新版有效期规则' FROM mbox.loyalty_policy_versions WHERE id=$3`,[next,effective,id.policy])
  await publisher.query('UPDATE mbox.loyalty_policy_versions SET effective_until=$2 WHERE id=$1',[id.policy,effective])
  await publisher.query('COMMIT')
  }catch(e){await publisher.query('ROLLBACK');throw e}finally{publisher.release()}
  actor=id.reviewer;const rejected=await post('decisions',decision(requestId))
  expect(rejected.json().error).toMatchObject({code:'MANUAL_POINTS_POLICY_CHANGED',commitDisposition:'not_committed'})
  expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE id=$1',[m.account])).rows[0].available_points).toBe(0)
 })
 const giftPost=(input:object,key=randomUUID())=>post('owner-gifts',{password:testPassword,...input},key)
 const ownerRole=randomUUID()
 async function assignOwner(){
  await pool.query("INSERT INTO mbox.roles(id,tenant_id,store_id,code,name) VALUES($1,$2,$3,'OWNER','Test owner') ON CONFLICT DO NOTHING",[ownerRole,id.tenant,id.store])
  await pool.query("INSERT INTO mbox.employee_roles(tenant_id,store_id,employee_id,role_id,starts_at) VALUES($1,$2,$3,$4,clock_timestamp()-interval '1 hour') ON CONFLICT DO NOTHING",[id.tenant,id.store,id.third,ownerRole])
  actor=id.third
 }
 it('issues one owner gift under concurrent retries, with an immutable receipt, audit, expiry and no approval',async()=>{
  await assignOwner()
  const m=await member(),key=randomUUID(),input={memberNo:m.memberNo,pointsDelta:500,reason:'会员关怀赠分'}
  expect((await post('owner-gifts',input,key)).statusCode).toBe(400)
  expect((await giftPost({...input,password:'9999999'},key)).json().error.code).toBe('MANUAL_POINTS_GIFT_PASSWORD')
  await expect(new ManualPointsService(runner).gift(ctx(),input,key,testPassword)).rejects.toMatchObject({code:'MANUAL_POINTS_GIFT_DISABLED'})
  const responses=await Promise.all([giftPost(input,key),giftPost(input,key)])
  expect(responses.map(r=>r.statusCode)).toEqual([200,200])
  expect(responses.map(r=>r.json().meta.replayed).sort()).toEqual([false,true])
  expect((await giftPost({...input,password:'9999999'},key)).json().error.code).toBe('MANUAL_POINTS_GIFT_PASSWORD')
  expect(JSON.stringify(responses[0].json())).not.toContain(testPassword)
  const gift=responses[0].json().data
  expect(gift).toMatchObject({status:'gifted',pointsDelta:500,availableDelta:500,balance:500,pendingRecoveryPoints:0})
  expect((await post('requests',input,key)).statusCode).toBe(409)
  expect((await giftPost({...input,pointsDelta:499},key)).statusCode).toBe(409)
  expect((await pool.query('SELECT available_points,growth_value FROM mbox.loyalty_accounts WHERE id=$1',[m.account])).rows).toEqual([{available_points:500,growth_value:0}])
  expect((await pool.query('SELECT remaining_points,expires_at IS NOT NULL AS expires FROM mbox.loyalty_point_lots WHERE membership_id=$1',[m.membership])).rows).toEqual([{remaining_points:500,expires:true}])
  expect((await pool.query('SELECT id,reason,created_by_employee_id FROM mbox.loyalty_point_ledger WHERE membership_id=$1',[m.membership])).rows).toEqual([{id:gift.requestId,reason:input.reason,created_by_employee_id:id.third}])
  expect((await pool.query("SELECT actor_employee_id,reason FROM mbox.audit_events WHERE action='loyalty.manual.gifted' AND object_id=$1",[gift.requestId])).rows).toEqual([{actor_employee_id:id.third,reason:input.reason}])
  expect((await pool.query('SELECT 1 FROM mbox.loyalty_manual_requests WHERE membership_id=$1',[m.membership])).rows).toHaveLength(0)
  const history=await service.list(ctx())
  expect(history.items.filter(r=>r.memberNo===m.memberNo)).toEqual([expect.objectContaining({id:gift.requestId,status:'gifted',requestedBy:id.third,availableDelta:500,deciderName:null})])
  actor=id.reviewer
  expect((await post('decisions',decision(gift.requestId))).json().error.code).toBe('MANUAL_POINTS_NOT_FOUND')
  expect((await giftPost(input)).statusCode).toBe(403)
  expect((await giftPost({...input,roleCodes:['OWNER']})).statusCode).toBe(400)
  await pool.query("UPDATE mbox.employee_roles SET ends_at=clock_timestamp()-interval '1 second' WHERE employee_id=$1 AND role_id=$2",[id.third,ownerRole])
  actor=id.third
  expect((await giftPost(input,key)).statusCode).toBe(403)
  await pool.query('UPDATE mbox.employee_roles SET ends_at=NULL WHERE employee_id=$1 AND role_id=$2',[id.third,ownerRole])
 })
 it('only allows positive owner gifts within the limit, honors pause, debt and membership status and rolls back failed receipts',async()=>{
  await assignOwner()
  const m=await member(4),input={memberNo:m.memberNo,pointsDelta:10,reason:'会员关怀赠分'}
  for(const pointsDelta of [0,-1,1.5,501])expect((await giftPost({...input,pointsDelta})).statusCode).toBe(400)
  expect((await giftPost({...input,reason:' '})).statusCode).toBe(400)
  expect((await giftPost({...input,memberNo:'missing'})).json().error.code).toBe('MANUAL_POINTS_MEMBER')
  const controls=new LoyaltyOperationalControlService(runner,new NormalizedCommandExecutor(runner))
  const state=await runner.run(scope,tx=>new LoyaltyOperationalControlRepository(tx).state('points_accrual'))
  await controls.set(ctx(),{capability:'points_accrual',operation:'pause',reason:'隔离赠分暂停测试',reviewAt:null,expectedVersion:state.version,idempotencyKey:randomUUID()})
  expect((await giftPost(input)).json().error.code).toBe('MANUAL_POINTS_PAUSED')
  await controls.set(ctx(id.reviewer),{capability:'points_accrual',operation:'resume',reason:'隔离赠分恢复测试',reviewAt:null,expectedVersion:state.version+1,idempotencyKey:randomUUID()})
  const faulty=new ManualPointsService({run:(s,work,options)=>runner.run(s,tx=>work({...tx,query:(sql,values)=>{if(sql.startsWith('INSERT INTO mbox.loyalty_manual_receipts'))throw new Error('gift receipt failure');return tx.query(sql,values)}}),options)},ownerGiftAuth)
  await expect(faulty.gift(ctx(),input,randomUUID(),testPassword)).rejects.toThrow('gift receipt failure')
  expect((await pool.query('SELECT 1 FROM mbox.loyalty_point_ledger WHERE membership_id=$1',[m.membership])).rows).toHaveLength(0)
  expect((await giftPost(input)).json().data).toMatchObject({status:'gifted',availableDelta:6,balance:6,pendingRecoveryPoints:0})
  await pool.query("UPDATE mbox.customer_memberships SET status='suspended' WHERE id=$1",[m.membership])
  expect((await giftPost(input)).json().error.code).toBe('MANUAL_POINTS_MEMBER')
 })
 const deductPost=(input:object,key=randomUUID())=>post('owner-deductions',{password:testPassword,...input},key)
 it('deducts once with an owner password, consuming existing lots and recording a separate audit and receipt',async()=>{
  await assignOwner()
  const m=await member(),key=randomUUID(),input={memberNo:m.memberNo,pointsDelta:-500,reason:'重复入账纠正'}
  for(const amount of [205,300])expect((await giftPost({...input,pointsDelta:amount})).statusCode).toBe(200)
  expect((await service.list(ctx())).ownerDeductionEnabled).toBe(true)
  const responses=await Promise.all([deductPost(input,key),deductPost(input,key)])
  expect(responses.map(r=>r.statusCode)).toEqual([200,200])
  expect(responses.map(r=>r.json().meta.replayed).sort()).toEqual([false,true])
  const debit=responses[0].json().data
  expect(debit).toMatchObject({status:'deducted',pointsDelta:-500,availableDelta:-500,balance:5,pendingRecoveryPoints:0})
  expect((await deductPost({...input,password:'9999999'},key)).json().error.code).toBe('MANUAL_POINTS_GIFT_PASSWORD')
  expect((await deductPost({...input,pointsDelta:-1},key)).json().error.code).toBe('IDEMPOTENCY_CONFLICT')
  expect((await post('requests',input,key)).statusCode).toBe(409)
  expect((await giftPost({...input,pointsDelta:500},key)).statusCode).toBe(409)
  expect((await pool.query('SELECT available_points,growth_value FROM mbox.loyalty_accounts WHERE id=$1',[m.account])).rows).toEqual([{available_points:5,growth_value:0}])
  expect((await pool.query('SELECT remaining_points FROM mbox.loyalty_point_lots WHERE membership_id=$1 ORDER BY expires_at',[m.membership])).rows).toEqual([{remaining_points:0},{remaining_points:5}])
  expect((await pool.query("SELECT id,reason,created_by_employee_id,expires_at FROM mbox.loyalty_point_ledger WHERE membership_id=$1 AND points_delta<0",[m.membership])).rows).toEqual([{id:debit.requestId,reason:input.reason,created_by_employee_id:id.third,expires_at:null}])
  const audit=await pool.query("SELECT actor_employee_id,reason,after_snapshot FROM mbox.audit_events WHERE action='loyalty.manual.deducted' AND object_id=$1",[debit.requestId])
  expect(audit.rows).toEqual([{actor_employee_id:id.third,reason:input.reason,after_snapshot:debit}])
  const saved=await pool.query('SELECT result FROM mbox.loyalty_manual_receipts WHERE idempotency_key=$1',[key])
  expect(saved.rows).toEqual([{result:debit}])
  expect(JSON.stringify([debit,audit.rows,saved.rows])).not.toMatch(/password|0123456/i)
  expect((await service.list(ctx())).items.filter(r=>r.id===debit.requestId)).toEqual([expect.objectContaining({status:'deducted',requestedBy:id.third,availableDelta:-500,deciderName:null})])
  expect((await pool.query('SELECT 1 FROM mbox.loyalty_manual_requests WHERE membership_id=$1',[m.membership])).rowCount).toBe(0)
  actor=id.reviewer
  expect((await service.list(ctx())).ownerDeductionEnabled).toBe(false)
  expect((await deductPost(input,key)).statusCode).toBe(403)
  expect((await post('decisions',decision(debit.requestId))).json().error.code).toBe('MANUAL_POINTS_NOT_FOUND')
 })
 it('requires a current owner, valid password, eligible member, exact negative integer and enough points',async()=>{
  await assignOwner()
  const m=await member(),input={memberNo:m.memberNo,pointsDelta:-1,reason:'纠正错发积分'}
  expect((await giftPost({...input,pointsDelta:5})).statusCode).toBe(200)
  expect((await post('owner-deductions',input)).statusCode).toBe(400)
  expect((await deductPost({...input,password:'9999999'})).json().error.code).toBe('MANUAL_POINTS_GIFT_PASSWORD')
  await expect(new ManualPointsService(runner).deduct(ctx(),input,randomUUID(),testPassword)).rejects.toMatchObject({code:'MANUAL_POINTS_GIFT_DISABLED'})
  for(const pointsDelta of [0,1,-1.5,-501])expect((await deductPost({...input,pointsDelta})).statusCode).toBe(400)
  expect((await deductPost({...input,reason:'  '})).statusCode).toBe(400)
  expect((await deductPost({...input,roleCodes:['OWNER']})).statusCode).toBe(400)
  expect((await deductPost({...input,pointsDelta:-6})).json().error).toMatchObject({code:'MANUAL_POINTS_BALANCE',commitDisposition:'not_committed'})
  await pool.query("UPDATE mbox.employee_roles SET ends_at=clock_timestamp()-interval '1 second' WHERE employee_id=$1 AND role_id=$2",[id.third,ownerRole])
  try{expect((await deductPost(input)).statusCode).toBe(403)}
  finally{await pool.query('UPDATE mbox.employee_roles SET ends_at=NULL WHERE employee_id=$1 AND role_id=$2',[id.third,ownerRole])}
  await pool.query("UPDATE mbox.customer_memberships SET status='suspended' WHERE id=$1",[m.membership])
  expect((await deductPost(input)).json().error.code).toBe('MANUAL_POINTS_MEMBER')
  expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE id=$1',[m.account])).rows[0].available_points).toBe(5)
 })
 it('does not partially debit when the account still counts an expired lot',async()=>{
  await assignOwner()
  const m=await member(),input={memberNo:m.memberNo,pointsDelta:-4,reason:'调整会员积分'}
  for(const amount of [2,3])expect((await giftPost({...input,pointsDelta:amount})).statusCode).toBe(200)
  await pool.query("UPDATE mbox.loyalty_point_lots SET available_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE membership_id=$1 AND original_points=3",[m.membership])
  expect((await deductPost(input)).json().error).toMatchObject({code:'MANUAL_POINTS_BALANCE',commitDisposition:'not_committed'})
  expect((await pool.query('SELECT remaining_points FROM mbox.loyalty_point_lots WHERE membership_id=$1 ORDER BY original_points',[m.membership])).rows).toEqual([{remaining_points:2},{remaining_points:3}])
  expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE id=$1',[m.account])).rows[0].available_points).toBe(5)
  expect((await pool.query('SELECT 1 FROM mbox.loyalty_point_ledger WHERE membership_id=$1 AND points_delta<0',[m.membership])).rowCount).toBe(0)
 })
 it('rolls back a failed receipt and serializes competing debits without overdrawing',async()=>{
  await assignOwner()
  const m=await member(),input={memberNo:m.memberNo,pointsDelta:-4,reason:'核对错误积分'}
  expect((await giftPost({...input,pointsDelta:5})).statusCode).toBe(200)
  const faulty=new ManualPointsService({run:(s,work,options)=>runner.run(s,tx=>work({...tx,query:(sql,values)=>{if(sql.startsWith('INSERT INTO mbox.loyalty_manual_receipts'))throw new Error('receipt failure');return tx.query(sql,values)}}),options)},ownerGiftAuth)
  await expect(faulty.deduct(ctx(),input,randomUUID(),testPassword)).rejects.toThrow('receipt failure')
  const results=await Promise.all([deductPost(input),deductPost(input)])
  expect(results.map(r=>r.statusCode).sort()).toEqual([200,409])
  expect(results.find(r=>r.statusCode===409)?.json().error.code).toBe('MANUAL_POINTS_BALANCE')
  expect((await pool.query('SELECT remaining_points FROM mbox.loyalty_point_lots WHERE membership_id=$1',[m.membership])).rows).toEqual([{remaining_points:1}])
  expect((await deductPost({...input,pointsDelta:-1})).json().data).toMatchObject({balance:0,pendingRecoveryPoints:0})
 })
 it('rate limits incorrect passwords without crediting a member',async()=>{
  await assignOwner()
  const m=await member(),body={memberNo:m.memberNo,pointsDelta:1,reason:'测试密码限速'}
  const limiter=new PostgresStaffLoginRateLimiter(runner,randomUUID())
  const isolated=new ManualPointsService(runner,{...ownerGiftAuth,limiter})
  for(let i=0;i<8;i++)await expect(isolated.gift(ctx(),body,randomUUID(),'9999999')).rejects.toMatchObject({code:'MANUAL_POINTS_GIFT_PASSWORD'})
  await expect(isolated.deduct(ctx(),{...body,pointsDelta:-1},randomUUID(),testPassword)).rejects.toMatchObject({name:'StaffLoginRateLimitError'})
  await expect(isolated.gift(ctx(),body,randomUUID(),testPassword)).rejects.toMatchObject({name:'StaffLoginRateLimitError'})
  expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE id=$1',[m.account])).rows[0].available_points).toBe(0)
 })
 it('shows repeated direct adjustments without automatically changing the per-request threshold',async()=>{
  const m=await member()
  await assignOwner()
  for(const pointsDelta of [1,499,500])expect((await giftPost({memberNo:m.memberNo,pointsDelta,reason:'多笔同向调整核对'})).statusCode).toBe(200)
  const rows=(await service.list(ctx())).items.filter(r=>r.memberNo===m.memberNo)
  expect(rows[0]).toMatchObject({recentDirectPoints:1000,status:'gifted'})
  expect(rows[0]?.ledgerEntryId).toBe(rows[0]?.id)
 })
 it('blocks owner requests instead of falling back when the review gate or definition is missing',async()=>{
  const m=await member()
  await assignOwner()
  const body={memberNo:m.memberNo,pointsDelta:501,reason:'缺少收银复核配置'}
  vi.stubEnv('MBOX_OWNER_CASHIER_REVIEW','0')
  expect((await post('requests',body)).json().error.code).toBe('MANUAL_POINTS_REVIEW_DISABLED')
  vi.stubEnv('MBOX_OWNER_CASHIER_REVIEW','1')
  expect((await post('requests',body)).json().error.code).toBe('MANUAL_POINTS_REVIEW_CONFIGURATION')
  expect((await pool.query('SELECT id FROM mbox.loyalty_manual_requests WHERE membership_id=$1',[m.membership])).rowCount).toBe(0)
  vi.unstubAllEnvs()
 })
 it('scopes 501..1,000,000 owner adjustments to an independent cashier, including deductions and retries',async()=>{
  vi.stubEnv('MBOX_OWNER_CASHIER_REVIEW','1')
  const cashier=randomUUID(),role=randomUUID(),m=await member()
  await pool.query("INSERT INTO mbox.employees(id,tenant_id,store_id,employee_code,display_name,status) VALUES($1::uuid,$2,$3,$1::text,'Synthetic cashier','active')",[cashier,id.tenant,id.store])
  await pool.query("INSERT INTO mbox.roles(id,tenant_id,store_id,code,name) VALUES($1,$2,$3,'CASHIER','Cashier')",[role,id.tenant,id.store])
  await pool.query("INSERT INTO mbox.employee_roles(tenant_id,store_id,employee_id,role_id,starts_at) VALUES($1,$2,$3,$4,clock_timestamp()-interval '1 hour')",[id.tenant,id.store,cashier,role])
  await pool.query("INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name,category) VALUES($1,$2,'loyalty.owner.review','Owner review','finance')",[id.tenant,id.store])
  await pool.query("INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id) SELECT $1,$2,$3,id FROM mbox.staff_permission_definitions WHERE tenant_id=$1 AND store_id=$2 AND code='loyalty.owner.review'",[id.tenant,id.store,role])
  const other=await request(m.memberNo,501)
  await assignOwner()
  const submit=async(pointsDelta:number)=>post('requests',{memberNo:m.memberNo,pointsDelta,reason:'现场核对会员凭证'})
  for(const invalid of [1000001,-1000001,0,1.5])expect((await submit(invalid)).statusCode).toBe(400)
  await pool.query("UPDATE mbox.roles SET status='inactive' WHERE id=$1",[role])
  expect((await submit(501)).json().error.code).toBe('MANUAL_POINTS_REVIEW_CONFIGURATION')
  await pool.query("UPDATE mbox.roles SET status='active' WHERE id=$1",[role])
  const small=(await submit(500)).json().data.requestId
  const add=(await submit(1000000)).json().data.requestId
  expect((await post('decisions',decision(add))).json().error.code).toBe('MANUAL_POINTS_SELF_APPROVAL')
  actor=id.reviewer
  expect((await post('decisions',decision(add,'reject'))).statusCode).toBe(403)
  actor=cashier
  expect((await submit(501)).statusCode).toBe(403)
  const board=await service.list(ctx())
  expect(board.items.map(r=>r.id)).toContain(add)
  expect(board.items.every(r=>r.ownerReview)).toBe(true)
  for(const key of [small,other])expect((await post('decisions',decision(key))).statusCode).toBe(403)
  const retry=randomUUID(),pair=await Promise.all([post('decisions',decision(add),retry),post('decisions',decision(add),retry)])
  for(const res of pair)expect(res.json().data).toMatchObject({balance:1000000,status:'approved'})
  actor=id.third
  const full=(await submit(-1000000)).json().data.requestId
  const minus=(await submit(-501)).json().data.requestId
  const reject=(await submit(-700)).json().data.requestId
  actor=cashier
  expect((await post('decisions',decision(full,'reject'))).json().data.status).toBe('rejected')
  expect((await post('decisions',decision(reject,'reject'))).json().data.status).toBe('rejected')
  expect((await post('decisions',decision(minus))).json().data).toMatchObject({balance:999499,status:'approved'})
  expect((await pool.query('SELECT points_delta FROM mbox.loyalty_point_ledger WHERE membership_id=$1 ORDER BY points_delta',[m.membership])).rows).toEqual([{points_delta:-501},{points_delta:1000000}])
  actor=id.third
  expect((await submit(-1000000)).json().error.code).toBe('MANUAL_POINTS_BALANCE')
  const overdraw=(await submit(-999499)).json().data.requestId
  const secondDebit=(await submit(-501)).json().data.requestId
  expect((await service.decide(ctx(cashier),decision(secondDebit),randomUUID())).value).toMatchObject({balance:998998,status:'approved'})
  await expect(service.decide(ctx(cashier),decision(overdraw),randomUUID())).rejects.toMatchObject({code:'MANUAL_POINTS_BALANCE'})
  expect((await service.list(ctx(cashier))).items.find(x=>x.id===overdraw)?.status).toBe('requested')
  const compete=(await submit(501)).json().data.requestId
  await pool.query("INSERT INTO mbox.employee_roles(tenant_id,store_id,employee_id,role_id,starts_at) VALUES($1,$2,$3,$4,clock_timestamp()-interval '1 hour')",[id.tenant,id.store,id.reviewer,role])
  const competing=await Promise.allSettled([service.decide(ctx(cashier),decision(compete),randomUUID()),
     service.decide(ctx(id.reviewer),decision(compete,'reject'),randomUUID())])
  expect(competing.filter(x=>x.status==='fulfilled')).toHaveLength(1)
  expect((await pool.query('SELECT 1 FROM mbox.loyalty_manual_decisions WHERE request_id=$1',[compete])).rowCount).toBe(1)
  await pool.query("UPDATE mbox.employee_roles SET ends_at=clock_timestamp()-interval '1 second' WHERE employee_id=$1 AND role_id=$2",[cashier,role])
  await expect(service.decide(ctx(cashier),decision(add),retry)).rejects.toThrow()
  vi.stubEnv('MBOX_OWNER_CASHIER_REVIEW','0')
  expect((await submit(501)).json().error.code).toBe('MANUAL_POINTS_REVIEW_DISABLED')
  await expect(service.decide(ctx(cashier),decision(overdraw,'reject'),randomUUID())).rejects.toThrow()
  expect((await service.decide(ctx(id.reviewer),decision(overdraw,'reject'),randomUUID())).value.status).toBe('rejected')
  vi.unstubAllEnvs()
 })
 it('supports phone lookup, rejects ambiguous phones, and deducts valid table_ticket lots while keeping ticket_hold and expired lots non-deductible',async()=>{
  async function scopedFixture(work:(tx:import('pg').PoolClient)=>Promise<void>){
   const tx=await pool.connect()
   try{
    await tx.query('BEGIN')
    await tx.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.store_id',$2,true)",[id.tenant,id.store])
    await work(tx)
    await tx.query('COMMIT')
   }catch(error){await tx.query('ROLLBACK');throw error}
   finally{tx.release()}
  }
  vi.stubEnv('MBOX_OWNER_CASHIER_REVIEW','1')
  const m=await member(),phone='13800138901',protectedPhone=activityContactProtection.protectPhone('+86'+phone)
  await scopedFixture(async tx=>{await tx.query("INSERT INTO mbox.customer_verified_contacts(tenant_id,store_id,customer_id,contact_type,contact_hash,encrypted_value,encryption_key_version,contact_encryption_key_id,masked_value,verification_source,verified_by_customer_id,provider_reference_sha256,verified_at) VALUES($1,$2,$3,'phone',$4,$5,1,$6,$7,'wechat_phone_authorization',$3,md5($3::uuid::text)||md5($3::uuid::text),clock_timestamp())",[id.tenant,id.store,m.customer,protectedPhone.contactHash,protectedPhone.encryptedValue,protectedPhone.encryptionKeyId,protectedPhone.maskedValue])})
  // Seed valid table_ticket lot (600), held ticket_hold lot (200), and expired table_ticket lot (100), account balance = 900
  await pool.query('UPDATE mbox.loyalty_accounts SET available_points=900 WHERE id=$1',[m.account])
  await pool.query('UPDATE mbox.customer_memberships SET points_balance=900 WHERE id=$1',[m.membership])
  const seedLot=async(pts:number,status='available',expired=false)=>{
   const source=randomUUID()
   const ledger=(await pool.query("INSERT INTO mbox.loyalty_point_ledger(tenant_id,store_id,membership_id,customer_id,entry_type,points_delta,balance_after,source_type,source_id,reason,idempotency_key) VALUES($1,$2,$3,$4,'earn',$5,900,'activity',$6,'购票赠分测试',$7) RETURNING id",[id.tenant,id.store,m.membership,m.customer,pts,source,'table-ticket:'+source])).rows[0].id as string
   await pool.query("INSERT INTO mbox.loyalty_point_lots(tenant_id,store_id,membership_id,customer_id,source_ledger_entry_id,source_type,source_id,original_points,remaining_points,status,available_at,expires_at) VALUES($1,$2,$3,$4,$5,'table_ticket',$6,$7,$7,$8,clock_timestamp()+CASE WHEN $9::boolean THEN interval '-40 days' ELSE interval '-1 minute' END,clock_timestamp()+CASE WHEN $9::boolean THEN interval '-1 day' ELSE interval '30 days' END)",[id.tenant,id.store,m.membership,m.customer,ledger,source,pts,status,expired])
  }
  await seedLot(600)
  await seedLot(200,'ticket_hold')
  await seedLot(100,'available',true)
  actor=id.third
  const lookup=await app.inject({method:'POST',url:'/api/staff/loyalty/manual-points/member-lookup',payload:{memberNo:phone}})
  expect(lookup.statusCode).toBe(200)
  expect(lookup.json().data).toEqual({memberNo:m.memberNo,phoneTail:'8901',availablePoints:900,deductiblePoints:600})
  // Requesting 700 fails pre-check because only 600 are in valid available lots (ticket_hold and expired excluded)
  expect((await post('requests',{memberNo:phone,pointsDelta:-700,reason:'超出可扣有效批次'})).json().error.code).toBe('MANUAL_POINTS_BALANCE')
  // Direct owner deduction of 50 by phone consumes from valid table_ticket lot
  const direct=await app.inject({method:'POST',url:'/api/staff/loyalty/manual-points/owner-deductions',headers:{'idempotency-key':randomUUID()},payload:{password:testPassword,memberNo:phone,pointsDelta:-50,reason:'手机号直接扣购票赠分'}})
  expect(direct.statusCode).toBe(200)
  expect(direct.json().data).toMatchObject({status:'deducted',balance:850,availableDelta:-50})
  // Large (>500) owner deduction by phone -> cashier approval consumes remaining 550 from valid table_ticket lot
  const largeReq=await post('requests',{memberNo:phone,pointsDelta:-550,reason:'手机号大额扣购票赠分'})
  expect(largeReq.statusCode).toBe(200)
  actor=id.reviewer
  const approved=await post('decisions',decision(largeReq.json().data.requestId))
  expect(approved.statusCode).toBe(200)
  expect(approved.json().data).toMatchObject({status:'approved',balance:300,availableDelta:-550})
  // Ambiguous phone matching two members is rejected cleanly with 409 MANUAL_POINTS_MEMBER
  const m2=await member()
  await scopedFixture(async tx=>{await tx.query("INSERT INTO mbox.customer_verified_contacts(tenant_id,store_id,customer_id,contact_type,contact_hash,encrypted_value,encryption_key_version,contact_encryption_key_id,masked_value,verification_source,verified_by_customer_id,provider_reference_sha256,verified_at) VALUES($1,$2,$3,'phone',$4,$5,1,$6,$7,'wechat_phone_authorization',$3,md5($3::uuid::text)||md5($3::uuid::text),clock_timestamp())",[id.tenant,id.store,m2.customer,protectedPhone.contactHash,protectedPhone.encryptedValue,protectedPhone.encryptionKeyId,protectedPhone.maskedValue])})
  actor=id.third
  const dup=await app.inject({method:'POST',url:'/api/staff/loyalty/manual-points/member-lookup',payload:{memberNo:phone}})
  expect(dup.statusCode).toBe(409)
  expect(dup.json().error.code).toBe('MANUAL_POINTS_MEMBER')
  vi.unstubAllEnvs()
 })
})
