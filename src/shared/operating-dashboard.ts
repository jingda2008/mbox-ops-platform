export interface OperatingDashboardMetric {
  incomeMinor: number
  totalCostMinor: number
  operatingProfitMinor: number
  actualReceiptsMinor: number
  successfulRefundsMinor: number
  actualNetReceiptsMinor: number
  periodOutstandingMinor: number
  currentAllOutstandingMinor: number
  validOrderCount: number
  paidOrderCount: number
}

export interface OperatingDashboardTrend {
  businessDate: string
  label: string
  incomeMinor: number
  costMinor: number
  actualNetReceiptsMinor: number
  provisional: boolean
}

export interface OperatingDashboardBreakdown {
  code: string
  label: string
  amountMinor: number
  count: number
  missingCount: number
}

export interface OperatingDashboardSource {
  id: string
  kind: 'income' | 'cost' | 'receipt' | 'refund' | 'outstanding'
  category: string
  sourceType: string
  publicId: string
  label: string
  businessDate: string | null
  occurredAt: string
  amountMinor: number | null
  originalAmountMinor?: number
  missingCount: number
}

/** No customer contact, employee payroll identity or raw provider payload. */
export interface OperatingDashboardProjection {
  printAccess?: { allowed: boolean; reason: string | null }
  dashboard: OperatingDashboardMetric
  trend: OperatingDashboardTrend[]
  incomeBreakdown: OperatingDashboardBreakdown[]
  costBreakdown: OperatingDashboardBreakdown[]
  coverage: string[]
  currentBusinessDate: string
  effectiveEndDate: string
  requestedEndDate: string
  incomeBasis: 'purchase_business_date'
  missingSaleMovementCostCount?: number
  knownMissingCostCount: number
  unassignedIncomeCount: number
  unreconciledActivityPaymentsMinor: number
  sources: { rows: OperatingDashboardSource[]; page: number; pageSize: number; total: number; hasMore: boolean }
}

export interface OperatingDashboardSourceQuery {
  kind?: OperatingDashboardSource['kind']
  category?: string
  page?: number
  /** Server authorization only; never read from HTTP query input. */
  includeCostDetails?: boolean
}

/** Standard methodology; any other server note may describe an actual reconciliation gap. */
export const operatingReportMethodology: readonly string[] = [
  '财务补录收入和成本按所填营业日计入经营利润。实际收退款另按支付对账流水统计。',
  '经营收入按原订单和活动购买营业日归属；成功退款回原购买期间，实际净收按收退款发生日。',
  '主屏经营收入与手续费成本分列；实际净收不扣手续费和其他调整，未分类调整需核对。',
  '现金结余按对账营业日和成本付款日计算；它不是会计利润。',
  '经营利润按订单冻结商品成本、单独损耗成本和费用服务期分摊计算；库存采购付款不会与商品成本重复扣除。',
  '尚未录入系统的未知成本无法被量化，报告不能替代月末财务关账。',
]
