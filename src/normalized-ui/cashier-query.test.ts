import { describe, expect, it } from 'vitest'
import { buildCashierQuery, type CashierQuery } from './cashier-query'
import { RefreshQueue } from './staff-actions/refresh-queue'

const base: CashierQuery = {
  collectionScope: 'workbench', page: 0, query: '', fromDate:'', toDate:'',
  areaId: 'all', paymentState: 'all', activityFilter: 'all',
}
const params = (changes: Partial<CashierQuery> = {}) =>
  Object.fromEntries(buildCashierQuery({...base, ...changes}))

describe('cashier read scope', () => {
  it('preserves the 100 row detail limit and only sends active filters', () => {
    expect(params()).toEqual({limit:'100',collectionScope:'workbench', page:'0'})
    expect(params({collectionScope:'unsettled', page:3, query:'  B 01  ', areaId:'a',
      paymentState:'processing', activityFilter:'requested'})).toEqual({
      limit:'100',collectionScope:'unsettled', page:'3', query:'B 01', areaId:'a',
      paymentState:'processing', activityFilter:'requested',
    })
  })
  it('defaults to current business day only in history without date or search', () => {
    const history = {collectionScope:'history'} as const
    expect(params({...history,query:'   '}).currentDayOnly).toBe('true')
    for (const filter of [{query:'A01'}, {fromDate:'2026-12-12'}, {toDate:'2026-12-13'}]) {
      expect(params({...history,...filter})).not.toHaveProperty('currentDayOnly')
      expect(params({...history,...filter})).toMatchObject(filter)
    }
  })
  it('drops a late first A after B and a new A and separates a confirmed reload', async () => {
    const results:string[] = []
    let release!: () => void
    const blocked = new Promise<void>(resolve => {release=resolve})
    const queue = (key:string, wait?: Promise<void>) => new RefreshQueue(async signal => {
      await wait
      if (!signal.aborted) results.push(key)
    })
    const a = queue('stale A',blocked)
    const pending = a.requestConfirmed()
    await Promise.resolve()
    a.cancel()
    const b = queue('B')
    await b.request()
    b.cancel()
    const current = queue('A')
    // If the first read hasn't started it already includes any confirmed change.
    await Promise.all([current.request(), current.requestConfirmed()])
    expect(results).toEqual(['B','A'])
    const reading = current.request()
    await Promise.resolve()
    await Promise.all([reading, current.request(), current.requestConfirmed()])
    release()
    await expect(pending).rejects.toThrow('读取已中断')
    expect(results).toEqual(['B','A','A','A'])
  })
})
