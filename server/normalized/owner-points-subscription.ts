import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto'
import {SocialAccountRepository,xmlValue} from './social-account-repository.js'
import {OfficialSocialAccountAdapter,type SocialDeliveryResult} from './social-account-adapter.js'
import {LoyaltyOperationalControlRepository} from './loyalty-operational-control-repository.js'
import type {ActivityContactProtectionKeyring} from './personal-contact-protection.js'
import type {ScopedPostgresTransactionRunner,ScopedTransaction,StoreScope} from './transaction-runner.js'
import type {WechatServiceAccountSubscribeConfig} from './wechat-service-account-subscribe.js'

type Config=Pick<WechatServiceAccountSubscribeConfig,'appId'|'miniProgramAppId'|'stateSecret'>
const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
const ttl=10*60_000
const eventKey='owner-subscription-check-v1'
function check(ok:unknown):asserts ok {
  if(!ok)throw new Error('POINTS_PILOT_NOT_VERIFIED')
}

// The issuer is an operator-only command. No HTTP endpoint issues invitations.
// A URL alone cannot link a member or cause a send. The second proof must come
// from that same membership's authenticated mini program session.
export class OwnerPointsInvite {
  constructor(private readonly scope:StoreScope,private readonly config:Config){}
  private sign(...values:string[]){
    return createHmac('sha256',this.config.stateSecret).update(JSON.stringify([
      'mbox/points-owner/v1',this.scope.tenantId,this.scope.storeId,this.config.appId,this.config.miniProgramAppId,...values,
    ])).digest('hex')
  }
  issue(membershipId:string,now=Date.now()){
    check(/^[0-9a-f-]{36}$/.test(membershipId))
    const body=now.toString(36)+randomBytes(8).toString('hex')+this.sign('member',membershipId).slice(0,32)
    return body+this.sign('invite',body).slice(0,32)
  }
  valid(invite:string,now=Date.now()){
    if(!/^[0-9a-z]{8}[a-f0-9]{80}$/.test(invite))return false
    const at=parseInt(invite.slice(0,8),36)
    return at<=now&&now-at<ttl&&timingSafeEqual(Buffer.from(invite.slice(-32)),Buffer.from(this.sign('invite',invite.slice(0,-32)).slice(0,32)))
  }
  oauthKey(invite:string){return this.sign('oauth',invite)}
  grant(invite:string,openId:string,template:string,now=Date.now()){
    check(this.valid(invite,now))
    const code=this.sign('pair',invite,openId,template).slice(0,16)
    return {code,ref:this.sign('grant',invite.slice(24,56),code)}
  }
  reference(membershipId:string,code:string){return this.sign('grant',this.sign('member',membershipId).slice(0,32),code)}
}

export class OwnerPointsSubscription {
  readonly invite:OwnerPointsInvite
  constructor(private readonly transactions:Pick<ScopedPostgresTransactionRunner,'run'>,
    private readonly scope:StoreScope,private readonly protection:ActivityContactProtectionKeyring,
    private readonly config:Config,private readonly request:typeof fetch=fetch){
    this.invite=new OwnerPointsInvite(scope,config)
  }

  private async account(){
    const {account,credentials}=await this.transactions.run(this.scope,tx=>
      new SocialAccountRepository(tx,this.protection).enabledServiceAccount(this.config.appId),{readOnly:true})
    return {id:account.id,adapter:new OfficialSocialAccountAdapter(account,credentials,this.request)}
  }
  async template(){return (await this.account()).adapter.pointsSubscriptionTemplate()}

  async report(invitation:string,openId:string,accepted:string[]){
    check(this.invite.valid(invitation))
    const {adapter,id}=await this.account()
    const template=await adapter.pointsSubscriptionTemplate()
    check(accepted.length===1&&accepted[0]===template)
    const observedAt=new Date().toISOString()
    const user=await adapter.user(openId)
    check(user.active)
    const {code,ref}=this.invite.grant(invitation,openId,template)
    await this.transactions.run(this.scope,async tx=>{
      const repo=new SocialAccountRepository(tx,this.protection)
      check((await repo.enabledServiceAccount(this.config.appId)).account.id===id)
      await repo.applyRelationship({accountId:id,staffId:'',externalId:openId,active:true,unionId:user.unionId,occurredAt:observedAt})
      await repo.recordSubscriptionReport({appId:this.config.appId,openId,authorizationRef:ref,acceptedTemplateIds:[template]})
    })
    return code
  }

  private async match(tx:ScopedTransaction,principalHash:string,code:string,accountId:string,lock:boolean){
    const args=[this.scope.tenantId,this.scope.storeId]
    const members=await tx.query<{id:string;customer_id:string;available_points:number;unionid_sha256:string|null}>(`
      SELECT m.id,m.customer_id,l.available_points,w.unionid_sha256
      FROM mbox.wechat_identities w
      JOIN mbox.customer_identities ci ON ci.tenant_id=w.tenant_id AND ci.store_id=w.store_id
       AND ci.identity_kind='wechat' AND ci.status='active' AND ci.identity_hash=$3
      JOIN mbox.customers c ON c.tenant_id=ci.tenant_id AND c.store_id=ci.store_id
       AND c.id=mbox.canonical_customer_id(ci.tenant_id,ci.store_id,ci.customer_id) AND c.status='active'
      JOIN mbox.customer_memberships m ON m.tenant_id=c.tenant_id AND m.store_id=c.store_id AND m.customer_id=c.id AND m.status='active'
      JOIN mbox.loyalty_accounts l ON l.tenant_id=m.tenant_id AND l.store_id=m.store_id AND l.membership_id=m.id AND l.customer_id=c.id
      WHERE w.tenant_id=$1 AND w.store_id=$2 AND w.app_id=$4 AND w.channel='mini_program' AND w.revoked_at IS NULL
       AND encode(sha256(convert_to('wechat:'||w.principal_id,'UTF8')),'hex')=$3
       AND (w.member_id IS NULL OR w.member_id=m.id)
      LIMIT 2 ${lock?'FOR SHARE OF w,ci,c,m,l':''}`,[...args,principalHash,this.config.miniProgramAppId])
    check(members.rows.length===1)
    const member=members.rows[0]!
    const ref=this.invite.reference(member.id,code)
    const matches=await tx.query<{id:string;customer_id:string|null;encrypted_external_id:Buffer;external_hash:string;key_id:string;template_id:string;unionid_sha256:string|null}>(`
      SELECT r.id,mbox.canonical_customer_id(r.tenant_id,r.store_id,r.customer_id) AS customer_id,
             r.encrypted_external_id,r.external_hash,r.key_id,s.template_id,r.unionid_sha256
      FROM mbox.social_subscription_reports s
      JOIN mbox.social_accounts a ON a.tenant_id=s.tenant_id AND a.store_id=s.store_id AND a.id=s.account_id
       AND a.app_id=$5 AND a.enabled AND a.kind='service_account'
      JOIN mbox.social_relationships r ON r.tenant_id=s.tenant_id AND r.store_id=s.store_id AND r.account_id=s.account_id
       AND r.external_hash=s.external_hash AND r.active AND r.staff_external_id=''
      WHERE s.tenant_id=$1 AND s.store_id=$2 AND s.account_id=$3 AND s.authorization_ref=$4
       AND s.reported_decision='granted' AND s.reported_at BETWEEN clock_timestamp()-interval '10 minutes' AND clock_timestamp()
       AND NOT EXISTS(SELECT 1 FROM mbox.social_subscription_reports newer
        WHERE newer.tenant_id=s.tenant_id AND newer.store_id=s.store_id AND newer.account_id=s.account_id
        AND newer.external_hash=s.external_hash AND newer.template_id=s.template_id AND newer.reported_at>s.reported_at)
      LIMIT 2 ${lock?'FOR UPDATE OF r FOR SHARE OF a':''}`,[...args,accountId,ref,this.config.appId])
    check(matches.rows.length===1)
    const row=matches.rows[0]!
    check(!row.customer_id||row.customer_id===member.customer_id)
    check(!member.unionid_sha256||!row.unionid_sha256||member.unionid_sha256===row.unionid_sha256)
    const openId=this.protection.reveal({encryptedContact:row.encrypted_external_id,contactHash:row.external_hash,encryptionKeyId:row.key_id})
    return {member,row,openId}
  }

  // Browser reports are untrusted. Require the matching signed H5 popup,
  // including the recipient and the individual List item, before dispatch.
  private async verifyPopup(tx:ScopedTransaction,accountId:string,ref:string,openId:string,template:string){
    const events=await tx.query<{encrypted_payload:Buffer;payload_hash:string;key_id:string;event_type:string;recent:boolean}>(`
      SELECT e.encrypted_payload,e.payload_hash,e.key_id,e.event_type,
        e.provider_occurred_at BETWEEN s.reported_at-interval '30 seconds' AND s.reported_at+interval '10 seconds' AS recent
      FROM mbox.social_callback_events e
      JOIN mbox.social_subscription_reports s ON s.tenant_id=e.tenant_id AND s.store_id=e.store_id AND s.account_id=e.account_id
       AND s.authorization_ref=$4 AND s.template_id=$5
      WHERE e.tenant_id=$1 AND e.store_id=$2 AND e.account_id=$3
       AND e.event_type IN ('subscribe_msg_popup_event','subscribe_msg_change_event','subscribe_msg_sent_event','unsubscribe')
       AND e.provider_occurred_at>=s.reported_at-interval '30 seconds'
      ORDER BY e.provider_occurred_at DESC,e.received_at DESC LIMIT 101`,
      [this.scope.tenantId,this.scope.storeId,accountId,ref,template])
    check(events.rows.length<=100)
    let accepted=false
    for(const event of events.rows){
      const xml=this.protection.reveal({encryptedContact:event.encrypted_payload,contactHash:event.payload_hash,encryptionKeyId:event.key_id})
      if(xmlValue(xml,'FromUserName')!==openId)continue
      check(event.event_type!=='unsubscribe')
      for(const item of xml.matchAll(/<List>([\s\S]*?)<\/List>/g)){
        if(xmlValue(item[1]!,'TemplateId')!==template)continue
        check(event.event_type==='subscribe_msg_popup_event'&&event.recent&&xmlValue(item[1]!,'PopupScene')==='1'
          &&xmlValue(item[1]!,'SubscribeStatusString')==='accept')
        accepted=true
      }
    }
    check(accepted)
  }

  // One committed claim for the entire store, regardless of QR re-scans,
  // HTTP retries or process restarts. No queue/ledger selection or retry loop.
  async confirm(principalHash:string,code:string):Promise<SocialDeliveryResult>{
    check(/^[0-9a-f]{16}$/.test(code)&&/^[0-9a-f]{64}$/.test(principalHash))
    const {id,adapter}=await this.account()
    const initial=await this.transactions.run(this.scope,tx=>this.match(tx,principalHash,code,id,false),{readOnly:true})
    const template=await adapter.pointsSubscriptionTemplate()
    check(template===initial.row.template_id)
    const user=await adapter.user(initial.openId)
    check(user.active)
    const args=[this.scope.tenantId,this.scope.storeId]
    const claim=await this.transactions.run(this.scope,async tx=>{
      check((await new LoyaltyOperationalControlRepository(tx).state('wechat_notification',true)).state!=='paused')
      const {member,row,openId}=await this.match(tx,principalHash,code,id,true)
      check(initial.openId===openId&&template===row.template_id&&initial.member.id===member.id)
      const currentUnion=user.unionId?digest(user.unionId):null
      check(!row.unionid_sha256||row.unionid_sha256===currentUnion)
      check(!member.unionid_sha256||!currentUnion||member.unionid_sha256===currentUnion)
      // If the provider supplies an identifier it must not point to a different or ambiguous member.
      if(currentUnion){
        const conflicts=await tx.query(`SELECT 1 FROM mbox.wechat_identities w JOIN mbox.customer_identities ci
          ON ci.tenant_id=w.tenant_id AND ci.store_id=w.store_id AND ci.identity_kind='wechat' AND ci.status='active'
          AND ci.identity_hash=encode(sha256(convert_to('wechat:'||w.principal_id,'UTF8')),'hex')
          WHERE w.tenant_id=$1 AND w.store_id=$2 AND w.unionid_sha256=$3 AND w.revoked_at IS NULL
          AND mbox.canonical_customer_id(ci.tenant_id,ci.store_id,ci.customer_id) IS DISTINCT FROM $4 LIMIT 1`,[...args,currentUnion,member.customer_id])
        check(conflicts.rows.length===0)
      }
      await this.verifyPopup(tx,id,this.invite.reference(member.id,code),openId,template)
      const inserted=await tx.query<{id:string}>(`INSERT INTO mbox.official_points_notifications
        (tenant_id,store_id,customer_id,membership_id,event_key,event_type,points_delta,balance_after,reason,
         occurred_at,status,account_id,template_id,attempted_at)
        VALUES($1,$2,$3,$4,$5,'owner_balance_check',0,$6,'本人积分核对，无积分变动',clock_timestamp(),
         'dispatching',$7,$8,clock_timestamp()) ON CONFLICT DO NOTHING RETURNING id`,
        [...args,member.customer_id,member.id,eventKey,member.available_points,id,template])
      check(inserted.rows.length===1)
      if(!row.customer_id){
        const linked=await tx.query(`UPDATE mbox.social_relationships SET customer_id=$4,verified_at=clock_timestamp()
         WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND customer_id IS NULL AND active`,[...args,row.id,member.customer_id])
        check(linked.rowCount===1)
      }
      const repo=new SocialAccountRepository(tx,this.protection)
      check(await repo.recipient(id,member.customer_id)===openId)
      return {id:inserted.rows[0]!.id,balance:String(member.available_points),openId}
    })
    let result:SocialDeliveryResult
    try{
      result=await adapter.sendSubscribe(claim.openId,template,{
        thing5:'M-BOX 本人核对',number2:'0',number7:claim.balance,number3:'0',number4:claim.balance,
      })
    }catch{result={status:'unknown',providerReference:null,errorCode:'DELIVERY_OUTCOME_UNKNOWN'}}
    await this.transactions.run(this.scope,tx=>tx.query(`UPDATE mbox.official_points_notifications
      SET status=$4,provider_reference=$5,error_code=$6,completed_at=clock_timestamp()
      WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND status='dispatching'`,
    [...args,claim.id,result.status,result.providerReference,result.errorCode]))
    return result
  }
}
