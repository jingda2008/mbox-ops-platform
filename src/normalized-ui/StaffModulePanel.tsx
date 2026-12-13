import { EmployeeSalesSummary } from './EmployeeSalesSummary'
import { signedMinorAmount, type EmployeeSalesView } from './employee-sales-presentation'
import {openTaskSection} from './TaskSections'
import { useStaffViewState } from './staff-view-state'
import { TaskSections } from './TaskSections'
import { beijingDateTimeIso } from './membership-workflow'
import './bottle-custody-panel.css'
import {printFailureReason} from './print-failure-presentation'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { executeRecoverableCommand } from './recoverable-command'
import { DurableStaffCommand } from './durable-staff-command'
import {
  BarChart3,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  LoaderCircle,
  Music2,
  PackageSearch,
  Printer,
  ScanLine,
  Search,
  Settings2,
  ShieldCheck,
} from 'lucide-react'
import { NormalizedApiClient, NormalizedApiError, type StaffAuthView } from '../normalized-api'
import type { BusinessDayBlockerFact, BusinessDayNavigationContext } from '../shared/business-day-closure-contracts'
import {staffModuleForRoute} from '../shared/staff-module-access'
import type { CustomerExperienceDashboard } from './CustomerExperienceManagementPanel'
import { paymentPolicyPresentation } from './payment-policy-presentation'
import { StaffModuleFrame, type StaffModuleToolbar } from './StaffModuleFrame'
import {
  formatInventoryQuantity,
  formatInventoryQuantityWithUnit,
  formatInventoryUnitCostMinor,
  formatReceiptReference,
  inventoryCategoryLabel,
  inventoryCategoryOptions,
  inventoryEmployeeUnit,
  inventoryQuantityForEmployee,
  inventoryQuantityForStorage,
  inventoryUnitLabel,
  isLiquidInventoryCategory,
  requiresMillilitreInventoryMigration,
} from './inventory-presentation'
import { NumberInputWithUnit } from './NumberInputWithUnit'
import { InventoryBarcodeScanner } from './InventoryBarcodeScanner'
import { InventoryStockCountPanel } from './InventoryStockCountPanel'
import { useConfirmationDialog } from './ConfirmationDialog'

const ChannelManagementPanel = lazy(() => import('./ChannelManagementPanel').then(module => ({ default: module.ChannelManagementPanel })))
const MemberReportPanel = lazy(() => import('./MemberReportPanel').then(module => ({ default: module.MemberReportPanel })))
const StaffPermissionReceiptPanel = lazy(() => import('./StaffPermissionReceiptPanel').then(module => ({ default: module.StaffPermissionReceiptPanel })))
const OrderFinancialRecoveryPanel = lazy(() => import('./OrderFinancialRecoveryPanel').then(module => ({ default: module.OrderFinancialRecoveryPanel })))
const InventoryWastePanel = lazy(() => import('./InventoryWastePanel').then(module => ({ default: module.InventoryWastePanel })))
const InventoryWasteReviewPanel = lazy(() => import('./InventoryWastePanel').then(module => ({ default: module.InventoryWasteReviewPanel })))
const BottleCustodyPanel = lazy(() => import('./BottleCustodyPanel').then(module => ({ default: module.BottleCustodyPanel })))
const ItemAfterSalesPendingPanel = lazy(() => import('./ItemAfterSalesPendingPanel').then(module => ({ default: module.ItemAfterSalesPendingPanel })))
const MonthlySchedulePanel = lazy(() => import('./MonthlySchedulePanel').then(module => ({ default: module.MonthlySchedulePanel })))
const PrintSourceRecoveryPanel = lazy(() => import('./PrintSourceRecoveryPanel').then(module => ({ default: module.PrintSourceRecoveryPanel })))
const PrintTicketPolicyPanel = lazy(() => import('./PrintTicketPolicyPanel').then(module => ({ default: module.PrintTicketPolicyPanel })))
const PrintIncidentPanel = lazy(() => import('./PrintIncidentPanel').then(module => ({ default: module.PrintIncidentPanel })))
const MembershipConfigurationCenterPanel = lazy(() => import('./MembershipConfigurationCenterPanel').then(module => ({ default: module.MembershipConfigurationCenterPanel })))
const CustomerExperienceManagementPanel = lazy(() => import('./CustomerExperienceManagementPanel').then(module => ({ default: module.CustomerExperienceManagementPanel })))

const CashierAfterSalesWorkbench = lazy(() => import('./CashierAfterSalesWorkbench').then((module) => ({
  default: module.CashierAfterSalesWorkbench,
})))
const GroupVoucherRedemptionPanel = lazy(() => import('./GroupVoucherRedemptionPanel').then((module) => ({
  default: module.GroupVoucherRedemptionPanel,
})))
const OrderCenterPanel = lazy(() => import('./OrderCenterPanel').then(module=>({default:module.OrderCenterPanel})))
const CatalogManagementPanel = lazy(() => import('./CatalogManagementPanel').then((module) => ({
  default: module.CatalogManagementPanel,
})))
const VenueManagementPanel = lazy(() => import('./VenueManagementPanel').then((module) => ({
  default: module.VenueManagementPanel,
})))
const StaffAccessManagementPanel = lazy(() => import('./StaffAccessManagementPanel').then((module) => ({
  default: module.StaffAccessManagementPanel,
})))
const OwnerFinancePanel = lazy(() => import('./OwnerFinancePanel').then((module) => ({
  default: module.OwnerFinancePanel,
})))
const CustomerPublicationPanel = lazy(() => import('./CustomerPublicationPanel').then((module) => ({
  default: module.CustomerPublicationPanel,
})))
const PerformanceRevisionPanel = lazy(() => import('./PerformanceRevisionPanel').then((module) => ({
  default: module.PerformanceRevisionPanel,
})))

export type StaffModule = 'orders' | 'payments' | 'performance' | 'inventory' | 'operations' | 'experience'
  | 'member-fulfillment' | 'member-exceptions' | 'member-overview' | 'member-rule-drafts'
  | 'member-report' | 'member-rule-approvals' | 'member-rule-publish' | 'member-accounts' | 'member-management'
  | 'channel-partners' | 'devices' | 'settings'

// These panels read their own data. A frame refresh would only reset the empty shell.
const selfLoadingModules = new Set<StaffModule>([
  'member-exceptions', 'member-overview', 'member-rule-drafts', 'member-rule-approvals',
  'member-rule-publish', 'member-report', 'member-management', 'channel-partners',
])

interface ScheduleEntry extends Record<string, unknown> {
  id: string
  performerStageName: string
  startsAt: string
  endsAt: string
  status: string
}

interface SongRequestEntry extends Record<string, unknown> {
  id: string
  songTitle: string
  status: string
  createdAt: string
}

interface PerformerEntry extends Record<string, unknown> {
  id: string
  code: string
  stageName: string
  profileSnapshot: Record<string, unknown>
  status: string
}

interface PerformerSongEntry extends Record<string, unknown> {
  id: string
  performerId: string
  code: string | null
  title: string
  aliases: string[]
  status: string
  requestCount: number
  performedCount: number
}

interface PerformanceView {
  phase: string
  current: ScheduleEntry | null
  next: ScheduleEntry | null
  schedules: ScheduleEntry[]
}

type PerformancePhaseCode = 'before_show' | 'acoustic' | 'band_live' | 'intermission' | 'after_show'

interface PerformancePhaseEvent {
  publicId: string
  scheduleId: string
  performerStageName: string
  phaseCode: PerformancePhaseCode
  status: 'active' | 'ended' | 'cancelled'
  startedAt: string
  endedAt: string | null
  cancelledAt: string | null
}

interface InventoryItemView {
  hasActiveBarcode?: boolean
  reasonableWasteQuantity:string
  id: string
  sku: string
  name: string
  itemType: string
  baseUnit: string
  categoryCode: string
  packageVolumeMl: string | null
  lowStockThreshold: string | null
  availableQuantity: string
  lowStock: boolean
  costStatus: 'complete' | 'pending' | 'needs_review'
  costBasis?: 'moving_weighted_average' | 'manual_correction' | 'none'
  weightedUnitCostMinor?: string | null
  latestPurchaseUnitCostMinor?: string | null
  latestReceivedAt?: string | null
}

type CreatedInventoryItem = Pick<InventoryItemView, 'id' | 'name' | 'sku' | 'categoryCode' | 'baseUnit' | 'packageVolumeMl'>

interface PurchaseReceiptView {
  id: string
  publicId: string
  status: string
  lineCount: number
  invoiceTotalMinor?: string | null
  lines: Array<{
    inventoryItemId: string
    itemName: string
    batchCode: string
    quantity: string
    baseUnit: string
    packageCount?: string
    packageVolumeMl?: string | null
    unitCostMinor?: string
    perPackageCostMinor?: string
    totalCostMinor?: string
  }>
  createdAt: string
  receivedAt: string | null
}

interface PurchaseReceiptCommandView {
  id: string
  publicId: string
  status: string
  lineCount: number
  receivedAt: string | null
}

interface PurchaseReceiptInput {
  supplierSnapshot: { name?: string }
  currency: string
  invoiceTotalMinor: string
  note: string
  lines: Array<{ inventoryItemId?: string; scanCode?: string; batchCode?: string; packages?: string; quantity?: string; totalCostMinor: string; metadata: { entryMethod: string } }>
}

interface InventoryPublishProduct {
  id: string
  name: string
  code: string
  status: string
  inventoryControlMode: string
  productKind: string
  salesSpecificationType: InventorySalesSpecificationType
}

type InventorySalesSpecificationType = 'whole_bottle' | 'glass' | 'shot' | 'cocktail' | 'custom'

interface InventoryPublishPreview {
  receiptId: string
  productId: string
  productName: string
  salesSpecificationType: InventorySalesSpecificationType
  recipeId: string
  recipeVersion: number
  yieldQuantity: number
  costAmountMinor: number
  standardPriceMinor: number
  grossProfitMinor: number
  marginBasisPoints: number
  sellableServings: number
  guestVisible: boolean
  allowedChannels: string[]
  components: Array<{
    inventoryItemId: string
    itemName: string
    baseUnit: string
    totalAvailableAfterReceipt: string
    incomingQuantity: string
    perServingDeduction: string
    sourceUnitCostMinor: string
    perServingCostMinor: string
  }>
}

interface InventoryView {
  items: InventoryItemView[]
  lowStockCount: number
  receipts: PurchaseReceiptView[]
  storedBottleCount: number
}

interface ProfitView {
  status: string
  currency: string
  range: { startDate: string; endDate: string }
  revenue: { cash: { paymentReceiptsMinor: number; netReceiptsMinor: number } }
  costs: { cashPaidMinor: number; accrualAllocatedMinor: number; goodsCostMinor: number; inventoryLossMinor: number; operatingExpenseMinor: number }
  profit: { cashBalanceMinor: number; grossProfitMinor: number; operatingProfitMinor: number; cashBasisMinor: number; accrualBasisMinor: number }
  gaps: { orderItemsMissingCostCount: number; inventoryLossesMissingCostCount: number }
  caveats: string[]
}

interface HardwareDeviceView {
  id: string
  code: string
  name: string
  deviceType: string
  stationCode: string | null
  status: string
  connectivityStatus: string
  printBridgeId: string | null
  windowsQueueName: string | null
  printProfile: 'escpos_58' | 'escpos_80' | 'windows_text' | null
}

interface PrintBridgeView {
  id: string
  publicId: string
  name: string
  status: 'active' | 'revoked'
  hostname: string
  softwareVersion: string
  lastSeenAt: string | null
  printerCount: number
  online: boolean
  queues: string[]
}

interface PrinterRouteView {
  id: string
  code: string
  name: string
  stationCode: 'bar' | 'kitchen' | 'cashier'
  productCategoryCode: string | null
  printerDeviceId: string
  copies: number
  priority: number
  status: string
}

function isBarProductionJob(job: PrintJobView) {
  return job.stationCode === 'bar' && job.sourceType === 'kds' && job.printSnapshot?.test !== true
    && (job.printSnapshot?.kind ?? 'bar_production') === 'bar_production'
}

interface PrintJobView {
  sourceType?: string
  reprintOfJobId?: string | null
  printSnapshot?: {kind?: string; test?: boolean}
  failureCode?:string|null
  id: string
  printerName: string
  stationCode: string
  sourceReference: string
  status: string
  attempts: number
  maxAttempts: number
  createdAt: string
}


interface CommercePolicyView extends Record<string, unknown> {
  configured: boolean
  policyOnlinePaymentEnabled: boolean
  onlinePaymentEnabled: boolean
  providerConfigured: boolean
  provider: 'postar' | 'simulation' | null
  paymentReservationMinutes: number
  policyVersion: number
  reason: string | null
  updatedAt: string | null
}

interface ModuleData {
  performance: PerformanceView | null
  performers: PerformerEntry[]
  songRequests: SongRequestEntry[]
  performancePhases: PerformancePhaseEvent[]
  inventory: InventoryView | null
  profit: ProfitView | null
  devices: HardwareDeviceView[]
  printJobs: PrintJobView[]
  printBridges: PrintBridgeView[]
  printerRoutes: PrinterRouteView[]
  employeeSales: EmployeeSalesView[]
  commercePolicy: CommercePolicyView | null
  customerExperience: CustomerExperienceDashboard | null
}

const emptyData: ModuleData = {
  performance: null,
  performers: [],
  songRequests: [],
  performancePhases: [],
  inventory: null,
  profit: null,
  devices: [],
  printJobs: [],
  printBridges: [],
  printerRoutes: [],
  employeeSales: [],
  commercePolicy: null,
  customerExperience: null,
}

export function StaffModulePanel({ api, auth, module, toolbar, initialBlockerFact = null, onLoginRequired, onNavigate }: {
  api: NormalizedApiClient
  auth: StaffAuthView
  module: Exclude<StaffModule, 'operations' | 'member-accounts'>
  toolbar?: StaffModuleToolbar
  initialBlockerFact?: BusinessDayBlockerFact | null
  onLoginRequired(): void
  onNavigate?(route: string, context?: BusinessDayNavigationContext): void
}) {
  const ticketReception = module === 'experience' && new URLSearchParams(window.location.search).get('ticketReception') === '1'
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>(ticketReception ? 'ready' : 'loading')
  const [message, setMessage] = useState<string | null>(null)
  const [data, setData] = useState<ModuleData>(emptyData)
  const [cashierNavigationHost, setCashierNavigationHost] = useState<HTMLDivElement | null>(null)
  const [paymentRefreshToken, setPaymentRefreshToken] = useState(0)
  const [orderRefreshToken, setOrderRefreshToken] = useState(0)
  const [benefitRefreshToken, setBenefitRefreshToken] = useState(0)
  const [performerState, setPerformerState] = useState<'loading' | 'error' | null>(null)
  const loadedModule = useRef<StaffModule | null>(null)
  const loadGeneration = useRef(0)

  const load = useCallback(async (quiet = false) => {
    if (ticketReception) return
    const generation = ++loadGeneration.current
    if (!quiet) setPhase('loading')
    setMessage(null)
    const unavailable: string[] = []
    const optional = async <T,>(request: Promise<T>, label: string, fallback: T): Promise<T> => {
      try { return await request } catch (error) {
        if (error instanceof NormalizedApiError && error.recovery === 'login') throw error
        unavailable.push(label)
        return fallback
      }
    }
    try {
      if (module === 'payments' || module === 'orders') {
        setData(emptyData)
      } else if (module === 'performance') {
        const canReadSongs = auth.permissions.includes('song.view') || auth.permissions.includes('song.manage')
        const canManagePhase = auth.permissions.includes('performance.phase.manage')
        const canReviseSchedule = auth.permissions.includes('performance.schedule.revise')
        if (canReadSongs) {
          setPerformerState('loading')
          void api.getEndpoint<{ data: unknown }>('/api/staff/performers').then(response => {
            if (generation !== loadGeneration.current) return
            setData(current => ({ ...current, performers: performerEntries(response.data) }))
            setPerformerState(null)
          }, error => {
            if (generation !== loadGeneration.current) return
            if (error instanceof NormalizedApiError && error.recovery === 'login') onLoginRequired()
            setPerformerState('error')
          })
        }
        const [performance, requests, phases] = await Promise.all([
          canReadSongs || canManagePhase || canReviseSchedule
            ? api.getEndpoint<{ data: unknown }>('/api/staff/performances/today')
            : Promise.resolve({ data: null }),
          canReadSongs ? api.getEndpoint<{ data: unknown }>('/api/staff/song-requests?queue=active') : Promise.resolve({ data: [] }),
          canReadSongs || canManagePhase
            ? api.getEndpoint<{ data: unknown }>('/api/staff/customer-experience/performance-phases/current')
            : Promise.resolve({ data: [] }),
        ])
        if (generation !== loadGeneration.current) return
        setData(current => ({
          ...emptyData,
          performance: performanceView(performance.data),
          songRequests: songRequests(requests.data),
          performers: canReadSongs ? current.performers : [],
          performancePhases: performancePhaseEvents(phases.data),
        }))
      } else if (module === 'inventory') {
        const canReadInventory = auth.permissions.some((permission) => [
          'inventory.view', 'inventory.manage', 'inventory.cost.view', 'inventory.receive',
          'inventory.count', 'inventory.count.approve', 'inventory.waste', 'inventory.barcode.bind', 'inventory.cost.correct',
        ].includes(permission))
        if (canReadInventory) {
          const response = await api.getEndpoint<{ data: unknown }>('/api/inventory?view=overview')
          if (generation !== loadGeneration.current) return
          setData({ ...emptyData, inventory: inventoryView(response.data) })
        } else {
          setData(emptyData)
        }
      } else if (module === 'experience') {
        if (auth.permissions.includes('customer.experience.view')) {
          const response = await api.getEndpoint<{ data: unknown }>('/api/staff/customer-experience/dashboard')
          const { customerExperienceDashboard } = await import('./CustomerExperienceManagementPanel')
          if (generation !== loadGeneration.current) return
          setData({ ...emptyData, customerExperience: response.data === null ? null : customerExperienceDashboard(response.data) })
        } else {
          setData(emptyData)
        }
      } else if (module === 'member-fulfillment' || selfLoadingModules.has(module)) {
        setData(emptyData)
      } else if (module === 'devices') {
        const canManagePrinters = auth.permissions.includes('printer.manage') || auth.permissions.includes('hardware.manage')
        const canViewPrintJobs = canManagePrinters || auth.permissions.includes('print.view') || auth.permissions.includes('print.view_all')
          || auth.permissions.includes('print.reprint')
        const canViewDevices = canManagePrinters || auth.permissions.includes('hardware.view')
          || auth.permissions.includes('hardware.view_all') || auth.permissions.includes('hardware.command')
        const canViewRoutes = canManagePrinters || auth.permissions.includes('hardware.view_all')
        const [devices, jobs, bridges, routes] = await Promise.all([
          canViewDevices ? api.getEndpoint<{ data: unknown }>('/api/hardware/devices') : Promise.resolve({ data: [] }),
          canViewPrintJobs ? api.getEndpoint<{ data: unknown }>(new URLSearchParams(window.location.search).has('printJobId') ? '/api/hardware/print-jobs?status=failed,dead&limit=100' : `/api/hardware/print-jobs?status=${auth.permissions.includes('print.reprint') ? 'pending,printing,printed,failed,dead' : 'pending,printing,failed,dead'}&limit=50`) : Promise.resolve({ data: [] }),
          canManagePrinters ? optional(api.getEndpoint<{ data: unknown }>('/api/hardware/print-bridges'), '打印桥', {data:[]}) : Promise.resolve({ data: [] }),
          canViewRoutes ? optional(api.getEndpoint<{ data: unknown }>('/api/hardware/printer-routes'), '打印分流', {data:[]}) : Promise.resolve({ data: [] }),
        ])
        setData({
          ...emptyData,
          devices: hardwareDevices(devices.data), printJobs: printJobs(jobs.data),
          printBridges: printBridges(bridges.data), printerRoutes: printerRoutes(routes.data),
        })
      } else {
        if (auth.permissions.includes('payment.policy.manage')) {
          const response = await api.getEndpoint<{ data: unknown }>('/api/store/commerce-policy')
          setData({ ...emptyData, commercePolicy: commercePolicyView(response.data) })
        } else {
          setData(emptyData)
        }
      }
      if (generation !== loadGeneration.current) return
      setMessage(unavailable.length ? unavailable.join('、')+'暂未读取，可刷新核对。' : null)
      setPhase('ready')
    } catch (error) {
      if (generation !== loadGeneration.current) return
      if (error instanceof NormalizedApiError && error.recovery === 'login') {
        onLoginRequired()
        return
      }
      setMessage(error instanceof Error ? error.message : '岗位数据暂时无法读取')
      setPhase('error')
    }
  }, [api, auth.permissions, module, onLoginRequired, ticketReception])

  const refresh = useCallback(() => load(true), [load])

  useEffect(() => {
    const quiet = loadedModule.current === module
    loadedModule.current = module
    void load(quiet)
  }, [load, module])

  const content = useMemo(() => {
    if(module==='orders'){
      const canOpenCashier=staffModuleForRoute('/staff/payments')?.permissionCodes.some(code=>auth.permissions.includes(code))
      return <OrderCenterPanel key={orderRefreshToken} api={api} employeeId={auth.employee.id} onLoginRequired={onLoginRequired} printEmployeeId={auth.permissions.includes('order.bill.print')?auth.employee.id:undefined} inventoryEmployeeId={auth.permissions.includes('inventory.receive')?auth.employee.id:undefined} onOpenCashier={canOpenCashier?onNavigate:undefined}/>
    }
    if (module === 'payments') {
      return <><CashierAfterSalesWorkbench
        api={api}
        auth={auth}
        onLoginRequired={onLoginRequired}
        onNavigate={onNavigate}
        navigationHost={cashierNavigationHost}
        refreshToken={paymentRefreshToken}
      /><ItemAfterSalesPendingPanel employeeId={auth.employee.id}/><GroupVoucherRedemptionPanel api={api} auth={auth}/>
        <OrderFinancialRecoveryPanel api={api} auth={auth}/></>
    }
    if (module === 'performance') return <PerformanceModule api={api} auth={auth} view={data.performance} performers={data.performers} performerState={performerState} requests={data.songRequests} phases={data.performancePhases} onChanged={refresh} />
    if (module === 'inventory') return <InventoryModule api={api} auth={auth} view={data.inventory} onChanged={refresh} />
    if (module === 'experience') return <CustomerExperienceManagementPanel api={api} auth={auth} dashboard={data.customerExperience} dashboardState={phase === 'ready' ? undefined : phase} onRefreshDashboard={() => void load()} mode="experience" />
    if (module === 'member-fulfillment') return <CustomerExperienceManagementPanel api={api} auth={auth} dashboard={null} mode="member-fulfillment" refreshToken={benefitRefreshToken} />
    if (module === 'member-exceptions') return <CustomerExperienceManagementPanel api={api} auth={auth} dashboard={null} mode="member-exceptions" />
    if (module === 'member-overview') return <CustomerExperienceManagementPanel api={api} auth={auth} dashboard={null} mode="member-overview" />
    if (module === 'member-rule-drafts') return <CustomerExperienceManagementPanel api={api} auth={auth} dashboard={null} mode="member-rule-drafts" />
    if (module === 'member-rule-approvals' || module === 'member-rule-publish') return <div className="staff-module-body customer-experience-management"><MembershipConfigurationCenterPanel api={api} auth={auth} mode={module === 'member-rule-approvals' ? 'approvals' : 'publish'}/></div>
    if (module === 'member-report') return <MemberReportPanel api={api} auth={auth}/>
    if (module === 'channel-partners') return <ChannelManagementPanel key={auth.session.id} api={api} auth={auth} />
    if (module === 'member-management') return <CustomerExperienceManagementPanel api={api} auth={auth} dashboard={null} mode="member-management" />
    if (module === 'devices') return <DevicesModule api={api} auth={auth} devices={data.devices} jobs={data.printJobs} bridges={data.printBridges} routes={data.printerRoutes} onChanged={refresh} />
    return <SettingsModule api={api} auth={auth} policy={data.commercePolicy} onChanged={refresh} />
  }, [api, auth, data, module, onLoginRequired, onNavigate, cashierNavigationHost, paymentRefreshToken, orderRefreshToken, benefitRefreshToken, performerState, phase, load, refresh])

  const modulePresentation = {
    orders: {title:'订单中心',icon:PackageSearch},
    payments: { title: '收银与退款', icon: CircleDollarSign },
    performance: { title: '演出与点歌', icon: Music2 },
    inventory: { title: '库存与酒水上架', icon: PackageSearch },
    experience: { title: '客户体验与活动', icon: CalendarClock },
    'member-fulfillment': { title: '会员权益待办', icon: CheckCircle2 },
    'member-exceptions': { title: '会员权益异常', icon: ShieldCheck },
    'member-overview': { title: '会员等级与权益', icon: ShieldCheck },
    'member-rule-drafts': { title: '会员规则草稿', icon: ShieldCheck },
    'member-rule-approvals': { title: '待审批会员规则', icon: ShieldCheck },
    'member-rule-publish': { title: '会员规则发布', icon: ShieldCheck },
    'member-report': {title:'会员查询报表',icon:ShieldCheck},
    'channel-partners': { title: '周边店合作', icon: ShieldCheck },
    'member-management': { title: '其他会员经营配置', icon: ShieldCheck },
    devices: { title: '设备与打印', icon: Printer },
    settings: { title: '系统配置状态', icon: Settings2 },
  } satisfies Record<Exclude<StaffModule, 'operations' | 'member-accounts'>, { title: string; icon: typeof Settings2 }>
  const { title, icon: Icon } = modulePresentation[module]

  return <StaffModuleFrame toolbar={toolbar} onPhoneNavigation={module === 'payments' ? setCashierNavigationHost : undefined} title={ticketReception ? '门票接待' : title} icon={Icon} initialBlockerFact={initialBlockerFact} loading={phase === 'loading'} onRefresh={ticketReception || selfLoadingModules.has(module) ? undefined : () => {
    if (module === 'payments') setPaymentRefreshToken(value => value + 1)
    else if (module === 'orders') setOrderRefreshToken(value => value + 1)
    else if (module === 'member-fulfillment') setBenefitRefreshToken(value => value + 1)
    else void load(phase==='ready')
  }}>
    {phase === 'loading' && module !== 'experience' && module !== 'inventory' && <div className="staff-module-state" role="status"><LoaderCircle className="is-spinning" /><strong>正在读取最新状态</strong></div>}
    {phase === 'error' && module !== 'experience' && <div className="staff-module-state is-error" role="alert"><strong>{module === 'inventory' && data.inventory ? '库存刷新失败，保留上次数据及输入' : '暂时没有接上'}</strong><p>{message}</p><button type="button" onClick={() => void load(module === 'inventory')}>重试</button></div>}
    {phase === 'ready' && message && <p className="staff-module-notice" role="status">{message}</p>}
    {(phase === 'ready' || module === 'inventory' || module === 'experience') && <Suspense fallback={<div className="staff-module-state" role="status"><LoaderCircle className="is-spinning" /><strong>正在打开功能页面</strong></div>}>{content}</Suspense>}
  </StaffModuleFrame>
}

function PerformanceModule({ api, auth, view, performers, performerState, requests, phases, onChanged }: {
  api: NormalizedApiClient
  auth: StaffAuthView
  view: PerformanceView | null
  performers: PerformerEntry[]
  performerState: 'loading' | 'error' | null
  requests: SongRequestEntry[]
  phases: PerformancePhaseEvent[]
  onChanged(): Promise<void>
}) {
  const { confirmAction } = useConfirmationDialog()
  function postCommand(endpoint: string, body: unknown, options: { idempotencyKey: string }) {
    return executeRecoverableCommand(auth.employee.id + ':POST:' + endpoint, body, options.idempotencyKey,
      (idempotencyKey) => api.postEndpoint(endpoint, body, { idempotencyKey }))
  }
  function patchCommand(endpoint: string, body: unknown, options: { idempotencyKey: string }) {
    return executeRecoverableCommand(auth.employee.id + ':PATCH:' + endpoint, body, options.idempotencyKey,
      (idempotencyKey) => api.patchEndpoint(endpoint, body, { idempotencyKey }))
  }
  const schedules = view?.schedules ?? []
  const stalePhases = phases.filter((phase) => (
    schedules.find((schedule) => schedule.id === phase.scheduleId)?.status !== 'performing'
  ))
  const canManage = auth.permissions.includes('song.manage')
  const canManagePhase = auth.permissions.includes('performance.phase.manage')
  const [form, setForm] = useState<'performer' | 'performer-edit' | 'schedule' | 'songs' | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [performerCode, setPerformerCode] = useState('')
  const [stageName, setStageName] = useState('')
  const [genres, setGenres] = useState('')
  const [schedulePerformerId, setSchedulePerformerId] = useState(performers[0]?.id ?? '')
  const [catalogPerformerId, setCatalogPerformerId] = useState(performers[0]?.id ?? '')
  const [catalogSearch, setCatalogSearch] = useState('')
  const [catalogSongs, setCatalogSongs] = useState<PerformerSongEntry[]>([])
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogMode, setCatalogMode] = useState<'upsert' | 'replace'>('upsert')
  const [catalogRows, setCatalogRows] = useState('')
  const [editingSong, setEditingSong] = useState<PerformerSongEntry | null>(null)
  const [editSongCode, setEditSongCode] = useState('')
  const [editSongTitle, setEditSongTitle] = useState('')
  const [editSongAliases, setEditSongAliases] = useState('')
  const [editPerformerName, setEditPerformerName] = useState('')
  const [editPerformerGenres, setEditPerformerGenres] = useState('')
  const [editPerformerStatus, setEditPerformerStatus] = useState<'active' | 'inactive'>('active')
  const [showSongHistory,setShowSongHistory]=useState(false)
  const [songSearchInput, setSongSearchInput] = useState('')
  const [songSearch, setSongSearch] = useState('')
  const [songResult, setSongResult] = useState<{ key: string; rows: SongRequestEntry[] | null } | null>(null)
  const songScope = showSongHistory ? 'history' : 'active'
  const songResultKey = `${songScope}:${songSearch}`
  const needsSongLookup = Boolean(songSearch || showSongHistory)
  useEffect(() => {
    if (!needsSongLookup) return
    let active = true
    const params = new URLSearchParams({ queue: songScope, search: songSearch })
    void api.getEndpoint<{data: unknown}>(`/api/staff/song-requests?${params}`).then(response => {
      if (active) setSongResult({ key: songResultKey, rows: songRequests(response.data) })
    }).catch(() => { if (active) setSongResult({ key: songResultKey, rows: null }) })
    return () => { active = false }
  }, [api, needsSongLookup, songScope, songSearch, songResultKey, requests])
  const visibleSongs = needsSongLookup
    ? (songResult?.key === songResultKey ? songResult.rows ?? [] : [])
    : requests.filter(request => ['requested', 'confirming', 'accepted', 'paid'].includes(request.status))
  const [startsAt, setStartsAt] = useState('')
  const [endsAt, setEndsAt] = useState('')
  const [quotes, setQuotes] = useState<Record<string, string>>({})
  const [phaseChoice, setPhaseChoice] = useState<Record<string, PerformancePhaseCode>>({})
  const catalogGeneration = useRef(0)
  const catalogIdentity = useRef(catalogPerformerId)
  catalogIdentity.current = catalogPerformerId
  const writeInFlight = useRef(false)

  const selectedPerformer = performers.find((performer) => performer.id === catalogPerformerId)

  useEffect(() => {
    if (catalogPerformerId === '' && performers[0] !== undefined) setCatalogPerformerId(performers[0].id)
  }, [catalogPerformerId, performers])

  const loadCatalog = useCallback(async (performerId: string, search: string) => {
    if (catalogIdentity.current !== performerId) return
    const generation = ++catalogGeneration.current
    const current = () => generation === catalogGeneration.current && catalogIdentity.current === performerId
    if (performerId === '') { setCatalogSongs([]); return }
    setCatalogLoading(true)
    try {
      const response = await api.getEndpoint<{ data: unknown }>(`/api/staff/performers/${performerId}/songs?search=${encodeURIComponent(search.trim())}&limit=500`)
      if (!current()) return
      setCatalogSongs(performerSongEntries(response.data))
    } catch (error) {
      if (!current()) return
      setNotice(error instanceof Error ? error.message : '歌单读取失败')
    } finally {
      if (current()) setCatalogLoading(false)
    }
  }, [api])

  useEffect(() => {
    setCatalogSongs([])
    setEditingSong(null)
    if (form === 'songs' && catalogPerformerId !== '') void loadCatalog(catalogPerformerId, '')
    return () => { catalogGeneration.current += 1 }
  }, [catalogPerformerId, form, loadCatalog])

  async function run(key: string, operation: () => Promise<unknown>, success: string): Promise<boolean> {
    if (writeInFlight.current) return false
    writeInFlight.current = true
    setBusyKey(key)
    setNotice('')
    try {
      await operation()
      setNotice(success)
      try { await onChanged() } catch { setNotice(`${success}；列表刷新失败，请重新读取，不必再次提交`) }
      return true
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '操作未完成，请核对后重试')
      return false
    } finally {
      writeInFlight.current = false
      setBusyKey(null)
    }
  }

  async function createPerformer(event: React.FormEvent) {
    event.preventDefault()
    const succeeded = await run('performer-create', () => postCommand('/api/staff/performers', {
      code: performerCode.trim(),
      stageName: stageName.trim(),
      profileSnapshot: { genres: genres.split(/[，,]/).map((value) => value.trim()).filter(Boolean) },
      status: 'active',
    }, { idempotencyKey: operationIdempotency('performer-create') }), '演员资料已建立')
    if (!succeeded) return
    setPerformerCode('')
    setStageName('')
    setGenres('')
  }

  function openPerformerEdit() {
    if (selectedPerformer === undefined) { setNotice('请先建立演员资料'); return }
    const rawGenres = selectedPerformer.profileSnapshot.genres
    setEditPerformerName(selectedPerformer.stageName)
    setEditPerformerGenres(Array.isArray(rawGenres) ? rawGenres.filter((value): value is string => typeof value === 'string').join('，') : '')
    setEditPerformerStatus(selectedPerformer.status === 'inactive' ? 'inactive' : 'active')
    setForm(form === 'performer-edit' ? null : 'performer-edit')
  }

  async function updatePerformer(event: React.FormEvent) {
    event.preventDefault()
    if (selectedPerformer === undefined) return
    await run(`performer-update-${selectedPerformer.id}`, () => patchCommand(`/api/staff/performers/${selectedPerformer.id}`, {
      stageName: editPerformerName.trim(),
      profileSnapshot: { ...selectedPerformer.profileSnapshot, genres: editPerformerGenres.split(/[，,]/).map((value) => value.trim()).filter(Boolean) },
      status: editPerformerStatus,
    }, { idempotencyKey: operationIdempotency('performer-update') }), '演员资料已更新，顾客端将读取最新状态')
  }

  async function importSongs(event: React.FormEvent) {
    event.preventDefault()
    if (catalogPerformerId === '') { setNotice('请选择演员'); return }
    let songs: Array<{ code: string | null; title: string; aliases: string[] }>
    try {
      songs = parseSongImportRows(catalogRows)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '歌单格式无效')
      return
    }
    if (songs.length === 0 && catalogMode !== 'replace') { setNotice('追加导入至少需要一首歌曲'); return }
    if (catalogMode === 'replace' && !(await confirmAction({title:'确认替换演员歌单',description:`用当前${songs.length}首歌曲替换该演员的可用歌单后，未列出的歌曲将停用。`,confirmLabel:'确认替换',tone:'danger'}))) return
    const succeeded = await run(`song-import-${catalogPerformerId}`, () => postCommand(`/api/staff/performers/${catalogPerformerId}/songs/import`, {
      sourceName: '员工端批量维护', mode: catalogMode, songs,
    }, { idempotencyKey: operationIdempotency('song-import') }), `已导入${songs.length}首歌曲`)
    if (!succeeded || catalogIdentity.current !== catalogPerformerId) return
    setCatalogRows('')
    await loadCatalog(catalogPerformerId, catalogSearch)
  }

  function beginSongEdit(song: PerformerSongEntry) {
    if (song.performerId !== catalogPerformerId || catalogLoading || !catalogSongs.some((item) => item.id === song.id)) return
    setEditingSong(song)
    setEditSongCode(song.code ?? '')
    setEditSongTitle(song.title)
    setEditSongAliases(song.aliases.join('，'))
  }

  async function updateSong(event: React.FormEvent) {
    event.preventDefault()
    if (editingSong === null || editingSong.performerId !== catalogPerformerId || catalogLoading || !catalogSongs.some((item) => item.id === editingSong.id)) return
    const succeeded = await run(`song-update-${editingSong.id}`, () => patchCommand(`/api/staff/songs/${editingSong.id}`, {
      code: editSongCode.trim() || null,
      title: editSongTitle.trim(),
      aliases: editSongAliases.split(/[，,]/).map((value) => value.trim()).filter(Boolean),
    }, { idempotencyKey: operationIdempotency('song-update') }), '歌曲资料已更新')
    if (!succeeded || catalogIdentity.current !== catalogPerformerId) return
    setEditingSong(null)
    await loadCatalog(catalogPerformerId, catalogSearch)
  }

  async function deactivateSong(song: PerformerSongEntry) {
    if (!(await confirmAction({title:'确认停用歌曲',description:`停用“${song.title}”后，顾客不能再从该演员歌单点选。`,confirmLabel:'确认停用',tone:'danger'}))) return
    if (song.performerId !== catalogPerformerId || catalogIdentity.current !== catalogPerformerId || catalogLoading || !catalogSongs.some((item) => item.id === song.id)) return
    await run(`song-disable-${song.id}`, () => patchCommand(`/api/staff/songs/${song.id}`, { status: 'inactive' }, {
      idempotencyKey: operationIdempotency('song-disable'),
    }), '歌曲已停用')
    await loadCatalog(catalogPerformerId, catalogSearch)
  }

  async function createSchedule(event: React.FormEvent) {
    event.preventDefault()
    const performerId = schedulePerformerId || performers[0]?.id
    if (performerId === undefined) { setNotice('请先建立演员资料'); return }
    let start: string
    let end: string
    try {
      start = beijingDateTimeIso(startsAt)
      end = beijingDateTimeIso(endsAt)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '演出时间无效')
      return
    }
    if (Date.parse(end) <= Date.parse(start)) { setNotice('结束时间必须晚于开始时间'); return }
    const succeeded = await run('schedule-create', () => postCommand('/api/staff/schedules', {
      performerId, startsAt: start, endsAt: end, sortOrder: schedules.length,
    }, { idempotencyKey: operationIdempotency('schedule-create') }), '演出场次已保存并对顾客可见')
    if (!succeeded) return
    setStartsAt('')
    setEndsAt('')
  }

  function transitionSchedule(schedule: ScheduleEntry, targetStatus: 'performing' | 'completed') {
    void run(`schedule-${schedule.id}-${targetStatus}`, () => postCommand(`/api/staff/schedules/${schedule.id}/status`, { targetStatus }, {
      idempotencyKey: operationIdempotency(`schedule-${targetStatus}`),
    }), targetStatus === 'performing' ? '已切换为演出中' : '已标记演出结束')
  }

  function startPhase(schedule: ScheduleEntry) {
    const phaseCode = phaseChoice[schedule.id] ?? 'band_live'
    void run(`phase-${schedule.id}-start`, () => postCommand(
      `/api/staff/customer-experience/schedules/${schedule.id}/performance-phases`,
      { phaseCode, reason: '舞台授权人员确认现场阶段开始' },
      { idempotencyKey: operationIdempotency('performance-phase-start') },
    ), `已开始“${performancePhaseCodeLabel(phaseCode)}”，受阶段限制的推荐将立即按此筛选`)
  }

  async function transitionPhase(event: PerformancePhaseEvent, action: 'end' | 'cancel') {
    if (action === 'cancel' && !(await confirmAction({title:'确认取消现场阶段记录',description:'取消后受阶段限制的商品将停止推荐。',confirmLabel:'确认取消',tone:'danger'}))) return
    void run(`phase-${event.publicId}-${action}`, () => postCommand(
      `/api/staff/customer-experience/performance-phases/${event.publicId}/${action}`,
      { reason: action === 'end' ? '舞台授权人员确认本阶段结束' : '舞台授权人员确认阶段记录取消' },
      { idempotencyKey: operationIdempotency(`performance-phase-${action}`) },
    ), action === 'end' ? '现场阶段已结束' : '现场阶段记录已取消')
  }

  function transitionSong(request: SongRequestEntry, action: 'confirm' | 'reject' | 'performed' | 'cancel') {
    const quotedAmountMinor = Math.round(Number(quotes[request.id] ?? '') * 100)
    const body = action === 'confirm'
      ? { quotedAmountMinor, currency: 'CNY' }
      : {}
    if (action === 'confirm' && (!Number.isFinite(quotedAmountMinor) || quotedAmountMinor < 0)) {
      setNotice('请填写有效的点歌报价；免费可填0')
      return
    }
    void run(`song-${request.id}-${action}`, () => postCommand(`/api/staff/song-requests/${request.id}/${action}`, body, {
      idempotencyKey: operationIdempotency(`song-${action}`),
    }), action === 'confirm' ? '点歌需求已接受' : action === 'reject' ? '点歌需求已拒绝' : action === 'performed' ? '已记录演唱完成' : '点歌需求已取消')
  }

  return <div className="staff-module-body">
    <div className="staff-module-summary performance-overview"><span><CalendarClock size={18} /></span><div><strong>{performancePhase(view?.phase)}</strong><small>{schedules.length} 个演出时段 · {requests.length} 条点歌需求</small></div></div>
    {notice !== '' && <p className="staff-module-notice" role="status">{notice}</p>}
    {stalePhases.map((phase) => <div key={phase.publicId} className="staff-performance-phase staff-performance-phase-alert"><div><strong>发现未关闭的阶段记录</strong><small>{phase.performerStageName} · {performancePhaseCodeLabel(phase.phaseCode)}；对应场次已不在演出中，受限商品已停止推荐。</small></div>{canManagePhase && <div><button type="button" className="is-danger" disabled={busyKey !== null} onClick={() => transitionPhase(phase, 'cancel')}>取消过期记录</button></div>}</div>)}
    {schedules.length === 0 ? <EmptyState text="今日暂无演出排班" /> : <div className="staff-module-list">
      {schedules.map((schedule) => {
        const activePhase = phases.find((phase) => phase.scheduleId === schedule.id && phase.status === 'active')
        return <article key={schedule.id} className={schedule.status === 'performing' ? 'has-performance-phase' : undefined}>
          <div><strong>{schedule.performerStageName}</strong><small>{formatTime(schedule.startsAt)} - {formatTime(schedule.endsAt)}</small></div>
          <div className="staff-inline-actions"><em>{scheduleStatus(schedule.status)}</em>{canManage && schedule.status === 'scheduled' && <button type="button" disabled={busyKey !== null} onClick={() => transitionSchedule(schedule, 'performing')}>开始</button>}{canManage && schedule.status === 'performing' && activePhase === undefined && <button type="button" disabled={busyKey !== null} onClick={() => transitionSchedule(schedule, 'completed')}>结束整场</button>}</div>
          {schedule.status === 'performing' && <div className="staff-performance-phase">
            {activePhase === undefined
              ? <>
                <div><strong>推荐阶段尚未确认</strong><small>受阶段限制的商品当前不会进入推荐。</small></div>
                {canManagePhase && <div><select aria-label="现场演出阶段" value={phaseChoice[schedule.id] ?? 'band_live'} onChange={(event) => setPhaseChoice((current) => ({ ...current, [schedule.id]: event.target.value as PerformancePhaseCode }))}><option value="before_show">演出前</option><option value="acoustic">不插电</option><option value="band_live">乐队现场</option><option value="intermission">中场</option><option value="after_show">演出后</option></select><button type="button" disabled={busyKey !== null} onClick={() => startPhase(schedule)}>开始阶段</button></div>}
              </>
              : <>
                <div><strong>{performancePhaseCodeLabel(activePhase.phaseCode)}</strong><small>{formatTime(activePhase.startedAt)} 开始 · 已作为推荐硬门禁</small></div>
                {canManagePhase && <div><button type="button" disabled={busyKey !== null} onClick={() => transitionPhase(activePhase, 'end')}>结束阶段</button><button type="button" className="is-danger" disabled={busyKey !== null} onClick={() => transitionPhase(activePhase, 'cancel')}>取消记录</button></div>}
              </>}
          </div>}
        </article>
      })}
    </div>}
    {(canManage || auth.permissions.includes('song.view')) && <section className="staff-song-requests">
      <header className="staff-control-heading"><h2>{showSongHistory ? '已处理点歌' : '点歌待办'}</h2><button type="button" aria-pressed={showSongHistory} onClick={() => setShowSongHistory(value=>!value)}>{showSongHistory?'返回待办':'查看已处理点歌'}</button></header>
      <form className="staff-inline-actions" onSubmit={event => { event.preventDefault(); setSongResult(null); const term = songSearchInput.trim(); if (term !== songSearch) setSongSearch(term); else void onChanged() }}>
        <input type="search" aria-label="搜索歌名或点歌编号" placeholder="歌名或点歌编号" maxLength={120} value={songSearchInput} onChange={event => setSongSearchInput(event.target.value)} />
        <button type="submit">搜索点歌</button>
      </form>
      {visibleSongs.length === 0 && <p role="status">{needsSongLookup && songResult?.key !== songResultKey ? '正在读取点歌…' : needsSongLookup && songResult?.rows === null ? '点歌列表暂未读取，请重新搜索' : '暂无匹配的点歌记录'}</p>}
      {visibleSongs.map((request) => <article key={request.id}><div><strong>{request.songTitle}</strong><span>{songStatus(request.status)}</span></div>{canManage && ['requested','confirming'].includes(request.status) && <div className="staff-song-actions"><label>报价<NumberInputWithUnit inputMode="decimal" unit="元" value={quotes[request.id] ?? ''} onChange={(event) => setQuotes((current) => ({ ...current, [request.id]: event.target.value }))} placeholder="0" /></label><button type="button" disabled={busyKey !== null} onClick={() => transitionSong(request, 'confirm')}>接受</button><button type="button" className="is-danger" disabled={busyKey !== null} onClick={() => transitionSong(request, 'reject')}>拒绝</button></div>}{canManage && request.status === 'paid' && <button type="button" disabled={busyKey !== null} onClick={() => transitionSong(request, 'performed')}>已演唱</button>}{canManage && request.status === 'accepted' && <button type="button" className="is-danger" disabled={busyKey !== null} onClick={() => transitionSong(request, 'cancel')}>取消</button>}</article>)}</section>}
    {performerState === 'loading' && <p role="status">正在读取演员档案…</p>}
    {performerState === 'error' && <p role="status">演员档案暂未读到。<button type="button" onClick={() => void onChanged()}>重新读取演员档案</button></p>}
    {canManage && <div className="staff-module-actions"><button type="button" onClick={() => setForm(form === 'performer' ? null : 'performer')}>新增演员</button><button type="button" disabled={performerState !== null || performers.length === 0} onClick={openPerformerEdit}>编辑演员</button><button type="button" disabled={performerState !== null || performers.length === 0} onClick={() => setForm(form === 'songs' ? null : 'songs')}>维护歌单</button><button type="button" onClick={() => setForm(form === 'schedule' ? null : 'schedule')}>新增演出场次</button></div>}
    {form === 'performer' && <form className="staff-module-form" onSubmit={(event) => void createPerformer(event)}><header><strong>新增演员资料</strong><small>演员资料和歌单需分别保存</small></header><label>演员编号<input required pattern="[A-Za-z0-9][A-Za-z0-9_.-]{0,63}" value={performerCode} onChange={(event) => setPerformerCode(event.target.value)} placeholder="例如 singer-liyan" /></label><label>艺名<input required maxLength={120} value={stageName} onChange={(event) => setStageName(event.target.value)} /></label><label>风格标签<input value={genres} onChange={(event) => setGenres(event.target.value)} placeholder="爵士，流行" /></label><button type="submit" disabled={busyKey !== null}>{busyKey === 'performer-create' ? '保存中' : '保存演员'}</button></form>}
    {form === 'performer-edit' && selectedPerformer !== undefined && <form className="staff-module-form" onSubmit={(event) => void updatePerformer(event)}><header><strong>编辑演员资料</strong><small>演员编号 {selectedPerformer.code} 保持不变；停用后不再进入顾客可选排班。</small></header><label>演员<select value={catalogPerformerId} onChange={(event) => { setCatalogPerformerId(event.target.value); const next = performers.find((item) => item.id === event.target.value); if (next) { setEditPerformerName(next.stageName); setEditPerformerStatus(next.status === 'inactive' ? 'inactive' : 'active'); const value = next.profileSnapshot.genres; setEditPerformerGenres(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').join('，') : '') } }}>{performers.map((performer) => <option value={performer.id} key={performer.id}>{performer.stageName}</option>)}</select></label><label>艺名<input required maxLength={120} value={editPerformerName} onChange={(event) => setEditPerformerName(event.target.value)} /></label><label>风格标签<input value={editPerformerGenres} onChange={(event) => setEditPerformerGenres(event.target.value)} /></label><label>可用状态<select value={editPerformerStatus} onChange={(event) => setEditPerformerStatus(event.target.value as 'active' | 'inactive')}><option value="active">启用</option><option value="inactive">停用</option></select></label><button type="submit" disabled={busyKey !== null}>保存演员变更</button></form>}
    {form === 'songs' && <section className="staff-song-catalog"><header><div><strong>演员歌单</strong><small>可搜索、批量导入、逐首修改；点歌次数来自真实请求记录。</small></div><label>演员<select value={catalogPerformerId} onChange={(event) => setCatalogPerformerId(event.target.value)}>{performers.map((performer) => <option value={performer.id} key={performer.id}>{performer.stageName}</option>)}</select></label></header><div className="staff-song-search"><label><span className="sr-only">搜索歌名、编号或别名</span><input value={catalogSearch} onChange={(event) => setCatalogSearch(event.target.value)} placeholder="搜索歌名、编号或别名" /></label><button type="button" disabled={catalogLoading} onClick={() => void loadCatalog(catalogPerformerId, catalogSearch)}>{catalogLoading ? '搜索中' : '搜索'}</button></div><form className="staff-song-import" onSubmit={(event) => void importSongs(event)}><header><strong>批量导入</strong><small>每行格式：编号 | 歌名 | 别名1,别名2。编号和别名可留空。</small></header><textarea value={catalogRows} onChange={(event) => setCatalogRows(event.target.value)} rows={5} placeholder={'SONG-001 | 后来 | Hou Lai\n | 月亮代表我的心 | 月亮'} /><label>导入方式<select value={catalogMode} onChange={(event) => setCatalogMode(event.target.value as 'upsert' | 'replace')}><option value="upsert">追加或更新</option><option value="replace">整份替换</option></select></label><button type="submit" disabled={busyKey !== null}>开始导入</button></form>{editingSong !== null && <form className="staff-song-edit" onSubmit={(event) => void updateSong(event)}><strong>修改单曲</strong><label>编号<input value={editSongCode} onChange={(event) => setEditSongCode(event.target.value)} /></label><label>歌名<input required value={editSongTitle} onChange={(event) => setEditSongTitle(event.target.value)} /></label><label>别名<input value={editSongAliases} onChange={(event) => setEditSongAliases(event.target.value)} /></label><div><button type="submit" disabled={busyKey !== null}>保存</button><button type="button" onClick={() => setEditingSong(null)}>取消</button></div></form>}<div className="staff-song-catalog-list">{catalogSongs.length === 0 ? <p>{catalogLoading ? '正在读取歌单' : '暂无匹配歌曲'}</p> : catalogSongs.map((song) => <article key={song.id}><div><strong>{song.title}</strong><small>{song.code ?? '无编号'}{song.aliases.length > 0 ? ` · ${song.aliases.join('、')}` : ''}</small><span>点歌 {song.requestCount} 次 · 已演唱 {song.performedCount} 次</span></div><div><button type="button" onClick={() => beginSongEdit(song)}>修改</button><button type="button" className="is-danger" onClick={() => void deactivateSong(song)}>停用</button></div></article>)}</div></section>}
    {form === 'schedule' && <form className="staff-module-form" onSubmit={(event) => void createSchedule(event)}><header><strong>新增演出场次</strong><small>保存后立即进入当前排班并对顾客可见，请先核对时间。</small></header><label>演员<select required value={schedulePerformerId || performers[0]?.id || ''} onChange={(event) => setSchedulePerformerId(event.target.value)}><option value="">请选择</option>{performers.filter((performer) => performer.status === 'active').map((performer) => <option value={performer.id} key={performer.id}>{performer.stageName}</option>)}</select></label><label>开始时间<input required type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} /></label><label>结束时间<input required type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} /></label><button type="submit" disabled={busyKey !== null || performers.length === 0}>{busyKey === 'schedule-create' ? '保存中' : '确认保存并展示'}</button></form>}
    {canManage&&<MonthlySchedulePanel api={api} auth={auth} performers={performers} onChanged={onChanged}/>}
    <PerformanceRevisionPanel api={api} auth={auth} schedules={schedules} onChanged={onChanged} />
  </div>
}

function InventoryModule({ api, auth, view, onChanged }: { api: NormalizedApiClient; auth: StaffAuthView; view: InventoryView | null; onChanged(): Promise<void> }) {
  const { confirmAction } = useConfirmationDialog()
  const canManageCatalog = auth.permissions.includes('catalog.product.manage')
  const canViewInventoryCost = auth.permissions.includes('inventory.cost.view')
  const canPublishBeverage = canManageCatalog && canViewInventoryCost
  const [mode, setMode] = useState<'create' | 'edit' | 'count' | 'waste' | 'receive' | 'bind' | 'cost-correct' | null>(null)
  const [itemId, setItemId] = useState('')
  const [quantity, setQuantity] = useState('')
  const [reason, setReason] = useState('')
  const [scanCode, setScanCode] = useState('')
  const [receiptSearch, setReceiptSearch] = useState('')
  const [receiptInventoryItemId, setReceiptInventoryItemId] = useState('')
  const [scannerOpen, setScannerOpen] = useState(false)
  const [batchCode, setBatchCode] = useState('')
  const [packages, setPackages] = useState('1')
  const [totalCostYuan, setTotalCostYuan] = useState('')
  const [costCorrectionYuan, setCostCorrectionYuan] = useState('')
  const [costCorrectionReason, setCostCorrectionReason] = useState('')
  const [supplierName, setSupplierName] = useState('')
  const [packageQuantity, setPackageQuantity] = useState('1')
  const [codeType, setCodeType] = useState<'barcode' | 'qr'>('barcode')
  const [newItemSku, setNewItemSku] = useState('')
  const [newItemName, setNewItemName] = useState('')
  const [newItemBaseUnit, setNewItemBaseUnit] = useState<'ml' | 'g' | 'piece'>('ml')
  const [newItemCategoryCode, setNewItemCategoryCode] = useState('')
  const [newItemPackageVolumeMl, setNewItemPackageVolumeMl] = useState('')
  const [newItemLowStockThreshold, setNewItemLowStockThreshold] = useState('')
  const [allStockRows, setAllStockRows] = useStaffViewState('inventory:all-rows', false)
  const [stockQuery, setStockQuery] = useStaffViewState('inventory:query', '')
  const [categoryFilter, setCategoryFilter] = useStaffViewState('inventory:category', 'all')
  const [lowStockOnly, setLowStockOnly] = useState(false)
  const [pendingReceipt, setPendingReceipt] = useState<PurchaseReceiptCommandView | null>(null)
  const receiptCreate = useMemo(() => new DurableStaffCommand<PurchaseReceiptInput, PurchaseReceiptCommandView>(
    `${auth.session.id}:inventory-receipt-create`,
    (body, key) => api.postEndpoint<PurchaseReceiptCommandView>('/api/inventory/receipts', body, { idempotencyKey: `inventory-receipt-create-${key}` }),
    typeof window === 'undefined' ? undefined : window.sessionStorage,
  ), [api, auth.session.id])
  const [recoverableReceipt, setRecoverableReceipt] = useState(() => Boolean(receiptCreate.pending()))
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [recipeProductId, setRecipeProductId] = useState<string | null>(null)
  const [createdRecipeItem, setCreatedRecipeItem] = useState<{ productId: string; item: CreatedInventoryItem } | null>(null)
  const [unknownBarcode, setUnknownBarcode] = useState('')
  const [bindingForReceipt, setBindingForReceipt] = useState(false)
  const [catalogOpenRequest, setCatalogOpenRequest] = useState(0)
  const [publishProducts, setPublishProducts] = useState<InventoryPublishProduct[]>([])
  const [publishProductId, setPublishProductId] = useState('')
  const [publishPreview, setPublishPreview] = useState<InventoryPublishPreview | null>(null)
  useEffect(() => {
    const dirty = mode === 'create' && Boolean(newItemSku || newItemName || newItemPackageVolumeMl || newItemLowStockThreshold)
      || mode === 'receive' && !pendingReceipt && !recoverableReceipt && Boolean(scanCode || receiptInventoryItemId || totalCostYuan || batchCode || supplierName)
    if (!dirty) return
    const confirmLeave = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', confirmLeave)
    return () => window.removeEventListener('beforeunload', confirmLeave)
  }, [mode, newItemSku, newItemName, newItemPackageVolumeMl, newItemLowStockThreshold, pendingReceipt, recoverableReceipt, scanCode, receiptInventoryItemId, totalCostYuan, batchCode, supplierName])
  const loadPublishProducts = useCallback(async () => {
    if (!canPublishBeverage) { setPublishProducts([]); setPublishProductId(''); return }
    try {
      const products = await loadAllCatalogProductsForInventory(api)
      const candidates = products.flatMap((product): InventoryPublishProduct[] => (
        isRecord(product) && typeof product.id === 'string' && typeof product.name === 'string'
          && typeof product.code === 'string' && typeof product.status === 'string'
          && product.inventoryControlMode === 'tracked' && product.productKind === 'single'
          ? [{
            id: product.id,
            name: product.name,
            code: product.code,
            status: product.status,
            inventoryControlMode: 'tracked',
            productKind: 'single',
            salesSpecificationType: inventorySalesSpecificationType(isRecord(product.productSnapshot)
              ? product.productSnapshot.salesSpecificationType : null),
          }]
          : []
      ))
      setPublishProducts(candidates)
      setPublishProductId((current) => candidates.some((product) => product.id === current) ? current : '')
    } catch { setPublishProducts([]); setPublishProductId('') }
  }, [api, canPublishBeverage])
  useEffect(() => { void loadPublishProducts() }, [loadPublishProducts])
  if (view === null) return <div className="staff-module-body"><TaskSections label="库存工作" sections={[
    { id:'stock', label:'收货与库存', content:<p role="status">库存概要尚未读到。</p> },
    { id:'products', label:'商品与上架', visible:canManageCatalog, content:<CatalogManagementPanel api={api} auth={auth} placement="inventory" openRequest={catalogOpenRequest} /> },
  ]} /></div>
  const lowStock = view.items.filter((item) => item.lowStock)
  const stockKeyword = stockQuery.trim().toLocaleLowerCase()
  const visibleItems = [...lowStock, ...view.items.filter((item) => !item.lowStock)]
    .filter(item => (!lowStockOnly || item.lowStock) && (categoryFilter === 'all' || item.categoryCode === categoryFilter)
      && (!stockKeyword || item.name.toLocaleLowerCase().includes(stockKeyword) || item.sku.toLocaleLowerCase().includes(stockKeyword)))
  const firstStockCount = Math.max(5, lowStock.length)
  const showShortList = !lowStockOnly && !stockKeyword && categoryFilter === 'all' && !allStockRows
  const displayedItems = showShortList ? visibleItems.slice(0, firstStockCount) : visibleItems
  const canCount = auth.permissions.includes('inventory.count')
  const canWaste = auth.permissions.includes('inventory.waste')
  const canReceive = auth.permissions.includes('inventory.receive')
  const canManage = auth.permissions.includes('inventory.manage')
  const canBindBarcode = canManage || auth.permissions.includes('inventory.barcode.bind')
  const canCorrectInventoryCost = canViewInventoryCost && auth.permissions.includes('inventory.cost.correct')
  const draftReceipts = view.receipts.filter((receipt) => receipt.status === 'draft' && receipt.id !== pendingReceipt?.id)
  const receivedReceipts = view.receipts.filter((receipt) => receipt.status === 'received').slice(0, 8)
  const operationalItems = view.items
  const legacyLiquidItems = view.items.filter((item) => requiresMillilitreInventoryMigration(item.categoryCode, item.baseUnit))
  const unboundItems = view.items.filter(item => item.hasActiveBarcode === false)
  const bindableItems = view.items
  const selectedBindableItem = bindableItems.find((item) => item.id === itemId) ?? null
  const selectedReceiptItem = bindableItems.find((item) => item.id === receiptInventoryItemId) ?? null
  const selectedOperationalItem = operationalItems.find((item) => item.id === itemId) ?? null
  const selectedEditItem = view.items.find((item) => item.id === itemId) ?? null
  const selectedCostCorrectionItem = view.items.find((item) => item.id === itemId) ?? null
  const newItemUsesMillilitres = isLiquidInventoryCategory(newItemCategoryCode)

  const modeLabel: Record<Exclude<typeof mode, null>, string> = {
    create: '新建库存物料', edit: '编辑物料资料', receive: '收货登记', bind: '首次绑定条码', count: '单项盘点', waste: '登记损耗', 'cost-correct': '核对后更正成本',
  }

  function chooseMode(nextMode: Exclude<typeof mode, null>) {
    if (nextMode === 'create' && mode !== 'create') {
      setNewItemSku(''); setNewItemName(''); setNewItemCategoryCode(''); setNewItemBaseUnit('piece')
      setNewItemPackageVolumeMl(''); setNewItemLowStockThreshold('')
    }
    setRecipeProductId(null)
    setBindingForReceipt(false)
    setUnknownBarcode('')
    const next = mode === nextMode ? null : nextMode
    setMode(next)
    setNotice(next === null ? `已收起“${modeLabel[nextMode]}”` : `已切换至“${modeLabel[nextMode]}”，请填写并确认后再提交`)
    if (nextMode !== 'receive') setPendingReceipt(null)
  }

  function openBarcodeBinding(item: InventoryItemView | undefined, fromReceipt: boolean) {
    setMode('bind')
    setRecipeProductId(null)
    setBindingForReceipt(fromReceipt)
    setItemId(item?.id ?? '')
    setPackageQuantity(item?.baseUnit === 'ml' ? item.packageVolumeMl ?? '' : '1')
    setScanCode(fromReceipt ? unknownBarcode : '')
    setCodeType('barcode')
    setNotice('请核对实物包装、物料和每包装数量。')
    requestAnimationFrame(() => document.querySelector('.inventory-bind-form')?.scrollIntoView({block:'center'}))
  }

  function acceptScan(code: string) {
    if (code !== scanCode) setPackages('')
    setScanCode(code)
    setReceiptInventoryItemId('')
    setScannerOpen(false)
    setNotice('条码已识别，请核对后继续')
  }

  async function createInventoryItem(event: React.FormEvent) {
    event.preventDefault()
    if (busy) return
    const sku = newItemSku.trim()
    const name = newItemName.trim()
    const threshold = newItemLowStockThreshold.trim()
    const packageVolumeMl = newItemPackageVolumeMl.trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(sku)) { setNotice('物料编号需为1至64位字母、数字、点、下划线或连字符'); return }
    if (name.length < 2 || name.length > 200) { setNotice('请填写2至200字的酒水物料名称'); return }
    if (threshold !== '' && !/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(threshold)) { setNotice('安全库存必须是非负数字'); return }
    if (packageVolumeMl !== '' && !isPositiveInventoryDecimal(packageVolumeMl)) { setNotice('净含量必须是大于0的毫升数'); return }
    setBusy(true)
    setNotice('')
    try {
      const item = await api.postEndpoint<CreatedInventoryItem>('/api/inventory/items', {
        sku,
        name,
        itemType: newItemUsesMillilitres
          ? 'bottle'
          : newItemBaseUnit === 'g'
            ? 'ingredient'
            : newItemCategoryCode.startsWith('food.')
              ? 'food'
              : 'consumable',
        baseUnit: newItemBaseUnit,
        categoryCode: newItemCategoryCode,
        lowStockThreshold: threshold === '' ? null : threshold,
        packageVolumeMl: packageVolumeMl === '' ? null : packageVolumeMl,
        wholeUnitCount: newItemBaseUnit === 'piece',
        reasonableWasteQuantity: '0',
      }, { idempotencyKey: operationIdempotency('inventory-item-create') })
      setItemId(item.id)
      setNewItemSku('')
      setNewItemName('')
      setNewItemPackageVolumeMl('')
      setNewItemLowStockThreshold('')
      if (recipeProductId) {
        setCreatedRecipeItem({productId: recipeProductId, item})
        setRecipeProductId(null)
        setMode(null)
        openTaskSection('products')
      } else {
        setMode('bind')
        setPackageQuantity(item.baseUnit === 'ml' ? item.packageVolumeMl ?? '' : '1')
        setScanCode('')
      }
      setNotice(recipeProductId ? `${item.name} 已建立` : `${item.name} 已建立。下一步可绑定实物包装码。`)
      try { await onChanged() } catch { setNotice(`${item.name} 已建立。库存列表刷新失败，请重新读取。`) }
    } catch (error) {
      setNotice(inventoryActionMessage(error, '酒水物料未建立'))
    } finally {
      setBusy(false)
    }
  }

  function startQuickCount(item: InventoryItemView) {
    setItemId(item.id); setMode('count'); setQuantity(''); setReason('')
    setNotice(`录入“${item.name}”的实际库存，提交后仍由原审批岗位复核。`)
    requestAnimationFrame(() => {
      const form = document.getElementById('inventory-quick-count')
      form?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      form?.querySelector<HTMLInputElement>('input[inputmode="decimal"]')?.focus({ preventScroll: true })
    })
  }

  function startEditInventoryItem(item: InventoryItemView) {
    setItemId(item.id)
    setNewItemName(item.name)
    setNewItemCategoryCode(item.categoryCode)
    setNewItemPackageVolumeMl(item.packageVolumeMl ?? '')
    setNewItemLowStockThreshold(item.lowStockThreshold ?? '')
    setMode('edit')
    setNotice(`正在编辑“${item.name}”；物料编号和库存单位在已有流水后不允许直接改写。`)
  }

  async function updateInventoryItem(event: React.FormEvent) {
    event.preventDefault()
    if (busy) return
    if (view === null) { setNotice('库存数据暂时不可用，请刷新后重试'); return }
    const item = view?.items.find((candidate) => candidate.id === itemId)
    const name = newItemName.trim()
    const threshold = newItemLowStockThreshold.trim()
    const packageVolumeMl = newItemPackageVolumeMl.trim()
    if (item === undefined) { setNotice('请选择要编辑的库存物料'); return }
    if (name.length < 2 || name.length > 200) { setNotice('请填写2至200字的物料名称'); return }
    if (threshold !== '' && !/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(threshold)) { setNotice('安全库存必须是非负数字'); return }
    if (packageVolumeMl !== '' && !isPositiveInventoryDecimal(packageVolumeMl)) { setNotice('净含量必须是大于0的毫升数'); return }
    setBusy(true)
    setNotice('')
    try {
      const saved = await api.patchEndpoint<InventoryItemView>(`/api/inventory/items/${item.id}`, {
        name,
        categoryCode: newItemCategoryCode,
        lowStockThreshold: threshold === '' ? null : threshold,
        packageVolumeMl: packageVolumeMl === '' ? null : packageVolumeMl,
      }, { idempotencyKey: operationIdempotency('inventory-item-update') })
      setMode(null)
      setNotice(`${saved.name} 的品类、净含量和安全库存已保存并从服务端读回。`)
      await onChanged()
    } catch (error) {
      setNotice(inventoryActionMessage(error, '物料资料未保存'))
    } finally {
      setBusy(false)
    }
  }

  async function submitInventoryAction(event: React.FormEvent) {
    event.preventDefault()
    if (mode === null || busy) return
    if (!itemId || !/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(quantity)) { setNotice('请选择物料并填写有效数量'); return }
    const selectedItem = view?.items.find((item) => item.id === itemId)
    if (selectedItem === undefined) { setNotice('所选物料已不可用，请重新选择'); return }
    const storedQuantity = inventoryQuantityForStorage(
      quantity,
      selectedItem.categoryCode,
      selectedItem.baseUnit,
      selectedItem.packageVolumeMl,
    )
    if (storedQuantity === null) {
      setNotice(`“${selectedItem.name}”缺少有效的单瓶净含量，无法把毫升安全换算为历史库存数量；请先补全物料资料`)
      return
    }
    setBusy(true)
    setNotice('')
    try {
      if (mode === 'count') {
        const body = {
          lines: [{ inventoryItemId: itemId, countedQuantity: storedQuantity, reason: reason.trim() || null }],
          note: '员工端单项盘点',
        }
        await executeRecoverableCommand(`inventory-count:${auth.employee.id}`, body,
          operationIdempotency('inventory-count'), async (key) => {
            const count = await api.postEndpoint<{ id: string }>('/api/inventory/stock-counts', body,
              { idempotencyKey: `${key}:create` })
            return api.postEndpoint(`/api/inventory/stock-counts/${count.id}/submit`, {},
              { idempotencyKey: `${key}:submit` })
          })
        setNotice('盘点已提交，等待有审批权限的岗位复核')
      }
      setQuantity('')
      setReason('')
      await onChanged()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '库存操作未完成')
    } finally {
      setBusy(false)
    }
  }

  async function submitCostCorrection(event: React.FormEvent) {
    event.preventDefault()
    if (busy) return
    const unitCostMinor = yuanUnitInputToMinorDecimal(costCorrectionYuan)
    const correctionReason = costCorrectionReason.trim()
    const item = view?.items.find((candidate) => candidate.id === itemId)
    if (item === undefined) { setNotice('请选择要核对成本的库存物料'); return }
    if (unitCostMinor === null) { setNotice('请填写有效的当前单位成本，最多保留八位小数'); return }
    if (correctionReason.length < 2 || correctionReason.length > 500) { setNotice('请填写2至500字的更正原因'); return }
    if (!(await confirmAction({
      title: '确认更正当前库存成本',
      description: `将“${item.name}”当前加权单位成本更正为 ¥${costCorrectionYuan.trim()}/${inventoryUnitLabel(item.baseUnit)}。这不会改写历史订单成本，但会自动重算仍在售商品和组合的后续成本。`,
      confirmLabel: '确认更正',
      tone: 'danger',
    }))) return
    setBusy(true)
    setNotice('')
    try {
      const result = await api.postEndpoint<{
        previousWeightedUnitCostMinor: string | null
        weightedUnitCostMinor: string
        differenceWeightedUnitCostMinor: string | null
      }>(`/api/inventory/items/${item.id}/cost-corrections`, {
        weightedUnitCostMinor: unitCostMinor,
        reason: correctionReason,
      }, { idempotencyKey: operationIdempotency('inventory-cost-correction') })
      setCostCorrectionYuan('')
      setCostCorrectionReason('')
      const unitLabel = inventoryUnitLabel(item.baseUnit)
      setNotice(`${item.name} 的当前单位成本已由 ${result.previousWeightedUnitCostMinor === null ? '待补' : `¥${formatInventoryUnitCostMinor(result.previousWeightedUnitCostMinor, item.baseUnit)}/${unitLabel}`} 更正为 ¥${formatInventoryUnitCostMinor(result.weightedUnitCostMinor, item.baseUnit)}/${unitLabel}${result.differenceWeightedUnitCostMinor === null ? '' : `（变动 ${formatSignedInventoryMinorDecimal(result.differenceWeightedUnitCostMinor)}/${unitLabel}）`}；后续配方和组合成本已自动重算，历史订单成本不变。`)
      await onChanged()
    } catch (error) {
      setNotice(inventoryActionMessage(error, '库存成本更正未保存'))
    } finally {
      setBusy(false)
    }
  }

  async function createReceipt(event: React.FormEvent) {
    event.preventDefault()
    if (busy || pendingReceipt !== null || recoverableReceipt) return
    const normalizedCode = scanCode.trim()
    const optionalBatchCode = batchCode.trim()
    const totalCostMinor = yuanInputToMinor(totalCostYuan)
    const directItem = view?.items.find((item) => item.id === receiptInventoryItemId) ?? null
    const usesPackageQuantity = normalizedCode !== '' || directItem?.baseUnit === 'ml'
    if (normalizedCode !== '' && (normalizedCode.length < 3 || normalizedCode.length > 128)) { setNotice('请扫描或输入有效条码'); return }
    if (normalizedCode === '' && receiptInventoryItemId === '') { setNotice('请扫描条码或选择已建档酒款'); return }
    if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(packages) || packages === '0') { setNotice(`请填写有效的${usesPackageQuantity ? '包装数量' : `实际入库数量（${inventoryUnitLabel(directItem?.baseUnit ?? '')}）`}`); return }
    if (totalCostMinor === null) { setNotice('本次总额最多保留两位小数'); return }
    setBusy(true)
    setNotice('')
    try {
      const body = {
        supplierSnapshot: supplierName.trim() === '' ? {} : { name: supplierName.trim() },
        currency: 'CNY',
        invoiceTotalMinor: totalCostMinor,
        note: '员工手机扫码创建，待实物验收确认',
        lines: [{
          ...(normalizedCode === '' ? { inventoryItemId: receiptInventoryItemId } : { scanCode: normalizedCode }),
          batchCode: optionalBatchCode === '' ? undefined : optionalBatchCode,
          ...(usesPackageQuantity ? { packages } : { quantity: packages }),
          totalCostMinor,
          metadata: { entryMethod: normalizedCode === '' ? 'staff_mobile_selection' : 'staff_mobile_camera' },
        }],
      }
      const receipt = await receiptCreate.submit(body)
      setPendingReceipt(receipt)
      setNotice('收货单已建立，库存尚未增加。请核对实物后进行第二次确认。')
      await receiptCreate.refresh(onChanged)
    } catch (error) {
      if (error instanceof NormalizedApiError && error.code === 'INVENTORY_BARCODE_UNBOUND') {
        setUnknownBarcode(normalizedCode)
        setNotice('该包装码尚未绑定，请手选物料收货或先绑定实物包装码。')
      } else setNotice(inventoryActionMessage(error, '收货单未建立'))
    } finally {
      setRecoverableReceipt(Boolean(receiptCreate.pending()))
      setBusy(false)
    }
  }

  async function recoverReceiptCreation() {
    if (busy) return
    setBusy(true)
    try {
      const attempt = receiptCreate.pending()
      const receipt = await receiptCreate.recover()
      const line = attempt?.body.lines[0]
      if (line) {
        setScanCode(line.scanCode ?? ''); setReceiptInventoryItemId(line.inventoryItemId ?? '')
        setBatchCode(line.batchCode ?? ''); setPackages(line.packages ?? line.quantity ?? '1')
        setTotalCostYuan(formatInventoryMinorString(line.totalCostMinor))
      }
      setMode('receive'); setPendingReceipt(receipt)
      setNotice('已找回原收货单，请核对实物。')
      await receiptCreate.refresh(onChanged)
    } catch (error) { setNotice(inventoryActionMessage(error, '原收货单结果待核对，请重试原请求')) }
    finally { setRecoverableReceipt(Boolean(receiptCreate.pending())); setBusy(false) }
  }

  async function confirmReceipt(receipt: { id: string }) {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      await api.postEndpoint<PurchaseReceiptCommandView>(`/api/inventory/receipts/${receipt.id}/receive`, {}, {
        idempotencyKey: operationIdempotency('inventory-receipt-confirm'),
      })
      setNotice('实物已确认入库，库存数量已更新')
      setPublishPreview(null)
      if (pendingReceipt?.id === receipt.id) {
        setPendingReceipt(null)
        setScanCode('')
        setReceiptInventoryItemId('')
        setBatchCode('')
        setPackages('1')
        setTotalCostYuan('')
        setSupplierName('')
      }
      await onChanged()
    } catch (error) {
      setNotice(inventoryActionMessage(error, '入库确认未完成'))
    } finally {
      setBusy(false)
    }
  }

  async function previewReceiptAndPublish(receipt: { id: string }) {
    if (busy) return
    if (!publishProductId) { setNotice('请先选择这次入库要关联发布的酒水商品和销售规格'); return }
    setBusy(true)
    setNotice('')
    try {
      const result = await api.postEndpoint<InventoryPublishPreview>(`/api/inventory/receipts/${receipt.id}/receive-and-publish-preview`, {
        productId: publishProductId,
      }, { idempotencyKey: operationIdempotency('inventory-receipt-publish-preview') })
      setPublishPreview(result)
      setNotice('发布预览已按本次收货成本、正式配方、实时库存和渠道生成；请逐项核对后再确认。')
    } catch (error) {
      setPublishPreview(null)
      setNotice(inventoryActionMessage(error, '发布预览未生成；入库与商品状态均未改变'))
    } finally { setBusy(false) }
  }

  async function confirmReceiptAndPublish(receipt: { id: string }) {
    if (busy) return
    if (!publishProductId) { setNotice('请先选择这次入库要关联发布的酒水商品'); return }
    if (publishPreview?.receiptId !== receipt.id || publishPreview.productId !== publishProductId) {
      setNotice('请先为当前收货单和商品生成发布预览，再确认入库发布')
      return
    }
    if (!(await confirmAction({title:'确认入库并发布',description:`按预览入库并发布“${publishPreview.productName}”？\n成本 ¥${formatInventoryMinor(publishPreview.costAmountMinor)} / 份，售价 ¥${formatInventoryMinor(publishPreview.standardPriceMinor)}，可售 ${publishPreview.sellableServings} 份。`,confirmLabel:'确认入库发布'}))) return
    setBusy(true)
    setNotice('')
    try {
      const result = await api.postEndpoint<{ productName: string; costAmountMinor: number; standardPriceMinor: number; grossProfitMinor: number }>(`/api/inventory/receipts/${receipt.id}/receive-and-publish`, {
        productId: publishProductId,
      }, { idempotencyKey: operationIdempotency('inventory-receipt-publish') })
      setNotice(`${result.productName} 已按本次收货成本 ¥${formatInventoryMinor(result.costAmountMinor)}/份完成入库发布；售价 ¥${formatInventoryMinor(result.standardPriceMinor)}，单份毛利 ¥${formatInventoryMinor(result.grossProfitMinor)}。`)
      if (pendingReceipt?.id === receipt.id) {
        setPendingReceipt(null); setScanCode(''); setReceiptInventoryItemId(''); setBatchCode(''); setPackages('1'); setTotalCostYuan(''); setSupplierName('')
      }
      setPublishProductId('')
      setPublishPreview(null)
      await onChanged()
      await loadPublishProducts()
    } catch (error) {
      setNotice(inventoryActionMessage(error, '确认入库并发布上架未完成；库存和商品状态已整体回滚'))
    } finally { setBusy(false) }
  }

  async function bindCode(event: React.FormEvent) {
    event.preventDefault()
    if (busy) return
    const normalizedCode = scanCode.trim()
    if (!itemId || normalizedCode.length < 3 || normalizedCode.length > 128) { setNotice('请选择酒水物料并扫描有效条码'); return }
    if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(packageQuantity) || packageQuantity === '0') { setNotice('请填写每个条码包装包含的有效数量'); return }
    setBusy(true)
    setNotice('')
    try {
      await api.postEndpoint(`/api/inventory/items/${itemId}/barcodes`, {
        code: normalizedCode,
        codeType,
        packageQuantity,
      }, { idempotencyKey: operationIdempotency('inventory-barcode-bind') })
      if (bindingForReceipt) {
        setBindingForReceipt(false)
        setUnknownBarcode('')
        setReceiptInventoryItemId('')
        setMode('receive')
        setNotice('条码已绑定，请核对包装数量和采购总额后建立收货单。')
      } else setNotice('条码已绑定。以后收货人员可直接扫码建立收货单。')
      try { await onChanged() } catch { setNotice('条码已绑定。库存列表刷新失败，请重新读取。') }
    } catch (error) {
      setNotice(inventoryActionMessage(error, '条码绑定未完成'))
    } finally {
      setBusy(false)
    }
  }

  if(!auth.permissions.some(permission=>permission.startsWith('inventory.')||permission.startsWith('catalog.')||permission==='media.asset.menu.manage'))return <div className="staff-module-body"><BottleCustodyPanel key={auth.employee.id} api={api} auth={auth} /></div>

  const stockResults = <>
    {visibleItems.length === 0 ? <EmptyState text={stockKeyword ? '没有匹配的库存物料' : lowStockOnly ? '暂无低库存物料' : '当前分类没有库存物料'} /> : <div className="staff-module-list">{displayedItems.map((item) => <article key={item.id} className={item.lowStock ? 'has-attention' : ''}><div><strong>{item.name}</strong><small>{item.sku} · {inventoryCategoryLabel(item.categoryCode)} · 可用 {formatInventoryQuantityWithUnit(item.availableQuantity, item.baseUnit)}{item.packageVolumeMl === null ? '' : ` · 每瓶 ${formatInventoryQuantity(item.packageVolumeMl)} 毫升`}{isLiquidInventoryCategory(item.categoryCode) && item.baseUnit !== 'ml' ? ' · 历史单位待核对' : ''}</small>{item.latestReceivedAt !== null && item.latestReceivedAt !== undefined && <small>最近确认入库 {formatDateTime(item.latestReceivedAt)}</small>}{canViewInventoryCost && <details className="inventory-item-cost"><summary>查看成本</summary><small>{item.costStatus === 'complete' && item.weightedUnitCostMinor !== null && item.weightedUnitCostMinor !== undefined ? `${item.costBasis === 'manual_correction' ? '核对后当前成本' : '当前加权成本'} ¥${formatInventoryUnitCostMinor(item.weightedUnitCostMinor, item.baseUnit)}/${inventoryUnitLabel(item.baseUnit)}${item.latestPurchaseUnitCostMinor === null || item.latestPurchaseUnitCostMinor === undefined ? '' : ` · 最近采购 ¥${formatInventoryUnitCostMinor(item.latestPurchaseUnitCostMinor, item.baseUnit)}/${inventoryUnitLabel(item.baseUnit)}`}` : item.costStatus === 'needs_review' ? '成本待核对，不会猜测毛利' : '尚无可用成本'}</small></details>}</div><div className="staff-inline-actions">{item.lowStock && <em>需补货</em>}{canCount && <button type="button" disabled={busy} onClick={() => startQuickCount(item)}>录入实盘</button>}{canManage && <button type="button" onClick={() => startEditInventoryItem(item)}>编辑资料</button>}</div></article>)}</div>}
    {!lowStockOnly && !stockKeyword && categoryFilter === 'all' && visibleItems.length > firstStockCount && <button type="button" className="inventory-stock-toggle" aria-expanded={allStockRows} onClick={() => setAllStockRows(!allStockRows)}>
      {allStockRows ? '收起库存明细' : `查看全部 ${visibleItems.length} 项库存物料`}
    </button>}
  </>

  return <div className="staff-module-body"><TaskSections label="库存工作" sections={[
    {id:'stock',label:'收货与库存',content:<>
    <div className={`staff-module-summary inventory-overview${view.lowStockCount > 0 ? ' has-attention' : ''}`}><span><PackageSearch size={18} /></span><div><strong>{view.items.length} 项物料</strong><small>{canReceive && draftReceipts.length > 0 ? `${draftReceipts.length} 笔收货待确认` : view.lowStockCount > 0 ? `${view.lowStockCount} 项需补货` : '暂无低库存'}</small></div>
    {canReceive && pendingReceipt === null && <button type="button" disabled={busy} className="inventory-primary-scan" onClick={() => {
      setMode('receive')
      setScannerOpen(true)
    }}><ScanLine size={18} /> 扫码收货</button>}
    </div>
    <div className="inventory-task-grid" aria-label="常用库存操作">
      {canReceive && <button type="button" aria-pressed={mode === 'receive'} onClick={() => chooseMode('receive')}><ScanLine size={20}/><strong>收货登记</strong><small className="staff-phone-label">已有物料到货</small></button>}
      {canManage && <button type="button" aria-pressed={mode === 'create'} onClick={() => chooseMode('create')}><PackageSearch size={20}/><strong>新建原料</strong><small className="staff-phone-label">首次建立物料档案</small></button>}
    </div>
    {notice !== '' && <p className="staff-module-notice" role="status">{notice}</p>}
    {mode === 'create' && <form className="staff-module-form inventory-create-form" onSubmit={(event) => void createInventoryItem(event)}>
      <header><strong>新建库存物料</strong><small>用于新酒款、食材、包装或配方原料。建立物料本身不增加库存；成本和数量请在后续收货单中如实登记并确认。</small></header>
      <label>物料编号<input required maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}" value={newItemSku} onChange={(event) => setNewItemSku(event.target.value)} placeholder="例如 WHISKY-SIM-700ML" /></label>
      <label>物料名称<input required maxLength={200} value={newItemName} onChange={(event) => setNewItemName(event.target.value)} placeholder="例如 演练用威士忌 700ml" /></label>
      <label>库存品类<select required value={newItemCategoryCode} onChange={(event) => { const categoryCode = event.target.value; setNewItemCategoryCode(categoryCode); setNewItemBaseUnit(preferredInventoryBaseUnit(categoryCode)); setNewItemPackageVolumeMl('') }}><option value="">选择原料品类</option>{inventoryCategoryOptions.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></label>
      <label>库存单位<select disabled={newItemUsesMillilitres} value={newItemBaseUnit} onChange={(event) => setNewItemBaseUnit(event.target.value as 'ml' | 'g' | 'piece')}><option value="ml">毫升（ml）</option><option value="g">克（g）</option><option value="piece">件</option></select><small>{newItemUsesMillilitres ? '该品类按毫升入库和扣减；瓶数仅作为条码包装量。' : '非液体物料按克或件管理；瓶、包等只作为包装描述。'}</small></label>
      <label>单瓶净含量<NumberInputWithUnit required={newItemUsesMillilitres} inputMode="decimal" unit="毫升/瓶" value={newItemPackageVolumeMl} onChange={(event) => setNewItemPackageVolumeMl(event.target.value)} placeholder="例如 700" /><small>按毫升库存的酒水必须填写；条码包装量会自动要求与此一致。</small></label>
      <label>安全库存（选填）<NumberInputWithUnit inputMode="decimal" unit={inventoryUnitLabel(newItemBaseUnit)} value={newItemLowStockThreshold} onChange={(event) => setNewItemLowStockThreshold(event.target.value)} placeholder={newItemBaseUnit === 'ml' ? '例如 1500' : '例如 3'} /></label>
      <button type="submit" disabled={busy}>{busy ? '正在建立' : recipeProductId ? '建立原料并返回配方' : '建立物料并继续绑定条码'}</button>
    </form>}
    {mode === 'create' && recipeProductId && <button type="button" disabled={busy} onClick={() => {setRecipeProductId(null); setMode(null); openTaskSection('products')}}>取消并返回配方</button>}
    {mode === 'edit' && <form className="staff-module-form inventory-create-form" onSubmit={(event) => void updateInventoryItem(event)}>
      <header><strong>编辑库存物料</strong><small>可修正名称、品类、净含量和安全库存；已有收货、盘点或配方记录的物料不直接改编号或库存单位，避免历史流水失真。</small></header>
      <label>物料名称<input required maxLength={200} value={newItemName} onChange={(event) => setNewItemName(event.target.value)} /></label>
      <label>库存品类<select value={newItemCategoryCode} onChange={(event) => setNewItemCategoryCode(event.target.value)}>{!inventoryCategoryOptions.some(([code]) => code === newItemCategoryCode) && <option value={newItemCategoryCode}>当前品类（{inventoryCategoryLabel(newItemCategoryCode)}）</option>}{inventoryCategoryOptions.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></label>
      <label>当前库存单位<input readOnly value={inventoryUnitLabel(selectedEditItem?.baseUnit ?? '')} /><small>{selectedEditItem !== null && requiresMillilitreInventoryMigration(selectedEditItem.categoryCode, selectedEditItem.baseUnit) ? '历史底账继续保留瓶单位；配方、盘点和损耗会按这里登记的单瓶净含量换算成毫升供员工录入。' : '已有流水后不直接改库存单位。'}</small></label>
      <label>单瓶净含量（选填）<NumberInputWithUnit inputMode="decimal" unit="毫升/瓶" value={newItemPackageVolumeMl} onChange={(event) => setNewItemPackageVolumeMl(event.target.value)} placeholder="例如 700" /></label>
      <label>安全库存（选填）<NumberInputWithUnit inputMode="decimal" unit={inventoryUnitLabel(selectedEditItem?.baseUnit ?? '')} value={newItemLowStockThreshold} onChange={(event) => setNewItemLowStockThreshold(event.target.value)} /></label>
      <button type="submit" disabled={busy}>{busy ? '正在保存' : '保存物料资料'}</button>
    </form>}
    {canWaste && <div hidden={mode!=='waste'}><InventoryWastePanel key={auth.employee.id} api={api} auth={auth} items={view.items} onChanged={onChanged}/></div>}
    {mode === 'count' && <form id="inventory-quick-count" className="staff-module-form" onSubmit={event=>void submitInventoryAction(event)}><header><strong>单项盘点</strong><small>提交后由有审批权限的岗位复核差异。液体统一填写毫升。</small></header><label>物料<select required value={itemId} onChange={event=>setItemId(event.target.value)}><option value="">请选择</option>{operationalItems.map(item=><option value={item.id} key={item.id}>{item.name} · 当前 {formatEmployeeInventoryQuantity(item)}</option>)}</select></label><label>实盘数量<NumberInputWithUnit required inputMode="decimal" unit={inventoryUnitLabel(inventoryEmployeeUnit(selectedOperationalItem?.categoryCode??'',selectedOperationalItem?.baseUnit??''))} value={quantity} onChange={event=>setQuantity(event.target.value)}/></label><label>差异说明（选填）<input maxLength={500} value={reason} onChange={event=>setReason(event.target.value)}/></label><button type="submit" disabled={busy}>{busy?'提交中':'提交盘点复核'}</button></form>}
    {mode === 'cost-correct' && <form id="inventory-cost-correction" className="staff-module-form" onSubmit={(event) => void submitCostCorrection(event)}><header><strong>核对后更正当前成本</strong><small>仅用于历史库存、盘点差异等无法由收货单自动恢复成本的情况。日常采购请继续只填数量和本批总额。</small></header><label>物料<select required value={itemId} onChange={(event) => setItemId(event.target.value)}><option value="">请选择</option>{view.items.map((item) => <option value={item.id} key={item.id}>{item.name} · 当前 {formatInventoryQuantityWithUnit(item.availableQuantity, item.baseUnit)}{item.costStatus === 'needs_review' ? ' · 成本待核对' : ''}</option>)}</select></label><label>核对后的当前单位成本<NumberInputWithUnit required inputMode="decimal" unit={`元/${inventoryUnitLabel(selectedCostCorrectionItem?.baseUnit ?? '')}`} value={costCorrectionYuan} onChange={(event) => setCostCorrectionYuan(event.target.value)} placeholder="例如 0.1286" /><small>{selectedCostCorrectionItem?.weightedUnitCostMinor === null || selectedCostCorrectionItem?.weightedUnitCostMinor === undefined ? '当前为待补成本；保存后会建立可追溯的当前成本。' : `当前为 ¥${formatInventoryUnitCostMinor(selectedCostCorrectionItem.weightedUnitCostMinor, selectedCostCorrectionItem.baseUnit)}/${inventoryUnitLabel(selectedCostCorrectionItem.baseUnit)}，请按凭证核对后填写新值。`} 按毫升管理的酒水填写每毫升成本；例如250毫升一瓶、每瓶10.40元，应填0.0416元/毫升，不能填10.40。请按真实凭证换算，系统不会自动把每瓶价格除以容量。系统会保存精确值，并自动更新后续配方和组合成本。</small></label><label>更正原因<input required minLength={2} maxLength={500} value={costCorrectionReason} onChange={(event) => setCostCorrectionReason(event.target.value)} placeholder="例如：盘点后核对到原始进货单" /></label><button type="submit" disabled={busy}>{busy ? '正在保存' : '保存更正并自动重算'}</button><button type="button" onClick={()=>{openTaskSection('products');setCatalogOpenRequest(value=>value+1)}}>返回原商品并刷新成本</button></form>}
    {canReceive && recoverableReceipt && <p className="staff-module-notice" role="status">有一张收货单待核对。 <button type="button" disabled={busy} onClick={() => void recoverReceiptCreation()}>恢复原收货单</button></p>}
    {mode === 'receive' && pendingReceipt === null && !recoverableReceipt && <form className="staff-module-form inventory-receipt-form" onSubmit={(event) => void createReceipt(event)}>
      <header><strong>手机扫码建立收货单</strong><small>常规操作只需扫码或选择物料、填写数量和本批实际采购成本；第一步不会改变库存。</small></header>
      <label className="inventory-code-field">商品包装条形码或二维码<div><input autoComplete="off" maxLength={128} value={scanCode} onChange={(event) => { const code = event.target.value.replace(/\s/g, ''); setScanCode(code); if (code !== '') setReceiptInventoryItemId(''); setPackages('') }} placeholder="扫码优先；也可在下方选择物料" /><button type="button" onClick={() => setScannerOpen(true)}><ScanLine size={17} />扫码</button></div></label>
      {unknownBarcode && unknownBarcode === scanCode.trim() && <div role="status">该码尚未绑定。可在下方选择物料，按实际单位核对数量。
        {canBindBarcode && <button type="button" disabled={busy} onClick={() => openBarcodeBinding(undefined, true)}>绑定此码后继续收货</button>}
      </div>}
      <label>按名称或 SKU 找原料<input type="search" value={receiptSearch} onChange={e => setReceiptSearch(e.target.value)}/></label>
      <label>已建档物料（扫码不可用时）<select value={receiptInventoryItemId} onChange={(event) => { const next = event.target.value; setReceiptInventoryItemId(next); if (next !== '') { setScanCode(''); setUnknownBarcode(''); setPackages('') } }}><option value="">不选，使用扫码</option>{bindableItems.filter(item => item.id === receiptInventoryItemId || [item.name, item.sku].some(value => value.toLowerCase().includes(receiptSearch.trim().toLowerCase()))).map((item) => <option value={item.id} key={item.id}>{item.name} · {item.sku} · {item.packageVolumeMl === null ? inventoryUnitLabel(item.baseUnit) : `每瓶 ${formatInventoryQuantity(item.packageVolumeMl)} 毫升`}</option>)}</select></label>
      <label>采购凭证号（选填）<input maxLength={128} value={batchCode} onChange={(event) => setBatchCode(event.target.value)} placeholder="送货单号；不填则由系统自动编号" /></label>
      <label>{scanCode !== '' || selectedReceiptItem?.baseUnit === 'ml' ? '包装数量' : '实际入库数量'}<NumberInputWithUnit required inputMode="decimal" unit={scanCode !== '' || selectedReceiptItem?.baseUnit === 'ml' ? '个包装' : inventoryUnitLabel(selectedReceiptItem?.baseUnit ?? '')} value={packages} onChange={(event) => setPackages(event.target.value)} placeholder="1" /></label>
      <label>本批实际采购成本<NumberInputWithUnit required inputMode="decimal" unit="元" value={totalCostYuan} onChange={(event) => setTotalCostYuan(event.target.value)} placeholder="0.00" /><small>系统会按条码包装量和实际数量自动计算每瓶与库存单位成本，不需要填写 ¥/ml。</small></label>
      <label>供应商（选填）<input maxLength={200} value={supplierName} onChange={(event) => setSupplierName(event.target.value)} /></label>
      <button type="submit" disabled={busy}>{busy ? '正在建立' : '第一步：建立待收货单'}</button>
    </form>}
    {mode === 'receive' && pendingReceipt !== null && <section className="inventory-receipt-confirm"><header><strong>待实物确认</strong><small>{formatReceiptReference(pendingReceipt.publicId)} · {pendingReceipt.lineCount} 项</small></header><p>{scanCode === '' ? `物料 ${selectedReceiptItem?.name ?? '已选物料'}` : `条码 ${scanCode}`} · 凭证 {batchCode === '' ? '系统自动编号' : batchCode} · {scanCode !== '' || selectedReceiptItem?.baseUnit === 'ml' ? `${formatInventoryQuantity(packages)} 个包装` : formatInventoryQuantityWithUnit(packages, selectedReceiptItem?.baseUnit ?? '')} · 总额 ¥{totalCostYuan}。请核对净含量、数量、采购总额和送货单；发布前系统会按这张收货单重新核算单位成本。</p><div><button type="button" disabled={busy} onClick={() => void confirmReceipt(pendingReceipt)}>{busy ? '正在处理' : '仅确认实物入库'}</button>{canPublishBeverage && <><button type="button" disabled={busy || !publishProductId} onClick={() => void previewReceiptAndPublish(pendingReceipt)}>第三步：生成完整预览</button><button type="button" disabled={busy || publishPreview?.receiptId !== pendingReceipt.id || publishPreview.productId !== publishProductId} onClick={() => void confirmReceiptAndPublish(pendingReceipt)}>第四步：按预览入库发布</button></>}</div></section>}
    {mode === 'bind' && <form className="staff-module-form inventory-bind-form" onSubmit={(event) => void bindCode(event)}>
      <header><strong>首次绑定包装条码</strong><small>只在新物料或新包装首次出现时操作。条码只能绑定一个物料，绑定后普通收货岗位可直接扫码。</small></header>
      <label>库存物料<select required value={itemId} onChange={(event) => {
        const item = bindableItems.find(row => row.id === event.target.value)
        setItemId(item?.id ?? ''); setPackageQuantity(item?.baseUnit === 'ml' ? item.packageVolumeMl ?? '' : '1')
      }}><option value="">请选择</option>{bindableItems.map((item) => <option value={item.id} key={item.id}>{item.name} · {item.sku} · 单位 {inventoryUnitLabel(item.baseUnit)}</option>)}</select></label>
      <label className="inventory-code-field">条形码或二维码<div><input required autoComplete="off" maxLength={128} value={scanCode} onChange={(event) => setScanCode(event.target.value.replace(/\s/g, ''))} /><button type="button" onClick={() => setScannerOpen(true)}><ScanLine size={17} />扫码</button></div></label>
      <label>码类型<select value={codeType} onChange={(event) => setCodeType(event.target.value as 'barcode' | 'qr')}><option value="barcode">商品条形码</option><option value="qr">二维码</option></select></label>
      <label>每个条码包装计入数量<NumberInputWithUnit required inputMode="decimal" unit={`${inventoryUnitLabel(selectedBindableItem?.baseUnit ?? '')}/包装`} value={packageQuantity} onChange={(event) => setPackageQuantity(event.target.value)} /><small>例如750毫升酒瓶填750；按整件计数的物料填1。</small></label>
      <button type="submit" disabled={busy}>{busy ? '正在绑定' : '确认绑定条码'}</button>
    </form>}
    {canReceive && canPublishBeverage && (pendingReceipt !== null || draftReceipts.length > 0) && <label className="inventory-publish-product">关联销售商品与规格<select value={publishProductId} onChange={(event) => { setPublishProductId(event.target.value); setPublishPreview(null) }}><option value="">选择已配置商品</option>{publishProducts.map((product) => <option key={product.id} value={product.id}>{product.name} · {inventorySalesSpecificationLabel(product.salesSpecificationType)} · {product.code} · {product.status === 'active' ? '当前在售' : '待发布'}</option>)}</select><small>这里选择销售规格对应的正式商品；多个规格可以共同引用同一库存物料。确认前必须生成成本与可售预览。</small></label>}
    {canReceive && canManageCatalog && !canViewInventoryCost && (pendingReceipt !== null || draftReceipts.length > 0) && <p className="staff-module-footnote">当前账号可以确认收货，但无“查看采购成本”权限，因此不能读取毛利预览或执行一键发布；可先仅入库，再由酒水上架管理员处理。</p>}
    {publishPreview !== null && <section className="inventory-publish-preview" aria-label="入库发布预览"><header><div><strong>{publishPreview.productName} · {inventorySalesSpecificationLabel(publishPreview.salesSpecificationType)}</strong><small>配方第 {publishPreview.recipeVersion} 版 · 每批产出 {formatInventoryQuantity(publishPreview.yieldQuantity)} 份 · {formatReceiptReference(publishPreview.receiptId)}</small></div><em>{formatInventoryQuantity(publishPreview.sellableServings)} 份可售</em></header><div className="inventory-publish-metrics"><span><small>单份成本</small><strong>¥{formatInventoryMinor(publishPreview.costAmountMinor)}</strong></span><span><small>标准售价</small><strong>¥{formatInventoryMinor(publishPreview.standardPriceMinor)}</strong></span><span><small>单份毛利</small><strong>¥{formatInventoryMinor(publishPreview.grossProfitMinor)}</strong></span><span><small>毛利率</small><strong>{(publishPreview.marginBasisPoints / 100).toFixed(2)}%</strong></span></div><div className="inventory-publish-components">{publishPreview.components.map((component) => <article key={component.inventoryItemId}><strong>{component.itemName}</strong><span>本次增加 {formatInventoryQuantityWithUnit(component.incomingQuantity, component.baseUnit)} · 入库后可用 {formatInventoryQuantityWithUnit(component.totalAvailableAfterReceipt, component.baseUnit)}</span><span>库存单位成本 ¥{formatInventoryUnitCostMinor(component.sourceUnitCostMinor, component.baseUnit)}/{inventoryUnitLabel(component.baseUnit)}</span><span>每份扣减 {formatInventoryQuantityWithUnit(component.perServingDeduction, component.baseUnit)} · 成本 ¥{formatInventoryMinorDecimal(component.perServingCostMinor)}</span></article>)}</div><p>渠道：顾客扫码 {publishPreview.guestVisible && publishPreview.allowedChannels.includes('guest_qr') ? '可售' : '未开放'}；员工协助 {publishPreview.allowedChannels.includes('staff_assisted') ? '可售' : '未开放'}。确认时服务端会锁定并重新计算，预览不是绕过门禁的承诺。</p></section>}
    {canReceive && draftReceipts.length > 0 && <section className="inventory-draft-receipts" aria-label="待确认收货单">
      <header><strong>待确认收货</strong><small>刷新或退出页面后仍可在这里继续。确认实物前不会增加库存。</small></header>
      {draftReceipts.map((receipt) => <article key={receipt.id}><div><strong>{formatReceiptReference(receipt.publicId)}</strong><small>{receipt.lineCount} 项 · {formatDateTime(receipt.createdAt)}</small>{canViewInventoryCost && receipt.invoiceTotalMinor !== undefined && <small>本单采购总额 ¥{formatInventoryMinorString(receipt.invoiceTotalMinor)}</small>}{!canViewInventoryCost && <small>收货金额已保存；当前账号没有“查看采购成本”权限，金额在此隐藏。</small>}{receipt.lines.map((line) => <span key={`${line.inventoryItemId}:${line.batchCode}`}>{receiptLineSummary(line, canViewInventoryCost)}</span>)}</div><div><button type="button" disabled={busy} onClick={() => void confirmReceipt(receipt)}>{busy ? '正在处理' : '仅确认入库'}</button>{canPublishBeverage && <><button type="button" disabled={busy || !publishProductId} onClick={() => void previewReceiptAndPublish(receipt)}>生成发布预览</button><button type="button" disabled={busy || publishPreview?.receiptId !== receipt.id || publishPreview.productId !== publishProductId} onClick={() => void confirmReceiptAndPublish(receipt)}>按预览确认发布</button></>}</div></article>)}
    </section>}
    {(lowStock.length > 0 || lowStockOnly) && <button type="button" className="inventory-low-stock-filter" aria-pressed={lowStockOnly} onClick={()=>{setLowStockOnly(!lowStockOnly);setCategoryFilter('all');setStockQuery('')}}>{lowStockOnly ? '返回全部库存' : `查看需补货（${lowStock.length}）`}</button>}
    <label className="inventory-lookup"><Search size={17} aria-hidden="true" />
      <input type="search" aria-label="查找库存物料" placeholder="输入物料名称或 SKU" value={stockQuery}
        onChange={event => setStockQuery(event.target.value)} /></label>
    <label className="inventory-category-filter"><span className="staff-phone-label">查看库存</span><select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}><option value="all">全部库存（{view.items.length}）</option>{[...new Set(view.items.map((item) => item.categoryCode))].sort().map((code) => <option value={code} key={code}>{inventoryCategoryLabel(code)}（{view.items.filter((item) => item.categoryCode === code).length}）</option>)}</select></label>
    {(canCount || auth.permissions.includes('inventory.count.approve')) && <InventoryStockCountPanel key={`stock-count:${auth.employee.id}`} api={api} auth={auth} refreshToken={view} onChanged={onChanged}
      onRecount={canCount ? (id) => {
        const item = operationalItems.find(candidate => candidate.id === id)
        if (item) startQuickCount(item)
        else setNotice('该物料暂不在当前库存列表，请刷新库存后核对物料状态，再提交新盘点。')
      } : undefined} />}
    {stockResults}
    {(canCount || canWaste) && <div className="staff-module-actions" aria-label="库存操作">
      {canCount && <button type="button" className={mode === 'count' ? 'is-active' : ''} aria-pressed={mode === 'count'} onClick={() => chooseMode('count')}>单项盘点</button>}
      {canWaste && <button type="button" className={mode === 'waste' ? 'is-active' : ''} aria-pressed={mode === 'waste'} onClick={() => chooseMode('waste')}>登记损耗</button>}
    </div>}
    {(canManage || canBindBarcode || canCorrectInventoryCost) && <details className="staff-control-notes inventory-maintenance" open={mode === 'create' || mode === 'edit' || mode === 'bind' || mode === 'cost-correct' || undefined}>
      <summary>物料维护与成本</summary>
      <div className="staff-module-actions">
      {canBindBarcode && <button type="button" className={mode === 'bind' ? 'is-active' : ''} aria-pressed={mode === 'bind'} onClick={() => chooseMode('bind')}>首次绑定条码</button>}
      {canCorrectInventoryCost && <button type="button" className={mode === 'cost-correct' ? 'is-active' : ''} aria-pressed={mode === 'cost-correct'} onClick={() => chooseMode('cost-correct')}>核对后更正成本</button>}
      </div>
    </details>}
    {unboundItems.length > 0 && (canBindBarcode || canReceive) && <details className="inventory-draft-receipts">
      <summary>待绑定包装码（{unboundItems.length}）</summary>
      {unboundItems.map(item => <article key={item.id}><span>{item.name} · {item.sku}</span>
        {canReceive && !pendingReceipt && !recoverableReceipt && <button type="button" disabled={busy} onClick={() => {
          setMode('receive'); setReceiptInventoryItemId(item.id); setScanCode(''); setUnknownBarcode('')
          setBindingForReceipt(false); setRecipeProductId(null); setPackages('')
          setNotice(`已选择${item.name}，请核对数量和本批采购总额。`)
          requestAnimationFrame(() => document.querySelector('.inventory-receipt-form')?.scrollIntoView({block:'center'}))
        }}>手选收货</button>}
        {canBindBarcode && <button type="button" disabled={busy} onClick={() => openBarcodeBinding(item, false)}>绑定实物包装码</button>}
      </article>)}
    </details>}

    {receivedReceipts.length > 0 && <details className="inventory-draft-receipts" aria-label="最近已确认收货">
      <summary>最近已确认收货（{receivedReceipts.length}）</summary>
      {receivedReceipts.map((receipt) => <article key={receipt.id}><div><strong>{formatReceiptReference(receipt.publicId)}</strong><small>{receipt.lineCount} 项 · 已确认 {receipt.receivedAt === null ? formatDateTime(receipt.createdAt) : formatDateTime(receipt.receivedAt)}</small>{canViewInventoryCost && receipt.invoiceTotalMinor !== undefined && <small>本单采购总额 ¥{formatInventoryMinorString(receipt.invoiceTotalMinor)}</small>}{receipt.lines.map((line) => <span key={`${line.inventoryItemId}:${line.batchCode}`}>{receiptLineSummary(line, canViewInventoryCost)}</span>)}</div></article>)}
    </details>}
    {(canWaste||auth.permissions.includes('inventory.count.approve'))&&<Suspense fallback={<p role="status">正在读取损耗复核…</p>}><InventoryWasteReviewPanel key={`waste-review:${auth.employee.id}`} api={api} auth={auth} items={view.items} onChanged={onChanged}/></Suspense>}
    <details className="inventory-selling-guide"><summary>首次进货与上架指引</summary><section className="inventory-selling-flow" aria-label="酒水从建档到小程序可售流程"><header><div><strong>酒水四步入库发布</strong><small>同一物料可被整瓶、单杯、Shot 和鸡尾酒共同引用；发布必须先展示本次收货形成的真实成本与可售结果。</small></div><em>4 步</em></header><ol><li><b>01</b><span><strong>扫码或建立物料</strong><small>登记净含量、瓶数、采购总额、批次和供应商。</small></span>{canReceive && <button type="button" onClick={() => chooseMode('receive')}>扫码入库</button>}</li><li><b>02</b><span><strong>选择销售规格</strong><small>整瓶、单杯、Shot、鸡尾酒或自定义，均引用正式配方。</small></span>{canManageCatalog && <button type="button" onClick={() => {window.location.hash='work=products';setCatalogOpenRequest((current) => current + 1)}}>配置</button>}</li><li><b>03</b><span><strong>生成完整预览</strong><small>核对容量、单位/单份成本、扣减、可售份数、毛利和渠道。</small></span>{draftReceipts.length > 0 && <em>待预览 {draftReceipts.length}</em>}</li><li><b>04</b><span><strong>确认入库并发布</strong><small>确认前再次核对成本和可售数量，核对未通过时保留原库存。</small></span>{canManageCatalog && <button type="button" onClick={() => {window.location.hash='work=products';setCatalogOpenRequest((current) => current + 1)}}>检查商品</button>}</li></ol></section></details>
    {legacyLiquidItems.length > 0 && <p className="staff-module-footnote" role="status">有 {legacyLiquidItems.length} 项在用酒水仍保留历史“瓶”底账。员工在配方、盘点和损耗中统一填写毫升，系统按已登记的单瓶净含量兼容换算；收货包装数和单位成本仍按底账单位显示，避免改写历史流水。</p>}
    <p className="staff-module-footnote">酒水按配方扣减库存；小吃和水果标记为暂不管理库存时不拦截下单。盘点须复核后生效，扫码进货必须经过建立收货单和实物确认两步。</p>

    {scannerOpen && <InventoryBarcodeScanner onClose={() => setScannerOpen(false)} onDetected={acceptScan}
      onManualInput={()=>{setScannerOpen(false);requestAnimationFrame(()=>document.querySelector<HTMLInputElement>('.staff-module-body .inventory-code-field input')?.focus())}} />}
</>},
    {id:'products',label:'商品与上架',visible:canManageCatalog,content:<>    {canManageCatalog && <CatalogManagementPanel api={api} auth={auth} placement="inventory" openRequest={catalogOpenRequest} createdRecipeItem={createdRecipeItem} onCreateRecipeItem={canManage ? productId => {
      setRecipeProductId(productId); setMode('create'); setNewItemSku(''); setNewItemName('')
      setNewItemCategoryCode(''); setNewItemBaseUnit('g')
      setNewItemPackageVolumeMl(''); setNewItemLowStockThreshold(''); setNotice('')
      openTaskSection('stock')
      requestAnimationFrame(() => document.querySelector('.inventory-create-form')?.scrollIntoView({block:'center'}))
    } : undefined} onOpenInventoryCost={canCorrectInventoryCost ? id=>{setItemId(id);setMode('cost-correct');setNotice('已定位所选物料；更正后可返回原商品核对成本。');openTaskSection('stock');window.setTimeout(()=>document.getElementById('inventory-cost-correction')?.scrollIntoView({behavior:'smooth',block:'center'}),0)} : undefined} />}</>},
    {id:'custody',label:'会员存酒',visible:auth.permissions.includes('bottle.manage.all'),content:<BottleCustodyPanel key={auth.employee.id} api={api} auth={auth}/>},
  ]}/></div>
}

function formatEmployeeInventoryQuantity(item: InventoryItemView): string {
  const quantity = inventoryQuantityForEmployee(
    item.availableQuantity,
    item.categoryCode,
    item.baseUnit,
    item.packageVolumeMl,
  )
  if (quantity === null) return '净含量待补，暂不能换算'
  return formatInventoryQuantityWithUnit(
    quantity,
    inventoryEmployeeUnit(item.categoryCode, item.baseUnit),
  )
}

function OperatingOverviewHeader({ date, status, totalMinor, onDateChange }: {
  date: string
  status: string | null
  totalMinor: number | null
  onDateChange(date: string): void
}) {
  function shift(days: number) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return
    const next = new Date(`${date}T00:00:00Z`)
    if (Number.isNaN(next.getTime())) return
    next.setUTCDate(next.getUTCDate() + days)
    onDateChange(next.toISOString().slice(0, 10))
  }
  return <div className="staff-module-summary staff-overview-header" aria-label="营业概览">
    <span><BarChart3 size={18} /></span>
    <div>
      <div className="staff-overview-heading">
        <label className="staff-overview-date">营业日期<input type="date" value={date} aria-label="营业概览日期" onChange={(event) => onDateChange(event.target.value)} /></label>
        <strong>营业概览</strong>
        <button type="button" onClick={() => shift(-1)}>前一天</button>
        <button type="button" onClick={() => shift(1)}>后一天</button>
      </div>
      {status !== null && <small>{status}</small>}
    </div>
    {totalMinor !== null && <div className="staff-overview-total"><small title="当日已写入对账流水的收款合计，不含退款与手续费">总金额</small><strong className={totalMinor < 0 ? 'is-negative' : ''}>¥{formatSignedAmount(totalMinor)}</strong></div>}
  </div>
}

export function OperationsModule({ api, auth, view, sales, canViewProfit, onOverviewDateChange }: { api: NormalizedApiClient; auth: StaffAuthView; view: ProfitView | null; sales: EmployeeSalesView[]; canViewProfit: boolean; onOverviewDateChange?(date: string): void }) {
  const finance = auth.permissions.some((permission) => ['commercial.cost.view', 'commercial.cost.manage', 'commercial.payroll.view', 'commercial.payroll.manage', 'commercial.payroll.post'].includes(permission))
    ? <OwnerFinancePanel api={api} auth={auth} /> : null
  const salesSection = auth.permissions.some((permission) => ['commercial.sales.view', 'commercial.sales.view_all'].includes(permission))
    ? <section aria-label="员工销售归属">
      <div className="staff-module-summary"><span><BarChart3 size={18} /></span><div><strong>员工销售归属</strong><small>仅显示当前账号权限范围内的销售归属。</small></div></div>
      <EmployeeSalesSummary sales={sales} />
    </section> : null
  const [overviewDate, setOverviewDate] = useState(view?.range.startDate ?? '')
  useEffect(() => {
    if (view?.range.startDate) setOverviewDate(view.range.startDate)
  }, [view?.range.startDate])
  function changeOverviewDate(value: string) {
    setOverviewDate(value)
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) onOverviewDateChange?.(value)
  }
  const overviewHeader = <OperatingOverviewHeader
    date={overviewDate}
    status={view === null ? null : view.status === 'complete' ? '按已入账数据计算' : '当日数据暂估，后补成本会自动更新'}
    totalMinor={view?.revenue.cash.paymentReceiptsMinor ?? null}
    onDateChange={changeOverviewDate}
  />
  if (!canViewProfit) return <div className="staff-module-body">
    {finance}
    {salesSection}
  </div>
  if (view === null) return <div className="staff-module-body">{finance}{overviewHeader}<EmptyState text="本营业日暂无经营数据" />{salesSection}</div>
  return <div className="staff-module-body">
    {finance}
    {overviewHeader}
    <div className="staff-metric-grid">
      <article><small>实收净额</small><strong className={view.revenue.cash.netReceiptsMinor < 0 ? 'is-negative' : ''}>¥{signedMinorAmount(view.revenue.cash.netReceiptsMinor)}</strong></article>
      <article><small>已售商品成本</small><strong>¥{formatAmount(view.costs.goodsCostMinor)}</strong></article>
      <article><small>经营费用</small><strong>¥{formatAmount(view.costs.operatingExpenseMinor)}</strong></article>
      <article><small>库存损耗</small><strong>¥{formatAmount(view.costs.inventoryLossMinor)}</strong></article>
      <article><small>毛利润</small><strong className={view.profit.grossProfitMinor < 0 ? 'is-negative' : ''}>¥{formatSignedAmount(view.profit.grossProfitMinor)}</strong></article>
      <article><small>经营利润</small><strong className={view.profit.operatingProfitMinor < 0 ? 'is-negative' : ''}>¥{formatSignedAmount(view.profit.operatingProfitMinor)}</strong></article>
      <article><small>现金结余（非利润）</small><strong className={view.profit.cashBalanceMinor < 0 ? 'is-negative' : ''}>¥{formatSignedAmount(view.profit.cashBalanceMinor)}</strong></article>
    </div>
    {(view.gaps.orderItemsMissingCostCount > 0 || view.gaps.inventoryLossesMissingCostCount > 0) && <p className="staff-module-warning">有 {view.gaps.orderItemsMissingCostCount} 个已售单品和 {view.gaps.inventoryLossesMissingCostCount} 笔损耗缺少成本，当前利润只能作为暂估。</p>}
    {view.caveats.length > 0 && <p className="staff-module-footnote">{view.caveats[0]}</p>}
    {salesSection}
  </div>
}

function DevicesModule({ api, auth, devices, jobs, bridges, routes, onChanged }: {
  api: NormalizedApiClient
  auth: StaffAuthView
  devices: HardwareDeviceView[]
  jobs: PrintJobView[]
  bridges: PrintBridgeView[]
  routes: PrinterRouteView[]
  onChanged(): Promise<void>
}) {
  const { confirmAction } = useConfirmationDialog()
  const [reason, setReason] = useState('现场人工检查后操作')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [mode, setMode] = useState<'overview' | 'bridge' | 'printer' | 'route'>('overview')
  const [pairing, setPairing] = useState<{ pairingCode: string; expiresAt: string } | null>(null)
  const [printerCode, setPrinterCode] = useState('')
  const [editingPrinterId, setEditingPrinterId] = useState<string | null>(null)
  const [printerName, setPrinterName] = useState('')
  const [printerStation, setPrinterStation] = useState<'bar' | 'kitchen' | 'cashier'>('cashier')
  const [printBridgeId, setPrintBridgeId] = useState('')
  const [windowsQueueName, setWindowsQueueName] = useState('')
  const [printProfile, setPrintProfile] = useState<'escpos_58' | 'escpos_80' | 'windows_text'>('escpos_80')
  const [routeCode, setRouteCode] = useState('')
  const [editingRouteCode, setEditingRouteCode] = useState<string | null>(null)
  const [routeName, setRouteName] = useState('')
  const [routeStation, setRouteStation] = useState<'bar' | 'kitchen' | 'cashier'>('cashier')
  const [routePrinterId, setRoutePrinterId] = useState('')
  const [routeCopies, setRouteCopies] = useState('1')
  const canManagePrinter = auth.permissions.includes('printer.manage')
    || auth.permissions.includes('hardware.manage')
  const canCommand = auth.permissions.includes('hardware.command') || canManagePrinter
  const canRetry = auth.permissions.includes('print.retry') || canManagePrinter
  const canReprint = auth.permissions.includes('print.reprint') || canManagePrinter
  const failedJobs = jobs.filter((job) => job.status === 'failed' || job.status === 'dead')
  const printReasonControl = useRef<HTMLDetailsElement>(null)
  const deviceDirectory = useRef<HTMLDetailsElement>(null)
  const attention = devices.filter((device) => device.connectivityStatus === 'offline' || device.connectivityStatus === 'degraded').length
    + failedJobs.length
  const reportedPrinterQueues = bridges.find((bridge) => bridge.id === printBridgeId)?.queues ?? []
  const availablePrinterQueues = windowsQueueName !== '' && !reportedPrinterQueues.includes(windowsQueueName)
    ? [windowsQueueName, ...reportedPrinterQueues] : reportedPrinterQueues

  async function run(key: string, operation: () => Promise<unknown>, success: string, refreshAfter = true) {
    if (busyKey !== null) return
    if (reason.trim().length < 3) {
      setNotice('请填写至少3个字的操作原因')
      if (printReasonControl.current) {
        printReasonControl.current.open = true
        printReasonControl.current.querySelector('input')?.focus()
      }
      return
    }
    setBusyKey(key)
    setNotice('')
    try {
      await operation()
      setNotice(success)
      if (refreshAfter) await onChanged()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '设备操作未完成')
    } finally {
      setBusyKey(null)
    }
  }

  function command(device: HardwareDeviceView, commandType: 'test_print' | 'reconnect' | 'ping') {
    void run(`device-${device.id}-${commandType}`, () => api.postEndpoint(`/api/hardware/devices/${device.id}/commands`, {
      commandType, reason: reason.trim(),
    }, { idempotencyKey: operationIdempotency(`hardware-${commandType}`) }), commandType === 'ping' ? '连通检测已提交' : commandType === 'reconnect' ? '重连指令已提交' : '测试打印已提交')
  }

  async function retry(job: PrintJobView) {
    if (!(await confirmAction({title:'确认重试打印任务',description:`重试“${job.printerName}”的失败任务前，请先检查打印机，避免重复出单。`,confirmLabel:'确认重试'}))) return
    void run(`job-${job.id}`, () => api.postEndpoint(`/api/hardware/print-jobs/${job.id}/retry`, { reason: reason.trim() }, {
      idempotencyKey: operationIdempotency('print-retry'),
    }), '打印任务已进入重试队列')
  }

  async function reprint(job: PrintJobView) {
    const command = new DurableStaffCommand<{ reason: string; confirmMissingPaper?: true }, unknown>(
      `${auth.session.id}:print-reprint:${job.id}`,
      (body, key) => api.postEndpoint(`/api/hardware/print-jobs/${job.id}/reprint`, body, { idempotencyKey: `print-reprint-${key}` }),
      window.sessionStorage,
    )
    let recovery: boolean
    try { recovery = command.pending() !== null } catch (error) { setNotice(inventoryActionMessage(error, '请核对本机未确认的补打记录')); return }
    if (!recovery && !(await confirmAction({title:'核对后补打小票',description:isBarProductionJob(job)?'请核实吧台没有看到这张纸票。酒水制作单只允许补打一份，请先核对已制作和停做记录。':'请先核对现场纸票，再提交本次补打。票面会标注“补打”。',confirmLabel:isBarProductionJob(job)?'确认未出纸，补打一份':'已核对补打'}))) return
    await run(`job-reprint-${job.id}`, async () => {
      if (recovery) await command.recover()
      else await command.submit({ reason: reason.trim(), ...(isBarProductionJob(job) ? { confirmMissingPaper: true } : {}) })
      await command.refresh(onChanged)
    }, '补打记录已核对，请查看任务状态并核对现场纸票', false)
  }

  function createPairingCode() {
    void run('bridge-pairing', async () => {
      // postEndpoint 已解包 { data }，此处直接得到配对码对象
      const created = await api.postEndpoint<{ pairingCode: string; expiresAt: string }>(
        '/api/hardware/print-bridges/pairing-code',
        { reason: reason.trim(), ttlSeconds: 600 },
      )
      if (!created?.pairingCode || !created.expiresAt) {
        throw new Error('配对码返回异常，请刷新后重试')
      }
      setPairing({ pairingCode: created.pairingCode, expiresAt: created.expiresAt })
    }, '一次性配对码已生成，请在10分钟内填入门店Windows打印桥')
  }

  function clearPrinterForm() {
    setEditingPrinterId(null); setPrinterCode(''); setPrinterName(''); setPrinterStation('cashier')
    setPrintBridgeId(''); setWindowsQueueName(''); setPrintProfile('escpos_80')
  }

  function openPrinter(device?: HardwareDeviceView) {
    if (device === undefined) clearPrinterForm()
    else {
      setEditingPrinterId(device.id); setPrinterCode(device.code); setPrinterName(device.name)
      setPrinterStation(device.stationCode === 'bar' || device.stationCode === 'kitchen' ? device.stationCode : 'cashier')
      setPrintBridgeId(device.printBridgeId ?? ''); setWindowsQueueName(device.windowsQueueName ?? '')
      setPrintProfile(device.printProfile ?? 'escpos_80')
    }
    setMode('printer')
  }

  function savePrinter(event: FormEvent) {
    event.preventDefault()
    const hasAnyBridgeField = printBridgeId !== '' || windowsQueueName.trim() !== ''
    if ((editingPrinterId === null || hasAnyBridgeField) && (!printBridgeId || !windowsQueueName.trim())) {
      setNotice('Windows打印必须同时选择打印桥和打印机队列'); return
    }
    const key = editingPrinterId === null ? 'printer-create' : `printer-update-${editingPrinterId}`
    void run(key, async () => {
      const bridgeFields = printBridgeId && windowsQueueName.trim()
        ? { printBridgeId, windowsQueueName: windowsQueueName.trim(), printProfile } : {}
      if (editingPrinterId === null) {
        await api.postEndpoint('/api/hardware/devices', {
          code: printerCode.trim(), name: printerName.trim(), deviceType: 'printer', stationCode: printerStation,
          ...bridgeFields, reason: reason.trim(),
        }, { idempotencyKey: operationIdempotency('printer-create') })
      } else {
        await api.patchEndpoint(`/api/hardware/devices/${editingPrinterId}`, {
          name: printerName.trim(), stationCode: printerStation, ...bridgeFields, reason: reason.trim(),
        }, { idempotencyKey: operationIdempotency('printer-update') })
      }
      clearPrinterForm(); setMode('overview')
    }, editingPrinterId === null
      ? '打印机已保存；下一步请配置打印分流并执行测试打印'
      : '打印机配置已更新；请重新执行检测和测试打印')
  }

  async function setPrinterStatus(device: HardwareDeviceView, status: 'active' | 'paused') {
    const verb = status === 'active' ? '启用' : '暂停'
    if (!(await confirmAction({title:`确认${verb}打印机`,description:`${verb}“${device.name}”？${status === 'paused' ? '暂停后新任务不会再分流到这台打印机。' : '启用前请确认驱动、队列和实体测试页正常。'}`,confirmLabel:`确认${verb}`,tone:status === 'paused'?'danger':'default'}))) return
    void run(`printer-status-${device.id}-${status}`, () => api.patchEndpoint(`/api/hardware/devices/${device.id}`, {
      status, reason: reason.trim(),
    }, { idempotencyKey: operationIdempotency(`printer-${status}`) }), `打印机已${verb}`)
  }

  function saveRoute(event: FormEvent) {
    event.preventDefault()
    const copies = Number(routeCopies)
    if (!routePrinterId || !Number.isInteger(copies) || copies < 1 || copies > 5) { setNotice('请选择打印机，份数必须为1至5'); return }
    void run('route-save', async () => {
      await api.putEndpoint(`/api/hardware/printer-routes/${encodeURIComponent(routeCode.trim())}`, {
        name: routeName.trim(), stationCode: routeStation, printerDeviceId: routePrinterId,
        copies, priority: 100, status: 'active', reason: reason.trim(),
      }, { idempotencyKey: operationIdempotency('printer-route') })
      setEditingRouteCode(null); setRouteCode(''); setRouteName(''); setRoutePrinterId(''); setRouteCopies('1'); setMode('overview')
    }, '打印分流已保存；请测试打印并核对吧台、后厨或收银票据')
  }

  function openRoute(route?: PrinterRouteView) {
    if (route === undefined) {
      setEditingRouteCode(null); setRouteCode(''); setRouteName(''); setRouteStation('cashier')
      setRoutePrinterId(''); setRouteCopies('1')
    } else {
      setEditingRouteCode(route.code); setRouteCode(route.code); setRouteName(route.name)
      setRouteStation(route.stationCode); setRoutePrinterId(route.printerDeviceId); setRouteCopies(String(route.copies))
    }
    setMode('route')
  }

  async function setRouteStatus(route: PrinterRouteView, status: 'active' | 'paused') {
    const verb = status === 'active' ? '启用' : '暂停'
    if (!(await confirmAction({title:`确认${verb}打印分流`,description:`${verb}“${route.name}”打印分流？`,confirmLabel:`确认${verb}`,tone:status === 'paused'?'danger':'default'}))) return
    void run(`route-status-${route.id}-${status}`, () => api.putEndpoint(`/api/hardware/printer-routes/${encodeURIComponent(route.code)}`, {
      name: route.name, stationCode: route.stationCode, productCategoryCode: route.productCategoryCode,
      printerDeviceId: route.printerDeviceId, copies: route.copies, priority: route.priority,
      status, reason: reason.trim(),
    }, { idempotencyKey: operationIdempotency(`printer-route-${status}`) }), `打印分流已${verb}`)
  }

  async function revokeBridge(bridge: PrintBridgeView) {
    if (!(await confirmAction({title:'确认撤销打印桥凭据',description:`撤销“${bridge.name}”后，该电脑将立即不能领取新任务。`,confirmLabel:'确认撤销',tone:'danger'}))) return
    void run(`bridge-revoke-${bridge.id}`, () => api.postEndpoint(`/api/hardware/print-bridges/${bridge.id}/revoke`, {
      reason: reason.trim(),
    }), '打印桥凭据已撤销，关联打印机已标记离线')
  }

  return <div className="staff-module-body">
    <div className={`staff-module-summary device-overview${attention > 0 ? ' has-attention' : ''}`}><span><Printer size={18} /></span><div><strong>{devices.length} 台设备 · {jobs.filter(job => ['pending','printing','failed','dead'].includes(job.status)).length} 项打印待办</strong>{attention > 0 && <small>{attention} 项需要管理员检查</small>}</div></div>
    {notice !== '' && <p className="staff-module-notice" role="status">{notice}</p>}
    {failedJobs.length > 0 && <section className="staff-song-requests staff-print-failed-list" aria-label="打印失败待办"><h2>打印失败待办 <small>{failedJobs.length} 项</small></h2>{failedJobs.map((job) => <article key={job.id} data-staff-todo-id={`print:${job.id}`}><div><strong>{job.printerName} · {job.status === 'dead' ? '自动重试已停止' : '发送失败，待核对'}</strong><span>{hardwareStationLabel(job.stationCode)} · 已尝试{job.attempts}/{job.maxAttempts}次</span><span>{job.sourceReference} · {formatDateTime(job.createdAt)}</span><p>{printFailureReason(job.failureCode)}</p></div><div className="staff-inline-actions">{canRetry && job.status === 'failed' && <button type="button" disabled={busyKey !== null} onClick={() => retry(job)}>重试原任务</button>}{canReprint && !(isBarProductionJob(job) && (job.status === 'failed' || job.reprintOfJobId)) && <button type="button" disabled={busyKey !== null} onClick={() => reprint(job)}>核对后补打</button>}{!canRetry && !canReprint && <span>需打印处理权限</span>}</div></article>)}</section>}
    <PrintIncidentPanel api={api} auth={auth} />
    {(canCommand || canRetry || canReprint) && <details className="staff-control-notes" ref={printReasonControl} open={mode !== 'overview' || undefined}>
      <summary>操作原因{reason.trim() ? ' · 已填写' : ''}</summary>
      <label className="staff-device-reason">本次操作原因<input value={reason} maxLength={1000} onChange={(event) => setReason(event.target.value)} /></label>
    </details>}
    {canManagePrinter && <PrintSourceRecoveryPanel api={api} />}
    {canManagePrinter && <details className="staff-print-setup-flow">
      <summary><strong>打印设备设置</strong><em>{bridges.some((bridge) => bridge.online) && routes.some((route) => route.status === 'active') ? '可联调' : '待配置'}</em></summary>
      <ol>
        <li><b>1</b><span><strong>连接门店电脑</strong><small>安装Windows打印桥并用一次性码配对</small></span><button type="button" onClick={() => setMode('bridge')}>打开</button></li>
        <li><b>2</b><span><strong>登记打印机</strong><small>填写Windows队列、纸宽和所在位置</small></span><button type="button" onClick={() => openPrinter()}>打开</button></li>
        <li><b>3</b><span><strong>配置分流</strong><small>吧台、后厨、收银分别选择目标打印机</small></span><button type="button" onClick={() => openRoute()}>打开</button></li>
        <li><b>4</b><span><strong>测试并验收</strong><small>实体出纸后核对标题、桌号、订单号和备注</small></span><button type="button" onClick={() => {
          setMode('overview')
          if (deviceDirectory.current) {
            deviceDirectory.current.open = true
            deviceDirectory.current.querySelector('summary')?.focus()
          }
        }}>查看设备</button></li>
      </ol>
    </details>}
    {mode === 'bridge' && canManagePrinter && <section className="staff-module-form staff-print-config">
      <header><strong>门店Windows打印桥</strong><small>打印桥作为系统服务随电脑开机启动，不使用员工账号；门店电脑只主动通过HTTPS领取任务。</small></header>
      <button type="button" disabled={busyKey !== null} onClick={createPairingCode}>生成10分钟一次性配对码</button>
      {pairing && <div className="staff-print-pairing"><strong>{pairing.pairingCode}</strong><small>有效至 {formatDateTime(pairing.expiresAt)}。只输入到门店打印桥，不要发到群聊或截图留存。</small></div>}
      <div className="staff-print-bridge-list">{bridges.length === 0 ? <p>尚无已配对打印桥。</p> : bridges.map((bridge) => <article key={bridge.id}><div><strong>{bridge.name}</strong><small>{bridge.hostname} · 版本 {bridge.softwareVersion} · {bridge.printerCount}台打印机</small></div><em>{bridge.status === 'revoked' ? '已撤销' : bridge.online ? '在线' : '离线'}</em>{bridge.status === 'active' && <button type="button" className="is-danger" onClick={() => revokeBridge(bridge)}>撤销</button>}</article>)}</div>
    </section>}
    {mode === 'printer' && canManagePrinter && <form className="staff-module-form staff-print-config" onSubmit={savePrinter}>
      <header><strong>{editingPrinterId === null ? '登记Windows打印机' : '编辑打印机'}</strong><small>先在Windows“打印机和扫描仪”完成驱动和测试页；队列名称只从打印桥实际读取。</small></header>
      <label>设备编号<input required readOnly={editingPrinterId !== null} pattern="[A-Za-z0-9][A-Za-z0-9_.-]{1,63}" title="只能用英文、数字、点、下划线和中划线，例如 batai 或 BAR-USB-01；中文请写在显示名称" value={printerCode} onChange={(event) => setPrinterCode(event.target.value)} placeholder="例如 batai 或 BAR-USB-01" /><small>编号不能用中文；中文名称填「显示名称」。</small></label>
      <label>显示名称<input required maxLength={120} value={printerName} onChange={(event) => setPrinterName(event.target.value)} placeholder="例如 收银吧台USB打印机" /></label>
      <label>所在位置<select value={printerStation} onChange={(event) => setPrinterStation(event.target.value as typeof printerStation)}><option value="cashier">收银/吧台</option><option value="bar">吧台</option><option value="kitchen">后厨</option></select></label>
      <label>打印桥<select required value={printBridgeId} onChange={(event) => { setPrintBridgeId(event.target.value); setWindowsQueueName('') }}><option value="">请选择</option>{bridges.filter((bridge) => bridge.status === 'active').map((bridge) => <option key={bridge.id} value={bridge.id}>{bridge.name}（{bridge.online ? '在线' : '离线'}）</option>)}</select></label>
      <label>Windows打印机队列<select required value={windowsQueueName} onChange={(event) => setWindowsQueueName(event.target.value)}><option value="">{printBridgeId === '' ? '请先选择打印桥' : availablePrinterQueues.length === 0 ? '尚未读取到队列，请确认打印桥在线' : '请选择Windows队列'}</option>{availablePrinterQueues.map((queue) => <option value={queue} key={queue}>{queue}</option>)}</select><small>队列由门店电脑自动上报，避免手工输入错误。</small></label>
      <label>打印规格<select value={printProfile} onChange={(event) => setPrintProfile(event.target.value as typeof printProfile)}><option value="escpos_80">80毫米热敏票据</option><option value="escpos_58">58毫米热敏票据</option><option value="windows_text">Windows文本驱动</option></select></label>
      <div className="staff-inline-actions"><button type="submit" disabled={busyKey !== null}>保存打印机</button>{editingPrinterId !== null && <button type="button" onClick={() => { clearPrinterForm(); setMode('overview') }}>取消编辑</button>}</div>
    </form>}
    {mode === 'route' && canManagePrinter && <form className="staff-module-form staff-print-config" onSubmit={saveRoute}>
      <header><strong>配置打印分流</strong><small>酒水制作单去吧台，小吃制作单去后厨，支付成功后的消费凭条去收银打印机。</small></header>
      <label>分流编号<input required readOnly={editingRouteCode !== null} pattern="[A-Za-z0-9][A-Za-z0-9_.-]{1,63}" value={routeCode} onChange={(event) => setRouteCode(event.target.value)} placeholder="例如 CASHIER-RECEIPT" /></label>
      <label>分流名称<input required maxLength={120} value={routeName} onChange={(event) => setRouteName(event.target.value)} placeholder="例如 收银付款凭条" /></label>
      <label>业务内容<select value={routeStation} onChange={(event) => setRouteStation(event.target.value as typeof routeStation)}><option value="bar">酒水/调酒制作单</option><option value="kitchen">小吃/食品制作单</option><option value="cashier">付款凭条</option></select></label>
      <label>目标打印机<select required value={routePrinterId} onChange={(event) => setRoutePrinterId(event.target.value)}><option value="">请选择</option>{devices.filter((device) => device.deviceType === 'printer' && device.status === 'active').map((device) => <option key={device.id} value={device.id}>{device.name}（{device.windowsQueueName ?? '未配置队列'}）</option>)}</select></label>
      <label>打印份数<NumberInputWithUnit required inputMode="numeric" min={1} max={5} unit="份" value={routeCopies} onChange={(event) => setRouteCopies(event.target.value)} /></label>
      <button type="submit" disabled={busyKey !== null}>保存打印分流</button>
    </form>}
    <details className="staff-print-setup-flow staff-print-device-directory" ref={deviceDirectory}>
      <summary>设备与分流 · {devices.length} 台设备</summary>
    {routes.length > 0 && <section className="staff-song-requests"><h2>当前打印分流</h2>{routes.map((route) => <article key={route.id}><div><strong>{hardwareStationLabel(route.stationCode)} · {route.name}</strong><span>{devices.find((device) => device.id === route.printerDeviceId)?.name ?? '打印机已移除'} · {route.copies}份</span></div><div className="staff-inline-actions"><em>{route.status === 'active' ? '启用' : '暂停'}</em>{canManagePrinter && <button type="button" onClick={() => openRoute(route)}>编辑</button>}{canManagePrinter && route.status !== 'retired' && <button type="button" onClick={() => setRouteStatus(route, route.status === 'active' ? 'paused' : 'active')}>{route.status === 'active' ? '暂停' : '启用'}</button>}</div></article>)}</section>}
    {devices.length === 0 ? <EmptyState text="尚未配置真实打印或硬件设备" /> : <div className="staff-module-list">{devices.map((device) => <article key={device.id} className={device.connectivityStatus === 'offline' ? 'has-attention' : ''}><div><strong>{device.name}</strong><small>{device.stationCode ?? '全店'} · {hardwareType(device.deviceType)} · {device.status === 'active' ? '启用' : device.status === 'paused' ? '暂停' : '退役'}</small></div><div className="staff-inline-actions"><em>{connectivityLabel(device.connectivityStatus)}</em>{canManagePrinter && device.deviceType === 'printer' && <button type="button" disabled={busyKey !== null} onClick={() => openPrinter(device)}>编辑</button>}{canManagePrinter && device.deviceType === 'printer' && device.status !== 'retired' && <button type="button" disabled={busyKey !== null} onClick={() => setPrinterStatus(device, device.status === 'active' ? 'paused' : 'active')}>{device.status === 'active' ? '暂停' : '启用'}</button>}{canCommand && <button type="button" disabled={busyKey !== null || device.status !== 'active'} onClick={() => command(device, 'ping')}>检测</button>}{canCommand && device.connectivityStatus !== 'online' && <button type="button" disabled={busyKey !== null || device.status !== 'active'} onClick={() => command(device, 'reconnect')}>重连</button>}{canCommand && device.deviceType === 'printer' && <button type="button" disabled={busyKey !== null || device.status !== 'active'} onClick={() => command(device, 'test_print')}>测试打印</button>}</div></article>)}</div>}
    </details>
    {canReprint && jobs.some((job) => job.status === 'printed') && <section className="staff-song-requests"><h2>收工补打</h2><p className="staff-module-footnote">按原票内容补打一张，票面注明“补打”；请填写原因，避免把失败任务当作补打。</p>{jobs.filter((job) => job.status === 'printed' && !(isBarProductionJob(job) && job.reprintOfJobId)).slice(0, 20).map((job) => <article key={job.id}><div><strong>{job.sourceReference}</strong><span>{hardwareStationLabel(job.stationCode)} · {job.printerName} · {formatDateTime(job.createdAt)}</span></div><button type="button" disabled={busyKey !== null} onClick={() => reprint(job)}>补打</button></article>)}</section>}
    {jobs.some((job) => job.status === 'failed' || job.status === 'dead') && <p className="staff-module-footnote">重试前必须确认设备在线并检查是否已实际出单；已停止自动重试的任务需核对后补打，不可盲目重复发送。</p>}
    {canManagePrinter && <details className="staff-print-setup-flow"><summary>自动打印规则</summary><PrintTicketPolicyPanel api={api} /></details>}
  </div>
}

function SettingsModule({ api, auth, policy, onChanged }: { api: NormalizedApiClient; auth: StaffAuthView; policy: CommercePolicyView | null; onChanged(): Promise<void> }) {
  const { confirmAction } = useConfirmationDialog()
  const [reason, setReason] = useState('')
  const [reservationMinutes, setReservationMinutes] = useState('10')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const canManagePayment = auth.permissions.includes('payment.policy.manage')
  const paymentPresentation = policy === null ? null : paymentPolicyPresentation(policy)

  useEffect(() => {
    if (policy !== null) setReservationMinutes(String(policy.paymentReservationMinutes))
  }, [policy])

  async function togglePayment() {
    if (policy === null || busy) return
    const target = !policy.policyOnlinePaymentEnabled
    if (reason.trim().length < 3) { setNotice('请填写至少3个字的调整原因'); return }
    if (!(await confirmAction({title:`确认${target ? '开放' : '关闭'}线上支付`,description:`顾客点单和员工协助收款将立即按新策略执行。`,confirmLabel:`确认${target ? '开放' : '关闭'}`,tone:target?'default':'danger'}))) return
    setBusy(true)
    setNotice('')
    try {
      await api.patchEndpoint('/api/store/commerce-policy/online-payment', {
        enabled: target,
        expectedVersion: policy.policyVersion,
        reason: reason.trim(),
      }, { idempotencyKey: operationIdempotency('payment-policy') })
      setReason('')
      setNotice(`线上支付已${target ? '开放' : '关闭'}`)
      await onChanged()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '支付策略未更新')
    } finally {
      setBusy(false)
    }
  }

  async function saveReservationPolicy() {
    if (policy === null || busy) return
    const minutes = Number(reservationMinutes)
    if (!Number.isSafeInteger(minutes) || minutes < 2 || minutes > 30) {
      setNotice('库存保留时间必须是2至30分钟的整数')
      return
    }
    if (reason.trim().length < 3) { setNotice('请填写至少3个字的调整原因'); return }
    if (!(await confirmAction({title:'确认调整待付款库存保留',description:`将待付款库存保留时间调整为${minutes}分钟后，新订单将立即按新策略执行。`,confirmLabel:'确认调整'}))) return
    setBusy(true)
    setNotice('')
    try {
      await api.patchEndpoint('/api/store/commerce-policy/payment-reservation', {
        paymentReservationMinutes: minutes,
        expectedVersion: policy.policyVersion,
        reason: reason.trim(),
      }, { idempotencyKey: operationIdempotency('payment-reservation-policy') })
      setReason('')
      setNotice(`待付款库存保留时间已调整为${minutes}分钟`)
      await onChanged()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '库存保留策略未更新')
    } finally {
      setBusy(false)
    }
  }

  return <div className="staff-module-body">
    <details className="staff-settings-scope">
      <summary><span><strong>查看当前可配置范围</strong><small>员工、设备、演出、支付和门店数据</small></span><ChevronRight size={17} /></summary>
      <div className="staff-module-summary"><span><ShieldCheck size={18} /></span><div><strong>岗位代码 {auth.employee.roleCodes.join(' · ')}</strong><small>{auth.permissions.length} 项允许权限 · {auth.deniedPermissions.length} 项明确拒绝</small></div></div>
      <div className="staff-settings-grid">
        <article><strong>员工与岗位</strong><span>{auth.permissions.includes('staff.access.configure') ? '可配置并留痕' : '只读'}</span></article>
        <article><strong>设备与打印</strong><span>{auth.permissions.includes('hardware.manage') || auth.permissions.includes('printer.manage') ? '可配置' : '只读'}</span></article>
        <article><strong>演员与演出</strong><span>{auth.permissions.includes('song.manage') ? '可配置' : '只读'}</span></article>
        <article><strong>线上支付开关</strong><span className={policy?.onlinePaymentEnabled === true ? '' : 'is-blocked'}>{canManagePayment ? paymentPresentation?.summary ?? '状态待读取' : '无管理权限'}</span></article>
      </div>
    </details>
    {canManagePayment && policy !== null && paymentPresentation !== null && <section className={`staff-payment-policy${policy.onlinePaymentEnabled ? ' is-enabled' : ' is-disabled'}`}><header><div><small>门店经营策略 · 版本 {policy.policyVersion}</small><strong>{paymentPresentation.title}</strong></div><em>{policy.providerConfigured ? policy.provider === 'simulation' ? '模拟渠道' : '支付渠道已配置' : '支付渠道未配置'}</em></header><p>{paymentPresentation.detail}</p>{policy.updatedAt && <small>最近修改 {formatDateTime(policy.updatedAt)}</small>}<details className="staff-control-notes"><summary>调整支付与库存保留</summary><label>待付款库存保留时间<div className="staff-payment-policy-inline"><input type="number" min={2} max={30} step={1} inputMode="numeric" value={reservationMinutes} onChange={(event) => setReservationMinutes(event.target.value)} /><span>分钟</span><button type="button" disabled={busy || Number(reservationMinutes) === policy.paymentReservationMinutes} onClick={() => void saveReservationPolicy()}>保存时限</button></div></label><label>调整原因<input value={reason} maxLength={1000} onChange={(event) => setReason(event.target.value)} placeholder="例如：高峰期调整待付款库存保留时间" /></label><button type="button" className={policy.policyOnlinePaymentEnabled ? 'is-danger' : ''} disabled={busy || (!policy.policyOnlinePaymentEnabled && !policy.providerConfigured)} onClick={() => void togglePayment()}>{busy ? '正在更新' : policy.policyOnlinePaymentEnabled ? '关闭线上支付' : '开放线上支付'}</button>{policy.reason !== null && <small>上次原因：{policy.reason}</small>}</details></section>}
    {notice !== '' && <p className="staff-module-notice" role="status">{notice}</p>}
    <details className="staff-module-disclosure"><summary>支付安全边界</summary><p className="staff-module-footnote">支付渠道密钥和远端连接只能由受控部署配置提供，门店开关不会读取、显示或覆盖它们。修改时填写原因；系统保留操作记录；关闭只阻止新支付，不得中断在途回调、查单、退款或对账。</p></details>
    {auth.permissions.includes('table.manage') && <VenueManagementPanel api={api} />}
    {auth.permissions.includes('staff.access.configure') ? <StaffAccessManagementPanel api={api} currentEmployeeId={auth.employee.id} /> : <StaffPermissionReceiptPanel api={api} employeeId={auth.employee.id} />}
    {(auth.permissions.includes('customer.public-profile.manage')
      || auth.permissions.includes('customer.public-profile.publish')
      || auth.permissions.includes('privacy.policy.view')
      || auth.permissions.includes('privacy.policy.manage')
      || auth.permissions.includes('privacy.policy.publish')) && <details className="staff-module-disclosure"><summary>管理员发布设置</summary><CustomerPublicationPanel api={api} permissions={auth.permissions} /></details>}
  </div>
}

function EmptyState({ text }: { text: string }) {
  return <div className="staff-module-empty">{text}</div>
}

function performanceView(value: unknown): PerformanceView | null {
  if (!isRecord(value) || typeof value.phase !== 'string' || !Array.isArray(value.schedules)) return null
  return {
    phase: value.phase,
    current: scheduleEntry(value.current),
    next: scheduleEntry(value.next),
    schedules: value.schedules.flatMap((entry) => scheduleEntry(entry) ?? []),
  }
}

function scheduleEntry(value: unknown): ScheduleEntry | null {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.performerStageName === 'string'
    && typeof value.startsAt === 'string'
    && typeof value.endsAt === 'string'
    && typeof value.status === 'string'
    ? value as ScheduleEntry : null
}

function performancePhaseEvents(value: unknown): PerformancePhaseEvent[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): PerformancePhaseEvent[] => {
    if (!isRecord(entry)
      || typeof entry.publicId !== 'string'
      || typeof entry.scheduleId !== 'string'
      || typeof entry.performerStageName !== 'string'
      || !isPerformancePhaseCode(entry.phaseCode)
      || entry.status !== 'active'
      || typeof entry.startedAt !== 'string'
      || !(entry.endedAt === null || typeof entry.endedAt === 'string')
      || !(entry.cancelledAt === null || typeof entry.cancelledAt === 'string')) return []
    return [{
      publicId: entry.publicId,
      scheduleId: entry.scheduleId,
      performerStageName: entry.performerStageName,
      phaseCode: entry.phaseCode,
      status: entry.status,
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      cancelledAt: entry.cancelledAt,
    }]
  })
}

function isPerformancePhaseCode(value: unknown): value is PerformancePhaseCode {
  return value === 'before_show' || value === 'acoustic' || value === 'band_live'
    || value === 'intermission' || value === 'after_show'
}

function songRequests(value: unknown): SongRequestEntry[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => isRecord(entry)
    && typeof entry.id === 'string'
    && typeof entry.songTitle === 'string'
    && typeof entry.status === 'string'
    && typeof entry.createdAt === 'string'
    ? [entry as SongRequestEntry] : [])
}

function performerEntries(value: unknown): PerformerEntry[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => isRecord(entry)
    && typeof entry.id === 'string' && typeof entry.code === 'string'
    && typeof entry.stageName === 'string' && typeof entry.status === 'string'
    && isRecord(entry.profileSnapshot)
    ? [entry as PerformerEntry] : [])
}

function performerSongEntries(value: unknown): PerformerSongEntry[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => isRecord(entry)
    && typeof entry.id === 'string' && typeof entry.performerId === 'string'
    && (typeof entry.code === 'string' || entry.code === null)
    && typeof entry.title === 'string' && Array.isArray(entry.aliases)
    && entry.aliases.every((alias) => typeof alias === 'string')
    && typeof entry.status === 'string' && typeof entry.requestCount === 'number'
    && typeof entry.performedCount === 'number'
    ? [entry as PerformerSongEntry] : [])
}

function parseSongImportRows(value: string): Array<{ code: string | null; title: string; aliases: string[] }> {
  const rows = value.split(/\r?\n/).map((row) => row.trim()).filter(Boolean)
  if (rows.length > 5000) throw new Error('单次最多导入5000首歌曲')
  return rows.map((row, index) => {
    const columns = row.split('|').map((column) => column.trim())
    if (columns.length < 2 || columns.length > 3) throw new Error(`第${index + 1}行格式不正确`)
    const [code = '', title = '', aliasText = ''] = columns
    if (title.length < 1 || title.length > 240) throw new Error(`第${index + 1}行歌名不能为空且不能超过240字`)
    if (code.length > 64) throw new Error(`第${index + 1}行编号不能超过64字`)
    const aliases = aliasText.split(/[，,]/).map((alias) => alias.trim()).filter(Boolean)
    return { code: code || null, title, aliases }
  })
}

function inventoryView(value: unknown): InventoryView | null {
  if (!isRecord(value) || !Array.isArray(value.items)) return null
  return {
    items: value.items.flatMap((item) => isRecord(item)
      && typeof item.id === 'string' && typeof item.sku === 'string' && typeof item.name === 'string'
      && typeof item.itemType === 'string' && typeof item.baseUnit === 'string'
      && typeof item.categoryCode === 'string'
      && typeof item.availableQuantity === 'string' && typeof item.lowStock === 'boolean'
      && (item.costStatus === 'complete' || item.costStatus === 'pending' || item.costStatus === 'needs_review')
      ? [{ ...item, packageVolumeMl: typeof item.packageVolumeMl === 'string' ? item.packageVolumeMl : null } as InventoryItemView] : []),
    lowStockCount: typeof value.lowStockCount === 'number' ? value.lowStockCount : 0,
    receipts: purchaseReceiptViews(value.receipts),
    storedBottleCount: typeof value.storedBottleCount === 'number' ? value.storedBottleCount : (Array.isArray(value.storedBottles) ? value.storedBottles.length : 0),
  }
}

function purchaseReceiptViews(value: unknown): PurchaseReceiptView[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): PurchaseReceiptView[] => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.publicId !== 'string'
      || typeof entry.status !== 'string' || typeof entry.lineCount !== 'number'
      || !Array.isArray(entry.lines)
      || typeof entry.createdAt !== 'string'
      || !(entry.receivedAt === null || typeof entry.receivedAt === 'string')) return []
    const lines = entry.lines.flatMap((line) => isRecord(line)
      && typeof line.inventoryItemId === 'string' && typeof line.itemName === 'string'
      && typeof line.batchCode === 'string' && typeof line.quantity === 'string' && typeof line.baseUnit === 'string'
      ? [{ inventoryItemId: line.inventoryItemId, itemName: line.itemName, batchCode: line.batchCode, quantity: line.quantity, baseUnit: line.baseUnit,
        ...(typeof line.packageCount === 'string' ? { packageCount: line.packageCount } : {}),
        ...(typeof line.packageVolumeMl === 'string' || line.packageVolumeMl === null ? { packageVolumeMl: line.packageVolumeMl } : {}),
        ...(typeof line.unitCostMinor === 'string' ? { unitCostMinor: line.unitCostMinor } : {}),
        ...(typeof line.perPackageCostMinor === 'string' ? { perPackageCostMinor: line.perPackageCostMinor } : {}),
        ...(typeof line.totalCostMinor === 'string' ? { totalCostMinor: line.totalCostMinor } : {}),
      }] : [])
    return [{ id: entry.id, publicId: entry.publicId, status: entry.status, lineCount: entry.lineCount, lines, createdAt: entry.createdAt, receivedAt: entry.receivedAt,
      ...(typeof entry.invoiceTotalMinor === 'string' || entry.invoiceTotalMinor === null ? { invoiceTotalMinor: entry.invoiceTotalMinor } : {}),
    }]
  })
}


function hardwareDevices(value: unknown): HardwareDeviceView[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => isRecord(item) && typeof item.id === 'string' && typeof item.name === 'string'
    && typeof item.deviceType === 'string' && typeof item.status === 'string' && typeof item.connectivityStatus === 'string'
    ? [item as unknown as HardwareDeviceView] : [])
}

function printJobs(value: unknown): PrintJobView[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => isRecord(item) && typeof item.id === 'string' && typeof item.printerName === 'string'
    && typeof item.stationCode === 'string' && typeof item.sourceReference === 'string' && typeof item.status === 'string'
    && typeof item.attempts === 'number' && typeof item.maxAttempts === 'number' && typeof item.createdAt === 'string'
    ? [item as unknown as PrintJobView] : [])
}

function printBridges(value: unknown): PrintBridgeView[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => isRecord(item)
    && typeof item.id === 'string' && typeof item.publicId === 'string' && typeof item.name === 'string'
    && (item.status === 'active' || item.status === 'revoked') && typeof item.hostname === 'string'
    && typeof item.softwareVersion === 'string' && (typeof item.lastSeenAt === 'string' || item.lastSeenAt === null)
    && typeof item.printerCount === 'number' && typeof item.online === 'boolean'
    && Array.isArray(item.queues) && item.queues.every((queue) => typeof queue === 'string')
    ? [item as unknown as PrintBridgeView] : [])
}

function printerRoutes(value: unknown): PrinterRouteView[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => isRecord(item)
    && typeof item.id === 'string' && typeof item.code === 'string' && typeof item.name === 'string'
    && (item.stationCode === 'bar' || item.stationCode === 'kitchen' || item.stationCode === 'cashier')
    && (typeof item.productCategoryCode === 'string' || item.productCategoryCode === null)
    && typeof item.printerDeviceId === 'string' && typeof item.copies === 'number'
    && typeof item.priority === 'number' && typeof item.status === 'string'
    ? [item as unknown as PrinterRouteView] : [])
}


function commercePolicyView(value: unknown): CommercePolicyView | null {
  if (!isRecord(value)
    || typeof value.configured !== 'boolean'
    || typeof value.policyOnlinePaymentEnabled !== 'boolean'
    || typeof value.onlinePaymentEnabled !== 'boolean'
    || typeof value.providerConfigured !== 'boolean'
    || !(value.provider === 'postar' || value.provider === 'simulation' || value.provider === null)
    || typeof value.paymentReservationMinutes !== 'number'
    || !Number.isSafeInteger(value.paymentReservationMinutes)
    || value.paymentReservationMinutes < 2
    || value.paymentReservationMinutes > 30
    || typeof value.policyVersion !== 'number'
    || !(typeof value.reason === 'string' || value.reason === null)
    || !(typeof value.updatedAt === 'string' || value.updatedAt === null)) return null
  return value as CommercePolicyView
}

function formatAmount(value: number): string { return (Math.abs(value) / 100).toFixed(2) }

function inventorySalesSpecificationType(value: unknown): InventorySalesSpecificationType {
  return value === 'whole_bottle' || value === 'glass' || value === 'shot' || value === 'cocktail'
    ? value
    : 'custom'
}

function inventorySalesSpecificationLabel(value: InventorySalesSpecificationType): string {
  return ({
    whole_bottle: '整瓶', glass: '单杯', shot: 'Shot', cocktail: '鸡尾酒', custom: '自定义',
  } as const)[value]
}

function preferredInventoryBaseUnit(code: string): 'ml' | 'g' | 'piece' {
  if (isLiquidInventoryCategory(code)) return 'ml'
  if (code.startsWith('ingredient.')) return 'g'
  return 'piece'
}

function isPositiveInventoryDecimal(value: string): boolean {
  return /^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value) && Number(value) > 0
}

async function loadAllCatalogProductsForInventory(api: NormalizedApiClient): Promise<unknown[]> {
  const products: unknown[] = []
  const pageSize = 100
  for (let offset = 0; offset < 10_000; offset += pageSize) {
    const response = await api.getEndpoint<{ data: unknown }>(
      `/api/catalog/products?status=all&limit=${pageSize}&offset=${offset}`,
    )
    const page = isRecord(response.data) && Array.isArray(response.data.data)
      ? response.data.data : Array.isArray(response.data) ? response.data : []
    products.push(...page)
    if (page.length < pageSize) return products
  }
  throw new Error('商品数量超过当前可读取范围，请先缩小商品目录后重试')
}

function formatInventoryMinor(value: number): string {
  if (!Number.isFinite(value)) return '待确认'
  return (value / 100).toFixed(2)
}

function formatInventoryMinorString(value: string | null): string {
  if (value === null || !/^\d+$/.test(value)) return '待确认'
  const amount = BigInt(value)
  return `${amount / 100n}.${(amount % 100n).toString().padStart(2, '0')}`
}

function formatInventoryMinorDecimal(value: string): string {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return '待确认'
  return (parsed / 100).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
}

function formatSignedInventoryMinorDecimal(value: string): string {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return '待确认'
  return `${parsed > 0 ? '+' : ''}¥${formatInventoryMinorDecimal(value)}`
}

function receiptLineSummary(line: PurchaseReceiptView['lines'][number], canViewCost: boolean): string {
  const packaging = line.packageCount === undefined
    ? ''
    : ` · ${formatInventoryQuantity(line.packageCount)} 个包装${line.packageVolumeMl === null || line.packageVolumeMl === undefined ? '' : `（每个 ${formatInventoryQuantity(line.packageVolumeMl)} 毫升）`}`
  const costs = !canViewCost
    ? ''
    : `${line.totalCostMinor === undefined ? '' : ` · 本批 ¥${formatInventoryMinorString(line.totalCostMinor)}`}${line.perPackageCostMinor === undefined ? '' : ` · 每个包装 ¥${formatInventoryUnitCostMinor(line.perPackageCostMinor, 'piece')}`}${line.unitCostMinor === undefined ? '' : ` · 单位成本约 ¥${formatInventoryUnitCostMinor(line.unitCostMinor, line.baseUnit)}/${inventoryUnitLabel(line.baseUnit)}`}`
  return `${line.itemName} · 凭证 ${line.batchCode}${packaging} · 实际入库 ${formatInventoryQuantityWithUnit(line.quantity, line.baseUnit)}${costs}`
}

function yuanInputToMinor(value: string): string | null {
  const normalized = value.trim()
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(normalized)) return null
  const [yuan = '0', fen = ''] = normalized.split('.')
  return (BigInt(yuan) * 100n + BigInt(`${fen}00`.slice(0, 2))).toString()
}

function yuanUnitInputToMinorDecimal(value: string): string | null {
  const normalized = value.trim()
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,8})?$/.test(normalized)) return null
  const [yuan = '0', fraction = ''] = normalized.split('.')
  const wholeMinor = BigInt(yuan) * 100n + BigInt(`${fraction}00`.slice(0, 2))
  const fractionalMinor = fraction.slice(2).padEnd(6, '0')
  return fractionalMinor === '000000'
    ? wholeMinor.toString()
    : `${wholeMinor}.${fractionalMinor}`
}

function inventoryActionMessage(error: unknown, fallback: string): string {
  if (error instanceof NormalizedApiError && error.message.trim() !== '') return error.message
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return fallback
}
function formatSignedAmount(value: number): string { return `${value < 0 ? '-' : ''}${formatAmount(value)}` }
function formatTime(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
}
function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(value))
}
function performancePhase(value: string | undefined): string {
  return ({ no_schedule: '今日暂无演出', upcoming: '演出尚未开始', live: '正在演出', between: '演出换场中', ended: '今日演出已结束' } as Record<string, string>)[value ?? ''] ?? '演出状态待确认'
}
function performancePhaseCodeLabel(value: PerformancePhaseCode): string {
  return ({
    before_show: '演出前', acoustic: '不插电', band_live: '乐队现场',
    intermission: '中场', after_show: '演出后',
  } as Record<PerformancePhaseCode, string>)[value]
}
function scheduleStatus(value: string): string { return ({ scheduled: '待演出', performing: '演出中', completed: '已结束', cancelled: '已取消' } as Record<string, string>)[value] ?? '状态待确认' }
function songStatus(value: string): string { return ({ requested: '待确认', confirming: '待确认', accepted: '已接受', rejected: '未接受', paid: '已收费', performed: '已演唱', cancelled: '已取消' } as Record<string, string>)[value] ?? '状态待确认' }
function hardwareType(value: string): string { return ({ printer: '打印机', kds_display: '出品屏', cash_drawer: '钱箱', headset: '耳机', controller: '控制器' } as Record<string, string>)[value] ?? '其他设备' }
function hardwareStationLabel(value: string): string { return ({ bar: '吧台', kitchen: '后厨', cashier: '收银台' } as Record<string, string>)[value] ?? '位置待核对' }
function connectivityLabel(value: string): string { return ({ online: '在线', offline: '离线', degraded: '需检查', unknown: '未检测' } as Record<string, string>)[value] ?? '未检测' }
function operationIdempotency(scope: string): string { return `${scope}-${crypto.randomUUID()}` }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
