import type {PrintTicketSnapshot,PrintTicketLine} from './print-ticket-layout.js'

const fields = ['event','order','items','amount','payment','time'] as const
type Field = typeof fields[number]
interface TemplateRow { field:Field; label:string }
const defaults:TemplateRow[]=[
  {field:'event',label:'演出'}, {field:'order',label:'购票单号'},
  {field:'items',label:'票档'}, {field:'amount',label:'购票整单原实收'},
  {field:'payment',label:'收款单号'}, {field:'time',label:'收款时间'},
]

/** The bridge receives ordinary v1 receipt items. Templates only select and label
 * server-owned values; the original payment remains the receipt total. */
export function purchaseReceiptLines(receipt:Readonly<Omit<PrintTicketSnapshot,'title'|'schemaVersion'>>,orderNo:string,event:string,configuration=process.env.MBOX_TICKET_RECEIPT_TEMPLATE):PrintTicketLine[]{
  let template=defaults
  if(configuration!==undefined){
    const rows:unknown=JSON.parse(configuration)
    if(!Array.isArray(rows)||rows.length>fields.length)throw new TypeError('门票模板行数无效')
    const seen=new Set<Field>()
    for(const row of rows){
      if(!row||!fields.includes(row.field)||seen.has(row.field)||typeof row.label!=='string'||!row.label.trim()||
        row.label.length>32||/[\u0000-\u001f\u007f]/.test(row.label))throw new TypeError('门票模板字段无效')
      seen.add(row.field)
    }
    if(!seen.has('amount')||!seen.has('payment'))throw new TypeError('门票模板须包含原实收和收款单号')
    template=rows
  }
  if(receipt.totalAmountMinor===null)throw new TypeError('门票原收款金额缺失')
  const values:Record<Exclude<Field,'items'>,string>={
    event,order:orderNo,amount:'¥'+(receipt.totalAmountMinor/100).toFixed(2),
    payment:receipt.ticketReference,time:new Date(receipt.issuedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}),
  }
  return template.flatMap(({field,label})=> field==='items'
    ? receipt.lines.map(item=>({name:item.name,quantity:item.quantity,note:label+(item.note?' · '+item.note:'')}))
    : [{name:label,quantity:1,note:values[field]}])
}
