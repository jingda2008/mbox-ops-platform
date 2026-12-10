import { orderCollectionBalancesSql } from './order-collection-balances-sql.js'
import type { ScopedTransaction } from './transaction-runner.js'
import type { OrderProductionNotice } from '../../src/shared/print-alerts.js'

export async function readOrderProductionNotices(tx: ScopedTransaction, employeeId: string, audience: {
  cashier: boolean; service: boolean; manager: boolean; stations: readonly string[]
}): Promise<OrderProductionNotice[]> {
  if (!audience.cashier && !audience.service && !audience.manager && !audience.stations.length) return []
  const result = await tx.query<OrderProductionNotice & Record<string, unknown>>(`
    WITH originals AS MATERIALIZED (
      SELECT o.*, venue.code AS table_code, $4 OR ($5 AND s.primary_service_employee_id IS NOT DISTINCT FROM $3) AS collect
      FROM mbox.table_sessions s JOIN mbox.tables venue ON (venue.tenant_id,venue.store_id,venue.id)=(s.tenant_id,s.store_id,s.table_id)
      JOIN mbox.orders o ON (o.tenant_id,o.store_id,o.table_session_id)=(s.tenant_id,s.store_id,s.id)
      WHERE s.tenant_id=$1 AND s.store_id=$2 AND s.status IN ('open','closing')
        AND o.status NOT IN ('draft','cancelled') AND o.fulfillment_state<>'cancelled'
        AND ($4 OR $6 OR ($5 AND s.primary_service_employee_id IS NOT DISTINCT FROM $3) OR cardinality($7::text[])>0)
    ), candidates AS (
      SELECT o.*,needs.stations,needs.live,needs.missing,
        needs.live IS NOT NULL AND ($6 OR needs.live && $7) AS may_block,
        needs.missing IS NOT NULL AND ($6 OR needs.missing && $7)
          AND o.updated_at<=now()-interval '90 seconds' AS may_miss,
        o.total_amount_minor=0 AND needs.stations IS NOT NULL AND (o.collect OR $6)
          AND o.updated_at<=now()-interval '90 seconds' AS may_need_proof,
        o.total_amount_minor>0 AND (o.collect OR needs.live && $7) AS may_owe
      FROM originals o CROSS JOIN LATERAL (
        SELECT array_agg(DISTINCT i.fulfillment_station) AS stations,
          array_agg(DISTINCT i.fulfillment_station) FILTER(WHERE k.status IN ('pending','accepted','preparing','ready','failed')) AS live,
          array_agg(DISTINCT i.fulfillment_station) FILTER(WHERE k.id IS NULL AND i.status='submitted') AS missing
        FROM mbox.order_items i LEFT JOIN mbox.kds_tasks k
          ON (k.tenant_id,k.store_id,k.order_item_id,k.station_code)=(i.tenant_id,i.store_id,i.id,i.fulfillment_station)
        WHERE (i.tenant_id,i.store_id,i.order_id)=(o.tenant_id,o.store_id,o.id)
          AND i.fulfillment_station IN ('kitchen','bar') AND i.status NOT IN ('cancelled','delivered')
      ) needs
    ), notice_orders AS MATERIALIZED (
      -- Only discard orders for which every notice is already impossible.
      -- In particular, a collector can still have a balance on a delivered order.
      SELECT * FROM candidates WHERE may_block OR may_miss OR may_need_proof OR may_owe
    ), lookup_orders AS (SELECT id FROM notice_orders), ${orderCollectionBalancesSql('lookup')},
    evidence AS MATERIALIZED (
      SELECT o.*,balance.amount AS due,
        CASE WHEN o.may_block OR o.may_need_proof OR (o.may_owe AND balance.amount>0 AND o.stations IS NOT NULL)
          THEN mbox.order_production_allowed(o.tenant_id,o.store_id,o.id) ELSE false END AS allowed,
        CASE WHEN balance.received_minor>0 AND (o.may_miss OR o.may_need_proof OR (o.may_owe AND balance.amount>0))
          THEN mbox.order_consumption_settled(o.tenant_id,o.store_id,o.id) ELSE false END AS settled
      FROM notice_orders o JOIN collection_balances balance ON balance.id=o.id
    ), issues AS (
      SELECT e.*, CASE
        WHEN may_block AND NOT allowed THEN 'blocked'
        WHEN may_miss AND settled THEN 'missing'
        WHEN may_need_proof AND NOT allowed AND NOT settled THEN 'proof'
        WHEN may_owe AND NOT settled AND due>0 AND (collect OR allowed)
          THEN CASE WHEN stations IS NULL THEN 'balance' WHEN allowed THEN 'tab' ELSE 'collect' END
      END AS issue
      FROM evidence e
    )
    SELECT public_id AS "orderNumber",table_code AS "tableCode",issue,
      CASE WHEN collect AND due>0 AND issue IN ('tab','collect','balance','blocked') THEN
        due::float8 END AS "dueMinor",
      collect AND EXISTS (SELECT 1 FROM mbox.order_payment_facts p
        WHERE (p.tenant_id,p.store_id,p.order_id)=(issues.tenant_id,issues.store_id,issues.id)
          AND p.status IN ('created','pending') AND p.retry_released_at IS NULL) AS "checkPayment",
      ARRAY(SELECT st FROM unnest(CASE WHEN issue='missing' THEN missing ELSE live END) st
        WHERE $6 OR st=ANY($7) ORDER BY st) AS stations
    FROM issues WHERE issue IS NOT NULL
    ORDER BY CASE issue WHEN 'blocked' THEN 0 WHEN 'missing' THEN 1 ELSE 2 END, created_at, id
  `, [tx.scope.tenantId,tx.scope.storeId,employeeId,audience.cashier,audience.service,audience.manager,audience.stations])
  return result.rows
}
