import { TableServiceLauncher, TableServiceDirectory } from './staff-actions/TableServicePanel'
import {StaffReservationNotice} from './staff-actions/StaffReservationNotice'
import { StaffPrintAlertNotice } from './StaffPrintAlertNotice'
import {StaffReadyNotice} from './staff-actions/StaffReadyNotice'
import {threeScreenMode,pickupOnlyEntry} from './staff-actions/three-screen-route'
import { ownerDashboardEntry } from './staff-navigation-model'
import { StaffObjectFocus } from './StaffObjectFocus'
import { StaffViewStateProvider, StaffRouteRestoration } from './staff-view-state'
import { StaffMemberNavigation } from './StaffMemberNavigation'
import { reconcileStaffAuth } from './staff-auth-update'
import { STAFF_SESSION_CHANGE_KEY } from '../shared/staff-session-binding'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, ChevronDown, Ellipsis, House, KeyRound, LoaderCircle, LogOut, Repeat2, ShieldCheck, UserRound, X } from 'lucide-react'
import { NormalizedApiClient, NormalizedApiError, type StaffAuthView } from '../normalized-api'
import type { StaffBootstrapView } from '../shared/normalized-contracts'
import type { BusinessDayNavigationContext } from '../shared/business-day-closure-contracts'
import { NormalizedStaffWorkspace, StaffBottomNavigation } from './NormalizedStaffWorkspace'
import type { StaffActionsTab } from './staff-actions/types'
import { normalizedStaffNavigationCode, normalizedStaffRoute, type NormalizedStaffRoute } from './normalized-staff-routes'
import { bootstrapForAuthenticatedStaff, staffWorkspaceIdentityKey } from './staff-workspace-identity'
import { clearDeviceLease, getOrCreateDeviceKey, hasUsableDeviceLease, saveDeviceLease } from './staff-device'
import staffLogo from './assets/mbox-logo-badge.png'
import './normalized-staff-login.css'
import './staff-form-layout.css'

const StaffActionsPanel = lazy(() => import('./staff-actions').then((module) => ({
  default: module.StaffActionsPanel,
})))
const StaffModulePanel = lazy(() => import('./StaffModulePanel').then((module) => ({
  default: module.StaffModulePanel,
})))
const MemberAccountPage = lazy(() => import('./MemberAccountPage').then(module => ({ default: module.MemberAccountPage })))
const OperatingDashboardPage = lazy(() => import('./OperatingDashboardPanel').then(module => ({ default: module.OperatingDashboardPage })))
const ThreeScreenWorkspace=lazy(()=>import('./staff-actions/ThreeScreenWorkspace').then(module=>({default:module.ThreeScreenWorkspace})))
const StaffScanPanel=lazy(()=>import('./staff-actions/StaffScanPanel').then(module=>({default:module.StaffScanPanel})))

type StaffEntry = Awaited<ReturnType<NormalizedApiClient['getStaffEntry']>>

export function NormalizedStaffApp({ api: suppliedApi, initialEntry }: {
  api?: NormalizedApiClient
  initialEntry?: Promise<PromiseSettledResult<StaffEntry>>
}) {
  const api = useMemo(() => suppliedApi ?? new NormalizedApiClient(), [suppliedApi])
  const [auth, setAuth] = useState<StaffAuthView | null>(null)
  const [serviceHistorySessionId, setServiceHistorySessionId] = useState<string | null>(null)
  const [actionBar, setActionBar] = useState<HTMLDivElement | null>(null)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [printToolsHost, setPrintToolsHost] = useState<HTMLDivElement | null>(null)
  const [phase, setPhase] = useState<'checking' | 'credential' | 'login' | 'ready'>('checking')
  const [message, setMessage] = useState<string | null>(null)
  const [initialBootstrap, setInitialBootstrap] = useState<StaffBootstrapView | null>(null)
  const [staffLocation, setStaffLocation] = useState(() => window.location.pathname + window.location.search + window.location.hash)
  const staffRoute = normalizedStaffRoute(new URL(staffLocation, window.location.origin).pathname, new URL(staffLocation, window.location.origin).hash)
  const locationUrl=new URL(staffLocation,window.location.origin)
  const dedicatedScreen=threeScreenMode(locationUrl.pathname,locationUrl.search)??pickupOnlyEntry(locationUrl.pathname,locationUrl.search,auth?.permissions??[])
  const [navigationError, setNavigationError] = useState<string | null>(null)
  const [navigationAttempt, setNavigationAttempt] = useState(0)
  const defaultEntryChecked = useRef<string | null>(null)
  const [staffNavigation, setStaffNavigation] = useState<StaffBootstrapView['navigation'] | null>(null)
  const loginRequired = useCallback(() => {
    setAuth(null); setStaffNavigation(null); setInitialBootstrap(null); setPhase('login')
  }, [])
  const authenticatedSessionId = auth?.session.id ?? null
  const authenticatedEmployeeId = auth?.employee.id ?? null
  useEffect(() => { setToolsOpen(false) }, [authenticatedSessionId, staffLocation])
  const rememberStaffNavigation = useCallback((bootstrap: StaffBootstrapView) => {
    if (bootstrap.staff.id !== authenticatedEmployeeId) return
    setInitialBootstrap(bootstrap)
    setStaffNavigation(bootstrap.navigation)
  }, [authenticatedEmployeeId])

  const checkSession = useCallback(async () => {
    setPhase('checking')
    try {
      const entry = await initialEntry
      if (entry?.status === 'rejected') throw entry.reason
      const [session, bootstrapResult] = entry?.value ?? await api.getStaffEntry()
      const bootstrap = bootstrapForAuthenticatedStaff(bootstrapResult?.data ?? null, session)
      setAuth(session)
      setInitialBootstrap(bootstrap)
      if (bootstrap !== null) {
        setStaffNavigation(bootstrap.navigation)
      } else {
        setStaffNavigation(null)
      }
      setPhase('ready')
    } catch (error) {
      setAuth(null)
      setPhase(hasUsableDeviceLease() ? 'login' : 'credential')
      if (!(error instanceof NormalizedApiError && error.recovery === 'login')) {
        setMessage(displayError(error, '暂时没有连上门店系统，请重试'))
      }
    }
  }, [api, initialEntry])

  useEffect(() => { void checkSession() }, [checkSession])
  useEffect(() => {
    if (authenticatedSessionId === null) return
    const changed = (event: StorageEvent) => {
      if (event.key !== STAFF_SESSION_CHANGE_KEY || event.newValue === null) return
      try {
        const value: unknown = JSON.parse(event.newValue)
        if (typeof value !== 'object' || value === null || !('sessionId' in value) || value.sessionId === authenticatedSessionId) return
        setAuth(null); setStaffNavigation(null); setInitialBootstrap(null)
        setMessage('其他页面已切换员工，请重新登录后继续'); setPhase('login')
      } catch { /* Invalid notifications do not change authentication. */ }
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [authenticatedSessionId])
  useEffect(() => {
    if (phase !== 'ready' || authenticatedSessionId === null) return
    let stopped = false
    let inFlight = false
    const heartbeat = async () => {
      if (stopped || inFlight) return
      inFlight = true
      try {
        const next = await api.heartbeatStaff()
        if (!stopped) {
          setAuth(previous => reconcileStaffAuth(previous, next))
          if (next.navigation !== undefined) setStaffNavigation(next.navigation)
        }
      } catch (error) {
        if (!stopped && error instanceof NormalizedApiError && error.recovery === 'login') {
          setAuth(null)
          setStaffNavigation(null)
          setInitialBootstrap(null)
          setMessage('登录状态已结束，请重新登录')
          setPhase('login')
        }
      } finally {
        inFlight = false
      }
    }
    const resume = () => {
      if (document.visibilityState === 'visible') void heartbeat()
    }
    const timer = globalThis.setInterval(() => void heartbeat(), 45_000)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    void heartbeat()
    return () => {
      stopped = true
      globalThis.clearInterval(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
    }
  }, [api, authenticatedSessionId, phase])
  useEffect(() => {
    const syncRoute = () => { window.dispatchEvent(new Event('mbox:before-staff-navigation')); setStaffLocation(window.location.pathname + window.location.search + window.location.hash) }
    window.addEventListener('popstate', syncRoute)
    return () => window.removeEventListener('popstate', syncRoute)
  }, [])
  useEffect(() => {
    if (phase !== 'ready' || authenticatedEmployeeId === null || staffRoute === null || staffNavigation !== null) return
    const controller = new AbortController()
    setNavigationError(null)
    void api.getStaffBootstrap({ signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      if (result.data !== null && result.data.staff.id === authenticatedEmployeeId) {
        setInitialBootstrap(result.data); setStaffNavigation(result.data.navigation)
      }
      else setNavigationError('工作台资料暂未读到，请重新读取')
    }).catch((error) => {
      if (controller.signal.aborted) return
      setNavigationError(displayError(error, '工作台资料读取失败，请重试'))
      if (error instanceof NormalizedApiError && error.recovery === 'login') {
        setAuth(null)
        setPhase('login')
      }
    })
    return () => controller.abort()
  }, [api, authenticatedEmployeeId, authenticatedSessionId, phase, staffNavigation, staffRoute, navigationAttempt])

  useEffect(() => {
    if (phase !== 'ready' || !auth || staffNavigation === null || defaultEntryChecked.current === auth.session.id) return
    defaultEntryChecked.current = auth.session.id
    const target = ownerDashboardEntry({ location: staffLocation, hash: window.location.hash, roleCodes: auth.employee.roleCodes,
      permissions: auth.permissions, navigation: staffNavigation, returningInSession: window.history.state?.staffSession === auth.session.id })
    if (target) {
      window.history.replaceState({ staffSession: auth.session.id }, '', target)
      setStaffLocation(target)
    }
  }, [auth, phase, staffNavigation, staffLocation])

  if (phase === 'checking') return <StaffGateLoading />
  if (phase === 'credential') {
    return <DeviceCredentialForm api={api} onReady={() => { setMessage(null); setPhase('login') }} message={message} />
  }
  if (phase === 'login') {
    return <EmployeeLoginForm api={api} message={message} onCredentialRequired={() => {
      clearDeviceLease(); setMessage('这台设备需要重新验证门店口令'); setPhase('credential')
    }} onReady={(session) => { setMessage(null); setStaffNavigation(null); setInitialBootstrap(null); setAuth(session); setPhase('ready') }} />
  }
  if (auth === null) return <StaffGateLoading />
  const switchReady = (session: StaffAuthView) => {
    const next = dedicatedScreen ? `/staff/fulfillment?screen=${dedicatedScreen}` : '/'
    window.history.replaceState({}, '', next)
    setStaffLocation(next)
    setMessage(null)
    setStaffNavigation(null)
    setInitialBootstrap(null)
    setAuth(session)
  }
  const logoutReady = () => {
    const next = dedicatedScreen ? `/staff/fulfillment?screen=${dedicatedScreen}` : '/'
    window.history.replaceState({}, '', next)
    setStaffLocation(next)
    setMessage(null)
    loginRequired()
  }
  const navigate = (route: string, context?: BusinessDayNavigationContext) => {
    const target = new URL(route, window.location.origin)
    const next = normalizedStaffRoute(target.pathname, target.hash)
    if (target.origin !== window.location.origin || (next === null && target.pathname !== '/')) {
      setMessage('当前入口不可用，请从工作台选择已授权的功能。')
      return
    }
    window.dispatchEvent(new Event('mbox:before-staff-navigation'))
    window.history.pushState({ ...context, staffReturnTo: window.location.pathname + window.location.search + window.location.hash, staffSession: auth.session.id }, '', `${target.pathname}${target.search}${target.hash}`)
    setMessage(null)
    setStaffLocation(target.pathname + target.search + target.hash)
    window.dispatchEvent(new Event('hashchange'))
  }
  const sessionControls = <StaffPageTools open={toolsOpen} onOpenChange={setToolsOpen}>
    <StaffSessionMenu api={api} auth={auth} onSwitched={switchReady} onLoggedOut={logoutReady} />
    <TableServiceLauncher onOpen={() => setServiceHistorySessionId(auth.session.id)} />
    <div ref={setPrintToolsHost} />
  </StaffPageTools>
  const permitted = staffNavigation?.some(item => item.code === normalizedStaffNavigationCode(locationUrl.pathname, locationUrl.hash))
  const reservationRange = locationUrl.searchParams.get('range')
  const reservationInbox = staffRoute === 'reservations' && locationUrl.searchParams.get('status') === 'pending'
    && (reservationRange === 'carryover' || reservationRange === 'current')
  const todo = locationUrl.searchParams.get('todo')
  const serviceTodoId = staffRoute === 'tasks' && todo?.startsWith('service:') ? todo.slice('service:'.length) : null
  const moduleHeader = permitted && staffRoute !== null && !dedicatedScreen && staffRoute !== 'scan' && !isStaffActionsTab(staffRoute)
  const back = <nav className="staff-return-actions" aria-label="工作台导航">
    {window.history.state?.staffSession === auth.session.id && window.history.state?.staffReturnTo &&
      <button type="button" aria-label="返回上一页" title="返回上一页" onClick={() => window.history.back()}><ArrowLeft size={18} /></button>}
    <button type="button" aria-label="工作台" title="工作台" onClick={() => navigate('/')}><House size={18} />{!moduleHeader && <span>工作台</span>}</button>
  </nav>
  const navigation = staffNavigation && locationUrl.pathname.startsWith('/staff/member-') &&
    <StaffMemberNavigation key={locationUrl.pathname} entries={staffNavigation} activeRoute={locationUrl.pathname} onNavigate={navigate} />
  const toolbar = { back, tools: sessionControls, navigation }
  const shellHeader = <header className="staff-utility-bar">
    {back}
    {staffRoute && isStaffActionsTab(staffRoute) && <div ref={setActionBar} className="staff-action-bar-slot" />}
    {sessionControls}
  </header>
  const moduleFallback = <>{shellHeader}<StaffGateLoading /></>
  const content = staffRoute !== null ? (
    <main className={`normalized-staff-action-shell${dedicatedScreen?' three-screen-shell':''}`}>
      {!dedicatedScreen && !moduleHeader && shellHeader}
      {!dedicatedScreen&&<StaffObjectFocus route={staffLocation} showMissing={!serviceTodoId} />}
      {!moduleHeader && navigation}
      {staffNavigation === null ? navigationError === null ? <StaffGateLoading /> : <div className="normalized-route-notice" role="alert"><p>{navigationError}</p><button type="button" onClick={() => setNavigationAttempt(value => value + 1)}>重新读取工作台</button></div> : !permitted
        ? <div className="normalized-route-notice" role="alert">当前账号没有这个页面的有效权限。请由管理员授权后刷新；</div>
        : dedicatedScreen
        ? <Suspense fallback={<StaffGateLoading/>}><ThreeScreenWorkspace client={api} key={`${staffWorkspaceIdentityKey(auth)}:${dedicatedScreen}`} mode={dedicatedScreen} onOpenServiceHistory={()=>setServiceHistorySessionId(auth.session.id)} employeeId={auth.employee.id} staffSessionId={auth.session.id} canViewOriginalTasks={auth.permissions.includes('dashboard.view')} onExit={()=>navigate(auth.permissions.includes('dashboard.view')?'/staff/fulfillment?view=all':'/')} onLoginRequired={loginRequired}/></Suspense>
        : staffRoute === 'member-accounts'
        ? <Suspense fallback={moduleFallback}><MemberAccountPage key={staffWorkspaceIdentityKey(auth)} api={api} auth={auth} toolbar={toolbar}
            initialBlockerFact={businessDayBlockerFactFromHistory(window.history.state)} /></Suspense>
        : staffRoute === 'operations'
        ? <Suspense fallback={moduleFallback}><OperatingDashboardPage toolbar={toolbar} key={`${staffWorkspaceIdentityKey(auth)}:${staffLocation}`} api={api} auth={auth}
            initialBlockerFact={businessDayBlockerFactFromHistory(window.history.state)} onLoginRequired={loginRequired} onNavigate={navigate} /></Suspense>
        : staffRoute === 'scan'
        ? <Suspense fallback={<StaffGateLoading/>}><StaffScanPanel key={staffWorkspaceIdentityKey(auth)} api={api} auth={auth}/></Suspense>
        : isStaffActionsTab(staffRoute)
        ? <Suspense fallback={<StaffGateLoading />}><StaffActionsPanel key={`${staffWorkspaceIdentityKey(auth)}:${staffLocation}`}
            staffSessionId={auth.session.id}
            actionBar={actionBar}
            initialTab={staffRoute}
            initialTableSessionId={new URLSearchParams(window.location.search).get('tableSessionId')}
            initialFactId={locationUrl.searchParams.get('factId') ?? serviceTodoId}
            initialFocus={new URLSearchParams(window.location.search).get('focus')}
            initialReservationRange={reservationRange}
            reservationInbox={reservationInbox}
            onLoginRequired={loginRequired}
            onNavigate={navigate}
          /></Suspense>
        : <Suspense fallback={moduleFallback}><StaffModulePanel toolbar={toolbar} key={`${staffWorkspaceIdentityKey(auth)}:${staffLocation}`} api={api} auth={auth} module={staffRoute}
            initialBlockerFact={businessDayBlockerFactFromHistory(window.history.state)}
            onLoginRequired={loginRequired} onNavigate={navigate} /></Suspense>}
    </main>
  ) : (<>
      {message !== null && <p className="normalized-route-notice" role="status">{message}</p>}
      <NormalizedStaffWorkspace
        key={staffWorkspaceIdentityKey(auth)}
        api={api}
        initialBootstrap={bootstrapForAuthenticatedStaff(initialBootstrap, auth)}
        onNavigate={navigate}
        onLoginRequired={loginRequired}
        onBootstrapReady={rememberStaffNavigation}
        showMobileNavigation={false}
        sessionControls={sessionControls}
      />
    </>)
  return <StaffViewStateProvider key={staffWorkspaceIdentityKey(auth)}>
    <StaffRouteRestoration route={staffLocation} />
    <StaffPrintAlertNotice key={staffWorkspaceIdentityKey(auth)} api={api} permissions={auth.permissions} roleCodes={auth.employee.roleCodes} toolsHost={printToolsHost} compact={dedicatedScreen !== null} canOpenDevices={staffNavigation?.some(item => item.code === 'devices') === true} onNavigate={navigate}/>
    {!dedicatedScreen&&<StaffReadyNotice key={staffWorkspaceIdentityKey(auth)} employeeId={auth.employee.id} sessionId={auth.session.id} canDeliver={initialBootstrap?.access.permissions.includes('kds.deliver')===true} usesActionQueue={staffRoute!==null&&isStaffActionsTab(staffRoute)} onNavigate={navigate}/>}
    {!dedicatedScreen&&<StaffReservationNotice key={staffWorkspaceIdentityKey(auth)} sessionId={auth.session.id} enabled={!reservationInbox && auth.permissions.includes('reservation.view')} onNavigate={navigate}/>}
    {serviceHistorySessionId === auth.session.id && <TableServiceDirectory key={auth.session.id} staffSessionId={auth.session.id} canHandover={auth.permissions.includes('table.assignment.manage')} onClose={() => setServiceHistorySessionId(null)} />}
    {content}
    {staffNavigation !== null && !dedicatedScreen && <StaffBottomNavigation
      entries={staffNavigation}
      roleCodes={auth?.employee.roleCodes}
      activeRoute={staffRoute === null ? null : window.location.pathname}
      onNavigate={navigate}
    />}
  </StaffViewStateProvider>
}

function StaffPageTools({ open, onOpenChange, children }: {
  open: boolean
  onOpenChange(open: boolean): void
  children: ReactNode
}) {
  const menu = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const element = menu.current
      if (element?.open && event.target instanceof Node && !element.contains(event.target)) onOpenChange(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [onOpenChange])
  return <details className="staff-page-tools" open={open} ref={menu} onKeyDown={event => {
    if (event.key === 'Escape' && menu.current?.open && !menu.current.querySelector('[role="dialog"]')) {
      onOpenChange(false)
      menu.current.querySelector('summary')?.focus()
    }
  }}>
    <summary aria-label="更多工作台操作" onClick={event => { event.preventDefault(); onOpenChange(!open) }}>
      <span>更多</span><ChevronDown size={14} aria-hidden="true" />
      <Ellipsis className="staff-tools-icon" size={22} aria-hidden="true" />
    </summary>
    <div className="staff-page-tools-list">{children}</div>
  </details>
}

export function businessDayBlockerFactFromHistory(value: unknown) {
  if (value === null || typeof value !== 'object') return null
  const fact = (value as Partial<BusinessDayNavigationContext>).businessDayBlockerFact
  if (fact === undefined || fact === null || typeof fact !== 'object') return null
  return typeof fact.id === 'string' && typeof fact.title === 'string'
    && typeof fact.statusLabel === 'string' && typeof fact.actionRoute === 'string' ? fact : null
}

function StaffSessionMenu({ api, auth, onSwitched, onLoggedOut }: {
  api: NormalizedApiClient
  auth: StaffAuthView
  onSwitched: (session: StaffAuthView) => void
  onLoggedOut: () => void
}) {
  const [open, setOpen] = useState(false)
  const [employeeCode, setEmployeeCode] = useState('')
  const [pin, setPin] = useState('')
  const [pending, setPending] = useState(false)
  const [logoutArmed, setLogoutArmed] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const close = () => {
    if (pending) return
    setOpen(false)
    setPin('')
    setError(null)
    setLogoutArmed(false)
  }
  const submitSwitch = async (event: FormEvent) => {
    event.preventDefault()
    if (pending || employeeCode.trim() === '' || pin.length !== 4) return
    setPending(true)
    setError(null)
    setLogoutArmed(false)
    try {
      const session = await api.switchStaff({ employeeCode: employeeCode.trim(), pin })
      setEmployeeCode('')
      setPin('')
      setOpen(false)
      onSwitched(session)
    } catch (reason) {
      if (reason instanceof NormalizedApiError && reason.status === 401) {
        setError('账号、PIN或当前登录状态无效，请核对后重试')
      } else {
        setError(displayError(reason, '员工切换暂时没有完成，请重试'))
      }
    } finally {
      setPending(false)
    }
  }
  const logout = async () => {
    if (pending) return
    if (!logoutArmed) {
      setLogoutArmed(true)
      setError(null)
      return
    }
    setPending(true)
    setError(null)
    try {
      await api.logoutStaff()
      setOpen(false)
      onLoggedOut()
    } catch (reason) {
      setLogoutArmed(false)
      setError(displayError(reason, '退出结果无法确认，请重试'))
    } finally {
      setPending(false)
    }
  }

  return <StaffSessionMenuView
    currentEmployee={auth.employee.displayName}
    currentEmployeeCode={auth.employee.code}
    open={open}
    employeeCode={employeeCode}
    pin={pin}
    pending={pending}
    logoutArmed={logoutArmed}
    error={error}
    onOpen={() => { setOpen(true); setError(null); setLogoutArmed(false) }}
    onClose={close}
    onEmployeeCodeChange={setEmployeeCode}
    onPinChange={(value) => setPin(value.replace(/\D/g, '').slice(0, 4))}
    onSwitch={(event) => void submitSwitch(event)}
    onLogout={() => void logout()}
  />
}

export function StaffSessionMenuView({
  currentEmployee,
  currentEmployeeCode,
  open,
  employeeCode,
  pin,
  pending,
  logoutArmed,
  error,
  onOpen,
  onClose,
  onEmployeeCodeChange,
  onPinChange,
  onSwitch,
  onLogout,
}: {
  currentEmployee: string
  currentEmployeeCode: string
  open: boolean
  employeeCode: string
  pin: string
  pending: boolean
  logoutArmed: boolean
  error: string | null
  onOpen: () => void
  onClose: () => void
  onEmployeeCodeChange: (value: string) => void
  onPinChange: (value: string) => void
  onSwitch: (event: FormEvent) => void
  onLogout: () => void
}) {
  return <>
    <button type="button" className="normalized-session-trigger" aria-label={`${currentEmployee}，切换账号`} aria-expanded={open} onClick={onOpen}>
      <UserRound size={17} aria-hidden="true" />
      <span><strong>{currentEmployee}</strong><small>切换员工</small></span>
    </button>
    {open && <>
      <button type="button" className="normalized-session-backdrop" aria-label="关闭员工切换" onClick={onClose} />
      <section className="normalized-session-dialog" role="dialog" aria-modal="true" aria-labelledby="staff-switch-title">
        <header>
          <div><small>当前员工 · {currentEmployeeCode}</small><h2 id="staff-switch-title">切换员工</h2></div>
          <button type="button" aria-label="关闭员工切换" onClick={onClose} disabled={pending}><X size={20} /></button>
        </header>
        <p className="normalized-session-boundary">门店设备保持验证，只结束当前员工工作状态；下一位员工必须输入自己的账号和四位 PIN。</p>
        <form className="normalized-session-form" onSubmit={onSwitch}>
          <label><span>下一位员工账号</span><input autoFocus autoComplete="username" value={employeeCode} onChange={(event) => onEmployeeCodeChange(event.target.value)} /></label>
          <label><span>四位 PIN</span><input inputMode="numeric" type="password" autoComplete="current-password" maxLength={4} pattern="[0-9]{4}" value={pin} onChange={(event) => onPinChange(event.target.value)} /></label>
          {error !== null && <p role="alert">{error}</p>}
          <button type="submit" disabled={pending || employeeCode.trim() === '' || pin.length !== 4}>{pending ? <LoaderCircle className="is-spinning" /> : <Repeat2 />} 验证并切换</button>
        </form>
        <div className="normalized-session-logout">
          <span><strong>结束当前员工状态</strong><small>退出后返回员工登录页，不会清除门店设备验证。</small></span>
          <button type="button" className={logoutArmed ? 'is-confirming' : undefined} disabled={pending} onClick={onLogout}><LogOut size={17} />{logoutArmed ? '再次确认退出' : '退出当前员工'}</button>
        </div>
      </section>
    </>}
  </>
}

function isStaffActionsTab(route: NormalizedStaffRoute): route is StaffActionsTab {
  return route === 'tables' || route === 'tasks' || route === 'fulfillment' || route === 'reservations'
}

function DeviceCredentialForm({ api, onReady, message }: {
  api: NormalizedApiClient
  onReady: () => void
  message: string | null
}) {
  const [credential, setCredential] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(message)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pending) return
    setPending(true); setError(null)
    try {
      const result = await api.grantDeviceAccess({ credential, deviceKey: getOrCreateDeviceKey() })
      saveDeviceLease(result.expiresAt)
      setCredential('')
      onReady()
    } catch (reason) {
      setError(displayError(reason, '门店口令没有通过，请核对后重试'))
    } finally { setPending(false) }
  }
  return <StaffLoginShell title="验证门店设备" subtitle="每天首次使用时验证一次，之后切换员工无需重复输入。">
    <form className="normalized-login-form" onSubmit={(event) => void submit(event)}>
      <label><span>门店口令</span><div className="normalized-login-field"><KeyRound size={18} /><input autoFocus type="password" autoComplete="off" value={credential} onChange={(event) => setCredential(event.target.value)} /></div></label>
      {error && <p className="normalized-login-error" role="alert">{error}</p>}
      <button type="submit" disabled={pending || credential.length < 6}>{pending ? <LoaderCircle className="is-spinning" /> : <ShieldCheck />} 验证设备</button>
    </form>
  </StaffLoginShell>
}

function EmployeeLoginForm({ api, onReady, onCredentialRequired, message }: {
  api: NormalizedApiClient
  onReady: (session: StaffAuthView) => void
  onCredentialRequired: () => void
  message: string | null
}) {
  const [employeeCode, setEmployeeCode] = useState('')
  const [pin, setPin] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(message)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pending) return
    setPending(true); setError(null)
    try {
      onReady(await api.loginStaff({ employeeCode: employeeCode.trim(), pin }))
    } catch (reason) {
      if (reason instanceof NormalizedApiError && reason.code === 'DEVICE_ACCESS_REQUIRED') {
        onCredentialRequired()
      } else if (reason instanceof NormalizedApiError && reason.status === 401) {
        setError('账号、PIN或设备验证无效，请核对后重试')
      }
      else setError(displayError(reason, '登录暂时没有完成，请重试'))
    } finally { setPending(false) }
  }
  return <StaffLoginShell title="员工登录" subtitle="登录后6小时内保持工作状态。">
    <form className="normalized-login-form" onSubmit={(event) => void submit(event)}>
      <label><span>员工账号</span><div className="normalized-login-field"><UserRound size={18} /><input autoFocus autoComplete="username" value={employeeCode} onChange={(event) => setEmployeeCode(event.target.value)} /></div></label>
      <label><span>四位 PIN</span><div className="normalized-login-field"><KeyRound size={18} /><input inputMode="numeric" type="password" autoComplete="current-password" maxLength={4} pattern="[0-9]{4}" value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 4))} /></div></label>
      {error && <p className="normalized-login-error" role="alert">{error}</p>}
      <button type="submit" disabled={pending || employeeCode.trim() === '' || pin.length !== 4}>{pending ? <LoaderCircle className="is-spinning" /> : <ArrowRight />} 进入工作台</button>
    </form>
  </StaffLoginShell>
}

function StaffLoginShell({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return <main className="normalized-login"><section><header><span className="normalized-login-mark"><img src={staffLogo} alt="" aria-hidden="true" /></span><div><strong>M-BOX</strong><small>SUPERHIGH CULTURE · 陆家嘴现场运营</small></div></header><div className="normalized-login-copy"><p>STAFF ACCESS</p><h1>{title}</h1><span>{subtitle}</span></div>{children}</section></main>
}

function StaffGateLoading() {
  return <main className="normalized-login"><section className="normalized-login-loading"><LoaderCircle className="is-spinning" /><strong>正在连接门店工作台</strong></section></main>
}

function displayError(error: unknown, fallback: string) { return error instanceof Error && error.message.trim() ? error.message : fallback }
