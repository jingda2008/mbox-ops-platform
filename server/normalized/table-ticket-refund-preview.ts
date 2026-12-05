import {failedActivityRefundReservesSql} from './refund-attempt-sql.js'
import {personalRefundClosedSql} from './table-ticket-admission-policy.js'
import {refundApprovalLimitsSql} from './refund-approval-limits.js'
import {createHash} from 'node:crypto'
import type {ScopedTransaction} from './transaction-runner.js'

const closedTicketSql = "(k.refunded_at IS NOT NULL OR coalesce(f.status='refunded',false) OR coalesce(cash.status='succeeded',false))"

// Resolve an exact original receipt, ticket identifier or admission code. Reading it never admits a guest.
export async function ticketRefundPreview(tx:ScopedTransaction,reference:string) {
  reference=reference.trim()
  const matchTicket=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(reference)
  const lookup=/^[a-z][0-9]{6}$/i.test(reference)?'k.ticket_no=upper($3)':matchTicket?`(k.id=$3::uuid OR
    (r.public_id=$3::text AND NOT EXISTS(SELECT 1 FROM mbox.table_tickets exact WHERE (exact.tenant_id,exact.store_id,exact.id)=($1,$2,$3::uuid))))`:/^AP[a-f0-9]{32}$/i.test(reference)?'pay.public_id=$3':
    /^[A-F0-9]{12}$/.test(reference)?'k.door_code=$3':'r.public_id=$3'
  const result=await tx.query(`SELECT r.public_id AS "orderNo",k.id,k.ticket_no AS "ticketNo",k.ordinal,p.quantity,o.name,m.member_no AS "memberNo",
    c.masked_value AS "maskedPhone",tab.display_name AS "tableName",o.price_minor AS "priceMinor",o.gift_points AS "giftPoints",
    r.refund_policy_snapshot->>'schedule' AS "refundSchedule",${personalRefundClosedSql} AS "personalRefundClosed",pay.public_id AS receipt,
    ${closedTicketSql} AS "ticketClosed",
    cash.public_id AS "refundPublicId",cash.provider_refund_id AS "channelReference",pay.public_id AS "paymentReference",
    pay.provider AS "paymentProvider",pay.provider_transaction_id AS "paymentTransaction",
    prior.provider_refund_id AS "previousFailedReference",
    cash.ticket_retry_evidence AS "retryEvidence",cash.amount_minor::int AS "refundReceiptMinor",
    CASE WHEN cash.status='succeeded' THEN cash.amount_minor::int END AS "refundedMinor",
    CASE WHEN ${closedTicketSql} AND p.quantity>1 THEN (
      SELECT jsonb_agg(jsonb_build_object('ticketNo',other.ticket_no,'ordinal',other.ordinal,
        'returned',other.refunded_at IS NOT NULL OR coalesce(other_case.status='refunded',false),
        'underReview',other_case.id IS NOT NULL,
        'admitted',(SELECT coalesce(sum(batch.quantity),0) FROM mbox.ticket_admission_batches batch
          WHERE (batch.tenant_id,batch.store_id,batch.ticket_id)=(other.tenant_id,other.store_id,other.id))) ORDER BY other.ordinal)
      FROM mbox.table_tickets other
      LEFT JOIN mbox.table_ticket_refund_requests other_case
        ON (other_case.tenant_id,other_case.store_id,other_case.ticket_id)=(other.tenant_id,other.store_id,other.id)
        AND other_case.status NOT IN ('cancelled','rejected')
      WHERE (other.tenant_id,other.store_id,other.registration_id)=(k.tenant_id,k.store_id,k.registration_id) AND other.id<>k.id
    ) END AS "otherTickets",
    CASE WHEN f.refund_id IS NULL AND NOT ${closedTicketSql} AND pay.status IN('succeeded','partially_refunded') THEN greatest(0,least(o.price_minor,pay.amount_minor-reserved.amount)) ELSE 0 END::int AS "refundLimit",
    CASE WHEN lot.membership_id=p.membership_id AND lot.status IN('available','ticket_hold') AND lot.expires_at>statement_timestamp()
      THEN lot.remaining_points ELSE 0 END AS recoverable,
    basis.consumed_minor::text AS "consumedMinor",basis.unresolved,
    EXISTS(SELECT 1 FROM mbox.ticket_dining_missing_orders(k.tenant_id,k.store_id,k.id)) AS "detailsMissing",
    EXISTS(SELECT 1 FROM mbox.ticket_dining_attention(k.tenant_id,k.store_id,NULL) issue WHERE issue.case_id=f.id AND step='amount_changed') AS "diningChanged",
    EXISTS(SELECT 1 FROM mbox.ticket_dining_collections bill WHERE (bill.tenant_id,bill.store_id,bill.case_id)=(k.tenant_id,k.store_id,f.id)
      AND bill.replaces_id IS NOT NULL AND bill.amount_minor=0 AND bill.superseded_at IS NULL AND bill.consented_at IS NULL) AS "awaitingZeroConsent",
    f.planned_refund_minor AS "plannedRefundMinor",f.auto_review_error AS "autoReviewError",f.id AS "caseId",f.status AS "caseStatus",f.refund_id AS "refundId",cash.status AS "cashStatus"
    FROM mbox.table_ticket_purchases p JOIN mbox.community_activity_registrations r ON(r.tenant_id,r.store_id,r.id)=(p.tenant_id,p.store_id,p.registration_id)
    JOIN mbox.table_ticket_offers o ON(o.tenant_id,o.store_id,o.id)=(p.tenant_id,p.store_id,p.offer_id)
    JOIN mbox.table_tickets k ON(k.tenant_id,k.store_id,k.registration_id)=(p.tenant_id,p.store_id,p.registration_id)
    JOIN mbox.customer_memberships m ON(m.tenant_id,m.store_id,m.id)=(p.tenant_id,p.store_id,p.membership_id)
    JOIN mbox.customer_verified_contacts c ON(c.tenant_id,c.store_id,c.id)=(p.tenant_id,p.store_id,p.contact_id)
    JOIN mbox.payments pay ON(pay.tenant_id,pay.store_id,pay.id)=(k.tenant_id,k.store_id,k.payment_id)
    LEFT JOIN mbox.loyalty_point_lots lot ON(lot.tenant_id,lot.store_id,lot.id)=(k.tenant_id,k.store_id,k.point_lot_id)
    LEFT JOIN mbox.reservation_table_locks l ON(l.tenant_id,l.store_id,l.id)=(k.tenant_id,k.store_id,k.reservation_lock_id)
    LEFT JOIN mbox.tables tab ON(tab.tenant_id,tab.store_id,tab.id)=(l.tenant_id,l.store_id,mbox.ticket_current_table(l.tenant_id,l.store_id,l.id))
    LEFT JOIN mbox.table_ticket_refund_requests f ON(f.tenant_id,f.store_id,f.ticket_id)=(k.tenant_id,k.store_id,k.id) AND f.status NOT IN('cancelled','rejected')
    LEFT JOIN mbox.refunds cash ON(cash.tenant_id,cash.store_id,cash.id)=(f.tenant_id,f.store_id,f.refund_id)
    LEFT JOIN mbox.refunds prior ON(prior.tenant_id,prior.store_id,prior.id)=(cash.tenant_id,cash.store_id,cash.ticket_retry_of)
    CROSS JOIN LATERAL mbox.ticket_refund_basis(k.tenant_id,k.store_id,k.id) basis
    CROSS JOIN LATERAL (SELECT coalesce(sum(rb.amount_minor),0) amount FROM mbox.refunds rb
      WHERE(rb.tenant_id,rb.store_id,rb.payment_id)=(pay.tenant_id,pay.store_id,pay.id)
      AND (rb.status IN('requested','approved','processing','succeeded') OR ${failedActivityRefundReservesSql('rb')})) reserved
    WHERE p.tenant_id=$1 AND p.store_id=$2 AND ${lookup}
    ORDER BY k.ordinal`,[tx.scope.tenantId,tx.scope.storeId,reference])
  return result.rows.map(row=>({...row,previewVersion:createHash('sha256').update(JSON.stringify([
    row.id,row.memberNo,row.priceMinor,row.giftPoints,row.recoverable,row.consumedMinor,row.unresolved,row.detailsMissing,row.diningChanged,row.awaitingZeroConsent,row.personalRefundClosed,row.refundLimit,row.caseId,row.caseStatus,row.cashStatus,
  ])).digest('hex')}))
}

export async function ticketDiningHandoffs(tx:ScopedTransaction){
  return (await tx.query(`WITH attention AS MATERIALIZED (SELECT * FROM mbox.ticket_dining_attention($1,$2,NULL)), pending AS (
    SELECT f.id AS case_id,c.order_id,o.public_id AS order_no,k.id AS ticket,c.amount_minor AS due,c.merchant_minor,f.planned_refund_minor,f.auto_review_error,
      c.consented_at IS NOT NULL AS confirmed,
      pay.id IS NULL OR pay.status IN('failed','closed') AS collectable,
      c.amount_minor=0 OR (coalesce(pay.status='succeeded' AND pay.order_id=c.order_id AND pay.amount_minor=c.amount_minor,false)
        AND NOT EXISTS(SELECT 1 FROM mbox.refunds rb WHERE (rb.tenant_id,rb.store_id,rb.payment_id)=(c.tenant_id,c.store_id,pay.id)
        AND rb.status NOT IN('cancelled','rejected'))) AS paid
    FROM mbox.table_ticket_refund_requests f JOIN mbox.table_tickets k ON(k.tenant_id,k.store_id,k.id)=(f.tenant_id,f.store_id,f.ticket_id)
    JOIN mbox.ticket_dining_collections c ON(c.tenant_id,c.store_id,c.case_id)=(f.tenant_id,f.store_id,f.id)
    JOIN mbox.orders o ON(o.tenant_id,o.store_id,o.id)=(c.tenant_id,c.store_id,c.order_id)
    LEFT JOIN mbox.payments pay ON(pay.tenant_id,pay.store_id,pay.id)=(c.tenant_id,c.store_id,c.payment_id)
    WHERE f.tenant_id=$1 AND f.store_id=$2 AND f.status='review' AND f.close_intent IS NULL AND c.superseded_at IS NULL
  ), per_case AS (
    SELECT case_id,ticket,bool_and(confirmed AND paid) AS ready,bool_or(planned_refund_minor IS NULL) AS manual,bool_or(auto_review_error IS NOT NULL) AS issue,sum(due+coalesce(merchant_minor,0)) AS compared
    FROM pending GROUP BY case_id,ticket
  )
  SELECT handoff.*,k.ticket_no AS "ticketNo" FROM (SELECT p.ticket,p.case_id AS "caseId",CASE WHEN p.collectable THEN 'collect' ELSE 'check_receipt' END AS step,
    p.order_no AS "orderNo",p.due::text AS amount
  FROM pending p WHERE p.confirmed AND p.due>0 AND NOT p.paid AND NOT EXISTS(
    SELECT 1 FROM attention a WHERE a.case_id=p.case_id AND (a.order_id=p.order_id OR a.order_id IS NULL))
  UNION ALL
  SELECT a.ticket,a.case_id,a.step,o.public_id,NULL FROM attention a
  LEFT JOIN mbox.orders o ON (o.tenant_id,o.store_id,o.id)=($1,$2,a.order_id)
  UNION ALL
  SELECT c.ticket,c.case_id,CASE WHEN c.issue THEN 'issue' ELSE 'review' END,NULL,NULL FROM per_case c
  CROSS JOIN LATERAL mbox.ticket_refund_basis($1,$2,c.ticket) b
  WHERE c.issue OR (c.ready AND c.manual AND NOT b.unresolved AND b.consumed_minor=c.compared)
  ) handoff JOIN mbox.table_tickets k ON (k.tenant_id,k.store_id,k.id)=($1,$2,handoff.ticket)
  ORDER BY "caseId","orderNo"`,[tx.scope.tenantId,tx.scope.storeId])).rows
}

// One row per original ticket. Multiple tickets can share a payment.
export async function ticketRefundReviewQueue(tx:ScopedTransaction,employeeId:string,options:{page?:number;search?:string;lookahead?:boolean}={}){
  return (await tx.query(`SELECT f.ticket_id AS "ticketId",k.ticket_no AS "ticketNo",r.id AS "refundId",r.amount_minor::int AS "amountMinor",r.currency,
      r.requested_by_employee_id AS "requestedByEmployeeId",k.ordinal,p.quantity,o.name,r.reason,
      (r.provider_snapshot->>'submittedAfterDiningCollection')='true' AS automatic
    FROM mbox.table_ticket_refund_requests f
    JOIN mbox.refunds r ON (r.tenant_id,r.store_id,r.id)=(f.tenant_id,f.store_id,f.refund_id)
    JOIN mbox.table_tickets k ON (k.tenant_id,k.store_id,k.id)=(f.tenant_id,f.store_id,f.ticket_id)
    JOIN mbox.table_ticket_purchases p ON (p.tenant_id,p.store_id,p.registration_id)=(k.tenant_id,k.store_id,k.registration_id)
    JOIN mbox.table_ticket_offers o ON (o.tenant_id,o.store_id,o.id)=(p.tenant_id,p.store_id,p.offer_id)
    LEFT JOIN (${refundApprovalLimitsSql('$3::uuid')}) limit_by_currency ON limit_by_currency.currency=r.currency
    WHERE f.tenant_id=$1 AND f.store_id=$2 AND f.status='requested' AND f.refund_id IS NOT NULL AND r.status='requested'
      AND r.requested_by_employee_id IS DISTINCT FROM $3::uuid
      AND ($4='' OR lower(k.ticket_no)=lower($4) OR k.id::text=$4)
    ORDER BY (r.amount_minor<=coalesce(limit_by_currency.amount_minor::bigint,0)) DESC,f.created_at,f.id LIMIT $5 OFFSET $6`,
    [tx.scope.tenantId,tx.scope.storeId,employeeId,options.search ?? '',options.lookahead ? 51 : 50,(options.page ?? 0)*50])).rows
}
