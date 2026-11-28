BEGIN;

-- Preserve the customer's original confirmation on retired, unpaid revisions.
ALTER TABLE mbox.ticket_dining_collections ADD COLUMN prior_consented_at timestamptz,
 ADD COLUMN replaces_id uuid REFERENCES mbox.ticket_dining_collections(id);
GRANT UPDATE(prior_consented_at) ON mbox.ticket_dining_collections TO mbox_runtime;
DO $$ DECLARE constraint_name name; BEGIN
 SELECT conname INTO STRICT constraint_name FROM pg_constraint
 WHERE conrelid='mbox.ticket_dining_collections'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%superseded_at IS NULL%consented_at IS NULL%payment_id IS NULL%';
 EXECUTE format('ALTER TABLE mbox.ticket_dining_collections DROP CONSTRAINT %I',constraint_name);
END $$;
ALTER TABLE mbox.ticket_dining_collections ADD CHECK(superseded_at IS NULL OR consented_at IS NULL),
 ADD CHECK(prior_consented_at IS NULL OR superseded_at IS NOT NULL);

-- A revised bill can reach zero if every qualifying dish was returned.
DO $$ DECLARE constraint_name name; BEGIN
 SELECT conname INTO STRICT constraint_name FROM pg_constraint
 WHERE conrelid='mbox.ticket_dining_collections'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%amount_minor > 0%merchant_minor > 0%';
 EXECUTE format('ALTER TABLE mbox.ticket_dining_collections DROP CONSTRAINT %I',constraint_name);
END $$;
ALTER TABLE mbox.ticket_dining_collections ADD CHECK(amount_minor>0 OR
 (amount_minor=0 AND payment_id IS NULL AND (merchant_minor>0 OR
   (merchant_minor IS NULL AND replaces_id IS NOT NULL AND line_snapshot='[]'::jsonb))) IS TRUE);

CREATE FUNCTION mbox.ticket_dining_missing_orders(t uuid,s uuid,ticket uuid)
RETURNS TABLE(order_id uuid) LANGUAGE sql STABLE AS $$
 SELECT DISTINCT link.order_id
 FROM mbox.table_tickets k JOIN mbox.checkout_point_lots a ON (a.tenant_id,a.store_id)=(t,s)
   AND a.lot_id IN (SELECT mbox.ticket_spending_lots(t,s,k.point_lot_id))
 JOIN mbox.checkout_point_holds h ON (h.tenant_id,h.store_id,h.quote_id)=(a.tenant_id,a.store_id,a.quote_id)
 LEFT JOIN mbox.checkout_coupon_order_links link ON (link.tenant_id,link.store_id,link.quote_id)=(t,s,a.quote_id)
 CROSS JOIN LATERAL (
   SELECT sum(ps.amount_minor) AS total, bool_or(i.id IS NULL OR EXISTS (
     SELECT 1 FROM mbox.order_items part
     JOIN mbox.order_item_quantity_units u ON (u.tenant_id,u.store_id,u.order_item_id)=(t,s,part.id)
     WHERE (part.tenant_id,part.store_id,part.order_id)=(t,s,i.order_id) AND (part.id=i.id OR part.parent_order_item_id=i.id)
     GROUP BY part.id,part.quantity HAVING count(*)<>part.quantity OR max(u.unit_index)<>part.quantity-1
   )) AS unmapped
   FROM mbox.checkout_point_portion_sources ps
   LEFT JOIN mbox.checkout_coupon_quote_lines q USING(tenant_id,store_id,quote_id,portion_id)
   LEFT JOIN mbox.checkout_portion_order_items m USING(tenant_id,store_id,quote_id,portion_id)
   LEFT JOIN mbox.order_items i ON (i.tenant_id,i.store_id,i.order_id,i.id,i.product_id)
     =(t,s,link.order_id,coalesce(q.tab_item_id,m.order_item_id),q.product_id)
   WHERE (ps.tenant_id,ps.store_id,ps.quote_id,ps.lot_id)=(t,s,a.quote_id,a.lot_id)
 ) evidence
 WHERE (k.tenant_id,k.store_id,k.id)=(t,s,ticket) AND h.status='consumed' AND a.points>a.restored_points
   AND (link.order_id IS NULL OR evidence.total IS DISTINCT FROM a.points::bigint*100 OR evidence.unmapped)
$$;

DO $$ DECLARE body text; BEGIN
 body:=pg_get_functiondef('mbox.ticket_refund_basis(uuid,uuid,uuid)'::regprocedure);
 IF strpos(body,'OR u.held AS blocked')=0 THEN RAISE EXCEPTION 'ticket refund basis definition changed'; END IF;
 EXECUTE replace(body,'OR u.held AS blocked','OR u.held OR EXISTS(SELECT 1 FROM mbox.ticket_dining_missing_orders(t,s,ticket)) AS blocked');
END $$;

-- Compare the current original portions with the proposal before displaying a collectible amount.
CREATE FUNCTION mbox.ticket_dining_attention(t uuid,s uuid,orders uuid[])
RETURNS TABLE(ticket uuid,case_id uuid,order_id uuid,bill_id uuid,step text,previous_minor bigint,current_minor bigint)
LANGUAGE sql STABLE AS $$
 WITH cases AS MATERIALIZED (
   SELECT f.id,f.ticket_id,k.point_lot_id FROM mbox.table_ticket_refund_requests f JOIN mbox.table_tickets k
     ON (k.tenant_id,k.store_id,k.id)=(t,s,f.ticket_id)
   WHERE (f.tenant_id,f.store_id)=(t,s) AND f.status='review' AND f.close_intent IS NULL
 ), missing AS MATERIALIZED (
   SELECT f.id,f.ticket_id,m.order_id FROM cases f CROSS JOIN LATERAL mbox.ticket_dining_missing_orders(t,s,f.ticket_id) m
 ), bills AS (
   SELECT c.*,f.ticket_id,f.point_lot_id,p.status AS receipt_status
   FROM cases f JOIN mbox.ticket_dining_collections c ON (c.tenant_id,c.store_id,c.case_id)=(t,s,f.id)
   LEFT JOIN mbox.payments p ON (p.tenant_id,p.store_id,p.id)=(t,s,c.payment_id)
   WHERE c.superseded_at IS NULL AND (orders IS NULL OR c.order_id=ANY(orders))
     AND (p.id IS NULL OR p.status IN('failed','closed','created','pending'))
 ), checked AS (
   SELECT b.*,current.amount,current.portions IS DISTINCT FROM original.portions AS changed
   FROM bills b CROSS JOIN LATERAL (
     SELECT coalesce(sum(x.amount),0)::bigint AS amount, coalesce(jsonb_object_agg(x.portion,x.amount) FILTER(WHERE x.amount>0),'{}') AS portions
     FROM (SELECT ps.portion_id AS portion,sum(mbox.ticket_prepared_source_minor(t,s,ps.quote_id,ps.portion_id,ps.amount_minor,r.returned_minor)) AS amount
       FROM mbox.checkout_coupon_order_links link JOIN mbox.checkout_point_portion_sources ps USING(tenant_id,store_id,quote_id)
       JOIN mbox.checkout_point_holds h USING(tenant_id,store_id,quote_id)
       LEFT JOIN mbox.checkout_returned_sources(t,s,ps.quote_id) r ON (r.portion_id,r.lot_id)=(ps.portion_id,ps.lot_id)
       WHERE (link.tenant_id,link.store_id,link.order_id)=(t,s,b.order_id) AND h.status='consumed'
         AND ps.lot_id IN (SELECT mbox.ticket_spending_lots(t,s,b.point_lot_id)) GROUP BY ps.portion_id) x
   ) current CROSS JOIN LATERAL (
     SELECT coalesce(jsonb_object_agg(x.portion,x.amount),'{}') AS portions FROM (
       SELECT line->>'portionId' AS portion,sum((line->>'usedMinor')::bigint) AS amount
       FROM jsonb_array_elements(b.line_snapshot) line GROUP BY 1) x
   ) original
 )
 SELECT m.ticket_id,m.id,m.order_id,NULL::uuid,'details_missing',NULL::bigint,NULL::bigint
 FROM missing m WHERE orders IS NULL OR m.order_id=ANY(orders)
 UNION ALL
 SELECT b.ticket_id,b.case_id,b.order_id,b.id,
   CASE WHEN EXISTS(SELECT 1 FROM missing m WHERE m.id=b.case_id) THEN 'details_missing'
        WHEN b.changed THEN 'amount_changed' ELSE 'awaiting_confirmation' END,
   CASE WHEN b.consented_at IS NOT NULL THEN b.amount_minor END,
   CASE WHEN EXISTS(SELECT 1 FROM missing m WHERE m.id=b.case_id) THEN NULL
        WHEN b.changed THEN b.amount ELSE b.amount_minor END
 FROM checked b WHERE (b.changed OR b.consented_at IS NULL OR EXISTS(SELECT 1 FROM missing m WHERE m.id=b.case_id))
   AND NOT EXISTS(SELECT 1 FROM missing m WHERE m.id=b.case_id AND m.order_id=b.order_id)
$$;

-- Multiple tickets may have used points on this order. When one bill is selected for
-- collection, only its own review can block that specific single-ticket receipt.
CREATE FUNCTION mbox.ticket_dining_collection_attention(t uuid,s uuid,orders uuid[])
RETURNS TABLE(ticket uuid,case_id uuid,order_id uuid,bill_id uuid,step text,previous_minor bigint,current_minor bigint)
LANGUAGE sql STABLE AS $$
 SELECT a.* FROM mbox.ticket_dining_attention(t,s,orders) a WHERE NOT EXISTS(
   SELECT 1 FROM mbox.ticket_pending_dining(t,s,a.order_id) d WHERE d.case_id<>a.case_id)
$$;

CREATE FUNCTION mbox.guard_unconfirmed_ticket_dining() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ids uuid[]; issue text;
BEGIN
 IF NEW.payable_kind='order' THEN ids:=ARRAY[NEW.order_id];
 ELSIF NEW.payable_kind='order_batch' THEN
   SELECT array_agg(order_id) INTO ids FROM mbox.order_payment_allocations WHERE (tenant_id,store_id,batch_id)=(NEW.tenant_id,NEW.store_id,NEW.order_batch_id);
 ELSE RETURN NEW; END IF;
 SELECT step INTO issue FROM mbox.ticket_dining_collection_attention(NEW.tenant_id,NEW.store_id,ids) LIMIT 1;
 IF issue='details_missing' THEN RAISE EXCEPTION '补款明细待核对，暂停收款'; END IF;
 IF issue IS NOT NULL THEN RAISE EXCEPTION '原菜款或退菜记录已变化，须由顾客确认最新补款明细后收款'; END IF;
 IF NEW.payable_kind='order_batch' AND EXISTS(SELECT 1 FROM unnest(ids) o CROSS JOIN LATERAL mbox.ticket_pending_dining(NEW.tenant_id,NEW.store_id,o) d)
 THEN RAISE EXCEPTION '退票补款须在原餐单单独收款'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER check_ticket_dining_confirmation BEFORE INSERT ON mbox.payments FOR EACH ROW
 WHEN (NEW.payable_kind IN('order','order_batch')) EXECUTE FUNCTION mbox.guard_unconfirmed_ticket_dining();

REVOKE ALL ON FUNCTION mbox.ticket_dining_missing_orders(uuid,uuid,uuid),mbox.ticket_dining_attention(uuid,uuid,uuid[]),mbox.ticket_dining_collection_attention(uuid,uuid,uuid[]),mbox.guard_unconfirmed_ticket_dining() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mbox.ticket_dining_missing_orders(uuid,uuid,uuid),mbox.ticket_dining_attention(uuid,uuid,uuid[]),mbox.ticket_dining_collection_attention(uuid,uuid,uuid[]),mbox.guard_unconfirmed_ticket_dining() TO mbox_runtime;
UPDATE mbox.normalized_schema_metadata SET schema_version='380',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
