import {useEffect,useRef,useState} from 'react'
import {beijingDisplayTime} from './beijing-display-time'
import type {NormalizedApiClient} from '../normalized-api'
type Row={linkedOrdersDueMinor?:string|null;historicalAssociation?:{orders:{order:{id:string;publicId:string};dueMinor:number;receipts:{publicId:string;amountMinor:number}[]}[]}|null;financialSignals?:string[]|null;id:string;publicId:string;amountMinor:string;status:string;createdAt:string;phase:string|null;stopReason:string|null;nextQueryAt:string|null;queryCount:number|null;caseStatus:string|null;note:string|null;ownerName:string|null;ownerEmployeeId:string|null;orderPublicId:string|null;tableCode:string|null}
export function PaymentFinanceReviewPanel({api,canManage}:{api:NormalizedApiClient;canManage:boolean}){
 const [rows,setRows]=useState<Row[]>([]),[message,setMessage]=useState(''),[open,setOpen]=useState(false),[page,setPage]=useState(0),[more,setMore]=useState(false),[revision,setRevision]=useState(0),[urgentCount,setUrgentCount]=useState(0)
 const [notes,setNotes]=useState<Record<string,string>>({}),[busy,setBusy]=useState<string|null>(null),[loading,setLoading]=useState(true),[loaded,setLoaded]=useState(false),[readError,setReadError]=useState('')
 const active=useRef(false),attempts=useRef(new Map<string,{body:string;key:string}>())
 useEffect(()=>{setRows([]);setLoaded(false);setMore(false);setMessage('')},[api,page])
 useEffect(()=>{let current=true,inFlight=false;const controller=new AbortController();setReadError('')
  const load=async()=>{if(inFlight||document.visibilityState==='hidden')return;inFlight=true;setLoading(true);setReadError('')
   try{const result=await api.getEndpoint<{data:Row[];hasMore:boolean;urgentCount:number}>(`/api/payments/finance-review?page=${page}`,{signal:controller.signal})
    if(current){setRows(result.data);setMore(result.hasMore);setUrgentCount(result.urgentCount);setLoaded(true)}}
   catch(error){if(current){setReadError(error instanceof Error?error.message:'财务核对暂未读取');if([401,403].includes((error as {status?:number})?.status??0)){setRows([]);setLoaded(false);setUrgentCount(0)}}}
   finally{inFlight=false;if(current)setLoading(false)}
  }
  void load();const timer=setInterval(()=>void load(),60000)
  const visible=()=>void load();document.addEventListener('visibilitychange',visible)
  return()=>{current=false;controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',visible)}
 },[api,page,revision])
 async function save(row:Row,resolve=false){
  if(active.current)return
  const note=(notes[row.id]??row.note??'').trim();if(note.length<3)return setMessage('请填写至少3字的核对结果或后续安排')
  const body={note,resolve},fingerprint=JSON.stringify(body)
  if(attempts.current.get(row.id)?.body!==fingerprint)attempts.current.set(row.id,{body:fingerprint,key:crypto.randomUUID()})
  active.current=true;setBusy(row.id)
  try{await api.postEndpoint(`/api/payments/${row.id}/finance-review`,body,{idempotencyKey:attempts.current.get(row.id)!.key});attempts.current.delete(row.id);setRevision(value=>value+1);setMessage(resolve?'财务核对已结案':'核对进展已保存，本人已登记为负责人')}
  catch(error){setMessage(error instanceof Error?error.message:'保存结果未确认，请使用原内容重试')}
  finally{active.current=false;setBusy(null)}
 }
 const time=(value:string|null)=>value ? beijingDisplayTime(value) : '未记录'
 function phase(row:Row) {
   if (row.financialSignals?.includes('confirmed_payment_not_applied')) return '已确认付款，待恢复账务'
   if (row.stopReason==='historical_system_attempt_review' && !row.financialSignals?.length) return '历史尝试已停用，保留渠道核对记录'
   if (!['created','pending'].includes(row.status)) return row.financialSignals?.length ? '已取得支付结果，账务异常待核对' : '支付已取得最终状态，待核对结案'
   if (row.phase==='stopped') return '自动查询已停止，待财务核对'
   if (row.nextQueryAt) return `后台继续核对，下次 ${time(row.nextQueryAt)}`
   if (row.phase==='released') return '已解除本次等待，渠道最终结果仍待核对'
   return '支付结果未知，待财务核对'
 }
 return <details className="payment-finance-review" onToggle={event=>setOpen(event.currentTarget.open)}><summary>财务核对{urgentCount>0?` · ${urgentCount}笔到账异常待处理`:" · 原支付与核对进展"}{readError?' · 读取失败':''}</summary><p>查看原付款和核对进展。再次收款前，请先核对原付款；确认多收后到原订单处理退款。</p>
  {loading&&<p role="status">正在读取财务核对记录…</p>}{readError&&<p role="alert">{readError}{loaded?'；当前保留上次记录，状态尚未更新。':'；尚不能判断是否有待核对记录。'}</p>}{message&&<p role="status">{message}</p>}{rows.map(row=><article key={row.id}><strong>{row.tableCode??'活动或历史付款'} · 原尝试金额 ¥{(Number(row.amountMinor)/100).toFixed(2)}</strong><p>原支付尝试 {row.publicId} · {time(row.createdAt)}</p>
   {row.linkedOrdersDueMinor != null && <p><strong>关联订单当前待收 ¥{(Number(row.linkedOrdersDueMinor)/100).toFixed(2)}</strong> · {Number(row.linkedOrdersDueMinor) === 0 ? '无需就这些订单再收款' : '按原订单核实余额和渠道结果后处理'}</p>}{row.historicalAssociation?.orders.map(link=><p key={link.order.id}>原订单 {link.order.publicId} · 核对时欠款 ¥{(Number(link.dueMinor)/100).toFixed(2)}；{link.receipts.length?link.receipts.map(receipt=>`收款 ${receipt.publicId} ¥${(Number(receipt.amountMinor)/100).toFixed(2)}`).join('；'):'该核对记录未列收款'}</p>)}{row.financialSignals?.map(signal=><p key={signal} role="alert">{signal==='confirmed_payment_not_applied'?'渠道已确认付款，本地尚未入账。请勿向客人重复收款；后台正在恢复，财务需核对原付款。':signal==='order_overcollected'?'已确认多收，请到收银原订单办理退款':signal==='cancelled_order_captured'?'取消单有到账，请先核对实物交付、原凭据和退款记录，再决定是否需退。':'已到账但缺少入账流水，请核对'}</p>)}<p>{phase(row)}；负责人：{row.ownerName??'待财务人员接手'}；已查询 {row.queryCount??0} 次</p>{row.stopReason&&<p>查询停止原因：{({confirmed_receipt:'已确认到账',provider_terminal_result:'渠道已返回最终结果',provider_query_window_expired:'已超过渠道自动查单时限，需财务核对渠道凭证',finance_review_required:'持续未取得最终结果，已转财务人工核对',historical_system_attempt_review:'原订单收款已核对，系统重复尝试已停用，保留历史待核记录'} as Record<string,string>)[row.stopReason]??`历史原因代码 ${row.stopReason}，请按付款编号核对`} </p>}
   {canManage?<><label>核对进展<textarea maxLength={1000} value={notes[row.id]??row.note??''} onChange={event=>setNotes({...notes,[row.id]:event.target.value})} placeholder="记录渠道凭据、当前核对结果及后续安排"/></label><button type="button" disabled={busy!==null} onClick={()=>void save(row)}>本人接手并保存进展</button>{!['created','pending'].includes(row.status)&&!row.financialSignals?.length&&<button type="button" disabled={busy!==null} onClick={()=>void save(row,true)}>核对完成，结案</button>}</>:<p>{row.note??'尚未记录核对进展；需财务管理权限的人员处理。'}</p>}
  </article>)}{open&&loaded&&!loading&&!readError&&!rows.length&&<p>当前没有待核对记录。</p>}<nav>{(page > 0 || more) && <><button disabled={loading||page===0||busy!==null} onClick={()=>setPage(value=>value-1)}>上一页</button><span>第{page+1}页</span><button disabled={loading||!more||busy!==null} onClick={()=>setPage(value=>value+1)}>下一页</button></>}<button disabled={loading||busy!==null} onClick={()=>setRevision(value=>value+1)}>{loading?'正在读取…':'刷新核对状态'}</button></nav>
 </details>
}
