import type {ScopedTransaction} from './transaction-runner.js'
import type {ActivityContactProtectionKeyring} from './personal-contact-protection.js'
import {CheckoutCartPricingError} from './checkout-cart-pricing.js'
import {CheckoutPointsRepository} from './checkout-points-repository.js'
import {StaffAccessRepository,StaffAccessDeniedError} from './staff-access-repository.js'
import {assertEmployeeTableSessionAccess} from './employee-table-access.js'
import {lockStaffAccessConfiguration} from './staff-access-version.js'
import {appendAuditEvent} from './command-executor.js'
import {withSponsorReceipt} from './sponsor-receipt.js'
import {pointsMember} from './points-member.js'

type Context={employeeId:string;businessDate:string}
type Entry={id:string;version:string;code:string}
type Grant={id:string;customer_id:string;tail:string;home:string;who:string;remaining:number;expires:string;tables:string[]}
const scope=(tx:ScopedTransaction)=>[tx.scope.tenantId,tx.scope.storeId]
const fail=(text:string)=>new CheckoutCartPricingError(text)
export function sponsorFeatures(){
 return {authorize:process.env.MBOX_SPONSOR_AUTHORIZE==='1',pay:process.env.MBOX_SPONSOR_PAY==='1',batch:process.env.MBOX_SPONSOR_BATCH==='1'}
}
export async function cashierAccess(tx:ScopedTransaction,employee:string){
 await lockStaffAccessConfiguration(tx)
 const staff=await new StaffAccessRepository(tx).assertPermission(employee,'order.create')
 if(!staff.roleCodes.includes('CASHIER')||!staff.permissions.includes('loyalty.sponsor.authorize')||
   !staff.permissions.some(p=>['table.view_all','payment.collect.all_tables'].includes(p)))
   throw new StaffAccessDeniedError('请由有全桌及代付权限的收银办理')
}
async function access(tx:ScopedTransaction,employeeId:string,tableSessionId:string,manage=false){
 await lockStaffAccessConfiguration(tx)
 const staff=await new StaffAccessRepository(tx).assertPermission(employeeId,'order.create')
 await assertEmployeeTableSessionAccess(tx,{employeeId,tableSessionId,allTablePermissionCodes:['payment.collect.all_tables']})
 const canManage=staff.permissions.includes('loyalty.sponsor.authorize')&&staff.roleCodes.some(role=>['OWNER','MANAGER','CASHIER'].includes(role))&&
   staff.permissions.some(p=>['table.view_all','payment.collect.all_tables'].includes(p))
 if(manage&&!canManage)throw new StaffAccessDeniedError('请由有全桌权限的老板、经理或收银核实会员代付')
 return canManage
}
async function tables(tx:ScopedTransaction,ids?:string[]){
 return (await tx.query<Entry>(`SELECT s.id,t.code,s.location_version::text version FROM mbox.table_sessions s
   JOIN mbox.tables t ON (t.tenant_id,t.store_id,t.id)=(s.tenant_id,s.store_id,s.table_id)
   WHERE s.tenant_id=$1 AND s.store_id=$2 AND s.status='open' AND s.minimum_spend_mode IS DISTINCT FROM 'prepaid'
   AND ($3::uuid[] IS NULL OR s.id=ANY($3)) ORDER BY s.id`+(ids?' FOR UPDATE OF s':''),[...scope(tx),ids??null])).rows
}
export async function grants(tx:ScopedTransaction,session:string,id?:string){
 // Read cap usage in a new statement after locking the grant, including concurrent orders from other tables.
 if(id){
   await tx.query('SELECT id FROM mbox.points_sponsorships WHERE tenant_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE',[...scope(tx),id])
   await tx.query(`SELECT s.id FROM mbox.points_sponsorship_tables l JOIN mbox.table_sessions s ON s.id=l.table_session_id
     WHERE l.tenant_id=$1 AND l.store_id=$2 AND l.sponsor_id=$3 AND l.home FOR SHARE OF s`,[...scope(tx),id])
 }
 return (await tx.query<Grant>(`SELECT a.id,a.customer_id,right(m.member_no,4) tail,h.table_code home,a.who,a.expires_at::text expires,
   ARRAY(SELECT l.table_code FROM mbox.points_sponsorship_tables l JOIN mbox.table_sessions s ON s.id=l.table_session_id
     JOIN mbox.tables t ON t.id=s.table_id WHERE l.sponsor_id=a.id AND s.status='open' AND s.location_version=l.location_version
       AND t.code=l.table_code AND s.minimum_spend_mode IS DISTINCT FROM 'prepaid' ORDER BY l.table_code) tables,
   a.cap-coalesce((SELECT sum(b.points) FROM mbox.sponsored_orders x JOIN mbox.tab_points_requests b ON b.id=x.request_id WHERE x.sponsor_id=a.id),0)::int remaining
   FROM mbox.points_sponsorships a JOIN mbox.points_sponsorship_tables d ON d.sponsor_id=a.id AND d.table_session_id=$3
   JOIN mbox.points_sponsorship_tables h ON h.sponsor_id=a.id AND h.home
   JOIN mbox.customer_memberships m ON m.id=a.membership_id AND m.customer_id=a.customer_id AND m.status='active'
   JOIN mbox.customers c ON c.id=a.customer_id AND c.status='active' AND c.merged_into_customer_id IS NULL
   WHERE a.tenant_id=$1 AND a.store_id=$2 AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp()
     AND ($4::uuid IS NULL OR a.id=$4)
     AND NOT EXISTS(SELECT 1 FROM mbox.points_sponsorship_tables l JOIN mbox.table_sessions s ON s.id=l.table_session_id
       JOIN mbox.tables t ON t.id=s.table_id WHERE l.sponsor_id=a.id AND (l.home OR l.table_session_id=$3)
       AND (s.status<>'open' OR s.location_version<>l.location_version OR t.code<>l.table_code OR s.minimum_spend_mode='prepaid'))`,
    [...scope(tx),session,id??null])).rows
}
export async function sponsorshipBoard(tx:ScopedTransaction,employee:string,session:string,quick=false){
 const manage=await access(tx,employee,session)
 const choices=manage&&!quick?await tables(tx):[]
 return {manage,choices,features:sponsorFeatures(),grants:(await grants(tx,session)).map(g=>({id:g.id,tail:g.tail,home:g.home,who:g.who,expires:g.expires,remaining:g.remaining,tables:g.tables}))}
}
export async function identifySponsor(tx:ScopedTransaction,employee:string,session:string,number:string,keys?:ActivityContactProtectionKeyring){
 await access(tx,employee,session,true)
 if(!sponsorFeatures().authorize)throw fail('已暂停登记新代付')
 const m=await pointsMember(tx,number,keys)
 const balance=await new CheckoutPointsRepository(tx).available(m.customer_id)
 const last=(await tx.query<{cap:number;used:number}>(`SELECT a.cap,coalesce(sum(b.points),0)::int used FROM mbox.points_sponsorships a
  JOIN mbox.points_sponsorship_tables t ON t.sponsor_id=a.id AND t.home AND t.table_session_id=$4
  LEFT JOIN mbox.sponsored_orders s ON s.sponsor_id=a.id LEFT JOIN mbox.tab_points_requests b ON b.id=s.request_id
  WHERE a.tenant_id=$1 AND a.store_id=$2 AND a.membership_id=$3 GROUP BY a.id ORDER BY a.created_at DESC LIMIT 1`,
  [...scope(tx),m.id,session])).rows[0]
 return {memberNo:m.member_no,phoneTail:m.tail,available:balance.availablePoints,last}
}
export async function authorizeSponsor(tx:ScopedTransaction,ctx:Context,session:string,
 input:{number:string;memberNo:string;who:string;cap:number;hours:number;tables:Entry[];consent:boolean},keys?:ActivityContactProtectionKeyring,requestKey?:string){
 await access(tx,ctx.employeeId,session,true)
 const register=async()=>{
 if(!sponsorFeatures().authorize)throw fail('已暂停登记新代付')
 const ids=input.tables.map(t=>t.id)
 if(!input.consent||!input.who.trim()||input.who.length>80||!ids.includes(session)||new Set(ids).size!==ids.length||
    !Number.isSafeInteger(input.hours)||input.hours<1||input.hours>24||!Number.isSafeInteger(input.cap)||input.cap<1)
   throw fail('请核实本人授权、代付桌、可加单人、限额和时长')
 const current=await tables(tx,ids)
 if(current.length!==ids.length||current.some(t=>!input.tables.some(x=>x.id===t.id&&x.version===t.version&&x.code===t.code)))
   throw fail('桌次已变动或为预收桌，请刷新后核对')
 const m=await pointsMember(tx,input.number,keys)
 if(m.member_no!==input.memberNo)throw fail('会员绑定有变化，请重新核对')
 if(input.cap>(await new CheckoutPointsRepository(tx).available(m.customer_id)).availablePoints)throw fail('授权上限超过当前可用积分')
 const busy=await tx.query(`SELECT 1 FROM mbox.points_sponsorships a JOIN mbox.points_sponsorship_tables l ON l.sponsor_id=a.id
   JOIN mbox.points_sponsorship_tables h ON h.sponsor_id=a.id AND h.home JOIN mbox.table_sessions s ON s.id=h.table_session_id
   JOIN mbox.table_sessions d ON d.id=l.table_session_id
   WHERE a.tenant_id=$1 AND a.store_id=$2 AND l.table_session_id=ANY($3::uuid[]) AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp()
     AND s.status='open' AND s.location_version=h.location_version AND d.location_version=l.location_version`,[...scope(tx),ids])
 if(busy.rowCount)throw fail('所选桌已有代付，请先核对原授权，勿重复登记')
 const saved=(await tx.query<{id:string}>(`INSERT INTO mbox.points_sponsorships(tenant_id,store_id,customer_id,membership_id,authorized_by,cap,who,expires_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+$8::int*interval '1 hour') RETURNING id`,
   [...scope(tx),m.customer_id,m.id,ctx.employeeId,input.cap,input.who.trim(),input.hours])).rows[0]!
 for(const t of current)await tx.query(`INSERT INTO mbox.points_sponsorship_tables(tenant_id,store_id,sponsor_id,table_session_id,location_version,table_code,home)
   VALUES($1,$2,$3,$4,$5,$6,$7)`,[...scope(tx),saved.id,t.id,t.version,t.code,t.id===session])
 await appendAuditEvent(tx,{actor:{type:'employee',employeeId:ctx.employeeId},action:'points.sponsorship.authorized',objectType:'points_sponsorship',objectId:saved.id,
   businessDate:ctx.businessDate,reason:'当面核实会员本人同意代付',afterData:{tables:ids,cap:input.cap,hours:input.hours,membershipId:m.id}})
 return saved
 }
 return requestKey?withSponsorReceipt(tx,ctx.employeeId,requestKey,'authorize',{session,...input},register):register()
}
export async function revokeSponsor(tx:ScopedTransaction,ctx:Context,session:string,id:string,requestKey?:string){
 await access(tx,ctx.employeeId,session,true)
 const stop=async()=>{
 const saved=await tx.query(`UPDATE mbox.points_sponsorships a SET revoked_at=clock_timestamp(),revoked_by=$4
   WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND revoked_at IS NULL
   AND EXISTS(SELECT 1 FROM mbox.points_sponsorship_tables WHERE sponsor_id=a.id AND table_session_id=$5)`,[...scope(tx),id,ctx.employeeId,session])
 if(!saved.rowCount)throw fail('代付已变化，请刷新查看')
 await appendAuditEvent(tx,{actor:{type:'employee',employeeId:ctx.employeeId},action:'points.sponsorship.revoked',objectType:'points_sponsorship',objectId:id,
  businessDate:ctx.businessDate,reason:'停止本次会员代付',afterData:{session}})
 return {id}
 }
 return requestKey?withSponsorReceipt(tx,ctx.employeeId,requestKey,'revoke',{session,id},stop):stop()
}
export async function lockOrderSponsor(tx:ScopedTransaction,employee:string,session:string,id:string,points:number){
 if(!sponsorFeatures().pay)throw fail('已暂停新单会员代付，请改用其他结算方式')
 await access(tx,employee,session)
 const [grant]=await grants(tx,session,id)
 if(!grant)throw fail('本桌未获代付授权或授权已失效，请核对原授权')
 if(!Number.isSafeInteger(points)||points<1||points>grant.remaining)throw fail('本单超过授权剩余额度，未扣积分')
 return grant.customer_id
}

// The receipt and order commit together under the staff-access and receipt locks.
// A pure status check seals a missing key. A delayed submit must roll back even if
// it reaches the server after a successful "not charged" response.
export async function sponsorOrderReceipt(tx:ScopedTransaction,employee:string,session:string,id:string,key:string,
 order?:{orderNo:string;points:number}){
 await access(tx,employee,session)
 const record=await withSponsorReceipt(tx,employee,key,'order',{session,id},async()=>{
   if(!order&&!(await tx.query(`SELECT 1 FROM mbox.points_sponsorship_tables WHERE tenant_id=$1 AND store_id=$2
     AND sponsor_id=$3 AND table_session_id=$4`,[...scope(tx),id,session])).rowCount)throw fail('请核实原授权和桌次')
   return {id,orderNo:order?.orderNo??null,points:order?.points??0}
 })
 if(order&&(record.orderNo!==order.orderNo||record.points!==order.points))throw fail('原代付请求已核对，请查原单')
 return record
}
