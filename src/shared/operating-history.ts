export interface StockReturnCapability {remainingQuantity:number;canReturnUnmade:boolean;canReturnUnopened:boolean;reason:string}
export interface HistoryOrderPayment {
  receivedMinor:number
  refundedMinor:number
  outstandingMinor:number
  points?:{used:number;credited:number;state:'held'|'consumed'|'released'}
}
export interface HistoryOrderAttention {
  collection:boolean
  refundStatuses:Array<'requested'|'approved'|'processing'|'failed'>
  stockReturn:boolean
}
/** Shared pickup is a delivery fact, never an employee's personal work quantity. */
export interface SharedDeliveryHistory {
  receiptId:string;businessDate:string;tableSessionId:string;tableCode:string;pickupTableCode:string
  deliveredAt:string;source:'shared_pickup_device'
  items:Array<{itemId:string;name:string;quantity:number;specification:string;itemNote:string;orderNote:string;kind:'original'|'remake'}>
}
export interface OperatingHistory {
  financialSummaryDeferred?:boolean
  financialSummaryVisible?:boolean
  financialStartDate?:string
  summary?: OperatingDaySummary
  businessDate: string; endDate?: string; generatedAt: string; page: number; hasMore: boolean
  receipts: Array<{ provider: string; receivedMinor: number; refundedMinor: number; netMinor: number; historicalCollectionMinor?:number }>
  sharedDeliveries?:SharedDeliveryHistory[]
  orders: Array<{
    hasCallContact?:boolean; id: string; businessDate?: string; publicId: string; tableCode: string; employeeName: string | null
    tableSessionId?:string;sessionPublicId?:string;areaName?:string
    submittedAt: string; status: string; paymentStatus: string; totalMinor: number; effectiveAmountMinor?:number; receivableIncreaseMinor?:number; stoppedAmountMinor?:number
    payment?:HistoryOrderPayment
    attention?:HistoryOrderAttention
    items: Array<{ fulfillmentClosureNote?:string; productId?:string; categoryLabel?:string|null; unitLabel?:string|null; bundleParentId?:string|null; id: string; name: string; quantity: number; workQuantity?:number; returnedQuantity?:number; stockReturn?:StockReturnCapability; quantities?:{total:number;held:number;stopped:number;ready:number;delivered:number;usedLoss:number}; unitPriceMinor: number; totalMinor: number; includedInBundle?:boolean; status: string; note: string | null; deliveredAt?:string|null; deliveredBy?:string|null; preparedAt?:string|null;preparedBy?:string|null }>
  }>
}
export interface OperatingDaySummary {orderCount:number;orderAmountMinor:string;unsettledCount:number;outstandingMinor:string;pendingPaymentCount:number;pendingRefundCount:number}
