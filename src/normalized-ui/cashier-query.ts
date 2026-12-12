export type CashierScope = 'workbench' | 'unsettled' | 'history'

export interface CashierQuery {
  collectionScope: CashierScope
  page: number
  query: string
  fromDate: string
  toDate: string
  areaId: string
  paymentState: 'all' | 'unpaid' | 'processing' | 'completed' | 'refunded'
  activityFilter: string
}

// Page size applies only to the detail list. Activity totals have a separate read.
export function buildCashierQuery(filters: CashierQuery) {
  const { collectionScope, page, fromDate, toDate, areaId, paymentState, activityFilter } = filters
  const query = filters.query.trim()
  const search = new URLSearchParams({ limit: '100', collectionScope, page: String(page) })
  if (fromDate) search.set('fromDate', fromDate)
  if (toDate) search.set('toDate', toDate)
  if (collectionScope === 'history' && !fromDate && !toDate && !query) search.set('currentDayOnly', 'true')
  if (query) search.set('query', query)
  if (areaId !== 'all') search.set('areaId', areaId)
  if (paymentState !== 'all') search.set('paymentState', paymentState)
  if (activityFilter !== 'all') search.set('activityFilter', activityFilter)
  return search
}
