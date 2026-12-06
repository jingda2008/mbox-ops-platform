import {carryoverDebtSql} from './carryover-debt.js'
import { orderCollectionDueSql } from './order-collection-sql.js'

/**
 * Tenant/store are $1/$2. A lookup may restrict facts to the complete matching
 * order set, or a proven first history page ($17). Neither introduces a date cutoff.
 * Ordinary unadjusted sales use the invoice minus captured receipts. Exceptional
 * orders retain the collection authority, including refund-purpose and carryover rules.
 * Materialize once so filtering, sorting and totals cannot repeat that work.
 */
export function orderCollectionBalancesSql(scope: 'store' | 'historyPage' | 'lookup') {
  const scopeFilter = scope === 'historyPage' ? '=ANY($17::uuid[])'
    : scope === 'lookup' ? ' IN (SELECT id FROM lookup_orders)' : ''
  const factScope = scopeFilter ? 'AND order_id' + scopeFilter : ''
  const orderScope = scopeFilter ? 'AND o.id' + scopeFilter : ''
  return `
  collection_receipts AS (
    SELECT order_id,sum(amount_minor) amount FROM mbox.order_payment_facts
    WHERE tenant_id=$1 AND store_id=$2 AND status IN('succeeded','partially_refunded','refunded') ${factScope} GROUP BY order_id
  ), collection_refunds AS (
    SELECT order_id,sum(amount_minor) amount FROM mbox.order_refund_facts
    WHERE tenant_id=$1 AND store_id=$2 AND status='succeeded' ${factScope} GROUP BY order_id
  ), collection_adjustments AS (
    SELECT order_id,sum(amount_minor) amount,count(*) adjustment_count FROM mbox.item_receivable_adjustment_facts
    WHERE tenant_id=$1 AND store_id=$2 ${factScope} GROUP BY order_id
  ), collection_delivered AS (
    SELECT order_id,sum(total_amount_minor) amount FROM mbox.order_items
    WHERE tenant_id=$1 AND store_id=$2 AND status='delivered' ${factScope} GROUP BY order_id
  ), revised_orders AS (
    SELECT order_id FROM mbox.ticket_dining_collections WHERE tenant_id=$1 AND store_id=$2 ${factScope}
    UNION SELECT order_id FROM mbox.tab_points_requests WHERE tenant_id=$1 AND store_id=$2 AND state='applied' ${factScope}
  ), collection_balances AS MATERIALIZED (
    SELECT o.*,o.total_amount_minor AS original_minor,COALESCE(p.amount,0)::bigint AS received_minor,
      COALESCE(r.amount,0)::bigint AS refunded_minor,
      CASE WHEN revised.order_id IS NOT NULL OR debt.eligibility='confirmed' THEN mbox.order_financial_receivable_amount(o.tenant_id,o.store_id,o.id)
        ELSE (o.total_amount_minor-COALESCE(a.amount,0))::bigint END AS effective_minor,
      debt.eligibility AS carryover_eligibility,
      COALESCE(d.amount,0)::bigint AS delivered_minor,
      COALESCE(a.adjustment_count,0)::bigint AS adjustment_count,
      CASE WHEN revised.order_id IS NOT NULL OR debt.order_id IS NOT NULL THEN ${orderCollectionDueSql('o')} WHEN (CASE WHEN o.status='cancelled' THEN COALESCE(d.amount,0)
        ELSE o.total_amount_minor-COALESCE(a.amount,0) END)
        -COALESCE(p.amount,0)+COALESCE(r.amount,0)>0
        THEN CASE WHEN o.status<>'cancelled' AND a.order_id IS NULL AND r.order_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM mbox.order_settlement_exception_events e
            WHERE (e.tenant_id,e.store_id,e.order_id)=(o.tenant_id,o.store_id,o.id))
          THEN (o.total_amount_minor-COALESCE(p.amount,0))::bigint
          ELSE ${orderCollectionDueSql('o')} END ELSE 0 END AS amount
    FROM mbox.orders o
    LEFT JOIN revised_orders revised ON revised.order_id=o.id
    LEFT JOIN collection_receipts p ON p.order_id=o.id
    LEFT JOIN collection_refunds r ON r.order_id=o.id
    LEFT JOIN collection_adjustments a ON a.order_id=o.id
    LEFT JOIN collection_delivered d ON d.order_id=o.id
    LEFT JOIN mbox.order_carryover_debts debt ON (debt.tenant_id,debt.store_id,debt.order_id)=(o.tenant_id,o.store_id,o.id)
    WHERE o.tenant_id=$1 AND o.store_id=$2 AND o.status<>'draft' ${orderScope}
  )`
}

export const orderCollectionBalancesCtesSql = orderCollectionBalancesSql('store')

/** The order alias must read from collection_balances, preserving its scope. */
export function bulkOrderNeedsCollectionSql(order: string): string {
  if (!/^[a-z_]+$/.test(order)) throw new TypeError('Invalid order SQL alias')
  return `((${order}.status NOT IN ('draft','cancelled') OR ${carryoverDebtSql(order)}) AND ${order}.amount>0)`
}

/** Every adjusted order retains its existing signal authority, including legacy views. */
export function bulkOrderFinancialAttentionSql(order: string): string {
  if (!/^[a-z_]+$/.test(order)) throw new TypeError('Invalid order SQL alias')
  return `(CASE WHEN ${order}.adjustment_count>0 OR ${order}.received_minor>CASE WHEN ${order}.status='cancelled' THEN 0 ELSE ${order}.original_minor END
    THEN EXISTS(SELECT 1 FROM mbox.payment_financial_monitoring_signals signal
      WHERE signal.tenant_id=${order}.tenant_id AND signal.store_id=${order}.store_id AND signal.subject_id=${order}.id
        AND signal.signal IN ('order_overcollected','cancelled_order_captured')) ELSE false END)`
}
