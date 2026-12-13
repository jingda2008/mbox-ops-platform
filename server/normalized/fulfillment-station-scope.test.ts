import { describe, expect, it } from 'vitest'
import { KDS_STATION_SCOPE, resolveFulfillmentAllowedStations } from './fulfillment-query-service.js'

const include = (value: unknown) => ({ key: KDS_STATION_SCOPE, effect: 'include' as const, value })
const exclude = (value: unknown) => ({ ...include(value), effect: 'exclude' as const })

describe('production station visibility', () => {
  it('never grants a station on an absent, unrelated or malformed scope', () => {
    expect(resolveFulfillmentAllowedStations([])).toEqual([])
    expect(resolveFulfillmentAllowedStations([
      { ...include('bar'), key: 'other.scope' }, include(null), include({ stationCodes: 'kitchen' }),
      include(['cashier', '*', 1]), exclude('kitchen'),
    ])).toEqual([])
  })

  it('honors exclusions regardless of the order of roles or duplicated grants', () => {
    const scopes = [exclude('bar'), include({ stationCodes: ['bar', 'kitchen'] }), include(['bar', 'bar'])]
    expect(resolveFulfillmentAllowedStations(scopes)).toEqual(['kitchen'])
    expect(resolveFulfillmentAllowedStations(scopes.reverse())).toEqual(['kitchen'])
    expect(resolveFulfillmentAllowedStations([...scopes, exclude('kitchen')])).toEqual([])
  })

  it('keeps a stable list with both stations and never includes the cashier', () => {
    expect(resolveFulfillmentAllowedStations([include(['kitchen', 'bar']), include('bar'), include('cashier')]))
      .toEqual(['bar', 'kitchen'])
  })
})
