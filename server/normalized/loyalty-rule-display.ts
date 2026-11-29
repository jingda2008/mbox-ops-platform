/** Cash value in fen used by checkout quotes and by customer-facing rule text. */
export const checkoutPointValueMinor = 100

export function loyaltyRuleDisplay(policy: {
  pointsNumerator: number
  pointsDenominatorMinor: number
  pointsRoundingScope: string
  redemptionPaused?: boolean
  cashRedemptionEnabled: boolean
}) {
  const perOrder = policy.pointsRoundingScope === 'order' && policy.pointsDenominatorMinor > 0 && policy.pointsNumerator > 0
  const redemptionEnabled = policy.cashRedemptionEnabled && !policy.redemptionPaused && perOrder
  return {
    earning: perOrder ? `可攒分的餐品和酒水，单笔实付每满 ${policy.pointsDenominatorMinor / 100} 元攒 ${policy.pointsNumerator} 分。` : null,
    basis: perOrder ? '只计微信、现金等实付金额，优惠减免和积分抵扣部分不计入。' : null,
    redemptionMinorPerPoint: redemptionEnabled ? checkoutPointValueMinor : null,
    redemption: redemptionEnabled ? `1 积分可抵 ${checkoutPointValueMinor / 100} 元餐费。` : null,
  }
}
