import { parseInstant } from '../../shared/instant-time'
import { formatChinaTime } from '../../shared/china-time'
import {GuestPrepaymentPanel} from './GuestPrepaymentPanel'
import {GuestCartState,GuestReadSequence} from './guest-cart-state'
import { sameGuestTableCode } from './table-code-alias'
import {
  AlertCircle,
  Bell,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  LoaderCircle,
  MessageCircleWarning,
  Music2,
  RefreshCw,
  ScanLine,
  Send,
  Store,
  WifiOff,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError } from '../../shared/api-error'
import { MenuOrderingWorkspace, type MenuSubmitOptions, type MenuCartItem } from '../../components/MenuOrderingWorkspace'
import type { MenuBundleUnitSelection, MenuRecommendationScene } from '../../shared/contracts'
import {
  GuestApiClient,
  GuestApiError,
  type GuestOrderResult,
  type GuestSharedCart,
  type GuestDailyPerformanceView,
  type OnlinePaymentAction,
  type GuestSessionView,
  type GuestTableOrder,
} from './guest-api'
import {
  formatMoney,
  guestCartStorageKey,
  parseGuestAccess,
  parseGuestTableCode,
  safeIdempotencyKey,
  tokenFreeLocation,
  type GuestMenuProduct,
  type GuestMood,
} from './guest-model'
import { guestGatePresentation, type GuestGateReason } from './guest-gate-model'
import { guestMenuProductToMenuProduct } from './menu-product-adapter'
import { shortPublicReference } from '../public-reference'
import { GuestServiceRecovery, type GuestServiceIntent } from './guest-service-recovery'
import { GuestCheckoutRecovery, guestCheckoutLineNotes, resolveGuestDeviceKey, type GuestCheckoutIntent, type GuestCheckoutInput } from './guest-checkout-recovery'
import { clearPersistedCart } from '../../components/menu-cart-storage'
import './guest-app.css'

type GuestApiPort = Pick<GuestApiClient, 'waitForTable' | 'scanTable' | 'loadSession' | 'searchMenu' | 'submitOrder' | 'loadSharedCart' | 'adjustSharedCart' | 'replaceSharedCartBundleSelection' | 'removeSharedCartLine' | 'checkoutSharedCart' | 'loadTableOrders' | 'loadTodayPerformance' | 'payTableOrder' | 'abandonCheckout' | 'requestService' | 'recordMood'> & Partial<Pick<GuestApiClient,'prepayTable'|'queryPrepayment'|'revokeTablePrepayment'>>
type ServiceType = 'call_staff' | 'complaint' | 'custom'
type Panel = 'orders' | 'complaint' | 'custom' | 'checkout' | null
export type { GuestGateReason } from './guest-gate-model'

export interface GuestAppProps {
  apiFactory?: (deviceKey: string) => GuestApiPort
}

interface ToastState {
  id: number
  tone: 'success' | 'error' | 'info'
  message: string
}

const moods: ReadonlyArray<{ code: GuestMood; asset: string; label: string }> = [
  { code: 'happy', asset: 'happy', label: '开心' },
  { code: 'excited', asset: 'tipsy', label: '微醺' },
  { code: 'listening', asset: 'listen', label: '听歌' },
  { code: 'social', asset: 'interactive', label: '互动' },
  { code: 'celebrating', asset: 'celebrate', label: '庆祝' },
  { code: 'quiet', asset: 'quiet', label: '安静' },
]

const guestOrderSafety = {
  enabled: true,
  duplicateWindowSeconds: 45,
  maxOrdersPerMinute: 5,
  requireSubmitConfirmation: true,
  requireContinuationConfirmationSeconds: 120,
} as const

export function GuestApp({ apiFactory }: GuestAppProps) {
  const [phase, setPhase] = useState<'booting' | 'waiting' | 'ready' | 'blocked'>('booting')
  const [gateReason, setGateReason] = useState<GuestGateReason>('connecting')
  const [gateMessage, setGateMessage] = useState('正在连接您的桌位…')
  const [gateRefreshing, setGateRefreshing] = useState(false)
  const [table, setTable] = useState<GuestSessionView['table'] | null>(null)
  const [cartStorageKey, setCartStorageKey] = useState<string | undefined>()
  const [cartProtocolVersion, setCartProtocolVersion] = useState<1 | 2>(1)
  const [sharedCart, setSharedCart] = useState<GuestSharedCart | null>(null)
  const [sharedCartError, setSharedCartError] = useState<string | null>(null)
  const [products, setProducts] = useState<GuestMenuProduct[]>([])
  const [partySize, setPartySize] = useState(1)
  const [recommendationScene, setRecommendationScene] = useState<MenuRecommendationScene | undefined>()
  const [menuLoading, setMenuLoading] = useState(false)
  const [menuError, setMenuError] = useState<string | null>(null)
  const [panel, setPanel] = useState<Panel>(null)
  const [serviceDetail, setServiceDetail] = useState('')
  const [pendingService, setPendingService] = useState<ServiceType | null>(null)
  const [serviceIntent, setServiceIntent] = useState<GuestServiceIntent | null>(null)
  const [serviceRecoveryError, setServiceRecoveryError] = useState<string | null>(null)
  const [selectedMood, setSelectedMood] = useState<GuestMood | null>(null)
  const [pendingMood, setPendingMood] = useState<GuestMood | null>(null)
  const [moodExpanded, setMoodExpanded] = useState(false)
  const [checkoutIntent, setCheckoutIntent] = useState<GuestCheckoutIntent | null>(null)
  const [checkoutRecoveryError, setCheckoutRecoveryError] = useState<string | null>(null)
  const [checkoutViewRevision, setCheckoutViewRevision] = useState(0)
  const checkoutRecoveryRef = useRef<GuestCheckoutRecovery | null>(null)
  const [submittingOrder, setSubmittingOrder] = useState(false)
  const [orderResult, setOrderResult] = useState<GuestOrderResult | null>(null)
  const [tableOrders, setTableOrders] = useState<GuestTableOrder[]>([])
  const [tableOrdersLoaded, setTableOrdersLoaded] = useState(false)
  const [tableOrdersLoading, setTableOrdersLoading] = useState(false)
  const [performance, setPerformance] = useState<GuestDailyPerformanceView | null>(null)
  const [performanceLoading, setPerformanceLoading] = useState(false)
  const [performanceError, setPerformanceError] = useState<string | null>(null)
  const [toast, setToast] = useState<ToastState | null>(null)
  const apiRef = useRef<GuestApiPort | null>(null)
  const tableCodeRef = useRef<string | null>(null)
  const qrCredentialRef = useRef<string | null>(null)
  const waitingCredentialRef = useRef<string | null>(null)
  const nextTableRetryRef = useRef(0)
  const menuRequest = useRef(0)
  const cartState = useRef(new GuestCartState())
  const tableOrdersRequest = useRef(new GuestReadSequence())
  const initialHistoryEpoch = useRef(0)
  const [paymentBusyIds,setPaymentBusyIds]=useState<readonly string[]>([])
  const sharedCartInFlight = useRef<Promise<GuestSharedCart | null> | null>(null)
  const sharedCartPollFailures = useRef(0)
  const sharedCartNextPollAt = useRef(0)
  const orderSubmittingRef = useRef(false)
  const serviceSubmittingRef = useRef(false)
  const serviceRecoveryRef = useRef<GuestServiceRecovery | null>(null)
  const serviceDeviceRef = useRef('')
  const paymentSubmittingRef = useRef(new Set<string>())
  const connectingRef = useRef(false)
  const toastSequence = useRef(0)

  const menuProducts = useMemo(() => products.map(guestMenuProductToMenuProduct), [products])
  const sharedCartItems = useMemo(() => Object.fromEntries((sharedCart?.lines ?? [])
    .filter((line) => line.quantity > 0)
    .map((line) => [line.productId, line.quantity])), [sharedCart])
  const sharedCartUnitAmountMinors = useMemo(() => Object.fromEntries((sharedCart?.lines ?? [])
    .filter((line): line is typeof line & { unitPriceMinor: number } => Number.isSafeInteger(line.unitPriceMinor))
    .map((line) => [line.productId, line.unitPriceMinor])), [sharedCart])
  const sharedCartBundleSelections=useMemo(()=>Object.fromEntries((sharedCart?.lines??[])
    .map((line)=>[line.productId,line.bundleSelections??[]])),[sharedCart])

  const notify = useCallback((message: string, tone: ToastState['tone'] = 'info') => {
    setToast({ id: ++toastSequence.current, message, tone })
  }, [])

  const blockForSession = useCallback((error: unknown) => {
    if (error instanceof GuestApiError && (error.status === 401 || error.code === 'TABLE_SESSION_ENDED')) {
      // Cancel queued history synchronously; React effect cleanup may run later.
      initialHistoryEpoch.current++
      setPhase('blocked')
      setGateReason(error.code.includes('ENDED') ? 'session_ended' : 'scan_required')
      setGateMessage('这桌的服务时段已经结束，请重新扫描桌面二维码。')
      return true
    }
    return false
  }, [])

  const loadMenu = useCallback(async () => {
    const api = apiRef.current
    if (api === null) return
    const requestId = ++menuRequest.current
    setMenuLoading(true)
    setMenuError(null)
    try {
      const result = await api.searchMenu('')
      if (requestId !== menuRequest.current) return
      setProducts(result.products)
      setPartySize(result.partySize)
      setRecommendationScene(result.recommendationScene)
    } catch (error) {
      if (requestId !== menuRequest.current || blockForSession(error)) return
      setMenuError(errorMessage(error, '菜单暂时没有加载出来，请再试一次。'))
    } finally {
      if (requestId === menuRequest.current) setMenuLoading(false)
    }
  }, [blockForSession])

  const loadTableOrders = useCallback(async (quiet = false) => {
    const api = apiRef.current
    if (api === null) return
    const scope=cartState.current.scope,reads=tableOrdersRequest.current,request=reads.start()
    if (!quiet) setTableOrdersLoading(true)
    try {
      const orders=await api.loadTableOrders()
      if(cartState.current.isCurrent(scope)&&reads===tableOrdersRequest.current&&reads.accept(request)){
        setTableOrders(orders)
        setTableOrdersLoaded(true)
      }
    } catch (error) {
      if(!cartState.current.isCurrent(scope)||reads!==tableOrdersRequest.current||!reads.isLatest(request))return
      if (!blockForSession(error)) {
        notify(
          errorMessage(error, quiet ? '本桌历史订单刚才没有更新，点击右上角可重试。' : '本桌历史订单暂时没有更新，请再试一次。'),
          'error',
        )
      }
    } finally {
      if (!quiet&&cartState.current.isCurrent(scope)&&reads===tableOrdersRequest.current) setTableOrdersLoading(false)
    }
  }, [blockForSession, notify])

  const loadSharedCart = useCallback(async (quiet = false) => {
    const api = apiRef.current
    if (api === null) return null
    if (sharedCartInFlight.current !== null) return sharedCartInFlight.current
    const token=cartState.current.readToken()
    const request = (async () => {
      try {
        const cart = await api.loadSharedCart()
        if(!cartState.current.accept(cart,token.scope,token))return null
        sharedCartPollFailures.current = 0
        sharedCartNextPollAt.current = 0
        setSharedCart(cart)
        setSharedCartError(null)
        return cart
      } catch (error) {
        if(!cartState.current.isCurrentRead(token))return null
        if (!blockForSession(error)) {
          sharedCartPollFailures.current += 1
          sharedCartNextPollAt.current = Date.now() + Math.min(
            30_000,
            2_500 * (2 ** Math.min(sharedCartPollFailures.current, 4)),
          )
          const message = errorMessage(error, '同桌购物车暂时没有同步，请稍后再试。')
          setSharedCartError(message)
          if (!quiet) notify(message, 'error')
        }
        return null
      }
    })()
    sharedCartInFlight.current = request
    try {
      return await request
    } finally {
      if (sharedCartInFlight.current === request) sharedCartInFlight.current = null
    }
  }, [blockForSession, notify])

  const loadPerformance = useCallback(async () => {
    const api = apiRef.current
    if (api === null) return
    setPerformanceLoading(true)
    setPerformanceError(null)
    try {
      setPerformance(await api.loadTodayPerformance())
    } catch (error) {
      if (!blockForSession(error)) {
        setPerformanceError(errorMessage(error, '演出信息暂时没有更新，点一下可重试。'))
      }
    } finally {
      setPerformanceLoading(false)
    }
  }, [blockForSession])

  const payTableOrder = useCallback(async (orderPublicId: string) => {
    const api = apiRef.current
    if (api === null || paymentSubmittingRef.current.has(orderPublicId)) return
    const scope=cartState.current.scope
    paymentSubmittingRef.current.add(orderPublicId)
    setPaymentBusyIds([...paymentSubmittingRef.current])
    haptic(8)
    try {
      const action = await api.payTableOrder(orderPublicId, {
        idempotencyKey: safeIdempotencyKey(`guest-pay-${orderPublicId}`),
      })
      if(!cartState.current.isCurrent(scope))return
      if (action.status === 'resolved') {
        notify('已找回原付款记录，正在刷新本桌订单，无需重复支付。', 'info')
        await loadTableOrders(true)
        return
      }
      if (action.status === 'failed') {
        notify('支付机构刚才没有受理，订单仍在本桌，可以重新发起付款。', 'info')
        await loadTableOrders(true)
        return
      }
      if (action.status === 'unknown') {
        notify('付款结果暂时无法确认，请先让收银核对，避免重复付款。', 'info')
        await loadTableOrders(true)
        return
      }
      if (action.payload === null) {
        notify('订单已经同步，付款入口正在准备，请稍后从“本桌历史订单”继续。', 'info')
        return
      }
      if (action.payload.presentation === 'simulation') {
        notify('测试付款流程已完成，未产生真实扣款。', 'success')
        await loadTableOrders(true)
        return
      }
      await presentOnlinePayment(action)
      if(!cartState.current.isCurrent(scope))return
      void loadTableOrders(true)
      notify(action.presentation === 'qr' ? '正在打开微信收银台。' : '付款已发起，请按微信页面完成。', 'success')
    } catch (error) {
      if(!cartState.current.isCurrent(scope))return
      if (error instanceof GuestApiError && error.code === 'PAYMENT_CANCELLED') {
        try {
          await api.abandonCheckout(orderPublicId, {
            idempotencyKey: safeIdempotencyKey(`guest-abandon-${orderPublicId}`),
          })
          if(!cartState.current.isCurrent(scope))return
          setPanel(null)
          setOrderResult(null)
          await Promise.all([loadTableOrders(true), cartProtocolVersion === 2 ? loadSharedCart(true) : Promise.resolve()])
          notify('本次付款已取消，订单和占用已安全释放；如仍需要可重新选择商品下单。', 'info')
        } catch (abandonError) {
          if(!cartState.current.isCurrent(scope))return
          if (!blockForSession(abandonError)) {
            notify(errorMessage(abandonError, '付款已取消，但释放状态尚未确认，请让收银核对后再付款。'), 'error')
          }
        }
      } else if (!blockForSession(error)) {
        notify(errorMessage(error, '付款暂时没有发起，请稍后再试。'), 'error')
      }
    } finally {
      if(cartState.current.isCurrent(scope)){paymentSubmittingRef.current.delete(orderPublicId);setPaymentBusyIds([...paymentSubmittingRef.current])}
    }
  }, [blockForSession, cartProtocolVersion, loadSharedCart, loadTableOrders, notify])

  const acceptSession = useCallback((session: GuestSessionView, expectedTable: string) => {
    if (!sameGuestTableCode(session.table.code, expectedTable)) {
      setPhase('blocked')
      setGateReason('table_mismatch')
      setGateMessage('当前会话与桌号不一致，请重新扫描所在桌面的二维码。')
      return false
    }
    cartState.current.reset()
    sharedCartInFlight.current=null
    sharedCartPollFailures.current=0
    sharedCartNextPollAt.current=0
    menuRequest.current++
    tableOrdersRequest.current=new GuestReadSequence()
    setTableOrders([])
    setTableOrdersLoaded(false)
    setTableOrdersLoading(false)
    orderSubmittingRef.current=false
    setSubmittingOrder(false)
    paymentSubmittingRef.current.clear()
    setPaymentBusyIds([])
    setTable(session.table)
    checkoutRecoveryRef.current = null
    setCheckoutIntent(null)
    setCheckoutRecoveryError(null)
    setOrderResult(null)
    setPanel(null)
    serviceRecoveryRef.current = null
    setServiceIntent(null)
    setPendingService(null)
    serviceSubmittingRef.current = false
    setServiceRecoveryError(null)
    setSharedCart(null)
    setSharedCartError(null)
    if (session.status === 'waiting_for_table') {
      waitingCredentialRef.current = qrCredentialRef.current
      setCartStorageKey(undefined)
      setPhase('waiting')
      setGateReason('waiting')
      setGateMessage(session.message ?? '座位正在准备中，请稍候。')
      return false
    }
    try {
      const recovery = new GuestServiceRecovery(window.localStorage, session.cartScope ?? '', serviceDeviceRef.current)
      setServiceIntent(recovery.pending())
      serviceRecoveryRef.current = recovery
    } catch { setServiceRecoveryError('服务恢复记录暂时无法读取，请重新连接或联系服务员。') }
    try {
      const recovery = new GuestCheckoutRecovery(window.localStorage, session.cartScope ?? '', serviceDeviceRef.current)
      setCheckoutIntent(recovery.pending())
      checkoutRecoveryRef.current = recovery
    } catch { setCheckoutRecoveryError('原下单记录暂时无法读取，请重新连接或联系服务员核对。') }
    const protocolVersion = session.cartProtocolVersion === 2 ? 2 : 1
    setCartProtocolVersion(protocolVersion)
    setCartStorageKey(protocolVersion === 1 ? guestCartStorageKey(session) : undefined)
    qrCredentialRef.current = null
    waitingCredentialRef.current = null
    nextTableRetryRef.current = 0
    setPhase('ready')
    return true
  }, [])

  const connectTable = useCallback(async (quiet = false) => {
    const api = apiRef.current
    const expectedTable = tableCodeRef.current
    if (api === null || expectedTable === null || connectingRef.current || Date.now() < nextTableRetryRef.current) return
    connectingRef.current = true
    if (quiet) {
      setGateRefreshing(true)
    } else {
      setPhase('booting')
      setGateReason('connecting')
      setGateMessage('正在连接您的桌位…')
    }
    try {
      const credential = qrCredentialRef.current
      if (credential !== null && waitingCredentialRef.current === credential) {
        const availability = await api.waitForTable(credential)
        if (!sameGuestTableCode(availability.table.code, expectedTable)) {
          throw new GuestApiError('桌位核对结果不一致，请重新扫描所在桌面的二维码。', 'invalid_response')
        }
        nextTableRetryRef.current = 0
        if (availability.status === 'waiting_for_table') {
          acceptSession(availability, expectedTable)
          return
        }
      }
      const session = credential === null ? await api.loadSession() : await api.scanTable(credential)
      acceptSession(session, expectedTable)
    } catch (error) {
      if (quiet && error instanceof GuestApiError && error.retryable) {
        const retryAt = error.retryAt === null ? NaN : parseInstant(error.retryAt)
        if (Number.isFinite(retryAt) && retryAt > Date.now()) nextTableRetryRef.current = retryAt
        setGateMessage('网络刚才有点慢，我们会继续自动更新。')
        return
      }
      setPhase('blocked')
      setGateReason(classifyGateError(error))
      setGateMessage(errorMessage(error, '暂时没有连接上桌边服务，请重试。'))
    } finally {
      connectingRef.current = false
      setGateRefreshing(false)
    }
  }, [acceptSession])

  useEffect(() => {
    const currentUrl = new URL(window.location.href)
    const expectedTable = parseGuestTableCode(currentUrl.href)
    tableCodeRef.current = expectedTable
    const parsed = parseGuestAccess(currentUrl.href)
    if (parsed.access !== null) {
      qrCredentialRef.current = parsed.access.tableQrToken
      window.history.replaceState(null, '', tokenFreeLocation(currentUrl))
    }
    if (expectedTable === null) {
      const hasScanDetails = currentUrl.searchParams.has('table') || new URLSearchParams(currentUrl.hash.slice(1)).has('token')
      setPhase('blocked')
      setGateReason(hasScanDetails ? 'scan_required' : 'browse_menu')
      setGateMessage(parsed.error ?? '没有识别到桌号，请重新扫描桌面二维码。')
      return
    }
    let deviceKey: string
    try { deviceKey = resolveGuestDeviceKey(window.sessionStorage, window.localStorage) }
    catch { deviceKey = `guest-web-${crypto.randomUUID()}` }
    serviceDeviceRef.current = deviceKey
    apiRef.current = apiFactory?.(deviceKey) ?? new GuestApiClient(deviceKey)
    void connectTable()
    return () => { menuRequest.current += 1; cartState.current.reset(); sharedCartInFlight.current=null }
  }, [apiFactory, connectTable])

  useEffect(() => {
    if (phase !== 'ready') return
    const scope=cartState.current.scope
    const historyEpoch=initialHistoryEpoch.current
    let cancelled=false
    const menu=loadMenu()
    const cart=cartProtocolVersion===2?loadSharedCart(true):Promise.resolve()
    void loadPerformance()
    // These reads share the same table-session authority lock on the server.
    // Keep history out of the first menu/cart path; explicit reads stay immediate.
    void Promise.all([menu,cart]).then(()=>{
      if(!cancelled&&historyEpoch===initialHistoryEpoch.current&&cartState.current.isCurrent(scope))void loadTableOrders(true)
    })
    return ()=>{cancelled=true}
  }, [cartProtocolVersion, loadMenu, loadPerformance, loadSharedCart, loadTableOrders, phase])

  useEffect(() => {
    if (phase !== 'ready' || cartProtocolVersion !== 2) return
    const refresh = () => {
      if (document.visibilityState === 'visible' && Date.now() >= sharedCartNextPollAt.current) {
        void loadSharedCart(true)
      }
    }
    const timer = window.setInterval(refresh, 2_500)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [cartProtocolVersion, loadSharedCart, phase])

  useEffect(() => {
    if (phase !== 'waiting') return
    const refresh = () => { if (document.visibilityState === 'visible') void connectTable(true) }
    const timer = window.setInterval(refresh, 8_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [connectTable, phase])

  useEffect(() => {
    if (phase !== 'ready' || (panel !== 'orders' && panel !== 'checkout')) return
    const refresh = () => { if (document.visibilityState === 'visible') void loadTableOrders(true) }
    const timer = window.setInterval(refresh, panel === 'checkout' ? 2_000 : 8_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [loadTableOrders, panel, phase])

  useEffect(() => {
    if (toast === null) return
    const timer = window.setTimeout(() => setToast((current) => current?.id === toast.id ? null : current), 3_200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const requestService = useCallback(async (requestType: ServiceType | null, detail: string | null) => {
    const api = apiRef.current
    const recovery = serviceRecoveryRef.current
    if (api === null || recovery === null || pendingService !== null || serviceSubmittingRef.current) return
    serviceSubmittingRef.current = true
    setPendingService(requestType ?? serviceIntent?.input.requestType ?? 'custom')
    haptic(8)
    try {
      const result = await recovery.execute(requestType === null ? null : { requestType, detail }, api.requestService.bind(api))
      if (serviceRecoveryRef.current !== recovery) return
      notify(result.message, result.status === 'rate_limited' ? 'info' : 'success')
      if (result.status !== 'rate_limited') {
        setPanel(null)
        setServiceDetail('')
      }
    } catch (error) {
      if (serviceRecoveryRef.current === recovery && !blockForSession(error)) {
        notify(error instanceof Error ? error.message : '结果尚未确认，请恢复本次请求。', 'error')
      }
    } finally {
      serviceSubmittingRef.current = false
      if (serviceRecoveryRef.current === recovery) {
        try { setServiceIntent(recovery.pending()) } catch { setServiceRecoveryError('服务恢复记录暂时无法读取，请联系服务员。') }
        setPendingService(null)
      }
    }
  }, [blockForSession, notify, pendingService, serviceIntent])

  const selectMood = useCallback(async (mood: GuestMood) => {
    const api = apiRef.current
    if (api === null || pendingMood !== null || mood === selectedMood) return
    const previous = selectedMood
    setSelectedMood(mood)
    setPendingMood(mood)
    haptic(5)
    try {
      await api.recordMood(mood, { idempotencyKey: safeIdempotencyKey(`guest-mood-${mood}`) })
    } catch (error) {
      setSelectedMood(previous)
      if (!blockForSession(error)) notify('刚才的心情没有记录上，可以再选一次。', 'error')
    } finally {
      setPendingMood(null)
    }
  }, [blockForSession, notify, pendingMood, selectedMood])

  const adjustSharedCart = useCallback(async (productId: string, delta: number,bundleSelections:readonly MenuBundleUnitSelection[] = []) => {
    const api = apiRef.current
    if (api === null || sharedCart === null) throw new Error('同桌购物车正在同步，请稍后再试。')
    if (sharedCart.guestWritesFrozen) throw new Error('服务人员正在核对本桌点单，暂时只能查看购物车。')
    if (!sharedCart.allowedActions.includes('adjust')) throw new Error('本桌购物车当前不能修改，请刷新后再试。')
    const scope=cartState.current.beginWrite()
    sharedCartInFlight.current=null
    try {
      const cart = await api.adjustSharedCart({
        productId,
        delta,
        expectedGeneration: sharedCart.generation,
        expectedVersion: sharedCart.version,
        ...(bundleSelections.length>0?{ bundleSelections }:{}),
      }, { idempotencyKey: safeIdempotencyKey('guest-shared-cart-adjust') })
      if(!cartState.current.accept(cart,scope))return
      setSharedCart(cart)
      setSharedCartError(null)
    } catch (error) {
      if(!cartState.current.isCurrent(scope))return
      if (error instanceof GuestApiError && error.code === 'SHARED_CART_VERSION_CONFLICT') {
        const refreshed=await loadSharedCart(true)
        if(!cartState.current.isCurrent(scope))return
        throw new Error(refreshed?'同桌购物车已经更新，已为您刷新，请确认后再操作。':'同桌购物车已变化，但刷新失败，请重试同步后再操作。')
      }
      if (blockForSession(error)) throw new Error('桌次已失效，请重新扫码后继续。')
      throw new Error(errorMessage(error, '同桌购物车暂时没有更新，请稍后再试。'))
    }
  }, [blockForSession, loadSharedCart, sharedCart])

  const removeSharedCartLine=useCallback(async (productId:string) => {
    const api=apiRef.current
    if (api===null||sharedCart===null) throw new Error('同桌购物车正在同步，请稍后再试。')
    if (sharedCart.guestWritesFrozen) throw new Error('服务人员正在核对本桌点单，暂时只能查看购物车。')
    if (!sharedCart.allowedActions.includes('remove')) throw new Error('这件商品当前不能移除，请刷新后再试。')
    const scope=cartState.current.beginWrite()
    sharedCartInFlight.current=null
    try {
      const cart=await api.removeSharedCartLine({
        productId,expectedGeneration:sharedCart.generation,expectedVersion:sharedCart.version,
      },{ idempotencyKey:safeIdempotencyKey('guest-shared-cart-remove') })
      if(!cartState.current.accept(cart,scope))return
      setSharedCart(cart);setSharedCartError(null)
    } catch (error) {
      if(!cartState.current.isCurrent(scope))return
      if (error instanceof GuestApiError&&error.code==='SHARED_CART_VERSION_CONFLICT') {
        const refreshed=await loadSharedCart(true)
        if(!cartState.current.isCurrent(scope))return
        throw new Error(refreshed?'同桌购物车已经更新，已为您刷新，请确认后再操作。':'同桌购物车已变化，但刷新失败，请重试同步后再操作。')
      }
      if (blockForSession(error)) throw new Error('桌次已失效，请重新扫码后继续。')
      throw new Error(errorMessage(error,'这件商品暂时没有移除，请稍后再试。'))
    }
  },[blockForSession,loadSharedCart,sharedCart])

  const replaceSharedCartBundleSelection=useCallback(async(
    productId:string,unitIndex:number,bundleSelection:MenuBundleUnitSelection,
  )=>{
    const api=apiRef.current
    if(api===null||sharedCart===null)throw new Error('同桌购物车正在同步，请稍后再试。')
    if(sharedCart.guestWritesFrozen)throw new Error('服务人员正在核对本桌点单，暂时只能查看购物车。')
    if(!sharedCart.allowedActions.includes('replace_selection'))throw new Error('套餐选择当前不能修改，请刷新后再试。')
    const scope=cartState.current.beginWrite()
    sharedCartInFlight.current=null
    try{
      const cart=await api.replaceSharedCartBundleSelection({
        productId,unitIndex,bundleSelection,
        expectedGeneration:sharedCart.generation,expectedVersion:sharedCart.version,
      },{ idempotencyKey:safeIdempotencyKey('guest-shared-cart-choice') })
      if(!cartState.current.accept(cart,scope))return
      setSharedCart(cart);setSharedCartError(null)
    }catch(error){
      if(!cartState.current.isCurrent(scope))return
      if(error instanceof GuestApiError&&error.code==='SHARED_CART_VERSION_CONFLICT'){
        const refreshed=await loadSharedCart(true)
        if(!cartState.current.isCurrent(scope))return
        throw new Error(refreshed?'同桌购物车已经更新，已为您刷新，请确认后再操作。':'同桌购物车已变化，但刷新失败，请重试同步后再操作。')
      }
      if(blockForSession(error))throw new Error('桌次已失效，请重新扫码后继续。')
      throw new Error(errorMessage(error,'套餐选择暂时没有更新，请稍后再试。'))
    }
  },[blockForSession,loadSharedCart,sharedCart])

  const submitOrder = useCallback(async (
    items: MenuCartItem[] | null,
    options: MenuSubmitOptions = { fulfillmentNote: '' },
  ) => {
    const api = apiRef.current
    if (api === null || items?.length === 0 || orderSubmittingRef.current) return
    const recovery = checkoutRecoveryRef.current
    if (!recovery) throw new Error('下单恢复记录无法保存，请重新连接桌位。')
    if (items && !options.confirmedDuplicateOrderId) {
      const duplicate = findRecentDuplicateOrder(tableOrders, items)
      if (duplicate !== null) {
        throw new ApiError(
          `本桌刚点过 ${duplicate.names.join('、')}，请确认是否继续加单。`,
          409,
          'GUEST_ORDER_DUPLICATE_CONFIRMATION_REQUIRED',
          { conflictingOrderId: duplicate.orderId },
        )
      }
    }
    orderSubmittingRef.current = true
    setSubmittingOrder(true)
    haptic(8)
    try {
      let input: GuestCheckoutInput | null = null
      if (items) {
        const common = {
          note: options.fulfillmentNote || null,
          ...(options.confirmedDuplicateOrderId ? { confirmedDuplicateOrderId: options.confirmedDuplicateOrderId } : {}),
        }
        if (cartProtocolVersion === 2) {
          if (!sharedCart) throw new Error('同桌购物车正在同步，请稍后再试。')
          if (!sharedCart.allowedActions.includes('checkout')) throw new Error('购物车中有暂不可结算的商品，请处理或刷新后再结账。')
          input = { protocol: 2, body: {
            ...common, prepayment:sharedCart.prepayment?.mode==='prepaid', expectedGeneration: sharedCart.generation, expectedVersion: sharedCart.version,
            lineNotes: guestCheckoutLineNotes(sharedCart, items),
          } }
        } else input = { protocol: 1, body: { ...common, items } }
      }
      const checkoutScope = cartState.current.beginWrite()
      sharedCartInFlight.current = null
      const result = await recovery.execute(input, intent => {
        setCheckoutIntent(intent)
        return intent.input.protocol === 2
          ? api.checkoutSharedCart(intent.input.body, { idempotencyKey: intent.key })
          : api.submitOrder(intent.input.body, { idempotencyKey: intent.key })
      })
      if (checkoutRecoveryRef.current !== recovery || apiRef.current !== api) return
      if ('sharedCart' in result && result.sharedCart && cartState.current.accept(result.sharedCart as GuestSharedCart, checkoutScope)) {
        setSharedCart(result.sharedCart as GuestSharedCart)
      }
      setCheckoutIntent(null)
      setCheckoutRecoveryError(null)
      if (!items && cartProtocolVersion === 1) {
        clearPersistedCart(cartStorageKey)
        setCheckoutViewRevision(value => value + 1)
      }
      setOrderResult(result)
      setPanel('checkout')
      void loadTableOrders(true)
      // The checkout is already authoritative. Cart refresh must not keep the payment result busy.
      if (cartProtocolVersion === 2) void loadSharedCart(true)
      notify(result.prepaymentSettlement?'预收款抵扣成功，订单已进入出品。':'订单已经送达吧台与收银，请完成付款。', 'success')
      if (result.payment && !result.payment.simulated
        && result.payment.providerAction.status === 'pending'
        && result.payment.providerAction.payload !== null) {
        try {
          await presentOnlinePayment(result.payment.providerAction)
          if(checkoutRecoveryRef.current!==recovery)return
          void loadTableOrders(true)
        } catch (paymentError) {
          if(checkoutRecoveryRef.current!==recovery)return
          if (paymentError instanceof GuestApiError && paymentError.code === 'PAYMENT_CANCELLED') {
            try {
              await api.abandonCheckout(result.order.publicId, {
                idempotencyKey: safeIdempotencyKey(`guest-abandon-${result.order.publicId}`),
              })
              if(checkoutRecoveryRef.current!==recovery)return
              setPanel(null)
              setOrderResult(null)
              await Promise.all([loadTableOrders(true), cartProtocolVersion === 2 ? loadSharedCart(true) : Promise.resolve()])
              notify('本次付款已取消，订单和占用已安全释放；需要时可重新下单。', 'info')
            } catch (abandonError) {
              if(checkoutRecoveryRef.current!==recovery)return
              notify(errorMessage(abandonError, '付款已取消，但释放状态尚未确认，请让收银核对。'), 'error')
            }
          } else {
            notify(errorMessage(paymentError, '订单已建立，付款暂未拉起，可在“本桌历史订单”继续支付。'), 'info')
          }
        }
      }
    } catch (error) {
      if (checkoutRecoveryRef.current !== recovery || apiRef.current !== api) return
      if (recovery.pending()) {
        setCheckoutViewRevision(value => value + 1)
        notify('下单结果尚未确认，请点击“恢复原订单”核对，暂不重新下单。', 'info')
      }
      if (error instanceof GuestApiError
        && (error.code === 'GUEST_ORDER_DUPLICATE_CONFIRMATION_REQUIRED'
          || error.code === 'SHARED_CART_VERSION_CONFLICT')) {
        if (error.code === 'SHARED_CART_VERSION_CONFLICT') await loadSharedCart(true)
        throw new ApiError(error.message, error.status ?? 409, error.code, error.details)
      }
      if (blockForSession(error)) {
        throw new ApiError('原下单记录已保留，重新连接后请恢复核对订单。', 401, 'GUEST_SESSION_RECONNECT_REQUIRED')
      }
      throw error
    } finally {
      if (checkoutRecoveryRef.current === recovery) {
        orderSubmittingRef.current = false
        setSubmittingOrder(false)
        try { setCheckoutIntent(recovery.pending()) }
        catch { setCheckoutRecoveryError('原下单记录暂时无法读取，请联系服务员核对。') }
      }
    }
  }, [blockForSession, cartStorageKey, cartProtocolVersion, loadSharedCart, loadTableOrders, notify, sharedCart, tableOrders])

  if (phase !== 'ready') {
    return <GuestGate
      reason={gateReason}
      message={gateMessage}
      table={table}
      refreshing={gateRefreshing}
      onRetry={() => void connectTable(phase === 'waiting')}
    />
  }

  const api=apiRef.current
  return (
    <main className="guest-app guest-app-restored-menu" data-testid="normalized-guest-app">
      <h1 className="guest-page-title">M-BOX {table?.displayName ?? table?.code} 桌边点单</h1>
      {sharedCart?.prepayment&&api?.prepayTable&&api?.queryPrepayment&&api?.revokeTablePrepayment?<GuestPrepaymentPanel key={cartStorageKey} scope={cartStorageKey??'unbound'} summary={sharedCart.prepayment} prepay={(amount,key)=>api.prepayTable!(amount,{idempotencyKey:key})} query={id=>api.queryPrepayment!(id)} revoke={id=>api.revokeTablePrepayment!(id)} present={presentOnlinePayment} refresh={()=>loadSharedCart(true)}/>:sharedCart?.minimumSpend?.message&&<p role="status">{sharedCart.minimumSpend.message}</p>}
      <header className="guest-header">
        <div className="guest-brand"><span>M</span><div><strong>M-BOX</strong><small>SUPERHIGH CULTURE · LIVEHOUSE</small></div></div>
        <button type="button" className="guest-table" onClick={() => { setPanel('orders'); void loadTableOrders() }}>
          <small>{tableOrdersLoaded?`历史已下单 · ${tableOrders.reduce((sum, order) => sum + order.items.reduce((count, item) => count + item.quantity, 0), 0)}件`:'查看历史已下单'}</small>
          <strong>{table?.displayName ?? table?.code}</strong>
        </button>
      </header>

      <GuestPerformanceCard
        performance={performance}
        loading={performanceLoading}
        error={performanceError}
        onRetry={() => void loadPerformance()}
      />

      {serviceIntent !== null && <div className="guest-inline-error" role="status">
        <AlertCircle /><span>有一条{serviceIntent.input.requestType === 'complaint' ? '投诉' : '服务'}请求待确认{serviceIntent.input.detail ? `：${serviceIntent.input.detail}` : ''}。{serviceIntent.retryAt ? '尚未受理，请稍后恢复原请求。' : '请恢复原请求确认结果。'}</span>
        <button type="button" disabled={pendingService !== null} onClick={() => void requestService(null, null)}>恢复本次请求</button>
      </div>}
      {serviceRecoveryError !== null && <div className="guest-inline-error" role="alert">{serviceRecoveryError}</div>}
      <section className="guest-service-strip" aria-label="桌边服务">
        <button type="button" disabled={pendingService !== null || serviceIntent !== null || serviceRecoveryError !== null} onClick={() => void requestService('call_staff', null)}>
          {pendingService === 'call_staff' ? <LoaderCircle className="is-spinning" /> : <Bell />}<span>呼叫服务员</span>
        </button>
        <button type="button" disabled={pendingService !== null || serviceIntent !== null || serviceRecoveryError !== null} onClick={() => { setServiceDetail(''); setPanel('complaint') }}>
          <MessageCircleWarning /><span>投诉 / 不满意</span>
        </button>
        <button type="button" disabled={pendingService !== null || serviceIntent !== null || serviceRecoveryError !== null} onClick={() => { setServiceDetail(''); setPanel('custom') }}>
          <Send /><span>个性需求</span>
        </button>
      </section>

      {(checkoutIntent !== null || checkoutRecoveryError !== null) && <div className="guest-inline-error" role="status" data-testid="guest-checkout-recovery">
        <AlertCircle /><span>{checkoutRecoveryError ?? '有一笔下单结果待确认，请先恢复原订单，再继续点单。'}</span>
        {checkoutIntent !== null && <button type="button" disabled={submittingOrder} onClick={() => void submitOrder(null).catch(error => notify(error instanceof Error ? error.message : '原订单暂未恢复，请稍后重试。', 'error'))}>恢复原订单</button>}
      </div>}
      {menuError !== null && <div className="guest-inline-error" role="alert"><AlertCircle /><span>{menuError}</span><button type="button" onClick={() => void loadMenu()}>重试</button></div>}
      {menuLoading || (cartProtocolVersion === 2 && sharedCart === null) ? <div className="guest-menu-loading"><LoaderCircle className="is-spinning" /> {sharedCartError ?? (cartProtocolVersion === 2 ? '正在同步同桌购物车' : '正在准备菜单')}{sharedCartError !== null && <button type="button" onClick={() => void loadSharedCart()}>重试</button>}</div> : (
        <MenuOrderingWorkspace
          renderGuestTools={tools => (
            <section className={`guest-mood${moodExpanded ? ' is-expanded' : ''}`} aria-labelledby="guest-mood-title">
              <button className="guest-mood-toggle" type="button" aria-expanded={moodExpanded} onClick={() => setMoodExpanded((value) => !value)}>
                <span><strong id="guest-mood-title">选酒助手 · 记录今晚心情</strong></span>
                <span>{selectedMood === null ? (moodExpanded ? '收起' : '展开') : `已选：${moods.find((item) => item.code === selectedMood)?.label ?? '已记录'}`}</span>
                <ChevronRight aria-hidden="true" />
              </button>
              {moodExpanded && tools}
              {moodExpanded && <div className={selectedMood === null ? 'guest-mood-options' : 'guest-mood-options has-selection'}>
                {moods.map((mood) => <button
                  type="button"
                  key={mood.code}
                  className={selectedMood === mood.code ? 'is-selected' : ''}
                  aria-pressed={selectedMood === mood.code}
                  aria-label={`心情：${mood.label}`}
                  onClick={() => void selectMood(mood.code)}
                ><img src={`/brand/moods-v2/${mood.asset}.webp`} alt="" aria-hidden="true" decoding="async" /><small>{mood.label}</small></button>)}
              </div>}
            </section>
          )}
          confirmRepeatedQuantities
          key={`${cartStorageKey ?? "shared"}:${checkoutViewRevision}`}
          products={menuProducts}
          tableLabel={table?.displayName ?? table?.code ?? ''}
          submitLabel={sharedCart?.prepayment?"确认抵扣预收款并下单":"确认订单并微信支付"}
          submitHint={cartProtocolVersion === 2 ? '本桌共同可见，任何人的改动都会同步到这里。' : '这里只提交本次购物车；历史订单不会重复提交。'}
          busy={submittingOrder}
          orderSafety={guestOrderSafety}
          compactCart
          deemphasizeCollapsedTotal
          guestSalesMode
          partySize={partySize}
          recommendationScene={recommendationScene}
          cartStorageKey={cartStorageKey}
          {...(cartProtocolVersion === 2 ? {
            cart: sharedCartItems,
            cartUnitAmountMinors: sharedCartUnitAmountMinors,
            cartBundleSelections:sharedCartBundleSelections,
            cartTotalAmountMinor: sharedCart?.totalAmountMinor,
            onCartAdjust: adjustSharedCart,
            onCartReplaceBundleSelection:replaceSharedCartBundleSelection,
            onCartRemove:removeSharedCartLine,
          } : {})}
          cartReadOnly={checkoutIntent !== null || checkoutRecoveryError !== null || (sharedCart?.guestWritesFrozen ?? false)}
          cartReadOnlyMessage={checkoutIntent !== null || checkoutRecoveryError !== null ? '请先恢复原订单核对结果，再继续点单。' : '服务人员正在核对本桌点单，暂时只能查看购物车；完成后会恢复修改。'}
          submitDisabled={checkoutIntent !== null || checkoutRecoveryError !== null || cartProtocolVersion === 2 && (
            sharedCart === null || !sharedCart.allowedActions.includes('checkout')
          )}
          onSubmit={submitOrder}
        />
      )}

      {panel !== null && <GuestPanel title={panelTitle(panel)} onClose={() => panel !== 'checkout' && setPanel(null)} dismissible={panel !== 'checkout'}>
        {panel === 'orders' && <TableOrdersPanel orders={tableOrders} loaded={tableOrdersLoaded} loading={tableOrdersLoading} onRefresh={() => void loadTableOrders()} onPay={(orderId) => void payTableOrder(orderId)} />}
        {(panel === 'complaint' || panel === 'custom') && <ServicePanel
          kind={panel}
          detail={serviceDetail}
          pending={pendingService !== null || serviceIntent !== null || serviceRecoveryError !== null}
          onDetailChange={setServiceDetail}
          onSubmit={() => void requestService(panel, serviceDetail.trim() || null)}
        />}
        {panel === 'checkout' && orderResult !== null && <CheckoutPanel
          result={orderResult}
          busy={submittingOrder||paymentBusyIds.includes(orderResult.order.publicId)}
          tableOrder={tableOrders.find((order) => order.publicId === orderResult.order.publicId) ?? null}
          onRetryPayment={() => void payTableOrder(orderResult.order.publicId)}
          onClose={() => setPanel(null)}
        />}
      </GuestPanel>}

      {toast !== null && <div className={`guest-toast is-${toast.tone}`} role="status"><Check />{toast.message}</div>}
    </main>
  )
}

function GuestPerformanceCard({
  performance,
  loading,
  error,
  onRetry,
}: {
  performance: GuestDailyPerformanceView | null
  loading: boolean
  error: string | null
  onRetry: () => void
}) {
  if (performance === null && loading) {
    return <section className="guest-performance-card is-loading" aria-label="正在加载今晚演出">
      <LoaderCircle className="is-spinning" aria-hidden="true" />
      <span><strong>正在同步今晚演出</strong><small>菜单仍可正常浏览</small></span>
    </section>
  }
  if (performance === null && error !== null) {
    return <section className="guest-performance-card is-error" aria-label="演出信息暂时未更新">
      <Music2 aria-hidden="true" />
      <span><strong>演出信息暂未更新</strong><small>{error}</small></span>
      <button type="button" onClick={onRetry}>重试</button>
    </section>
  }
  if (performance === null || performance.schedules.length === 0) {
    return <section className="guest-performance-card is-empty" aria-label="今晚演出">
      <Music2 aria-hidden="true" />
      <span>今晚暂无演出</span>
    </section>
  }

  const featured = performance.current ?? performance.next ?? performance.schedules.at(-1)!
  const stateLabel = performance.current !== null
    ? 'LIVE · 正在演出'
    : performance.next !== null
      ? 'UP NEXT · 即将开始'
      : 'TONIGHT · 今晚演出'
  return <section className={`guest-performance-card is-${performance.phase}`} aria-labelledby="guest-performance-title">
    {featured.performerProfile.imageUrl === undefined
      ? <span className="guest-performance-cover"><Music2 aria-hidden="true" /></span>
      : <img className="guest-performance-cover" src={featured.performerProfile.imageUrl} alt="" decoding="async" />}
    <span className="guest-performance-copy">
      <small>{stateLabel}</small>
      <strong id="guest-performance-title">{featured.performerStageName}</strong>
      <span><Clock3 aria-hidden="true" />{formatShanghaiClock(featured.startsAt)}–{formatShanghaiClock(featured.endsAt)}</span>
    </span>
    {performance.next !== null && performance.current !== null && <span className="guest-performance-next">
      <small>下一场</small><strong>{performance.next.performerStageName}</strong><span>{formatShanghaiClock(performance.next.startsAt)}</span>
    </span>}
  </section>
}

function formatShanghaiClock(value: string): string {
  try { return formatChinaTime(value) } catch { return '时间待核对' }
}

function findRecentDuplicateOrder(
  orders: readonly GuestTableOrder[],
  items: readonly { productId: string; quantity: number }[],
): { orderId: string; names: string[] } | null {
  const cutoff = Date.now() - guestOrderSafety.duplicateWindowSeconds * 1_000
  const requested = basketFingerprint(items)
  for (const order of orders) {
    if (parseInstant(order.createdAt) < cutoff) continue
    const activeItems = order.items.filter((item) => item.status !== 'cancelled')
    const ordered = basketFingerprint(activeItems)
    if (ordered !== requested) continue
    return { orderId: order.publicId, names: [...new Set(activeItems.map((item) => item.name))] }
  }
  return null
}

function basketFingerprint(items: readonly { productId: string; quantity: number }[]): string {
  const quantities = new Map<string, number>()
  for (const item of items) quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity)
  return [...quantities].sort(([left], [right]) => left.localeCompare(right))
    .map(([productId, quantity]) => `${productId}:${quantity}`).join('|')
}

export function GuestGate({ reason, message, table, refreshing, onRetry }: {
  reason: GuestGateReason
  message: string
  table: GuestSessionView['table'] | null
  refreshing: boolean
  onRetry: () => void
}) {
  const content = guestGatePresentation(reason, table, message)
  const Icon = reason === 'connecting' ? LoaderCircle
    : reason === 'waiting' ? CheckCircle2
      : (reason === 'scan_required' || reason === 'browse_menu') ? ScanLine
        : reason === 'temporary_failure' ? WifiOff
          : reason === 'session_ended' ? Store
            : AlertCircle

  return <main className="guest-gate">
    <header className="guest-gate-header">
      <div className="guest-brand"><span>M</span><div><strong>M-BOX</strong><small>SUPERHIGH CULTURE · LIVEHOUSE</small></div></div>
      <span className="guest-gate-service"><Store />桌边服务</span>
    </header>
    <section className={`is-${reason}`} role={content.alert ? 'alert' : 'status'} aria-live="polite">
      <div className="guest-gate-kicker"><span />{content.kicker}</div>
      <span className="guest-gate-icon"><Icon className={reason === 'connecting' ? 'is-spinning' : ''} /></span>
      <h1>{content.title}</h1>
      <p>{content.description}</p>
      {reason === 'waiting' && <div className="guest-gate-progress" aria-label="桌位连接进度">
        <span className="is-done"><Check />桌位已识别</span><i />
        <span className="is-current"><LoaderCircle className="is-spinning" />等待开台</span><i />
        <span><Store />进入菜单</span>
      </div>}
      {reason === 'browse_menu' && <a className="guest-browse-menu" href="https://www.shmbox.com/zh/menu/">先看菜单 <span aria-hidden="true">›</span></a>}
      {content.note !== null && <div className="guest-gate-note">{content.note}</div>}
      {content.action !== null && <button type="button" onClick={onRetry} disabled={refreshing}>
        <RefreshCw className={refreshing ? 'is-spinning' : ''} />{refreshing ? '正在更新' : content.action}
      </button>}
    </section>
    <footer><span />M-BOX 服务在线</footer>
  </main>
}

function classifyGateError(error: unknown): GuestGateReason {
  if (!(error instanceof GuestApiError)) return 'temporary_failure'
  if (error.code.includes('ENDED')) return 'session_ended'
  if (error.status === 401 || error.status === 404 || error.code.includes('QR_')) return 'scan_required'
  return 'temporary_failure'
}

function GuestPanel({ title, dismissible, onClose, children }: { title: string; dismissible: boolean; onClose: () => void; children: React.ReactNode }) {
  return <div className="guest-panel-backdrop" role="presentation" onMouseDown={(event) => { if (dismissible && event.target === event.currentTarget) onClose() }}>
    <section className="guest-panel" role="dialog" aria-modal="true" aria-label={title}>
      <header><h2>{title}</h2>{dismissible && <button type="button" aria-label="关闭" onClick={onClose}><X /></button>}</header>
      {children}
    </section>
  </div>
}

export function TableOrdersPanel({ orders, loaded, loading, onRefresh, onPay }: { orders: GuestTableOrder[]; loaded: boolean; loading: boolean; onRefresh: () => void; onPay: (orderPublicId: string) => void }) {
  return <div className="guest-table-orders">
    <div className="guest-table-orders-toolbar"><span>{!loaded ? loading ? '正在读取历史订单…' : '历史订单尚未读取，请刷新核对' : orders.length === 0 ? '还没有已确认的订单' : `共 ${orders.length} 轮`}</span><button type="button" onClick={onRefresh} disabled={loading}><RefreshCw className={loading ? 'is-spinning' : ''} />刷新</button></div>
    {orders.map((order) => <article key={order.publicId} data-testid={`guest-table-order-${order.publicId}`}>
      <header><strong>{`本桌第 ${order.round} 轮 · ${orderSourceCopy(order)}`}</strong><span>{orderStatusCopy(order)}</span></header>
      <div>{order.items.map((item, index) => <div key={item.id ?? `${item.productId}:${index}`}><p><span>{item.name} × {item.quantity}</span><small>{item.progressText || itemStatusCopy(item.status)}</small></p>
        {item.components?.map((component, componentIndex) => <p key={componentIndex}><span>{component.name} × {component.quantity}</span><small>{component.progressText}</small></p>)}
      </div>)}</div>
      {(order.receivableIncreaseMinor ?? 0)>0&&<small>套餐按单点价补差：{formatMoney(order.receivableIncreaseMinor!,order.currency)}</small>}
      {(order.receivableReductionMinor ?? 0) > 0 && <small>退菜减额：{formatMoney(order.receivableReductionMinor!, order.currency)}</small>}
      {order.payableAmountMinor > 0 && order.paymentAccess === 'available' && <button type="button" className="guest-primary guest-order-pay" onClick={() => onPay(order.publicId)}>
        微信支付 {formatMoney(order.payableAmountMinor, order.currency)}
      </button>}
      {order.paymentAccess !== 'available' && order.paymentAccess !== 'not_required' && <small className="guest-order-payment-state">{order.settlementReviewRequired ? '商品停止金额待员工核对，暂不发起本单付款。' : paymentAccessCopy(order.paymentAccess)}</small>}
    </article>)}
  </div>
}

function orderStatusCopy(order: GuestTableOrder): string {
  if (order.paymentAccess === 'not_required' && (order.receivableReductionMinor ?? 0) > 0 && order.paymentStatus === 'unpaid') return '无需再付款'
  if (order.paymentAccess === 'staff_collecting') return '员工收款中'
  if (order.paymentAccess === 'payment_in_progress') return '付款进行中'
  if (order.paymentAccess === 'status_review') return '等待收银核对'
  if (order.paymentAccess === 'available' && order.payableAmountMinor > 0) return '等待付款'
  if (order.paymentStatus === 'unpaid' || order.paymentStatus === 'pending' || order.paymentStatus === 'partially_paid') return '等待付款'
  if (order.paymentStatus === 'refunded') return '已退款'
  if (order.tableServiceEnded) return '已收台'
  if (order.status === 'completed') return '已完成'
  if (!order.items.length) return '出品状态待确认'
  if (order.items.every(item=>item.status==='cancelled')) return '已取消'
  return order.items.every((item) => item.status === 'delivered' || item.status === 'cancelled') ? '已送齐' : '准备中'
}

function orderSourceCopy(order: GuestTableOrder): string {
  return order.sourceText.trim() || '点单来源待确认'
}

function paymentAccessCopy(access: GuestTableOrder['paymentAccess']): string {
  if (access === 'staff_collecting') return '员工正在扫描付款码，请勿重复支付。'
  if (access === 'payment_in_progress') return '同桌已有付款正在进行，请勿重复发起。'
  return '付款状态需要收银核对，请勿重复支付。'
}

function itemStatusCopy(status: GuestTableOrder['items'][number]['status']): string {
  if (status === 'delivered') return '已送达'
  if (status === 'ready') return '待送达'
  if (status === 'cancelled') return '已取消'
  if (status === 'preparing' || status === 'accepted') return '制作中'
  return '已下单'
}

function ServicePanel({ kind, detail, pending, onDetailChange, onSubmit }: {
  kind: 'complaint' | 'custom'
  detail: string
  pending: boolean
  onDetailChange: (value: string) => void
  onSubmit: () => void
}) {
  const custom = kind === 'custom'
  return <div className="guest-service-panel">
    <p>{custom ? '告诉我们您现在需要什么，伙伴会尽快到桌确认。' : '这里会直接提醒值班经理，我们会当场了解并处理。'}</p>
    <label><span>{custom ? '补充说明' : '哪里没有照顾好您'}</span><textarea autoFocus maxLength={500} value={detail} onChange={(event) => onDetailChange(event.target.value)} placeholder={custom ? '例如：需要两杯温水' : '简单说说情况，方便我们马上处理'} /></label>
    <button type="button" className="guest-primary" disabled={pending || (custom && detail.trim().length < 2)} onClick={onSubmit}>
      {pending ? <><LoaderCircle className="is-spinning" />正在送达</> : <><Send />提交给现场伙伴</>}
    </button>
  </div>
}

export function CheckoutPanel({ result, tableOrder, onRetryPayment, onClose, busy=false }: {
  busy?:boolean
  result: GuestOrderResult
  tableOrder: GuestTableOrder | null
  onRetryPayment: () => void
  onClose: () => void
}) {
  const paymentCopy = paymentStatusCopy(result, tableOrder)
  const canPay=result.payment!==null&&!result.payment.simulated && (tableOrder
    ? ['unpaid','pending','partially_paid'].includes(tableOrder.paymentStatus)&&['available','payment_in_progress'].includes(tableOrder.paymentAccess)
    : result.payment.status!=='paid'&&['pending','failed'].includes(result.payment.providerAction.status))
  return <div className="guest-checkout-result">
    <span className="guest-checkout-icon"><Check /></span><small>订单 {shortPublicReference(result.order.publicId)}</small><h3>{paymentCopy.title}</h3><p>{paymentCopy.detail}</p>
    <small>付款状态每 2 秒自动核对，以支付通道和本桌账单为准</small>
    {result.order.attentionRequired && <div className="guest-attention">{result.order.kdsNotice ?? '备注已保存，付款成功后同步给出品和配送人员'}</div>}
    <div className="guest-checkout-amount"><span>本次应付</span><strong>{formatMoney(tableOrder?.payableAmountMinor ?? result.settlement.payableAmountMinor, result.settlement.currency)}</strong></div>
    {canPay && <button type="button" className="guest-primary" disabled={busy} onClick={onRetryPayment}>
      {busy?'正在核对付款…':result.payment?.providerAction.status==='failed'?'重新发起付款':'继续微信支付'}
    </button>}
    <button type="button" className="guest-secondary" onClick={onClose}>返回菜单</button>
  </div>
}

async function presentOnlinePayment(action: OnlinePaymentAction): Promise<void> {
  if (action.status !== 'pending') {
    throw new GuestApiError('当前付款状态需要先核对，请勿重复支付。', 'http', 409, 'PAYMENT_STATUS_REVIEW_REQUIRED')
  }
  if (action.presentation === 'qr') {
    const paymentUrl = typeof action.payload?.qrCodeUrl === 'string' ? action.payload.qrCodeUrl : ''
    if (!/^https:\/\//i.test(paymentUrl)) {
      throw new GuestApiError('付款入口暂时没有准备好，请稍后再试。', 'invalid_response', 409, 'PAYMENT_URL_UNAVAILABLE')
    }
    window.location.assign(paymentUrl)
    return
  }
  if (action.presentation !== 'jsapi' || action.payload === null) return
  const bridge = (window as typeof window & { WeixinJSBridge?: { invoke(name: string, params: Record<string, unknown>, callback: (result: { err_msg?: string }) => void): void } }).WeixinJSBridge
  if (bridge === undefined) throw new GuestApiError('请在微信内打开后付款，或选择扫码支付。', 'invalid_response', 409, 'WECHAT_BRIDGE_UNAVAILABLE')
  const params = action.payload
  await new Promise<void>((resolve, reject) => {
    bridge.invoke('getBrandWCPayRequest', params, (result) => {
      if (result.err_msg === 'get_brand_wcpay_request:ok') resolve()
      else if (result.err_msg === 'get_brand_wcpay_request:cancel') reject(new GuestApiError('付款已取消，订单仍为待付款。', 'http', 409, 'PAYMENT_CANCELLED'))
      else reject(new GuestApiError('微信支付没有完成，请勿重复下单。', 'http', 409, 'PAYMENT_NOT_COMPLETED'))
    })
  })
}

export function paymentStatusCopy(result: GuestOrderResult, tableOrder: GuestTableOrder | null): { title: string; detail: string } {
  if (tableOrder?.paymentStatus === 'refunded') return { title: '本单款项已退款', detail: '请查看原付款渠道的退款记录，无需再次付款。' }
  if (tableOrder?.paymentStatus === 'partially_refunded') return { title: '本单部分款项已退款', detail: '退款情况以本桌账单和原付款渠道记录为准，请勿重复付款。' }
  if (tableOrder?.paymentAccess === 'not_required' && tableOrder.paymentStatus === 'unpaid') return { title: '本单无需付款', detail: '当前账单已不需要付款，请查看本桌订单的处理记录。' }
  if (tableOrder?.paymentStatus === 'paid') return { title: '支付已经完成', detail: '吧台与收银已经收到付款状态。' }
  if (tableOrder?.paymentAccess === 'status_review') return { title: '订单已建立，付款状态待核对', detail: '系统正在向支付机构核对结果，请勿重复付款。' }
  if(result.prepaymentSettlement&&result.payment===null)return{title:'预收款抵扣成功',detail:'本单已从本桌预收款抵扣，订单已进入出品，无需再付款。'}
  if(!result.payment)return{title:'付款状态待核对',detail:'请查看本桌账单'}
  if (result.payment.providerAction.status === 'resolved') {
    if (result.payment.simulated) return { title: '测试订单已恢复', detail: '这是测试付款记录，未产生真实收款；请查看本桌订单的最新状态。' }
    const status = result.payment.providerAction.terminalPaymentStatus
    return status === 'succeeded'
      ? { title: '已找回原付款记录', detail: '原付款已经成功。请查看本桌订单的最新状态，无需重复支付。' }
      : { title: '已找回原订单', detail: status === 'refunded' || status === 'partially_refunded'
        ? '原付款已有退款记录，请查看本桌订单明细。'
        : '原付款已经结束，请查看本桌订单的最新状态后再操作。' }
  }
  if (result.payment.status === 'paid') return { title: '支付已经完成', detail: '吧台与收银已经收到付款状态。' }
  if (result.payment.simulated) return { title: '测试订单已建立', detail: '当前是测试支付，仍待人工测试确认，没有产生真实收款。' }
  if (result.payment.providerAction.status === 'failed') return { title: '订单已建立，付款尚未发起', detail: '支付机构刚才没有受理，可在本桌订单中重新发起，不需要重复下单。' }
  if (result.payment.providerAction.status === 'unknown') return { title: '订单已建立，付款状态待核对', detail: '请先让收银核对支付结果，避免重复付款。' }
  if (result.payment.providerAction.payload === null) return { title: '订单已建立，正在准备付款', detail: '本桌订单已经同步，请稍后从“本桌历史订单”继续。' }
  if (result.payment.mode === 'wechat_jsapi') return { title: '订单已建立，等待微信支付', detail: '支付状态以微信支付通道返回结果为准，请勿重复下单。' }
  return { title: '订单已建立，等待扫码支付', detail: '支付二维码仍待支付通道返回，请勿重复下单。' }
}

function panelTitle(panel: Exclude<Panel, null>): string {
  if (panel === 'orders') return '本桌历史订单'
  if (panel === 'complaint') return '我们想马上处理好'
  if (panel === 'custom') return '告诉我们您的需要'
  return '订单与支付状态'
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof GuestApiError ? error.message : fallback
}

function haptic(duration: number): void {
  if (typeof navigator === 'undefined' || !('vibrate' in navigator)) return
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  navigator.vibrate(duration)
}
