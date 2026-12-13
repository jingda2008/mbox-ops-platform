import { describe, expect, it } from 'vitest'
import { assessStoreActivity } from './release-store-activity.js'

const idle = { stores: 1, readOnly: true, activeTables: 0, newOrders: 0,
  recentPayments: 0, olderPayments: 0, processingRefunds: 0 }

describe('store activity release decisions', () => {
  it.each(['rolling', 'schema', 'maintenance'] as const)('%s refuses current payment and refund work', mode => {
    expect(assessStoreActivity(idle, mode).status).toBe('pass')
    const report = assessStoreActivity({ ...idle, recentPayments: 1, processingRefunds: 1 }, mode)
    expect(report.status).toBe('hold')
    expect(report.blockers).toEqual(['payment_in_progress', 'refund_in_progress'])
  })
  it('preserves active tables on regular updates and holds maintenance or unresolved migration work', () => {
    const busy = { ...idle, activeTables: 24, newOrders: 3 }
    expect(assessStoreActivity(busy, 'rolling').status).toBe('pass')
    expect(assessStoreActivity(busy, 'maintenance').blockers).toEqual(['active_tables'])
    expect(assessStoreActivity({ ...busy, olderPayments: 1 }, 'schema').blockers).toEqual(['unresolved_payment'])
  })
  it.each([{ stores: 0 }, { stores: 2 }, { readOnly: false }, { activeTables: -1 },
    { recentPayments: NaN }, { olderPayments: 1.2 }])('rejects invalid activity %j', invalid => {
    expect(() => assessStoreActivity({ ...idle, ...invalid }, 'rolling')).toThrow()
  })
})
