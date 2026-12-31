import {useState} from 'react'
import {STAFF_SESSION_BINDING_HEADER} from '../../shared/staff-session-binding'

interface Preview {
  reviewId:string
  maximumPoints:number
  subtotalMinor:number
  lines:{productId:string;name:string;quantity:number;amountMinor:number}[]
}

export function SharedCartPointsPanel({sessionId,staffSessionId,onSent}:{
  sessionId:string;staffSessionId?:string;onSent():void
}){
  const [member,setMember]=useState('')
  const [points,setPoints]=useState('')
  const [preview,setPreview]=useState<Preview|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const count=Number(points)
  const canSend=preview && Number.isSafeInteger(count) && count>0 && count<=preview.maximumPoints
  async function submit(send:boolean){
    if(busy || !member.trim() || (send && !canSend))return
    setBusy(true)
    setError('')
    try{
      const headers=new Headers({'content-type':'application/json'})
      if(staffSessionId)headers.set(STAFF_SESSION_BINDING_HEADER,staffSessionId)
      const response=await fetch('/api/commerce/shared-cart-points',{method:'POST',credentials:'include',headers,
        signal:AbortSignal.timeout(15000),body:JSON.stringify({tableSessionId:sessionId,memberNo:member.trim(),
          points:send?count:null,...(send?{reviewId:preview!.reviewId}:{})})})
      const body=await response.json()
      if(!response.ok)throw new Error(body.error?.message??'请重新读取本桌购物车')
      if(send){onSent();return}
      setPreview(body.data)
      setPoints('')
    }catch(reason){
      setPreview(null)
      setError(reason instanceof Error?reason.message:'请重新读取本桌购物车')
    }finally{setBusy(false)}
  }
  return <details className="staff-order-rules">
    <summary>按本桌购物车使用会员积分</summary>
    <label>手机号或会员号 <input value={member} disabled={busy} onChange={event=>{setMember(event.target.value);setPreview(null);setError('')}}/></label>
    <button type="button" disabled={!member.trim()||busy} onClick={()=>void submit(false)}>读取本桌购物车</button>
    {preview && <>
      <ul>{preview.lines.map(line=><li key={line.productId}>{line.name} × {line.quantity}　¥{(line.amountMinor/100).toFixed(2)}</li>)}</ul>
      <p>合计 ¥{(preview.subtotalMinor/100).toFixed(2)}，最多可用 {preview.maximumPoints} 积分</p>
      <label>本次使用积分 <input type="number" min="1" max={preview.maximumPoints} value={points}
        disabled={busy} onChange={event=>setPoints(event.target.value)}/></label>
      <button type="button" disabled={!canSend||busy} onClick={()=>void submit(true)}>发送给会员确认</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </details>
}
