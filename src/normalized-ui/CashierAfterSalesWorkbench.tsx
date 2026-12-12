import { staffPaymentResult, watchStaffPaymentStatus } from './staff-actions/staff-payment-status'
import {providerLabel} from '../shared/payment-provider-label'
import {TicketReceiptButton} from './TicketReceiptButton'
import {TicketRefundReviewQueue} from './TicketRefundReviewQueue'
import {FailedRefundCheck,TicketRefundDesk} from './TicketRefundDesk'
import {SessionMoneySummary} from './SessionMoneySummary'
import {refundReviewBlockReason} from '../shared/refund-review-availability'
import {StaffTableCreditPanel} from './staff-actions/StaffTableCreditPanel'
import {CarryoverTabReviewPanel} from './CarryoverTabReviewPanel'
import {CarryoverFollowupPanel} from './CarryoverFollowupPanel'
import {beijingDisplayTime} from './beijing-display-time'
import {canRecordCarryoverFollowup} from '../shared/cashier-workbench-contracts'
import {CashierPageUpdateNotice} from './CashierPageUpdateNotice'
import {activityRefundCommand,pendingActivityRefund,type ActivityRefundRequestBody} from './activity-refund-recovery'
import {RefreshQueue} from './staff-actions/refresh-queue'
import {businessStatus} from '../shared/staff-business-labels'
import { useStaffViewState, staffLocationSearch } from './staff-view-state'
import {ItemAfterSalesPanel} from './ItemAfterSalesPanel'
import {PaymentFinanceReviewPanel} from './PaymentFinanceReviewPanel'
import {REFUND_PURPOSE_LABELS} from '../shared/refund-purpose'
import {CashierDaySummary} from './CashierDaySummary'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  CircleAlert,
  Clock3,
  LoaderCircle,
  ReceiptText,
  RefreshCcw,
  QrCode,
  ScanLine,
  Search,
  Send,
  X,
} from 'lucide-react'
import type {
  CashierWorkbenchPayment,
  CashierClosableUnpresentedPayment,
  CashierWorkbenchActivityRegistration,
  CashierWorkbenchOrder,
  CashierWorkbenchRefund,
  CashierWorkbenchKdsTask,
  CashierWorkbenchView,
} from '../shared/cashier-workbench-contracts'
import type { OnlinePaymentAction } from '../shared/online-payment-contracts'
import type {
  BusinessDayBlockerFact,
  BusinessDayClosureResult,
  BusinessDayNavigationContext,
} from '../shared/business-day-closure-contracts'
import { staffModuleForRoute } from '../shared/staff-module-access'
import { CustomerPaymentCodeScanner } from '../components/CustomerPaymentCodeScanner'
import { NormalizedApiClient, NormalizedApiError, type StaffAuthView } from '../normalized-api'
import { CashierMutationCoordinator } from './cashier-mutation'
import './cashier-after-sales-workbench.css'
import {OperatingHistoryPanel} from './OperatingHistoryPanel'

interface WorkbenchNotice {
  kind: 'success' | 'error' | 'attention'
  text: string
}
interface ActivityTodoSummary { pendingPayment: number; requestedRefund: number; processingRefund: number; asOf: string }

interface RefundDraft {
  purpose: import('../shared/refund-purpose').RefundPurpose
  paymentId: string
  reason: string
  amounts: Record<string, string>
  scope: 'whole' | 'partial'
}

interface CancellationDraft {
  orderId: string
  reasonCode: 'duplicate_order' | 'guest_left' | 'test_cleanup' | 'other'
  reasonNote: string
  confirmed: boolean
}

interface SettlementExceptionDraft {
  orderId: string
  reasonCode: 'manager_comp' | 'uncollectible' | 'test_cleanup'
  reasonNote: string
  confirmed: boolean
}

interface KdsCancellationDraft {
  taskId: string
  reasonNote: string
  confirmed: boolean
}

interface CashierOnlinePaymentInput {
  ticketDiningConfirmationId?:string
  carryoverCollection?: {basis: NonNullable<CashierWorkbenchOrder['carryoverReview']>['basis'];receivableMinor:number}
  expectedOutstandingMinor?:number
  amountMinor?:number
  orderId: string
  provider: 'postar' | 'simulation'
  method: 'native_qr' | 'auth_code'
  customerAuthCode?: string
}

function ExistingTabPoints({api}:{api:NormalizedApiClient}) {
  const [result,setResult]=useState(''),[busy,setBusy]=useState(false),[points,setPoints]=useState('')
  return <details className="cashier-tab-points"><summary>原挂桌单使用会员积分</summary><form onSubmit={async e=>{
    e.preventDefault()
    const form=e.currentTarget,fields=new FormData(form),button=(e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement
    const preview=button?.value==='maximum'
    if(!preview && !/^[1-9]\d*$/.test(points)){setResult('请填写本次使用的积分');return}
    setBusy(true)
    try{
      const response=await api.postEndpoint<{data:{maximumPoints:number;due:number}}>('/api/commerce/existing-tab-points',{
        orderNo:String(fields.get('orderNo')).trim(),memberNo:String(fields.get('memberNo')).trim(),points:preview?null:Number(points),requestKey:crypto.randomUUID()
      },{idempotencyKey:'tab-points-'+crypto.randomUUID()})
      if(preview)setPoints(String(response.data.maximumPoints))
      setResult(preview?'原单尚待支付 ¥'+(response.data.due/100).toFixed(2):'请购餐会员打开小程序点单页，核对原单后确认。')
    }catch(error){setResult(error instanceof Error?error.message:'请重新核对原账')}finally{setBusy(false)}
  }}><label>原挂桌单号<input name="orderNo" required onChange={()=>{setPoints('');setResult('')}}/></label>
    <label>购餐会员号<input name="memberNo" required onChange={()=>{setPoints('');setResult('')}}/></label>
    <label>使用积分<input inputMode="numeric" value={points} onChange={e=>setPoints(e.target.value)}/></label>
    <button disabled={busy} value="maximum">填入本单最多可用的积分</button><button disabled={busy} value="offer">发给会员核对</button>
    <p role="status">{result}</p></form></details>
}

const diningReviewLabels = {
  details_missing: '补款明细待核对',
  amount_changed: '补款金额已变化',
  awaiting_confirmation: '待顾客确认补款',
} as const
const cashierScopes = [
  ['workbench','收银待办'], ['unsettled','未结账款'], ['history','历史账单'],
] as const
type CashierScope = typeof cashierScopes[number][0]

export function CashierAfterSalesWorkbench({ api, auth, onLoginRequired, onNavigate, refreshToken }: {
  api: NormalizedApiClient
  auth: StaffAuthView
  onLoginRequired(): void
  onNavigate?(route: string, context?: BusinessDayNavigationContext): void
  refreshToken: number
}) {
  type Scope=CashierScope
  type Filters={query:string;fromDate:string;toDate:string;areaId:string;paymentState:'all'|'unpaid'|'processing'|'completed'|'refunded'}
  const [collectionScope,setCollectionScope]=useState<Scope>(()=>{
    const scope=new URLSearchParams(staffLocationSearch()).get('collectionScope')
    return scope==='history'||scope==='unsettled'?scope:'workbench'
  })
  const [debtPage,setDebtPage]=useState(0)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [message, setMessage] = useState<string | null>(null)
  const [view, setView] = useState<CashierWorkbenchView | null>(null)
  const [loadedScope,setLoadedScope] = useState<CashierScope|null>(null)
  const pendingScopeScroll=useRef<CashierScope|null>(null)
  useEffect(()=>{
    if(loadedScope!==collectionScope||pendingScopeScroll.current!==collectionScope)return
    const frame=requestAnimationFrame(()=>{
      pendingScopeScroll.current=null
      window.scrollTo({top:0,behavior:'instant'})
    })
    return()=>cancelAnimationFrame(frame)
  },[collectionScope,loadedScope])
  const [lastReadAt,setLastReadAt] = useState<Date | null>(null)
  const [activitySummary, setActivitySummary] = useState<ActivityTodoSummary | null>()
  const requestedActivityFilter = new URLSearchParams(staffLocationSearch()).get('activityFilter')
  const activityFilter = ['unpaid', 'requested', 'processing'].includes(requestedActivityFilter ?? '') ? requestedActivityFilter! : 'all'
  const filterKey=`cashier:${staffLocationSearch()}:scope-filters`
  const empty:Filters={query:'',fromDate:'',toDate:'',areaId:'all',paymentState:'all'}
  const [filters,setFilters]=useStaffViewState<Partial<Record<Scope,Filters>>>(filterKey,()=>({
    [collectionScope]:{...empty,query:new URLSearchParams(staffLocationSearch()).get('query') ?? ''},
  }))
  const {query,fromDate,toDate,areaId,paymentState}=filters[collectionScope] ?? empty
  const updateFilters=(patch:Partial<Filters>,scope=collectionScope)=>setFilters(current=>({
    ...current,[scope]:{...empty,...current[scope],...patch},
  }))
  const setQuery=(value:string)=>updateFilters({query:value})
  const setAreaId=(value:string)=>updateFilters({areaId:value})
  const setPaymentState=(value:Filters['paymentState'])=>updateFilters({paymentState:value})
  const setFromDate=(value:string)=>updateFilters({fromDate:value})
  const setToDate=(value:string)=>updateFilters({toDate:value})
  const [areaOptions, setAreaOptions] = useState<Array<{ id: string; name: string }>>([])
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [notice, setNotice] = useState<WorkbenchNotice | null>(null)
  const [businessDayClosure, setBusinessDayClosure] = useState<BusinessDayClosureResult | null>(null)
  const noticeRef = useRef<HTMLDivElement | null>(null)
  const mutationCoordinator = useRef(new CashierMutationCoordinator())

  const summaryQueue = useMemo(() => new RefreshQueue(async signal => {
    setActivitySummary(current => current === null ? undefined : current)
    try {
      const { data } = await api.getEndpoint<{ data: { activities: Omit<ActivityTodoSummary, 'asOf'>; asOf: string } }>(
        '/api/payments/workbench/todo-summary', { signal })
      if (signal.aborted) return
      const counts = data.activities
      if (!counts || ![counts.pendingPayment, counts.requestedRefund, counts.processingRefund]
        .every(value => Number.isSafeInteger(value) && value >= 0) || typeof data.asOf !== 'string') throw new Error('活动汇总不完整')
      setActivitySummary({ ...counts, asOf: data.asOf })
    } catch (error) {
      if (signal.aborted) return
      setActivitySummary(null)
      if (error instanceof NormalizedApiError && error.recovery === 'login') onLoginRequired()
    }
  }), [api, onLoginRequired])
  useEffect(() => {
    if (collectionScope !== 'workbench') return
    void summaryQueue.request()
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') void summaryQueue.request()
    }
    const afterSalesChanged = () => {
      if (document.visibilityState === 'visible') void summaryQueue.request(true)
    }
    const timer = window.setInterval(refreshVisible, 15_000)
    document.addEventListener('visibilitychange', refreshVisible)
    window.addEventListener('mbox:after-sales-changed', afterSalesChanged)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshVisible)
      window.removeEventListener('mbox:after-sales-changed', afterSalesChanged)
      summaryQueue.cancel()
    }
  }, [summaryQueue, refreshToken, collectionScope])
  const read = useCallback(async (signal: AbortSignal) => {
    const searchQuery = query
    try {
      // Details are capped at 100; activity totals use the separate complete-scope read.
      const search = new URLSearchParams({ limit: '100',collectionScope,page:String(debtPage) })
      if(fromDate)search.set('fromDate',fromDate)
      if(toDate)search.set('toDate',toDate)
      if(collectionScope==='history'&&!fromDate&&!toDate&&!searchQuery.trim())search.set('currentDayOnly','true')
      if (searchQuery.trim()) search.set('query', searchQuery.trim())
      if (areaId !== 'all') search.set('areaId', areaId)
      if (paymentState !== 'all') search.set('paymentState', paymentState)
      if (activityFilter !== 'all') search.set('activityFilter', activityFilter)
      const response = await api.getEndpoint<{ data: CashierWorkbenchView }>(
        `/api/payments/workbench?${search.toString()}`, {signal},
      )
      if(signal.aborted)return
      const pagination = response.data.pagination
      if (debtPage > 0 && pagination && debtPage * pagination.pageSize >= pagination.totalCount) {
        setDebtPage(Math.max(0, Math.ceil(pagination.totalCount / pagination.pageSize) - 1))
        return
      }
      setMessage(null)
      setView(response.data)
      setLoadedScope(collectionScope)
      setLastReadAt(new Date())
      setAreaOptions((current) => {
        const next = new Map(current.map((area) => [area.id, area.name]))
        for (const order of response.data.orders) {
          if (order.areaId && order.areaName) next.set(order.areaId, order.areaName)
        }
        return [...next.entries()].map(([id, name]) => ({ id, name }))
      })
      setPhase('ready')
    } catch (error) {
      if(signal.aborted)return
      if (error instanceof NormalizedApiError && error.recovery === 'login') {
        onLoginRequired()
        throw error
      }
      setMessage(error instanceof Error ? error.message : '收银订单暂时无法读取')
      setPhase('error')
      throw error
    }
  }, [api, areaId, onLoginRequired, paymentState, query, activityFilter,collectionScope,debtPage,fromDate,toDate])
  const refreshQueue = useMemo(() => new RefreshQueue(read), [read])
  const activeRefreshQueue=useRef<RefreshQueue|null>(refreshQueue)
  activeRefreshQueue.current=refreshQueue
  useEffect(() => () => {refreshQueue.cancel();if(activeRefreshQueue.current===refreshQueue)activeRefreshQueue.current=null}, [refreshQueue])
  const load = useCallback(async (_searchQuery: string, quiet = false) => {
    if (!quiet) { setPhase('loading'); setMessage(null) }
    await refreshQueue.request(!quiet).catch(() => { /* read already displays the error */ })
  }, [refreshQueue])

  useEffect(() => { void load(query) }, [load, query, refreshToken])
  useEffect(() => {
    if (phase === 'loading' || collectionScope === 'history') return
    const refresh = () => {
      if (document.visibilityState === 'visible' && busyKey === null) void load(query, true)
    }
    const changed = () => {
      if (document.visibilityState === 'visible' && busyKey === null) void refreshQueue.request(true).catch(() => { /* read already displays the error */ })
    }
    const timer = globalThis.setInterval(refresh, 15_000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('mbox:after-sales-changed',changed)
    return () => {
      globalThis.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('mbox:after-sales-changed',changed)
    }
  }, [busyKey, load, phase, query, refreshQueue, collectionScope])
  useEffect(() => {
    if (notice === null) return
    noticeRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [notice])

  const mutate = useCallback(async (
    key: string,
    endpoint: string,
    body: unknown,
    successMessage: string,
  ): Promise<boolean> => {
    setBusyKey(key)
    setNotice(null)
    try {
      let result:unknown
      if(key.startsWith('activity-refund-request-')){
        const command=activityRefundCommand(auth.employee.id,key.slice('activity-refund-request-'.length),
          (original,idempotencyKey)=>api.postEndpoint(endpoint,original,{idempotencyKey}))
        result=await command.submit(body as ActivityRefundRequestBody)
        await command.refresh(async()=>{
          if(activeRefreshQueue.current!==refreshQueue)throw new Error('已切换收银查询，请回原订单恢复核对')
          await refreshQueue.requestConfirmed()
          if(activeRefreshQueue.current!==refreshQueue)throw new Error('已切换收银查询，请回原订单恢复核对')
        })
      }else{
        result=await mutationCoordinator.current.execute(key, body,
          async attempt => {
            try { return await api.postEndpoint(endpoint, attempt.body, { idempotencyKey: attempt.idempotencyKey }) }
            catch (error) {
              if(key.startsWith('package-refund-retry-') && error instanceof NormalizedApiError && error.code==='PACKAGE_RETRY_STATE'){
                mutationCoordinator.current.complete(attempt.signature)
                await refreshQueue.requestConfirmed()
              }

              throw error
            }
          },
          () => refreshQueue.requestConfirmed())
      }
      void summaryQueue.request(true)
      setNotice({ kind: 'success', text: key.startsWith('payment-provider-query-')
        ? paymentQueryNotice(result, successMessage) : successMessage })
      return true
    } catch (error) {
      if (error instanceof NormalizedApiError && error.recovery === 'login') {
        onLoginRequired()
        return false
      }
      setNotice({
        kind: 'error',
        text: error instanceof NormalizedApiError && error.code==='ACTIVITY_ARRIVAL_CHANGED' ? error.message
          : `${error instanceof Error ? error.message : '操作结果暂未确认'}；请核对原记录，重试将沿用原请求。`,
      })
      return false
    } finally {
      setBusyKey(null)
    }
  }, [api, auth.employee.id, onLoginRequired, refreshQueue, summaryQueue])

  const closePendingBusinessDays = useCallback(async () => {
    const key = 'business-day-close-pending'
    setBusyKey(key)
    setNotice(null)
    try {
      const result = await mutationCoordinator.current.execute(key, {},
        attempt => api.postEndpoint<BusinessDayClosureResult>(
          '/api/business-days/close-pending', attempt.body, { idempotencyKey: attempt.idempotencyKey }),
        () => refreshQueue.requestConfirmed())
      void summaryQueue.request(true)
      setBusinessDayClosure(result)
      setNotice({
        kind: result.blockedTableSessionCount === 0 ? 'success' : 'error',
        text: result.businessDays.length === 0
          ? '没有等待结束的上一营业日。'
          : result.blockedTableSessionCount === 0
            ? `已结束${result.closedBusinessDayCount}个营业日，并安全关闭${result.closedTableSessionCount}桌。`
            : `已安全关闭${result.closedTableSessionCount}桌；仍有${result.blockedTableSessionCount}桌需先处理。`,
      })
    } catch (error) {
      if (error instanceof NormalizedApiError && error.recovery === 'login') {
        onLoginRequired()
        return
      }
      setNotice({
        kind: 'error',
        text: `${error instanceof Error ? error.message : '营业日关闭结果暂未确认'}；请核对原记录后重试。`,
      })
    } finally {
      setBusyKey(null)
    }
  }, [api, onLoginRequired, refreshQueue, summaryQueue])

  const [pendingBarcode, setPendingBarcode] = useState<string | null>(null)
  useEffect(() => {
    if (!pendingBarcode) return
    return watchStaffPaymentStatus(async signal => {
      const { data } = await api.getEndpoint<{ data: { id: string; status: string } }>(
        `/api/payments/${encodeURIComponent(pendingBarcode)}/status`, { signal })
      if (data.id !== pendingBarcode) return 'pending'
      return data.status === 'succeeded' || data.status === 'failed' || data.status === 'closed' ? data.status : 'pending'
    }, status => {
      setPendingBarcode(null)
      setNotice(status === 'succeeded' ? { kind: 'success', text: '本笔已确认到账。' } : { kind: 'error', text: '原付款未成功，请核对原单。' })
      void refreshQueue.request(true)
      void summaryQueue.request(true)
    }, true)
  }, [api, pendingBarcode, refreshQueue, summaryQueue])

  const createOnlinePayment = useCallback(async (
    input: Readonly<CashierOnlinePaymentInput>,
  ): Promise<OnlinePaymentAction | null> => {
    const key = `cashier-online-payment-${input.method}-${input.orderId}`
    setBusyKey(key)
    setNotice(null)
    let receipt: WorkbenchNotice | undefined
    try {
      const result = await mutationCoordinator.current.execute(key, input,
        async attempt => {
          const payment = await api.postEndpoint<{ providerAction: OnlinePaymentAction }>(
            '/api/payments', attempt.body, { idempotencyKey: attempt.idempotencyKey })
          const terminal = staffPaymentResult(payment.providerAction)
          if (terminal) {
            receipt = { kind: terminal.status === 'succeeded' ? 'success' : 'error', text: terminal.message }
            setNotice(receipt)
          }
          return payment
        },
        () => refreshQueue.requestConfirmed())
      void summaryQueue.request(true)
      const terminal = staffPaymentResult(result.providerAction)
      setPendingBarcode(input.method === 'auth_code' && !terminal && result.providerAction.status !== 'failed'
        ? result.providerAction.paymentId : null)
      setNotice({
        kind: receipt?.kind ?? (result.providerAction.status === 'failed' ? 'error' : result.providerAction.status === 'unknown' ? 'attention' : 'success'),
        text: terminal?.message ?? (result.providerAction.status === 'unknown' ? '正在核对原付款，请勿重复收款。' : result.providerAction.status === 'failed'
          ? '付款没有发起成功，请核对渠道或改用其他收款方式。'
          : input.method === 'native_qr'
            ? '付款二维码已生成，到账前请勿重复收款。'
            : '顾客付款码已受理，到账结果以支付渠道回传为准。'),
      })
      return result.providerAction
    } catch (error) {
      if (error instanceof NormalizedApiError && error.recovery === 'login') {
        onLoginRequired()
        return null
      }
      if (receipt) {
        setNotice({kind: 'attention', text: `${receipt.text}。账单刷新失败，请重新读取原单。`})
        return null
      }
      setNotice({ kind: 'error', text: `${error instanceof Error ? error.message : '收款结果暂未确认'}；请先核对原付款，重试将沿用原请求。` })
      return null
    } finally {
      setBusyKey(null)
    }
  }, [api, onLoginRequired, refreshQueue, summaryQueue])

  const [ticketLookup,setTicketLookup]=useState('')
  const [ticketSearchRevision,setTicketSearchRevision]=useState(0)
  const [handoffs,setHandoffs]=useState<{ticket:string;ticketNo:string;caseId:string;step:string;orderNo:string|null;amount:string|null}[]>([])
  const [handoffError,setHandoffError]=useState(false)
  const mayReadHandoffs=auth.permissions.some(p=>['refund.request','refund.approve','community.activity.cashier','payment.collect.all_tables'].includes(p))
  useEffect(()=>{
    if(!mayReadHandoffs || collectionScope!=='workbench')return
    let active=true,running=false
    const read=async()=>{
      if(running)return
      running=true
      try{
        const r=await api.getEndpoint<{data:typeof handoffs}>('/api/staff/activity-operations/ticket-dining-handoffs')
        if(!Array.isArray(r.data))throw new Error('门票补款待办格式异常')
        if(active){setHandoffs(r.data);setHandoffError(false)}
      }catch{if(active){setHandoffs([]);setHandoffError(true)}}finally{running=false}
    }
    void read();const timer=window.setInterval(()=>void read(),20000)
    return ()=>{active=false;window.clearInterval(timer)}
  },[api,auth.employee.id,collectionScope,mayReadHandoffs])
  const financePanel=auth.permissions.includes('reconciliation.view')?<PaymentFinanceReviewPanel api={api} canManage={auth.permissions.includes('reconciliation.manage')}/>:null
  const lookupResultReady=view?.query.toLowerCase()===ticketLookup.toLowerCase()
  const waitingForTicketSearch=/^[a-z][0-9]{6}$/i.test(ticketLookup) && auth.permissions.includes('community.activity.cashier') && !lookupResultReady
  const packageMatch=ticketLookup && lookupResultReady && view
    ? view.activityRegistrations?.find(row=>row.ticketNo?.toLowerCase()===ticketLookup.toLowerCase()) : null
  const hasPendingRetry=packageMatch?.compensationRetries?.some(isUnresolvedChannelRetry)
  const packageReturned=packageMatch?.status==='refunded'
  const returnedPayment=packageReturned && packageMatch?.payment?.status==='refunded' ? packageMatch.payment : null
  const compensationTerms=packageMatch?.serviceRefundDisposition==='retain_fulfillment' ? '按原约定继续履约'
    : packageMatch?.serviceRefundDisposition==='stop_unstarted' ? '停止尚未制作部分' : null
  const refundedAmount=returnedPayment?.amountMinor ?? packageMatch?.compensationMinor ?? (packageMatch?.refundHold && !compensationTerms && !packageReturned ? 0 : null)
  const ticketLookupPanel = packageMatch
    ? <section className="ticket-refund-desk" aria-label="含入场套餐查询结果">
      <div className="ticket-refund-heading"><h3>含入场套餐</h3></div>
      <div className="ticket-refund-summary"><div className="ticket-refund-identity"><div><span>票号</span><strong className="ticket-refund-serial">{packageMatch.ticketNo}</strong></div>
        <b className="ticket-refund-position">{packageReturned ? '整份已退款' : hasPendingRetry ? '重试待核对' : packageMatch.refundHold?.failedMinor ? '退款待核对' : packageMatch.refundHold ? '退款办理中' : compensationTerms ? '已补偿退款' : paymentStatusLabel(packageMatch.paymentStatus)}</b></div>
        <div className="ticket-refund-terms"><b>{packageMatch.activityTitle}</b><span>报名编号 {packageMatch.publicId}</span></div>
        {compensationTerms && <div className="ticket-refund-receipt"><strong>{compensationTerms}</strong>{packageMatch.serviceRefundDisposition==='retain_fulfillment' && <span>到店后由工作人员引导入座</span>}</div>}
        {packageReturned && <div className="ticket-refund-receipt"><strong>本单已退订</strong></div>}
        <dl className="ticket-refund-money"><div><dt>{packageReturned || compensationTerms ? '原单实付' : '本单实付'}</dt><dd><small>¥</small>{formatAmount(packageMatch.paidAmountMinor)}</dd></div>
          <div><dt>报名人数</dt><dd>{packageMatch.partySize} 人</dd></div></dl>
        {refundedAmount!=null && packageMatch.payment && <dl className="ticket-refund-money"><div><dt>已退金额</dt><dd><small>¥</small>{formatAmount(refundedAmount)}</dd></div>
          <div><dt>{hasPendingRetry?'当前可再申请':packageMatch.refundHold?'可退余额（暂停申请）':'原单剩余可退'}</dt><dd><small>¥</small>{formatAmount(hasPendingRetry ? 0 : packageMatch.payment.remainingRefundableMinor)}</dd></div></dl>}
        {(packageReturned || compensationTerms) && (refundedAmount==null || !packageMatch.payment) && <p>退款金额待核对</p>}</div>
      <PackageRefundHistory key={packageMatch.id} registration={packageMatch} auth={auth} busyKey={phase==='ready'?busyKey:'awaiting-fresh-read'} onMutation={mutate}/>
      </section>
    : ticketLookup && !waitingForTicketSearch && auth.permissions.some(p => p === 'refund.request' || p === 'refund.approve')
    ? <TicketRefundDesk key={ticketLookup} api={api} auth={auth} reference={ticketLookup} searchRevision={ticketSearchRevision} onClose={() => setTicketLookup('')}/>
    : null
  const activeView=loadedScope===collectionScope?view:null
  const pagination = activeView?.pagination
  const pageCount = pagination ? Math.ceil(pagination.totalCount / pagination.pageSize) : 0
  const pagingBusy = busyKey !== null || phase !== 'ready' || pagination?.page !== debtPage
  const dateRange=collectionScope==='workbench'?null:<div className="cashier-date-range" role="group" aria-label="账款日期范围">
    <label className="cashier-field"><span>起始营业日</span><input type="date" value={fromDate} onChange={event=>{setFromDate(event.target.value);setDebtPage(0)}}/></label>
    <label className="cashier-field"><span>结束营业日</span><input type="date" value={toDate} onChange={event=>{setToDate(event.target.value);setDebtPage(0)}}/></label>
  </div>
  return <><nav className="cashier-action-row cashier-scope-tabs" aria-label="账款范围">{cashierScopes.map(([scope,label])=><button key={scope} type="button" aria-pressed={collectionScope===scope} disabled={busyKey!==null} onClick={()=>{
    if(scope===collectionScope)return
    pendingScopeScroll.current=scope
    setPhase('loading');setCollectionScope(scope);setDebtPage(0);setTicketLookup('')
  }}>{label}</button>)}</nav>
    {activeView?.selectedTable && activeView.query===query.trim()
      && <section aria-label="查询桌次实收"><b>{activeView.selectedTable.tableCode} · 当前桌次（{activeView.selectedTable.businessDate}）</b><SessionMoneySummary money={activeView.selectedTable.money}/>
        {phase==='error'&&<strong role="status">当前结果待核对。上次读取 {lastReadAt?.toLocaleTimeString('zh-CN',{hour12:false})}，请先查原付款。</strong>}</section>}
    <CashierPageUpdateNotice blocked={busyKey!==null||mutationCoordinator.current.hasPending()}/>
    {collectionScope==='workbench' && mayReadHandoffs && (handoffError?<p role="status">门票补款待办读取失败，正在重试。</p>:handoffs.map(row=>Object.hasOwn(diningReviewLabels,row.step)?
      <div className="cashier-review-handoff" key={row.caseId+row.orderNo}><strong>{diningReviewLabels[row.step as keyof typeof diningReviewLabels]} · 暂停收款</strong>
        {row.orderNo && <span>原餐单 {row.orderNo}</span>}
        {auth.permissions.some(p=>p==='refund.request'||p==='refund.approve') && <button onClick={()=>setTicketLookup(row.ticket)}>查看原票</button>}</div>
      :row.step==='collect'||row.step==='check_receipt'?
      <button key={row.caseId+row.orderNo} onClick={()=>{setDebtPage(0);updateFilters({...empty,query:row.orderNo!},'history');setCollectionScope('history')}}><strong className={row.step==='collect'?'cashier-ticket-supplement':undefined}>{row.step==='collect'?'顾客待补收':'原补款待查账'} ¥{(Number(row.amount)/100).toFixed(2)}</strong>{row.step==='check_receipt'?' · 请先核对原回执':''} · 原餐单 {row.orderNo}</button>:
      auth.permissions.some(p=>p==='refund.request'||p==='refund.approve') && <button key={row.caseId} onClick={()=>setTicketLookup(row.ticket)}>{row.step==='issue'?'自动送审待核对':'补款已收齐，核定原案票款'} · 原票 {row.ticketNo}</button>))}
    {collectionScope==='workbench' && auth.permissions.includes('refund.approve') && activeView && <TicketRefundReviewQueue key={'ticket-review-'+auth.employee.id} api={api} employeeId={auth.employee.id} actions={activeView.actions} busy={busyKey!==null} onOpenTicket={setTicketLookup} onMutation={mutate}/>}
    {!view && ticketLookupPanel}

    {!view&&<CashierReadState phase={phase} message={message} onReload={()=>{void load(query);void summaryQueue.request(true)}}/>}

    {view&&<CashierAfterSalesWorkbenchView
      appliedQuery={query}
      initialExpandedOrderId={new URLSearchParams(staffLocationSearch()).get('orderId')}
    auth={auth}
    view={activeView}
    phase={!activeView&&phase==='ready'?'loading':phase}
    message={message}
    busyKey={phase==='ready'?busyKey:'awaiting-fresh-read'}
    notice={notice}
    noticeRef={noticeRef}
    businessDayClosure={businessDayClosure}
    areaId={areaId}
    paymentState={paymentState}
    collectionScope={collectionScope}
    dateRange={dateRange}
    selectedDates={fromDate||toDate?`${fromDate||'起始不限'} 至 ${toDate||'结束不限'}`:undefined}
    hasDateFilter={Boolean(fromDate || toDate)}
    onClearOrderFilters={() => {
      setDebtPage(0)
      updateFilters(empty)
      setTicketLookup('')
    }}
    activityFilter={activityFilter}
    activitySummary={collectionScope === 'workbench' ? activitySummary : null}
    activitySummaryLoading={collectionScope === 'workbench' && activitySummary === undefined}
    onReloadSummary={() => void summaryQueue.request(true)}
    areaOptions={areaOptions}
    ticketLookupPanel={ticketLookupPanel}
    api={api} onOpenTicket={setTicketLookup}
    onCheckDining={async order=>{
      try {
        const search=new URLSearchParams({collectionScope:'history',query:order.publicId,limit:'100'})
        const {data}=await api.getEndpoint<{data:CashierWorkbenchView}>(`/api/payments/workbench?${search}`)
        const fresh=data.orders.find(row=>row.id===order.id)
        if(fresh && !fresh.ticketDiningReview && fresh.ticketDiningConfirmationId===order.ticketDiningConfirmationId &&
          fresh.confirmedTicketDiningMinor===order.confirmedTicketDiningMinor && !unresolvedOriginalPayment(fresh))return true
      }catch{ /* Require a fresh read before presenting a tender. */ }
      setNotice({kind:'attention',text:'补款状态需要重新核对，请暂停收款并查看原单。'})
      await load(query,true)
      return false
    }}
    onSearch={value=>{
      // A new query or page triggers the read effect. An unchanged query needs
      // an explicit read, especially in history where polling is disabled.
      if (value === query && debtPage === 0) {
        if (phase === 'loading') return
        void load(value)
      } else {
        setDebtPage(0)
        setQuery(value)
      }
      setTicketSearchRevision(n=>n+1)
      setTicketLookup(/^(?:[a-z][0-9]{6}|(?:TT|AP)[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[0-9A-F]{12})$/i.test(value.trim())?value.trim():'')
    }}
    onAreaId={value=>{setDebtPage(0);setAreaId(value)}}
    onPaymentState={value=>{setDebtPage(0);setPaymentState(value)}}
    onReload={() => {void load(query);void summaryQueue.request(true)}}
    onMutation={mutate}
    onCreateOnlinePayment={createOnlinePayment}
    onClosePendingBusinessDays={closePendingBusinessDays}
    onNavigate={onNavigate}
  />}
    {pagination && pageCount>1 && <section className="cashier-list-footer" aria-label="账款查询汇总">
      <nav className="cashier-pager" aria-label="账款分页">
        <button type="button" className="cashier-secondary-action" disabled={pagingBusy || pagination.page === 0}
          onClick={() => setDebtPage(pagination.page - 1)}><ChevronLeft size={16} aria-hidden="true" />上一页</button>
        <span aria-live="polite">第 {pagination.page + 1} / {pageCount} 页</span>
        <button type="button" className="cashier-secondary-action" disabled={pagingBusy || pagination.page + 1 >= pageCount}
          onClick={() => setDebtPage(pagination.page + 1)}>下一页<ChevronRight size={16} aria-hidden="true" /></button>
      </nav>
    </section>}
    {collectionScope==='workbench'&&auth.permissions.includes('order.create') && <ExistingTabPoints api={api}/>}
    {collectionScope==='workbench'&&activeView && auth.permissions.includes('reconciliation.view') && <CashierDaySummary api={api} businessDate={activeView.businessDate} revision={activeView} printEmployeeId={auth.permissions.includes('order.bill.print')?auth.employee.id:undefined}/>}
    {collectionScope==='workbench'&&financePanel}
    {collectionScope!=='unsettled'&&activeView && auth.permissions.includes('reconciliation.view') && <OperatingHistoryPanel key={auth.employee.id} api={api} businessDate={activeView.businessDate} />}
  </>
}

function TodoCount({count, label, track = true}: {count: number; label: string; track?: boolean}) {
  const previous = useRef<number | null>(null)
  const [increased, setIncreased] = useState(false)
  useEffect(() => {
    const grew = track && previous.current !== null && count > previous.current
    previous.current = track ? count : null
    setIncreased(grew)
    if (grew) {
      const timer = window.setTimeout(() => setIncreased(false), 8000)
      return () => window.clearTimeout(timer)
    }
  }, [count, track])
  return <><b>{count}</b><small>{label}{increased && <em className="cashier-count-new" role="status">新增</em>}</small></>
}

function CashierReadState({phase,message,onReload}:{phase:'loading'|'ready'|'error';message:string|null;onReload():void}) {
  if (phase === 'loading') return <div className="cashier-workbench-state" role="status"><LoaderCircle className="is-spinning" /><strong>正在读取本营业日订单</strong></div>
  if (phase === 'error') return <div className="cashier-workbench-state is-error" role="alert"><CircleAlert /><strong>收银订单读取失败</strong><p>{message}。尚不能确认订单状态，请重新读取。</p><button type="button" onClick={onReload}>重新读取订单</button></div>
  return null
}

export function CashierAfterSalesWorkbenchView({
  auth,
  view,
  phase,
  message,
  busyKey,
  notice,
  noticeRef,
  businessDayClosure = null,
  areaId = 'all',
  paymentState = 'all',
  collectionScope = 'workbench', dateRange, selectedDates, hasDateFilter = false, onClearOrderFilters,
  activityFilter = 'all',
  activitySummary = null,
  activitySummaryLoading = false,
  onReloadSummary,
  areaOptions = [],
  ticketLookupPanel,
  appliedQuery, initialExpandedOrderId = null,onOpenTicket,api,
  onSearch,
  onAreaId,
  onPaymentState,
  onReload,
  onMutation,
  onCreateOnlinePayment,onCheckDining,
  onClosePendingBusinessDays,
  onNavigate,
}: {
  auth: StaffAuthView
  view: CashierWorkbenchView | null
  phase: 'loading' | 'ready' | 'error'
  message: string | null
  busyKey: string | null
  notice: WorkbenchNotice | null
  noticeRef?: RefObject<HTMLDivElement | null>
  businessDayClosure?: BusinessDayClosureResult | null
  areaId?: string
  paymentState?: 'all' | 'unpaid' | 'processing' | 'completed' | 'refunded'
  collectionScope?: CashierScope
  dateRange?: ReactNode
  selectedDates?: string
  hasDateFilter?: boolean
  onClearOrderFilters?(): void
  activityFilter?: string
  activitySummaryLoading?: boolean
  onReloadSummary?(): void
  activitySummary?: ActivityTodoSummary | null
  areaOptions?: readonly { id: string; name: string }[]
  ticketLookupPanel?: ReactNode
  api:NormalizedApiClient
  onOpenTicket?:(reference:string)=>void
  appliedQuery?:string
  initialExpandedOrderId?: string | null
  onSearch(query: string): void
  onAreaId?: (areaId: string) => void
  onPaymentState?: (state: 'all' | 'unpaid' | 'processing' | 'completed' | 'refunded') => void
  onReload(): void
  onMutation(key: string, endpoint: string, body: unknown, successMessage: string): Promise<boolean>
  onCheckDining?: (order:CashierWorkbenchOrder)=>Promise<boolean>
  onCreateOnlinePayment?: (input: Readonly<CashierOnlinePaymentInput>) => Promise<OnlinePaymentAction | null>
  onClosePendingBusinessDays?: () => Promise<void>
  onNavigate?: (route: string, context?: BusinessDayNavigationContext) => void
}) {
  const [searchDraft, setSearchDraft] = useState(appliedQuery ?? view?.query ?? '')
  const savedQuery = appliedQuery ?? view?.query ?? ''
  useEffect(() => setSearchDraft(savedQuery), [savedQuery, collectionScope])
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(initialExpandedOrderId)
  const [refundDraft, setRefundDraft] = useState<RefundDraft | null>(null)
  const [quantityRefund, setQuantityRefund] = useState<{orderId:string;itemId:string}|null>(null)
  const [decisionReasons, setDecisionReasons] = useState<Record<string, string>>({})
  const [manualReceipts, setManualReceipts] = useState<Record<string, string>>({})
  const [cancellationDraft, setCancellationDraft] = useState<CancellationDraft | null>(null)
  const [kdsCancellationDraft, setKdsCancellationDraft] = useState<KdsCancellationDraft | null>(null)
  const [settlementExceptionDraft, setSettlementExceptionDraft] = useState<SettlementExceptionDraft | null>(null)
  const [summaryFilter, setSummaryFilter] = useStaffViewState<'all' | 'requested' | 'processing'>(`cashier:${staffLocationSearch()}:summary-filter`, 'all')
  const activeSummaryFilter=collectionScope==='workbench'?summaryFilter:'all'
  const [focusedBusinessDayOrderId, setFocusedBusinessDayOrderId] = useState<string | null>(null)
  const activitySectionRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (focusedBusinessDayOrderId === null) return
    const order = view?.orders.find((candidate) => candidate.id === focusedBusinessDayOrderId)
    if (order === undefined) return
    setExpandedOrderId(order.id)
    setFocusedBusinessDayOrderId(null)
    globalThis.setTimeout(() => {
      document.querySelector<HTMLElement>(`[data-cashier-order-id="${order.id}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 0)
  }, [focusedBusinessDayOrderId, view])

  function openBusinessDayFact(fact: BusinessDayBlockerFact) {
    const decision = businessDayFactNavigation(fact)
    if (decision.kind === 'cashier_order') {
      setSearchDraft(decision.query)
      setFocusedBusinessDayOrderId(decision.orderId)
      onSearch(decision.query)
      return
    }
    onNavigate?.(decision.route, decision.context)
  }
  function openOrderTarget(orderId: string, targetId: string) {
    setExpandedOrderId(orderId)
    requestAnimationFrame(() => {
      const target = document.getElementById(targetId)
      const disclosure=target?.querySelector<HTMLDetailsElement>('details[data-open-on-focus]')
      if(disclosure)disclosure.open=true
      target?.focus({preventScroll: true})
      target?.scrollIntoView({block: 'center'})
    })
  }

  function submitSearch(event: FormEvent) {
    event.preventDefault()
    onSearch(searchDraft.trim())
  }

  function openRefund(payment: CashierWorkbenchPayment) {
    setRefundDraft({ paymentId: payment.id, reason: '', amounts: {}, scope:'partial', purpose:payment.refundableItems.some(item=>item.fundsOnly&&item.remainingRefundableMinor>0)?'price_adjustment':'return_goods' })
  }

  function chooseRefundScope(payment:CashierWorkbenchPayment,scope:RefundDraft['scope']){
    setRefundDraft(current => current?.paymentId !== payment.id ? current : {
      ...current,
      scope,
      amounts:scope==='whole' ? Object.fromEntries(payment.refundableItems
        .filter(item=>!item.fundsOnly&&item.remainingRefundableMinor>0)
        .map(item=>[item.id,formatAmount(item.remainingRefundableMinor)])) : {},
    })
  }

  function toggleRefundItem(itemId: string, remainingMinor: number) {
    setRefundDraft((current) => {
      if (current === null) return current
      const next = { ...current.amounts }
      if (next[itemId] === undefined) next[itemId] = formatAmount(remainingMinor)
      else delete next[itemId]
      return { ...current, amounts: next, scope:'partial' }
    })
  }

  function updateRefundAmount(itemId: string, value: string) {
    setRefundDraft((current) => current === null
      ? current
      : { ...current, amounts: { ...current.amounts, [itemId]: value }, scope:'partial' })
  }

  async function submitRefund(payment: CashierWorkbenchPayment) {
    if (refundDraft === null || refundDraft.paymentId !== payment.id) return
    const allocations = Object.entries(refundDraft.amounts).flatMap(([orderItemId, amount]) => {
      const amountMinor = yuanToMinor(amount)
      return amountMinor === null || amountMinor <= 0 ? [] : [{ orderItemId, amountMinor }]
    })
    const total = allocations.reduce((sum, allocation) => sum + allocation.amountMinor, 0)
    if (allocations.length === 0) return
    if (total > payment.remainingRefundableMinor) return
    const completed = await onMutation(
      `refund-request-${payment.id}`,
      `/api/payments/${encodeURIComponent(payment.id)}/refunds`,
      { reason: refundDraft.reason, purpose:refundDraft.purpose, allocations, requestEvidence: { source: 'cashier_workbench' } },
      '退款申请已提交，等待收银复核。',
    )
    if (completed) setRefundDraft(null)
  }

  async function submitCancellation(order: CashierWorkbenchOrder) {
    if (cancellationDraft === null || cancellationDraft.orderId !== order.id) return
    if (cancellationDraft.reasonNote.trim().length < 4) return
    if (!cancellationDraft.confirmed) {
      setCancellationDraft({ ...cancellationDraft, confirmed: true })
      return
    }
    const completed = await onMutation(
      `order-cancel-unpaid-${order.id}`,
      `/api/orders/${encodeURIComponent(order.id)}/cancel-unpaid`,
      { reasonCode: cancellationDraft.reasonCode, reasonNote: cancellationDraft.reasonNote.trim() },
      '未付款订单已取消。若已有送达商品，仍需由店长或老板完成异常结清后才能关台。',
    )
    if (completed) setCancellationDraft(null)
  }

  async function submitSettlementException(order: CashierWorkbenchOrder) {
    if (settlementExceptionDraft === null || settlementExceptionDraft.orderId !== order.id) return
    if (settlementExceptionDraft.reasonNote.trim().length < 4) return
    if (!settlementExceptionDraft.confirmed) {
      setSettlementExceptionDraft({ ...settlementExceptionDraft, confirmed: true })
      return
    }
    const completed = await onMutation(
      `order-settle-exception-${order.id}`,
      `/api/orders/${encodeURIComponent(order.id)}/settle-exception`,
      { reasonCode: settlementExceptionDraft.reasonCode, reasonNote: settlementExceptionDraft.reasonNote.trim() },
      '异常结清已登记：未生成付款，已送达、库存和原营业日记录均已保留；未付款结算阻断已解除，如仍有其他现场任务系统会继续提示。',
    )
    if (completed) setSettlementExceptionDraft(null)
  }

  async function submitKdsCancellation(task: CashierWorkbenchKdsTask) {
    if (kdsCancellationDraft === null || kdsCancellationDraft.taskId !== task.id) return
    if (kdsCancellationDraft.reasonNote.trim().length < 4) return
    if (!kdsCancellationDraft.confirmed) {
      setKdsCancellationDraft({ ...kdsCancellationDraft, confirmed: true })
      return
    }
    const completed = await onMutation(
      `refund-kds-cancel-${task.id}`,
      `/api/commerce/kds/${encodeURIComponent(task.id)}/manager-cancel`,
      { reasonCode: 'refund_completed_unprepared', reasonNote: kdsCancellationDraft.reasonNote.trim() },
      '退款已核对；未开始制作的出品任务已受控取消，财务和库存将保留原事实等待复核。',
    )
    if (completed) setKdsCancellationDraft(null)
  }

  if (view === null) return <CashierReadState phase={phase} message={message} onReload={onReload}/>

  const filteredOrders = view.orders.filter((order) => {
    if (activeSummaryFilter === 'all') return true
    if (activeSummaryFilter === 'requested') {
      return order.payments.some((payment) => payment.refunds.some((refund) => refund.status === 'requested'))
    }
    return order.payments.some((payment) => payment.refunds.some((refund) => (
      refund.status === 'approved' || refund.status === 'processing'
    )))
  })
  const orderGroups = new Map<string, CashierWorkbenchOrder[]>()
  for (const order of filteredOrders) {
    const groupable = collectionScope !== 'history' && order.tableSessionId && order.outstandingAmountMinor > 0
      && !order.carryover && !order.ticketDiningReview && !order.closedDebtRecovery && !order.overCollectedAmountMinor
      && !unresolvedOriginalPayment(order)
      && !order.payments.some(payment => payment.refunds.some(refund => ['requested', 'approved', 'processing'].includes(refund.status)))
    const key = groupable ? `table:${order.tableSessionId}` : `order:${order.id}`
    const group = orderGroups.get(key)
    if (group) group.push(order)
    else orderGroups.set(key, [order])
  }

  const activityQueueEmpty = activitySummary !== null
    && activitySummary.pendingPayment === 0 && activitySummary.requestedRefund === 0
    && activitySummary.processingRefund === 0 && view.activityRegistrations?.length === 0
    && activityFilter === 'all' && phase === 'ready'
  const activityTaskCount = activitySummary ? activitySummary.pendingPayment + activitySummary.requestedRefund + activitySummary.processingRefund : null

  const hasOrderFilter = Boolean(view.query || hasDateFilter || activeSummaryFilter !== 'all' || areaId !== 'all' || paymentState !== 'all')
  const emptyOrderQueue = collectionScope === 'workbench' && !hasOrderFilter && phase === 'ready'
    && view.orders.length === 0 && !view.pagination?.totalCount && Object.values(view.summary).every(count => count === 0)
  const quietQueue = emptyOrderQueue && (!view.actions.canUseActivityCashier || activityQueueEmpty)
  const trackNewOrders = collectionScope === 'workbench' && !view.query && !hasDateFilter
    && areaId === 'all' && paymentState === 'all' && !view.pagination?.page && activityFilter === 'all'
  const settledHistory = collectionScope==='history'
  const showActivity = collectionScope==='workbench'||Boolean(view.query&&view.activityRegistrations?.length)||activityFilter!=='all'
  const bookBalance=view.pagination?.totalOutstandingMinor
  const orderSections = new Map<string, Array<[string, CashierWorkbenchOrder[]]>>()
  for (const [key, orders] of orderGroups) {
    const order=orders[0]!
    const section=settledHistory||hasOrderFilter?'查询结果':collectionScope==='unsettled'
      ? ['收款','查看补收入口'].includes(orderListAction(order,view.actions)?.label??'') ? '待收款' : '需先核对'
      : orders.some(hasCashierWork) ? order.carryover ? '跨日待处理' : '本营业日待处理'
      : '其他账单'
    const entries=orderSections.get(section)??[]
    entries.push([key,orders])
    orderSections.set(section,entries)
  }
  const orderedSections = ['查询结果','本营业日待处理','待收款','需先核对','跨日待处理','其他账单']
  const nextSection=collectionScope==='unsettled'?'需先核对':'跨日待处理'
  const nextSectionId=collectionScope==='unsettled'?'cashier-needs-verification':'cashier-carryover-orders'
  const nextCount=orderSections.get(nextSection)?.reduce((total,[,orders])=>total+orders.length,0)??0

  const activityTotals = activitySummaryLoading ? <p role="status">正在读取活动收银待办…</p> : <section aria-label="活动完整范围待办">
    <p>当前全部活动待办，不受上方普通订单筛选影响。{activitySummary
      ? `核对时间：${activitySummary.asOf}`
      : '完整范围汇总暂未读取，数量未知；下方明细仍可核对。'}</p>
    {activitySummary ? <div className="cashier-workbench-summary">
      {([
        ['unpaid', '活动待收款', activitySummary.pendingPayment],
        ['requested', '活动待复核', activitySummary.requestedRefund],
        ['processing', '活动待退款', activitySummary.processingRefund],
      ] as const).map(([filter, label, count]) => <button type="button" key={filter}
        className="cashier-summary-filter" aria-pressed={activityFilter === filter} disabled={!onNavigate}
        onClick={() => onNavigate?.(`/staff/payments?activityFilter=${filter}`)}>
        <TodoCount count={count} label={label} />
      </button>)}
    </div> : <button type="button" onClick={onReloadSummary ?? onReload}>重读完整活动待办</button>}
  </section>

  return <div className="cashier-workbench">
    {phase==='loading'&&<p role="status">正在更新订单，当前显示上次读取的记录…</p>}
    {phase==='error'&&<p role="alert">订单更新失败，当前显示上次记录。请先重试再办理收退款。{message && <small>（{message}）</small>}<button type="button" onClick={onReload}>重新读取订单</button></p>}
    {notice && <div ref={noticeRef} className={`cashier-workbench-notice is-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
      {notice.kind === 'success' ? <Check size={18} /> : <CircleAlert size={18} />}
      <span>{notice.text}</span>
    </div>}
    <header className="cashier-scope-overview" data-scope={collectionScope}>
      <div>
        <h2 className="staff-phone-label">{collectionScope==='workbench'?'本营业日待办':settledHistory?'历史账单查询':'未结账款'}</h2>
        <small>{selectedDates??(settledHistory&&view.query?'按原账单查询':collectionScope==='unsettled'?'原单待收与挂账核对':view.businessDate)}</small>
      </div>
      {phase==='ready'&&collectionScope!=='workbench'&&<div className="cashier-scope-amount" role="status">
        {collectionScope==='unsettled'&&bookBalance!==undefined&&<span>账面余额 <strong>¥{formatAmount(bookBalance)}</strong></span>}
        <small>{view.pagination?.totalCount??view.orders.length} 单{view.query?` · ${view.query}`:''}</small>
      </div>}
      {phase==='ready'&&nextCount>0&&<button type="button" className="cashier-scope-jump" onClick={()=>document.getElementById(nextSectionId)?.scrollIntoView({block:'start'})}>
        {nextSection} <small>本页 {nextCount} 单</small><ChevronDown size={15} aria-hidden="true"/>
      </button>}
    </header>

    <form className="cashier-workbench-search" role="search" onSubmit={submitSearch}>
      <Search size={18} aria-hidden="true" />
      <input
        type="search"
        value={searchDraft}
        onChange={(event) => setSearchDraft(event.target.value)}
        placeholder="桌号、票号、单号或金额"
        title="桌号、票号（如 A000001）、单号或金额"
        enterKeyHint="search"
        aria-label="查找收银订单"
      />
      <button type="submit">查找</button>
    </form>
    {searchDraft.trim() !== savedQuery.trim() && <p role="status" className="cashier-search-pending">
      点击「查找」更新结果，当前仍显示{view.query ? `「${view.query}」的查询结果` : '上次查询结果'}。
    </p>}
    {ticketLookupPanel}
    {showActivity && view.actions.canUseActivityCashier && !activityQueueEmpty && (activityTaskCount || view.activityRegistrations?.length) ? <button
      type="button" className="cashier-secondary-action cashier-activity-shortcut" onClick={()=>activitySectionRef.current?.scrollIntoView({block:'start'})}>
      活动收银{activityTaskCount ? ` · ${activityTaskCount} 项待办` : ''} ›
    </button> : null}
    <div className="cashier-workbench-filters" aria-label="订单筛选">
      <label><span className="staff-phone-label">区域</span><select value={areaId} onChange={(event) => onAreaId?.(event.target.value)}>
        <option value="all">全部区域</option>
        {areaOptions.map((area) => <option key={area.id} value={area.id}>{area.name}</option>)}
      </select></label>
      <label><span className="staff-phone-label">支付状态</span><select value={paymentState} onChange={(event) => onPaymentState?.(event.target.value as typeof paymentState)}>
        <option value="all">全部支付状态</option>
        <option value="unpaid">待支付</option>
        <option value="processing">付款待核对</option>
        <option value="completed">已完成</option>
        <option value="refunded">已退款</option>
      </select></label>
      {hasOrderFilter && onClearOrderFilters && <button type="button" className="cashier-reset-filters" data-clear-dates={hasDateFilter}
        disabled={busyKey !== null}
        onClick={() => {
          setSearchDraft('')
          if (collectionScope === 'workbench') setSummaryFilter('all')
          onClearOrderFilters()
        }}>{hasDateFilter ? '清除筛选及日期' : '清除筛选'}</button>}
    </div>
    {dateRange&&<details className="cashier-date-filter"><summary>{selectedDates?'修改营业日范围':'按营业日筛选'}</summary>{dateRange}</details>}

    {collectionScope==='workbench'&&(activeSummaryFilter!=='all'||view.summary.requestedRefundCount>0||view.summary.processingRefundCount>0||(view.summary.carryoverPendingPaymentCount??0)>0) &&
    <div className="cashier-workbench-summary cashier-active-summary" aria-label="本营业日售后摘要">
      {(view.summary.requestedRefundCount>0||activeSummaryFilter==='requested')&&<button
        type="button"
        className={`cashier-summary-filter${summaryFilter === 'requested' ? ' is-active' : ''}${view.summary.requestedRefundCount > 0 ? ' has-attention' : ''}`}
        aria-pressed={summaryFilter === 'requested'}
        onClick={() => setSummaryFilter((current) => current === 'requested' ? 'all' : 'requested')}
      ><TodoCount count={view.summary.requestedRefundCount} label="待复核" track={trackNewOrders} /></button>}
      {(view.summary.processingRefundCount>0||activeSummaryFilter==='processing')&&<button
        type="button"
        className={`cashier-summary-filter${summaryFilter === 'processing' ? ' is-active' : ''}${view.summary.processingRefundCount > 0 ? ' has-attention' : ''}`}
        aria-pressed={summaryFilter === 'processing'}
        onClick={() => setSummaryFilter((current) => current === 'processing' ? 'all' : 'processing')}
      ><TodoCount count={view.summary.processingRefundCount} label="待退款处理" track={trackNewOrders} /></button>}
      {(view.summary.carryoverPendingPaymentCount ?? 0) > 0 && <span className="has-attention"><b>{view.summary.carryoverPendingPaymentCount}</b><small>待查渠道</small></span>}
    </div>}
    {collectionScope==='unsettled'&&orderSections.has('需先核对')&&<p className="cashier-verify-note">挂账先核对实际消费和实收。未确认挂账不计入账面余额。</p>}
    {(view.summary.couponRefundReviewCount??0)>0&&<p className="cashier-guidance" role="status">
      当前列表有 {view.summary.couponRefundReviewCount} 项退款后的权益待复核。退款金额已记录，券处理由授权人员另行核对，不影响收款或桌台。
      {auth.permissions.includes('loyalty.configuration.view')&&onNavigate
        ?<button type="button" className="cashier-quiet-action" onClick={()=>onNavigate('/staff/member-management')}>前往会员管理</button>
        :<span>请联系会员管理负责人处理。</span>}
    </p>}
    {activeSummaryFilter !== 'all' && <p className="cashier-guidance cashier-summary-filter-note">
      当前只显示{summaryFilter === 'requested' ? '待收银复核' : '待执行或待查渠道'}的订单。
      <button type="button" className="cashier-quiet-action" onClick={() => setSummaryFilter('all')}>显示全部</button>
    </p>}

    {filteredOrders.length === 0
      ? (phase !== 'ready' || (quietQueue && view.actions.canUseActivityCashier)
        || (view.activityRegistrations?.length && /^[a-z][0-9]{6}$/i.test(view.query))) ? null
        : <div className="staff-module-empty cashier-empty-result">
          {hasOrderFilter ? '没有符合条件的订单' : collectionScope === 'history' ? '暂无历史账单'
            : collectionScope === 'unsettled' ? '暂无未结账款' : '本营业日暂无可处理订单'}
        </div>
      : orderedSections.map(section=>{
        const entries=orderSections.get(section)
        if(!entries)return null
        const isReference=section==='其他账单'
        const count=entries.reduce((total,[,orders])=>total+orders.length,0)
        const list=<div className="cashier-order-list">
          {entries.map(([key, orders]) => {
            const cards = orders.map(order => {
            const action = order.ticketDiningReview ? null : orderListAction(order,view.actions)
            const requested = order.ticketDiningReview ? [] : order.payments.flatMap(payment =>
              payment.refunds.filter(refund => refund.status === 'requested' && !refund.afterSalesCase))
            const reviewable = requested.find(refund => refundReviewBlockReason(view.actions, refund, auth.employee.id) === null)
            const review = reviewable ?? requested[0]
            const hasTicketSupplement = (order.confirmedTicketDiningMinor ?? 0) > 0 && order.outstandingAmountMinor > 0
            const supplementNeedsCheck = phase !== 'ready' || Boolean(unresolvedOriginalPayment(order))
            const captured = order.payments.filter(p => ['succeeded','partially_refunded','refunded'].includes(p.status))
            const gross = captured.reduce((sum,p)=>sum+p.amountMinor,0)
            const refunded = order.payments.reduce((sum,p)=>sum+p.refunds.reduce((total,r)=>total+(r.status==='succeeded'?r.amountMinor:0),0),0)
            const orderAmount = order.originalAmountMinor ?? order.totalAmountMinor
            const goodsRefunded = captured.flatMap(payment=>payment.refunds)
              .filter(refund=>refund.status==='succeeded'&&(!refund.purpose||refund.purpose==='return_goods'))
              .reduce((sum,refund)=>sum+refund.amountMinor,0)
            const pointsPending = order.points?.state==='consumed' && order.points.restored<order.points.used
              && orderAmount>0 && goodsRefunded>=orderAmount && order.paymentStatus==='refunded'
            const pointsRefundVisible = !!order.points && (pointsPending || order.points.restored>0)
            const refundedWithoutBalance = action?.label==='查看退款记录'&&order.paymentStatus==='refunded'
              && (order.accountingOutstandingMinor??order.outstandingAmountMinor)===0
            const showOrderAction = action && !(refundedWithoutBalance && (pointsRefundVisible||settledHistory))
            const canOpenQuantityRefund = order.points?.state==='consumed' && view.actions.canRequestRefund
              && (order.tableSessionStatus==='open' || order.tableSessionStatus==='closing')
            const expanded = expandedOrderId === order.id
            const latestFollowup=order.carryoverFollowups?.[0]
            const canFollowup = canRecordCarryoverFollowup(auth.permissions) && order.carryover===true && order.tableSessionStatus==='closed'
              && (Boolean(order.carryoverReview) || (order.accountingOutstandingMinor??order.outstandingAmountMinor)>0
                || (order.confirmedTicketDiningMinor??0)>0)
            const canSettleException = order.paymentStatus==='unpaid'&&order.status==='cancelled'
              && (order.tableSessionStatus!=='closed'||order.uncollectibleReview===true)
              && order.settlementException==null&&order.items.some(item=>item.status==='delivered')
              && order.items.every(item=>item.status==='delivered'||item.status==='cancelled')
              && order.payments.every(payment=>['failed','closed'].includes(payment.status)&&payment.refunds.length===0)
              && auth.permissions.includes('order.settle_exception')
            const cancelledWithoutCollection = order.tableSessionStatus === 'closed'
              && order.status === 'cancelled' && order.paymentStatus === 'unpaid'
              && order.outstandingAmountMinor === 0 && order.payments.length === 0
              && order.closedDebtRecovery?.kind !== 'consumption' && !order.carryoverReview
            const showDue = !hasTicketSupplement && (action?.label==='收款'||action?.label==='查看补收入口') && order.outstandingAmountMinor>0
            const needsBalanceCheck = !showDue && !hasTicketSupplement && !order.ticketDiningReview && (order.accountingOutstandingMinor??0)>0
            const showCollected = !hasTicketSupplement && !showDue && gross > 0 && refunded === 0 && !order.carryoverReview
            const headlineAmount = showDue ? order.outstandingAmountMinor : needsBalanceCheck ? order.accountingOutstandingMinor! : showCollected ? gross
              : cancelledWithoutCollection || order.carryoverReview ? orderAmount : order.totalAmountMinor
            const amountLabel = hasTicketSupplement ? '账单合计' : showDue ? '待收' : needsBalanceCheck ? '账差待核对' : showCollected ? '已收'
              : cancelledWithoutCollection || order.carryoverReview ? '原单' : '账单金额'
            return <article className={`cashier-order${pointsRefundVisible?' cashier-order-with-points-refund':''}`} key={order.id} data-cashier-order-id={order.id}>
              <button
                type="button"
                className="cashier-order-toggle"
                aria-expanded={expanded}
                onClick={() => setExpandedOrderId(expanded ? null : order.id)}
              >
                <span className="cashier-order-identity">
                  <b>{order.tableCode}</b>
                  <small title={order.publicId}>{order.businessDate?order.businessDate+' · ':''}{formatTime(order.submittedAt ?? order.createdAt)}</small>
                  <small title={order.publicId}>{shortReference(order.publicId)}</small>
                </span>
                {order.ticketDiningReview ? <span><strong>退票菜款</strong></span> : <span className="cashier-order-amount">
                  <small>{amountLabel}</small><strong>¥{formatAmount(headlineAmount)}</strong>
                  {(showDue||needsBalanceCheck) && gross > 0 && <small>已收 ¥{formatAmount(gross)}</small>}
                  {cancelledWithoutCollection && <small>当前可收 ¥0.00</small>}
                  <em data-state={order.settlementException || cancelledWithoutCollection ? 'closed'
                    : needsBalanceCheck || order.uncollectibleReview || (order.carryoverReview && !showDue) ? 'review'
                    : order.totalAmountMinor === 0 ? 'none' : order.paymentStatus}>
                    {order.settlementException?.reasonCode==='uncollectible' ? '无法收回 · 已结清'
                    : order.uncollectibleReview ? '已送达 · 未收款'
                    : order.carryoverReview ? (action?.label==='收款'?'未支付':'挂账待核对') : cancelledWithoutCollection ? '已取消 · 未收款' : order.totalAmountMinor === 0 && order.status !== 'cancelled' ? '无需收款' : paymentStatusLabel(order.paymentStatus)}</em>
                  {order.points&&!pointsRefundVisible&&order.points.state!=='released'&&<small>积分{order.points.state==='held'?'占用':'抵扣'} {formatPoints(order.points.used)} 分</small>}
                  {expanded&&!hasTicketSupplement && (order.receivableIncreaseMinor??0)>0&&<small>原单 ¥{formatAmount(order.originalAmountMinor??order.totalAmountMinor)} · 套餐按单点价补差 ¥{formatAmount(order.receivableIncreaseMinor!)}</small>}
                  {expanded&&!hasTicketSupplement && (order.stoppedAmountMinor??0)>0&&!order.carryoverReviewDecision&&<small>原单 ¥{formatAmount(order.originalAmountMinor??order.totalAmountMinor)} · 已停止减免 ¥{formatAmount(order.stoppedAmountMinor!)}</small>}
                  {(order.couponRefundReviewCount??0)>0&&<small>权益待复核 {order.couponRefundReviewCount} 项</small>}
                </span>}
                <ChevronDown size={18} className={expanded ? 'is-open' : ''} />
              </button>
              {order.ticketDiningReview && <div className="cashier-dining-review" role="status">
                <small>暂停收款</small><strong>{diningReviewLabels[order.ticketDiningReview.step]}</strong>
                {order.ticketDiningReview.step==='details_missing' ? <p>积分抵扣与原餐单份次无法对应。请核对原餐单和积分记录后再办理。</p>
                  : order.ticketDiningReview.step==='amount_changed' ? <>
                    {order.ticketDiningReview.previousMinor!=null && <span>原确认补收 ¥{formatAmount(order.ticketDiningReview.previousMinor)}</span>}
                    <span>当前可核算菜款 ¥{formatAmount(order.ticketDiningReview.currentMinor!)}</span>
                    <p>{unresolvedOriginalPayment(order)?'请先核对已发起的付款回执，再办理补款。':'请重新核定顾客应补金额并发给顾客，确认后再收款。'}</p></>
                  : <><span>已发给顾客确认 ¥{formatAmount(order.ticketDiningReview.currentMinor!)}</span><p>顾客确认最新明细后，可在本单收款。</p></>}
                {onOpenTicket && auth.permissions.some(p=>p==='refund.request'||p==='refund.approve') &&
                  <button className="cashier-secondary-action" onClick={()=>onOpenTicket(order.ticketDiningReview!.ticket)}>查看原票办理单</button>}
              </div>}
              {hasTicketSupplement && <div className="cashier-ticket-amount" aria-label="退票菜款">
                <span>退票菜款</span>
                <strong>{supplementNeedsCheck ? '待核对原收款' : '顾客待补收'} ¥{formatAmount(order.confirmedTicketDiningMinor!)}</strong>
              </div>}
              {expanded && <div className="cashier-original-money">本单已收 ¥{formatAmount(gross)} · 已退 ¥{formatAmount(refunded)} · 净收 ¥{formatAmount(gross-refunded)}
                {captured.map(p=><small key={p.id}>{providerLabel(p.provider)}{p.provider==='cash'?'（收银登记）':''} · {shortReference(p.publicId)} · {p.payableKind==='table_prepayment'?'本单预收抵扣 ':p.payableKind==='order_batch'?'本单分摊 ':''}¥{formatAmount(p.amountMinor)}</small>)}
              </div>}
              {!expanded && refunded > 0 && !pointsRefundVisible && <div className="cashier-refund-outcome"><p>实付款已退 <strong>¥{formatAmount(refunded)}</strong></p></div>}
              {order.points && pointsRefundVisible && <div className="cashier-refund-outcome" data-pending={Boolean(pointsPending)}>
                <p role="status">
                  {refunded>0 && <>实付款已退 <strong>¥{formatAmount(refunded)}</strong><span aria-hidden="true"> · </span></>}
                  {pointsPending ? <strong>积分待处理</strong> : <>已返 <strong>{formatPoints(order.points.credited)}</strong> 积分</>}
                  {pointsPending && order.points.credited>0 && `（已返 ${formatPoints(order.points.credited)} 积分）`}
                  {order.points.restored>order.points.credited && <small>{formatPoints(order.points.restored-order.points.credited)} 积分原批次已过期</small>}
                </p>
                {pointsPending && canOpenQuantityRefund && !expanded&&<button type="button" className="cashier-secondary-action"
                  onClick={()=>openOrderTarget(order.id,`cashier-refund-items-${order.id}`)}>核对原商品</button>}
              </div>}
              {showOrderAction && <div className="cashier-order-action">
                <span>{action.hint}</span>
                <button type="button" className={action.label==='收款' && phase==='ready' ? 'cashier-primary-action' : 'cashier-secondary-action'} disabled={busyKey!==null}
                  onClick={() => action.targetId ? openOrderTarget(order.id, action.targetId) : setExpandedOrderId(order.id)}>
                  {action.label==='收款' && phase!=='ready'?'查看上次记录':action.label}</button>
              </div>}
              {review && <div className="cashier-order-action cashier-review-action">
                <span>退款 <strong>¥{formatAmount(review.amountMinor)}</strong> · {reviewable ? '待复核' : '待其他员工复核'}</span>
                <button type="button" className={reviewable ? 'cashier-primary-action' : 'cashier-secondary-action'} disabled={busyKey!==null}
                  onClick={() => openOrderTarget(order.id, `cashier-review-${review.id}`)}>
                  {reviewable ? '去复核' : '查看详情'}</button>
              </div>}
              {order.carryover&&((canFollowup&&!expanded)||canSettleException||order.uncollectibleReview)&&<div className="cashier-order-action cashier-debt-actions">
                {order.uncollectibleReview&&!canSettleException&&<span>已送达款项未收，请有异常结清权限的主管核对原单。</span>}
                {canFollowup&&!expanded&&<button type="button" className="cashier-secondary-action" disabled={busyKey!==null}
                  onClick={()=>openOrderTarget(order.id,`cashier-debt-followup-${order.id}`)}>记录欠款跟进</button>}
                {canSettleException&&<button type="button" className="cashier-secondary-action" disabled={busyKey!==null}
                  onClick={()=>{
                    setSettlementExceptionDraft({orderId:order.id,reasonCode:'uncollectible',reasonNote:'',confirmed:false})
                    openOrderTarget(order.id,`cashier-settle-exception-${order.id}`)
                  }}>处理无法收回</button>}
              </div>}
              {!expanded&&latestFollowup&&<p className="cashier-debt-last-followup">
                最近跟进 · {latestFollowup.status==='awaiting_collection'?'记录时待收':'交财务核对'}
                {latestFollowup.recordedBy&&` · ${latestFollowup.recordedBy}`}
              </p>}
              {expanded && <div className="cashier-order-detail">
                {order.carryover && <p className="cashier-guidance">{order.carryoverReview
                  ? '按原桌次核对实际消费与收款。补收到账后，款项记入实际收款营业日。'
                  : order.uncollectibleReview ? '先核对送达记录及线下收款，确认无法收回后，由主管记录处理结果。'
                  : cancelledWithoutCollection
                  ? '这是原营业日的已取消订单，当前没有可补收余额；原单金额不代表仍需收款。若实际已消费或约定挂账，请交财务核对原单与履约记录。'
                  : order.tableSessionStatus === 'closed'
                  ? '这是原营业日的已关桌订单；补收继续关联原订单，实际收到的款项按当前营业日入账，原桌次不会重开。'
                  : '这是前一营业日尚未闭环的收款或退款事项；处理结果继续记在原订单，不会并入今日营业额。'}</p>}
                {order.carryover
                  && (order.tableSessionStatus === 'open' || order.tableSessionStatus === 'closing')
                  && auth.permissions.includes('table.close')
                  && auth.permissions.includes('table.turnover_unsettled')
                  && <button
                    type="button"
                    className="cashier-order-turnover-link"
                    onClick={() => onNavigate?.('/staff/live?'+new URLSearchParams({tableSessionId:order.tableSessionId??'',orderPublicId:order.publicId}))}
                  >顾客已离店，去翻台</button>}
                {order.status==='cancelled'&&order.closedDebtRecovery?.kind!=='consumption'&&order.payments.some(payment=>payment.remainingRefundableMinor>0&&['succeeded','partially_refunded'].includes(payment.status))&&<p className="cashier-workflow-guidance" role="alert">订单已取消，原付款已到账。请核对商品是否已制作或送达，再按现场情况处理；确认需要退款时，从下方原付款发起。</p>}
                {order.overCollectedAmountMinor > 0 && <p className="cashier-workflow-guidance" role="alert">本单已确认多收 ¥{formatAmount(order.overCollectedAmountMinor)}。请在下方对应收款记录发起退款；不要用新订单或手工改金额冲抵。</p>}
                {orderWorkflowGuidance(order, view.actions) && <p className="cashier-workflow-guidance">{orderWorkflowGuidance(order, view.actions)}</p>}
                {!order.ticketDiningReview&&order.tableSessionId&&order.tableSessionStatus==='open'&&<StaffTableCreditPanel sessionId={order.tableSessionId} initialOrderId={order.id} staffSessionId={auth.session.id} permissions={auth.permissions} onUpdated={onReload}/>}
                <section id={`cashier-refund-items-${order.id}`} tabIndex={-1}>
                  <h3>原订单商品</h3>
                  {order.items.map(item => <div key={item.id}>
                    <CashierDishLine item={item} supplement={hasTicketSupplement} needsCheck={supplementNeedsCheck}
                      reviewStep={order.ticketDiningReview?.step}/>
                    {canOpenQuantityRefund && (item.refundComponents?.length
                      ? <details className="cashier-quantity-refund"><summary>按份退套餐商品</summary>
                        {item.refundComponents.filter(part=>part.status!=='cancelled'||pointsPending).map(part=><button type="button"
                          className="cashier-secondary-action" key={part.id} disabled={busyKey!==null}
                          onClick={()=>setQuantityRefund({orderId:order.id,itemId:part.id})}>{part.name} ×{part.quantity}</button>)}
                      </details>
                      : (item.status!=='cancelled'||pointsPending) && <button type="button" className="cashier-secondary-action"
                        disabled={busyKey!==null} onClick={()=>setQuantityRefund({orderId:order.id,itemId:item.id})}>按份退菜</button>)}
                  </div>)}
                  {quantityRefund?.orderId===order.id&&<ItemAfterSalesPanel itemId={quantityRefund.itemId}
                    employeeId={auth.employee.id} onClose={()=>setQuantityRefund(null)} onChanged={onReload}/>}
                </section>
                <section id={`cashier-funds-${order.id}`} tabIndex={-1}>
                  <h3>收款与退款</h3>
                  {order.carryoverReviewDecision && <div className="cashier-guidance">
                    <strong>挂账核对结果：{order.carryoverReviewDecision.amountMinor===0?'无欠款':`确认欠款 ¥${formatAmount(order.carryoverReviewDecision.amountMinor)}`}</strong>
                    <div>{order.carryoverReviewDecision.reason}</div>
                    <small>{order.carryoverReviewDecision.employeeName??'经办人未显示'} · {beijingDisplayTime(order.carryoverReviewDecision.createdAt)}</small>
                  </div>}
                  {(canFollowup||Boolean(order.carryoverFollowups?.length))&&<CarryoverFollowupPanel order={order}
                    canRecord={canFollowup} busyKey={busyKey} onMutation={onMutation}/>}
                  {!order.ticketDiningReview&&order.carryoverReview&&<div id={`cashier-carryover-review-${order.id}`} tabIndex={-1}>
                    {!order.carryoverReview.canCollect||order.carryoverReview.canConfirm&&requiresCarryoverVerification(order)
                      ? <CarryoverTabReviewPanel order={order} busyKey={busyKey} onMutation={onMutation}/>
                      : order.carryoverReview.canConfirm && <details><summary>调整原单应收或记录无欠款（可选）</summary><CarryoverTabReviewPanel key={`${order.id}:${JSON.stringify(order.carryoverReview.basis)}`} order={order} busyKey={busyKey} onMutation={onMutation} /></details>}
                  </div>}
                  {!order.ticketDiningReview && <ManualCollectionPanel
                    order={order}
                    actions={view.actions}
                    busyKey={busyKey}
                    onMutation={onMutation}
                    onCheckDining={onCheckDining}
                    onCreateOnlinePayment={onCreateOnlinePayment}
                  />}
                  {order.payments.length === 0
                    ? order.carryoverReview?null:<p className="cashier-guidance">{cancelledWithoutCollection
                      ? '本单没有支付记录，也没有保留可补收欠款，因此不能发起支付或退款。'
                      : order.points?.state==='consumed'
                      ? '本单用积分结算。退菜请在上方原订单商品选择份数，从原售后单审核。'
                      : '该订单尚无支付记录；只有实际收到现金或实体POS确认到账后才能登记，未收款不能申请退款。'}</p>
                    : order.payments.map((payment) => <PaymentBlock
                        key={payment.id}
                        payment={payment}
                        points={order.points}
                        canSelectWholeOrder={captured.length===1&&captured[0]?.id===payment.id&&gross===orderAmount
                          && payment.remainingRefundableMinor+goodsRefunded===orderAmount
                          && !hasTicketSupplement && !order.ticketDiningReview
                          && order.status!=='cancelled' && payment.payableKind!=='order_batch' && payment.payableKind!=='table_prepayment'}
                        closedTableSession={order.tableSessionStatus === 'closed'}
                        canReleaseHistoricalAttempt={order.closedDebtRecovery?.kind==='consumption'&&order.closedDebtRecovery.status==='available'&&view.actions.canInitiateOnlinePayment}
                        closableUnpresentedPayment={order.closedDebtRecovery?.closableUnpresentedPayments?.find(candidate => candidate.paymentId === payment.id)}
                        canCloseUnpresentedHistory={order.closedDebtRecovery?.status === 'pending_payment'
                          && order.closedDebtRecovery.closableUnpresentedPaymentIds?.includes(payment.id) === true}
                        auth={auth}
                        actions={view.actions}
                        busyKey={busyKey}
                        refundDraft={refundDraft}
                        decisionReasons={decisionReasons}
                        manualReceipts={manualReceipts}
                        onOpenRefund={openRefund}
                        onChooseRefundScope={chooseRefundScope}
                        onCancelRefund={() => setRefundDraft(null)}
                        onToggleRefundItem={toggleRefundItem}
                        onRefundAmount={updateRefundAmount}
                        onRefundReason={(reason) => setRefundDraft((current) => current === null ? current : { ...current, reason })}
                        onRefundPurpose={(purpose) => setRefundDraft(current => current === null ? null : {
                          ...current, purpose, scope:'partial', amounts:current.scope === 'whole' ? {} : current.amounts,
                        })}
                        onSubmitRefund={submitRefund}
                        onDecisionReason={(refundId, reason) => setDecisionReasons((current) => ({ ...current, [refundId]: reason }))}
                        onManualReceipt={(refundId, receipt) => setManualReceipts((current) => ({ ...current, [refundId]: receipt }))}
                        onMutation={onMutation}
                      />)}
                  {order.paymentStatus === 'unpaid' && order.status !== 'cancelled'
                    && auth.permissions.includes('order.cancel_unpaid') && (
                    <div className="cashier-refund-form" aria-label="取消未付款订单">
                      {cancellationDraft?.orderId !== order.id ? (
                        <button type="button" className="is-secondary" onClick={() => setCancellationDraft({
                          orderId: order.id,
                          reasonCode: 'guest_left',
                          reasonNote: '',
                          confirmed: false,
                        })}>处理未付款订单</button>
                      ) : <>
                        <label className="cashier-field"><span>取消原因</span><select
                          value={cancellationDraft.reasonCode}
                          onChange={(event) => setCancellationDraft({
                            ...cancellationDraft,
                            reasonCode: event.target.value as CancellationDraft['reasonCode'],
                            confirmed: false,
                          })}
                        >
                          <option value="guest_left">客人离店且未付款</option>
                          <option value="duplicate_order">重复订单</option>
                          <option value="test_cleanup">测试或跨日清理</option>
                          <option value="other">其他</option>
                        </select></label>
                        <label className="cashier-field"><span>现场核对说明</span><textarea
                          value={cancellationDraft.reasonNote}
                          maxLength={500}
                          placeholder="至少4个字；说明客人、支付状态和处理原因"
                          onChange={(event) => setCancellationDraft({
                            ...cancellationDraft,
                            reasonNote: event.target.value,
                            confirmed: false,
                          })}
                        /></label>
                        <p className="cashier-guidance">仅取消未付款应收和未履约部分；已送达商品、已消耗库存和原营业日记录不会删除。</p>
                        <div className="cashier-form-actions">
                          <button type="button" className="is-secondary" onClick={() => setCancellationDraft(null)}>返回</button>
                          <button
                            type="button"
                            disabled={busyKey === `order-cancel-unpaid-${order.id}` || cancellationDraft.reasonNote.trim().length < 4}
                            onClick={() => void submitCancellation(order)}
                          >{cancellationDraft.confirmed ? '再次确认取消订单' : '核对并继续'}</button>
                        </div>
                      </>}
                    </div>
                  )}
                  {canSettleException && (
                    <div className="cashier-refund-form" id={`cashier-settle-exception-${order.id}`} tabIndex={-1} aria-label="异常结清已送达未付款订单">
                      {settlementExceptionDraft?.orderId !== order.id ? (
                        <button type="button" className="is-secondary" onClick={() => setSettlementExceptionDraft({
                          orderId: order.id,
                          reasonCode: 'manager_comp',
                          reasonNote: '',
                          confirmed: false,
                        })}>异常结清已送达金额</button>
                      ) : <>
                        <label className="cashier-field"><span>结清原因</span><select
                          value={settlementExceptionDraft.reasonCode}
                          onChange={(event) => setSettlementExceptionDraft({
                            ...settlementExceptionDraft,
                            reasonCode: event.target.value as SettlementExceptionDraft['reasonCode'],
                            confirmed: false,
                          })}
                        >
                          <option value="manager_comp">店长确认免单</option>
                          <option value="uncollectible">确认无法收回</option>
                          {auth.employee.roleCodes.includes('OWNER') && <option value="test_cleanup">测试数据清理（老板）</option>}
                        </select></label>
                        <label className="cashier-field"><span>现场说明</span><textarea
                          value={settlementExceptionDraft.reasonNote}
                          maxLength={500}
                          placeholder="至少4个字；说明为何不生成实际收款"
                          onChange={(event) => setSettlementExceptionDraft({
                            ...settlementExceptionDraft,
                            reasonNote: event.target.value,
                            confirmed: false,
                          })}
                        /></label>
                        <p className="cashier-guidance">这不是收款：系统只留存异常结清记录。已送达商品、库存和原营业日记录不会删除。</p>
                        <div className="cashier-form-actions">
                          <button type="button" className="is-secondary" onClick={() => setSettlementExceptionDraft(null)}>返回</button>
                          <button
                            type="button"
                            disabled={busyKey === `order-settle-exception-${order.id}` || settlementExceptionDraft.reasonNote.trim().length < 4}
                            onClick={() => void submitSettlementException(order)}
                          >{settlementExceptionDraft.confirmed ? '再次确认异常结清' : '核对并继续'}</button>
                        </div>
                      </>}
                    </div>
                  )}
                  {order.settlementException != null && <div className="cashier-guidance">
                    已异常结清 ¥{formatAmount(order.settlementException.settledAmountMinor)}，未登记实收。
                    {order.settlementException.reasonNote&&<div>{order.settlementException.reasonNote}</div>}
                    <small>{order.settlementException.employeeName?order.settlementException.employeeName+' · ':''}{beijingDisplayTime(order.settlementException.occurredAt)}</small>
                  </div>}
                </section>
                {order.kdsTasks.length > 0 && <section className="cashier-kds-section" aria-label="关联出品任务">
                  <h3>关联出品</h3>
                  {order.kdsTasks.every((task) => task.status === 'cancelled')
                    ? <p className="cashier-guidance">关联出品任务均已取消，无需再次终止出品。收退款状态请核对上方记录。</p>
                    : order.kdsTasks.every((task) => task.succeededRefundAmountMinor <= 0)
                    ? <p className="cashier-guidance">出品状态：{[...new Set(order.kdsTasks.map((task) => kdsStatusLabel(task.status)))].join('、')}。尚无关联退款成功记录；退款后终止未制作任务须先核对原付款和退款结果。</p>
                    : <>
                      <p className="cashier-workbench-boundary">退款成功不等于自动取消制作。仅未开始制作的任务可由具备出品异常权限的员工核对、填写原因后终止；制作中或已送达必须转入现场异常复核。</p>
                      {order.kdsTasks.map((task) => {
                        const confirmedRefund = task.succeededRefundAmountMinor > 0
                        const canCancel = confirmedRefund && ['pending', 'accepted'].includes(task.status)
                        const requiresEscalation = confirmedRefund && ['preparing', 'ready'].includes(task.status)
                        const drafting = kdsCancellationDraft?.taskId === task.id
                        return <div className={`cashier-kds-task is-${task.status}`} key={task.id}>
                          <div className="cashier-kds-heading">
                            <span><b>{task.stationCode === 'bar' ? '吧台出品' : '后厨出品'}</b><small>{task.quantity} 份 · {kdsStatusLabel(task.status)}</small></span>
                            {confirmedRefund && <strong>已退款 ¥{formatAmount(task.succeededRefundAmountMinor)}</strong>}
                          </div>
                          {!confirmedRefund && <p>未见与该出品明细关联的渠道退款成功记录，不能从这里终止任务。</p>}
                          {requiresEscalation && <p className="cashier-kds-escalation">该任务已进入{kdsStatusLabel(task.status)}，请由现场负责人核对实物、库存和客人沟通结果；本页不提供取消。</p>}
                          {canCancel && !view.actions.canManageKdsException && <p className="cashier-kds-escalation">退款已成功，但当前账号没有“处理出品异常”权限，请交给值班经理处理。</p>}
                          {canCancel && view.actions.canManageKdsException && (drafting ? <div className="cashier-refund-form">
                            <label className="cashier-field"><span>现场核对说明</span><textarea
                              value={kdsCancellationDraft.reasonNote}
                              maxLength={500}
                              placeholder="至少4个字，例如：客人取消，吧台确认尚未开始制作"
                              onChange={(event) => setKdsCancellationDraft({
                                ...kdsCancellationDraft,
                                reasonNote: event.target.value,
                                confirmed: false,
                              })}
                            /></label>
                            <p className="cashier-guidance">此操作只终止未开始制作的出品任务；退款、原订单、库存和原营业日记录不会被改写。</p>
                            <div className="cashier-form-actions">
                              <button type="button" className="is-secondary" onClick={() => setKdsCancellationDraft(null)}>返回</button>
                              <button
                                type="button"
                                disabled={busyKey === `refund-kds-cancel-${task.id}` || kdsCancellationDraft.reasonNote.trim().length < 4}
                                onClick={() => void submitKdsCancellation(task)}
                              >{kdsCancellationDraft.confirmed ? '再次确认终止出品' : '核对并继续'}</button>
                            </div>
                          </div> : <button
                            type="button"
                            className="cashier-secondary-action"
                            disabled={busyKey !== null}
                            onClick={() => setKdsCancellationDraft({ taskId: task.id, reasonNote: '', confirmed: false })}
                          >核对退款后处理出品</button>)}
                        </div>
                      })}
                    </>}
                </section>}
              </div>}
            </article>
            })
            if (orders.length === 1) return cards[0]
            return <details key={key} className="cashier-table-orders" open={orders.some(order => order.id === expandedOrderId) || undefined}>
              <summary><strong>{orders[0]!.tableCode}</strong><span>{orders.length} 笔待收</span>
                <b>¥{formatAmount(orders.reduce((total, order) => total + order.outstandingAmountMinor, 0))}</b>
                <ChevronDown size={16} aria-hidden="true" />
              </summary>
              <div className="cashier-order-list">{cards}</div>
            </details>
          })}
        </div>
        return isReference ? <details key={section} className="cashier-order-section cashier-reference-orders" open={entries.some(([,orders])=>orders.some(order=>order.id===expandedOrderId))||undefined}><summary>{section} <small>{count} 单</small></summary>{list}</details>
          : <section key={section} className="cashier-order-section" id={section===nextSection?nextSectionId:undefined} aria-label={section}>
            {section !== '查询结果' && <h3 className={section === '本营业日待处理' && !orderSections.has('跨日待处理')
              && (view.pagination?.totalCount ?? view.orders.length) <= view.orders.length ? 'staff-phone-label' : undefined}>
              {section}<small>本页 {count} 单</small>
            </h3>}
            {list}
          </section>
      })}

    {showActivity&&<div ref={activitySectionRef} className="cashier-activity-section">
    {view.actions.canUseActivityCashier && (activityQueueEmpty
      ? <details className="cashier-activity-empty">
          <summary>{quietQueue ? <strong>订单与活动暂无待办</strong> : <><strong>活动收银</strong><span>暂无待办</span></>}</summary>
          {activityTotals}
        </details>
      : activityTotals)}

    {activityFilter !== 'all' && <p className="cashier-guidance">活动筛选：{activityFilter === 'unpaid' ? '待收款' : activityFilter === 'requested' ? '待复核' : '待执行或核对退款'}；普通订单保持原筛选。<button type="button" disabled={!onNavigate} onClick={() => onNavigate?.('/staff/payments')}>显示全部活动事项</button></p>}
    {view.actions.canUseActivityCashier === true && !activityQueueEmpty && (!activitySummaryLoading || Boolean(view.activityRegistrations?.length)) && <ActivityCashierPanel onOpenTicket={onOpenTicket && (reference=>onOpenTicket(
      /^[a-z][0-9]{6}$/i.test(view.query)?view.query:reference))}
      api={api} registrations={view.activityRegistrations ?? []}
      auth={auth}
      actions={view.actions}
      busyKey={busyKey}
      onMutation={onMutation}
    />}
    </div>}

    {collectionScope==='workbench'&&auth.permissions.includes('business_day.close') && <details className="cashier-operational-tools" open={businessDayClosure?.businessDays.length ? true : undefined}><summary>上一营业日结账检查</summary><section className="cashier-business-day-close" aria-label="上一营业日结束处理">
      <div><strong>上一营业日结束处理</strong><small>只关闭已经结清、出品和服务均完成的桌台；有未完成事项会保留并说明原因。</small></div>
      {onClosePendingBusinessDays && <button type="button" disabled={busyKey !== null} onClick={() => void onClosePendingBusinessDays()}>
        {busyKey === 'business-day-close-pending' ? <LoaderCircle className="is-spinning" size={17} /> : <Check size={17} />}
        检查并结束
      </button>}
      {businessDayClosure?.businessDays.flatMap((day) => day.blockers).length ? <div className="cashier-business-day-blockers">
        {businessDayClosure.businessDays.flatMap((day) => day.blockers).map((blocker) => <details
          key={`${blocker.tableSessionId}:${blocker.code}`}
        >
          <summary aria-label={`查看${blocker.tableCode}${blocker.label}${blocker.count}项明细`}>
            <b>{blocker.tableCode}</b><span>{blocker.label} {blocker.count}项</span><small>{blocker.resolution}</small>
            <ChevronRight size={16} aria-hidden="true" />
          </summary>
          <div className="cashier-business-day-facts" aria-label={`${blocker.tableCode}${blocker.label}明细`}>
            {blocker.facts.length === 0
              ? <p>正在确认处理结果，请刷新后重试；系统不会把读取失败解释成已经处理。</p>
              : blocker.facts.map((fact) => {
                const access = businessDayFactRouteAccess(fact.actionRoute, auth.permissions)
                return <article
                  key={`${fact.type}:${fact.id}`}
                  className={access.allowed?'is-actionable':''}
                  tabIndex={access.allowed?0:undefined}
                  aria-label={access.allowed?`打开${fact.title}对应处理详情`:undefined}
                  onClick={()=>{if(access.allowed) openBusinessDayFact(fact)}}
                  onKeyDown={(event)=>{
                    if(!access.allowed||event.currentTarget!==event.target||!['Enter',' '].includes(event.key)) return
                    event.preventDefault();openBusinessDayFact(fact)
                  }}
                >
                  <header><strong>{fact.title}</strong><span>{fact.statusLabel}</span></header>
                  <p>{fact.orderPublicId ? `订单 ${shortReference(fact.orderPublicId)} · ` : ''}{fact.reference}</p>
                  <dl>
                    {fact.amountMinor !== null && <><dt>金额</dt><dd>¥{formatAmount(fact.amountMinor)}</dd></>}
                    {fact.quantityText !== null && <><dt>数量</dt><dd>{fact.quantityText}</dd></>}
                    <dt>当前状态</dt><dd>{fact.statusLabel}</dd>
                    <dt>{fact.employeeRelationLabel}</dt><dd>{fact.relatedEmployeeName ?? '待分派'}</dd>
                  </dl>
                  {access.allowed
                    ? <button type="button" onClick={(event) => {event.stopPropagation();openBusinessDayFact(fact)}}>打开{access.moduleLabel}核对</button>
                    : <p>请交给具备“{access.moduleLabel}”入口权限的同事继续处理；本账号只能查看影响营业日结账的待办。</p>}
                </article>
              })}
          </div>
        </details>)}
      </div> : null}
    </section></details>}



  </div>
}

// A grouped dish has one confirmed customer charge. Split its cents only across its completed units.
function confirmedPortionAmounts(item: CashierWorkbenchOrder['items'][number]): number[] | null {
  const states = item.ticketPortions?.states
  const total = item.ticketSupplementMinor
  if (!states || states.length !== item.quantity || total == null || !Number.isSafeInteger(total) || total < 0) return null
  const count = states.filter(state => state === 'made').length
  if (count === 0) return total === 0 ? states.map(() => 0) : null
  const base = Math.floor(total / count)
  let extraCents = total % count
  return states.map(state => {
    if (state !== 'made') return 0
    if (extraCents === 0) return base
    extraCents -= 1
    return base + 1
  })
}

function CashierDishLine({item,supplement,needsCheck,reviewStep}:{
  item: CashierWorkbenchOrder['items'][number]; supplement:boolean; needsCheck:boolean; reviewStep?:NonNullable<CashierWorkbenchOrder['ticketDiningReview']>['step']
}) {
  const portions = supplement ? item.ticketPortions : undefined
  const amount = item.ticketSupplementMinor
  const unitLabel = portions && item.quantity === 1 ? `第 ${portions.first} 份 / 共 ${portions.total} 份` : null
  const states = portions?.states
  const portionAmounts = confirmedPortionAmounts(item)
  const chargeLabel = needsCheck ? '原补款待核对' : '本次补收'
  const price = `${supplement || reviewStep ? '原餐单行金额 ' : ''}¥${formatAmount(item.totalAmountMinor)}`
  return <div className={states ? 'cashier-line cashier-portioned-dish' : 'cashier-line'}>
    <span><b>{item.productName}{unitLabel && <small className="cashier-portion-number">{unitLabel}</small>}</b>
      <small>{states ? `共 ${item.quantity} 份 · 按补款确认时的制作记录` :
        `${item.quantity} 件 · ${supplement && item.status === 'ready' ? '制作完成，待送达' : itemStatusLabel(item.status)}`}</small></span>
    {reviewStep ? <span className="cashier-item-supplement">
      <strong>{reviewStep==='details_missing'?'补款明细待核对':reviewStep==='awaiting_confirmation'?'待顾客确认':'待重新核定'}</strong>
      <small>{price}</small>
    </span> : supplement ? <span className="cashier-item-supplement">
      {amount == null ? <strong>补收明细待核对</strong> : amount === 0 ? <strong>无需补收</strong>
        : <strong className="cashier-ticket-supplement">{item.quantity > 1 && !needsCheck ? '菜品补收合计' : chargeLabel} ¥{formatAmount(amount)}</strong>}
      <small>{price}</small>
      {amount != null && amount > 0 && item.quantity > 1 && !states && <small>无逐份核算明细</small>}
    </span> : <strong>{price}</strong>}
    {states && portions && <div className="cashier-portion-list">{states.map((state,index) => {
      const due = portionAmounts?.[index]
      return <div key={index}><span>第 {portions.first+index} 份 · {state === 'made' ? '制作完成' : state === 'stopped' ? '已停止' : '未制作完成'}</span>
        <strong className={due != null && due > 0 ? 'cashier-ticket-supplement' : undefined}>
          {due == null ? '补收明细待核对' : due === 0 ? '无需补收' : `${chargeLabel} ¥${formatAmount(due)}`}
        </strong></div>
    })}</div>}
  </div>
}

function unresolvedOriginalPayment(order: CashierWorkbenchOrder) {
  return order.payments.find((payment) => (
    (payment.provider === 'postar' || payment.provider === 'wechat' || payment.provider === 'simulation')
    && (payment.status === 'created' || payment.status === 'pending')
    && payment.retryReleasedAt === null
    && (payment.providerTransactionId !== null
      || (payment.providerActionState !== null && payment.providerActionState !== 'failed'))
  ))
}

function hasCompletedOrderRefund(order: CashierWorkbenchOrder) {
  return ['refunded','partially_refunded'].includes(order.paymentStatus)
    || order.payments.some(payment => ['refunded','partially_refunded'].includes(payment.status)
      || payment.refunds.some(refund => refund.status === 'succeeded'))
}

function needsRefundAuthorization(order: CashierWorkbenchOrder) {
  if (order.tableSessionStatus === 'closed') return order.closedDebtRecovery?.status === 'authorization_required'
  if(order.confirmedTicketDiningMinor && order.confirmedTicketDiningMinor===order.outstandingAmountMinor)return false
  return hasCompletedOrderRefund(order) && !(order.recollectionAuthorization && order.recollectionAuthorization.amountMinor === order.outstandingAmountMinor
      && Date.parse(order.recollectionAuthorization.expiresAt) > Date.now())
}

function canQueryOriginalPayment(payment: CashierWorkbenchPayment, actions: CashierWorkbenchView['actions'], closed: boolean) {
  return actions.canViewReconciliation && payment.provider === 'postar' && (closed ? actions.canQueryOnlinePayment
    : payment.providerActionState !== null && payment.providerActionState !== 'failed')
}

function refundNeedingAttention(order:CashierWorkbenchOrder) {
  const refunds=order.payments.flatMap(payment=>payment.refunds)
  return refunds.find(refund=>refund.status==='processing'||refund.status==='approved'||refund.status==='requested'&&Boolean(refund.afterSalesCase))
    ?? refunds.find(refund=>refund.status==='failed' && !refund.superseded && (!refund.afterSalesCase||refund.afterSalesCase.status==='approved'))
}

function requiresCarryoverVerification(order:CashierWorkbenchOrder) {
  return order.tableSessionStatus==='closed'&&!order.carryoverReviewDecision&&order.items.length>0&&order.items.every(item=>item.status==='cancelled')
}

function hasCashierWork(order:CashierWorkbenchOrder) {
  return Boolean(order.ticketDiningReview||order.carryoverReview||order.uncollectibleReview||order.outstandingAmountMinor>0||
    order.overCollectedAmountMinor>0||order.couponRefundReviewCount||unresolvedOriginalPayment(order)||refundNeedingAttention(order)||
    order.payments.some(payment=>payment.refunds.some(refund=>refund.status==='requested')))
}

function hasAnyCashierTender(actions:CashierWorkbenchView['actions']) {
  return Boolean(actions.canRecordManualCash||actions.canRecordManualPos||actions.canRecordManualExternal||
    actions.canInitiateOnlinePayment&&actions.onlinePaymentProvider)
}

function orderListAction(order: CashierWorkbenchOrder, actions:CashierWorkbenchView['actions']): {label:string; hint:string; targetId?:string} | null {
  const pending = unresolvedOriginalPayment(order)
  if (pending) {
    const canQuery = canQueryOriginalPayment(pending, actions, order.tableSessionStatus === 'closed')
    return {label:canQuery ? '查询原付款' : '查看原付款', hint:canQuery ? '付款结果待确认' : '付款结果待确认，需有查单权限的员工核对',
      targetId:`cashier-${canQuery ? 'query' : 'payment-record'}-${pending.id}`}
  }
  const refund=refundNeedingAttention(order)
  if(refund)return {
    label:refund.afterSalesCase?'查看原售后单':refund.status==='failed'?'核对退款失败':'查看退款处理',
    hint:refund.status==='failed'?'请先核对原退款回执。':refund.status==='approved'?'退款已复核，等待执行。':'查看原退款及处理进度。',
    targetId:`cashier-review-${refund.id}`,
  }
  if (hasCompletedOrderRefund(order) && (needsRefundAuthorization(order) || order.tableSessionStatus==='closed' && order.closedDebtRecovery?.status!=='available')) return {label:'查看退款记录',hint:'退款已完成，重新收款须先核对并授权。'}
  if (order.carryoverReview) {
    if(order.carryoverReview.canCollect&&(!order.carryoverReview.canConfirm||!requiresCarryoverVerification(order)))return {label:'收款',hint:'核对原单后按本次实际收款登记。'}
    return {
      label:order.carryoverReview.canConfirm?'核对挂账':'查看核对依据',
      hint:order.carryoverReview.canConfirm?'核对实际消费和实收，确认有欠款或记无欠款。':'请财务核对原单、优惠与付款记录。',
      targetId:`cashier-carryover-review-${order.id}`,
    }
  }
  if (!(order.outstandingAmountMinor > 0) || order.status==='cancelled' && !order.closedDebtRecovery) return null
  if (order.tableSessionStatus==='closed') return {
    label:order.closedDebtRecovery?.status==='available'&&!requiresCarryoverVerification(order)&&hasAnyCashierTender(actions)?'查看补收入口':'核对原账',
    hint:requiresCarryoverVerification(order)?'商品已取消，先核对交付和实收。':'按原单核对补收条件。',
    targetId:`cashier-funds-${order.id}`,
  }
  if (!hasAnyCashierTender(actions)) return {label:'查看原单',hint:'需有收款权限的员工处理'}
  return {label:'收款',hint:'按本单剩余应收收款。'}
}

function ManualCollectionPanel({ order: sourceOrder, actions, busyKey, onMutation, onCreateOnlinePayment, onCheckDining }: {
  order: CashierWorkbenchOrder
  actions: CashierWorkbenchView['actions']
  busyKey: string | null
  onMutation(key: string, endpoint: string, body: unknown, successMessage: string): Promise<boolean>
  onCheckDining?: (order:CashierWorkbenchOrder)=>Promise<boolean>
  onCreateOnlinePayment?: (input: Readonly<CashierOnlinePaymentInput>) => Promise<OnlinePaymentAction | null>
}) {
  const directBasis=sourceOrder.carryoverReview?.canCollect?sourceOrder.carryoverReview.basis:null
  const order:CashierWorkbenchOrder=directBasis?{...sourceOrder,outstandingAmountMinor:directBasis.maximumAmountMinor,
    closedDebtRecovery:{...sourceOrder.closedDebtRecovery!,kind:'consumption',status:'available'}}:sourceOrder
  const [provider, setProvider] = useState<'cash' | 'physical_pos' | 'external_manual' | null>(null)
  const [receiptReference, setReceiptReference] = useState('')
  const [terminalId, setTerminalId] = useState('')
  const [externalMethodCode, setExternalMethodCode] = useState<'bank_transfer' | 'mobile_wallet' | 'stored_value_voucher' | 'corporate_account' | 'other'>('bank_transfer')
  const [collectionNote, setCollectionNote] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [onlineAction, setOnlineAction] = useState<OnlinePaymentAction | null>(null)
  const [showScanner, setShowScanner] = useState(false)
  const [onlineError, setOnlineError] = useState<string | null>(null)
  const [recollectionReason, setRecollectionReason] = useState('')
  const [recollectionConfirmed, setRecollectionConfirmed] = useState(false)
  const closedTableSession = order.tableSessionStatus === 'closed'
  const recovery = order.closedDebtRecovery
  const consumptionDebt=recovery?.kind==='consumption'
  const ticketDining=recovery?.kind==='ticket_dining'
  const [collectionAmount,setCollectionAmount]=useState('')
  const amountMinor=collectionAmount.trim()?Math.round(Number(collectionAmount)*100):order.outstandingAmountMinor
  const validAmount=(!collectionAmount.trim()||/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(collectionAmount.trim()))&&Number.isSafeInteger(amountMinor)&&amountMinor>0&&amountMinor<=order.outstandingAmountMinor
  useEffect(()=>{setOnlineAction(null);setConfirmed(false);setShowScanner(false)},[order.id,order.outstandingAmountMinor,recovery?.status])
  const recoveryDescription = ticketDining
    ? `购票会员已确认本次补菜款 ¥${(order.outstandingAmountMinor/100).toFixed(2)}，请按原餐饮单登记实际收款。`
    : `原营业日 ${recovery?.originalBusinessDate ?? order.businessDate ?? '待核对'}；仅登记当前实际收到的款项，按当前营业日入账并关联原订单，原桌次保持关闭。`
  const selectedProviderAllowed = !closedTableSession || provider === null
    || (provider === 'cash' ? actions.canRecordManualCash : provider === 'physical_pos' ? actions.canRecordManualPos : actions.canRecordManualExternal)
  useEffect(() => {
    if (!selectedProviderAllowed) { setProvider(null); setConfirmed(false) }
  }, [selectedProviderAllowed])
  const activeOnlinePayment = unresolvedOriginalPayment(order)
  const canCreateOnline = actions.canInitiateOnlinePayment
    && (!closedTableSession || consumptionDebt && recovery?.status==='available')
    && actions.onlinePaymentProvider !== null
    && onCreateOnlinePayment !== undefined
  const requiresRecollectionAuthorization = needsRefundAuthorization(order) && order.outstandingAmountMinor > 0
  const canCollect = (order.status !== 'cancelled'||consumptionDebt) && order.outstandingAmountMinor > 0
    && (closedTableSession ? recovery?.status === 'available' : !requiresRecollectionAuthorization)
    && (canCreateOnline || actions.canRecordManualCash || actions.canRecordManualPos || actions.canRecordManualExternal)
  if (closedTableSession && order.outstandingAmountMinor > 0 && recovery?.status !== 'available' && recovery?.status !== 'authorization_required') {
    const guidance = recovery?.status === 'pending_payment'
      ? '原付款结果尚未确认，暂不能补收或发起新线上付款。请在下方原付款记录查询渠道结果；没有查询入口或权限时，请交给具备渠道查单权限的财务核对。已放开重试的原付款也必须先核对。'
      : recovery?.status === 'permission_required'
        ? (consumptionDebt?'当前账号没有“收取历史欠款”权限，请交给授权收银处理。':'当前账号没有处理已关桌欠款的权限，请交给具备全桌订单和退款后重新收款权限的财务处理。')
        : recovery?.status === 'ineligible'
          ? recovery?.reviewReason??'本单不在受控历史补收范围，请交财务核对原订单、关桌前欠款和收退款记录。'
          : '历史补收资格尚未确认，请刷新后核对；仍无法确认时交财务处理。'
    return <div className="cashier-manual-collection is-blocked" aria-label="已关桌订单补收">
      <div><strong>已关桌订单补收</strong><small>{recoveryDescription}</small></div>
      <p className="cashier-guidance" role="status">{guidance}</p>
    </div>
  }
  if (requiresRecollectionAuthorization) {
    const canAuthorize = actions.canAuthorizeRecollection === true
    const authorizationKey = `refund-recollection-authorize-${order.id}`
    const authorize = async () => {
      if (!canAuthorize || recollectionReason.trim().length < 4) return
      if (!recollectionConfirmed) { setRecollectionConfirmed(true); return }
      const completed = await onMutation(
        authorizationKey,
        `/api/orders/${encodeURIComponent(order.id)}/recollection-authorizations`,
        { reason: recollectionReason.trim() },
        closedTableSession
          ? '已授权本单历史欠款补收，请登记实际收到的款项。授权限时有效，原桌次保持关闭。'
          : '已授权本单重新收款。服务补偿保持有效；授权仅适用于当前余额且会自动过期，请选择实际收款方式。',
      )
      if (completed) { setRecollectionReason(''); setRecollectionConfirmed(false) }
    }
    return <div className="cashier-manual-collection is-blocked" aria-label={closedTableSession ? '已关桌订单补收授权' : '退款后重新收款授权'}>
      <div><strong>{closedTableSession ? '已关桌订单补收授权' : '退款后重新收款'}</strong><small>{closedTableSession ? recoveryDescription : '已完成退款不会自动恢复收款。需由收银确认客人仍要支付，再开启一次性收款。服务补偿不在本次收取，也不会被本授权撤销。'}</small></div>
      {canAuthorize ? <div className="cashier-manual-result">
        <label className="cashier-field"><span>重新收款原因</span><textarea value={recollectionReason} maxLength={500}
          placeholder="至少4个字，例如：原渠道退款后，顾客确认改用实体POS付款"
          onChange={(event) => { setRecollectionReason(event.target.value); setRecollectionConfirmed(false) }} /></label>
        {recollectionConfirmed && <p className="cashier-guidance">请再次确认：退款已完成，顾客明确同意重新支付 ¥{formatAmount(order.outstandingAmountMinor)}；服务补偿保持有效。本授权仅限本单、限时且只可使用一次。</p>}
        <div className="cashier-action-row"><button type="button" className="cashier-primary-action"
          disabled={busyKey !== null || recollectionReason.trim().length < 4}
          onClick={() => void authorize()}>{busyKey === authorizationKey ? <LoaderCircle className="is-spinning" size={17} /> : null}{recollectionConfirmed ? '确认授权重新收款' : '核对并继续'}</button></div>
      </div> : <p className="cashier-guidance">{closedTableSession
        ? '当前账号无“授权退款后重新收款”权限，请交给具备全桌订单和退款后重新收款权限的财务处理。'
        : '当前账号无“授权退款后重新收款”权限，请交给具备退款复核权限的收银处理。'}</p>}
    </div>
  }
  if(closedTableSession&&!consumptionDebt&&!ticketDining&&order.settlementException&&['automatic_cutoff','customer_left'].includes(order.settlementException.reasonCode))return <div className="cashier-manual-collection is-blocked" role="status">历史账单仅供核对：原关桌记录不等于已付款或实际欠款。请核对送达、线下实收和原结算例外；本页不会自动恢复收款。</div>
  if (!canCollect) return closedTableSession && recovery?.status === 'available' && order.outstandingAmountMinor > 0
    ? <div className="cashier-manual-collection is-blocked" aria-label="已关桌订单补收"><div><strong>已关桌订单补收</strong><small>{recoveryDescription}</small></div><p className="cashier-guidance">当前账号没有人工收款登记权限，请交给具备对应收款方式权限的财务处理。</p></div>
    : !closedTableSession&&order.status!=='cancelled'&&order.outstandingAmountMinor>0
      ? <div className="cashier-manual-collection is-blocked" role="status"><strong>收款方式暂不可用</strong><p>当前账号或门店未开放可用的收款方式，请交给有收款权限的员工处理；无需先完成制作。</p></div>
      : null
  const mutationKey = provider === null ? '' : `manual-payment-${provider}-${order.id}`

  async function currentDiningApproval(){
    return !order.confirmedTicketDiningMinor || await onCheckDining?.(order) === true
  }
  async function chooseTender(next:'cash'|'physical_pos'|'external_manual'){
    if(await currentDiningApproval())setProvider(next)
  }
  async function createPayment(method: 'native_qr' | 'auth_code', customerAuthCode?: string) {
    if (!canCreateOnline || !validAmount || actions.onlinePaymentProvider === null) return false
    if(!await currentDiningApproval())return false
    setOnlineError(null)
    const action = await onCreateOnlinePayment({
      orderId: order.id,
      ...(consumptionDebt?{expectedOutstandingMinor:order.outstandingAmountMinor,amountMinor}:{}),
      ...(order.ticketDiningConfirmationId?{ticketDiningConfirmationId:order.ticketDiningConfirmationId}:{}),
      ...(directBasis?{carryoverCollection:{basis:directBasis,receivableMinor:directBasis.maximumAmountMinor}}:{}),
      provider: actions.onlinePaymentProvider,
      method,
      ...(customerAuthCode === undefined ? {} : { customerAuthCode }),
    })
    if (action === null) {
      setOnlineError('请核对上方的原付款结果。')
      return false
    }
    setOnlineAction(action.status === 'resolved' ? null : action)
    setShowScanner(false)
    return true
  }

  async function submit() {
    if (!canCollect || !validAmount || !selectedProviderAllowed || provider === null || (provider !== 'cash' && receiptReference.trim().length < 3)) return
    if (provider === 'physical_pos' && terminalId.trim().length < 2) return
    if (provider === 'external_manual' && collectionNote.trim().length < 2) return
    if(!await currentDiningApproval())return
    if (!confirmed) { setConfirmed(true); return }
    const completed = await onMutation(
      mutationKey,
      ticketDining?'/api/payments/manual/closed-debt':'/api/payments/manual',
      {
        orderId: order.id,
        ...(ticketDining?{closedDebtGuard:{amountMinor:order.outstandingAmountMinor,authorizationId:recovery.confirmationId}}:{}),
        ...(consumptionDebt?{expectedOutstandingMinor:order.outstandingAmountMinor,amountMinor}:{}),
      ...(order.ticketDiningConfirmationId?{ticketDiningConfirmationId:order.ticketDiningConfirmationId}:{}),
      ...(directBasis?{carryoverCollection:{basis:directBasis,receivableMinor:directBasis.maximumAmountMinor}}:{}),
        provider,
        method: provider === 'cash' ? 'cash' : provider === 'physical_pos' ? 'card' : 'manual',
        ...(provider === 'cash' ? {} : { receiptReference: receiptReference.trim() }),
        ...(provider === 'physical_pos' && terminalId.trim() ? { terminalId: terminalId.trim() } : {}),
        ...(provider === 'external_manual' ? {
          externalMethodCode,
          collectionNote: collectionNote.trim(),
        } : {}),
      },
      closedTableSession
        ? '历史欠款补收已登记，实际收款按当前营业日入账并关联原订单；原桌次保持关闭。'
        : provider === 'cash'
        ? '现金收款已登记，订单支付状态已刷新；已配置收银打印路由时会生成支付凭条。'
        : provider === 'physical_pos'
          ? '实体POS收款已登记，订单支付状态已刷新；已配置收银打印路由时会生成支付凭条。'
          : '其他线下收款已登记，订单支付状态已刷新并进入日结对账。',
    )
    if (completed) {
      setProvider(null); setReceiptReference(''); setTerminalId(''); setCollectionNote(''); setConfirmed(false)
    }
  }

  const qrValue = onlineAction?.presentation === 'qr'
    && typeof onlineAction.payload?.qrCodeUrl === 'string' ? onlineAction.payload.qrCodeUrl : null

  return <div className="cashier-manual-collection">
    {!!order.confirmedTicketDiningMinor && order.outstandingAmountMinor>0 && !activeOnlinePayment &&
      <strong className="cashier-ticket-supplement">退票菜款 · 顾客待补收 ¥{formatAmount(order.confirmedTicketDiningMinor)}</strong>}
    <div><strong>{closedTableSession ? '已关桌订单补收' : '现场收款'}</strong><small>{directBasis?'按原单金额发起收款 ¥':'剩余应收 ¥'}{formatAmount(order.outstandingAmountMinor)}；{closedTableSession ? recoveryDescription : order.recollectionAuthorization != null ? '退款后重新收款授权已生效，请在到期前完成一次实际收款。' : '可让顾客扫二维码、扫顾客付款码，或登记已实际收到的现金/POS/其他款项。'}</small></div>
    {directBasis&&<p className="cashier-guidance">发起收款将按上方原单金额保留应收，可分次支付；无需先完成制作或核对流程。原订单商品及桌次状态保持。{directBasis.orderNote?`原单备注：${directBasis.orderNote}`:''}</p>}
    {consumptionDebt&&<label className="cashier-field"><span>本次收款金额（元，留空收取全部剩余欠款）</span><input inputMode="decimal" value={collectionAmount} placeholder={formatAmount(order.outstandingAmountMinor)} onChange={event=>{setCollectionAmount(event.target.value);setConfirmed(false);setOnlineAction(null)}}/>{!validAmount&&<small role="alert">请输入不超过剩余欠款的正数金额</small>}</label>}
    {(!closedTableSession||consumptionDebt) && onlineAction !== null && onlineAction.status !== 'failed' ? <div className="cashier-manual-result" aria-live="polite">
      {qrValue !== null ? <><CashierPaymentQr value={qrValue} /><strong>请顾客扫码付款</strong><p>实际到账以渠道回传为准；长时间无结果时可保留本次待核对并重新收款。</p></>
        : <><strong>{onlineAction.status === 'unknown' ? '正在核对原付款' : '顾客付款码已受理'}</strong><p>实际到账以支付渠道回传为准；长时间无结果时可放开新的收款尝试。</p></>}
      <button type="button" className="cashier-quiet-action" onClick={() => setOnlineAction(null)}>暂时收起</button>
    </div> : null}
    {(!closedTableSession||consumptionDebt) && activeOnlinePayment !== undefined && <p className="cashier-guidance">原支付结果尚未确认，请先查询原付款。结果未知时改用其他方式可能重复到账；原记录会保留，多收须核对处理。</p>}
    <>
      {provider === null || !selectedProviderAllowed ? <div className="cashier-action-row">
        {canCreateOnline && <button type="button" className="cashier-primary-action" disabled={busyKey !== null||!validAmount} onClick={() => void createPayment('native_qr')}><QrCode size={17} />出示付款二维码</button>}
        {canCreateOnline && <button type="button" className="cashier-secondary-action" disabled={busyKey !== null||!validAmount} onClick={() => setShowScanner(true)}><ScanLine size={17} />扫顾客付款码</button>}
        {actions.canRecordManualCash && <button type="button" className="cashier-primary-action" disabled={busyKey !== null} onClick={() => void chooseTender('cash')}>登记现金收款</button>}
        {actions.canRecordManualPos && <button type="button" className="cashier-secondary-action" disabled={busyKey !== null} onClick={() => void chooseTender('physical_pos')}>登记实体POS收款</button>}
        {actions.canRecordManualExternal && <button type="button" className="cashier-secondary-action" disabled={busyKey !== null} onClick={() => void chooseTender('external_manual')}>登记其他线下收款</button>}
      </div> : <div className="cashier-manual-result">
        <strong>{manualCollectionLabel(provider)}</strong>
        <p>只在款项已经实际收到后登记。系统将记录当前登录员工、时间和凭证，不允许代填他人身份。</p>
        {provider === 'external_manual' && <label className="cashier-field"><span>实际收款方式</span><select value={externalMethodCode} onChange={(event) => { setExternalMethodCode(event.target.value as typeof externalMethodCode); setConfirmed(false) }}><option value="bank_transfer">银行转账</option><option value="mobile_wallet">其他扫码或数字钱包</option><option value="stored_value_voucher">储值卡或代金凭证</option><option value="corporate_account">公司账户结算</option><option value="other">其他经批准方式</option></select></label>}
        {provider === 'cash' ? <p className="cashier-guidance">现金记账编号由系统自动生成，无需填写。</p> : <label className="cashier-field"><span>{provider === 'physical_pos' ? 'POS小票/交易号' : '外部交易号或凭证号'}</span><input value={receiptReference} maxLength={256} placeholder={provider === 'physical_pos' ? '例如 POS-20260824-0001' : '填写可供日结核对的真实凭证号'} onChange={(event) => { setReceiptReference(event.target.value); setConfirmed(false) }} /></label>}
        {provider === 'physical_pos' && <label className="cashier-field"><span>POS终端编号</span><input value={terminalId} maxLength={128} placeholder="例如 POS-01" onChange={(event) => { setTerminalId(event.target.value); setConfirmed(false) }} /></label>}
        {provider === 'external_manual' && <label className="cashier-field"><span>收款说明</span><textarea value={collectionNote} maxLength={500} placeholder="说明收款平台、核对对象或其他可复核信息" onChange={(event) => { setCollectionNote(event.target.value); setConfirmed(false) }} /></label>}
        {confirmed && <p className="cashier-guidance">请再次核对：已经实际收到{manualCollectionAmountLabel(provider)} ¥{formatAmount(amountMinor)}，{provider === 'cash' ? '记账编号将自动生成' : `凭证号为“${receiptReference.trim()}”`}。{closedTableSession ? '确认后按当前营业日计入收款和对账，并关联原订单；原桌次保持关闭。' : '确认后将计入收款和对账，并在订单收清后允许继续结台。'}</p>}
        <div className="cashier-action-row">
          <button type="button" className="cashier-quiet-action" disabled={busyKey !== null} onClick={() => { setProvider(null); setConfirmed(false) }}>返回</button>
          <button type="button" className="cashier-primary-action" disabled={busyKey !== null || !validAmount || (provider !== 'cash' && receiptReference.trim().length < 3) || (provider === 'physical_pos' && terminalId.trim().length < 2) || (provider === 'external_manual' && collectionNote.trim().length < 2)} onClick={() => void submit()}>
            {busyKey === mutationKey ? <LoaderCircle className="is-spinning" size={17} /> : null}{confirmed ? `确认已收到${manualCollectionAmountLabel(provider)}` : '核对并继续'}
          </button>
        </div>
      </div>}
      {(!closedTableSession||consumptionDebt) && onlineAction?.status === 'failed' && <p className="cashier-guidance">上一次线上收款未成功，可重新生成二维码、重新扫码或改用现场收款。</p>}
      {(!closedTableSession||consumptionDebt) && onlineError !== null && <p className="cashier-guidance" role="alert">{onlineError}</p>}
    </>
    {showScanner && canCreateOnline && <CustomerPaymentCodeScanner
      tableCode={order.tableCode}
      amountLabel={`¥${formatAmount(amountMinor)}`}
      onClose={() => setShowScanner(false)}
      onConfirm={(customerAuthCode) => createPayment('auth_code', customerAuthCode)}
    />}
  </div>
}

/**
 * Activity registrations stay in the same cashier screen, but are never
 * rendered as table orders and never reveal attendee contact data.  All
 * controls are capability-gated again by the server on command execution.
 */
function ActivityCashierPanel({ api,registrations, auth, actions, busyKey, onMutation,onOpenTicket }: {
  api:NormalizedApiClient
  onOpenTicket?:(ref:string)=>void
  registrations: readonly CashierWorkbenchActivityRegistration[]
  auth: StaffAuthView
  actions: CashierWorkbenchView['actions']
  busyKey: string | null
  onMutation(key: string, endpoint: string, body: unknown, successMessage: string): Promise<boolean>
}) {
  const [expandedId, setExpandedId] = useState<string | null>(() => new URLSearchParams(staffLocationSearch()).get('registrationId'))
  return <section className="cashier-activity-worklist" aria-label="活动收银工作台">
    <header>
      <span><b>活动收银</b><small>仅显示报名、支付、退款和库存名额恢复状态；不显示顾客联系方式。</small></span>
      <strong>当前已读取 {registrations.length} 项</strong>
    </header>
    {registrations.length === 0
      ? <p className="cashier-guidance">当前列表暂无活动收银明细。</p>
      : <div className="cashier-order-list">
        {registrations.map((registration) => <ActivityCashierRegistrationCard
          key={registration.id} api={api} onOpenTicket={onOpenTicket}
          registration={registration}
          auth={auth}
          actions={actions}
          busyKey={busyKey}
          expanded={expandedId === registration.id}
          onToggle={() => setExpandedId((current) => current === registration.id ? null : registration.id)}
          onMutation={onMutation}
        />)}
      </div>}
  </section>
}

type PackageRefundAttempt = NonNullable<CashierWorkbenchActivityRegistration['compensationRetries']>[number]

function isUnresolvedChannelRetry(attempt:PackageRefundAttempt) {
  return !!attempt.previousPublicId && attempt.status==='processing'
    && ['submitted','submitting','manual_review'].includes(attempt.submissionState)
}

function PackageRefundHistory({registration,auth,busyKey,onMutation}:{
  registration:CashierWorkbenchActivityRegistration;auth:StaffAuthView;busyKey:string|null
  onMutation(key:string,endpoint:string,body:unknown,successMessage:string):Promise<boolean>
}){
  if(!registration.ticketNo)return null
  const pendingRetries=registration.compensationRetries?.filter(isUnresolvedChannelRetry) ?? []
  const shownPendingMinor=pendingRetries.reduce((sum,attempt)=>sum+attempt.amountMinor,0)
  const payment=registration.payment
  return <>
    {payment && registration.compensationRetries?.map(attempt=>{
      return <div key={attempt.id}>
        {attempt.lateSuccess && <div className="ticket-retry-note" role="status">
          <strong>{pendingRetries.length?'原笔已退':'原渠道已退'} ¥{formatAmount(attempt.amountMinor)}</strong>
          {!pendingRetries.length && <p>本笔补偿已结清，不能重复退款。</p>}
          {!pendingRetries.length && registration.refundHold && <p>原单另有退款流水待核对，暂停新申请。</p>}
          <details><summary>查看渠道回执</summary><p>原退款单 {attempt.publicId}</p>
            <p>渠道先报失败，随后确认退款成功。</p><p>成功回执 {attempt.providerReference}</p></details></div>}
        {isUnresolvedChannelRetry(attempt) && <div className="ticket-retry-note is-pending" role="status">
          <strong>重试待核对 ¥{formatAmount(attempt.amountMinor)}</strong>
          <p>{attempt.submissionState==='submitted'?'已发往渠道，等待最终回执。':'渠道受理结果待核对。'}本单暂停退款。</p>
          <details><summary>查看重试流水</summary><p>重试退款单 {attempt.publicId}</p>
            {attempt.merchantRefundId && <p>渠道查询单号 {attempt.merchantRefundId}</p>}
            <p>关联原退款单 {attempt.previousPublicId}</p>{attempt.evidence && <p>重试前核对凭据 {attempt.evidence}</p>}</details></div>}
        {attempt.evidence && !attempt.lateSuccess && !isUnresolvedChannelRetry(attempt) && <div className="ticket-retry-note">
          <strong>{attempt.status==='succeeded'?'重试退款成功':('原案重试 · '+refundStatusLabel(attempt.status))} · ¥{formatAmount(attempt.amountMinor)}</strong>
          <details><summary>查看原案核对记录</summary><p>原失败退款单 {attempt.previousPublicId}</p>
            <p>核对凭据 {attempt.evidence}</p><p>重试退款单 {attempt.publicId}</p>
            {attempt.providerReference && <p>本次回执 {attempt.providerReference}</p>}</details></div>}
        {attempt.status==='failed' && <FailedRefundCheck ticket={{
          paymentProvider:payment.provider,paymentTransaction:payment.providerTransactionId,paymentReference:payment.publicId,
          refundPublicId:attempt.publicId,channelReference:attempt.providerReference,refundReceiptMinor:attempt.amountMinor,
        }} canRequest={auth.permissions.includes('refund.request')} eligible={attempt.canRetry} busy={busyKey!==null}
          onRetry={evidence=>onMutation('package-refund-retry-'+attempt.id,
            '/api/staff/activity-operations/registrations/'+encodeURIComponent(registration.publicId)+'/compensation-retry',
            {failedRefundId:attempt.id,confirmedUnpaid:true,evidence},'核对记录已保存，重试已提交独立复核。')}/>}
      </div>
    })}
    {registration.refundHold && (registration.refundHold.pendingMinor>shownPendingMinor || registration.refundHold.failedMinor>0) && <div className="ticket-retry-note" role="status">
      {registration.refundHold.pendingMinor>shownPendingMinor && <p>退款办理中 ¥{formatAmount(registration.refundHold.pendingMinor-shownPendingMinor)}</p>}
      {registration.refundHold.failedMinor>0 && <p>退款失败待核对 ¥{formatAmount(registration.refundHold.failedMinor)}</p>}
    </div>}
  </>
}

function ActivityCashierRegistrationCard({ api,registration, auth, actions, busyKey, expanded, onToggle, onMutation,onOpenTicket }: {
  api:NormalizedApiClient
  onOpenTicket?:(ref:string)=>void
  registration: CashierWorkbenchActivityRegistration
  auth: StaffAuthView
  actions: CashierWorkbenchView['actions']
  busyKey: string | null
  expanded: boolean
  onToggle(): void
  onMutation(key: string, endpoint: string, body: unknown, successMessage: string): Promise<boolean>
}) {
  const [provider, setProvider] = useState<'cash' | 'physical_pos' | 'external_manual' | null>(null)
  const [receiptReference, setReceiptReference] = useState('')
  const [terminalId, setTerminalId] = useState('')
  const [externalMethodCode, setExternalMethodCode] = useState<'bank_transfer' | 'mobile_wallet' | 'stored_value_voucher' | 'corporate_account' | 'other'>('bank_transfer')
  const [collectionNote, setCollectionNote] = useState('')
  const [collectionConfirmed, setCollectionConfirmed] = useState(false)
  const [recollectionReason, setRecollectionReason] = useState('')
  const [refundReason, setRefundReason] = useState('')
  const [compensation,setCompensation]=useState(false)
  const [compensationAmount,setCompensationAmount]=useState('')
  const [disposition,setDisposition]=useState<'retain_fulfillment'|'stop_unstarted'>('retain_fulfillment')
  const [customerConfirmed,setCustomerConfirmed]=useState(false)
  const [refundRecovery,setRefundRecovery]=useState<ReturnType<typeof pendingActivityRefund>>(null)
  const [refundRecoveryError,setRefundRecoveryError]=useState('')
  const [refundRecoveryRevision,setRefundRecoveryRevision]=useState(0)
  useEffect(()=>{
    try{setRefundRecovery(pendingActivityRefund(auth.employee.id,registration.id));setRefundRecoveryError('')}
    catch(error){setRefundRecoveryError(error instanceof Error?error.message:'无法读取原活动退款，请先恢复设备存储。')}
  },[auth.employee.id,registration.id,busyKey,refundRecoveryRevision])
  const compensationMinor=yuanToMinor(compensationAmount)
  const serviceV3='serviceVersion' in registration && registration.serviceVersion===3
  const payment = registration.payment
  const lateSuccessPayments = registration.lateSuccessPayments ?? []
  const hasUnrefundedLateSuccess = lateSuccessPayments.length > 0
  const refund = payment?.refunds[0] ?? null
  const recollectionAuthorization = registration.recollectionAuthorization ?? null
  const isRefunded = registration.paymentStatus === 'refunded' || registration.status === 'refunded'
  const compensatedService=serviceV3 && 'serviceRefundDisposition' in registration && !!registration.serviceRefundDisposition
  const dueMinor = compensatedService ? 0 : isRefunded ? registration.paidAmountMinor : registration.amountDueMinor
  const onlineActionPending = payment !== null
    && (payment.provider === 'postar' || payment.provider === 'wechat')
    && (payment.status === 'created' || payment.status === 'pending')
    && (payment.providerTransactionId !== null
      || (payment.providerActionState !== null && payment.providerActionState !== 'failed'))
  const canManual = provider !== null
    && ((provider === 'cash' && actions.canRecordManualCash)
      || (provider === 'physical_pos' && actions.canRecordManualPos)
      || (provider === 'external_manual' && actions.canRecordManualExternal))
  const needsAuthorization = isRefunded && dueMinor > 0 && recollectionAuthorization === null
  const cashExpired = registration.cashTicketPending && registration.cashTicketDueAt && Date.parse(registration.cashTicketDueAt)<=Date.now()
  const canCollect = !cashExpired && dueMinor > 0 && refund === null && !onlineActionPending && !hasUnrefundedLateSuccess
    && (!needsAuthorization)
    && (actions.canRecordManualCash || (!registration.cashTicketPending && (actions.canRecordManualPos || actions.canRecordManualExternal)))
  const canRequestRefund = payment !== null && payment.remainingRefundableMinor > 0 && !registration.refundHold
    && (!refund || ['succeeded','rejected','failed'].includes(refund.status)) && actions.canRequestRefund
  const collectionKey = provider === null ? '' : `activity-manual-payment-${provider}-${registration.id}`

  async function submitCollection() {
    if (!canManual || provider === null || !collectionConfirmed || (provider !== 'cash' && receiptReference.trim().length < 3)) return
    if (provider === 'physical_pos' && terminalId.trim().length < 2) return
    if (provider === 'external_manual' && collectionNote.trim().length < 2) return
    const completed = await onMutation(
      collectionKey,
      `/api/activity-registrations/${encodeURIComponent(registration.publicId)}/manual-collections`,
      {
        provider,
        method: provider === 'cash' ? 'cash' : provider === 'physical_pos' ? 'card' : 'manual',
        ...(provider === 'cash' ? {} : { receiptReference: receiptReference.trim() }),
        ...(provider === 'physical_pos' ? { terminalId: terminalId.trim() } : {}),
        ...(provider === 'external_manual' ? { externalMethodCode, collectionNote: collectionNote.trim() } : {}),
      },
      '活动现场收款已登记，并已写入日结对账。',
    )
    if (completed) {
      setProvider(null); setReceiptReference(''); setTerminalId(''); setCollectionNote(''); setCollectionConfirmed(false)
    }
  }

  return <article className="cashier-order cashier-activity-registration" data-cashier-activity-registration-id={registration.id}>
    <button type="button" className="cashier-order-toggle" aria-expanded={expanded} onClick={onToggle}>
      <span><b>{registration.activityTitle}</b>{registration.ticketNo && <small>含入场套餐 · 票号 <b>{registration.ticketNo}</b></small>}<small>{shortReference(registration.publicId)} · {registration.partySize} 人 · {formatTime(registration.startsAt)}</small></span>
      <span><strong>¥{formatAmount(isRefunded ? registration.paidAmountMinor : dueMinor)}</strong><em>{hasUnrefundedLateSuccess ? `旧款待退款 ${lateSuccessPayments.length} 笔` : registration.cashTicketPending ? '门票待收现金' : paymentStatusLabel(registration.paymentStatus)}</em></span>
      <ChevronDown size={18} className={expanded ? 'is-open' : ''} />
    </button>
    {expanded && <div className="cashier-order-detail">
      <section>
        {registration.ticketNo && <PackageRefundHistory registration={registration} auth={auth} busyKey={busyKey} onMutation={onMutation}/>}
        <h3>{registration.cashTicketPending ? '现金购票单' : '活动报名记录'}</h3>
        {registration.cashTicketPending && <p>购票单号 {registration.publicId}{registration.cashTicketDueAt && ' · 付款截止 '+formatTime(registration.cashTicketDueAt)}{cashExpired && ' · 已超时，请顾客重新选票。'}</p>}
        <div className="cashier-line"><span><b>活动编号</b><small>{shortReference(registration.activityPublicId)} · 报名状态：{businessStatus(registration.status,'registration')}</small></span><strong>{registration.partySize} 人</strong></div>
        <p className="cashier-workbench-boundary">本页不显示或导出顾客联系方式。{registration.serviceVersion===4 ? '门票退票由门店按原票办理。' : serviceV3 ? '顾客可在小程序申请符合条件的整份退订，申请统一进入本页审核。员工代办的退款须由另一名有权限的员工复核。' : '旧版报名如需退款，请联系门店办理。员工代办的退款须由另一名有权限的员工复核。'}</p>
      </section>
      <section>
        <h3>收款、退款与再次收款</h3>
        {registration.serviceVersion===4 && payment && ['succeeded','partially_refunded','refunded'].includes(payment.status) && auth.permissions.includes('order.bill.print') && <TicketReceiptButton key={payment.publicId} api={api} paymentId={payment.id}/>}
        {hasUnrefundedLateSuccess && <div className="cashier-channel-pending">
          <strong>旧报名付款晚到成功，需先退款处理</strong>
          <p>以下旧周期收款不会记入当前报名，也不能被忽略。所有仍有可退余额的旧款完成退款前，系统会阻止当前报名继续收款。</p>
          <label className="cashier-field"><span>旧款退款原因</span><textarea value={refundReason} maxLength={1000} placeholder="至少2个字；说明旧付款晚到成功，需要原路退款" onChange={(event) => setRefundReason(event.target.value)} /></label>
          {lateSuccessPayments.map((lateSuccessPayment) => {
            const canRequestLateRefund = mayRequestLateSuccessRefund(
              lateSuccessPayment,
              actions.canRequestRefund,
            )
            return <div className="cashier-line" key={lateSuccessPayment.publicId}>
              <span><b>旧款 {shortReference(lateSuccessPayment.publicId)}</b><small>到账 ¥{formatAmount(lateSuccessPayment.amountMinor)} · 仍需原路退 ¥{formatAmount(lateSuccessPayment.remainingRefundableMinor)}</small></span>
              <span>
                {lateSuccessPayment.refundStatus !== null && <small>最近退款：{refundStatusLabel(lateSuccessPayment.refundStatus)}</small>}
                {canRequestLateRefund && <button type="button" className="cashier-danger-action" disabled={busyKey !== null || refundReason.trim().length < 2} onClick={() => void onMutation(
                  `activity-late-success-refund-${registration.id}-${lateSuccessPayment.publicId}`,
                  `/api/staff/community-activity-registrations/${encodeURIComponent(registration.publicId)}/refunds`,
                  { paymentPublicId: lateSuccessPayment.publicId, reason: refundReason.trim() },
                  '旧报名的延迟到账退款申请已提交，等待非申请人复核。',
                )}>{lateSuccessRefundActionLabel(lateSuccessPayment.refundStatus)}</button>}
              </span>
            </div>
          })}
          {!actions.canRequestRefund && <p className="cashier-guidance">当前账号不能发起退款，请交给有退款申请权限的收银或管理人员。</p>}
        </div>}
        {onlineActionPending && <p className="cashier-channel-pending">这笔活动付款已经向线上渠道发起，系统已锁定其他收款入口。请先等待或查询渠道结果，避免重复收款。</p>}
        {needsAuthorization && <div className="cashier-manual-collection is-blocked">
          <div><strong>退款后重新收款</strong><small>退款已释放活动名额和套餐库存；重新收款前会重新校验活动名额、套餐名额和物料库存。</small></div>
          {actions.canAuthorizeRecollection ? <>
            <label className="cashier-field"><span>重新收款原因</span><textarea value={recollectionReason} maxLength={500} placeholder="至少4个字，例如：顾客确认改用实体POS付款" onChange={(event) => setRecollectionReason(event.target.value)} /></label>
            <button type="button" className="cashier-primary-action" disabled={busyKey !== null || recollectionReason.trim().length < 4} onClick={() => void onMutation(
              `activity-recollection-authorize-${registration.id}`,
              `/api/activity-registrations/${encodeURIComponent(registration.publicId)}/recollection-authorizations`,
              { reason: recollectionReason.trim() },
              '已授权一次活动重新收款；实际收款前仍会重新占用名额和库存。',
            )}>授权重新收款</button>
          </> : <p className="cashier-guidance">当前账号不能授权退款后重新收款，请交给有该权限的收银或管理人员。</p>}
        </div>}
        {recollectionAuthorization !== null && <p className="cashier-guidance">已授权一次重新收款 ¥{formatAmount(recollectionAuthorization.amountMinor)}，到 {formatTime(recollectionAuthorization.expiresAt)} 前有效；若名额或库存不足，收款会被安全拒绝。</p>}
        {canCollect && <div className="cashier-manual-collection">
          <div><strong>登记活动现场收款</strong><small>应收 ¥{formatAmount(dueMinor)}；仅在实际收到款项后登记，凭证会和当前员工、时间一起进入审计与日结。</small></div>
          {provider === null ? <div className="cashier-action-row">
            {actions.canRecordManualCash && <button type="button" className="cashier-primary-action" disabled={busyKey !== null} onClick={() => setProvider('cash')}>登记现金</button>}
            {!registration.cashTicketPending && actions.canRecordManualPos && <button type="button" className="cashier-secondary-action" disabled={busyKey !== null} onClick={() => setProvider('physical_pos')}>登记实体POS</button>}
            {!registration.cashTicketPending && actions.canRecordManualExternal && <button type="button" className="cashier-secondary-action" disabled={busyKey !== null} onClick={() => setProvider('external_manual')}>登记其他方式</button>}
          </div> : <div className="cashier-manual-result">
            {provider === 'external_manual' && <label className="cashier-field"><span>实际收款方式</span><select value={externalMethodCode} onChange={(event) => { setExternalMethodCode(event.target.value as typeof externalMethodCode); setCollectionConfirmed(false) }}><option value="bank_transfer">银行转账</option><option value="mobile_wallet">其他扫码或数字钱包</option><option value="stored_value_voucher">储值卡或代金凭证</option><option value="corporate_account">公司账户结算</option><option value="other">其他经批准方式</option></select></label>}
            {provider === 'cash' ? <p className="cashier-guidance">现金记账编号由系统自动生成，无需填写。</p> : <label className="cashier-field"><span>{provider === 'physical_pos' ? 'POS小票/交易号' : '外部交易号或凭证号'}</span><input value={receiptReference} maxLength={256} onChange={(event) => { setReceiptReference(event.target.value); setCollectionConfirmed(false) }} /></label>}
            {provider === 'physical_pos' && <label className="cashier-field"><span>POS终端编号</span><input value={terminalId} maxLength={128} onChange={(event) => { setTerminalId(event.target.value); setCollectionConfirmed(false) }} /></label>}
            {provider === 'external_manual' && <label className="cashier-field"><span>收款说明</span><textarea value={collectionNote} maxLength={500} onChange={(event) => { setCollectionNote(event.target.value); setCollectionConfirmed(false) }} /></label>}
            {collectionConfirmed && <p className="cashier-guidance">请确认已实际收到 ¥{formatAmount(dueMinor)}。{provider === 'cash' ? '系统将生成现金收款编号。' : '收款凭证：'+receiptReference.trim()+'。'}提交后会计入收款与日结。</p>}
            <div className="cashier-action-row"><button type="button" className="cashier-quiet-action" disabled={busyKey !== null} onClick={() => { setProvider(null); setCollectionConfirmed(false) }}>返回</button><button type="button" className="cashier-primary-action" disabled={busyKey !== null || (provider !== 'cash' && receiptReference.trim().length < 3) || (provider === 'physical_pos' && terminalId.trim().length < 2) || (provider === 'external_manual' && collectionNote.trim().length < 2)} onClick={() => { if (!collectionConfirmed) setCollectionConfirmed(true); else void submitCollection() }}>{collectionConfirmed ? '确认已实际收款' : '核对并继续'}</button></div>
          </div>}
        </div>}
        {refundRecoveryError&&<div role="alert"><p>{refundRecoveryError}</p><button type="button" disabled={busyKey!==null} onClick={()=>setRefundRecoveryRevision(value=>value+1)}>重新读取原退款记录</button></div>}
        {refundRecovery && !registration.compensationRetries?.some(isUnresolvedChannelRetry) && <div className="cashier-refund-form" role="status">
          <h4>原活动退款申请待核对</h4>
          <p>原原因：{refundRecovery.body.reason}；{refundRecovery.body.amountMinor===undefined?'未使用整份退订':`补偿 ¥${formatAmount(refundRecovery.body.amountMinor)}，${refundRecovery.body.disposition==='stop_unstarted'?'停止尚未制作部分':'按原约定继续履约'}`}。恢复原内容，不新增申请。</p>
          <button type="button" disabled={busyKey!==null||!actions.canRequestRefund||!!refundRecoveryError} onClick={()=>void onMutation(`activity-refund-request-${registration.id}`,
            `/api/staff/community-activity-registrations/${encodeURIComponent(registration.publicId)}/refunds`,refundRecovery.body,'原活动退款申请已核对，请按当前审核状态继续。')}>恢复原活动退款申请</button>
        </div>}
        {registration.serviceVersion===4 && actions.canRequestRefund && onOpenTicket && <button type="button" disabled={busyKey!==null} onClick={()=>onOpenTicket(registration.publicId)}>退款 · 办理原票</button>}
        {registration.serviceVersion!==4 && canRequestRefund && !refundRecovery && !refundRecoveryError && <div className="cashier-refund-form">
          <h4>发起活动退款</h4>
          <p className="cashier-guidance">本次原付款还可退 ¥{formatAmount(payment.remainingRefundableMinor)}。申请后由非申请人复核，再走原渠道执行；顾客端整份退订申请也进入原审核队列。</p>
          {serviceV3&&<label className="cashier-field"><span>退款处理</span><select aria-label="活动退款处理" value={compensation?'compensation':'unused'} onChange={event=>{setCompensation(event.target.value==='compensation');setCustomerConfirmed(false)}}><option value="unused">未使用整份退订</option><option value="compensation">已核定的补偿退款</option></select></label>}
          {serviceV3&&compensation&&<>
            <label className="cashier-field"><span>本次补偿金额（元）</span><input inputMode="decimal" value={compensationAmount} onChange={event=>{setCompensationAmount(event.target.value);setCustomerConfirmed(false)}}/></label>
            <label className="cashier-field"><span>剩余内容安排</span><select aria-label="剩余内容安排" value={disposition} onChange={event=>{setDisposition(event.target.value as typeof disposition);setCustomerConfirmed(false)}}><option value="retain_fulfillment">按原约定继续履约</option><option value="stop_unstarted">停止尚未制作部分</option></select></label>
            <p className="cashier-guidance">已入场、已制作和已取走的事实保留。选择停止尚未制作部分前，管理者须先在活动异常处理中停妥并核对原号；仅填写退款不会代替停做。关联加购仍须按原号交接。</p>
            <label><input type="checkbox" checked={customerConfirmed} onChange={event=>setCustomerConfirmed(event.target.checked)}/>已与顾客确认退款金额及剩余内容安排</label>
          </>}
          <label className="cashier-field"><span>退款原因</span><textarea value={refundReason} maxLength={1000} placeholder="至少2个字；说明活动、原收款和退款原因" onChange={(event) => {setRefundReason(event.target.value);setCustomerConfirmed(false)}} /></label>
          <button type="button" className="cashier-danger-action" disabled={busyKey !== null || refundReason.trim().length < 2 || compensation&&(!serviceV3||!customerConfirmed||compensationMinor===null||compensationMinor<=0||compensationMinor>payment.remainingRefundableMinor)} onClick={() => void onMutation(
            `activity-refund-request-${registration.id}`,
            `/api/staff/community-activity-registrations/${encodeURIComponent(registration.publicId)}/refunds`,
            { reason: refundReason.trim(),...(serviceV3&&compensation?{amountMinor:compensationMinor,disposition,customerConfirmed:true}:{}) },
            '活动退款申请已提交，等待非申请人复核。',
          )}>{compensation?'提交补偿退款申请':'发起整份退款'}</button>
        </div>}
        {refund !== null && <ActivityRefundBlock key={refund.id}
          refund={refund}
          payment={payment!}
          auth={auth}
          actions={actions}
          busyKey={busyKey}
          onMutation={onMutation}
        />}
      </section>
    </div>}
  </article>
}

function ActivityRefundBlock({ refund, payment, auth, actions, busyKey, onMutation }: {
  refund: CashierWorkbenchRefund
  payment: CashierWorkbenchPayment
  auth: StaffAuthView
  actions: CashierWorkbenchView['actions']
  busyKey: string | null
  onMutation(key: string, endpoint: string, body: unknown, successMessage: string): Promise<boolean>
}) {
  const [decisionReason, setDecisionReason] = useState('')
  const [manualReceipt, setManualReceipt] = useState('')
  return <RefundBlock
    refund={refund}
    payment={payment}
    auth={auth}
    actions={actions}
    busyKey={busyKey}
    decisionReason={decisionReason}
    manualReceipt={manualReceipt}
    manualProvider={payment.provider === 'cash' || payment.provider === 'physical_pos' || payment.provider === 'external_manual'}
    onDecisionReason={(_, reason) => setDecisionReason(reason)}
    onManualReceipt={(_, receipt) => setManualReceipt(receipt)}
    onMutation={onMutation}
  />
}

function CashierPaymentQr({ value }: { value: string }) {
  const [image, setImage] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    void import('qrcode').then(({ default: QRCode }) => QRCode.toDataURL(value, {
      width: 260, margin: 1, errorCorrectionLevel: 'M',
    })).then((next) => { if (active) setImage(next) })
    return () => { active = false }
  }, [value])
  return image === null
    ? <LoaderCircle className="is-spinning" />
    : <img className="staff-payment-qr" src={image} alt="顾客扫码付款二维码" />
}

function PaymentBlock({
  payment,
  points,
  canSelectWholeOrder,
  closedTableSession = false,
  canReleaseHistoricalAttempt = false,
  canCloseUnpresentedHistory = false,
  closableUnpresentedPayment,
  auth,
  actions,
  busyKey,
  refundDraft,
  decisionReasons,
  manualReceipts,
  onOpenRefund,
  onChooseRefundScope,
  onCancelRefund,
  onToggleRefundItem,
  onRefundAmount,
  onRefundReason,
  onRefundPurpose,
  onSubmitRefund,
  onDecisionReason,
  onManualReceipt,
  onMutation,
}: {
  payment: CashierWorkbenchPayment
  points?: CashierWorkbenchOrder['points']
  canSelectWholeOrder: boolean
  closedTableSession?: boolean
  canReleaseHistoricalAttempt?:boolean
  canCloseUnpresentedHistory?: boolean
  closableUnpresentedPayment?: CashierClosableUnpresentedPayment
  auth: StaffAuthView
  actions: CashierWorkbenchView['actions']
  busyKey: string | null
  refundDraft: RefundDraft | null
  decisionReasons: Record<string, string>
  manualReceipts: Record<string, string>
  onOpenRefund(payment: CashierWorkbenchPayment): void
  onChooseRefundScope(payment: CashierWorkbenchPayment,scope:RefundDraft['scope']):void
  onCancelRefund(): void
  onToggleRefundItem(itemId: string, remainingMinor: number): void
  onRefundAmount(itemId: string, value: string): void
  onRefundReason(reason: string): void
  onRefundPurpose(purpose: import('../shared/refund-purpose').RefundPurpose):void
  onSubmitRefund(payment: CashierWorkbenchPayment): Promise<void>
  onDecisionReason(refundId: string, reason: string): void
  onManualReceipt(refundId: string, receipt: string): void
  onMutation(key: string, endpoint: string, body: unknown, successMessage: string): Promise<boolean>
}) {
  const [closeHistoryReason, setCloseHistoryReason] = useState<string | null>(null)
  const [closeHistoryConfirmed, setCloseHistoryConfirmed] = useState(false)
  const [retryReason,setRetryReason]=useState<string|null>(null)
  const [retryConfirmed,setRetryConfirmed]=useState(false)
  const canRelease=canReleaseHistoricalAttempt&&payment.provider==='postar'&&['created','pending'].includes(payment.status)&&payment.retryReleasedAt===null
  async function releaseHistoricalAttempt(){
    if(!canRelease||(retryReason?.trim().length??0)<4)return
    if(!retryConfirmed){setRetryConfirmed(true);return}
    if(await onMutation(`historical-retry-${payment.id}`,`/api/payments/${encodeURIComponent(payment.id)}/retry-release`,{reason:retryReason!.trim()},'已允许新的付款尝试，原付款仍继续核对；如迟到到账，将保留并提示多收。')){setRetryReason(null);setRetryConfirmed(false)}
  }
  const mayCloseHistory = closedTableSession && canCloseUnpresentedHistory
    && actions.canViewReconciliation
    && (payment.status === 'created' || payment.status === 'pending')
  const closedBatch = closableUnpresentedPayment?.payableKind === 'order_batch' ? closableUnpresentedPayment : null
  const closeHistoryKey = `payment-close-unpresented-history-${payment.id}`
  async function closeUnpresentedHistory() {
    if (!mayCloseHistory || (closeHistoryReason?.trim().length ?? 0) < 4) return
    if (!closeHistoryConfirmed) { setCloseHistoryConfirmed(true); return }
    const completed = await onMutation(closeHistoryKey,
      `/api/payments/${encodeURIComponent(payment.id)}/close-unpresented-history`,
      { reason: closeHistoryReason!.trim() },
      '原未外送付款已在本地作废，未执行渠道退款；请按刷新后的原订单状态继续核对历史欠款。')
    if (completed) { setCloseHistoryReason(null); setCloseHistoryConfirmed(false) }
  }
  const locallyClosedHistory = closedTableSession && payment.status === 'closed'
    && payment.localUnpresentedHistoryClosed === true
  const drafting = refundDraft?.paymentId === payment.id
  const goods = payment.refundableItems.filter(item=>item.remainingRefundableMinor>0&&!item.fundsOnly)
  const canChooseWhole = canSelectWholeOrder && goods.length>0
    && goods.reduce((total,item)=>total+item.remainingRefundableMinor,0)===payment.remainingRefundableMinor
  const selectedTotal = drafting
    ? Object.values(refundDraft.amounts).reduce((sum, value) => sum + (yuanToMinor(value) ?? 0), 0)
    : 0
  const validRefund = drafting
    && refundDraft.reason.trim().length >= 2
    && selectedTotal > 0
    && selectedTotal <= payment.remainingRefundableMinor
    && Object.entries(refundDraft.amounts).every(([itemId, amount]) => {
      const amountMinor = yuanToMinor(amount)
      const item = payment.refundableItems.find((candidate) => candidate.id === itemId)
      return amountMinor !== null
        && amountMinor > 0
        && item !== undefined
        && (!item.fundsOnly||['price_adjustment','duplicate_payment'].includes(refundDraft.purpose))
        && amountMinor <= item.remainingRefundableMinor
    })
  const refundItems = drafting ? payment.refundableItems.map(item => {
    const selected = refundDraft.amounts[item.id] !== undefined
    return <label className={`cashier-refund-item${selected ? ' is-selected' : ''}`} key={item.id}>
      <input type="checkbox" checked={selected}
        disabled={refundDraft.scope==='whole'||item.remainingRefundableMinor<=0
          || item.fundsOnly&&!['price_adjustment','duplicate_payment'].includes(refundDraft.purpose)}
        onChange={()=>onToggleRefundItem(item.id,item.remainingRefundableMinor)}/>
      <span><b>{item.productName}</b><small>原成交 ¥{formatAmount(item.totalAmountMinor)} · 剩余可退 ¥{formatAmount(item.remainingRefundableMinor)}</small></span>
      {selected&&refundDraft.scope!=='whole'&&<input type="text" inputMode="decimal" aria-label={`${item.productName}退款金额`}
        value={refundDraft.amounts[item.id]??''} onChange={event=>onRefundAmount(item.id,event.target.value)}/>}
    </label>
  }) : null
  const manualProvider = payment.provider === 'cash'
    || payment.provider === 'physical_pos'
    || payment.provider === 'external_manual'
  return <div className="cashier-payment-block" id={`cashier-payment-record-${payment.id}`} tabIndex={-1}>
    <div className="cashier-payment-heading">
      <span><b>{providerLabel(payment.provider)}</b><small>{shortReference(payment.publicId)} · {paymentStatusLabel(payment.status)}</small></span>
      <span><strong>¥{formatAmount(payment.amountMinor)}</strong><small>剩余可退 ¥{formatAmount(payment.remainingRefundableMinor)}</small></span>
    </div>

    {actions.canRequestRefund && payment.remainingRefundableMinor > 0 && !drafting && <button type="button" className="cashier-secondary-action" onClick={() => onOpenRefund(payment)}>
      选择原商品发起退款
    </button>}

    {canQueryOriginalPayment(payment, actions, closedTableSession)
      && (payment.status === 'created' || payment.status === 'pending' || locallyClosedHistory)
      && <div className="cashier-provider-query" id={`cashier-query-${payment.id}`} tabIndex={-1}>
      <p>{locallyClosedHistory
        ? '这笔原付款仅在本地作废。仍可核对渠道迟到结果，查询不会再次扣款或重开原桌。'
        : '这笔线上付款尚无明确结果。查询只读取支付渠道的签名结果，不会再次扣款。'}</p>
      <button
        type="button"
        className="cashier-secondary-action"
        disabled={busyKey !== null}
        onClick={() => void onMutation(
          `payment-provider-query-${payment.id}`,
          `/api/payments/${encodeURIComponent(payment.id)}/provider-query`,
          {},
          '已读取原付款核对结果，请以最新付款状态及渠道观察为准。',
        )}
      >{busyKey === `payment-provider-query-${payment.id}` ? <LoaderCircle className="is-spinning" size={17} /> : null}查询渠道结果</button>
    </div>}

    {canRelease&&<div className="cashier-provider-query" aria-label="历史付款重试">
      {retryReason===null?<button type="button" className="cashier-secondary-action" disabled={busyKey!==null} onClick={()=>setRetryReason('')}>核对后改用新付款</button>:<>
        <label className="cashier-field"><span>原付款核对情况</span><textarea value={retryReason} maxLength={500} onChange={event=>{setRetryReason(event.target.value);setRetryConfirmed(false)}}/></label>
        <p>请先查询原付款。此操作不代表原款已失败，也不会退款；原码仍可能到账，再次收款可能形成多收。</p>
        <button type="button" className="cashier-secondary-action" disabled={busyKey!==null||(retryReason.trim().length<4)} onClick={()=>void releaseHistoricalAttempt()}>{retryConfirmed?'确认保留原款并允许新付款':'核对并继续重试'}</button>
      </>}
    </div>}
    {mayCloseHistory && <div className="cashier-provider-query" aria-label="作废原未外送付款">
      {closedBatch && <div>
        <p><strong>{`整笔合并付款 ¥${formatAmount(closedBatch.totalAmountMinor)}`}</strong> · {closedBatch.currency}</p>
        <p>本订单分摊 ¥{formatAmount(payment.amountMinor)}。将作废整个合并付款，影响以下全部 {closedBatch.orderIds.length} 笔原订单；已结清订单不会因此获得补收资格。</p>
        <ul>{closedBatch.orderPublicIds.map((publicId, index) => <li key={closedBatch.orderIds[index] ?? publicId} style={{ overflowWrap: 'anywhere' }}>{publicId}</li>)}</ul>
      </div>}
      <p>服务器已核对这笔付款从未外送。本操作只作废本地付款记录，不会退款，也不会把未知渠道结果改为失败。</p>
      {closeHistoryReason === null
        ? <button type="button" className="cashier-secondary-action" disabled={busyKey !== null} onClick={() => setCloseHistoryReason('')}>{closedBatch ? '作废整个合并付款' : '作废未外送付款'}</button>
        : <>
          <label className="cashier-field"><span>作废核对依据</span><textarea value={closeHistoryReason} maxLength={500} placeholder="至少4个字，记录本次核对依据" onChange={event => { setCloseHistoryReason(event.target.value); setCloseHistoryConfirmed(false) }} /></label>
          {closeHistoryConfirmed && <p className="cashier-guidance">请确认{closedBatch ? `作废整个合并付款 ¥${formatAmount(closedBatch.totalAmountMinor)}，涉及以上全部 ${closedBatch.orderIds.length} 笔原订单` : `仅作废原付款 ${shortReference(payment.publicId)} 的本地记录`}；没有执行退款，后续补收仍需核对原欠款和授权。</p>}
          <div className="cashier-action-row">
            <button type="button" className="cashier-quiet-action" disabled={busyKey !== null} onClick={() => { setCloseHistoryReason(null); setCloseHistoryConfirmed(false) }}>返回</button>
            <button type="button" className="cashier-secondary-action" disabled={busyKey !== null || closeHistoryReason.trim().length < 4} onClick={() => void closeUnpresentedHistory()}>{closeHistoryConfirmed ? (closedBatch ? '确认作废整个合并付款' : '确认作废本地付款') : '核对并作废'}</button>
          </div>
        </>}
    </div>}

    {actions.canExecuteRefund && payment.provider === 'postar' && payment.refunds
      .filter((refund) => refund.status === 'processing')
      .map((refund) => <div className="cashier-provider-query" key={`refund-query-${refund.id}`}>
        <p>这笔线上退款正在等待渠道确认。查询只读取退款结果，不会再次提交退款。</p>
        <button
          type="button"
          className="cashier-secondary-action"
          disabled={busyKey !== null}
          onClick={() => void onMutation(
            `refund-provider-query-${refund.id}`,
            `/api/refunds/${encodeURIComponent(refund.id)}/provider-query`,
            {},
            '已完成退款渠道查询，结果已按渠道回传更新。',
          )}
        >{busyKey === `refund-provider-query-${refund.id}` ? <LoaderCircle className="is-spinning" size={17} /> : null}查询退款渠道结果</button>
      </div>)}

    {drafting && <div className="cashier-refund-form">
      <h4>选择本次退款商品和金额</h4>
      <label className="cashier-field"><span>本次处理</span><select value={refundDraft.purpose} onChange={event=>onRefundPurpose(event.target.value as RefundDraft['purpose'])}>
        <option value="return_goods">退货或取消商品</option><option value="price_adjustment">退差价</option>
        <option value="service_compensation">服务补偿，商品继续供应</option><option value="duplicate_payment">重复收款退回</option>
      </select></label>
      {refundDraft.purpose!=='return_goods'&&<p>仅处理资金，商品保持原处理进度，不自动恢复制作或退库。</p>}
      {refundDraft.purpose==='return_goods' && canChooseWhole && <div className="cashier-action-row" role="group" aria-label="退款范围">
        <button type="button" className="cashier-secondary-action" aria-pressed={refundDraft.scope==='whole'} disabled={busyKey!==null}
          onClick={()=>onChooseRefundScope(payment,'whole')}>退整单</button>
        <button type="button" className="cashier-secondary-action" aria-pressed={refundDraft.scope==='partial'} disabled={busyKey!==null}
          onClick={()=>onChooseRefundScope(payment,'partial')}>退部分</button>
      </div>}
      {payment.refundableItems.some(item=>item.fundsOnly)&&<p>已停止商品的后到原款，可按“退差价”或“重复收款退回”处理。原减免和库存结果保留。</p>}
      {refundDraft.scope==='whole'
        ? <details className="cashier-whole-refund-items"><summary>已选 {goods.length} 项商品</summary>{refundItems}</details>
        : refundItems}
      <label className="cashier-field"><span>退款原因</span><textarea value={refundDraft.reason} maxLength={1_000} placeholder="例如：商品未出品，客人取消" onChange={(event) => onRefundReason(event.target.value)} /></label>
      <div className="cashier-form-total"><span>本次申请退实付款</span><strong>¥{formatAmount(selectedTotal)}</strong></div>
      {refundDraft.purpose==='return_goods'&&points?.state==='consumed'&&points.used>points.restored&&
        <p>{refundDraft.scope==='whole'
          ? `全部商品确认停做后，预计返还最多 ${formatPoints(points.used-points.restored)} 积分，以原批次有效期为准。`
          : '积分按实际退回的商品和原抵扣计算。套餐部分退菜请先按商品和份数办理。'}</p>}
      {selectedTotal > payment.remainingRefundableMinor && <p className="cashier-inline-error">所选金额超过该支付单剩余可退额。</p>}
      {drafting && Object.entries(refundDraft.amounts).some(([itemId, amount]) => {
        const amountMinor = yuanToMinor(amount)
        const item = payment.refundableItems.find((candidate) => candidate.id === itemId)
        return item === undefined || amountMinor === null || amountMinor <= 0 || amountMinor > item.remainingRefundableMinor
      }) && <p className="cashier-inline-error">单项退款金额必须大于0，且不能超过该商品剩余可退额。</p>}
      <div className="cashier-action-row">
        <button type="button" className="cashier-quiet-action" onClick={onCancelRefund}><X size={17} />取消</button>
        <button type="button" className="cashier-primary-action" disabled={!validRefund || busyKey !== null} onClick={() => void onSubmitRefund(payment)}>
          {busyKey === `refund-request-${payment.id}` ? <LoaderCircle className="is-spinning" size={17} /> : <Send size={17} />}提交退款
        </button>
      </div>
    </div>}

    {payment.refunds.map((refund) => <RefundBlock
      key={refund.id}
      refund={refund}
      payment={payment}
      auth={auth}
      actions={actions}
      busyKey={busyKey}
      decisionReason={decisionReasons[refund.id] ?? ''}
      manualReceipt={manualReceipts[refund.id] ?? ''}
      manualProvider={manualProvider}
      onDecisionReason={onDecisionReason}
      onManualReceipt={onManualReceipt}
      onMutation={onMutation}
    />)}
  </div>
}

function RefundBlock({
  refund,
  payment,
  auth,
  actions,
  busyKey,
  decisionReason,
  manualReceipt,
  manualProvider,
  onDecisionReason,
  onManualReceipt,
  onMutation,
}: {
  refund: CashierWorkbenchRefund
  payment: CashierWorkbenchPayment
  auth: StaffAuthView
  actions: CashierWorkbenchView['actions']
  busyKey: string | null
  decisionReason: string
  manualReceipt: string
  manualProvider: boolean
  onDecisionReason(refundId: string, reason: string): void
  onManualReceipt(refundId: string, receipt: string): void
  onMutation(key: string, endpoint: string, body: unknown, successMessage: string): Promise<boolean>
}) {
  const [manualConfirmation, setManualConfirmation] = useState<'failed' | 'succeeded' | null>(null)
  const [caseOpen,setCaseOpen]=useState(false)
  const reviewBlocked = refundReviewBlockReason(actions,refund,auth.employee.id)
  const canDecide = !refund.afterSalesCase && refund.status === 'requested' && reviewBlocked===null
  const canBegin = (refund.status === 'approved'
    || (!manualProvider && refund.status === 'processing' && refund.providerSubmissionState === 'not_started'))
    && actions.canExecuteRefund
  const canRecordManual = refund.status === 'processing' && actions.canExecuteRefund && manualProvider
  return <div className={`cashier-refund-row is-${refund.status}`} data-staff-todo-id={`refund:${refund.id}`} id={`cashier-review-${refund.id}`} tabIndex={-1}>
    {refund.ticketNo && <strong>本次退款票号 {refund.ticketNo}</strong>}
    {refund.afterSalesCase&&<section aria-label="原商品售后">
      <p>商品售后退款 · 请通过原售后单统一处理。</p>
      <button type="button" onClick={()=>setCaseOpen(true)} disabled={!refund.afterSalesCase.orderItemId}>处理原售后单</button>
      {!refund.afterSalesCase.orderItemId&&<p>原售后商品关联待核对，请联系管理员。</p>}
      {caseOpen&&refund.afterSalesCase.orderItemId&&<ItemAfterSalesPanel itemId={refund.afterSalesCase.orderItemId} initialCaseId={refund.afterSalesCase.caseId} employeeId={auth.employee.id}
        onClose={()=>setCaseOpen(false)} onChanged={()=>window.dispatchEvent(new Event('mbox:after-sales-changed'))}/>}
    </section>}
    <div className="cashier-refund-heading">
      <span><b>退款 ¥{formatAmount(refund.amountMinor)}</b><small>{refund.superseded ? '原尝试失败，已有后续退款记录' : refundStatusLabel(refund.status)} · {refund.requestedByEmployeeName}发起</small></span>
      <Clock3 size={17} />
    </div>
    <p>{refund.reason}</p>
    {refund.activityDisposition&&<p className="cashier-guidance">活动补偿安排：{refund.activityDisposition==='stop_unstarted'?'停止尚未制作部分（须已由管理者停妥）':'按原约定继续履约'}；顾客确认：{refund.activityCustomerConfirmed===true?'已记录确认':'尚无确认记录，请先核对'}。已入场、已制作和已取走事实保留。</p>}
    {refund.purpose&&<p>{REFUND_PURPOSE_LABELS[refund.purpose]}</p>}
    {refund.decisionReason && <small>复核说明：{refund.decisionReason}</small>}
    {refund.receiptReference && <small>退款凭证：{refund.receiptReference}</small>}

    {refund.status === 'requested' && !refund.afterSalesCase && reviewBlocked && <p className="cashier-guidance">{reviewBlocked}</p>}
    {canDecide && <div className="cashier-decision-form">
      <label className="cashier-field"><span>复核说明</span><input value={decisionReason} placeholder="核对原支付、商品、金额和原因" onChange={(event) => onDecisionReason(refund.id, event.target.value)} /></label>
      <div className="cashier-action-row">
        <button
          type="button"
          className="cashier-danger-action"
          disabled={decisionReason.trim().length < 2 || busyKey !== null}
          onClick={() => void onMutation(
            `refund-reject-${refund.id}`,
            `/api/refunds/${encodeURIComponent(refund.id)}/reject`,
            { reason: decisionReason },
            '退款申请已驳回，可由申请人更正后重新提交。',
          )}
        ><X size={17} />复核驳回</button>
        <button
          type="button"
          className="cashier-primary-action"
          disabled={decisionReason.trim().length < 2 || busyKey !== null}
          onClick={() => void onMutation(
            `refund-approve-${refund.id}`,
            `/api/refunds/${encodeURIComponent(refund.id)}/approve`,
            { reason: decisionReason },
            payment.provider === 'cash' ? '退款已复核通过，实际退还现金后请登记。' : manualProvider ? '退款已复核通过，请在线下实际退还后登记退款凭证。' : '退款已复核通过，系统会自动向原支付渠道提交并核对结果，无需再次点击执行。',
          )}
        ><Check size={17} />复核通过</button>
      </div>
    </div>}

    {canBegin && <button
      type="button"
      className="cashier-primary-action is-full"
      disabled={busyKey !== null}
      onClick={() => void onMutation(
        `refund-execute-${refund.id}`,
        `/api/refunds/${encodeURIComponent(refund.id)}/execute`,
        {},
        manualProvider
          ? '已进入人工退款处理，请完成退款后登记独立凭证。'
          : '退款已进入待渠道处理，尚未证明渠道受理或退款成功。',
      )}
    >{busyKey === `refund-execute-${refund.id}` ? <LoaderCircle className="is-spinning" size={17} /> : <ReceiptText size={17} />}{manualProvider ? '开始人工退款' : '立即提交原路退款'}</button>}

    {refund.status === 'processing' && !manualProvider && payment.provider === 'postar'
      && refund.providerSubmissionState !== 'not_started' && actions.canExecuteRefund
      && <div className="cashier-provider-query">
        <button
          type="button"
          className="cashier-quiet-action"
          disabled={busyKey !== null}
          onClick={() => void onMutation(
            `refund-provider-query-${refund.id}`,
            `/api/refunds/${encodeURIComponent(refund.id)}/provider-query`,
            {},
            '已查询渠道退款结果。',
          )}
        >{busyKey === `refund-provider-query-${refund.id}` ? <LoaderCircle className="is-spinning" size={17} /> : <RefreshCcw size={17} />}查询渠道结果</button>
      </div>}
    {refund.status === 'processing' && !manualProvider && refund.providerSubmissionState !== 'not_started'
      && <p className="cashier-channel-pending">待支付渠道回传结果。本页不能把线上退款手工改成成功。</p>}
    {refund.status === 'processing' && !manualProvider && refund.providerSubmissionState === 'not_started'
      && <p className="cashier-guidance">已批准，等待系统提交原支付渠道；也可立即提交。请勿另开重复退款。</p>}

    {canRecordManual && <div className="cashier-manual-result">
      <p className="cashier-guidance">{payment.provider === 'cash' ? '请实际退还现金。本操作仅登记退款账和凭证，不调用微信或星驿，也不会自动退钱。' : '请在原线下收款工具完成退款后登记凭证；本系统不会代为转账。'}</p>
      {payment.provider === 'cash' ? <p className="cashier-guidance">确认实际退付后，系统自动生成现金退款编号。</p> : <label className="cashier-field"><span>{payment.provider === 'physical_pos' ? 'POS退款小票/交易号' : '线下退款凭证号'}</span><input value={manualReceipt} maxLength={256} placeholder="必须与原收款凭证分开" onChange={(event) => {setManualConfirmation(null);onManualReceipt(refund.id, event.target.value)}} /></label>}
      <div className="cashier-action-row">
        <button
          type="button"
          className="cashier-danger-action"
          disabled={(payment.provider !== 'cash' && manualReceipt.trim().length === 0) || busyKey !== null}
          onClick={() => setManualConfirmation('failed')}
        >登记失败</button>
        <button
          type="button"
          className="cashier-primary-action"
          disabled={(payment.provider !== 'cash' && manualReceipt.trim().length === 0) || busyKey !== null}
          onClick={() => setManualConfirmation('succeeded')}
        >登记已退</button>
      </div>
      {manualConfirmation !== null && <div className="cashier-manual-confirm" role="dialog" aria-modal="true" aria-label="确认人工退款结果">
        <strong>{manualConfirmation === 'succeeded' ? '确认款项已经实际退给客人？' : '确认本次人工退款没有完成？'}</strong>
        <p>{manualConfirmation === 'succeeded'
          ? (payment.provider === 'cash' ? '确认后将登记实际现金退付并自动生成编号。' : `确认后将凭证“${manualReceipt.trim()}”写入退款账，不能只凭口头结果登记。`)
          : '确认后本次处理会标记失败，不会占用已退款金额。'}</p>
        <div className="cashier-action-row">
          <button type="button" className="cashier-quiet-action" onClick={() => setManualConfirmation(null)}>返回核对</button>
          <button
            type="button"
            className={manualConfirmation === 'succeeded' ? 'cashier-primary-action' : 'cashier-danger-action'}
            disabled={busyKey !== null}
            onClick={() => {
              const succeeded = manualConfirmation === 'succeeded'
              setManualConfirmation(null)
              void onMutation(
                `refund-manual-${succeeded ? 'success' : 'failed'}-${refund.id}`,
                `/api/refunds/${encodeURIComponent(refund.id)}/manual-result`,
                { succeeded, ...(payment.provider === 'cash' ? {} : { receiptReference: manualReceipt }) },
                succeeded ? '人工退款凭证已登记并写入退款账。' : '已登记人工退款失败，金额未记入退款账。',
              )
            }}
          >{manualConfirmation === 'succeeded' ? '确认已实际退款' : '确认退款失败'}</button>
        </div>
      </div>}
    </div>}
  </div>
}

function yuanToMinor(value: string): number | null {
  const normalized = value.trim()
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(normalized)) return null
  const [yuan, decimal = ''] = normalized.split('.')
  const amount = Number(yuan) * 100 + Number(decimal.padEnd(2, '0'))
  return Number.isSafeInteger(amount) ? amount : null
}

function orderHasRefundablePayment(order: CashierWorkbenchOrder): boolean {
  return order.payments.some((payment) => payment.remainingRefundableMinor > 0)
}

function orderRefundCounts(order: CashierWorkbenchOrder): { requested: number; processing: number } {
  let requested = 0
  let processing = 0
  for (const payment of order.payments) {
    for (const refund of payment.refunds) {
      if (refund.status === 'requested') requested += 1
      if (refund.status === 'approved' || refund.status === 'processing') processing += 1
    }
  }
  return { requested, processing }
}

function orderWorkflowGuidance(
  order: CashierWorkbenchOrder,
  actions: CashierWorkbenchView['actions'],
): string | null {
  const { requested, processing } = orderRefundCounts(order)
  if (processing > 0 && actions.canExecuteRefund) {
    return '这笔订单有退款待执行或待查渠道。请先在下方「收款与退款」处理，不要点顶部的「检查并结束」。'
  }
  if (requested > 0 && actions.canApproveRefund) {
    return '这笔订单有退款待收银复核。请先在下方「收款与退款」核对本人权限及复核额度，再由符合条件的其他员工复核。'
  }
  if (order.paymentStatus === 'paid' && orderHasRefundablePayment(order) && actions.canRequestRefund) {
    return '已收款。请先在下方「收款与退款」点击「选择原商品发起退款」。'
  }
  if (order.paymentStatus === 'paid' && orderHasRefundablePayment(order) && !actions.canRequestRefund) {
    return '已收款。本岗位不能直接发起退款：请店长或服务员登录后在本页发起，再由收银复核并执行渠道退款。'
  }
  return null
}

function businessDayFactRouteAccess(actionRoute: string, permissions: readonly string[]): {
  allowed: boolean
  moduleLabel: string
} {
  const route = actionRoute.split('?')[0] ?? actionRoute
  const module = staffModuleForRoute(route)
  if (module === null) return { allowed: false, moduleLabel: '对应业务页面' }
  const effective = new Set(permissions)
  return {
    allowed: module.permissionCodes.some((permission) => effective.has(permission)),
    moduleLabel: module.label,
  }
}

export function businessDayFactNavigation(fact: BusinessDayBlockerFact):
  | { kind: 'cashier_order'; orderId: string; query: string }
  | { kind: 'route'; route: string; context: BusinessDayNavigationContext } {
  const target = new URL(fact.actionRoute, 'http://localhost')
  if (target.pathname === '/staff/payments' && fact.orderId !== null) return {
    kind: 'cashier_order',
    orderId: fact.orderId,
    query: fact.orderPublicId ?? fact.reference,
  }
  return { kind: 'route', route: fact.actionRoute, context: { businessDayBlockerFact: fact } }
}

function shortReference(value: string): string {
  return value.length <= 18 ? value : `${value.slice(0, 8)}…${value.slice(-6)}`
}

function formatAmount(value: number): string { return (Math.abs(value) / 100).toFixed(2) }
const pointNumber = new Intl.NumberFormat('zh-CN')
function formatPoints(value: number): string { return pointNumber.format(value) }
function formatTime(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
}
function manualCollectionLabel(provider: 'cash' | 'physical_pos' | 'external_manual'): string {
  return provider === 'cash' ? '登记现金收款' : provider === 'physical_pos' ? '登记实体POS收款' : '登记其他线下收款'
}
function manualCollectionAmountLabel(provider: 'cash' | 'physical_pos' | 'external_manual'): string {
  return provider === 'cash' ? '现金' : provider === 'physical_pos' ? 'POS款项' : '其他线下款项'
}
function paymentStatusLabel(value: string): string {
  return ({ created: '待提交', pending: '待支付', succeeded: '已收款', failed: '支付失败', closed: '已关闭', partially_refunded: '部分已退', refunded: '已全退', unpaid: '未支付', partially_paid: '部分支付', paid: '已支付' } as Record<string, string>)[value] ?? value
}

type LateSuccessPayment = NonNullable<CashierWorkbenchActivityRegistration['lateSuccessPayments']>[number]

/** A failed, rejected, or cancelled refund no longer reserves money. */
export function mayRequestLateSuccessRefund(
  payment: Readonly<LateSuccessPayment>,
  canRequestRefund: boolean,
): boolean {
  if (!canRequestRefund || payment.remainingRefundableMinor <= 0) return false
  return payment.refundStatus === null
    || payment.refundStatus === 'rejected'
    || payment.refundStatus === 'failed'
    || payment.refundStatus === 'cancelled'
    || payment.refundStatus === 'succeeded'
}

function lateSuccessRefundActionLabel(status: LateSuccessPayment['refundStatus']): string {
  if (status === 'rejected' || status === 'failed' || status === 'cancelled') return '重新发起原款退款'
  if (status === 'succeeded') return '发起剩余退款'
  return '发起旧款退款'
}

function refundStatusLabel(value: string): string {
  return ({ requested: '待收银复核', approved: '退款已批准，待执行，尚未确认到账', rejected: '复核驳回', processing: '退款处理中，尚未确认到账', succeeded: '已退款', failed: '退款失败', cancelled: '已取消' } as Record<string, string>)[value] ?? value
}
function itemStatusLabel(value: string): string {
  return ({ submitted: '已下单', accepted: '已接单', preparing: '制作中', ready: '待送达', delivered: '已送达', cancelled: '已取消' } as Record<string, string>)[value] ?? value
}
function kdsStatusLabel(value: CashierWorkbenchKdsTask['status']): string {
  return ({ pending: '待接单', accepted: '已接单未制作', preparing: '制作中', ready: '制作完成', cancelled: '已取消', failed: '制作异常' } as Record<CashierWorkbenchKdsTask['status'], string>)[value]
}

/** The API keeps a local close distinct from what the provider just reported. */
export function paymentQueryNotice(result: unknown, fallback: string): string {
  if (result === null || typeof result !== 'object') return fallback
  const row = result as Record<string, unknown>
  if (row.queryResultSource === 'local_payment') return '原付款已有本地已知结果，本次未重新请求渠道；请核对最新付款状态。'
  if (row.status !== 'closed' || row.queryObservation === null || typeof row.queryObservation !== 'object') return fallback
  const observed = (row.queryObservation as Record<string, unknown>).status
  if (observed === 'pending' || observed === 'processing') return '原付款保持本地作废，渠道仍在处理中；请继续核对原付款，不把本次查询当作到账。'
  if (observed === 'failed' || observed === 'closed') return '渠道返回未成功结果，原付款保持本地作废；本次未执行退款或新增收款。'
  return fallback
}
