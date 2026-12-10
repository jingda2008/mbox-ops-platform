import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'

test('普通顾客菜单读回实际排序，单独设置展示和下单时间，隐藏后仍可编辑', async ({page,context}) => {
  test.setTimeout(90000)
  const fixture = JSON.parse(await readFile('artifacts/normalized-browser/fixture.json','utf8'))
  await page.goto(fixture.staffUrl)
  await page.getByLabel('门店口令').fill(fixture.dailyCredential)
  await page.getByRole('button',{name:/验证设备/}).click()
  await page.getByLabel('员工账号').fill('liyan')
  await page.getByLabel('四位 PIN').fill(fixture.employeePin)
  await page.getByRole('button',{name:/进入工作台/}).click()
  await expect(page.getByTestId('normalized-workspace')).toBeVisible()
  const code = 'SCAN-'+Date.now()
  const ids:string[] = []
  for (const [i,sortOrder] of [800,900].entries()) {
    const result = await page.request.post('/api/catalog/products',{headers:{'idempotency-key':code+i},data:{
      code:code+i, name:'预览核对'+i, categoryCode:'drinks', fulfillmentStation:'bar', status:'active',
      inventoryControlMode:'not_managed', costAmountMinor:500, menuSortOrder:sortOrder, guestVisible:true,
      allowedChannels:['guest_qr','staff_assisted'], standardPrice:{amountMinor:1600,currency:'CNY',reason:'隔离排序核对'},
    }})
    expect(result.ok(),await result.text()).toBe(true)
    ids.push((await result.json()).data.id)
  }
  const guest = await context.newPage()
  const request = guest.waitForRequest(r => r.url().includes('/api/guest/menu/products'))
  await guest.goto(fixture.guestUrl)
  const device = (await request).headers()['x-mbox-guest-device']!
  const actualMenu = async () => {
    const response = await guest.request.get('/api/guest/menu/products?limit=100',{headers:{
      'x-mbox-guest-device':device,'x-mbox-menu-order':'service-window-v1',
    }})
    expect(response.ok(),await response.text()).toBe(true)
    return (await response.json()).data as {productId:string;menuPosition:number;available:boolean}[]
  }
  await page.goto('/staff/inventory')
  await page.getByRole('button',{name:'商品与上架',exact:true}).click()
  const card = page.locator('#catalog-product-'+ids[1])
  const before = await actualMenu()
  expect(before.find(p=>p.productId===ids[1])!.menuPosition).toBeGreaterThan(before.find(p=>p.productId===ids[0])!.menuPosition)
  await card.getByRole('button',{name:'编辑',exact:true}).click()
  let form = page.locator('.catalog-management-form')
  await form.getByLabel('菜单排序').fill('1')
  await form.getByRole('button',{name:'保存并读回验证'}).click()
  await expect(page.getByText(/预览核对1 已保存并从服务端读回/)).toBeVisible()
  await expect(form).toHaveCount(0)
  const after = await actualMenu()
  const position = after.find(p=>p.productId===ids[1])!.menuPosition
  expect(position).toBeLessThan(after.find(p=>p.productId===ids[0])!.menuPosition)
  await expect(card).toContainText('扫码菜单第 '+position+' 位')
  await card.getByRole('button',{name:'预览核对1'}).click()
  form = page.locator('.catalog-management-form')
  await form.getByLabel('按日期和星期设置时段').check()
  const visible = form.getByRole('group',{name:'顾客看得见',exact:true})
  const sale = form.getByRole('group',{name:'顾客能下单',exact:true})
  await sale.getByLabel('全天').uncheck()
  await sale.getByLabel('开始时间').fill('19:30')
  await expect(visible.getByLabel('全天')).toBeChecked()
  await form.getByRole('button',{name:'保存并读回验证'}).click()
  await expect(page.getByText(/预览核对1 已保存并从服务端读回/)).toBeVisible()
  await expect(form).toHaveCount(0)
  await card.getByRole('button',{name:'编辑',exact:true}).click()
  await expect(visible.getByLabel('全天')).toBeChecked()
  await expect(sale.getByLabel('开始时间')).toHaveValue('19:30')
  await sale.getByLabel('结束时间').fill('01:30')
  await sale.getByLabel('次日结束').check()
  await expect(form.getByText('可售时段必须包含在可见时段内')).toBeVisible()
  await visible.getByLabel('全天').uncheck()
  await visible.getByLabel('开始时间').fill('17:00')
  await visible.getByLabel('结束时间').fill('02:00')
  await visible.getByLabel('次日结束').check()
  await expect(form.getByText('可售时段必须包含在可见时段内')).toHaveCount(0)
  await form.getByLabel('顾客菜单可见',{exact:true}).uncheck()
  await form.getByRole('button',{name:'保存并读回验证'}).click()
  await expect(page.getByText(/预览核对1 已保存并从服务端读回/)).toBeVisible()
  await expect(form).toHaveCount(0)
  await expect(card).toContainText('顾客不可见')
  expect((await actualMenu()).some(p=>p.productId===ids[1])).toBe(false)
  await card.getByRole('button',{name:'编辑',exact:true}).click()
  await expect(visible.getByLabel('结束时间')).toHaveValue('02:00')
  await expect(visible.getByLabel('次日结束')).toBeChecked()
  await expect(sale.getByLabel('结束时间')).toHaveValue('01:30')
  await expect(sale.getByLabel('次日结束')).toBeChecked()
})
