import {useTaskSectionVisible} from './TaskSections'
import {beijingDateTimeIso,beijingDateTimeInput} from './membership-workflow'
import {TableTicketReception,type TicketContact} from './TableTicketReception'
import {TableTicketOffers} from './TableTicketOffers'
import {ActivityRefundReviewActions} from './ActivityRefundReviewActions'
import type {ActivityPackageChoiceGroup} from '../shared/activity-service'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ChevronDown, RefreshCw, UserCheck, XCircle } from 'lucide-react'
import type { NormalizedApiClient, StaffAuthView } from '../normalized-api'
import { useConfirmationDialog } from './ConfirmationDialog'
import { inventoryUnitLabel } from './inventory-presentation'
import { executeRecoverableCommand } from './recoverable-command'
import { MediaAssetPicker } from './MediaAssetPicker'
import { NumberInputWithUnit } from './NumberInputWithUnit'
import './activity-operations-panel.css'

type ActivityStatus = 'draft' | 'published' | 'full' | 'cancelled' | 'completed'
type ActivityPaymentMode = 'none' | 'deposit_optional' | 'deposit_required' | 'full_required'
type RegistrationStatus = 'reserved' | 'payment_pending' | 'confirmed' | 'waitlisted' | 'cancelled' | 'checked_in' | 'no_show' | 'refunded'

interface ActivitySummary {
  ticketOnly?:boolean
  registrationClosedAt?:string|null
  publicId: string; title: string; status: ActivityStatus; startsAt: string; endsAt: string
  assemblyLocation: string; capacity: number; occupiedSeats: number; waitlistedSeats: number
  registrationCount: number; paymentMode: ActivityPaymentMode; feeAmountMinor: number; currency: string
}

interface ActivityDetail extends ActivitySummary {
  ticketOnly?:boolean
  mealServiceStartsAt: string | null; mealServiceEndsAt: string | null; addonEndsAt: string | null; addonProductIds: string[]
  kind: string; summary: string; coverUrl: string | null; depositAmountMinor: number
  feeBasis: 'per_person' | 'per_registration'; paymentDeadlineMinutes: number; paymentRuleText: string
  pointsReward: number; visibility: 'public' | 'member' | 'segment'
  audienceMemberLevels: string[]; audienceLifecycleStages: string[]
  safetyPolicyVersion: string | null; safetyAcknowledgementText: string | null; safetyRequirements: string[]
  refundPolicyVersion: string | null; refundPolicySummary: string | null; activityDetails: string | null
  includedItems: string[]; participationRequirements: string[]; contactInstructions: string | null
  memberBenefitText: string | null; updatedAt: string
  packageSelectionRequired: boolean; packages: ActivityPackage[]
}

interface ActivityPackage {
  maxParticipants: number | null; includesAdmission: boolean; hasMeal: boolean; mealOnlyFeeAmountMinor: number | null
  choiceGroups:ActivityPackageChoiceGroup[]
  products: Array<{productId:string;quantity:number}>
  publicId: string; name: string; description: string; imageUrl: string | null; includedItems: string[]
  capacity: number; memberPurchaseLimit: number; feeAmountMinor: number; depositAmountMinor: number
  feeBasis: 'per_person' | 'per_registration'; paymentMode: ActivityPaymentMode; paymentDeadlineMinutes: number
  paymentRuleText: string; redemptionPolicyVersion: string | null; refundPolicyVersion: string | null
  status: 'draft' | 'published' | 'paused'; sortOrder: number; availableFrom: string | null; availableUntil: string | null
  components: Array<{ inventoryItemId: string; quantity: string; perParticipant: boolean }>
}

interface ActivityPackageComponentCatalogItem {
  id: string; sku: string; name: string; baseUnit: string
}

interface Registration {
  serviceVersion?: number
  publicId: string; customerLabel: string; memberLevel: string | null; partySize: number
  contactVersionPublicId: string; maskedContact: string
  status: RegistrationStatus; paymentStatus: string; paymentChoice: string
  requestedPaymentChoice: string; requestedPaymentMethod: string | null; requestedAmountDueMinor: number
  totalFeeAmountMinor: number; amountDueMinor: number; paidAmountMinor: number; currency: string
  registeredAt: string; paymentDueAt: string | null; checkedInAt: string | null
  paymentId: string | null; authoritativePaymentStatus: string | null; providerActionState: string | null
  packageFulfillmentStatus: 'not_required' | 'pending' | 'delivered'
  refund: null | { id: string; publicId: string; status: string; amountMinor: number; approvedByEmployeeId: string | null; reviewBlockReason: string | null }
}

interface OperationsDetail { activity: ActivityDetail; registrations: Registration[] }

interface TicketRow {areaId:string;name:string;price:string;points:string}

interface DraftForm {
  ticketRows?:TicketRow[]
  ticketOnly?:boolean
  mealServiceStartsAt: string; mealServiceEndsAt: string; addonEndsAt: string; addonProductIds: string[]
  kind: string; title: string; summary: string; coverUrl: string; startsAt: string; endsAt: string
  assemblyLocation: string; capacity: string; feeYuan: string; depositYuan: string
  feeBasis: string; paymentMode: ActivityPaymentMode; paymentDeadlineMinutes: string; paymentRuleText: string
  visibility: string; audienceMemberLevels: string[]; audienceLifecycleStages: string[]
  safetyPolicyVersion: string; safetyAcknowledgementText: string; safetyRequirements: string
  refundPolicyVersion: string; refundPolicySummary: string; activityDetails: string
  includedItems: string; participationRequirements: string; contactInstructions: string
  memberBenefitText: string; reason: string
  packageSelectionRequired: boolean; packages: PackageForm[]
}

interface PackageForm {
  maxParticipants: string; includesAdmission: boolean; hasMeal: boolean; mealOnlyFeeYuan: string; choiceGroups:ActivityPackageChoiceGroup[]; products: Array<{productId:string;quantity:number}>
  name: string; description: string; imageUrl: string; includedItems: string; capacity: string; memberPurchaseLimit: string
  feeYuan: string; depositYuan: string; feeBasis: 'per_person' | 'per_registration'; paymentMode: ActivityPaymentMode
  paymentDeadlineMinutes: string; paymentRuleText: string; redemptionPolicyVersion: string; refundPolicyVersion: string
  availableFrom: string; availableUntil: string; components: string
}

const memberLevels = [['member','普通会员'],['silver','银卡'],['gold','金卡']] as const
const lifecycleStages = [['new','新会员'],['active','活跃'],['high_value','高价值'],['at_risk','有流失风险'],['dormant','沉睡']] as const

export function ActivityOperationsPanel({ api, auth, ticketCatalog=false }: {ticketCatalog?:boolean; api: NormalizedApiClient; auth: StaffAuthView }) {
  const { confirmAction } = useConfirmationDialog()
  const canManage = auth.permissions.includes('community.activity.manage')
  const canPublish = auth.permissions.includes('community.activity.publish')
  const canView = auth.permissions.includes('community.activity.view') || auth.permissions.includes('community.activity.verify') || canManage || canPublish
  const canRequestRefund = canManage && auth.permissions.includes('refund.request')
  const canApproveRefund = auth.permissions.includes('refund.approve')
  const canExecuteRefund = auth.permissions.includes('refund.execute')
  const canRevealContact = auth.permissions.includes('community.activity.contact.reveal')
  const sectionVisible=useTaskSectionVisible()
  const [scanTarget] = useState(() => {
    const query = new URLSearchParams(window.location.search)
    return { activity: query.get('activity'), registration: query.get('registration'), reception: query.get('ticketReception') === '1' }
  })
  const canReceiveTickets=canManage || auth.permissions.includes('community.activity.verify')
  const receptionMode = !ticketCatalog && scanTarget.reception
  const receptionActivity = scanTarget.activity ?? ''
  const [choosingShow, setChoosingShow] = useState(!scanTarget.activity)
  const [ticketInbox,setTicketInbox]=useState<{activityId:string;title:string;waiting:number}[]>([])
  const [reviewInbox,setReviewInbox]=useState<{activityId:string;title:string}[]>([])
  useEffect(()=>{
    if(!sectionVisible || !canPublish || receptionMode)return
    let active=true
    const read=()=>api.getEndpoint<{data:typeof reviewInbox}>('/api/staff/activity-operations/ticket-review-inbox')
      .then(r=>{if(active && Array.isArray(r.data))setReviewInbox(r.data)}).catch(()=>{})
    void read()
    const timer=window.setInterval(()=>void read(),20000)
    return ()=>{active=false;window.clearInterval(timer)}
  },[api,canPublish,receptionMode,sectionVisible])
  const [ticketAreas,setTicketAreas]=useState<{id:string;name:string}[]>([])
  const [areasError,setAreasError]=useState('')
  const [areaRetry,setAreaRetry]=useState(0)
  useEffect(()=>{
    if(!sectionVisible || !canReceiveTickets || ticketCatalog || (receptionMode && !choosingShow))return
    let active=true
    const load=async()=>{
      try{const reply=await api.getEndpoint<{data:typeof ticketInbox}>('/api/staff/activity-operations/ticket-reception-inbox')
        if(active && Array.isArray(reply.data))setTicketInbox(reply.data)
      }catch{/* The persistent inbox remains available on the next poll. */}
    }
    void load()
    const timer=window.setInterval(()=>void load(),20000)
    return ()=>{active=false;window.clearInterval(timer)}
  },[api,canReceiveTickets,choosingShow,receptionMode,ticketCatalog,sectionVisible])
  const [expanded, setExpanded] = useState(ticketCatalog || !!scanTarget.activity || scanTarget.reception)
  const [scanOnly, setScanOnly] = useState(!!scanTarget.registration)
  const listEndpoint='/api/staff/activity-operations'+(ticketCatalog?'?catalog=tickets':'')
  const [activities, setActivities] = useState<ActivitySummary[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<OperationsDetail | null>(null)
  const [draft, setDraft] = useState<DraftForm | null>(null)
  const creatingTickets=!!draft?.ticketOnly && detail?.activity.publicId===''
  useEffect(()=>{
    if(!creatingTickets || !canManage)return
    let active=true
    setAreasError('')
    api.getEndpoint<{data:{id:string;name:string}[]}>('/api/staff/activity-operations/ticket-areas')
      .then(r=>{if(active)setTicketAreas(r.data)}).catch(e=>{if(active)setAreasError(message(e,'读取可售桌区失败'))})
    return ()=>{active=false}
  },[api,creatingTickets,canManage,areaRetry])
  const [reason, setReason] = useState('')
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [busy, setBusy] = useState('')
  const detailPanel=useRef<HTMLDivElement>(null)
  const scrollToDetail=useRef(false)
  useEffect(()=>{
    if(detail && scrollToDetail.current){scrollToDetail.current=false;detailPanel.current?.scrollIntoView({block:'start'})}
  },[detail])
  const closeInFlight=useRef(false)
  const detailGeneration=useRef(0)
  useEffect(()=>()=>{detailGeneration.current++},[api])
  const closeAttempt=useRef<{fingerprint:string;key:string}|null>(null)
  const createRecoveryKey = `mbox.activity-create.v1:${auth.employee.id}`
  const createAttempt = useRef<{ key: string; draft: DraftForm } | null>(null)
  const [createUncertain, setCreateUncertain] = useState(false)
  const [notice, setNotice] = useState('')
  const [componentCatalog, setComponentCatalog] = useState<ActivityPackageComponentCatalogItem[]>([])
  const [componentCatalogState, setComponentCatalogState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [productCatalog,setProductCatalog]=useState<Array<{id:string;name:string;station:string}>>([])
  const [productCatalogError,setProductCatalogError]=useState(false)
  const [revealedContacts,setRevealedContacts]=useState<Record<string,{value:string;expiresAt:string}>>({})
  const [contactClock,setContactClock]=useState(()=>Date.now())

  useEffect(()=>{
    if (Object.keys(revealedContacts).length===0) return
    const timer=window.setInterval(()=>{
      const current=Date.now()
      setContactClock(current)
      setRevealedContacts((contacts)=>Object.fromEntries(Object.entries(contacts).filter(([,item])=>(
        new Date(item.expiresAt).getTime()>current
      ))))
    },1_000)
    return()=>window.clearInterval(timer)
  },[revealedContacts])

  useEffect(() => {
    if (!expanded || (receptionMode && (!choosingShow || !canReceiveTickets))) return
    let current = true
    setPhase('loading')
    setNotice('')
    void api.getEndpoint<{ data: unknown }>(listEndpoint).then((response) => {
      if (!current) return
      setActivities(activityList(response.data))
      setPhase('ready')
    }).catch((error) => {
      if (!current) return
      setNotice(message(error, '活动运营数据读取失败'))
      setPhase('error')
    })
    return () => { current = false }
  }, [api, expanded,listEndpoint,canReceiveTickets,choosingShow,receptionMode])
  useEffect(() => {
    if (!expanded || !canManage || ticketCatalog || receptionMode) return
    let current = true
    setComponentCatalogState('loading')
    void api.getEndpoint<{ data: unknown }>('/api/staff/activity-operations/component-catalog').then((response) => {
      if (!current) return
      setComponentCatalog(componentCatalogItems(response.data))
      setComponentCatalogState('ready')
    }).catch(() => {
      if (!current) return
      setComponentCatalogState('error')
    })
    return () => { current = false }
  }, [api, canManage, expanded,ticketCatalog,receptionMode])
  useEffect(()=>{
    if(!expanded||!canManage||ticketCatalog||receptionMode)return
    let current=true
    void api.getEndpoint<{data:Array<{id:string;name:string;station:string}>}>('/api/staff/activity-operations/product-catalog')
      .then(response=>{if(current){setProductCatalog(response.data);setProductCatalogError(false)}})
      .catch(()=>{if(current)setProductCatalogError(true)})
    return()=>{current=false}
  },[api,canManage,expanded,ticketCatalog,receptionMode])

  async function loadActivities(detailToReload=selected) {
    setPhase('loading'); setNotice('')
    try {
      const response = await api.getEndpoint<{ data: unknown }>(listEndpoint)
      const loaded = activityList(response.data)
      setActivities(loaded)
      setPhase('ready')
      if (detailToReload && loaded.some((activity) => activity.publicId === detailToReload)) await loadDetail(detailToReload)
    } catch (error) {
      setNotice(message(error, '活动运营数据读取失败')); setPhase('error')
    }
  }

  const loadDetail = useCallback(async (publicId: string) => {
    const generation=++detailGeneration.current
    setRevealedContacts({})
    setDetail(null);setDraft(null);setReason('');setCreateUncertain(false);createAttempt.current=null
    setBusy('detail'); setNotice('')
    try {
      const response = await api.getEndpoint<{ data: unknown }>(`/api/staff/activity-operations/${encodeURIComponent(publicId)}`)
      if(generation!==detailGeneration.current)return
      const loaded = operationsDetail(response.data)
      setSelected(publicId); setDetail(loaded)
      setDraft(loaded.activity.status === 'draft' ? draftFromActivity(loaded.activity) : null)
    } catch (error) { if(generation===detailGeneration.current)setNotice(message(error, '活动详情读取失败')) }
    finally { if(generation===detailGeneration.current)setBusy('') }
  }, [api])

  useEffect(() => {
    if (canView && scanTarget.activity && !receptionMode) void loadDetail(scanTarget.activity)
  }, [loadDetail, canView, scanTarget.activity, receptionMode])
  if (!canView) return null

  async function saveDraft(event: FormEvent) {
    event.preventDefault()
    if (!draft || !detail || busy) return
    const isNew = detail.activity.publicId === ''
    const wasUncertain = createUncertain
    setBusy('draft'); setNotice('')
    try {
      let saved: ActivityDetail
      if (isNew) {
        const attempt = createAttempt.current ?? { key: operationKey('activity-draft-create'), draft }
        const body = draftPayload(attempt.draft)
        // Validate first, then preserve the exact attempt before any server write.
        sessionStorage.setItem(createRecoveryKey, JSON.stringify(attempt))
        createAttempt.current = attempt; setCreateUncertain(true)
        saved = await executeRecoverableCommand(`${auth.employee.id}:activity-create`, body, attempt.key,
          async idempotencyKey => activityDetail(await api.postEndpoint('/api/staff/activity-operations', body, { idempotencyKey })))
        sessionStorage.removeItem(createRecoveryKey)
        createAttempt.current = null; setCreateUncertain(false)
      } else {
        const body = draftPayload(draft)
        saved = await executeRecoverableCommand(`${auth.employee.id}:activity-update:${detail.activity.publicId}`, body, operationKey('activity-draft-update'),
          async idempotencyKey => activityDetail(await api.putEndpoint(`/api/staff/activity-operations/${encodeURIComponent(detail.activity.publicId)}/draft`, body, { idempotencyKey })))
      }
      setSelected(saved.publicId)
      setDetail({ activity: saved, registrations: [] })
      setDraft(draftFromActivity(saved))
      await loadActivities(null)
      setNotice(isNew
        ? '活动草稿已建立并读回。请由另一位有发布权限的人员复核后发布。'
        : '活动草稿已保存并读回。发布后这些客户承诺将锁定。')
    } catch (error) {
      const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : null
      if (isNew && !wasUncertain && typeof status === 'number' && status >= 400 && status < 500 && ![408,409,429].includes(status)) {
        sessionStorage.removeItem(createRecoveryKey); createAttempt.current = null; setCreateUncertain(false)
      }
      setNotice(message(error, '草稿结果尚未确认，请核对上次建立结果'))
    } finally { setBusy('') }
  }

  async function registrationAction(registration: Registration, action: 'check-in' | 'fulfill-package' | 'no-show' | 'cancel') {
    const normalizedReason = reason.trim()
    if (busy || (registration.serviceVersion===3 && action!=='cancel')) return
    if (normalizedReason.length < 2) return setNotice('请先填写本次操作原因（至少2个字）')
    setBusy(`${registration.publicId}:${action}`); setNotice('')
    try {
      await api.postEndpoint(
        `/api/staff/activity-operations/registrations/${encodeURIComponent(registration.publicId)}/${action}`,
        { reason: normalizedReason },
        { idempotencyKey: operationKey(`activity-${action}`) },
      )
      setReason(''); setNotice(action === 'check-in'
        ? '签到已确认；如有套餐，库存仍为暂留，待实际交付后再登记出库。'
        : action === 'fulfill-package' ? '套餐交付已登记，库存已按暂留数量实扣并写入流水。'
          : action === 'no-show' ? '已标记未到。' : '报名已取消；仅明确释放的名额会进入候补递补。')
      await refreshSelected()
    } catch (error) { setNotice(message(error, '报名操作没有完成')) }
    finally { setBusy('') }
  }

  async function setPackageAvailability(activity: ActivityDetail, activityPackage: ActivityPackage) {
    const operation = activityPackage.status === 'published' ? 'pause' : 'resume'
    const normalizedReason = reason.trim()
    if (normalizedReason.length < 2) return setNotice('请先填写套餐上下架原因（至少2个字）')
    if (busy || !(await confirmAction({
      title: `${operation === 'pause' ? '暂停' : '恢复'}活动套餐`,
      description: `${operation === 'pause' ? '暂停' : '恢复'}“${activityPackage.name}”？不会修改已报名顾客的套餐承诺。`,
      confirmLabel: operation === 'pause' ? '确认暂停' : '确认恢复',
    }))) return
    setBusy(`package:${activityPackage.publicId}:${operation}`); setNotice('')
    try {
      await api.postEndpoint(
        `/api/staff/activity-operations/${encodeURIComponent(activity.publicId)}/packages/${encodeURIComponent(activityPackage.publicId)}/${operation}`,
        { reason: normalizedReason },
        { idempotencyKey: operationKey(`activity-package-${operation}`) },
      )
      setReason('')
      setNotice(operation === 'pause' ? '套餐已暂停，新报名不可再选择；既有报名承诺不受影响。' : '套餐已恢复展示；顾客端仍会按名额、售卖窗口和库存逐项判断可订状态。')
      await refreshSelected()
    } catch (error) { setNotice(message(error, '套餐上下架没有完成')) }
    finally { setBusy('') }
  }

  async function refundAction(registration: Registration, action: 'request' | 'approve' | 'reject' | 'execute' | 'query') {
    if (busy || registration.serviceVersion===3) return
    const normalizedReason = reason.trim()
    if (action !== 'query' && action !== 'execute' && normalizedReason.length < 2) {
      return setNotice('请先填写退款原因或复核说明（至少2个字）')
    }
    const refund = registration.refund
    const endpoint = action === 'request'
      ? `/api/staff/activity-operations/registrations/${encodeURIComponent(registration.publicId)}/refund-request`
      : action === 'query'
        ? `/api/refunds/${refund?.id}/provider-query`
        : `/api/refunds/${refund?.id}/${action}`
    setBusy(`${registration.publicId}:refund-${action}`); setNotice('')
    try {
      await api.postEndpoint(endpoint, action === 'approve' || action === 'reject' || action === 'request'
        ? { reason: normalizedReason } : {}, { idempotencyKey: operationKey(`activity-refund-${action}`) })
      setReason('')
      setNotice(action === 'request' ? '退款已由店长发起，等待收银复核。'
        : action === 'approve' ? '退款已复核通过，仍需执行并等待渠道确认。'
        : action === 'reject' ? '退款申请已驳回。'
        : action === 'execute' ? '退款已提交渠道，尚未确认成功前不会标记已退款。'
              : '已向渠道查询退款状态。')
      await refreshSelected()
    } catch (error) { setNotice(message(error, '退款操作没有完成')) }
    finally { setBusy('') }
  }

  async function queryPayment(registration: Registration) {
    if (!registration.paymentId) return
    setBusy(`${registration.publicId}:payment-query`); setNotice('')
    try {
      await api.postEndpoint(`/api/payments/${registration.paymentId}/provider-query`, {}, {
        idempotencyKey: operationKey('activity-payment-query'),
      })
      setNotice('已向渠道查单，请按权威结果继续处理。'); await refreshSelected()
    } catch (error) { setNotice(message(error, '支付查单没有完成')) }
    finally { setBusy('') }
  }

  async function revealContact(registration:Pick<Registration,'publicId'|'contactVersionPublicId'|'status'|'maskedContact'>){
    const generation=detailGeneration.current
    const purpose=registration.status==='waitlisted'?'waitlist_coordination'
      :registration.status==='payment_pending'?'payment_followup'
        :['confirmed','checked_in'].includes(registration.status)?'attendance_coordination':null
    if (!purpose || !canRevealContact || registration.maskedContact==='已清除') return
    setBusy(`${registration.publicId}:contact`);setNotice('')
    try{
      const raw=await api.postEndpoint<unknown>(
        `/api/staff/activity-contacts/${encodeURIComponent(registration.contactVersionPublicId)}/reveal`,
        {purpose},{idempotencyKey:operationKey(`activity-contact-${purpose}`)},
      )
      if(generation!==detailGeneration.current)return
      const value=object(raw,'联系方式查看结果')
      const contactValue=string(value.contactValue)
      const expiresAt=string(value.expiresAt)
      if(new Date(expiresAt).getTime()<=Date.now()) throw new Error('联系方式显示时限已过，请重新查看')
      setContactClock(Date.now())
      setRevealedContacts((contacts)=>({...contacts,[registration.publicId]:{value:contactValue,expiresAt}}))
      if (!receptionMode) setNotice('联系方式已显示，60 秒后隐藏')
    }catch(error){if(generation===detailGeneration.current)setNotice(message(error,'联系方式未能安全读取'))}
    finally{if(generation===detailGeneration.current)setBusy('')}
  }

  function startCreate(ticketOnly=false,copied?:DraftForm) {
    if(busy||closeInFlight.current)return
    detailGeneration.current++
    setRevealedContacts({});setReason('')
    let nextDraft: DraftForm
    try {
      const stored = sessionStorage.getItem(createRecoveryKey)
      if (stored) {
        const value: unknown = JSON.parse(stored)
        if (typeof value !== 'object' || value === null || !('key' in value) || typeof value.key !== 'string' || !('draft' in value) || typeof value.draft !== 'object' || value.draft === null || !('title' in value.draft) || typeof value.draft.title !== 'string') throw new Error('待核对的活动草稿无法读取，请联系管理者核对原记录')
        createAttempt.current = value as { key: string; draft: DraftForm }
        nextDraft = createAttempt.current.draft; setCreateUncertain(true)
      } else {
        nextDraft = copied ?? emptyDraft()
        if(ticketOnly && !copied)Object.assign(nextDraft,{
          ticketOnly:true,capacity:'',reason:'建立整桌演出场次',paymentRuleText:'按所选整桌票档付款，付款成功后出票。',
          refundPolicySummary:'退票按购票前展示的本场退票规则办理。',contactInstructions:'门店将联系购票会员确认桌号。',
        })
        createAttempt.current = null
        setCreateUncertain(false)
      }
    } catch (error) { setNotice(message(error, '无法读取本机草稿，请核对原记录')); return }
    scrollToDetail.current=true
    setSelected(null)
    setDetail({ activity: draftShell(nextDraft), registrations: [] })
    setDraft(nextDraft)
    setNotice(createAttempt.current ? '上次建立结果待核对，已恢复原资料。点击核对会沿用原操作，不会另建活动。' : ticketOnly?'填写场次后可继续选择桌区、票价和赠分。':'正在建立新活动草稿。费用、权益、退款和安全承诺请一次填写完整。')
  }

  async function copyShow(activity:ActivityDetail){
    if(busy || !canManage)return
    setBusy('copy');setNotice('')
    try{
      const result=await api.getEndpoint<{data:{status:string;areaId:string;name:string;priceMinor:number;giftPoints:number|null}[]}>('/api/staff/activity-operations/'+encodeURIComponent(activity.publicId)+'/table-tickets')
      const source=draftFromActivity(activity)
      startCreate(true,{...emptyDraft(),ticketOnly:true,startsAt:'',endsAt:'',title:source.title,assemblyLocation:source.assemblyLocation,
        coverUrl:source.coverUrl,activityDetails:source.activityDetails,capacity:source.capacity,safetyRequirements:source.safetyRequirements,
        refundPolicySummary:source.refundPolicySummary.trim()==='免费活动可在开始前取消'?'':source.refundPolicySummary,safetyAcknowledgementText:source.safetyAcknowledgementText,
        contactInstructions:source.contactInstructions,paymentRuleText:source.paymentRuleText,reason:'复制演出并建立新场次',
        ticketRows:result.data.filter(r=>r.status==='published').map(r=>({areaId:r.areaId,name:r.name,price:String(r.priceMinor/100),points:String(r.giftPoints??'')}))})
    }catch(e){setNotice(message(e,'无法复制原场次'))}finally{setBusy('')}
  }

  async function stopRegistration(activity:ActivityDetail) {
    if(busy||closeInFlight.current)return
    const submittedReason=reason.trim()
    if(submittedReason.length<2){setNotice('请先填写至少2个字的操作原因');return}
    closeInFlight.current=true
    try {
      if(!await confirmAction({title:'停止新报名',description:'停止新报名和候补递补；已有报名、收款、签到和退款继续保留处理。此操作不自动退款，也不表示活动已结清。',confirmLabel:'确认停止报名'}))return
      setBusy('stop-registration')
      const fingerprint=`stop-registration:${activity.publicId}:${submittedReason}`
      if(closeAttempt.current?.fingerprint!==fingerprint)closeAttempt.current={fingerprint,key:operationKey('activity-stop-registration')}
      await api.postEndpoint(`/api/staff/activity-operations/${encodeURIComponent(activity.publicId)}/stop-registration`,{reason:submittedReason},{idempotencyKey:closeAttempt.current.key})
      closeAttempt.current=null
      await loadActivities()
      setNotice('已停止新报名；请继续处理原有名单与收退款，处理完毕后再结束活动。')
    }catch(error){setNotice(message(error,'停止报名结果尚未确认，请刷新核对'))}
    finally{closeInFlight.current=false;setBusy('')}
  }

  async function closeActivity(activity: ActivityDetail, status: 'cancelled' | 'completed') {
    if (busy || closeInFlight.current) return
    if (reason.trim().length < 2) { setNotice('请先填写至少2个字的操作原因'); return }
    closeInFlight.current=true
    const submittedReason=reason.trim()
    try {
      if (!(await confirmAction({title:status==='cancelled'?'取消活动':'结束活动',
        description:status==='completed'?'结束后停止新报名。已售门票在原场次内仍可入场，已有积分和订单可以继续查询。':'取消前请处理已有报名和收退款。',confirmLabel:'检查并结束'}))) return
      setBusy('close'); setNotice('')
      const fingerprint=JSON.stringify([auth.employee.id,activity.publicId,status,submittedReason])
      if(closeAttempt.current?.fingerprint!==fingerprint)closeAttempt.current={fingerprint,key:operationKey('activity-close')}
      await api.postEndpoint(`/api/staff/activity-operations/${encodeURIComponent(activity.publicId)}/close`,
        {status,reason:submittedReason},{idempotencyKey:closeAttempt.current.key})
      closeAttempt.current=null
      await refreshSelected()
      setNotice(status==='completed'?'活动已结束，已售门票仍按原场次使用。':'活动已取消。')
    } catch(error) { setNotice(message(error,'活动尚未结束，请检查剩余待办')) }
    finally { closeInFlight.current=false; setBusy('') }
  }

  async function publishActivity(activity: ActivityDetail) {
    if (busy || activity.publicId === '' || !(await confirmAction({
      title: '确认发布活动',
      description: `发布“${activity.title}”后，时间、费用、权益、安全和退款承诺不可静默修改。`,
      confirmLabel: '确认发布',
    }))) return
    setBusy('publish'); setNotice('')
    try {
      await api.postEndpoint(`/api/staff/activity-operations/${encodeURIComponent(activity.publicId)}/publish`, {}, {
        idempotencyKey: operationKey('activity-publish'),
      })
      setNotice('活动已由发布人员复核发布，顾客端将按当前承诺展示。')
      await loadDetail(activity.publicId)
      const response = await api.getEndpoint<{ data: unknown }>(listEndpoint)
      setActivities(activityList(response.data))
    } catch (error) { setNotice(message(error, '活动没有发布')) }
    finally { setBusy('') }
  }

  async function retryWaitlistPromotion(activity: ActivityDetail) {
    const normalizedReason = reason.trim()
    if (normalizedReason.length < 2) return setNotice('请先填写候补任务重试原因（至少2个字）')
    if (busy || !(await confirmAction({
      title: '确认重试候补处理',
      description: '只会把已有候补任务提前交给系统按报名顺序处理，不会人工确认任何报名或改变候补顺序。',
      confirmLabel: '进入重试队列',
    }))) return
    setBusy('waitlist-retry'); setNotice('')
    try {
      const result = await api.postEndpoint<{ activityPublicId: string; state: 'queued' | 'not_required' }>(
        `/api/staff/activity-operations/${encodeURIComponent(activity.publicId)}/waitlist-retry`,
        { reason: normalizedReason },
        { idempotencyKey: operationKey('activity-waitlist-retry') },
      )
      setReason('')
      setNotice(result.state === 'queued'
        ? '候补任务已进入下一轮系统处理；系统仍会按报名时间和可用名额自动递补。'
        : '当前没有待重试的候补任务；有名额释放时系统会自动建立并处理候补任务。')
      await refreshSelected()
    } catch (error) { setNotice(message(error, '候补任务没有进入重试队列')) }
    finally { setBusy('') }
  }

  async function refreshSelected() {
    if (selected) await loadDetail(selected)
    const response = await api.getEndpoint<{ data: unknown }>(listEndpoint)
    setActivities(activityList(response.data))
  }

  const updateDraft = (key: keyof DraftForm, value: DraftForm[typeof key]) => setDraft((current) => (
    current === null ? null : { ...current, [key]: value }
  ))
  const updatePackage = (index: number, key: keyof PackageForm, value: PackageForm[typeof key]) => setDraft((current) => {
    if (current === null) return null
    return { ...current, packages: current.packages.map((activityPackage, currentIndex) => (
      currentIndex === index ? { ...activityPackage, [key]: value } : activityPackage
    )) }
  })
  const addPackage = () => setDraft((current) => current === null ? null : {
    ...current, packages: [...current.packages, emptyPackage(current.capacity)],
  })
  const removePackage = (index: number) => setDraft((current) => current === null ? null : {
    ...current, packages: current.packages.filter((_, currentIndex) => currentIndex !== index),
  })

  function receptionLink(activityId?: string) {
    return '/staff/customer-experience?' + new URLSearchParams({
      ticketReception: '1', ...(activityId ? { activity: activityId } : {}),
    }) + '#work=activities'
  }

  function renderTicketContact(contact: TicketContact) {
    const shown = revealedContacts[contact.orderId]
    if (shown) return <a href={'tel:' + shown.value}>{shown.value}（{Math.max(0, Math.ceil((Date.parse(shown.expiresAt) - contactClock) / 1000))} 秒后隐藏）</a>
    const version = contact.contactVersionPublicId
    const status = contact.registrationStatus
    return <>{contact.maskedPhone} {canRevealContact && version && (status === 'confirmed' || status === 'checked_in') &&
      <button type="button" disabled={Boolean(busy)} onClick={() => void revealContact({
        publicId: contact.orderId, contactVersionPublicId: version, status, maskedContact: contact.maskedPhone,
      })}>查看号码 · 60秒</button>}</>
  }

  if (receptionMode) {
    if (!canReceiveTickets) return <p className="activity-operations-notice">当前岗位没有门票接待权限。</p>
    const options = new Map(ticketInbox.map(item => [item.activityId, item.title + ' · ' + item.waiting + ' 笔待跟进']))
    for (const item of activities) if (!options.has(item.publicId)) options.set(item.publicId, item.title + ' · ' + dateText(item.startsAt))
    return <section className="activity-operations-panel activity-reception-workspace" aria-label="门票接待工作台">
      <nav className="activity-reception-navigation" aria-label="门票工作入口">
        <button type="button" aria-expanded={choosingShow} onClick={() => setChoosingShow(value => !value)}>{choosingShow && receptionActivity ? '收起场次' : '选择场次'}</button>
        <a href="/staff/customer-experience#work=activities">活动报名运营</a>
      </nav>
      {choosingShow && <div className="activity-reception-picker">
        <label>接待场次<select value={options.has(receptionActivity) ? receptionActivity : ''}
          onChange={event => { if (event.target.value) window.location.assign(receptionLink(event.target.value)) }}>
          <option value="" disabled>{phase === 'loading' ? '正在读取场次' : '选择要接待的场次'}</option>
          {[...options].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        {phase === 'error' && <button type="button" onClick={() => void loadActivities()}>重新读取场次</button>}
        {phase === 'ready' && !options.size && <p>暂无可查看的活动场次。</p>}
      </div>}
      {notice && <p className="activity-operations-notice" role="status">{notice}</p>}
      {receptionActivity && <TableTicketReception key={receptionActivity} api={api} activityId={receptionActivity}
        canPrint={auth.permissions.includes('order.bill.print')} canManage={canManage} renderContact={renderTicketContact}
        canRefund={auth.permissions.includes('refund.request')} canApproveRefund={canApproveRefund}
        canCorrect={auth.permissions.includes('loyalty.adjust.manual')} canApproveCorrection={auth.permissions.includes('loyalty.accrual.approve')} />}
    </section>
  }

  return <section className="activity-operations-panel" aria-label="活动报名运营工作台">
    {reviewInbox.length>0 && <aside aria-label="门票上架待复核">{reviewInbox.map(r=><button key={r.activityId} onClick={()=>{setExpanded(true);void loadDetail(r.activityId)}}>{r.title} · 复核门票上架</button>)}</aside>}
    {!ticketCatalog && ticketInbox.length>0 && <aside className="activity-reception-inbox" aria-label="待跟进接待">{ticketInbox.map(t=>
      <a className="activity-reception-link" key={t.activityId} href={receptionLink(t.activityId)}>{t.title} · {t.waiting} 笔待跟进</a>)}</aside>}
    <header>
      <div className={ticketCatalog ? undefined : 'activity-workspace-title'}><strong>{ticketCatalog?'菜单门票上架':'活动报名运营'}</strong></div>
      <nav className="activity-panel-actions">{!ticketCatalog && canReceiveTickets && <a className="activity-reception-link" href={receptionLink()}>门票接待</a>}
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded((value) => {if(value)setRevealedContacts({});return !value})}>{expanded ? '收起' : '打开工作台'}<ChevronDown size={17} /></button></nav>
    </header>
    {expanded && <>
      {notice && <p className="activity-operations-notice" role="status">{notice}</p>}
      <div className="activity-operations-toolbar"><span>{ticketCatalog?'选择场次':activities.length+' 个活动'}</span><div>{canManage && <button type="button" disabled={!!busy} onClick={()=>startCreate(true)}>新建门票场次</button>}{canManage && !ticketCatalog && <button type="button" disabled={!!busy} onClick={()=>startCreate()}>新建活动草稿</button>}<button type="button" disabled={phase === 'loading'} onClick={() => void loadActivities()}><RefreshCw size={16} />刷新</button></div></div>
      {phase === 'error' && <button type="button" onClick={() => void loadActivities()}>重新读取</button>}
      <div className="activity-operations-list">{activities.map((activity) => <button type="button" disabled={!!busy} className={selected === activity.publicId ? 'is-selected' : ''} key={activity.publicId} onClick={() => {if(!closeInFlight.current){scrollToDetail.current=true;void loadDetail(activity.publicId)}}}>
        <strong>{activity.title}</strong><span>{statusLabel(activity.status)} · {dateText(activity.startsAt)}</span><small>{activity.occupiedSeats}/{activity.capacity} 人 · 候补 {activity.waitlistedSeats} 人</small>
      </button>)}</div>
      {detail && <div ref={detailPanel} className="activity-operations-detail">
        <header><div><strong>{detail.activity.publicId === '' ? '新活动草稿' : detail.activity.title}</strong><small>{dateText(detail.activity.startsAt)} · {detail.activity.assemblyLocation}</small></div><div><em>{statusLabel(detail.activity.status)}</em>{detail.activity.status === 'draft' && !detail.activity.ticketOnly && detail.activity.publicId !== '' && canPublish && <button type="button" disabled={busy === 'publish'} onClick={() => void publishActivity(detail.activity)}>复核并发布</button>}</div></header>
        {detail.activity.publicId && detail.activity.ticketOnly && canManage && <button type="button" disabled={!!busy} onClick={()=>void copyShow(detail.activity)}>复制为新场次</button>}
        {detail.activity.publicId && (canReceiveTickets || canPublish) && <TableTicketOffers employeeId={auth.employee.id} activityUpdatedAt={detail.activity.updatedAt}
          initiallyOpen={(detail.activity.ticketOnly===true || ticketCatalog) && !scanTarget.reception}
          reviewSummary={`${detail.activity.title}，${dateText(detail.activity.startsAt)} 至 ${dateText(detail.activity.endsAt)}，全场上限 ${detail.activity.capacity} 人`} onPublished={()=>{
          const id=detail.activity.publicId
          setActivities(rows=>rows.map(row=>row.publicId===id?{...row,status:'published'}:row))
          setDetail(current=>current?.activity.publicId===id?{...current,activity:{...current.activity,status:'published'}}:current)
          setDraft(null)
        }} key={detail.activity.publicId} api={api} activityId={detail.activity.publicId} canManage={canManage} canPublish={canPublish} canAssist={canReceiveTickets}/>}
        {!ticketCatalog && detail.activity.publicId && canReceiveTickets &&
          <a className="activity-reception-link" href={receptionLink(detail.activity.publicId)}>打开本场门票接待</a>}
        <div className="activity-operations-metrics"><span><strong>{detail.activity.occupiedSeats}</strong>已占名额</span><span><strong>{detail.activity.waitlistedSeats}</strong>候补人数</span><span><strong>{detail.activity.capacity}</strong>人数上限</span></div>
        {detail.activity.pointsReward > 0 && <p className="activity-operations-warning">历史活动配置了未版本化积分奖励，当前不会自动发放或对顾客展示；发布前必须改为0。</p>}
        {draft && canManage && <details className="activity-draft-editor" open={detail.activity.publicId === ''}><summary>{detail.activity.publicId === '' ? '填写活动草稿' : '编辑草稿'}（发布后修改需重新确认）</summary><form onSubmit={(event) => void saveDraft(event)}>
          <fieldset disabled={busy === 'draft' || createUncertain}><legend>活动与时间</legend>
            <label>活动名称<input required minLength={2} maxLength={120} value={draft.title} onChange={(event) => updateDraft('title', event.target.value)} /></label>
            {!draft.ticketOnly && <><label>活动类型<select value={draft.kind} onChange={(event) => updateDraft('kind', event.target.value)}><option value="member_night">会员音乐夜</option><option value="city_walk">城市漫步</option><option value="hike">徒步</option><option value="camping">露营</option><option value="music_picnic">音乐野餐</option><option value="proposal">求婚活动</option><option value="other">其他</option></select></label>
            <label className="wide">列表摘要<textarea rows={2} value={draft.summary} onChange={(event) => updateDraft('summary', event.target.value)} /></label></>}
            <label className="wide">活动详情<textarea rows={5} value={draft.activityDetails} onChange={(event) => updateDraft('activityDetails', event.target.value)} /></label>
            <label>开始时间<input type="datetime-local" required value={draft.startsAt} onInput={(event) => updateDraft('startsAt', event.currentTarget.value)} /></label>
            <label>结束时间<input type="datetime-local" required value={draft.endsAt} onInput={(event) => updateDraft('endsAt', event.currentTarget.value)} /></label>
            <label>集合地点<input value={draft.assemblyLocation} onChange={(event) => updateDraft('assemblyLocation', event.target.value)} /></label>
            <label>人数上限<NumberInputWithUnit required inputMode="numeric" min={1} max={1000} unit="人" value={draft.capacity} onChange={(event) => updateDraft('capacity', event.target.value)} /></label>
            <label className="wide">封面图片（可选）<input readOnly value={draft.coverUrl} placeholder="请通过下方图片库上传或选择（单张不超过 200KB）" /></label>
            <div className="wide"><MediaAssetPicker api={api} purpose="community_activity" value={draft.coverUrl} onChange={(coverUrl)=>updateDraft('coverUrl',coverUrl)} label="上传活动封面" /></div>
          </fieldset>
          {!draft.ticketOnly && <><fieldset disabled={busy === 'draft' || createUncertain}><legend>费用、权益和客群</legend>
            <label>计价方式<select value={draft.feeBasis} onChange={(event) => updateDraft('feeBasis', event.target.value)}><option value="per_registration">每次报名/每组</option><option value="per_person">每人</option></select></label>
            <label>预付方式<select value={draft.paymentMode} onChange={(event) => updateDraft('paymentMode', event.target.value as ActivityPaymentMode)}><option value="none">无需预付</option><option value="deposit_optional">订金可选</option><option value="deposit_required">必须付订金</option><option value="full_required">必须全额预付</option></select></label>
            <label>活动费用<NumberInputWithUnit inputMode="decimal" unit="元" value={draft.feeYuan} onChange={(event) => updateDraft('feeYuan', event.target.value)} /></label>
            <label>订金<NumberInputWithUnit inputMode="decimal" unit="元" value={draft.depositYuan} onChange={(event) => updateDraft('depositYuan', event.target.value)} /></label>
            <label>付款时限<NumberInputWithUnit inputMode="numeric" min={5} max={1440} unit="分钟" value={draft.paymentDeadlineMinutes} onChange={(event) => updateDraft('paymentDeadlineMinutes', event.target.value)} /></label>
            <label className="wide">付款说明<input value={draft.paymentRuleText} onChange={(event) => updateDraft('paymentRuleText', event.target.value)} /></label>
            <label>可见范围<select value={draft.visibility} onChange={(event) => updateDraft('visibility', event.target.value)}><option value="public">所有顾客</option><option value="member">所有会员</option><option value="segment">指定客群</option></select></label>
            <div className="activity-audience-options wide"><span>指定会员等级</span>{memberLevels.map(([code,label]) => <label key={code}><input type="checkbox" disabled={draft.visibility !== 'segment'} checked={draft.audienceMemberLevels.includes(code)} onChange={() => updateDraft('audienceMemberLevels', toggle(draft.audienceMemberLevels,code))} />{label}</label>)}</div>
            <div className="activity-audience-options wide"><span>指定会员阶段</span>{lifecycleStages.map(([code,label]) => <label key={code}><input type="checkbox" disabled={draft.visibility !== 'segment'} checked={draft.audienceLifecycleStages.includes(code)} onChange={() => updateDraft('audienceLifecycleStages', toggle(draft.audienceLifecycleStages,code))} />{label}</label>)}</div>
            <label className="wide">会员权益或赠送<textarea rows={3} value={draft.memberBenefitText} onChange={(event) => updateDraft('memberBenefitText', event.target.value)} placeholder="没有则留空；已配置内容会在顾客详情可见" /></label>
            <p className="wide activity-operations-warning">活动积分请在会员规则中设置；当前表单不发放积分。</p>
          </fieldset>
          <fieldset disabled={busy === 'draft' || createUncertain}><legend>活动套餐与加购</legend>
            <label className="wide activity-package-required"><input type="checkbox" checked={draft.packageSelectionRequired} onChange={(event) => updateDraft('packageSelectionRequired', event.target.checked)} />报名必须选择套餐</label>
            <p className="wide activity-operations-warning">新套餐按份固定价、固定菜量，价格已含所选入场权益。顾客可逐份购买，每份分别选人数与领餐号；旧套餐保留原计价和交付约定。</p>
            <label>餐饮核销开始（空为活动开始）<input type="datetime-local" value={draft.mealServiceStartsAt} onChange={event=>updateDraft('mealServiceStartsAt',event.target.value)}/></label>
            <label>餐饮核销结束（空为活动结束）<input type="datetime-local" value={draft.mealServiceEndsAt} onChange={event=>updateDraft('mealServiceEndsAt',event.target.value)}/></label>
            <label>加购截止（空为活动结束）<input type="datetime-local" value={draft.addonEndsAt} onChange={event=>updateDraft('addonEndsAt',event.target.value)}/></label>
            <div className="wide"><strong>活动允许单点的菜品</strong><p>仅勾选的菜品可作为本活动单点加购，同时遵守商品供应和持卡条件。</p>
              {productCatalogError&&<p role="alert">菜品目录读取失败，请重新打开活动后配置。</p>}
              <div className="activity-dish-options">{productCatalog.map(product=><label key={product.id}><input type="checkbox" checked={(draft.addonProductIds??[]).includes(product.id)} onChange={event=>updateDraft('addonProductIds',event.target.checked?[...(draft.addonProductIds??[]),product.id]:(draft.addonProductIds??[]).filter(id=>id!==product.id))}/>{product.name} · {product.station==='bar'?'吧台':'后厨'}</label>)}</div>
            </div>
            <div className="wide activity-package-editor-list">{draft.packages.map((activityPackage,index)=><article key={index} className="activity-package-editor">
              <header><strong>套餐 {index+1}</strong><button type="button" onClick={()=>removePackage(index)}>删除</button></header>
              <label>套餐名称<input required minLength={2} maxLength={120} value={activityPackage.name} onChange={(event)=>updatePackage(index,'name',event.target.value)} /></label>
              <label>{activityPackage.maxParticipants?'可售份数':'原套餐名额'}<NumberInputWithUnit inputMode="numeric" min={1} unit={activityPackage.maxParticipants?'份':'人'} value={activityPackage.capacity} onChange={(event)=>updatePackage(index,'capacity',event.target.value)} /></label>
              <label>{activityPackage.maxParticipants?'每份总价':'原加购价'}<NumberInputWithUnit inputMode="decimal" unit="元" value={activityPackage.feeYuan} onChange={(event)=>updatePackage(index,'feeYuan',event.target.value)} /></label>
              {activityPackage.maxParticipants?<>
                <label>每份最多参加<NumberInputWithUnit inputMode="numeric" min={1} max={50} unit="人" value={activityPackage.maxParticipants} onChange={event=>updatePackage(index,'maxParticipants',event.target.value)}/></label>
                <label><input type="checkbox" checked={activityPackage.includesAdmission} onChange={event=>updatePackage(index,'includesAdmission',event.target.checked)}/>本份包含入场</label>
                <label><input type="checkbox" checked={activityPackage.hasMeal} onChange={event=>{const hasMeal=event.target.checked;setDraft(current=>current?{...current,packages:current.packages.map((item,i)=>i===index?{...item,hasMeal,products:hasMeal?item.products:[],choiceGroups:hasMeal?item.choiceGroups:[]}:item)}:null)}}/>本份包含餐饮</label>
                {activityPackage.includesAdmission&&<label>已报名顾客纯加餐价（空为不开放）<NumberInputWithUnit inputMode="decimal" unit="元" value={activityPackage.mealOnlyFeeYuan} onChange={event=>updatePackage(index,'mealOnlyFeeYuan',event.target.value)}/></label>}
                <p className="wide">按份全额预付。填写人数不改变菜量；含入场时按人数上限预留名额。</p>
                {activityPackage.hasMeal&&<div className="wide"><strong>固定制作菜品与数量</strong><div className="activity-dish-options">{productCatalog.map(product=>{
                  const selected=(activityPackage.products??[]).find(item=>item.productId===product.id)
                  return <label key={product.id}><input type="checkbox" checked={!!selected} onChange={event=>updatePackage(index,'products',event.target.checked?[...(activityPackage.products??[]),{productId:product.id,quantity:1}]:(activityPackage.products??[]).filter(item=>item.productId!==product.id))}/>{product.name} · {product.station==='bar'?'吧台':'后厨'}
                    {selected&&<input aria-label={`${activityPackage.name||'套餐'} ${product.name} 固定份数`} type="number" min={1} max={100} step={1} value={selected.quantity} onChange={event=>updatePackage(index,'products',activityPackage.products.map(item=>item.productId===product.id?{...item,quantity:Number(event.target.value)}:item))}/>}</label>
                })}</div><small>菜品数量固定，不乘以到场人数。含餐但无制作菜品仍发餐号，不打印空制作单。</small></div>}
                {activityPackage.hasMeal&&<ActivityChoiceEditor value={activityPackage.choiceGroups??[]} catalog={productCatalog} onChange={value=>updatePackage(index,'choiceGroups',value)}/>}
              </>:<>
              <label>订金<NumberInputWithUnit inputMode="decimal" unit="元" value={activityPackage.depositYuan} onChange={(event)=>updatePackage(index,'depositYuan',event.target.value)} /></label>
              <label>计价方式<select value={activityPackage.feeBasis} onChange={(event)=>updatePackage(index,'feeBasis',event.target.value as PackageForm['feeBasis'])}><option value="per_registration">每次报名</option><option value="per_person">每人</option></select></label>
              <label>预付方式<select value={activityPackage.paymentMode} onChange={(event)=>updatePackage(index,'paymentMode',event.target.value as ActivityPaymentMode)}><option value="none">无需预付</option><option value="deposit_optional">订金可选</option><option value="deposit_required">必须付订金</option><option value="full_required">必须全额预付</option></select></label>
              </>}
              <label>付款时限<NumberInputWithUnit inputMode="numeric" min={5} max={1440} unit="分钟" value={activityPackage.paymentDeadlineMinutes} onChange={(event)=>updatePackage(index,'paymentDeadlineMinutes',event.target.value)} /></label>
              <label>每会员限购<NumberInputWithUnit inputMode="numeric" min={1} max={20} unit="份/会员" value={activityPackage.memberPurchaseLimit} onChange={(event)=>updatePackage(index,'memberPurchaseLimit',event.target.value)} /></label>
              <label>开售时间（可空）<input type="datetime-local" value={activityPackage.availableFrom} onChange={(event)=>updatePackage(index,'availableFrom',event.target.value)} /></label>
              <label>停售时间（可空）<input type="datetime-local" value={activityPackage.availableUntil} onChange={(event)=>updatePackage(index,'availableUntil',event.target.value)} /></label>
              <label className="wide">付款说明<input required value={activityPackage.paymentRuleText} onChange={(event)=>updatePackage(index,'paymentRuleText',event.target.value)} /></label>
              <label className="wide">套餐说明<textarea rows={2} value={activityPackage.description} onChange={(event)=>updatePackage(index,'description',event.target.value)} /></label>
              <label className="wide">包含内容（每行一项）<textarea rows={2} value={activityPackage.includedItems} onChange={(event)=>updatePackage(index,'includedItems',event.target.value)} /></label>
              <label className="wide">取用规则版本（可空）<input value={activityPackage.redemptionPolicyVersion} onChange={(event)=>updatePackage(index,'redemptionPolicyVersion',event.target.value)} /></label>
              <label className="wide">退款规则版本（可空）<input value={activityPackage.refundPolicyVersion} onChange={(event)=>updatePackage(index,'refundPolicyVersion',event.target.value)} /></label>
              <label className="wide">套餐图片地址（可空）<input value={activityPackage.imageUrl} placeholder="从站内图片库选择后的地址" onChange={(event)=>updatePackage(index,'imageUrl',event.target.value)} /></label>
              {!activityPackage.maxParticipants&&<PackageComponentSelector
                value={activityPackage.components}
                catalog={componentCatalog}
                state={componentCatalogState}
                onChange={(components) => updatePackage(index, 'components', components)}
              />}
            </article>)}</div>
            <button type="button" onClick={addPackage}>新增套餐</button>
          </fieldset>
          </>}
          <fieldset disabled={busy === 'draft' || createUncertain}><legend>退款、安全和参与承诺</legend>
            {!draft.ticketOnly && <><label>退款规则版本<input value={draft.refundPolicyVersion} onChange={(event) => updateDraft('refundPolicyVersion', event.target.value)} /></label>
            <label>安全规则版本<input value={draft.safetyPolicyVersion} onChange={(event) => updateDraft('safetyPolicyVersion', event.target.value)} /></label></>}
            <label className="wide">退款说明<textarea rows={3} value={draft.refundPolicySummary} onChange={(event) => updateDraft('refundPolicySummary', event.target.value)} /></label>
            <label className="wide">安全确认文案<textarea rows={2} value={draft.safetyAcknowledgementText} onChange={(event) => updateDraft('safetyAcknowledgementText', event.target.value)} /></label>
            <label className="wide">安全要求（每行一项）<textarea rows={4} value={draft.safetyRequirements} onChange={(event) => updateDraft('safetyRequirements', event.target.value)} /></label>
            {!draft.ticketOnly && <><label className="wide">费用包含（每行一项）<textarea rows={3} value={draft.includedItems} onChange={(event) => updateDraft('includedItems', event.target.value)} /></label>
            <label className="wide">参与条件（每行一项）<textarea rows={3} value={draft.participationRequirements} onChange={(event) => updateDraft('participationRequirements', event.target.value)} /></label></>}
            <label className="wide">联系与集合说明<textarea rows={3} value={draft.contactInstructions} onChange={(event) => updateDraft('contactInstructions', event.target.value)} /></label>
            <label className="wide">修改原因<input minLength={2} maxLength={500} required value={draft.reason} onChange={(event) => updateDraft('reason', event.target.value)} /></label>
          </fieldset>
          {creatingTickets && <fieldset disabled={!!busy || createUncertain}><legend>本场票档</legend>
            {(draft.ticketRows??[]).map((row,i)=>{
              const change=(patch:Partial<TicketRow>)=>updateDraft('ticketRows',draft.ticketRows!.map((item,j)=>i===j?{...item,...patch}:item))
              return <div className="ticket-draft-row" key={i}><label>桌区<select required value={row.areaId} onChange={e=>{const id=e.target.value;change({areaId:id,name:row.name || (ticketAreas.find(a=>a.id===id)?.name??'')+'整桌票'})}}>
                <option value="">选择桌区</option>{ticketAreas.map(a=><option key={a.id} value={a.id} disabled={draft.ticketRows?.some((other,j)=>i!==j && other.areaId===a.id)}>{a.name}</option>)}</select></label>
                <label>票名<input required maxLength={120} value={row.name} onChange={e=>change({name:e.target.value})}/></label>
                <label>每桌售价（元）<input required type="number" min=".01" step=".01" value={row.price} onChange={e=>change({price:e.target.value})}/></label>
                <label>每张赠分<input required type="number" min="0" step="1" value={row.points} onChange={e=>change({points:e.target.value})}/></label>
                <button type="button" onClick={()=>updateDraft('ticketRows',draft.ticketRows!.filter((_,j)=>i!==j))}>移除此档</button></div>
            })}
            {areasError && <button type="button" onClick={()=>setAreaRetry(v=>v+1)}>{areasError} · 重试</button>}
            <button type="button" disabled={!ticketAreas.length} onClick={()=>updateDraft('ticketRows',[...(draft.ticketRows??[]),{areaId:'',name:'',price:'',points:''}])}>添加桌区票档</button>
          </fieldset>}
          <button type="submit" disabled={busy === 'draft'}>{busy === 'draft' ? '保存中' : detail.activity.publicId === '' ? createUncertain ? '核对上次建立结果' : draft.ticketRows?.length?'提交本场票档复核':'建立草稿并读回' : '保存草稿并读回'}</button>
        </form></details>}
        {detail.activity.publicId !== '' && detail.activity.packages.length > 0 && <section className="activity-package-status-list"><header><div><strong>套餐状态</strong><small>暂停后停止新购买</small></div><span>{detail.activity.packages.length} 档</span></header>
          {detail.activity.packages.map((activityPackage) => <article key={activityPackage.publicId}>
            <div><strong>{activityPackage.name}</strong><small>{packageStatusLabel(activityPackage.status)} · {money(activityPackage.feeAmountMinor)}{activityPackage.maxParticipants?'每份':'加购'} · 每会员限购 {activityPackage.memberPurchaseLimit} 份</small><small>{activityPackage.maxParticipants?`${activityPackage.includesAdmission?`每份最多 ${activityPackage.maxParticipants} 人入场`:'纯加餐，不含入场'} · ${activityPackage.products.length} 项固定菜品`:activityPackage.components.length > 0 ? `库存履约：${activityPackage.components.length} 项物料，报名只暂留，实际交付才出库。` : '纯票务/非实物套餐：不产生库存暂留或扣减。'}</small></div>
            {canManage && ['published','paused'].includes(activityPackage.status) && <button type="button" disabled={busy===`package:${activityPackage.publicId}:${activityPackage.status === 'published' ? 'pause' : 'resume'}`} onClick={() => void setPackageAvailability(detail.activity,activityPackage)}>{activityPackage.status === 'published' ? '暂停套餐' : '恢复套餐'}</button>}
          </article>)}
        </section>}
        {detail.activity.publicId !== '' && <section className="activity-registration-roster"><header><div><strong>报名与候补名单</strong></div><span>{detail.registrations.length} 条</span></header>
          {canManage && detail.registrations.length > 0 && <label className="activity-operation-reason">办理原因<input minLength={2} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="办理取消、未到或退款时填写" /></label>}
          {canManage && detail.activity.waitlistedSeats > 0 && <button type="button" disabled={busy === 'waitlist-retry'} onClick={() => void retryWaitlistPromotion(detail.activity)}>重试系统候补任务</button>}
          {detail.registrations.length === 0 && <p className="activity-inline-empty">暂无报名</p>}
          {detail.activity.waitlistedSeats > 0 && <small>收费候补不预扣款。</small>}
          {detail.registrations.some(row => row.serviceVersion === 3) && <small>领牌和出餐在「扫码与套餐餐饮」办理。退款统一到“收银与退款 → 活动收银”核对原申请。</small>}
          {scanTarget.registration && <label><input type="checkbox" checked={scanOnly} onChange={event=>setScanOnly(event.target.checked)}/>仅显示本次扫码报名</label>}
          {scanOnly && !detail.registrations.some(item=>item.publicId===scanTarget.registration) && <p>当前活动未找到这条报名，请重新查询，或取消筛选查看完整名单。</p>}
          <div className="activity-registration-list">{detail.registrations.filter(item=>!scanOnly || item.publicId===scanTarget.registration).map((registration) => <article key={registration.publicId} className={`status-${registration.status}`}>
            {registration.publicId === scanTarget.registration && <strong>本次扫码会员的报名</strong>}
            <small>报名号：{registration.publicId}</small>
            <header><div><strong>{registration.customerLabel}</strong><small>{registration.partySize} 人 · {dateText(registration.registeredAt)}</small></div><em>{registrationStatusLabel(registration.status)}</em></header>
            <p>{paymentText(registration)}</p>
            <div className="activity-contact-line"><span>联系：{revealedContacts[registration.publicId]?.value ?? registration.maskedContact}</span>
              {revealedContacts[registration.publicId] && <small>{Math.max(0,Math.ceil((new Date(revealedContacts[registration.publicId]!.expiresAt).getTime()-contactClock)/1_000))} 秒后隐藏</small>}
              {canRevealContact && revealPurpose(registration)!==null && registration.maskedContact!=='已清除' && !revealedContacts[registration.publicId] && <button type="button" disabled={busy===`${registration.publicId}:contact`} onClick={()=>void revealContact(registration)}>{revealActionLabel(registration)} · 60秒</button>}
            </div>
            {registration.packageFulfillmentStatus === 'pending' && <p className="activity-package-fulfillment-state">套餐库存已暂留；{registration.status === 'checked_in' ? '请在实际交付时登记出库。' : '签到后将进入待交付。'}</p>}
            {registration.packageFulfillmentStatus === 'delivered' && <p className="activity-package-fulfillment-state">套餐已实际交付，库存流水已完成。</p>}
            {registration.refund && <p className="activity-refund-state">退款 {money(registration.refund.amountMinor)} · {refundStatusLabel(registration.refund.status)}</p>}

            <div className="activity-registration-actions">
              {canManage && registration.serviceVersion!==3 && registration.serviceVersion!==4 && registration.status === 'confirmed' && <><button type="button" onClick={() => void registrationAction(registration,'check-in')}><UserCheck size={16} />签到</button><button type="button" onClick={() => void registrationAction(registration,'no-show')}><XCircle size={16} />未到</button></>}
              {canManage && registration.serviceVersion!==3 && registration.serviceVersion!==4 && registration.status === 'checked_in' && registration.packageFulfillmentStatus === 'pending' && <button type="button" disabled={busy===`${registration.publicId}:fulfill-package`} onClick={() => void registrationAction(registration,'fulfill-package')}>登记套餐交付</button>}
              {canManage && ['reserved','payment_pending','confirmed','waitlisted'].includes(registration.status) && registration.paymentStatus !== 'paid' && registration.paidAmountMinor === 0 && <button type="button" onClick={() => void registrationAction(registration,'cancel')}>取消报名</button>}
              {registration.status === 'payment_pending' && registration.providerActionState && registration.paymentId && <button type="button" onClick={() => void queryPayment(registration)}>先查支付</button>}
              {registration.serviceVersion!==3 && registration.serviceVersion!==4 && canRequestRefund && registration.paymentStatus === 'paid' && registration.refund === null && <button type="button" onClick={() => void refundAction(registration,'request')}>店长发起退款取消</button>}
              {registration.serviceVersion!==3 && registration.serviceVersion!==4 && canApproveRefund && registration.refund?.status === 'requested' && <ActivityRefundReviewActions registrationPublicId={registration.publicId} canUseCashier={auth.permissions.includes('community.activity.cashier')} blockedReason={registration.refund.reviewBlockReason} busy={!!busy} onDecision={action=>void refundAction(registration,action)}/>}
              {registration.serviceVersion!==3 && registration.serviceVersion!==4 && canExecuteRefund && registration.refund?.status === 'approved' && <button type="button" onClick={() => void refundAction(registration,'execute')}>执行退款</button>}
              {registration.serviceVersion!==3 && registration.serviceVersion!==4 && canExecuteRefund && registration.refund?.status === 'processing' && <button type="button" onClick={() => void refundAction(registration,'query')}>查询渠道退款</button>}
            </div>
          </article>)}</div>
        </section>}
        {canManage && detail.activity.publicId !== '' && !['cancelled','completed'].includes(detail.activity.status) && <details className="activity-close-controls"><summary>结束或取消活动</summary><div>
          {detail.activity.registrationClosedAt?<p>已停止新报名和候补递补；原名单与收退款继续处理。</p>:<button type="button" disabled={!!busy||detail.activity.status==='draft'} onClick={()=>void stopRegistration(detail.activity)}>先停止新报名</button>}
          <label>活动结束原因<input value={reason} maxLength={500} onChange={event=>setReason(event.target.value)} /></label>
          <button type="button" disabled={!!busy} onClick={()=>void closeActivity(detail.activity,'completed')}>检查并结束活动</button>
          <button type="button" disabled={!!busy} onClick={()=>void closeActivity(detail.activity,'cancelled')}>取消活动</button>
          <p>待报名、待交付和收退款未处理时会说明原因；不会自动退款或删除历史。</p>
        </div></details>}
      </div>}
      {busy === 'detail' && <p>正在读取活动详情…</p>}
    </>}
  </section>
}

function draftFromActivity(activity: ActivityDetail): DraftForm {
  return {
    mealServiceStartsAt:activity.mealServiceStartsAt?localDateTime(activity.mealServiceStartsAt):'',
    mealServiceEndsAt:activity.mealServiceEndsAt?localDateTime(activity.mealServiceEndsAt):'',
    addonEndsAt:activity.addonEndsAt?localDateTime(activity.addonEndsAt):'',addonProductIds:activity.addonProductIds,
    kind: activity.kind, title: activity.title, summary: activity.summary, coverUrl: activity.coverUrl ?? '',
    startsAt: activity.ticketOnly?beijingDateTimeInput(activity.startsAt):localDateTime(activity.startsAt), endsAt: activity.ticketOnly?beijingDateTimeInput(activity.endsAt):localDateTime(activity.endsAt), ticketOnly:activity.ticketOnly,assemblyLocation: activity.assemblyLocation,
    capacity: String(activity.capacity), feeYuan: minorToYuan(activity.feeAmountMinor), depositYuan: minorToYuan(activity.depositAmountMinor),
    feeBasis: activity.feeBasis, paymentMode: activity.paymentMode, paymentDeadlineMinutes: String(activity.paymentDeadlineMinutes),
    paymentRuleText: activity.paymentRuleText, visibility: activity.visibility,
    audienceMemberLevels: activity.audienceMemberLevels, audienceLifecycleStages: activity.audienceLifecycleStages,
    safetyPolicyVersion: activity.safetyPolicyVersion ?? '', safetyAcknowledgementText: activity.safetyAcknowledgementText ?? '',
    safetyRequirements: activity.safetyRequirements.join('\n'), refundPolicyVersion: activity.refundPolicyVersion ?? '',
    refundPolicySummary: activity.refundPolicySummary ?? '', activityDetails: activity.activityDetails ?? '',
    includedItems: activity.includedItems.join('\n'), participationRequirements: activity.participationRequirements.join('\n'),
    contactInstructions: activity.contactInstructions ?? '', memberBenefitText: activity.memberBenefitText ?? '', reason: '',
    packageSelectionRequired: activity.packageSelectionRequired, packages: activity.packages.map(packageForm),
  }
}

function emptyDraft(): DraftForm {
  const startsAt = new Date(Date.now() + 24 * 60 * 60 * 1_000)
  startsAt.setMinutes(0, 0, 0)
  const endsAt = new Date(startsAt.getTime() + 3 * 60 * 60 * 1_000)
  return {
    mealServiceStartsAt:'',mealServiceEndsAt:'',addonEndsAt:'',addonProductIds:[],
    kind: 'member_night', title: '', summary: '', coverUrl: '',
    startsAt: localDateTime(startsAt.toISOString()), endsAt: localDateTime(endsAt.toISOString()),
    assemblyLocation: 'M-BOX陆家嘴店', capacity: '20', feeYuan: '0.00', depositYuan: '0.00',
    feeBasis: 'per_registration', paymentMode: 'none', paymentDeadlineMinutes: '15',
    paymentRuleText: '本活动无需预付，到店后按活动说明结算', visibility: 'public',
    audienceMemberLevels: [], audienceLifecycleStages: [], safetyPolicyVersion: 'activity-safety-v1',
    safetyAcknowledgementText: '我已阅读并同意本活动的安全与参与要求', safetyRequirements: '',
    refundPolicyVersion: 'activity-refund-v1', refundPolicySummary: '免费活动可在开始前取消',
    activityDetails: '', includedItems: '', participationRequirements: '',
    contactInstructions: '', memberBenefitText: '', reason: '', packageSelectionRequired: false, packages: [],
  }
}

function draftShell(draft: DraftForm): ActivityDetail {
  const startsAt = draft.startsAt?(draft.ticketOnly?beijingDateTimeIso(draft.startsAt):new Date(draft.startsAt).toISOString()):''
  const endsAt = draft.endsAt?(draft.ticketOnly?beijingDateTimeIso(draft.endsAt):new Date(draft.endsAt).toISOString()):''
  return {
    mealServiceStartsAt:null,mealServiceEndsAt:null,addonEndsAt:null,addonProductIds:[],
    publicId: '', title: '', status: 'draft', startsAt, endsAt,
    assemblyLocation: draft.assemblyLocation, capacity: Number(draft.capacity), occupiedSeats: 0,
    waitlistedSeats: 0, registrationCount: 0, paymentMode: draft.paymentMode,
    feeAmountMinor: 0, currency: 'CNY', kind: draft.kind, summary: '', coverUrl: null,
    depositAmountMinor: 0, feeBasis: 'per_registration', paymentDeadlineMinutes: 15,
    paymentRuleText: draft.paymentRuleText, pointsReward: 0, visibility: 'public',
    audienceMemberLevels: [], audienceLifecycleStages: [],
    safetyPolicyVersion: draft.safetyPolicyVersion,
    safetyAcknowledgementText: draft.safetyAcknowledgementText, safetyRequirements: [],
    refundPolicyVersion: draft.refundPolicyVersion, refundPolicySummary: draft.refundPolicySummary,
    activityDetails: null, includedItems: [], participationRequirements: [],
    contactInstructions: null, memberBenefitText: null, packageSelectionRequired: draft.packageSelectionRequired,
    packages: draft.packages.map((activityPackage, index) => packageShell(activityPackage, index)), updatedAt: new Date().toISOString(),
  }
}

function draftPayload(draft: DraftForm) {
  const visibility = draft.visibility
  return {
    mealServiceStartsAt:draft.mealServiceStartsAt?new Date(draft.mealServiceStartsAt).toISOString():null,
    mealServiceEndsAt:draft.mealServiceEndsAt?new Date(draft.mealServiceEndsAt).toISOString():null,
    addonEndsAt:draft.addonEndsAt?new Date(draft.addonEndsAt).toISOString():null,addonProductIds:draft.addonProductIds??[],
    ...(draft.ticketOnly?{ticketOnly:true}:{}),
    ...(draft.ticketOnly && draft.ticketRows?.length?{ticketRows:draft.ticketRows.map(row=>({areaId:row.areaId,name:row.name.trim(),priceMinor:yuanToMinor(row.price,'每桌售价'),giftPoints:integer(row.points,'赠分')}))}:{}),
    kind: draft.kind, title: draft.title.trim(), summary: draft.ticketOnly?draft.title.trim():draft.summary.trim(), coverUrl: draft.coverUrl.trim() || null,
    startsAt: draft.ticketOnly?beijingDateTimeIso(draft.startsAt):new Date(draft.startsAt).toISOString(), endsAt: draft.ticketOnly?beijingDateTimeIso(draft.endsAt):new Date(draft.endsAt).toISOString(),
    assemblyLocation: draft.assemblyLocation.trim(), capacity: integer(draft.capacity,'人数上限'),
    feeAmountMinor: yuanToMinor(draft.feeYuan,'活动费用'), depositAmountMinor: yuanToMinor(draft.depositYuan,'订金'),
    feeBasis: draft.feeBasis, paymentMode: draft.paymentMode,
    paymentDeadlineMinutes: integer(draft.paymentDeadlineMinutes,'付款时限'), paymentRuleText: draft.paymentRuleText.trim(),
    pointsReward: 0, visibility,
    audienceMemberLevels: visibility === 'segment' ? draft.audienceMemberLevels : [],
    audienceLifecycleStages: visibility === 'segment' ? draft.audienceLifecycleStages : [],
    safetyPolicyVersion: draft.safetyPolicyVersion.trim(), safetyAcknowledgementText: draft.safetyAcknowledgementText.trim(),
    safetyRequirements: lines(draft.safetyRequirements), refundPolicyVersion: draft.refundPolicyVersion.trim(),
    refundPolicySummary: draft.refundPolicySummary.trim(), activityDetails: draft.activityDetails.trim(),
    includedItems: lines(draft.includedItems), participationRequirements: lines(draft.participationRequirements),
    contactInstructions: draft.contactInstructions.trim(), memberBenefitText: draft.memberBenefitText.trim() || null,
    packageSelectionRequired: draft.packageSelectionRequired,
    packages: draft.packages.map((activityPackage, index) => ({
      maxParticipants:activityPackage.maxParticipants?integer(activityPackage.maxParticipants,'每份人数上限'):null,
      includesAdmission:activityPackage.includesAdmission??true,
      hasMeal:activityPackage.hasMeal??(activityPackage.products?.length>0),
      mealOnlyFeeAmountMinor:activityPackage.mealOnlyFeeYuan?yuanToMinor(activityPackage.mealOnlyFeeYuan,'纯加餐价'):null,
      products:activityPackage.products??[],choiceGroups:choiceGroupsPayload(activityPackage.choiceGroups??[]),
      name: activityPackage.name.trim(), description: activityPackage.description.trim(), imageUrl: activityPackage.imageUrl.trim() || null,
      includedItems: lines(activityPackage.includedItems), capacity: integer(activityPackage.capacity, '套餐名额'),
      memberPurchaseLimit: integer(activityPackage.memberPurchaseLimit, '每会员限购'),
      feeAmountMinor: yuanToMinor(activityPackage.feeYuan, '每份价格'), depositAmountMinor: activityPackage.maxParticipants?0:yuanToMinor(activityPackage.depositYuan, '套餐订金'),
      feeBasis: activityPackage.maxParticipants?'per_registration':activityPackage.feeBasis, paymentMode: activityPackage.maxParticipants?'full_required':activityPackage.paymentMode,
      paymentDeadlineMinutes: integer(activityPackage.paymentDeadlineMinutes, '套餐付款时限'),
      paymentRuleText: activityPackage.paymentRuleText.trim(), redemptionPolicyVersion: activityPackage.redemptionPolicyVersion.trim() || null,
      refundPolicyVersion: activityPackage.refundPolicyVersion.trim() || null, sortOrder: index,
      availableFrom: activityPackage.availableFrom ? new Date(activityPackage.availableFrom).toISOString() : null,
      availableUntil: activityPackage.availableUntil ? new Date(activityPackage.availableUntil).toISOString() : null,
      components: activityPackage.maxParticipants?[]:packageComponents(activityPackage.components),
    })),
    reason: draft.reason.trim(),
  }
}

function PackageComponentSelector({
  value,
  catalog,
  state,
  onChange,
}: {
  value: string
  catalog: readonly ActivityPackageComponentCatalogItem[]
  state: 'idle' | 'loading' | 'ready' | 'error'
  onChange(value: string): void
}) {
  const components = componentEditorLines(value)
  const update = (index: number, patch: Partial<PackageComponentEditorLine>) => {
    onChange(componentEditorText(components.map((component, currentIndex) => (
      currentIndex === index ? { ...component, ...patch } : component
    ))))
  }
  const add = () => {
    const first = catalog[0]
    if (!first) return
    onChange(componentEditorText([...components, {
      inventoryItemId: first.id, quantity: '1', perParticipant: true,
    }]))
  }
  return <div className="wide activity-package-component-selector">
    <header><strong>活动所需库存物料（选填）</strong><small>只列出启用物料；不显示库存数量、成本或供应商。留空即为纯票务/非实物套餐。</small></header>
    {components.length === 0 && <p>当前为纯票务/非实物套餐，不产生库存暂留或扣减。</p>}
    {components.map((component, index) => {
      const selected = catalog.find((item) => item.id === component.inventoryItemId)
      return <div className="activity-package-component-row" key={`${component.inventoryItemId}:${index}`}>
        <label>物料<select value={component.inventoryItemId} onChange={(event) => update(index, { inventoryItemId: event.target.value })}>
          {selected === undefined && <option value={component.inventoryItemId}>{component.inventoryItemId === '' ? '旧草稿物料无法识别，请重新选择' : `物料 ${component.inventoryItemId} 未在当前可用列表返回，请核对是否停用或访问范围变化` }</option>}
          {catalog.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.sku} · {inventoryUnitLabel(item.baseUnit)}</option>)}
        </select></label>
        <label>每份数量<NumberInputWithUnit inputMode="decimal" unit={inventoryUnitLabel(selected?.baseUnit ?? '')} value={component.quantity} onChange={(event) => update(index, { quantity: event.target.value })} /></label>
        <label>用量方式<select value={component.perParticipant ? 'per_person' : 'per_registration'} onChange={(event) => update(index, { perParticipant: event.target.value === 'per_person' })}><option value="per_person">每人</option><option value="per_registration">每次报名</option></select></label>
        <button type="button" onClick={() => onChange(componentEditorText(components.filter((_, currentIndex) => currentIndex !== index)))}>移除</button>
      </div>
    })}
    <div className="activity-package-component-selector-actions">
      <button type="button" disabled={state !== 'ready' || catalog.length === 0} onClick={add}>{state === 'loading' ? '正在读取物料…' : '添加库存物料'}</button>
      {state === 'error' && <small>物料目录暂时无法读取；现有选择会保留，稍后重新打开活动工作台再试。</small>}
      {state === 'ready' && catalog.length === 0 && <small>当前没有启用库存物料；可保留为纯票务套餐。</small>}
    </div>
  </div>
}

function activityList(value: unknown): ActivitySummary[] {
  if (!Array.isArray(value)) throw new Error('活动列表格式无法识别')
  return value.map(activitySummary)
}
function componentCatalogItems(value: unknown): ActivityPackageComponentCatalogItem[] {
  if (!Array.isArray(value)) throw new Error('套餐物料目录格式无法识别')
  return value.map((entry) => {
    const item = object(entry, '套餐物料目录项')
    return { id: string(item.id), sku: string(item.sku), name: string(item.name), baseUnit: string(item.baseUnit) }
  })
}
function operationsDetail(value: unknown): OperationsDetail {
  const record = object(value,'活动运营详情')
  if (!Array.isArray(record.registrations)) throw new Error('报名列表格式无法识别')
  return { activity: activityDetail(record.activity), registrations: record.registrations.map(registration) }
}
function activitySummary(value: unknown): ActivitySummary {
  const record = object(value,'活动摘要')
  return {
    ticketOnly:record.ticketOnly===true,registrationClosedAt: typeof record.registrationClosedAt==='string'?record.registrationClosedAt:null,
    publicId: string(record.publicId), title: string(record.title), status: activityStatus(record.status),
    startsAt: string(record.startsAt), endsAt: string(record.endsAt), assemblyLocation: string(record.assemblyLocation),
    capacity: number(record.capacity), occupiedSeats: number(record.occupiedSeats), waitlistedSeats: number(record.waitlistedSeats),
    registrationCount: number(record.registrationCount), paymentMode: paymentMode(record.paymentMode),
    feeAmountMinor: number(record.feeAmountMinor), currency: string(record.currency),
  }
}
function activityDetail(value: unknown): ActivityDetail {
  const record = object(value,'活动详情')
  const summary = activitySummary(value)
  return {
    mealServiceStartsAt:typeof record.mealServiceStartsAt==='string'?record.mealServiceStartsAt:null,
    mealServiceEndsAt:typeof record.mealServiceEndsAt==='string'?record.mealServiceEndsAt:null,
    addonEndsAt:typeof record.addonEndsAt==='string'?record.addonEndsAt:null,
    addonProductIds:Array.isArray(record.addonProductIds)?record.addonProductIds.filter((id):id is string=>typeof id==='string'):[],
    ...summary, kind: string(record.kind), summary: string(record.summary), coverUrl: nullableString(record.coverUrl),
    depositAmountMinor: number(record.depositAmountMinor), feeBasis: record.feeBasis === 'per_person' ? 'per_person' : 'per_registration',
    paymentDeadlineMinutes: number(record.paymentDeadlineMinutes), paymentRuleText: string(record.paymentRuleText),
    pointsReward: number(record.pointsReward), visibility: visibility(record.visibility),
    audienceMemberLevels: strings(record.audienceMemberLevels), audienceLifecycleStages: strings(record.audienceLifecycleStages),
    safetyPolicyVersion: nullableString(record.safetyPolicyVersion), safetyAcknowledgementText: nullableString(record.safetyAcknowledgementText),
    safetyRequirements: strings(record.safetyRequirements), refundPolicyVersion: nullableString(record.refundPolicyVersion),
    refundPolicySummary: nullableString(record.refundPolicySummary), activityDetails: nullableString(record.activityDetails),
    includedItems: strings(record.includedItems), participationRequirements: strings(record.participationRequirements),
    contactInstructions: nullableString(record.contactInstructions), memberBenefitText: nullableString(record.memberBenefitText),
    packageSelectionRequired: record.packageSelectionRequired === true,
    packages: Array.isArray(record.packages) ? record.packages.map(activityPackage) : [],
    updatedAt: string(record.updatedAt),ticketOnly:record.ticketOnly===true,
  }
}
function activityPackage(value: unknown): ActivityPackage {
  const record = object(value, '活动套餐')
  const components = Array.isArray(record.components) ? record.components.map((entry) => {
    const component = object(entry, '套餐物料')
    return { inventoryItemId: string(component.inventoryItemId), quantity: string(component.quantity), perParticipant: component.perParticipant === true }
  }) : []
  const status = string(record.status)
  if (!['draft','published','paused'].includes(status)) throw new Error('套餐状态无法识别')
  return {
    maxParticipants:typeof record.maxParticipants==='number'?record.maxParticipants:null,
    includesAdmission:record.includesAdmission!==false,hasMeal:record.hasMeal===true||(record.hasMeal===undefined&&Array.isArray(record.products)&&record.products.length>0),mealOnlyFeeAmountMinor:typeof record.mealOnlyFeeAmountMinor==='number'?record.mealOnlyFeeAmountMinor:null,
    choiceGroups:Array.isArray(record.choiceGroups)?record.choiceGroups.map(raw=>{const group=object(raw,'固定自选组');return {id:string(group.id),name:string(group.name),quantity:number(group.quantity),productIds:strings(group.productIds)}}):[],
    products:Array.isArray(record.products)?record.products.map(entry=>{const product=object(entry,'套餐菜品');return {productId:string(product.productId),quantity:number(product.quantity)}}):[],
    publicId: string(record.publicId), name: string(record.name), description: string(record.description), imageUrl: nullableString(record.imageUrl),
    includedItems: strings(record.includedItems), capacity: number(record.capacity), memberPurchaseLimit: number(record.memberPurchaseLimit),
    feeAmountMinor: number(record.feeAmountMinor), depositAmountMinor: number(record.depositAmountMinor),
    feeBasis: record.feeBasis === 'per_person' ? 'per_person' : 'per_registration', paymentMode: paymentMode(record.paymentMode),
    paymentDeadlineMinutes: number(record.paymentDeadlineMinutes), paymentRuleText: string(record.paymentRuleText),
    redemptionPolicyVersion: nullableString(record.redemptionPolicyVersion), refundPolicyVersion: nullableString(record.refundPolicyVersion),
    status: status as ActivityPackage['status'], sortOrder: number(record.sortOrder), availableFrom: nullableString(record.availableFrom),
    availableUntil: nullableString(record.availableUntil), components,
  }
}
function packageForm(activityPackage: ActivityPackage): PackageForm {
  return {
    maxParticipants:activityPackage.maxParticipants===null?'':String(activityPackage.maxParticipants),
    includesAdmission:activityPackage.includesAdmission,hasMeal:activityPackage.hasMeal,mealOnlyFeeYuan:activityPackage.mealOnlyFeeAmountMinor===null?'':minorToYuan(activityPackage.mealOnlyFeeAmountMinor),products:activityPackage.products,choiceGroups:activityPackage.choiceGroups??[],
    name: activityPackage.name, description: activityPackage.description, imageUrl: activityPackage.imageUrl ?? '', includedItems: activityPackage.includedItems.join('\n'),
    capacity: String(activityPackage.capacity), memberPurchaseLimit: String(activityPackage.memberPurchaseLimit),
    feeYuan: minorToYuan(activityPackage.feeAmountMinor), depositYuan: minorToYuan(activityPackage.depositAmountMinor),
    feeBasis: activityPackage.feeBasis, paymentMode: activityPackage.paymentMode, paymentDeadlineMinutes: String(activityPackage.paymentDeadlineMinutes),
    paymentRuleText: activityPackage.paymentRuleText, redemptionPolicyVersion: activityPackage.redemptionPolicyVersion ?? '', refundPolicyVersion: activityPackage.refundPolicyVersion ?? '',
    availableFrom: activityPackage.availableFrom ? localDateTime(activityPackage.availableFrom) : '', availableUntil: activityPackage.availableUntil ? localDateTime(activityPackage.availableUntil) : '',
    components: activityPackage.components.map((component) => `${component.inventoryItemId},${component.quantity},${component.perParticipant ? '每人' : '每次'}`).join('\n'),
  }
}
function emptyPackage(capacity: string): PackageForm {
  return {
    maxParticipants:'1',includesAdmission:true,hasMeal:true,mealOnlyFeeYuan:'',products:[],choiceGroups:[],
    name: '', description: '', imageUrl: '', includedItems: '', capacity, memberPurchaseLimit: '20', feeYuan: '0.00', depositYuan: '0.00',
    feeBasis: 'per_registration', paymentMode: 'full_required', paymentDeadlineMinutes: '15', paymentRuleText: '本套餐按份全额预付，菜量固定',
    redemptionPolicyVersion: '', refundPolicyVersion: '', availableFrom: '', availableUntil: '', components: '',
  }
}
function packageShell(activityPackage: PackageForm, index: number): ActivityPackage {
  return {
    maxParticipants:activityPackage.maxParticipants?Number(activityPackage.maxParticipants):null,
    includesAdmission:activityPackage.includesAdmission,hasMeal:activityPackage.hasMeal,mealOnlyFeeAmountMinor:null,products:activityPackage.products,choiceGroups:activityPackage.choiceGroups??[],
    publicId: `draft-package-${index}`, name: activityPackage.name, description: activityPackage.description, imageUrl: activityPackage.imageUrl || null,
    includedItems: lines(activityPackage.includedItems), capacity: Number(activityPackage.capacity) || 0, memberPurchaseLimit: Number(activityPackage.memberPurchaseLimit) || 1,
    feeAmountMinor: 0, depositAmountMinor: 0, feeBasis: activityPackage.feeBasis, paymentMode: activityPackage.paymentMode,
    paymentDeadlineMinutes: Number(activityPackage.paymentDeadlineMinutes) || 15, paymentRuleText: activityPackage.paymentRuleText,
    redemptionPolicyVersion: activityPackage.redemptionPolicyVersion || null, refundPolicyVersion: activityPackage.refundPolicyVersion || null,
    status: 'draft', sortOrder: index, availableFrom: activityPackage.availableFrom || null, availableUntil: activityPackage.availableUntil || null,
    components: packageComponents(activityPackage.components),
  }
}
function packageComponents(value: string): Array<{ inventoryItemId: string; quantity: string; perParticipant: boolean }> {
  return lines(value).map((line, index) => {
    const [inventoryItemId, quantity, basis = '每人'] = line.split(',').map((item) => item.trim())
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(inventoryItemId || '') || !/^\d+(?:\.\d{1,6})?$/.test(quantity || '') || Number(quantity) <= 0) {
      throw new Error(`套餐物料第${index + 1}项请选择物料，并填写正数用量`)
    }
    if (basis !== '每人' && basis !== '每次') throw new Error(`套餐物料第${index + 1}行最后一列只能是“每人”或“每次”`)
    return { inventoryItemId, quantity, perParticipant: basis === '每人' }
  })
}
type PackageComponentEditorLine = { inventoryItemId: string; quantity: string; perParticipant: boolean }
function componentEditorLines(value: string): PackageComponentEditorLine[] {
  return lines(value).map((line) => {
    const [inventoryItemId = '', quantity = '1', basis = '每人'] = line.split(',').map((item) => item.trim())
    return { inventoryItemId, quantity: quantity || '1', perParticipant: basis !== '每次' }
  })
}
function componentEditorText(components: readonly PackageComponentEditorLine[]): string {
  return components.map((component) => (
    `${component.inventoryItemId},${component.quantity},${component.perParticipant ? '每人' : '每次'}`
  )).join('\n')
}
function registration(value: unknown): Registration {
  const record = object(value,'报名')
  const refund = record.refund === null ? null : object(record.refund,'退款')
  return {
    publicId: string(record.publicId), customerLabel: string(record.customerLabel), memberLevel: nullableString(record.memberLevel),
    contactVersionPublicId:string(record.contactVersionPublicId),maskedContact:string(record.maskedContact),
    partySize: number(record.partySize), status: registrationStatus(record.status), paymentStatus: string(record.paymentStatus),
    paymentChoice: string(record.paymentChoice), requestedPaymentChoice: string(record.requestedPaymentChoice),
    requestedPaymentMethod: nullableString(record.requestedPaymentMethod),
    requestedAmountDueMinor: number(record.requestedAmountDueMinor), totalFeeAmountMinor: number(record.totalFeeAmountMinor),
    amountDueMinor: number(record.amountDueMinor), paidAmountMinor: number(record.paidAmountMinor), currency: string(record.currency),
    registeredAt: string(record.registeredAt), paymentDueAt: nullableString(record.paymentDueAt), checkedInAt: nullableString(record.checkedInAt),
    paymentId: nullableString(record.paymentId), authoritativePaymentStatus: nullableString(record.authoritativePaymentStatus),
    serviceVersion: record.serviceVersion===3?3:1,
    packageFulfillmentStatus: record.packageFulfillmentStatus === 'delivered' ? 'delivered' : record.packageFulfillmentStatus === 'pending' ? 'pending' : 'not_required',
    providerActionState: nullableString(record.providerActionState), refund: refund === null ? null : {
      id: string(refund.id), publicId: string(refund.publicId), status: string(refund.status), amountMinor: number(refund.amountMinor),
      approvedByEmployeeId: nullableString(refund.approvedByEmployeeId),
      reviewBlockReason: refund.reviewBlockReason===null?null:typeof refund.reviewBlockReason==='string'?refund.reviewBlockReason:'复核额度尚未读取，请刷新活动后核对。',
    },
  }
}
function object(value: unknown,label: string): Record<string,unknown> { if(typeof value!=='object'||value===null||Array.isArray(value)) throw new Error(`${label}格式无法识别`); return value as Record<string,unknown> }
function string(value: unknown): string { if(typeof value!=='string') throw new Error('文本格式无法识别'); return value }
function nullableString(value: unknown): string | null { if(value===null) return null; return string(value) }
function number(value: unknown): number { if(!Number.isSafeInteger(value)||(value as number)<0) throw new Error('数字格式无法识别'); return value as number }
function strings(value: unknown): string[] { if(!Array.isArray(value)||value.some((item)=>typeof item!=='string')) throw new Error('列表格式无法识别'); return [...value] }
function activityStatus(value: unknown): ActivityStatus { if(!['draft','published','full','cancelled','completed'].includes(String(value))) throw new Error('活动状态无法识别'); return value as ActivityStatus }
function registrationStatus(value: unknown): RegistrationStatus { if(!['reserved','payment_pending','confirmed','waitlisted','cancelled','checked_in','no_show','refunded'].includes(String(value))) throw new Error('报名状态无法识别'); return value as RegistrationStatus }
function paymentMode(value: unknown): ActivityPaymentMode { if(!['none','deposit_optional','deposit_required','full_required'].includes(String(value))) throw new Error('付款方式无法识别'); return value as ActivityPaymentMode }
function visibility(value: unknown): ActivityDetail['visibility'] { if(!['public','member','segment'].includes(String(value))) throw new Error('可见范围无法识别'); return value as ActivityDetail['visibility'] }
function integer(value: string,label: string) { if(!/^\d+$/.test(value)) throw new Error(`${label}必须是整数`); return Number(value) }
function yuanToMinor(value: string,label: string) { if(!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) throw new Error(`${label}格式不正确`); const amount=Math.round(Number(value)*100); if(!Number.isSafeInteger(amount)) throw new Error(`${label}超出范围`); return amount }
function minorToYuan(value: number) { return (value/100).toFixed(2) }
function lines(value: string) { return value.split(/\r?\n/).map((item)=>item.trim()).filter(Boolean) }
function toggle(values: string[],value: string) { return values.includes(value) ? values.filter((item)=>item!==value) : [...values,value] }
function localDateTime(value: string) { const date=new Date(value); const local=new Date(date.getTime()-date.getTimezoneOffset()*60_000); return local.toISOString().slice(0,16) }
function operationKey(scope: string) { return `${scope}-${crypto.randomUUID()}` }
function message(error: unknown,fallback: string) { return error instanceof Error ? error.message : fallback }
function money(value: number) { return `¥${(value/100).toFixed(2)}` }
function dateText(value: string) { if(!value)return '待选日期';return new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}) }
function statusLabel(value: ActivityStatus) { return ({draft:'草稿',published:'报名中',full:'已满',cancelled:'已取消',completed:'已结束'} as const)[value] }
function packageStatusLabel(value: ActivityPackage['status']) { return ({draft:'草稿',published:'上架中',paused:'已暂停'} as const)[value] }
function registrationStatusLabel(value: RegistrationStatus) { return ({reserved:'已预留',payment_pending:'待付款',confirmed:'已确认',waitlisted:'候补',cancelled:'已取消',checked_in:'已签到',no_show:'未到',refunded:'已退款'} as const)[value] }
function refundStatusLabel(value: string) { return ({requested:'待收银复核',approved:'待执行',rejected:'已驳回',processing:'渠道处理中',succeeded:'退款成功',failed:'退款失败'} as Record<string,string>)[value] ?? '状态待确认' }
function paymentText(value: Registration) { if(value.paymentStatus==='paid') return `已付 ${money(value.paidAmountMinor)} · 取消须走退款链`; if(value.paymentStatus==='pending') return `待付 ${money(value.amountDueMinor)} · ${value.providerActionState ? '渠道已受理或待查' : '尚未创建渠道动作'}`; if(value.status==='waitlisted') return value.requestedPaymentChoice==='none' ? '候补中 · 递补后无需预付' : `候补中 · 现在不预扣，递补后待付 ${money(value.requestedAmountDueMinor)}`; return value.totalFeeAmountMinor>0 ? `活动费用 ${money(value.totalFeeAmountMinor)} · 当前零付款` : '无需预付' }
function revealPurpose(value:Registration){return value.status==='waitlisted'?'waitlist_coordination':value.status==='payment_pending'?'payment_followup':['confirmed','checked_in'].includes(value.status)?'attendance_coordination':null}
function revealActionLabel(value:Registration){return value.status==='waitlisted'?'候补联系':value.status==='payment_pending'?'付款跟进':'签到联系'}

function choiceGroupsPayload(groups:ActivityPackageChoiceGroup[]):ActivityPackageChoiceGroup[]{
  if(groups.length>5)throw new Error('固定自选项最多5组');
  return groups.map(group=>{if(!group.name.trim()||!Number.isInteger(group.quantity)||group.quantity<1||group.quantity>100||group.productIds.length<2||group.productIds.length>8)throw new Error('请填写自选组名称、固定份数，并选择2至8个可选菜品');return {...group,name:group.name.trim()}})
}
function ActivityChoiceEditor({value,catalog,onChange}:{value:ActivityPackageChoiceGroup[];catalog:Array<{id:string;name:string;station:string}>;onChange(value:ActivityPackageChoiceGroup[]):void}){
 const update=(id:string,patch:Partial<ActivityPackageChoiceGroup>)=>onChange(value.map(group=>group.id===id?{...group,...patch}:group));
 return <div className="wide activity-package-component-selector"><header><strong>固定自选项（选填）</strong><small>顾客付款前每组选择一项，数量固定、不加价。</small></header>
  {value.map((group,index)=><fieldset key={group.id}><legend>自选组 {index+1}</legend>
   <label>自选组 {index+1} 名称<input required maxLength={40} value={group.name} placeholder="例如：饮品二选一" onChange={event=>update(group.id,{name:event.target.value})}/></label>
   <label>自选组 {index+1} 固定份数<input type="number" min={1} max={100} step={1} required value={group.quantity} onChange={event=>update(group.id,{quantity:Number(event.target.value)})}/></label>
   <div className="activity-dish-options">{catalog.map(product=><label key={product.id}><input type="checkbox" checked={group.productIds.includes(product.id)} disabled={!group.productIds.includes(product.id)&&group.productIds.length>=8} onChange={event=>update(group.id,{productIds:event.target.checked?[...group.productIds,product.id]:group.productIds.filter(id=>id!==product.id)})}/>{product.name}</label>)}</div>
   <small>已选择 {group.productIds.length} 项，需选2至8项。</small><button type="button" onClick={()=>onChange(value.filter(item=>item.id!==group.id))}>移除自选组 {index+1}</button>
  </fieldset>)}
  <button type="button" disabled={value.length>=5||catalog.length<2} onClick={()=>onChange([...value,{id:crypto.randomUUID(),name:'',quantity:1,productIds:[]}])}>添加固定自选组</button>
 </div>
}
