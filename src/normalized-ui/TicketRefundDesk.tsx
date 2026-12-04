import './ticket-refund-desk.css'
import {providerLabel} from '../shared/payment-provider-label'
import {useEffect,useRef,useState} from 'react'
import type {NormalizedApiClient,StaffAuthView} from '../normalized-api'

interface RefundTicket {
  id:string;ticketNo:string;previewVersion:string;ordinal:number;quantity:number;orderNo:string;name:string;memberNo:string;maskedPhone:string;tableName:string|null
  priceMinor:number;giftPoints:number;recoverable:number;consumedMinor:string;refundSchedule:string|null;refundLimit:number
  refundPublicId:string|null;channelReference:string|null;paymentReference:string;paymentProvider:string;paymentTransaction:string|null;previousFailedReference:string|null;retryEvidence:string|null
  ticketClosed:boolean;refundedMinor:number|null;refundReceiptMinor:number|null
  otherTickets:{ticketNo:string;ordinal:number;returned:boolean;underReview:boolean;admitted:number}[]|null
  personalRefundClosed:boolean;plannedRefundMinor:number|null;autoReviewError:string|null;caseId:string|null;caseStatus:string|null;refundId:string|null;cashStatus:string|null;unresolved:boolean;detailsMissing?:boolean;diningChanged?:boolean;awaitingZeroConsent?:boolean
}
interface TicketStatement {
  originalDishes:{orderNo:string;name:string;priceMinor:number;usedMinor:number}[]
  points:{kind:string;delta:number;remaining:number}[]
}
const yuan=(minor:number|string)=>(Number(minor)/100).toFixed(2)
const receiptLabels:Record<string,string> = {
  requested:'退款待复核', approved:'退款待执行', processing:'退款处理中',
  failed:'退款失败，待核对', rejected:'退款已驳回', cancelled:'退款已取消',
}
const retryNotice = '暂未读到最新退票进度，正在重试。'
export function TicketRefundDesk({api,auth,reference,onClose,searchRevision=0}:{api:NormalizedApiClient;auth:Pick<StaffAuthView,'permissions'>;reference:string;onClose?:()=>void;searchRevision?:number}){
  const [rows,setRows]=useState<RefundTicket[]>([]),[selected,setSelected]=useState('')
  const [revision,setRevision]=useState(0),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false)
  const [reason,setReason]=useState(''),[cash,setCash]=useState(''),[share,setShare]=useState('')
  const [cause,setCause]=useState('customer')
  const [showDetails,setShowDetails]=useState(false),[statement,setStatement]=useState<TicketStatement|null>(null)
  useEffect(()=>{
    let active=true
    setStatement(null)
    if(selected && showDetails)api.getEndpoint<{data:TicketStatement}>('/api/staff/activity-operations/table-tickets/'+selected+'/statement')
      .then(response=>{if(active)setStatement(response.data)})
      .catch(error=>{if(active)setNotice(error instanceof Error?error.message:'核算明细读取失败')})
    return ()=>{active=false}
  },[api,selected,showDetails,revision,searchRevision])
  const receipt=useRef<{identity:string;key:string}|null>(null)
  const ticket=rows.find(row=>row.id===selected)
  useEffect(()=>{
    let active=true
    setRows([]);setNotice('正在核对原票…')
    api.getEndpoint<{data:RefundTicket[]}>('/api/staff/activity-operations/ticket-refund-preview?reference='+encodeURIComponent(reference))
      .then(result=>{if(!active)return;setRows(result.data);setSelected(old=>result.data.length===1?result.data[0]!.id:result.data.some(row=>row.id===old)?old:'');setNotice(result.data.length?'':'没有找到已出票记录，请核对原支付及出票状态。')})
      .catch(e=>{if(active)setNotice(e instanceof Error?e.message:'查票失败')})
    return ()=>{active=false}
  },[api,reference,revision,searchRevision])
  useEffect(()=>{setReason('');setCash('');setShare('');setCause('customer');receipt.current=null},[selected,reference])
  async function command(path:string,body:Record<string,unknown>){
    if(busy || !ticket)return
    const identity=JSON.stringify([ticket.id,path,body])
    if(receipt.current?.identity!==identity)receipt.current={identity,key:'tt-case-'+crypto.randomUUID()}
    setBusy(true)
    try{
      await api.postEndpoint('/api/staff/activity-operations/'+path,body,{idempotencyKey:receipt.current.key})
      receipt.current=null;setRevision(n=>n+1)
    }catch(e){setNotice(e instanceof Error?e.message:'请核对原案后重试')}finally{setBusy(false)}
  }
  const used=Number(ticket?.consumedMinor??0),amount=Math.round(Number(cash)*100),customer=Math.round(Number(share)*100)
  const canRequest=auth.permissions.includes('refund.request'),canReview=auth.permissions.includes('refund.approve')
  const validAmount=cash.trim()!=='' && Number.isSafeInteger(amount) && amount>0 && amount<=(ticket?.refundLimit??0)
  const zeroCash=cash.trim()!=='' && Number(cash)===0
  const planned=ticket?.plannedRefundMinor!=null && !ticket.autoReviewError
  const followRefund = (planned && ticket?.caseStatus==='review') ||
    ['requested','approved','processing'].includes(ticket?.cashStatus ?? '')
  const receiptLabel = ticket?.ticketClosed
    ? (ticket.refundedMinor != null ? '已退款' : '已退票')
    : ticket?.refundId ? receiptLabels[ticket.cashStatus ?? ''] ?? '退款状态待核对' : null
  useEffect(()=>{
    if(!followRefund || busy)return
    let active=true,reading=false
    async function refresh(){
      if(reading || document.visibilityState!=='visible')return
      reading=true
      try{
        const result=await api.getEndpoint<{data:RefundTicket[]}>('/api/staff/activity-operations/ticket-refund-preview?reference='+encodeURIComponent(reference))
        if(active){setRows(result.data);setNotice(old=>old===retryNotice?'':old)}
      }catch{if(active)setNotice(retryNotice)}
      finally{reading=false}
    }
    const timer=window.setInterval(()=>void refresh(),5000)
    return ()=>{active=false;window.clearInterval(timer)}
  },[api,busy,followRefund,reference,selected,revision,searchRevision])
  const personalBlocked=ticket?.personalRefundClosed && cause==='customer'
  const canMerchant=canRequest && auth.permissions.includes('community.activity.manage')
  const needsPlan=!personalBlocked && used>0 && cause==='customer' && !planned
  const amountField=ticket && <label>按原条款核定退票款（元）<input type="number" min={ticket.caseId?".01":"0"} max={yuan(ticket.refundLimit)} step=".01" disabled={busy} value={cash} onChange={e=>setCash(e.target.value)}/></label>
  return <section className="ticket-refund-desk" aria-label="整桌门票退票办理">
    <div className="ticket-refund-heading">
      <h3>整桌门票退票办理</h3>
      {onClose && <button type="button" aria-label="关闭原票办理单" onClick={onClose}>关闭</button>}
    </div>
    {rows.length>1 && <label>选择原票<select disabled={busy} value={selected} onChange={e=>setSelected(e.target.value)}><option value="">请选择</option>{rows.map(r=><option key={r.id} value={r.id}>第 {r.ordinal}／{r.quantity} 张 · {r.ticketNo} · {r.name} · {r.ticketClosed?'已退票':r.tableName??'待排桌'} · {r.memberNo} · {r.maskedPhone}</option>)}</select></label>}
    {ticket && <>
      <div className="ticket-refund-summary">
        <div className="ticket-refund-identity">
          <div><span>票号</span><strong className="ticket-refund-serial">{ticket.ticketNo}</strong></div>
          <b className="ticket-refund-position">第 {ticket.ordinal} 张／共 {ticket.quantity} 张</b>
        </div>
        {receiptLabel && <div className="ticket-refund-receipt" data-final={ticket.ticketClosed}>
          <strong>{receiptLabel}</strong>
          {ticket.refundedMinor != null && <span>本票已退 ¥{yuan(ticket.refundedMinor)}</span>}
          {!ticket.ticketClosed && ticket.refundReceiptMinor != null && <span>本次申请 ¥{yuan(ticket.refundReceiptMinor)}</span>}
        </div>}
        <dl className="ticket-refund-money">
          <div><dt>本票实付</dt><dd><small>¥</small>{yuan(ticket.priceMinor)}</dd></div>
          <div><dt>{ticket.ticketClosed ? '本票还能退' : ticket.refundId ? '本票可再申请' : '原支付可退上限'}</dt><dd><small>¥</small>{yuan(ticket.refundLimit)}</dd></div>
        </dl>
        {!!ticket.otherTickets?.length && <details className="ticket-refund-siblings">
          <summary>同单其他票 · {ticket.otherTickets.length} 张</summary>
          <ul>{ticket.otherTickets.map(other => <li key={other.ticketNo}>
            <span>第 {other.ordinal} 张 · <strong>{other.ticketNo}</strong></span>
            <span>{other.returned ? '已退票' : other.underReview ? '退票办理中' : '未退票'}</span>
          </li>)}</ul>
        </details>}
        <details className="ticket-refund-terms"><summary>查看购票时约定</summary><span>{ticket.refundSchedule || '原单未保存可计算条款，需人工核实'}</span></details>
      </div>
      {ticket.cashStatus==='failed' && !ticket.ticketClosed && ticket.caseId && ticket.refundId &&
        <FailedRefundCheck key={ticket.refundId} ticket={ticket} canRequest={canRequest} busy={busy}
          onRetry={evidence=>command('table-ticket-refunds/'+ticket.caseId+'/retry',{failedRefundId:ticket.refundId,confirmedUnpaid:true,evidence})}/>}
      {ticket.retryEvidence && <p className="ticket-retry-note">原案重试 · 原失败回执 {ticket.previousFailedReference}<br/>核对记录：{ticket.retryEvidence}</p>}
      <dl className="ticket-refund-meta">
        <div><dt>票档</dt><dd>{ticket.name}{ticket.tableName ? ' · '+ticket.tableName : !ticket.ticketClosed && ' · 待排桌'}</dd></div>
        <div><dt>会员</dt><dd>{ticket.memberNo} · {ticket.maskedPhone}</dd></div>
        <div><dt>购票单</dt><dd>{ticket.orderNo}</dd></div>
      </dl>
      <p>本票赠 {ticket.giftPoints} 分 · 当前可收回 {ticket.recoverable} 分 · {ticket.detailsMissing?'补款明细待核对':`已制作完成菜品可核算 ¥${yuan(used)}`}</p>
      {used===0 && !ticket.unresolved && <p><strong>{ticket.diningChanged?'补款已重算为 ¥0.00，需发给顾客确认':ticket.awaitingZeroConsent?'零元明细已发出，待顾客确认':'菜品无需补款 ¥0.00'}</strong></p>}
      <button type="button" aria-expanded={showDetails} onClick={()=>setShowDetails(!showDetails)}>{showDetails?'收起核算明细':'查看核算明细'}</button>
      {showDetails && statement && <div><strong>本票原餐单</strong>{statement.originalDishes.length?statement.originalDishes.map((line,index)=><p key={index}>{line.orderNo} · {line.name} · 原价 ¥{yuan(line.priceMinor)} · {ticket.detailsMissing?'补款待核对':`已制作完成计入 ¥${yuan(line.usedMinor)}`}</p>):<p>{ticket.detailsMissing?'原餐单份次关联待核对':'无已制作完成的抵扣菜品'}</p>}
        <strong>本票积分流水</strong>{statement.points.map((line,index)=><p key={index}>本次 {line.delta>0?'+':''}{line.delta} 分 · 结余 {line.remaining} 分</p>)}</div>}
      {ticket.caseId && <p>原案 {ticket.caseId} · {receiptLabel ?? (ticket.caseStatus==='review'?'待核算':'已登记')}</p>}
      {ticket.autoReviewError && <p role="alert">{ticket.autoReviewError}</p>}
      {planned && ticket.caseStatus==='review' && <p>拟退票款 ¥{yuan(ticket.plannedRefundMinor!)}，顾客确认且补款收齐后自动提交复核。</p>}
      {!ticket.ticketClosed && (ticket.personalRefundClosed && !canMerchant?<p>本票已有到场登记，仅可由门店负责人按门店原因办理。</p>:ticket.unresolved?<p>{ticket.detailsMissing?'补款明细待核对，暂停收款。请核对原餐单、积分与菜品份次的关联。':'积分归属或消费状态待核对，请由主管核对原票后继续。'}</p>:!ticket.refundId && (!ticket.caseId || ticket.caseStatus==='review') && <>
        <label>退票原因<select value={cause} disabled={busy} onChange={e=>setCause(e.target.value)}><option value="customer">顾客原因</option>{canMerchant && <option value="merchant">门店原因</option>}</select></label>
        {personalBlocked?<p>本票已有到场登记，无法办理个人原因退票。</p>:<>
        <label>办理依据<input value={reason} maxLength={500} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
        {canRequest && (needsPlan || (ticket.caseId && (used===0 || cause==='merchant'))) && amountField}
        {!ticket.caseId?canRequest && <button disabled={busy||reason.trim().length<2||(needsPlan&&!validAmount&&!zeroCash)} onClick={()=>void command('table-tickets/'+ticket.id+'/refund-request',{reason:reason.trim(),previewVersion:ticket.previewVersion,...(cause==='merchant'?{cause:'merchant'}:{}),...(needsPlan&&validAmount?{refundAmountMinor:amount}:{})})}>受理本票退票</button>:<>
          {needsPlan && canRequest && <button disabled={busy||!validAmount||reason.trim().length<2} onClick={()=>void command('table-tickets/'+ticket.id+'/refund-request',{reason:reason.trim(),refundAmountMinor:amount})}>核定原票款，收齐后自动送审</button>}
          {needsPlan && !canRequest && <p>请有退款申请权限的同事在原案核定票款。</p>}

          {ticket.diningChanged && used===0 && canReview && <button disabled={busy||reason.trim().length<2}
            onClick={()=>void command('table-ticket-refunds/'+ticket.caseId+'/dining',{customerMinor:0,merchantMinor:0,reason:reason.trim()})}>发送零元明细给顾客重新确认</button>}
          {used>0 && cause==='customer' && canReview && <div><label>核定顾客应补（元）<input type="number" min="0" max={yuan(used)} step=".01" value={share} onChange={e=>setShare(e.target.value)}/></label>
            {share!=='' && customer>=0 && customer<=used && <p>门店承担 ¥{yuan(used-customer)}</p>}
            <button disabled={busy||(needsPlan&&!validAmount)||!share||!Number.isSafeInteger(customer)||customer<0||customer>used||reason.trim().length<2} onClick={()=>void command('table-ticket-refunds/'+ticket.caseId+'/dining',{customerMinor:customer,merchantMinor:used-customer,reason:reason.trim(),...(needsPlan?{refundAmountMinor:amount}:{})})}>确认分摊并发给顾客</button></div>}
          {canRequest && ((used===0 && !ticket.diningChanged && !ticket.awaitingZeroConsent) || cause==='merchant') && <>
          <button disabled={busy||reason.trim().length<2||!Number.isSafeInteger(amount)||amount<=0||amount>ticket.refundLimit} onClick={()=>void command('table-ticket-refunds/'+ticket.caseId+'/submit',{amountMinor:amount,...(cause==='merchant'?{merchantReason:reason.trim()}:{})})}>提交原路退款复核</button></>}
        </>}
        </>}
      </>)}
    </>}
    {notice && <p role="status">{notice}</p>}
    <button disabled={busy} onClick={()=>setRevision(n=>n+1)}>刷新原案</button>
  </section>
}

export function FailedRefundCheck({ticket,canRequest,busy,onRetry,eligible=true}:{ticket:Pick<RefundTicket,
  'paymentProvider'|'paymentTransaction'|'paymentReference'|'refundPublicId'|'channelReference'|'refundReceiptMinor'>;
  canRequest:boolean;busy:boolean;eligible?:boolean;onRetry:(evidence:string)=>Promise<unknown>}){
  const [evidence,setEvidence]=useState(''),[confirmed,setConfirmed]=useState(false)
  return <section className="ticket-retry-check" aria-label="核对失败退款">
    <h4>核对失败退款</h4>
    <p>请查原渠道流水或现金交接记录，核实这笔款是否已经退给顾客。</p>
    <dl><dt>原收款渠道</dt><dd>{providerLabel(ticket.paymentProvider)}</dd>
      {ticket.paymentProvider!=='cash' && ticket.paymentTransaction && <><dt>渠道流水</dt><dd>{ticket.paymentTransaction}</dd></>}
      <dt>原支付单</dt><dd>{ticket.paymentReference}</dd><dt>原退款单</dt><dd>{ticket.refundPublicId}</dd>
      <dt>失败回执</dt><dd>{ticket.channelReference || '回执待核对'}</dd></dl>
    {!eligible && <p role="status">原渠道结果或失败凭据待核对，暂停重试。</p>}
    {eligible && canRequest && ticket.channelReference && <>
      <label>核对凭据<input value={evidence} disabled={busy} maxLength={500} placeholder="填写渠道查询单号或现金交接记录" onChange={e=>{setEvidence(e.target.value);setConfirmed(false)}}/></label>
      <label className="ticket-retry-confirm"><input type="checkbox" checked={confirmed} disabled={busy || evidence.trim().length<4} onChange={e=>setConfirmed(e.target.checked)}/>已核对原渠道，确认这笔款未退给顾客</label>
      <button type="button" disabled={busy || !confirmed || evidence.trim().length<4} onClick={()=>void onRetry(evidence.trim())}>重新提交复核 · ¥{yuan(ticket.refundReceiptMinor??0)}</button>
      <small>提交后由另一名有权限的员工复核。</small>
    </>}
  </section>
}
