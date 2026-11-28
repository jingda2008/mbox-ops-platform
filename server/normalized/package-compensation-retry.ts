import type {ScopedTransaction} from './transaction-runner.js'
import {ActivityServiceError} from './activity-service-repository.js'

export async function retryPackageCompensation(tx:ScopedTransaction,registrationPublicId:string,failedId:string,employee:string,evidence:string){
  const scope=[tx.scope.tenantId,tx.scope.storeId]
  const original=(await tx.query<{payment_id:string}>(`
    SELECT reg.payment_id FROM mbox.community_activity_registrations reg
    WHERE reg.tenant_id=$1 AND reg.store_id=$2 AND reg.public_id=$3
      AND reg.admission_ticket_no IS NOT NULL AND reg.status IN ('confirmed','checked_in')
    FOR UPDATE`,[...scope,registrationPublicId])).rows[0]
  if(!original)throw new ActivityServiceError('请核对原套餐及当前履约状态','PACKAGE_RETRY_STATE')
  const replacement=(await tx.query<{id:string}>(`
    INSERT INTO mbox.refunds (tenant_id,store_id,payment_id,public_id,amount_minor,currency,status,reason,
      requested_by_employee_id,activity_disposition,activity_customer_confirmed,ticket_retry_of,ticket_retry_evidence,provider_snapshot)
    SELECT r.tenant_id,r.store_id,r.payment_id,'APR'||replace(gen_random_uuid()::text,'-',''),r.amount_minor,r.currency,
      'requested',r.reason,$5,r.activity_disposition,r.activity_customer_confirmed,r.id,$6,
      jsonb_build_object('targetKind','activity_registration','requestEvidence',jsonb_build_object('registrationPublicId',$7::text))
    FROM mbox.refunds r JOIN mbox.payments p ON (p.tenant_id,p.store_id,p.id)=(r.tenant_id,r.store_id,r.payment_id)
    WHERE (r.tenant_id,r.store_id,r.payment_id,r.id)=($1,$2,$3,$4)
      AND p.status IN ('succeeded','partially_refunded') AND r.activity_disposition IS NOT NULL
      AND mbox.package_refund_failure_verified($1,$2,r.id)
      AND NOT EXISTS (SELECT 1 FROM mbox.refunds next WHERE next.ticket_retry_of=r.id)
    ON CONFLICT (ticket_retry_of) WHERE ticket_retry_of IS NOT NULL DO NOTHING RETURNING id`,
    [...scope,original.payment_id,failedId,employee,evidence,registrationPublicId])).rows[0]
  if(!replacement)throw new ActivityServiceError('原回执待核对或已提交重试，请刷新原单查看。','PACKAGE_RETRY_STATE')
  return {refundId:replacement.id,failedRefundId:failedId}
}
