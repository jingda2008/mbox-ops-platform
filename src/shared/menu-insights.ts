// Only aggregates cross the staff API. Visitor hashes stay in the database.
export type MenuMetric = {
  code: string
  name: string
  parent: string | null
  type: 'category' | 'shortcut' | 'product' | 'bundle' | 'ticket'
  visitors: number
  taps: number
  inclusive: number
  viewers: number
  added: number
  converted: number
}
export interface MenuReport {
  firstDay: string | null
  rows: MenuMetric[]
  items: MenuMetric[]
  shortcuts: MenuMetric[]
}
