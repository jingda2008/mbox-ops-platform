import {ownerDirectPointsLimit,validOwnerPoints,type OwnerPointsAction} from '../shared/manual-points'
import {useEffect,useRef,useState} from 'react'
import type {NormalizedApiClient,StaffAuthView} from '../normalized-api'
import type {ManualPointsBoard,ManualPointsMemberPreview,ManualPointsResult} from '../shared/manual-points'
import {ManualPointsRecovery,type ManualPointsCommand,type ManualPointsIntent} from './manual-points-recovery'
import {useConfirmationDialog} from './ConfirmationDialog'
import './manual-points.css'
function canReviewOwner(auth:StaffAuthView){return auth.employee.roleCodes?.includes('CASHIER')&&auth.permissions.includes('loyalty.owner.review')}
export function ManualPointsPanel({api,auth}:{api:NormalizedApiClient;auth:StaffAuthView}){
 return auth.permissions.includes('loyalty.adjust.manual')||canReviewOwner(auth)?<Workspace key={`${auth.employee.id}:${auth.session.id}`} api={api} auth={auth}/>:null
}
function Workspace({api,auth}:{api:NormalizedApiClient;auth:StaffAuthView}){
 const canApply=auth.permissions.includes('loyalty.adjust.manual')
 const owner=canApply&&auth.employee.roleCodes?.includes('OWNER')===true
 const {confirmAction,promptAction}=useConfirmationDialog()
 const [board,setBoard]=useState<ManualPointsBoard|null>(null),[pending,setPending]=useState<ManualPointsIntent|null>(null),[notice,setNotice]=useState(''),[storageError,setStorageError]=useState(''),[busy,setBusy]=useState(false),[ready,setReady]=useState(false)
 const [memberNo,setMemberNo]=useState(''),[points,setPoints]=useState(''),[reason,setReason]=useState('')
 const [memberPreview,setMemberPreview]=useState<ManualPointsMemberPreview|null>(null),[lookupQuery,setLookupQuery]=useState(''),[lookupBusy,setLookupBusy]=useState(false),[lookupError,setLookupError]=useState('')
 const [direction,setDirection]=useState<OwnerPointsAction>('gift')
 const deducting=owner&&direction==='deduct'
 const directEnabled=deducting?board?.ownerDeductionEnabled:board?.ownerGiftEnabled
 const alive=useRef(true),revision=useRef(0),flight=useRef(false),current=useRef(auth);current.current=auth
 async function load(page=0,expectedScope?:string){
  const turn=++revision.current;setReady(false)
  const r=await api.getEndpoint<{data:ManualPointsBoard}>(`/api/staff/loyalty/manual-points?page=${page}`).catch(e=>{if(alive.current&&turn===revision.current)setBoard(null);throw e})
  if(!alive.current||turn!==revision.current)throw new Error('读取已中断，请恢复原操作')
  if(r.data.employeeId!==current.current.employee.id||!r.data.scopeKey||!Array.isArray(r.data.items)||(expectedScope&&r.data.scopeKey!==expectedScope))throw new Error('员工或门店已改变，请切回原身份核对')
  setBoard(r.data);setReady(true)
  try{setPending(new ManualPointsRecovery(r.data.scopeKey,auth.employee.id,localStorage,owner).pending());setStorageError('')}catch(e){setStorageError(message(e))}
 }
 useEffect(()=>{alive.current=true;void load().catch(e=>{if(alive.current)setNotice(message(e))});return()=>{alive.current=false;revision.current++}},[]) // Identity/session changes remount the workspace.
 async function execute(command:ManualPointsCommand|null){
  if(flight.current||!board||!ready||storageError)return
  flight.current=true;setBusy(true);setNotice('')
  const recovery=new ManualPointsRecovery(board.scopeKey,auth.employee.id,localStorage,owner)
  try{
   const selected=command??pending
   let password:string|null=null
   if(selected?.kind==='gift'||selected?.kind==='deduct'){
    const debit=selected.kind==='deduct'
    const label=debit?'扣分':'赠分'
    if(!owner||!(debit?board.ownerDeductionEnabled:board.ownerGiftEnabled)){
     setNotice(`直接${label}暂不可用，请核对老板权限及密码配置。`);return
    }
    const {memberNo,pointsDelta,reason}=selected.body
    const effect=debit?'确认后立即扣减。':'确认后立即入账，有欠分时先抵欠分。'
    password=await promptAction({
     title:command?`确认直接${label}`:`核对原${label}`,
     description:`会员 ${memberNo}\n${debit?'扣减':'赠送'} ${Math.abs(pointsDelta)} 分。${command?effect:'按原请求核对，不会重复入账。'}\n${label}原因　${reason}`,
     label:debit?'7 位积分密码（与赠分相同）':'7 位赠分密码',inputType:'password',multiline:false,
     confirmLabel:command?(debit?'确认扣减':'确认赠送'):'核对原操作',
    })
    if(password===null||!alive.current)return
   }else if(command&&(command.kind==='request'||command.kind==='decision')){
    const row=command.kind==='decision'?board.items.find(r=>r.id===command.body.requestId):null
    const description=command.kind==='request'?`会员 ${command.body.memberNo}，申请变动 ${command.body.pointsDelta} 分。仅保存申请，审核后才改变余额。依据：${command.body.reason}`:`会员 ${row?.memberNo??'无法确认'}，申请变动 ${row?.pointsDelta??'无法确认'} 分，${command.body.decision==='approve'?'通过后立即调整积分':'驳回后不调整积分'}。依据：${command.body.reason}`
    if(!await confirmAction({title:'核对人工积分操作',description,confirmLabel:'确认执行'})||!alive.current)return
   }
   const result=await recovery.execute(command,current.current.permissions,async intent=>{
    if(!alive.current||current.current.employee.id!==intent.employeeId||(!current.current.permissions.includes('loyalty.adjust.manual')&&!(intent.kind==='decision'&&canReviewOwner(current.current))))throw new Error('原员工授权已变化，未发起新请求')
    if(!selected||selected.kind!==intent.kind||(!command&&pending?.key!==intent.key))throw new Error('原积分操作已变化，请重新核对')
    const direct=intent.kind==='gift'||intent.kind==='deduct'
    if(direct){
     if(!current.current.employee.roleCodes?.includes('OWNER'))throw new Error('老板权限已变化，请重新登录核对')
     if(!password||(selected.kind!=='gift'&&selected.kind!=='deduct')||selected.body.memberNo!==intent.body.memberNo||
       selected.body.pointsDelta!==intent.body.pointsDelta||selected.body.reason!==intent.body.reason)throw new Error('原积分操作已变化，请重新核对')
    }
    setPending(intent)
    const path={gift:'owner-gifts',deduct:'owner-deductions',request:'requests',decision:'decisions'}[intent.kind]
    return api.postEndpoint<ManualPointsResult>(`/api/staff/loyalty/manual-points/${path}`,
     direct?{...intent.body,password}:intent.body,{idempotencyKey:intent.key,timeoutMs:20000})
   },()=>load(selected?.kind==='gift'||selected?.kind==='deduct'?0:board.page,board.scopeKey))
   if(alive.current&&(result.status==='gifted'||result.status==='deducted')){
    const number=selected&&selected.kind!=='decision'?selected.body.memberNo:''
    setReason('');setPoints('');setMemberNo('');setMemberPreview(null);setLookupQuery('');setLookupError('')
    setNotice(result.status==='deducted'
     ?`会员 ${number} 已扣减 ${-result.pointsDelta} 分，本次扣减后可用 ${result.balance} 分。`
     :`会员 ${number} 已赠 ${result.pointsDelta} 分，可用增加 ${result.availableDelta} 分，本次入账后可用 ${result.balance} 分，待回收 ${result.pendingRecoveryPoints} 分。`)
    return
   }
   if(alive.current){setReason('');setNotice(result.status==='requested'?(owner&&Math.abs(result.pointsDelta)>ownerDirectPointsLimit?'已提交收银审核，余额未变。':'申请已保存，等待另一名授权员工复核，余额未变。'):result.status==='rejected'?'已驳回，余额未改变。':`已审核入账：申请变动 ${result.pointsDelta} 分，可用余额变动 ${result.availableDelta} 分，该次入账后可用 ${result.balance} 分，待回收 ${result.pendingRecoveryPoints} 分；最新余额请查看会员账户。`)}
  }catch(e){
   if(alive.current){
    const failure=e as {code?:string;commitDisposition?:string;status?:number}
    const known=failure.code?.startsWith('MANUAL_POINTS_GIFT_')||failure.commitDisposition==='not_committed'
    setNotice(known?message(e):`${message(e)}。结果未知时请恢复原操作。`)
    if([401,403].includes(failure.status??0)){setBoard(null);setReady(false)}
   }
  }
  finally{flight.current=false;if(alive.current){setBusy(false);try{setPending(recovery.pending())}catch(e){setStorageError(message(e))}}}
 }
 async function resolveMemberPreview(raw:string):Promise<ManualPointsMemberPreview|null>{
  const query=raw.trim()
  if(!query){setLookupError('请填写会员号或手机号');setMemberPreview(null);setLookupQuery('');return null}
  if(memberPreview&&lookupQuery===query)return memberPreview
  setLookupBusy(true);setLookupError('')
  try{
   const preview=await api.postEndpoint<ManualPointsMemberPreview>('/api/staff/loyalty/manual-points/member-lookup',{memberNo:query},{timeoutMs:15000})
   if(!alive.current)return null
   setMemberPreview(preview);setLookupQuery(query);setLookupError('')
   return preview
  }catch(e){
   if(!alive.current)return null
   setMemberPreview(null);setLookupQuery('');setLookupError(message(e))
   return null
  }finally{
   if(alive.current)setLookupBusy(false)
  }
 }
 async function submit(kind:OwnerPointsAction|'request'){
  if(!memberNo.trim()){setNotice('请填写会员号或手机号');return}
  if(owner&&!/^[1-9]\d*$/.test(points)){setNotice('请选择增加或扣减，积分填写正整数');return}
  const pointsDelta=deducting?-Number(points):Number(points)
  if(kind!=='request'&&!validOwnerPoints(kind,pointsDelta)){
   setNotice(`直接${deducting?'扣分':'赠分'}限 1 至 ${ownerDirectPointsLimit} 分可直接办理，超出由另一名收银复核。`);return
  }
  if(!/^-?[1-9]\d*$/.test(points)||Math.abs(pointsDelta)>1000000){setNotice('积分须填写非零整数，最多 100 万分');return}
  if(reason.trim().length<3){setNotice('请填写至少 3 个字的依据');return}
  const resolved=await resolveMemberPreview(memberNo)
  if(!resolved||!alive.current)return
  void execute({kind,body:{memberNo:resolved.memberNo,pointsDelta,reason:reason.trim()}})
 }
 const disabled=busy||!ready||!!pending||!!storageError
 return <section className="staff-module-summary loyalty-policy-panel manual-points-panel" aria-label="人工积分申请与审核"><div>
  <header className="staff-control-heading">
    <h3>人工积分申请与审核</h3>
    <button type="button" aria-label="重新读取" disabled={busy} onClick={()=>void load(board?.page??0).catch(e=>setNotice(message(e)))}>刷新</button>
  </header>
  {canApply?<><p>{owner?`每笔 1 至 ${ownerDirectPointsLimit} 分可直接办理，超出由另一名收银复核，单笔最多 100 万分。`:'关怀补发或余额纠错从这里申请，原消费漏发请走订单对账。'}</p>
  <details className="staff-control-notes"><summary>积分及审核规则</summary>
    <p>申请人与审核人必须不同。正数补发优先抵扣历史欠分，有效期沿当前已发布规则；不增加成长值。</p>
    <p>老板超过 500 分的申请只由收银复核。其他申请审核需人工积分权限、积分复核权限，以及管理员在权限管理中明确配置的“人工积分调整审批”人民币额度。</p>
  </details></>:<p>仅复核老板提交的单笔 501 至 100 万分调整。核对会员、增减方向及依据后办理。</p>}
  {notice&&(!owner||!!pending)&&<p role="status">{notice}</p>}{storageError&&<p role="alert">{storageError}</p>}
  {pending&&<div><p>原{pending.kind!=='decision'?`会员 ${pending.body.memberNo} 的 ${pending.body.pointsDelta} 分${pending.kind==='gift'?'直接赠分':pending.kind==='deduct'?'直接扣分':'申请'}`:'审核操作'}等待核对，不能另建请求。</p><button type="button" disabled={busy||!ready||!!storageError} onClick={()=>void execute(null)}>恢复原积分操作</button></div>}
  <fieldset onChange={()=>{if(owner&&!pending)setNotice('')}} className={owner?'owner-points-form':undefined} disabled={disabled}><legend>{!canApply?'收银复核':owner?'按会员号或手机号办理':'按会员号或手机号申请'}</legend>
   {canApply&&<><div className="manual-points-member-row"><label>会员号<input placeholder="会员号或完整手机号" value={memberNo} maxLength={64} onChange={e=>{setMemberNo(e.target.value);setMemberPreview(null);setLookupQuery('');setLookupError('')}}/></label><button type="button" className="manual-points-lookup-btn" disabled={disabled||lookupBusy||!memberNo.trim()} onClick={()=>void resolveMemberPreview(memberNo)}>{lookupBusy?'核对中…':'核对会员'}</button></div>
   {memberPreview&&<p className="manual-points-member-preview">已核对：会员 {memberPreview.memberNo}{memberPreview.phoneTail?`（手机尾号 ${memberPreview.phoneTail}）`:''} · 账户可用 {memberPreview.availablePoints} 分 · 当前可扣 {memberPreview.deductiblePoints} 分</p>}
   {lookupError&&<p className="manual-points-lookup-error" role="status">{lookupError}</p>}
   {owner?<div className="owner-points-amount">
    <div className="owner-points-direction" role="group" aria-label="积分变动方向">
     <button type="button" aria-pressed={!deducting} onClick={()=>{setDirection('gift');setNotice('')}}>增加</button>
     <button type="button" aria-pressed={deducting} onClick={()=>{setDirection('deduct');setNotice('')}}>扣减</button>
    </div>
    <input aria-label="变动积分" inputMode="numeric" placeholder="积分数" value={points} onChange={e=>{
     const value=e.target.value
     if(value.startsWith('-')){setDirection('deduct');setPoints(value.slice(1))}
     else setPoints(value)
    }}/>
   </div>:<label>变动积分（正数补发，负数纠错扣减）<input value={points} inputMode="text" onChange={e=>setPoints(e.target.value)}/></label>}
   </>}
   <label>{!canApply?'复核依据':owner?'调整原因':'申请或复核依据'}<textarea placeholder={owner?'至少填写 3 个字':undefined} value={reason} maxLength={240} onChange={e=>setReason(e.target.value)}/></label>
   {notice&&owner&&!pending&&<p role="status">{notice}</p>}
   {owner&&board&&!directEnabled&&<p>直接{deducting?'扣分':'赠分'}暂不可用，请核对权限与密码配置。</p>}
   {owner&&Number(points)<=ownerDirectPointsLimit&&<button className={deducting?'owner-points-deduct':'owner-points-gift'} disabled={!directEnabled||lookupBusy} type="button" onClick={()=>void submit(direction)}>{deducting?'直接扣分':'直接赠分'}</button>}
   {canApply&&<button type="button" disabled={lookupBusy} onClick={()=>void submit('request')}>{owner&&Number(points)>ownerDirectPointsLimit?'提交收银审核，不立即入账':'提交申请，不立即入账'}</button>}
  </fieldset>
  {board?.items.map(r=><article key={r.id}><strong>会员 {r.memberNo} · {r.pointsDelta>0?'+':''}{r.pointsDelta} 分 · {({gifted:'老板直接赠分 · 已入账',deducted:'老板直接扣分 · 已扣减',requested:'待复核',approved:'已入账',rejected:'已驳回'})[r.status]}</strong><p>{r.requesterName} · {r.reason}</p>
    {(r.recentDirectPoints??0)>ownerDirectPointsLimit&&<p className="manual-points-flag">请核对连续调分。此笔及此前一小时内，同一人对该会员同方向共调 {r.recentDirectPoints} 分。</p>}
    <details className="manual-points-references"><summary>查看凭据</summary>
      <p>{new Date(r.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}</p>
      {r.status!=='gifted'&&r.status!=='deducted'&&<p>申请号 {r.id}</p>}
      {r.ledgerEntryId&&<p>流水号 {r.ledgerEntryId}</p>}
    </details>{r.status==='gifted'&&<p>{new Date(r.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})} · 可用增加 {r.availableDelta} 分 · {r.expiresAt?new Date(r.expiresAt).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})+' 到期':'有效期请查流水'}</p>}{r.status==='deducted'&&<p>{new Date(r.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})} · 可用减少 {Math.abs(r.availableDelta??r.pointsDelta)} 分</p>}{r.decisionReason&&<p>{r.deciderName}：{r.decisionReason}；可用积分变动 {r.availableDelta??'—'}；有效期 {r.expiresAt??'不适用'}</p>}{r.status==='requested'&&r.requestedBy===auth.employee.id&&<p>{r.ownerReview?'本人申请，等待另一名收银复核。':'本人申请，请由其他授权员工复核。'}</p>}{r.status==='requested'&&r.requestedBy!==auth.employee.id&&(r.ownerReview?canReviewOwner(auth):canApply&&auth.permissions.includes('loyalty.accrual.approve'))&&<><button type="button" disabled={disabled} onClick={()=>void execute({kind:'decision',requestedBy:r.requestedBy,body:{requestId:r.id,decision:'approve',reason:reason.trim()}})}>复核通过并入账</button><button type="button" disabled={disabled} onClick={()=>void execute({kind:'decision',requestedBy:r.requestedBy,body:{requestId:r.id,decision:'reject',reason:reason.trim()}})}>驳回申请</button></>}</article>)}
  {board&&<div><button type="button" disabled={busy||board.page===0} onClick={()=>void load(board.page-1).catch(e=>setNotice(message(e)))}>上一页</button><span>第 {board.page+1} 页</span><button type="button" disabled={busy||!board.hasMore} onClick={()=>void load(board.page+1).catch(e=>setNotice(message(e)))}>下一页</button></div>}
 </div></section>
}
function message(e:unknown){return e instanceof Error?e.message:'积分数据无法确认'}
