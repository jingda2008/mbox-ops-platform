// Run locally after authorization and deployment. Takes exactly one privately
// confirmed member number via stdin. Only a private, short-lived QR leaves stdout's
// SSH pipe. No public invitation issuer, wallet mutation or message delivery.
import {spawnSync} from 'node:child_process'
import {readFileSync,writeFileSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import QRCode from 'qrcode'

async function issue(memberNo){
  const {default:pg}=await import('pg')
  const {loadNormalizedRuntimeConfig}=await import('/app/dist-normalized/server/normalized/normalized-runtime-config.js')
  const {OwnerPointsInvite}=await import('/app/dist-normalized/server/normalized/owner-points-subscription.js')
  const {ScopedPostgresTransactionRunner}=await import('/app/dist-normalized/server/normalized/transaction-runner.js')
  const cfg=loadNormalizedRuntimeConfig(),sub=cfg.wechatServiceAccountSubscribe
  if(!sub||sub.appId!==cfg.wechatServiceAccountCallback?.appId||sub.miniProgramAppId!==cfg.wechatIdentity?.appId
    ||sub.publicOrigin!=='https://mbox.shmbox.com'||!cfg.startWorkers)throw new Error()
  const scope={tenantId:cfg.tenantId,storeId:cfg.storeId}
  const db=new pg.Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:6000})
  try{
    const rows=await new ScopedPostgresTransactionRunner(db).run(scope,tx=>tx.query(`
      SELECT m.id FROM mbox.customer_memberships m
      JOIN mbox.customers c ON c.tenant_id=m.tenant_id AND c.store_id=m.store_id AND c.id=m.customer_id AND c.status='active'
      JOIN mbox.loyalty_accounts a ON a.tenant_id=m.tenant_id AND a.store_id=m.store_id AND a.membership_id=m.id AND a.customer_id=c.id
      WHERE m.tenant_id=$1 AND m.store_id=$2 AND m.member_no=$3 AND m.status='active'
      AND NOT EXISTS(SELECT 1 FROM mbox.official_points_notifications n WHERE n.tenant_id=$1 AND n.store_id=$2 AND n.event_type='owner_balance_check')
      AND EXISTS(SELECT 1 FROM mbox.customer_identities ci JOIN mbox.wechat_identities w
        ON w.tenant_id=ci.tenant_id AND w.store_id=ci.store_id AND w.app_id=$4 AND w.channel='mini_program' AND w.revoked_at IS NULL
        AND (w.member_id IS NULL OR w.member_id=m.id)
        AND ci.identity_hash=encode(sha256(convert_to('wechat:'||w.principal_id,'UTF8')),'hex')
        WHERE ci.tenant_id=$1 AND ci.store_id=$2 AND ci.status='active' AND ci.identity_kind='wechat'
        AND mbox.canonical_customer_id(ci.tenant_id,ci.store_id,ci.customer_id)=m.customer_id)
      LIMIT 2`,[scope.tenantId,scope.storeId,memberNo,sub.miniProgramAppId]),{readOnly:true})
    if(rows.rows.length!==1)throw new Error()
    process.stdout.write(new OwnerPointsInvite(scope,sub).issue(rows.rows[0].id))
  }finally{await db.end()}
}

const file=process.argv[2]
if(!file||!isAbsolute(file)||!file.endsWith('.png'))throw new Error('Expected a private absolute PNG path')
const member=readFileSync(0,'utf8').trim()
if(!/^[A-Za-z0-9-]{4,64}$/.test(member))throw new Error('Expected one confirmed member number')
const issued=spawnSync('ssh',['-o','BatchMode=yes','-o','ConnectTimeout=15','mbox.shmbox.com','docker exec -i mbox-app node --input-type=module'],{
  input:'('+issue.toString()+')('+JSON.stringify(member)+').catch(()=>{process.exitCode=1})',encoding:'utf8',timeout:30000,
})
if(issued.status!==0||!/^[a-z0-9]{88}$/.test(issued.stdout))throw new Error('Invitation unavailable, check release, membership, connection and previous claim')
const qr=await QRCode.toBuffer('https://mbox.shmbox.com/api/wechat/service-account/subscribe?points='+issued.stdout,{width:600,margin:4})
writeFileSync(file,qr,{mode:0o600,flag:'wx'})
