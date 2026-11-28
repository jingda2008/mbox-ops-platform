import {failedActivityRefundReservesSql} from './refund-attempt-sql.js'

export const activityRefundHoldPredicate = `(refund.status IN ('requested','approved','processing') OR ${failedActivityRefundReservesSql('refund')})`

export const packageRefundHoldSql = `CASE WHEN registration.admission_ticket_no IS NOT NULL THEN (
  SELECT jsonb_build_object(
    'pendingMinor', coalesce(sum(refund.amount_minor) FILTER (WHERE refund.status <> 'failed'),0),
    'failedMinor', coalesce(sum(refund.amount_minor) FILTER (WHERE refund.status = 'failed'),0))
  FROM mbox.payments payment
  JOIN mbox.refunds refund ON (refund.tenant_id,refund.store_id,refund.payment_id)=(payment.tenant_id,payment.store_id,payment.id)
  WHERE (payment.tenant_id,payment.store_id,payment.activity_registration_id)=(registration.tenant_id,registration.store_id,registration.id)
    AND ${activityRefundHoldPredicate}
  HAVING count(*) > 0
) END`

/** Both owner and cashier lookups use the original package payment. Pending requests reserve funds separately. */
export const settledPackageCompensationSql = `CASE WHEN registration.admission_ticket_no IS NOT NULL
  AND registration.service_refund_disposition IS NOT NULL THEN (
    SELECT sum(receipt.amount_minor) FROM mbox.refunds receipt
    WHERE (receipt.tenant_id,receipt.store_id,receipt.payment_id)=(registration.tenant_id,registration.store_id,registration.payment_id)
      AND receipt.status='succeeded' AND receipt.activity_disposition IS NOT NULL
  ) END`

export const packageAdmittedCountSql = `CASE WHEN registration.admission_ticket_no IS NOT NULL THEN (
  SELECT coalesce(sum(batch.quantity),0)::int FROM mbox.activity_admission_batches batch
  WHERE (batch.tenant_id,batch.store_id,batch.registration_id)=(registration.tenant_id,registration.store_id,registration.id)
) END`
