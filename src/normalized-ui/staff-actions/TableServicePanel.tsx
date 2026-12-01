import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {TableServiceApi,TableServiceApiError} from './table-service-api'
import type {ServiceDetail,ServiceOptions,ServiceSession,ServiceTable} from '../../shared/table-service'
import './table-service.css'
const time=(value:string)=>new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
const message=(e:unknown)=>e instanceof Error?e.message:'服务记录暂不可用'
export function PrimaryServiceSelect({tableId,staffSessionId,value,onChange}:{tableId:string;staffSessionId?:string;value:string;onChange:(id:string)=>void}) {
 const api=useMemo(()=>new TableServiceApi(staffSessionId),[staffSessionId])
 const [options,setOptions]=useState<ServiceOptions|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0)
 useEffect(()=>{const ac=new AbortController();setOptions(null);setError('');onChange('')
  void api.options(tableId,ac.signal).then(data=>{if(!ac.signal.aborted){setOptions(data);onChange(data.suggestedPrimaryId??'')}}).catch(e=>{if(!ac.signal.aborted)setError(message(e))})
  return ()=>ac.abort()
 },[api,tableId,retry,onChange])
 return <div className="table-service-primary"><label>主服务员（必选）<select aria-label="主服务员（必选）" value={value} disabled={!options} onChange={e=>onChange(e.target.value)}><option value="">{options?'请选择本次主服务员':'正在读取员工…'}</option>{options?.employees.map(e=><option key={e.id} value={e.id}>{e.name} · {e.code}</option>)}</select></label>{error&&<p role="alert">{error}<button type="button" onClick={()=>setRetry(v=>v+1)}>重新读取人员</button></p>}<small>开台操作人单独记录；请确认实际负责本桌的人。</small></div>
}
export function TableServiceLauncher({onOpen}:{onOpen:()=>void}) {
 return <button className="table-service-launcher" type="button" onClick={onOpen}>全店桌台服务记录</button>
}
export function TableServiceDirectory({staffSessionId,canHandover,onClose}:{staffSessionId:string;canHandover:boolean;onClose:()=>void}) {
 return createPortal(<ServiceDirectory staffSessionId={staffSessionId} canHandover={canHandover} onClose={onClose}/>,document.body)
}
function ServiceDirectory({staffSessionId,canHandover,onClose}:{staffSessionId:string;canHandover:boolean;onClose:()=>void}) {
 const api=useMemo(()=>new TableServiceApi(staffSessionId),[staffSessionId]),[tables,setTables]=useState<ServiceTable[]>([]),[selected,setSelected]=useState<string|null>(null),[error,setError]=useState(''),[search,setSearch]=useState(''),[refresh,setRefresh]=useState(0)
 const dialog=useRef<HTMLDialogElement>(null)
 useLayoutEffect(()=>{
   const el=dialog.current
   const opener=document.activeElement
   el?.showModal()
   return ()=>{
     el?.close()
     if(opener instanceof HTMLElement && opener.isConnected) opener.focus({preventScroll:true})
   }
 },[])
 useEffect(()=>{const ac=new AbortController();setError('');void api.tables(ac.signal).then(setTables).catch(e=>{if(!ac.signal.aborted)setError(message(e))});return()=>ac.abort()},[api,refresh])
 return <dialog ref={dialog} className="table-service-dialog" aria-label="全店桌台服务记录" onCancel={onClose}><header><h2>全店桌台服务记录</h2><button type="button" autoFocus onClick={onClose}>关闭</button></header><p>本门店员工均可查看；仅有责任分配权限的员工可交接。</p><input aria-label="搜索服务记录桌台" placeholder="搜索桌号或区域" value={search} onChange={e=>setSearch(e.target.value)}/><button type="button" onClick={()=>setRefresh(v=>v+1)}>刷新桌台</button>{error&&<p role="alert">{error}</p>}<div className="table-service-grid">{tables.filter(t=>`${t.code} ${t.name} ${t.area}`.toLowerCase().includes(search.toLowerCase())).map(t=><button key={t.id} type="button" aria-pressed={selected===t.id} onClick={()=>setSelected(t.id)}><strong>{t.code} · {t.area}</strong><span>{t.sessionId?`主服务：${t.primaryName??'待确认'}`:'空闲 · 查看往期'}</span></button>)}</div>{selected&&<TableServicePanel key={selected} tableId={selected} staffSessionId={staffSessionId} canHandover={canHandover} onChanged={()=>setRefresh(v=>v+1)}/>}</dialog>
}
export function TableServicePanel({tableId,staffSessionId,canHandover,onChanged,compact=false}:{tableId:string;staffSessionId?:string;canHandover:boolean;onChanged?:()=>void;compact?:boolean}) {
 const api=useMemo(()=>new TableServiceApi(staffSessionId),[staffSessionId])
 const [sessions,setSessions]=useState<ServiceSession[]>([]),[sessionId,setSessionId]=useState(''),[page,setPage]=useState(0),[hasMore,setHasMore]=useState(false),[error,setError]=useState(''),[refresh,setRefresh]=useState(0)
 useEffect(()=>{const ac=new AbortController();setError('');setSessions([]);setSessionId('')
  void api.sessions(tableId,page,ac.signal).then(data=>{if(!ac.signal.aborted){setSessions(data.sessions);setHasMore(data.hasMore);setSessionId(data.sessions[0]?.id??'')}}).catch(e=>{if(!ac.signal.aborted)setError(message(e))});return()=>ac.abort()
 },[api,tableId,page,refresh])
 return <section className="table-service-panel" aria-label="桌台服务人员与历史"><header><h3>服务人员与历史</h3><button type="button" onClick={()=>setRefresh(v=>v+1)}>刷新服务记录</button></header>{error&&<p role="alert">{error}</p>}<details open={!compact}><summary>选择本次／往期桌次</summary><label>本次／往期桌次<select aria-label="本次／往期桌次" value={sessionId} onChange={e=>setSessionId(e.target.value)}>{sessions.map(s=><option key={s.id} value={s.id}>{s.status==='open'||s.status==='closing'?'营业中':'往期'} · {s.tableCode} · {time(s.openedAt)}</option>)}</select></label>{!error&&!sessions.length&&<p>尚无可显示的桌次记录。</p>}{(page > 0 || hasMore) && <nav aria-label="桌次翻页"><button type="button" disabled={page===0} onClick={()=>setPage(p=>p-1)}>较新桌次</button><button type="button" disabled={!hasMore} onClick={()=>setPage(p=>p+1)}>更早桌次</button></nav>}</details>{sessionId&&<ServiceSessionDetail key={`${sessionId}:${refresh}`} api={api} sessionId={sessionId} staffSessionId={staffSessionId} canHandover={canHandover} onChanged={onChanged} compact={compact}/>}</section>
}
function ServiceSessionDetail({api,sessionId,staffSessionId,canHandover,onChanged,compact}:{api:TableServiceApi;sessionId:string;staffSessionId?:string;canHandover:boolean;onChanged?:()=>void;compact:boolean}) {
 const [data,setData]=useState<ServiceDetail|null>(null),[error,setError]=useState(''),[changesPage,setChangesPage]=useState(0),[activitiesPage,setActivitiesPage]=useState(0),[refresh,setRefresh]=useState(0)
 const [options,setOptions]=useState<ServiceOptions|null>(null),[target,setTarget]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false)
 type Pending={employeeId:string;expectedRevision:number;reason:string}
 const storageKey=`mbox.service-handover:${staffSessionId}:${sessionId}`
 const [pending,setPending]=useState<Pending|null>(()=>{try{const p=JSON.parse(sessionStorage.getItem(storageKey)??'null');return p&&typeof p.employeeId==='string'&&Number.isInteger(p.expectedRevision)&&typeof p.reason==='string'?p:null}catch{return null}})
 useEffect(()=>{const ac=new AbortController();setData(null);setError('');void api.detail(sessionId,changesPage,activitiesPage,ac.signal).then(d=>{if(!ac.signal.aborted)setData(d)}).catch(e=>{if(!ac.signal.aborted)setError(message(e))});return()=>ac.abort()},[api,sessionId,changesPage,activitiesPage,refresh])
 const detailTableId=data?.session.tableId
 useEffect(()=>{if(!detailTableId||!canHandover)return;const ac=new AbortController();void api.options(detailTableId,ac.signal).then(setOptions).catch(e=>{if(!ac.signal.aborted)setError(message(e))});return()=>ac.abort()},[api,canHandover,detailTableId])
 const handover=async()=>{if(!data||busy)return;const input=pending??{employeeId:target,expectedRevision:data.session.revision,reason:reason.trim()};setPending(input);setBusy(true);setError('');try{sessionStorage.setItem(storageKey,JSON.stringify(input))}catch{/* Same-view retry remains available. */}
  try{await api.handover(sessionId,input);sessionStorage.removeItem(storageKey);setPending(null);setReason('');setTarget('');setRefresh(v=>v+1);onChanged?.()}catch(e){if(e instanceof TableServiceApiError&&e.notCommitted){sessionStorage.removeItem(storageKey);setPending(null);setRefresh(v=>v+1)}setError(`${message(e)}。请核对当前负责人${e instanceof TableServiceApiError&&e.notCommitted?'后重新选择':'，并使用原请求重试'}。`)}finally{setBusy(false)}
 }
 return <div aria-busy={busy}>{error&&<p role="alert">{error}</p>}{!data?<p>正在读取服务历史…</p>:<><p><strong>{data.session.status==='open'||data.session.status==='closing'?'当前主服务员':'本次最后主服务员'}：{data.session.primaryName??'待确认（旧记录未保存）'}</strong>{data.session.primaryCode&&<small> · 员工账号：{data.session.primaryCode}</small>}{data.session.primaryStatus&&data.session.primaryStatus!=='active'&&' · 账号已停用，请交接'}</p>
 {canHandover && data.session.status === 'open' && <details className="table-service-transfer" open={!compact}>
   <summary>{data.session.primaryId ? '交接本桌' : '指定本桌主服务员'} · {data.session.tableCode}</summary>
   <fieldset disabled={busy||pending!==null}><legend>{data.session.primaryId?'交接主服务员':'确认本次主服务员'}</legend><label>接手员工<select aria-label="接手员工" value={target} onChange={e=>setTarget(e.target.value)}><option value="">请选择接手员工</option>{options?.employees.filter(e=>e.id!==data.session.primaryId).map(e=><option key={e.id} value={e.id}>{e.name} · {e.code}</option>)}</select></label><label>交接原因<input aria-label="交接原因" value={reason} maxLength={1000} onChange={e=>setReason(e.target.value)}/></label><button type="button" disabled={!target||reason.trim().length<2} onClick={()=>void handover()}>确认交接</button></fieldset>
 </details>}
 {pending&&<p role="status">有一笔交接结果待核对。<button type="button" disabled={busy||!canHandover} onClick={()=>void handover()}>原请求重试</button></p>}
<p>开台操作人：{data.session.openedBy??'未记录'} · {time(data.session.openedAt)}</p><p>当前候补／支援安排：{data.helpers.map(h=>`${h.name}（${h.type==='backup'?'候补':'临时支援'}）`).join('、')||'无'}；安排不代表已实际服务。</p>
 <details open={!compact}><summary>查看交接与实际服务记录</summary>
 <h4>负责人及交接历史</h4>{!data.changes.length&&<p>暂无负责人记录；不会按当前排班补写历史。</p>}<ol>{data.changes.map(c=><li key={c.id}><strong>{c.fromName??(c.revision===0?'开台确认':'原负责人未记录')} → {c.toName}</strong><span>{time(c.occurredAt)} · 操作人：{c.actorName}（{c.actorCode}）</span><span>服务账号：{c.fromCode??'未记录'} → {c.toCode}</span><span>{c.reason}</span></li>)}</ol>{(changesPage > 0 || data.changesHasMore) && <nav aria-label="交接翻页"><button type="button" disabled={!changesPage} onClick={()=>setChangesPage(p=>p-1)}>较新交接</button><button type="button" disabled={!data.changesHasMore} onClick={()=>setChangesPage(p=>p+1)}>更早交接</button></nav>}
 <h4>实际服务操作记录</h4>{data.activities.length > 0 && <p>仅展示系统记录的操作；共享取餐屏显示授权账号，不能据此确认现场取餐者身份。</p>}{!data.activities.length&&<p>本次桌次暂无已记录的服务操作。</p>}<ol>{data.activities.map(a=><li key={a.id}><strong>{a.actorName??(a.actorId?'员工姓名不可用':'系统／顾客触发')} · {eventLabel(a.event)}</strong><span>{serviceTitle(a.title)} · {time(a.occurredAt)}{a.actorCode&&` · 员工账号：${a.actorCode}`}</span></li>)}</ol>{(activitiesPage > 0 || data.activitiesHasMore) && <nav aria-label="服务操作翻页"><button type="button" disabled={!activitiesPage} onClick={()=>setActivitiesPage(p=>p-1)}>较新操作</button><button type="button" disabled={!data.activitiesHasMore} onClick={()=>setActivitiesPage(p=>p+1)}>更早操作</button></nav>}</details></>}</div>
}
function eventLabel(event:string){return ({'task.created':'创建服务请求','task.acknowledged':'接单','task.in_progress':'开始处理','task.completed':'完成服务','task.cancelled':'取消服务','task.expired':'服务超时','task.accepted':'接单制作','task.preparing':'开始制作','task.ready':'出品就绪','task.failed':'出品失败','quantity.started':'开始制作（按份）','quantity.ready':'出品就绪（按份）','quantity.delivered':'确认送达（按份）','task.remake_start':'开始重做','task.remake_complete':'重做出品就绪','task.remake_deliver':'重做送达','kds.deliver':'确认送达','task.reminded':'服务提醒','task.escalated':'服务升级处理','kds.completeAndDeliver':'完成并送达','production.handoff':'制作任务交接','pickup.taken':'确认取餐','pickup.undone':'撤销取餐','kds.accepted':'接单制作','kds.preparing':'开始制作','kds.ready':'出品就绪','kds.delivered':'确认送达','kds.cancelled':'取消出品'} as Record<string,string>)[event]??'其他服务操作'}
function serviceTitle(title:string){return ({'guest.call_staff':'顾客呼叫','call_staff':'顾客呼叫','goods.redelivery':'商品补送'} as Record<string,string>)[title]??(/^[a-z][a-z0-9_.]+$/.test(title)?'服务请求':title)}
