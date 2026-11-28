BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE mbox.table_ticket_offers ADD COLUMN sale_quota integer CHECK (sale_quota >= 0);

ALTER TABLE mbox.table_ticket_offers
 ADD COLUMN usage_desk_ids uuid[] CHECK(cardinality(usage_desk_ids)<=200),
 ADD COLUMN area_labels text[] NOT NULL DEFAULT '{}' CHECK(cardinality(area_labels)<=20);

-- A hand-written label is interpreted by reception. Only an explicit desk
-- selection restricts eligible table IDs across the store.
CREATE FUNCTION mbox.ticket_usage_desks(t uuid,s uuid,offer uuid) RETURNS uuid[] LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN cardinality(o.usage_desk_ids)>0 OR cardinality(o.area_labels)>0 THEN
   ARRAY(SELECT d.id FROM mbox.tables d JOIN mbox.areas a ON (a.tenant_id,a.store_id,a.id)=(d.tenant_id,d.store_id,d.area_id)
     WHERE (d.tenant_id,d.store_id)=(t,s) AND d.status='available' AND a.status='active'
       AND (coalesce(cardinality(o.usage_desk_ids),0)=0 OR d.id=ANY(o.usage_desk_ids)) ORDER BY d.code)
 ELSE mbox.ticket_assignable_desk_ids(t,s,offer) END
 FROM mbox.table_ticket_offers o WHERE (o.tenant_id,o.store_id,o.id)=(t,s,offer)
$$;

-- Count ticket units across revisions of the same event and area.
CREATE FUNCTION mbox.ticket_units_committed(t uuid,s uuid,event uuid,area uuid)
RETURNS bigint LANGUAGE sql STABLE AS $$
 SELECT coalesce(sum(p.quantity - (SELECT count(*) FROM mbox.table_tickets k
   WHERE k.registration_id=p.registration_id AND (k.refunded_at IS NOT NULL OR k.reschedule_id IS NOT NULL))),0)::bigint
 + (SELECT count(*) FROM mbox.table_tickets k JOIN mbox.ticket_reschedule_offers m ON m.id=k.reschedule_id
   JOIN mbox.table_ticket_offers dest ON dest.id=m.offer_id
   WHERE (k.tenant_id,k.store_id,m.activity_id)=(t,s,event) AND dest.area_id=area AND k.refunded_at IS NULL)
 FROM mbox.table_ticket_purchases p JOIN mbox.table_ticket_offers o ON o.id=p.offer_id
 JOIN mbox.community_activity_registrations r ON r.id=p.registration_id
 WHERE (p.tenant_id,p.store_id,o.activity_id)=(t,s,event) AND o.area_id=area
 AND r.status IN ('payment_pending','confirmed','checked_in')
$$;

CREATE OR REPLACE FUNCTION mbox.ticket_event_committed(t uuid,s uuid,event uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
 SELECT coalesce((SELECT sum(coalesce(r.reserved_seats,r.party_size)-coalesce((r.reserved_seats/nullif(p.quantity,0))*
      (SELECT count(*) FROM mbox.table_tickets k WHERE k.registration_id=r.id AND (k.refunded_at IS NOT NULL OR k.reschedule_id IS NOT NULL)),0))
   FROM mbox.community_activity_registrations r LEFT JOIN mbox.table_ticket_purchases p ON(p.tenant_id,p.store_id,p.registration_id)=(r.tenant_id,r.store_id,r.id)
   WHERE r.tenant_id=t AND r.store_id=s AND r.activity_id=event AND r.refund_policy_snapshot->>'inventoryMode' IS DISTINCT FROM 'quota' AND r.status IN('reserved','payment_pending','confirmed','checked_in')),0)
 +coalesce((SELECT sum(r.reserved_seats/p.quantity) FROM mbox.table_tickets k JOIN mbox.ticket_reschedule_offers m ON m.id=k.reschedule_id
   JOIN mbox.table_ticket_purchases p ON p.registration_id=k.registration_id JOIN mbox.community_activity_registrations r ON r.id=p.registration_id
   WHERE k.tenant_id=t AND k.store_id=s AND m.activity_id=event AND EXISTS(SELECT 1 FROM mbox.table_ticket_offers dest WHERE dest.id=m.offer_id AND dest.sale_quota IS NULL) AND k.refunded_at IS NULL),0)
$$;
CREATE OR REPLACE FUNCTION mbox.unassigned_moved_tickets(t uuid,s uuid,starts timestamptz,ends timestamptz)
 RETURNS TABLE(area_id uuid,seats integer) LANGUAGE sql STABLE AS $$
 SELECT o.area_id,r.reserved_seats/p.quantity
 FROM mbox.table_tickets k JOIN mbox.ticket_reschedule_offers m ON m.id=k.reschedule_id
 JOIN mbox.table_ticket_offers o ON o.id=m.offer_id JOIN mbox.table_ticket_purchases p ON p.registration_id=k.registration_id
 JOIN mbox.community_activity_registrations r ON r.id=p.registration_id
 WHERE k.tenant_id=t AND k.store_id=s AND k.refunded_at IS NULL AND tstzrange(m.starts_at,m.ends_at,'[)') && tstzrange(starts,ends,'[)')
 AND o.sale_quota IS NULL
 AND NOT EXISTS(SELECT 1 FROM mbox.ticket_seating(t,s,k.reservation_lock_id))
 AND NOT mbox.ticket_lock_active(t,s,k.reservation_lock_id)
$$;
CREATE FUNCTION mbox.legacy_ticket_inventory(t uuid,s uuid,event uuid,area uuid,starts timestamptz,ends timestamptz,
 selected uuid[],waitlist boolean,event_capacity integer)
RETURNS TABLE(remaining integer,seats integer) LANGUAGE sql STABLE AS $$
 WITH desks AS (
   SELECT max(d.capacity) AS seats,count(*) FILTER (WHERE NOT EXISTS(
     SELECT 1 FROM mbox.reservation_table_locks l WHERE (l.tenant_id,l.store_id,l.table_id)=(t,s,d.id)
       AND l.status IN('held','confirmed') AND l.reserved_during && tstzrange(starts,ends,'[)'))
     AND NOT EXISTS(SELECT 1 FROM mbox.table_sessions sess WHERE (sess.tenant_id,sess.store_id,sess.table_id)=(t,s,d.id)
       AND sess.status IN('open','closing') AND sess.opened_at<ends AND starts<=statement_timestamp()))::int AS free
   FROM mbox.tables d WHERE (d.tenant_id,d.store_id,d.area_id)=(t,s,area)
     AND d.status='available' AND (selected IS NULL OR d.id=ANY(selected)))
 SELECT CASE WHEN waitlist THEN greatest(0,(event_capacity-mbox.ticket_event_committed(t,s,event))/nullif(desks.seats,0))::int
   ELSE least(mbox.table_ticket_area_remaining(t,s,area,starts,ends),CASE WHEN selected IS NOT NULL THEN desks.free END) END,
   desks.seats FROM desks
$$;

-- Only old ticket commitments compete with ordinary physical occupancy.
CREATE FUNCTION mbox.legacy_ticket_slots(t uuid,s uuid)
RETURNS TABLE(starts_at timestamptz,ends_at timestamptz,area_id uuid) LANGUAGE sql STABLE AS $$
 SELECT p.starts_at,p.ends_at,o.area_id FROM mbox.table_ticket_purchases p
 JOIN mbox.table_ticket_offers o ON o.id=p.offer_id
 JOIN mbox.community_activity_registrations r ON r.id=p.registration_id
 WHERE (p.tenant_id,p.store_id)=(t,s) AND o.sale_quota IS NULL AND p.ends_at>statement_timestamp()
 AND r.status IN ('payment_pending','confirmed','checked_in')
 UNION
 SELECT m.starts_at,m.ends_at,o.area_id FROM mbox.table_tickets k
 JOIN mbox.ticket_reschedule_offers m ON m.id=k.reschedule_id JOIN mbox.table_ticket_offers o ON o.id=m.offer_id
 WHERE (k.tenant_id,k.store_id)=(t,s) AND o.sale_quota IS NULL AND k.refunded_at IS NULL AND m.ends_at>statement_timestamp()
$$;

CREATE OR REPLACE FUNCTION mbox.check_ticket_capacity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='table_ticket_purchases' THEN
   IF EXISTS (SELECT 1 FROM mbox.table_ticket_offers WHERE id=NEW.offer_id AND sale_quota IS NOT NULL) THEN RETURN NEW; END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM mbox.legacy_ticket_slots(NEW.tenant_id,NEW.store_id) slot
   WHERE mbox.table_ticket_area_remaining(NEW.tenant_id,NEW.store_id,slot.area_id,slot.starts_at,slot.ends_at)<0) THEN
   RAISE EXCEPTION '所选时段需保留已购桌票的桌位，请刷新并重新安排' USING ERRCODE='23P01';
 END IF;
 RETURN NEW;
END $$;

-- Complete old pending orders using their existing holds. New orders only
-- inherit a desk when the customer explicitly linked an existing booking.
CREATE OR REPLACE FUNCTION mbox.assign_paid_scoped_ticket() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE purchase record; booking uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM mbox.community_activity_registrations r WHERE r.id=NEW.registration_id
    AND r.refund_policy_snapshot->>'inventoryMode'='quota') THEN
    IF NEW.ordinal=1 THEN
      SELECT p.original_lock_id INTO NEW.reservation_lock_id FROM mbox.table_ticket_purchases p
      WHERE p.registration_id=NEW.registration_id;
    END IF;
    RETURN NEW;
  END IF;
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

CREATE FUNCTION mbox.current_ticket_table_hold(t uuid,s uuid,desk uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS (SELECT 1 FROM mbox.reservation_table_locks l
 WHERE (l.tenant_id,l.store_id,l.table_id)=(t,s,desk) AND l.reserved_during @> statement_timestamp()
 AND (l.status='confirmed' OR (l.status='held' AND l.hold_expires_at>statement_timestamp()))
 AND NOT EXISTS(SELECT 1 FROM mbox.ticket_seating(t,s,l.id))
 AND (EXISTS(SELECT 1 FROM mbox.table_tickets k WHERE k.reservation_lock_id=l.id AND k.refunded_at IS NULL)
 OR EXISTS(SELECT 1 FROM mbox.scoped_ticket_hold_identity h WHERE h.reservation_lock_id=l.id)
 OR EXISTS(SELECT 1 FROM mbox.table_ticket_purchases p JOIN mbox.community_activity_registrations r ON r.id=p.registration_id
 WHERE p.original_lock_id=l.id AND r.status='payment_pending')))
$$;
UPDATE mbox.normalized_schema_metadata SET schema_version='382',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
