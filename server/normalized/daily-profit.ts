import type { DailyProfitReport, ProfitDay } from '../../src/shared/daily-profit.js'
import { dailySupplementalCosts } from './operating-dashboard-query.js'
import { readMaterials } from './daily-profit-materials.js'
import { profitPeriodRange } from './profit-query-service.js'
import type { ScopedTransaction } from './transaction-runner.js'

type Bill = { name: string; category: string; start: string; end: string; amount: string }
type Receipt = { date: string; net: string | null; noncash: string; fees: string | null }
const dayNumber = (date: string) => Date.parse(date + 'T00:00:00Z') / 86400000
const monday = (date: string) => new Date(date + 'T00:00:00Z').getUTCDay() === 1
const integer = (value: number) => {
  if (!Number.isSafeInteger(value)) throw new Error('经营金额超出范围')
  return value
}

// One copy of each expense, by service period. Replacement rows supersede
// corrected bills in the SQL below. The split preserves every fen of a bill.
function allocation(bill: Bill, date: string) {
  const amount = integer(Number(bill.amount))
  const days = dayNumber(bill.end) - dayNumber(bill.start) + 1
  return Math.floor(amount / days) + Number(dayNumber(date) - dayNumber(bill.start) < amount % days)
}

function classify({ name, category }: Bill) {
  if (/酒吧人员工资/.test(name)) return 'salary'
  if (/超嗨工资/.test(name)) return 'extra'
  if (/水果|红酒|酒水|采购|^成本$/.test(name)) return 'purchase'
  if (category === 'rent') return 'rent'
  if (/物业/.test(name)) return 'property'
  if (/水电/.test(name)) return 'utilities'
  if (/社保/.test(name)) return 'social'
  if (/公积金/.test(name)) return 'housing'
  if (/保费.*服务|商保.*服务/.test(name)) return 'insurance'
  if (/演出报备/.test(name)) return 'filing'
  if (/灭虫/.test(name)) return 'pest'
  if (category === 'marketing' || /营销|推广/.test(name)) return 'marketing'
  if (/宿舍/.test(name)) return 'dorm'
  if (/员工餐/.test(name)) return 'meals'
  if (/手续费/.test(name)) return 'processing'
  if (/税费/.test(name)) return 'tax'
  return 'other'
}
type Kind = ReturnType<typeof classify>

export function estimateMonth(
  month: string,
  current: string,
  bills: Bill[],
  receipts: Receipt[],
  materials: Awaited<ReturnType<typeof readMaterials>>,
  supplement: Awaited<ReturnType<typeof dailySupplementalCosts>>,
): DailyProfitReport {
  const count = Number(profitPeriodRange('month', month + '-01').endDate.slice(-2))
  const dates = Array.from({ length: count }, (_, i) => month + '-' + String(i + 1).padStart(2, '0'))
  const bandDays = dates.filter((date) => !monday(date)).length
  const entries = bills.map((bill) => ({ bill, kind: classify(bill) }) as const).filter((x) => x.kind !== 'purchase')
  // Only full-month invoices qualify as substitute monthly budgets.
  function latest(kind: Kind) {
    const totals = new Map<string, number>()
    for (const { bill, kind: key } of entries) {
      const m = bill.start.slice(0, 7)
      if (
        key !== kind ||
        m > month ||
        bill.start !== m + '-01' ||
        bill.end !== profitPeriodRange('month', bill.start).endDate
      )
        continue
      totals.set(m, (totals.get(m) ?? 0) + integer(Number(bill.amount)))
    }
    const key = [...totals.keys()].sort().at(-1)
    return key ? { month: key, value: totals.get(key)! } : null
  }
  const salary = latest('salary')
  const partialPayroll = entries.some(
    ({ kind, bill }) =>
      (kind === 'salary' || kind === 'extra') &&
      bill.start <= dates.at(-1)! &&
      bill.end >= dates[0]! &&
      (bill.start !== dates[0] || bill.end !== dates.at(-1)),
  )
  const budget = {
    extra: latest('extra'),
    utilities: latest('utilities'),
    social: latest('social'),
    housing: latest('housing'),
    insurance: latest('insurance'),
    filing: latest('filing'),
    pest: latest('pest'),
  }
  // Historical planning assumption, not an employee rate. Never exceed the total payroll.
  const staff = Math.min(8_370_000, salary?.value ?? 0)
  const performers = (salary?.value ?? 0) - staff
  const payments = new Map(receipts.map((r) => [r.date, r]))
  const planning = { marketing: 4_000_000, dorm: 1_100_000, meals: 600_000 }
  const assumed = new Set<keyof typeof planning>()
  const days = dates
    .filter((date) => date <= current)
    .map((date): ProfitDay => {
      const posted: Partial<Record<Kind, number>> = {}
      for (const { bill, kind } of entries) {
        if (date < bill.start || date > bill.end) continue
        posted[kind] = (posted[kind] ?? 0) + allocation(bill, date)
      }
      function planned(kind: keyof typeof planning) {
        if (posted[kind] !== undefined) return posted[kind]
        assumed.add(kind)
        return planning[kind] / count
      }
      const fallback = (kind: keyof typeof budget, defaultMonthly = 0) =>
        posted[kind] ?? (budget[kind]?.value ?? defaultMonthly) / count
      const receipt = payments.get(date)
      const net = receipt?.net == null ? null : integer(Number(receipt.net))
      const goods = materials.get(date)
      const added = supplement.get(date)
      const missing: string[] = []
      if (!salary || partialPayroll) missing.push('工资')
      if (posted.rent === undefined) missing.push('房租')
      if (posted.property === undefined) missing.push('物业')
      if (posted.utilities === undefined && !budget.utilities) missing.push('水电')
      if (added?.missing) missing.push('活动或损耗成本')
      const costs = {
        materials: Math.round(goods?.materials ?? 0),
        staff: Math.round(staff / count + (budget.extra?.value ?? 0) / count),
        singer: Math.round((performers * 53750) / 125750 / count),
        band: monday(date) ? 0 : Math.round((performers * 72000) / 125750 / bandDays),
        venue: Math.round((posted.rent ?? 0) + (posted.property ?? 0) + fallback('utilities')),
        benefits: Math.round(fallback('social') + fallback('housing') + fallback('insurance', 208872)),
        other: Math.round((posted.other ?? 0) + Number(added?.amount ?? 0) + fallback('filing') + fallback('pest')),
        marketing: Math.round(planned('marketing')),
        living: Math.round(planned('dorm') + planned('meals')),
        processing:
          posted.processing ??
          (receipt?.fees != null
            ? Number(receipt.fees)
            : Math.round(integer(Math.max(0, Number(receipt?.noncash ?? 0)) * 3) / 1000)),
        reserve: posted.tax ?? Math.round(Math.max(0, net ?? 0) * 0.01),
      }
      const cost = integer(Object.values(costs).reduce((sum, value) => sum + integer(value), 0))
      return {
        date,
        net,
        ...costs,
        cost,
        missing,
        repriced: Math.round(goods?.repriced ?? 0),
        imputed: Math.round(goods?.imputed ?? 0),
        profit: net === null || missing.length ? null : integer(net - cost),
      }
    })
  const monthlyBudget = [...assumed].reduce((sum, kind) => sum + planning[kind], 0)
  return { month, current, days, monthlyBudget, salaryMonth: salary?.month ?? null, asOf: new Date().toISOString() }
}

export async function readDailyProfit(tx: ScopedTransaction, month: string, current: string) {
  const { startDate: start, endDate } = profitPeriodRange('month', month + '-01')
  const end = current < endDate ? current : endDate
  const args = [tx.scope.tenantId, tx.scope.storeId, start, end]
  await tx.query("SET LOCAL statement_timeout='12s'")
  const receipts = await tx.query<Receipt>(
    `
    SELECT business_date::text AS date,sum(amount_minor) FILTER(WHERE entry_type IN ('payment','refund'))::text AS net,
      coalesce(sum(amount_minor) FILTER(WHERE entry_type IN ('payment','refund') AND provider<>'cash'),0)::text AS noncash,
      (-sum(amount_minor) FILTER(WHERE entry_type='fee'))::text AS fees
    FROM mbox.reconciliation_entries
    WHERE tenant_id=$1 AND store_id=$2 AND currency='CNY' AND business_date BETWEEN $3::date AND $4::date
    GROUP BY business_date
  `,
    args,
  )
  const bills = await tx.query<Bill>(
    `
    SELECT coalesce(c.display_name,c.category) AS name,c.category,c.service_start_date::text AS start,
      c.service_end_date::text AS end,c.gross_amount_minor::text AS amount
    FROM mbox.operating_cost_entries c
    WHERE c.tenant_id=$1 AND c.store_id=$2 AND c.currency='CNY'
      AND c.service_start_date<=$4::date AND c.service_end_date>=greatest('2026-09-01'::date,($3::date-interval '12 months')::date)
      AND c.category<>'beverage_purchase' AND c.source_type<>'inventory_purchase'
      AND NOT EXISTS(SELECT 1 FROM mbox.operating_cost_entries x
        WHERE (x.tenant_id,x.store_id,x.corrects_cost_entry_id)=(c.tenant_id,c.store_id,c.id))
  `,
    args,
  )
  const materials = await readMaterials(tx, start, end, current)
  const supplemental = await dailySupplementalCosts(tx, start, end)
  return estimateMonth(month, current, bills.rows, receipts.rows, materials, supplemental)
}
