import Fastify from 'fastify'
import {createHmac} from 'node:crypto'
import {expect,it,vi} from 'vitest'
import {wechatServiceAccountSubscribePlugin} from './wechat-service-account-subscribe.js'
const now=1789570000000
const config={appId:'wxTestService01',appSecret:'test-secret-value-123',activityTemplateId:'activity-template-test',couponTemplateId:'coupon-template-test',codeTemplateId:'code-template-test',reminderTemplateId:'reminder-template-test',miniProgramAppId:'wxTestMini01',publicOrigin:'https://mbox.example.test',stateSecret:'test-state-secret-value-123'}
function signed(value:string){const body=Buffer.from(value).toString('base64url');return body+'.'+createHmac('sha256',config.stateSecret).update(body).digest('base64url')}
it('preserves subscribe entry and OAuth page with private signed identity and no send side effect',async()=>{
 const app=Fastify(),fetchImpl=vi.fn(async()=>new Response(JSON.stringify({openid:'openid-test-12345'})))
 await app.register(wechatServiceAccountSubscribePlugin,{prefix:'/api',config,now:()=>now,fetchImpl})
 const initial=await app.inject('/api/wechat/service-account/subscribe');expect(initial.statusCode).toBe(302);expect(initial.headers['cache-control']).toBe('no-store')
 const state=new URL(String(initial.headers.location)).searchParams.get('state')!
 const page=await app.inject('/api/wechat/service-account/subscribe?code=code&state='+encodeURIComponent(state));expect(page.statusCode).toBe(200);expect(page.body).toContain('wx-open-subscribe');expect(fetchImpl).toHaveBeenCalledTimes(1)
 expect((await app.inject('/api/wechat/service-account/subscribe?code=code&state='+signed('subscribe:'+(now-600001)))).statusCode).toBe(403)
 await app.close()
})
it('rejects unsigned or mismatched callback recipients and forged origin without calling provider',async()=>{
 const app=Fastify(),fetchImpl=vi.fn(async()=>new Response('{}'))
 await app.register(wechatServiceAccountSubscribePlugin,{prefix:'/api',config,now:()=>now,fetchImpl})
 const base='/api/wechat/service-account/subscribe/result?action=confirm&template_id='+config.activityTemplateId+'&openid=victim-openid123'
 expect((await app.inject(base)).statusCode).toBe(403)
 expect((await app.inject(base+'&reserved='+signed('openid:other-openid123:'+now))).statusCode).toBe(403)
 expect((await app.inject('/api/wechat/service-account/subscribe/jssdk-config?url='+encodeURIComponent(config.publicOrigin+'.evil.test/api/wechat/service-account/subscribe'))).statusCode).toBe(400)
 expect((await app.inject({method:'POST',url:'/api/wechat/service-account/subscribe/authorize',payload:{openIdToken:'fake',acceptedTemplateIds:[config.activityTemplateId]}})).statusCode).toBe(403)
 expect(fetchImpl).not.toHaveBeenCalled();await app.close()
})
it('durably records only configured templates for the signed identity without consuming a grant',async()=>{
 const app=Fastify(),fetchImpl=vi.fn<typeof fetch>(),recordAuthorization=vi.fn(async()=>undefined)
 await app.register(wechatServiceAccountSubscribePlugin,{prefix:'/api',config,now:()=>now,fetchImpl,recordAuthorization})
 const response=await app.inject({method:'POST',url:'/api/wechat/service-account/subscribe/authorize',payload:{openIdToken:signed('openid:verified-openid123:'+now),acceptedTemplateIds:[config.activityTemplateId,'unconfigured',config.activityTemplateId]}})
 expect(response.statusCode).toBe(200);expect(response.json()).toMatchObject({reported:true,acceptedTemplateCount:1})
 expect(recordAuthorization).toHaveBeenCalledWith({appId:config.appId,openId:'verified-openid123',authorizationRef:expect.stringMatching(/^[0-9a-f]{64}$/),acceptedTemplateIds:[config.activityTemplateId]})
 expect(fetchImpl).not.toHaveBeenCalled()
 expect((await app.inject({method:'POST',url:'/api/wechat/service-account/subscribe/send-test',payload:{}})).statusCode).toBe(410)
 const legacy=await app.inject('/api/wechat/service-account/subscribe/result?action=confirm&template_id='+config.activityTemplateId+'&openid=verified-openid123&reserved='+signed('openid:verified-openid123:'+now))
 expect(legacy.statusCode).toBe(200);expect(recordAuthorization).toHaveBeenCalledTimes(1);expect(fetchImpl).not.toHaveBeenCalled();await app.close()
})
it('does not acknowledge authorization when durable storage is unavailable',async()=>{
 const app=Fastify(),fetchImpl=vi.fn<typeof fetch>()
 await app.register(wechatServiceAccountSubscribePlugin,{prefix:'/api',config,now:()=>now,fetchImpl})
 const response=await app.inject({method:'POST',url:'/api/wechat/service-account/subscribe/authorize',payload:{openIdToken:signed('openid:verified-openid123:'+now),acceptedTemplateIds:[config.codeTemplateId]}})
 expect(response.statusCode).toBe(503);expect(fetchImpl).not.toHaveBeenCalled();await app.close()
})

it('keeps owner consent separate from general OAuth and requires explicit signed-in confirmation',async()=>{
 const {OwnerPointsInvite}=await import('./owner-points-subscription.js')
 const invite=new OwnerPointsInvite({tenantId:'a',storeId:'b'},config)
 const permit=invite.issue('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',now)
 expect(invite.valid(permit,now)).toBe(true)
 expect(invite.valid(permit,now-1)).toBe(false)
 expect(invite.valid(permit,now+600000)).toBe(false)
 expect(new OwnerPointsInvite({tenantId:'a',storeId:'c'},config).valid(permit,now)).toBe(false)
 const app=Fastify(),report=vi.fn(async()=>'abcdef1234567890')
 const confirm=vi.fn(async()=>({status:'accepted' as const,providerReference:null,errorCode:null}))
 const template=vi.fn(async()=>'points-template-pilot')
 const fetchImpl=vi.fn(async()=>Response.json({openid:'openid-test-12345'}))
 await app.register(wechatServiceAccountSubscribePlugin,{prefix:'/api',config,now:()=>now,fetchImpl,
   pilot:{invite,report,template,confirm},principal:async req=>req.headers['x-mbox-wechat-identity']==='owner'? 'owner-hash':null})
 const base='/api/wechat/service-account/subscribe'
 const redirect=await app.inject(base+'?points='+permit)
 expect(new URL(redirect.headers.location!).searchParams.get('state')).toBe(permit)
 expect((await app.inject(base+'?points='+permit+'0')).statusCode).toBe(403)
 const page=await app.inject(base+'?code=code&state='+permit)
 expect(page.statusCode).toBe(200)
 expect(page.body).toContain('points-template-pilot')
 expect(page.body).not.toContain(config.couponTemplateId)
 const token=page.body.match(/const openIdToken = "([^"]+)"/)![1]
 const post=(path:string,payload:object,headers={})=>app.inject({method:'POST',url:base+'/'+path,payload,headers})
 const accepted={invitation:permit,openIdToken:token,acceptedTemplateIds:['points-template-pilot']}
 expect((await post('authorize',{...accepted,openIdToken:signed('openid:openid-test-12345:'+now)})).statusCode).toBe(403)
 expect((await post('authorize',{...accepted,invitation:undefined})).statusCode).toBe(403)
 expect((await post('authorize',accepted)).json()).toEqual({reported:true,pairCode:'abcdef1234567890'})
 expect(report).toHaveBeenCalledTimes(1)
 const test={confirm:true,pairCode:'abcdef1234567890'}
 const headers={'x-mbox-wechat-identity':'owner'}
 expect((await post('confirm-owner',test)).statusCode).toBe(401)
 expect((await post('confirm-owner',{...test,openId:'other'},headers)).statusCode).toBe(400)
 expect((await post('confirm-owner',{...test,confirm:false},headers)).statusCode).toBe(400)
 expect(confirm).not.toHaveBeenCalled()
 expect((await post('confirm-owner',test,headers)).json()).toEqual({status:'accepted'})
 expect(confirm).toHaveBeenCalledWith('owner-hash',test.pairCode)
 await app.close()
})
