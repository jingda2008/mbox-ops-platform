BEGIN;
SET LOCAL lock_timeout='3s';

ALTER TABLE mbox.refunds
  ADD COLUMN ticket_retry_of uuid REFERENCES mbox.refunds(id),
  ADD COLUMN ticket_retry_evidence text,
  ADD CONSTRAINT verified_ticket_retry CHECK (
    (ticket_retry_of IS NULL AND ticket_retry_evidence IS NULL) OR
    (ticket_retry_of IS NOT NULL AND ticket_retry_evidence IS NOT NULL AND length(trim(ticket_retry_evidence)) BETWEEN 4 AND 500)
  );
CREATE UNIQUE INDEX ticket_refund_one_successor ON mbox.refunds(ticket_retry_of) WHERE ticket_retry_of IS NOT NULL;
CREATE TRIGGER protect_ticket_retry BEFORE UPDATE OF ticket_retry_of,ticket_retry_evidence ON mbox.refunds
  FOR EACH ROW EXECUTE FUNCTION mbox.reject_row_change();
CREATE OR REPLACE FUNCTION mbox.guard_table_ticket_refund() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.ticket_retry_of IS NOT NULL THEN
    IF NEW.status <> 'requested' OR NEW.requested_by_employee_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM mbox.table_ticket_refund_requests f
      JOIN mbox.refunds prior ON (prior.tenant_id,prior.store_id,prior.id)=(f.tenant_id,f.store_id,f.refund_id)
      WHERE (f.tenant_id,f.store_id,f.refund_id)=(NEW.tenant_id,NEW.store_id,NEW.ticket_retry_of)
        AND f.status='requested' AND f.close_intent IS NULL AND f.id::text=NEW.provider_snapshot->>'tableTicketCaseId'
        AND prior.provider_snapshot->>'tableTicketCaseId'=f.id::text
        AND prior.status='failed' AND prior.completed_at IS NOT NULL AND nullif(prior.provider_refund_id,'') IS NOT NULL
        AND prior.approved_by_employee_id IS NOT NULL
        AND (prior.payment_id,prior.currency,prior.amount_minor)=(NEW.payment_id,NEW.currency,NEW.amount_minor)
    ) THEN RAISE EXCEPTION 'Verified failed receipt required for ticket refund retry' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF mbox.unissued_late_ticket_payment(NEW.tenant_id,NEW.store_id,NEW.payment_id)
     AND NEW.status='requested' AND NEW.activity_disposition IS NULL
     AND NEW.amount_minor=(SELECT amount_minor FROM mbox.payments WHERE tenant_id=NEW.tenant_id AND store_id=NEW.store_id AND id=NEW.payment_id)
     THEN RETURN NEW; END IF;
  IF EXISTS(SELECT 1 FROM mbox.table_ticket_purchases p JOIN mbox.community_activity_registrations r
     ON (r.tenant_id,r.store_id,r.id)=(p.tenant_id,p.store_id,p.registration_id)
     WHERE r.tenant_id=NEW.tenant_id AND r.store_id=NEW.store_id AND r.payment_id=NEW.payment_id)
  AND NOT EXISTS(SELECT 1 FROM mbox.table_ticket_refund_requests f JOIN mbox.table_tickets k
    ON (k.tenant_id,k.store_id,k.id)=(f.tenant_id,f.store_id,f.ticket_id)
    JOIN mbox.table_ticket_purchases p ON (p.tenant_id,p.store_id,p.registration_id)=(k.tenant_id,k.store_id,k.registration_id)
    JOIN mbox.table_ticket_offers o ON (o.tenant_id,o.store_id,o.id)=(p.tenant_id,p.store_id,p.offer_id)
    WHERE f.tenant_id=NEW.tenant_id AND f.store_id=NEW.store_id AND f.id::text=NEW.provider_snapshot->>'tableTicketCaseId'
      AND k.payment_id=NEW.payment_id AND f.status='review' AND f.refund_id IS NULL AND NEW.amount_minor<=o.price_minor
      AND NEW.status='requested' AND NEW.requested_by_employee_id IS NOT NULL)
    THEN RAISE EXCEPTION 'Original numbered ticket and reviewed refund case required' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

-- V3 purchases have an individual registration for each package, including group packages.
ALTER TABLE mbox.community_activity_registrations ADD COLUMN admission_ticket_no text;
CREATE UNIQUE INDEX activity_admission_ticket_no_key ON mbox.community_activity_registrations(admission_ticket_no)
  WHERE admission_ticket_no IS NOT NULL;
CREATE FUNCTION mbox.issue_activity_admission_number() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,mbox AS $$
DECLARE serial integer;
BEGIN
  IF NEW.admission_ticket_no IS DISTINCT FROM (CASE WHEN TG_OP='UPDATE' THEN OLD.admission_ticket_no END) THEN
    RAISE EXCEPTION 'Admission ticket number is assigned at issuance' USING ERRCODE='23514';
  END IF;
  IF NEW.admission_ticket_no IS NULL AND NEW.service_version=3 AND NEW.purchase_kind='admission_package'
    AND NEW.includes_admission AND (
       (NEW.status IN ('confirmed','checked_in','no_show') AND (NEW.payment_status='paid' OR
         (NEW.payment_status='not_required' AND NEW.fee_amount_minor=0) OR NEW.service_refund_disposition IS NOT NULL))
       OR (NEW.payment_status='refunded' AND EXISTS (SELECT 1 FROM mbox.payments p
         WHERE (p.tenant_id,p.store_id,p.id,p.activity_registration_id)=(NEW.tenant_id,NEW.store_id,NEW.payment_id,NEW.id)
           AND p.succeeded_at IS NOT NULL AND coalesce(p.provider_snapshot->>'activityLateCaptureRefundRequired','false')<>'true'))
    ) THEN
    serial:=nextval('mbox.table_tickets_ticket_serial_seq');
    NEW.admission_ticket_no:=chr(65+(serial-1)/999999)||lpad(((serial-1)%999999+1)::text,6,'0');
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION mbox.issue_activity_admission_number() FROM PUBLIC;
CREATE TRIGGER issue_activity_admission_number BEFORE INSERT OR UPDATE ON mbox.community_activity_registrations
  FOR EACH ROW EXECUTE FUNCTION mbox.issue_activity_admission_number();
UPDATE mbox.community_activity_registrations SET admission_ticket_no=NULL
  WHERE service_version=3 AND purchase_kind='admission_package' AND includes_admission
    AND (status IN ('confirmed','checked_in','no_show') OR payment_status='refunded');
UPDATE mbox.normalized_schema_metadata SET schema_version='382',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
