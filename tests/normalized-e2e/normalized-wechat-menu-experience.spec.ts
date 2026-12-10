import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {expect,test} from '@playwright/test'

test('保存运营名称、顾客回读与点单抽样按环境汇总',async({page,context,playwright,baseURL})=>{
  const fixture=JSON.parse(await readFile('artifacts/normalized-browser/fixture.json','utf8'))
  await page.goto(fixture.staffUrl)
  await page.getByLabel('门店口令').fill(fixture.dailyCredential)
  await page.getByRole('button',{name:/验证设备/}).click()
  await page.getByLabel('员工账号').fill('liyan')
  await page.getByLabel('四位 PIN').fill(fixture.employeePin)
  await page.getByRole('button',{name:/进入工作台/}).click()
  await expect(page.getByTestId('normalized-workspace')).toBeVisible()
  const device=randomUUID(), guest=await playwright.request.newContext({baseURL,extraHTTPHeaders:{'x-mbox-guest-device':device}})
  const writeHeaders=()=>({'idempotency-key':randomUUID()})
  expect((await guest.post('/api/public/reservation/session',{headers:writeHeaders(),data:{provider:'anonymous',providerAssertion:randomUUID(),deviceFingerprint:device}})).ok()).toBeTruthy()
  const menu=async()=>(await (await guest.get('/api/public/mini/menu/products?limit=100')).json()).data as {productId:string;description?:string;descriptionTranslations?:Record<string,string>;categoryCode:string;categoryButtonLabels?:Record<string,string>}[]
  const cats=await (await context.request.get('/api/catalog/menu-categories')).json()
  const items=await menu(),category=cats.data.find((c:{code:string})=>items.some(p=>p.categoryCode===c.code))
  expect(category).toBeTruthy()
  const path='/api/catalog/menu-categories/'+category.code
  const save=(buttonLabels:Record<string,string>)=>context.request.patch(path,{headers:writeHeaders(),data:{buttonLabels}})
  try {
    expect((await save({zh:'试饮',en:'Tasting'})).ok()).toBeTruthy()
    expect((await menu()).find(p=>p.categoryCode===category.code)?.categoryButtonLabels).toEqual({zh:'试饮',en:'Tasting'})
    expect((await save({unknown:'x'})).status()).toBe(400)
  } finally {expect((await save(category.buttonLabels || {})).ok()).toBeTruthy()}
  const products=await (await context.request.get('/api/catalog/products?limit=100')).json()
  const product=products.data.find((p:{id:string})=>items.some(row=>row.productId===p.id))
  expect(product).toBeTruthy()
  const productPath='/api/catalog/products/'+product.id
  const initial=product.productSnapshot
  const patch=(productSnapshot:Record<string,unknown>)=>context.request.patch(productPath,{headers:writeHeaders(),data:{productSnapshot}})
  const description='测试新配方'
  const snapshot={...initial,description,menuDescriptionI18n:{source:description,translations:{en:'House recipe',xx:'ignored'}}}
  try {
    expect((await patch(snapshot)).ok()).toBeTruthy()
    expect((await menu()).find(p=>p.productId===product.id)?.descriptionTranslations).toEqual({en:'House recipe'})
    expect((await patch({...snapshot,description:'已更换配方'})).ok()).toBeTruthy()
    expect((await menu()).find(p=>p.productId===product.id)?.descriptionTranslations).toBeUndefined()
  } finally {expect((await patch(initial)).ok()).toBeTruthy()}
  const batch={batchId:randomUUID(),version:'1.0.0-acceptance.'+Date.now(),environment:'develop',samples:[{network:'wifi',stage:'add',ms:84,ok:true},{network:'wifi',stage:'add',ms:120000,ok:false}]}
  const endpoint='/api/public/mini/order-samples'
  for(let i=0;i<2;i++) expect((await guest.post(endpoint,{data:batch})).status()).toBe(204)
  expect((await guest.post(endpoint,{data:{...batch,samples:[{stage:'unknown'}]}})).status()).toBe(400)
  const metrics='/api/staff/customer-experience/analytics/wechat-order'
  expect((await guest.get(metrics)).ok()).toBeFalsy()
  const stats=async(env:string)=>(await (await context.request.get(metrics+'?environment='+env)).json()).data as {version:string;samples:number;failures:number;p95:number}[]
  expect((await stats('develop')).find(r=>r.version===batch.version)).toMatchObject({samples:2,failures:1,p95:84})
  expect((await stats('release')).some(r=>r.version===batch.version)).toBe(false)
  await guest.dispose()
})

test('员工从商品与上架巡检图片、编辑菜单名称，从体验分析查看抽样',async({page},info)=>{
  const fixture=JSON.parse(await readFile('artifacts/normalized-browser/fixture.json','utf8'))
  await page.setViewportSize({width:390,height:844})
  await page.goto(fixture.staffUrl)
  await page.getByLabel('门店口令').fill(fixture.dailyCredential)
  await page.getByRole('button',{name:/验证设备/}).click()
  await page.getByLabel('员工账号').fill('liyan')
  await page.getByLabel('四位 PIN').fill(fixture.employeePin)
  await page.getByRole('button',{name:/进入工作台/}).click()
  await expect(page.getByTestId('normalized-workspace')).toBeVisible()
  await page.goto('/staff/inventory')
  await page.getByRole('button',{name:'商品与上架',exact:true}).click()
  await page.route(/menu-thumbnail|variant=menu320/,route=>route.abort('failed'))
  await page.getByText('菜单分类、图片与时段预览',{exact:true}).click()
  await page.getByText('菜单图片巡检',{exact:true}).click()
  await page.getByRole('button',{name:'检查在售商品图片'}).click()
  await expect(page.getByText(/已查 \d+ 项/)).toBeVisible({timeout:30000})
  const issues=page.getByRole('button',{name:'更换图片'})
  await expect(issues.first()).toBeVisible()
  await issues.first().click()
  await expect(page.getByLabel('商品名称',{exact:true})).toBeVisible()
  await page.locator('.catalog-management-form').getByRole('button',{name:'取消',exact:true}).click()
  await page.locator('.catalog-menu-category-list article button').first().click()
  await page.getByText('按钮短名与外语名称',{exact:true}).click()
  await expect(page.getByLabel('English',{exact:true})).toBeVisible()
  await page.locator('.catalog-menu-category-form').screenshot({path:info.outputPath('菜单分类运营入口.png')})
  await page.goto('/staff/customer-experience#work=experience-analysis')
  const panel=page.locator('details').filter({has:page.locator('summary').filter({hasText:'微信点单体验'})}).last()
  await panel.locator('summary').click()
  await expect(panel.getByLabel('版本环境')).toHaveValue('release')
  await panel.getByLabel('版本环境').selectOption('develop')
  await expect(panel.getByText(/次.*P95|次.*ms|近 7 天暂无样本/).first()).toBeVisible()
  await panel.screenshot({path:info.outputPath('门店点单体验统计.png')})
})
