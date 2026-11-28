import {useRef,useState} from 'react'
import type {NormalizedApiClient} from '../normalized-api'

export function TicketReceiptButton({api,paymentId}:{api:NormalizedApiClient;paymentId:string}){
  const attempt=useRef<string|null>(null)
  const [busy,setBusy]=useState(false),[message,setMessage]=useState('')
  async function print(){
    if(busy)return
    setBusy(true);setMessage('')
    attempt.current??=crypto.randomUUID()
    try{
      await api.postEndpoint('/api/hardware/ticket-payments/'+encodeURIComponent(paymentId)+'/receipt',{},
        {idempotencyKey:attempt.current})
      attempt.current=null
      setMessage('门票小票已提交到收银打印队列')
    }catch(error){setMessage(error instanceof Error?error.message:'提交未确认，请重试')}
    finally{setBusy(false)}
  }
  return <><button type="button" disabled={busy} onClick={()=>void print()}>打印门票</button>
    {message && <span role="status">{message}</span>}</>
}
