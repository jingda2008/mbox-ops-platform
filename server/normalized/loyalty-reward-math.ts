export function bigint(value: string | number, label: string): bigint {
  try {
    const parsed = BigInt(value)
    assertPostgresBigInt(parsed, label)
    return parsed
  } catch {
    throw new RangeError(`${label} is outside the supported integer range`)
  }
}

export function exactRewardSpec(
  numerator: number,
  denominatorMinor: number,
  multiplierNumerator: number,
  multiplierDenominator: number,
): Readonly<{ numeratorPerMinor: bigint; denominator: bigint }> {
  if (![numerator, denominatorMinor, multiplierNumerator, multiplierDenominator]
    .every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new RangeError('Loyalty exact reward policy contains an invalid ratio')
  }
  const numeratorPerMinor = BigInt(numerator) * BigInt(multiplierNumerator)
  const denominator = BigInt(denominatorMinor) * BigInt(multiplierDenominator)
  assertPostgresBigInt(numeratorPerMinor, 'loyalty reward numerator per minor')
  assertPostgresBigInt(denominator, 'loyalty reward denominator')
  return { numeratorPerMinor, denominator }
}

export function roundExact(value: bigint, denominator: bigint, rounding: 'floor' | 'nearest'): bigint {
  if (rounding === 'floor') return floorDiv(value, denominator)
  return floorDiv(value + denominator / 2n, denominator)
}

function floorDiv(value: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError('Loyalty reward denominator must be positive')
  if (value >= 0n) return value / denominator
  return -((-value + denominator - 1n) / denominator)
}

export function leastCommonMultiple(left: bigint, right: bigint): bigint {
  const divisor = greatestCommonDivisor(left, right)
  const result = (left / divisor) * right
  assertPostgresBigInt(result, 'loyalty carry common denominator')
  return result
}

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
  let dividend = left < 0n ? -left : left
  let divisor = right < 0n ? -right : right
  while (divisor !== 0n) [dividend, divisor] = [divisor, dividend % divisor]
  return dividend
}

export function safeRewardInteger(value: bigint, label: string): number {
  const numeric = Number(value)
  if (!Number.isSafeInteger(numeric) || Math.abs(numeric) > 2_000_000_000) {
    throw new RangeError(`${label} is outside the supported range`)
  }
  return numeric
}

export function assertPostgresBigInt(value: bigint, label: string): void {
  if (value < -9_223_372_036_854_775_808n || value > 9_223_372_036_854_775_807n) {
    throw new RangeError(`${label} is outside the PostgreSQL bigint range`)
  }
}
