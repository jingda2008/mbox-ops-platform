import type { PrintTicketSnapshot } from './print-ticket-layout.js'

type StationRow = { type: 'rule' } | { type: 'text'; text: string; size: number; bold: boolean; align: number }

/** Shared by the HTML preview and the standalone Windows bridge package. */
export function stationTicketRows(ticket: Readonly<PrintTicketSnapshot>, printedAt?: string, paymentText?: string): StationRow[] | null {
  if (!['bar_production', 'kitchen_production', 'delivery', 'production_notice'].includes(ticket.kind)) return null
  const rows: StationRow[] = []
  const text = (value: string, size = 0, bold = false) => {
    for (const part of value.split(/\r\n|\r|\n/)) {
      if (part.trim()) rows.push({ type: 'text', text: part.trim(), size, bold, align: 0 })
    }
  }
  const rule = () => rows.push({ type: 'rule' })
  const money = (minor: number) => '¥' + (minor / 100).toFixed(2)
  if (!ticket.title || !ticket.ticketReference || !ticket.businessDate) throw new Error('invalid_station_ticket')
  if (ticket.test) text('系统打印测试 · 不要制作或配送', 17, true)
  const copyNote = /^补打[：:]/.test(ticket.note ?? '')
  const copyTitle = ticket.title.startsWith('【补打】')
  const barCopy = ticket.kind === 'bar_production' && ticket.subtitle?.startsWith('仅核对原单 · 勿重复制作或取送')
  if (copyTitle) text(ticket.title, 17, true)
  else if (copyNote || barCopy) text('补打 · 核对原单', 17, true)
  if (ticket.tableCode) text(/^(?:取?餐号|桌号)\s*/.test(ticket.tableCode) ? ticket.tableCode : '桌号 ' + ticket.tableCode, 34, true)
  if (!copyTitle) text(ticket.title, 17, true)
  const subtitle = (ticket.subtitle ?? '').replace(/^M-BOX\s*[·・-]\s*/, '').trim()
  if (subtitle && subtitle !== '现场出品') text(subtitle, ticket.kind === 'production_notice' || barCopy ? 17 : 0, true)
  if (ticket.issuedAt) text('开单 ' + new Date(ticket.issuedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }))
  if (ticket.note) text((copyNote ? '' : '整单备注：') + ticket.note, 17, true)
  rule()
  for (const item of ticket.lines) {
    if (!item.name?.trim() || !Number.isSafeInteger(item.quantity) || item.quantity < 1) throw new Error('invalid_station_line')
    text(item.quantity + ' × ' + item.name, 17, true)
    if (item.note) text('备注：' + item.note, 17)
    if (item.unitAmountMinor != null) text('单价 ' + money(item.unitAmountMinor))
    if (item.totalAmountMinor != null) text('小计 ' + money(item.totalAmountMinor))
  }
  rule()
  if (paymentText) text('支付方式 ' + paymentText)
  if (ticket.totalAmountMinor != null) text('合计 ' + money(ticket.totalAmountMinor), 17, true)
  if (ticket.guestCount) text('人数 ' + ticket.guestCount + ' 位')
  if (ticket.operatorLabel) text('经办 ' + ticket.operatorLabel)
  text('营业日 ' + ticket.businessDate)
  text('单号 ' + ticket.ticketReference)
  if (printedAt) text('打印 ' + printedAt)
  return rows
}
