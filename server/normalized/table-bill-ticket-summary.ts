import type { PrintTicketLine } from './print-ticket-layout.js'
import type { ScopedTransaction } from './transaction-runner.js'

interface TicketFunds extends Record<string,unknown> {
  original_points: number | null
  ticket_points: number
  received: string | null
  refunded: string
  attributable: boolean
}

/** A ticket can fund an order without a reception record. Start with the
 * actual lots consumed by these orders, never a table code or a member's balance. */
export async function readTableBillTickets(tx: ScopedTransaction, session: string, orders: string[]) {
  const result = await tx.query<TicketFunds>(`
    WITH seated AS (
      SELECT mbox.session_dining_ticket($1,$2,$3) AS id
    ), used AS (
      SELECT a.lot_id, sum(a.points)::int AS points
      FROM mbox.checkout_coupon_order_links link
      JOIN mbox.checkout_point_holds h USING(tenant_id,store_id,quote_id)
      JOIN mbox.checkout_point_lots a USING(tenant_id,store_id,quote_id)
      JOIN mbox.loyalty_point_lots lot ON (lot.tenant_id,lot.store_id,lot.id)=(a.tenant_id,a.store_id,a.lot_id)
      WHERE link.tenant_id=$1 AND link.store_id=$2 AND link.order_id=ANY($4::uuid[])
        AND h.status='consumed' AND lot.source_type='table_ticket'
      GROUP BY a.lot_id
    ), candidates AS (
      SELECT k.id,used.points FROM used
      LEFT JOIN mbox.table_ticket_corrections correction ON correction.tenant_id=$1 AND correction.store_id=$2
        AND correction.original_lot_id=used.lot_id AND correction.status='approved' AND correction.consumption_resolution='buyer_use'
      LEFT JOIN mbox.table_tickets k ON k.tenant_id=$1 AND k.store_id=$2
        AND k.point_lot_id=coalesce(correction.replacement_lot_id,used.lot_id)
      UNION ALL SELECT id,0 FROM seated WHERE id IS NOT NULL
    )
    SELECT lot.original_points, c.points AS ticket_points, pay.amount_minor::text AS received,
      (SELECT coalesce(sum(r.amount_minor),0)::text FROM mbox.refunds r WHERE
        (r.tenant_id,r.store_id,r.payment_id)=(pay.tenant_id,pay.store_id,pay.id) AND r.status='succeeded') AS refunded,
      (p.quantity=1 AND pay.id IS NOT NULL AND (
        k.id=(SELECT id FROM seated) OR (
          (SELECT id FROM seated) IS NULL AND k.reservation_lock_id IS NULL AND k.reschedule_id IS NULL
          AND EXISTS(SELECT 1 FROM mbox.table_sessions ss
            WHERE (ss.tenant_id,ss.store_id,ss.id)=($1,$2,$3)
              AND ss.opened_at<p.ends_at AND coalesce(ss.closed_at,statement_timestamp())>=p.starts_at)
          AND NOT EXISTS(SELECT 1 FROM mbox.ticket_dining_sessions d WHERE (d.tenant_id,d.store_id,d.ticket_id)=(k.tenant_id,k.store_id,k.id) AND d.session_id<>$3)
          AND NOT EXISTS(SELECT 1 FROM mbox.checkout_point_lots a
            JOIN mbox.checkout_point_holds h USING(tenant_id,store_id,quote_id)
            JOIN mbox.checkout_coupon_order_links link USING(tenant_id,store_id,quote_id)
            JOIN mbox.orders o ON (o.tenant_id,o.store_id,o.id)=(link.tenant_id,link.store_id,link.order_id)
            WHERE a.tenant_id=$1 AND a.store_id=$2 AND a.lot_id IN (SELECT mbox.ticket_spending_lots($1,$2,k.point_lot_id))
              AND h.status='consumed' AND o.table_session_id IS DISTINCT FROM $3)
        ))) IS TRUE AS attributable
    FROM (SELECT id,sum(points)::int AS points FROM candidates GROUP BY id) c
    LEFT JOIN mbox.table_tickets k ON (k.tenant_id,k.store_id,k.id)=($1,$2,c.id)
    LEFT JOIN mbox.table_ticket_purchases p ON (p.tenant_id,p.store_id,p.registration_id)=(k.tenant_id,k.store_id,k.registration_id)
    LEFT JOIN mbox.loyalty_point_lots lot ON (lot.tenant_id,lot.store_id,lot.id)=(k.tenant_id,k.store_id,k.point_lot_id)
    LEFT JOIN mbox.payments pay ON (pay.tenant_id,pay.store_id,pay.id)=(k.tenant_id,k.store_id,k.payment_id)
      AND pay.succeeded_at IS NOT NULL AND pay.status IN ('succeeded','partially_refunded','refunded')`,
    [tx.scope.tenantId,tx.scope.storeId,session,orders])
  return result.rows
}

export function tableBillTicketSummary(tickets: readonly TicketFunds[], dining: {
  subtotal: number; usedPoints: number; held: number; restored: number; otherDiscount: number
  received: number; refunded: number; due: number
}): PrintTicketLine[] {
  const lines: PrintTicketLine[] = []
  function row(name: string, amount: number, style: 'summary' | 'total' = 'summary') {
    lines.push({name, quantity:1, totalAmountMinor:amount, receiptStyle:style})
  }
  const complete = tickets.every(ticket => ticket.attributable && ticket.received !== null)
  const confirmed = tickets.filter(ticket => ticket.attributable && ticket.received !== null)
  const received = confirmed.reduce((sum,t) => sum + Number(t.received),0)
  const refunded = confirmed.reduce((sum,t) => sum + Number(t.refunded),0)
  const gift = confirmed.reduce((sum,t) => sum + (t.original_points ?? 0),0)
  if (confirmed.length) row(`购票实付${gift ? `（赠 ${gift} 分）` : ''}`,received)
  if (refunded) row('购票已退款',refunded)
  if (!complete) lines.push({name:'部分票款无法单独归入本桌，未计入合计',quantity:1,receiptStyle:'summary'})
  row('酒水菜品金额（优惠前）',dining.subtotal)
  const ticketPoints = tickets.reduce((sum,t) => sum + t.ticket_points,0)
  if (ticketPoints) row(`减：门票积分抵扣 ${ticketPoints} 分`,ticketPoints*100)
  if (dining.usedPoints > ticketPoints) row(`减：其他积分抵扣 ${dining.usedPoints-ticketPoints} 分`,(dining.usedPoints-ticketPoints)*100)
  if (dining.held) row(`待确认积分抵扣 ${dining.held} 分`,dining.held*100)
  if (dining.otherDiscount > 0) row('减：其他优惠',dining.otherDiscount)
  if (dining.restored) lines.push({name:`原抵扣积分已返还 ${dining.restored} 分`,quantity:1,receiptStyle:'summary'})
  row('餐饮另外实付',dining.received)
  if (dining.refunded) row('餐饮已退款',dining.refunded)
  row(complete ? '购票与餐饮累计实付' : '可确认款项净实付',received-refunded+dining.received-dining.refunded,'total')
  row('本次还需支付',dining.due)
  return lines
}

/** The dish column on a ticket-funded bill shows prices before deductions.
 * Included bundle parts retain null prices so the parent is counted once. */
export function tableBillItem(line:PrintTicketLine):PrintTicketLine {
  return line.unitAmountMinor == null ? line : {...line,totalAmountMinor:line.unitAmountMinor*line.quantity}
}
