// The catalog stores short cocktail descriptions as a list of ingredients in Chinese.
const terms = new Map(Object.entries({
  '伏特加':'Vodka', '草莓':'strawberry', '桂花':'osmanthus', '橙皮':'orange peel', '柠檬':'lemon',
  '龙舌兰':'tequila', '西柚':'grapefruit', '辣椒仔':'hot pepper sauce', '金酒':'gin',
  '蓝柑':'blue curaçao', '紫罗兰':'violet', '黑加仑':'blackcurrant', '朗姆':'rum',
  '蔓越莓':'cranberry', '覆盆子':'raspberry', '奶油':'cream', '牛奶':'milk', '蜜瓜':'melon',
  '甜橙':'sweet orange', '青柠':'lime', '橙汁':'orange juice', '蜜桃':'peach', '汤力水':'tonic water',
  '红石榴':'pomegranate', '橙子':'orange', '接骨木':'elder', '苹果':'apple', '味美思':'vermouth',
  '苦橙':'bitter orange', '杏仁':'almond', '薄荷':'mint', '菠萝':'pineapple', '青瓜':'cucumber',
  '奎宁':'quinine', '玫瑰':'rose', '椰奶':'coconut milk', '可乐':'cola', '樱桃':'cherry',
  '百香果':'passion fruit', '威士忌':'whisky', '气泡':'soda',
}))

export function cocktailIngredients(product) {
  if (!product.categoryName?.includes('鸡尾酒') || !product.description) return null
  const words = [...new Set(product.description.trim().split(/\s+/))]
  if (!words.every(word => terms.has(word))) return null
  return {zh:words.join('、'), en:words.map(word=>terms.get(word)).join(', ')}
}
