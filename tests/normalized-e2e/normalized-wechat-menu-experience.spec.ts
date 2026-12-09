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
  const menu=async()=>(await (await guest.get('/api/public/mini/menu/products?limit=100')).json()).data as {categoryCode:string;categoryButtonLabels?:Record<string,string>}[]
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
