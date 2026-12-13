import {randomUUID} from 'node:crypto'
import Fastify from 'fastify'
import {Pool} from 'pg'
import {beforeAll,afterAll,describe,expect,it} from 'vitest'
import {runNormalizedMigrations} from '../migrate-normalized.js'
import {ScopedPostgresTransactionRunner} from './transaction-runner.js'
import {saveMenuInsights,readMenuInsights} from './menu-insights.js'

const database=process.env.TEST_NORMALIZED_DATABASE_URL, runtime=process.env.TEST_NORMALIZED_RUNTIME_DATABASE_URL
;(database && runtime ? describe : describe.skip)('WeChat menu insights under runtime role',()=>{
  const tenantId=randomUUID(),storeId=randomUUID(),scope={tenantId,storeId},ids=[tenantId,storeId]
  const a=randomUUID(),b=randomUUID(),product=randomUUID(),app=Fastify()
  let owner:Pool, restricted:Pool, runner:ScopedPostgresTransactionRunner, day:string
  beforeAll(async()=>{
    await runNormalizedMigrations(database!)
    owner=new Pool({connectionString:database})
    restricted=new Pool({connectionString:runtime})
    runner=new ScopedPostgresTransactionRunner(restricted)
    await owner.query("INSERT INTO mbox.tenants(id,code,name) VALUES($1,$2,'test')",[tenantId,tenantId])
    await owner.query("INSERT INTO mbox.stores(tenant_id,id,code,name) VALUES($1,$2,'test','test')",ids)
    await owner.query("INSERT INTO mbox.menu_categories(tenant_id,store_id,code,display_name,parent_code) VALUES($1,$2,'11123','会员福利',null),($1,$2,'911111','下午茶','11123')",ids)
    await owner.query("INSERT INTO mbox.products(tenant_id,store_id,id,code,name,category_code,fulfillment_station,guest_visible) VALUES($1,$2,$3,'tea','茶','911111','bar',true)",[...ids,product])
    day=await runner.run(scope,async tx=>(await tx.query<{day:string}>('SELECT mbox.current_operating_business_date($1,$2)::text AS day',ids)).rows[0]!.day)
    for(const customerId of [a,b]){
      await owner.query("INSERT INTO mbox.customers(tenant_id,store_id,id,public_id) VALUES($1,$2,$3,$4)",[...ids,customerId,customerId])
      app.post('/'+customerId,(req,reply)=>saveMenuInsights(req,reply,{scope,customerId,actorRef:'guest',businessDate:day},runner))
    }
  })
  afterAll(async()=>{await app.close();await restricted?.end();await owner?.end()})
  const send=(customer:string,events:object[],batchId:string=randomUUID())=>app.inject({method:'POST',url:'/'+customer,payload:{batchId,events}})
  const read=()=>runner.run(scope,tx=>readMenuInsights(tx,day,day),{readOnly:true})
  it('rejects invalid types, unbounded batches and invented purchase events', async()=>{
    for(const events of [[{kind:'shortcut',key:'__proto__',age:0}],[{kind:'paid',key:product,age:1}],[{kind:'tap',key:'tea',age:30001}],Array(33).fill({kind:'tap',key:'tea',age:0})]){
      expect((await send(a,events)).statusCode).toBe(400)
    }
    expect((await read()).firstDay).toBeNull()
  })
  it('deduplicates replays, keeps repeat taps, separates views, unions parent and child, and checks paid ownership',async()=>{
    const top={kind:'tap',key:'11123',age:2000},child={...top,key:'911111'},view={kind:'view',key:product,age:1000}
    const batch=randomUUID()
    const detail={...view,kind:'detail'}, shortcut={kind:'shortcut',key:'bundles',age:3000}
    for(let n=0;n<2;n++){
      const r=await send(a,[top,top,child,view,detail,detail,shortcut,shortcut,{...view,kind:'add'}],batch)
      expect(r.statusCode,r.body).toBe(204)
    }
    expect((await send(b,[child,view])).statusCode).toBe(204)
    const report=await read()
    expect(report.firstDay).toBe(day)
    expect(report.items.find(r=>r.code===product)).toMatchObject({name:'茶',type:'product',parent:'911111',visitors:1,taps:2,viewers:2,added:1,converted:0})
    expect(report.shortcuts.find(r=>r.code==='bundles')).toMatchObject({name:'套餐组合',visitors:1,taps:2})
    expect(report.shortcuts.find(r=>r.code==='all')?.taps).toBe(0)
    expect(report.rows.find(r=>r.name==='会员福利')).toMatchObject({visitors:1,taps:2,inclusive:2,viewers:2,added:1,converted:0})
    expect(report.rows.find(r=>r.name==='下午茶')).toMatchObject({visitors:2,taps:2,viewers:2,added:1})
    expect(JSON.stringify(report)).not.toContain(a)
    expect((await runner.run({...scope,storeId:randomUUID()},tx=>tx.query('SELECT * FROM mbox.wechat_menu_events'))).rows).toHaveLength(0)
    const area=randomUUID(),table=randomUUID(),session=randomUUID()
    await owner.query("INSERT INTO mbox.areas(tenant_id,store_id,id,code,name,area_type) VALUES($1,$2,$3,'A','A','indoor')",[...ids,area])
    await owner.query("INSERT INTO mbox.tables(tenant_id,store_id,id,area_id,code,display_name,capacity) VALUES($1,$2,$3,$4,'T01','T01',4)",[...ids,table,area])
    await owner.query("INSERT INTO mbox.table_sessions(tenant_id,store_id,id,table_id,public_id,business_date,guest_count) VALUES($1,$2,$3,$4,$5,$6,2)",[...ids,session,table,session,day])
    for(const customer of [a,b]){
      const order=randomUUID()
      await owner.query("INSERT INTO mbox.orders(tenant_id,store_id,id,table_session_id,public_id,channel,status,submitted_at,subtotal_amount_minor,total_amount_minor,created_by_customer_id,payment_status) VALUES($1,$2,$3,$4,$5,'guest_qr','submitted',now(),4000,4000,$6,$7)",[...ids,order,session,order,customer,customer===a?'paid':'unpaid'])
      await owner.query("INSERT INTO mbox.order_items(tenant_id,store_id,order_id,product_id,quantity,unit_price_minor,total_amount_minor,fulfillment_station,product_snapshot) VALUES($1,$2,$3,$4,1,4000,4000,'bar','{}')",[...ids,order,product])
    }
    expect((await read()).items.find(r=>r.code===product)?.converted).toBe(1)
    expect((await read()).rows.filter(r=>r.code==="11123" || r.code==="911111").map(r=>r.converted)).toEqual([1,1])
  })
  it('keeps an untapped bundle visible and distinguishes it from a category named all',async()=>{
    const bundle=randomUUID()
    await owner.query("INSERT INTO mbox.menu_categories(tenant_id,store_id,code,display_name) VALUES($1,$2,'all','商家分类')",ids)
    await owner.query("INSERT INTO mbox.products(tenant_id,store_id,id,code,name,category_code,fulfillment_station,guest_visible,product_kind) VALUES($1,$2,$3,'teaset','双人茶','all','none',true,'bundle')",[...ids,bundle])
    const before=await read()
    expect(before.items.find(r=>r.code===bundle)).toMatchObject({type:'bundle',visitors:0,viewers:0})
    const r=await send(a,[{kind:'tap',key:'all',age:0},{kind:'shortcut',key:'all',age:0},{kind:'shortcut',key:'all',age:0},{kind:'detail',key:bundle,age:0}])
    expect(r.statusCode,r.body).toBe(204)
    const after=await read()
    expect(after.rows.find(r=>r.code==='all')).toMatchObject({visitors:1,taps:1})
    expect(after.shortcuts.find(r=>r.code==='all')).toMatchObject({visitors:1,taps:2})
    expect(after.items.find(r=>r.code===bundle)).toMatchObject({viewers:0,visitors:1,added:0,converted:0})
  })
})
