import {useRef,useState} from 'react'
import type {NormalizedApiClient} from '../normalized-api'
import {executeRecoverableCommand} from './recoverable-command'
import './sponsor-cashier.css'

type Group={id:string;home:string;session:string;tail:string;who:string;cap:number;used:number;active:boolean;operator:string;createdAt:string;expires:string}
type Picked={orderNo:string;version:string}
type Bill=Picked&{businessDate:string;createdAt:string;prior:boolean;items:{name:string;quantity:number;amount:number}[];points:number;code:string;blocked:boolean}
type Receipt={id:string;batch:string|null;total:number;remaining:number|null;orderNos:string[]}
type Detail={id:string;batch:boolean;active:boolean;remaining:number;tables:string[];truncated:boolean;orders:Bill[];
 paid:{orderNo:string;businessDate:string;code:string;operator:string;batch:string|null;points:number;receipt?:{restored:number;credited:number;paidMinor:number}}[]}
type Attempt={id:string;key:string;selected:Picked[]}
type Props={employeeId:string;api:NormalizedApiClient;refresh:()=>Promise<unknown>}
const localTime=(iso:string)=>new Date(iso).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
const endpoint='/api/commerce/sponsored-tabs'
function pending(storage:string):Attempt|null{
 const raw=localStorage.getItem(storage)
 if(raw===null)return null
 const value=JSON.parse(raw) as Attempt
 if(!value?.key||!value.id||!Array.isArray(value.selected)||!value.selected.length||value.selected.some(p=>!p?.version||!p.orderNo))
   throw new Error('原代付请求无法识别，请由经理核对原单')
 return value
}
export function SponsorCashier({employeeId,api,refresh}:Props){
 const storage='mbox.sponsor.settlement:'+employeeId,guard=useRef(false)
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('')
 const [search,setSearch]=useState(''),[groups,setGroups]=useState<Group[]|null>(null)
 const [detail,setDetail]=useState<Detail|null>(null),[ids,setIds]=useState<string[]>([])
 const [attempt,setAttempt]=useState<Attempt|null>(null),[stop,setStop]=useState(false),[consent,setConsent]=useState(false)
 const group=groups?.find(g=>g.id===detail?.id)
 const selected=detail?.orders.filter(o=>ids.includes(o.orderNo))??[]
 const total=selected.reduce((n,o)=>n+o.points,0)
 const post=async<T,>(body:object,key=crypto.randomUUID() as string)=>(await api.postEndpoint<{data:T}>(endpoint,body,{idempotencyKey:key})).data
 const reset=()=>{setIds([]);setConsent(false);setStop(false)}
 async function run(work:()=>Promise<void>){
   if(guard.current)return
   guard.current=true;setBusy(true);setError('');setNotice('')
   try{await work()}catch(e){
     setError(e instanceof Error?e.message:'读取失败，请重试')
     setConsent(false)
     if([401,403].includes((e as {status?:number})?.status??0)){setGroups(null);setDetail(null);reset()}
   }finally{setBusy(false);guard.current=false}
 }
 async function load(orderNo=search.trim()){
   reset();setDetail(null);setGroups(null)
   setAttempt(pending(storage))
   setGroups((await post<{groups:Group[]}>({action:'list',...(orderNo?{orderNo}:{})})).groups)
 }
 async function open(id:string){
   reset();setDetail(null)
   setDetail(await post<Detail>({action:'details',id}))
 }
 async function settle(recovery?:Attempt){
   if(!recovery&&(!group||!consent||!selected.length||!detail?.batch||total>detail.remaining||pending(storage)))throw new Error('请先核对授权、原单及未决结果')
   const intent=recovery??{id:group!.id,key:crypto.randomUUID(),selected:selected.map(({orderNo,version})=>({orderNo,version}))}
   localStorage.setItem(storage,JSON.stringify(intent))
   setAttempt(intent)
   const result=await post<Receipt>({action:recovery?'recover':'settle',id:intent.id,selected:intent.selected,consent:true},intent.key)
   if(!result||result.id!==intent.id||result.orderNos?.length!==intent.selected.length||!intent.selected.every(i=>result.orderNos.includes(i.orderNo))
      ||(result.batch===null?!recovery:!result.batch||!Number.isSafeInteger(result.total)||result.total<=0))
     throw new Error('原回执不完整，请核对原请求')
   localStorage.removeItem(storage)
   setAttempt(null);reset()
   setNotice(result.batch?'已结清 '+result.orderNos.length+' 单，共 '+result.total+' 分，授权余 '+result.remaining+' 分。批次 '+result.batch:'已确认原请求未入账，可重新核对后办理。')
   await load()
   await refresh()
 }
 async function revoke(g:Group){
   const body={action:'revoke',tableSessionId:g.session,id:g.id}
   await executeRecoverableCommand('cashier-sponsor:'+employeeId,body,crypto.randomUUID(),key=>
     api.postEndpoint('/api/commerce/points-sponsorship',body,{idempotencyKey:key}))
   setNotice('已停止本组代付，原账可继续核对。')
   await load()
 }
 return <details className="sponsor-cashier" onToggle={e=>{if(e.currentTarget.open)void run(()=>load())}}>
  <summary>会员代付 · 原单结算与核对</summary>
  <fieldset disabled={busy}>
   <div className="sponsor-search">
    <input aria-label="查已代付原单" placeholder="已代付原单号" value={search} maxLength={128} onChange={e=>setSearch(e.target.value)}/>
    <button type="button" onClick={()=>void run(()=>load())}>{search.trim()?'查原单':'刷新'}</button>
   </div>
   {notice&&<p role="status">{notice}</p>}
   {error&&<p role="alert">{error}</p>}
   {attempt&&<div className="sponsor-check"><p>原批次 {attempt.selected.length} 单待核对，请勿重新收款。</p>
     <button type="button" onClick={()=>void run(()=>settle(attempt))}>核对原结果，不重新扣分</button></div>}
   {busy&&<p role="status">正在核对…</p>}
   {!detail&&groups?.length===0&&<p>没有匹配的代付授权。</p>}
   {!detail&&groups?.map(g=><button key={g.id} className="sponsor-row" type="button" onClick={()=>void run(()=>open(g.id))}>
     <strong>{g.home} · 会员尾号 {g.tail} · {g.active?'剩余 '+(g.cap-g.used)+' 分':'已结束'}</strong>
     <span>{localTime(g.createdAt)} 登记 · {g.operator} · 已用 {g.used} 分</span></button>)}
   {group&&detail&&<>
     <div className="sponsor-head"><strong>{group.home} · 尾号 {group.tail}</strong>
       <button type="button" onClick={()=>{reset();setDetail(null)}}>返回</button></div>
     <p>{group.who} · {detail.active?detail.tables.join('、')+' · 截至 '+localTime(group.expires):'已结束'}</p>
     {detail.active&&<div className="sponsor-head"><strong>余 {detail.remaining} / {group.cap} 分</strong>
       {stop?<><button type="button" onClick={()=>setStop(false)}>取消</button><button type="button" onClick={()=>void run(()=>revoke(group))}>确认全组停止</button></>:
        <button type="button" onClick={()=>{reset();setStop(true)}}>停止代付</button>}</div>}
     {detail.batch&&!attempt&&!stop&&<>
       <strong>勾选本人同意承担的原挂账</strong>
       {!detail.orders.length&&<p>没有可选的员工挂账。</p>}
       {detail.orders.map(o=><label key={o.orderNo} className="sponsor-select">
        <input type="checkbox" disabled={o.blocked} checked={ids.includes(o.orderNo)} onChange={e=>{
         setIds(e.target.checked?[...ids,o.orderNo]:ids.filter(v=>v!==o.orderNo));setConsent(false)
        }}/>
        <span><strong>{o.code} · {o.blocked?'需单独核对':o.points+' 分'} {o.prior?'· 授权前':''}</strong><br/>
          {o.items.map(i=>i.name+' × '+i.quantity).join('、')}<br/>
          <small>{localTime(o.createdAt)} · {o.orderNo}</small></span>
       </label>)}
       {detail.truncated&&<p>仅列最近 100 单，请核实其余原账。</p>}
       {selected.length>0&&<div className="sponsor-check">
        <strong>{selected.length} 单共 {total} 分 · {total>detail.remaining?'授权不足':'扣后余 '+(detail.remaining-total)+' 分'}</strong>
        <label className="sponsor-select"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>
          已与付款会员当面逐单核实，包括授权前勾选的原单</label>
        <button className="sponsor-submit" type="button" disabled={!consent||total>detail.remaining||selected.length>50} onClick={()=>void run(()=>settle())}>确认扣 {total} 分结清原单</button>
       </div>}
     </>}
     <strong>已付 {detail.paid.length} 单 · 退分不恢复授权额度</strong>
     {detail.paid.map(o=><div className="sponsor-row" key={o.orderNo}>
       <strong>{o.code} · 已扣 {o.points} 分 · {o.receipt?'已退 '+o.receipt.restored+' 分，其中可用 '+o.receipt.credited+' 分':'退分待核对'}</strong>
       <span>{o.businessDate} · {o.operator} · {o.orderNo}</span>{o.batch&&<small>批次 {o.batch}</small>}</div>)}
   </>}
  </fieldset>
 </details>
}
