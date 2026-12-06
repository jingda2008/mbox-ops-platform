import type {ActivityRefundHold} from './activity-service.js'

export type CashierPaymentProvider = 'wechat' | 'postar' | 'cash' | 'physical_pos' | 'external_manual' | 'simulation'
export type CashierPaymentMethod = 'jsapi' | 'native_qr' | 'auth_code' | 'cash' | 'card' | 'manual'
export type CashierPaymentStatus =
  | 'created'
  | 'pending'
  | 'succeeded'
  | 'failed'
  | 'closed'
  | 'partially_refunded'
  | 'refunded'
export type CashierRefundStatus =
  | 'requested'
  | 'approved'
  | 'rejected'
  | 'processing'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export type CashierWorkbenchKdsStatus =
  | 'pending'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'cancelled'
  | 'failed'

export interface CashierWorkbenchItem {
  refundComponents?: {id:string;name:string;quantity:number;status:string}[]
  ticketSupplementMinor?: number
  ticketPortions?: { first: number; total: number; states?: ('made' | 'unfinished' | 'stopped')[] }
  id: string
  productName: string
  quantity: number
  totalAmountMinor: number
  status: string
}

export interface CashierWorkbenchRefundAllocation {
  orderItemId: string
  amountMinor: number
}

export type CashierRefundProviderSubmissionState =
  | 'not_started'
  | 'submitting'
  | 'submitted'
  | 'manual_review'

export interface CashierWorkbenchRefund {
  superseded?: boolean
  ticketNo?: string
  activityDisposition?: 'retain_fulfillment' | 'stop_unstarted' | null
  activityCustomerConfirmed?: boolean
  afterSalesCase?: {caseId:string;orderItemId:string;status:string} | null
  purpose?: import('./refund-purpose.js').RefundPurpose
  id: string
  publicId: string
  paymentId: string
  providerRefundId: string | null
  amountMinor: number
  currency: string
  status: CashierRefundStatus
  providerSubmissionState: CashierRefundProviderSubmissionState
  reason: string
  requestedByEmployeeId: string | null
  requestedByCustomerId?: string | null
  requestedByEmployeeName: string
  approvedByEmployeeId: string | null
  approvedByEmployeeName: string | null
  decisionReason: string | null
  receiptReference: string | null
  completedAt: string | null
  createdAt: string
  allocations: CashierWorkbenchRefundAllocation[]
}

export interface CashierWorkbenchRefundableItem extends CashierWorkbenchItem {
  fundsOnly?:boolean
  reservedRefundAmountMinor: number
  remainingRefundableMinor: number
}

/**
 * A fulfillment task associated with the order. `succeededRefundAmountMinor`
 * is derived only from provider-confirmed refund allocations; it is not an
 * instruction to automatically cancel production.
 */
export interface CashierWorkbenchKdsTask {
  id: string
  orderItemId: string
  stationCode: 'bar' | 'kitchen'
  status: CashierWorkbenchKdsStatus
  quantity: number
  succeededRefundAmountMinor: number
}

export interface CashierWorkbenchPayment {
  originalAmountMinor?: number
  originalOrderPublicIds?: string[]
  payableKind?: string
  id: string
  publicId: string
  provider: CashierPaymentProvider
  method: CashierPaymentMethod
  providerTransactionId: string | null
  /**
   * Whether the customer-facing provider action was actually started. A
   * pending payment row with no action has not left M-BOX yet and may be
   * safely superseded by an in-person collection inside one transaction.
   */
  providerActionState: 'creating' | 'ready' | 'unknown' | 'failed' | 'consumed' | null
  /** Staff-only projection of the exact local historical close marker. */
  localUnpresentedHistoryClosed?: boolean
  /**
   * A staff member explicitly opened a replacement collection because the
   * provider had not returned a success. The original attempt stays visible
   * for a late result and after-shift duplicate-refund review.
   */
  retryReleasedAt: string | null
  retryReleaseReason: string | null
  amountMinor: number
  currency: string
  status: CashierPaymentStatus
  succeededAt: string | null
  createdAt: string
  reservedRefundAmountMinor: number
  remainingRefundableMinor: number
  refundableItems: CashierWorkbenchRefundableItem[]
  refunds: CashierWorkbenchRefund[]
}

/**
 * Activity registrations are a different payable kind from table orders.
 * They intentionally expose no attendee contact fields in the cashier view.
 */
export interface CashierWorkbenchActivityRegistration {
  ticketNo?: string | null
  compensationRetries?: readonly {
    lateSuccess?:boolean
    submissionState:CashierRefundProviderSubmissionState
    merchantRefundId:string|null
    id:string
    publicId:string
    status:CashierRefundStatus
    amountMinor:number
    providerReference:string|null
    previousPublicId:string|null
    evidence:string|null
    canRetry:boolean
  }[]
  refundHold?: ActivityRefundHold
  admittedCount?: number
  reservedSeats?: number
  compensationMinor?: number | null
  cashTicketPending?: boolean
  cashTicketDueAt?: string | null
  serviceVersion?: number
  serviceRefundDisposition?: 'retain_fulfillment' | 'stop_unstarted' | null
  id: string
  publicId: string
  activityPublicId: string
  activityTitle: string
  startsAt: string
  partySize: number
  status: string
  paymentStatus: string
  amountDueMinor: number
  paidAmountMinor: number
  currency: string
  payment: CashierWorkbenchPayment | null
  /**
   * Every provider-confirmed collection from an older, closed registration
   * cycle that still has money to return. They never change the newer
   * registration and block any replacement collection until each old fact is
   * refunded through the maker-checker path.
   */
  lateSuccessPayments?: readonly {
    publicId: string
    amountMinor: number
    remainingRefundableMinor: number
    currency: string
    succeededAt: string | null
    payment?: CashierWorkbenchPayment
    refundStatus: CashierRefundStatus | null
  }[]
  recollectionAuthorization?: {
    id: string
    amountMinor: number
    expiresAt: string
  } | null
}

/** Whole original payment; its amount is not the allocation shown on an order card. */
export interface CashierClosableUnpresentedPayment {
  paymentId: string
  payableKind: 'order' | 'order_batch'
  totalAmountMinor: number
  currency: string
  orderIds: string[]
  orderPublicIds: string[]
}

export interface CarryoverTabReviewBasis {
  orderId:string;tableSessionId:string;originalBusinessDate:string;closedAt:string;cancellationId:string;
  maximumAmountMinor:number;currency:string;orderNote:string|null;reason:string
}

export interface OriginalReceiptSummary {
  paidAt?:string | null
  publicId: string
  provider: CashierPaymentProvider
  amountMinor: number
  refundMinor: number
  shared: boolean
}

export interface TableSessionMoney {
  prepaidReceivedMinor?: number
  prepaidAvailableMinor?: number
  grossCollectedAmountMinor: number
  refundedAmountMinor: number
  outstandingAmountMinor: number
  unpaidOrderCount: number
  pendingPaymentCount: number
  cashPaymentCount: number
  cashAmountMinor: number
}

export interface CarryoverFollowup {
  id: string
  status: 'awaiting_collection' | 'finance_review'
  outstandingMinor: number
  note: string
  recordedBy: string | null
  recordedAt: string
}

export function canRecordCarryoverFollowup(permissions: readonly string[]): boolean {
  return permissions.includes('reconciliation.view') &&
    (permissions.includes('payment.history.collect') || permissions.includes('reconciliation.manage'))
}

export interface CashierWorkbenchOrder {
  carryoverReview?: {basis:CarryoverTabReviewBasis|null;canConfirm:boolean;canCollect?:boolean}
  carryoverReviewDecision?: {amountMinor:number;reason:string;createdAt:string;employeeName?:string|null}
  carryoverFollowups?: CarryoverFollowup[]
  uncollectibleReview?: boolean

  points?:{used:number;restored:number;credited:number;state:'held'|'consumed'|'released'}
  /** Closed sessions retain their original table/day; only proven old debt may be collected. */
  closedDebtRecovery?: {
    kind?:'consumption'|'ticket_dining'
    confirmationId?:string
    reviewReason?:string|null
    status:'available'|'authorization_required'|'pending_payment'|'permission_required'|'ineligible'|'settled'
    originalBusinessDate:string
    pendingPaymentIds:string[]
    closableUnpresentedPaymentIds?:string[]
    closableUnpresentedPayments?:CashierClosableUnpresentedPayment[]
  }
  /** Separate benefit review, never a new payment or table blocker. */
  couponRefundReviewCount?: number
  id: string
  publicId: string
  tableCode: string
  areaId?: string
  areaName?: string
  /** Present while the source table can still be selected in staff operations. */
  tableSessionId?: string
  tableSessionStatus?: 'open' | 'closing' | 'closed' | 'cancelled'
  channel: string
  status: string
  paymentStatus: string
  originalAmountMinor?: number
  receivableIncreaseMinor?:number; stoppedAmountMinor?: number
  totalAmountMinor: number
  ticketDiningReview?: {
    step: 'details_missing' | 'amount_changed' | 'awaiting_confirmation'
    ticket: string
    previousMinor: number | null
    currentMinor: number | null
  }
  ticketDiningConfirmationId?: string
  confirmedTicketDiningMinor?: number
  outstandingAmountMinor: number
  /** Booking balance before any optional authorization to recollect refunded money. */
  accountingOutstandingMinor?: number
  /** Confirmed net receipts above the order total; resolve from this order's refund controls. */
  overCollectedAmountMinor: number
  currency: string
  submittedAt: string | null
  createdAt: string
  /** Source business day; older unresolved refunds remain visible for handover. */
  businessDate?: string
  carryover?: boolean
  settlementException?: {
    reasonCode: 'manager_comp' | 'uncollectible' | 'test_cleanup' | 'automatic_cutoff' | 'customer_left'
    settledAmountMinor: number
    occurredAt: string
    reasonNote?: string
    employeeName?: string|null
  } | null
  /** A short-lived cashier approval required before a completed refund can be collected again. */
  recollectionAuthorization?: {
    id: string
    amountMinor: number
    expiresAt: string
  } | null
  items: CashierWorkbenchItem[]
  kdsTasks: CashierWorkbenchKdsTask[]
  payments: CashierWorkbenchPayment[]
}

export interface CashierWorkbenchView {
  selectedTable?: {tableCode:string; sessionId:string; businessDate:string; money:TableSessionMoney}
  pagination?:{page:number;pageSize:number;totalCount:number;totalOutstandingMinor:number}
  businessDate: string
  query: string
  actions: {
    supportsGuardedClosedDebtCollection?: boolean
    supportsGuardedActivityCashier?: boolean
    supportsProviderClose?: boolean
    canInitiateOnlinePayment: boolean
    canQueryOnlinePayment: boolean
    onlinePaymentProvider: 'postar' | 'simulation' | null
    canRecordManualCash: boolean
    canRecordManualPos: boolean
    canRecordManualExternal: boolean
    canRequestRefund: boolean
    canApproveRefund: boolean
    /** Live effective limits, by currency. Missing on older servers: refresh before deciding. */
    refundApprovalLimits?: Record<string, number>
    canExecuteRefund: boolean
    canAuthorizeRecollection?: boolean
    /** Grants the activity-only cashier surface; it does not grant activity editing or contact access. */
    canUseActivityCashier?: boolean
    canViewReconciliation: boolean
    canManageKdsException: boolean
  }
  summary: {
    couponRefundReviewCount?: number
    orderCount: number
    capturedPaymentCount: number
    requestedRefundCount: number
    processingRefundCount: number
    carryoverOrderCount?: number
    /** Older initiated payments that still require a provider result query. */
    carryoverPendingPaymentCount?: number
    activityPendingPaymentCount?: number
    activityRequestedRefundCount?: number
    activityProcessingRefundCount?: number
  }
  orders: CashierWorkbenchOrder[]
  /** Optional for one rollout so older API fixtures remain compatible. */
  activityRegistrations?: CashierWorkbenchActivityRegistration[]
}
