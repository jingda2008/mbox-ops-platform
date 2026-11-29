import {useCallback, useEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import type {BarTicketRecord} from '../../shared/bar-ticket-history'
import {NormalizedApiError, type NormalizedApiClient} from '../../normalized-api'
import './bar-ticket-lookup.css'

const statuses: Record<string,string> = {
  pending:'排队中', printing:'打印中', printed:'打印程序已回报完成', failed:'等待自动重试', dead:'已停止尝试', cancelled:'已取消',
}
function printStatus(job: {status:string; failureCode:string | null}, blocked=false) {
  if (blocked && ['pending','failed'].includes(job.status)) return '已拦截，停止派发'
  if (blocked && job.status==='printing') return '已交打印，出纸待核对'
  if (job.status==='dead' && job.failureCode) return '已停止尝试，请现场核对出纸'
  return statuses[job.status] ?? job.status
}

interface Filter {day: string; table: string}

export function BarTicketLookup({api,sessionId,employeeId}:{api:NormalizedApiClient; sessionId:string; employeeId:string}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const storageKey = 'mbox.bar-ticket-search:' + sessionId
  const recoveryKey = storageKey + ':awaiting-copy'
  const [awaitingCopy,setAwaitingCopy] = useState<Set<string>>(()=>{
    try {
      const ids:unknown = JSON.parse(sessionStorage.getItem(recoveryKey) ?? '[]')
      if (Array.isArray(ids)) return new Set(ids.filter(id=>typeof id==='string'))
    } catch { /* Keep the current tab usable when storage is unavailable. */ }
    return new Set()
  })
  const awaiting = useRef(awaitingCopy)
  const markAwaiting = useCallback((ids:string[], waiting:boolean)=>{
    if (!ids.some(id=>awaiting.current.has(id)!==waiting)) return
    const next = new Set(awaiting.current)
    for (const id of ids) {
      if (waiting) next.add(id)
      else next.delete(id)
    }
    awaiting.current=next
    setAwaitingCopy(next)
    try {sessionStorage.setItem(recoveryKey,JSON.stringify([...next]))} catch { /* The in-memory guard remains active. */ }
  },[recoveryKey])
  const [filter,setFilter] = useState<Filter>({day:'',table:''})
  const [rows,setRows] = useState<BarTicketRecord[] | null>(null)
  const [readSucceeded,setReadSucceeded] = useState(false)
  const [confirm,setConfirm] = useState<string | null>(null)
  const [message,setMessage] = useState('')
  const [busy,setBusy] = useState(false)
  const pending = useRef(false)
  const controller = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  useEffect(()=>{
    mounted.current=true
    return ()=>{mounted.current=false; controller.current?.abort()}
  },[])

  const read = useCallback(async (filter:Filter, verifyCopyOf?:string) => {
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    const params = new URLSearchParams()
    if (filter.day) params.set('day',filter.day)
    if (filter.table.trim()) params.set('table',filter.table.trim())
    // A missing POST response can race the commit. Only read again, even if
    // the first successful GET still shows an original without its copy.
    const delays = verifyCopyOf ? [0,300,1000] : [0]
    for (const [attempt,delay] of delays.entries()) {
      if (delay) await new Promise(resolve=>window.setTimeout(resolve,delay))
      if (abort.signal.aborted) return
      try {
        const response = await api.getEndpoint<{data:{day:string;tickets:BarTicketRecord[]}}>(
          '/api/hardware/bar-tickets?' + params,{signal:abort.signal})
        if (abort.signal.aborted) return
        const normalized = {...filter,day:response.data.day}
        const tickets = response.data.tickets
        setReadSucceeded(true)
        setFilter(normalized)
        setRows(filter.table.trim() ? tickets : null)
        markAwaiting(tickets.filter(row=>row.copies.length>0).map(row=>row.id),false)
        try {sessionStorage.setItem(storageKey,JSON.stringify(normalized))} catch { /* Search also works without storage. */ }
        if (!verifyCopyOf || !awaiting.current.has(verifyCopyOf)) return
      } catch (error) {
        if (abort.signal.aborted) return
        setReadSucceeded(false)
        if (!(error instanceof NormalizedApiError && error.retryable) || attempt===delays.length-1) throw error
      }
    }
  },[api,storageKey,markAwaiting])

  useEffect(()=>{
    if (!rows?.some(row=>[row,...row.copies].some(job=>['pending','printing','failed'].includes(job.status)))) return
    let refreshing=false
    const timer=window.setInterval(()=>{
      if (refreshing || document.visibilityState !== 'visible' || !dialog.current?.open || pending.current) return
      refreshing=true
      void read(filter).catch(error=>{
        if (error?.name !== 'AbortError') setMessage('状态更新暂未成功，可再次查询原票。')
      }).finally(()=>{refreshing=false})
    },5000)
    return ()=>window.clearInterval(timer)
  },[filter,read,rows])

  async function search(next:Filter) {
    if (pending.current) return
    pending.current = true
    setBusy(true); setFilter(next); setRows(null); setConfirm(null); setMessage('')
    try { await read(next) }
    catch (error) {setMessage(error instanceof Error ? error.message : '未能读取原票')}
    finally {pending.current=false; setBusy(false)}
  }

  function open() {
    dialog.current?.showModal()
    let next = filter
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')
      if (saved && typeof saved.day==='string' && typeof saved.table==='string') next=saved
    } catch { /* Fall back to the current business day from the server. */ }
    void search(next)
  }

  async function reprint(id:string) {
    if (pending.current || confirm !== id) return
    const original = rows?.find(row=>row.id===id)
    if (!original || original.blockReason !== null || original.copies.length || !readSucceeded) return
    controller.current?.abort()
    pending.current=true; setBusy(true); setConfirm(null); setReadSucceeded(false)
    // Persist before sending so a refresh while the POST is in flight also
    // restores the read-only path for this original.
    markAwaiting([id],true)
    setMessage('正在核对补打记录。')
    let rejection=''
    try {
      await api.postEndpoint('/api/hardware/bar-tickets/'+id+'/reprint',{confirmMissingPaper:true},
        {idempotencyKey:'bar-copy:'+employeeId+':'+id})
    } catch (error) {
      if (!mounted.current) return
      if (error instanceof NormalizedApiError && (error.commitDisposition==='not_committed'
        || [400,401,403,404,422].includes(error.status ?? 0))) {
        rejection=error.message
        markAwaiting([id],false)
      }
    }
    if (!mounted.current) return
    try {
      await read(filter,rejection ? undefined : id)
      setMessage(rejection || (awaiting.current.has(id) ? '已重新查询，请核对原票的补打记录。' : '已找到补打记录，请核对吧台纸票。'))
    } catch (error) {
      if (error instanceof NormalizedApiError && [401,403].includes(error.status ?? 0)) setRows(null)
      setMessage(rejection || '补打状态尚未读到，请点击「查询原票」恢复结果。')
    }
    finally {pending.current=false; setBusy(false)}
  }

  function edit(next:Filter) { controller.current?.abort(); setFilter(next); setRows(null); setConfirm(null); setMessage('') }
  return <><button type="button" onClick={open}>查酒水原票</button>{createPortal(
    <dialog ref={dialog} className="bar-ticket-dialog" aria-label="查询吧台酒水原票">
      <header><h2>吧台酒水原票</h2><button type="button" onClick={()=>dialog.current?.close()}>关闭</button></header>
      <form onSubmit={event=>{event.preventDefault();void search(filter)}}>
        <label>营业日<input required type="date" value={filter.day} disabled={busy}
          onChange={e=>edit({...filter,day:e.target.value})}/></label>
        <label>桌号<input required maxLength={64} placeholder="原桌号或转入桌号" value={filter.table} disabled={busy}
          onChange={e=>edit({...filter,table:e.target.value})}/></label>
        <button disabled={busy || !filter.table.trim()}>{busy?'核对中…':'查询原票'}</button>
      </form>
      {message && <p role="status">{message}</p>}
      {rows?.length===0 && <p>这个营业日和桌号没有查到酒水原票。</p>}
      {rows?.map(row=><article key={row.id}>
        <strong>{row.originalTable ?? '桌号未留存'}{row.currentTable && row.currentTable!==row.originalTable?' → '+row.currentTable:''}
          {' · '+new Date(row.createdAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}</strong>
        <p>原票号 {row.reference}</p><small>打印任务 {row.id}</small>
        <ul>{row.lines.map((line,index)=><li key={index}>{line.name} × {line.quantity ?? '数量未留存'}{line.note && <small> · {line.note}</small>}</li>)}</ul>
        <p>原票 · {printStatus(row)}</p>
        {row.copies.length>0 && row.blockReason && <p>{row.blockReason}，请勿据此副本制作或取送。</p>}
        {row.copies.length ? row.copies.map(copy=><p key={copy.id}>补打 · {printStatus(copy,Boolean(row.blockReason))}<br/><small>{copy.id}</small></p>)
          : row.blockReason ? <p>{row.blockReason}</p>
          : awaitingCopy.has(row.id) && !readSucceeded ? <p>补打结果待核对，请点击「查询原票」读取已有记录。</p>
          : confirm===row.id ? <div><p>{awaitingCopy.has(row.id) ? '服务器尚未查到副本。请再次核对现场，确认后沿用原申请重试。' : '请先核对吧台纸票、已制作和停做记录。每张原票只能补打一份。'}</p>
              <button disabled={busy} onClick={()=>void reprint(row.id)}>{awaitingCopy.has(row.id) ? '确认未出纸，重试原申请' : '确认未出纸，补打一份'}</button>
              <button onClick={()=>setConfirm(null)}>取消</button></div>
          : <button disabled={busy || !readSucceeded} onClick={()=>setConfirm(row.id)}>{awaitingCopy.has(row.id) ? '重试原补打申请' : '核对后补打'}</button>}
      </article>)}
    </dialog>,document.body)}</>
}
