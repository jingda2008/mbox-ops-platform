import type { BarcodeReceipt, TableBarcodeAttempt } from './table-barcode-recovery'
import { isTerminalStatus } from './staff-payment-status'
import {ParticipantMovementRecovery,type ParticipantMovementInput,type MovementRecoverySummary} from './participant-movement-recovery'
import type {ParticipantMovementHistory} from '../../shared/participant-movement-history'
import {parseInstant} from '../../shared/instant-time'
import type { MemberGiftWallet, MemberGiftCommand, MemberGiftReceipt } from '../../shared/member-gift-redemption'
import {ReservationReception} from './reservation-reception'
import { AssignmentRecovery, stableAssignmentIntent, validateAssignmentReceipt, type AssignmentRecoverySummary } from './assignment-recovery'
import type {KitchenBoardData,KitchenCommand,KitchenCommandResult,KitchenHandoffPreview} from '../../shared/kitchen-production'
import type { ActivityProductionCommand, ActivityProductionResult } from '../../shared/activity-service'
import type {ActivityProductionBoard,ActivityProductionRecovery} from '../../shared/activity-production-recovery'
import { staffErrorMessage, staffUnavailableMessage } from '../../shared/staff-error-message'
import { STAFF_SESSION_BINDING_HEADER, STAFF_EMPLOYEE_BINDING_HEADER } from '../../shared/staff-session-binding'
import type {OperatingHistory} from '../../shared/operating-history'
import type {
  StaffFulfillmentData,
  StaffMemberBenefitTasks,
  StaffOperationsData,
  RecommendationStaffModificationReason,
  StaffRecommendationModification,
  StaffRecommendationSession,
  StaffReservation,
  StaffReservationIntakeEntry,
  StaffTableAssignment,
  StaffTableAssignmentOptions,
  StaffTableAssignmentType,
  StaffTableOrderDetail,
  StaffTableParticipant,
  StaffParticipantMovementPreview,
} from './types'
import type { OnlinePaymentAction } from '../../shared/online-payment-contracts'
import { executeRecoverableCommand } from '../recoverable-command'

export class StaffActionsApiError extends Error {
  conflictingOrderId?:string
  readonly code: string
  readonly status: number | null
  readonly partialMutation: boolean
  readonly referenceId: string | null
  commitDisposition?: string

  constructor(
    message: string,
    code: string,
    status: number | null,
    partialMutation = false,
    referenceId: string | null = null,
  ) {
    super(message)
    this.name = 'StaffActionsApiError'
    this.code = code
    this.status = status
    this.partialMutation = partialMutation
    this.referenceId = referenceId
  }
}

export interface AssistedCashTicketOffer {
  id:string; title:string; name:string; startsAt:string; remaining:number; priceMinor:number; giftPoints:number
  safetyVersion:string; refundVersion:string; safetySummary:string; refundSchedule:string
}
export interface AssistedCashTicketInput {
  tableSessionId:string; offerId:string; quantity:number; phone:string; termsAcknowledged:true; safetyVersion:string; refundVersion:string
}
export interface StaffTicketCashApi {
  offers(signal?:AbortSignal):Promise<AssistedCashTicketOffer[]>
  open(input:AssistedCashTicketInput):Promise<{registrationPublicId:string;amountMinor:number}>
  collect(registrationPublicId:string,amountMinor:number):Promise<void>
}
export interface AssistedOrderAccess {
  employeeId?: string
  canCreateOrder: boolean
  canReleaseMinimumSpend?:boolean
  canInitiatePayment: boolean
  paymentInitiationBlockReason: 'permission_required' | 'provider_not_configured' | 'online_payment_unavailable' | null
  canQueryOnlinePayment: boolean
  onlinePaymentProvider: 'postar' | 'simulation' | null
  manualCollection: {
    canRecordCash: boolean
    canRecordPos: boolean
    canRecordExternal: boolean
  }
  gift: null | {
    enabled: boolean
    maximumAmountMinor: number | null
    currency: string
  }
}

/** A deliberately small read model for a server to collect only on one owned table. */
export interface StaffTablePendingReview {
  attempts: {id: string; publicId: string; amountMinor: number; currency: string; orderLabels: string[]}[]
  collectibleOrders: StaffTablePaymentOrder[]
}

export interface StaffTablePaymentOrder {
  id: string
  publicId: string
  currency: string
  paymentStatus: string
  outstandingAmountMinor: number
  hasOnlinePaymentInProgress: boolean
  /** A presented online attempt that staff may query and safely close before changing collection method. */
  unresolvedOnlinePaymentId: string | null
  unresolvedPayment?: Omit<BarcodeReceipt, "status">
}

export interface AssistedOrderCatalogProduct {
  id: string
  code: string
  name: string
  categoryCode: string
  categoryName?: string
  categoryParentCode?: string | null
  categoryParentName?: string | null
  fulfillmentStation: 'bar' | 'kitchen' | 'cashier' | 'none'
  productKind: 'single' | 'bundle'
  bundleComponents: Array<{
    productId: string
    code: string
    name: string
    quantity: number
    sortOrder: number
    note: string | null
  }>
  bundleChoiceGroups?:Array<{
    id:string;code:string;name:string;selectionCount:number;sortOrder:number
    options:Array<{ productId:string;code:string;name:string;quantity:number;sortOrder:number;available:boolean;unavailableReason?:string|null }>
  }>
  productSnapshot: Record<string, unknown>
  allowedChannels: Array<'guest_qr' | 'staff_assisted' | 'cashier' | 'reservation' | 'integration'>
  guestVisible: boolean
  recommendationEnabled: boolean
  recommendationMinGuests: number
  recommendationMaxGuests: number
  recommendationPriority: number
  recommendationSceneTags: string[]
  recommendationIntentTags: string[]
  recommendationTasteTags: string[]
  recommendationDwellTags: string[]
  recommendationSingleWaveEligible: boolean
  recommendationExpectedPrepMinutes: number
  recommendationHoldMinutes: number
  recommendationUpgradeProductId: string | null
  menuSortOrder: number
  availableFrom: string | null
  availableUntil: string | null
  maxOrderQuantity: number
  costAmountMinor?: number | null
  status: 'active' | 'sold_out' | 'inactive'
  isAvailable: boolean
  availabilityReasons?:string[]
  inventoryConfigurationComplete: boolean
  inventoryAvailable: boolean
  standardPrice: null | {
    amountMinor: string | null
    currency: string | null
  }
}

export interface AssistedOrderResult {
  publicId?:string
  productionMessage?:string
  id: string
  orderMode: 'paid' | 'gift'
  totalAmountMinor: number
  currency: string
  amounts: {
    grossAmount: number
    discountAmount: number
    giftAmount: number
    payableAmount: number
  }
  paymentNextStep: {
    status: 'required' | 'deferred' | 'settled'
    action: 'create_payment_intent' | 'settle_table_later' | 'none'
    orderId: string
    amountMinor: number
    currency: string
    paymentStatus: string
  }
}

export interface ObservationCandidate {
  id: string
  mentionIndex: number
  rawMention: string
  orderItemId: string
  productId: string
  productName: string
  rank: number
  confidence: number
  matchKind: 'exact_name' | 'search_text' | 'order_context' | 'manual'
}

export interface ObservationDraft {
  publicId: string
  status: 'draft'
  inputKind: 'text' | 'voice_transcript'
  rawContent: string
  parseConfidence: number
  needsImmediateAction: boolean
  serviceTaskId: string | null
  candidates: ObservationCandidate[]
  clarificationRequired: boolean
  clarificationPrompt: string | null
}

export type ObservationExpressionKind = 'objective_fact' | 'customer_quote' | 'staff_judgement' | 'system_inference'
export type ObservationScopeKind = 'table' | 'seat' | 'customer' | 'product'
export type ObservationEventType = 'remaining' | 'consumed_little' | 'praise' | 'complaint' | 'too_sweet'
  | 'too_cold' | 'served_late' | 'presentation' | 'portion' | 'other'
export type ObservationDegree = 'little' | 'half' | 'most' | 'almost_untouched' | 'unknown'

export interface ObservationEvent {
  id: string
  eventGroupId: string
  revision: number
  expressionKind: ObservationExpressionKind
  scopeKind: ObservationScopeKind
  eventType: ObservationEventType
  degree: ObservationDegree | null
  reasonCode: string | null
  seatLabel: string | null
  customerId: string | null
  productId: string | null
  productName: string | null
  orderItemId: string | null
  selectedCandidateId: string | null
  confidence: number
  rawExcerpt: string | null
  needsImmediateAction: boolean
  serviceTaskId: string | null
  createdAt: string
}

export interface ObservationRevision {
  id: string
  reason: string
  correctedBy: string
  createdAt: string
  before: Record<string, unknown>
  after: Record<string, unknown>
}

export interface ObservationHistoryItem {
  publicId: string
  inputKind: 'text' | 'voice_transcript'
  rawContent: string | null
  parseConfidence: number
  needsImmediateAction: boolean
  serviceTaskId: string | null
  serviceTaskStatus: string | null
  recordedBy: string
  confirmedBy: string
  confirmedAt: string
  events: ObservationEvent[]
  revisions: ObservationRevision[]
}

export interface ObservationHistory {
  items: ObservationHistoryItem[]
  permissions: { canCorrect: boolean; canViewRaw: boolean }
}

export interface ObservationEventReplacement {
  expressionKind: ObservationExpressionKind
  scopeKind: ObservationScopeKind
  eventType: ObservationEventType
  degree: ObservationDegree | null
  reasonCode: string | null
  seatLabel: string | null
  customerId: string | null
  candidateId: string | null
  productId: string | null
  confidence: number
  rawExcerpt: string
}

export interface GuestCountChange {
  tableId: string
  locationVersion: number
  expectedGuestCount: number
  guestCount: number
  capacityOverrideReason?: string
}

export interface TicketInboxItem { activityId: string; title: string; waiting: number }

export interface StaffActionsApiPort {
  readonly ticketCash?:StaffTicketCashApi
  loadTicketInbox?(signal?: AbortSignal): Promise<TicketInboxItem[]>
  updateGuestCount(sessionId: string, change: GuestCountChange, key: string): Promise<number>
  loadMemberGiftWallet?(code:string,cursor?:string,signal?:AbortSignal):Promise<MemberGiftWallet>
  runMemberGiftCommand?(employeeId:string,command:MemberGiftCommand,key:string):Promise<MemberGiftReceipt>
  loadActivityBoard?(station:'bar'|'kitchen'|'pickup',signal?:AbortSignal):Promise<ActivityProductionBoard>
  runActivityProduction?(command:ActivityProductionCommand,key:string):Promise<ActivityProductionResult>
  recoverActivityProduction?(recovery:ActivityProductionRecovery):Promise<ActivityProductionResult>
  loadMemberVisit?(code: string, signal?: AbortSignal): Promise<import('../../shared/member-visit').MemberVisitStatus>
  checkInMemberVisit?(code: string, businessDate: string): Promise<import('../../shared/member-visit').MemberVisit>
  cancelMemberVisit?(code: string, businessDate: string, visitId: string): Promise<import('../../shared/member-visit').MemberVisit>
  lookupMemberParticipation?(code: string, signal?: AbortSignal): Promise<import('../../shared/member-participation').MemberParticipation>
  loadKitchenBoard?(signal?:AbortSignal,stationCode?:'bar'|'kitchen'):Promise<KitchenBoardData>
  runKitchenCommand?(employeeId:string,command:KitchenCommand,key:string,stationCode?:'bar'|'kitchen'):Promise<KitchenCommandResult>
  loadKitchenHandoffPreview?(batchId:string,stationCode?:'bar'|'kitchen',signal?:AbortSignal):Promise<KitchenHandoffPreview>
  createDeliveryBatch?(items:Array<{taskId:string;quantity:number}>):Promise<void>
  loadOperations(signal?: AbortSignal): Promise<StaffOperationsData>
  loadFulfillment(signal?: AbortSignal): Promise<StaffFulfillmentData>
  loadMemberBenefitTasks?(tableSessionId?: string | null, signal?: AbortSignal): Promise<StaffMemberBenefitTasks>
  redeemAnnualGift?(input: Readonly<{
    reservationId: string; benefitId: string; customerId: string; tableSessionId: string
    selectedProductId: string; substitutionReason: string | null
  }>): Promise<void>
  cancelAnnualGift?(input: Readonly<{
    reservationId:string;customerId:string;tableSessionId:string;reason:string
  }>):Promise<void>
  redeemDailySnack?(claimCode: string): Promise<void>
  cancelDailySnack?(claimCode: string, reason: string): Promise<void>
  readonly reservationReception?: ReservationReception
  readReservationContact?(id: string, reason: string): Promise<{contact: string}>
  cancelReservation?(id: string, reason: string, overridePolicy: boolean): Promise<unknown>
  loadReservations(options?: StaffReservationListOptions, signal?: AbortSignal): Promise<StaffReservation[]>
  loadServiceTaskReceipt?(taskId: string, signal?: AbortSignal): Promise<{ title: string; publicId: string; tableCode: string; status: string } | null>
  loadReservationPage?(options: StaffReservationListOptions, page: number, signal?: AbortSignal): Promise<{ data: StaffReservation[]; hasMore: boolean }>
  loadReservationIntake?(signal?: AbortSignal): Promise<StaffReservationIntakeEntry[]>
  overrideReservationPriority?(input: Readonly<{ kind: 'reservation' | 'waitlist'; publicId: string; mode: 'promote' | 'demote' | 'clear'; reason: string }>): Promise<void>
  pendingTableAssignment?(): AssignmentRecoverySummary | null
  recoverTableAssignment?(): Promise<void>
  loadTableAssignments(signal?: AbortSignal): Promise<StaffTableAssignment[]>
  loadTableAssignmentOptions(signal?: AbortSignal): Promise<StaffTableAssignmentOptions>
  assignTables(input: Readonly<{
    tableIds: string[]
    employeeId: string
    roleId: string
    assignmentType: StaffTableAssignmentType
    startsAt: string
    endsAt?: string | null
    reason: string
  }>): Promise<void>
  endTableAssignment(assignmentId: string, reason: string): Promise<void>
  openTable(input: Readonly<{
    forTicketHolder?: boolean
    primaryServiceEmployeeId?: string
    minimumSpendMode?:'order_gate'|'prepaid'
    minimumSpendMinor?: number
    tableId: string
    guestCount: number
    capacityOverrideReason?: string
    guestProfileSnapshot?: Readonly<{
      recommendationScene: 'friends' | 'business' | 'date' | 'other'
    }>
  }>): Promise<void>
  closeTable(sessionId: string, sessionStatus?: 'open' | 'closing'): Promise<void>
  closeTableAfterCustomerLeft(sessionId: string, reasonNote: string): Promise<void>
  setGuestCartFreeze(sessionId: string, frozen: boolean, reason?: string): Promise<void>
  transferTable(input: Readonly<{
    tableSessionId: string
    expectedSourceTableId: string
    expectedLocationVersion: number
    targetTableId: string
    capacityOverrideReason?: string
  }>): Promise<void>
  loadTableParticipants(tableSessionId:string,signal?:AbortSignal):Promise<StaffTableParticipant[]>
  previewParticipantMovement(input:Readonly<{
    sourceTableSessionId:string
    movementKind:'participant_split'|'participant_merge'
    targetTableId:string
    targetTableSessionId:string|null
    movedGuestCount:number
    participantPublicIds:string[]
    capacityOverrideReason?:string
  }>):Promise<StaffParticipantMovementPreview>
  moveParticipants(input:Readonly<ParticipantMovementInput>):Promise<void>
  pendingParticipantMovement?():MovementRecoverySummary|null
  loadParticipantMovementHistory?(cursor?:string):Promise<ParticipantMovementHistory>
  sealParticipantMovement?():Promise<void>
  recoverParticipantMovement?():Promise<void>
  acknowledgeComplaint(taskId: string): Promise<void>
  completeServiceTask(taskId: string, note?: string): Promise<void>
  runKdsAction(taskId: string, action: 'complete' | 'deliver' | 'remake', quantity?:number): Promise<void>
  loadItemAfterSalesAccess?():Promise<{enabled:boolean;recoveryAvailable?:boolean;employeeId:string}>
  unattributedKdsTaskIds?():string[]
  pendingKdsActions?():Array<{taskId:string;action:'complete'|'deliver'|'remake';quantity?:number}>
  recoverKdsResults?():Promise<void>
  cancelKdsTask(taskId: string, reasonNote: string): Promise<void>
  actOnReservation(reservationId: string, action: 'confirm' | 'arrive' | 'complete'): Promise<void>
  loadAssistedOrderAccess(signal?: AbortSignal): Promise<AssistedOrderAccess>
  loadFulfillmentHistory?(input: {kind:'prepared'|'delivered';date:string;table:string;page:number}, signal?: AbortSignal):Promise<OperatingHistory>
  revealOrderCallContact?(tableSessionId: string, orderPublicId: string): Promise<{contact:string}>
  loadTableOrderDetails?(tableSessionId: string, signal?: AbortSignal): Promise<StaffTableOrderDetail[]>
  loadTablePendingReview?(tableSessionId: string, signal?: AbortSignal): Promise<StaffTablePendingReview>
  loadTablePaymentOrders?(tableSessionId: string, signal?: AbortSignal): Promise<StaffTablePaymentOrder[]>
  loadAssistedOrderCatalog(signal?: AbortSignal): Promise<AssistedOrderCatalogProduct[]>
  issueAssistedOrderContext(input: Readonly<{
    tableSessionId: string
  }>): Promise<string>
  submitAssistedOrder(input: Readonly<{
    tableSessionId: string
    assistedOrderContextToken: string
    sponsorAttemptKey?:string
    sponsorship?:import('../../shared/sponsor-tender').SponsorTender
    channelQuoteId?: string
    orderMode: 'paid' | 'gift'
    replacementCaseId?:string
    replacementPreviousOrderId?:string
    items: ReadonlyArray<{ productId: string; quantity: number; note?: string;bundleSelections?:Array<{
      groups:Array<{ groupId:string;productIds:string[] }>
    }> }>
    fulfillmentNote?: string
    giftReason?: string
    settlementMode: 'immediate_payment' | 'table_tab'
  }>): Promise<AssistedOrderResult>
  lookupBarcodeReceipt?(attempt: TableBarcodeAttempt, signal?: AbortSignal): Promise<BarcodeReceipt | null>
  createOnlinePayment(input: Readonly<{
    orderId: string
    orderIds?:string[]
    amountMinor?:number
    provider: 'postar' | 'simulation'
    method: 'native_qr' | 'auth_code'
    customerAuthCode?: string
    barcodeAttempt?: TableBarcodeAttempt
  }>): Promise<OnlinePaymentAction>
  recordManualPayment(input: Readonly<{
    orderId: string
    orderIds?:string[]
    amountMinor?:number
    expectedOutstandingMinor?:number
    provider: 'cash' | 'physical_pos' | 'external_manual'
    receiptReference: string
    idempotencyKey?: string
    terminalId?: string
    externalMethodCode?: 'bank_transfer' | 'mobile_wallet' | 'stored_value_voucher' | 'corporate_account' | 'other'
    collectionNote?: string
  }>): Promise<void>
  loadOnlinePaymentStatus(
    paymentId: string,
    signal?: AbortSignal,
  ): Promise<'pending' | 'succeeded' | 'failed' | 'closed'>
  queryOnlinePayment(paymentId: string): Promise<'pending' | 'succeeded' | 'failed' | 'closed'>
  releaseUnresolvedPaymentForRetry(paymentId: string, reason: string): Promise<void>
  parseObservation(input: Readonly<{
    tableSessionId: string
    rawContent: string
    needsImmediateAction: boolean
  }>): Promise<ObservationDraft>
  confirmObservation(input: Readonly<{
    observationPublicId: string
    candidateId: string | null
    confidence: number
    rawExcerpt: string
    expressionKind: ObservationExpressionKind
    eventType: ObservationEventType
    degree: ObservationDegree | null
  }>): Promise<{ publicId: string; status: string; serviceTaskId: string | null }>
  loadRecentObservations(tableSessionId: string, signal?: AbortSignal): Promise<ObservationHistory>
  loadTableRecommendation(tableSessionId: string, signal?: AbortSignal): Promise<StaffRecommendationSession | null>
  modifyTableRecommendation(input: Readonly<{
    recommendationPublicId: string
    sourceProductId: string
    targetProductId: string
    reasonCode: RecommendationStaffModificationReason
  }>): Promise<StaffRecommendationModification>
  reviseObservation(input: Readonly<{
    observationPublicId: string
    eventId: string
    reason: string
    replacement: ObservationEventReplacement
  }>): Promise<ObservationEvent>
}

export interface StaffReservationListOptions {
  status?: 'pending'
  range?: 'current' | 'carryover' | 'history'
  search?: string
  from?: string
  to?: string
}

export interface StaffActionsApiOptions {
  staffSessionId?: string
  commandStorage?: Pick<Storage,'getItem'|'setItem'|'removeItem'>
  fetch?: typeof fetch
  timeoutMs?: number
  createIdempotencyKey?: () => string
}

export class StaffActionsApi implements StaffActionsApiPort {
  async loadMemberGiftWallet(code:string,cursor?:string,signal?:AbortSignal):Promise<MemberGiftWallet> {
    const response=await this.request('/api/staff/native-benefit-wallet/lookup',{method:'POST',signal,
      headers:new Headers({'content-type':'application/json'}),body:JSON.stringify({code,...(cursor?{cursor}:{})})},true)
    const payload=await readJson(response)
    if(!isObject(payload)||!isObject(payload.data)||typeof payload.data.employeeId!=='string'||typeof payload.data.customerId!=='string'
      ||!Array.isArray(payload.data.items)||!Array.isArray(payload.data.tables)||!Array.isArray(payload.data.permissions))
      throw new StaffActionsApiError('赠品权益未能读取，请重试','INVALID_RESPONSE',response.status)
    return payload.data as unknown as MemberGiftWallet
  }
  async runMemberGiftCommand(employeeId:string,command:MemberGiftCommand,key:string):Promise<MemberGiftReceipt> {
    const requestKey=`native-business-${key}`
    const response=await this.request(`/api/staff/native-benefit-wallet/commands/${command.action}`,{method:'POST',
      headers:new Headers({'content-type':'application/json','idempotency-key':requestKey}),body:JSON.stringify(command.body)})
    const payload=await readJson(response)
    if(!isObject(payload)||!isObject(payload.data)||payload.data.employeeId!==employeeId
      ||payload.data.customerId!==command.body.customerId||payload.data.requestKey!==requestKey||payload.data.action!==command.action
      ||!isObject(payload.data.result)||typeof payload.data.result.id!=='string')
      throw new StaffActionsApiError('原兑换回执未能核对，请恢复原操作','INVALID_RESPONSE',response.status)
    return payload.data as unknown as MemberGiftReceipt
  }
  async loadMemberVisit(code: string, signal?: AbortSignal): Promise<import('../../shared/member-visit').MemberVisitStatus> {
    const response = await this.request('/api/staff/member-visits/lookup', { method: 'POST', signal,
      body: JSON.stringify({ code }), headers: new Headers({ 'content-type': 'application/json' }) }, true)
    const payload = await readJson(response)
    if (!isObject(payload) || !isObject(payload.data) || typeof payload.data.memberNo !== 'string'
      || typeof payload.data.businessDate !== 'string' || typeof payload.data.canCheckIn !== 'boolean'
      || !(payload.data.visit === null || isObject(payload.data.visit) && typeof payload.data.visit.id === 'string')) {
      throw new StaffActionsApiError('签到状态未能读取，请重试', 'INVALID_RESPONSE', response.status)
    }
    return payload.data as unknown as import('../../shared/member-visit').MemberVisitStatus
  }
  async checkInMemberVisit(code: string, businessDate: string): Promise<import('../../shared/member-visit').MemberVisit> {
    return this.memberVisitCommand('check-in', { code, businessDate })
  }
  async cancelMemberVisit(code: string, businessDate: string, visitId: string): Promise<import('../../shared/member-visit').MemberVisit> {
    return this.memberVisitCommand('cancel', { code, businessDate, visitId, reason: '员工现场核对，撤回误签到' })
  }
  private async memberVisitCommand(action: 'check-in' | 'cancel', body: Record<string, string>): Promise<import('../../shared/member-visit').MemberVisit> {
    return executeRecoverableCommand(`${this.employeeId}:member-visit:${action}`, body, `member-visit-${this.createIdempotencyKey()}`, async key => {
      const response = await this.request(`/api/staff/member-visits/${action}`, { method: 'POST', body: JSON.stringify(body),
        headers: new Headers({ 'content-type': 'application/json', 'idempotency-key': key }) })
      const payload = await readJson(response)
      if (!isObject(payload) || !isObject(payload.data) || typeof payload.data.id !== 'string') throw new StaffActionsApiError('签到结果未能读取，请重新读取状态', 'INVALID_RESPONSE', response.status)
      return payload.data as unknown as import('../../shared/member-visit').MemberVisit
    })
  }
  async lookupMemberParticipation(code: string, signal?: AbortSignal): Promise<import('../../shared/member-participation').MemberParticipation> {
    const response = await this.request('/api/staff/member-participation/lookup', {
      method: 'POST', signal, body: JSON.stringify({ code }),
      headers: new Headers({ 'content-type': 'application/json' }),
    }, true)
    const body = await readJson(response)
    if (!isObject(body) || !isObject(body.data)) throw new StaffActionsApiError('会员查询结果未能读取，请重试', 'INVALID_RESPONSE', response.status)
    return body.data as unknown as import('../../shared/member-participation').MemberParticipation
  }
  private readonly pendingKdsCommands = new Map<string, {key:string;quantity?:number}>()
  private readonly commandStorage:StaffActionsApiOptions['commandStorage']
  private employeeId = 'current-session'
  private guardedAssignments = false
  private readonly participantMovementRecovery: ParticipantMovementRecovery
  private readonly assignmentRecovery: AssignmentRecovery
  readonly reservationReception: ReservationReception
  private readonly staffSessionId: string | undefined
  private readonly send: typeof fetch
  private readonly timeoutMs: number
  private readonly createIdempotencyKey: () => string

  constructor(options: Readonly<StaffActionsApiOptions> = {}) {
    this.staffSessionId = options.staffSessionId
    this.commandStorage=options.commandStorage??safeCommandStorage()
    this.send = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.timeoutMs = options.timeoutMs ?? 8_000
    this.createIdempotencyKey = options.createIdempotencyKey ?? (() => crypto.randomUUID())
    this.participantMovementRecovery=new ParticipantMovementRecovery(
      ()=>this.employeeId==='current-session'?this.staffSessionId??null:this.employeeId,this.commandStorage,
      async(body,key,recovery,seal)=>{
        const headers=new Headers({'content-type':'application/json','x-idempotency-key':key})
        if(recovery)headers.set('x-table-movement-recovery','1')
        if(seal)headers.set('x-table-movement-seal','1')
        return readJson(await this.request(`/api/table-management/sessions/${encodeURIComponent(body.sourceTableSessionId)}/participant-movements`,{method:'POST',headers,body:JSON.stringify(body)}))
      },async(body,receipt)=>{await Promise.all([this.loadTableParticipants(body.sourceTableSessionId),this.loadTableParticipants(receipt.targetTableSessionId)])},
      ()=>`web-participants-${this.createIdempotencyKey()}`)
    this.reservationReception = new ReservationReception(async (path, init) => {
      const response = await this.request(path, {
        method: init?.method ?? 'GET', body: init?.body,
        headers: new Headers({ accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}), ...(init?.key ? { 'idempotency-key': init.key } : {}) }),
      })
      return readJson(response)
    }, () => this.employeeId === 'current-session' ? null : this.employeeId,
    this.commandStorage, globalThis.location?.origin ?? 'local', this.createIdempotencyKey)
    this.assignmentRecovery = new AssignmentRecovery(this.commandStorage,
      () => ({ employeeId: this.employeeId === 'current-session' ? null : this.employeeId, sessionId: this.staffSessionId ?? null }),
      async (path, body, key) => {
        const actorId = this.employeeId
        const response = await this.request(path, { method: 'POST', body,
          headers: new Headers({ 'content-type': 'application/json', 'x-idempotency-key': key }) })
        const receipt = await readJson(response)
        validateAssignmentReceipt(receipt, path, body, actorId)
      })
  }

  async loadOperations(signal?: AbortSignal): Promise<StaffOperationsData> {
    const data = await this.getData<StaffOperationsData>('/api/operations', signal)
    if (!signal?.aborted && data.actor?.id) this.employeeId = data.actor.id
    return data
  }

  async loadTicketInbox(signal?: AbortSignal) {
    return this.getData<TicketInboxItem[]>('/api/staff/activity-operations/ticket-reception-inbox',signal)
  }
  async loadActivityBoard(station:'bar'|'kitchen'|'pickup',signal?:AbortSignal) {
    return this.getData<ActivityProductionBoard>(`/api/commerce/activity-service/board?station=${station}`,signal)
  }
  async recoverActivityProduction(recovery:ActivityProductionRecovery):Promise<ActivityProductionResult> {
    const response=await this.request('/api/commerce/activity-service/recovery',{
      method:'POST',body:JSON.stringify(recovery),headers:new Headers({'content-type':'application/json'}),
    })
    const body=await readJson(response)
    if(!isObject(body)||!isObject(body.data)||typeof body.data.receiptId!=='string'||!Array.isArray(body.data.lines))throw new StaffActionsApiError('原结果未能读取，请保留记录继续恢复','INVALID_RESPONSE',response.status)
    return body.data as unknown as ActivityProductionResult
  }
  async runActivityProduction(command:ActivityProductionCommand,key:string):Promise<ActivityProductionResult> {
    const response=await this.request('/api/commerce/activity-service/commands',{
      method:'POST',body:JSON.stringify(command),headers:new Headers({'content-type':'application/json','idempotency-key':key}),
    })
    const body=await readJson(response)
    if(!isObject(body)||!isObject(body.data)||typeof body.data.receiptId!=='string'||!Array.isArray(body.data.lines))throw new StaffActionsApiError('结果未能读取，请恢复原操作','INVALID_RESPONSE',response.status)
    return body.data as unknown as ActivityProductionResult
  }

  async loadKitchenBoard(signal?:AbortSignal,stationCode:'bar'|'kitchen'='kitchen'):Promise<KitchenBoardData>{
    const path=`/api/commerce/kitchen-board?station=${stationCode}`
    const board=await this.getData<KitchenBoardData>(path,signal)
    if(board.actionSessionValid!==false)return board
    await this.request('/api/auth/heartbeat',{method:'POST',signal,body:'{}',headers:new Headers({'content-type':'application/json'})})
    return this.getData(path,signal)
  }
  async loadKitchenHandoffPreview(batchId:string,stationCode:'bar'|'kitchen'='kitchen',signal?:AbortSignal):Promise<KitchenHandoffPreview>{
    return this.getData(`/api/commerce/kitchen-board/handoff-preview?batchId=${encodeURIComponent(batchId)}&station=${stationCode}`,signal)
  }
  async runKitchenCommand(employeeId:string,command:KitchenCommand,key:string,stationCode:'bar'|'kitchen'='kitchen'):Promise<KitchenCommandResult>{
    const response=await this.request('/api/commerce/kitchen-board/commands',{
      method:'POST',body:JSON.stringify({employeeId,command,...(stationCode==='bar'?{stationCode}:{})}),
      headers:new Headers({'content-type':'application/json','idempotency-key':key}),
    })
    const body=await readJson(response)
    if(!isObject(body)||!isObject(body.data))throw new StaffActionsApiError('操作结果未能读取，请恢复原操作','INVALID_RESPONSE',response.status)
    return body.data as unknown as KitchenCommandResult
  }

  async loadFulfillment(signal?: AbortSignal): Promise<StaffFulfillmentData> {
    const queue = await this.getData<StaffFulfillmentData>('/api/commerce/fulfillment', signal)
    if (queue.actor.actionSessionValid !== false) return queue
    // A backgrounded phone can outlive its online lease while its login remains
    // valid. Renew through authentication, then re-read server permissions once.
    // Expired/revoked credentials still fail at the heartbeat; never grant locally.
    if (signal?.aborted) throw new StaffActionsApiError('操作已取消', 'ABORTED', null)
    await this.request('/api/auth/heartbeat', {
      method: 'POST', signal, body: '{}',
      headers: new Headers({ accept: 'application/json', 'content-type': 'application/json' }),
    })
    return this.getData('/api/commerce/fulfillment', signal)
  }

  async loadMemberBenefitTasks(tableSessionId: string | null = null, signal?: AbortSignal): Promise<StaffMemberBenefitTasks> {
    const suffix = tableSessionId === null ? '' : `?tableSessionId=${encodeURIComponent(tableSessionId)}`
    const [annualGifts, dailySnacks] = await Promise.all([
      this.getData<StaffMemberBenefitTasks['annualGifts']>(`/api/staff/annual-benefit-reservations${suffix}`, signal),
      this.getData<StaffMemberBenefitTasks['dailySnacks']>(`/api/staff/annual-daily-snack-claims${suffix}`, signal),
    ])
    return { annualGifts, dailySnacks }
  }

  async redeemAnnualGift(input: Readonly<{
    reservationId: string; benefitId: string; customerId: string; tableSessionId: string
    selectedProductId: string; substitutionReason: string | null
  }>): Promise<void> {
    await this.command(`/api/benefit-reservations/${encodeURIComponent(input.reservationId)}/redeem`, {
      benefitId: input.benefitId, customerId: input.customerId, tableSessionId: input.tableSessionId,
      selectedProductId: input.selectedProductId, substitutionReason: input.substitutionReason,
    }, 'idempotency-key')
  }

  async cancelAnnualGift(input:Readonly<{
    reservationId:string;customerId:string;tableSessionId:string;reason:string
  }>):Promise<void> {
    await this.command(`/api/staff/annual-benefit-reservations/${encodeURIComponent(input.reservationId)}/cancel`,{
      customerId:input.customerId,tableSessionId:input.tableSessionId,reason:input.reason,
    },'idempotency-key')
  }

  async redeemDailySnack(claimCode: string): Promise<void> {
    await this.command(`/api/staff/annual-daily-snack-claims/${encodeURIComponent(claimCode)}/redeem`, {}, 'idempotency-key')
  }

  async cancelDailySnack(claimCode: string, reason: string): Promise<void> {
    await this.command(`/api/staff/annual-daily-snack-claims/${encodeURIComponent(claimCode)}/cancel`, { reason }, 'idempotency-key')
  }

  async readReservationContact(id: string, reason: string): Promise<{contact: string}> {
    return this.postData(`/api/staff/reservations/${encodeURIComponent(id)}/contact`, {reason}, 'idempotency-key')
  }

  async cancelReservation(id: string, reason: string, overridePolicy: boolean): Promise<unknown> {
    return this.command(`/api/staff/reservations/${encodeURIComponent(id)}/cancel`, {reason, overridePolicy}, 'idempotency-key')
  }

  async loadPendingReservationCounts(signal?: AbortSignal) {
    const counts = await this.getData<{current: number; carryover: number}>('/api/staff/reservations/pending-counts', signal)
    if (!counts || ![counts.current, counts.carryover].every(value => Number.isSafeInteger(value) && value >= 0)) {
      throw new StaffActionsApiError('预约数量暂时无法读取', 'INVALID_RESPONSE', 200)
    }
    return counts
  }

  async loadReservations(options: StaffReservationListOptions = {}, signal?: AbortSignal): Promise<StaffReservation[]> {
    return (await this.loadReservationPage(options, undefined, signal)).data
  }

  loadServiceTaskReceipt(taskId: string, signal?: AbortSignal) {
    return this.getData<{ title: string; publicId: string; tableCode: string; status: string } | null>(`/api/service-tasks/${encodeURIComponent(taskId)}/receipt`, signal)
  }

  async loadReservationPage(options: StaffReservationListOptions, page?: number, signal?: AbortSignal) {
    const query = new URLSearchParams()
    if (options.status) query.set('status', options.status)
    if (options.search) query.set('search', options.search)
    if (options.range !== undefined && options.range !== 'current') query.set('range', options.range)
    if (options.from !== undefined) query.set('from', options.from)
    if (options.to !== undefined) query.set('to', options.to)
    if (page !== undefined) query.set('page', String(page))
    const suffix = query.size === 0 ? '' : `?${query.toString()}`
    const response = await this.request(`/api/staff/reservations${suffix}`, { method: 'GET', signal })
    const body = await readJson(response)
    if (!isObject(body) || !Array.isArray(body.data)) throw new StaffActionsApiError('预约列表无法读取', 'INVALID_RESPONSE', response.status)
    return { data: body.data as StaffReservation[], hasMore: body.hasMore === true }
  }

  loadReservationIntake(signal?: AbortSignal): Promise<StaffReservationIntakeEntry[]> {
    const window = shanghaiCalendarDay()
    return this.getData(`/api/staff/reservation-intake?from=${encodeURIComponent(window.from)}&to=${encodeURIComponent(window.to)}`, signal)
  }

  async overrideReservationPriority(input: Readonly<{ kind: 'reservation' | 'waitlist'; publicId: string; mode: 'promote' | 'demote' | 'clear'; reason: string }>): Promise<void> {
    await this.command(`/api/staff/reservation-intake/${input.kind}/${encodeURIComponent(input.publicId)}/priority-override`, {
      mode: input.mode, reason: input.reason,
    }, 'idempotency-key')
  }

  pendingTableAssignment(): AssignmentRecoverySummary | null {
    // Old servers retain the original webpage behavior; an already recorded
    // guarded command remains recoverable even during a server rollback.
    try {
      if (!this.guardedAssignments && this.commandStorage?.getItem('mbox.assignment-recovery.v1') == null) return null
    } catch { /* summary reports storage damage without crashing the page */ }
    return this.assignmentRecovery.summary()
  }
  async recoverTableAssignment(): Promise<void> { await this.assignmentRecovery.recover() }
  async loadTableAssignments(signal?: AbortSignal): Promise<StaffTableAssignment[]> {
    const confirmationKey = this.pendingTableAssignment() ? this.assignmentRecovery.confirmedReadToken() : null
    const rows = await this.getData<StaffTableAssignment[]>('/api/table-management/assignments', signal)
    if (!Array.isArray(rows)) throw new StaffActionsApiError('责任列表无法确认，请重新读取', 'INVALID_RESPONSE', null)
    if (!signal?.aborted) await this.assignmentRecovery.acknowledgeRead(confirmationKey)
    return rows
  }

  async loadTableAssignmentOptions(signal?: AbortSignal): Promise<StaffTableAssignmentOptions> {
    this.guardedAssignments = false
    const data = await this.getData<StaffTableAssignmentOptions>('/api/table-management/assignment-options', signal)
    if (!signal?.aborted) {
      this.guardedAssignments = data.supportsGuardedAssignmentRecovery === true
      if (typeof data.currentEmployeeId === 'string' && data.currentEmployeeId) this.employeeId = data.currentEmployeeId
    }
    return data
  }

  async assignTables(input: Readonly<{
    tableIds: string[]
    employeeId: string
    roleId: string
    assignmentType: StaffTableAssignmentType
    startsAt: string
    endsAt?: string | null
    reason: string
  }>): Promise<void> {
    if (this.guardedAssignments || this.pendingTableAssignment()) {
      const body = { ...input, tableIds: [...input.tableIds].sort(), endsAt: input.endsAt ?? null }
      await this.assignmentRecovery.run(stableAssignmentIntent({ kind: 'batch', ...body }), () => ({
        path: '/api/table-management/guarded-assignments/batch', body, key: `web-assignment-${this.createIdempotencyKey()}`,
      }))
      return
    }
    await this.command('/api/table-management/assignments/batch', input, 'x-idempotency-key')
  }

  async endTableAssignment(assignmentId: string, reason: string): Promise<void> {
    if (this.guardedAssignments || this.pendingTableAssignment()) {
      await this.assignmentRecovery.run(stableAssignmentIntent({ kind: 'end', assignmentId, reason }), () => ({
        path: `/api/table-management/guarded-assignments/${encodeURIComponent(assignmentId)}/end`,
        body: { endsAt: new Date().toISOString(), reason }, key: `web-assignment-${this.createIdempotencyKey()}`,
      }))
      return
    }
    await this.command(
      `/api/table-management/assignments/${encodeURIComponent(assignmentId)}/end`,
      { endsAt: new Date().toISOString(), reason },
      'x-idempotency-key',
    )
  }

  async openTable(input: Readonly<{
    forTicketHolder?: boolean
    primaryServiceEmployeeId?: string
    minimumSpendMode?:'order_gate'|'prepaid'
    minimumSpendMinor?: number
    tableId: string
    guestCount: number
    capacityOverrideReason?: string
    guestProfileSnapshot?: Readonly<{
      recommendationScene: 'friends' | 'business' | 'date' | 'other'
    }>
  }>): Promise<void> {
    await this.command('/api/table-management/sessions/open', input, 'x-idempotency-key')
  }

  async updateGuestCount(sessionId: string, change: GuestCountChange, key: string): Promise<number> {
    const path = `/api/table-management/sessions/${encodeURIComponent(sessionId)}/guest-count`
    const response = await this.request(path, {
      method: 'POST', body: JSON.stringify(change),
      headers: { 'content-type': 'application/json', 'x-idempotency-key': key },
    })
    const receipt = await readJson(response).catch(() => null)
    const current = isObject(receipt) && isObject(receipt.meta) ? receipt.meta.currentGuestCount : undefined
    if (!isObject(receipt) || !isObject(receipt.data) || receipt.data.guestCount !== change.guestCount ||
        typeof current !== 'number' || !Number.isInteger(current) || current < 1 || current > 200) {
      throw new StaffActionsApiError('保存回执未能确认', 'INVALID_GUEST_COUNT_RECEIPT', null)
    }
    return current
  }

  async closeTable(sessionId: string, sessionStatus: 'open' | 'closing' = 'open'): Promise<void> {
    const operationKey = `staff-close-${sessionId}`
    const beganClosing = sessionStatus === 'open'
    if (beganClosing) {
      await this.command(
        `/api/table-sessions/${encodeURIComponent(sessionId)}/begin-closing`,
        {},
        'idempotency-key',
        `${operationKey}-begin`,
      )
    }
    try {
      await this.command(
        `/api/table-sessions/${encodeURIComponent(sessionId)}/close`,
        {},
        'idempotency-key',
        `${operationKey}-complete`,
      )
    } catch (error) {
      if (!beganClosing) throw error
      const message = error instanceof Error ? error.message : '关台结果无法确认'
      throw new StaffActionsApiError(message, 'TABLE_CLOSE_PARTIAL', null, true)
    }
  }

  async closeTableAfterCustomerLeft(sessionId: string, reasonNote: string): Promise<void> {
    await this.command(
      `/api/table-sessions/${encodeURIComponent(sessionId)}/close-after-customer-left`,
      { reasonNote },
      'idempotency-key',
      `staff-customer-left-turnover-${sessionId}-${this.createIdempotencyKey()}`,
    )
  }

  async setGuestCartFreeze(sessionId: string, frozen: boolean, reason?: string): Promise<void> {
    await this.command(
      `/api/table-sessions/${encodeURIComponent(sessionId)}/guest-cart-freeze`,
      { frozen, ...(frozen ? { reason: reason?.trim() || '服务人员核对本桌点单' } : {}) },
      'idempotency-key',
    )
  }

  async transferTable(input: Readonly<{
    tableSessionId: string
    expectedSourceTableId: string
    expectedLocationVersion: number
    targetTableId: string
    capacityOverrideReason?: string
  }>): Promise<void> {
    await this.command(
      `/api/table-management/sessions/${encodeURIComponent(input.tableSessionId)}/transfer`,
      { targetTableId: input.targetTableId, expectedSourceTableId: input.expectedSourceTableId, expectedLocationVersion: input.expectedLocationVersion, capacityOverrideReason: input.capacityOverrideReason },
      'x-idempotency-key',
    )
  }

  async loadTableParticipants(tableSessionId:string,signal?:AbortSignal):Promise<StaffTableParticipant[]> {
    const data=await this.getData<StaffTableParticipant[]>(
      `/api/table-management/sessions/${encodeURIComponent(tableSessionId)}/participants`,signal,
    )
    if(!Array.isArray(data)||data.some(row=>!isObject(row)||typeof row.publicId!=='string'||!row.publicId.trim()))throw new StaffActionsApiError('桌次名单不完整，请刷新核对原操作','INVALID_PARTICIPANT_LIST',200)
    return data
  }

  previewParticipantMovement(input:Readonly<{
    sourceTableSessionId:string
    movementKind:'participant_split'|'participant_merge'
    targetTableId:string
    targetTableSessionId:string|null
    movedGuestCount:number
    participantPublicIds:string[]
    capacityOverrideReason?:string
  }>):Promise<StaffParticipantMovementPreview> {
    return this.postData(
      `/api/table-management/sessions/${encodeURIComponent(input.sourceTableSessionId)}/participant-movements/preview`,
      input,'x-idempotency-key',
    )
  }

  moveParticipants(input:Readonly<ParticipantMovementInput>):Promise<void> { return this.participantMovementRecovery.run(input) }
  pendingParticipantMovement():MovementRecoverySummary|null { return this.participantMovementRecovery.summary() }
  async loadParticipantMovementHistory(cursor?:string):Promise<ParticipantMovementHistory>{
    const data=await this.getData<ParticipantMovementHistory>(`/api/table-management/participant-movements/history${cursor?`?cursor=${encodeURIComponent(cursor)}`:''}`)
    if(!isObject(data)||!Array.isArray(data.items)||!(data.nextCursor===null||typeof data.nextCursor==='string'&&data.nextCursor.length>0)
      ||data.items.some(row=>!isObject(row)||typeof row.id!=='string'||!row.id||!['whole_table_transfer','participant_split','participant_merge'].includes(row.kind)
        ||!['open','closing','closed'].includes(row.targetSessionStatus)||!Number.isInteger(row.movedGuestCount)||row.movedGuestCount<1||!Number.isFinite(parseInstant(row.occurredAt))
        ||(['sourceTableCode','targetTableCode','employeeName','targetCurrentTableCode'] as const).some(key=>typeof row[key]!=='string'||!row[key])))throw new StaffActionsApiError('历史移动记录不完整，请重新读取；不能据此认定未执行','INVALID_MOVEMENT_HISTORY',200)
    return data
  }
  sealParticipantMovement():Promise<void> { return this.participantMovementRecovery.seal() }
  recoverParticipantMovement():Promise<void> { return this.participantMovementRecovery.recover() }

  async acknowledgeComplaint(taskId: string): Promise<void> {
    await this.command(`/api/service-tasks/${encodeURIComponent(taskId)}/acknowledge`, {}, 'idempotency-key')
  }

  async completeServiceTask(taskId: string, note?: string): Promise<void> {
    await this.command(
      `/api/service-tasks/${encodeURIComponent(taskId)}/complete`,
      note === undefined ? {} : { note },
      'idempotency-key',
    )
  }

  async loadItemAfterSalesAccess():Promise<{enabled:boolean;recoveryAvailable?:boolean;employeeId:string}>{
    return this.getData('/api/commerce/item-after-sales/access')
  }

  async runKdsAction(taskId: string, action: 'complete' | 'deliver' | 'remake', quantity?:number): Promise<void> {
    const employeeId = this.employeeId
    if (employeeId !== 'current-session' && this.unattributedKdsTaskIds().includes(taskId)) throw new StaffActionsApiError('此设备有旧版待确认操作但未记录员工，请由值班经理核对原订单后处理；不会自动重放或创建新操作', 'KDS_LEGACY_OWNER_UNKNOWN', 409)
    const fingerprint = `${employeeId}:${taskId}:${action}`
    this.readPendingKds()
    const pending=this.pendingKdsCommands.get(fingerprint)
    if(pending&&pending.quantity!==quantity)throw new StaffActionsApiError('上次操作尚未确认，请先按原数量恢复结果，再处理下一批','KDS_ORIGINAL_COMMAND_PENDING',409)
    const key=pending?.key??`staff-action-${this.createIdempotencyKey()}`
    this.pendingKdsCommands.set(fingerprint,{key,quantity})
    this.persistPendingKds(employeeId)

    try {
      if(action==='remake')await this.command(`/api/commerce/kds/${encodeURIComponent(taskId)}/remake`,
        {reasonCode:'production_remake',reasonNote:'现场确认后重新制作'},'idempotency-key',key)
      else await this.command(`/api/commerce/kds/${encodeURIComponent(taskId)}/actions`,
        {action,...(quantity===undefined?{}:{quantity})},'idempotency-key',key)
    }catch(error){
      // These application errors are returned only after the command transaction
      // has rolled back. Unknown results and in-progress commands retain the key.
      if(error instanceof StaffActionsApiError&&[400,409].includes(error.status??0)&&[
        'REQUEST_INVALID','QUANTITY_INVALID','QUANTITY_UNAVAILABLE','QUANTITY_FACTS_CONFLICT','QUANTITY_BATCH_NOT_ENABLED',
        'KDS_TRANSITION_CONFLICT','ORDER_ITEM_NOT_READY','TABLE_SESSION_UNAVAILABLE','SHARED_PICKUP_REQUIRED',
        'INVENTORY_INSUFFICIENT','INVENTORY_RECIPE_MISSING','INVENTORY_BALANCE_MISSING',
      ].includes(error.code??'')){
        this.pendingKdsCommands.delete(fingerprint)
        this.persistPendingKds(employeeId)
      }
      throw error
    }
    this.pendingKdsCommands.delete(fingerprint)
    this.persistPendingKds(employeeId)
  }

  private readPendingKds(){
    try{
      const stored=JSON.parse(this.commandStorage?.getItem(`mbox-kds-pending-v2:${this.employeeId}`)??'{}')
      if(!isObject(stored))return
      for(const [fingerprint,value] of Object.entries(stored))if(fingerprint.startsWith(`${this.employeeId}:`)&&isObject(value)&&typeof value.key==='string'
        &&(value.quantity===undefined||Number.isSafeInteger(value.quantity)&&Number(value.quantity)>0))this.pendingKdsCommands.set(fingerprint,{key:value.key,...(value.quantity===undefined?{}:{quantity:Number(value.quantity)})})
    }catch{/* Keep the in-memory recovery when storage is unavailable. */}
  }
  private persistPendingKds(employeeId = this.employeeId){
    const entries=[...this.pendingKdsCommands].filter(([key])=>key.startsWith(`${employeeId}:`))
    try{
      this.commandStorage?.setItem(`mbox-kds-pending-v2:${employeeId}`,JSON.stringify(Object.fromEntries(entries)))
    }catch{/* Private browsing may disallow storage. */}
  }
  unattributedKdsTaskIds(): string[] {
    try {
      const stored = JSON.parse(this.commandStorage?.getItem('mbox-kds-pending-v2:current-session') ?? '{}')
      if (!isObject(stored)) return []
      return Object.entries(stored).flatMap(([fingerprint, value]) => {
        const [actor, taskId, action] = fingerprint.split(':')
        return actor === 'current-session' && taskId && ['complete', 'deliver', 'remake'].includes(action ?? '')
          && isObject(value) && typeof value.key === 'string' ? [taskId] : []
      })
    } catch { return [] }
  }
  pendingKdsActions(){
    this.readPendingKds()
    return [...this.pendingKdsCommands].filter(([key])=>key.startsWith(`${this.employeeId}:`)).flatMap(([key,value])=>{
      const [,taskId,action]=key.split(':')
      return taskId&&['complete','deliver','remake'].includes(action??'')?[{taskId,action:action as 'complete'|'deliver'|'remake',quantity:value.quantity}]:[]
    })
  }
  async recoverKdsResults():Promise<void>{
    // Replays the original payload and key. It never creates a new batch from
    // whatever quantities happen to be visible after a page reload.
    const employeeId = this.employeeId
    for (const pending of this.pendingKdsActions()) {
      if (this.employeeId !== employeeId) throw new StaffActionsApiError('账号已切换，请用原员工账号恢复未确认操作', 'KDS_ACTOR_CHANGED', 409)
      await this.runKdsAction(pending.taskId,pending.action,pending.quantity)
    }
  }

  async createDeliveryBatch(items:Array<{taskId:string;quantity:number}>):Promise<void>{
    await executeRecoverableCommand(`${this.employeeId}:delivery-batch`,{items},`delivery-batch-${this.createIdempotencyKey()}`,
      key=>this.command('/api/operations/delivery-batches',{items},'idempotency-key',key))
  }

  async cancelKdsTask(taskId: string, reasonNote: string): Promise<void> {
    await this.command(
      `/api/commerce/kds/${encodeURIComponent(taskId)}/manager-cancel`,
      { reasonCode: 'prior_business_day_cleanup', reasonNote },
      'idempotency-key',
    )
  }

  async actOnReservation(reservationId: string, action: 'confirm' | 'arrive' | 'complete'): Promise<void> {
    await this.command(
      `/api/staff/reservations/${encodeURIComponent(reservationId)}/${action}`,
      {},
      'idempotency-key',
      `staff-reservation-${action}-${reservationId}`,
    )
  }

  readonly ticketCash:StaffTicketCashApi={
    offers:signal=>this.getData('/api/staff/activity-operations/assisted-cash-offers',signal),
    open:input=>executeRecoverableCommand(`staff-ticket-cash:${this.staffSessionId}:${input.tableSessionId}`,input,
      'ticket-cash-'+this.createIdempotencyKey(),key=>this.postData('/api/staff/activity-operations/assisted-cash-tickets',input,'idempotency-key',key)),
    collect:async(registrationPublicId,expectedAmountMinor)=>{
      const body={provider:'cash',method:'cash',expectedAmountMinor}
      await executeRecoverableCommand(`ticket-collection:${this.staffSessionId}:${registrationPublicId}`,body,
        'ticket-collect-'+this.createIdempotencyKey(),key=>this.command('/api/activity-registrations/'+encodeURIComponent(registrationPublicId)+'/manual-collections',body,'idempotency-key',key))
    },
  }

  async loadAssistedOrderAccess(signal?: AbortSignal): Promise<AssistedOrderAccess> {
    const access = await this.getData<AssistedOrderAccess>('/api/commerce/assisted-order-access', signal)
    if (!signal?.aborted && access.employeeId) this.employeeId = access.employeeId
    return access
  }

  async loadFulfillmentHistory(input: {kind:'prepared'|'delivered';date:string;table:string;page:number}, signal?: AbortSignal):Promise<OperatingHistory> {
    const params=new URLSearchParams({workKind:input.kind,table:input.table,page:String(input.page)})
    if(input.date)params.set('businessDate',input.date)
    return this.getData<OperatingHistory>(`/api/operations/history?${params}`, signal)
  }

  async revealOrderCallContact(tableSessionId: string, orderPublicId: string): Promise<{contact:string}> {
    return this.postData(`/api/commerce/table-sessions/${encodeURIComponent(tableSessionId)}/orders/${encodeURIComponent(orderPublicId)}/call-contact`, {}, 'idempotency-key')
  }

  async loadTableOrderDetails(tableSessionId: string, signal?: AbortSignal): Promise<StaffTableOrderDetail[]> {
    const data = await this.getData<unknown>(
      `/api/commerce/table-sessions/${encodeURIComponent(tableSessionId)}/order-details`,
      signal,
    )
    if (!Array.isArray(data)) {
      throw new StaffActionsApiError('本桌点单详情无法识别，请刷新后重试', 'INVALID_TABLE_ORDER_DETAILS_RESPONSE', null)
    }
    return data.map((value) => tableOrderDetail(value))
  }

  async loadTablePendingReview(tableSessionId: string, signal?: AbortSignal): Promise<StaffTablePendingReview> {
    const data = await this.getData<unknown>(`/api/commerce/table-sessions/${encodeURIComponent(tableSessionId)}/payment-orders?view=review`, signal)
    const invalid = () => new StaffActionsApiError('本桌付款核对数据无法识别，请刷新后重试', 'INVALID_TABLE_PAYMENT_RESPONSE', null)
    if (!isObject(data) || !Array.isArray(data.attempts) || !Array.isArray(data.collectibleOrders)) throw invalid()
    const attempts = data.attempts.map((row: unknown) => {
      if (!isObject(row) || typeof row.id !== 'string' || typeof row.publicId !== 'string' ||
        typeof row.amountMinor !== 'number' || !Number.isSafeInteger(row.amountMinor) || typeof row.currency !== 'string' ||
        !Array.isArray(row.orderLabels) || !row.orderLabels.every((label: unknown) => typeof label === 'string')) throw invalid()
      return {id: row.id, publicId: row.publicId, amountMinor: row.amountMinor, currency: row.currency, orderLabels: row.orderLabels}
    })
    return {attempts, collectibleOrders: data.collectibleOrders.map(tablePaymentOrder)}
  }

  async loadTablePaymentOrders(tableSessionId: string, signal?: AbortSignal): Promise<StaffTablePaymentOrder[]> {
    const data = await this.getData<unknown>(
      `/api/commerce/table-sessions/${encodeURIComponent(tableSessionId)}/payment-orders`,
      signal,
    )
    if (!Array.isArray(data)) {
      throw new StaffActionsApiError('本桌收款数据无法识别，请刷新后重试', 'INVALID_TABLE_PAYMENT_RESPONSE', null)
    }
    return data.map((value) => tablePaymentOrder(value))
  }

  loadAssistedOrderCatalog(signal?: AbortSignal): Promise<AssistedOrderCatalogProduct[]> {
    return this.getData('/api/catalog/assisted-order-products', signal)
  }

  async issueAssistedOrderContext(input: Readonly<{ tableSessionId: string }>): Promise<string> {
    const response = await this.request('/api/commerce/assisted-order-contexts', {
      method: 'POST',
      headers: new Headers({ accept: 'application/json', 'content-type': 'application/json' }),
      body: JSON.stringify(input),
    })
    const body = await readJson(response)
    if (!isObject(body) || !isObject(body.data) || typeof body.data.token !== 'string') {
      throw new StaffActionsApiError('协助点单授权无法识别，请重新进入桌台', 'INVALID_RESPONSE', response.status)
    }
    return body.data.token
  }

  async submitAssistedOrder(input: Readonly<{
    tableSessionId: string
    assistedOrderContextToken: string
    sponsorAttemptKey?:string
    sponsorship?:import('../../shared/sponsor-tender').SponsorTender
    channelQuoteId?: string
    orderMode: 'paid' | 'gift'
    replacementCaseId?:string
    replacementPreviousOrderId?:string
    items: ReadonlyArray<{ productId: string; quantity: number; note?: string;bundleSelections?:Array<{
      groups:Array<{ groupId:string;productIds:string[] }>
    }> }>
    fulfillmentNote?: string
    giftReason?: string
    settlementMode: 'immediate_payment' | 'table_tab'
  }>): Promise<AssistedOrderResult> {
    const { assistedOrderContextToken, ...businessInput } = input
    const { sponsorAttemptKey, ...payload } = input
    return executeRecoverableCommand(`${this.employeeId}:assisted-order:${input.tableSessionId}`, businessInput,
      (input.sponsorship?sponsorAttemptKey:null)??`staff-order-${this.createIdempotencyKey()}`, async (idempotencyKey) => {
    const headers = new Headers({
      accept: 'application/json',
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
      'x-assisted-order-context': assistedOrderContextToken,
    })
    const response = await this.request('/api/commerce/orders', {
      method: 'POST', headers, body: JSON.stringify(input.sponsorship?{...payload,settlementMode:'sponsored_points'}:payload),
    })
    const body = await readJson(response)
    if (!isObject(body) || typeof body.id !== 'string') {
      throw new StaffActionsApiError('订单结果无法识别，请到订单列表核对', 'INVALID_RESPONSE', response.status)
    }
    return body as unknown as AssistedOrderResult
    })
  }

  async lookupBarcodeReceipt(attempt: TableBarcodeAttempt, signal?: AbortSignal): Promise<BarcodeReceipt | null> {
    const query = new URLSearchParams({sessionId:attempt.sessionId, publicId:attempt.publicId})
    const response = await this.request('/api/payments/staff-barcode-receipt?' + query, {
      method:'GET', signal, headers:{'idempotency-key':attempt.key},
    })
    const body = await readJson(response)
    if (isObject(body) && body.data === null) return null
    const row = isObject(body) ? body.data : null
    if (!isObject(row) || typeof row.id !== 'string' || typeof row.publicId !== 'string' ||
      row.amountMinor !== attempt.amountMinor || row.currency !== attempt.currency ||
      !(row.status === 'pending' || row.status === 'created' || isTerminalStatus(row.status))) {
      throw new StaffActionsApiError('原付款回执不匹配，请核对原单', 'INVALID_PAYMENT_RESPONSE', response.status)
    }
    return {id:row.id, publicId:row.publicId, amountMinor:attempt.amountMinor, currency:attempt.currency, status:row.status}
  }

  async createOnlinePayment(input: Readonly<{
    orderId: string
    orderIds?:string[]
    amountMinor?:number
    provider: 'postar' | 'simulation'
    method: 'native_qr' | 'auth_code'
    customerAuthCode?: string
    barcodeAttempt?: TableBarcodeAttempt
  }>): Promise<OnlinePaymentAction> {
    const headers = new Headers({
      accept: 'application/json',
      'content-type': 'application/json',
      'idempotency-key': input.barcodeAttempt?.key ?? `staff-payment-${this.createIdempotencyKey()}`,
    })
    const response = await this.request('/api/payments', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...(input.barcodeAttempt ? {publicId:input.barcodeAttempt.publicId} : {}),
        orderId: input.orderId,
        ...(input.orderIds?{orderIds:input.orderIds}:{}),
        ...(input.amountMinor===undefined?{}:{amountMinor:input.amountMinor}),
        provider: input.provider,
        method: input.method,
        ...(input.customerAuthCode === undefined ? {} : { customerAuthCode: input.customerAuthCode }),
      }),
    })
    const body = await readJson(response)
    if (!isObject(body) || !isObject(body.data) || !isOnlinePaymentAction(body.data.providerAction)) {
      throw new StaffActionsApiError('支付结果无法识别，请到收银页面核对', 'INVALID_PAYMENT_RESPONSE', response.status)
    }
    const action = body.data.providerAction
    if (input.barcodeAttempt) {
      const a=input.barcodeAttempt
      const binding=isObject(body.meta) ? body.meta.requestBinding : null
      if (!isObject(binding) || binding.protocol!==1 || binding.idempotencyKey!==a.key || binding.employeeId!==a.employeeId
        || binding.requestedPublicId!==a.publicId || binding.paymentId!==action.paymentId || binding.paymentPublicId!==action.paymentPublicId
        || binding.method!=='auth_code' || binding.provider!==a.provider || binding.amountMinor!==a.amountMinor
        || JSON.stringify(binding.orderIds)!==JSON.stringify(a.orderIds)) {
        throw new StaffActionsApiError('请查询原付款回执', 'INVALID_PAYMENT_RESPONSE', response.status)
      }
    }
    if (action.status === 'resolved' && (body.data.id !== action.paymentId || body.data.publicId !== action.paymentPublicId
      || body.data.status !== action.terminalPaymentStatus)) {
      throw new StaffActionsApiError('原付款回执不匹配，请到收银页面核对', 'INVALID_PAYMENT_RESPONSE', response.status)
    }
    return action
  }

  async recordManualPayment(input: Readonly<{
    orderId: string
    orderIds?:string[]
    amountMinor?:number
    expectedOutstandingMinor?:number
    provider: 'cash' | 'physical_pos' | 'external_manual'
    receiptReference: string
    idempotencyKey?: string
    terminalId?: string
    externalMethodCode?: 'bank_transfer' | 'mobile_wallet' | 'stored_value_voucher' | 'corporate_account' | 'other'
    collectionNote?: string
  }>): Promise<void> {
    const headers = new Headers({
      accept: 'application/json',
      'content-type': 'application/json',
      'idempotency-key': input.idempotencyKey ?? `staff-manual-payment-${this.createIdempotencyKey()}`,
    })
    await this.request('/api/payments/manual', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        orderId: input.orderId,
        ...(input.orderIds?{orderIds:input.orderIds}:{}),
        ...(input.amountMinor===undefined?{}:{amountMinor:input.amountMinor}),
        ...(input.expectedOutstandingMinor === undefined ? {} : { expectedOutstandingMinor: input.expectedOutstandingMinor }),
        provider: input.provider,
        method: input.provider === 'cash' ? 'cash' : input.provider === 'physical_pos' ? 'card' : 'manual',
        receiptReference: input.receiptReference.trim(),
        ...(input.terminalId?.trim() ? { terminalId: input.terminalId.trim() } : {}),
        ...(input.provider === 'external_manual' ? {
          externalMethodCode: input.externalMethodCode,
          collectionNote: input.collectionNote?.trim(),
        } : {}),
      }),
    })
  }

  async queryOnlinePayment(paymentId: string): Promise<'pending' | 'succeeded' | 'failed' | 'closed'> {
    const headers = new Headers({
      accept: 'application/json',
      'content-type': 'application/json',
      'idempotency-key': `staff-payment-query-${this.createIdempotencyKey()}`,
    })
    const response = await this.request(`/api/payments/${encodeURIComponent(paymentId)}/provider-query`, {
      method: 'POST', headers, body: '{}',
    })
    const body = await readJson(response)
    const status = isObject(body) && isObject(body.data) ? body.data.status : undefined
    if (status !== 'pending' && status !== 'succeeded' && status !== 'failed' && status !== 'closed') {
      throw new StaffActionsApiError('查单结果无法识别，请到收银页面核对', 'INVALID_PAYMENT_QUERY_RESPONSE', response.status)
    }
    return status
  }

  async releaseUnresolvedPaymentForRetry(paymentId: string, reason: string): Promise<void> {
    await this.command(
      `/api/payments/${encodeURIComponent(paymentId)}/retry-release`,
      { reason },
      'idempotency-key',
      `staff-payment-retry-release-${paymentId}-${this.createIdempotencyKey()}`,
    )
  }

  async loadOnlinePaymentStatus(
    paymentId: string,
    signal?: AbortSignal,
  ): Promise<'pending' | 'succeeded' | 'failed' | 'closed'> {
    const body = await this.getData<{ id: string; status: unknown }>(
      `/api/payments/${encodeURIComponent(paymentId)}/status`,
      signal,
    )
    if (body.id !== paymentId || (body.status !== 'pending' && body.status !== 'succeeded'
      && body.status !== 'failed' && body.status !== 'closed')) {
      throw new StaffActionsApiError('支付状态无法识别，请到收银页面核对', 'INVALID_PAYMENT_STATUS_RESPONSE', null)
    }
    return body.status
  }

  async parseObservation(input: Readonly<{
    tableSessionId: string
    rawContent: string
    needsImmediateAction: boolean
  }>): Promise<ObservationDraft> {
    const response = await this.request(
      `/api/staff/table-sessions/${encodeURIComponent(input.tableSessionId)}/observations/parse`,
      {
        method: 'POST',
        headers: new Headers({
          accept: 'application/json',
          'content-type': 'application/json',
          'idempotency-key': `staff-observation-parse-${this.createIdempotencyKey()}`,
        }),
        body: JSON.stringify({
          inputKind: 'text',
          rawContent: input.rawContent,
          needsImmediateAction: input.needsImmediateAction,
        }),
      },
    )
    const body = await readJson(response)
    if (!isObject(body) || !isObject(body.data) || typeof body.data.publicId !== 'string') {
      throw new StaffActionsApiError('桌台记录解析结果无法识别，请保留原话后重试', 'INVALID_OBSERVATION_RESPONSE', response.status)
    }
    return observationDraft(body.data, response.status)
  }

  async confirmObservation(input: Readonly<{
    observationPublicId: string
    candidateId: string | null
    confidence: number
    rawExcerpt: string
    expressionKind: ObservationExpressionKind
    eventType: ObservationEventType
    degree: ObservationDegree | null
  }>): Promise<{ publicId: string; status: string; serviceTaskId: string | null }> {
    const response = await this.request(
      `/api/staff/observations/${encodeURIComponent(input.observationPublicId)}/confirm`,
      {
        method: 'POST',
        headers: new Headers({
          accept: 'application/json',
          'content-type': 'application/json',
          'idempotency-key': `staff-observation-confirm-${this.createIdempotencyKey()}`,
        }),
        body: JSON.stringify({
          events: [{
            expressionKind: input.expressionKind,
            scopeKind: input.candidateId === null ? 'table' : 'product',
            eventType: input.eventType,
            degree: input.degree,
            reasonCode: null,
            candidateId: input.candidateId,
            confidence: input.confidence,
            rawExcerpt: input.rawExcerpt,
          }],
        }),
      },
    )
    const body = await readJson(response)
    if (!isObject(body) || !isObject(body.data) || typeof body.data.publicId !== 'string') {
      throw new StaffActionsApiError('桌台记录确认结果无法识别，请到最近记录核对', 'INVALID_OBSERVATION_CONFIRMATION', response.status)
    }
    const taskId = body.data.serviceTaskId
    if (typeof body.data.status !== 'string' || (taskId !== null && typeof taskId !== 'string')) {
      throw new StaffActionsApiError('桌台记录确认结果无法识别，请到最近记录核对', 'INVALID_OBSERVATION_CONFIRMATION', response.status)
    }
    return { publicId: body.data.publicId, status: body.data.status, serviceTaskId: taskId }
  }

  async loadRecentObservations(tableSessionId: string, signal?: AbortSignal): Promise<ObservationHistory> {
    const response = await this.request(
      `/api/staff/table-sessions/${encodeURIComponent(tableSessionId)}/observations/recent`,
      { method: 'GET', signal },
    )
    const body = await readJson(response)
    if (!isObject(body) || !isObject(body.data)) {
      throw new StaffActionsApiError('最近桌台记录无法识别，请刷新后重试', 'INVALID_OBSERVATION_HISTORY', response.status)
    }
    return observationHistory(body.data, response.status)
  }

  async loadTableRecommendation(
    tableSessionId: string,
    signal?: AbortSignal,
  ): Promise<StaffRecommendationSession | null> {
    const response = await this.request(
      `/api/staff/customer-experience/recommendations?tableSessionId=${encodeURIComponent(tableSessionId)}`,
      { method: 'GET',signal },
    )
    const body = await readJson(response)
    if (!isObject(body) || !('data' in body)) throw new StaffActionsApiError(
      '桌台推荐无法识别，请刷新后重试','INVALID_RECOMMENDATION_RESPONSE',response.status,
    )
    if (body.data === null) return null
    return staffRecommendationSession(body.data,response.status)
  }

  async modifyTableRecommendation(input: Readonly<{
    recommendationPublicId: string
    sourceProductId: string
    targetProductId: string
    reasonCode: RecommendationStaffModificationReason
  }>): Promise<StaffRecommendationModification> {
    const response = await this.request(
      `/api/staff/customer-experience/recommendations/${encodeURIComponent(input.recommendationPublicId)}/modifications`,
      {
        method: 'POST',
        headers: new Headers({
          accept: 'application/json','content-type': 'application/json',
          'idempotency-key': `staff-recommendation-modification-${this.createIdempotencyKey()}`,
        }),
        body: JSON.stringify({
          sourceProductId: input.sourceProductId,targetProductId: input.targetProductId,
          reasonCode: input.reasonCode,
        }),
      },
    )
    const body = await readJson(response)
    if (!isObject(body) || !isObject(body.data)) throw new StaffActionsApiError(
      '推荐调整结果无法识别，请刷新后核对','INVALID_RECOMMENDATION_MODIFICATION_RESPONSE',response.status,
    )
    return staffRecommendationModification(body.data,response.status)
  }

  async reviseObservation(input: Readonly<{
    observationPublicId: string
    eventId: string
    reason: string
    replacement: ObservationEventReplacement
  }>): Promise<ObservationEvent> {
    const response = await this.request(
      `/api/staff/observations/${encodeURIComponent(input.observationPublicId)}/events/${encodeURIComponent(input.eventId)}/revise`,
      {
        method: 'POST',
        headers: new Headers({
          accept: 'application/json',
          'content-type': 'application/json',
          'idempotency-key': `staff-observation-revise-${this.createIdempotencyKey()}`,
        }),
        body: JSON.stringify({ reason: input.reason, replacement: input.replacement }),
      },
    )
    const body = await readJson(response)
    if (!isObject(body) || !isObject(body.data)) {
      throw new StaffActionsApiError('修正结果无法识别，请刷新最近记录核对', 'INVALID_OBSERVATION_REVISION', response.status)
    }
    return observationEvent(body.data, response.status)
  }

  private async getData<Data>(url: string, signal?: AbortSignal): Promise<Data> {
    const response = await this.request(url, { method: 'GET', signal })
    const body = await readJson(response)
    if (!isObject(body) || !('data' in body)) throw new StaffActionsApiError('服务返回内容无法识别', 'INVALID_RESPONSE', response.status)
    return body.data as Data
  }

  private async command(
    url: string,
    body: object,
    idempotencyHeader: 'idempotency-key' | 'x-idempotency-key',
    idempotencyKey = `staff-action-${this.createIdempotencyKey()}`,
  ): Promise<void> {
    const headers = new Headers({ accept: 'application/json', 'content-type': 'application/json' })
    headers.set(idempotencyHeader, idempotencyKey)
    await this.request(url, { method: 'POST', body: JSON.stringify(body), headers })
  }

  private async postData<Data>(
    url:string,body:object,idempotencyHeader:'idempotency-key'|'x-idempotency-key',key=`staff-action-${this.createIdempotencyKey()}`,
  ):Promise<Data> {
    const headers=new Headers({ accept:'application/json','content-type':'application/json' })
    headers.set(idempotencyHeader,key)
    const response=await this.request(url,{ method:'POST',body:JSON.stringify(body),headers })
    const value=await readJson(response)
    if (!isObject(value) || !('data' in value)) throw new StaffActionsApiError(
      '预检结果无法识别','INVALID_RESPONSE',response.status,
    )
    return value.data as Data
  }

  private async request(url: string, init: RequestInit, readOnly = false): Promise<Response> {
    if (!url.startsWith('/api/')) throw new StaffActionsApiError('接口地址不受信任', 'UNTRUSTED_ENDPOINT', null)
    const controller = new AbortController()
    const callerSignal = init.signal
    const abort = () => controller.abort(callerSignal?.reason)
    if (callerSignal?.aborted) abort()
    else callerSignal?.addEventListener('abort', abort, { once: true })
    const timer = globalThis.setTimeout(() => controller.abort(), this.timeoutMs)
    const headers = new Headers(init.headers)
    if (this.staffSessionId !== undefined) headers.set(STAFF_SESSION_BINDING_HEADER, this.staffSessionId)
    if (this.employeeId !== 'current-session') headers.set(STAFF_EMPLOYEE_BINDING_HEADER, this.employeeId)
    try {
      const response = await this.send(url, { ...init, headers, signal: controller.signal, credentials: 'include' })
      if (!response.ok) throw await apiError(response, readOnly ? 'GET' : init.method ?? 'GET')
      return response
    } catch (error) {
      if (error instanceof StaffActionsApiError) throw error
      if (callerSignal?.aborted) throw new StaffActionsApiError('操作已取消', 'ABORTED', null)
      if (controller.signal.aborted) throw new StaffActionsApiError('请求超时，请重试', 'TIMEOUT', null)
      throw new StaffActionsApiError('网络连接失败，请检查网络后重试', 'NETWORK_ERROR', null)
    } finally {
      globalThis.clearTimeout(timer)
      callerSignal?.removeEventListener('abort', abort)
    }
  }
}

async function apiError(response: Response, method: string): Promise<StaffActionsApiError> {
  const fallback=response.status>=500?staffUnavailableMessage(method):response.status===401?'当前员工已切换或登录失效，请重新登录':'操作未完成，请核对当前状态后重试'
  const body = await readJson(response).catch(() => null)
  if (isObject(body) && isObject(body.error)) {
    const referenceId = typeof body.error.referenceId === 'string'
      && /^[A-Za-z0-9._:-]{1,64}$/.test(body.error.referenceId)
      ? body.error.referenceId
      : null
    const message = staffErrorMessage(body.error.message, fallback, response.status)
    const error = new StaffActionsApiError(
      message,
      typeof body.error.code === 'string' ? body.error.code : 'HTTP_ERROR',
      response.status,
      false,
      referenceId,
    )
    if(error.code==='SPONSOR_REPEAT'&&typeof body.error.conflictingOrderId==='string')error.conflictingOrderId=body.error.conflictingOrderId
    if (typeof body.error.commitDisposition === 'string') error.commitDisposition = body.error.commitDisposition
    return error
  }
  return new StaffActionsApiError(fallback, 'HTTP_ERROR', response.status)
}

function observationDraft(value: Record<string, unknown>, status: number): ObservationDraft {
  const candidates = value.candidates
  if (value.status !== 'draft' || (value.inputKind !== 'text' && value.inputKind !== 'voice_transcript')
    || typeof value.rawContent !== 'string' || typeof value.parseConfidence !== 'number'
    || !Number.isFinite(value.parseConfidence) || value.parseConfidence < 0 || value.parseConfidence > 1
    || typeof value.needsImmediateAction !== 'boolean'
    || (value.serviceTaskId !== null && typeof value.serviceTaskId !== 'string')
    || typeof value.clarificationRequired !== 'boolean'
    || (value.clarificationPrompt !== null && typeof value.clarificationPrompt !== 'string')
    || !Array.isArray(candidates)) {
    throw new StaffActionsApiError('桌台记录解析结果无法识别，请保留原话后重试', 'INVALID_OBSERVATION_RESPONSE', status)
  }
  const normalizedCandidates = candidates.map((item) => {
    if (!isObject(item) || typeof item.id !== 'string' || typeof item.mentionIndex !== 'number'
      || typeof item.rawMention !== 'string' || typeof item.orderItemId !== 'string'
      || typeof item.productId !== 'string' || typeof item.productName !== 'string'
      || typeof item.rank !== 'number' || typeof item.confidence !== 'number'
      || !['exact_name', 'search_text', 'order_context', 'manual'].includes(String(item.matchKind))) {
      throw new StaffActionsApiError('桌台记录商品候选无法识别，请保留原话后重试', 'INVALID_OBSERVATION_RESPONSE', status)
    }
    return item as unknown as ObservationCandidate
  })
  return {
    publicId: String(value.publicId), status: 'draft', inputKind: value.inputKind,
    rawContent: value.rawContent, parseConfidence: value.parseConfidence,
    needsImmediateAction: value.needsImmediateAction, serviceTaskId: value.serviceTaskId as string | null,
    candidates: normalizedCandidates, clarificationRequired: value.clarificationRequired,
    clarificationPrompt: value.clarificationPrompt as string | null,
  }
}

function staffRecommendationSession(value: unknown,status: number): StaffRecommendationSession {
  if (!isObject(value) || typeof value.recommendationPublicId !== 'string'
    || typeof value.tableSessionId !== 'string' || typeof value.createdAt !== 'string'
    || !Array.isArray(value.options)) throw new StaffActionsApiError(
      '桌台推荐无法识别，请刷新后重试','INVALID_RECOMMENDATION_RESPONSE',status,
    )
  const options = value.options.map((option) => {
    if (!isObject(option) || typeof option.productId !== 'string' || typeof option.productName !== 'string'
      || !Number.isInteger(option.rank) || !['comfortable','enhanced','signature'].includes(String(option.tier))
      || !Number.isSafeInteger(option.amountMinor) || Number(option.amountMinor)<0
      || typeof option.currency !== 'string') throw new StaffActionsApiError(
        '推荐方案无法识别，请刷新后重试','INVALID_RECOMMENDATION_RESPONSE',status,
      )
    return option as unknown as StaffRecommendationSession['options'][number]
  })
  return { recommendationPublicId: value.recommendationPublicId,tableSessionId: value.tableSessionId,
    createdAt: value.createdAt,options }
}

function staffRecommendationModification(
  value: Record<string, unknown>,status: number,
): StaffRecommendationModification {
  const fields = [
    'eventId','recommendationPublicId','tableSessionId','sourceProductId','sourceProductName',
    'targetProductId','targetProductName','employeeId','occurredAt',
  ] as const
  const reasons: RecommendationStaffModificationReason[] = [
    'customer_request','availability_substitution','service_recovery','staff_judgement',
  ]
  if (fields.some((field) => typeof value[field] !== 'string')
    || !reasons.includes(value.reasonCode as RecommendationStaffModificationReason)) {
    throw new StaffActionsApiError(
      '推荐调整结果无法识别，请刷新后核对','INVALID_RECOMMENDATION_MODIFICATION_RESPONSE',status,
    )
  }
  return value as unknown as StaffRecommendationModification
}

function observationHistory(value: Record<string, unknown>, status: number): ObservationHistory {
  if (!Array.isArray(value.items) || !isObject(value.permissions)
    || typeof value.permissions.canCorrect !== 'boolean' || typeof value.permissions.canViewRaw !== 'boolean') {
    throw new StaffActionsApiError('最近桌台记录无法识别，请刷新后重试', 'INVALID_OBSERVATION_HISTORY', status)
  }
  const items = value.items.map((item) => {
    if (!isObject(item) || typeof item.publicId !== 'string'
      || (item.inputKind !== 'text' && item.inputKind !== 'voice_transcript')
      || (item.rawContent !== null && typeof item.rawContent !== 'string')
      || typeof item.parseConfidence !== 'number' || !Number.isFinite(item.parseConfidence)
      || item.parseConfidence < 0 || item.parseConfidence > 1 || typeof item.needsImmediateAction !== 'boolean'
      || (item.serviceTaskId !== null && typeof item.serviceTaskId !== 'string')
      || (item.serviceTaskStatus !== null && typeof item.serviceTaskStatus !== 'string')
      || typeof item.recordedBy !== 'string' || typeof item.confirmedBy !== 'string'
      || typeof item.confirmedAt !== 'string' || !Array.isArray(item.events) || !Array.isArray(item.revisions)) {
      throw new StaffActionsApiError('最近桌台记录无法识别，请刷新后重试', 'INVALID_OBSERVATION_HISTORY', status)
    }
    const events = item.events.map((event) => {
      if (!isObject(event) || typeof event.needsImmediateAction !== 'boolean'
        || (event.serviceTaskId !== null && typeof event.serviceTaskId !== 'string')
        || typeof event.createdAt !== 'string') {
        throw new StaffActionsApiError('观察事件无法识别，请刷新后重试', 'INVALID_OBSERVATION_HISTORY', status)
      }
      return observationEvent(event, status)
    })
    const revisions = item.revisions.map((revision) => {
      if (!isObject(revision) || typeof revision.id !== 'string' || typeof revision.reason !== 'string'
        || typeof revision.correctedBy !== 'string' || typeof revision.createdAt !== 'string'
        || !isObject(revision.before) || !isObject(revision.after)) {
        throw new StaffActionsApiError('修订记录无法识别，请刷新后重试', 'INVALID_OBSERVATION_HISTORY', status)
      }
      return revision as unknown as ObservationRevision
    })
    return { ...item, events, revisions } as unknown as ObservationHistoryItem
  })
  return {
    items,
    permissions: { canCorrect: value.permissions.canCorrect, canViewRaw: value.permissions.canViewRaw },
  }
}

function observationEvent(value: Record<string, unknown>, status: number): ObservationEvent {
  const expressionKinds: ObservationExpressionKind[] = ['objective_fact', 'customer_quote', 'staff_judgement', 'system_inference']
  const scopeKinds: ObservationScopeKind[] = ['table', 'seat', 'customer', 'product']
  const eventTypes: ObservationEventType[] = ['remaining', 'consumed_little', 'praise', 'complaint', 'too_sweet', 'too_cold', 'served_late', 'presentation', 'portion', 'other']
  const degrees: ObservationDegree[] = ['little', 'half', 'most', 'almost_untouched', 'unknown']
  if (typeof value.id !== 'string' || typeof value.eventGroupId !== 'string' || typeof value.revision !== 'number'
    || !expressionKinds.includes(value.expressionKind as ObservationExpressionKind)
    || !scopeKinds.includes(value.scopeKind as ObservationScopeKind)
    || !eventTypes.includes(value.eventType as ObservationEventType)
    || (value.degree !== null && !degrees.includes(value.degree as ObservationDegree))
    || (value.reasonCode !== null && typeof value.reasonCode !== 'string')
    || (value.seatLabel !== undefined && value.seatLabel !== null && typeof value.seatLabel !== 'string')
    || (value.customerId !== undefined && value.customerId !== null && typeof value.customerId !== 'string')
    || (value.productId !== null && typeof value.productId !== 'string')
    || (value.productName !== undefined && value.productName !== null && typeof value.productName !== 'string')
    || (value.orderItemId !== undefined && value.orderItemId !== null && typeof value.orderItemId !== 'string')
    || (value.selectedCandidateId !== null && typeof value.selectedCandidateId !== 'string')
    || typeof value.confidence !== 'number'
    || (value.rawExcerpt !== null && typeof value.rawExcerpt !== 'string')
    || (value.needsImmediateAction !== undefined && typeof value.needsImmediateAction !== 'boolean')
    || (value.serviceTaskId !== undefined && value.serviceTaskId !== null && typeof value.serviceTaskId !== 'string')
    || (value.createdAt !== undefined && typeof value.createdAt !== 'string')) {
    throw new StaffActionsApiError('观察事件无法识别，请刷新后重试', 'INVALID_OBSERVATION_HISTORY', status)
  }
  return {
    ...value,
    seatLabel: typeof value.seatLabel === 'string' ? value.seatLabel : null,
    customerId: typeof value.customerId === 'string' ? value.customerId : null,
    productName: typeof value.productName === 'string' ? value.productName : null,
    orderItemId: typeof value.orderItemId === 'string' ? value.orderItemId : null,
    needsImmediateAction: value.needsImmediateAction === true,
    serviceTaskId: typeof value.serviceTaskId === 'string' ? value.serviceTaskId : null,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
  } as unknown as ObservationEvent
}

async function readJson(response: Response): Promise<unknown> {
  return response.json()
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function tablePaymentOrder(value: unknown): StaffTablePaymentOrder {
  if (!isObject(value)
    || typeof value.id !== 'string'
    || typeof value.publicId !== 'string'
    || typeof value.currency !== 'string'
    || typeof value.paymentStatus !== 'string'
    || typeof value.outstandingAmountMinor !== 'number'
    || !Number.isFinite(value.outstandingAmountMinor)
    || typeof value.hasOnlinePaymentInProgress !== 'boolean'
    || (value.unresolvedOnlinePaymentId !== null && typeof value.unresolvedOnlinePaymentId !== 'string')) {
    throw new StaffActionsApiError('本桌收款数据无法识别，请刷新后重试', 'INVALID_TABLE_PAYMENT_RESPONSE', null)
  }
  return {
    id: value.id,
    publicId: value.publicId,
    currency: value.currency,
    paymentStatus: value.paymentStatus,
    outstandingAmountMinor: value.outstandingAmountMinor,
    hasOnlinePaymentInProgress: value.hasOnlinePaymentInProgress,
    ...(isObject(value.unresolvedPayment) && typeof value.unresolvedPayment.id === 'string' &&
      value.unresolvedPayment.id === value.unresolvedOnlinePaymentId && typeof value.unresolvedPayment.publicId === 'string' &&
      typeof value.unresolvedPayment.amountMinor === 'number' && typeof value.unresolvedPayment.currency === 'string'
      ? {unresolvedPayment:{id:value.unresolvedPayment.id, publicId:value.unresolvedPayment.publicId,
        amountMinor:value.unresolvedPayment.amountMinor, currency:value.unresolvedPayment.currency}} : {}),
    unresolvedOnlinePaymentId: value.unresolvedOnlinePaymentId,
  }
}

function tableOrderDetail(value: unknown): StaffTableOrderDetail {
  const statuses = new Set([
    'delivered', 'ready_for_delivery', 'preparing', 'pending',
    'awaiting_payment', 'not_required', 'cancelled', 'attention',
  ])
  const stations = new Set(['bar', 'kitchen', 'cashier', 'none'])
  if (!isObject(value) || typeof value.publicId !== 'string' || !Array.isArray(value.items)) {
    throw new StaffActionsApiError('本桌点单详情无法识别，请刷新后重试', 'INVALID_TABLE_ORDER_DETAILS_RESPONSE', null)
  }
  const items = value.items.map((item) => {
    if (!isObject(item)
      || typeof item.id !== 'string'
      || typeof item.productName !== 'string'
      || typeof item.quantity !== 'number'
      || !Number.isSafeInteger(item.quantity)
      || item.quantity < 1
      || typeof item.fulfillmentStation !== 'string'
      || !stations.has(item.fulfillmentStation)
      || typeof item.fulfillmentStatus !== 'string'
      || !statuses.has(item.fulfillmentStatus)) {
      throw new StaffActionsApiError('本桌点单详情无法识别，请刷新后重试', 'INVALID_TABLE_ORDER_DETAILS_RESPONSE', null)
    }
    const quantityFacts=item.quantities
    return {
      id: item.id,
      productName: item.productName,
      quantity: item.quantity,
      unitPriceMinor: typeof item.unitPriceMinor === 'number' ? item.unitPriceMinor : undefined,
      totalAmountMinor: typeof item.totalAmountMinor === 'number' ? item.totalAmountMinor : undefined,
      refundedAmountMinor: typeof item.refundedAmountMinor === 'number' ? item.refundedAmountMinor : undefined,
      ...(isObject(quantityFacts)&&['total','held','stopped','ready','delivered','pending'].every(key=>Number.isSafeInteger(quantityFacts[key])&&Number(quantityFacts[key])>=0)?{quantities:quantityFacts as unknown as NonNullable<StaffTableOrderDetail['items'][number]['quantities']>}:{}),
      pointsMinor:typeof item.pointsMinor==='number'?item.pointsMinor:undefined,
      includedInBundle: item.includedInBundle === true,
      fulfillmentStation: item.fulfillmentStation as StaffTableOrderDetail['items'][number]['fulfillmentStation'],
      fulfillmentStatus: item.fulfillmentStatus as StaffTableOrderDetail['items'][number]['fulfillmentStatus'],
    }
  })
  return { publicId: value.publicId,
    ...(value.hasCallContact === true ? {hasCallContact:true} : {}),
    ...(typeof value.releasedAt==='string' ? {releasedAt:value.releasedAt} : {}),
    ...(Array.isArray(value.printReceipts) && value.printReceipts.every(r=>isObject(r)&&typeof r.station==='string'&&typeof r.acceptedAt==='string')
      ? {printReceipts:value.printReceipts as StaffTableOrderDetail['printReceipts']} : {}),
    ...(Array.isArray(value.receipts) && value.receipts.every(r=>isObject(r) && typeof r.publicId==='string' && typeof r.provider==='string'
      && Number.isSafeInteger(r.amountMinor) && Number.isSafeInteger(r.refundMinor) && typeof r.shared==='boolean')
      ? {receipts:value.receipts as StaffTableOrderDetail['receipts']} : {}),
    ...(isObject(value.replacementSource)&&typeof value.replacementSource.orderPublicId==='string'&&typeof value.replacementSource.orderItemId==='string'?{replacementSource:{orderPublicId:value.replacementSource.orderPublicId,orderItemId:value.replacementSource.orderItemId}}:{}),
    originalMinor:typeof value.originalMinor==='number'?value.originalMinor:undefined,
    collectionSettled: typeof value.collectionSettled === 'boolean' ? value.collectionSettled : undefined,
    outstandingAmountMinor: typeof value.outstandingAmountMinor === 'number' ? value.outstandingAmountMinor : undefined,
    productionMessage: typeof value.productionMessage === 'string' ? value.productionMessage : undefined,
    paymentStatus: typeof value.paymentStatus === 'string' ? value.paymentStatus : undefined,
    totalAmountMinor: typeof value.totalAmountMinor === 'number' ? value.totalAmountMinor : undefined, receivableIncreaseMinor:typeof value.receivableIncreaseMinor==='number'?value.receivableIncreaseMinor:undefined, stoppedAmountMinor:typeof value.stoppedAmountMinor==='number'?value.stoppedAmountMinor:undefined, items }
}

function isOnlinePaymentAction(value: unknown): value is OnlinePaymentAction {
  return isObject(value)
    && typeof value.paymentId === 'string'
    && typeof value.paymentPublicId === 'string'
    && (typeof value.orderPublicId === 'string' || value.payableKind === 'order_batch' && value.orderPublicId === null)
    && (value.status === 'pending' || value.status === 'unknown' || value.status === 'failed'
      || value.status === 'resolved' && isTerminalStatus(value.terminalPaymentStatus) && value.payload === null)
    && (value.presentation === 'jsapi' || value.presentation === 'qr' || value.presentation === 'barcode')
    && typeof value.expiresAt === 'string'
    && (value.payload === null || isObject(value.payload))
}

function shanghaiCalendarDay(): { from: string; to: string } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date())
  const value = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]))
  const date = `${value.year}-${value.month}-${value.day}`
  const from = new Date(`${date}T00:00:00.000+08:00`)
  const to = new Date(from); to.setUTCDate(to.getUTCDate() + 1)
  return { from: from.toISOString(), to: to.toISOString() }
}

function safeCommandStorage():StaffActionsApiOptions['commandStorage']{
  try{return globalThis.sessionStorage}catch{return undefined}
}
