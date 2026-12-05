BEGIN;

ALTER TABLE mbox.order_cancellation_events DROP CONSTRAINT order_cancellation_events_reason_code_check;
ALTER TABLE mbox.order_cancellation_events ADD CONSTRAINT order_cancellation_events_reason_code_check
  CHECK (reason_code IN ('duplicate_order','guest_left','test_cleanup','other','automatic_cutoff','confirmed_goods_refund'));

-- Reuse exact-unit closure and pickup cancellation without attributing a
-- provider's successful refund to a new employee action.
CREATE FUNCTION mbox.record_refund_order_cancellation(
  p_order uuid,p_refund uuid,p_items integer,p_tasks integer,p_inventory integer
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, mbox AS $$
  INSERT INTO mbox.order_cancellation_events(
    tenant_id,store_id,order_id,order_public_id,actor_type,source_business_date,action_business_date,
    reason_code,reason_note,delivered_item_count,cancelled_item_count,cancelled_kds_task_count,
    released_inventory_reservation_count,idempotency_key,request_sha256
  )
  SELECT original.tenant_id,original.store_id,original.id,original.public_id,'system',original.business_date,
    mbox.current_operating_business_date(original.tenant_id,original.store_id),
    'confirmed_goods_refund','原单商品款已全退并停做',0,p_items,p_tasks,p_inventory,
    'confirmed-goods-refund:'||original.id,encode(sha256(convert_to(p_refund::text,'UTF8')),'hex')
  FROM mbox.orders original
  WHERE (original.tenant_id,original.store_id,original.id)=(mbox.current_tenant_id(),mbox.current_store_id(),p_order)
    AND original.status='cancelled' AND original.fulfillment_state='cancelled'
    AND original.payment_status='refunded' AND original.total_amount_minor>0
    AND (SELECT coalesce(sum(p.amount_minor),0) FROM mbox.order_payment_facts p
      WHERE (p.tenant_id,p.store_id,p.order_id)=(original.tenant_id,original.store_id,original.id)
        AND p.status IN ('succeeded','partially_refunded','refunded')) >= original.total_amount_minor
    AND (SELECT coalesce(sum(fact.amount_minor),0) FROM mbox.order_refund_facts fact JOIN mbox.refunds r
      ON (r.tenant_id,r.store_id,r.id)=(fact.tenant_id,fact.store_id,fact.id)
      WHERE (fact.tenant_id,fact.store_id,fact.order_id)=(original.tenant_id,original.store_id,original.id)
        AND fact.status='succeeded' AND (r.purpose IS NULL OR r.purpose='return_goods')) >= original.total_amount_minor
    AND EXISTS(SELECT 1 FROM mbox.order_refund_facts fact JOIN mbox.refunds r
      ON (r.tenant_id,r.store_id,r.id)=(fact.tenant_id,fact.store_id,fact.id)
      WHERE (fact.tenant_id,fact.store_id,fact.order_id,fact.id)=(original.tenant_id,original.store_id,original.id,p_refund)
        AND fact.status='succeeded' AND (r.purpose IS NULL OR r.purpose='return_goods'))
    AND NOT EXISTS(SELECT 1 FROM mbox.order_items item
      WHERE (item.tenant_id,item.store_id,item.order_id)=(original.tenant_id,original.store_id,original.id)
        AND item.status<>'cancelled')
    AND NOT EXISTS(SELECT 1 FROM mbox.order_item_quantity_units unit JOIN mbox.order_items item
      ON (item.tenant_id,item.store_id,item.id)=(unit.tenant_id,unit.store_id,unit.order_item_id)
      LEFT JOIN mbox.item_after_sales_cases held
        ON (held.tenant_id,held.store_id,held.id)=(unit.tenant_id,unit.store_id,unit.held_by_case_id)
      WHERE (item.tenant_id,item.store_id,item.order_id)=(original.tenant_id,original.store_id,original.id)
        AND NOT unit.operationally_stopped AND (unit.production_state<>'unmade'
          OR (unit.held_by_case_id IS NOT NULL AND held.status NOT IN ('rejected','withdrawn'))))
  ON CONFLICT (tenant_id,store_id,idempotency_key) DO NOTHING
$$;
REVOKE ALL ON FUNCTION mbox.record_refund_order_cancellation(uuid,uuid,integer,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mbox.record_refund_order_cancellation(uuid,uuid,integer,integer,integer) TO mbox_runtime;

UPDATE mbox.normalized_schema_metadata SET schema_version='390',updated_at=clock_timestamp() WHERE singleton;
COMMIT;
