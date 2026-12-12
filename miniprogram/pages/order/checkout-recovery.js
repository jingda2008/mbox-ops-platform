// These failures are returned before the checkout transaction can create an
// order or payment. They must release the local checkout guard so a customer
// is not trapped by a deterministic validation or configuration rejection.
const CHECKOUT_REJECTED_BEFORE_ORDER = new Set([
  // These payload checks run before an order is created. Recovery of an
  // earlier unknown submission is handled separately and keeps its key.
  'INVALID_NUMBER', 'INVALID_UUID', 'INVALID_TEXT', 'UNTRUSTED_FIELD',
  'CART_NOTE_INVALID', 'DUPLICATE_CONFIRMATION_INVALID', 'RECOMMENDATION_ATTRIBUTION_INVALID',
  'CART_NOTE_STALE', 'PRODUCT_SALE_QUANTITY_UNAVAILABLE', 'NATIVE_BUSINESS_NOT_COMMITTED',
  'GUEST_TABLE_TRANSFERRED', 'FULFILLMENT_CAPACITY_EXCEEDED', 'FULFILLMENT_CAPACITY_CONFIGURATION_INCOMPLETE',
  'GUEST_CHECKOUT_CONFIGURATION_UNAVAILABLE',
  'ONLINE_PAYMENT_UNAVAILABLE',
  'WECHAT_IDENTITY_REQUIRED',
  'GUEST_SESSION_INVALID',
  'TABLE_SESSION_ENDED',
  'STORE_ACCESS_FORBIDDEN',
  'GUEST_CAPABILITY_DENIED',
  'PRODUCT_UNAVAILABLE', 'TABLE_MINIMUM_SPEND_NOT_MET', 'DINING_TICKET_REQUIRED',
  'TABLE_CREDIT_CHANGED','TABLE_PREPAYMENT_REQUIRED','TABLE_PREPAYMENT_INSUFFICIENT','TABLE_PREPAYMENT_NOT_ENABLED','TABLE_PREPAYMENT_SESSION_CLOSED',
  'SHARED_CART_EMPTY',
  'SHARED_CART_OPERATION_CONFLICT',
  'SHARED_CART_LIMIT_EXCEEDED',
  'SHARED_CART_RATE_LIMITED',
  'SHARED_CART_WRITES_FROZEN',
  'CART_PROTOCOL_UPGRADE_REQUIRED',
  'GUEST_ORDER_DUPLICATE_CONFIRMATION_REQUIRED',
  'GUEST_ORDER_RATE_LIMITED',
])

// This module makes decisions only. The page checks ownership again before
// changing a stored request, showing a confirmation or reading the bill.
function decideRecovery(attempt, event, context) {
  if (event.type === 'lookup') {
    const order = event.order
    if (order === null) return { action: 'missing' }
    if (typeof order?.publicId !== 'string' || !order.publicId) return { action: 'incomplete' }
    const status = {paid:'已付款', unpaid:'待付款', pending:'付款确认中', partially_paid:'部分付款',
      refunded:'已退款', partially_refunded:'部分退款'}[order.paymentStatus] || '请查看桌账'
    return { action:'found', order, state: order.status === 'cancelled' ? '已取消' : status }
  }
  if (event.type === 'retry') {
    const valid = attempt && Number.isSafeInteger(attempt.expectedGeneration)
      && Number.isSafeInteger(attempt.expectedVersion) && attempt.tableScope === context.tableScope
    return { action: valid ? 'reuse' : 'discard' }
  }
  if (event.type !== 'submissionError') return { action:'verify' }
  const { error } = event
  const { recovering, submitMeasured } = context
  const code = error?.code
  const replaced = code === 'ASSISTED_POINTS_REPLACED' && Boolean(attempt.staffPointsOwner)
  const rollback = error?.commitDisposition === 'not_committed' && error.statusCode === 409
  if (!submitMeasured && rollback && (replaced || (recovering && code === 'NATIVE_BUSINESS_NOT_COMMITTED'))) {
    return { action:'reloadCart', replaced }
  }
  // A later rejection does not prove an earlier unknown submission failed.
  if (recovering) return { action:'verify' }
  if (code === 'SHARED_CART_VERSION_CONFLICT') return { action:'cartConflict' }
  if (code === 'CHECKOUT_COUPON_RECONFIRM_REQUIRED' || code === 'COUPON_UPGRADE_REQUOTE_REQUIRED') return { action:'requote' }
  if (String(code || '').startsWith('CHECKOUT_UPGRADE_')) return { action:'reviewUpgrade' }
  if (code === 'GUEST_ORDER_DUPLICATE_CONFIRMATION_REQUIRED') return { action:'confirmDuplicate' }
  if (!submitMeasured && CHECKOUT_REJECTED_BEFORE_ORDER.has(String(code || ''))) return { action:'rejected' }
  return { action:'verify' }
}

module.exports = { decideRecovery }
