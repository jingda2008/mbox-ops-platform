type OrderCenterFilters = {
  rememberedOn:string; businessDate:string; endDate:string; table:string; employee:string
  search:string; area:string; paymentStatus:string; page:string
}
const filterFields = ['rememberedOn','businessDate','endDate','table','employee','search','area','paymentStatus','page'] as const
const storageKey = (employeeId:string) => `mbox-history-last:v2:${employeeId}`

export function readOrderCenterFilters(employeeId:string):OrderCenterFilters|null {
  try {
    const value=JSON.parse(sessionStorage.getItem(storageKey(employeeId))??'null')
    if (!value||!filterFields.every(field=>typeof value[field]==='string'&&value[field].length<=80))return null
    if (!['rememberedOn','businessDate','endDate'].every(field=>/^\d{4}-\d{2}-\d{2}$/.test(value[field]))
      || !/^\d{1,4}$/.test(value.page) || Number(value.page)>2000) return null
    return Object.fromEntries(filterFields.map(field=>[field,value[field]])) as OrderCenterFilters
  } catch { return null }
}

export function rememberOrderCenterFilters(employeeId:string,filters:OrderCenterFilters) {
  try {sessionStorage.setItem(storageKey(employeeId),JSON.stringify(filters))} catch {/* The browser may disable view preferences. */}
}
