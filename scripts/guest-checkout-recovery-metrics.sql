-- psql -X -v tenant_id=<uuid> -v store_id=<uuid> -v day=YYYY-MM-DD -f scripts/guest-checkout-recovery-metrics.sql
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='15s';
SELECT set_config('app.tenant_id',(:'tenant_id'::uuid)::text,true) AS tenant_scope,
       set_config('app.store_id',(:'store_id'::uuid)::text,true) AS store_scope
\gset

WITH business_window AS (
  SELECT tenant_id,id,
    (:'day'::date + business_day_cutoff) AT TIME ZONE timezone AS starts_at,
    ((:'day'::date + 1) + business_day_cutoff) AT TIME ZONE timezone AS ends_at
  FROM mbox.stores WHERE (tenant_id,id)=(mbox.current_tenant_id(),mbox.current_store_id())
), orders AS MATERIALIZED (
  SELECT o.* FROM business_window w JOIN mbox.orders o ON (o.tenant_id,o.store_id)=(w.tenant_id,w.id)
  WHERE o.channel='guest_qr' AND o.created_at>=w.starts_at AND o.created_at<w.ends_at
), results AS (
  SELECT o.id,o.table_session_id,o.status, failure.at AS rejected_at,failure.attempts,
    recovery.at AS collected_at, handoff.at AS handoff_at, o.fulfillment_activated_at AS released_at,
    printed.at AS accepted_at
  FROM orders o
  LEFT JOIN LATERAL (
    SELECT min(a.updated_at) AS at,count(*) AS attempts
    FROM mbox.order_payment_facts p JOIN mbox.payment_provider_actions a
      ON (a.tenant_id,a.store_id,a.payment_id)=(p.tenant_id,p.store_id,p.id)
    WHERE (p.tenant_id,p.store_id,p.order_id)=(o.tenant_id,o.store_id,o.id)
      AND starts_with(a.last_error_code,'POSTAR_CREATE_JSAPI_IP_RISK_REJECTED')
  ) failure ON true
  LEFT JOIN LATERAL (
    SELECT min(p.succeeded_at) AS at FROM mbox.order_payment_facts p
    WHERE (p.tenant_id,p.store_id,p.order_id)=(o.tenant_id,o.store_id,o.id)
      AND p.status IN ('succeeded','partially_refunded','refunded') AND p.succeeded_at>=failure.at
  ) recovery ON failure.at IS NOT NULL
  LEFT JOIN LATERAL (
    SELECT min(t.created_at) AS at FROM mbox.service_tasks t
    WHERE (t.tenant_id,t.store_id,t.table_session_id)=(o.tenant_id,o.store_id,o.table_session_id)
      AND t.task_type='guest.payment_handoff' AND t.request_snapshot->>'orderId'=o.id::text
  ) handoff ON failure.at IS NOT NULL
  LEFT JOIN LATERAL (
    SELECT CASE WHEN bool_and(j.status='printed') THEN max(j.printed_at) END AS at
    FROM mbox.print_jobs j WHERE (j.tenant_id,j.store_id)=(o.tenant_id,o.store_id)
      AND j.print_snapshot->>'kind' IN ('bar_production','kitchen_production')
      AND j.print_snapshot->>'ticketReference'=o.public_id AND j.reprint_of_job_id IS NULL
  ) printed ON true
)
SELECT count(*) AS guest_orders, count(rejected_at) AS network_rejected_orders,
  coalesce(sum(attempts),0) AS rejected_attempts,
  round(100.0*count(rejected_at)/nullif(count(*),0),1) AS rejected_order_percent,
  count(DISTINCT table_session_id) FILTER(WHERE rejected_at IS NOT NULL) AS affected_table_sessions,
  count(handoff_at) AS handoff_orders,count(collected_at) AS recovered_on_original,
  count(*) FILTER(WHERE rejected_at IS NOT NULL AND status='cancelled') AS cancelled_originals,
  percentile_disc(.5) WITHIN GROUP(ORDER BY collected_at-rejected_at) AS median_original_recovery,
  count(*) FILTER(WHERE accepted_at>=released_at) AS orders_with_complete_queue_receipts,
  percentile_disc(.95) WITHIN GROUP(ORDER BY accepted_at-released_at) FILTER(WHERE accepted_at>=released_at) AS p95_release_to_last_queue_receipt
FROM results HAVING EXISTS (SELECT 1 FROM business_window);
ROLLBACK;
