import {readFile} from 'node:fs/promises'
import {expect, test, type Page} from '@playwright/test'

async function openListing(page:Page) {
  const fixture = JSON.parse(await readFile('artifacts/normalized-browser/fixture.json','utf8'))
  await page.goto(fixture.staffUrl)
  await page.getByLabel('门店口令').fill(fixture.dailyCredential)
  await page.getByRole('button',{name:/验证设备/}).click()
  await page.getByLabel('员工账号').fill('liyan')
  await page.getByLabel('四位 PIN').fill(fixture.employeePin)
  await page.getByRole('button',{name:/进入工作台/}).click()
  await expect(page.getByTestId('normalized-workspace')).toBeVisible()
  await page.goto('/staff/inventory#work=products')
  await page.getByRole('button',{name:'新增商品',exact:true}).click()
  return fixture
}

test('新酒款从建档继续配方，再由员工确认扫码上架', async ({page}) => {
  const fixture = await openListing(page)
  const form = page.locator('.catalog-management-form')
  const name = '隔离上架验证'+Date.now()
  await form.getByLabel('商品名称',{exact:true}).fill(name)
  await form.getByLabel('顾客菜单分类').selectOption('drinks')
  await form.getByLabel('标准售价').fill('68')
  await expect(form.getByLabel('商品编号')).toHaveValue(/^MENU-/)
  let creates = 0
  page.on('request',r=>{if(r.method()==='POST' && r.url().endsWith('/api/catalog/products')) creates++})
  await form.getByRole('button',{name:'建档并继续配方'}).click()
  await expect(form.getByRole('button',{name:'配方与库存',exact:true})).toHaveAttribute('aria-pressed','true')
  await expect(form.getByLabel('本次商品设置')).toContainText(name)
  await form.getByLabel('找配方原料').fill('BROWSER-E2E-')
  const first = form.locator('.catalog-recipe-items article').first()
  await first.getByRole('checkbox').check()
  await first.getByLabel('每份用量').fill('1')
  await expect(form.getByRole('button',{name:'保存商品修改'})).toHaveCount(0)
  await form.getByRole('button',{name:'上架设置',exact:true}).click()
  await form.getByRole('button',{name:'保存商品修改'}).click()
  await expect(page.getByText(/配方用量还有修改/)).toBeVisible()
  await form.getByRole('button',{name:'保存配方并继续上架'}).click()
  await expect(form.getByRole('button',{name:'上架设置',exact:true})).toHaveAttribute('aria-pressed','true')
  const read = async () => (await (await page.request.get('/api/catalog/products?status=all&search='+encodeURIComponent(name))).json()).data[0]
  expect((await read()).status).toBe('inactive')
  await form.getByRole('button',{name:'设为在售并开放顾客扫码'}).click()
  expect((await read()).status).toBe('inactive')
  await form.getByRole('button',{name:'保存上架设置'}).click()
  await expect(page.getByText(new RegExp(name+' 已保存并从服务端读回 · 顾客可见 · 可扫码下单'))).toBeVisible()
  const guest = await page.context().newPage()
  const firstRead = guest.waitForRequest(r=>r.url().includes('/api/guest/menu/products'))
  await guest.goto(fixture.guestUrl)
  const guestDevice = (await firstRead).headers()['x-mbox-guest-device']!
  const actual = await guest.request.get('/api/guest/menu/products?search='+encodeURIComponent(name),{headers:{'x-mbox-guest-device':guestDevice,'x-mbox-menu-order':'service-window-v1'}})
  expect((await actual.json()).data).toEqual([expect.objectContaining({name,available:true})])
  expect(creates).toBe(1)
})


test('不跟踪库存的小吃核对售价与成本后直接上架', async ({page}) => {
  await openListing(page)
  const form = page.locator('.catalog-management-form')
  const name = '隔离小吃'+Date.now()
  await form.getByLabel('商品名称',{exact:true}).fill(name)
  await form.getByLabel('顾客菜单分类').selectOption({label:'— 小食'})
  await form.getByLabel('库存方式').selectOption('not_managed')
  await expect(form.getByRole('button',{name:'配方与库存',exact:true})).toHaveCount(0)
  await form.getByLabel('标准售价').fill('18')
  await form.getByRole('button',{name:'准备扫码上架'}).click()
  await expect(page.getByText('上架前请先填写每份成本金额。')).toBeVisible()
  await form.getByLabel('成本金额').fill('5')
  await form.getByRole('button',{name:'准备扫码上架'}).click()
  await expect(form.getByLabel('销售状态')).toHaveValue('active')
  await form.getByRole('button',{name:'保存上架设置'}).click()
  await expect(page.getByText(new RegExp(name+' 已保存并从服务端读回 · 顾客可见 · 可扫码下单'))).toBeVisible()
})
