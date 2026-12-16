import type { ScopedTransaction } from './transaction-runner.js'

type Product = { id: string; code: string; category: string; cost: string | null; price: number | null }
type Usage = { date: string; product_id: string; historical: string | null; quantity: number }
type Materials = { materials: number; repriced: number; imputed: number }

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  return (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.floor(sorted.length / 2)]!) / 2
}

// Per-unit cost in fen. The old pricing sheet provides this glass cost only when both
// the submission snapshot and the catalogue fail the plausibility check.
const reference = new Map([['5010314302837-GLASS', 3712]])
export function materialTotals(products: Product[], usage: Usage[]) {
  const catalogue = new Map(products.map((p) => [p.id, p]))
  const ratios = new Map<string, number[]>()
  const prices = new Map<string, number[]>()
  for (const p of products) {
    if (!p.price) continue
    const category = p.category.split(':')[0]!
    prices.set(category, [...(prices.get(category) ?? []), p.price])
    const ratio = Number(p.cost) / p.price
    if (ratio >= 0.01 && ratio <= 0.8) ratios.set(p.category, [...(ratios.get(p.category) ?? []), ratio])
  }
  const totals = new Map<string, Materials>()
  for (const row of usage) {
    const p = catalogue.get(row.product_id)
    if (!p) throw new Error('缺少商品成本资料')
    const daily = totals.get(row.date) ?? { materials: 0, repriced: 0, imputed: 0 }
    const current = Number(p.cost),
      historical = Number(row.historical)
    const plausible = (value: number) => value > 0 && (!p.price || (value / p.price >= 0.01 && value / p.price <= 1.2))
    let unit = historical
    if (!plausible(historical) || (current > 0 && (historical / current < 0.2 || historical / current > 4))) {
      if (plausible(current)) {
        unit = current
        daily.repriced += unit * row.quantity
      } else {
        const group = ratios.get(p.category)
        const same = prices.get(p.category.split(':')[0]!)
        const price = p.price ?? (same ? median(same) : 9800)
        const ratio = group
          ? Math.max(0.05, Math.min(0.65, median(group)))
          : p.category.endsWith(':bundle')
            ? 0.25
            : 0.15
        unit = reference.get(p.code) ?? price * ratio
        daily.imputed += unit * row.quantity
      }
    }
    daily.materials += unit * row.quantity
    totals.set(row.date, daily)
  }
  return totals
}

export async function readMaterials(tx: ScopedTransaction, start: string, end: string, current: string) {
  const scope = [tx.scope.tenantId, tx.scope.storeId]
  // Use the same reference prices across months, with at most one year of samples.
  const products = await tx.query<Product>(
    `
    WITH samples AS (
      SELECT DISTINCT i.product_id,o.business_date,i.unit_price_minor,i.cost_source,
        i.total_cost_minor_at_submission/i.quantity,EXISTS(
          SELECT 1 FROM mbox.order_items c WHERE (c.tenant_id,c.store_id,c.parent_order_item_id)=(i.tenant_id,i.store_id,i.id)
        ) AS has_children
      FROM mbox.orders o JOIN mbox.order_items i ON (i.tenant_id,i.store_id,i.order_id)=(o.tenant_id,o.store_id,o.id)
      WHERE o.tenant_id=$1 AND o.store_id=$2 AND o.business_date BETWEEN greatest('2026-09-01'::date,$3::date-364) AND $3::date
        AND o.status NOT IN ('draft','cancelled') AND o.payment_status IN ('paid','partially_refunded','refunded')
        AND i.parent_order_item_id IS NULL AND i.currency='CNY' AND i.unit_price_minor>0
    ), typical AS (
      SELECT product_id,percentile_cont(0.5) WITHIN GROUP (ORDER BY unit_price_minor) AS price FROM samples GROUP BY product_id
    )
    SELECT p.id,p.code,concat(p.category_code,':',p.product_kind) AS category,p.cost_amount_minor::text AS cost,t.price
    FROM mbox.products p LEFT JOIN typical t ON t.product_id=p.id WHERE p.tenant_id=$1 AND p.store_id=$2
  `,
    [...scope, current],
  )
  // A paid line can be closed automatically. Only confirmed unmade returns reduce units.
  const usage = await tx.query<Usage>(
    `
    WITH lines AS (
      SELECT o.business_date,i.id,i.product_id,i.quantity,
        CASE WHEN i.cost_source<>'included_in_parent' THEN i.total_cost_minor_at_submission/i.quantity END AS historical
      FROM mbox.orders o JOIN mbox.order_items i ON (i.tenant_id,i.store_id,i.order_id)=(o.tenant_id,o.store_id,o.id)
      WHERE o.tenant_id=$1 AND o.store_id=$2 AND o.business_date BETWEEN $3::date AND $4::date
        AND o.status NOT IN ('draft','cancelled') AND o.payment_status IN ('paid','partially_refunded','refunded') AND i.currency='CNY'
        AND NOT EXISTS (SELECT 1 FROM mbox.order_items c
          WHERE (c.tenant_id,c.store_id,c.parent_order_item_id)=(i.tenant_id,i.store_id,i.id))
    ), returns AS (
      SELECT m.order_item_id,count(DISTINCT m.quantity_unit_id) units
      FROM mbox.inventory_movements m JOIN lines l ON l.id=m.order_item_id
      WHERE m.tenant_id=$1 AND m.store_id=$2 AND m.movement_type='return'
        AND m.reference_type='quantity_unmade_return' AND m.quantity_delta>0 GROUP BY m.order_item_id
    )
    SELECT business_date::text AS date,product_id,historical::text,
      sum(greatest(0,quantity-coalesce(units,0)))::int AS quantity
    FROM lines l LEFT JOIN returns r ON r.order_item_id=l.id GROUP BY business_date,product_id,historical
  `,
    [...scope, start, end],
  )
  return materialTotals(products.rows, usage.rows)
}
