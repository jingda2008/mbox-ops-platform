import type {OwnerPointsSubscription} from './owner-points-subscription.js'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
export interface WechatServiceAccountSubscribeConfig {
  appId:string
  appSecret:string
  activityTemplateId:string
  couponTemplateId:string
  codeTemplateId:string
  reminderTemplateId:string
  miniProgramAppId:string
  publicOrigin:string
  stateSecret:string
}
interface Options {
  pilot?: Pick<OwnerPointsSubscription,'invite'|'template'|'report'|'confirm'>
  principal?:(request:FastifyRequest)=>Promise<string|null>
  config:WechatServiceAccountSubscribeConfig; now?:()=>number; fetchImpl?:typeof fetch; recordAuthorization?:(input:{appId:string;openId:string;authorizationRef:string;acceptedTemplateIds:readonly string[]})=>Promise<void>}
type Payload={access_token?:string; expires_in?:number; ticket?:string; openid?:string; errcode?:number; errmsg?:string; error?:{message?:string}};
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
const TOKEN_URL = 'https://api.weixin.qq.com/cgi-bin/stable_token';
const TICKET_URL = 'https://api.weixin.qq.com/cgi-bin/ticket/getticket';
const OAUTH_TOKEN_URL = 'https://api.weixin.qq.com/sns/oauth2/access_token';
export const wechatServiceAccountSubscribePlugin: FastifyPluginAsync<Options> = async (app, options)=>{
    const config = options.config;
    assertConfig(config);
    app.addHook('onSend',async(_request,reply,payload)=>{reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer');return payload});
    const now = options.now ?? Date.now;
    const fetchImpl = options.fetchImpl ?? fetch;
    const tokens = new TokenHelper(config, fetchImpl, now);
    app.get<{Querystring: Record<string,unknown>}>('/wechat/service-account/subscribe', async (request, reply)=>{
        const query = request.query;
        const code = asString(query.code);
        const state = asString(query.state);
        const pilot=options.pilot
        const invitation=code===null?asString(query.points):state
        const testing=!!(pilot&&invitation&&pilot.invite.valid(invitation,now()))
        if(code===null&&query.points!==undefined&&!testing)
            return reply.code(403).type('text/html; charset=utf-8').send(errorPage('本人测试邀请无效或已过期。'))
        if (code === null) {
            const nextState = testing ? invitation! : signState(config.stateSecret, `subscribe:${now()}`);
            const redirectUri = encodeURIComponent(`${config.publicOrigin}/api/wechat/service-account/subscribe`);
            const oauth = `https://open.weixin.qq.com/connect/oauth2/authorize` + `?appid=${encodeURIComponent(config.appId)}` + `&redirect_uri=${redirectUri}` + `&response_type=code&scope=snsapi_base` + `&state=${encodeURIComponent(nextState)}#wechat_redirect`;
            return reply.redirect(oauth);
        }
        if (state === null || (!testing&&!verifyOAuthState(config.stateSecret, state,now()))) {
            return reply.code(403).type('text/html; charset=utf-8').send(errorPage('授权状态无效，请从服务号菜单重新进入。'));
        }
        let openId;
        try {
            openId = await exchangeOpenId(config, code, fetchImpl);
        } catch  {
            return reply.code(502).type('text/html; charset=utf-8').send(errorPage('微信授权失败，请返回服务号菜单重试。'));
        }
        const openIdToken = signOpenId(testing?pilot!.invite.oauthKey(state):config.stateSecret, openId, now());
        let points
        if(testing){
            try{points={invitation:state,template:await pilot!.template()}}
            catch{return reply.code(503).type('text/html; charset=utf-8').send(errorPage('积分订阅模板暂不可用，请稍后重试。'))}
        }
        return reply.type('text/html; charset=utf-8').send(subscribePage({
            points,
            appId: config.appId,
            activityTemplateId: config.activityTemplateId,
            couponTemplateId: config.couponTemplateId,
            codeTemplateId: config.codeTemplateId,
            reminderTemplateId: config.reminderTemplateId,
            openIdToken,
            configUrl: `${config.publicOrigin}/api/wechat/service-account/subscribe/jssdk-config`,
            authorizationUrl: `${config.publicOrigin}/api/wechat/service-account/subscribe/authorize`
        }));
    });
    app.get<{Querystring: Record<string,unknown>}>('/wechat/service-account/subscribe/result', async (request, reply)=>{
        const query = request.query;
        const action = asString(query.action);
        const templateId = asString(query.template_id);
        const openId = asString(query.openid);
        const reserved = asString(query.reserved);
        if (action !== 'confirm' || templateId === null || openId === null) {
            return reply.type('text/html; charset=utf-8').send(errorPage('未完成授权，请返回服务号菜单重试。'));
        }
        let sessionOpenId:string;
        try {
            if(reserved===null)throw new Error('Missing signed identity');
            sessionOpenId=verifyOpenIdToken(config.stateSecret,reserved,now());
            if(sessionOpenId!==openId)throw new Error('Identity mismatch');
        }catch { return reply.code(403).type('text/html; charset=utf-8').send(errorPage('授权身份无效，请重新进入页面。')); }
        if (!isConfiguredTemplate(config, templateId)) return reply.code(400).type('text/html; charset=utf-8').send(errorPage('订阅类型无效，请重新进入页面。'));
        return reply.type('text/html; charset=utf-8').send(errorPage('订阅授权已完成，提醒会在相应业务发生时发送。'));
    });
    app.get<{Querystring: Record<string,unknown>}>('/wechat/service-account/subscribe/jssdk-config', async (request, reply)=>{
        const query = request.query;
        const pageUrl = asString(query.url);
        if (pageUrl === null || !isSubscribePageUrl(pageUrl,config.publicOrigin)) {
            return reply.code(400).send({
                error: {
                    code: 'INVALID_URL',
                    message: '页面地址无效'
                }
            });
        }
        try {
            const ticket = await tokens.jsapiTicket();
            const timestamp = String(Math.floor(now() / 1000));
            const nonceStr = randomBytes(8).toString('hex');
            const signature = createHash('sha1').update(`jsapi_ticket=${ticket}&noncestr=${nonceStr}&timestamp=${timestamp}&url=${pageUrl}`).digest('hex');
            return {
                appId: config.appId,
                timestamp,
                nonceStr,
                signature,
                jsApiList: ['checkJsApi'],
                openTagList: [
                    'wx-open-subscribe'
                ]
            };
        } catch (error) {
            return reply.code(502).send({
                error: {
                    code: 'JSSDK_CONFIG_FAILED',
                    message: error instanceof Error ? error.message : 'JS-SDK 配置失败'
                }
            });
        }
    });
    app.post('/wechat/service-account/subscribe/send-test', async (_request, reply)=>reply.code(410).send({error:{code:'SUBSCRIBE_PAGE_UPDATED',message:'订阅页面已更新，请重新进入；授权后不再发送示例通知'}}));
    app.post<{Body: Record<string,unknown>}>('/wechat/service-account/subscribe/authorize', {bodyLimit:4096}, async (request, reply)=>{
        const body = request.body ?? {};
        const openIdToken = asString(body.openIdToken);
        const invitation=asString(body.invitation)
        if(body.invitation!==undefined&&(!invitation||!options.pilot?.invite.valid(invitation,now())))
            return reply.code(403).send({error:{message:'测试已过期，请重新扫码'}})
        const accepted = Array.isArray(body.acceptedTemplateIds) ? body.acceptedTemplateIds.filter((item)=>typeof item === 'string') : [];
        if (openIdToken === null) {
            return reply.code(400).send({
                error: {
                    code: 'OPENID_REQUIRED',
                    message: '缺少授权身份'
                }
            });
        }
        let openId;
        try {
            openId = verifyOpenIdToken(invitation?options.pilot!.invite.oauthKey(invitation):config.stateSecret, openIdToken, now());
        } catch  {
            return reply.code(403).send({
                error: {
                    code: 'OPENID_INVALID',
                    message: '授权已过期，请重新进入页面'
                }
            });
        }
        if(invitation&&options.pilot){
            try{return {reported:true,pairCode:await options.pilot.report(invitation,openId,accepted)}}
            catch{return reply.code(409).send({error:{message:'请确认已关注服务号并允许本次积分订阅，再重新扫码。'}})}
        }
        const acceptedTemplateIds = [...new Set(accepted.filter(id=>isConfiguredTemplate(config,id)))];
        if (!acceptedTemplateIds.length) return reply.code(400).send({error:{code:'SUBSCRIPTION_NOT_ACCEPTED',message:'请在微信弹窗中选择需要的通知'}});
        if (!options.recordAuthorization) return reply.code(503).send({error:{code:'SUBSCRIPTION_STORAGE_UNAVAILABLE',message:'授权结果暂未保存，请稍后重试'}});
        await options.recordAuthorization({appId:config.appId,openId,authorizationRef:createHash('sha256').update(openIdToken).digest('hex'),acceptedTemplateIds});
        return {reported:true,acceptedTemplateCount:acceptedTemplateIds.length};
    });
    if(options.pilot&&options.principal){
        app.post<{Body:Record<string,unknown>}>('/wechat/service-account/subscribe/confirm-owner',{bodyLimit:256},async(request,reply)=>{
            const body=request.body??{}
            const code=asString(body.pairCode)
            if(!code||!/^[a-f0-9]{16}$/.test(code)||body.confirm!==true||Object.keys(body).length!==2)
                return reply.code(400).send({error:{message:'请确认本人测试及完整的配对码'}})
            const principal=await options.principal!(request)
            if(!principal)return reply.code(401).send({error:{message:'请先登录本人的小程序会员'}})
            try{
                const result=await options.pilot!.confirm(principal,code)
                return {status:result.status}
            }catch{return reply.code(409).send({error:{message:'未能确认本次测试，请核对登录身份、配对码、微信授权及后台记录。'}})}
        })
    }
};
class TokenHelper {
    config:WechatServiceAccountSubscribeConfig;
    fetchImpl:typeof fetch;
    now:()=>number;
    access: {accessToken:string;expiresAtMs:number}|null = null;
    ticket: {ticket:string;expiresAtMs:number}|null = null;
    constructor(config:WechatServiceAccountSubscribeConfig, fetchImpl:typeof fetch, now:()=>number){
        this.config = config;
        this.fetchImpl = fetchImpl;
        this.now = now;
    }
    async accessToken() {
        if (this.access && this.access.expiresAtMs > this.now() + 60_000) return this.access.accessToken;
        const response = await this.fetchImpl(TOKEN_URL,{method:'POST',headers:{'content-type':'application/json'},
            body:JSON.stringify({grant_type:'client_credential',appid:this.config.appId,secret:this.config.appSecret,force_refresh:false}),
            signal:AbortSignal.timeout(8000)});
        const payload = await response.json() as Payload;
        if (!payload.access_token || !payload.expires_in) {
            throw new Error(payload.errmsg ?? 'access_token missing');
        }
        this.access = {
            accessToken: payload.access_token,
            expiresAtMs: this.now() + payload.expires_in * 1000
        };
        return payload.access_token;
    }
    async jsapiTicket() {
        if (this.ticket && this.ticket.expiresAtMs > this.now() + 60_000) return this.ticket.ticket;
        const accessToken = await this.accessToken();
        const url = `${TICKET_URL}?access_token=${encodeURIComponent(accessToken)}&type=jsapi`;
        const response = await this.fetchImpl(url,{signal:AbortSignal.timeout(8000)});
        const payload = await response.json() as Payload;
        if (!payload.ticket || !payload.expires_in) {
            throw new Error(payload.errmsg ?? 'jsapi_ticket missing');
        }
        this.ticket = {
            ticket: payload.ticket,
            expiresAtMs: this.now() + payload.expires_in * 1000
        };
        return payload.ticket;
    }
}
async function exchangeOpenId(config:WechatServiceAccountSubscribeConfig, code:string, fetchImpl:typeof fetch) {
    const url = `${OAUTH_TOKEN_URL}?appid=${encodeURIComponent(config.appId)}` + `&secret=${encodeURIComponent(config.appSecret)}` + `&code=${encodeURIComponent(code)}&grant_type=authorization_code`;
    const response = await fetchImpl(url,{signal:AbortSignal.timeout(8000)});
    const payload = await response.json() as Payload;
    if (!payload.openid) throw new Error(payload.errmsg ?? 'openid missing');
    return payload.openid;
}
function isConfiguredTemplate(config:WechatServiceAccountSubscribeConfig, templateId:string) {
    return templateId === config.activityTemplateId
        || templateId === config.couponTemplateId
        || templateId === config.codeTemplateId
        || templateId === config.reminderTemplateId;
}
function assertConfig(config:WechatServiceAccountSubscribeConfig) {
    if (!/^wx[A-Za-z0-9_-]{4,126}$/.test(config.appId)) throw new TypeError('service account appId invalid');
    if (config.appSecret.length < 16) throw new TypeError('service account appSecret invalid');
    if (config.activityTemplateId.length < 8) throw new TypeError('activity template invalid');
    if (config.couponTemplateId.length < 8) throw new TypeError('coupon template invalid');
    if (config.codeTemplateId.length < 8) throw new TypeError('code template invalid');
    if (config.reminderTemplateId.length < 8) throw new TypeError('reminder template invalid');
    if (!/^wx[A-Za-z0-9_-]{4,126}$/.test(config.miniProgramAppId)) throw new TypeError('mini program appId invalid');
    if (!/^https:\/\/[A-Za-z0-9.-]+/.test(config.publicOrigin)) throw new TypeError('publicOrigin invalid');
    if (config.stateSecret.length < 16) throw new TypeError('stateSecret invalid');
}
function asString(value:unknown) {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}
function signState(secret:string, payload:string) {
    const body = Buffer.from(payload, 'utf8').toString('base64url');
    const signature = createHmac('sha256', secret).update(body).digest('base64url');
    return `${body}.${signature}`;
}
function verifyState(secret:string, state:string) {
    const parts = state.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
    const expected = createHmac('sha256', secret).update(parts[0]).digest('base64url');
    const left = Buffer.from(parts[1], 'utf8');
    const right = Buffer.from(expected, 'utf8');
    return left.length === right.length && timingSafeEqual(left, right);
}
function signOpenId(secret:string, openId:string, nowMs:number) {
    return signState(secret, `openid:${openId}:${nowMs}`);
}
function verifyOpenIdToken(secret:string, token:string, nowMs:number) {
    if (!verifyState(secret, token)) throw new Error('invalid');
    const body = Buffer.from(token.split('.')[0]!, 'base64url').toString('utf8');
    const match = /^openid:(wx[A-Za-z0-9_-]+):(\d+)$/.exec(body) ?? /^openid:([A-Za-z0-9_-]{10,64}):(\d+)$/.exec(body);
    if (!match) throw new Error('invalid payload');
    const createdAt = Number(match[2]);
    if (!Number.isSafeInteger(createdAt) || Math.abs(nowMs - createdAt) > 30 * 60_000) {
        throw new Error('expired');
    }
    return match[1]!;
}
function errorPage(message:string) {
    return `<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>订阅提醒</title></head><body style="font-family:sans-serif;padding:24px;color:#222">
<h1 style="font-size:20px">订阅提醒</h1><p>${escapeHtml(message)}</p></body></html>`;
}
function subscribePage(input:{
  points?:{invitation:string;template:string}
  appId:string
  activityTemplateId:string
  couponTemplateId:string
  codeTemplateId:string
  reminderTemplateId:string
  openIdToken:string
  configUrl:string
  authorizationUrl:string
}) {
  const clientScript = [
    'const pilot = ' + JSON.stringify(input.points??null) + ';',
    'const openIdToken = ' + JSON.stringify(input.openIdToken) + ';',
    'const authorizationUrl = ' + JSON.stringify(input.authorizationUrl) + ';',
    'const configUrl = ' + JSON.stringify(input.configUrl) + ';',
    'const activityTemplateId = ' + JSON.stringify(input.points?null:input.activityTemplateId) + ';',
    'const couponTemplateId = ' + JSON.stringify(input.points?null:input.couponTemplateId) + ';',
    'const codeTemplateId = ' + JSON.stringify(input.points?null:input.codeTemplateId) + ';',
    'const reminderTemplateId = ' + JSON.stringify(input.points?null:input.reminderTemplateId) + ';',
    'const expectedAppId = ' + JSON.stringify(input.appId) + ';',
    'const status = document.getElementById("status");',
    'const actions = document.getElementById("actions");',
    'const NL = String.fromCharCode(10);',
    'let openTagError = "";',
    'let settled = false;',
    'function setStatus(text){ status.textContent = text; }',
    'document.addEventListener("WeixinOpenTagsError", function(event){',
    '  const detail = (event && event.detail) || {};',
    '  openTagError = detail.errMsg || JSON.stringify(detail) || "WeixinOpenTagsError";',
    '  failHelp("开放标签错误：" + openTagError);',
    '});',
    'function parseAccepted(detail){',
    '  const raw = (detail && detail.subscribeDetails) || "{}";',
    '  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;',
    '  return Object.keys(parsed).filter(function(id){',
    '    const item = parsed[id];',
    '    const statusText = typeof item === "string" ? (item.startsWith("{") ? JSON.parse(item).status : item) : (item && item.status);',
    '    return statusText === "accept";',
    '  });',
    '}',
    'let saving = false;',
    'async function recordAccepted(accepted){',
    '  if(saving) return;',
    '  if(accepted.length === 0){ setStatus("未选择允许，授权未完成"); return; }',
    '  saving = true; settled=true;',
    '  try {',
    '    setStatus("正在保存授权结果...");',
    '    const response = await fetch(authorizationUrl, { method:"POST", headers:{ "content-type":"application/json" }, body: JSON.stringify({ openIdToken: openIdToken, acceptedTemplateIds: accepted, invitation:pilot?pilot.invitation:undefined }) });',
    '    const result = await response.json();',
    '    if(!response.ok){ throw new Error((result.error && result.error.message) || "保存失败，请重新进入后重试"); }',
    '    if(pilot){',
    '      settled=true; actions.textContent="";',
    '      const output=document.createElement("strong");output.textContent=result.pairCode;actions.appendChild(output);',
    '      setStatus("长按复制配对码，10 分钟内在本人小程序预览中确认。请勿转发。");return;',
    '    }',
    '    setStatus("授权结果已记录，提醒将在相应业务发生时发送。");',
    '  } finally { saving = false; }',
    '}',
    'function bindSubscribe(id){',
    '  const button = document.getElementById(id);',
    '  if(!button) return;',
    '  button.addEventListener("success", async function(event){',
    '    try { await recordAccepted(parseAccepted((event && event.detail) || {})); }',
    '    catch(error){ setStatus(error && error.message ? error.message : "处理失败"); }',
    '  });',
    '  button.addEventListener("error", function(event){',
    '    const detail = (event && event.detail) || {};',
    '    settled=true; setStatus("授权组件失败：" + (detail.errMsg || detail.errCode || "未知错误"));',
    '  });',
    '}',
    'function buildTag(id, templateId, label){',
    '  const host = document.createElement("wx-open-subscribe");',
    '  host.setAttribute("template", templateId);',
    '  host.setAttribute("id", id);',
    '  const styleScript = document.createElement("script");',
    '  styleScript.type = "text/wxtag-template";',
    '  styleScript.setAttribute("slot", "style");',
    '  styleScript.text = "<style>.subscribe-btn{display:block;width:100%;box-sizing:border-box;border:0;border-radius:999px;padding:14px 18px;background:" + (pilot?"linear-gradient(115deg,#194936,#225844 72%,#496345)":"#07c160") + ";color:#fff;font-size:16px;text-align:center}</style>";',
    '  const bodyScript = document.createElement("script");',
    '  bodyScript.type = "text/wxtag-template";',
    '  bodyScript.text = "<button class=\\"subscribe-btn\\">" + label + "</button>";',
    '  host.appendChild(styleScript);',
    '  host.appendChild(bodyScript);',
    '  return host;',
    '}',
    'function mountButtons(){',
    '  actions.innerHTML = "";',
    '  const allTemplates = pilot ? pilot.template : [activityTemplateId, couponTemplateId, codeTemplateId, reminderTemplateId].join(",");',
    '  actions.appendChild(buildTag("subscribe-all", allTemplates, pilot?"允许一次积分通知":"一键订阅提醒"));',
    '  bindSubscribe("subscribe-all");',
    '}',
    'function diagnoseButtons(){',
    '  const nodes = document.querySelectorAll("wx-open-subscribe");',
    '  let iframeCount = 0;',
    '  for(let i = 0; i < nodes.length; i += 1){ iframeCount += nodes[i].querySelectorAll("iframe").length; }',
    '  return { count: nodes.length, iframeCount: iframeCount };',
    '}',
    'function failHelp(extra){',
    '  settled = true;',
    '  if(pilot){setStatus("微信授权组件暂不可用，请在本人微信内重新扫码。如已允许，请先核对授权记录。");return;}',
    '  setStatus([extra, "开放标签未生效（需服务号 JS 安全域名）。", "请登录【服务号】超嗨Mbox（AppID " + expectedAppId + "）→ 设置与开发 → 公众号设置 → 功能设置 → JS接口安全域名，填写 mbox.shmbox.com。", "校验文件：https://mbox.shmbox.com/MP_verify_5OK1MZLXrbfZkIkh.txt", "注意：公众号校验文件不能替代服务号。", openTagError ? ("错误：" + openTagError) : ""].filter(Boolean).join(NL));',
    '}',
    'setTimeout(function(){ if(!settled){ const info = diagnoseButtons(); if(info.iframeCount === 0) failHelp("当前检测：组件" + info.count + "个，iframe " + info.iframeCount + "个。"); } }, 2500);',
    'async function boot(){',
    '  try{',
    '    setStatus("正在检查微信环境...");',
    '    if(typeof wx === "undefined"){ failHelp("微信 JS 未加载。"); return; }',
    '    setStatus("正在获取签名配置...");',
    '    const pageUrl = location.href.split("#")[0];',
    '    const controller = new AbortController();',
    '    const timer = setTimeout(function(){ controller.abort(); }, 8000);',
    '    const response = await fetch(configUrl + "?url=" + encodeURIComponent(pageUrl), { signal: controller.signal });',
    '    clearTimeout(timer);',
    '    const config = await response.json();',
    '    if(!response.ok){ throw new Error((config.error && config.error.message) || "配置失败"); }',
    '    setStatus("正在注入微信配置...");',
    '    wx.config({ debug:false, appId:config.appId, timestamp:config.timestamp, nonceStr:config.nonceStr, signature:config.signature, jsApiList:["checkJsApi"], openTagList:["wx-open-subscribe"] });',
    '    wx.ready(function(){',
    '      mountButtons();',
    '      setTimeout(function(){',
    '        const info = diagnoseButtons();',
    '        if(settled||saving)return; if(info.iframeCount > 0){ settled = true; setStatus("请点击绿色按钮完成授权"); }',
    '        else { failHelp("config 成功但按钮未渲染。当前检测：组件" + info.count + "个，iframe " + info.iframeCount + "个。"); }',
    '      }, 600);',
    '    });',
    '    wx.error(function(error){ failHelp("微信配置失败：" + (error && error.errMsg ? error.errMsg : "未知错误")); });',
    '  }catch(error){ failHelp(error && error.message ? error.message : "初始化失败"); }',
    '}',
    'boot();',
  ].join(String.fromCharCode(10))

  return [
    '<!doctype html>',
    '<html><head>',
    '<meta charset="utf-8"/>',
    '<meta name="viewport" content="width=device-width,initial-scale=1"/>',
    '<title>订阅提醒</title>',
    '<script src="https://res.wx.qq.com/open/js/jweixin-1.6.0.js"></script>',
    '<style>',
    'body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#0f1a14;color:#f4f7f3}',
    '.wrap{max-width:420px;margin:0 auto;padding:28px 20px 48px}',
    'h1{font-size:24px;margin:0 0 8px}',
    'p{line-height:1.6;color:#c9d5cc}',
    '.card{margin-top:20px;padding:16px;border:1px solid #2c4638;border-radius:14px;background:#16251d}',
    '.status{margin-top:16px;min-height:24px;color:#9ad7b3;white-space:pre-wrap}',
    '.hint{font-size:13px;color:#8ea397}',
    '.actions{margin-top:16px}.actions strong{display:block;user-select:all;-webkit-user-select:all;font:600 19px monospace;color:#f4dfb0;overflow-wrap:anywhere}',
    'wx-open-subscribe{display:block;width:100%;margin-top:12px;min-height:48px}',
    '</style></head><body>',
    '<div class="wrap">',
    input.points?'<h1>本人积分通知测试</h1>':'<h1>订阅提醒</h1>',
    input.points?'<p>仅核对当前积分余额，不会增加或扣除积分。</p>':'<p>开启后可接收活动、优惠、取酒验证码与存酒到期通知。每次授权可发送一次，可随时再次订阅。</p>',
    '<div class="card">',
    input.points?'<div class="hint">先关注 M-BOX 服务号，在微信弹窗选择允许。完成后还需回到小程序确认绑定和发送。</div>':'<div class="hint">请点击下方绿色按钮，在微信弹窗中勾选需要的通知并允许。一次可授权活动、优惠、取酒验证码与存酒到期；授权后，提醒会在相应业务发生时发送。</div>',
    '<div class="actions" id="actions"></div>',
    '<div class="status" id="status">正在准备授权组件...</div>',
    '</div></div>',
    '<script>',
    clientScript,
    '</script></body></html>',
  ].join('')
}

function escapeHtml(value:string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function isSubscribePageUrl(value:string,origin:string):boolean {try{const u=new URL(value);return u.origin===origin&&!u.username&&!u.password&&u.pathname==='/api/wechat/service-account/subscribe'}catch{return false}}
function verifyOAuthState(secret:string,state:string,now:number):boolean{if(!verifyState(secret,state))return false;const match=/^subscribe:(\d+)$/.exec(Buffer.from(state.split('.')[0]!, 'base64url').toString());if(!match)return false;const timestamp=Number(match[1]);return Number.isSafeInteger(timestamp)&&timestamp<=now&&now-timestamp<=10*60_000}
