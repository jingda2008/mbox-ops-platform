import {useEffect,useState} from 'react'
import type {NormalizedApiClient} from '../normalized-api'
import type {CashierWorkbenchView} from '../shared/cashier-workbench-contracts'
import {refundReviewBlockReason} from '../shared/refund-review-availability'

interface Review {
  ticketId:string;ticketNo:string;refundId:string;requestedByEmployeeId:string;amountMinor:number;currency:string
  ordinal:number;quantity:number;name:string;reason:string;automatic:boolean|null
}
interface Props {
  api:NormalizedApiClient;employeeId:string;actions:CashierWorkbenchView['actions'];busy:boolean
  onOpenTicket(ticket:string):void
  onMutation(key:string,endpoint:string,body:unknown,success:string):Promise<boolean>
}
export function TicketRefundReviewQueue({api,employeeId,actions,busy,onOpenTicket,onMutation}:Props){
  const [rows,setRows]=useState<Review[]>([]),[failed,setFailed]=useState(false)
  const [page,setPage]=useState(0),[hasMore,setHasMore]=useState(false)
  const [draft,setDraft]=useState(''),[search,setSearch]=useState(''),[queueMounted,setQueueMounted]=useState(false)
  const [selected,setSelected]=useState(''),[reason,setReason]=useState(''),[refresh,setRefresh]=useState(0)
  useEffect(()=>{
    let active=true,running=false
    async function read(){
      if(running)return
      running=true
      try{
        const query = new URLSearchParams({ ...(page ? { page: String(page) } : {}), ...(search ? { search } : {}) })
        const path = '/api/staff/activity-operations/ticket-refund-reviews'
        const {data,hasMore:more}=await api.getEndpoint<{data:Review[];hasMore?:boolean}>(query.size ? `${path}?${query}` : path)
        if(!Array.isArray(data))throw Error()
        if(active){setRows(data);setHasMore(more===true);setFailed(false);if(data.length)setQueueMounted(true)}
      }catch{if(active){setRows([]);setFailed(true)}}finally{running=false}
    }
    void read()
    const timer=window.setInterval(()=>void read(),10000)
    return ()=>{active=false;window.clearInterval(timer)}
  },[api,employeeId,refresh,page,search])
  async function decide(row:Review,action:'approve'|'reject'){
    if(busy||row.refundId!==selected||reason.trim().length<2||refundReviewBlockReason(actions,row,employeeId))return
    const success=await onMutation('refund-'+action+'-'+row.refundId,'/api/refunds/'+row.refundId+'/'+action,{reason:reason.trim()},
      action==='approve'?'原票退款复核通过，请按原支付渠道核对结果。':'原票退款已驳回。')
    if(success){setRows(previous=>previous.filter(item=>item.refundId!==row.refundId));setSelected('');setReason('')}
    setRefresh(n=>n+1)
  }
  if(failed)return <p role="status">门票退款复核待办读取失败，正在重试。</p>
  if(!rows.length&&!queueMounted)return null
  const goTo=(next:number)=>{setSelected('');setReason('');setRows([]);setPage(next)}
  return <section aria-label="门票退款待复核"><h3>门票退款待复核</h3>
    <form role="search" onSubmit={event=>{event.preventDefault();goTo(0);setSearch(draft.trim());setRefresh(n=>n+1)}}>
      <label>原票号<input value={draft} maxLength={160} onChange={event=>setDraft(event.target.value)} /></label>
      <button type="submit" disabled={busy}>查找待复核原票</button>
    </form>
    {rows.map(row=>{
    const block=refundReviewBlockReason(actions,row,employeeId)
    return <div key={row.refundId} className="cashier-refund-form">
      <button disabled={busy} aria-expanded={selected===row.refundId} onClick={()=>{setSelected(row.refundId===selected?'':row.refundId);setReason('')}}>
        {row.automatic?'补款已收齐，原票应退':'原票应退'} ¥{(row.amountMinor/100).toFixed(2)} · {row.name} · 第 {row.ordinal}／{row.quantity} 张
      </button>
      {selected===row.refundId && <><p>票号 {row.ticketNo} · {row.reason}</p><button disabled={busy} onClick={()=>onOpenTicket(row.ticketId)}>查看原票核算明细</button>
        {block?<p>{block}</p>:<><label>复核意见<input maxLength={500} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
          <button disabled={busy||reason.trim().length<2} onClick={()=>void decide(row,'approve')}>复核通过</button>
          <button disabled={busy||reason.trim().length<2} onClick={()=>void decide(row,'reject')}>复核驳回</button></>}
      </>}
    </div>
  })}
    {rows.length===0&&<p role="status">当前范围暂无待复核门票</p>}
    {(page>0||hasMore)&&<nav aria-label="门票退款复核分页"><button type="button" disabled={busy||page===0} onClick={()=>goTo(page-1)}>上一页</button>
      <span>第 {page+1} 页</span><button type="button" disabled={busy||!hasMore} onClick={()=>goTo(page+1)}>下一页</button></nav>}
  </section>
}
