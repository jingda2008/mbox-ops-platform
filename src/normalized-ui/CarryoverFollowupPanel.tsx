import {useState} from 'react'
import type {CashierWorkbenchOrder} from '../shared/cashier-workbench-contracts'
import {beijingDisplayTime} from './beijing-display-time'

export function CarryoverFollowupPanel({order,canRecord,busyKey,onMutation}:{
  order:CashierWorkbenchOrder
  canRecord:boolean
  busyKey:string|null
  onMutation(key:string,endpoint:string,body:unknown,successMessage:string):Promise<boolean>
}) {
  const [note,setNote]=useState('')
  const records=order.carryoverFollowups??[]
  async function save(){
    if(!canRecord||busyKey!==null||note.trim().length<4)return
    const completed=await onMutation(`carryover-followup-${order.id}`,`/api/orders/${encodeURIComponent(order.id)}/carryover-followup`,
      {note:note.trim()},'跟进已保存到原单。请继续按收款或财务核对结果办理。')
    if(completed)setNote('')
  }
  return <section id={`cashier-debt-followup-${order.id}`} className="cashier-debt-followup" aria-label="欠款跟进记录" tabIndex={-1}>
    <h3>欠款跟进记录</h3>
    {canRecord&&<details data-open-on-focus>
      <summary>记录欠款跟进</summary>
      <div className="cashier-debt-followup-form">
        <label className="cashier-field"><span>跟进说明</span><textarea value={note} minLength={4} maxLength={500}
          disabled={busyKey!==null} placeholder="写明未收原因、查过的凭据和下一步" onChange={event=>setNote(event.target.value)}/></label>
        <button type="button" className="cashier-secondary-action" onClick={()=>void save()}
          disabled={busyKey!==null||note.trim().length<4}>保存跟进记录</button>
      </div>
    </details>}
    {records.length>0&&<ol>
      {records.map(record=><li key={record.id}>
        <strong>{record.status==='awaiting_collection'?'记录时待收':'交财务核对'}{record.outstandingMinor>0&&` · 账面余额 ¥${(record.outstandingMinor/100).toFixed(2)}`}</strong>
        <p>{record.note}</p>
        <small>{record.recordedBy??'经办人未显示'} · {beijingDisplayTime(record.recordedAt)}</small>
      </li>)}
    </ol>}
  </section>
}
