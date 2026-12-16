import {build} from 'esbuild'
import {chromium} from '@playwright/test'
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const output='outputs/operating-dashboard-20261023/browser';await mkdir(output,{recursive:true})
const tmp=await mkdtemp(join(tmpdir(),'mbox-operating-dashboard-'))
await build({entryPoints:['tests/normalized-e2e/fixtures/operating-dashboard-harness.tsx'],bundle:true,outfile:join(tmp,'app.js'),format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"development"'}})
const server=createServer(async(req,res)=>{const file=req.url==='/app.js'?'app.js':req.url==='/app.css'?'app.css':null;res.setHeader('content-type',file==='app.js'?'text/javascript':file==='app.css'?'text/css':'text/html');res.end(file?await readFile(join(tmp,file)):'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script></html>')})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${server.address().port}`
const browser=await chromium.launch({headless:true}),results=[]
async function assertPrintTouchTargets(page){
 const panel=page.getByRole('region',{name:'经营汇总打印',exact:true});await panel.getByRole('button').first().waitFor()
 const targets=await panel.locator('button:visible, summary:visible').evaluateAll(nodes=>nodes.map(node=>{const rect=node.getBoundingClientRect();return {label:node.textContent?.trim(),width:rect.width,height:rect.height}}))
 assert.ok(targets.length>0)
 for(const target of targets)assert.ok(target.width>=44&&target.height>=44,`print/recovery touch target must be at least 44px: ${JSON.stringify(target)}`)
}
async function run(name,fn){const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));try{await page.goto(url);await page.locator('.operating-metrics-primary').waitFor();await fn(page);assert.deepEqual(errors,[]);assert.equal((await page.evaluate(()=>window.dashboardHarness.writes)).length,0);results.push({name,status:'passed'});console.log('PASS',name)}catch(e){results.push({name,status:'failed',message:String(e)});await page.screenshot({path:join(output,`failure-${results.length}.png`),fullPage:true});console.error('FAIL',name,e)}finally{await context.close()}}
try{
 await run('daily estimates: owner access, weekdays, retry, switching and revocation',async page=>{
  const entry=page.locator('.dp-entry'),dialog=page.locator('.daily-profit')
  assert.equal(await entry.count(),0)
  await page.evaluate(()=>window.dashboardHarness.render({permissions:[...window.dashboardHarness.state.permissions,'commercial.payroll.view'],dailyMode:'error'}))
  await entry.waitFor()
  assert.ok(!await page.evaluate(()=>window.dashboardHarness.calls.some(path=>path.includes('daily-profit'))))
  await entry.click()
  await dialog.getByRole('alert').waitFor()
  await page.evaluate(()=>window.dashboardHarness.render({dailyMode:'ready'}))
  await dialog.getByText('重新读取').click()
  await dialog.getByText('+¥1,950.00').waitFor()
  assert.equal(await dialog.locator('.dp-day').count(),23)
  await dialog.getByText('未结束',{exact:true}).waitFor()
  for(const width of [320,390,1024]){
    await page.setViewportSize({width,height:width===320?568:844})
    assert.ok(await dialog.evaluate(el=>[el,...el.querySelectorAll('.dp-scroll,.dp-day')].every(e=>e.scrollWidth<=e.clientWidth+1)))
    assert.ok(await dialog.locator('summary,button,select').evaluateAll(nodes=>nodes.every(e=>e.getBoundingClientRect().width>=44&&e.getBoundingClientRect().height>=44)))
    const colors=await dialog.evaluate(el=>['.dp-win i','.dp-loss i'].map(s=>getComputedStyle(el.querySelector(s)).backgroundColor))
    assert.notEqual(colors[0],colors[1])
  }
  await dialog.locator('.dp-day summary').filter({hasText:'周一'}).first().click()
  await dialog.getByText('乐队（周一无乐队）').filter({visible:true}).waitFor()
  await dialog.getByRole('button',{name:'上个月'}).click()
  await dialog.getByText('缺收款记录').waitFor()
  assert.equal(await dialog.locator('.dp-day').count(),30)
  assert.ok(await dialog.getByRole('button',{name:'上个月'}).isDisabled())
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'detached'})
  assert.ok(await entry.evaluate(el=>document.activeElement===el))
  await page.evaluate(()=>window.dashboardHarness.render({dailyMode:'slow'}))
  await entry.click()
  await dialog.getByRole('status').waitFor()
  await page.evaluate(()=>window.dashboardHarness.render({permissions:['commercial.profit.view']}))
  await page.evaluate(()=>window.dashboardHarness.release())
  await dialog.waitFor({state:'detached'})
  assert.equal(await entry.count(),0)
 })
 await run('menu metrics open on demand, fit narrow screens and clear when permission is lost',async page=>{
  assert.equal(await page.evaluate(()=>window.dashboardHarness.calls.some(path=>path.includes('/menu-insights'))),false)
  await page.getByRole('button',{name:/微信菜单统计/}).click()
  await page.getByText('含子类点击去重 11 人').waitFor()
  assert.equal(await page.locator('.mi-card').filter({hasText:'下午茶'}).getByText('12.5%',{exact:true}).count(),1)
  // The entrance translation can round a 44px DOMRect to 43.999992px.
  // Wait for the actual animation, preserving the strict target size check.
  await page.locator('.menu-insights').evaluate(async el=>{
   await Promise.all(el.getAnimations().filter(a=>a.animationName==='menu-insights-enter').map(a=>a.finished))
  })
  for (const width of [320,375,390,430,1200]){
   await page.setViewportSize({width,height:900})
   const metrics=page.locator('.menu-insights')
   assert.ok(await metrics.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
   const verify=async()=>{
    assert.ok(await metrics.locator('.mi-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    const tiny=await metrics.locator('button:visible,input:visible,select:visible').evaluateAll(nodes=>nodes.filter(node=>node.getBoundingClientRect().width<44 || node.getBoundingClientRect().height<44).map(n=>n.outerHTML.slice(0,100)))
    assert.deepEqual(tiny,[])
   }
   await verify()
   await metrics.screenshot({path:join(output,'menu-'+width+'.png')})
   for(const [name,expected,file] of [['套餐','下午茶套餐','bundle'],['门票','周五整桌演出票','ticket'],['快捷入口','套餐组合','shortcut']]){
    await metrics.getByRole('button',{name,exact:true}).click()
    await metrics.getByText(expected,{exact:false}).first().waitFor()
    assert.ok(await metrics.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await verify()
    await metrics.screenshot({path:join(output,'menu-'+file+'-'+width+'.png')})
   }
   await metrics.getByRole('button',{name:'单品',exact:true}).click()
   assert.equal(await metrics.locator('.menu-metrics section').count(),12)
   await verify()
   await metrics.screenshot({path:join(output,'menu-list-'+width+'.png')})
   await metrics.getByRole('button',{name:'再看 2 款'}).click()
   assert.equal(await metrics.locator('.menu-metrics section').count(),14)
   await metrics.getByLabel('按人数从高到低排序').selectOption('converted')
   assert.ok((await metrics.locator('h3').first().innerText()).includes('桂花乌龙冷萃茶'))
   await metrics.getByLabel('筛选菜单分类').selectOption('drinks')
   await metrics.getByLabel('搜索菜单名称').fill('茉莉')
   assert.equal(await metrics.locator('.menu-metrics section').count(),1)
   assert.ok(await metrics.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
   await metrics.screenshot({path:join(output,'menu-product-'+width+'.png')})
   await metrics.getByRole('button',{name:'清除搜索'}).click()
   await metrics.getByRole('button',{name:'分类',exact:true}).click()
   await metrics.getByLabel('搜索菜单名称').fill('下午茶')
   assert.equal(await metrics.locator('.mi-card').count(),2)
   await metrics.getByRole('button',{name:'清除搜索'}).click()
   await metrics.getByRole('button',{name:'分类',exact:true}).click()
  }
  await page.evaluate(()=>window.dashboardHarness.render({permissions:['commercial.sales.view_all']}))
  await page.locator('.menu-insights').waitFor({state:'detached'})
 })
 await run('menu statistics handles back, dates, stale reads, offline, refresh and filter reset',async page=>{
  page.setDefaultTimeout(4000)
  const launch=page.getByRole('button',{name:/微信菜单统计/})
  await launch.scrollIntoViewIfNeeded()
  const initial=await page.evaluate(()=>window.scrollY)
  await launch.click()
  const panel=page.getByRole('dialog',{name:'微信菜单统计'})
  const button=name=>panel.getByRole('button',{name,exact:true})
  const mode=value=>page.evaluate(menuMode=>window.dashboardHarness.render({menuMode}),value)
  const last=()=>page.evaluate(()=>window.dashboardHarness.calls.filter(s=>s.includes('menu-insights')).at(-1))
  await panel.getByText('下午茶',{exact:true}).waitFor()
  await button('统计说明').click()
  await panel.getByRole('dialog',{name:'统计说明'}).waitFor()
  await panel.screenshot({path:join(output,'menu-help-390.png'),animations:'disabled'})
  await page.keyboard.press('Escape')
  await panel.locator('.mi-help').waitFor({state:'detached'})
  assert.ok(await button('统计说明').evaluate(el=>el===document.activeElement))
  await mode('slow')
  await button('近7天').click()
  await panel.getByRole('status').waitFor()
  assert.match(await last(),/startDate=2026-10-17&endDate=2026-10-23/)
  await mode('empty')
  await button('近30天').click()
  await panel.getByText('本期暂无上报记录').waitFor()
  assert.match(await last(),/startDate=2026-09-24&endDate=2026-10-23/)
  await page.evaluate(()=>window.dashboardHarness.release())
  await page.waitForFunction(()=>document.querySelector('.menu-insights .mi-empty'))
  assert.equal(await panel.locator('.mi-card').count(),0)
  await mode('error')
  await button('昨日').click()
  await panel.getByRole('alert').waitFor()
  assert.match(await last(),/startDate=2026-10-22&endDate=2026-10-22/)
  await mode('ready')
  await button('重新读取').click()
  await panel.getByText('下午茶',{exact:true}).waitFor()
  await panel.getByLabel('指定营业日',{exact:true}).fill('2026-10-12')
  await panel.getByText('2026.10.12').waitFor()
  assert.match(await last(),/startDate=2026-10-12&endDate=2026-10-12/)
  await button('单品').click()
  await panel.getByLabel('搜索菜单名称').fill('不存在的商品')
  await button('清除筛选').click()
  await panel.getByLabel('搜索菜单名称').fill('茉莉')
  await button('刷新菜单统计').click()
  await panel.getByText('茉莉花茶',{exact:true}).waitFor()
  assert.equal(await panel.locator('.mi-card').count(),1)
  await button('返回经营数据').click()
  await panel.waitFor({state:'detached'})
  assert.ok(await launch.evaluate(el=>el===document.activeElement))
  assert.ok(Math.abs(initial-await page.evaluate(()=>window.scrollY))<2)
  await launch.click()
  await panel.getByText('下午茶',{exact:true}).waitFor()
  assert.match(await last(),/startDate=2026-10-23&endDate=2026-10-23/)
  await page.keyboard.press('Escape')
  await panel.waitFor({state:'detached'})
 })
 await run('period selection coordinates finance sales and paginated sources without limiting totals',async page=>{
  await page.getByRole('button',{name:'本月',exact:true}).click();await page.getByLabel('经营期间选择').fill('2026-09');await page.getByText('2026-09-01 至 2026-09-30 · 北京时间',{exact:false}).waitFor()
  await page.waitForFunction(()=>window.dashboardHarness.calls.some(path=>path.includes('/employee-sales?startDate=2026-09-01&endDate=2026-09-30'))&&window.dashboardHarness.calls.some(path=>path.includes('/owner-finance?startDate=2026-09-01&endDate=2026-09-30')))
  await page.getByRole('button',{name:/经营费用.*查看 2 条来源/}).click();await page.getByRole('button',{name:'下一页来源',exact:true}).click();await page.getByText('房租来源第2页',{exact:false}).waitFor();await page.getByText('待补充',{exact:true}).waitFor()
  await page.getByText('查看统计口径与明细说明',{exact:true}).click();assert.ok((await page.locator('body').innerText()).includes('有效订单 151 笔'));assert.ok((await page.evaluate(()=>window.dashboardHarness.calls)).some(path=>path.includes('sourceKind=cost&sourceCategory=operating_expenses&sourcePage=1')))
 })
 await run('late previous month response cannot overwrite the selected year',async page=>{
  await page.evaluate(()=>window.dashboardHarness.render({holdMonth:true}));await page.getByRole('button',{name:'本月',exact:true}).click();await page.getByRole('button',{name:'本年',exact:true}).click();await page.getByText('2026-01-01 至 2026-10-23 · 北京时间',{exact:false}).waitFor();await page.evaluate(()=>window.dashboardHarness.release());await page.waitForTimeout(60)
  assert.equal(await page.getByText('2026-10-01 至 2026-10-23 · 北京时间',{exact:false}).count(),0)
  await page.getByText('经营收入、成本与利润',{exact:true}).click();await page.getByText('¥2026.00',{exact:true}).waitFor()
 })
 await run('profit failure preserves labeled old data while independent finance and sales remain usable',async page=>{
  await page.evaluate(()=>window.dashboardHarness.render({failProfit:true}));await page.getByRole('button',{name:'刷新经营数据',exact:true}).click();await page.getByText('经营接口读取中断',{exact:false}).waitFor();assert.ok((await page.locator('body').innerText()).includes('尚未更新'));await page.getByRole('region',{name:'财务仪表盘'}).waitFor();await page.locator('.employee-sales-group summary').click();await page.getByText('茶',{exact:true}).waitFor();assert.equal(await page.getByText('数据已完整核对',{exact:false}).count(),0)
 })
 await run('current todo uses authoritative counts beyond list cap and returns to original historical range',async page=>{
  await page.getByRole('button',{name:'本月',exact:true}).click();await page.getByLabel('经营期间选择').fill('2026-09');await page.getByText('共 201 项',{exact:false}).waitFor();await page.getByRole('button',{name:'活动待复核 101 项',exact:true}).click();await page.waitForFunction(()=>window.dashboardHarness.calls.some(path=>path.includes('/payments/workbench?')&&path.includes('activityFilter=requested')));await page.getByText('普通订单保持原筛选',{exact:false}).waitFor();assert.ok((await page.getByRole('region',{name:'活动完整范围待办'}).getByRole('button').filter({hasText:'活动待复核'}).innerText()).includes('101'));await page.getByRole('button',{name:'返回经营仪表盘',exact:true}).click();await page.getByText('2026-09-01 至 2026-09-30 · 北京时间',{exact:false}).waitFor();assert.equal(await page.getByLabel('经营期间选择').inputValue(),'2026-09')
 })
 await run('failed aggregate is unknown rather than counting its small page as complete',async page=>{
  await page.evaluate(()=>window.dashboardHarness.render({failCounts:true}));await page.getByRole('button',{name:'刷新待办',exact:true}).click();await page.getByText('退款完整范围汇总暂未读取，数量未知',{exact:false}).waitFor();assert.equal(await page.getByText('共 201 项',{exact:false}).count(),0);await page.evaluate(()=>window.dashboardHarness.navigate('/staff/payments?activityFilter=requested'));await page.getByRole('region',{name:'活动完整范围待办'}).getByText('完整范围汇总暂未读取，数量未知',{exact:false}).waitFor();assert.equal(await page.getByRole('region',{name:'活动完整范围待办'}).getByRole('button').filter({hasText:'活动待复核'}).count(),0)
 })
 await run('revoked profit permission clears sensitive metrics and switching account resets remembered period',async page=>{
  await page.getByRole('button',{name:'本月',exact:true}).click();await page.getByLabel('经营期间选择').fill('2026-09');await page.evaluate(()=>window.dashboardHarness.render({permissions:['commercial.sales.view_all','commercial.cost.view']}));await page.getByText('当前账号没有全店经营利润查看权限',{exact:false}).waitFor();assert.equal(await page.getByRole('region',{name:'老板经营仪表盘'}).count(),0);await page.getByRole('region',{name:'财务仪表盘'}).waitFor()
  await page.evaluate(()=>window.dashboardHarness.render({employee:'22222222-2222-4222-8222-222222222222',permissions:['commercial.profit.view']}));await page.getByText('营业日 2026-10-23 · 北京时间',{exact:false}).waitFor();assert.equal(await page.getByLabel('经营期间选择').inputValue(),'2026-10-23')
 })
 await run('catalog list remembers search and expansion but never restores an editing object',async page=>{
  await page.getByRole('button',{name:'商品管理入口',exact:true}).click();await page.getByRole('button',{name:/商品、售价与推荐/}).click();await page.getByLabel('搜索配置商品').fill('上次商品');await page.getByRole('button',{name:'返回经营仪表盘',exact:true}).click();await page.getByRole('button',{name:'商品管理入口',exact:true}).click();await page.getByLabel('搜索配置商品').waitFor();assert.equal(await page.getByLabel('搜索配置商品').inputValue(),'上次商品');assert.equal(await page.getByRole('button',{name:'保存商品',exact:true}).count(),0)
 })
 await run('cost source details stay permission-gated even when profit aggregate is visible',async page=>{
  await page.getByRole('button',{name:/经营费用.*查看 2 条来源/}).click();await page.getByText('房租来源第1页',{exact:false}).waitFor()
  await page.evaluate(()=>window.dashboardHarness.render({permissions:['commercial.profit.view']}));await page.getByText('订单来源第1页',{exact:false}).waitFor()
  assert.equal(await page.getByRole('option',{name:'经营成本',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:/经营费用.*费用明细需对应权限/}).isDisabled(),true);assert.equal(await page.getByText('房租来源第1页',{exact:false}).count(),0)
 })
 await run('historical report remains readable while authoritative print access blocks new output',async page=>{
  await page.evaluate(()=>window.dashboardHarness.render({permissions:[...window.dashboardHarness.state.permissions,'order.bill.print'],printAllowed:false}));await page.getByRole('button',{name:'本月',exact:true}).click();await page.getByLabel('经营期间选择').fill('2026-09');await page.getByText('2026-09-01 至 2026-09-30 · 北京时间',{exact:false}).waitFor()
  await page.getByText('当前账号不能打印此历史期间',{exact:false}).waitFor();assert.equal(await page.getByRole('button',{name:'打印经营汇总',exact:true}).isDisabled(),true);assert.equal((await page.evaluate(()=>window.dashboardHarness.printCalls)).length,0)
 })
 await run('unknown print survives page reload and failed report refresh with its original scope body and key',async page=>{
  await page.evaluate(()=>window.dashboardHarness.render({permissions:[...window.dashboardHarness.state.permissions,'order.bill.print'],printUnknown:true}));await assertPrintTouchTargets(page);await page.getByRole('button',{name:'打印经营汇总',exact:true}).click();await page.getByText('打印结果未知',{exact:false}).waitFor();const original=await page.evaluate(()=>window.dashboardHarness.printCalls[0]);assert.ok(original.options.idempotencyKey)
  await page.reload();await page.locator('.operating-metrics-primary').waitFor();await page.evaluate(()=>window.dashboardHarness.render({permissions:[...window.dashboardHarness.state.permissions,'order.bill.print'],failProfit:true}));await page.getByText('经营接口读取中断',{exact:false}).waitFor();await page.getByText('已保留的原打印请求仍可核对',{exact:false}).waitFor();await assertPrintTouchTargets(page);await page.getByRole('button',{name:'核对原打印请求',exact:true}).click();await page.getByText('已生成经营汇总打印任务',{exact:false}).waitFor()
  const recovered=await page.evaluate(()=>window.dashboardHarness.printCalls);assert.equal(recovered.length,1);assert.deepEqual(recovered[0],original);await page.getByText('原打印记录',{exact:true}).click();assert.equal(await page.getByRole('button',{name:'已核对原票，准备重新生成',exact:true}).isDisabled(),true);await assertPrintTouchTargets(page)
  await page.evaluate(()=>window.dashboardHarness.render({employee:'33333333-3333-4333-8333-333333333333',failProfit:false}));await page.getByRole('button',{name:'打印经营汇总',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'核对原打印请求',exact:true}).count(),0)
 })
 await run('phone dashboard remains within viewport with legible negative and provisional values',async page=>{
  await page.getByText('经营收入、成本与利润',{exact:true}).click()
  assert.ok((await page.locator('body').innerText()).includes('¥-60.00'));assert.ok((await page.locator('body').innerText()).includes('已知部分暂估'));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));await page.screenshot({path:join(output,'phone-dashboard.png'),fullPage:true})
  await page.getByRole('button',{name:'本月',exact:true}).click();await page.locator('.operating-trend svg').waitFor()
  await page.getByRole('button',{name:'本月',exact:true}).click();await page.locator('.operating-trend').waitFor()
  const palette=await page.evaluate(()=>{
   const color=selector=>getComputedStyle(document.querySelector(selector)).color
   return {ink:getComputedStyle(document.documentElement).getPropertyValue('--mbox-ink').trim(),theme:getComputedStyle(document.querySelector('.staff-module-panel')).backgroundImage,text:color('.operating-dashboard p'),negative:color('.operating-metrics .is-negative'),income:color('.operating-trend .trend-income'),cost:color('.operating-trend .trend-cost'),lines:[...document.querySelectorAll('.operating-trend svg polyline')].map(line=>getComputedStyle(line).stroke),axes:color('.operating-trend svg')}
  })
  assert.equal(palette.ink,'#171b18');assert.ok(palette.theme.includes('linear-gradient'),'actual staff light theme is loaded')
  const luminance=color=>{const values=color.match(/[\d.]+/g).slice(0,3).map(value=>{const channel=Number(value)/255;return channel<=.04045?channel/12.92:((channel+.055)/1.055)**2.4});return values[0]*.2126+values[1]*.7152+values[2]*.0722}
  const contrast=(foreground,background)=>{const a=luminance(foreground),b=luminance(background);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)}
  // Staff module gradient uses pale cream/green, with white nested surfaces.
  for(const background of ['rgb(242, 238, 230)','rgb(238, 241, 235)','rgb(255, 255, 255)']){
   for(const color of [palette.text,palette.negative,palette.income,palette.cost,palette.axes])assert.ok(contrast(color,background)>=4.5,`${color} must be readable on ${background}`)
   for(const stroke of palette.lines)assert.ok(contrast(stroke,background)>=3,`trend ${stroke} must be visible on ${background}`)
  }
  assert.deepEqual(palette.lines,[palette.income,palette.cost]);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));await page.screenshot({path:join(output,'phone-dashboard-month.png'),fullPage:true})
 })
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));await rm(tmp,{recursive:true,force:true});await writeFile(join(output,'report.json'),JSON.stringify({kind:'local-component-browser-fault-injection',results},null,2))}
if(results.some(r=>r.status!=='passed'))process.exitCode=1
