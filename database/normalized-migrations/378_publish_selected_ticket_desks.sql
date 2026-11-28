BEGIN;
SET LOCAL lock_timeout='3s';

ALTER TABLE mbox.table_ticket_offers ADD COLUMN allow_waitlist boolean NOT NULL DEFAULT false;
ALTER TABLE mbox.table_ticket_offers DROP CONSTRAINT ticket_draft_table_ids_only;
ALTER TABLE mbox.table_ticket_offers ADD CONSTRAINT ticket_selected_table_ids CHECK (
  draft_table_ids IS NULL OR (status IN ('draft','published') AND cardinality(draft_table_ids) BETWEEN 1 AND 200
    AND array_position(draft_table_ids,NULL) IS NULL)
);

-- Membership is sealed by the offer insert, never by a separate runtime write.
CREATE FUNCTION mbox.freeze_published_ticket_desks() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,mbox AS $$
BEGIN
  INSERT INTO mbox.scoped_ticket_offer_membership(tenant_id,store_id,offer_id,area_id,table_ids)
    VALUES(NEW.tenant_id,NEW.store_id,NEW.id,NEW.area_id,NEW.draft_table_ids);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION mbox.freeze_published_ticket_desks() FROM PUBLIC;
CREATE TRIGGER freeze_published_ticket_desks AFTER INSERT ON mbox.table_ticket_offers
  FOR EACH ROW WHEN (NEW.status='published' AND NEW.draft_table_ids IS NOT NULL)
  EXECUTE FUNCTION mbox.freeze_published_ticket_desks();

CREATE OR REPLACE FUNCTION mbox.check_scoped_ticket_offer_membership() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,mbox AS $$
BEGIN
  IF cardinality(NEW.table_ids) <> (SELECT count(*) FROM mbox.ticket_draft_roster r
    JOIN mbox.tables d ON (d.tenant_id,d.store_id,d.area_id,d.id)=(r.tenant_id,r.store_id,r.area_id,r.table_id)
    JOIN mbox.areas a ON (a.tenant_id,a.store_id,a.id)=(d.tenant_id,d.store_id,d.area_id)
    WHERE (d.tenant_id,d.store_id,d.area_id)=(NEW.tenant_id,NEW.store_id,NEW.area_id)
      AND d.id=ANY(NEW.table_ids) AND d.status='available' AND a.status='active') THEN
    RAISE EXCEPTION 'Scoped ticket offer contains ineligible or repeated desks' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

-- Current table and area status still apply. Editing tomorrow's roster must
-- not revoke yesterday's published commitments.
CREATE OR REPLACE FUNCTION mbox.ticket_assignable_desk_ids(t uuid,s uuid,offer uuid)
RETURNS uuid[] LANGUAGE sql STABLE AS $$
  SELECT ARRAY(SELECT d.id FROM mbox.tables d JOIN mbox.areas a
    ON (a.tenant_id,a.store_id,a.id)=(d.tenant_id,d.store_id,d.area_id)
    WHERE (d.tenant_id,d.store_id,d.area_id)=(m.tenant_id,m.store_id,m.area_id)
      AND (o.draft_table_ids IS NOT NULL OR EXISTS(SELECT 1 FROM mbox.ticket_table_roster r
        WHERE (r.tenant_id,r.store_id,r.table_id)=(d.tenant_id,d.store_id,d.id)))
      AND d.id=ANY(m.table_ids) AND d.status='available' AND a.status='active' ORDER BY d.code,d.id)
  FROM mbox.scoped_ticket_offer_membership m JOIN mbox.table_ticket_offers o ON o.id=m.offer_id WHERE (m.tenant_id,m.store_id,m.offer_id)=(t,s,offer)
$$;

-- The independent membership trigger enforces the frozen selection.
DO $$ DECLARE signature regprocedure; original text; modified text;
BEGIN
  FOREACH signature IN ARRAY ARRAY['mbox.check_scoped_ticket_hold_identity()'::regprocedure,
    'mbox.scoped_pending_ticket_hold_credit(uuid,uuid,uuid)'::regprocedure] LOOP
    original:=pg_get_functiondef(signature);
    modified:=regexp_replace(original,'JOIN mbox\.ticket_table_roster (r|roster) ON [^\n]+','','g');
    IF modified=original THEN RAISE EXCEPTION 'missing roster join in %',signature; END IF;
    EXECUTE modified;
  END LOOP;
END $$;

CREATE FUNCTION mbox.assign_paid_scoped_ticket() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE purchase record; booking uuid;
BEGIN
  SELECT p.original_lock_id INTO purchase FROM mbox.table_ticket_purchases p
    JOIN mbox.table_ticket_offers o ON (o.tenant_id,o.store_id,o.id)=(p.tenant_id,p.store_id,p.offer_id)
    WHERE (p.tenant_id,p.store_id,p.registration_id)=(NEW.tenant_id,NEW.store_id,NEW.registration_id)
      AND o.draft_table_ids IS NOT NULL AND NOT o.allow_waitlist;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF purchase.original_lock_id IS NOT NULL AND NEW.ordinal=1 THEN
    NEW.reservation_lock_id:=purchase.original_lock_id;
  ELSE
    UPDATE mbox.reservation_table_locks l SET status='confirmed',hold_expires_at=NULL
      FROM mbox.scoped_ticket_hold_identity h
      WHERE (h.tenant_id,h.store_id,h.registration_id,h.ordinal)=(NEW.tenant_id,NEW.store_id,NEW.registration_id,NEW.ordinal)
        AND (l.tenant_id,l.store_id,l.id)=(h.tenant_id,h.store_id,h.reservation_lock_id) AND l.status='held'
      RETURNING l.id,l.reservation_id INTO STRICT NEW.reservation_lock_id,booking;
    UPDATE mbox.reservations SET status='confirmed',request_hold_expires_at=NULL,
      reservation_snapshot=reservation_snapshot||jsonb_build_object('ticketId',NEW.id)
      WHERE (tenant_id,store_id,id)=(NEW.tenant_id,NEW.store_id,booking) AND status='pending';
    IF NOT FOUND THEN RAISE EXCEPTION 'Ticket hold reservation unavailable'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assign_paid_scoped_ticket BEFORE INSERT ON mbox.table_tickets FOR EACH ROW
  EXECUTE FUNCTION mbox.assign_paid_scoped_ticket();

CREATE FUNCTION mbox.release_cancelled_ticket_holds() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH released AS (
    UPDATE mbox.reservation_table_locks l SET status='cancelled',hold_expires_at=NULL
      FROM mbox.scoped_ticket_hold_identity h
      WHERE (h.tenant_id,h.store_id,h.registration_id)=(NEW.tenant_id,NEW.store_id,NEW.id)
        AND (l.tenant_id,l.store_id,l.id)=(h.tenant_id,h.store_id,h.reservation_lock_id) AND l.status='held'
      RETURNING l.reservation_id)
  UPDATE mbox.reservations SET status='cancelled' WHERE (tenant_id,store_id)=(NEW.tenant_id,NEW.store_id)
    AND id IN (SELECT reservation_id FROM released) AND status='pending';
  RETURN NEW;
END $$;
CREATE TRIGGER release_cancelled_ticket_holds AFTER UPDATE OF status ON mbox.community_activity_registrations
  FOR EACH ROW WHEN (NEW.service_version=4 AND NEW.status='cancelled' AND OLD.status='payment_pending')
  EXECUTE FUNCTION mbox.release_cancelled_ticket_holds();
-- A waitlisted ticket uses event capacity immediately, but only takes a desk
-- when staff assign a physical reservation. Other offers keep their guarantee.
DO $$ DECLARE signature regprocedure; original text; modified text;
BEGIN
  FOREACH signature IN ARRAY ARRAY['mbox.table_ticket_area_remaining(uuid,uuid,uuid,timestamptz,timestamptz)'::regprocedure,
    'mbox.ticket_guests_committed(uuid,uuid,timestamptz,timestamptz)'::regprocedure] LOOP
    original:=pg_get_functiondef(signature);
    modified:=replace(original,'WHERE p.tenant_id=t AND p.store_id=s AND',
      'WHERE p.tenant_id=t AND p.store_id=s AND NOT EXISTS (SELECT 1 FROM mbox.table_ticket_offers wl WHERE wl.id=p.offer_id AND wl.allow_waitlist) AND');
    IF modified=original THEN RAISE EXCEPTION 'missing purchase filter in %',signature; END IF;
    EXECUTE modified;
  END LOOP;
END $$;
UPDATE mbox.normalized_schema_metadata SET schema_version='378',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
