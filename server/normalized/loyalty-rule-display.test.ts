import {describe,expect,it} from 'vitest'
import {loyaltyRuleDisplay} from './loyalty-rule-display.js'

describe('customer points rule display',()=>{
  const policy = {pointsNumerator:1,pointsDenominatorMinor:1000,pointsRoundingScope:'order',cashRedemptionEnabled:true}
  it.each([[1000,10],[2000,20]])('uses the selected policy denominator %i', (minor,yuan)=>{
    const display=loyaltyRuleDisplay({...policy,pointsDenominatorMinor:minor})
    expect(display.earning).toContain(`每满 ${yuan} 元攒 1 分`)
    expect(display.redemption).toEqual('1 积分可抵 1 元餐费。')
    expect(display.basis).toContain('优惠减免和积分抵扣部分不计入')
  })
  it('omits per-order promises for cumulative rules and redemption when disabled',()=>{
    expect(loyaltyRuleDisplay({...policy,redemptionPaused:true}).redemption).toBeNull()
    expect(loyaltyRuleDisplay({...policy,pointsRoundingScope:'cumulative',cashRedemptionEnabled:false})).toEqual({earning:null,basis:null,redemption:null,redemptionMinorPerPoint:null})
  })
})
