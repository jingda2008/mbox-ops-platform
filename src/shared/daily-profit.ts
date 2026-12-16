export const firstProfitMonth = '2026-09'

export function canReadDailyProfit(roles: readonly string[], permissions: readonly string[]) {
  return (
    roles.includes('OWNER') &&
    ['commercial.profit.view', 'commercial.cost.view', 'commercial.payroll.view'].every((code) =>
      permissions.includes(code),
    )
  )
}

export interface ProfitDay {
  date: string
  net: number | null
  materials: number
  repriced: number
  imputed: number
  staff: number
  singer: number
  band: number
  venue: number
  benefits: number
  other: number
  marketing: number
  living: number
  processing: number
  reserve: number
  cost: number
  profit: number | null
  missing: string[]
}
export interface DailyProfitReport {
  current: string
  month: string
  asOf: string
  monthlyBudget: number
  salaryMonth: string | null
  days: ProfitDay[]
}
