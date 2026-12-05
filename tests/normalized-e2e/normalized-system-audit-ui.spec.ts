import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'

async function login(page:Page,actor='wuya') {
  const f=JSON.parse(await readFile(process.env.NORMALIZED_E2E_FIXTURE_FILE??'artifacts/normalized-browser/fixture.json','utf8'))
  await page.goto(f.staffUrl)
  await page.getByLabel('门店口令').fill(f.dailyCredential)
  await page.getByRole('button',{name:/验证设备/}).click()
  await page.getByLabel('员工账号').fill(actor)
  await page.getByLabel('四位 PIN').fill(f.employeePin)
  await page.getByRole('button',{name:/进入工作台/}).click()
  await expect(page.getByTestId('normalized-workspace')).toBeVisible()
}

test('staff songs load from PostgreSQL while performer records are delayed', async ({page}) => {
  await login(page, 'fuchunyu')
  let respond!: () => void
  const deferred = new Promise<void>(resolve => { respond = resolve })
  await page.route('**/api/staff/performers', async route => {
    await deferred
    await route.fulfill({ status: 503, json: { error: { message: '隔离档案失败' } } })
  })
  await page.route('**/api/staff/song-requests?queue=active', async route => {
    const response = await route.fetch()
    const body = await response.json()
    if (body.data?.length) body.data.push({ ...body.data[0], id:'custom-song-approval', songTitle:'顾客定制点歌', status:'confirming' })
    await route.fulfill({ response, json:body })
  })
  try {
    await page.goto('/staff/performance')
    await expect(page.getByText('后来', {exact:true}).first()).toBeVisible()
    const custom = page.locator('.staff-song-requests article').filter({hasText:'顾客定制点歌'})
    await expect(custom.getByRole('button',{name:'接受',exact:true})).toBeEnabled()
    await expect(custom.getByRole('button',{name:'拒绝',exact:true})).toBeEnabled()
    const rows = await (await page.request.get('/api/staff/song-requests?queue=active&search=后来')).json()
    expect(rows.data[0]).toMatchObject({ songTitle:'后来', status:'requested' })
    const original = await (await page.request.get(`/api/staff/song-requests?queue=active&search=${rows.data[0].id}`)).json()
    expect(original.data).toHaveLength(1)
  } finally { respond() }
  await expect(page.getByText('演员档案暂未读到。', {exact:false})).toBeVisible()
  await expect(page.getByText('后来', {exact:true}).first()).toBeVisible()
})

test('inventory keeps product navigation through a slow read and keeps a draft through a failed refresh', async ({page}) => {
  await login(page, 'chenfangyu')
  let respond!: () => void
  const deferred = new Promise<void>(resolve => { respond = resolve })
  await page.route('**/api/inventory?view=overview', async route => { await deferred; await route.continue() }, {times:1})
  try {
    await page.goto('/staff/inventory')
    await page.getByRole('button',{name:'商品与上架',exact:true}).click()
    await expect(page.getByRole('button',{name:'收货与库存',exact:true})).toBeVisible()
    await page.getByRole('button',{name:'收货与库存',exact:true}).click()
  } finally { respond() }
  await page.getByText('物料维护与成本',{exact:true}).click()
  await page.getByRole('button',{name:'新建库存物料',exact:true}).click()
  await page.getByLabel('物料编号',{exact:true}).fill('AUDIT-DRAFT-001')
  await page.route('**/api/inventory?view=overview', route => route.fulfill({status:503,json:{error:{message:'隔离库存失败'}}}), {times:1})
  await page.getByRole('button',{name:/刷新库存/}).first().click()
  await expect(page.getByText('库存刷新失败，保留上次数据及输入',{exact:true})).toBeVisible()
  await expect(page.getByLabel('物料编号',{exact:true})).toHaveValue('AUDIT-DRAFT-001')
  await page.getByRole('button',{name:'重试',exact:true}).click()
  await expect(page.getByText('库存刷新失败，保留上次数据及输入',{exact:true})).toHaveCount(0)
  await expect(page.getByLabel('物料编号',{exact:true})).toHaveValue('AUDIT-DRAFT-001')
})

test('print copies do not hit save and route inheritance survives toggles and explicit copies',async({page},info)=>{
  await login(page)
  await page.goto('/staff/devices')
  const panel=page.locator('.print-ticket-policies'),card=panel.locator('article').first()
  await page.getByText('自动打印规则',{exact:true}).click()
  await expect(card).toBeVisible()
  await panel.getByLabel('修改原因',{exact:true}).fill('隔离浏览器核对继承份数')
  await panel.getByLabel('修改原因',{exact:true}).blur()
  let writes=0
  page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/api/hardware/print-ticket-policies'))writes++})
  for(const width of [320,390,844,1440]) {
    await page.setViewportSize({width,height:844})
    await card.locator('select').evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}))
    const geometry=await card.evaluate(e=>{
      const select=e.querySelector('select')!,button=e.querySelector('button')!,s=select.getBoundingClientRect(),b=button.getBoundingClientRect()
      return {right:s.right,next:b.left,height:s.height,arrowHit:document.elementFromPoint(s.right-5,s.y+s.height/2)===select}
    })
    expect(geometry.right).toBeLessThanOrEqual(geometry.next)
    expect(geometry.height).toBeGreaterThanOrEqual(44)
    expect(geometry.arrowHit).toBe(true)
  }
  await page.setViewportSize({width:390,height:844})
  await card.locator('select').evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}))
  const rect=(await card.locator('select').boundingBox())!
  await page.mouse.click(rect.x+rect.width-5,rect.y+rect.height/2);await page.keyboard.press('Escape')
  expect(writes).toBe(0)
  const save=async(enabled:boolean,copies:number|null)=>{
    await card.locator('input[type=checkbox]').setChecked(enabled)
    await card.locator('select').selectOption(copies===null?'':String(copies))
    const response=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/api/hardware/print-ticket-policies'))
    await card.getByRole('button',{name:'保存',exact:true}).click()
    expect((await response).status()).toBe(200)
    await expect(card.getByRole('button',{name:'保存',exact:true})).toBeEnabled()
    const state=(await (await page.request.get('/api/hardware/print-ticket-policies')).json()).data
    expect(state.find((p:{ticketKind:string})=>p.ticketKind==='bar_production')).toMatchObject({enabled,copies})
  }
  await save(true,2)
  await save(true,null)
  await save(false,null)
  await save(true,null)
  await expect(card.locator('select')).toHaveValue('')
  await card.screenshot({path:info.outputPath('print-inheritance-fixed.png')})
})

test('failed todo refresh preserves the last complete successful time and an initial failure is not loading',async({page},info)=>{
  await login(page)
  const panel=page.locator('.staff-unified-todos')
  await expect(panel.getByRole('button',{name:'刷新待办',exact:true})).toBeEnabled()
  const fixed=new Date();fixed.setUTCMinutes(10,0,0)
  await page.clock.setFixedTime(fixed)
  await panel.getByRole('button',{name:'刷新待办',exact:true}).click()
  await expect(panel.getByRole('button',{name:'刷新待办',exact:true})).toBeEnabled()
  const status = panel.locator('.normalized-section-heading small, small[role=status]')
  const lastSuccess = fixed.toLocaleTimeString('zh-CN', {timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'})
  await expect(status).toContainText(lastSuccess)
  for (const endpoint of ['/api/payments/workbench/todo-summary','/api/hardware/print-jobs/summary']) {
    await page.route('**'+endpoint,r=>r.fulfill({status:503,json:{error:{code:'UNAVAILABLE'}}}))
  }
  await page.route('**/api/payments/workbench?*',r=>r.fulfill({status:503,json:{error:{code:'UNAVAILABLE'}}}))
  await page.route('**/api/hardware/print-jobs?*',r=>r.fulfill({status:503,json:{error:{code:'UNAVAILABLE'}}}))
  await page.clock.setFixedTime(new Date(fixed.getTime()+120000))
  await panel.getByRole('button',{name:'刷新待办',exact:true}).click()
  await expect(panel.getByRole('alert').filter({hasText:'部分待办未能更新'})).toBeVisible()
  await expect(status).toContainText(`最近全部核对成功 ${lastSuccess}`)
  await panel.screenshot({path:info.outputPath('todo-failed-refresh-fixed.png')})
  await page.reload()
  await expect(panel.getByRole('button',{name:'刷新待办',exact:true})).toBeEnabled()
  await expect(panel.locator('.normalized-section-heading small')).toContainText('尚未完整读取各业务待办')
})

test('activity cashier keeps its grouping at narrow and wide widths and its scope stays readable',async({page},info)=>{
  await login(page,'sanmu')
  await page.goto('/staff/payments')
  const empty = page.locator('.cashier-activity-empty')
  await expect(empty.locator('summary')).toContainText('暂无待办')
  await empty.locator('summary').click()
  await expect(empty.getByRole('button', {name: /活动待复核/})).toBeVisible()
  await page.route('**/api/payments/workbench/todo-summary', async route => {
    const response = await route.fetch()
    const body = await response.json()
    body.data.activities.requestedRefund = 2
    await route.fulfill({response, json: body})
  })
  await page.reload()
  await expect(empty).toHaveCount(0)
  await expect(page.getByRole('button', {name: /活动待复核/})).toContainText('2')
  const activity=page.locator('.cashier-activity-worklist')
  await expect(activity).toBeVisible()
  for(const width of [375,390,844,1440]) {
    await page.setViewportSize({width,height:844})
    expect(await activity.evaluate(e=>getComputedStyle(e).display)).toBe('grid')
    expect(await activity.locator('header').evaluate(e=>getComputedStyle(e).display)).toBe('flex')
  }
  await page.setViewportSize({width:390,height:844})
  expect(await page.getByRole('region',{name:'活动完整范围待办'}).getByText(/不受上方普通订单筛选影响/).evaluate(e=>parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(12)
  await activity.screenshot({path:info.outputPath('activity-grouping-fixed.png')})
})
