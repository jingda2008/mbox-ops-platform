// Read-only from inside the running app. Redacted counts only. A receipt
// correlated by recipient/template/time is evidence, never a read receipt.
import pg from 'pg'
import {loadNormalizedRuntimeConfig} from '/app/dist-normalized/server/normalized/normalized-runtime-config.js'
import {ScopedPostgresTransactionRunner} from '/app/dist-normalized/server/normalized/transaction-runner.js'
import {createActivityContactProtectionKeyring} from '/app/dist-normalized/server/normalized/personal-contact-protection.js'
import {SocialAccountRepository,xmlValue} from '/app/dist-normalized/server/normalized/social-account-repository.js'
const cfg=loadNormalizedRuntimeConfig(),scope={tenantId:cfg.tenantId,storeId:cfg.storeId}
const db=new pg.Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:7000})
try{
  const snapshot=await new ScopedPostgresTransactionRunner(db).run(scope,async tx=>{
    const args=[scope.tenantId,scope.storeId]
    const protection=createActivityContactProtectionKeyring(cfg.personalContactProtection??null,cfg.secret)
    const repo=new SocialAccountRepository(tx,protection)
    const {account}=await repo.enabledServiceAccount(cfg.wechatServiceAccountSubscribe.appId)
    const callbacks=await tx.query(`SELECT status,count(*)::int AS n FROM mbox.social_callback_events
      WHERE tenant_id=$1 AND store_id=$2 AND account_id=$3 GROUP BY status ORDER BY status`,[...args,account.id])
    const other=await tx.query(`SELECT count(*)::int AS total,count(attempted_at)::int AS attempted
      FROM mbox.official_points_notifications WHERE tenant_id=$1 AND store_id=$2 AND event_type<>'owner_balance_check'`,args)
    const trial=await tx.query(`SELECT status,error_code,customer_id,template_id,provider_reference,points_delta,attempted_at
      FROM mbox.official_points_notifications WHERE tenant_id=$1 AND store_id=$2 AND account_id=$3
      AND event_type='owner_balance_check' AND event_key='owner-subscription-check-v1'`,[...args,account.id])
    const summary={callbacks:callbacks.rows,other:other.rows[0],trial:trial.rows.length}
    const row=trial.rows[0]
    if(!row)return summary
    summary.result={status:row.status,errorCode:row.error_code,zeroDelta:row.points_delta===0}
    const recipient=await repo.recipient(account.id,row.customer_id)
    summary.uniqueActiveLink=Boolean(recipient)
    if(!recipient)return summary
    const events=await tx.query(`SELECT encrypted_payload,payload_hash,key_id FROM mbox.social_callback_events
      WHERE tenant_id=$1 AND store_id=$2 AND account_id=$3 AND event_type='subscribe_msg_sent_event'
      AND provider_occurred_at BETWEEN $4::timestamptz-interval '2 seconds' AND $4::timestamptz+interval '5 minutes' LIMIT 101`,
      [...args,account.id,row.attempted_at])
    if(events.rows.length>100)throw new Error()
    const matches=[]
    for(const event of events.rows){
      const xml=protection.reveal({encryptedContact:event.encrypted_payload,contactHash:event.payload_hash,encryptionKeyId:event.key_id})
      if(xmlValue(xml,'FromUserName')!==recipient)continue
      for(const item of xml.matchAll(/<List>([\s\S]*?)<\/List>/g)){
        if(xmlValue(item[1],'TemplateId')!==row.template_id)continue
        if(row.provider_reference&&row.provider_reference!==xmlValue(item[1],'MsgID'))continue
        matches.push(xmlValue(item[1],'ErrorCode')==='0')
      }
    }
    summary.matchingCallbacks=matches.length
    if(matches.length===1){
      summary.platformReportsSuccess=matches[0]
      summary.matchedMessageId=Boolean(row.provider_reference)
    }
    return summary
  },{readOnly:true,isolation:'repeatable-read'})
  console.log(JSON.stringify(snapshot))
}catch{
  console.error('无法读取本人测试状态，未执行任何发送')
  process.exitCode=1
}finally{await db.end()}
