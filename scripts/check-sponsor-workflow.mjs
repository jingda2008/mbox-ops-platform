import {build} from 'esbuild'
import {chromium} from 'playwright'
import {mkdirSync} from 'node:fs'
mkdirSync('tmp',{recursive:true})
import assert from 'node:assert/strict'
await build({entryPoints:['scripts/sponsor-workflow.fixture.tsx'],bundle:true,jsx:'automatic',outfile:'tmp/check398.js',define:{'import.meta.env':'{}','process.env.NODE_ENV':'"production"'},loader:{'.woff2':'dataurl','.svg':'dataurl','.png':'dataurl','.webp':'dataurl'}})
const browser=await chromium.launch({headless:true})
try{for(const width of [320,390])for(const mode of ['service','manage','owner','cashier','batch','weak']){
 const page=await browser.newPage({viewport:{width,height:width===320?568:844},isMobile:true,hasTouch:true})
 page.setDefaultTimeout(3000)
 page.on('pageerror',e=>console.error(e))
 const session='9123dc7b-7530-4859-8d38-1f0d4f2241ab'
 const grant={id:'auth1',home:'VIP1',remaining:2000,who:'本次同行客人',expires:new Date(Date.now()+3600000).toISOString(),tail:'3456',tables:['VIP1','VIP2','VIP3']}
 let registered=false,calls=0
 await page.route('**/*',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname
  if(path==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><link rel="stylesheet" href="/check398.css"><script src="/check398.js"></script>'})
  if(path.startsWith('/check398.'))return route.fulfill({path:'tmp'+path})
  if(path==='/api/commerce/points-sponsorship'){
   const data=req.postDataJSON()
   if(data.action==='option')return route.fulfill({json:{data:{features:{pay:true},grants:mode==='weak'?[grant]:[]}}})
   if(data.action==='order-result'){
    assert.equal(req.headers()['idempotency-key'],await page.evaluate(()=>sessionStorage.getItem('sent-key')))
    return route.fulfill({json:{data:{id:grant.id,orderNo:'SAMPLE-ORDER',points:78}}})
   }
   if(data.action==='authorize'){assert(req.headers()['idempotency-key']);assert.equal(data.cap,2000);assert.deepEqual(data.tables.map(t=>t.code),grant.tables);assert(data.consent);grant.who=data.who;grant.expires=new Date(Date.now()+data.hours*3600000).toISOString();registered=true}
   if(mode==='service'&&calls++===0)return route.fulfill({status:409,json:{error:{message:'测试读取失败'}}})
   return route.fulfill({json:{data:data.action==='board'?{features:{authorize:true,pay:true,batch:true},manage:mode==='manage',choices:[{id:session,code:'VIP1',version:'1'},{id:'away',code:'VIP2',version:'1'},{id:'other',code:'VIP3',version:'1'}],grants:registered||mode==='service'?[grant]:[]}:data.action==='identify'?{memberNo:'123456',phoneTail:'0001',available:11000}:{id:'auth1'}}})
  }
  return route.abort()
 })
 const button=name=>page.getByRole('button',{name,exact:true})
 const shot=async tag=>{
   const metrics=await page.evaluate(()=>[...document.querySelectorAll('button:not(:disabled),summary')].filter(b=>b.offsetHeight&&(!document.querySelector('dialog[open]')||b.closest('dialog'))).map(b=>[b.textContent?.trim().slice(0,13),...['x','y','width','height'].map(k=>Math.round(b.getBoundingClientRect()[k]))]))
   console.log(width,mode,tag,JSON.stringify(metrics))
   await page.screenshot({path:'tmp/'+mode+'-'+width+'-'+tag+'.png'});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)}
 try{
 await page.goto('http://127.0.0.1:38998/?'+mode)
 if(mode==='batch'){
   await page.locator('summary').click()
   await page.locator('.sponsor-row').first().click()
   const boxes=page.getByRole('checkbox')
   await boxes.nth(0).check()
   await boxes.nth(1).check()
   assert(await boxes.nth(2).isDisabled())
   await boxes.nth(3).check()
   await shot('bill')
   await button('确认扣 1200 分结清原单').click()
   await page.getByText(/模拟网络中断/).waitFor()
   await page.reload()
   await page.locator('summary').click()
   await button('核对原结果，不重新扣分').click()
   await page.getByText(/已结清 2 单，共 1200 分/).waitFor()
   await page.getByText(/剩余 800 分/).waitFor()
   await shot('resolved')
 }else if(mode==='manage'||mode==='service'||mode==='weak'){
  if(mode==='weak')await button('VIP1 代付').click()
  else await button('会员代付').click()
  if(mode==='manage'){
    await page.locator('dialog').getByLabel('手机号或会员号',{exact:true}).fill('13800000001')
    await button('核对会员').click()
    await button('VIP2').click()
    await button('VIP3').click()
    const cap=page.getByLabel('共用上限（分）')
    assert.equal(await cap.inputValue(),'')
    await cap.fill('2000')
    await page.getByRole('checkbox',{name:/已核对本人/}).check()
    await shot('grant')
    await button('登记并选用 · 共 3 桌').click()
    assert(registered)
  }else if(mode==='service'){
    await button('刷新授权').click()
    await button('本单用 VIP1 会员积分').click()
  }
  await page.waitForFunction(()=>document.body.innerText.includes('授权')||document.body.innerText.includes('代付上限'))
  await page.waitForTimeout(260);assert.equal(await page.getByText('按本桌购物车使用会员积分').count(),0);await shot('menu')
  await button('加入依云矿泉水').click()
  if(mode!=='weak'){
    const add=page.getByRole('button',{name:/增加依云矿泉水|加入依云矿泉水/}).first()
    for(let i=1;i<10;i++)await add.click()
  }
  await page.locator('.menu-cart-summary').click()
  await shot('drawer');await button('核对代付').click()
  await page.getByText(mode==='weak'?/授权预计剩余 1922 分/:/授权预计剩余 1220 分/).last().waitFor()
  await shot('confirm')
  await button('确认扣分并上单').click()
  const result=await page.evaluate(()=>window.receipt)
  if(mode==='weak'){
    await button('核对原代付').waitFor()
    await page.reload()
    await button('核对原代付').waitFor()
    await shot('pending')
    await button('核对原代付').click()
    await page.waitForFunction(()=>window.message?.includes('SAMPLE-ORDER'))
    assert.equal(await page.evaluate(()=>window.receipt),undefined)
  }else await page.waitForFunction(()=>!!window.message)
  assert.equal(result.sponsorship.id,'auth1')
  assert.equal(result.sponsorship.points,mode==='weak'?78:780)
  assert.equal(result.sponsorship.reviewed[0].quantity,mode==='weak'?1:10)
  assert.equal(result.settlementMode,'table_tab')
  assert(!JSON.stringify(result).includes('13800000001'))
 }else{
  if(mode==='owner'){
   await page.getByLabel('会员号',{exact:true}).fill('123456')
   await button('扣减').click()
   await page.getByLabel('变动积分').fill('500')
   assert(await button('直接扣分').isVisible())
   await page.getByLabel('变动积分').fill('501')
   assert(!(await button('直接扣分').count()))
  }
  await page.locator('textarea').fill('核对原始凭证')
  await shot('review')
  await button(mode==='owner'?'提交收银审核，不立即入账':'复核通过并入账').click()
  await button('确认执行').click()
  await page.waitForFunction(()=>!!window.receipt)
  const r=await page.evaluate(()=>window.receipt)
  assert.equal(mode==='owner'?r.body.pointsDelta:r.body.decision,mode==='owner'?-501:'approve')
 }
 console.log('PASS',width,mode)
 }catch(e){await page.screenshot({path:'tmp/fail398.png'});console.error((await page.locator('body').innerText()).slice(0,500));throw e}
 await page.close()
}}finally{await browser.close()}
