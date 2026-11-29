import {readFile,writeFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {Pool} from 'pg'
import {test,expect,type Page} from '@playwright/test'
import {ScopedPostgresTransactionRunner} from '../../server/normalized/transaction-runner'
import {PrintWorker,PrintAdapterError} from '../../server/normalized/print-worker'
import {PrintBridgeRepository} from '../../server/normalized/print-bridge-repository'

test('吧台按新旧桌查原酒水单、丢回执和跨设备并发只补一份，停做拦截领取',async({page,browser},info)=>{
  const fixture=JSON.parse(await readFile('artifacts/normalized-browser/fixture.json','utf8'))
  test.skip(!fixture.threeScreenFixture,'requires isolated three-screen fixture')
  expect(fixture.databaseName).toMatch(/^mbox_normalized_browser_\d+_[a-f0-9]+$/)
  const url=new URL(process.env.TEST_NORMALIZED_ADMIN_URL??'postgresql://postgres:mbox_test_only@127.0.0.1:55441/postgres')
  url.pathname='/'+fixture.databaseName
  const db=new Pool({connectionString:url.href})
  const scope=(await db.query('SELECT tenant_id AS "tenantId",id AS "storeId" FROM mbox.stores LIMIT 1')).rows[0]
  const ids=[scope.tenantId,scope.storeId]
  const bridge=randomUUID(),device=randomUUID(),route=randomUUID()
  // Playwright retries and repeat-each runs share the fixture DB. Reserve a
  // distinct original order so a prior cancelled KDS task cannot leak in.
  const runIndex=info.repeatEachIndex*(info.project.retries+1)+info.retry
  const fixtureTable=fixture.threeScreenFixture.tables.at(-1-runIndex)
  const runKey=bridge.slice(0,8)
  const bar=fixtureTable.tasks.find((t:{station:string})=>t.station==='bar')
  const ord=(await db.query('SELECT public_id,business_date::text FROM mbox.orders WHERE id=$1',[bar.orderId])).rows[0]
  const source=randomUUID(),job=randomUUID()
  const path='/api/hardware/bar-tickets'
  const note='少冰，保留酒品备注'
  const snapshot={schemaVersion:1,kind:'bar_production',title:'酒水制作单',test:false,ticketReference:ord.public_id,
    tableCode:'原桌T8',issuedAt:new Date().toISOString(),businessDate:ord.business_date,guestCount:2,subtitle:'现场出品',
    note:'原始整单备注',currency:'CNY',totalAmountMinor:null,lines:[{name:fixture.threeScreenFixture.products.bar.name,quantity:2,note}]}
  async function login(p:Page,code:string){
    await p.goto(fixture.staffUrl)
    await p.getByLabel('门店口令').fill(fixture.dailyCredential)
    await p.getByRole('button',{name:/验证设备/}).click()
    await p.getByLabel('员工账号').fill(code);await p.getByLabel('四位 PIN').fill(fixture.employeePin)
    await p.getByRole('button',{name:/进入工作台/}).click()
    await expect(p.getByTestId('normalized-workspace')).toBeVisible()
  }
  const manager=await browser.newContext({baseURL:info.project.use.baseURL})
  const managerPage=await manager.newPage()
  const runner=new ScopedPostgresTransactionRunner(db)
  const claim=()=>runner.run(scope,tx=>new PrintBridgeRepository(tx,'isolated-test-secret').claim({id:bridge,publicId:'isolated'},1))
  try {
    await db.query(`INSERT INTO mbox.print_bridges(id,tenant_id,store_id,public_id,name,secret_hash,hostname,software_version)
      VALUES($3,$1,$2,'print-bridge-reprint-'||$4,'虚拟桥',repeat('a',64),'isolated','1.0.15')`,[...ids,bridge,runKey])
    await db.query(`INSERT INTO mbox.devices(id,tenant_id,store_id,code,name,device_type,station_code,print_bridge_id,windows_queue_name,print_profile)
      VALUES($3,$1,$2,'BAR-'||$5,'隔离测试','printer','bar',$4,'isolated','escpos_80')`,[...ids,device,bridge,runKey])
    await db.query(`INSERT INTO mbox.printer_routes(id,tenant_id,store_id,code,name,station_code,printer_device_id,copies,product_category_code)
      VALUES($3,$1,$2,'BAR-'||$5,'隔离测试','bar',$4,3,'bar-'||$5)`,[...ids,route,device,runKey])
    await db.query(`INSERT INTO mbox.outbox_messages(id,tenant_id,store_id,message_key,aggregate_type,aggregate_id,aggregate_version,message_type,payload)
      VALUES($3,$1,$2,'bar-ticket-'||$5,'order',$4,1,'test.bar-ticket','{}')`,[...ids,source,bar.orderId,runKey])
    const insert=async(id:string,data:object)=>db.query(`INSERT INTO mbox.print_jobs(id,tenant_id,store_id,business_key,source_outbox_message_id,printer_route_id,printer_device_id,
      station_code,source_type,source_reference,print_snapshot,copies,status,printed_at,delivery_mode,print_bridge_id)
      VALUES($3::uuid,$1,$2,($3::uuid)::text||'-test',$4,$5,$6,'bar','kds',$7,$8,3,'printed',now(),'bridge_pull',$9)`,
      [...ids,id,source,route,device,ord.public_id,data,bridge])
    const transferFrom=fixture.threeScreenFixture.tables[0]
    await db.query(`INSERT INTO mbox.table_customer_movement_events(
      tenant_id,store_id,public_id,movement_kind,source_table_session_id,source_table_id,source_table_code_snapshot,
      target_table_session_id,target_table_id,target_table_code_snapshot,moved_guest_count,moved_participant_count,
      target_capacity_at_movement,target_guest_count_before,target_guest_count_after,moved_by_employee_id,reason,
      idempotency_key,request_fingerprint,location_version)
      SELECT $1,$2,'bar-movement-'||$8,'whole_table_transfer',$3,$4,$5,$3,$6,$7,2,0,8,0,2,
        id,'隔离转桌记录','bar-movement-'||$8,repeat('a',64),1 FROM mbox.employees
      WHERE tenant_id=$1 AND store_id=$2 AND employee_code='sanmu'`,
      [...ids,fixtureTable.tableSessionId,transferFrom.tableId,transferFrom.code,fixtureTable.tableId,fixtureTable.code,runKey])
    await insert(job,snapshot)
    await login(page,'lengyanzhi')
    await page.goto('/staff/fulfillment')
    await expect(page).toHaveURL(/screen=bar/)
    const csrf=()=>({'idempotency-key':randomUUID()})
    const payload={confirmMissingPaper:true,reason:'已确认未出纸'}
    const send=(p:Page,id:string,base=path)=>p.request.post(base+'/'+id+'/reprint',{headers:csrf(),data:payload})
    const generic='/api/hardware/print-jobs'
    expect((await send(page,job,generic)).status()).toBe(403)
    await login(managerPage,'shenliangliang')
    expect((await managerPage.request.get(path+'?table=TS20')).status()).toBe(403)
    expect((await send(managerPage,job)).status()).toBe(403)
    await page.getByRole('button',{name:'查酒水原票'}).click()
    const dialog=page.getByRole('dialog',{name:'查询吧台酒水原票'})
    const search=async(table:string)=>{
      await dialog.getByLabel('营业日').fill(ord.business_date)
      await dialog.getByLabel('桌号').fill(table)
      await dialog.getByRole('button',{name:'查询原票'}).click()
    }
    await search(transferFrom.code)
    await expect(dialog).toContainText(job)
    await search('原桌T8')
    await expect(dialog).toContainText('原桌T8 → '+fixtureTable.code)
    await search(fixtureTable.code)
    await expect(dialog).toContainText(ord.public_id)
    await expect(dialog).toContainText(snapshot.lines[0].name+' × 2')
    await expect(dialog).toContainText(note)
    await dialog.getByRole('button',{name:'核对后补打'}).click()
    const lookup=(url:URL)=>url.pathname===path
    const postURL=path+'/'+job+'/reprint'
    let sends=0
    page.on('request',req=>{if (req.method()==='POST' && req.url().endsWith(postURL)) sends++})
    // Commit the real POST, lose its response, then lose the first recovery GET.
    // The second GET must recover the real DB copy without sending another POST.
    await page.route(lookup,r=>r.abort('connectionreset'),{times:1})
    await page.route('**'+postURL,async r=>{
      const response=await r.fetch()
      expect(response.status()).toBe(202)
      await r.abort('connectionreset')
    },{times:1})
    await dialog.getByRole('button',{name:'确认未出纸，补打一份'}).click()
    await expect(dialog).toContainText('补打 · 排队中')
    const children=async(id:string)=>(await db.query<{id:string}>(
      'SELECT id FROM mbox.print_jobs WHERE reprint_of_job_id=$1',[id])).rows.map(row=>row.id)
    const childrenBeforeReload=await children(job)
    expect(childrenBeforeReload).toHaveLength(1)
    await expect(dialog).toContainText(childrenBeforeReload[0]!)
    await page.reload();await page.getByRole('button',{name:'查酒水原票'}).click()
    await expect(dialog).toContainText('补打 · 排队中')
    await expect(dialog).toContainText(childrenBeforeReload[0]!)
    expect(sends).toBe(1)
    const claimed=await claim()
    expect(claimed.jobs).toHaveLength(1)
    const copy=claimed.jobs[0]!
    expect(copy.copies).toBe(1)
    expect(copy.printSnapshot).toMatchObject({...snapshot,title:'【补打】酒水单',subtitle:expect.stringContaining('勿重复制作')})
    await writeFile(info.outputPath('bridge-copy.json'),JSON.stringify(copy))
    await db.query("UPDATE mbox.print_jobs SET status='printed',locked_by=null,locked_at=null,printed_at=now() WHERE id=$1",[copy.id])
    expect((await send(page,copy.id)).status()).toBe(404)
    expect((await managerPage.request.post('/api/auth/switch',{data:{employeeCode:'sanmu',pin:fixture.employeePin}})).ok()).toBe(true)
    expect((await send(managerPage,copy.id,generic)).status()).toBe(409)
    expect((await page.request.post(path+'/'+job+'/reprint',{headers:csrf(),data:{confirmMissingPaper:false}})).status()).toBe(400)
    // Exercise the cloud adapter separately. The synthetic device is online but
    // an adapter error after submission cannot establish that no bytes were sent.
    const cloud=randomUUID()
    await insert(cloud,snapshot)
    await db.query("UPDATE mbox.print_jobs SET delivery_mode='cloud_adapter',print_bridge_id=NULL WHERE id=$1",[cloud])
    const cloudCopy=(await (await send(page,cloud)).json()).data.id
    await db.query("UPDATE mbox.devices SET connectivity_status='online' WHERE id=$1",[device])
    const cloudCalls:string[]=[]
    const cloudBatch=()=>new PrintWorker(runner).runBatch(scope,'isolated-bar',{
      print: async request=>{
        cloudCalls.push(request.jobId)
        throw new PrintAdapterError('adapter_disconnected')
      },
    })
    expect((await cloudBatch()).dead).toContain(cloudCopy)
    await cloudBatch()
    expect(cloudCalls.filter(id=>id===cloudCopy)).toHaveLength(1)
    expect((await (await send(page,cloud)).json()).data.id).toBe(cloudCopy)
    const uncertain=randomUUID()
    await insert(uncertain,snapshot)
    await search(fixtureTable.code)
    const uncertainRow=dialog.locator('article').filter({hasText:uncertain})
    await uncertainRow.getByRole('button',{name:'核对后补打'}).click()
    const uncertainURL=path+'/'+uncertain+'/reprint'
    let uncertainSends=0,failedReads=0
    page.on('request',req=>{if (req.method()==='POST' && req.url().endsWith(uncertainURL)) uncertainSends++})
    await page.route('**'+uncertainURL,async r=>{
      expect((await r.fetch()).status()).toBe(202)
      await r.abort('connectionreset')
    },{times:1})
    await page.route(lookup,r=>{failedReads++;return r.abort('connectionreset')})
    await uncertainRow.getByRole('button',{name:'确认未出纸，补打一份'}).click()
    await expect(dialog).toContainText('补打状态尚未读到')
    expect(failedReads).toBe(3)
    await expect(uncertainRow.getByRole('button')).toHaveCount(0)
    await page.unroute(lookup)
    // A stale read after a refresh can offer only an explicit retry of the
    // same command. A manual GET recovers the live copy without that retry.
    await page.route(lookup,async r=>{
      const response=await r.fetch()
      const body=await response.json()
      const target=body.data.tickets.find((row:{id:string})=>row.id===uncertain)
      expect(target.copies).toHaveLength(1)
      target.copies=[]
      await r.fulfill({response,json:body})
    },{times:1})
    await page.reload();await page.getByRole('button',{name:'查酒水原票'}).click()
    await expect(uncertainRow.getByRole('button',{name:'重试原补打申请'})).toBeVisible()
    await expect(uncertainRow.getByRole('button',{name:'核对后补打'})).toHaveCount(0)
    await dialog.getByRole('button',{name:'查询原票'}).click()
    const uncertainCopies=await children(uncertain)
    expect(uncertainCopies).toHaveLength(1)
    const uncertainCopy=uncertainCopies[0]!
    await expect(uncertainRow).toContainText(uncertainCopy)
    expect(uncertainSends).toBe(1)
    expect((await claim()).jobs.map(j=>j.id)).toEqual([uncertainCopy])
    const ambiguous=await runner.run(scope,tx=>new PrintBridgeRepository(tx,'isolated-test-secret').recordPrintResult(
      {id:bridge,publicId:'isolated'}, {jobId:uncertainCopy,outcome:'failed',failureCode:'ambiguous_print_result'}))
    expect(ambiguous.status).toBe('dead')
    expect((await (await send(page,uncertain)).json()).data.id).toBe(uncertainCopy)
    const expired=randomUUID()
    await insert(expired,snapshot)
    await db.query(`UPDATE mbox.print_jobs SET status='printing',printed_at=NULL,locked_at=now()-interval '1 hour',
      locked_by='bridge:isolated',attempts=1 WHERE id=$1`,[expired])
    expect((await claim()).jobs).toHaveLength(0)
    expect((await db.query('SELECT status,last_error_code FROM mbox.print_jobs WHERE id=$1',[expired])).rows[0]).toEqual({
      status:'dead',last_error_code:'print_result_unknown',
    })
    const waiting=randomUUID()
    await insert(waiting,snapshot)
    await db.query("UPDATE mbox.print_jobs SET status='failed',printed_at=NULL,available_at=now()+ interval '1 hour' WHERE id=$1",[waiting])
    for (const [actor,endpoint] of [[page,path],[managerPage,generic]] as const) {
      const blocked=await send(actor,waiting,endpoint)
      expect(blocked.status()).toBe(409)
      expect(await blocked.text()).toContain('等待自动重试')
    }
    expect((await db.query('SELECT status FROM mbox.print_jobs WHERE id=$1',[waiting])).rows[0].status).toBe('failed')
    const second=randomUUID();await insert(second,snapshot)
    const pair=await Promise.all([send(page,second),send(managerPage,second,generic)])
    expect(pair.every(x=>x.ok())).toBe(true)
    const results=await Promise.all(pair.map(async x=>(await x.json()).data.id))
    expect(results[0]).toBe(results[1])
    const existing=await send(page,second)
    expect((await existing.json()).data.id).toBe(results[0])
    const stoppedCloud=randomUUID()
    await insert(stoppedCloud,snapshot)
    await db.query("UPDATE mbox.print_jobs SET delivery_mode='cloud_adapter',print_bridge_id=NULL WHERE id=$1",[stoppedCloud])
    // The inverse failure: the first POST never reaches the service. After a
    // live eligible/empty lookup only a second human confirmation can send it.
    await search(fixtureTable.code)
    const missingRow=dialog.locator('article').filter({hasText:stoppedCloud})
    const missingURL=path+'/'+stoppedCloud+'/reprint'
    const submittedKeys:(string|undefined)[]=[]
    page.on('request',req=>{
      if (req.method()==='POST' && req.url().endsWith(missingURL)) submittedKeys.push(req.headers()['idempotency-key'])
    })
    await missingRow.getByRole('button',{name:'核对后补打'}).click()
    await page.route('**'+missingURL,r=>r.abort('connectionreset'),{times:1})
    await missingRow.getByRole('button',{name:'确认未出纸，补打一份'}).click()
    await expect(missingRow.getByRole('button',{name:'重试原补打申请'})).toBeEnabled()
    expect(await children(stoppedCloud)).toEqual([])
    expect(submittedKeys).toHaveLength(1)
    await missingRow.getByRole('button',{name:'重试原补打申请'}).click()
    await missingRow.getByRole('button',{name:'确认未出纸，重试原申请'}).click()
    await expect(missingRow).toContainText('补打 · 排队中')
    expect(submittedKeys[0]).toBeTruthy()
    expect(submittedKeys).toEqual([submittedKeys[0],submittedKeys[0]])
    const received=await children(stoppedCloud)
    expect(received).toHaveLength(1)
    const stoppedCloudCopy=received[0]!
    await db.query("UPDATE mbox.kds_tasks SET status='cancelled',cancelled_at=now() WHERE id=$1",[bar.taskId])
    await search(fixtureTable.code)
    await expect(dialog).toContainText('已拦截，停止派发')
    expect((await claim()).jobs).toHaveLength(0)
    await expect(dialog.locator('article').filter({hasText:second})).toContainText('补打 · 已取消')
    expect((await db.query('SELECT status FROM mbox.print_jobs WHERE id=$1',[results[0]])).rows[0].status).toBe('cancelled')
    await cloudBatch()
    expect(cloudCalls).not.toContain(stoppedCloudCopy)
    expect((await db.query('SELECT status FROM mbox.print_jobs WHERE id=$1',[stoppedCloudCopy])).rows[0].status).toBe('cancelled')
    const stopped=randomUUID();await insert(stopped,snapshot)
    expect((await send(page,stopped)).status()).toBe(409)
    const legacy=randomUUID();await insert(legacy,{tableCode:'原桌T8',productName:'历史酒品',quantity:1})
    await search('原桌T8')
    await expect(dialog).toContainText('旧票缺少可验证的原始票面')
    expect((await send(managerPage,legacy,generic)).status()).toBe(409)
    expect((await db.query('SELECT count(*)::int n FROM mbox.print_jobs WHERE reprint_of_job_id=ANY($1::uuid[])',[[job,second,stopped,legacy,copy.id]])).rows[0].n).toBe(2)
  }finally{await manager.close();await db.end()}
})
