import { createPortal } from 'react-dom'
import { staffModuleForRoute } from '../../shared/staff-module-access'
import {DiningDayRules} from './DiningDayRules'
import {SessionMoneySummary} from '../SessionMoneySummary'
import {beijingDisplayTime} from '../beijing-display-time'
import { TableGuestCountEditor } from './TableGuestCountEditor'
import type { GuestCountChange, TicketInboxItem } from './staff-actions-api'
import {StaffTableCreditPanel} from './StaffTableCreditPanel'
import {TableMinimumSpendPanel} from './TableMinimumSpendPanel'
import {ChannelActivationPanel} from './ChannelActivationPanel'
import {TablePrepaymentPanel,TablePrepaymentDirectory} from './TablePrepaymentPanel'
import { PrimaryServiceSelect, TableServicePanel } from './TableServicePanel'
import {ReservationCancel} from './ReservationCancel'
import {ReservationContact} from './ReservationContact'
import {canCompleteReservation} from './reservation-reception'
import {ReservationReceptionPanel} from './ReservationReceptionPanel'
import {ReservationWindowSettings} from './ReservationWindowSettings'
import {KitchenProductionBoard} from './KitchenProductionBoard'
import { MemberParticipationCard } from './MemberParticipationCard'
import {productionEntry} from './three-screen-route'
import { useStaffViewState } from '../staff-view-state'
import { RefreshQueue } from './refresh-queue'
import { StaffNoticeController, fulfillmentNoticeKey, fulfillmentNeedsPhoneAttention } from './staff-notice-controller'
import {ItemAfterSalesPanel} from '../ItemAfterSalesPanel'
import {ItemAfterSalesPendingPanel} from '../ItemAfterSalesPendingPanel'
import {FulfillmentHistoryPanel} from './FulfillmentHistoryPanel'
import { Children, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {DeliveryBatchComposer} from './DeliveryBatchComposer'
import {tableSearchMatcher} from '../../shared/table-search'
import {
  AlertTriangle,
  ArrowRightLeft,
  CalendarDays,
  Check,
  ChefHat,
  CircleAlert,
  Gift,
  LoaderCircle,
  LockKeyhole,
  LockKeyholeOpen,
  MessageSquareText,
  QrCode,
  RefreshCw,
  ScanLine,
  Search,
  Send,
  ShoppingCart,
  Sparkles,
  TableProperties,
  Users,
  X,
} from 'lucide-react'
import { StaffActionsApi, StaffActionsApiError, type StaffActionsApiPort, type StaffReservationListOptions } from './staff-actions-api'
import { AssistedOrderSheet } from './AssistedOrderSheet'
import {TableCardReadSheet} from './TableCardReadSheet'
import { TablePaymentSheet } from './TablePaymentSheet'
import { ResponsibilityAssignmentPanel } from './ResponsibilityAssignmentPanel'
import { TableObservationSheet } from './TableObservationSheet'
import { TableRecommendationSheet } from './TableRecommendationSheet'
import { TableOrderStatusPanel } from './TableOrderStatusPanel'
import { ParticipantMovementSheet } from './ParticipantMovementSheet'
import {ParticipantMovementHistoryPanel} from './ParticipantMovementHistoryPanel'
import { InventoryBarcodeScanner } from '../InventoryBarcodeScanner'
import { useConfirmationDialog } from '../ConfirmationDialog'
import {
  fulfillmentAction,
  prioritizeActionFact,
  actionableFulfillmentItems,
  actionableServiceTasks,
  guidanceForPermission,
  hasPermission,
  hasTableOutstandingPayment,
  hasTablePendingPayment,
  OPEN_TABLE_RECOMMENDATION_SCENES,
  recommendationSceneSnapshot,
  requiresCapacityReason,
  staffTableFinancialSummary,
  tableMoodPresentation,
  tableGroups,
  validateOpenTableInput,
  visibleFulfillmentItems,
  visibleStaffTables,
  type StaffTableScope,
  type OpenTableRecommendationScene,
} from './staff-actions-model'
import type {
  StaffActionNotice,
  StaffActionsTab,
  StaffActionTable,
  StaffTableFinancialState,
  StaffFulfillmentData,
  StaffFulfillmentItem,
  StaffAnnualGiftReservation,
  StaffDailySnackClaim,
  StaffMemberBenefitTasks,
  StaffOperationsData,
  StaffReservation,
  StaffReservationIntakeEntry,
  StaffServiceTask,
} from './types'
import './staff-actions-panel.css'

export interface StaffActionsPanelProps {
  actionBar?: HTMLElement | null
  staffSessionId?: string
  api?: StaffActionsApiPort
  initialTab?: StaffActionsTab
  initialTableSessionId?: string | null
  initialFactId?: string | null
  initialReservationRange?: string | null
  reservationInbox?: boolean
  initialFocus?: string | null
  onLoginRequired?: () => void
  onNavigate?: (route: string) => void
}

const TABLE_COLLECTION_PERMISSIONS = [
  'payment.initiate.staff',
  'payment.manual.cash.record',
  'payment.manual.pos.record',
  'payment.manual.external.record',
] as const

const FULFILLMENT_READ_PERMISSIONS = [
  'order.view',
  'kds.prepare',
  'kds.deliver',
  'kds.exception.manage',
  'fulfillment.view_all',
] as const

function hasTableCollectionPermission(permissions: readonly string[]): boolean {
  return TABLE_COLLECTION_PERMISSIONS.some((permission) => permissions.includes(permission))
}

export function tableDiningPaidLabel(session: Pick<NonNullable<StaffActionTable['activeSession']>, 'netCollectedAmountMinor' | 'diningPoints'>): string {
  if (session.netCollectedAmountMinor == null || session.diningPoints == null) return '餐饮净实付待更新'
  const amountMinor = session.netCollectedAmountMinor + session.diningPoints * 100
  return `餐饮净实付（含积分） ¥${(amountMinor / 100).toFixed(2)}`
}

export function tableFinancialLabel(state: StaffTableFinancialState): string {
  if (state === 'payment_exception') return '取消单已收款，待核对'
  if (state === 'refund_pending') return '退款待办'
  if (state === 'payment_pending') return '支付确认中'
  if (state === 'unpaid') return '待支付'
  if (state === 'refunded') return '已退款'
  if (state === 'partially_refunded') return '已结清 · 含退款'
  if (state === 'cancelled') return '已取消'
  if (state === 'paid') return '已结清'
  return '已开台'
}

function ReservationTicketInbox({api}: {api: StaffActionsApiPort}) {
  const [tasks,setTasks] = useState<TicketInboxItem[]>([])
  const [unavailable,setUnavailable] = useState(false)
  useEffect(() => {
    if (!api.loadTicketInbox) return
    const controller = new AbortController()
    let loading = false
    async function refresh() {
      if (loading || !api.loadTicketInbox) return
      loading = true
      try {
        const rows = await api.loadTicketInbox(controller.signal)
        if (!controller.signal.aborted) { setTasks(rows); setUnavailable(false) }
      } catch {
        if (!controller.signal.aborted) setUnavailable(true)
      } finally { loading = false }
    }
    void refresh()
    const timer = window.setInterval(refresh,20000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [api])
  return <section className="staff-ticket-inbox" aria-label="门票接待">
    <a href="/staff/customer-experience?ticketReception=1#work=activities">门票接待</a>
    {unavailable && <p role="status">待接待数量暂未更新</p>}
    {tasks.map(task => <p key={task.activityId}><a href={'/staff/customer-experience?ticketReception=1&activity='+encodeURIComponent(task.activityId)+'#work=activities'}>
      {task.title} · {task.waiting} 笔购票待跟进
    </a></p>)}
  </section>
}

export function StaffActionsPanel({
  actionBar,
  api: suppliedApi,
  staffSessionId,
  initialTab = 'tasks',
  initialTableSessionId = null,
  initialFactId = null,
  initialFocus = null,
  initialReservationRange = null,
  reservationInbox = false,
  onLoginRequired,
  onNavigate,
}: StaffActionsPanelProps) {
  const [phone, setPhone] = useState(false)
  useEffect(() => {
    if (!actionBar) return
    const viewport = window.matchMedia('(max-width: 759px)')
    const update = () => setPhone(viewport.matches)
    update()
    viewport.addEventListener('change', update)
    return () => viewport.removeEventListener('change', update)
  }, [actionBar])
  const compactBar = phone && actionBar
  const floorToolsRef = useRef<HTMLElement>(null)
  const api = useMemo(() => suppliedApi ?? new StaffActionsApi({ staffSessionId }), [suppliedApi, staffSessionId])
  const { confirmAction, promptAction } = useConfirmationDialog()
  const [tab, setTab] = useState<StaffActionsTab>(initialTab)
  const [serviceLimit, setServiceLimit] = useState(8)
  const [operations, setOperations] = useState<StaffOperationsData | null>(null)
  const [fulfillment, setFulfillment] = useState<StaffFulfillmentData | null>(null)
  const [kitchenLegacyIds,setKitchenLegacyIds]=useState<string[]|null>(null)
  const [memberBenefits,setMemberBenefits]=useState<StaffMemberBenefitTasks|null>(null)
  const [memberBenefitQuery,setMemberBenefitQuery]=useState('')
  const [memberScannerOpen,setMemberScannerOpen]=useState(false)
  const [memberLookupOpen, setMemberLookupOpen] = useState(false)
  const [memberLookup, setMemberLookup] = useState<{ code: string; revision: number } | null>(null)
  const [fulfillmentHistory,setFulfillmentHistory]=useStaffViewState<'active'|'delivery'|'prepared'|'delivered'>('fulfillment:history', 'active')
  const [fulfillmentLimit, setFulfillmentLimit] = useStaffViewState('fulfillment:limit', 24)
  const [fulfillmentSearch, setFulfillmentSearch] = useStaffViewState('fulfillment:search', '')
  const [giftSelections,setGiftSelections]=useState<Record<string,{productId:string;reason:string}>>({})
  const [receptionSelected, setReceptionSelected] = useState<StaffReservation | null>(null)
  const [reservations, setReservations] = useState<StaffReservation[] | null>(null)
  const [priorityQueue, setPriorityQueue] = useState<StaffReservationIntakeEntry[] | null>(null)
  const [priorityError, setPriorityError] = useState(false)
  const [reservationMessage, setReservationMessage] = useState<string | null>(null)
  const [savedReservationRange, setReservationRange] = useStaffViewState<'current' | 'carryover' | 'history'>('reservations:range', 'current')
  const reservationRange = reservationInbox ? (initialReservationRange === 'carryover' ? 'carryover' : 'current') : savedReservationRange
  useEffect(()=>{if(!reservationInbox && (initialReservationRange==='carryover'||initialReservationRange==='current'))setReservationRange(initialReservationRange)},[reservationInbox,initialReservationRange,setReservationRange])
  const [reservationHistoryFrom, setReservationHistoryFrom] = useStaffViewState('reservations:from', '')
  const [reservationHistoryTo, setReservationHistoryTo] = useStaffViewState('reservations:to', '')
  const [savedSearch, setSavedSearch] = useStaffViewState('reservations:search','')
  const [inboxSearch, setInboxSearch] = useState('')
  const reservationSearch = reservationInbox ? inboxSearch : savedSearch
  const setReservationSearch = reservationInbox ? setInboxSearch : setSavedSearch
  const [reservationPage, setReservationPage] = useState(0)
  const [hasMoreReservations, setHasMoreReservations] = useState(false)
  const [appliedReservationDates,setAppliedReservationDates]=useStaffViewState('reservations:applied-dates',{from:'',to:''})
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [notice, setNotice] = useState<StaffActionNotice>(null)
  const noticeController = useMemo(() => new StaffNoticeController(setNotice), [])
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null)
  const [tableActionDialogOpen, setTableActionDialogOpen] = useState(false)
  const [focusedActionId,setFocusedActionId]=useState<string|null>(initialFactId)
  const [guestCount, setGuestCount] = useState('')
  const [minimumSpendMode,setMinimumSpendMode]=useState<'order_gate'|'prepaid'>('order_gate')
  const [minimumSpendYuan,setMinimumSpendYuan]=useState('')
  const [dailyMinimum,setDailyMinimum]=useState(false)
  const [primaryServiceEmployeeId, setPrimaryServiceEmployeeId] = useState('')
  const [openTableRecommendationScene, setOpenTableRecommendationScene] = useState<OpenTableRecommendationScene>('unsure')
  const [capacityReason, setCapacityReason] = useState('')
  const [transferTargetId, setTransferTargetId] = useState<string | null>(null)
  const [transferReason, setTransferReason] = useState('')
  const [closeConfirm, setCloseConfirm] = useState(false)
  const [customerLeftConfirm, setCustomerLeftConfirm] = useState(false)
  const [closeIssue, setCloseIssue] = useState<string | null>(null)
  const [resolutionNotes, setResolutionNotes] = useStaffViewState<Record<string, string>>("service:resolution-drafts",{})
  const [carryoverCancelNotes, setCarryoverCancelNotes] = useState<Record<string, string>>({})
  const [carryoverCancelConfirmTaskId, setCarryoverCancelConfirmTaskId] = useState<string | null>(null)
  const [carryoverBulkReason,setCarryoverBulkReason]=useState('')
  const [pendingAction, setPendingAction] = useState<string | null>(null)
  const [redeliveryItemId,setRedeliveryItemId]=useState<string|null>(null)
  const [quantitySelections,setQuantitySelections]=useState<Record<string,string>>({})
  const [quantityBatchEnabled,setQuantityBatchEnabled]=useState(false)
  const [quantityRecoveryAvailable,setQuantityRecoveryAvailable]=useState(false)
  useEffect(()=>{let active=true;setQuantityBatchEnabled(false);setQuantityRecoveryAvailable(false);void api.loadItemAfterSalesAccess?.().then(value=>{if(active){setQuantityBatchEnabled(value.enabled);setQuantityRecoveryAvailable(value.recoveryAvailable===true)}}).catch(()=>{});return()=>{active=false}},[api])
  const [pendingFulfillment, setPendingFulfillment] = useState<ReadonlyMap<string, 'submitting' | 'syncing' | 'unknown'>>(new Map())
  const pendingFulfillmentRef = useRef(new Map<string, 'submitting' | 'syncing' | 'unknown'>())
  const [fulfillmentStale, setFulfillmentStale] = useState(false)
  useEffect(()=>{window.dispatchEvent(new CustomEvent('mbox:fulfillment-read',{detail:fulfillmentStale?null:fulfillment}))},[fulfillment,fulfillmentStale])
  const fulfillmentStaleRef = useRef(false)
  const [historyRefreshRevision, setHistoryRefreshRevision] = useState(0)
  const tableReceiptRevision = useRef(0)
  const operationsRef = useRef<StaffOperationsData | null>(null)
  const fulfillmentRevisionRef = useRef(0)
  const [orderSheetMode, setOrderSheetMode] = useState<'paid' | 'gift' | null>(null)
  const [tablePaymentOpen, setTablePaymentOpen] = useState(false)
  const [cardRead, setCardRead] = useState<{sessionId: string; mode: 'bill' | 'review'} | null>(null)
  const [cardCollection, setCardCollection] = useState<{sessionId: string; orderId?: string} | null>(null)
  const [observationOpen, setObservationOpen] = useState(false)
  const [recommendationOpen, setRecommendationOpen] = useState(false)
  const [participantMovementOpen,setParticipantMovementOpen]=useState(false)
  const [chosenTableScope, setTableScope] = useStaffViewState<StaffTableScope | null>('tables:scope', null)
  const hasAssignedTables = operations?.actor.roleCodes.includes('SERVER') && operations.tables.some(table => table.assignedToActor)
  const tableScope = chosenTableScope ?? (hasAssignedTables ? 'mine' : 'attention')
  const [tableQuery, setTableQuery] = useStaffViewState('tables:query', '')
  const [tableAreaId, setTableAreaId] = useStaffViewState('tables:area', 'all')
  const noticeRef = useRef<HTMLDivElement | null>(null)
  const reservationRequestRef = useRef<AbortController | null>(null)
  const knownActionKeysRef = useRef<Set<string> | null>(null)
  const actionLocksRef = useRef(new Set<string>())
  const pendingActionRef = useRef<string | null>(null)
  const financialAttentionRef = useRef<{ paymentDue: number; refunds: number } | null>(null)
  const initialTableFocusAppliedRef = useRef(false)
  const secondaryTableSessionIdRef = useRef<string | null>(null)
  const selectedTable = operations?.tables.find((table) => table.id === selectedTableId) ?? null

  const showNotice = useCallback((nextNotice: Exclude<StaffActionNotice, null>) => {
    noticeController.show(nextNotice)
  }, [noticeController])

  const markFulfillmentPending = useCallback((taskId: string, state: 'submitting' | 'syncing' | 'unknown' | null) => {
    if (state === null) {
      pendingFulfillmentRef.current.delete(taskId)
      actionLocksRef.current.delete(`kds:${taskId}`)
    } else pendingFulfillmentRef.current.set(taskId, state)
    setPendingFulfillment(new Map(pendingFulfillmentRef.current))
  }, [])

  const refreshQueue = useMemo(() => {
    let accessRevision = 0
    const denySession = () => {
      accessRevision += 1
      fulfillmentRevisionRef.current += 1
      operationsRef.current = null
      setOperations(null)
      setFulfillment(null)
      setMemberBenefits(null)
      knownActionKeysRef.current = null
      fulfillmentStaleRef.current = true
      setFulfillmentStale(true)
      setPhase('error')
      onLoginRequired?.()
    }
    const readFulfillment = async (signal: AbortSignal) => {
      const accessAtStart = accessRevision
      const revision = fulfillmentRevisionRef.current
      const syncing = [...pendingFulfillmentRef.current].filter(([, state]) => state === 'syncing').map(([id]) => id)
      try {
        const next = await api.loadFulfillment(signal)
        if (signal.aborted || accessAtStart !== accessRevision || revision !== fulfillmentRevisionRef.current) return
        const actor = operationsRef.current?.actor
        if (actor && next.actor.employeeId !== actor.id) {
          denySession()
          return
        }
        setFulfillment(next)
        fulfillmentStaleRef.current = false
        setFulfillmentStale(false)
        for (const taskId of syncing) markFulfillmentPending(taskId, null)
      } catch (error) {
        if (signal.aborted || accessAtStart !== accessRevision || revision !== fulfillmentRevisionRef.current) return
        fulfillmentStaleRef.current = true
        setFulfillmentStale(true)
        if (error instanceof StaffActionsApiError && error.status === 401) denySession()
        else if (error instanceof StaffActionsApiError && error.status === 403) {
          setFulfillment(null)
          knownActionKeysRef.current = null
        }
        // Temporary read failures retain the last snapshot and its known task IDs.
        // The persistent stale banner disables commands until a successful read.
      }
    }
    const fulfillmentQueue = new RefreshQueue(readFulfillment)
    const operationsQueue = new RefreshQueue(async (signal) => {
      const receiptRevision = tableReceiptRevision.current
      const previousOperations = operationsRef.current
      const accessAtStart = accessRevision
      const couldRead = previousOperations && FULFILLMENT_READ_PERMISSIONS.some(permission => previousOperations.actor.capabilities.includes(permission))
      const fulfillmentRead = couldRead ? fulfillmentQueue.request() : null
      try {
        const nextOperations = await api.loadOperations(signal)
        if (signal.aborted || accessAtStart !== accessRevision) return
        if (previousOperations && previousOperations.actor.id !== nextOperations.actor.id) {
          denySession()
          return
        }
        // A table mutation was acknowledged after this read began. Its post-save refresh is already queued.
        if (receiptRevision !== tableReceiptRevision.current) return
        operationsRef.current = nextOperations
        setOperations(nextOperations)
        const { paymentDue, refunds } = staffTableFinancialSummary(nextOperations.tables)
        const previousFinancialAttention = financialAttentionRef.current
        financialAttentionRef.current = { paymentDue, refunds }
        if (previousFinancialAttention !== null) {
          const newRefunds = Math.max(0, refunds - previousFinancialAttention.refunds)
          const newPaymentDue = Math.max(0, paymentDue - previousFinancialAttention.paymentDue)
          if (newRefunds > 0) showNotice({ kind: 'attention', message: `新增 ${newRefunds} 张桌有退款待办，请立即进入收银与退款处理。` })
          else if (newPaymentDue > 0) showNotice({ kind: 'attention', message: `新增 ${newPaymentDue} 张桌有未收款或付款待核对，请查看桌台状态。` })
        }
        const canRead = FULFILLMENT_READ_PERMISSIONS.some(permission => nextOperations.actor.capabilities.includes(permission))
        if (!canRead) {
          fulfillmentRevisionRef.current += 1
          setFulfillment(null)
          knownActionKeysRef.current = null
        } else if (!fulfillmentRead) await fulfillmentQueue.request()
        if (signal.aborted || accessAtStart !== accessRevision) return
        if (nextOperations.actor.capabilities.includes('loyalty.redemption.fulfill') && api.loadMemberBenefitTasks) {
          try {
            const nextBenefits = await api.loadMemberBenefitTasks(null, signal)
            if (signal.aborted || accessAtStart !== accessRevision) return
            setMemberBenefits(nextBenefits)
          }
          catch (error) {
            if (signal.aborted) return
            if (error instanceof StaffActionsApiError && error.status === 401) { denySession(); return }
            setMemberBenefits(null)
          }
        } else setMemberBenefits(null)
        if (!signal.aborted && accessAtStart === accessRevision) setPhase('ready')
      } catch (error) {
        if (signal.aborted || accessAtStart !== accessRevision) return
        setPhase('error')
        if (error instanceof StaffActionsApiError && error.status === 401) denySession()
        else showNotice({ kind: 'error', message: actionError(error, '现场数据暂时无法读取，请重试') })
      } finally {
        await fulfillmentRead
      }
    })
    return {
      request: (afterCurrent = false) => operationsQueue.request(afterCurrent),
      // A confirmed KDS action must not wait for unrelated table/benefit reads.
      requestFulfillment: () => fulfillmentQueue.request(true),
      cancel: () => { operationsQueue.cancel(); fulfillmentQueue.cancel() },
    }
  }, [api, markFulfillmentPending, onLoginRequired, showNotice])

  const load = useCallback((quiet = false, polling = false) => {
    if (!quiet) { setPhase('loading'); setHistoryRefreshRevision(value => value + 1) }
    return refreshQueue.request(!polling)
  }, [refreshQueue])

  const reportTablePayment = useCallback((message: string) => {
    showNotice({ kind: 'success', message })
    void load(true)
  }, [load, showNotice])

  const loadReservations = useCallback(async () => {
    reservationRequestRef.current?.abort()
    const controller = new AbortController()
    reservationRequestRef.current = controller
    const query = reservationListQuery(reservationRange, appliedReservationDates.from, appliedReservationDates.to)
    if (query === null) {
      setReservations([])
      setReservationMessage('请选择历史查询的起止日期')
      return
    }
    setReservationMessage(null)
    if (!reservationInbox && reservationRange === 'current') void api.loadReservationIntake?.(controller.signal).then(queue=>{
      if (!controller.signal.aborted) { setPriorityQueue(queue); setPriorityError(false) }
    }).catch(error=>{
      if(controller.signal.aborted)return
      setPriorityQueue(null)
      if(error instanceof StaffActionsApiError&&error.status===401)onLoginRequired?.()
      else setPriorityError(true)
    })
    try {
      const options: StaffReservationListOptions = {...query, search:reservationSearch, status:reservationInbox ? 'pending' : undefined}
      const result = (reservationInbox || query.range === 'history') && api.loadReservationPage
        ? await api.loadReservationPage(options, reservationPage, controller.signal)
        : { data: await api.loadReservations(options, controller.signal), hasMore: false }
      if (controller.signal.aborted) return
      if (reservationInbox && reservationPage > 0 && !result.data.length) {
        setReservationPage(page => page - 1)
        return
      }
      setReservations(result.data)
      setHasMoreReservations(result.hasMore)
    } catch (error) {
      if (controller.signal.aborted || (error instanceof StaffActionsApiError && error.code === 'ABORTED')) return
      if (error instanceof StaffActionsApiError && error.status === 401) {
        onLoginRequired?.()
        return
      }
      if (error instanceof StaffActionsApiError && error.status === 403) {
        setReservations([])
        setReservationMessage('当前岗位没有预约查看权限')
        return
      }
      setReservations([])
      setReservationMessage('预约信息暂时无法读取，请刷新重试')
    }
  }, [api, onLoginRequired, appliedReservationDates, reservationSearch, reservationRange, reservationPage, reservationInbox])

  useEffect(() => {
    void load()
    return () => {
      refreshQueue.cancel()
      reservationRequestRef.current?.abort()
      secondaryTableSessionIdRef.current = null
    }
  }, [load, refreshQueue])

  useEffect(() => () => noticeController.dispose(), [noticeController])

  const resetTableActionState = useCallback((clearSelection = false) => {
    secondaryTableSessionIdRef.current = null
    setTableActionDialogOpen(false)
    setGuestCount('')
    setMinimumSpendYuan('');setMinimumSpendMode('order_gate')
    setPrimaryServiceEmployeeId('')
    setOpenTableRecommendationScene('unsure')
    setCapacityReason('')
    setTransferTargetId(null)
    setTransferReason('')
    setCloseConfirm(false)
    setCustomerLeftConfirm(false)
    setCloseIssue(null)
    setOrderSheetMode(null)
    setTablePaymentOpen(false)
    setCardRead(null)
    setCardCollection(null)
    setObservationOpen(false)
    setRecommendationOpen(false)
    setParticipantMovementOpen(false)
    if (clearSelection) setSelectedTableId(null)
  }, [])

  const dismissTableActionDialog = useCallback(() => {
    resetTableActionState(true)
  }, [resetTableActionState])

  const openTableSecondary = useCallback((sessionId: string, open: () => void) => {
    if (sessionId.startsWith('optimistic-')) return
    secondaryTableSessionIdRef.current = sessionId
    setTableActionDialogOpen(false)
    open()
  }, [])

  const returnToTableActionDialog = useCallback((close: () => void) => {
    close()
    const sessionId = secondaryTableSessionIdRef.current
    secondaryTableSessionIdRef.current = null
    if (sessionId !== null && selectedTable?.activeSession?.id === sessionId) {
      setTableActionDialogOpen(true)
    }
  }, [selectedTable])

  useEffect(() => {
    setTab(initialTab)
    resetTableActionState(true)
  }, [initialTab, resetTableActionState])

  useEffect(() => {
    pendingActionRef.current = pendingAction
  }, [pendingAction])

  useEffect(() => {
    if (tab !== 'reservations') return
    void loadReservations()
    const timer = globalThis.setInterval(() => {
      if (document.visibilityState === 'visible' && pendingActionRef.current === null) void loadReservations()
    }, 15_000)
    return () => globalThis.clearInterval(timer)
  }, [loadReservations, tab])

  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === 'visible' && pendingAction === null) void load(true, true)
    }
    const timer = globalThis.setInterval(poll, 5_000)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') poll()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      globalThis.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [load, pendingAction])

  const revealPermissionGuidance = useCallback((permission: Parameters<typeof guidanceForPermission>[0]) => {
    showNotice({ kind: 'guidance', message: guidanceForPermission(permission) })
  }, [showNotice])

  const permissions = operations?.actor.capabilities ?? []
  const showFloorTools = permissions.some(p => ['table.open', 'table.manage', 'table.view_all', 'table.participation.manage', 'table.assignment.manage'].includes(p))
  const pendingKds = api.pendingKdsActions?.() ?? []
  const legacyKdsTaskIds = api.unattributedKdsTaskIds?.() ?? []
  const fulfillmentBlocked = (taskId: string) => fulfillmentStale || fulfillment?.actor.actionSessionValid === false || pendingFulfillment.has(taskId) || legacyKdsTaskIds.includes(taskId) || pendingKds.some(item => item.taskId === taskId)
  const serviceActions = useMemo(() => operations === null
    ? []
    : actionableServiceTasks(operations.tasks, operations.actor.id), [operations])
  const fulfillmentActions = useMemo(() => actionableFulfillmentItems(fulfillment?.workItems ?? []), [fulfillment])
  const fulfillmentVisibleItems = useMemo(() => visibleFulfillmentItems(fulfillment?.workItems ?? []), [fulfillment])
  const filteredMemberBenefits=useMemo(()=>filterMemberBenefitTasks(memberBenefits,memberBenefitQuery),[
    memberBenefitQuery,memberBenefits,
  ])
  const visibleServiceActions = useMemo(() => prioritizeActionFact(
    serviceActions, initialFactId, (task) => task.id, serviceLimit,
  ), [initialFactId, serviceActions, serviceLimit])
  const threeScreenEnabled=fulfillment?.actor.threeScreenWorkflowEnabled===true||fulfillment?.actor.sharedPickupActive===true
  useEffect(()=>{
    if(tab!=='fulfillment'||!fulfillment||fulfillmentStale||fulfillment.actor.actionSessionValid===false||pendingFulfillment.size||pendingKds.length||legacyKdsTaskIds.length||!onNavigate||typeof window==='undefined')return
    const screen=productionEntry(window.location.search,fulfillment.actor)
    if(screen)onNavigate(`/staff/fulfillment?screen=${screen}`)
  },[tab,fulfillment,fulfillmentStale,pendingFulfillment.size,pendingKds.length,legacyKdsTaskIds.length,onNavigate])
  const kitchenEnabled=fulfillment?.actor.kitchenBatchBoardEnabled===true&&!!api.loadKitchenBoard&&!!api.runKitchenCommand&&permissions.includes('kds.prepare')&&fulfillment?.actor.allowedStations.includes('kitchen')===true
  const filteredFulfillmentItems = useMemo(() => filterFulfillmentQueue(
    !threeScreenEnabled&&kitchenEnabled&&kitchenLegacyIds!==null&&fulfillmentHistory==='active'?fulfillmentVisibleItems.filter(item=>item.stationCode!=='kitchen'||kitchenLegacyIds.includes(item.taskId)):fulfillmentVisibleItems, fulfillmentHistory === 'delivery' ? 'delivery' : 'production', fulfillmentSearch,
  ), [fulfillmentVisibleItems, fulfillmentHistory, fulfillmentSearch, kitchenEnabled, kitchenLegacyIds, threeScreenEnabled])
  const visibleFulfillmentCards = useMemo(() => prioritizeActionFact(
    filteredFulfillmentItems, initialFactId, (item) => item.taskId, fulfillmentLimit,
  ), [filteredFulfillmentItems, initialFactId, fulfillmentLimit])
  const [initializedQueueActor, setInitializedQueueActor] = useStaffViewState<string | null>('fulfillment:initialized-actor', null)
  useEffect(() => {
    if (operations && initializedQueueActor !== operations.actor.id) {
      setInitializedQueueActor(operations.actor.id)
      if (!initialFactId) setFulfillmentHistory(operations.actor.capabilities.includes('kds.deliver')
        && !operations.actor.capabilities.includes('kds.prepare') ? 'delivery' : 'active')
    }
  }, [operations, initialFactId, initializedQueueActor, setInitializedQueueActor, setFulfillmentHistory])
  const selectedInitialFact = useRef<string | null>(null)
  const scrolledInitialFact = useRef<string | null>(null)
  useEffect(() => {
    const item = fulfillmentVisibleItems.find(item => item.taskId === initialFactId)
    if (item && selectedInitialFact.current !== initialFactId) {
      selectedInitialFact.current = initialFactId
      setFulfillmentHistory(item.readyForDelivery ? 'delivery' : 'active')
    }
  }, [initialFactId, fulfillmentVisibleItems])
  const attentionTableIds = useMemo(() => new Set([
    ...serviceActions.map((task) => task.tableId),
    ...fulfillmentActions.map((item) => item.table.id),
  ]), [fulfillmentActions, serviceActions])
  const tableAreas = useMemo(() => [...new Map((operations?.tables ?? []).map((table) => (
    [table.areaId, table.areaName] as const
  ))).entries()], [operations?.tables])
  const { visibleTables, tablePaymentDueCount } = useMemo(() => {
    const tables = operations?.tables ?? []
    const inSelectedArea = (table: StaffActionTable) => tableAreaId === 'all' || table.areaId === tableAreaId
    const paymentTables = visibleStaffTables(tables, 'unpaid', tableQuery).filter(inSelectedArea)
    return {
      visibleTables: tableScope === 'unpaid'
        ? paymentTables
        : visibleStaffTables(tables, tableScope, tableQuery, attentionTableIds).filter(inSelectedArea),
      tablePaymentDueCount: paymentTables.length,
    }
  }, [attentionTableIds, operations?.tables, tableAreaId, tableQuery, tableScope])
  const tableFinancialSummary = useMemo(() => staffTableFinancialSummary(
    operations?.tables ?? [],
  ), [operations?.tables])
  const paymentExceptionCount = operations?.tables.filter(table => table.activeSession?.financialState === 'payment_exception').length ?? 0
  const canOpenCashier = staffModuleForRoute('/staff/payments')?.permissionCodes.some(code => permissions.includes(code))
  const hasMatchOutsideScope = visibleTables.length === 0 && tableQuery.trim() !== ''
    && visibleStaffTables(operations?.tables ?? [], 'all', tableQuery).length > 0
  const tableExceptionCount = tableFinancialSummary.exceptions
  const tableRefundCount = tableFinancialSummary.refunds
  const tableRefundActionCount = tableFinancialSummary.refundActions
  const tableRefundProcessingCount = tableFinancialSummary.refundsProcessing
  const currentActionKeys = useMemo(() => [
    ...serviceActions.map((task) => `service:${task.id}`),
    ...fulfillmentActions.map((item) => fulfillmentNoticeKey(item)),
  ], [fulfillmentActions, serviceActions])

  useEffect(() => {
    if (initialTableFocusAppliedRef.current || initialTableSessionId === null || operations === null) return
    const table = operations.tables.find((candidate) => candidate.activeSession?.id === initialTableSessionId)
    if (table === undefined) return
    initialTableFocusAppliedRef.current = true
    setSelectedTableId(table.id)
    setTableActionDialogOpen(true)
  }, [initialTableSessionId, operations])

  useEffect(()=>{
    if(initialFactId===null || scrolledInitialFact.current === initialFactId) return
    const exists=serviceActions.some((task)=>task.id===initialFactId)
      || fulfillmentVisibleItems.some((item)=>item.taskId===initialFactId)
    if(!exists) return
    scrolledInitialFact.current = initialFactId
    setFocusedActionId(initialFactId)
    requestAnimationFrame(()=>document.querySelector<HTMLElement>(
      `[data-action-fact-id="${CSS.escape(initialFactId)}"]`,
    )?.scrollIntoView({behavior:'smooth',block:'center'}))
  },[fulfillmentVisibleItems,initialFactId,initialFocus,serviceActions])

  const focusActionCard=(factId:string)=>{
    setFocusedActionId(factId)
    document.querySelector<HTMLElement>(`[data-action-fact-id="${CSS.escape(factId)}"]`)?.focus()
  }

  useEffect(() => {
    if (operations === null || (FULFILLMENT_READ_PERMISSIONS.some(permission => operations.actor.capabilities.includes(permission)) && fulfillment === null)) return
    const current = new Set(currentActionKeys)
    const previous = knownActionKeysRef.current
    knownActionKeysRef.current = current
    if (previous === null) return
    const hasNewAttention = serviceActions.some((task) => (
      !previous.has(`service:${task.id}`)
      && (task.priority === 'urgent' || task.interactionMode === 'manager_resolution')
    )) || fulfillmentActions.some((item) => (
      !previous.has(fulfillmentNoticeKey(item)) && fulfillmentNeedsPhoneAttention(item,threeScreenEnabled) && (item.readyForDelivery || item.overdue)
    ))
    if (hasNewAttention && typeof navigator.vibrate === 'function') navigator.vibrate([18, 45, 18])
    const newFulfillment = fulfillmentActions.filter((item) => !previous.has(fulfillmentNoticeKey(item))&&fulfillmentNeedsPhoneAttention(item,threeScreenEnabled))
    const newService = serviceActions.filter((task) => !previous.has(`service:${task.id}`))
    if (newFulfillment.length > 0) {
      showNotice({ kind: 'attention', message: `新增 ${newFulfillment.length} 项出品，请查看待制作或待取情况。` })
    } else if (newService.length > 0) {
      showNotice({ kind: 'attention', message: `新增 ${newService.length} 项桌台服务，请及时处理。` })
    }
  }, [currentActionKeys, fulfillment, fulfillmentActions, operations, pendingAction, serviceActions, showNotice, threeScreenEnabled])

  const selectTable = (table: StaffActionTable, openDialog = true) => {
    secondaryTableSessionIdRef.current = null
    setSelectedTableId(table.id)
    setTableActionDialogOpen(openDialog)
    setGuestCount('')
    setMinimumSpendYuan('');setMinimumSpendMode('order_gate')
    setPrimaryServiceEmployeeId('')
    setOpenTableRecommendationScene('unsure')
    setCapacityReason('')
    setTransferTargetId(null)
    setTransferReason('')
    setCloseConfirm(false)
    setCustomerLeftConfirm(false)
    setCloseIssue(null)
    noticeController.clear()
    setOrderSheetMode(null)
    setTablePaymentOpen(false)
    setCardRead(null)
    setCardCollection(null)
    setObservationOpen(false)
    setRecommendationOpen(false)
    setParticipantMovementOpen(false)
  }

  const openTable = async (forTicketHolder: boolean) => {
    if (operations === null || selectedTable === null) return
    if (!hasPermission(permissions, 'table.open')) return revealPermissionGuidance('table.open')
    const minimumText=!dailyMinimum ? '0' : minimumSpendYuan.trim()||'0'
    const minimumSpendMinor=Math.round(Number(minimumText)*100)
    if(!/^\d+(\.\d{1,2})?$/.test(minimumText)||!Number.isSafeInteger(minimumSpendMinor)) return showNotice({kind:'error',message:'最低消费请填写非负金额，最多两位小数'})
    const validated = validateOpenTableInput(selectedTable, guestCount, capacityReason)
    if ('error' in validated) return showNotice({ kind: 'error', message: validated.error })
    if (!primaryServiceEmployeeId) return showNotice({ kind:'error',message:'请选择本次主服务员' })
    setPendingAction(`table:${selectedTable.id}`)
    try {
      await api.openTable({
        ...(forTicketHolder ? { forTicketHolder: true } : {}),
        tableId: selectedTable.id,
        minimumSpendMinor,minimumSpendMode:dailyMinimum?minimumSpendMode:'order_gate',
        primaryServiceEmployeeId,
        ...validated,
        guestProfileSnapshot: recommendationSceneSnapshot(openTableRecommendationScene),
      })
      // Ignore reads started before the receipt. Only this table needs a
      // placeholder, and a fresher read may already have its real session.
      tableReceiptRevision.current += 1
      const openedAt = new Date().toISOString()
      setOperations(current => {
        if (!current || current.actor.id !== operations.actor.id) return current
        const table = current.tables.find(row => row.id === selectedTable.id)
        if (!table || table.activeSession !== null) return current
        return replaceTableSession(current, table.id, {
          id: `optimistic-${table.id}`, status: 'open', openedAt,
          guestCount: validated.guestCount, capacityAtOpen: table.capacity,
          guestProfileSnapshot: recommendationSceneSnapshot(openTableRecommendationScene),
          latestMood: null, guestCartWritesFrozen: false, financialState: 'no_order',
          orderCount: 0, unpaidOrderCount: 0, pendingPaymentCount: 0, refundAttentionCount: 0,
        })
      })
      showNotice({ kind: 'success', message: `${selectedTable.code} 已开台，${validated.guestCount}人` })
      await load(true)
    } catch (error) {
      showNotice({ kind: 'error', message: actionError(error, '开台未完成，请核对后重试') })
      void load(true)
    } finally {
      setPendingAction(null)
    }
  }

  const updateGuestCount = async (change: GuestCountChange, key: string) => {
    const session = selectedTable?.activeSession
    if (!session) throw new Error('请重新打开桌台')
    try {
      const confirmedCount = await api.updateGuestCount(session.id, change, key)
      tableReceiptRevision.current += 1
      setOperations(current => {
        const active = current?.tables.find(table => table.id === change.tableId)?.activeSession
        if (!current || current.actor.id !== operations?.actor.id || active?.id !== session.id ||
            active.locationVersion !== session.locationVersion || active.guestCount !== session.guestCount) return current
        return replaceTableSession(current, change.tableId, { ...active, guestCount: confirmedCount })
      })
      return confirmedCount
    } finally {
      void load(true)
    }
  }

  const closeTable = async () => {
    if (operations === null || selectedTable?.activeSession === null || selectedTable === null) return
    if (!hasPermission(permissions, 'table.close')) return revealPermissionGuidance('table.close')
    if (!closeConfirm) {
      setCloseConfirm(true)
      showNotice({ kind: 'guidance', message: '请再次确认结台。系统会先核对付款和出品；有未结事项时会保留桌台并说明原因。' })
      return
    }
    const snapshot = operations
    const sessionId = selectedTable.activeSession.id
    const actionKey = `table-close:${sessionId}`
    if (actionLocksRef.current.has(actionKey)) return
    actionLocksRef.current.add(actionKey)
    setPendingAction(`table:${selectedTable.id}`)
    setOperations(replaceTableSession(snapshot, selectedTable.id, null))
    try {
      await api.closeTable(sessionId, selectedTable.activeSession.status)
      showNotice({ kind: 'success', message: `${selectedTable.code} 已关台，可安排下一桌客人` })
      setCloseConfirm(false)
      setCloseIssue(null)
      await load(true)
    } catch (error) {
      if (error instanceof StaffActionsApiError && error.partialMutation) await load(true)
      else setOperations(snapshot)
      const issue = actionError(error, '关台未完成，已恢复真实桌台状态')
      setCloseConfirm(false)
      setCloseIssue(issue)
      showNotice({ kind: 'error', message: issue })
    } finally {
      actionLocksRef.current.delete(actionKey)
      setPendingAction(null)
    }
  }

  const closeAfterCustomerLeft = async () => {
    if (operations === null || selectedTable?.activeSession === null || selectedTable === null) return
    if (!hasPermission(permissions, 'table.close') || !hasPermission(permissions, 'table.turnover_unsettled')) {
      return revealPermissionGuidance('table.close')
    }
    if (!customerLeftConfirm) {
      setCustomerLeftConfirm(true)
      showNotice({ kind: 'guidance', message: '请再次确认：顾客已离店。系统会释放物理桌台，取消未履约部分；付款、退款和对账后续会原样保留给收银处理。' })
      return
    }
    const snapshot = operations
    const sessionId = selectedTable.activeSession.id
    const actionKey = `table-customer-left:${sessionId}`
    if (actionLocksRef.current.has(actionKey)) return
    actionLocksRef.current.add(actionKey)
    setPendingAction(`table:${selectedTable.id}`)
    setOperations(replaceTableSession(snapshot, selectedTable.id, null))
    try {
      await api.closeTableAfterCustomerLeft(sessionId, '顾客已离店，财务后续处理不阻断物理翻台')
      showNotice({ kind: 'success', message: `${selectedTable.code} 已释放桌台；付款、退款和对账后续已保留到收银处理。` })
      setCustomerLeftConfirm(false)
      setCloseConfirm(false)
      setCloseIssue(null)
      await load(true)
    } catch (error) {
      setOperations(snapshot)
      const issue = actionError(error, '顾客离店翻台未完成，已恢复真实桌台状态')
      setCustomerLeftConfirm(false)
      setCloseIssue(issue)
      showNotice({ kind: 'error', message: issue })
    } finally {
      actionLocksRef.current.delete(actionKey)
      setPendingAction(null)
    }
  }

  const setGuestCartFreeze = async () => {
    if (operations === null || selectedTable?.activeSession === null || selectedTable === null) return
    if (!hasPermission(permissions, 'guest.cart.freeze')) return revealPermissionGuidance('guest.cart.freeze')
    const snapshot = operations
    const frozen = !selectedTable.activeSession.guestCartWritesFrozen
    const actionKey = `guest-cart-freeze:${selectedTable.activeSession.id}`
    if (actionLocksRef.current.has(actionKey)) return
    actionLocksRef.current.add(actionKey)
    setPendingAction(`table:${selectedTable.id}`)
    setOperations(replaceGuestCartFreeze(snapshot, selectedTable.id, frozen))
    try {
      await api.setGuestCartFreeze(
        selectedTable.activeSession.id,
        frozen,
        frozen ? '服务人员核对本桌点单' : undefined,
      )
      showNotice({
        kind: 'success',
        message: frozen
          ? `${selectedTable.code} 顾客购物车已锁定；顾客仍可查看，暂不能增减或付款`
          : `${selectedTable.code} 顾客购物车已恢复共同修改`,
      })
      await load(true)
    } catch (error) {
      setOperations(snapshot)
      showNotice({ kind: 'error', message: actionError(error, '共享购物车状态未更新，请重试') })
    } finally {
      actionLocksRef.current.delete(actionKey)
      setPendingAction(null)
    }
  }

  const actOnReservation = async (reservation: StaffReservation, action: 'confirm' | 'arrive' | 'complete') => {
    const actionKey = `reservation:${reservation.id}:${action}`
    if (actionLocksRef.current.has(actionKey)) return
    actionLocksRef.current.add(actionKey)
    const snapshot = reservations
    setPendingAction(actionKey)
    setReservations((current) => current?.map((item) => item.id === reservation.id
      ? { ...item, status: action === 'confirm' ? 'confirmed' : action === 'arrive' ? 'arrived' : 'completed' }
      : item) ?? null)
    try {
      await api.actOnReservation(reservation.id, action)
      window.dispatchEvent(new Event('mbox:reservations-changed'))
      showNotice({
        kind: 'success',
        message: action === 'confirm'
          ? `${reservation.customerName} 的预约已确认`
          : action === 'arrive'
            ? `${reservation.customerName} 已登记到店`
            : `${reservation.customerName} 的预约已完成归档`,
      })
      await loadReservations()
    } catch (error) {
      setReservations(snapshot)
      try {
        const date = new Date(reservation.arrivalAt).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})
        const range = reservationListQuery('history',date,date)
        const original = (await api.loadReservations({...range,search:reservation.publicId})).find(row=>row.id===reservation.id)
        if (!original) throw new Error('原预约尚未读到')
        setReservations(previous=>previous?.map(row=>row.id===original.id?original:row)??null)
        showNotice({kind:'guidance',message:`原预约已核对 · ${reservationStatusLabel(original.status)}`})
      } catch {
        showNotice({ kind: 'error', message: actionError(error, '预约结果待核对，请刷新后查看原预约') })
      }
    } finally {
      actionLocksRef.current.delete(actionKey)
      setPendingAction(null)
    }
  }

  const overridePriority = async (entry: StaffReservationIntakeEntry, mode: 'promote' | 'demote' | 'clear') => {
    if (api.overrideReservationPriority === undefined) return
    const reason = (await promptAction({
      title: '填写优先安排调整原因',
      description: `${mode === 'promote' ? '上调' : mode === 'demote' ? '下调' : '恢复默认'}“${entry.customerName}”的安排顺序。`,
      label: '调整原因',
      confirmLabel: '继续',
    }))?.trim() ?? ''
    if (reason.length < 2) return showNotice({ kind: 'guidance', message: '请填写至少2个字的队列调整原因。' })
    const actionKey = `priority:${entry.kind}:${entry.publicId}`
    if (actionLocksRef.current.has(actionKey)) return
    actionLocksRef.current.add(actionKey); setPendingAction(actionKey)
    try {
      await api.overrideReservationPriority({ kind: entry.kind, publicId: entry.publicId, mode, reason })
      showNotice({ kind: 'success', message: '优先安排顺序已调整；不会绕过门店容量，也不承诺固定桌位。' })
      await loadReservations()
    } catch (error) { showNotice({ kind: 'error', message: actionError(error, '优先安排顺序未调整，请重试') }) }
    finally { actionLocksRef.current.delete(actionKey); setPendingAction(null) }
  }

  const transferTable = async () => {
    if (operations === null || selectedTable?.activeSession === null || selectedTable === null || transferTargetId === null) return
    if (!hasPermission(permissions, 'table.transfer')) return revealPermissionGuidance('table.transfer')
    const target = operations.tables.find((table) => table.id === transferTargetId)
    if (target === undefined) return showNotice({ kind: 'error', message: '请选择有效的目标桌台' })
    const needsReason = selectedTable.activeSession.guestCount > target.capacity
    if (needsReason && transferReason.trim().length === 0) {
      return showNotice({ kind: 'error', message: `人数超过${target.code}容量${target.capacity}人，请填写加座说明` })
    }
    const snapshot = operations
    const session = selectedTable.activeSession
    setPendingAction(`table:${selectedTable.id}`)
    setOperations(transferSession(snapshot, selectedTable.id, target.id, session))
    try {
      await api.transferTable({
        tableSessionId: session.id,
        expectedSourceTableId: selectedTable.id,
        expectedLocationVersion: session.locationVersion ?? 0,
        targetTableId: target.id,
        ...(needsReason ? { capacityOverrideReason: transferReason.trim() } : {}),
      })
      showNotice({ kind: 'success', message: `${selectedTable.code} 已转至 ${target.code}` })
      setSelectedTableId(target.id)
      setTransferTargetId(null)
      setTransferReason('')
      await load(true)
    } catch (error) {
      setOperations(snapshot)
      showNotice({ kind: 'error', message: actionError(error, '转桌未完成，桌台状态已恢复') })
    } finally {
      setPendingAction(null)
    }
  }

  const acknowledgeComplaint = async (task: StaffServiceTask) => {
    const key = `service:${task.id}`
    if (actionLocksRef.current.has(key)) return
    actionLocksRef.current.add(key)
    setPendingAction(key)
    try {
      await api.acknowledgeComplaint(task.id)
      showNotice({ kind: 'success', message: '已接手客诉，处理后请记录结果' })
    } catch (error) {
      showNotice({ kind: 'error', message: actionError(error, '接手结果待核对，请查看最新负责人') })
    } finally {
      try { await load(true) } finally {
        actionLocksRef.current.delete(key)
        setPendingAction(null)
      }
    }
  }

  const completeServiceTask = async (task: StaffServiceTask) => {
    if (operations === null) return
    if (!hasPermission(permissions, 'service.execute')) return revealPermissionGuidance('service.execute')
    const resolutionNote = resolutionNotes[task.id]?.trim()
    if (task.interactionMode === 'manager_resolution' && (resolutionNote?.length ?? 0) < 4) {
      return showNotice({ kind: 'guidance', message: '投诉需要值班经理简要记录现场处理结果后再完成' })
    }
    const snapshot = operations
    setPendingAction(`service:${task.id}`)
    setOperations({ ...snapshot, tasks: snapshot.tasks.filter((item) => item.id !== task.id) })
    try {
      await api.completeServiceTask(task.id, resolutionNote)
      setResolutionNotes((current) => {
        const next = { ...current }
        delete next[task.id]
        return next
      })
      showNotice({ kind: 'success', message: `${task.tableCode} 的“${task.title}”已完成` })
      await load(true)
    } catch (error) {
      setOperations(snapshot)
      showNotice({ kind: 'error', message: actionError(error, '服务任务未完成，任务已恢复') })
    } finally {
      setPendingAction(null)
    }
  }

  const runFulfillmentAction = async (item: StaffFulfillmentData['workItems'][number]) => {
    if (fulfillment === null || fulfillmentStaleRef.current || fulfillment.actor.actionSessionValid === false) return
    const actionKey = `kds:${item.taskId}`
    if (api.unattributedKdsTaskIds?.().includes(item.taskId) || actionLocksRef.current.has(actionKey) || pendingFulfillmentRef.current.has(item.taskId)
      || api.pendingKdsActions?.().some(pending => pending.taskId === item.taskId)) return
    const action = fulfillmentAction(item, fulfillmentHistory === 'delivery' ? 'delivery' : 'production')
    if(action==='complete'&&item.productionScreen){onNavigate?.(`/staff/fulfillment?screen=${item.productionScreen}`);return}
    if (threeScreenEnabled && action === 'deliver') { showNotice({kind:'success',message:'请在吧台取餐屏确认取走，这里会自动同步'}); return }
    if (action === null) return revealPermissionGuidance(item.readyForDelivery ? 'kds.deliver' : 'kds.prepare')
    actionLocksRef.current.add(actionKey)
    markFulfillmentPending(item.taskId, 'submitting')
    fulfillmentRevisionRef.current += 1
    try {
      const selected = quantitySelections[`${item.taskId}:${action}`]
      const quantity = action === 'remake' ? undefined : selected !== undefined ? Number(selected) : item.quantities ? (action === 'deliver' ? item.quantities.ready : item.quantities.unmade + item.quantities.started) : undefined
      if (quantity !== undefined && (!Number.isSafeInteger(quantity) || quantity < 1)) throw new Error('请选择实际完成的份数')
      await api.runKdsAction(item.taskId, action, quantity)
      setQuantitySelections(current => { const next = { ...current }; delete next[`${item.taskId}:${action}`]; return next })
      fulfillmentRevisionRef.current += 1
      markFulfillmentPending(item.taskId, 'syncing')
      setHistoryRefreshRevision(value => value + 1)
      showNotice({ kind: 'success', message: action === 'remake'
        ? `${item.item.productName} 已确认重新制作，正在更新待办`
        : `${item.table.code} · ${item.item.productName}${quantity === undefined ? '' : ` 本次 ${quantity} 份`}${action === 'deliver' ? '已确认送达' : '已确认制作完成'}，正在更新待办` })
    } catch (error) {
      fulfillmentRevisionRef.current += 1
      const unknown = api.pendingKdsActions?.().some(pending => pending.taskId === item.taskId) === true
      markFulfillmentPending(item.taskId, unknown ? 'unknown' : null)
      fulfillmentStaleRef.current = true
      setFulfillmentStale(true)
      showNotice({ kind: 'error', message: actionError(error, '尚未确认操作结果，请刷新核对；重试将沿用本次操作编号') })
      if (error instanceof StaffActionsApiError && (error.status === 401 || error.code === 'KDS_SESSION_INVALID')) onLoginRequired?.()
    } finally {
      // Keep confirmed and unknown commands locked. Only a read begun after the
      // confirmation releases a task; unknown results require the original replay.
      void refreshQueue.requestFulfillment()
      void load(true)
    }
  }

  const recoverKdsResults = async () => {
    if (!api.recoverKdsResults || actionLocksRef.current.has('kds:recover')
      || [...pendingFulfillmentRef.current.values()].includes('submitting')) return
    actionLocksRef.current.add('kds:recover')
    const pending = api.pendingKdsActions?.() ?? []
    setPendingAction('kds:recover')
    fulfillmentRevisionRef.current += 1
    for (const item of pending) markFulfillmentPending(item.taskId, 'submitting')
    try {
      await api.recoverKdsResults()
      showNotice({ kind: 'success', message: '原制作/送达操作结果已恢复' })
    } catch (error) {
      showNotice({ kind: 'error', message: actionError(error, '原操作结果仍待确认，恢复会沿用原数量和编号') })
    } finally {
      fulfillmentRevisionRef.current += 1
      const remaining = new Set(api.pendingKdsActions?.().map(item => item.taskId) ?? [])
      for (const item of pending) markFulfillmentPending(item.taskId, remaining.has(item.taskId) ? 'unknown' : 'syncing')
      setHistoryRefreshRevision(value => value + 1)
      actionLocksRef.current.delete('kds:recover')
      setPendingAction(null)
      void refreshQueue.requestFulfillment()
      void load(true)
    }
  }

  const cancelCarryoverFulfillment = async (item: StaffFulfillmentData['workItems'][number]) => {
    if (fulfillment === null || !item.carryover || fulfillment.actor.actionSessionValid === false || fulfillmentStaleRef.current || pendingFulfillmentRef.current.has(item.taskId) || api.pendingKdsActions?.().some(pending => pending.taskId === item.taskId) || api.unattributedKdsTaskIds?.().includes(item.taskId)) return
    if (!permissions.includes('kds.exception.manage')) {
      return showNotice({ kind: 'guidance', message: '跨营业日遗留取消需要出品异常处理权限，请交给值班经理。' })
    }
    const reasonNote = carryoverCancelNotes[item.taskId]?.trim() ?? ''
    if (reasonNote.length < 4) {
      return showNotice({ kind: 'guidance', message: '请记录遗留原因和现场核对结果，至少4个字。' })
    }
    if (carryoverCancelConfirmTaskId !== item.taskId) {
      setCarryoverCancelConfirmTaskId(item.taskId)
      return showNotice({ kind: 'guidance', message: '请再次确认：只取消这项历史出品，不会改写原营业日收入。' })
    }
    setPendingAction(`kds-cancel:${item.taskId}`)
    fulfillmentRevisionRef.current += 1
    markFulfillmentPending(item.taskId, 'submitting')
    try {
      await api.cancelKdsTask(item.taskId, reasonNote)
      setCarryoverCancelNotes((current) => {
        const next = { ...current }
        delete next[item.taskId]
        return next
      })
      setCarryoverCancelConfirmTaskId(null)
      showNotice({ kind: 'success', message: `${item.table.code} · ${item.item.productName} 的历史出品已受控取消` })
      markFulfillmentPending(item.taskId, 'syncing')
    } catch (error) {
      markFulfillmentPending(item.taskId, null)
      fulfillmentStaleRef.current = true
      setFulfillmentStale(true)
      showNotice({ kind: 'error', message: actionError(error, '历史出品取消结果未确认，请读取最新任务核对') })
    } finally {
      fulfillmentRevisionRef.current += 1
      setPendingAction(null)
      void load(true)
    }
  }

  const cancelAllCarryoverFulfillment = async () => {
    const carryover = fulfillmentVisibleItems.filter((item) => item.carryover)
    if (carryover.length === 0 || fulfillment?.actor.actionSessionValid === false || pendingAction !== null || fulfillmentStaleRef.current || pendingFulfillmentRef.current.size > 0 || (api.pendingKdsActions?.().length ?? 0) > 0 || (api.unattributedKdsTaskIds?.().length ?? 0) > 0) return
    if (!permissions.includes('kds.exception.manage')) {
      return revealPermissionGuidance('kds.exception.manage')
    }
    const reason = carryoverBulkReason.trim()
    if (reason.length < 4) {
      return showNotice({kind:'guidance',message:'批量处理前请填写至少4个字的现场核对原因。'})
    }
    if (!(await confirmAction({
      title:`确认处理 ${carryover.length} 项历史遗留`,
      description:`这些任务将逐项记录“不再出品”，不会删除历史、改写收入或自动退款。\n原因：${reason}`,
      confirmLabel:'确认逐项结案',
    }))) return
    // The confirmation dialog can remain open while a poll or another command runs.
    if (fulfillmentStaleRef.current || pendingFulfillmentRef.current.size > 0 || (api.pendingKdsActions?.().length ?? 0) > 0) return
    setPendingAction('kds-cancel:all-carryover')
    fulfillmentRevisionRef.current += 1
    for (const item of carryover) markFulfillmentPending(item.taskId, 'submitting')
    let completed=0
    const failures:string[]=[]
    for (const item of carryover) {
      try {
        await api.cancelKdsTask(item.taskId,reason)
        completed+=1
        markFulfillmentPending(item.taskId, 'syncing')
      } catch(error) {
        markFulfillmentPending(item.taskId, null)
        fulfillmentStaleRef.current = true
        setFulfillmentStale(true)
        failures.push(`${item.taskId}：${error instanceof Error?error.message:'请求未完成，原因未返回'}`)
        // Each task is independently idempotent. Continue so one stale task
        // cannot prevent the remaining verified carryover from being closed.
      }
    }
    fulfillmentRevisionRef.current += 1
    setCarryoverBulkReason('')
    setPendingAction(null)
    showNotice(completed===carryover.length
      ? {kind:'success',message:`${completed} 项历史出品均已受控结案。`}
      : {kind:'attention',message:`已结案 ${completed} 项，另有 ${carryover.length-completed} 项未结案。${failures.join('；')}`})
    await load(true)
  }

  const redeemAnnualGift = async (item:StaffAnnualGiftReservation) => {
    if (api.redeemAnnualGift===undefined||pendingAction!==null) return
    const selection=giftSelections[item.reservationId]??{productId:item.originalProductId,reason:''}
    const product=item.allowedProducts.find((candidate)=>candidate.productId===selection.productId)
    if (!product) return showNotice({kind:'guidance',message:'请选择已发布的原礼遇商品或合规替代品'})
    const reason=product.isOriginal?null:selection.reason.trim()
    if (!product.isOriginal&&(reason===null||reason.length<2)) {
      return showNotice({kind:'guidance',message:'使用替代品必须填写至少2个字的替换原因'})
    }
    if (!(await confirmAction({
      title: '确认核销会员礼遇',
      description: `为${item.tableCode}的${item.memberNo||'会员'}核销“${item.title}”？\n实际出品：${product.name} × ${item.quantity}${reason?`\n替换原因：${reason}`:''}`,
      confirmLabel: '确认核销',
    }))) return
    setPendingAction(`member-gift:${item.reservationId}`)
    try {
      await api.redeemAnnualGift({reservationId:item.reservationId,benefitId:item.benefitId,
        customerId:item.customerId,tableSessionId:item.tableSessionId,selectedProductId:product.productId,
        substitutionReason:reason})
      showNotice({kind:'success',message:'会员礼遇已核销并进入待出品；制作送达后才会完成'})
      await load(true)
    } catch (error) { showNotice({kind:'error',message:actionError(error,'会员礼遇未核销')}) }
    finally { setPendingAction(null) }
  }

  const redeemDailySnack = async (item:StaffDailySnackClaim) => {
    if (api.redeemDailySnack===undefined||pendingAction!==null||item.status!=='reserved') return
    if (!(await confirmAction({
      title: '确认核销每日点心',
      description: `核销“${item.title}”后将进入正式出品流程。`,
      confirmLabel: '确认核销',
    }))) return
    setPendingAction(`member-snack:${item.id}`)
    try {
      await api.redeemDailySnack(item.claimCode)
      showNotice({kind:'success',message:'每日点心已核销并进入待出品'})
      await load(true)
    } catch (error) { showNotice({kind:'error',message:actionError(error,'每日点心未核销')}) }
    finally { setPendingAction(null) }
  }

  const cancelAnnualGift = async (item:StaffAnnualGiftReservation) => {
    if (api.cancelAnnualGift===undefined||pendingAction!==null) return
    const reason=(await promptAction({title:'填写取消暂留现场原因',description:`取消${item.tableCode}的“${item.title}”暂留。`,label:'现场原因',confirmLabel:'继续'}))?.trim()??''
    if (reason.length<2) return showNotice({kind:'guidance',message:'必须填写取消原因，礼遇暂留未释放'})
    setPendingAction(`member-gift-cancel:${item.reservationId}`)
    try {
      await api.cancelAnnualGift({reservationId:item.reservationId,customerId:item.customerId,
        tableSessionId:item.tableSessionId,reason})
      showNotice({kind:'success',message:'生日或节日礼遇暂留已取消并释放'})
      await load(true)
    } catch (error) { showNotice({kind:'error',message:actionError(error,'会员礼遇暂留未取消')}) }
    finally { setPendingAction(null) }
  }

  const cancelDailySnack = async (item:StaffDailySnackClaim) => {
    if (api.cancelDailySnack===undefined||pendingAction!==null||item.status!=='reserved') return
    const reason=(await promptAction({title:'填写取消暂留现场原因',description:'取消暂留前，请填写至少2个字的现场原因。',label:'现场原因',confirmLabel:'继续'}))?.trim()??''
    if (reason.length<2) return showNotice({kind:'guidance',message:'必须填写取消原因，暂留未释放'})
    setPendingAction(`member-snack-cancel:${item.id}`)
    try {
      await api.cancelDailySnack(item.claimCode,reason)
      showNotice({kind:'success',message:'每日点心暂留已取消并释放'})
      await load(true)
    } catch (error) { showNotice({kind:'error',message:actionError(error,'每日点心暂留未取消')}) }
    finally { setPendingAction(null) }
  }

  const acceptMemberCode = (code:string) => {
    const normalized=normalizeMemberBenefitScanCode(code)
    setMemberScannerOpen(false)
    setMemberLookupOpen(true)
    setMemberBenefitQuery(normalized)
    setTab('tasks')
    if (!/^MBOX_CLAIM_V1:/i.test(code.trim()) && !/^DSN-/i.test(normalized)) {
      setMemberLookup(current => ({ code, revision: (current?.revision ?? 0) + 1 }))
      return
    }
    setMemberLookup(null)
    const matched=memberBenefitTaskCount(filterMemberBenefitTasks(memberBenefits,normalized))
    showNotice(matched>0
      ? {kind:'success',message:`已定位 ${matched} 项会员权益待办`}
      : {kind:'guidance',message:'当前负责桌台没有与该会员码或核销码匹配的待办'})
  }

  if (operations === null && phase === 'loading') {
    return <div className="staff-actions-gate"><LoaderCircle className="is-spinning" /> 正在读取现场</div>
  }

  const Header = compactBar ? 'div' : 'header'
  const panelTitle = tab === 'tables' ? '现场桌台' : tab === 'tasks' ? '服务任务'
    : tab === 'fulfillment' ? '出品与送达' : reservationInbox ? '待确认预约' : '预约与到店'
  const refreshActionPanel = () => {
    if (!reservationInbox) void load()
    if (tab === 'reservations') void loadReservations()
  }
  const actionHeader = (
    <Header className="staff-actions-header">
      <h1>{panelTitle}</h1>
      <button type="button" className="staff-actions-icon"
        aria-label={reservationInbox ? '刷新待确认预约' : tab === 'reservations' ? '刷新预约' : '刷新现场'}
        onClick={refreshActionPanel}>
        <RefreshCw size={18} className={phase === 'loading' ? 'is-spinning' : ''} />
      </button>
    </Header>
  )
  return (
    <section className="staff-actions-panel" aria-label="现场高频操作">
      {redeliveryItemId&&operations&&<ItemAfterSalesPanel itemId={redeliveryItemId} employeeId={operations.actor.id} onClose={()=>setRedeliveryItemId(null)} onChanged={()=>void load(true)}/>}
      {compactBar ? createPortal(actionHeader, compactBar) : actionHeader}
      {(tab === 'tables' || tab === 'tasks') && ((permissions.includes('reconciliation.view')||((permissions.includes('refund.request')||permissions.includes('table.minimum_spend.adjust'))&&permissions.includes('table.view_all')))&&<TablePrepaymentDirectory staffSessionId={staffSessionId} permissions={permissions}/>)}

      <div ref={noticeRef} className={`staff-actions-notice ${notice === null || tablePaymentOpen ? 'is-hidden' : `is-${notice.kind}`}`} role="status" aria-label="操作结果" data-action-reveal={tab === 'fulfillment' ? 'off' : undefined}>
        {notice?.kind === 'error' || notice?.kind === 'attention' ? <CircleAlert size={18} /> : notice?.kind === 'guidance' ? <AlertTriangle size={18} /> : <Check size={18} />}
        <span>{notice?.message}</span>
        {notice !== null && <button type="button" aria-label="关闭提示" onClick={() => noticeController.clear()}>×</button>}
      </div>

      {phase === 'error' && operations !== null && <p className="staff-actions-stale">刷新失败，当前显示上次成功数据。</p>}

      {tab === 'tables' && operations !== null && (
        <div className={`staff-table-workspace${tableScope === 'unpaid' ? ' is-payment-view' : ''}`}>
          {initialTableSessionId && !operations.tables.some(table=>table.activeSession?.id===initialTableSessionId) &&
            <p role="status" className="staff-actions-stale">原桌次已结束或当前不可见。请按原单核对，当前桌台可能已接待新客。
              {canOpenCashier&&onNavigate&&
                <button type="button" onClick={()=>onNavigate('/staff/payments?'+new URLSearchParams({
                  collectionScope:'history',query:new URLSearchParams(window.location.search).get('orderPublicId')?.trim() || initialTableSessionId,
                }))}>核对原桌次订单</button>}</p>}

          <div className="staff-table-tools">
            <label><Search size={17} /><input value={tableQuery} onChange={(event) => setTableQuery(event.target.value)} placeholder="搜索桌号或区域" aria-label="搜索桌号或区域" /></label>
            <label className="staff-table-area-filter"><span>区域</span><select aria-label="按区域筛选桌台" value={tableAreaId} onChange={(event) => setTableAreaId(event.target.value)}>
              <option value="all">全部区域</option>
              {tableAreas.map(([areaId, areaName]) => <option key={areaId} value={areaId}>{areaName}</option>)}
            </select></label>
            <div role="group" aria-label="桌台显示范围">
              <button type="button" aria-pressed={tableScope === 'attention'} className={tableScope === 'attention' ? 'is-active' : ''} onClick={() => setTableScope('attention')}>营业中</button>
              <button type="button" aria-pressed={tableScope === 'unpaid'} className={`${tableScope === 'unpaid' ? 'is-active' : ''}${tablePaymentDueCount > 0 ? ' has-payment-due' : ''}`} onClick={() => setTableScope('unpaid')}>待支付{tablePaymentDueCount > 0 && <i aria-label={`${tablePaymentDueCount}桌待收或付款待核对`}>{tablePaymentDueCount}</i>}</button>
              <button type="button" aria-pressed={tableScope === 'mine'} className={tableScope === 'mine' ? 'is-active' : ''} onClick={() => setTableScope('mine')}>负责桌</button>
              <button type="button" aria-pressed={tableScope === 'all'} className={`${tableScope === 'all' ? 'is-active' : ''}${tableExceptionCount > 0 ? ' has-attention' : ''}`} onClick={() => setTableScope('all')}>全部{tableExceptionCount > 0 && <i aria-label={`${tableExceptionCount}桌有支付或退款异常`}>{tableExceptionCount}</i>}</button>
            </div>
          </div>
          {showFloorTools && <button type="button" className="staff-floor-jump" onClick={() => floorToolsRef.current?.focus()}>桌台管理 ↓</button>}
          {(paymentExceptionCount > 0 || tableRefundCount > 0) && <div className="staff-table-financial-alert" role="alert">
            <div><strong>{[
              paymentExceptionCount > 0 ? `${paymentExceptionCount} 张桌支付异常` : '',
              tableRefundActionCount > 0 ? `${tableRefundActionCount} 张桌退款待处理` : '',
              tableRefundProcessingCount > 0 ? `${tableRefundProcessingCount} 张桌退款由系统核对中` : '',
            ].filter(Boolean).join(' · ')}</strong><span>{tableRefundProcessingCount > 0
              ? '退款正在处理，到账后会更新结果。'
              : canOpenCashier ? '有待核对的款项，请进入收银查看详情。' : '请联系收银核对款项。'}</span></div>
            {paymentExceptionCount > 0 && canOpenCashier && onNavigate && <button type="button" onClick={() => onNavigate('/staff/payments')}>核对支付</button>}
            {tableRefundCount > 0 && canOpenCashier && onNavigate !== undefined && <button type="button" className={tableRefundActionCount > 0 ? 'is-danger' : ''} onClick={() => onNavigate('/staff/payments')}>{tableRefundActionCount > 0 ? '处理退款' : '查看退款进度'}</button>}
          </div>}
          {visibleTables.length === 0 && <div className="staff-table-empty">
            <strong>{tableScope === 'unpaid' ? '当前范围无待收或付款待核对的桌台' : hasMatchOutsideScope ? '当前筛选范围没有匹配的桌台' : '当前范围没有桌台'}</strong>
            <button type="button" onClick={() => {
              if (!hasMatchOutsideScope) setTableQuery('')
              setTableAreaId('all')
              setTableScope('all')
            }}>{hasMatchOutsideScope ? `在全部可见桌中查找 ${tableQuery.trim()}` : '查看全部桌台'}</button>
          </div>}
          {tableGroups(visibleTables).map((group) => (
            <section className="staff-table-area" key={group.area}>
              <h2>{group.area}</h2>
              <div className="staff-table-grid">
                {group.tables.map((table) => {
                  const mood = table.activeSession?.latestMood === null || table.activeSession === null
                    ? null
                    : tableMoodPresentation(table.activeSession.latestMood.code)
                  const canCollect = table.activeSession !== null
                    && hasTableCollectionPermission(permissions)
                    && (table.assignedToActor || permissions.includes('payment.collect.all_tables'))
                  const hasFinancialAttention = table.activeSession !== null
                    && (table.activeSession.refundAttentionCount > 0
                      || table.activeSession.financialState === 'payment_exception')
                  const session = table.activeSession
                  const reviewPayment = session !== null && hasTablePendingPayment(session)
                  const collectible = session !== null && hasTableOutstandingPayment(session)
                  const quickLabel = reviewPayment ? '查原付款' : collectible ? '收款' : '查看账单'
                  const needsPaymentAttention = reviewPayment || collectible
                  const netCollected = session?.netCollectedAmountMinor
                  const partiallyPaid = collectible && (netCollected ?? 0) > 0
                    && (session.financialState === 'unpaid' || session.financialState === 'payment_pending')
                  const notices = session ? [
                    collectible && session.unpaidOrderCount > 0 && `${session.unpaidOrderCount}笔未收`,
                    session.refundAttentionCount > 0 && `${session.refundAttentionCount}笔${(session.refundActionCount ?? session.refundAttentionCount) > 0 ? '退款待办' : '退款核对中'}`,
                  ].filter((notice): notice is string => typeof notice === 'string') : []
                  return (
                  <div className="staff-table-tile-shell" key={table.id}>
                    <button
                      type="button"
                      className={`staff-table-tile ${reviewPayment ? 'has-pending-payment' : ''} ${table.activeSession === null ? '' : `is-open is-financial-${table.activeSession.financialState}`} ${selectedTableId === table.id ? 'is-selected' : ''}`}
                      onClick={() => selectTable(table)}
                      disabled={pendingAction === `table:${table.id}`}
                    >
                      <span className="staff-table-name"><strong>{table.code}</strong>{session?.diningTicket && <small aria-label="持票桌">票</small>}</span>
                      <span>{table.activeSession ? <>
                        {table.activeSession.guestCount}人 · {table.activeSession.status === 'closing' && '结台中 · '}<span className="staff-table-state">{partiallyPaid ? '部分付款' : tableFinancialLabel(table.activeSession.financialState)}</span>
                      </> : `${table.capacity}人 · 空台`}</span>
                      {session?.outstandingAmountMinor !== undefined && session.outstandingAmountMinor > 0 && (
                        <em className="staff-table-spend staff-table-due">待收 ¥{(session.outstandingAmountMinor / 100).toFixed(2)}</em>
                      )}
                      {needsPaymentAttention && netCollected !== undefined && netCollected !== 0 && (
                        <span className="staff-table-payment-net">净收 ¥{(netCollected / 100).toFixed(2)}</span>
                      )}
                      {session && !needsPaymentAttention && !hasFinancialAttention && <em className="staff-table-spend">{tableDiningPaidLabel(session)}</em>}
                      {session && !needsPaymentAttention && (session.orderCount > 0 || !!session.prepaidReceivedMinor) && <SessionMoneySummary money={session}/>}
                      {(reviewPayment || notices.length > 0) && <em className="staff-table-financial-detail staff-table-notices">
                        {reviewPayment && <span className="staff-table-payment-review">
                          {session.pendingPaymentCount > 0 ? `${session.pendingPaymentCount}笔` : ''}付款待核对
                        </span>}
                        {notices.map(notice => <span key={notice}>{notice}</span>)}
                      </em>}
                      {hasFinancialAttention && <b className="staff-table-attention-badge" aria-label="支付或退款待办">!</b>}
                      {table.assignedToActor && <small>负责桌</small>}
                      {mood !== null && (
                        <span className={`staff-table-mood ${hasFinancialAttention ? 'has-attention' : ''}`} title={`客人状态：${mood.label}`} aria-label={`客人状态：${mood.label}`}>
                          {mood.symbol}
                        </span>
                      )}
                    </button>
                    {canCollect && session && (reviewPayment || collectible || session.orderCount > 0 || !!session.prepaidReceivedMinor || session.financialState !== 'no_order') && <button type="button" className="staff-table-quick-payment"
                      aria-label={table.code + (quickLabel === '收款' ? '直接收款' : quickLabel)}
                      disabled={pendingAction === `table:${table.id}` || table.activeSession?.id.startsWith('optimistic-')}
                      onClick={() => {
                        if (!table.activeSession || table.activeSession.id.startsWith('optimistic-')) return
                        selectTable(table, false)
                        secondaryTableSessionIdRef.current = session.id
                        if (reviewPayment || !collectible) {
                          setCardRead({sessionId: session.id, mode: reviewPayment ? 'review' : 'bill'})
                        } else {
                          setCardCollection({sessionId: session.id})
                          setTablePaymentOpen(true)
                        }
                      }}>
                      {reviewPayment ? <Search size={15}/> : collectible ? <QrCode size={15}/> : null}{quickLabel}
                    </button>}
                  </div>
                  )
                })}
              </div>
            </section>
          ))}
          {showFloorTools && <section className="staff-floor-tools" ref={floorToolsRef} tabIndex={-1} aria-label="桌台管理">
          {permissions.some(p=>['table.open','table.manage','table.view_all'].includes(p)) && <DiningDayRules key={operations.actor.id} staffSessionId={staffSessionId} canEdit={permissions.includes('table.manage')} onMinimum={setDailyMinimum}/>}
          {permissions.includes('table.participation.manage')&&<ParticipantMovementHistoryPanel api={api} ownerKey={operations.actor.id}/>}
          {permissions.includes('table.assignment.manage') && (
            <ResponsibilityAssignmentPanel api={api} tables={operations.tables} />
          )}
          </section>}

          {selectedTable !== null && tableActionDialogOpen && (
            <TableActionSheet
              key={selectedTable.id}
              openError={notice?.kind === 'error' ? notice.message : null}
              table={selectedTable}
              staffSessionId={staffSessionId}
              primaryServiceEmployeeId={primaryServiceEmployeeId}
              onPrimaryServiceEmployeeId={setPrimaryServiceEmployeeId}
              allTables={operations.tables}
              permissions={permissions}
              guestCount={guestCount}
              dailyMinimum={dailyMinimum}
              minimumSpendMode={minimumSpendMode}
              onMinimumSpendMode={setMinimumSpendMode}
              minimumSpendYuan={minimumSpendYuan}
              onMinimumSpendYuan={setMinimumSpendYuan}
              openTableRecommendationScene={openTableRecommendationScene}
              capacityReason={capacityReason}
              transferTargetId={transferTargetId}
              transferReason={transferReason}
              closeConfirm={closeConfirm}
              customerLeftConfirm={customerLeftConfirm}
              closeIssue={closeIssue}
              pending={pendingAction === `table:${selectedTable.id}`}
              onGuestCount={setGuestCount}
              onOpenTableRecommendationScene={setOpenTableRecommendationScene}
              onCapacityReason={setCapacityReason}
              onTransferTarget={setTransferTargetId}
              onTransferReason={setTransferReason}
              onRefreshSession={() => void load(true)}
              refreshFailed={phase === 'error'}
              onUpdateGuestCount={updateGuestCount}
              onOpen={forTicketHolder => void openTable(forTicketHolder)}
              onClose={() => void closeTable()}
              onCloseAfterCustomerLeft={() => void closeAfterCustomerLeft()}
              onTransfer={() => void transferTable()}
              onPermissionGuidance={revealPermissionGuidance}
              onCancelClose={() => { setCloseConfirm(false); setCustomerLeftConfirm(false) }}
              onDismiss={dismissTableActionDialog}
              onOrder={() => {
                if (selectedTable.activeSession !== null) openTableSecondary(selectedTable.activeSession.id, () => setOrderSheetMode('paid'))
              }}
              onPayment={() => {
                if (selectedTable.activeSession !== null) {
                  setCardCollection(null)
                  openTableSecondary(selectedTable.activeSession.id, () => setTablePaymentOpen(true))
                }
              }}
              onGift={() => {
                if (selectedTable.activeSession !== null) openTableSecondary(selectedTable.activeSession.id, () => setOrderSheetMode('gift'))
              }}
              onObservation={() => {
                if (selectedTable.activeSession !== null) openTableSecondary(selectedTable.activeSession.id, () => setObservationOpen(true))
              }}
              onRecommendation={() => {
                if (selectedTable.activeSession !== null) openTableSecondary(selectedTable.activeSession.id, () => setRecommendationOpen(true))
              }}
              onParticipantMovement={() => {
                if (selectedTable.activeSession !== null) openTableSecondary(selectedTable.activeSession.id, () => setParticipantMovementOpen(true))
              }}
              onGuestCartFreeze={() => void setGuestCartFreeze()}
              orderStatusPanel={selectedTable.activeSession !== null
                && !selectedTable.activeSession.id.startsWith('optimistic-')
                && (hasPermission(permissions, 'service.execute') || hasPermission(permissions, 'order.view'))
                ? <TableOrderStatusPanel api={api} table={{ code: selectedTable.code, activeSession: selectedTable.activeSession }} onOpenAfterSales={setRedeliveryItemId} />
                : null}
              memberBenefitsPanel={selectedTable.activeSession !== null && memberBenefits !== null
                ? <MemberBenefitTaskCards
                    title={`${selectedTable.code}会员权益`}
                    tasks={filterMemberBenefitTasks(memberBenefits, '', selectedTable.activeSession.id)}
                    giftSelections={giftSelections}
                    pendingAction={pendingAction}
                    onSelection={(reservationId, selection) => setGiftSelections((current) => ({ ...current, [reservationId]: selection }))}
                    onRedeemGift={(item) => void redeemAnnualGift(item)}
                    onCancelGift={(item) => void cancelAnnualGift(item)}
                    onRedeemSnack={(item) => void redeemDailySnack(item)}
                    onCancelSnack={(item) => void cancelDailySnack(item)}
                  />
                : null}
            />
          )}
        </div>
      )}

      {tab === 'tasks' && operations !== null && (
        <>
        {initialFactId&&!serviceActions.some(task=>task.id===initialFactId)&&<OriginalServiceTaskReceipt id={initialFactId} api={api} onReload={()=>load(true)} />}
        <ActionList empty="当前没有需要处理的服务任务">
          {visibleServiceActions.map((task) => (
            <article
              className={`staff-action-card priority-${task.priority}${focusedActionId===task.id?' is-focused':''}`}
              key={task.id}
              data-action-fact-id={task.id}
              data-staff-todo-id={`service:${task.id}`}
              tabIndex={0}
              aria-label={`查看${task.tableCode}${task.title}详情`}
              onClick={(event)=>{
                if((event.target as HTMLElement).closest('button,input,select,textarea,a')) return
                focusActionCard(task.id)
              }}
              onKeyDown={(event)=>{
                if(event.currentTarget!==event.target||!['Enter',' '].includes(event.key)) return
                event.preventDefault();focusActionCard(task.id)
              }}
            >
              <div className="staff-action-card-main">
                <strong>{task.tableCode} · {task.title}</strong>
                {task.detail !== null && <p>{task.detail}</p>}
                {task.collectionOrder && canOpenCashier && onNavigate && <button type="button" onClick={() =>
                  onNavigate('/staff/payments?' + new URLSearchParams({query:task.collectionOrder!.publicId,orderId:task.collectionOrder!.id}))}>查看原单收款</button>}
                <small>{task.interactionMode === 'manager_resolution'
                  ? [task.sessionClosed ? `原桌次已结台 · ${beijingDisplayTime(task.createdAt)} 的客诉` : '值班经理处理', task.assignedEmployeeId === operations?.actor.id ? '我已接手' : task.assignedEmployeeId ? `跟进人：${task.assignedEmployeeName || '已指派'}` : '待接手', '需留结果'].join(' · ')
                  : task.assignedToActor
                    ? '我负责的桌台 · 一键完成'
                    : task.priority === 'urgent' ? '紧急' : task.priority === 'high' ? '优先处理' : '待处理'}</small>
                {task.interactionMode === 'manager_resolution' && task.status === 'pending' && !task.assignedEmployeeId
                  && permissions.includes('service.manage') && permissions.includes('service.execute') && (
                  <button type="button" onClick={() => void acknowledgeComplaint(task)} disabled={pendingAction === `service:${task.id}`}>我来跟进</button>
                )}
                {task.interactionMode === 'manager_resolution' && (
                  <input
                    className="staff-resolution-note"
                    value={resolutionNotes[task.id] ?? ''}
                    maxLength={500}
                    placeholder="简要记录客人诉求和处理结果"
                    aria-label={`${task.tableCode}投诉处理结果`}
                    onChange={(event) => setResolutionNotes((current) => ({ ...current, [task.id]: event.target.value }))}
                  />
                )}
              </div>
              {task.taskType==='goods.redelivery'&&task.originalOrderItemId&&permissions.includes('refund.request')?<button type="button" onClick={()=>setRedeliveryItemId(task.originalOrderItemId!)}>核对补送份数</button>:hasPermission(permissions, 'service.execute') ? (
                <button type="button" onClick={() => void completeServiceTask(task)} disabled={pendingAction === `service:${task.id}`}>
                  <Check size={18} /> {task.interactionMode === 'manager_resolution' ? '记录并完成' : '完成'}
                </button>
              ) : (
                <button type="button" className="is-readonly" onClick={() => revealPermissionGuidance('service.execute')}>查看说明</button>
              )}
            </article>
          ))}
          {serviceActions.length > visibleServiceActions.length && (
            <button type="button" className="staff-actions-more" onClick={() => setServiceLimit((limit) => limit + 24)}>显示更多服务事项（还有 {serviceActions.length - visibleServiceActions.length} 项）</button>
          )}
        </ActionList>
        {(quantityBatchEnabled || quantityRecoveryAvailable) && <ItemAfterSalesPendingPanel employeeId={operations.actor.id}/>}
        <details className="staff-control-notes" open={memberLookupOpen} onToggle={event => setMemberLookupOpen(event.currentTarget.open)}>
        <summary>查询会员活动与权益</summary>
        <form className="staff-member-benefit-tools" aria-label="会员活动与权益查询" onSubmit={event=>{event.preventDefault();if(memberBenefitQuery.trim())acceptMemberCode(memberBenefitQuery)}}>
          <label><Search size={17}/><input value={memberBenefitQuery} onChange={(event)=>{setMemberBenefitQuery(event.target.value);setMemberLookup(null)}} placeholder="输入会员号或核销码" aria-label="输入会员号或核销码"/></label>
          <button type="submit" disabled={!memberBenefitQuery.trim()}>查询活动与权益</button>
          <button type="button" onClick={()=>setMemberScannerOpen(true)}><ScanLine size={17}/>扫描会员码</button>
        </form>
        {memberLookup && <MemberParticipationCard key={memberLookup.revision} code={memberLookup.code} api={api} onClose={()=>setMemberLookup(null)}/>}
        </details>
        {memberBenefits!==null&&(filteredMemberBenefits.annualGifts.length>0||filteredMemberBenefits.dailySnacks.length>0)&&<MemberBenefitTaskCards title="会员权益待办" tasks={filteredMemberBenefits}
          giftSelections={giftSelections} pendingAction={pendingAction}
          onSelection={(reservationId,selection)=>setGiftSelections((current)=>({...current,[reservationId]:selection}))}
          onRedeemGift={(item)=>void redeemAnnualGift(item)}
          onCancelGift={(item)=>void cancelAnnualGift(item)}
          onRedeemSnack={(item)=>void redeemDailySnack(item)}
          onCancelSnack={(item)=>void cancelDailySnack(item)}/>}
        </>
      )}

      {tab === 'fulfillment' && operations !== null && (
        <>{(threeScreenEnabled||fulfillment?.actor.threeScreenRecoveryAvailable)&&<nav className="staff-history-tabs" aria-label="吧台与后厨屏幕">
          {permissions.includes('kds.prepare')&&fulfillment?.actor.allowedStations.includes('bar')&&<button type="button" onClick={()=>onNavigate?.('/staff/fulfillment?screen=bar')}>酒水制作屏</button>}
          {permissions.includes('kds.prepare')&&fulfillment?.actor.allowedStations.includes('kitchen')&&<button type="button" onClick={()=>onNavigate?.('/staff/fulfillment?screen=kitchen')}>后厨制作屏</button>}
          {(permissions.includes('kds.deliver')||permissions.includes('staff.access.configure'))&&<button type="button" onClick={()=>onNavigate?.('/staff/fulfillment?screen=pickup')}>吧台取餐屏</button>}
        </nav>}
        {threeScreenEnabled&&fulfillment?.actor.pickupDeviceConfigured===false&&<details className="staff-pickup-device-note">
          <summary>取餐设备未启用，取走记录未联动</summary>
          <p>请管理员在实际取餐平板打开「吧台取餐屏」完成本机设置，再由取餐账号确认实物取走。</p>
        </details>}
        {threeScreenEnabled&&fulfillment?.actor.pickupDeviceConfigured!==false&&fulfillmentHistory==='delivery'&&<p role="status">在吧台取餐屏确认取走后，这里自动更新，无需手机再次确认。</p>}
        {!threeScreenEnabled&&kitchenEnabled&&fulfillmentHistory==='active'&&<KitchenProductionBoard key={operations.actor.id} api={api} employeeId={operations.actor.id}
          blocked={fulfillmentStale||pendingFulfillment.size>0||pendingKds.length>0||legacyKdsTaskIds.length>0}
          onChanged={()=>load(true)} onLegacy={setKitchenLegacyIds} onLoginRequired={onLoginRequired}/>}
        {(api.pendingKdsActions?.().length??0)>0&&<p role="status" data-action-reveal="off">有制作/送达操作结果待确认。<button type="button" disabled={pendingAction==='kds:recover'} onClick={()=>void recoverKdsResults()}>{pendingAction==='kds:recover'?'正在恢复…':'恢复上次结果'}</button></p>}{fulfillment?.actor.actionSessionValid===false&&<p role="alert">当前设备会话已失效，恢复登录后可继续原任务。{onLoginRequired&&<button type="button" onClick={onLoginRequired}>恢复登录</button>}</p>}<nav aria-label="出品队列" className="staff-history-tabs"><button type="button" aria-pressed={fulfillmentHistory==='active'} onClick={()=>setFulfillmentHistory('active')}>待制作（{fulfillmentVisibleItems.filter(item => item.quantities?item.quantities.unmade+item.quantities.started+item.quantities.held>0:!item.readyForDelivery).length}）</button><button type="button" aria-pressed={fulfillmentHistory==='delivery'} onClick={()=>setFulfillmentHistory('delivery')}>待取（{fulfillmentVisibleItems.filter(item => item.readyForDelivery).length}）</button>{permissions.some(permission=>['order.history.view','order.history.all'].includes(permission))&&<>{permissions.includes('kds.prepare')&&<button type="button" aria-pressed={fulfillmentHistory==='prepared'} onClick={()=>setFulfillmentHistory('prepared')}>我的已制作</button>}{permissions.includes('kds.deliver')&&<button type="button" aria-pressed={fulfillmentHistory==='delivered'} onClick={()=>setFulfillmentHistory('delivered')}>已送达</button>}</>}</nav>
        {(fulfillmentHistory==='prepared'||fulfillmentHistory==='delivered')&&<FulfillmentHistoryPanel api={api} kind={fulfillmentHistory} refreshRevision={historyRefreshRevision} onOpenItem={(quantityBatchEnabled||quantityRecoveryAvailable)&&permissions.includes('refund.request')?setRedeliveryItemId:undefined}/>}
        <div hidden={fulfillmentHistory==='prepared'||fulfillmentHistory==='delivered'}>
        {legacyKdsTaskIds.length > 0 && <p role="alert">此设备有旧版待确认操作，但未记录操作员工。相关任务已暂停确认，请由值班经理核对原订单；原记录已保留。</p>}
        {fulfillmentStale && <p role="status" data-action-reveal="off" className="staff-actions-stale">出品更新失败，保留上次列表；恢复后才能继续确认。<button type="button" onClick={() => void load(true)}>重新读取出品</button></p>}
        <label className="staff-fulfillment-field"><span className="staff-phone-label">查找待办</span><input aria-label="按桌号或品名查找出品" value={fulfillmentSearch} placeholder="桌号、原票号或品名" onChange={event=>{setFulfillmentSearch(event.target.value);setFulfillmentLimit(24)}} /></label>
        {!threeScreenEnabled&&!fulfillmentStale&&pendingFulfillment.size===0&&pendingKds.length===0&&legacyKdsTaskIds.length===0&&fulfillment?.actor.actionSessionValid!==false&&permissions.includes('kds.deliver')&&api.createDeliveryBatch&&<DeliveryBatchComposer items={fulfillmentVisibleItems} onSubmit={items=>api.createDeliveryBatch!(items)} onChanged={()=>load(true)}/>}
        {fulfillmentVisibleItems.some((item)=>item.carryover)
          && permissions.includes('kds.exception.manage')
          && <div className="staff-carryover-bulk-panel">
            <div><strong>历史遗留 {fulfillmentVisibleItems.filter((item)=>item.carryover).length} 项</strong><small>确认现场不再出品后，可一次说明、逐项留痕结案。</small></div>
            <input value={carryoverBulkReason} maxLength={500} placeholder="填写共同的现场核对原因（至少4字）" aria-label="历史遗留批量结案原因" onChange={(event)=>setCarryoverBulkReason(event.target.value)}/>
            <button type="button" disabled={pendingAction!==null || fulfillmentStale || pendingFulfillment.size>0 || pendingKds.length>0 || legacyKdsTaskIds.length>0} onClick={()=>void cancelAllCarryoverFulfillment()}>{pendingAction==='kds-cancel:all-carryover'?'正在逐项结案':'批量标记不再出品'}</button>
          </div>}
        <ActionList empty={fulfillment === null ? '出品队列暂时无法读取，请刷新后重试' : (fulfillmentSearch ? '没有匹配的待办' : fulfillmentHistory === 'delivery' ? '当前没有待取的出品' : '当前没有待制作的出品')}>
          {visibleFulfillmentCards.map((item) => {
            const fulfillmentCommand = fulfillmentAction(item,fulfillmentHistory==='delivery'?'delivery':'production')
            const productionScreen=fulfillmentCommand==='complete'?item.productionScreen:undefined
            const waitingMinutes = Math.max(0, Math.floor((Date.now() - Date.parse(item.createdAt)) / 60_000))
            const queueQuantity = item.quantities ? fulfillmentHistory === 'delivery'
              ? item.quantities.ready : item.quantities.unmade + item.quantities.started : item.item.quantity
            const taskState = item.kdsStatus === 'failed' ? '制作失败' : item.readyForDelivery && fulfillmentHistory === 'delivery'
              ? '待取' : item.kdsStatus === 'preparing' ? '制作中' : queueQuantity === 0 && item.quantities?.held ? '已暂停' : '待制作'
            return (
              <article
                className={`staff-action-card staff-fulfillment-card ${item.overdue?'is-overdue':''}${focusedActionId===item.taskId?' is-focused':''}`}
                key={item.taskId}
                data-action-fact-id={item.taskId}
                tabIndex={0}
                aria-label={`查看${item.table.code}${item.item.productName}出品详情`}
                onClick={(event)=>{
                  if((event.target as HTMLElement).closest('button,input,select,textarea,a,details,summary')) return
                  focusActionCard(item.taskId)
                }}
                onKeyDown={(event)=>{
                  if(event.currentTarget!==event.target||!['Enter',' '].includes(event.key)) return
                  event.preventDefault();focusActionCard(item.taskId)
                }}
              >
                <div className="staff-action-card-main">
                  <strong className="staff-fulfillment-card-title"><span>{item.table.code}</span>{item.item.productName}<b>{queueQuantity || item.quantities?.held || item.item.quantity} 份</b></strong>
                  <p className="staff-fulfillment-card-state"><b>{taskState}</b> · {item.stationCode === 'bar' ? '吧台' : item.stationCode === 'kitchen' ? '后厨' : '收银'}{Number.isFinite(waitingMinutes) && ` · 已排队 ${waitingMinutes} 分钟`}</p>
                  {item.stationCode==='bar'&&item.order.publicId&&<small>原票号 {item.order.publicId}</small>}
                  {item.kdsStatus === 'failed' && <small className="staff-action-overdue">{item.failureReason||'请向当班制作人员核对失败原因'}</small>}
                  {pendingFulfillment.get(item.taskId) === 'syncing' && <small role="status">操作已确认，正在同步最新数量，请勿重复制作或送达。</small>}
                  {item.carryover && <small className="staff-action-carryover">前营业日遗留 · 原营业日 {item.businessDate}，处理结果仍归原订单</small>}
                  {item.attentionMessages.map((message) => <p className="staff-action-note" key={message}>备注：{message}</p>)}
                  {item.overdue && <small className="staff-action-overdue">已超时，优先处理</small>}
                  {(item.quantities || item.item.unitPriceMinor !== undefined && item.item.totalAmountMinor !== undefined) && <details className="staff-fulfillment-card-details"><summary>商品与份数明细</summary>
                    {item.item.unitPriceMinor !== undefined && item.item.totalAmountMinor !== undefined && <small>{item.item.includedInBundle ? '套餐内菜品，不另计价' : `单价 ¥${(item.item.unitPriceMinor / 100).toFixed(2)} · 优惠后小计 ¥${(item.item.totalAmountMinor / 100).toFixed(2)}`}</small>}
                    {item.quantities && <small>待制作 {item.quantities.unmade+item.quantities.started} · 已备齐 {item.quantities.ready} · 暂停 {item.quantities.held} · 已停止 {item.quantities.stopped} · 已送达 {item.quantities.delivered}</small>}
                  </details>}
                  {item.carryover && permissions.includes('kds.exception.manage') && (
                    <input
                      className="staff-resolution-note"
                      value={carryoverCancelNotes[item.taskId] ?? ''}
                      maxLength={500}
                      placeholder="若不再出品，记录取消原因和现场核对结果"
                      aria-label={`${item.item.productName}历史出品取消说明`}
                      onChange={(event) => {
                        setCarryoverCancelConfirmTaskId(null)
                        setCarryoverCancelNotes((current) => ({ ...current, [item.taskId]: event.target.value }))
                      }}
                    />
                  )}
                </div>
                <div className="staff-action-card-actions">
                  {!productionScreen&&!(threeScreenEnabled&&fulfillmentCommand==='deliver')&&(quantityBatchEnabled||item.quantities)&&fulfillmentCommand!==null&&fulfillmentCommand!=='remake'&&item.item.quantity>1&&<label className="staff-fulfillment-field">本次份数<input type="number" min="1" max={item.quantities?(fulfillmentCommand==='deliver'?item.quantities.ready:item.quantities.unmade+item.quantities.started):item.item.quantity}
                    aria-label={`${item.table.code}${item.item.productName}本次${fulfillmentCommand==='deliver'?'送达':'完成'}份数`}
                    value={quantitySelections[`${item.taskId}:${fulfillmentCommand}`]??(item.quantities?(fulfillmentCommand==='deliver'?item.quantities.ready:item.quantities.unmade+item.quantities.started):item.item.quantity)}
                    disabled={fulfillmentBlocked(item.taskId)} onChange={event=>setQuantitySelections(current=>({...current,[`${item.taskId}:${fulfillmentCommand}`]:event.target.value}))}/></label>}
                  {productionScreen&&<button type="button" disabled={fulfillmentBlocked(item.taskId)||!onNavigate} onClick={()=>onNavigate?.(`/staff/fulfillment?screen=${productionScreen}`)}>到{productionScreen==='bar'?'酒水':'后厨'}制作屏完成</button>}
                  {fulfillmentCommand !== null && !productionScreen && !(threeScreenEnabled&&fulfillmentCommand==='deliver') && (
                    <button type="button" onClick={() => void runFulfillmentAction(item)} disabled={fulfillmentBlocked(item.taskId)} aria-busy={pendingFulfillment.has(item.taskId)}>
                      {fulfillmentCommand === 'deliver' ? <Send size={18} /> : <ChefHat size={18} />}
                      {pendingFulfillment.get(item.taskId) === 'syncing' ? '已确认，等待同步' : pendingFulfillment.get(item.taskId) === 'submitting' ? '正在确认…' : pendingKds.some(pending => pending.taskId === item.taskId) ? '结果待确认' : fulfillmentCommand === 'deliver' ? ((item.quantities||quantitySelections[`${item.taskId}:${fulfillmentCommand}`]!==undefined)?'本次已送达':'全部已送达') : fulfillmentCommand === 'remake' ? '重新制作' : item.stationCode==='bar' ? '确认酒水已备好' : '制作完成'}
                    </button>
                  )}
                  {threeScreenEnabled&&fulfillmentCommand==='deliver'&&<span>吧台待取 · 取走后自动同步</span>}
                  {fulfillmentCommand === null && (
                    <span className="is-readonly">只读</span>
                  )}
                  {(quantityBatchEnabled||quantityRecoveryAvailable)&&permissions.includes('refund.request')&&item.item.id&&<button className="is-readonly" type="button" disabled={fulfillmentBlocked(item.taskId)} onClick={()=>setRedeliveryItemId(item.item.id!)}>商品处理</button>}
                  {item.carryover && permissions.includes('kds.exception.manage') && (
                    <button
                      type="button"
                      className="is-readonly"
                      onClick={() => void cancelCarryoverFulfillment(item)}
                      disabled={fulfillmentBlocked(item.taskId) || pendingAction === `kds-cancel:${item.taskId}`}
                    >
                      {carryoverCancelConfirmTaskId === item.taskId ? '确认取消遗留' : '不再出品'}
                    </button>
                  )}
                </div>
              </article>
            )
          })}
          {filteredFulfillmentItems.length > visibleFulfillmentCards.length && (
            <button type="button" className="staff-actions-more" onClick={() => setFulfillmentLimit(value => value + 24)}>
              再显示24项（还有{filteredFulfillmentItems.length - visibleFulfillmentCards.length}项）
            </button>
          )}
        </ActionList>
        {visibleFulfillmentCards.some(item => !fulfillmentAction(item, fulfillmentHistory === 'delivery' ? 'delivery' : 'production')) && <details className="staff-control-notes">
          <summary>出品操作权限</summary>
          <p>标有「只读」的任务可查看原单。制作、送达与异常处理由对应岗位确认。</p>
        </details>}
        </div></>
      )}

      {tab === 'reservations' && (
        <>
        {!reservationInbox && api.reservationReception&&operations?.actor.id&&permissions.includes('reservation.manage')&&<ReservationReceptionPanel key={operations.actor.id} api={api.reservationReception} employeeId={operations.actor.id} permissions={permissions} selected={receptionSelected} onClose={()=>setReceptionSelected(null)} onOpenTables={()=>setTab('tables')} onChanged={async result=>{
          if(result.operation==='create'&&(reservationRange!=='current'||reservationSearch!=='')){
            setReservations(null)
            setReservationMessage(null)
            setReservationPage(0)
            setHasMoreReservations(false)
            setReservationRange('current')
            setReservationSearch('')
            return
          }
          await loadReservations()
        }}/>}
        <ReservationList
          reservations={reservations}
          contactApi={api} canViewContact={permissions.includes('reservation.contact.view')} canOverrideCancel={permissions.includes('reservation.cancel.override')}
          message={reservationMessage}
          pendingAction={pendingAction}
          canManage={permissions.includes('reservation.manage')}
          range={reservationRange}
          inbox={reservationInbox}
          onExitInbox={() => {
            setSavedSearch('')
            setReservationRange(reservationRange)
            onNavigate?.(`/staff/reservations?range=${reservationRange}`)
          }}
          appliedSearch={reservationSearch}
          historyFrom={reservationHistoryFrom}
          historyTo={reservationHistoryTo}
          onRangeChange={range => {
            if (reservationInbox) {
              if (range !== reservationRange) onNavigate?.(`/staff/reservations?range=${range}&status=pending`)
              return
            }
            if (range !== reservationRange) { setReservations(null); setReservationMessage(null); setReservationPage(0); setHasMoreReservations(false); setReservationRange(range) } }}
          onHistoryFromChange={setReservationHistoryFrom}
          onHistoryToChange={setReservationHistoryTo}
          onSearch={search=>{
            const sameDates=reservationRange!=='history'||(appliedReservationDates.from===reservationHistoryFrom&&appliedReservationDates.to===reservationHistoryTo)
            if(sameDates&&search===reservationSearch&&reservationPage===0){void loadReservations();return}
            setReservationPage(0)
            setReservationSearch(search)
            if(reservationRange==='history'&&!sameDates)setAppliedReservationDates({from:reservationHistoryFrom,to:reservationHistoryTo})
          }}
          windowSettings={!reservationInbox && api.reservationReception&&operations?.actor.id&&permissions.includes('reservation.config.manage')
            ? <ReservationWindowSettings key={operations.actor.id} api={api.reservationReception}/> : undefined}
          onReception={api.reservationReception && permissions.includes('reservation.manage') ? setReceptionSelected : undefined}
          onAction={(reservation, action) => void actOnReservation(reservation, action)}
          onCancelled={() => void loadReservations()}
        />
        {(reservationInbox || reservationRange === 'history') && (reservationPage > 0 || hasMoreReservations) && <nav className="history-result-pages" aria-label={reservationInbox ? "待确认预约分页" : "历史预约分页"}>
          <button type="button" disabled={reservations === null || reservationPage === 0} onClick={() => { setReservations(null); setReservationPage(page => page - 1) }}>上一页</button>
          <span>第 {reservationPage + 1} 页</span>
          <button type="button" disabled={reservations === null || !hasMoreReservations} onClick={() => { setReservations(null); setReservationPage(page => page + 1) }}>下一页</button>
        </nav>}
        {!reservationInbox && reservationRange === 'current' && (priorityError
          ? <p className="staff-reservation-message" role="status">优先安排队列暂未读取。 <button type="button" onClick={() => void loadReservations()}>重读安排队列</button></p>
          : <PriorityQueue entries={priorityQueue} canManage={permissions.includes('reservation.manage')}
            pendingAction={pendingAction} onOverride={(entry, mode) => void overridePriority(entry, mode)} />)}
        {!reservationInbox && (permissions.includes('community.activity.verify') || permissions.includes('community.activity.manage')) && <ReservationTicketInbox api={api}/>}
        </>
      )}

      {((tab === 'reservations' && !reservationInbox) || tab === 'fulfillment') && ((permissions.includes('reconciliation.view')||((permissions.includes('refund.request')||permissions.includes('table.minimum_spend.adjust'))&&permissions.includes('table.view_all')))&&<TablePrepaymentDirectory staffSessionId={staffSessionId} permissions={permissions}/>)}

      <span className="staff-actions-announcer" aria-live="polite" data-action-reveal="off">
        {pendingAction === null ? '' : '操作正在后台确认'}
      </span>

      {orderSheetMode !== null && selectedTable?.activeSession !== null && selectedTable !== null && (
        <AssistedOrderSheet
          api={api}
          mode={orderSheetMode}
          staffSessionId={staffSessionId}
          permissions={permissions}
          table={{ code: selectedTable.code, activeSession: selectedTable.activeSession }}
          onClose={() => returnToTableActionDialog(() => setOrderSheetMode(null))}
          onSubmitted={reportTablePayment}
        />
      )}
      {cardRead && selectedTable?.activeSession?.id === cardRead.sessionId && <TableCardReadSheet
        key={cardRead.sessionId} api={api} table={{code: selectedTable.code, activeSession: selectedTable.activeSession}}
        mode={cardRead.mode} canViewOrders={permissions.includes('order.view') || permissions.includes('service.execute')}
        onClose={() => setCardRead(null)} onCollect={orderId => {
          setCardCollection({sessionId: cardRead.sessionId, orderId})
          setCardRead(null)
          setTablePaymentOpen(true)
        }}/>}
      {tablePaymentOpen && operations !== null && selectedTable?.activeSession && (!cardCollection || cardCollection.sessionId === selectedTable.activeSession.id) && (
        <TablePaymentSheet key={selectedTable.activeSession.id} api={api} cardCollection={cardCollection}
          onViewBill={permissions.includes('order.view')||permissions.includes('service.execute') ? () => {
            setTablePaymentOpen(false)
            setCardRead({sessionId:selectedTable.activeSession!.id,mode:'bill'})
          } : undefined}
          onReview={() => {
            setTablePaymentOpen(false)
            setCardRead({sessionId: selectedTable.activeSession!.id, mode: 'review'})
          }} employeeId={operations.actor.id} table={{ code: selectedTable.code, activeSession: selectedTable.activeSession }}
          onClose={() => returnToTableActionDialog(() => setTablePaymentOpen(false))} onUpdated={reportTablePayment} />
      )}
      {observationOpen && selectedTable?.activeSession !== null && selectedTable !== null && (
        <TableObservationSheet
          api={api}
          tableCode={selectedTable.code}
          tableSessionId={selectedTable.activeSession.id}
          onClose={() => returnToTableActionDialog(() => setObservationOpen(false))}
          onSaved={(message) => {
            showNotice({ kind: 'success', message })
            void load(true)
          }}
        />
      )}
      {recommendationOpen && selectedTable?.activeSession !== null && selectedTable !== null && (
        <TableRecommendationSheet api={api} tableCode={selectedTable.code}
          tableSessionId={selectedTable.activeSession.id} onClose={() => returnToTableActionDialog(() => setRecommendationOpen(false))}
          onSaved={(message) => { showNotice({ kind: 'success',message });void load(true) }} />
      )}
      {participantMovementOpen && selectedTable?.activeSession !== null && selectedTable !== null && (
        <ParticipantMovementSheet api={api} table={selectedTable} allTables={operations?.tables ?? []}
          onClose={() => returnToTableActionDialog(() => setParticipantMovementOpen(false))} onDone={(message) => {
            returnToTableActionDialog(() => setParticipantMovementOpen(false));showNotice({ kind:'success',message });void load(true)
          }}/>
      )}
      {memberScannerOpen&&<InventoryBarcodeScanner title="扫描会员码或点心核销码" cameraLabel="会员码扫码摄像头画面"
        onClose={()=>setMemberScannerOpen(false)} onDetected={acceptMemberCode}/>}
    </section>
  )
}

function MemberBenefitTaskCards({
  title,tasks,giftSelections,pendingAction,onSelection,onRedeemGift,onCancelGift,onRedeemSnack,onCancelSnack,
}: {
  title:string
  tasks:StaffMemberBenefitTasks
  giftSelections:Record<string,{productId:string;reason:string}>
  pendingAction:string|null
  onSelection(reservationId:string,selection:{productId:string;reason:string}):void
  onRedeemGift(item:StaffAnnualGiftReservation):void
  onCancelGift(item:StaffAnnualGiftReservation):void
  onRedeemSnack(item:StaffDailySnackClaim):void
  onCancelSnack(item:StaffDailySnackClaim):void
}) {
  const count=memberBenefitTaskCount(tasks)
  return <section className="staff-member-benefit-tasks" aria-label={title}>
    <header><div><Gift size={18}/><strong>{title}</strong></div><span>{count ? `${count} 项` : '当前范围暂无待办'}</span></header>
    {tasks.annualGifts.map((item)=>{
      const selection=giftSelections[item.reservationId]??{productId:item.originalProductId,reason:''}
      const selected=item.allowedProducts.find((product)=>product.productId===selection.productId)
      return <article className="staff-action-card" key={`gift:${item.reservationId}`}>
        <div className="staff-action-card-main"><strong>{item.tableCode} · {item.title} · {item.quantity}份</strong>
          <small>{item.memberNo||'会员号待确认'} · {item.customerName||'顾客姓名未设置'} · 暂留至 {formatMemberBenefitTime(item.expiresAt)}</small>
          <label>本次出品<select value={selection.productId} onChange={(event)=>onSelection(item.reservationId,{productId:event.target.value,reason:selection.reason})}>
            {item.allowedProducts.map((product)=><option key={product.productId} value={product.productId}>{product.name}{product.isOriginal?'（原礼遇）':'（合规替代）'}</option>)}
          </select></label>
          {selected&&!selected.isOriginal&&<label>替换原因<input minLength={2} maxLength={240} value={selection.reason}
            onChange={(event)=>onSelection(item.reservationId,{...selection,reason:event.target.value})}
            placeholder={selected.configuredReason||'请说明顾客选择或合规原因'}/></label>}
        </div>
        <div className="staff-action-card-actions"><button type="button" disabled={pendingAction!==null} onClick={()=>onRedeemGift(item)}>
          <Gift size={18}/>{pendingAction===`member-gift:${item.reservationId}`?'正在核销':'二次确认并出品'}
        </button><button type="button" className="is-readonly" disabled={pendingAction!==null} onClick={()=>onCancelGift(item)}>
          {pendingAction===`member-gift-cancel:${item.reservationId}`?'正在取消':'取消暂留'}
        </button></div>
      </article>
    })}
    {tasks.dailySnacks.map((item)=><article className="staff-action-card" key={`snack:${item.id}`}>
      <div className="staff-action-card-main"><strong>{item.tableCode||'当前桌台'} · {item.title} · {item.quantity}份</strong>
        <small>{item.memberNo||'会员号待确认'} · 核销码 {item.claimCode}</small>
        <p>{dailySnackTaskStatus(item)}</p>
      </div>
      {item.status==='reserved'&&<div className="staff-action-card-actions">
        <button type="button" disabled={pendingAction!==null} onClick={()=>onRedeemSnack(item)}>
          <Check size={18}/>{pendingAction===`member-snack:${item.id}`?'正在核销':'确认核销并出品'}
        </button>
        <button type="button" className="is-readonly" disabled={pendingAction!==null} onClick={()=>onCancelSnack(item)}>
          {pendingAction===`member-snack-cancel:${item.id}`?'正在取消':'取消暂留'}
        </button>
      </div>}
    </article>)}
  </section>
}

export function filterMemberBenefitTasks(
  tasks:StaffMemberBenefitTasks|null,
  query:string,
  tableSessionId:string|null=null,
):StaffMemberBenefitTasks {
  if (tasks===null) return {annualGifts:[],dailySnacks:[]}
  const needle=normalizeMemberBenefitScanCode(query).toLocaleUpperCase('zh-CN')
  const matches=tableSearchMatcher(needle,[...tasks.annualGifts,...tasks.dailySnacks].map(item=>item.tableCode))
  return {
    annualGifts:tasks.annualGifts.filter((item)=>(tableSessionId===null||item.tableSessionId===tableSessionId)
      &&matches(item.tableCode,item.memberNo,item.customerName,item.title,item.reservationId)),
    dailySnacks:tasks.dailySnacks.filter((item)=>(tableSessionId===null||item.tableSessionId===tableSessionId)
      &&matches(item.tableCode,item.memberNo,item.customerName,item.title,item.claimCode)),
  }
}

export function normalizeMemberBenefitScanCode(value:string):string {
  return value.trim().replace(/^MBOX_(?:MEMBER|CLAIM)_V1:/i,'').trim()
}

export function memberBenefitTaskCount(tasks:StaffMemberBenefitTasks):number {
  return tasks.annualGifts.length+tasks.dailySnacks.length
}

export function splitReservationLoadResults(
  reservations: PromiseSettledResult<StaffReservation[]>,
  priorityQueue: PromiseSettledResult<StaffReservationIntakeEntry[] | null>,
): Readonly<{
  reservations: StaffReservation[] | null
  reservationError: unknown | null
  priorityQueue: StaffReservationIntakeEntry[] | null
  priorityError: unknown | null
}> {
  return {
    reservations: reservations.status === 'fulfilled' ? reservations.value : null,
    reservationError: reservations.status === 'rejected' ? reservations.reason : null,
    priorityQueue: priorityQueue.status === 'fulfilled' ? priorityQueue.value : null,
    priorityError: priorityQueue.status === 'rejected' ? priorityQueue.reason : null,
  }
}

function formatMemberBenefitTime(value:string|null):string {
  if (value===null||!Number.isFinite(Date.parse(value))) return '时间待确认'
  return new Date(value).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})
}

function dailySnackTaskStatus(item:StaffDailySnackClaim):string {
  if (item.status==='reserved') return `已暂留至 ${formatMemberBenefitTime(item.expiresAt)}`
  if (item.status==='redeemed') return `已核销待出品${item.redeemedByEmployeeName?` · ${item.redeemedByEmployeeName}`:''}`
  if (item.status==='fulfilled') return '已完成'
  if (item.status==='compensated') return '线下补偿已完成'
  if (item.status==='cancelled_after_redemption') return '出品失败，已取消并释放'
  if (item.status==='cancelled') return '已取消并释放'
  return '暂留已过期并释放'
}

export function filterFulfillmentQueue(items: readonly StaffFulfillmentItem[], queue: 'production' | 'delivery', query: string): StaffFulfillmentItem[] {
  const matches=tableSearchMatcher(query,items.map(item=>item.table.code))
  return items.filter(item => (queue === 'delivery' ? item.readyForDelivery : item.quantities?item.quantities.unmade+item.quantities.started+item.quantities.held>0:!item.readyForDelivery)
    && matches(item.table.code,item.item.productName,item.order?.publicId))
}

export { prioritizeActionFact } from './staff-actions-model'

function PriorityQueue({ entries, canManage, pendingAction, onOverride }: {
  entries: StaffReservationIntakeEntry[] | null; canManage: boolean; pendingAction: string | null
  onOverride(entry: StaffReservationIntakeEntry, mode: 'promote' | 'demote' | 'clear'): void
}) {
  if (entries === null) return null
  const active = entries.filter((entry) => !['cancelled', 'completed', 'no_show'].includes(entry.status))
  return <section className="staff-reservations" aria-label="优先安排队列"><header><div><CalendarDays size={20} /><span><strong>优先安排队列</strong>{active.length > 0 && <small>同一时段按会员规则排序</small>}</span></div>{active.length === 0 && <small>暂无待安排</small>}</header>{active.map((entry) => <article className="staff-reservation-card" key={`${entry.kind}:${entry.publicId}`}><div className="staff-reservation-time"><strong>{formatReservationTime(entry.arrivalAt)}</strong><span>{entry.kind === 'waitlist' ? '候位' : '预约'} · {entry.guestCount}人</span></div><div className="staff-reservation-copy"><strong>{entry.customerName}</strong><small>{entry.priorityBooking === null ? '普通安排' : '会员优先安排'}{entry.queueOverride === null ? '' : ` · 已${entry.queueOverride.mode === 'promote' ? '上调' : entry.queueOverride.mode === 'demote' ? '下调' : '恢复默认'}`}</small>{entry.queueOverride !== null && <small>原因：{entry.queueOverride.reason}</small>}</div>{canManage && <div className="staff-inline-actions"><button type="button" disabled={pendingAction !== null} onClick={() => onOverride(entry, 'promote')}>上调</button><button type="button" disabled={pendingAction !== null} onClick={() => onOverride(entry, 'demote')}>下调</button><button type="button" disabled={pendingAction !== null} onClick={() => onOverride(entry, 'clear')}>恢复默认</button></div>}</article>)}</section>
}

function ReservationList({
  reservations, message, pendingAction, canManage, range, historyFrom, historyTo, contactApi, canViewContact, canOverrideCancel, appliedSearch,
  onRangeChange, onHistoryFromChange, onHistoryToChange, onAction, onCancelled, onReception, onSearch, windowSettings, inbox, onExitInbox,
}: {
  reservations: StaffReservation[] | null
  contactApi: StaffActionsApiPort
  canViewContact: boolean
  canOverrideCancel: boolean
  message: string | null
  pendingAction: string | null
  canManage: boolean
  range: 'current' | 'carryover' | 'history'
  inbox: boolean
  onExitInbox(): void
  historyFrom: string
  historyTo: string
  appliedSearch: string
  onRangeChange(value: 'current' | 'carryover' | 'history'): void
  onHistoryFromChange(value: string): void
  onHistoryToChange(value: string): void
  onSearch(value:string):void
  windowSettings?: React.ReactNode
  onReception?(reservation: StaffReservation): void
  onAction(reservation: StaffReservation, action: 'confirm' | 'arrive' | 'complete'): void
  onCancelled(): void
}) {
  const [query, setQuery] = useState(appliedSearch)
  useEffect(() => setQuery(appliedSearch), [appliedSearch])
  const keyword = query.trim().toLowerCase()
  const isUpdating = pendingAction?.startsWith('reservation:') === true
  const matches = (reservations ?? [])
    .filter((item) => !inbox || item.status === 'pending')
    .filter((item) => range === 'history' || !['completed', 'cancelled', 'no_show'].includes(item.status))
    .filter((item) => !keyword || [item.customerName, item.publicId, ...item.tableLocks.flatMap(lock => [lock.tableCode, lock.tableDisplayName])]
      .some(value => value.toLowerCase().includes(keyword)))
    .sort((left, right) => Date.parse(left.arrivalAt) - Date.parse(right.arrivalAt))
  const queues = range === 'history' ? [{ title: '', rows: matches }] : [
    { title: '到店待安排', status: 'arrived' },
    { title: '待确认', status: 'pending' },
    { title: '待到店', status: 'confirmed' },
    { title: '已排桌', status: 'seated' },
  ].map(queue => ({ title: queue.title, rows: matches.filter(row => row.status === queue.status) }))
  return <section className={`staff-reservations staff-reservations--list${inbox ? ' is-inbox' : ''}`} aria-label="预约工作台">
    {windowSettings}
    <div className="staff-reservation-ranges" aria-label="预约范围">
      <button type="button" disabled={isUpdating} className={range === 'current' ? 'is-active' : ''} aria-pressed={range === 'current'} onClick={() => onRangeChange('current')}>{inbox ? '当前及以后' : '当前营业日'}</button>
      <button type="button" disabled={isUpdating} className={range === 'carryover' ? 'is-active' : ''} aria-pressed={range === 'carryover'} onClick={() => onRangeChange('carryover')}>{inbox ? '跨日待确认' : '跨日待处理'}</button>
      {inbox ? <button type="button" className="reservation-inbox-exit" disabled={isUpdating} onClick={onExitInbox}>查看全部状态</button>
        : <button type="button" disabled={isUpdating} className={range === 'history' ? 'is-active' : ''} aria-pressed={range === 'history'} onClick={() => onRangeChange('history')}>历史查询</button>}
    </div>
    {range === 'history' && <fieldset className="staff-reservation-history-range" disabled={isUpdating} aria-label="历史预约日期">
      <label>开始日期<input type="date" value={historyFrom} onChange={(event) => onHistoryFromChange(event.target.value)} /></label>
      <label>结束日期<input type="date" min={historyFrom || undefined} value={historyTo} onChange={(event) => onHistoryToChange(event.target.value)} /></label>
      <button type="button" disabled={historyFrom === '' || historyTo === '' || historyFrom > historyTo} onClick={()=>onSearch(query.trim())}>查询</button>
    </fieldset>}
    <form className="staff-reservation-search" onSubmit={event=>{event.preventDefault();onSearch(query.trim())}}>
      <label><Search size={17} aria-hidden="true" /><input type="search" aria-label="筛选当前预约列表" placeholder="称呼、预约编号或桌号" maxLength={160} value={query} onChange={event => {
        setQuery(event.target.value)
        if(event.target.value==='')onSearch('')
      }}/></label><button type="submit" disabled={isUpdating}>搜索预约</button>
    </form>
    {message !== null && <p className="staff-reservation-message">{message}</p>}
    {reservations === null && <p className="staff-reservation-empty" role="status"><LoaderCircle className="is-spinning" size={18} /> 正在读取预约</p>}
    {reservations !== null && matches.length === 0 && message === null && <p className="staff-reservation-empty" role="status">{keyword ? '没有匹配的预约' : range === 'history' ? '该日期范围暂无预约' : inbox ? '该范围暂无待确认预约' : '当前没有待处理预约'}</p>}
    {queues.filter(queue => queue.rows.length > 0).map(queue => <section className="staff-reservation-queue-group" aria-label={queue.title || '历史预约结果'} key={queue.title}>
    {queue.title && !inbox && <h3>{queue.title} <small>{queue.rows.length} 组</small></h3>}
    {queue.rows.map((reservation) => {
      const pending = pendingAction?.startsWith(`reservation:${reservation.id}:`) === true
      const tableLabel = reservation.tableLocks
        .filter((lock) => range === 'history' || lock.status === 'held' || lock.status === 'confirmed')
        .map((lock) => lock.tableCode)
        .join('、') || (range === 'history' ? '无桌位记录' : '待安排桌位')
      return <article className="staff-reservation-card staff-reservation-queue-card" key={reservation.id}>
        <div className="staff-reservation-time">
          <strong>{formatReservationTime(reservation.arrivalAt)}</strong>
          <span>{reservation.guestCount}人 · {tableLabel}</span>
        </div>
        <div className="staff-reservation-copy">
          <strong>{reservation.customerName}</strong>
          <ReservationContact key={reservation.id+String(canViewContact)} id={reservation.id} allowed={canViewContact} available={reservation.contactAvailable||!!reservation.contactToken} api={contactApi}/>
          {reservation.seatPreference !== 'no_preference' && <small>位置偏好：{staffSeatPreferenceLabel(reservation.seatPreference)}</small>}
          {reservation.note !== null && <small>备注：{reservation.note}</small>}
        </div>
        {!inbox && <span className={`staff-reservation-status is-${reservation.status}`}>{reservationStatusLabel(reservation.status)}</span>}
        {canManage && reservation.status === 'pending' && (
          <button type="button" disabled={pending} onClick={() => onAction(reservation, 'confirm')}>
            {pending ? '确认中…' : '确认预约'}
          </button>
        )}
        {canManage && reservation.status === 'confirmed' && (
          <button type="button" disabled={pending} onClick={() => onAction(reservation, 'arrive')}>
            {pending ? '登记中…' : '客人到店'}
          </button>
        )}
        {canManage && ['pending','confirmed'].includes(reservation.status) && <details className="staff-reservation-secondary"><summary>更多操作</summary><ReservationCancel key={reservation.id} id={reservation.id} canOverride={canOverrideCancel} api={contactApi} onChanged={onCancelled}/></details>}
        {onReception && (reservation.status === 'arrived' || reservation.status === 'seated') && <button type="button" disabled={pending} onClick={()=>onReception(reservation)}>实际接待与桌次</button>}
        {canManage && canCompleteReservation(reservation) && (
          <button type="button" disabled={pending} onClick={() => onAction(reservation, 'complete')}>
            {pending ? '归档中…' : '完成接待'}
          </button>
        )}
      </article>
    })}</section>)}
  </section>
}

function reservationListQuery(
  range: 'current' | 'carryover' | 'history',
  from: string,
  to: string,
): StaffReservationListOptions | null {
  if (range === 'current') return { range }
  if (range === 'carryover') return { range }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return null
  const end = new Date(`${to}T00:00:00.000+08:00`)
  end.setUTCDate(end.getUTCDate() + 1)
  return {
    range,
    from: new Date(`${from}T00:00:00.000+08:00`).toISOString(),
    to: end.toISOString(),
  }
}

function formatReservationTime(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value))
}

function reservationStatusLabel(status: StaffReservation['status']): string {
  return ({
    pending: '待确认',
    confirmed: '已确认',
    arrived: '已到店',
    seated: '已入座',
    completed: '已完成',
    cancelled: '已取消',
    no_show: '未到店',
  } satisfies Record<StaffReservation['status'], string>)[status]
}

function staffSeatPreferenceLabel(preference: StaffReservation['seatPreference']): string {
  return ({
    no_preference: '门店安排',
    stage_atmosphere: '靠近舞台',
    quiet_chat: '方便聊天',
    comfortable_booth: '卡座舒适',
    outdoor_view: '室外露台',
  } satisfies Record<StaffReservation['seatPreference'], string>)[preference]
}

interface TableActionSheetProps {
  staffSessionId?: string
  primaryServiceEmployeeId: string
  onPrimaryServiceEmployeeId(id:string):void
  table: StaffActionTable
  allTables: StaffActionTable[]
  permissions: readonly string[]
  guestCount: string
  dailyMinimum:boolean
  minimumSpendMode:'order_gate'|'prepaid'
  onMinimumSpendMode(value:'order_gate'|'prepaid'):void
  minimumSpendYuan: string
  onMinimumSpendYuan(value:string):void
  openTableRecommendationScene: OpenTableRecommendationScene
  capacityReason: string
  transferTargetId: string | null
  transferReason: string
  closeConfirm: boolean
  customerLeftConfirm: boolean
  closeIssue: string | null
  pending: boolean
  onGuestCount(value: string): void
  onOpenTableRecommendationScene(value: OpenTableRecommendationScene): void
  onCapacityReason(value: string): void
  onTransferTarget(value: string | null): void
  onTransferReason(value: string): void
  onRefreshSession(): void
  refreshFailed: boolean
  onUpdateGuestCount(change: GuestCountChange, key: string): Promise<number>
  openError: string | null
  onOpen(forTicketHolder: boolean): void
  onClose(): void
  onCloseAfterCustomerLeft(): void
  onTransfer(): void
  onPermissionGuidance(permission: 'table.open' | 'table.close' | 'table.transfer'): void
  onCancelClose(): void
  onDismiss(): void
  onOrder(): void
  onPayment(): void
  onGift(): void
  onObservation(): void
  onRecommendation(): void
  onParticipantMovement():void
  onGuestCartFreeze(): void
  orderStatusPanel: React.ReactNode
  memberBenefitsPanel: React.ReactNode
}

function TableActionSheet(props: TableActionSheetProps) {
  const { table, onDismiss } = props
  // A successful open receipt precedes the authoritative operations refresh.
  // Never mount business panels or move to a secondary action with a temporary ID.
  const sessionSyncing = table.activeSession?.id.startsWith('optimistic-') === true
  const dialogRef = useRef<HTMLElement | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)
  const [forTicketHolder,setForTicketHolder] = useState(false)
  useEffect(() => setForTicketHolder(false), [table.id, table.ticketTableHeld])
  const [moreOpen, setMoreOpen] = useState(false)
  const [transferQuery, setTransferQuery] = useState('')
  const transferOpen = props.transferTargetId !== null
  useEffect(() => { setTransferQuery('') }, [table.id, transferOpen])
  useEffect(() => setMoreOpen(false), [table.id])
  const closeInPrimary = table.activeSession?.status === 'closing'
    || (table.activeSession !== null && ['paid', 'refunded', 'partially_refunded', 'cancelled'].includes(table.activeSession.financialState))
  const closeAction = hasPermission(props.permissions, 'table.close') ? (
    <button type="button" className="is-danger" onClick={props.onClose} disabled={props.pending}>
      {props.pending ? '正在结台…' : props.closeConfirm ? table.activeSession?.status === 'closing' ? '确认完成结台' : '确认结台' : table.activeSession?.status === 'closing' ? '继续结台' : '准备结台'}
    </button>
  ) : <button type="button" onClick={() => props.onPermissionGuidance('table.close')}>关台说明</button>
  const guestNumber = /^\d+$/.test(props.guestCount) ? Number(props.guestCount) : null
  const availableTargets = props.allTables.filter((candidate) => (
    candidate.id !== table.id && candidate.status === 'available' && candidate.activeSession === null
  ))

  const transferTarget = availableTargets.find(candidate => candidate.id === props.transferTargetId) ?? null
  const transferNeedsReason = transferTarget !== null && table.activeSession !== null
    && table.activeSession.guestCount > transferTarget.capacity
  const matchTransfer = tableSearchMatcher(transferQuery, availableTargets.map(candidate => candidate.code))
  const targetGroups = props.transferTargetId === null ? [] : tableGroups(availableTargets.filter(candidate =>
    matchTransfer(candidate.code, candidate.displayName, candidate.areaName)))

  useEffect(() => {
    const focusTimer = globalThis.setTimeout(() => closeButtonRef.current?.focus(), 0)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onDismiss()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), summary, input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href]',
      ) ?? []).filter(element => element.getClientRects().length > 0)
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || !dialogRef.current?.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !dialogRef.current?.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      globalThis.clearTimeout(focusTimer)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onDismiss])

  return (
    <div
      className="staff-table-action-overlay"
      role="presentation"
      onClick={(event) => { if (event.target === event.currentTarget) onDismiss() }}
    >
    <section ref={dialogRef} className={`staff-table-sheet staff-table-action-dialog${table.activeSession&&!sessionSyncing ? ' is-confirmed-session' : ''}`} role="dialog" aria-modal="true" aria-label={`${table.code}桌台操作`} data-action-reveal>
      <header>
        <span className="staff-table-sheet-icon"><TableProperties size={20} /></span>
        <div><strong>{table.code} · {table.displayName}</strong><small>{table.areaName} · 容量{table.capacity}人</small></div>
        <span className={table.activeSession === null ? 'status-free' : table.activeSession.status === 'closing' ? 'status-closing' : 'status-open'}>{table.activeSession === null ? '空闲' : table.activeSession.status === 'closing' ? '结台中' : '已开台'}</span>
        <button ref={closeButtonRef} className="staff-table-sheet-close" type="button" aria-label="关闭桌台操作" onClick={onDismiss}><X size={20} /></button>
      </header>

      {table.activeSession && !sessionSyncing && <div className="staff-dining-detail">
        {table.activeSession.diningTicket && <strong>持票桌</strong>}
        <strong>{tableDiningPaidLabel(table.activeSession)}</strong>
        {table.activeSession.diningOriginalMinor != null && <span>点单时餐饮原价 ¥{(table.activeSession.diningOriginalMinor / 100).toFixed(2)}</span>}
        {table.activeSession.diningPoints != null && <span>积分抵扣 ¥{table.activeSession.diningPoints.toFixed(2)}</span>}
        {!!table.activeSession.diningRestoredPoints && <span>已退回 {table.activeSession.diningRestoredPoints} 积分</span>}
      </div>}
      {table.activeSession && !sessionSyncing && (table.activeSession.orderCount>0 || !!table.activeSession.prepaidReceivedMinor) && <SessionMoneySummary money={table.activeSession}/>}
      {table.activeSession&&!sessionSyncing&&(
          <div className="staff-session-actions staff-session-primary" role="group" aria-label="本桌常用操作">
            {hasTableCollectionPermission(props.permissions) && (
              <button type="button" className="is-payment" onClick={props.onPayment}><QrCode size={17} /> 本桌收款</button>
            )}
            {hasPermission(props.permissions, 'order.create') && (
              <button type="button" className="is-commerce" onClick={props.onOrder}><ShoppingCart size={17} /> 协助点单</button>
            )}
            {hasPermission(props.permissions, 'observation.record') && (
              <button type="button" className="is-observation" onClick={props.onObservation}><MessageSquareText size={17} /> 记录桌台情况</button>
            )}
            {closeInPrimary && closeAction}
            {table.activeSession.guestCartWritesFrozen && hasPermission(props.permissions, 'guest.cart.freeze') && (
              <button type="button" onClick={props.onGuestCartFreeze} disabled={props.pending}><LockKeyholeOpen size={17} /> 恢复顾客修改</button>
            )}
            {table.activeSession.status === 'open' && hasPermission(props.permissions, 'table.open') &&
              (table.assignedToActor || props.permissions.includes('table.view_all')) && (
                <TableGuestCountEditor key={`${table.id}:${table.activeSession.id}:${table.activeSession.locationVersion ?? 0}`}
                  tableId={table.id} session={table.activeSession} pending={props.pending} onSave={props.onUpdateGuestCount} />
              )}
          </div>
      )}
      {table.activeSession && !sessionSyncing && (
        <>
          {props.refreshFailed && <p role="status" className="staff-actions-stale">现场数据刷新失败，显示上次确认的数据。</p>}
          <details className="staff-table-more" open={moreOpen || props.transferTargetId !== null || props.closeConfirm || props.customerLeftConfirm} onToggle={event => setMoreOpen(event.currentTarget.open)}>
            <summary>更多操作</summary>
            <div className="staff-session-actions" role="group" aria-label="更多桌台操作">
              {hasPermission(props.permissions, 'recommendation.staff.modify') && (
                <button type="button" onClick={props.onRecommendation}><Sparkles size={17} /> 查看/调整推荐</button>
              )}
              {hasPermission(props.permissions, 'order.create') && hasPermission(props.permissions, 'order.gift') && (
                <button type="button" onClick={props.onGift}><Gift size={17} /> 赠送商品</button>
              )}
              {hasPermission(props.permissions, 'table.transfer') ? (
                <button type="button" onClick={() => props.onTransferTarget(props.transferTargetId === null ? '' : null)}><ArrowRightLeft size={17} /> 转桌</button>
              ) : <button type="button" onClick={() => props.onPermissionGuidance('table.transfer')}>转桌说明</button>}
              {hasPermission(props.permissions, 'table.participation.manage') && (
                <button type="button" onClick={props.onParticipantMovement}><Users size={17} /> 人员拆并桌</button>
              )}
              {!table.activeSession.guestCartWritesFrozen && hasPermission(props.permissions, 'guest.cart.freeze') && (
                <button type="button" onClick={props.onGuestCartFreeze} disabled={props.pending}><LockKeyhole size={17} /> 锁定顾客购物车</button>
              )}
              {!closeInPrimary && closeAction}
              {props.closeIssue === null && hasPermission(props.permissions, 'table.close') && hasPermission(props.permissions, 'table.turnover_unsettled') && (
                <button type="button" className="is-danger" onClick={props.onCloseAfterCustomerLeft} disabled={props.pending}>
                  {props.pending ? '正在处理…' : props.customerLeftConfirm ? '确认立即翻台' : '顾客离店，立即翻台'}
                </button>
              )}
            </div>
          </details>
          {table.activeSession.guestCartWritesFrozen && <p className="staff-close-issue" role="status"><strong>顾客购物车已锁定：</strong>顾客仍可查看，服务人员核对完成后请恢复修改。</p>}
          {props.closeIssue !== null && <p className="staff-close-issue" role="alert"><strong>暂不能结台：</strong>{props.closeIssue}</p>}
          {props.closeIssue !== null && hasPermission(props.permissions, 'table.close') && hasPermission(props.permissions, 'table.turnover_unsettled') && (
            <section className="staff-turnover-exception" aria-label="顾客离店翻台处理">
              <div>
                <strong>顾客已离店？财务待跟进不阻断翻台</strong>
                <span>释放本桌并取消未履约部分；付款、退款和对账仍由收银继续处理。</span>
              </div>
              <div className="staff-turnover-exception-actions">
                {hasTableCollectionPermission(props.permissions) && (
                  <button type="button" className="is-account" onClick={props.onPayment}><QrCode size={17} /> 查看桌账/收款</button>
                )}
                <button type="button" className="is-turnover" onClick={props.onCloseAfterCustomerLeft} disabled={props.pending}>
                  {props.pending ? '正在处理…' : props.customerLeftConfirm ? '再次确认，立即翻台' : '顾客离店，立即翻台'}
                </button>
              </div>
              {props.customerLeftConfirm && <button type="button" className="staff-turnover-exception-cancel" onClick={props.onCancelClose}>暂不翻台</button>}
            </section>
          )}
          {props.closeConfirm && <p className="staff-close-issue">确认后核对付款和制作送达情况；全部处理完才会结束本桌。仍有未结事项时保留桌台。</p>}
          {props.customerLeftConfirm && props.closeIssue === null && <p className="staff-close-issue">确认后释放桌台并取消未履约部分。未结付款、退款继续由收银跟进，不代表账务结清。</p>}
          {(props.closeConfirm || (props.customerLeftConfirm && props.closeIssue === null)) && <button type="button" className="staff-cancel-confirm" data-action-reveal onClick={props.onCancelClose}>取消关台</button>}
          {props.transferTargetId !== null && (
            <div className="staff-transfer-targets" data-action-reveal>
              <strong>选择空闲目标桌台</strong>
              {availableTargets.length > 0 && <input type="search" aria-label="搜索可转入桌号或区域" placeholder="搜索桌号或区域"
                value={transferQuery} onChange={event => { setTransferQuery(event.target.value); props.onTransferTarget('') }} />}
              <div className="staff-transfer-options" role="group" aria-label="可转入的空桌">
                {targetGroups.map(group => <section key={group.area}><h4>{group.area}</h4><div>
                  {group.tables.map(candidate => <button type="button" key={candidate.id}
                    aria-pressed={props.transferTargetId === candidate.id}
                    className={props.transferTargetId === candidate.id ? 'is-active' : ''}
                    onClick={() => props.onTransferTarget(candidate.id)}>
                    {candidate.code}<small>{candidate.capacity}人</small>
                  </button>)}
                </div></section>)}
              </div>
              {targetGroups.length === 0 && <p>{availableTargets.length ? '没有符合搜索条件的空桌' : '当前没有可转入的空闲桌台。'}</p>}
              {transferTarget && <p><strong>{table.code} → {transferTarget.code} · {table.activeSession?.guestCount} 人</strong><br />
                转至 {transferTarget.code} 后，已有收款及本桌的持票记录随桌次转移。</p>}
              {transferNeedsReason && (
                <label>加座说明<input value={props.transferReason} maxLength={1000} placeholder="说明加座及现场安全确认" onChange={(event) => props.onTransferReason(event.target.value)} /></label>
              )}
              <button className="staff-primary-action" type="button" onClick={props.onTransfer} disabled={props.pending || transferTarget === null}>确认转桌</button>
            </div>
          )}
        </>
      )}
      {table.activeSession&&!sessionSyncing&&<StaffTableCreditPanel sessionId={table.activeSession.id} staffSessionId={props.staffSessionId} permissions={props.permissions}/>}
      {table.activeSession&&!sessionSyncing&&(props.permissions.includes('table.view_all')||props.permissions.includes('order.create'))&&<TableMinimumSpendPanel key={table.activeSession.id} sessionId={table.activeSession.id} staffSessionId={props.staffSessionId} permissions={props.permissions}/>}
      {table.activeSession&&!sessionSyncing&&props.permissions.includes('channel.activate')&&<ChannelActivationPanel key={`channel-${table.activeSession.id}`} sessionId={table.activeSession.id} staffSessionId={props.staffSessionId}/>}
      {table.activeSession&&!sessionSyncing&&(props.permissions.includes('reconciliation.view')||(props.permissions.includes('refund.request')&&props.permissions.includes('table.view_all')))&&<TablePrepaymentPanel sessionId={table.activeSession.id} staffSessionId={props.staffSessionId} permissions={props.permissions}/>}
      {table.activeSession === null && table.legacyTicketOpenBlocked ? (
        <p role="status">本区空桌须留给旧票档的持票客。请先在票务接待分配桌号，散客请选择其他桌区。</p>
      ) : table.activeSession === null && table.ticketTableHeld && !forTicketHolder ? (
        <div><p role="status">{table.code} 已为桌票留位。请核对持票客和桌号，散客请选择其他空桌。</p>
          {hasPermission(props.permissions, 'table.open') && <button type="button" onClick={() => setForTicketHolder(true)}>为本桌持票客开台</button>}</div>
      ) : table.activeSession === null ? (
        <div className="staff-open-table">
          {props.openError && <p role="alert">{props.openError}</p>}
          {hasPermission(props.permissions, 'table.open')&&<PrimaryServiceSelect tableId={table.id} staffSessionId={props.staffSessionId} value={props.primaryServiceEmployeeId} onChange={props.onPrimaryServiceEmployeeId}/>}
          {props.dailyMinimum && <><label>最低消费方式<select aria-label="最低消费方式" value={props.minimumSpendMode} onChange={e=>props.onMinimumSpendMode(e.target.value as 'order_gate'|'prepaid')}><option value="order_gate">提交时达标</option><option value="prepaid">先预收款，分次点单</option></select></label>
          <label>本次开台最低消费（元）<input aria-label="本次开台最低消费（元）" inputMode="decimal" placeholder="不填或0表示不限制" value={props.minimumSpendYuan} onChange={event=>props.onMinimumSpendYuan(event.target.value)} /></label>
          <small>按本桌本次开台累计优惠前商品金额计算，优惠券和积分抵扣不影响达标。</small></>}
          <label><Users size={17} /> 实际到店人数</label>
          <div className="staff-count-picks">
            {Array.from({ length: Math.min(8, Math.max(4, table.capacity + 2)) }, (_, index) => index + 1).map((count) => (
              <button type="button" className={props.guestCount === String(count) ? 'is-active' : ''} key={count} onClick={() => props.onGuestCount(String(count))}>{count}</button>
            ))}
            <input
              inputMode="numeric"
              pattern="[0-9]*"
              min="1"
              max="200"
              value={props.guestCount}
              aria-label="实际到店人数"
              placeholder="其他"
              onChange={(event) => props.onGuestCount(event.target.value.replace(/\D/g, '').slice(0, 3))}
            />
          </div>
          {hasPermission(props.permissions, 'table.open') && (
            <label className="staff-open-table-scene">
              客群场景（可选）
              <select
                value={props.openTableRecommendationScene}
                aria-label="客群场景（可选）"
                onChange={(event) => props.onOpenTableRecommendationScene(event.target.value as OpenTableRecommendationScene)}
              >
                {OPEN_TABLE_RECOMMENDATION_SCENES.map((scene) => (
                  <option key={scene.value} value={scene.value}>{scene.label}</option>
                ))}
              </select>
            </label>
          )}
          {requiresCapacityReason(table, guestNumber) && (
            <label className="staff-capacity-reason" data-action-reveal>
              加座说明
              <input value={props.capacityReason} maxLength={1000} placeholder="例如：现场加2把椅子，通道已确认" onChange={(event) => props.onCapacityReason(event.target.value)} />
            </label>
          )}
          {hasPermission(props.permissions, 'table.open') ? (
            <button className="staff-primary-action" type="button" onClick={() => props.onOpen(Boolean(table.ticketTableHeld && forTicketHolder))} disabled={props.pending || props.guestCount.length === 0 || !props.primaryServiceEmployeeId}>
              {props.pending ? <LoaderCircle className="is-spinning" size={18} /> : <Check size={18} />} {props.pending ? '正在开台…' : '确认开台'}
            </button>
          ) : (
            <button className="staff-guidance-action" type="button" onClick={() => props.onPermissionGuidance('table.open')}>联系有权限同事开台</button>
          )}
        </div>
      ) : sessionSyncing ? (
        <div className="staff-open-session"><p>正在同步已开桌次，请稍候再点单或收款。</p>
          <button type="button" disabled={props.pending} onClick={props.onRefreshSession}>刷新桌次状态</button>
        </div>
      ) : (
        <div className="staff-open-session">
          <TableServicePanel compact key={`${table.id}:${table.activeSession?.id}`} tableId={table.id} staffSessionId={props.staffSessionId} canHandover={hasPermission(props.permissions, 'table.assignment.manage')}/>
          <p><strong>{table.activeSession.guestCount}人</strong><span>{table.activeSession.status === 'closing' ? '结台待完成，请先处理下方提示' : '本桌服务进行中'}</span></p>
          {props.orderStatusPanel}
          {props.memberBenefitsPanel}
        </div>
      )}
    </section>
    </div>
  )
}

function OriginalServiceTaskReceipt({ id, api, onReload }: { id: string; api: StaffActionsApiPort; onReload(): void }) {
  const [attempt, setAttempt] = useState(0)
  const [message, setMessage] = useState('正在核对原服务任务…')
  useEffect(() => {
    const controller = new AbortController()
    if (!api.loadServiceTaskReceipt) { setMessage('原任务当前不可查看，请核对原记录。'); return }
    void api.loadServiceTaskReceipt(id, controller.signal).then(receipt => {
      if (controller.signal.aborted) return
      if (!receipt) { setMessage('原任务不存在或当前岗位无权查看。'); return }
      const status = ({ completed: '已完成', expired: '已过期', cancelled: '已取消', pending: '待处理', acknowledged: '已接手', in_progress: '处理中' } as Record<string, string>)[receipt.status] ?? '状态待核对'
      setMessage(`${receipt.tableCode} · ${receipt.title} · ${status} · ${receipt.publicId}`)
    }).catch(error => {
      if (controller.signal.aborted) return
      setMessage(error instanceof StaffActionsApiError && error.status === 403 ? '当前岗位无权查看原任务。' : '原任务回执暂未读取，请重试。')
    })
    return () => controller.abort()
  }, [api, id, attempt])
  return <p role="status" className="staff-actions-stale" data-staff-todo-id={`service:${id}`}>
    {message} <button type="button" onClick={() => { setAttempt(value => value + 1); onReload() }}>重新核对原任务</button>
  </p>
}

export function ActionList({ children, empty }: { children?: React.ReactNode; empty: string }) {
  const visibleChildren = Children.toArray(children)
  return <div className="staff-action-list">{visibleChildren.length > 0 ? visibleChildren : <p className="staff-actions-empty">{empty}</p>}</div>
}

function replaceTableSession(
  data: StaffOperationsData,
  tableId: string,
  session: StaffActionTable['activeSession'],
): StaffOperationsData {
  return { ...data, tables: data.tables.map((table) => table.id === tableId ? { ...table, activeSession: session } : table) }
}

function replaceGuestCartFreeze(
  data: StaffOperationsData,
  tableId: string,
  frozen: boolean,
): StaffOperationsData {
  return {
    ...data,
    tables: data.tables.map((table) => table.id === tableId && table.activeSession !== null
      ? { ...table, activeSession: { ...table.activeSession, guestCartWritesFrozen: frozen } }
      : table),
  }
}

function transferSession(
  data: StaffOperationsData,
  sourceTableId: string,
  targetTableId: string,
  session: NonNullable<StaffActionTable['activeSession']>,
): StaffOperationsData {
  return {
    ...data,
    tables: data.tables.map((table) => {
      if (table.id === sourceTableId) return { ...table, activeSession: null }
      if (table.id === targetTableId) return { ...table, activeSession: session }
      return table
    }),
  }
}

function actionError(error: unknown, fallback: string): string {
  if (error instanceof StaffActionsApiError || error instanceof Error) return error.message
  return fallback
}
