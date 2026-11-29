import type { BarTicketRecord } from '../../src/shared/bar-ticket-history.js'
import type { ScopedTransaction } from './transaction-runner.js'

// Read from original ticket lines. Old jobs have no per-line ID. When several
// lines have the same product name, verify their aggregate against live tasks;
// any stopped or held matching portion makes the whole immutable copy unsafe.
export const barOriginalOrCopySql = `job.station_code='bar' AND job.source_type='kds'
  AND coalesce(job.print_snapshot->>'kind','bar_production')='bar_production'
  AND job.print_snapshot->'test' IS DISTINCT FROM 'true'::jsonb`

const linesSql = `CASE WHEN jsonb_typeof(job.print_snapshot->'lines')='array'
  THEN job.print_snapshot->'lines' ELSE '[]'::jsonb END`

const barCopyAllowedSql = `job.print_snapshot->>'kind' IS NOT DISTINCT FROM 'bar_production'
  AND job.print_snapshot->>'schemaVersion' IS NOT DISTINCT FROM '1'
  AND jsonb_array_length(${linesSql}) > 0 AND (EXISTS (
  SELECT 1 FROM mbox.outbox_messages source
  JOIN mbox.orders ord ON (ord.tenant_id,ord.store_id,ord.id)=(source.tenant_id,source.store_id,source.aggregate_id)
  JOIN mbox.table_sessions session ON (session.tenant_id,session.store_id,session.id)=(ord.tenant_id,ord.store_id,ord.table_session_id)
  WHERE (source.tenant_id,source.store_id,source.id)=(job.tenant_id,job.store_id,job.source_outbox_message_id)
    AND source.aggregate_type='order' AND ord.public_id=job.print_snapshot->>'ticketReference'
    AND session.closed_at IS NULL AND mbox.order_production_allowed(ord.tenant_id,ord.store_id,ord.id)
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(${linesSql}) AS line(value)
      LEFT JOIN LATERAL (
        SELECT sum(item.quantity) AS quantity,
          bool_and(item.status NOT IN ('cancelled','delivered','ready') AND task.id IS NOT NULL
            AND task.status IN ('pending','accepted','preparing') AND task.quantity=item.quantity
            AND NOT EXISTS (SELECT 1 FROM mbox.order_item_quantity_units unit
              WHERE (unit.tenant_id,unit.store_id,unit.order_item_id)=(item.tenant_id,item.store_id,item.id)
                AND (unit.held_by_case_id IS NOT NULL OR unit.operationally_stopped
                  OR unit.production_state IN ('ready','delivered') OR EXISTS
                    (SELECT 1 FROM mbox.quantity_remake_units remake
                      WHERE (remake.tenant_id,remake.store_id,remake.unit_id)=(unit.tenant_id,unit.store_id,unit.id))
                  OR EXISTS (SELECT 1 FROM mbox.item_after_sales_case_units selected JOIN mbox.item_after_sales_events event
                    ON (event.tenant_id,event.store_id,event.case_id)=(selected.tenant_id,selected.store_id,selected.case_id)
                    WHERE (selected.tenant_id,selected.store_id,selected.unit_id)=(unit.tenant_id,unit.store_id,unit.id)
                      AND event.event_type='operating.resume')))) AS active
        FROM mbox.order_items item LEFT JOIN mbox.kds_tasks task
          ON (task.tenant_id,task.store_id,task.order_item_id)=(item.tenant_id,item.store_id,item.id)
          AND task.station_code='bar' AND task.remake_of_task_id IS NULL
        WHERE (item.tenant_id,item.store_id,item.order_id)=(ord.tenant_id,ord.store_id,ord.id)
          AND item.fulfillment_station='bar' AND coalesce(item.product_snapshot->>'productKind','single')<>'bundle'
          AND item.product_snapshot->>'name'=line.value->>'name'
      ) live ON true
      GROUP BY line.value->>'name',live.active,live.quantity
      HAVING live.active IS DISTINCT FROM true OR NOT bool_and(coalesce(line.value->>'quantity','') ~ '^[1-9][0-9]{0,2}$')
        OR live.quantity IS DISTINCT FROM sum(CASE WHEN line.value->>'quantity' ~ '^[1-9][0-9]{0,2}$' THEN (line.value->>'quantity')::int END)
    )
) OR EXISTS (
  SELECT 1 FROM mbox.print_source_jobs source JOIN mbox.activity_service_lines line
    ON (line.tenant_id,line.store_id,line.id)=(source.tenant_id,source.store_id,source.aggregate_id)
  WHERE (source.tenant_id,source.store_id,source.source_outbox_message_id)=(job.tenant_id,job.store_id,job.source_outbox_message_id)
    AND source.ticket_kind='activity_production' AND line.id::text=job.print_snapshot->>'ticketReference'
    AND line.station_code='bar' AND NOT line.held AND line.status<>'cancelled'
    AND line.ready_quantity=0 AND line.taken_quantity=0 AND line.stopped_quantity=0 AND line.quantity>0
    AND job.print_snapshot#>>'{lines,0,name}'=line.product_snapshot->>'name'
    AND jsonb_array_length(${linesSql})=1
    AND (job.print_snapshot#>>'{lines,0,quantity}')=line.quantity::text
))`

export const barCopyDispatchSql = `CASE
  WHEN job.reprint_of_job_id IS NOT NULL AND (${barOriginalOrCopySql}) THEN (${barCopyAllowedSql})
  ELSE true END`

// Finalize only copies still waiting for dispatch. A copy already leased to the
// printer must retain its real acknowledgement or ambiguous result.
export function retireUnsafeBarCopiesSql(delivery: 'bridge' | 'cloud') {
  return `unsafe_bar_copies AS (
    SELECT job.id,job.status FROM mbox.print_jobs job
    WHERE job.tenant_id=$1 AND job.store_id=$2 AND job.reprint_of_job_id IS NOT NULL
      AND ${delivery==='bridge' ? "job.delivery_mode='bridge_pull' AND job.print_bridge_id=$3" : "job.delivery_mode='cloud_adapter'"}
      AND job.status IN ('pending','failed') AND (${barOriginalOrCopySql})
      AND NOT (${barCopyAllowedSql})
    ORDER BY job.created_at,job.id LIMIT 50 FOR UPDATE OF job SKIP LOCKED
  ), retired_bar_copies AS (
    UPDATE mbox.print_jobs job SET status='cancelled',cancelled_at=clock_timestamp(),last_error_code='bar_copy_source_changed'
    FROM unsafe_bar_copies unsafe WHERE job.id=unsafe.id RETURNING job.id,unsafe.status AS previous
  ), retired_bar_events AS (
    INSERT INTO mbox.print_job_events(tenant_id,store_id,print_job_id,event_type,from_status,to_status,actor_type,failure_code)
    SELECT $1,$2,id,'cancelled',previous,'cancelled','system','bar_copy_source_changed' FROM retired_bar_copies
  )`
}

export async function barTicketHistory(tx: ScopedTransaction, filter: {day: string; table: string} | {id: string}) {
  const byId = 'id' in filter
  // Use the date saved on the original. Pre-schema tickets fall back to the
  // order or the store business-day cutoff and remain available for lookup.
  const result = await tx.query<BarTicketRecord>(`
    SELECT job.id,coalesce(job.print_snapshot->>'ticketReference',job.source_reference) AS reference,
      job.print_snapshot->>'tableCode' AS "originalTable",venue.code AS "currentTable",
      job.created_at AS "createdAt",job.status,job.last_error_code AS "failureCode",
      CASE WHEN jsonb_typeof(job.print_snapshot->'lines')='array' THEN
        (SELECT coalesce(jsonb_agg(jsonb_build_object('name',l->>'name','quantity',l->>'quantity','note',l->>'note') ORDER BY n),'[]')
         FROM jsonb_array_elements(job.print_snapshot->'lines') WITH ORDINALITY x(l,n))
        WHEN job.print_snapshot ? 'productName' THEN jsonb_build_array(jsonb_build_object('name',job.print_snapshot->>'productName','quantity',job.print_snapshot->>'quantity'))
        ELSE '[]'::jsonb END AS lines,
      coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'status',c.status,'failureCode',c.last_error_code) ORDER BY c.created_at,c.id)
        FROM mbox.print_jobs c WHERE (c.tenant_id,c.store_id,c.reprint_of_job_id)=(job.tenant_id,job.store_id,job.id)),'[]') AS copies,
      CASE WHEN job.status='failed' THEN '原票等待自动重试，不能补打'
        WHEN job.status NOT IN ('printed','dead') THEN '原票在途或已取消'
        WHEN job.print_snapshot->>'kind' IS DISTINCT FROM 'bar_production' OR job.print_snapshot->>'schemaVersion' IS DISTINCT FROM '1' OR jsonb_typeof(job.print_snapshot->'lines') IS DISTINCT FROM 'array'
          THEN '旧票缺少可验证的原始票面'
        WHEN jsonb_array_length(job.print_snapshot->'lines')=0 OR NOT (${barCopyAllowedSql})
          THEN '原桌已结束、酒品状态已变更或无法核对原数量'
        ELSE NULL END AS "blockReason"
    FROM mbox.print_jobs job JOIN mbox.outbox_messages source ON source.id=job.source_outbox_message_id
    LEFT JOIN mbox.orders ord ON source.aggregate_type='order' AND ord.id=source.aggregate_id
    LEFT JOIN mbox.table_sessions session ON session.id=ord.table_session_id
    LEFT JOIN mbox.tables venue ON venue.id=session.table_id
    JOIN mbox.stores store ON store.id=job.store_id
    WHERE job.tenant_id=$1 AND job.store_id=$2 AND job.reprint_of_job_id IS NULL
      AND job.station_code='bar' AND job.source_type='kds'
      AND coalesce(job.print_snapshot->>'kind','bar_production')='bar_production'
      AND job.print_snapshot->'test' IS DISTINCT FROM 'true'::jsonb
      AND ${byId ? 'job.id=$3' : `coalesce(job.print_snapshot->>'businessDate',ord.business_date::text,
        ((job.created_at AT TIME ZONE store.timezone)-store.business_day_cutoff)::date::text)=$3
        AND (upper(job.print_snapshot->>'tableCode')=$4 OR upper(venue.code)=$4 OR EXISTS (
          SELECT 1 FROM mbox.table_customer_movement_events move WHERE move.source_table_session_id=session.id
            AND move.movement_kind='whole_table_transfer' AND move.tenant_id=job.tenant_id AND move.store_id=job.store_id
            AND $4 IN(upper(move.source_table_code_snapshot),upper(move.target_table_code_snapshot))))`}
    ORDER BY job.created_at DESC,job.id`, [tx.scope.tenantId,tx.scope.storeId,...(byId?[filter.id]:[filter.day,filter.table.toUpperCase()])])
  return result.rows
}
