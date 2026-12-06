import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

for (const width of [320, 390, 1280]) test(`printer recovery is isolated and readable at ${width}px`, async ({ page }, testInfo) => {
  const fixture = JSON.parse(await readFile(process.env.NORMALIZED_E2E_FIXTURE_FILE ?? 'artifacts/normalized-browser/fixture.json', 'utf8'))
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setViewportSize({ width, height: 800 })
  // Keep a fault present even in an otherwise fresh fixture: returning to a
  // scrolled short viewport must leave the history search button reachable.
  await page.route('**/api/hardware/print-alerts',route=>route.fulfill({json:{data:{manager:true,asOf:new Date().toISOString(),alerts:[{station:'generation',failed:0,stalled:88,oldestAt:new Date().toISOString(),newestKey:'12345678-1234-4234-8234-123456789012',escalated:false}]}}}))
  await page.goto(fixture.staffUrl)
  await page.getByLabel('门店口令').fill(fixture.dailyCredential)
  await page.getByRole('button', { name: /验证设备/ }).click()
  const cashier = fixture.employees.find((employee: { code: string; roleNames: string[] }) => employee.roleNames.includes('收银员'))
  if (!cashier) throw new Error('Missing isolated cashier fixture')
  await page.getByLabel('员工账号').fill(cashier.code)
  await page.getByLabel('四位 PIN').fill(fixture.employeePin)
  await page.getByRole('button', { name: /进入工作台/ }).click()
  await expect(page.getByTestId('normalized-workspace')).toBeVisible()
  // Add an offline fixture route to this disposable store only; no bridge or physical printer exists.
  await page.evaluate(async()=>{
    const headers={'content-type':'application/json','idempotency-key':crypto.randomUUID()}
    const routes=await (await fetch('/api/hardware/printer-routes')).json()
    if(routes.data.some((route:{code:string})=>route.code==='E2E-REPORT'))return
    const device=await fetch('/api/hardware/devices',{method:'POST',headers,body:JSON.stringify({code:'E2E-REPORT',name:'隔离测试虚拟收银打印机',deviceType:'printer',stationCode:'cashier',reason:'隔离数据库测试，无实体连接'})})
    if(!device.ok)throw new Error(await device.text())
    const id=(await device.json()).data.id
    const result=await fetch('/api/hardware/printer-routes/E2E-REPORT',{method:'PUT',headers:{...headers,'idempotency-key':crypto.randomUUID()},body:JSON.stringify({name:'隔离测试收银路由',stationCode:'cashier',printerDeviceId:id,copies:1,priority:100,reason:'隔离数据库测试，无实体连接'})})
    if(!result.ok)throw new Error(await result.text())
  })
  const sourceResponse = page.waitForResponse(response => response.url().endsWith('/api/hardware/print-sources') && response.request().method() === 'GET')
  await page.goto('/staff/devices')
  await expect(page.getByRole('heading', { name: '票据生成检查' })).toBeVisible()
  const response = await sourceResponse
  expect(response.status()).toBe(200)
  const sourceRows = (await response.json()).data
  expect(Array.isArray(sourceRows)).toBe(true)
  const sources=page.locator('.print-source-recovery').filter({has:page.getByRole('heading',{name:'票据生成检查'})})
  await expect(sources.locator('article')).toHaveCount(sourceRows.length)
  const policies=page.locator('.print-source-recovery').filter({has:page.getByRole('heading',{name:'自动打印单据'})})
  await expect(policies).toBeHidden()
  await page.getByText('自动打印规则',{exact:true}).click()
  await expect(policies.locator('article')).toHaveCount(9)
  const cardHeights=await policies.locator('article').evaluateAll(elements=>elements.map(e=>e.getBoundingClientRect().height))
  expect(Math.max(...cardHeights)).toBeLessThan(180)
  const prebill=policies.locator('article').filter({hasText:'预结算单（未收款）'})
  await prebill.getByLabel('自动打印').check()
  await prebill.getByLabel('份数').selectOption('2')
  await policies.getByLabel('修改原因').fill('隔离验收预结算两份')
  await prebill.getByRole('button',{name:'保存',exact:true}).click()
  await expect(policies.getByText('已保存；只影响后续生成的票据，已排队票据请在打印任务中处理。')).toBeVisible()
  await policies.getByRole('button',{name:'重新读取规则（放弃未保存选择）'}).click()
  await expect(prebill.getByLabel('份数')).toHaveValue('2')
  await expect(prebill.getByLabel('自动打印')).toBeChecked()
  await page.getByText('打印设备设置',{exact:true}).click()
  await page.getByRole('button',{name:'查看设备',exact:true}).click()
  const deviceDirectory = page.locator('.staff-print-device-directory')
  await expect(deviceDirectory.locator('summary')).toBeFocused()
  await expect(deviceDirectory.getByText('隔离测试虚拟收银打印机',{exact:true})).toBeVisible()
  if (sourceRows.length === 0) await expect(page.getByText('当前没有待处理的票据生成记录。')).toBeVisible()
  await page.route('**/api/hardware/print-sources', route => route.fulfill({ status: 503, json: { error: { code: 'TEST_READ_UNAVAILABLE' } } }))
  await page.getByRole('button', { name: '刷新生成状态' }).click()
  await expect(page.getByText('票据生成状态暂未读到，请刷新核对后再办理')).toBeVisible()
  const dimensions = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth,
    content: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) }))
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport + 1)
  await page.screenshot({ path: testInfo.outputPath('print-recovery.png'), fullPage: true })
  await page.goto('/staff/payments')
  const history=page.locator('[aria-label="营业日账务与历史订单"]')
  await history.getByText('营业日账务与历史订单',{exact:true}).click()
  const historyResponse=page.waitForResponse(response=>{
    const url=new URL(response.url())
    return url.pathname==='/api/operations/history' && url.searchParams.get('page')==='0' && !url.searchParams.has('view')
  })
  await history.getByRole('button',{name:'查找订单'}).click()
  const historyResult=await historyResponse
  expect(historyResult.status()).toBe(200)
  const historyOrders=(await historyResult.json()).data.orders
  await expect(history.getByRole('heading',{name:/全店已入账资金/})).toBeVisible()
  const exportButton=history.getByRole('button',{name:'导出全部筛选结果'})
  // The complete business-day suite has real fixture orders; an isolated empty day must not export fictional rows.
  if(historyOrders.length > 0){
    await expect(exportButton).toBeEnabled()
    const exported=page.waitForEvent('download')
    const exportResponse=page.waitForResponse(response=>response.url().includes('exportAll=true'))
    await exportButton.click()
    expect((await exportResponse).status()).toBe(200)
    const download=await exported
    expect(download.suggestedFilename()).toContain('全部筛选结果')
    const stream=await download.createReadStream()
    const chunks:Buffer[]=[]
    for await(const chunk of stream!)chunks.push(Buffer.from(chunk))
    const csv=Buffer.concat(chunks).toString('utf8')
    expect(csv).toContain('送达员工');expect(csv).toContain('送达时间')
    expect(csv.split('\r\n').length).toBeGreaterThan(1)
  }else{
    await expect(history.getByText('没有符合筛选条件的订单。')).toBeVisible()
    await expect(exportButton).toHaveCount(0)
    await expect(history.getByRole('navigation',{name:'订单结果翻页'})).toHaveCount(0)
  }
  const historyWidth=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,content:document.documentElement.scrollWidth}))
  expect(historyWidth.content).toBeLessThanOrEqual(historyWidth.viewport+1)
  await page.screenshot({path:testInfo.outputPath('operating-history.png'),fullPage:true})
  const beforePreview=page.waitForResponse(response=>response.url().endsWith('/report-preview'))
  await page.goto('/staff/orders')
  await expect(page.getByRole('region',{name:'扎账打印内容'})).toBeHidden()
  await page.getByText('全店资金与扎账打印',{exact:true}).click()
  expect((await beforePreview).status()).toBe(200)
  const preview=page.getByRole('region',{name:'扎账打印内容'})
  await expect(preview.getByRole('combobox',{name:'打印内容',exact:true})).toHaveValue('summary')
  await expect(preview.getByRole('button',{name:'扎账 · 打印所选期间全店账单'})).toBeVisible()
  let accidentalPrints=0
  page.on('request',request=>{if(request.url().endsWith('/report')&&request.method()==='POST')accidentalPrints++})
  const changedPreview=page.waitForResponse(response=>response.url().endsWith('/report-preview'))
  await preview.getByRole('combobox',{name:'附加汇总',exact:true}).selectOption('products')
  const changed=(await changedPreview).json();expect((await changed).data.grouping).toBe('products')
  await expect(preview.getByRole('button',{name:'扎账 · 打印所选期间全店账单'})).toBeVisible()
  expect(accidentalPrints).toBe(0)
  // Local fixture workers are off. Lose the response after the server accepts the print command.
  let firstReceipt:{requestId:string;jobIds:string[]}|null=null
  let firstPrintKey:string|undefined
  await page.route('**/api/hardware/business-days/*/report',async route=>{
    firstPrintKey=route.request().headers()['idempotency-key']
    const accepted=await route.fetch()
    expect(accepted.status()).toBe(202)
    firstReceipt=(await accepted.json()).data
    await route.abort('failed')
  },{times:1})
  await preview.getByRole('button',{name:'扎账 · 打印所选期间全店账单'}).click()
  await expect(preview.getByRole('button',{name:'核对本次打印请求'})).toBeVisible()
  await expect(preview.getByRole('combobox',{name:'打印内容',exact:true})).toBeDisabled()
  await expect(preview.getByRole('combobox',{name:'附加汇总',exact:true})).toBeDisabled()
  // Recover the same non-default request after reload even when a new preview is unavailable.
  await page.route('**/api/hardware/business-days/*/report-preview',route=>route.fulfill({status:503,json:{error:{code:'TEST_PREVIEW_OFFLINE',message:'隔离预览暂不可用'}}}))
  await page.reload()
  await expect(preview.getByRole('combobox',{name:'附加汇总',exact:true})).toHaveValue('products')
  await expect(preview.getByRole('combobox',{name:'打印内容',exact:true})).toBeDisabled()
  await expect(preview.getByRole('button',{name:'核对本次打印请求'})).toBeVisible()
  const retryPrint=page.waitForResponse(response=>response.url().endsWith('/report'))
  await preview.getByRole('button',{name:'核对本次打印请求'}).click()
  const recovered=await retryPrint
  expect(recovered.status()).toBe(200)
  expect(recovered.request().headers()['idempotency-key']).toBe(firstPrintKey)
  expect((await recovered.json()).data).toEqual(firstReceipt)
  await expect(preview.getByRole('button',{name:'已生成打印任务'})).toBeDisabled()
  await expect(preview.getByRole('combobox',{name:'打印内容',exact:true})).toBeEnabled()
  await page.unroute('**/api/hardware/business-days/*/report-preview')
  await preview.getByText('本次打印任务',{exact:true}).click()
  await expect(preview.getByText(`打印记录编号：${firstReceipt!.requestId}`,{exact:true})).toBeVisible()
  await preview.getByRole('button',{name:'核对任务进度'}).click()
  await expect(preview.getByText(/系统状态不证明纸张已正常输出/)).toBeVisible()
  const historyDay=page.getByRole('navigation',{name:'常用营业日'})
  const previousDay=page.waitForResponse(response=>response.url().includes('/api/operations/history?'))
  await historyDay.getByRole('button',{name:'上一营业日'}).click()
  const previousData=(await previousDay).json();const selectedDate=(await previousData).data.businessDate
  await expect(page.getByRole('button',{name:'查找订单',exact:true})).toBeEnabled()
  // Use a short viewport so even a day with no orders has room to test scroll restoration.
  await page.setViewportSize({width,height:480})
  const scrollTarget=await page.evaluate(()=>Math.min(240, document.documentElement.scrollHeight - innerHeight))
  expect(scrollTarget).toBeGreaterThan(40)
  await page.evaluate(top=>window.scrollTo({top,behavior:'instant'}), scrollTarget)
  await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeCloseTo(scrollTarget,0)
  // Layout/scroll anchoring can still move the page before navigation commits.
  // Independently observe the same pagehide instant the product must persist.
  const departureKey='test:print-recovery:pagehide'
  await page.evaluate(key=>{
    sessionStorage.removeItem(key)
    window.addEventListener('pagehide',()=>sessionStorage.setItem(key,String(window.scrollY)),{once:true})
  },departureKey)
  await page.goto('/staff/floor')
  const {departure,savedPositions}=await page.evaluate(key=>({departure:sessionStorage.getItem(key),savedPositions:Object.fromEntries(Object.entries(sessionStorage).filter(([name])=>name.endsWith(':position')))}),departureKey)
  expect(departure).toMatch(/^\d+$/)
  const rememberedScroll=Number(departure)
  expect(rememberedScroll).toBeGreaterThan(40)
  expect(Object.values(savedPositions),JSON.stringify(savedPositions)).toContain(String(rememberedScroll))
  await page.goto('/staff/orders')
  await expect(page.getByRole('navigation',{name:'常用营业日'})).toContainText(selectedDate)
  await expect.poll(async()=>Math.abs((await page.evaluate(()=>window.scrollY))-rememberedScroll)).toBeLessThan(40)
  const printNotice = page.getByRole('complementary', {name: '打印故障主动提醒'})
  await expect(printNotice.getByRole('alert')).toBeVisible()
  await expect(printNotice.getByRole('button', {name: '收起提醒'})).toBeVisible()
  const preserved=page.waitForResponse(response=>response.url().includes('/api/operations/history?'))
  await page.getByRole('button',{name:'查找订单',exact:true}).click()
  expect((await (await preserved).json()).data.businessDate).toBe(selectedDate)
  const finalWidth=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,content:document.documentElement.scrollWidth}))
  expect(finalWidth.content).toBeLessThanOrEqual(finalWidth.viewport+1)
  await page.screenshot({path:testInfo.outputPath('report-preview.png'),fullPage:true})
  await page.goto('/staff/floor')
  await expect(page.getByTestId('normalized-workspace')).toBeVisible()
  expect(errors).toEqual([])
})

test('cashier daily card defers its preview and reopens an unconfirmed print', async ({page}) => {
  const fixture = JSON.parse(await readFile('artifacts/normalized-browser/fixture.json', 'utf8'))
  await page.setViewportSize({width:360, height:800})
  let previews = 0
  const keys: (string | undefined)[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/report-preview')) previews++
  })
  await page.route('**/api/hardware/business-days/*/report', route => {
    keys.push(route.request().headers()['idempotency-key'])
    return route.fulfill({status:503, json:{error:{code:'TEST_PRINT_UNCONFIRMED', message:'测试回执未确认'}}})
  })
  await page.goto('/staff/payments')
  await page.getByLabel('门店口令').fill(fixture.dailyCredential)
  await page.getByRole('button', {name:/验证设备/}).click()
  await page.getByLabel('员工账号').fill('sanmu')
  await page.getByLabel('四位 PIN').fill(fixture.employeePin)
  await page.getByRole('button', {name:/进入工作台/}).click()
  const card = page.getByRole('region', {name:'本营业日金额'})
  const toggle = card.getByRole('button', {name:'打印营业汇总'})
  await expect(card).toContainText(/更新 \d/)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(previews).toBe(0)
  await toggle.click()
  const mode = card.getByRole('combobox', {name:'打印内容', exact:true})
  await mode.selectOption('both')
  await card.getByRole('combobox', {name:'附加汇总', exact:true}).selectOption('products')
  await expect(card.getByRole('button', {name:'确认打印'})).toBeVisible()
  await toggle.click()
  await toggle.click()
  await expect(mode).toHaveValue('both')
  expect(keys).toHaveLength(0)
  await card.getByRole('button', {name:'确认打印'}).click()
  const retry = card.getByRole('button', {name:'核对本次打印请求'})
  await expect(retry).toBeVisible()
  await page.reload()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(mode).toBeDisabled()
  await expect(card.getByRole('combobox', {name:'附加汇总', exact:true})).toHaveValue('products')
  await retry.click()
  await expect.poll(() => keys.length).toBe(2)
  expect(keys[0]).toBeTruthy()
  expect(keys[1]).toBe(keys[0])
})

test('order center can advance to the last page and return to the same orders', async ({ page }) => {
  const fixture = JSON.parse(await readFile('artifacts/normalized-browser/fixture.json', 'utf8'))
  const cashier = fixture.employees.find((employee: {roleNames: string[]}) => employee.roleNames.includes('收银员'))
  await page.route('**/api/operations/history?*', async route => {
    const response = await route.fetch()
    if (!response.ok()) return route.fulfill({ response })
    const { data } = await response.json()
    const index = Number(new URL(route.request().url()).searchParams.get('page') ?? 0)
    const order = {
      id: `order-page-${index}`, publicId: `PAGE-RESULT-${index + 1}`, tableCode: 'A01', employeeName: null,
      submittedAt: '2026-12-02T12:00:00Z', status: 'submitted', paymentStatus: 'unpaid', totalMinor: 1000, items: [],
    }
    return route.fulfill({ json: { data: { ...data, page: index, hasMore: index < 2, orders: [order] } } })
  })
  await page.goto('/staff/orders')
  await page.getByLabel('门店口令').fill(fixture.dailyCredential)
  await page.getByRole('button', { name: /验证设备/ }).click()
  await page.getByLabel('员工账号').fill(cashier.code)
  await page.getByLabel('四位 PIN').fill(fixture.employeePin)
  await page.getByRole('button', { name: /进入工作台/ }).click()

  const pages = page.getByRole('navigation', { name: '订单结果翻页' })
  const previous = pages.getByRole('button', { name: '上一页' })
  const next = pages.getByRole('button', { name: '下一页' })
  await expect(previous).toBeDisabled()
  for (const [button, number] of [[next, 2], [next, 3], [previous, 2], [previous, 1]] as const) {
    await button.click()
    await expect(pages).toContainText(`第${number}页`)
    await expect(page.locator('.operating-history-panel summary').filter({ hasText: `PAGE-RESULT-${number}` })).toBeVisible()
    if (number === 3) await expect(next).toBeDisabled()
  }
  await expect(previous).toBeDisabled()
  await expect(next).toBeEnabled()
})

test('order center shows mixed settlement and opens the exact historical cashier order at 360px', async ({ page }, testInfo) => {
  const fixture = JSON.parse(await readFile('artifacts/normalized-browser/fixture.json', 'utf8'))
  const cashier = fixture.employees.find((employee: {roleNames:string[]}) => employee.roleNames.includes('收银员'))
  const orderId='3dd31657-dc73-40b2-bc11-3e80bff15592'
  const originalId='TEST-VIP7-PARTIAL'
  await page.setViewportSize({width:360,height:820})
  await page.route('**/api/operations/history?*',async route=>{
    if(new URL(route.request().url()).searchParams.get('view')!=='orders')return route.continue()
    const response=await route.fetch()
    if(!response.ok())return route.fulfill({response})
    const result=await response.json()
    const {businessDate}=result.data
    const base={tableCode:'VIP7',employeeName:null,status:'submitted',submittedAt:`${businessDate}T12:00:00Z`,items:[]}
    const orders=[
      {...base,businessDate,id:'test-points',publicId:'TEST-VIP7-POINTS',paymentStatus:'paid',totalMinor:0,
        payment:{receivedMinor:0,refundedMinor:0,outstandingMinor:0,points:{used:468,credited:0,state:'consumed'}}},
      {...base,businessDate:'2026-11-20',submittedAt:'2026-11-20T12:00:00Z',id:orderId,publicId:originalId,paymentStatus:'partially_paid',totalMinor:161800,
        items:[{id:'test-cancelled-item',name:'示例菜品',quantity:1,unitPriceMinor:161800,totalMinor:161800,status:'cancelled',note:null}],
        payment:{receivedMinor:37200,refundedMinor:0,outstandingMinor:124600},
        attention:{collection:true,refundStatuses:[],stockReturn:false}},
    ]
    return route.fulfill({json:{...result,data:{...result.data,orders}}})
  })
  await page.goto('/staff/orders')
  await page.getByLabel('门店口令').fill(fixture.dailyCredential)
  await page.getByRole('button',{name:/验证设备/}).click()
  await page.getByLabel('员工账号').fill(cashier.code)
  await page.getByLabel('四位 PIN').fill(fixture.employeePin)
  await page.getByRole('button',{name:/进入工作台/}).click()
  const points=page.locator('summary').filter({hasText:'TEST-VIP7-POINTS'})
  await expect(points).toContainText('积分已结清')
  await expect(points).toContainText('积分抵扣 468 分')
  await expect(points).toContainText('待收 ¥0.00')
  await page.getByRole('button',{name:'本页跨日待办 1 单'}).click()
  const oldOrder=page.getByRole('region',{name:'跨日待办'}).locator('summary').filter({hasText:originalId})
  await expect(oldOrder).toContainText('实收 ¥372.00')
  await expect(oldOrder).toContainText('账差待核对 ¥1246.00')
  await expect(oldOrder).toContainText('商品已取消')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}))
  await page.screenshot({path:testInfo.outputPath('跨日待办-360.png'),fullPage:true})
  await page.getByRole('region',{name:'跨日待办'}).screenshot({path:testInfo.outputPath('跨日待办处理卡-360.png')})
  await page.getByRole('button',{name:'到收银核对原单'}).click()
  await expect(page).toHaveURL(url=>url.pathname==='/staff/payments'&&url.searchParams.get('collectionScope')==='history'
    &&url.searchParams.get('orderId')===orderId&&url.searchParams.get('query')===originalId)
  await expect(page.getByRole('button',{name:'历史账单'})).toHaveAttribute('aria-pressed','true')
})
