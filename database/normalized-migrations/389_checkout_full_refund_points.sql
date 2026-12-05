BEGIN;

-- Whole-order refunds may cancel every package item without a per-unit return case.
-- Keep the cash evidence, cancellation evidence, and original point allocation together.
CREATE OR REPLACE FUNCTION mbox.ticket_returned_item_discounts(t uuid,s uuid,o uuid) RETURNS TABLE(item_id uuid,returned_minor bigint)
LANGUAGE sql STABLE AS $$
WITH fully_cancelled AS (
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
      END))::bigint FROM mbox.order_items i WHERE i.tenant_id=t AND i.store_id=s AND i.order_id=o AND i.parent_order_item_id IS NULL
$$;

UPDATE mbox.normalized_schema_metadata SET schema_version = '389', updated_at = clock_timestamp() WHERE singleton;
COMMIT;
