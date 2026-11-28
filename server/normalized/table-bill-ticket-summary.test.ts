import {describe,expect,it} from 'vitest'
import {tableBillItem,tableBillTicketSummary} from './table-bill-ticket-summary.js'
import {createPrintTicketSnapshot,parsePrintTicketSnapshot,renderPrintTicketHtml,ticketToJson} from './print-ticket-layout.js'

const ticket={original_points:550,ticket_points:492,received:'50000',refunded:'0',attributable:true}
const dining={subtotal:49200,usedPoints:492,held:0,restored:0,otherDiscount:0,received:0,refunded:0,due:0}
describe('guest ticket and dining bill',()=>{
  it.each([0,8000])('shows ticket and separate dining money once with additional payment %i',additional=>{
    const {lines,paidTotal}=tableBillTicketSummary([ticket],{...dining,subtotal:dining.subtotal+additional,received:additional})
    expect(lines.at(-1)).toMatchObject({name:'累计实付',totalAmountMinor:50000+additional})
    expect(lines.map(l=>l.totalAmountMinor)).toEqual([50000,49200+additional,49200,additional,0,50000+additional])
    const snapshot=createPrintTicketSnapshot({kind:'order_summary',documentRole:'checkout',checkoutState:'paid',subtitle:'消费明细',
      test:true,issuedAt:'2026-11-29T00:48:20+08:00',businessDate:'2026-11-28',ticketReference:'A5-sample',tableCode:'A5',
      guestCount:2,operatorLabel:null,note:null,payment:null,lines,totalLabel:'累计实付',totalAmountMinor:paidTotal,currency:'CNY'})
    const copy=parsePrintTicketSnapshot(ticketToJson(snapshot))
    expect(copy).toEqual(snapshot)
    expect(renderPrintTicketHtml(copy)).toContain(`<section class="total"><span>累计实付</span><strong>¥${((50000+additional)/100).toFixed(2)}</strong></section>`)
    expect(renderPrintTicketHtml(copy)).not.toContain('<span>应付合计</span>')
  })
  it('keeps shared or multi-ticket payments outside the known total',()=>{
    const {lines:rows,paidTotal}=tableBillTicketSummary([{...ticket,received:'150000',attributable:false}],{...dining,received:8000})
    expect(paidTotal).toBeNull()
    expect(rows.at(-1)).toMatchObject({name:'可确认款项净实付',totalAmountMinor:8000})
    expect(rows.some(l=>l.totalAmountMinor===150000)).toBe(false)
    expect(rows.some(l=>l.name.startsWith('减：门票积分'))).toBe(true)
  })
  it('separates successful refunds, other points and outstanding charges',()=>{
    const {lines:rows}=tableBillTicketSummary([{...ticket,refunded:'2000'}],{...dining,usedPoints:500,restored:10,received:8000,refunded:1000,due:2000})
    expect(rows.find(l=>l.name.startsWith('减：其他积分'))?.totalAmountMinor).toBe(800)
    expect(rows.find(l=>l.name==='累计实付')?.totalAmountMinor).toBe(55000)
    expect(rows.find(l=>l.name==='本次还需支付')?.totalAmountMinor).toBe(2000)
  })
  it('prints the original item value and preserves a bundle child’s inclusive price',()=>{
    expect(tableBillItem({name:'米果',quantity:2,unitAmountMinor:4000,totalAmountMinor:0}).totalAmountMinor).toBe(8000)
    expect(tableBillItem({name:'包含饮品',quantity:1,totalAmountMinor:null}).totalAmountMinor).toBeNull()
  })
})
