BEGIN;
-- Cap each original points source by the value of the portions actually made.
-- Do not alter points movements or ordinary cash sales.
CREATE FUNCTION mbox.ticket_prepared_source_minor(t uuid,s uuid,q uuid,portion uuid,original bigint,returned bigint)
RETURNS bigint LANGUAGE sql STABLE AS $$
  WITH root AS (
    SELECT i.* FROM mbox.checkout_coupon_quote_lines line LEFT JOIN mbox.checkout_portion_order_items m
      USING(tenant_id,store_id,quote_id,portion_id)
    JOIN mbox.order_items i ON (i.tenant_id,i.store_id,i.id)=(line.tenant_id,line.store_id,coalesce(line.tab_item_id,m.order_item_id))
    WHERE (line.tenant_id,line.store_id,line.quote_id,line.portion_id)=(t,s,q,portion)
  ), parts AS (
    SELECT i.*,CASE WHEN i.parent_order_item_id IS NULL THEN 1
      WHEN i.product_snapshot->>'singlePriceReferenceMinor' ~ '^[0-9]{1,15}$'
        THEN (i.product_snapshot->>'singlePriceReferenceMinor')::numeric END AS weight
    FROM root JOIN mbox.order_items i ON (i.tenant_id,i.store_id,i.order_id)=(root.tenant_id,root.store_id,root.order_id)
    WHERE i.parent_order_item_id=root.id OR (i.id=root.id AND NOT EXISTS (
      SELECT 1 FROM mbox.order_items child WHERE child.parent_order_item_id=root.id))
  ), quantities AS (
    SELECT p.quantity,p.weight,CASE WHEN units.n>0 THEN units.made
      WHEN p.status IN ('ready','delivered') OR EXISTS (SELECT 1 FROM mbox.kds_tasks k
        WHERE (k.tenant_id,k.store_id,k.order_item_id)=(p.tenant_id,p.store_id,p.id) AND k.status='ready')
        THEN p.quantity ELSE 0 END AS made
    FROM parts p CROSS JOIN LATERAL (SELECT count(*) n,count(*) FILTER(WHERE NOT u.operationally_stopped AND
      (u.production_state IN ('ready','delivered') OR EXISTS(SELECT 1 FROM mbox.quantity_remake_units remake
        WHERE remake.unit_id=u.id AND remake.production_state IN ('ready','delivered') AND remake.cancelled_at IS NULL))) made
      FROM mbox.order_item_quantity_units u WHERE (u.tenant_id,u.store_id,u.order_item_id)=(t,s,p.id)) units
  )
  SELECT greatest(0,least(original-coalesce(returned,0),CASE WHEN bool_and(quantity=made) THEN original
    WHEN count(weight)=count(*) THEN coalesce(floor(original*sum(weight*made)/nullif(sum(weight*quantity),0)),0)::bigint
    ELSE 0 END)) FROM quantities
$$;
REVOKE ALL ON FUNCTION mbox.ticket_prepared_source_minor(uuid,uuid,uuid,uuid,bigint,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mbox.ticket_prepared_source_minor(uuid,uuid,uuid,uuid,bigint,bigint) TO mbox_runtime;

DO $$ DECLARE signature regprocedure; original text; modified text;
BEGIN
  FOREACH signature IN ARRAY ARRAY['mbox.ticket_refund_basis(uuid,uuid,uuid)'::regprocedure,
    'mbox.guard_ticket_dining_capture()'::regprocedure] LOOP
    original:=pg_get_functiondef(signature);
    modified:=replace(original,'ps.amount_minor-coalesce(r.returned_minor,0)',
      'mbox.ticket_prepared_source_minor(ps.tenant_id,ps.store_id,ps.quote_id,ps.portion_id,ps.amount_minor,r.returned_minor)');
    IF modified=original THEN RAISE EXCEPTION 'missing dining source in %',signature; END IF;
    -- No traceable portion means no verified production amount.
    modified:=replace(modified,'(a.points::bigint-a.restored_points)*100','0');
    -- Partial point restoration alone cannot create a dining supplement when
    -- every prepared portion has already been returned.
    modified:=replace(modified,'blocked OR partial OR amount>0','blocked OR amount>0');
    EXECUTE modified;
  END LOOP;
END $$;
UPDATE mbox.normalized_schema_metadata SET schema_version='379',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
