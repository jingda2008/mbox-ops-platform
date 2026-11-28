BEGIN;
SET LOCAL lock_timeout='3s';

-- A cashier's confirmation supplements the original channel or manual receipt.
-- Check every failed attempt in the chain, including later contradictory evidence.
CREATE FUNCTION mbox.package_refund_failure_verified(tenant uuid, store uuid, failed uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  WITH RECURSIVE chain AS (
    SELECT r.* FROM mbox.refunds r WHERE (r.tenant_id,r.store_id,r.id)=(tenant,store,failed)
    UNION ALL
    SELECT prior.* FROM chain child JOIN mbox.refunds prior
      ON (prior.tenant_id,prior.store_id,prior.id)=(child.tenant_id,child.store_id,child.ticket_retry_of)
  )
  SELECT coalesce(bool_and(
    r.status='failed' AND r.activity_disposition IS NOT NULL AND r.activity_customer_confirmed
    AND r.approved_by_employee_id IS NOT NULL AND r.completed_at IS NOT NULL
    AND nullif(btrim(r.provider_refund_id),'') IS NOT NULL AND r.provider_submission_state<>'manual_review'
    AND NOT EXISTS(SELECT 1 FROM mbox.reconciliation_entries e
      WHERE (e.tenant_id,e.store_id,e.refund_id)=(tenant,store,r.id) AND e.entry_type='refund')
    AND NOT EXISTS(SELECT 1 FROM mbox.verified_provider_observations v
      WHERE (v.tenant_id,v.store_id,v.refund_id)=(tenant,store,r.id) AND v.observed_status='refund_succeeded')
    AND CASE WHEN p.provider IN ('postar','wechat') THEN EXISTS(
      SELECT 1 FROM mbox.verified_provider_observations v
      WHERE (v.tenant_id,v.store_id,v.refund_id)=(tenant,store,r.id) AND v.observed_status='refund_failed'
        AND v.provider=p.provider AND v.consumed_at IS NOT NULL AND v.consumed_operation='refund.result'
        AND (v.reported_amount_minor,v.reported_currency,v.provider_transaction_id,v.original_provider_transaction_id)
          =(r.amount_minor,r.currency,r.provider_refund_id,p.provider_transaction_id))
    ELSE p.provider IN ('cash','physical_pos','external_manual') AND EXISTS(
      SELECT 1 FROM mbox.audit_events e WHERE (e.tenant_id,e.store_id,e.object_id)=(tenant,store,r.id::text)
        AND e.object_type='refund' AND e.actor_type='employee' AND e.action='refund.manual_failed') END
  ),false) FROM chain r JOIN mbox.payments p ON (p.tenant_id,p.store_id,p.id)=(tenant,store,r.payment_id)
$$;
REVOKE ALL ON FUNCTION mbox.package_refund_failure_verified(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mbox.package_refund_failure_verified(uuid,uuid,uuid) TO mbox_runtime;

-- Ordinary package compensation has no table-ticket after-sales case. Both
-- products use the same immutable evidence columns and one-successor index.
DROP TRIGGER guard_table_ticket_refund ON mbox.refunds;
CREATE TRIGGER guard_table_ticket_refund BEFORE INSERT ON mbox.refunds FOR EACH ROW
  WHEN (NEW.ticket_retry_of IS NULL OR NEW.activity_disposition IS NULL)
  EXECUTE FUNCTION mbox.guard_table_ticket_refund();

CREATE FUNCTION mbox.guard_package_refund_retry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT mbox.package_refund_failure_verified(NEW.tenant_id,NEW.store_id,NEW.ticket_retry_of) THEN
    RAISE EXCEPTION 'Package refund has no conclusive failure receipt' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' AND (NEW.status<>'requested' OR NOT EXISTS(
    SELECT 1 FROM mbox.refunds prior
    JOIN mbox.payments p ON (p.tenant_id,p.store_id,p.id)=(prior.tenant_id,prior.store_id,prior.payment_id)
    JOIN mbox.community_activity_registrations reg ON (reg.tenant_id,reg.store_id,reg.id,reg.payment_id)
      =(p.tenant_id,p.store_id,p.activity_registration_id,p.id)
    WHERE (prior.tenant_id,prior.store_id,prior.id)=(NEW.tenant_id,NEW.store_id,NEW.ticket_retry_of)
      AND reg.admission_ticket_no IS NOT NULL AND reg.service_version=3 AND reg.purchase_kind='admission_package'
      AND reg.status IN ('confirmed','checked_in') AND p.status IN ('succeeded','partially_refunded')
      AND (prior.payment_id,prior.amount_minor,prior.currency,prior.reason,prior.activity_disposition)
        =(NEW.payment_id,NEW.amount_minor,NEW.currency,NEW.reason,NEW.activity_disposition)
  )) THEN RAISE EXCEPTION 'Original package compensation must match' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_package_refund_retry BEFORE INSERT ON mbox.refunds FOR EACH ROW
  WHEN (NEW.ticket_retry_of IS NOT NULL AND NEW.activity_disposition IS NOT NULL)
  EXECUTE FUNCTION mbox.guard_package_refund_retry();
CREATE TRIGGER recheck_package_refund_retry BEFORE UPDATE ON mbox.refunds FOR EACH ROW
  WHEN (NEW.ticket_retry_of IS NOT NULL AND NEW.activity_disposition IS NOT NULL AND
    ((NEW.status IN ('approved','processing') AND OLD.status<>NEW.status)
      OR (NEW.provider_submission_state='submitting' AND OLD.provider_submission_state<>NEW.provider_submission_state)))
  EXECUTE FUNCTION mbox.guard_package_refund_retry();

UPDATE mbox.normalized_schema_metadata SET schema_version='384',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
