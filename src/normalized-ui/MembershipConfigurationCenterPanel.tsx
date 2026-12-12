import {
  wechatNotificationValueSourceLabels,
  wechatPointsNotificationPreset,
  wechatValueSourcesFor,
  type WechatLoyaltyNotificationType,
  type WechatNotificationFieldMapping,
} from '../shared/wechat-loyalty-subscription-templates'
import {MembershipPublicationForm} from './MembershipPublicationForm'
import {beijingDateTimeInput,beijingDateTimeIso} from './membership-workflow'
import { useCallback,useEffect,useMemo,useRef,useState } from 'react'
import { ChevronDown,FileCheck2,RefreshCw,Save,ShieldCheck } from 'lucide-react'
import type { NormalizedApiClient,StaffAuthView } from '../normalized-api'
import { useConfirmationDialog } from './ConfirmationDialog'
import './membership-configuration-center-panel.css'
import { BusinessRatioFields, isRatioField, isReferenceField, MoneyField, NullableIntegerField, ReferenceField, type ConfigurationReference } from './membership-business-inputs'
import { StackingPricePreviewPanel } from './StackingPricePreviewPanel'
import { CouponCalendarPreviewPanel } from './CouponCalendarPreviewPanel'
import { MemberGiftCampaignPanel } from './MemberGiftCampaignPanel'

type Domain='base_points'|'tier_policy'|'tier_benefits'|'redemption_catalog'|'promotion_points'|'membership_terms'|'wechat_notifications'
type ConfigurationContent={domain:Domain}&Record<string,unknown>
interface Summary{domain:Domain;configurationId:string;status:string;revision:number;version:number;title:string;updatedAt:string;effectiveFrom?:string|null;effectiveUntil?:string|null;approvedByEmployeeId?:string|null;approverName?:string|null;approvalReason?:string|null;approvalImpact?:{affectedMembers:number;estimatedPoints:string;measuredAt:string}|null}
interface Draft{publicId:string;domain:Domain;status:string;revision:number;makerEmployeeIds:string[];content:ConfigurationContent;updatedAt:string}
interface Preview{generatedAt?:string;fulfillment?:Array<{referenceCode:string;expectedDemand:number;availableAfterReservations:number;shortage:number;openFulfillmentTasks:number}>;publicId:string;draftRevision:number;expiresAt:string;historicalMembership:{activeMembers:number;availablePointsLiability:number};estimatedPointsIssued:number;estimatedPointsCostAmountMinor:number;estimatedBenefitCostAmountMinor:number;estimatedRedemptionCostAmountMinor:number;affectedExistingMembers:number;warnings:string[]}

// Approval recalculates the same impact as preview before recording the decision.
const impactRequestTimeoutMs = 45_000

const domainLabels:Record<Domain,string>={base_points:'基础积分',tier_policy:'会员等级',tier_benefits:'等级权益',redemption_catalog:'积分兑换',promotion_points:'促销积分',membership_terms:'入会条款',wechat_notifications:'微信服务通知'}
const statusLabels:Record<string,string>={draft:'待编辑/审批',approved:'已审批待发布',published:'已发布（按生效时间执行）',paused:'已暂停',retired:'已退役'}
const warningLabels:Record<string,string>={inventory_shortage:'库存可能不足',fulfillment_capacity_review:'需要复核人工履约能力',points_cost_review:'需要复核积分成本',benefit_cost_review:'需要复核权益成本',redemption_cost_review:'需要复核兑换成本',terms_reacceptance_not_forced:'不强迫既有会员重新同意'}
const fieldLabels:Record<string,string>={cashRedemptionEnabled:'启用每积分抵1元，可抵至0元，不叠加优惠券；本单新积分下次使用',pointsRoundingScope:'积分零头处理',pointsNumerator:'获得积分',pointsDenominatorMinor:'消费金额（元）',growthNumerator:'获得成长值',growthDenominatorMinor:'消费金额（元）',roundingMode:'取整方式',pointsValidityMonths:'积分有效月数',evaluationWindowMonths:'评估周期（月）',tierPeriodMonths:'等级周期（月）',downgradeGraceDays:'降级宽限天数',silverUpgradeGrowth:'银卡升级值',silverRetainGrowth:'银卡保级值',goldUpgradeGrowth:'金卡升级值',goldRetainGrowth:'金卡保级值',silverPointsMultiplierNumerator:'银卡获得积分',silverPointsMultiplierDenominator:'银卡基础积分',goldPointsMultiplierNumerator:'金卡获得积分',goldPointsMultiplierDenominator:'金卡基础积分',tierPolicyVersionId:'适用等级规则',rules:'规则',items:'兑换项',ruleCode:'规则编号',eligibleTier:'适用等级',inheritToHigherTiers:'向更高等级继承',grantOnEntry:'入级发放',grantOnRetention:'保级发放',benefitDefinitionId:'发放权益',quantity:'数量',validityDays:'有效天数',revocationPolicy:'降级处理',enabled:'启用',publicId:'公开编号',itemCode:'兑换项编号',name:'名称',fulfillmentKind:'履约类型',productId:'兑换商品',activityId:'关联活动',pointsRequired:'所需积分',costAmountMinor:'成本（元）',currency:'币种',totalInventory:'总库存',dailyInventory:'日库存',memberDailyLimit:'每人每日上限',memberRolling30DayLimit:'每人30日上限',memberLifetimeLimit:'每人终身上限',minimumTier:'最低等级',requiresTableSession:'需在已开台的桌位使用',requiresEmployeeFulfillment:'需由员工交付',cancellationAllowedBeforeFulfillment:'交付前允许取消',restoreExpiredPointsDays:'退回过期积分天数',availableFrom:'可用开始时间',availableUntil:'可用结束时间',fulfillmentTimeoutMinutes:'履约时限（分钟）',status:'状态',campaignCode:'活动积分编号',stackingGroup:'叠加组',stackingMode:'叠加方式',priority:'优先级',storeBudgetPoints:'门店总预算积分',perMemberPointsLimit:'每会员上限',pointValidityDays:'积分有效天数',refundPolicy:'退款冲回规则',budgetReuseAfterRefund:'退款后释放预算',memberLimitReuseAfterRefund:'退款后释放个人限额',eligibleMemberLevels:'适用会员等级',triggerKind:'触发事实',points:'奖励积分',perMemberAwardLimit:'每人奖励次数',minimumPaidAmountMinor:'最低付款金额（元）',title:'标题',summary:'摘要',content:'正文',notificationType:'通知类型',authorizationPurpose:'授权用途',authorizationContext:'授权场景',templateId:'微信模板ID',pagePath:'到达页面',pointsDataKey:'积分字段（无字段映射时发送）',balanceDataKey:'余额字段（无字段映射时发送）',occurredAtDataKey:'发生时间字段（无字段映射时发送）',expiresAtDataKey:'到期时间字段（无字段映射时发送）',expiryLeadDays:'提前提醒天数',fieldMappings:'模板字段映射',dataKey:'微信字段名',valueSource:'取值来源',maxPerCustomerPer24h:'每人24小时上限',minimumIntervalMinutes:'最短发送间隔',quietHoursStart:'静默开始',quietHoursEnd:'静默结束'}

export function MembershipConfigurationCenterPanel({api,auth,mode='all'}:{api:NormalizedApiClient;auth:StaffAuthView;mode?:'all'|'drafts'|'approvals'|'publish'}){
  const { confirmAction } = useConfirmationDialog()
  const canView=auth.permissions.includes('loyalty.configuration.view')
  const canEdit=(mode==='all'||mode==='drafts')&&auth.permissions.includes('loyalty.configuration.edit')
  const canPreview=auth.permissions.includes('loyalty.configuration.preview')
  const canApprove=(mode==='all'||mode==='approvals')&&auth.permissions.includes('loyalty.configuration.approve')
  const [showConfiguration,setShowConfiguration]=useState(() => new URLSearchParams(window.location.search).has('configuration'))
  const expanded = mode !== 'all' || showConfiguration
  const selectionGeneration=useRef(0),listGeneration=useRef(0),linkedTarget=useRef('')
  const [readError,setReadError]=useState(''),[loading,setLoading]=useState(false)
  useEffect(()=>()=>{selectionGeneration.current++;listGeneration.current++},[api,auth.employee.id])
  const [summaries,setSummaries]=useState<Summary[]>([])
  const [selected,setSelected]=useState<Draft|null>(null)
  const [comparison, setComparison] = useState<{ id: string; content: ConfigurationContent | null } | null>(null)
  const [listAsOf, setListAsOf] = useState(() => Date.now())
  const [openingTarget,setOpeningTarget]=useState<Summary|null>(null)
  const [editing,setEditing]=useState<ConfigurationContent|null>(null)
  const [preview,setPreview]=useState<Preview|null>(null)
  const [reason,setReason]=useState('')
  const [busy,setBusy]=useState('')
  const [notice,setNotice]=useState('')
  const [references,setReferences]=useState<ConfigurationReference[]|null>(null)
  const [referenceError,setReferenceError]=useState('')
  const loadReferences=useCallback(async()=>{
    try { const response=await api.getEndpoint<{data:ConfigurationReference[]}>('/api/staff/loyalty/configuration-center/references');setReferences(response.data);setReferenceError('') }
    catch { setReferences(null);setReferenceError('商品、权益和活动选项暂未读到，请重新读取后再修改关联。') }
  },[api])
  const needsReferences = Boolean(selected)
  useEffect(()=>{if(expanded&&canView&&needsReferences)void loadReferences()},[expanded,canView,needsReferences,loadReferences])

  const load=useCallback(async()=>{if(!canView)return
    const generation=++listGeneration.current;setLoading(true)
    const scoped = (mode === 'approvals' || mode === 'publish') && !new URLSearchParams(window.location.search).has('configuration')
    const url = '/api/staff/loyalty/configuration-center' + (scoped ? '?view=' + mode : '')
    try{const response=await api.getEndpoint<{data:Summary[]}>(url);if(generation===listGeneration.current){setSummaries(response.data);setListAsOf(Date.now());setReadError('')}}
    catch(error){if(generation===listGeneration.current)setReadError(message(error,'配置列表暂时无法读取，请重新读取'))}
    finally{if(generation===listGeneration.current)setLoading(false)}
  },[api,canView,mode])
  useEffect(()=>{if(expanded)void load()},[expanded,load])
  useEffect(()=>{
    const query=new URLSearchParams(window.location.search),id=query.get('configuration'),domain=query.get('domain')
    const match=summaries.find(item=>item.configurationId===id&&item.domain===domain)
    const identity=`${domain}:${id}`
    if(match&&linkedTarget.current!==identity){linkedTarget.current=identity;setShowConfiguration(true);void open(match)}
  },[summaries])
  const selectedSummary=useMemo(()=>summaries.find((item)=>item.configurationId===selected?.publicId)??null,[selected,summaries])
  const reviewing = mode === 'approvals' || mode === 'publish'
  const versions = summaries.filter(item => !reviewing || item.status === (mode === 'publish' ? 'approved' : 'draft'))
  const published = summaries.filter(item => item.status === 'published')
  const effective = published.filter(item => (!item.effectiveFrom || Date.parse(item.effectiveFrom) <= listAsOf)
    && (!item.effectiveUntil || Date.parse(item.effectiveUntil) > listAsOf))
  const scheduled = published.filter(item => item.effectiveFrom && Date.parse(item.effectiveFrom) > listAsOf)
  const comparable = selected && selected.status !== 'published' ? effective.filter(item => item.domain === selected.domain) : []
  const baseline = comparable.find(item => item.title === selectedSummary?.title) ?? (comparable.length === 1 ? comparable[0] : undefined)
  const baselineId = baseline?.configurationId
  const baselinePath = baseline && path(baseline)
  useEffect(() => {
    if (!baselineId || !baselinePath) return
    let active = true
    void api.getEndpoint<{ data: Draft }>(baselinePath).then(response => {
      if (active) setComparison({ id: baselineId, content: response.data.content })
    }).catch(() => { if (active) setComparison({ id: baselineId, content: null }) })
    return () => { active = false }
  }, [api, baselineId, baselinePath])
  const currentContent = baselineId && comparison?.id === baselineId ? comparison.content : null
  const changedFields = currentContent && editing ? [...new Set([...Object.keys(currentContent), ...Object.keys(editing)])]
    .filter(key => key !== 'domain' && JSON.stringify(currentContent[key]) !== JSON.stringify(editing[key])) : []
  const chooseVersion = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const item = summaries.find(version => version.configurationId === event.target.value)
    if (item) void open(item)
  }
  if(!canView)return null

  async function open(item:Summary){
    if(['save','approve','preview','publish'].includes(busy))return
    const generation=++selectionGeneration.current
    setBusy(`open:${item.configurationId}`);setNotice('');setPreview(null);setSelected(null);setEditing(null);setOpeningTarget(item)
    try{const response=await api.getEndpoint<{data:Draft}>(path(item));if(generation!==selectionGeneration.current)return;setSelected(response.data);setEditing(clone(response.data.content));setReason('');setOpeningTarget(null)}
    catch(error){if(generation===selectionGeneration.current)setNotice(message(error,'配置详情暂时无法读取，请重新选择读取'))}
    finally{if(generation===selectionGeneration.current)setBusy('')}
  }
  async function save(){if(!selected||!editing||busy)return;if(!(document.getElementById('membership-rule-editor') as HTMLFormElement|null)?.reportValidity())return;if(reason.trim().length<2)return setNotice('请填写本次修改原因。')
    setBusy('save');setNotice('');setPreview(null)
    try{const result=await api.putEndpoint<Draft>(`${path(selected)}/draft`,{expectedRevision:selected.revision,reason:reason.trim(),content:editing});setSelected(result);setEditing(clone(result.content));setNotice('草稿已保存；此前影响预览已失效，请重新生成。');await load()}
    catch(error){setNotice(message(error,'草稿没有保存，请刷新后重试'))}finally{setBusy('')}
  }
  async function generatePreview(){if(!selected||busy)return;setBusy('preview');setNotice('');setPreview(null)
    try{const result=await api.postEndpoint<Preview>(`${path(selected)}/impact-preview`,{},{timeoutMs:impactRequestTimeoutMs});setPreview(result);setNotice('已按当前会员、成本、库存与待交付事项计算，预览15分钟内有效。')}
    catch(error){setNotice(message(error,'影响预览生成失败'))}finally{setBusy('')}
  }
  async function createNotification(notificationType:WechatLoyaltyNotificationType,createReason:string){
    if(busy)return
    if(createReason.trim().length<2)return setNotice('请填写新建通知草稿的原因。')
    setBusy(`create:${notificationType}`);setNotice('');setPreview(null)
    try{
      const draft=await api.postEndpoint<Draft>('/api/staff/loyalty/configuration-center/wechat_notifications',{reason:createReason.trim(),content:wechatPointsNotificationPreset(notificationType)})
      setSelected(draft);setEditing(clone(draft.content));setNotice('微信通知草稿已建立，尚未生效。请查看影响后由另一人审批、第三人发布。');await load()
    }catch(error){setNotice(message(error,'微信通知草稿没有建立'))}
    finally{setBusy('')}
  }
  async function approve(){if(!selected||!preview||busy)return;const generation=selectionGeneration.current;if(reason.trim().length<2)return setNotice('请填写独立审批说明。')
    if(!(await confirmAction({title:'确认独立审批',description:'将依据当前修改影响审批。审批后内容不可直接修改，仍需第三人发布。',confirmLabel:'确认审批'})))return
    if(generation!==selectionGeneration.current)return
    setBusy('approve');setNotice('')
    try{const result=await api.postEndpoint<Draft>(`${path(selected)}/approve`,{expectedRevision:selected.revision,impactPreviewPublicId:preview.publicId,reason:reason.trim()},{timeoutMs:impactRequestTimeoutMs});setSelected(result);setEditing(clone(result.content));setPreview(null);setNotice('独立审批已记录；配置尚未生效，等待第三位授权人员发布。');await load()}
    catch(error){setNotice(message(error,'审批未完成，请重新生成影响预览'))}finally{setBusy('')}
  }

  return <section id="membership-configuration-center" className="membership-configuration-center" aria-label="会员经营配置中心">
    {mode === 'all' && <button className="membership-configuration-summary" type="button" aria-expanded={expanded} onClick={()=>setShowConfiguration((value)=>!value)}>
      <span><ShieldCheck size={18}/></span><div><strong>会员经营配置中心</strong><small>草稿需独立审批并发布后才生效。</small></div><em>{readError ? '待核对' : loading ? '读取中' : `${summaries.filter(item=>item.status==='draft').length} 个待处理`}</em><ChevronDown size={17}/>
    </button>}
    {expanded&&<div className="membership-configuration-body">
      {mode==='all'&&canPreview && <StackingPricePreviewPanel key={auth.employee.id} api={api} auth={auth} />}
      {mode==='all'&&canPreview && <CouponCalendarPreviewPanel key={`calendar:${auth.employee.id}`} api={api} auth={auth} />}
      {mode==='all'&&<MemberGiftCampaignPanel key={`gifts:${auth.employee.id}`} api={api} auth={auth} />}
      {notice&&<p role="status">{notice}</p>}{readError&&<p role="alert">{readError}<button type="button" disabled={loading} onClick={()=>void load()}>重新读取列表</button></p>}
      {canEdit&&<WechatNotificationCreator disabled={busy!==''} onCreate={(notificationType,createReason)=>void createNotification(notificationType,createReason)}/>}
      <div className={reviewing ? "membership-configuration-review" : "membership-configuration-layout"}>
        {reviewing ? <div className="membership-version-picker">
          {versions.length === 0 ? <span role="status">{loading ? '正在读取版本…' : readError ? '待办状态待核对' : mode === 'publish' ? '暂无待发布版本' : '暂无待审批草稿'}</span> : <select aria-label="选择配置版本" disabled={loading || ['save','approve','preview','publish'].includes(busy)}
            value={versions.some(item => item.configurationId === (openingTarget?.configurationId ?? selected?.publicId)) ? openingTarget?.configurationId ?? selected?.publicId : ''}
            onChange={chooseVersion}>
            <option value="" disabled>选择待{mode === 'publish' ? '发布' : '审批'}版本（{versions.length}）</option>
            {versions.map(item => <option key={item.configurationId} value={item.configurationId}>{domainLabels[item.domain]} · {item.title} · 第{item.version}版 · 修订 {item.revision} · {statusLabels[item.status]}</option>)}
          </select>}
          <button type="button" aria-label="刷新配置" disabled={loading || busy !== ''} onClick={()=>void load()}><RefreshCw size={16}/></button>
          {mode === 'approvals' && canPreview && <a href="/staff/member-rule-publish">查看发布记录</a>}
          {mode === 'publish' && published.length > 0 && <details className="staff-control-notes"><summary>计划生效 {scheduled.length} · 当前生效 {effective.length} · 发布记录</summary>
            <select aria-label="查看发布记录" value={published.some(item => item.configurationId === selected?.publicId) ? selected?.publicId : ''} disabled={busy !== ''} onChange={chooseVersion}>
              <option value="" disabled>选择发布版本</option>
              {published.map(item => <option key={item.configurationId} value={item.configurationId}>{scheduled.includes(item) ? '计划生效' : effective.includes(item) ? '已生效' : '历史版本'} · {item.title} · 第{item.version}版</option>)}
            </select>
          </details>}
        </div> : <nav aria-label="配置列表"><header><strong>配置版本</strong><button type="button" disabled={loading||busy!==''} onClick={()=>void load()} aria-label="刷新配置"><RefreshCw size={15}/></button></header>
          {versions.map((item)=><button key={`${item.domain}-${item.configurationId}`} type="button" disabled={['save','approve','preview','publish'].includes(busy)} data-active={(openingTarget?.configurationId??selected?.publicId)===item.configurationId} onClick={()=>void open(item)}><span><strong>{domainLabels[item.domain]}</strong><small>{item.title} · 第{item.version}版</small></span><em>{statusLabels[item.status]??'状态待核对'}</em></button>)}
          {summaries.length===0&&<small>尚无可管理的配置版本。</small>}
        </nav>}
        {(!reviewing || selected || openingTarget) && <div className="membership-configuration-workspace">
          {!selected||!editing?<div className="membership-configuration-empty"><FileCheck2 size={24}/><strong>{openingTarget?`${domainLabels[openingTarget.domain]} · ${openingTarget.title} · 第${openingTarget.version}版`:"选择一个配置版本"}</strong><small>{openingTarget?"详情读取完成后才能操作；其他版本的内容不会代替当前选择。":"已发布版本只读；待审批草稿可继续保存。"}</small>{openingTarget&&<button type="button" disabled={busy!==''} onClick={()=>void open(openingTarget)}>重新读取所选版本</button>}</div>:<>
            <header><div><strong>{domainLabels[selected.domain]}</strong><small>{selectedSummary?.title??'配置版本'} · 修订 {selected.revision}</small></div><em>{statusLabels[selected.status]??'状态待核对'}</em></header>
            {selected.status === 'approved' && selectedSummary && <div className="member-page-context">
              <p>审批人 {selectedSummary.approverName ?? (selectedSummary.approvedByEmployeeId ? `员工 ${selectedSummary.approvedByEmployeeId.slice(-8)}` : '待核对')} · {domainLabels[selected.domain]}</p>
              {selectedSummary.approvalReason && <p>审批说明 {selectedSummary.approvalReason}</p>}
              {selectedSummary.approvalImpact && <p>审批时预计影响 {selectedSummary.approvalImpact.affectedMembers} 位会员 · 预计积分 {selectedSummary.approvalImpact.estimatedPoints} 分 · 测算于 {new Date(selectedSummary.approvalImpact.measuredAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}</p>}
            </div>}
            {baseline && <details className="staff-control-notes" open={currentContent !== null && changedFields.length > 0 || undefined}>
              <summary>当前第 {baseline.version} 版{currentContent ? ` · ${changedFields.length} 项不同` : comparison?.id === baselineId ? ' · 当前值暂未读取' : ' · 读取当前值'}</summary>
              {currentContent && changedFields.map(field => <div key={field} className="membership-configuration-comparison"><strong>{fieldLabels[field] ?? field}</strong>
                <div><small>当前</small><ConfigurationValue value={currentContent[field]} /></div><div><small>本版</small><ConfigurationValue value={editing[field]} /></div></div>)}
            </details>}
            {selectedSummary?.effectiveFrom&&<p>生效时间：{new Date(selectedSummary.effectiveFrom).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}（北京时间）{selectedSummary.effectiveUntil?`，结束 ${new Date(selectedSummary.effectiveUntil).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}`:''}</p>}{selected.status==='published'&&<p>需调整或回退时，请按目标内容<a href="/staff/member-rule-drafts">建立新草稿</a>，重新审批并安排生效；历史版本会保留。需要暂停积分、兑换或通知时，由授权管理者在<a href="/staff/member-management#work=member-rules">会员运行开关</a>处理。</p>}<p className="membership-configuration-separation">草稿由另一位管理者审核，再交给有发布权限的人员发布。修改后需要重新查看影响。</p>
            <form key={`${selected.domain}:${selected.publicId}:${selected.revision}`} id="membership-rule-editor" onSubmit={event=>{event.preventDefault();void save()}}><fieldset disabled={selected.status!=='draft'||!canEdit||busy!==''} className="membership-configuration-fields">{referenceError&&<p role="alert">{referenceError}<button type="button" onClick={()=>void loadReferences()}>重新读取选项</button></p>}<BusinessRatioFields content={editing} onChange={next=>{setEditing(next as ConfigurationContent);setPreview(null)}}/>{fields(editing,(next)=>{setEditing(next);setPreview(null)},references)}</fieldset></form>
            {selected.status==='draft'&&(canEdit||canApprove)&&<label className="membership-configuration-reason">本次修改或审批说明<textarea minLength={2} maxLength={500} value={reason} onChange={(event)=>setReason(event.target.value)} placeholder="说明改什么、为什么，以及核对了哪些经营影响"/></label>}
            <div className="membership-configuration-actions">
              {selected.status==='draft'&&canEdit&&<button type="submit" form="membership-rule-editor" disabled={busy!==''||references===null}><Save size={15}/>保存草稿</button>}
              {mode!=='publish'&&selected.status==='draft'&&canPreview&&<button type="button" disabled={busy!==''} onClick={()=>void generatePreview()}><FileCheck2 size={15}/>{busy==='preview'?'正在计算影响…':'查看修改影响'}</button>}
              {selected.status==='draft'&&canApprove&&<button className="primary" type="button" disabled={!preview||busy!==''} onClick={()=>void approve()}><ShieldCheck size={15}/>独立审批</button>}
            </div>
            {(mode==='all'||mode==='publish')&&selectedSummary&&<MembershipPublicationForm key={`${auth.employee.id}:${selected.domain}:${selected.publicId}`} api={api} auth={auth} draft={selected} summary={selectedSummary} onBusy={value=>setBusy(value?'publish':'')} onPublished={async()=>{const response=await api.getEndpoint<{data:Draft}>(path(selected));setSelected(response.data);setEditing(clone(response.data.content));await load()}}/>}
            {preview&&<article className="membership-impact-preview"><header><strong>影响预览</strong><small>{new Date(preview.expiresAt).toLocaleTimeString('zh-CN')} 前有效</small></header><dl>
              <div><dt>现有会员</dt><dd>{preview.historicalMembership.activeMembers}</dd></div><div><dt>受影响会员</dt><dd>{preview.affectedExistingMembers}</dd></div><div><dt>预计积分</dt><dd>{preview.estimatedPointsIssued}</dd></div><div><dt>积分成本</dt><dd>¥{minor(preview.estimatedPointsCostAmountMinor)}</dd></div><div><dt>权益成本</dt><dd>¥{minor(preview.estimatedBenefitCostAmountMinor)}</dd></div><div><dt>兑换成本</dt><dd>¥{minor(preview.estimatedRedemptionCostAmountMinor)}</dd></div>
            </dl><p>以上为按当前会员与配置推算的影响，非已发生费用。预览数据时点：{preview.generatedAt?new Date(preview.generatedAt).toLocaleString('zh-CN'):'原预览未留存'}。</p>{preview.fulfillment?.length? <ul>{preview.fulfillment.map(fact=><li key={fact.referenceCode}>{fact.referenceCode}：预计需求 {fact.expectedDemand}，扣除暂留后可用 {fact.availableAfterReservations}，预计缺口 {fact.shortage}，当前未完成履约 {fact.openFulfillmentTasks}。人工承接能力未由此数字证明，需岗位负责人核对。</li>)}</ul>:<p>本预览没有商品履约明细；不能据此判定现场库存或人手足够。</p>}{preview.warnings.length>0&&<ul>{preview.warnings.map((warning)=><li key={warning}>{warningLabels[warning]??'有一项影响需要管理者进一步核对'}</li>)}</ul>}</article>}
          </>}
        </div>}
      </div>
    </div>}
  </section>
}

function fields(content:ConfigurationContent,onChange:(value:ConfigurationContent)=>void,references:ConfigurationReference[]|null){
  const controls=Object.entries(content).filter(([key])=>key!=='domain'&&key!=='fieldMappings'&&!isRatioField(key)).map(([key,value])=><Field key={key} fieldKey={key} value={value} references={references} onChange={(next)=>onChange({...content,[key]:next})}/>)
  return content.domain==='wechat_notifications'?<>{controls}<WechatFieldMappings content={content} onChange={onChange}/></>:controls
}
function Field({fieldKey,value,onChange,references}:{fieldKey:string;value:unknown;references:ConfigurationReference[]|null;onChange(value:unknown):void}){
  const label=fieldLabels[fieldKey]??'其他设置'
  if(['totalInventory','dailyInventory','memberLifetimeLimit','expiryLeadDays'].includes(fieldKey))return <NullableIntegerField label={label} value={typeof value==='number'?value:null} minimum={['memberLifetimeLimit','expiryLeadDays'].includes(fieldKey)?1:0} blankLabel={fieldKey==='expiryLeadDays'?'留空不提前提醒':'留空不限'} onChange={onChange}/>
  if(['availableFrom','availableUntil'].includes(fieldKey))return <label>{label}（北京时间）<input type="datetime-local" value={typeof value==='string'?beijingDateTimeInput(value):''} onChange={event=>{try{onChange(event.target.value?beijingDateTimeIso(event.target.value):null);event.target.setCustomValidity('')}catch{event.target.setCustomValidity('请选择有效日期')}}}/></label>
  if(isReferenceField(fieldKey))return <ReferenceField fieldKey={fieldKey} value={value} references={references} onChange={onChange}/>
  if(fieldKey.endsWith('AmountMinor')&&typeof value==='number')return <MoneyField label={fieldKey==='costAmountMinor'?'成本（元）':'最低付款金额（元）'} value={value} onChange={onChange}/>
  if(fieldKey==='publicId'||fieldKey==='currency')return null
  if(Array.isArray(value))return <fieldset className="membership-array"><legend>{label}</legend>{value.length===0?<small>当前没有项目；请从对应业务草稿入口新增后再在此复核。</small>:value.map((item,index)=>typeof item==='object'&&item!==null?<article key={index}>{Object.entries(item).map(([key,nested])=><Field key={key} fieldKey={key} value={nested} references={references} onChange={(next)=>onChange(value.map((entry,position)=>position===index?{...(entry as Record<string,unknown>),[key]:next}:entry))}/>)}</article>:<label key={index}>{label} {index+1}<input value={String(item)} onChange={(event)=>onChange(value.map((entry,position)=>position===index?event.target.value:entry))}/></label>)}</fieldset>
  if(typeof value==='boolean')return <label className="membership-checkbox"><input type="checkbox" checked={value} onChange={(event)=>onChange(event.target.checked)}/>{label}</label>
  if(typeof value==='number')return <label>{label}<input type="number" value={value} onChange={(event)=>onChange(Number(event.target.value))}/></label>
  if(value===null)return <label>{label}<input value="" placeholder="留空" onChange={(event)=>onChange(event.target.value.trim()===''?null:event.target.value)}/></label>
  const options=choices[fieldKey]
  if(options)return <label>{label}<select value={String(value)} onChange={(event)=>onChange(event.target.value)}>{!options.some(([option])=>option===String(value))&&<option value={String(value)} disabled>原设置待核对</option>}{options.map(([option,text])=><option key={option} value={option}>{text}</option>)}</select></label>
  if(fieldKey==='content'||fieldKey==='summary')return <label className="membership-wide">{label}<textarea value={String(value)} onChange={(event)=>onChange(event.target.value)}/></label>
  return <label>{label}<input value={String(value)} onChange={(event)=>onChange(event.target.value)}/></label>
}
const choices:Record<string,readonly (readonly [string,string])[]>={pointsRoundingScope:[['order','每笔单独计算，零头不累计，不加等级倍数'],['cumulative','历史规则：跨订单累计零头']],notificationType:[['loyalty_points_credited','积分到账'],['loyalty_points_reversed','积分退回或扣回'],['loyalty_points_expiring','积分即将到期']],authorizationPurpose:[['loyalty_balance_change','积分余额变动'],['loyalty_expiry_reminder','积分到期提醒']],authorizationContext:[['loyalty_accrual','消费积分到账'],['loyalty_refund','退款积分调整'],['loyalty_expiry','积分到期']],roundingMode:[['floor','向下取整'],['nearest','四舍五入']],eligibleTier:[['member','普通会员'],['silver','银卡'],['gold','金卡']],minimumTier:[['member','普通会员'],['silver','银卡'],['gold','金卡']],revocationPolicy:[['revoke_unreserved','撤回未使用权益'],['protect_until_expiry','保留至到期']],fulfillmentKind:[['product','商品'],['benefit','权益'],['activity','活动'],['service','服务']],status:[['active','启用'],['paused','暂停'],['retired','退役']],stackingMode:[['stackable','可叠加'],['exclusive_highest','同组取最高'],['exclusive_first','同组取最先']],refundPolicy:[['reverse_on_any_refund','任一退款冲回'],['reverse_on_full_refund','全额退款冲回']],triggerKind:[['activity_payment','付款成功'],['activity_check_in','完成签到'],['activity_completion','活动完成']]}
function WechatFieldMappings({content,onChange}:{content:ConfigurationContent;onChange(value:ConfigurationContent):void}){
  const notificationType=notificationTypeOf(content)
  const sources=wechatValueSourcesFor(notificationType)
  const mappings=readMappings(content)
  const used=new Set(mappings.map((field)=>field.valueSource))
  function write(next:WechatNotificationFieldMapping[]){onChange({...content,fieldMappings:next})}
  return <fieldset className="wechat-field-mappings"><legend>模板字段映射</legend>
    <p>有字段映射时只发送映射中的关键字。会员卡积分与当前积分都是这次变动后的账户可用积分；微信示例 0000 不补零。变动模板没有时间字段，发生时间列 time9 只满足原约束、不发送。到期“时间”是该批积分到期时间。上月消费与当月过期按门店时区在发送时计算。</p>
    <div className="membership-configuration-actions">
      {notificationType!=='loyalty_points_expiring'&&<button type="button" onClick={()=>onChange(notificationPreset(notificationType))}>填入会员卡积分变动模板</button>}
      {notificationType==='loyalty_points_expiring'&&<button type="button" onClick={()=>onChange(notificationPreset(notificationType))}>填入会员积分过期模板</button>}
      <button type="button" disabled={mappings.length>=10||sources.every((source)=>used.has(source))} onClick={()=>{const source=sources.find((item)=>!used.has(item));if(source)write([...mappings,{dataKey:'',valueSource:source}])}}>增加字段</button>
    </div>
    {mappings.length===0?<small>尚未配置字段映射。保存后仍按原来的四个字段发送。</small>:mappings.map((field,index)=><article key={`${field.dataKey}:${field.valueSource}:${index}`}>
      <label>微信字段名<input value={field.dataKey} maxLength={32} autoCapitalize="none" spellCheck={false} onChange={(event)=>write(mappings.map((item,position)=>position===index?{...item,dataKey:event.target.value.trim()}:item))}/></label>
      <label>取值来源<select value={field.valueSource} onChange={(event)=>{const value=event.target.value;if(isNotificationValueSource(value,sources))write(mappings.map((item,position)=>position===index?{...item,valueSource:value}:item))}}>{!sources.includes(field.valueSource)&&<option value={field.valueSource} disabled>原设置待核对</option>}{sources.map((source)=><option key={source} value={source}>{wechatNotificationValueSourceLabels[source]}</option>)}</select></label>
      <button type="button" onClick={()=>write(mappings.filter((_,position)=>position!==index))}>移除</button>
    </article>)}
  </fieldset>
}
function WechatNotificationCreator({disabled,onCreate}:{disabled:boolean;onCreate(notificationType:WechatLoyaltyNotificationType,reason:string):void}){
  const [reason,setReason]=useState('')
  return <section className="wechat-notification-creator" aria-label="新建微信积分通知">
    <strong>新建微信积分通知草稿</strong>
    <small>草稿建立后尚未发送。请另一人查看影响并审批，再由第三人发布。到达页面为 pages/points/index。</small>
    <label>新建原因<textarea minLength={2} maxLength={500} value={reason} onChange={(event)=>setReason(event.target.value)} placeholder="说明新建哪一种积分通知，以及核对了哪些模板字段"/></label>
    <div className="membership-configuration-actions">
      <button type="button" disabled={disabled} onClick={()=>onCreate('loyalty_points_credited',reason)}>新建积分到账通知</button>
      <button type="button" disabled={disabled} onClick={()=>onCreate('loyalty_points_reversed',reason)}>新建积分冲回通知</button>
      <button type="button" disabled={disabled} onClick={()=>onCreate('loyalty_points_expiring',reason)}>新建积分到期通知</button>
    </div>
  </section>
}
function notificationPreset(notificationType:WechatLoyaltyNotificationType):ConfigurationContent{
  return {...wechatPointsNotificationPreset(notificationType)}
}
function notificationTypeOf(content:ConfigurationContent):WechatLoyaltyNotificationType{
  const value=content.notificationType
  if(value==='loyalty_points_reversed'||value==='loyalty_points_expiring')return value
  return 'loyalty_points_credited'
}
function readMappings(content:ConfigurationContent):WechatNotificationFieldMapping[]{
  const value=content.fieldMappings
  if(!Array.isArray(value))return []
  return value.flatMap((item)=>{
    if(!item||typeof item!=='object')return []
    const record=item as {dataKey?:unknown;valueSource?:unknown}
    if(typeof record.dataKey!=='string'||typeof record.valueSource!=='string')return []
    if(!isKnownValueSource(record.valueSource))return []
    return [{dataKey:record.dataKey,valueSource:record.valueSource}]
  })
}
function isKnownValueSource(value:string):value is WechatNotificationFieldMapping['valueSource']{
  return Object.prototype.hasOwnProperty.call(wechatNotificationValueSourceLabels,value)
}
function isNotificationValueSource(value:string,sources:readonly WechatNotificationFieldMapping['valueSource'][]):value is WechatNotificationFieldMapping['valueSource']{
  return sources.some((source)=>source===value)
}
function ConfigurationValue({value}:{value:unknown}) {
  if (value === null || value === undefined) return '未设置'
  if (typeof value === 'boolean') return value ? '启用' : '停用'
  if (Array.isArray(value)) return value.length ? <ol>{value.map((entry,index)=><li key={index}><ConfigurationValue value={entry}/></li>)}</ol> : '无项目'
  if (typeof value === 'object') return <dl>{Object.entries(value).map(([key,entry])=><div key={key}><dt>{fieldLabels[key] ?? key}</dt><dd><ConfigurationValue value={entry}/></dd></div>)}</dl>
  return <span>{String(value)}</span>
}

function path(item:{domain:Domain;configurationId?:string;publicId?:string}){return `/api/staff/loyalty/configuration-center/${item.domain}/${encodeURIComponent(item.configurationId??item.publicId??'')}`}
function clone<T>(value:T):T{return structuredClone(value)}
function message(error:unknown,fallback:string){return error instanceof Error?error.message:fallback}
function minor(value:number){return (value/100).toFixed(2)}
