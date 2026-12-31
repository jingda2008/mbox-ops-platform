// No external network, credentials or real mini program. Run after the server build.
import {chromium} from '@playwright/test'
import Fastify from 'fastify'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {OwnerPointsInvite} from '../../dist-normalized/server/normalized/owner-points-subscription.js'
import {wechatServiceAccountSubscribePlugin} from '../../dist-normalized/server/normalized/wechat-service-account-subscribe.js'
const config={appId:'wxTestService01',appSecret:'synthetic-value-123',activityTemplateId:'activity-template-test',couponTemplateId:'coupon-template-test',
  codeTemplateId:'code-template-test',reminderTemplateId:'reminder-template-test',miniProgramAppId:'wxTestMini01',
  publicOrigin:'https://mbox.example.test',stateSecret:'test-state-secret-value-123'}
const out=process.argv[2]
const app=Fastify()
const invite=new OwnerPointsInvite({tenantId:'a',storeId:'b'},config)
const permit=invite.issue('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
const pairCode='abcdef1234567890'
const template='points-template-pilot'
let reports=0
await app.register(wechatServiceAccountSubscribePlugin,{prefix:'/api',config,
 fetchImpl:async()=>Response.json({openid:'openid-test-12345'}),
 pilot:{invite,template:async()=>template,report:async(state,open,accepted)=>{
    assert.equal(state,permit)
    assert.equal(open,'openid-test-12345')
    assert.deepEqual(accepted,[template])
    reports++
    return pairCode
 },confirm:async()=>assert.fail('Unexpected send')}})
const browser=await chromium.launch({headless:true})
try{
  for(const width of [320,390,430]){
    const page=await browser.newPage({viewport:{width,height:640},isMobile:true,hasTouch:true})
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',async route=>{
      const request=route.request(),u=new URL(request.url())
      if(u.hostname==='res.wx.qq.com')return route.fulfill({contentType:'text/javascript',body:'window.wx={ready:fn=>fn(),error:()=>{},config:()=>{}}'})
      if(u.origin!==config.publicOrigin)return route.abort()
      if(u.pathname.endsWith('/jssdk-config'))return route.fulfill({json:{appId:config.appId,openTagList:['wx-open-subscribe']}})
      const response=await app.inject({url:u.pathname+u.search,method:request.method(),headers:request.headers(),payload:request.postData()??undefined})
      return route.fulfill({status:response.statusCode,body:response.body,contentType:response.headers['content-type']})
    })
    await page.goto(config.publicOrigin+'/api/wechat/service-account/subscribe?code=test&state='+permit)
    const host=page.locator('wx-open-subscribe')
    await host.waitFor({state:'attached',timeout:4000})
    assert.equal(await host.getAttribute('template'),template)
    await host.evaluate(el=>{
      const [style,body]=[...el.querySelectorAll('script')].map(s=>s.textContent)
      const frame=document.createElement('iframe')
      frame.style.cssText='border:none;width:100%;height:56px'
      frame.srcdoc='<style>body{margin:0}</style>'+style+body
      el.append(frame)
    })
    const button=page.frameLocator('iframe').getByRole('button')
    await button.waitFor({timeout:4000})
    const rect=await button.boundingBox()
    assert(rect&&rect.width>200&&rect.height>=44&&rect.y+rect.height<640)
    await button.evaluate(el=>el.onclick=()=>{
      const host=parent.document.querySelector('wx-open-subscribe')
      const id=host.getAttribute('template')
      const status=el.dataset.once?'accept':'reject'
      el.dataset.once='1'
      host.dispatchEvent(new parent.CustomEvent('success',{detail:{subscribeDetails:JSON.stringify({[id]:JSON.stringify({status})})}}))
    })
    if(out)await page.screenshot({path:join(out,'subscribe-'+width+'.png')})
    const prior=reports
    await button.tap()
    await page.getByText('未选择允许',{exact:false}).waitFor({timeout:3000})
    assert.equal(reports,prior)
    await button.tap()
    await page.getByText(pairCode,{exact:true}).waitFor({timeout:3000})
    assert.equal(reports,prior+1)
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    assert.deepEqual(errors,[])
    if(out)await page.screenshot({path:join(out,'paired-'+width+'.png')})
    console.log('Simulated H5',width,'button bounds',rect,'reject+accept OK')
    await page.close()
  }
}finally{await browser.close();await app.close()}

let mini,requests=0
const request=async (path,options)=>{
  assert.equal(path,'/api/wechat/service-account/subscribe/confirm-owner')
  assert.equal(options.data.pairCode,pairCode)
  assert.equal(options.headers['x-mbox-wechat-identity'],'synthetic-login')
  assert.equal(options.data.confirm,true)
  requests++
  return {status:'accepted'}
}
vm.runInNewContext(readFileSync(new URL('./confirm.js',import.meta.url),'utf8'),{
  require:id=>id.endsWith('auth')?{ensureWechatIdentity:async()=> 'synthetic-login'}:{request},
  Page:p=>{mini=p;p.setData=data=>Object.assign(p.data,data)},wx:{hideShareMenu:()=>{}},
})
mini.onLoad()
await mini.confirm()
assert.equal(requests,0)
mini.onInput({detail:{value:pairCode}})
await Promise.all([mini.confirm(),mini.confirm()])
await mini.confirm()
assert.equal(requests,1)
assert.equal(mini.data.code,'')
assert.equal(mini.data.done,true)
console.log('Simulated mini program validation, repeat click and terminal state OK')
