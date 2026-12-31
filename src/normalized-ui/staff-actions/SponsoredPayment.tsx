import {useEffect,useEffectEvent,useRef,useState} from 'react'
import {STAFF_SESSION_BINDING_HEADER} from '../../shared/staff-session-binding'
import {executeRecoverableCommand} from '../recoverable-command'
import './sponsored-payment.css'

export type Sponsor={id:string;home:string;tail:string;remaining:number;who:string;expires:string;tables:string[]}
type Board={features:{authorize:boolean;pay:boolean;batch:boolean};manage:boolean;grants:Sponsor[];choices:{id:string;code:string;version:string}[]}
type Member={memberNo:string;phoneTail:string|null;available:number;last?:{cap:number;used:number}}
type Props={session:string;code:string;staffSessionId?:string;selected:Sponsor|null;busy:boolean;choose:(value:Sponsor|null)=>void}
export function SponsoredPayment(props:Props){
 const [show,setShow]=useState(false)
 const [quick,setQuick]=useState<Sponsor|null>(null)
 const {busy,staffSessionId,session,selected}=props
 useEffect(()=>{
   if(busy||show||selected)return
   const controller=new AbortController()
   const headers=new Headers({'content-type':'application/json'})
   if(staffSessionId)headers.set(STAFF_SESSION_BINDING_HEADER,staffSessionId)
   void fetch('/api/commerce/points-sponsorship',{method:'POST',credentials:'include',headers,
     body:JSON.stringify({action:'option',tableSessionId:session}),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(6000)])})
     .then(async response=>response.ok?(await response.json()).data as Board:null)
     .then(board=>{if(!controller.signal.aborted)setQuick(board?.features?.pay&&board.grants.length===1?board.grants[0]!:null)})
     .catch(()=>{if(!controller.signal.aborted)setQuick(null)})
   return ()=>controller.abort()
 },[busy,staffSessionId,session,selected,show])
 const enabled=quick&&quick.remaining>0&&new Date(quick.expires).getTime()>Date.now()?quick:null
 return <>
   <button type="button" disabled={props.busy} className={props.selected?'is-active':''}
     aria-pressed={!!props.selected} onClick={()=>{
       if(!selected&&enabled)props.choose(enabled)
       else{setQuick(null);setShow(true)}
     }}>{selected?selected.home+' 代付':enabled?enabled.home+' 代付':'会员代付'}</button>
   {show&&<SponsorDialog {...props} close={()=>setShow(false)}/>}
 </>
}
function SponsorDialog({session,code,staffSessionId,choose,close}:Props&{close:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null)
 const [board,setBoard]=useState<Board|null>(null),[member,setMember]=useState<Member|null>(null)
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[number,setNumber]=useState('')
 const [tables,setTables]=useState([session]),[cap,setCap]=useState(''),[hours,setHours]=useState('4')
 const [who,setWho]=useState('本次所选桌的同行客人'),[consent,setConsent]=useState(false),[stop,setStop]=useState(false)
 const controller=useRef<AbortController|null>(null)
 async function post<T>(action:string,values:object={},signal?:AbortSignal):Promise<T>{
   const headers=new Headers({'content-type':'application/json'})
   if(staffSessionId)headers.set(STAFF_SESSION_BINDING_HEADER,staffSessionId)
   const send=async(key?:string)=>{
   if(key)headers.set('idempotency-key',key)
   const response=await fetch('/api/commerce/points-sponsorship',{method:'POST',credentials:'include',headers,
     body:JSON.stringify({action,tableSessionId:session,...values}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)})
   const body=await response.json()
   if(!response.ok)throw new Error(body.error?.message??'未能核对代付')
   return body.data as T
   }
   if(action==='authorize'||action==='revoke')return executeRecoverableCommand('sponsor:'+staffSessionId+':'+session,{action,values},crypto.randomUUID(),send)
   return send()
 }
 async function run(work:(signal:AbortSignal)=>Promise<void>){
   if(controller.current)return
   const c=new AbortController()
   controller.current=c;setError('');setBusy(true)
   try{await work(c.signal)}catch(e){
     if(!c.signal.aborted)setError(e instanceof Error&&e.name==='Error'?e.message:'结果待核对，请刷新原授权')
   }finally{if(!c.signal.aborted){controller.current=null;setBusy(false)}}
 }
 async function refresh(signal:AbortSignal){
   const current=await post<Board>('board',{},signal)
   if(!signal.aborted){setBoard(current);setStop(false);setConsent(false)}
 }
 const initialLoad=useEffectEvent(()=>{void run(refresh)})
 useEffect(()=>{
   const node=dialog.current!
   node.showModal()
   initialLoad()
   return()=>{controller.current?.abort();controller.current=null;node.close()}
 },[]) // Session-bound parent remounts when the staff or table changes.
 const grant=board?.grants[0]
 const enabled=board?.choices.some(t=>t.id===session)
 const identify=()=>run(async signal=>{
   const m=await post<Member>('identify',{number},signal)
   if(!signal.aborted){setMember(m);setCap('');setConsent(false)}
 })
 return <dialog className="sponsor-dialog" aria-label="会员代付" ref={dialog} onCancel={e=>{e.preventDefault();if(!busy)close()}}>
   <header><strong>{code} · 会员代付</strong><button disabled={busy} type="button" onClick={close}>返回</button></header>
   {busy&&<p role="status">正在核对代付…</p>}
   {error&&<div role="alert">{error} <button type="button" disabled={busy} onClick={()=>void run(refresh)}>刷新授权</button></div>}
   <fieldset disabled={busy}>
   {board&&!board.features?.pay&&<p>新单代付暂停。可核对原授权和已付订单。</p>}
   {grant?<><strong>{grant.home} · 会员尾号 {grant.tail}</strong>
     <p>{grant.tables.join('、')}　{grant.who}</p>
     <p>授权剩余 {grant.remaining} 分 · 截至 {new Date(grant.expires).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}</p>
     {!stop&&<button className="sponsor-primary" type="button" disabled={!board?.features?.pay||grant.remaining<=0} onClick={()=>{choose(grant);close()}}>本单用 {grant.home} 会员积分</button>}
     {board?.manage&&(stop?<><p>所选各桌都将停止代付，已付订单保留。</p>
       <button type="button" onClick={()=>void run(async signal=>{await post('revoke',{id:grant.id},signal);choose(null);await refresh(signal)})}>确认停止全部代付</button>
       <button type="button" onClick={()=>setStop(false)}>取消</button></>:<button type="button" onClick={()=>setStop(true)}>停止本次代付</button>)}
   </>:board&&(!board.manage?<p>本桌暂无代付。请由有全桌权限的经理、收银或老板在持票人所在桌登记。</p>:
   !board.features?.authorize?<p>已暂停登记新代付。</p>:!enabled?<p>当前桌次已变化或已预收，请按原结算方式办理。</p>:<>
     {!member&&<><p>请从持票人所在桌登记，当前为 {code}。</p>
     <label>手机号或会员号<input autoComplete="off" maxLength={80} value={number} onChange={e=>{setNumber(e.target.value);setMember(null);setConsent(false)}}
       onKeyDown={e=>{if(e.key==='Enter'&&number.trim()){e.preventDefault();void identify()}}}/></label></>}
     {!member?<button type="button" className="sponsor-primary" disabled={!number.trim()} onClick={()=>void identify()}>核对会员</button>:<>
       <div className="sponsor-member"><strong>会员 {member.memberNo}<br/>{member.phoneTail?'手机尾号 '+member.phoneTail:'未登记手机'}</strong>
       <button type="button" onClick={()=>{setNumber('');setMember(null);setConsent(false);setTables([session])}}>重选</button></div>
       <p>账户可用 {member.available} 分，含历史余额。请选择代付桌。</p>
       {member.last&&<p>上次授权 {member.last.cap} 分，已用 {member.last.used} 分。请只填本次同意追加的额度。</p>}
       <div className="sponsor-tables">{board.choices.slice().sort((a,b)=>a.code.localeCompare(b.code,'zh-CN',{numeric:true})).map(t=>
         <button key={t.id} type="button" aria-pressed={tables.includes(t.id)} disabled={t.id===session} onClick={()=>{
           setTables(tables.includes(t.id)?tables.filter(id=>id!==t.id):[...tables,t.id]);setConsent(false)
         }}>{t.code}</button>)}</div>
       <label>可加单人<input value={who} maxLength={80} onChange={e=>{setWho(e.target.value);setConsent(false)}}/></label>
       <div className="sponsor-limits"><label>共用上限（分）<input inputMode="numeric" placeholder="本人同意的额度" value={cap} onChange={e=>{setCap(e.target.value);setConsent(false)}}/></label>
        <label>有效小时（1–24）<input inputMode="numeric" value={hours} onChange={e=>{setHours(e.target.value);setConsent(false)}}/></label></div>
       <label className="sponsor-consent"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>已核对本人凭据，确认以上桌、加单人、额度和时长</label>
       <button type="button" className="sponsor-primary" disabled={!consent||!who.trim()||!Number.isInteger(+cap)||+cap<1||+cap>member.available||!Number.isInteger(+hours)||+hours<1||+hours>24} onClick={()=>void run(async signal=>{
         const saved=await post<{id:string}>('authorize',{number,memberNo:member.memberNo,cap:+cap,hours:+hours,who,consent,tables:board.choices.filter(t=>tables.includes(t.id))},signal)
         const read=await post<Board>('board',{},signal)
         const selected=read.grants.find(g=>g.id===saved.id)
         if(!selected)throw new Error('授权结果待核对，请刷新')
         if(!read.features.pay){setBoard(read);setMember(null);setNumber('');return}
         if(!signal.aborted){choose(selected);close()}
       })}>登记并选用 · 共 {tables.length} 桌</button>
     </>}
   </>)}
   </fieldset>
 </dialog>
}
