import { describe, expect, it } from 'vitest'
import { estimateMonth } from './daily-profit.js'
import { materialTotals } from './daily-profit-materials.js'

const bill = (name: string, amount: number, category = 'miscellaneous', start = '2026-10-01', end = '2026-10-31') => ({
  name,
  amount: String(amount),
  category,
  start,
  end,
})
const monthly = [
  bill('水电费', 31000),
  bill('酒吧人员工资', 20000000),
  bill('超嗨工资', 310000),
  bill('物业费', 310000),
  bill('房租', 620001, 'rent'),
]
const receipt = { date: '2026-10-05', net: '2000000', noncash: '1000000', fees: null }
function month(bills = monthly, receipts = [receipt]) {
  return estimateMonth('2026-10', '2026-10-06', bills, receipts, new Map(), new Map())
}

describe('daily profit estimates', () => {
  it('keeps missing receipts distinct from net zero and applies monthly costs on incomplete days', () => {
    const report = month(monthly, [receipt, { ...receipt, date: '2026-10-06', net: '0' }])
    expect(report.days).toHaveLength(6)
    expect(report.days[0]).toMatchObject({ net: null, profit: null, venue: 31001 })
    expect(report.days[5]).toMatchObject({ net: 0, venue: 31000 })
    expect(report.days[5]!.profit).toBe(-report.days[5]!.cost)
    expect(report.days[4]).toMatchObject({ band: 0, processing: 3000, reserve: 20000 })
    expect(report.days[4]!.singer).toBeGreaterThan(0)
    expect(report.days[4]!.staff).toBe(report.days[5]!.staff)
    expect(report.days[5]!.band).toBeGreaterThan(0)
  })
  it('does not double count aggregate payroll, purchases, or budgets replaced by bills', () => {
    const report = month([
      ...monthly,
      bill('采购', 200000),
      bill('推广费', 31000),
      bill('员工餐', 31000),
      bill('宿舍', 31000),
    ])
    expect(report.days[4]).toMatchObject({ other: 0, marketing: 1000, living: 2000 })
    expect(report.monthlyBudget).toBe(0)
    const full = estimateMonth('2026-10', '2026-11-01', monthly, [], new Map(), new Map())
    const wages = full.days.reduce((total, row) => total + row.singer + row.band + row.staff, 0)
    expect(Math.abs(wages - 20310000)).toBeLessThan(50)
  })
  it('uses preceding payroll only, withholds incomplete estimates and flags missing costs', () => {
    const next = bill('酒吧人员工资', 21000000, 'personnel', '2026-11-01', '2026-11-30')
    expect(month([next]).days[4]).toMatchObject({ profit: null, missing: ['工资', '房租', '物业', '水电'] })
    const partial = bill('酒吧人员工资', 100000, 'personnel', '2026-10-01', '2026-10-12')
    expect(month([...monthly, partial]).days[4]).toMatchObject({ profit: null, missing: ['工资'] })
    const october = month([...monthly, next])
    expect(october.salaryMonth).toBe('2026-10')
    expect(october.monthlyBudget).toBe(5700000)
    const nov = estimateMonth('2026-11', '2026-11-06', monthly, [], new Map(), new Map())
    expect(nov.salaryMonth).toBe('2026-10')
  })
  it('uses net units by product, reprices implausible frozen costs and discloses imputation', () => {
    const product = { id: 'a', code: 'a', cost: '800', category: 'beer:single', price: 5000 }
    const row = { date: receipt.date, product_id: 'a', historical: '750', quantity: 2 }
    const totals = materialTotals(
      [product, { ...product, id: 'b', cost: null }],
      [row, { ...row, historical: '800000' }, { ...row, historical: null, product_id: 'b', quantity: 1 }],
    )
    expect(totals.get(receipt.date)).toEqual({ materials: 3900, repriced: 1600, imputed: 800 })
  })
})
