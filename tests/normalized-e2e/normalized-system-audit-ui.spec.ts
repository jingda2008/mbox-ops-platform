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
  await page.getByRole('button',{name:/新建原料/}).click()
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

test('cashier repeats an unchanged history search and marks unsubmitted text', async ({page}) => {
  await page.setViewportSize({width:320,height:568})
  await login(page,'sanmu')
  await page.goto('/staff/payments')
  const isHistory = (url: URL) => url.pathname === '/api/payments/workbench' && url.searchParams.get('collectionScope') === 'history'
  const queries: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (isHistory(url)) queries.push(url.searchParams.get('query') ?? '')
  })
  await page.getByRole('button',{name:'历史账单',exact:true}).click()
  const input = page.getByLabel('查找收银订单')
  await input.fill('W20')
  const submit = page.getByRole('button',{name:'查找',exact:true})
  for (const status of [200,503,200]) {
    if (status === 503) await page.route('**/api/payments/workbench?*', route =>
      route.fulfill({status,json:{error:{code:'UNAVAILABLE',message:'隔离网络故障'}}}), {times:1})
    const response = page.waitForResponse(r => isHistory(new URL(r.url())) && new URL(r.url()).searchParams.get('query') === 'W20')
    await submit.click()
    expect((await response).status()).toBe(status)
    const error = page.getByText(/订单更新失败，当前显示上次记录/)
    if (status === 503) await expect(error).toBeVisible()
    else await expect(error).toHaveCount(0)
    await expect(page.getByText(/正在更新订单，当前显示上次读取的记录/)).toHaveCount(0)
    await expect(page.locator('.cashier-search-pending')).toHaveCount(0)
  }
  await input.fill('W12')
  await expect(page.locator('.cashier-search-pending')).toContainText('W20')
  expect(queries).toEqual(['','W20','W20','W20'])
})

test('collapsed order filters remain visible on return and clear in one read without moving the selected day', async ({page}) => {
  await page.setViewportSize({width:320,height:568})
  await login(page,'sanmu')
  await page.getByRole('button',{name:'查单',exact:true}).click()
  const panel = page.locator('.is-order-center')
  const day = page.getByRole('navigation',{name:'常用营业日'})
  const search = panel.getByRole('button',{name:'查找订单',exact:true})
  await day.getByRole('button',{name:'上一营业日'}).click()
  await expect(search).toBeEnabled()
  const date = await day.locator('span').innerText()
  await panel.getByLabel('搜索订单').fill('W19')
  await panel.getByLabel('支付状态').selectOption('paid')
  await panel.locator('.history-more-filters summary').click()
  await panel.getByLabel('桌号',{exact:true}).fill('W19')
  await panel.getByLabel('区域',{exact:true}).fill('室外')
  await panel.getByLabel('下单员工',{exact:true}).fill('小张')
  await search.click()
  await expect(search).toBeEnabled()
  await page.reload()
  const active = panel.locator('.history-active-filters')
  await expect(active).toContainText('区域 室外 · 桌号 W19 · 员工 小张')
  await expect(panel.getByLabel('区域',{exact:true})).toBeHidden()
  const reads: URL[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/operations/history' && url.searchParams.get('view') === 'orders') reads.push(url)
  })
  await active.getByRole('button',{name:'清除筛选'}).click()
  await expect(search).toBeEnabled()
  await expect(panel.getByRole('heading',{name:'订单列表'})).toBeVisible()
  expect(reads).toHaveLength(1)
  expect(Object.fromEntries(reads[0]!.searchParams)).toMatchObject({
    businessDate:date, endDate:date, table:'', employee:'', search:'', area:'', paymentStatus:'', page:'0',
  })
  await page.reload()
  await expect(day).toContainText(date)
  await expect(active).toHaveCount(0)
  await expect(panel.getByLabel('搜索订单')).toHaveValue('')
  expect(await page.locator('html').evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
})

test('bottom pagination brings the first new order or a failed read into view', async ({page}) => {
  await page.setViewportSize({width:320,height:568})
  await login(page,'sanmu')
  await page.route('**/api/operations/history?*', async route => {
    const params = new URL(route.request().url()).searchParams
    if (params.get('view') !== 'orders') return route.continue()
    const index = Number(params.get('page') ?? 0)
    if (index === 2) return route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'暂时无法读取'}}})
    const response = await route.fetch()
    const body = await response.json()
    body.data.page = index
    body.data.hasMore = true
    body.data.orders = Array.from({length:15}, (_, i) => ({
      id:`order-${index}-${i}`, publicId:`PAGE-${index}-${i}`, tableCode:`W${i+1}`, employeeName:null,
      submittedAt:'2026-12-02T12:00:00Z',status:'submitted',paymentStatus:'unpaid',totalMinor:1000,items:[],
    }))
    await route.fulfill({response,json:body})
  })
  await page.goto('/staff/orders')
  const next = page.getByRole('navigation',{name:'订单结果翻页'}).getByRole('button',{name:'下一页'})
  await next.click()
  const first = page.locator('.history-order-card').first()
  await expect(first).toContainText('PAGE-1-0')
  await expect(first).toBeInViewport({ratio:1})
  await expect(page.getByRole('heading',{name:'订单列表'})).toBeFocused()
  await next.click()
  await expect(page.locator('.is-order-center > [role=alert]')).toBeInViewport({ratio:1})
  await expect(first).toContainText('PAGE-1-0')
})

test('todo counts distinguish waiting items, other domains and stale reads', async ({page}) => {
  await page.setViewportSize({width:320,height:568})
  let fail = false
  await page.route('**/api/operations', async route => {
    if (fail) return route.fulfill({status:503,json:{error:{code:'UNAVAILABLE'}}})
    const response = await route.fetch()
    const body = await response.json()
    body.data.tasks = [{id:'waiting',tableCode:'W2',title:'顾客呼叫',assignedEmployeeId:'other',assignedToActor:false}]
    await route.fulfill({response,json:body})
  })
  await login(page,'tom')
  const panel = page.locator('.staff-unified-todos')
  const state = panel.getByRole('group',{name:'待办处理状态'})
  await expect(state.getByRole('button',{name:'等待处理',exact:true})).toContainText('1')
  await panel.getByRole('button',{name:'查看等待事项'}).click()
  await expect(panel.locator('[data-todo-id="service:waiting"]')).toBeVisible()
  const domain = panel.getByLabel('待办业务')
  await expect(domain.locator('option[value="print"]')).toHaveCount(0)
  await domain.selectOption('refund')
  await panel.getByRole('button',{name:'查看全部业务'}).click()
  await expect(domain).toHaveValue('all')
  await expect(panel.locator('[data-todo-id="service:waiting"]')).toBeVisible()
  expect(await page.locator('html').evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  fail = true
  await panel.getByRole('button',{name:'刷新待办'}).click()
  await expect(panel.getByText('部分待办未能更新')).toBeVisible()
  await expect(state.locator('b')).toHaveCount(0)
  await expect(panel.locator('[data-todo-id="service:waiting"]')).toContainText('上次数据')
})

test('member benefit checkboxes align with their labels and toggling the row only edits the draft', async ({page}) => {
  await login(page,'liyan')
  await page.goto('/staff/member-management')
  const rows = page.locator('.customer-experience-management .staff-module-form label.catalog-check')
  const toggle = rows.filter({hasText:'保级时发放'})
  await expect(toggle).toBeVisible()
  const writes: string[] = []
  page.on('request', r => {
    if (r.method() !== 'GET' && r.url().includes('/api/staff/')) writes.push(new URL(r.url()).pathname)
  })
  for (const width of [320,360,1280]) {
    await page.setViewportSize({width,height:720})
    const metrics = await rows.evaluateAll(labels => labels.map(label => {
      const row = label.getBoundingClientRect()
      const check = label.querySelector('input')!.getBoundingClientRect()
      return {height:row.height, inside:check.right <= row.right && check.left >= row.left, width:check.width}
    }))
    expect(metrics.length).toBeGreaterThanOrEqual(4)
    for (const metric of metrics) {
      expect(metric.height).toBeGreaterThanOrEqual(44)
      expect(metric.inside).toBe(true)
      expect(metric.width).toBeLessThanOrEqual(24)
    }
  }
  const box = toggle.getByRole('checkbox')
  const original = await box.isChecked()
  await toggle.click()
  await expect(box).toBeChecked({checked:!original})
  await toggle.click()
  await expect(box).toBeChecked({checked:original})
  expect(writes).toEqual([])
})

test('phone shortcut sheet isolates background controls, restores focus and closes on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await login(page, 'liyan')
  const open = page.getByRole('button', { name: '全部岗位入口' })
  const sheet = page.getByRole('dialog', { name: '全部工作入口' })
  await open.click()
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('button', { name: '关闭', exact: true })).toBeFocused()
  // Modal dialogs keep the background in the DOM but prevent interaction with it.
  await page.getByRole('button', { name: '刷新工作台' }).evaluate(button => (button as HTMLElement).focus())
  await expect(sheet.getByRole('button', { name: '关闭', exact: true })).toBeFocused()
  await sheet.getByRole('button', { name: '收银', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(open).toBeFocused()
  const nav = page.getByRole('navigation', { name: '岗位快捷功能' })
  await expect(nav.getByRole('button', { name: '订单中心' })).toBeVisible()
  await open.click()
  await expect(sheet).toBeVisible()
  await page.mouse.click(16, 10)
  await expect(sheet).toHaveCount(0)
  await open.click()
  await expect(sheet).toBeVisible()
  await page.setViewportSize({ width: 1024, height: 768 })
  await expect(sheet).toHaveCount(0)
  await expect(page.getByRole('button', { name: '刷新工作台' })).toBeEnabled()
})

test('phone tabs return to the top without a duplicate route and preserve the current table filter', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await login(page, 'liyan')
  const live = page.getByRole('navigation', { name: '岗位快捷功能' }).getByRole('button', { name: '现场', exact: true })
  await live.click()
  const filter = page.getByRole('group', { name: '桌台显示范围' }).getByRole('button', { name: /^全部/ })
  await filter.click()
  await expect(page.locator('.staff-utility-bar').getByRole('button', { name: '刷新现场' })).toBeVisible()
  const previousLength = await page.evaluate(() => history.length)
  await page.evaluate(() => window.scrollTo(0, 340))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200)
  await live.click()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  expect(await page.evaluate(() => history.length)).toBe(previousLength)
  await expect(filter).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '返回上一页' }).click()
  await expect(page.getByTestId('normalized-workspace')).toBeVisible()
})

test('phone cashier opens on search, keeps the money context and clears an applied filter in one tap', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await login(page, 'sanmu')
  await page.goto('/staff/payments')
  const scope = page.getByRole('navigation', { name: '账款范围' })
  const cashier = page.locator('.cashier-workbench')
  const filter = cashier.getByRole('combobox', { name: '支付状态', exact: true })
  const overview = cashier.locator('.cashier-scope-overview')
  await expect(filter).toBeVisible()
  await expect(scope.getByRole('button', { name: '收银待办' })).toHaveAttribute('aria-pressed', 'true')
  await expect(overview).toBeHidden()
  await expect(cashier.locator('.cashier-workbench-search')).toBeInViewport()
  const requests: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/payments/workbench') requests.push(url.searchParams.get('paymentState') ?? 'all')
  })
  await filter.selectOption('unpaid')
  const reset = cashier.getByRole('button', { name: '清除筛选', exact: true })
  await expect(reset).toBeEnabled()
  await reset.click()
  await expect(filter).toHaveValue('all')
  await expect(reset).toHaveCount(0)
  await expect.poll(() => requests).toEqual(['unpaid', 'all'])
  await scope.getByRole('button', { name: '未结账款' }).click()
  await expect(overview.getByText(/账面余额/)).toBeVisible()
  await scope.getByRole('button', { name: '历史账单' }).click()
  await expect(overview).toBeVisible()
  await cashier.locator('.cashier-date-filter summary').click()
  await cashier.getByLabel('起始营业日').fill('2026-10-01')
  await expect(overview).toContainText('2026-10-01')
  await expect(cashier.getByRole('button', { name: '清除筛选及日期' })).toBeEnabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
})

test('phone reservations have one refresh and keep the list and priority queue current', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await login(page, 'liyan')
  await page.goto('/staff/reservations')
  const list = page.getByRole('region', { name: '预约工作台' })
  await expect(page.getByRole('heading', { name: '预约与到店', exact: true })).toHaveCount(1)
  await expect(list.getByRole('button', { name: '刷新', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '优先安排队列' })).toBeVisible()
  const ready = ['/api/operations','/api/staff/reservations','/api/staff/reservation-intake'].map(path =>
    page.waitForResponse(response => new URL(response.url()).pathname === path && response.ok()))
  await page.getByRole('button', { name: '刷新预约', exact: true }).click()
  await Promise.all(ready)
  await expect(list.getByRole('button', { name: '搜索预约' })).toBeInViewport()
  const row = list.locator('.staff-reservation-ranges button')
  expect(await row.evaluateAll(nodes => new Set(nodes.map(node => node.getBoundingClientRect().top)).size)).toBe(1)
})

test('choosing an order payment status searches once and keeps the business day', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await login(page, 'sanmu')
  await page.getByRole('button', {name:'查单',exact:true}).click()
  const orders = page.locator('.is-order-center')
  await orders.getByRole('button', { name: '上一营业日' }).click()
  const date = await orders.locator('.history-date-presets span').innerText()
  await expect(orders.getByRole('button', { name: '查找订单' })).toBeEnabled()
  const reads: URL[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/operations/history' && url.searchParams.get('view') === 'orders') reads.push(url)
  })
  await orders.getByLabel('搜索订单').fill('W3')
  await orders.getByLabel('支付状态').selectOption('paid')
  await expect(orders.getByRole('button', { name: '清除筛选' })).toBeEnabled()
  expect(reads).toHaveLength(1)
  expect(Object.fromEntries(reads[0]!.searchParams)).toMatchObject({ search:'W3', paymentStatus:'paid', businessDate:date })
  await orders.getByRole('button', { name: '清除筛选' }).click()
  await expect(orders.getByRole('button', { name: '查找订单' })).toBeEnabled()
  expect(reads).toHaveLength(2)
  expect(Object.fromEntries(reads[1]!.searchParams)).toMatchObject({ search:'', paymentStatus:'', businessDate:date })
})

for (const [view, employee] of [['approvals', 'hugu'], ['publish', 'chenfangyu']] as const) {
  test(`rule ${view} offers one refresh that reloads the queue`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await login(page, employee)
    await page.goto('/staff/member-rule-' + view)
    const reload = page.getByRole('button', {name:'刷新配置'})
    await expect(reload).toBeEnabled()
    await expect(page.locator('.staff-module-bar').getByRole('button', {name:/刷新/})).toHaveCount(0)
    const refreshed = page.waitForResponse(response =>
      response.url().endsWith('/api/staff/loyalty/configuration-center?view=' + view) && response.ok())
    await reload.click()
    await refreshed
    await expect(reload).toBeEnabled()
  })
}
