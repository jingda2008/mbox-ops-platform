import {useRef,useState} from 'react'
import type {CashierWorkbenchOrder} from '../shared/cashier-workbench-contracts'

export function CarryoverTabReviewPanel({order,busyKey,onMutation}: {
  order:CashierWorkbenchOrder;busyKey:string|null
  onMutation(key:string,endpoint:string,body:unknown,successMessage:string):Promise<boolean>
}) {
  const [amount,setAmount]=useState('')
  const [reason,setReason]=useState('')
  const [confirmed,setConfirmed]=useState(false)
  const amountInput=useRef<HTMLInputElement>(null)
  const review=order.carryoverReview
  if (!review) return null
  const basis=review.basis
  const amountMinor=Math.round(Number(amount)*100)
  const valid=basis!==null && /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(amount.trim())
    && Number.isSafeInteger(amountMinor) && amountMinor>=0 && amountMinor<=basis.maximumAmountMinor && reason.trim().length>=4
  const submit=async()=>{
    if (!review.canConfirm || !valid || busyKey!==null) return
    if (!confirmed) {setConfirmed(true);return}
    await onMutation(`carryover-review-${order.id}`,`/api/orders/${encodeURIComponent(order.id)}/carryover-review`,
      {amountMinor,reason:reason.trim(),basis,confirmed:true},
      amountMinor===0?'已记录无欠款。':'已登记欠款未收。实际收到后请回原单登记收款。')
  }
  return <div className="cashier-manual-collection is-blocked" aria-label="跨日挂账待核对">
    <div><strong>跨日挂账待核对</strong><small>原桌次已关闭。待核对金额不计入可收余额；确认后才开放收款。</small></div>
    {basis?.orderNote && <p>原单备注：{basis.orderNote}</p>}
    {!basis ? <p className="cashier-guidance">原单涉及付款尝试、优惠、金额调整或其他处理记录，请财务核对原记录；本页暂不能确认新欠款。</p>
      : !review.canConfirm ? <p className="cashier-guidance">请交给具备“收取历史欠款”和财务查看权限的员工核对。</p>
      : <>
        <p className="cashier-guidance">按实际消费、顾客约定和收款凭据确认。可核对上限 ¥{(basis.maximumAmountMinor/100).toFixed(2)}。确认欠款后会保留在未结账款，等实际收到再登记收款。</p>
        <button type="button" className="cashier-secondary-action" disabled={busyKey!==null}
          onClick={()=>{if(amountMinor===0)setAmount('');setConfirmed(false);amountInput.current?.focus()}}>确认欠款未收</button>
        <div className="cashier-carryover-amount">
        <label className="cashier-field"><span>确认仍欠金额（元；无欠款填0）</span><input ref={amountInput} inputMode="decimal" value={amount} disabled={busyKey!==null}
          onChange={event=>{setAmount(event.target.value);setConfirmed(false)}} /></label>
        <button type="button" className="cashier-secondary-action" disabled={busyKey!==null} onClick={()=>{setAmount('0');setConfirmed(false)}}>无欠款</button>
        </div>
        <label className="cashier-field"><span>核对依据</span><textarea value={reason} maxLength={500} disabled={busyKey!==null}
          placeholder="写明发生了什么、已核对哪些凭据、还欠多少及后续安排"
          onChange={event=>{setReason(event.target.value);setConfirmed(false)}} /></label>
        {confirmed && <p role="alert">{amountMinor===0?'请确认本单无欠款，确认后退出未结账款。':`请确认仍欠 ¥${(amountMinor/100).toFixed(2)}。本次只新增欠款记录，收到款后另行登记。`}核对依据和经办人会留在原单。</p>}
        <button type="button" className="cashier-primary-action" disabled={!valid||busyKey!==null} onClick={()=>void submit()}>{confirmed?'确认核对结果':'核对并继续'}</button>
      </>}
  </div>
}
