import {describe,expect,it} from 'vitest'
import {purchaseReceiptLines} from './ticket-receipt-format.js'
import {createPrintTicketSnapshot,ticketToJson} from './print-ticket-layout.js'

const receipt=createPrintTicketSnapshot({kind:'cashier_payment',subtitle:'门票收款小票',test:false,
  issuedAt:'2026-11-28T12:00:00Z',businessDate:'2026-11-28',ticketReference:'PAY-TICKET-01',
  lines:[{name:'室内中区整桌票',quantity:1},{name:'室内中区整桌票',quantity:1}],
  tableCode:null,guestCount:null,operatorLabel:null,note:null,payment:{provider:'cash',method:'cash'},
  totalAmountMinor:100000,currency:'CNY'})
describe('server purchase receipt template',()=>{
  it('uses the original payment once for a multi-ticket purchase',()=>{
    const lines=purchaseReceiptLines(receipt,'ORDER-01','测试场次')
    expect(lines.filter(line=>line.note==='¥1000.00')).toEqual([{name:'购票整单原实收',quantity:1,note:'¥1000.00'}])
    expect(ticketToJson(createPrintTicketSnapshot({...receipt,lines})).totalAmountMinor).toBe(100000)
  })
  it('applies configurable field labels and ordering to the v1 receipt',()=>{
    const custom=JSON.stringify([{field:'payment',label:'流水号'},{field:'amount',label:'实收票款'}])
    expect(purchaseReceiptLines(receipt,'ORDER-01','测试场次',custom)).toEqual([
      {name:'流水号',quantity:1,note:'PAY-TICKET-01'},{name:'实收票款',quantity:1,note:'¥1000.00'}])
    expect(()=>purchaseReceiptLines(receipt,'ORDER-01','测试场次','[]')).toThrow()
  })
})
