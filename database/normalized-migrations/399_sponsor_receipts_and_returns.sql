BEGIN;
SET LOCAL lock_timeout='3s';
-- Permanent results for store-scoped staff operations. No member contact or raw request is retained.
CREATE TABLE mbox.points_sponsor_receipts(
 tenant_id uuid NOT NULL,store_id uuid NOT NULL,employee_id uuid NOT NULL,
 request_key text NOT NULL CHECK(length(request_key) BETWEEN 8 AND 128),
 operation text NOT NULL CHECK(operation IN ('authorize','revoke','batch','order')),
 fingerprint text NOT NULL CHECK(length(fingerprint)=64),
 sponsor_id uuid NOT NULL, result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,store_id,employee_id,request_key),
 FOREIGN KEY(tenant_id,store_id,employee_id) REFERENCES mbox.employees(tenant_id,store_id,id),
 FOREIGN KEY(tenant_id,store_id,sponsor_id) REFERENCES mbox.points_sponsorships(tenant_id,store_id,id)
);
CREATE INDEX points_sponsor_receipts_grant ON mbox.points_sponsor_receipts(tenant_id,store_id,sponsor_id);
CREATE INDEX points_sponsor_history ON mbox.points_sponsorships(tenant_id,store_id,created_at DESC);
ALTER TABLE mbox.points_sponsor_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE mbox.points_sponsor_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY scoped ON mbox.points_sponsor_receipts
 USING(tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id())
 WITH CHECK(tenant_id=mbox.current_tenant_id() AND store_id=mbox.current_store_id());
GRANT SELECT,INSERT ON mbox.points_sponsor_receipts TO mbox_runtime;

-- Whole-order refunds may cancel every package item without a per-unit return case.
-- Keep the cash evidence, cancellation evidence, and original point allocation together.
CREATE OR REPLACE FUNCTION mbox.ticket_returned_item_discounts(t uuid,s uuid,o uuid) RETURNS TABLE(item_id uuid,returned_minor bigint)
LANGUAGE sql STABLE AS $$
WITH original_items AS (
      -- A tab tender is allocated after the original items were posted. Preserve the 389 cash
      -- cancellation rules, but attribute the discount and the remaining cash to the same original unit.
      SELECT item.id,item.tenant_id,item.store_id,item.order_id,item.quantity,
        item.discount_amount_minor + mbox.tab_item_discount(t,s,item.id) AS discount_amount_minor,
        item.total_amount_minor - mbox.tab_item_discount(t,s,item.id) AS total_amount_minor
      FROM mbox.order_items item
      WHERE (item.tenant_id,item.store_id,item.order_id)=(t,s,o) AND item.parent_order_item_id IS NULL
    ), fully_cancelled AS (
      SELECT original.id
      FROM mbox.orders original
      WHERE (original.tenant_id, original.store_id, original.id) = (t, s, o)
        AND original.status = 'cancelled' AND original.fulfillment_state = 'cancelled'
        AND original.payment_status = 'refunded' AND original.total_amount_minor > 0
        AND NOT EXISTS (
          SELECT 1 FROM mbox.order_items item
          WHERE (item.tenant_id, item.store_id, item.order_id) = (t, s, o)
            AND item.status <> 'cancelled'
        )
        AND COALESCE((SELECT sum(payment.amount_minor) FROM mbox.order_payment_facts payment
          WHERE (payment.tenant_id, payment.store_id, payment.order_id) = (t, s, o)
            AND payment.status IN ('succeeded', 'partially_refunded', 'refunded')), 0) >= original.total_amount_minor
        AND COALESCE((SELECT sum(fact.amount_minor) FROM mbox.order_refund_facts fact
          JOIN mbox.refunds refund ON (refund.tenant_id, refund.store_id, refund.id) = (fact.tenant_id, fact.store_id, fact.id)
          WHERE (fact.tenant_id, fact.store_id, fact.order_id) = (t, s, o) AND fact.status = 'succeeded'
            AND (refund.purpose IS NULL OR refund.purpose = 'return_goods')), 0) >= original.total_amount_minor
    ), returned_units AS (
      SELECT u.* FROM mbox.order_item_quantity_units u JOIN mbox.item_after_sales_cases c ON (c.tenant_id,c.store_id,c.id)=(u.tenant_id,u.store_id,u.stopped_by_case_id)
      WHERE u.tenant_id=$1 AND u.store_id=$2 AND c.order_id=o AND u.operationally_stopped
        AND c.status IN('approved','completed') AND c.decided_by_employee_id IS NOT NULL AND c.decided_by_employee_id<>c.requested_by_employee_id
        AND (c.amount_minor=0 OR c.amount_minor=(SELECT COALESCE(sum(r.amount_minor),0) FROM mbox.item_after_sales_case_refunds link JOIN mbox.refunds r ON (r.tenant_id,r.store_id,r.id)=(link.tenant_id,link.store_id,link.refund_id) WHERE (link.tenant_id,link.store_id,link.case_id)=(c.tenant_id,c.store_id,c.id) AND r.status='succeeded'))
    ) SELECT i.id,least(i.discount_amount_minor,floor(CASE
      WHEN EXISTS (SELECT 1 FROM fully_cancelled) THEN i.discount_amount_minor
      WHEN EXISTS(SELECT 1 FROM mbox.order_items child WHERE (child.tenant_id,child.store_id,child.parent_order_item_id)=(i.tenant_id,i.store_id,i.id)) THEN
        CASE WHEN EXISTS(SELECT 1 FROM returned_units u JOIN mbox.order_items child ON child.id=u.order_item_id AND child.tenant_id=u.tenant_id AND child.store_id=u.store_id WHERE child.parent_order_item_id=i.id)
          AND NOT EXISTS(SELECT 1 FROM mbox.order_items child WHERE (child.tenant_id,child.store_id,child.parent_order_item_id)=(i.tenant_id,i.store_id,i.id) AND child.quantity>(SELECT count(*) FROM returned_units u WHERE u.order_item_id=child.id) AND COALESCE(child.product_snapshot->>'singlePriceReferenceMinor','')!~'^[0-9]{1,15}$') THEN
          GREATEST(0,i.discount_amount_minor-COALESCE((SELECT sum(CASE WHEN child.quantity=(SELECT count(*) FROM returned_units u WHERE u.order_item_id=child.id) THEN 0 ELSE (child.quantity-(SELECT count(*) FROM returned_units u WHERE u.order_item_id=child.id))*(child.product_snapshot->>'singlePriceReferenceMinor')::bigint END) FROM mbox.order_items child WHERE (child.tenant_id,child.store_id,child.parent_order_item_id)=(i.tenant_id,i.store_id,i.id)),0)) ELSE 0 END
      WHEN i.total_amount_minor>0 THEN
        i.discount_amount_minor::numeric*LEAST(i.total_amount_minor,COALESCE((SELECT sum(ri.amount_minor) FROM mbox.refund_items ri JOIN mbox.refunds r ON (r.tenant_id,r.store_id,r.id)=(ri.tenant_id,ri.store_id,ri.refund_id) WHERE ri.tenant_id=i.tenant_id AND ri.store_id=i.store_id AND ri.order_item_id=i.id AND r.status='succeeded' AND (r.purpose IS NULL OR r.purpose='return_goods')),0))/i.total_amount_minor
      ELSE i.discount_amount_minor::numeric*(SELECT count(*) FROM returned_units u WHERE u.order_item_id=i.id)/i.quantity
      END))::bigint FROM original_items i
$$;

-- New full-price sponsorships reserve whole points in stable original-lot order.
-- Ordinary quotes and earlier receipts keep their original proportional allocation.
ALTER TABLE mbox.checkout_point_portion_sources ADD COLUMN sponsor_ordinal integer
 CHECK(sponsor_ordinal IS NULL OR (sponsor_ordinal>0 AND amount_minor%100=0));
CREATE OR REPLACE FUNCTION mbox.checkout_returned_sources(t uuid,s uuid,q uuid) RETURNS TABLE(portion_id uuid,lot_id uuid,returned_minor bigint)
LANGUAGE sql STABLE AS $$
 WITH original AS(
  SELECT src.portion_id,src.lot_id,src.amount_minor,line.discount_minor,ret.returned_minor,src.sponsor_ordinal,
    COALESCE(sum(src.amount_minor) OVER (PARTITION BY src.portion_id ORDER BY src.sponsor_ordinal,src.lot_id
       ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)::bigint AS prior_minor,
    floor(src.amount_minor::numeric*ret.returned_minor/line.discount_minor)::bigint base,
    mod(src.amount_minor::numeric*ret.returned_minor,line.discount_minor) remainder
  FROM mbox.checkout_coupon_order_links link JOIN mbox.checkout_point_portion_sources src USING(tenant_id,store_id,quote_id)
  JOIN mbox.checkout_coupon_quote_lines line USING(tenant_id,store_id,quote_id,portion_id)
  JOIN mbox.checkout_portion_order_items item USING(tenant_id,store_id,quote_id,portion_id)
  JOIN mbox.ticket_returned_item_discounts(t,s,link.order_id) ret ON ret.item_id=item.order_item_id
  WHERE src.tenant_id=t AND src.store_id=s AND src.quote_id=q
 ), ranked AS(SELECT original.*,sum(base) OVER(PARTITION BY portion_id) allocated,
   row_number() OVER(PARTITION BY portion_id ORDER BY remainder DESC,lot_id) tie FROM original)
 SELECT ranked.portion_id,ranked.lot_id,
   CASE WHEN sponsor_ordinal IS NOT NULL THEN least(amount_minor,greatest(0,ranked.returned_minor-prior_minor))
        ELSE base+CASE WHEN tie<=ranked.returned_minor-allocated THEN 1 ELSE 0 END END
 FROM ranked
$$;

UPDATE mbox.normalized_schema_metadata SET schema_version='399',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
