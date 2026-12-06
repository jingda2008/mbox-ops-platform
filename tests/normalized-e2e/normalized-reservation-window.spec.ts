import {readFile} from 'node:fs/promises'
import {expect,test} from '@playwright/test'

test('staff changes the booking window and the guest calendar follows',async({page,context},testInfo)=>{
  const fixture=JSON.parse(await readFile(process.env.NORMALIZED_E2E_FIXTURE_FILE??'artifacts/normalized-browser/fixture.json','utf8'))
  await page.setViewportSize({width:390,height:844})
  await page.goto('/staff/reservations')
  await page.getByLabel('门店口令').fill(fixture.dailyCredential)
  await page.getByRole('button',{name:/验证设备/}).click()
  await page.getByLabel('员工账号').fill('chenfangyu')
  await page.getByLabel('四位 PIN').fill(fixture.employeePin)
  await page.getByRole('button',{name:/进入工作台/}).click()
  const settings=page.locator('.staff-reservation-window')
  await settings.getByText('可预约范围',{exact:true}).click()
  const days=settings.getByRole('spinbutton',{name:'最多提前（天）'})
  await expect(days).toHaveValue('90')
  const save=settings.getByRole('button',{name:'保存范围'})
  await expect(save).toBeDisabled()
  await days.fill('366')
  await expect(save).toBeDisabled()
  await days.fill('7')
  await save.click()
  await expect(settings.getByText('已保存，顾客最多可提前 7 天预约。',{exact:true})).toBeVisible()
  try {
    await settings.screenshot({path:testInfo.outputPath('可预约范围-390.png')})
    const guest=await context.newPage()
    await guest.goto(fixture.reservationUrl)
    await expect(guest.getByLabel('日期',{exact:true}).locator('option')).toHaveCount(8)
    await guest.close()
    await page.reload()
    await settings.getByText('可预约范围',{exact:true}).click()
    await expect(days).toHaveValue('7')
  } finally {
    if (!await days.isVisible()) await settings.getByText('可预约范围',{exact:true}).click()
    await days.fill('90')
    await save.click()
    await expect(settings.getByText('已保存，顾客最多可提前 90 天预约。',{exact:true})).toBeVisible()
  }
})

test('a phone booking takes a single confirmation and appears in the staff list',async({page},testInfo)=>{
  const fixture=JSON.parse(await readFile(process.env.NORMALIZED_E2E_FIXTURE_FILE??'artifacts/normalized-browser/fixture.json','utf8'))
  await page.setViewportSize({width:390,height:844})
  await page.goto('/staff/reservations')
  await page.getByLabel('门店口令').fill(fixture.dailyCredential)
  await page.getByRole('button',{name:/验证设备/}).click()
  await page.getByLabel('员工账号').fill('liyan')
  await page.getByLabel('四位 PIN').fill(fixture.employeePin)
  await page.getByRole('button',{name:/进入工作台/}).click()
  await page.getByRole('button',{name:'历史查询',exact:true}).click()
  const registration=page.getByRole('region',{name:'预约名额与实际接待'})
  await registration.getByRole('button',{name:'登记预约',exact:true}).click()
  const form=registration.getByRole('form',{name:'电话预约登记'})
  const date=new Date(Date.now()+(2*24+8)*3600000).toISOString().slice(0,10)
  const customer='隔离电话登记'
  await form.getByLabel('顾客称呼').fill(customer)
  await form.getByLabel('手机号或微信').fill('13800138000')
  await form.getByLabel('到店日期（上海）',{exact:true}).fill(date)
  await form.getByLabel('到店时间（上海）',{exact:true}).fill('20:30')
  await form.getByLabel('预约人数').fill('3')
  await expect(form.getByLabel('预计结束时间',{exact:true})).toBeHidden()
  await form.screenshot({path:testInfo.outputPath('电话预约登记-390.png')})
  const created=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname==='/api/staff/reservation-receptions')
  await form.getByRole('button',{name:'登记预约',exact:true}).click()
  const result=await created
  expect(result.status()).toBe(201)
  const request=result.request().postDataJSON()
  expect(request).toMatchObject({source:'phone',initialStatus:'confirmed',guestCount:3})
  expect(Date.parse(request.expectedEndAt)-Date.parse(request.arrivalAt)).toBe(240*60_000)
  await expect(form).toHaveCount(0)
  await expect(registration.getByRole('status')).toContainText('预约已登记')
  await expect(page.getByRole('button',{name:'当前营业日',exact:true})).toHaveAttribute('aria-pressed','true')
  const record=page.getByRole('region',{name:'预约工作台'}).locator('.staff-reservation-card').filter({hasText:customer})
  await expect(record).toContainText('已确认')
})

test('carryover reminder opens only pending reservations across pages and clears a previous search',async({page})=>{
  const fixture = JSON.parse(await readFile(process.env.NORMALIZED_E2E_FIXTURE_FILE ?? 'artifacts/normalized-browser/fixture.json', 'utf8'))
  const rows = Array.from({length:52}, (_, i) => ({
    id:`inbox-${i}`, publicId:`INBOX-E2E-${i}`, customerName:`预约顾客${i}`,
    status:i === 51 ? 'confirmed' : 'pending', arrivalAt:'2026-12-01T12:00:00Z',
    expectedEndAt:'2026-12-01T15:00:00Z', guestCount:2, contactAvailable:false, source:'employee',
    seatPreference:'no_preference', note:null, tableLocks:[],
  }))
  await page.route('**/api/staff/reservations/pending-counts', route => route.fulfill({json:{data:{current:0,carryover:51}}}))
  await page.route(url=>url.pathname === '/api/staff/reservations', route=>{
    const params = new URL(route.request().url()).searchParams
    let matching = params.get('range') === 'carryover' ? rows : []
    if (params.has('status')) matching = matching.filter(r => r.status === params.get('status'))
    if (params.has('search')) matching = matching.filter(r => r.customerName.includes(params.get('search')!))
    const start = Number(params.get('page') ?? 0) * 50
    const size = params.has('page') ? 50 : 500
    return route.fulfill({json:{data:matching.slice(start,start+size),hasMore:matching.length > start+size}})
  })
  await page.setViewportSize({width:320,height:844})
  await page.goto('/staff/reservations')
  await page.getByLabel('门店口令').fill(fixture.dailyCredential)
  await page.getByRole('button',{name:/验证设备/}).click()
  await page.getByLabel('员工账号').fill('liyan')
  await page.getByLabel('四位 PIN').fill(fixture.employeePin)
  await page.getByRole('button',{name:/进入工作台/}).click()
  const list=page.getByRole('region',{name:'预约工作台'})
  await list.getByRole('searchbox').fill('之前的查询')
  await list.getByRole('button',{name:'搜索预约'}).click()
  const notice=page.getByLabel('新预约待接单提醒')
  await expect(notice.getByRole('button')).toHaveCount(1)
  await notice.getByRole('button',{name:/跨日.*51/}).click()
  await expect(list.getByRole('searchbox')).toHaveValue('')
  await expect(list.locator('article')).toHaveCount(50)
  const pages=page.getByRole('navigation',{name:'待确认预约分页'})
  await pages.getByRole('button',{name:'下一页'}).click()
  await expect(list.locator('article')).toHaveCount(1)
  await expect(list.getByText('预约顾客50',{exact:true})).toBeVisible()
  await list.getByRole('button',{name:'查看全部状态'}).click()
  await expect(list.getByRole('searchbox')).toHaveValue('')
  await expect(list.locator('article')).toHaveCount(52)
  await expect(list.getByText('预约顾客51',{exact:true})).toBeVisible()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBe(0)
})
