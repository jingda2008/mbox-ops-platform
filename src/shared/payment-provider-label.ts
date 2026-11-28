export function providerLabel(value: string): string {
  return ({ postar: '星驿在线支付', wechat: '微信支付', cash: '现金', physical_pos: '实体POS', external_manual: '其他线下收款', simulation: '模拟支付' } as Record<string, string>)[value] ?? value
}
