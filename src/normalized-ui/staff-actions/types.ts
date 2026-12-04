export type StaffActionPermission =
  | 'table.open'
  | 'table.close'
  | 'table.turnover_unsettled'
  | 'table.transfer'
  | 'table.participation.manage'
  | 'table.assignment.manage'
  | 'guest.cart.freeze'
  | 'order.view'
  | 'order.create'
  | 'order.gift'
  | 'payment.initiate.staff'
  | 'service.execute'
  | 'observation.record'
  | 'recommendation.staff.modify'
  | 'kds.prepare'
  | 'kds.deliver'
  | 'kds.exception.manage'

export interface StaffActionActor {
  id: string
  displayName: string
  roleCodes: string[]
  capabilities: string[]
}

export interface StaffActionTableSession {
  locationVersion?: number
  id: string
  guestCount: number
  capacityAtOpen: number
  guestProfileSnapshot?: Record<string, unknown>
  guestCartWritesFrozen: boolean
  status: 'open' | 'closing'
  openedAt: string
  latestMood: null | {
    code: string
    occurredAt: string
  }
  financialState: StaffTableFinancialState
  orderCount: number
  unpaidOrderCount: number
  pendingPaymentCount: number
  refundAttentionCount: number
  refundActionCount?: number
  refundProcessingCount?: number
  refundedAmountMinor?: number
  grossCollectedAmountMinor?: number
  outstandingAmountMinor?: number
  prepaidReceivedMinor?: number
  prepaidAvailableMinor?: number
  cashPaymentCount?: number
  cashAmountMinor?: number
  netCollectedAmountMinor?: number
  diningOriginalMinor?:number
  diningPoints?:number
  diningRestoredPoints?:number
  diningTicket?:boolean
  orderAmountMinor?: number
}

export type StaffTableFinancialState = 'no_order' | 'unpaid' | 'payment_pending' | 'paid' | 'refunded' | 'partially_refunded' | 'cancelled' | 'refund_pending' | 'payment_exception'

export interface StaffActionTable {
  legacyTicketOpenBlocked?: boolean
  ticketTableHeld?: boolean
  id: string
  code: string
  displayName: string
  areaId: string
  areaName: string
  capacity: number
  status: 'available' | 'paused' | 'retired'
  assignedToActor: boolean
  activeSession: StaffActionTableSession | null
}

export interface StaffServiceTask {
  sessionClosed?: boolean
  assignedEmployeeName?: string | null
  collectionOrder?: { id: string; publicId: string }
  originalOrderItemId?:string|null
  id: string
  taskType: string
  tableId: string
  tableCode: string
  tableSessionId: string
  title: string
  detail: string | null
  priority: 'low' | 'normal' | 'high' | 'urgent'
  status: 'pending' | 'acknowledged' | 'in_progress'
  assignedEmployeeId: string | null
  backupEmployeeId: string | null
  assignedToActor: boolean
  interactionMode: 'quick_complete' | 'manager_resolution'
  dueAt: string | null
  createdAt: string
}

export interface StaffOperationsData {
  actor: StaffActionActor
  tables: StaffActionTable[]
  tasks: StaffServiceTask[]
}

export type RecommendationStaffModificationReason =
  | 'customer_request'
  | 'availability_substitution'
  | 'service_recovery'
  | 'staff_judgement'

export interface StaffRecommendationSession {
  recommendationPublicId: string
  tableSessionId: string
  createdAt: string
  options: Array<{
    productId: string
    productName: string
    rank: number
    tier: 'comfortable' | 'enhanced' | 'signature'
    amountMinor: number
    currency: string
  }>
}

export interface StaffRecommendationModification {
  eventId: string
  recommendationPublicId: string
  tableSessionId: string
  sourceProductId: string
  sourceProductName: string
  targetProductId: string
  targetProductName: string
  reasonCode: RecommendationStaffModificationReason
  employeeId: string
  occurredAt: string
}

export type StaffTableAssignmentType = 'primary' | 'backup' | 'temporary'

export interface StaffTableAssignment {
  id: string
  tableId: string
  tableCode: string
  employeeId: string
  employeeName: string
  roleId: string
  roleCode: string
  assignmentType: StaffTableAssignmentType
  startsAt: string
  endsAt: string | null
  reason: string
}

export interface StaffTableAssignmentOptions {
  supportsGuardedAssignmentRecovery?: boolean
  currentEmployeeId?: string
  employees: Array<{
    id: string
    code: string
    displayName: string
  }>
  roles: Array<{
    id: string
    code: string
    name: string
  }>
}

export interface StaffTableParticipant {
  publicId:string
  customerPublicId:string
  role:'reservation_owner'|'organizer'|'payer'|'companion'|'unknown'
  confirmationState:'unconfirmed'|'confirmed'|'corrected'
  identityLevel:'anonymous'|'identified'|'member'
  seatLabel:string|null
  locationStartedAt:string
}

export interface StaffParticipantMovementPreview {
  movementGuard:{sourceTableId:string;sourceLocationVersion:number;sourceGuestCount:number;targetGuestCount:number;targetCapacity:number;movementRevision?:string}
  movementKind:'participant_split'|'participant_merge'
  movedGuestCount:number
  selectedParticipantCount:number
  targetTableId:string
  targetTableSessionId:string|null
  targetCapacity:number
  projectedGuestCount:number
  requiresCapacityOverride:boolean
  roleAdjustments:Array<{
    participantPublicId:string
    fromRole:'organizer'
    toRole:'companion'
    reason:string
  }>
  blockers:Array<{
    code:'ORDER_UNSETTLED'|'ORDER_ITEM_UNRESOLVED'|'KDS_ACTIVE'|'PAYMENT_PENDING'
      |'REFUND_PENDING'|'SERVICE_ACTIVE'|'PRICING_RESERVED'|'SONG_ACTIVE'
      |'BENEFIT_RESERVED'|'EXPERIENCE_ACTIVE'|'REDEMPTION_PENDING'|'CHECKOUT_OFFER_ACTIVE'
    count:number
    label:string
    resolution:string
  }>
  finalRevalidationRequired:true
  accountingBoundary:string
}

export type FulfillmentStation = 'bar' | 'kitchen' | 'cashier'
export type FulfillmentStatus = 'pending' | 'accepted' | 'preparing' | 'ready' | 'failed'

export interface StaffFulfillmentItem {
  productionScreen?: 'bar' | 'kitchen'
  quantities?: {total:number;unmade:number;started:number;ready:number;delivered:number;held:number;stopped:number}
  deliveryUnbatchedQuantity?:number
  taskId: string
  businessDate: string
  carryover: boolean
  stationCode: FulfillmentStation
  failureReason?:string|null
  kdsStatus: FulfillmentStatus
  priority: number
  overdue: boolean
  deliveryNoticeVersion?:number
  readyForDelivery: boolean
  canPrepare: boolean
  canDeliver: boolean
  canRemake: boolean
  dueAt: string | null
  nextActionAt: string
  createdAt: string
  item: {
    id?: string
    productName: string
    quantity: number
    unitPriceMinor?: number
    totalAmountMinor?: number
    includedInBundle?: boolean
    note: string | null
  }
  order: {
    publicId: string
    note: string | null
  }
  table: {
    id: string
    code: string
    assignmentType: 'primary' | 'backup' | null
  }
  attentionMessages: string[]
}

export interface StaffFulfillmentData {
  actor: {
    roleCodes?:string[]
    threeScreenWorkflowEnabled?:boolean
    pickupDeviceConfigured?:boolean
    sharedPickupActive?:boolean
    threeScreenRecoveryAvailable?:boolean
    kitchenBatchBoardEnabled?:boolean
    actionSessionValid?: boolean
    employeeId: string
    permissions: string[]
    allowedStations: FulfillmentStation[]
    canViewAll: boolean
  }
  generatedAt: string
  workItems: StaffFulfillmentItem[]
}

/**
 * Read-only table order progress.  These are deliberately not payment states:
 * a KDS item that is ready still needs to be delivered to the guest.
 */
export type StaffTableOrderItemFulfillmentStatus =
  | 'delivered'
  | 'ready_for_delivery'
  | 'preparing'
  | 'pending'
  | 'awaiting_payment'
  | 'not_required'
  | 'cancelled'
  | 'attention'

export interface StaffTableOrderDetail {
  hasCallContact?: boolean
  originalMinor?:number
  releasedAt?: string
  printReceipts?: Array<{station:string; acceptedAt:string}>
  receipts?: import('../../shared/cashier-workbench-contracts.js').OriginalReceiptSummary[]
  collectionSettled?: boolean
  outstandingAmountMinor?: number
  productionMessage?: string
  publicId: string
  paymentStatus?: string
  totalAmountMinor?: number
  receivableIncreaseMinor?:number; stoppedAmountMinor?:number
  replacementSource?:{orderPublicId:string;orderItemId:string}
  items: Array<{
    id: string
    productName: string
    quantity: number
    pointsMinor?:number
    unitPriceMinor?: number
    totalAmountMinor?: number
    includedInBundle?: boolean
    refundedAmountMinor?: number
    quantities?:{total:number;held:number;stopped:number;ready:number;delivered:number;pending:number}
    fulfillmentStation: FulfillmentStation | 'none'
    fulfillmentStatus: StaffTableOrderItemFulfillmentStatus
  }>
}

export interface StaffAnnualGiftReservation {
  reservationId: string
  benefitId: string
  customerId: string
  tableSessionId: string
  tableCode: string
  memberNo: string | null
  customerName: string | null
  ruleKind: 'birthday' | 'festival'
  title: string
  quantity: number
  reservedAt: string
  expiresAt: string
  originalProductId: string
  originalProductName: string
  allowedProducts: Array<{
    productId: string
    name: string
    isOriginal: boolean
    configuredReason: string | null
  }>
}

export interface StaffDailySnackClaim {
  id: string
  claimCode: string
  benefitId: string | null
  benefitReservationId: string | null
  quantity: number
  status: 'reserved' | 'redeemed' | 'fulfilled' | 'cancelled' | 'expired' | 'cancelled_after_redemption' | 'compensated'
  expiresAt: string | null
  redeemedByEmployeeName: string | null
  redeemedAt: string | null
  fulfilledAt: string | null
  title: string
  tableCode?: string
  tableSessionId?: string
  memberNo?: string | null
  customerName?: string | null
}

export interface StaffMemberBenefitTasks {
  annualGifts: StaffAnnualGiftReservation[]
  dailySnacks: StaffDailySnackClaim[]
}

export type StaffReservationStatus =
  | 'pending'
  | 'confirmed'
  | 'arrived'
  | 'seated'
  | 'completed'
  | 'cancelled'
  | 'no_show'

export interface StaffReservation {
  reservationSnapshot?: { receptionProtocol?: number }
  aggregateVersion?: number
  id: string
  publicId: string
  customerName: string
  contactToken?: string
  contactAvailable: boolean
  guestCount: number
  arrivalAt: string
  expectedEndAt: string
  status: StaffReservationStatus
  source: 'wechat' | 'online' | 'phone' | 'walk_in' | 'employee' | 'integration'
  note: string | null
  seatPreference: 'no_preference' | 'stage_atmosphere' | 'quiet_chat' | 'comfortable_booth' | 'outdoor_view'
  tableLocks: Array<{
    tableCode: string
    tableDisplayName: string
    status: 'held' | 'confirmed' | 'released' | 'expired' | 'cancelled'
  }>
}

export interface StaffReservationIntakeEntry {
  kind: 'reservation' | 'waitlist'
  publicId: string
  customerName: string
  maskedContact: string
  guestCount: number
  arrivalAt: string
  status: string
  tableCodes: string[]
  priorityBooking: { requestHoldMinutes: number } | null
  queueOverride: { mode: 'promote' | 'demote' | 'clear'; reason: string; createdAt: string } | null
}

export type StaffActionNotice = {
  kind: 'success' | 'error' | 'guidance' | 'attention'
  message: string
} | null

export type StaffActionsTab = 'tables' | 'tasks' | 'fulfillment' | 'reservations'
