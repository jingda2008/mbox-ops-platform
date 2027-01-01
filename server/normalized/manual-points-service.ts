import {ScryptCredentialHasher,type StaffLoginRateLimiter,type StaffLoginRateLimitAttempt} from './staff-auth-command-service.js'
import {ownerDirectPointsLimit,validOwnerPoints,type OwnerPointsAction} from '../../src/shared/manual-points.js'
import {createHash,randomUUID} from 'node:crypto'
import type {ManualPointsRequest,ManualPointsDecision,ManualPointsResult,ManualPointsBoard,ManualPointsMemberPreview} from '../../src/shared/manual-points.js'
import {appendAuditEvent,IdempotencyConflictError} from './command-executor.js'
import {LoyaltyAccrualRepository,LoyaltyInsufficientBalanceError,LoyaltyInsufficientEligibleLotsError} from './loyalty-accrual-repository.js'
import type {ActivityContactProtectionKeyring} from './personal-contact-protection.js'
import {pointsMember} from './points-member.js'
import {CheckoutCartPricingError} from './checkout-cart-pricing.js'
import {LoyaltyOperationalControlRepository,LoyaltyPositiveAccrualPausedError} from './loyalty-operational-control-repository.js'
import {lockStaffAccessConfiguration} from './staff-access-version.js'
import {StaffAccessRepository,StaffAccessDeniedError} from './staff-access-repository.js'
import type {StaffCustomerExperienceContext} from './customer-experience-service.js'
import type {ScopedPostgresTransactionRunner,ScopedTransaction} from './transaction-runner.js'
export class ManualPointsError extends Error {readonly statusCode=409;commitDisposition:'not_committed'|undefined;constructor(readonly code:string,message:string){super(message)}}
function fail(code:string,message:string):never{throw new ManualPointsError(`MANUAL_POINTS_${code}`,message)}
const scope=(tx:ScopedTransaction)=>[tx.scope.tenantId,tx.scope.storeId]
interface Member extends Record<string,unknown> {id:string;customer_id:string;available_points:number;pending_recovery_points:number}
export interface OwnerGiftAuth {
 readonly hash:string
 readonly limiter:StaffLoginRateLimiter
}
function cashierReview(staff:Awaited<ReturnType<StaffAccessRepository['resolve']>>){
 return staff.roleCodes.includes('CASHIER')&&staff.permissions.includes('loyalty.owner.review')
}
export class ManualPointsService {
 constructor(
  private readonly transactions:Pick<ScopedPostgresTransactionRunner,'run'>,
  private readonly ownerGiftAuth?:OwnerGiftAuth,
  private readonly activityContactProtection?:ActivityContactProtectionKeyring,
 ){}
 async lookupMember(ctx:StaffCustomerExperienceContext,memberNo:string):Promise<ManualPointsMemberPreview>{
  return this.transactions.run(ctx.scope,async tx=>{
   await this.permission(tx,ctx.employeeId,'lookup')
   const resolved=await this.resolveMember(tx,memberNo)
   const account=(await tx.query<{available_points:number}>(`SELECT a.available_points FROM mbox.loyalty_accounts a WHERE a.tenant_id=$1 AND a.store_id=$2 AND a.membership_id=$3`,[...scope(tx),resolved.id])).rows[0]
   if(!account)fail('MEMBER','请核对当前有效会员号，合并或停用会员不能调整')
   const eligible=await new LoyaltyAccrualRepository(tx).getDeductiblePoints(resolved.id,{includeTableTicket:true})
   return {
    memberNo:resolved.member_no,
    phoneTail:(()=>{
     const tail=resolved.tail??null
     if(tail===null||/^\d{4}$/.test(tail))return tail
     const visible=/\d+$/.exec(tail)?.[0]??null
     const input=memberNo.trim().replace(/[\s-]/g,'')
     const entered=/^(?:\+?86)?(1[3-9]\d{9})$/.exec(input)?.[1]
     if(visible&&entered&&entered.endsWith(visible))return entered.slice(-4)
     return visible
    })(),
    availablePoints:account.available_points,
    deductiblePoints:Math.min(account.available_points,eligible),
   }
  },{readOnly:true})
 }
 async list(ctx:StaffCustomerExperienceContext,page=0):Promise<ManualPointsBoard>{
  return this.transactions.run(ctx.scope,async tx=>{
   const staff=await this.permission(tx,ctx.employeeId,'view')
   const directEnabled=staff.roleCodes.includes('OWNER')&&!!this.ownerGiftAuth?.hash
   const result=await tx.query<ManualPointsBoard['items'][number]&Record<string,unknown>>(`SELECT * FROM (SELECT r.id,r.owner_cashier_review AS "ownerReview",m.member_no AS "memberNo",r.points_delta AS "pointsDelta",r.reason,r.requested_by_employee_id AS "requestedBy",e.display_name AS "requesterName",r.created_at AS "createdAt",COALESCE(d.decision,'requested') AS status,d.reason AS "decisionReason",a.display_name AS "deciderName",l.expires_at::text AS "expiresAt",receipt.result->>'availableDelta' AS "availableDelta",
      d.ledger_entry_id AS "ledgerEntryId",NULL::text AS "recentDirectPoints"
    FROM mbox.loyalty_manual_requests r JOIN mbox.customer_memberships m ON (m.tenant_id,m.store_id,m.id)=(r.tenant_id,r.store_id,r.membership_id)
    JOIN mbox.employees e ON (e.tenant_id,e.store_id,e.id)=(r.tenant_id,r.store_id,r.requested_by_employee_id)
    LEFT JOIN mbox.loyalty_manual_decisions d ON (d.tenant_id,d.store_id,d.request_id)=(r.tenant_id,r.store_id,r.id)
    LEFT JOIN mbox.employees a ON (a.tenant_id,a.store_id,a.id)=(d.tenant_id,d.store_id,d.decided_by_employee_id)
    LEFT JOIN mbox.loyalty_point_ledger l ON (l.tenant_id,l.store_id,l.id)=(d.tenant_id,d.store_id,d.ledger_entry_id)
    LEFT JOIN LATERAL(SELECT result FROM mbox.loyalty_manual_receipts c WHERE c.tenant_id=r.tenant_id AND c.store_id=r.store_id AND c.operation='decision' AND c.result->>'requestId'=r.id::text LIMIT 1)receipt ON true
    WHERE r.tenant_id=$1 AND r.store_id=$2 AND ($4 OR r.owner_cashier_review)
    UNION ALL
    SELECT l.id,false,m.member_no,l.points_delta,l.reason,l.created_by_employee_id,e.display_name,l.occurred_at,
           c.result->>'status',NULL,NULL,l.expires_at::text,c.result->>'availableDelta',l.id,
           (sum(abs(l.points_delta)) OVER (PARTITION BY l.created_by_employee_id,l.membership_id,sign(l.points_delta)
               ORDER BY l.occurred_at RANGE BETWEEN interval '1 hour' PRECEDING AND CURRENT ROW))::text
    FROM mbox.loyalty_manual_receipts c
    JOIN mbox.loyalty_point_ledger l ON (l.tenant_id,l.store_id,l.id)=(c.tenant_id,c.store_id,(c.result->>'requestId')::uuid)
    JOIN mbox.customer_memberships m ON (m.tenant_id,m.store_id,m.id)=(l.tenant_id,l.store_id,l.membership_id)
    JOIN mbox.employees e ON (e.tenant_id,e.store_id,e.id)=(l.tenant_id,l.store_id,l.created_by_employee_id)
    WHERE $4 AND c.tenant_id=$1 AND c.store_id=$2 AND c.operation='request'
      AND l.entry_type='adjust' AND l.source_type='manual'
      AND ((c.result->>'status'='gifted' AND l.points_delta>0)
        OR (c.result->>'status'='deducted' AND l.points_delta<0))
    ) history ORDER BY (status='requested') DESC,"createdAt" DESC,id LIMIT 51 OFFSET $3`,[...scope(tx),page*50,staff.permissions.includes('loyalty.adjust.manual')])
   return {ownerGiftEnabled:directEnabled,ownerDeductionEnabled:directEnabled,scopeKey:scope(tx).join(':'),employeeId:ctx.employeeId,items:result.rows.slice(0,50).map(r=>({...r,recentDirectPoints:r.recentDirectPoints==null?null:Number(r.recentDirectPoints),availableDelta:r.availableDelta===null?null:Number(r.availableDelta)})),page,hasMore:result.rows.length>50}
  },{readOnly:true})
 }
 gift(ctx:StaffCustomerExperienceContext,input:ManualPointsRequest,key:string,password:string){
  return this.ownerAdjustment(ctx,'gift',input,key,password)
 }
 deduct(ctx:StaffCustomerExperienceContext,input:ManualPointsRequest,key:string,password:string){
  return this.ownerAdjustment(ctx,'deduct',input,key,password)
 }
 private async ownerAdjustment(ctx:StaffCustomerExperienceContext,action:OwnerPointsAction,input:ManualPointsRequest,key:string,password:string){
  // Verify before every attempt, including replay. No cleartext in the stored
  // intent, fingerprint, receipt or audit. Recheck the role inside the write.
  await this.transactions.run(ctx.scope,tx=>this.permission(tx,ctx.employeeId,action),{readOnly:true})
  const auth=this.ownerGiftAuth
  const isGift=action==='gift'
  const label=isGift?'直接赠分':'直接扣分'
  if(!auth?.hash)fail('GIFT_DISABLED',`门店尚未配置积分操作密码，暂不能${label}`)
  // Keep the existing principal so both actions share the same attempt budget.
  const attempt:StaffLoginRateLimitAttempt={
   kind:'employee_pin',scope:ctx.scope,principalKey:'owner-gift:'+ctx.employeeId,
   deviceKeyHash:createHash('sha256').update('owner-gift:'+ctx.employeeId).digest('hex'),
  }
  await auth.limiter.consume(attempt)
  const verified=typeof password==='string'&&/^[0-9]{7}$/.test(password)&&
   await new ScryptCredentialHasher().verify(password,auth.hash)
  await auth.limiter.recordResult?.(attempt,verified)
  if(!verified)fail('GIFT_PASSWORD',isGift?'赠分密码错误，请重新输入':'积分操作密码错误，请重新输入')
  const adjustment={memberNo:input.memberNo,pointsDelta:input.pointsDelta,reason:input.reason}
  return this.execute(ctx,action,adjustment,key,async tx=>{
   const {memberNo,pointsDelta,reason}=adjustment
   if(!validOwnerPoints(action,pointsDelta))fail('INVALID',`${label}须为 1 至 ${ownerDirectPointsLimit} 的整数`)
   const resolved=await this.resolveMember(tx,memberNo)
   const member=await this.member(tx,resolved.member_no)
   const policy=await this.policy(tx)
   const sourceId=randomUUID()
   const applied=await new LoyaltyAccrualRepository(tx).adjustPoints({
    customerId:member.customer_id,pointsDelta,sourceType:'manual',sourceId,
    reason:reason.trim(),employeeId:ctx.employeeId,idempotencyKey:`owner-${action}:${sourceId}`,
    occurredAt:new Date().toISOString(),includeTableTicket:true,
   })
   if(applied.membershipId!==member.id)fail('MEMBER_CHANGED','会员归属已变化，请核对会员号')
   const evidence=await tx.query(`SELECT 1 FROM mbox.loyalty_point_ledger
    WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND policy_version_id=$4 AND points_delta=$5
      AND ((points_delta>0 AND expires_at IS NOT NULL) OR (points_delta<0 AND expires_at IS NULL))`,
    [...scope(tx),applied.ledgerEntryId,policy,pointsDelta])
   if(!evidence.rowCount)fail('POLICY_CHANGED','积分规则已变化，请重新核对')
   return {requestId:applied.ledgerEntryId,status:isGift?'gifted':'deducted',pointsDelta,
    availableDelta:applied.delta,balance:applied.balance,pendingRecoveryPoints:applied.pendingRecoveryPoints}
  })
 }
 request(ctx:StaffCustomerExperienceContext,input:ManualPointsRequest,key:string){return this.execute(ctx,'request',input,key,async (tx,staff)=>{
  if(!Number.isSafeInteger(input.pointsDelta)||input.pointsDelta===0||Math.abs(input.pointsDelta)>1000000)fail('INVALID','积分必须为非零整数，绝对值不超过100万')
  const resolved=await this.resolveMember(tx,input.memberNo)
  const member=await this.member(tx,resolved.member_no)
  const policy=await this.policy(tx)
  if(input.pointsDelta>0)await new LoyaltyOperationalControlRepository(tx).assertPositiveAccrualActive()
  if(input.pointsDelta<0){
   const requested=Math.abs(input.pointsDelta)
   if(member.available_points<requested)fail('BALANCE','当前会员账户可用积分不足，未提交扣减申请')
   const eligible=await new LoyaltyAccrualRepository(tx).getDeductiblePoints(member.id,{includeTableTicket:true})
   if(eligible<requested)fail('BALANCE','当前会员可扣减的有效积分批次不足（可能已过期或处于退票冻结中），未提交扣减申请')
  }
  const id=randomUUID()
  const ownerReview=staff.roleCodes.includes('OWNER')&&Math.abs(input.pointsDelta)>ownerDirectPointsLimit
  if(ownerReview){
   if(process.env.MBOX_OWNER_CASHIER_REVIEW!=='1')fail('REVIEW_DISABLED','老板大额调分暂未开放，不能转普通审批')
   const configured=await tx.query(`SELECT 1 FROM mbox.staff_permission_definitions p
     JOIN mbox.role_permission_assignments a ON (a.tenant_id,a.store_id,a.permission_id)=(p.tenant_id,p.store_id,p.id)
     JOIN mbox.roles r ON (r.tenant_id,r.store_id,r.id)=(a.tenant_id,a.store_id,a.role_id)
     WHERE p.tenant_id=$1 AND p.store_id=$2 AND p.code='loyalty.owner.review' AND p.status='active'
       AND r.code='CASHIER' AND r.status='active'`,scope(tx))
   if(!configured.rowCount)fail('REVIEW_CONFIGURATION','缺少收银专项复核权限配置，请联系管理员')
  }
  await tx.query(`INSERT INTO mbox.loyalty_manual_requests(id,tenant_id,store_id,membership_id,customer_id,policy_version_id,points_delta,requested_by_employee_id,reason,owner_cashier_review) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[id,...scope(tx),member.id,member.customer_id,policy,input.pointsDelta,ctx.employeeId,input.reason.trim(),ownerReview])
  return {requestId:id,status:'requested',pointsDelta:input.pointsDelta,availableDelta:0,balance:member.available_points,pendingRecoveryPoints:member.pending_recovery_points}
 })}
 decide(ctx:StaffCustomerExperienceContext,input:ManualPointsDecision,key:string){return this.execute(ctx,'decision',input,key,async (tx,staff)=>{
  if(!['approve','reject'].includes(input.decision))fail('INVALID','请核对审核决定')
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`manual-points-request:${scope(tx).join(':')}:${input.requestId}`])
  const r=(await tx.query<{id:string;membership_id:string;customer_id:string;member_no:string;policy_version_id:string;points_delta:number;requested_by_employee_id:string;owner_cashier_review:boolean}>(`SELECT r.*,m.member_no FROM mbox.loyalty_manual_requests r JOIN mbox.customer_memberships m ON (m.tenant_id,m.store_id,m.id)=(r.tenant_id,r.store_id,r.membership_id) WHERE r.tenant_id=$1 AND r.store_id=$2 AND r.id=$3`,[...scope(tx),input.requestId])).rows[0]
  if(!r)fail('NOT_FOUND','申请不存在或不属于当前门店')
  if(r.requested_by_employee_id===ctx.employeeId)fail('SELF_APPROVAL','申请人不能复核自己的积分调整')
  if(r.owner_cashier_review){
   if(!cashierReview(staff)||Math.abs(r.points_delta)<=ownerDirectPointsLimit||Math.abs(r.points_delta)>1000000)
    throw new StaffAccessDeniedError('老板超过 500 分的申请须由另一名收银复核')
  }else if(!staff.permissions.includes('loyalty.adjust.manual')||!staff.permissions.includes('loyalty.accrual.approve')){
   throw new StaffAccessDeniedError('该申请不属于老板大额积分复核')
  }
  if((await tx.query('SELECT 1 FROM mbox.loyalty_manual_decisions WHERE tenant_id=$1 AND store_id=$2 AND request_id=$3',[...scope(tx),r.id])).rowCount)fail('DECIDED','该申请已处理，请核对原结果')
  let ledger:string|null=null,result:ManualPointsResult={requestId:r.id,status:'rejected',pointsDelta:r.points_delta,availableDelta:0,balance:null,pendingRecoveryPoints:null}
  if(input.decision==='approve'){
   const member=await this.member(tx,r.member_no)
   if(member.id!==r.membership_id||member.customer_id!==r.customer_id)fail('MEMBER_CHANGED','会员归属已变化，请驳回后重新核对')
   if(await this.policy(tx)!==r.policy_version_id)fail('POLICY_CHANGED','积分规则已变化，请驳回后重新申请')
   if(!r.owner_cashier_review){
    const authority=await new StaffAccessRepository(tx).resolveApprovalAuthority(ctx.employeeId,'loyalty.adjust.manual')
    if(!authority||authority.calculationMode!=='amount_limit'||authority.currency!=='CNY'||authority.amountMinor===null||authority.amountMinor<Math.abs(r.points_delta)*100)fail('LIMIT','未配置足额人工积分审批额度，请由有额度的其他员工处理')
   }
   const applied=await new LoyaltyAccrualRepository(tx).adjustPoints({customerId:r.customer_id,pointsDelta:r.points_delta,sourceType:'manual',sourceId:r.id,reason:input.reason.trim(),employeeId:ctx.employeeId,idempotencyKey:`manual-reviewed:${r.id}`,occurredAt:new Date().toISOString(),includeTableTicket:true})
   ledger=applied.ledgerEntryId
   result={requestId:r.id,status:'approved',pointsDelta:r.points_delta,availableDelta:applied.delta,balance:applied.balance,pendingRecoveryPoints:applied.pendingRecoveryPoints}
  }
  await tx.query(`INSERT INTO mbox.loyalty_manual_decisions(tenant_id,store_id,request_id,decision,decided_by_employee_id,reason,ledger_entry_id) VALUES($1,$2,$3,$4,$5,$6,$7)`,[...scope(tx),r.id,result.status,ctx.employeeId,input.reason.trim(),ledger])
  return result
 })}
 private async permission(tx:ScopedTransaction,employeeId:string,op:'view'|'lookup'|'request'|'decision'|OwnerPointsAction){
  const access=new StaffAccessRepository(tx)
  const staff=await access.resolve(employeeId)
  if((op==='view'||op==='decision')&&cashierReview(staff))return staff
  if(!staff.permissions.includes('loyalty.adjust.manual'))throw new StaffAccessDeniedError('无人工积分操作权限')
  if((op==='gift'||op==='deduct')&&!staff.roleCodes.includes('OWNER'))throw new StaffAccessDeniedError('仅老板账号可直接调整积分')
  if(op==='decision')await access.assertPermission(employeeId,'loyalty.accrual.approve')
  return staff
 }
 private async resolveMember(tx:ScopedTransaction,identifier:string){
  try{
   return await pointsMember(tx,identifier,this.activityContactProtection)
  }catch(cause){
   if(cause instanceof CheckoutCartPricingError)fail('MEMBER',cause.message)
   throw cause
  }
 }
 private async member(tx:ScopedTransaction,memberNo:string){
  const m=(await tx.query<Member>(`SELECT m.id,m.customer_id,a.available_points,a.pending_recovery_points FROM mbox.customer_memberships m JOIN mbox.loyalty_accounts a ON (a.tenant_id,a.store_id,a.membership_id)=(m.tenant_id,m.store_id,m.id) JOIN mbox.customers c ON (c.tenant_id,c.store_id,c.id)=(m.tenant_id,m.store_id,m.customer_id) WHERE m.tenant_id=$1 AND m.store_id=$2 AND m.member_no=$3 AND m.status='active' AND c.status='active' AND c.merged_into_customer_id IS NULL FOR UPDATE OF c,m,a`,[...scope(tx),memberNo])).rows[0]
  if(!m)fail('MEMBER','请核对当前有效会员号，合并或停用会员不能调整')
  return m
 }
 private async policy(tx:ScopedTransaction){
  const row=(await tx.query<{id:string}>(`SELECT id FROM mbox.loyalty_policy_versions WHERE tenant_id=$1 AND store_id=$2 AND policy_code='BASE' AND status='published' AND effective_from<=clock_timestamp() AND (effective_until IS NULL OR effective_until>clock_timestamp()) ORDER BY version DESC LIMIT 1 FOR SHARE`,scope(tx))).rows[0]
  if(!row)fail('POLICY','请先发布有效的积分规则，不能使用默认有效期发放')
  return row.id
 }
 private execute(ctx:StaffCustomerExperienceContext,op:'request'|'decision'|OwnerPointsAction,input:ManualPointsRequest|ManualPointsDecision,key:string,work:(tx:ScopedTransaction,staff:Awaited<ReturnType<StaffAccessRepository["resolve"]>>)=>Promise<ManualPointsResult>){
  if(!/^[A-Za-z0-9_.:-]{8,128}$/.test(key))fail('INVALID','请求编号无效')
  // Direct entries share the request key space, never an approval. Preserve
  // the original gift fingerprint for retries across a version change.
  const direct=op==='gift'||op==='deduct'
  const operation=direct?'request':op
  const fingerprint=createHash('sha256').update(JSON.stringify({employeeId:ctx.employeeId,...input,...(direct?{action:`owner-${op}`}:{})})).digest('hex')
  return this.transactions.run(ctx.scope,async tx=>{
   await lockStaffAccessConfiguration(tx)
   const staff=await this.permission(tx,ctx.employeeId,op)
   await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`manual-points:${scope(tx).join(':')}:${operation}:${key}`])
   const prior=(await tx.query<{fingerprint:string;result:ManualPointsResult}>('SELECT fingerprint,result FROM mbox.loyalty_manual_receipts WHERE tenant_id=$1 AND store_id=$2 AND operation=$3 AND idempotency_key=$4',[...scope(tx),operation,key])).rows[0]
   if(prior){
    if(prior.fingerprint!==fingerprint)throw new IdempotencyConflictError('loyalty.manual',key)
    if(op==='decision'){
      const source=(await tx.query<{owner_cashier_review:boolean}>('SELECT owner_cashier_review FROM mbox.loyalty_manual_requests WHERE tenant_id=$1 AND store_id=$2 AND id=$3',[...scope(tx),prior.result.requestId])).rows[0]
      if(!source||!(source.owner_cashier_review?cashierReview(staff):staff.permissions.includes('loyalty.adjust.manual')&&staff.permissions.includes('loyalty.accrual.approve')))
        throw new StaffAccessDeniedError('当前身份不能读取该审批回执')
    }
    return {value:prior.result,replayed:true}
   }
   let value:ManualPointsResult
   try{
    if(typeof input.reason!=='string'||input.reason.trim().length<3||input.reason.trim().length>240)fail('INVALID','请填写3至240字的实际依据')
    value=await work(tx,staff)
   }catch(cause){
    const error=cause instanceof LoyaltyPositiveAccrualPausedError?new ManualPointsError('MANUAL_POINTS_PAUSED','新增积分已暂停，未执行正向调整')
     :cause instanceof LoyaltyInsufficientBalanceError?new ManualPointsError('MANUAL_POINTS_BALANCE','当前会员账户可用积分不足，未执行扣减')
     :cause instanceof LoyaltyInsufficientEligibleLotsError?new ManualPointsError('MANUAL_POINTS_BALANCE','当前会员可扣减的有效积分批次不足（可能已过期或处于退票冻结中），未执行扣减')
     :cause
    if(error instanceof ManualPointsError)error.commitDisposition='not_committed'
    throw error
   }
   await appendAuditEvent(tx,{actor:{type:'employee',employeeId:ctx.employeeId},action:`loyalty.manual.${value.status}`,objectType:direct?'loyalty_point_ledger':'loyalty_manual_request',objectId:value.requestId,businessDate:ctx.businessDate,reason:input.reason.trim(),afterData:{...value}})
   await tx.query('INSERT INTO mbox.loyalty_manual_receipts(tenant_id,store_id,operation,idempotency_key,fingerprint,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[...scope(tx),operation,key,fingerprint,JSON.stringify(value)])
   return {value,replayed:false}
  })
 }
}
