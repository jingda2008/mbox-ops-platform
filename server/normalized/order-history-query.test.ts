import {randomUUID} from 'node:crypto'
import {Pool} from 'pg'
import {afterAll,beforeAll,describe,it,expect} from 'vitest'
import {runNormalizedMigrations} from '../migrate-normalized.js'
import {readOperatingHistory} from './operating-history-query.js'
import {OperationsQueryService} from './operations-query-service.js'
import {ScopedPostgresTransactionRunner,type PostgresPool} from './transaction-runner.js'
import Fastify from 'fastify'
import {hardwareApiPlugin} from './hardware-api.js'
import {NormalizedCommandExecutor} from './command-executor.js'

const databaseUrl=process.env.TEST_NORMALIZED_DATABASE_URL
const integration=databaseUrl?describe:describe.skip
integration('order history SQL scope and session identity',()=>{
 const scope={tenantId:randomUUID(),storeId:randomUUID()}
 const reader=randomUUID(),manager=randomUUID(),denied=randomUUID()
 let pool:Pool,transactions:ScopedPostgresTransactionRunner
 let currentDate:string,oldDate:string,earliestDate:string
 beforeAll(async()=>{
  await runNormalizedMigrations(databaseUrl!)
  pool=new Pool({connectionString:databaseUrl,max:2})
  transactions=new ScopedPostgresTransactionRunner(pool as unknown as PostgresPool)
  const area=randomUUID(),table=randomUUID(),product=randomUUID()
  await pool.query("INSERT INTO mbox.tenants(id,code,name) VALUES($1,$2,'History test')",[scope.tenantId,`history-${scope.tenantId}`])
  await pool.query("INSERT INTO mbox.stores(id,tenant_id,code,name) VALUES($1,$2,'history','History store')",[scope.storeId,scope.tenantId])
  currentDate=await transactions.run(scope,async tx=>(await tx.query<{date:string}>('SELECT mbox.current_operating_business_date($1,$2)::text AS date',[scope.tenantId,scope.storeId])).rows[0]!.date)
  const previous=(days:number)=>new Date(Date.parse(`${currentDate}T00:00:00Z`)-days*86400000).toISOString().slice(0,10)
  oldDate=previous(9);earliestDate=previous(2)
  for(const [id,code,permission] of [[reader,'READER','order.history.view'],[manager,'MANAGER','order.history.all'],[denied,'DENIED',null]] as const){
   const role=randomUUID()
   await pool.query('INSERT INTO mbox.employees(id,tenant_id,store_id,employee_code,display_name) VALUES($1,$2,$3,$4,$4)',[id,scope.tenantId,scope.storeId,code])
   await pool.query('INSERT INTO mbox.roles(id,tenant_id,store_id,code,name) VALUES($1,$2,$3,$4,$4)',[role,scope.tenantId,scope.storeId,code])
   await pool.query('INSERT INTO mbox.employee_roles(tenant_id,store_id,employee_id,role_id) VALUES($1,$2,$3,$4)',[scope.tenantId,scope.storeId,id,role])
   if(permission)await pool.query('INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id) SELECT $1,$2,$3,id FROM mbox.staff_permission_definitions WHERE tenant_id=$1 AND store_id=$2 AND code=$4',[scope.tenantId,scope.storeId,role,permission])
  }
  await pool.query("INSERT INTO mbox.areas(id,tenant_id,store_id,code,name,area_type) VALUES($1,$2,$3,'TEST','大厅','indoor')",[area,scope.tenantId,scope.storeId])
  await pool.query("INSERT INTO mbox.tables(id,tenant_id,store_id,area_id,code,display_name,capacity) VALUES($1,$2,$3,$4,'W01','W01',4)",[table,scope.tenantId,scope.storeId,area])
  await pool.query("INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,fulfillment_station) VALUES($1,$2,$3,'TEST','测试酒','drink','bar')",[product,scope.tenantId,scope.storeId])
  for(const [index,date,payment] of [[1,oldDate,'paid'],[2,oldDate,'unpaid'],[3,currentDate,'paid']] as const){
   const session=randomUUID(),order=randomUUID()
   await pool.query("INSERT INTO mbox.table_sessions(id,tenant_id,store_id,table_id,public_id,business_date,status,guest_count) VALUES($1,$2,$3,$4,$5,$6,'open',2)",[session,scope.tenantId,scope.storeId,table,`history-session-${index}`,date])
   await pool.query("INSERT INTO mbox.orders(id,tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,subtotal_amount_minor,total_amount_minor,submitted_at) VALUES($1,$2,$3,$4,$5,'staff_assisted','fulfilling',$6,13600,13600,clock_timestamp())",[order,scope.tenantId,scope.storeId,session,`history-order-${index}`,payment])
   await pool.query("INSERT INTO mbox.order_items(tenant_id,store_id,order_id,product_id,quantity,unit_price_minor,total_amount_minor,fulfillment_station,product_snapshot,status) VALUES($1,$2,$3,$4,1,13600,13600,'bar','{\"name\":\"测试酒\"}','submitted')",[scope.tenantId,scope.storeId,order,product])
   if(payment==='paid')await pool.query(`INSERT INTO mbox.payments(tenant_id,store_id,order_id,public_id,provider,method,amount_minor,currency,status,succeeded_at,provider_transaction_id)
     VALUES($1,$2,$3,$4,'cash','cash',13600,'CNY','succeeded',clock_timestamp(),$4)`,[scope.tenantId,scope.storeId,order,`history-payment-${index}`])
   await pool.query("UPDATE mbox.table_sessions SET status='closed',closed_at=clock_timestamp() WHERE id=$1",[session])
  }
 })
 afterAll(async()=>{await pool?.end()})
 const read=(extra:Record<string,unknown>={})=>transactions.run(scope,tx=>readOperatingHistory(tx,{
  businessDate:oldDate,endDate:currentDate,table:'',employee:'',page:0,
  earliestBusinessDate:earliestDate,allowFinancialSummary:false,...extra,
 }),{readOnly:true,isolation:'repeatable-read'})
 it('hides old settled orders but retains old unpaid without exposing store ledger',async()=>{
  const result=await read()
  expect(result.orders.map(order=>order.publicId).sort()).toEqual(['history-order-2','history-order-3'])
  expect(result.receipts).toEqual([])
  expect(result.financialSummaryVisible).toBe(false)
  expect(result.orders[0].items[0].name).toBe('测试酒')
  expect(new Set(result.orders.map(order=>order.tableSessionId)).size).toBe(2)
 })
 it('allows all-history scope and applies amount, status, area and parameterized search',async()=>{
  expect((await read({earliestBusinessDate:null})).orders).toHaveLength(3)
  expect((await read({search:'136.00',area:'大厅',paymentStatus:'paid'})).orders.map(order=>order.publicId)).toEqual(['history-order-3'])
  expect((await read({search:"' OR 1=1 --"})).orders).toEqual([])
 })
 it('keeps older unresolved orders in the current-day view and export',async()=>{
  const result=await read({businessDate:currentDate,exportAll:true})
  expect(result.orders).toHaveLength(2)
  expect(result.hasMore).toBe(false)
 })
 it('shows the actual partial receipt and removes the old order from pending after the remainder is posted',async()=>{
  const rollback=new Error('roll back partial payment fixture')
  await expect(transactions.run(scope,async tx=>{
   const order=(await tx.query<{id:string}>(`
    WITH session AS (
      INSERT INTO mbox.table_sessions(tenant_id,store_id,table_id,public_id,business_date,guest_count)
      SELECT tenant_id,store_id,table_id,'history-partial-session',business_date,2 FROM mbox.table_sessions
      WHERE tenant_id=$1 AND store_id=$2 AND public_id='history-session-2'
      RETURNING id,tenant_id,store_id
    )
    INSERT INTO mbox.orders(tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,subtotal_amount_minor,total_amount_minor,submitted_at)
    SELECT tenant_id,store_id,id,'history-partial-order','staff_assisted','fulfilling','unpaid',13600,13600,clock_timestamp() FROM session
    RETURNING id`,[scope.tenantId,scope.storeId])).rows[0]!
   const capture=(minor:number,reference:string)=>tx.query(`INSERT INTO mbox.payments
    (tenant_id,store_id,order_id,public_id,provider,method,amount_minor,currency,status,succeeded_at,provider_transaction_id)
    VALUES($1,$2,$3,$4,'cash','cash',$5,'CNY','succeeded',clock_timestamp(),$4)`,[scope.tenantId,scope.storeId,order.id,reference,minor])
   await capture(3700,'history-partial-first')
   const filter={businessDate:currentDate,table:'',employee:'',page:0,view:'orders' as const,allowFinancialSummary:false}
   const lookup=()=>readOperatingHistory(tx,filter)
   const partial=await lookup()
   expect(partial.receipts).toEqual([])
   expect(partial.orders.find(row=>row.id===order.id)).toMatchObject({
    payment:{receivedMinor:3700,refundedMinor:0,outstandingMinor:9900},
    attention:{collection:true,refundStatuses:[],stockReturn:false},
   })
   await capture(9900,'history-partial-balance')
   expect((await lookup()).orders.some(row=>row.id===order.id)).toBe(false)
   expect((await readOperatingHistory(tx,{...filter,businessDate:oldDate,strictDates:true})).orders.find(row=>row.id===order.id))
    .toMatchObject({payment:{receivedMinor:13600,outstandingMinor:0},attention:{collection:false}})
   throw rollback
  },{isolation:'repeatable-read'})).rejects.toBe(rollback)
 })
 it('matches the full history reader on a busy first page and retains earlier unsettled orders on page two',async()=>{
  const rollback = new Error('roll back pagination fixture')
  await expect(transactions.run(scope,async tx=>{
   await tx.query(`
    WITH open_session AS (
      INSERT INTO mbox.table_sessions(tenant_id,store_id,table_id,public_id,business_date,guest_count)
      SELECT tenant_id,store_id,table_id,'busy-history-session',business_date,2 FROM mbox.table_sessions
      WHERE tenant_id=$1 AND store_id=$2 AND public_id='history-session-3'
      RETURNING tenant_id,store_id,id
    )
    INSERT INTO mbox.orders(tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,created_at)
    SELECT s.tenant_id,s.store_id,s.id,'busy-history-'||n,'guest_qr','completed','paid',
      transaction_timestamp()+interval '1 minute'+n*interval '1 second'
    FROM open_session s CROSS JOIN generate_series(1,52)n
   `,[scope.tenantId,scope.storeId])
   const filter={businessDate:currentDate,table:'',employee:'',page:0,earliestBusinessDate:earliestDate,allowFinancialSummary:false}
   const full=await readOperatingHistory(tx,{...filter,exportAll:true})
   const first=await readOperatingHistory(tx,filter)
   const second=await readOperatingHistory(tx,{...filter,page:1})
   expect(first.hasMore).toBe(true)
   expect(first.orders).toEqual(full.orders.slice(0,50))
   expect(second.orders).toEqual(full.orders.slice(50))
   expect(second.orders.map(order=>order.publicId)).toContain('history-order-2')
   throw rollback
  },{isolation:'repeatable-read'})).rejects.toBe(rollback)
 })
 it('enforces fresh account permissions and ignores caller-supplied scope overrides',async()=>{
  const service=new OperationsQueryService(transactions)
  const filter={businessDate:oldDate,endDate:currentDate,table:'',employee:'',page:0,earliestBusinessDate:null,allowFinancialSummary:true}
  await expect(service.getOperatingHistory(scope,denied,filter)).rejects.toThrow('查询权限')
  const scoped=await service.getOperatingHistory(scope,reader,filter)
  expect(scoped.receipts).toEqual([])
  expect(scoped.financialSummaryVisible).toBe(false)
  expect((await service.getOperatingHistory(scope,manager,filter)).orders).toHaveLength(3)
 })
 it('requires independent print authority, retains history scope and replays one bill request without duplicating paper jobs',async()=>{
  const app=Fastify()
  await app.register(hardwareApiPlugin,{transactions,commands:new NormalizedCommandExecutor(transactions),
   resolveContext:()=>({scope,employeeId:reader,businessDate:currentDate,capabilities:['order.history.view','order.bill.print']})})
  try{
   const orders=(await pool.query('SELECT id,public_id FROM mbox.orders WHERE tenant_id=$1 AND store_id=$2',[scope.tenantId,scope.storeId])).rows
   const current=orders.find(row=>row.public_id==='history-order-3')!.id
   const old=orders.find(row=>row.public_id==='history-order-1')!.id
   const send=(id:string,key:string)=>app.inject({method:'POST',url:`/hardware/orders/${id}/bill`,payload:{},headers:{'idempotency-key':key}})
   expect((await send(current,'manual-bill-permission-test')).statusCode).toBe(403)
   await pool.query(`INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id)
    SELECT er.tenant_id,er.store_id,er.role_id,p.id FROM mbox.employee_roles er JOIN mbox.staff_permission_definitions p
    ON p.tenant_id=er.tenant_id AND p.store_id=er.store_id AND p.code='order.bill.print'
    WHERE er.tenant_id=$1 AND er.store_id=$2 AND er.employee_id=$3`,[scope.tenantId,scope.storeId,reader])
   expect((await send(old,'manual-bill-old-history-test')).statusCode).toBe(403)
   const device=randomUUID()
   await pool.query("INSERT INTO mbox.devices(id,tenant_id,store_id,code,name,device_type,station_code,connectivity_status) VALUES($1,$2,$3,'HISTORY-PRINT','账单打印机','printer','cashier','offline')",[device,scope.tenantId,scope.storeId])
   await pool.query("INSERT INTO mbox.printer_routes(tenant_id,store_id,code,name,station_code,printer_device_id) VALUES($1,$2,'HISTORY-BILL','账单','cashier',$3)",[scope.tenantId,scope.storeId,device])
   const first=await send(current,'manual-bill-once-test')
   expect(first.statusCode,first.body).toBe(202)
   const again=await send(current,'manual-bill-once-test')
   expect(again.statusCode,again.body).toBe(200)
   expect(again.json().data.jobIds).toEqual(first.json().data.jobIds)
   expect(again.json().replayed).toBe(true)
   const counts=await pool.query('SELECT count(*)::int AS n FROM mbox.print_jobs WHERE tenant_id=$1 AND store_id=$2',[scope.tenantId,scope.storeId])
   expect(counts.rows[0].n).toBe(1)
  }finally{await app.close()}
 })
})
