export const KDS_STATION_SCOPE = 'kds.station_codes'

export type FulfillmentStation = 'bar' | 'kitchen' | 'cashier'

export function resolveFulfillmentAllowedStations(
  scopes: readonly { key: string; effect: 'include' | 'exclude'; value: unknown }[],
): Array<Exclude<FulfillmentStation, 'cashier'>> {
  type PreparatoryStation = Exclude<FulfillmentStation, 'cashier'>
  const relevant = scopes.filter((scope) => scope.key === KDS_STATION_SCOPE)
  const included = new Set<PreparatoryStation>()
  const excluded = new Set<PreparatoryStation>()

  for (const scope of relevant) {
    const target = scope.effect === 'include' ? included : excluded
    for (const station of readStations(scope.value)) target.add(station)
  }

  return [...included].filter((station) => !excluded.has(station)).toSorted()
}

function readStations(value: unknown): Array<Exclude<FulfillmentStation, 'cashier'>> {
  const candidates = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? [value]
      : value !== null && typeof value === 'object' && !Array.isArray(value) && 'stationCodes' in value
        ? value.stationCodes
        : []
  if (!Array.isArray(candidates)) return []
  return candidates.filter((candidate): candidate is Exclude<FulfillmentStation, 'cashier'> => (
    candidate === 'bar' || candidate === 'kitchen'
  ))
}
