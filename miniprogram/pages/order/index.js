const { observeMemberIdentity } = require('../../utils/auth')
const { currentTransfer, observeTransfers } = require('../../utils/table-transfer')
const { commandIdentityScope, pendingGuestCommandKey } = require('../../utils/recoverable-command')
const {
  getGuestSession, getMiniLoyaltyPolicy, getMembershipTerms, enrollMembership,
  getMenu,
  getPublicMenu,
  recommendExperience,
  getRecommendationConfiguration,
  recordRecommendationEvent,
  getCheckoutStatus, checkoutSharedCart, prepayTable, queryPrepayment, revokeTablePrepayment,
  checkCheckoutCouponAvailability, quoteSharedCartCoupons, quoteSharedCartChannel, getCheckoutPoints, quoteSharedCartPoints,
  prepareSharedCartUpgrade,
  decideSharedCartUpgrade,
  getCustomerBenefitWallet,
  getSharedCart,
  adjustSharedCart,
  addIssuedCouponProduct,
  replaceSharedCartBundleSelection,
  removeSharedCartLine,
  clearSharedCart,
  getTableOrders,
  getTodayPerformances, getReservationPerformances,
  getCustomerBenefits,
  getMiniBootstrap, getTableTicketOffers, getTabPoints, confirmTabPoints, getAssistedPointsProposal, adoptAssistedPointsProposal,
  getWechatNotificationPrompt,
  createServiceTask,
  getServiceRequests,
} = require('../../utils/api')
const { getRuntimeConfig } = require('../../config/index')
const { parseScanValue, getTableSession, tableSessionCacheScope, rememberTableConnection } = require('../../utils/session')
const { createTableRequestGuard, tableRequestScope } = require('../../utils/table-request-scope')
const { randomId } = require('../../utils/id')
const { reportCheckoutChoice } = require('../../utils/checkout-choice-report')
const { readWechatPhoneAuthorization } = require('../../utils/wechat-phone')
const { money, dateTime, beijingDate, parseInstant } = require('../../utils/format')
const { checkoutRecommendationAttribution } = require('../../utils/recommendation-attribution')
const { publicImageUrl } = require('../../utils/media')
const { enablePublicShareMenu, publicSharePayload, publicTimelinePayload } = require('../../utils/public-share')
const { customerErrorMessage, isWechatCancellation } = require('../../utils/customer-error')
const { requestWechatSubscription, mergeWechatNotificationPromptOptions, extractPromptPresentation } = require('../../utils/wechat-subscription')
const { rememberPresentationOptions } = require('../../utils/wechat-subscription-presentation-cache')
const { isPresentableWechatJsapiAction } = require('../../utils/wechat-payment')
const {
  PENDING_GUEST_PAYMENT_ABANDONMENT_KEY,
} = require('../../utils/guest-payment-abandonment')

// A zero collectible balance can also mean that collection is under review.
function orderPaymentResult(order) {
  if (!order) return null
  const normal = { mark: '·', kind: 'pending', canRetry: false }
  if (order.status === 'cancelled') return { ...normal, title: '原订单已取消', copy: '可在订单记录中查看详情。' }
  if (order.paymentAccess === 'status_review' || order.settlementReviewRequired) return { ...normal, title: '款项待核对', copy: '原订单已保留，请等门店确认后再付款。', keepPending: true }
  const partialReturn = order.paymentStatus === 'paid' && order.refundedAmountMinor > 0
    && order.netCollectedMinor > 0 && order.netCollectedMinor < order.totalAmountMinor
  if (order.paymentStatus === 'refunded' || order.paymentStatus === 'partially_refunded' || partialReturn) {
    return { ...normal, title: order.paymentStatus === 'refunded' ? '本单已退款' : '本单已部分退款', copy: '退款金额和进度可在原账单查看。' }
  }
  if (order.paymentStatus === 'partially_paid') return { ...normal, title: '本单已部分收款', copy: '请在原账单核对剩余应收。', keepPending: true }
  if (order.paymentStatus === 'unpaid' && order.paymentAccess === 'not_required' && order.payableAmountMinor === 0
    && (order.totalAmountMinor === 0 || (order.totalAmountMinor > 0 && order.receivableReductionMinor >= order.totalAmountMinor))) {
    return { ...normal, title: '本单无需付款', copy: '可在原账单查看抵扣或金额调整记录。' }
  }
  if (order.paymentStatus !== 'paid') return null
  return { kind: 'success', mark: '✓', title: '付款成功', canRetry: false,
    contactOrderId: order.isMine === true ? order.publicId : '',
    copy: order.productionReleasedAt ? '门店已收款，订单已放行出品。' : '门店已确认收款。' }
}

// Only replay an idempotent cart read while the same foreground table still owns it.
async function readSharedCartWithRetry(canRetry) {
  try { return await getSharedCart() } catch (error) {
    if (error?.code !== 'NETWORK_ERROR' || !canRetry()) throw error
    await new Promise(resolve => setTimeout(resolve, 350))
    if (!canRetry()) throw error
    return getSharedCart()
  }
}

const PENDING_PAYMENT_KEY = 'mbox.pending.guest.payment.v1'
const FOUND_ORDER_KEY = 'mbox.guest.found-order.v1'
const ASSISTED_CONFIRM_KEY = 'mbox.guest.assisted-confirm.v1'
const ASSISTED_EXPIRED = '原积分申请已失效，请联系服务员重新发起。'
const ASSISTED_CART_CHANGED = '本桌菜品已变化，请联系服务员重新发起积分申请。'
const ASSISTED_REPLACED = '服务员已重新发起积分申请，原付款确认已关闭。'
const ASSISTED_VERIFY = '暂时无法核对积分申请，请联网后重新查看。'

function staffCartRevision(proposal,generation,version) {
  if(proposal?.cart_generation == null || proposal.cart_version == null)return 0
  return Number(proposal.cart_generation)-generation || Number(proposal.cart_version)-version
}

function currentStaffPointsOwner() {
  const principal = wx.getStorageSync('mbox.wechat.identity.principal.v1') || {}
  return JSON.stringify([principal.principalId || principal.memberId || null, !!wx.getStorageSync('mbox.membership.loggedOut.v1')])
}
function currentVisitRecord(key) {
  const value = wx.getStorageSync(key)
  return value && getTableSession().cartScope && value.cartScope === getTableSession().cartScope
    && value.tableScope === tableSessionCacheScope() && value.owner === commandIdentityScope() ? value : null
}
function saveVisitRecord(key, id, extra) {
  const value = { ...extra, id, owner: commandIdentityScope(), tableScope: tableSessionCacheScope(), cartScope: getTableSession().cartScope, createdAt: Date.now() }
  wx.setStorageSync(key, value)
  const saved = currentVisitRecord(key)
  if (!saved || saved.id !== id || saved.requestKey !== value.requestKey) throw new Error('原请求记录暂未保存，请重试')
}
const CHECKOUT_ATTEMPT_KEY = 'mbox.pending.guest.checkout.v1'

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

function showPendingCheckoutNotice(dialogs = wx) {
  dialogs.showToast({ title: '上一笔结果待确认，请点「查看原订单」', icon: 'none' })
  return false
}

function repeatedQuantityLines(lines) {
  const grouped = new Map()
  for (const line of lines || []) {
    if (!line.productId || !Number.isSafeInteger(line.quantity) || line.quantity <= 0) continue
    const item = grouped.get(line.productId) || { productId: line.productId, name: line.name, quantity: 0 }
    item.quantity += line.quantity
    grouped.set(line.productId, item)
  }
  return Array.from(grouped.values()).filter((item) => item.quantity > 1)
}

function invitePoints(policy, minor) {
  if (!policy || policy.accrualPaused !== false || policy.pointsRoundingScope !== 'order'
    || !Number.isSafeInteger(minor) || minor <= 0
    || !Number.isSafeInteger(policy.pointsNumerator) || policy.pointsNumerator <= 0
    || !Number.isSafeInteger(policy.pointsDenominatorMinor) || policy.pointsDenominatorMinor <= 0) return 0
  const scaled = minor * policy.pointsNumerator
  return Number.isSafeInteger(scaled) ? Math.floor(scaled / policy.pointsDenominatorMinor) : 0
}

function compactMoney(amount) {
  const minor = Number(amount || 0)
  if (!Number.isSafeInteger(minor)) return money(amount)
  const absolute = Math.abs(minor)
  const yuan = Math.floor(absolute / 100)
  const cents = absolute % 100
  const grouped = String(yuan).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${minor < 0 ? '-' : ''}¥${grouped}${cents ? `.${String(cents).padStart(2, '0')}` : ''}`
}

function bundleValuePresentation(item) {
  const amountMinor = Number(item.amountMinor)
  const configurable = Array.isArray(item.bundleChoiceGroups) && item.bundleChoiceGroups.length > 0
  const separateAmountMinor = Number(configurable ? item.separateAmountFromMinor : item.separateAmountMinor)
  const savingsAmountMinor = Number(configurable ? item.savingsFromMinor : item.savingsAmountMinor)
  const discountVisible = item.productKind === 'bundle'
    && Number.isSafeInteger(amountMinor) && amountMinor >= 0
    && Number.isSafeInteger(separateAmountMinor) && separateAmountMinor > amountMinor
    && Number.isSafeInteger(savingsAmountMinor) && savingsAmountMinor === separateAmountMinor - amountMinor
  return {
    discountVisible,
    separatePriceText: discountVisible ? compactMoney(separateAmountMinor) : '',
    savingsText: discountVisible ? `${configurable ? '至少省' : '组合省'} ${compactMoney(savingsAmountMinor)}` : '',
  }
}

function selectedBundleValuePresentation(item){
  const groups=item.bundleChoiceGroups||[]
  if(!groups.length)return bundleValuePresentation(item)
  if(item.fixedSeparateAmountMinor===null||item.fixedSeparateAmountMinor===undefined)return bundleValuePresentation(item)
  let separateAmountMinor=Number(item.fixedSeparateAmountMinor)
  if(!Number.isSafeInteger(separateAmountMinor)||separateAmountMinor<0)return bundleValuePresentation(item)
  for(const group of groups){
    const selected=(group.options||[]).filter((option)=>option.selected)
    if(selected.length!==Number(group.selectionCount))return bundleValuePresentation(item)
    for(const option of selected){
      if(option.amountMinor===null||option.amountMinor===undefined)return bundleValuePresentation(item)
      const amountMinor=Number(option.amountMinor)
      if(!Number.isSafeInteger(amountMinor)||amountMinor<0)return bundleValuePresentation(item)
      separateAmountMinor+=amountMinor*Number(option.quantity||1)
    }
  }
  const amountMinor=Number(item.amountMinor)
  const discountVisible=Number.isSafeInteger(amountMinor)&&separateAmountMinor>amountMinor
  return { discountVisible,separatePriceText:discountVisible?compactMoney(separateAmountMinor):'',
    savingsText:discountVisible?`组合省 ${compactMoney(separateAmountMinor-amountMinor)}`:'' }
}

// The app never owns the question wording, answer taxonomy, or the scoring
// policy. This empty state is intentionally a non-decision: when the policy
// endpoint is unavailable, customers can still order normally and can request
// a server-side guided recommendation without seeing stale local questions.
const EMPTY_RECOMMENDATION_CONFIGURATION = Object.freeze({ version: 0, questions: [] })
const RECOMMENDATION_QUESTION_CODES = new Set(['occasion', 'alcoholPreference', 'experienceLevel'])

function recommendationConfiguration(value) {
  const configuration = value && value.inputConfiguration
  const questions = configuration && Array.isArray(configuration.questions) ? configuration.questions : []
  const valid = questions.length === 3 && questions.every((question) => (
    question && RECOMMENDATION_QUESTION_CODES.has(question.code)
      && typeof question.title === 'string'
      && Array.isArray(question.options)
      && question.options.length > 1
      && question.options.every((option) => option && typeof option.value === 'string' && typeof option.label === 'string')
  ))
  return valid
    ? { version: Number(configuration.version) || 1, questions }
    : EMPTY_RECOMMENDATION_CONFIGURATION
}

function recommendationRequest(intent, answers) {
  return Object.assign({ recommendationIntent: intent }, answers || {})
}
const LEGACY_MENU_CATEGORY_HIERARCHY = Object.freeze({
  cocktail: { name: '鸡尾酒', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 10 },
  beer: { name: '啤酒', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 20 },
  wine: { name: '葡萄酒', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 30 },
  sparkling: { name: '起泡酒', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 40 },
  whisky: { name: '威士忌', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 50 },
  spirits: { name: '烈酒', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 60 },
  non_alcoholic: { name: '无酒精', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 70 },
  fruit: { name: '鲜果', parentCode: 'food', parentName: '鲜果与冷食', parentSortOrder: 30, sortOrder: 10 },
  cold_food: { name: '冷食', parentCode: 'food', parentName: '鲜果与冷食', parentSortOrder: 30, sortOrder: 20 },
  snack: { name: '小食', parentCode: 'food', parentName: '鲜果与冷食', parentSortOrder: 30, sortOrder: 30 },
})
const SERVICE_STATUS_NAMES = {
  pending: '等待接单', acknowledged: '服务人员已接单', accepted: '服务人员已接单', arrived: '服务人员已到桌',
  in_progress: '正在处理', completed: '等待您确认', confirmed: '已解决',
  reopened: '正在继续处理', escalated: '已升级处理', cancelled: '已取消', expired: '已失效',
}
const ACTIVE_SERVICE_STATUSES = ['pending', 'acknowledged', 'accepted', 'arrived', 'in_progress', 'completed', 'reopened', 'escalated']
const QUICK_SERVICE_REQUESTS = {
  call: { requestType: 'call_staff', detail: '顾客请求服务人员到桌协助', pendingText: '正在通知服务人员' },
  celebration: { requestType: 'custom', detail: '【生日/个性化需求】请服务人员到桌沟通确认', pendingText: '正在安排沟通' },
  complaint: { requestType: 'complaint', detail: '顾客请求负责人到桌协助处理不满意事项', pendingText: '正在通知负责人' },
}

function performanceView(view, dateLabel = '') {
  const rows = (view && view.schedules || []).filter(item => item.status !== 'cancelled')
  const current = view && view.current
  const next = view && view.next
  const schedule = current || next
  function present(item) {
    const startDate = beijingDate(item.startsAt)
    return {
      id: item.id,
      name: item.performerStageName,
      startTime: dateTime(item.startsAt).slice(6),
      endTime: dateTime(item.endsAt).slice(6),
      startsNextDay: Boolean(view.localDate && startDate > view.localDate),
      crossesMidnight: startDate !== beijingDate(item.endsAt),
    }
  }
  const featured = schedule ? present(schedule) : null
  return {
    state: current ? '正在演出' : next ? '下一场' : rows.length ? '本晚已结束' : '暂无演出安排',
    featured,
    dateLabel: featured?.startsNextDay ? beijingDate(schedule.startsAt).slice(5).replace('-', '/') : dateLabel,
    lineup: (rows.length || !schedule ? rows : [schedule]).map(present),
  }
}

async function loadPerformanceView(showFinishedNight) {
  try {
    let view = await getTodayPerformances({ atTable: true })
    let dateLabel = ''
    if (view && view.phase === 'ended' && !view.current && !view.next) {
      const localMidnight = parseInstant(view.localDate + 'T00:00:00+08:00')
      if (Number.isFinite(localMidnight)) {
        const nextDate = beijingDate(localMidnight + 24 * 60 * 60 * 1000)
        showFinishedNight(performanceView(view))
        try {
          const upcoming = await getReservationPerformances(nextDate)
          if (upcoming && (upcoming.current || upcoming.next)) {
            view = upcoming
            if (!view.current) dateLabel = nextDate.slice(5).replace('-', '/')
          }
        } catch {
          // Keep the current night's lineup available if the next date cannot be read.
          return { performance: performanceView(view), refreshIn: 59, error: '' }
        }
      }
    }
    return {
      performance: performanceView(view, dateLabel),
      refreshIn: view && (view.current ? view.remainingSeconds : view.startsInSeconds),
      error: '',
    }
  } catch (error) {
    return {
      performance: null,
      error: customerErrorMessage(error, '演出信息暂时未更新，请点一下重试'),
    }
  }
}

// Both order-stage plans are preloaded so that their native permission sheet
// can open directly from the customer's tap.  When the first stage is accepted,
// mirror that outcome into both in-memory plans: a later stage must never
// re-offer the same template within this table session.
function applyWechatSubscriptionOutcomes(options, outcomes) {
  const resultByPolicy = new Map((outcomes || []).map((item) => [item.option.policyId, item.platformResult]))
  return (options || []).map((item) => {
    const platformResult = resultByPolicy.get(item.policyId)
    if (!platformResult) return item
    return Object.assign({}, item, {
      platformResult,
      usesRemaining: platformResult === 'accept' ? 1 : 0,
    })
  })
}

// Display only the authoritative selling window; purchase eligibility still
// comes from the server. Keep date, weekday and card constraints intact.
function salesTimeText(item) {
  const source = String(item.supplyDescription || item.availabilityDetail || '').trim()
  const description = source.match(/供应条件（([^）]+)）：([^。]+)/)
  if (description) {
    const zone = description[1].split('，')[0]
    return (zone === '北京时间' ? '' : zone + ' ') + description[2].replace(/^每天\s+/, '')
  }
  // Older responses can contain a dated window without the supply header.
  if (/\d{2}:\d{2}/.test(source)) return source.replace(/^[^。]*。/, '').replace(/。请.*$/, '').replace(/[。；]+$/, '').trim()
  if (item.availableFrom && item.availableUntil) {
    const from = String(item.availableFrom).slice(0, 5), until = String(item.availableUntil).slice(0, 5)
    return from + '–' + (until <= from ? '次日' : '') + until
  }
  return ''
}

function menuAvailability(item) {
  if (item.available) return { text: '可点', detail: '当前桌可直接加入购物车' }
  if (item.availabilityStatus === 'configuration_incomplete') {
    return { text: '暂不可点', detail: '这款暂未开放' }
  }
  if (item.availabilityStatus === 'inventory_unavailable') {
    return { text: '已售罄', detail: '这款暂时售罄' }
  }
  if (item.availabilityStatus === 'scheduled') {
    if (item.availabilityDetail) return { text: '暂不可点', detail: item.availabilityDetail }
    const range = item.availableFrom && item.availableUntil ? `供应时间 ${item.availableFrom}-${item.availableUntil}` : '当前不在供应时段'
    return { text: '暂不可点', detail: range }
  }
  return { text: '暂不可点', detail: '当前暂不能下单' }
}

// Compatibility with a backend that predates the negotiated table menu.
function legacyMenuTier(item, salesTime) {
  if (!item.available) return 2
  const ranges = salesTime.match(/\d{2}:\d{2}[–-](?:次日)?\d{2}:\d{2}/g) || []
  return ranges.some(range => range.slice(0, 5) !== range.slice(-5)) ? 0 : 1
}

function menuProducts(items, firstPageProducts, prioritizeAvailable = false) {
  // Pagination retains the first record for each ID. Reuse its view model only
  // when finishing that same read, including any thumbnail fallback already shown.
  const firstPage = firstPageProducts && new Map(firstPageProducts.map(item => [item.productId, item]))
  const {apiBaseUrl} = getRuntimeConfig()
  const serverOrdered = prioritizeAvailable && items?.length > 0
    && items.every(item => Number.isInteger(item.menuPosition) && item.menuPosition > 0 && Number.isInteger(item.menuTier))
  const products = (items || []).map((item) => {
    if (firstPage && firstPage.has(item.productId)) return firstPage.get(item.productId)
    const availability = menuAvailability(item)
    const salesTime = salesTimeText(item)
    const categoryName = customerCategoryName(item)
    return Object.assign({}, item, bundleValuePresentation(item), {
      categoryName,
      ...(categoryName !== item.categoryName ? { sourceCategoryName: item.categoryName || '' } : {}),
      tasteLabels: [...new Set((Array.isArray((item.recommendation || {}).tasteTags) ? item.recommendation.tasteTags : []).map(tag => ({ refreshing: '清爽', layered: '层次丰富', strong: '浓郁' })[tag]).filter(Boolean))].concat(
        ['acidity','sweetness'].filter(key => item.tasteProfile && Number.isInteger(item.tasteProfile[key]) && item.tasteProfile[key]>=0 && item.tasteProfile[key]<=5)
          .map(key => `${key==='acidity'?'酸度':'甜度'} ${item.tasteProfile[key]}/5`)),
      priceText: money(item.amountMinor),
      selectionActionText: (item.bundleChoiceGroups || []).length ? '选款并加入' : '加入购物车',
      bundleSelectionText: (item.bundleChoiceGroups || []).length
        ? '需要选款：' + item.bundleChoiceGroups.map(group => `${group.name || '可选内容'}选${group.selectionCount}款`).join(' · ')
        : '',
      includedText: (item.bundleComponents || []).map((line) => `${line.name || '组合内容'}×${line.quantity || 1}`).join(' · '),
      imageUrl: publicImageUrl(item.imageUrl, undefined, apiBaseUrl),
      listImageUrl: publicImageUrl(item.imageUrl, 'menu', apiBaseUrl),
      salesTimeText: salesTime,
      saleRank: serverOrdered ? item.menuTier : legacyMenuTier(item, salesTime),
      scheduledDisplay: !item.available && item.availabilityStatus === 'scheduled' && !!salesTime,
      availabilityText: availability.text,
      availabilityDetail: availability.detail,
      bundleChoiceGroups:(item.bundleChoiceGroups||[]).map((group)=>Object.assign({},group,{
        options:(group.options||[]).map((option)=>Object.assign({},option,{ selected:false })),
      })),
    })
  })
  if (serverOrdered) return products
  return products.sort((left, right) => {
    if (prioritizeAvailable && left.saleRank !== right.saleRank) return left.saleRank - right.saleRank
    const bundleOrder = Number(right.productKind === 'bundle') - Number(left.productKind === 'bundle')
    return bundleOrder || (left.sortOrder || 0) - (right.sortOrder || 0)
  })
}

function sameOrderTerms(previous, current) {
  if (!previous || !current) return false
  return ['name', 'productKind', 'available', 'amountMinor', 'currency', 'availabilityStatus', 'salesTimeText',
    'fixedSeparateAmountMinor', 'separateAmountFromMinor', 'savingsFromMinor', 'separateAmountMinor', 'savingsAmountMinor']
    .every(key => previous[key] === current[key])
    && JSON.stringify(previous.bundleComponents) === JSON.stringify(current.bundleComponents)
    && JSON.stringify(previous.bundleChoiceGroups) === JSON.stringify(current.bundleChoiceGroups)
}

function uncertainCartWrite(error) {
  return error?.code === 'NETWORK_ERROR' || error?.statusCode === 408 || error?.statusCode >= 500
}

function menuRecommendations(items, products) {
  const orderableProducts = new Map((products || [])
    .filter((product) => product.available)
    .map((product) => [product.productId, product]))
  return (items || []).map((item, index) => {
    const product = orderableProducts.get(item.productId)
    if (!product) return null
    const useRecommendationValue = item.amountMinor === product.amountMinor && product.separateAmountMinor == null
      && product.separateAmountFromMinor == null && item.separateAmountMinor > product.amountMinor
      && item.savingsAmountMinor === item.separateAmountMinor - product.amountMinor
    return Object.assign({}, item, {
      priceText: product.priceText,
      separatePriceText: useRecommendationValue ? money(item.separateAmountMinor) : product.separatePriceText,
      savingsText: useRecommendationValue ? `比单点省 ${money(item.savingsAmountMinor)}` : product.savingsText,
      separateAmountMinor: useRecommendationValue ? item.separateAmountMinor : product.separateAmountMinor,
      savingsAmountMinor: useRecommendationValue ? item.savingsAmountMinor : product.savingsAmountMinor,
      name: product.name,
      amountMinor: product.amountMinor,
      currency: product.currency,
      imageUrl: product.imageUrl,
      description: product.description,
      includedText: product.includedText,
      selectionActionText: product.selectionActionText,
      marketingLabel: item.marketingLabel || (index === 0 ? '今晚优先推荐' : ''),
    })
  }).filter(Boolean)
}

function serviceSummaryView(response, serviceStaffName) {
  if (!response) return {
    status: 'unavailable', label: '服务进展暂时不可用', detail: '点击查看服务进展', live: false,
  }
  const items = Array.isArray(response) ? response : (response.tasks || [])
  const active = items.filter((item) => {
    const status = String(item.status || item.taskStatus || 'pending')
    return ACTIVE_SERVICE_STATUSES.includes(status) && !(status === 'completed' && item.guestConfirmedAt)
  })
    .toSorted((left, right) => String(right.updatedAt || right.createdAt || '').localeCompare(String(left.updatedAt || left.createdAt || '')))
  const latest = active[0]
  if (latest) {
    const status = String(latest.status || latest.taskStatus || 'pending')
    return {
      status,
      label: SERVICE_STATUS_NAMES[status] || '服务处理中',
      detail: latest.requestType === 'complaint' ? '负责人正在跟进' : latest.detail || '本桌请求已送达',
      live: true, hasActiveTask: true,
    }
  }
  return {
    status: 'ready', label: serviceStaffName ? '本桌服务已安排' : '需要时随时呼叫',
    detail: serviceStaffName || '有新进展会显示在这里', live: true,
  }
}

function categoryText(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : ''
  return text || fallback
}

// Store codes accept letters, digits, dots, dashes and underscores. Keep virtual
// navigation keys separate from merchant-defined categories with the same name.
function menuNavigationCode(code, name) {
  if (code === 'all' || code === 'recommendation') return '@category:' + code
  if (code === 'other' && name === '其他') return '@other'
  return code
}

function hasCatalogCategory(item) {
  return Boolean(item && (Number.isInteger(item.categorySortOrder) || item.categoryParentName))
}

function legacyMenuValue(entries, code) {
  return Object.prototype.hasOwnProperty.call(entries, code) ? entries[code] : undefined
}

function customerCategoryName(item) {
  const categoryCode = categoryText(item && item.categoryCode, 'other').toLowerCase()
  const categoryName = categoryText(item && (item.sourceCategoryName ?? item.categoryName), '')
  const legacyCategory = legacyMenuValue(LEGACY_MENU_CATEGORY_HIERARCHY, categoryCode)
  // Old servers may echo an operational category code as its display name.
  // Do not expose that code to customers while the server is being upgraded;
  // the category configuration becomes authoritative as soon as it is present.
  if (categoryName && hasCatalogCategory(item)) return categoryName
  if (!categoryName || categoryName.toLowerCase() === categoryCode) return legacyCategory ? legacyCategory.name : '其他'
  return categoryName
}

function menuCategoryIdentity(item) {
  const categoryCode = categoryText(item && item.categoryCode, 'other')
  const normalizedCategoryCode = categoryCode.toLowerCase()
  const rawCategoryName = categoryText(item && (item.sourceCategoryName ?? item.categoryName), '')
  const categoryName = customerCategoryName(item)
  const parentCode = categoryText(item && item.categoryParentCode, '')
  const parentName = categoryText(item && item.categoryParentName, '')
  const configured = rawCategoryName && hasCatalogCategory(item)
  // Older catalogues may only supply an internal code for a bundle.
  if (item && item.productKind === 'bundle' && !parentCode
    && !configured && (!rawCategoryName || rawCategoryName.toLowerCase() === normalizedCategoryCode)) {
    return { topCode: 'bundles', topName: '套餐组合', topSortOrder: -0.5,
      childCode: '', childName: '', childSortOrder: 0 }
  }
  const categorySortOrder = Number.isFinite(Number(item && item.categorySortOrder))
    ? Number(item.categorySortOrder) : 9000
  const topCategorySortOrder = Number.isFinite(Number(item && item.topCategorySortOrder))
    ? Number(item.topCategorySortOrder) : categorySortOrder
  const legacyCategory = legacyMenuValue(LEGACY_MENU_CATEGORY_HIERARCHY, normalizedCategoryCode)
  // Only synthesize customer groups for old responses without category configuration.
  // Explicit names and parent codes are authoritative, including the default food/drinks roots.
  const customerGroups = {
    cocktail: ['cocktails', '鸡尾酒', 10], beer: ['beers', '啤酒', 20],
    wine: ['wines', '葡萄酒与起泡酒', 30], sparkling: ['wines', '葡萄酒与起泡酒', 30],
    whisky: ['spirits_menu', '威士忌与烈酒', 40], spirits: ['spirits_menu', '威士忌与烈酒', 40],
    fruit: ['food_menu', '小食与果盘', 50], cold_food: ['food_menu', '小食与果盘', 50],
    snack: ['food_menu', '小食与果盘', 50], non_alcoholic: ['soft_drinks', '无酒精饮品', 60],
  }
  const customerGroup = legacyMenuValue(customerGroups, normalizedCategoryCode)
  if (!configured && customerGroup && parentCode === ''
    && (!rawCategoryName || rawCategoryName.toLowerCase() === normalizedCategoryCode)) {
    return { topCode: customerGroup[0], topName: customerGroup[1], topSortOrder: customerGroup[2],
      childCode: normalizedCategoryCode, childName: categoryName, childSortOrder: categorySortOrder }
  }
  const legacyUnparentedCategory = !configured && parentCode === '' && legacyCategory
    && (!rawCategoryName || rawCategoryName.toLowerCase() === normalizedCategoryCode)
  if (legacyUnparentedCategory) {
    return {
      topCode: legacyCategory.parentCode,
      topName: legacyCategory.parentName,
      topSortOrder: legacyCategory.parentSortOrder,
      childCode: normalizedCategoryCode,
      childName: legacyCategory.name,
      childSortOrder: Number.isFinite(Number(item && item.categorySortOrder))
        ? Number(item.categorySortOrder) : legacyCategory.sortOrder,
    }
  }
  const legacyUnconfigured = parentCode === '' && categoryName === '其他' && !configured
  if (legacyUnconfigured) {
    return {
      topCode: '@uncategorized',
      topName: '未分类',
      topSortOrder: 9000,
      childCode: '',
      childName: '',
      childSortOrder: 9000,
    }
  }
  return {
    topCode: menuNavigationCode(parentCode || categoryCode, parentName || categoryName),
    topName: parentName || categoryName,
    topSortOrder: topCategorySortOrder,
    childCode: parentCode ? menuNavigationCode(categoryCode, categoryName) : '',
    childName: parentCode ? categoryName : '',
    childSortOrder: categorySortOrder,
  }
}

function menuCategoryState(products, selectedTopCategory, selectedSubcategory, connected = false, tickets = [], ticketState = {}, readError = ticketState.ticketReadError) {
  const previousTicketCode = readError || selectedTopCategory === ticketState.ticketCategoryCode ? ticketState.ticketCategoryCode : ''
  const roots = new Map()
  const childrenByRoot = new Map()
  const rootsWithDirectItems = new Set()
  const timedRoots = new Set()
  const timedChildren = new Set()
  const categoryOrder = (left, right, timed) => Number(timed.has(right.code)) - Number(timed.has(left.code))
    || left.sortOrder - right.sortOrder || left.name.localeCompare(right.name, 'zh-CN')
  ;(products || []).concat(tickets.filter(ticket => ticket.categoryCode)).forEach((item) => {
    const category = menuCategoryIdentity(item)
    if (item.productKind === 'bundle') {
      if (category.topCode !== 'bundles') rootsWithDirectItems.add('bundles')
      if (connected && item.saleRank === 0) timedRoots.add('bundles')
    }
    if (!category.childCode) rootsWithDirectItems.add(category.topCode)
    if (connected && item.saleRank === 0) {
      timedRoots.add(category.topCode)
      timedChildren.add(category.childCode)
    }
    const existingRoot = roots.get(category.topCode)
    if (!existingRoot || category.topSortOrder < existingRoot.sortOrder) {
      const monthly = /^(\d{1,2}月限定)(.{1,4})$/.exec(category.topName)
      roots.set(category.topCode, { code: category.topCode, name: category.topName, buttonLabels: (category.childCode ? item.categoryParentButtonLabels : item.categoryButtonLabels) || {}, monthLabel: monthly ? monthly[1] : '', monthSubject: monthly ? monthly[2] : '', sortOrder: category.topSortOrder })
    }
    if (category.childCode) {
      const children = childrenByRoot.get(category.topCode) || new Map()
      const existingChild = children.get(category.childCode)
      if (!existingChild || category.childSortOrder < existingChild.sortOrder) {
        children.set(category.childCode, { code: category.childCode, name: category.childName, buttonLabels: item.categoryButtonLabels || {}, sortOrder: category.childSortOrder })
      }
      childrenByRoot.set(category.topCode, children)
    }
  })
  // Keep the all-bundles shortcut even if every bundle belongs to a store category.
  if (rootsWithDirectItems.has('bundles') && !roots.has('bundles')) {
    roots.set('bundles', { code: 'bundles', name: '套餐组合', sortOrder: -0.5 })
  }
  const configuredTickets = Array.from(roots.values()).find(category => category.name === '门票')
  // A renamed store category must not inherit the old ticket shortcut.
  const fallbackTicketCode = previousTicketCode && !roots.has(previousTicketCode) ? previousTicketCode : '@tickets'
  const ticketCategoryCode = configuredTickets ? configuredTickets.code : fallbackTicketCode
  if (configuredTickets && tickets.some(ticket => !ticket.categoryCode || menuCategoryIdentity(ticket).topCode !== ticketCategoryCode)) {
    rootsWithDirectItems.add(ticketCategoryCode)
  }
  if ((tickets.length || previousTicketCode) && !roots.has(ticketCategoryCode)) roots.set(ticketCategoryCode, {code: ticketCategoryCode, name: '门票', sortOrder: -1})
  // Keep the full catalogue independent from the connected-only recommendation tab.
  const leadingCategories = [{ code: 'all', name: '全部', sortOrder: -2 }]
  const categories = leadingCategories.concat(
    Array.from(roots.values()).sort((left, right) => categoryOrder(left, right, timedRoots)),
  )
  if (previousTicketCode && selectedTopCategory === previousTicketCode) selectedTopCategory = ticketCategoryCode
  const fallbackTopCode = 'all'
  const topCode = (connected && selectedTopCategory === 'recommendation')
    || categories.some((item) => item.code === selectedTopCategory) ? selectedTopCategory : fallbackTopCode
  const children = topCode === 'all'
    ? []
    : Array.from((childrenByRoot.get(topCode) || new Map()).values())
      .sort((left, right) => categoryOrder(left, right, timedChildren))
  // A sole child is still a named store destination. Add “全部” only if it
  // offers a different view (siblings, or items assigned directly to the root).
  const showAllChildren = children.length > 1 || (children.length === 1 && rootsWithDirectItems.has(topCode))
  const subcategories = showAllChildren ? [{ code: 'all', name: '全部', sortOrder: -1 }, ...children] : children
  const subcategoryCode = subcategories.some((item) => item.code === selectedSubcategory)
    ? selectedSubcategory : 'all'
  return {
    categories,
    ticketCategoryCode,
    selectedSubcategoryName: (subcategories.find((item) => item.code === subcategoryCode) || {name:'全部'}).name,
    selectedCategory: topCode,
    subcategories,
    selectedSubcategory: subcategoryCode,
  }
}

function menuCategoryDisplayName(name, labels, view) {
  const label = labels?.[view.uiLanguage || 'zh'] || view.uiNames?.[name] || view.uiLabels?.[name]
  return typeof label === 'string' ? label : name
}

function publicServiceName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  return name.length >= 1 && name.length <= 80 ? name : ''
}

function cartUnavailableReason(value, product) {
  const serverReason = typeof value === 'string' ? value.trim() : ''
  if (serverReason) return serverReason
  const menuReason = product && typeof product.availabilityDetail === 'string'
    ? product.availabilityDetail.trim() : ''
  return menuReason || '商品信息正在更新，暂不可结算'
}

function sharedCartView(sharedCart, products) {
  const byProductId = new Map((products || []).map((product) => [product.productId, product]))
  return (sharedCart && Array.isArray(sharedCart.lines) ? sharedCart.lines : []).map((line) => {
    const product = byProductId.get(line.productId)
    const amountMinor = Number(line.unitPriceMinor)
    const subtotalAmountMinor = Number(line.subtotalAmountMinor)
    const available = line.available === true
      && Number.isSafeInteger(amountMinor)
      && amountMinor >= 0
      && Number.isSafeInteger(subtotalAmountMinor)
      && subtotalAmountMinor >= 0
    return {
      productId: line.productId,
      quantity: Number(line.quantity || 0),
      name: typeof line.name === 'string' && line.name.trim() ? line.name : '暂不可用商品',
      amountMinor: available ? amountMinor : 0,
      subtotalAmountMinor: available ? subtotalAmountMinor : 0,
      priceText: available ? money(amountMinor) : '价格待确认',
      subtotalText: available ? money(subtotalAmountMinor) : '暂不可结算',
      available: available && Boolean(product && product.available),
      couponReviewAvailable: line.couponReviewAvailable === true,
      unavailableReason: available && Boolean(product && product.available)
        ? '' : cartUnavailableReason(line.unavailableReason, product),
      bundleSelections:Array.isArray(line.bundleSelections)?line.bundleSelections:[],
      portionIds:Array.isArray(line.portionIds)?line.portionIds:[],
      selectionSummary:bundleSelectionSummary(product,line.bundleSelections),
      selectionUnits:bundleSelectionUnits(product,line.bundleSelections),
    }
  }).filter((line) => line.quantity > 0)
}

function bundleSelectionSummary(product,selections){
  if(!product||!Array.isArray(selections)||!selections.length)return ''
  return selections.map((unit,index)=>{
    const names=(unit.groups||[]).flatMap((selection)=>{
      const group=(product.bundleChoiceGroups||[]).find((candidate)=>candidate.id===selection.groupId)
      return (selection.productIds||[]).map((id)=>{
        const option=group&&(group.options||[]).find((candidate)=>candidate.productId===id)
        return option&&option.name?option.name:'已选菜品'
      })
    })
    return `第${index+1}份：${names.join('、')}`
  }).join('；')
}

function bundleSelectionUnits(product,selections){
  if(!product||!Array.isArray(selections))return []
  return selections.map((unit,index)=>({ unitIndex:index,label:(unit.groups||[]).flatMap((selection)=>{
    const group=(product.bundleChoiceGroups||[]).find((candidate)=>candidate.id===selection.groupId)
    return (selection.productIds||[]).map((id)=>{
      const option=group&&(group.options||[]).find((candidate)=>candidate.productId===id)
      return option&&option.name?option.name:'已选菜品'
    })
  }).join('、') }))
}

function bundleChoiceProgress(groups) {
  return groups.map(group => ({...group, selectedCount:group.options.filter(option => option.selected).length}))
}
function missingBundleChoice(groups) {
  const group = groups.find(item => item.selectedCount < item.selectionCount)
  return group ? {id:group.id, name:group.name, remaining:group.selectionCount-group.selectedCount} : null
}
function resetBundleChoiceSelections(product){
  const detail = Object.assign({},product,{ bundleChoiceGroups:(product.bundleChoiceGroups||[]).map((group)=>
    Object.assign({},group,{ selectedCount:0, options:(group.options||[]).map((option)=>Object.assign({},option,{ selected:false })) })) })
  detail.missingChoice=missingBundleChoice(detail.bundleChoiceGroups)
  return detail
}

function applyBundleUnitSelection(product,unit){
  const selectedByGroup=new Map(((unit&&unit.groups)||[]).map((group)=>[group.groupId,group.productIds||[]]))
  const selected=Object.assign({},product,{ bundleChoiceGroups:(product.bundleChoiceGroups||[]).map((group)=>
    Object.assign({},group,{ options:(group.options||[]).map((option)=>Object.assign({},option,{
      selected:(selectedByGroup.get(group.id)||[]).includes(option.productId),
    })) })) })
  selected.bundleChoiceGroups=bundleChoiceProgress(selected.bundleChoiceGroups)
  selected.missingChoice=missingBundleChoice(selected.bundleChoiceGroups)
  return Object.assign(selected,selectedBundleValuePresentation(selected))
}

const { initialCheckoutCoupons, checkoutCouponMethods, couponPortions } = require('../../utils/checkout-coupons')
const { initialCheckoutUpgrade, checkoutUpgradeMethods } = require('../../utils/checkout-upgrade')
const checkoutUpgradeActions = checkoutUpgradeMethods({ prepare: prepareSharedCartUpgrade, decide: decideSharedCartUpgrade, randomId, scope: tableSessionCacheScope, money })
const checkoutCouponActions = checkoutCouponMethods({ getWallet: getCustomerBenefitWallet, checkAvailability:checkCheckoutCouponAvailability, quote: quoteSharedCartCoupons, getPoints: getCheckoutPoints, quotePoints: quoteSharedCartPoints, quoteChannel: quoteSharedCartChannel, money, randomId, scope: tableSessionCacheScope, errorMessage: customerErrorMessage })
Page({
  ...checkoutUpgradeActions,
  acceptCheckoutUpgrade() { return checkoutUpgradeActions.acceptCheckoutUpgrade.call(this) },
  declineCheckoutUpgrade() { return checkoutUpgradeActions.declineCheckoutUpgrade.call(this) },
  chooseCheckoutUpgradeVariant(event) { return checkoutUpgradeActions.chooseCheckoutUpgradeVariant.call(this, event) },
  ...checkoutCouponActions,
  readCheckoutCouponAvailability() {
    const key = [commandIdentityScope(), tableSessionCacheScope(), this.data.cartGeneration, this.data.cartVersion].join(':')
    if (this.walletCheck?.key === key) return this.walletCheck.promise
    const promise = checkoutCouponActions.readCheckoutCouponAvailability.call(this).finally(() => {
      if (this.walletCheck?.promise === promise) this.walletCheck = null
    })
    this.walletCheck = {key, promise}
    return promise
  },
  useTicketPoints() {
    const quote = checkoutCouponActions.useTicketPoints.call(this)
    if (this.data.ticketChoice === 'points') this.scrollCheckoutTo('checkout-edit-points')
    return quote
  },
  scrollCheckoutTo(target) {
    this.setData({checkoutScrollTarget: ''}, () => {
      if (this.data.checkoutConfirmVisible) this.setData({checkoutScrollTarget: target})
    })
  },
  toggleLineNotes(event) {
    const id = event.currentTarget.dataset.id
    this.setData({editingNoteProduct: this.data.editingNoteProduct === id ? '' : id})
  },
  returnFromCouponPicker() {
    if (this.data.busy || this.data.issuedCouponPending) return
    this.checkoutCouponEpoch = (this.checkoutCouponEpoch || 0) + 1
    const before = this.couponPickerBefore
    const restore = before && before.generation === this.data.cartGeneration && before.version === this.data.cartVersion && before.scope === tableSessionCacheScope()
    this.setData({...(restore ? before.payment : {}), couponPickerOpen:false, couponEntryOpen:false, couponLoading:false})
    this.couponPickerBefore = null
    if (this.data.ticketPreview) this.scrollCheckoutTo('checkout-methods')
  },
  useDirectCheckout() { return checkoutCouponActions.useDirectCheckout.call(this) },
  leavePointsCheckout() {
    if (!this.data.ticketPreview) return this.skipCheckoutCoupons()
    return this.useDirectCheckout()
  },
  openCheckoutPoints() {
    if (this.data.busy || this.data.pointsLoading || this.data.couponLoading) return
    const result = this.data.pointsPickerOpen && this.data.pointsBalance !== null ? undefined : checkoutCouponActions.openCheckoutPoints.call(this)
    this.setData({ checkoutScrollTarget: '' }, () => {
      if (this.data.checkoutConfirmVisible && this.data.pointsPickerOpen) this.setData({ checkoutScrollTarget: 'checkout-points' })
    })
    return result
  },
  fillMaximumCheckoutPoints() {
    if (!this.data.maximumPoints || this.data.busy || this.data.pointsLoading) return
    checkoutCouponActions.fillMaximumCheckoutPoints.call(this)
    return this.quoteCheckoutPoints()
  },
  closeCheckoutPoints() { return checkoutCouponActions.closeCheckoutPoints.call(this) },
  onCheckoutPointsInput(event) { return checkoutCouponActions.onCheckoutPointsInput.call(this, event) },
  async quoteCheckoutPoints() {
    const confirmed = await checkoutCouponActions.quoteCheckoutPoints.call(this)
    if (confirmed && this.data.couponQuote?.id === confirmed.id) this.setData({pointsPickerOpen:false})
  },
  couponCheckoutReady() {
    const ready = checkoutCouponActions.couponCheckoutReady.call(this)
    if (!ready && this.data.pointsInput) {
      this.setData({ pointsPickerOpen: true, pointsError: '请先核对积分抵扣金额，确认后再支付。', checkoutScrollTarget: '' }, () => {
        if (this.data.checkoutConfirmVisible) this.setData({ checkoutScrollTarget: 'checkout-points' })
      })
    }
    return ready
  },
  openCheckoutCoupons(benefitId) {
    if (!this.data.couponPickerOpen) {
      const {cartGeneration:generation,cartVersion:version,couponQuote,couponSelections,couponQuoteTotal,couponNeedsReview,couponError} = this.data
      this.couponPickerBefore = {generation,version,scope:tableSessionCacheScope(),payment:{couponQuote,couponSelections,couponQuoteTotal,couponNeedsReview,couponError}}
    }
    return checkoutCouponActions.openCheckoutCoupons.call(this,benefitId)
  },
  loadMoreCheckoutCoupons() { return checkoutCouponActions.loadMoreCheckoutCoupons.call(this) },
  chooseCheckoutCoupon(event) { return checkoutCouponActions.chooseCheckoutCoupon.call(this, event) },
  quoteCheckoutCoupons() { return checkoutCouponActions.quoteCheckoutCoupons.call(this) },
  quoteCheckoutChannel() { return checkoutCouponActions.quoteCheckoutChannel.call(this) },
  skipCheckoutCoupons() { return checkoutCouponActions.skipCheckoutCoupons.call(this) },
  data: {
    ...initialCheckoutCoupons,
    ...initialCheckoutUpgrade,
    loading: true,
    orderReady: false,
    menuImageGeneration: 0,
    browseOnly: false,
    browseCatalogLoaded: false,
    menuLoadingMore: false,
    busy: false,
    error: '',
    success: '',
    connectionState: 'needs_scan',
    connectionMessage: '',
    table: null,
    serviceStaffName: '',
    serviceSummary: { status: 'ready', label: '需要时随时呼叫', detail: '有新进展会显示在这里', live: false },
    quickServiceBusy: '',
    performance: null,
    performanceError: '',
    products: [],
    menuUpdatePending: false,
    menuUpdateBusy: false,
    menuUpdatedAt: '',
    visibleProducts: [],
    ticketReadError: false, ticketReading: false, visibleTickets: [], ticketDays: [], ticketDay: '', ticketCategoryCode: '@tickets',
    detailProduct: null,
    detailInformationExpanded: false,
    detailSelectionsComplete: true,
    detailEditUnitIndex: -1,
    detailEditPortionId: '',
    detailEditGeneration: null,
    detailEditVersion: null,
    categories: [{ code: 'all', name: '全部' }],
    selectedCategory: 'all',
    tableToolsExpanded: false,
    lineupExpanded: false,
    menuScrollTarget: '',
    selectedSubcategoryName: '全部',
    subcategories: [],
    selectedSubcategory: 'all',
    searchText: '',
    recommendations: [],
    recommendationBusy: false,
    recommendationEmpty: false,
    recommendationError: '',
    shakeArmed: false,
    recommendationPublicId: '',
    recommendationAttribution: null,
    recommendationConfiguration: EMPTY_RECOMMENDATION_CONFIGURATION,
    recommendationQuestionVisible: false,
    recommendationQuestionIndex: 0,
    recommendationQuestion: null,
    recommendationAnswers: {},
    cart: [],
    checkoutNote: '',
    cartVersion: 0,
    cartGeneration: 0,
    cartWritesFrozen: false,
    cartSyncing: false,
    cartUpdatingProductId: '',
    clearingCart: false,
    cartTotal: '¥0.00',
    cartTotalCompact: '¥0',
    cartCount: 0,
    cartQuantityByProduct: {},
    couponReviewRequired: false,
    cartExpanded: false,
    checkoutIdentityHelp: false,
    checkoutConfirmVisible: false,
    quantityReviewVisible: false,
    quantityReviewLines: [],
    checkoutScrollTarget: '',
    pendingPayment: null,
    checkoutLocked: false,
    paymentResult: null,
    benefitCount: 0,
    checkoutMemberInviteVisible: false, checkoutEnrollBusy: false, checkoutEnrollMessage: '', invitePoints: 0, menuInviteAvailable: false, inviteRedemption: '', redemptionMinorPerPoint: 0, inviteSource: 'checkout',
    membershipStatus: 'unknown',
    membershipTerms: null,
    wechatNotificationPromptOptions: [],
    wechatOrderSelectionPromptOptions: [],
  },

  onLoad() { this.ensureTableRequestGuard() },
  releaseStaffAdoption() {
    if (!this.staffAdoption) return
    this.staffAdoption=null
    this.setData({busy:false})
  },
  expireStaffPoints(id,message=ASSISTED_EXPIRED) {
    if(currentVisitRecord(ASSISTED_CONFIRM_KEY)?.id===id)wx.removeStorageSync(ASSISTED_CONFIRM_KEY)
    this.lastStaffProposal=null
    this.setData({assistedPointsProposal:null,error:message})
  },
  hideReviewedStaffQuote(quoteId) {
    if(!quoteId || this.data.couponQuote?.id!==quoteId || this.assistedQuoteId!==quoteId)return
    this.assistedQuoteId=null
    this.invalidateCheckoutCoupons(false,false)
    this.couponPickerBefore=null
    this.setData({checkoutConfirmVisible:false,couponPickerOpen:false,couponEntryOpen:false})
  },
  clearStaffPointsView() {
    clearTimeout(this.staffPointsTimer)
    this.staffPointsRead=null
    this.releaseStaffAdoption()
    if(this.data.assistedPointsProposal)this.setData({assistedPointsProposal:null})
  },
  syncStaffPointsOwner() {
    const owner=currentStaffPointsOwner()
    if (this.staffPointsOwner && owner!==this.staffPointsOwner) {
      this.clearStaffPointsView()
      this.assistedQuoteId=null
      this.invalidateCheckoutCoupons(true,false)
      this.setData({checkoutConfirmVisible:false,tabPoints:[],tabPointsError:''})
      this.tabPointsRead=null
    }
    this.staffPointsOwner=owner
    return owner
  },
  async readStaffPoints(event){
    const owner=this.syncStaffPointsOwner()
    if (event) void this.readTabPoints(event)
    if (this.data.connectionState!=='active' || this.staffPointsOffline)return
    const guard=this.currentTableRequest()
    if(this.staffAdoption && this.staffAdoption.guard===guard)return
    clearTimeout(this.staffPointsTimer)
    const read=this.staffPointsRead={}
    const current=()=>this.staffPointsRead===read && this.isCurrentTableRequest(guard) && owner===currentStaffPointsOwner()
    let saved=currentVisitRecord(ASSISTED_CONFIRM_KEY)
    if(saved?.quoteId && this.data.orderReady && (saved.generation!==this.data.cartGeneration || saved.version!==this.data.cartVersion)){
      wx.removeStorageSync(ASSISTED_CONFIRM_KEY)
      saved=null
    }
    const recovery=saved && {id:saved.id,recovery:true}
    const visit=tableSessionCacheScope()
    const last=this.lastStaffProposal
    const known=last && last.visit===visit && last.owner===owner ? last : null
    const schedule=(delay)=>{this.staffPointsTimer=setTimeout(()=>{if(current())void this.readStaffPoints()},delay)}
    try{
      const proposal=await getAssistedPointsProposal(saved,current)
      if(!current())return
      if(saved?.quoteId && currentVisitRecord(ASSISTED_CONFIRM_KEY)?.quoteId!==saved.quoteId)return
      if(saved?.quoteId && proposal && proposal.id!==saved.id){
        this.hideReviewedStaffQuote(saved.quoteId)
        this.expireStaffPoints(saved.id,ASSISTED_REPLACED)
      }
      if(!proposal && !recovery && known){this.expireStaffPoints(known.id);return}
      if(proposal){
        if(staffCartRevision(proposal,this.data.cartGeneration,this.data.cartVersion)>0){
          const refreshed=await this.refreshSharedCart(true,guard)
          if(!current())return
          if(!refreshed || staffCartRevision(proposal,this.data.cartGeneration,this.data.cartVersion)>0){
            this.setData({assistedPointsProposal:null,error:ASSISTED_VERIFY})
            schedule(5000)
            return
          }
        }
        if(staffCartRevision(proposal,this.data.cartGeneration,this.data.cartVersion)<0){
          this.expireStaffPoints(proposal.id,ASSISTED_CART_CHANGED)
          return
        }
        this.lastStaffProposal={id:proposal.id,visit,owner,expiresAt:parseInstant(proposal.expires_at)}
        const remaining=this.lastStaffProposal.expiresAt-Date.now()
        schedule(Number.isFinite(remaining) ? Math.max(1000,Math.min(600000,remaining+50)) : 15000)
      }
      const reviewingSavedQuote=saved?.quoteId && this.data.checkoutConfirmVisible && this.data.couponQuote?.id===saved.quoteId
      if(reviewingSavedQuote)schedule(5000)
      this.setData({assistedPointsProposal:proposal || (reviewingSavedQuote ? null : recovery) || null,
        ...(proposal && [ASSISTED_EXPIRED,ASSISTED_CART_CHANGED,ASSISTED_VERIFY].includes(this.data.error) ? {error:''} : {})})
      if(event && !proposal && !recovery)(this.dialogs || wx).showToast({title:'本桌暂无待确认代点单',icon:'none'})
    }catch(e){
      if(!current())return
      if(e.code==='ASSISTED_POINTS_REPLACED'){
        this.hideReviewedStaffQuote(saved?.quoteId)
        this.expireStaffPoints(saved?.id,ASSISTED_REPLACED)
        return
      }
      if(e.code==='ASSISTED_PROPOSAL_UNAVAILABLE'){this.expireStaffPoints(saved?.id);return}
      if(known && !saved && known.expiresAt<=Date.now()){this.expireStaffPoints(known.id);return}
      if(known || saved){
        this.hideReviewedStaffQuote(saved?.quoteId)
        this.setData({assistedPointsProposal:null,error:ASSISTED_VERIFY})
        schedule(15000)
      }
      if(event)this.setData({error:customerErrorMessage(e,'暂时无法查看这笔代点单，请联系服务员')})
    }
  },
  async adoptStaffPoints(){
    const owner=this.syncStaffPointsOwner()
    const proposal=this.data.assistedPointsProposal,guard=this.currentTableRequest()
    if(!proposal||this.staffPointsOffline||this.data.busy||this.data.checkoutLocked)return
    if(!this.isCurrentTableRequest(guard))return this.refreshRescannedCart(guard)
    if(!this.data.orderReady)return
    clearTimeout(this.staffPointsTimer)
    const operation=this.staffAdoption={guard}
    this.staffPointsRead=null
    this.setData({busy:true,error:''})
    try{
      const saved=currentVisitRecord(ASSISTED_CONFIRM_KEY)
      if(proposal.recovery && (!saved || saved.id!==proposal.id || Date.now()-saved.createdAt>23*3600000)){
        if(saved?.id===proposal.id)wx.removeStorageSync(ASSISTED_CONFIRM_KEY)
        this.setData({assistedPointsProposal:null,error:'原积分申请已过期，请服务员重新发起。'})
        return
      }
      if(!proposal.recovery && !Number.isFinite(parseInstant(proposal.expires_at))){
        // Legacy responses omit expiry. Read the current proposal before creating any confirmation intent.
        const fresh=await getAssistedPointsProposal()
        if(this.staffAdoption!==operation || this.staffPointsOffline || owner!==currentStaffPointsOwner() || !this.isCurrentTableRequest(guard))return
        if(fresh?.id!==proposal.id){this.expireStaffPoints(proposal.id);return}
        if(staffCartRevision(fresh,this.data.cartGeneration,this.data.cartVersion)!==0){
          this.expireStaffPoints(proposal.id,ASSISTED_CART_CHANGED);return
        }
      }else if(!proposal.recovery && parseInstant(proposal.expires_at)<=Date.now()){
        this.expireStaffPoints(proposal.id);return
      }
      const key=(saved?.id===proposal.id && saved.requestKey) ||
        pendingGuestCommandKey('adopt-assisted-points',{id:proposal.id}) || 'assisted-points-'+proposal.id
      if(saved?.requestKey!==key)saveVisitRecord(ASSISTED_CONFIRM_KEY,proposal.id,{requestKey:key})
      const result=await adoptAssistedPointsProposal(proposal.id,key)
      if(this.staffAdoption!==operation || owner!==currentStaffPointsOwner() || !this.isCurrentTableRequest(guard) || currentVisitRecord(ASSISTED_CONFIRM_KEY)?.id!==proposal.id)return
      if(this.updateCart(sharedCartView(result.cart,this.data.products),result.cart)===false){
        wx.removeStorageSync(ASSISTED_CONFIRM_KEY)
        this.setData({assistedPointsProposal:null,error:'本桌购物车已变化，请服务员重新核对后发起用分。'})
        return
      }
      if(!result.quote.current || !(parseInstant(result.quote.expiresAt)>Date.now())){
        wx.removeStorageSync(ASSISTED_CONFIRM_KEY)
        this.setData({assistedPointsProposal:null,error:'原积分报价已过期，请服务员重新核对后发起用分。'})
        return
      }
      wx.setStorageSync(ASSISTED_CONFIRM_KEY,{...currentVisitRecord(ASSISTED_CONFIRM_KEY),quoteId:result.quote.id,
        generation:result.quote.generation,version:result.quote.version})
      this.lastStaffProposal=null
      this.assistedQuoteId=result.quote.id
      this.staffPointsTimer=setTimeout(()=>{if(owner===currentStaffPointsOwner() && this.isCurrentTableRequest(guard))void this.readStaffPoints()},5000)
      this.checkoutLineNotes={...this.checkoutLineNotes,...result.notes}
      this.setData({assistedPointsProposal:null,checkoutConfirmVisible:true,pointsPickerOpen:true,pointsInput:String(result.quote.pointsUsed),
        couponSelections:[],couponQuote:result.quote,couponQuoteTotal:money(result.quote.payableMinor),couponNeedsReview:false})
    }catch(e){
      if(this.staffAdoption!==operation || owner!==currentStaffPointsOwner() || !this.isCurrentTableRequest(guard))return
      if(e.code==='ASSISTED_PROPOSAL_UNAVAILABLE')this.expireStaffPoints(proposal.id)
      else if(e.code==='ASSISTED_CART_CHANGED')this.expireStaffPoints(proposal.id,ASSISTED_CART_CHANGED)
      else {
        this.setData({assistedPointsProposal:null,error:customerErrorMessage(e,'请联网后重新核对这笔代点单')})
        this.staffPointsTimer=setTimeout(()=>{if(owner===currentStaffPointsOwner() && this.isCurrentTableRequest(guard))void this.readStaffPoints()},15000)
      }
    }
    finally{
      if(this.staffAdoption===operation)this.releaseStaffAdoption()
    }
  },
  async loadTableTicketOffers() {
    const generation = this.ticketReadGeneration = (this.ticketReadGeneration || 0) + 1
    let rows = []
    let ticketReadError = false
    this.setData({ ticketReading: true })
    try {
      const offers = await getTableTicketOffers()
      rows = offers.map(offer => ({
        id: offer.id, name: offer.name, title: offer.title, areaName: offer.areaName,
        showArea: Boolean(offer.areaName && !(offer.name || '').includes(offer.areaName)),
        categoryCode: offer.categoryCode, categoryName: offer.categoryName, categorySortOrder: offer.categorySortOrder,
        categoryParentCode: offer.categoryParentCode, categoryParentName: offer.categoryParentName, topCategorySortOrder: offer.topCategorySortOrder,
        categoryButtonLabels: offer.categoryButtonLabels, categoryParentButtonLabels: offer.categoryParentButtonLabels,
        cover: offer.coverUrl ? publicImageUrl(offer.coverUrl, 'menu') : '',
        price: money(offer.priceMinor), giftPoints: offer.giftPoints, day: beijingDate(offer.startsAt),
        time: dateTime(offer.startsAt), endTime: dateTime(offer.endsAt),
        saleText: offer.saleState === 'upcoming' ? '待开售' : offer.saleState === 'ended' ? '已停售' : offer.remaining === 0 ? '公共余量已售完' : '',
      }))
    } catch { ticketReadError = true }
    if (generation !== this.ticketReadGeneration) return
    this.ticketMenuRows = rows
    const ticketDays = [...new Set(rows.map(ticket => ticket.day))]
    this.setData({
      ticketReadError, ticketReading: false, ticketDays, ticketDay: ticketDays.includes(this.data.ticketDay) ? this.data.ticketDay : '',
      ...menuCategoryState(this.data.products, this.data.selectedCategory, this.data.selectedSubcategory, !this.data.browseOnly, rows, this.data, ticketReadError),
    }, () => this.applyFilters())
  },
  chooseTicketDay(event) {
    this.setData({ticketDay: event.currentTarget.dataset.day}, () => this.applyFilters())
  },
  ticketCoverFailed(event) {
    const {id, cover} = event.currentTarget.dataset
    this.ticketMenuRows = (this.ticketMenuRows || []).map(ticket =>
      ticket.id === id && ticket.cover === cover ? {...ticket, cover: ''} : ticket)
    this.applyFilters()
  },
  async readTabPoints(event){
    const owner=this.syncStaffPointsOwner()
    const read = this.tabPointsRead = {}
    try {
      const rows = await getTabPoints()
      if (this.tabPointsRead === read && owner===currentStaffPointsOwner()) this.setData({ tabPoints: Array.isArray(rows) ? rows : [], tabPointsError: '' })
    } catch {
      if (this.tabPointsRead === read && owner===currentStaffPointsOwner()) this.setData({ tabPoints: [], tabPointsError: event ? '暂时无法读取，请重试' : '' })
    }
  },
  async confirmOldTab(event){
    const owner=this.syncStaffPointsOwner()
    if(this.data.busy)return
    const id=event.currentTarget.dataset.id,row=(this.data.tabPoints||[]).find(r=>r.id===id)
    if(!row)return
    this.setData({busy:true})
    const answer=await new Promise(resolve=>(this.dialogs || wx).showModal({title:'确认原挂桌单用分',content:'使用 '+row.points+' 分结算原单，抵分后菜款 ¥'+((row.dueMinor-row.points*100)/100).toFixed(2)+'。已授权共享的本桌预收余额会优先结算剩余菜款。',success:resolve,fail:()=>resolve({confirm:false})}))
    if(!answer.confirm || owner!==currentStaffPointsOwner() || !(this.data.tabPoints||[]).some(item=>item.id===id)){this.setData({busy:false});return}
    try{await confirmTabPoints(id);if(owner!==currentStaffPointsOwner())return;await this.readTabPoints();if(owner!==currentStaffPointsOwner())return;(this.dialogs || wx).showToast({title:'已记入原单'})}catch(e){this.setData({error:customerErrorMessage(e,'请联系服务员核对这笔餐单的积分抵扣结果')})}finally{this.setData({busy:false})}
  },
  showTableTransfer(message) {
    this.invalidateTableRequests()
    this.stopSharedCartPolling()
    this.stopServicePolling()
    this.stopMenuWindowRefresh()
    this.stopWaitingPoll()
    this.stopShakeRecommendation()
    this.finishQuantityReview(false)
    this.setData({ connectionState: 'transferred', connectionMessage: message, loading: false,
      firstPageAddReady: false, orderReady: false, paymentStateReady: false, checkoutIdentityHelp: false, cartExpanded: false, checkoutConfirmVisible: false,
      recommendationQuestionVisible: false, menuUpdatePending: false, detailProduct: null, checkoutMemberInviteVisible: false, error: '', success: '' })
  },
  onTableRescan() {
    const request = this.currentTableRequest()
    if (!request || this.isCurrentTableRequest(request)) return
    const reload = this.refreshRescannedCart(request)
    this.scanReload = { request: this.currentTableRequest(), reload }
    return reload.finally(() => {
      if (this.scanReload?.reload === reload) this.scanReload = null
    })
  },
  async onShow() {
    if (!this.stopMemberObserver) this.stopMemberObserver=observeMemberIdentity(()=>this.syncStaffPointsOwner())
    this.syncStaffPointsOwner()
    this.observeMenuImageNetwork()
    if (typeof getApp === 'function') getApp()?.language?.show(this)
    if (this.stopTransferObserver) this.stopTransferObserver()
    this.stopTransferObserver = observeTransfers(message => this.showTableTransfer(message))
    const preparing = this.scanReload?.request && this.scanReload.request === this.currentTableRequest()
      && this.scanReload.request.scanNonce === getTableSession().scanNonce ? this.scanReload.reload : this.preparePage()
    void this.readTabPoints()
    void this.loadTableTicketOffers()
    if (typeof this.getTabBar === 'function') { const bar = this.getTabBar(); if (bar && bar.refresh) bar.refresh('/pages/order/index') }
    enablePublicShareMenu()
    await preparing
    if (this.data.connectionState === 'transferred') return
    void this.readStaffPoints()
    this.restoreIssuedCouponAttempt()
    const couponEntry = wx.getStorageSync('mbox.issued-coupon-entry-request.v1')
    if (couponEntry && couponEntry !== true && couponEntry.owner !== commandIdentityScope()) wx.removeStorageSync('mbox.issued-coupon-entry-request.v1')
    else if (couponEntry) {
      if (this.data.orderReady && this.data.connectionState === 'active') { if (await this.openIssuedCouponEntry(couponEntry.benefitId)) wx.removeStorageSync('mbox.issued-coupon-entry-request.v1') }
      else this.setData({ error: '请先扫码确认桌台，再使用已有兑换券。' })
    }
    const resume = this.membershipDocumentReturn
    this.membershipDocumentReturn = null
    const request = this.currentTableRequest()
    if (resume && request && request.scope === resume.scope && this.isCurrentTableRequest(request)) {
      await this.loadOrderExtra('membership',request)
      if (this.isCurrentTableRequest(request)) {
        if (resume.source === 'menu') {
          this.maybeInviteCheckoutMember(request, 'menu', true)
        } else if (resume.productId) {
          if (this.data.detailProduct && this.data.detailProduct.productId === resume.productId) {
            this.maybeInviteCheckoutMember(request, 'product', true)
          }
        } else if (!this.maybeInviteCheckoutMember(request, 'checkout', true)) {
          await this.openCheckout()
        }
      }
    }
  },

  onShareAppMessage() {
    return publicSharePayload({
      title: 'M-BOX 今晚菜单 · 先看今晚，再决定怎么喝',
      // Do not share the currently scanned table, cart or payment state.
      path: '/pages/order/index',
    })
  },

  onShareTimeline() {
    return publicTimelinePayload({
      title: 'M-BOX 今晚菜单 · 先看今晚，再决定怎么喝',
      path: '/pages/order/index',
    })
  },
  onHide() {
    if(this.assistedQuoteId && this.data.couponQuote?.id===this.assistedQuoteId)this.setData({checkoutConfirmVisible:false})
    if(this.stopMemberObserver){this.stopMemberObserver();this.stopMemberObserver=null}
    this.clearStaffPointsView()
    this.stopMenuImageNetwork()
    this.tabPointsRead = null
    this.setData({ firstPageAddReady: false, tabPoints: [], tabPointsError: '' })
    if (this.stopTransferObserver) this.stopTransferObserver()
    this.ticketReadGeneration = (this.ticketReadGeneration || 0) + 1
    this.selectionNotificationPending = null
    this.setData({ checkoutMemberInviteVisible: false, membershipStatus: 'unknown' })
    this.invalidateCheckoutCoupons(true, this.data.couponSelections.length > 0 || !!this.data.pointsInput || this.data.couponNeedsReview || !!(this.data.couponQuote && this.data.couponQuote.sourceType === 'channel_quote'))
    this.invalidateTableRequests()
    this.stopMenuWindowRefresh(); this.stopWaitingPoll(); this.stopSharedCartPolling(); this.stopServicePolling(); this.stopShakeRecommendation()
  },
  onUnload() {
    if(this.stopMemberObserver){this.stopMemberObserver();this.stopMemberObserver=null}
    this.clearStaffPointsView()
    this.stopMenuImageNetwork()
    this.tabPointsRead = null
    if (this.stopTransferObserver) this.stopTransferObserver()
    this.ticketReadGeneration = (this.ticketReadGeneration || 0) + 1
    this.invalidateCheckoutCoupons(true, false)
    this.invalidateTableRequests()
    this.stopMenuWindowRefresh(); this.stopWaitingPoll(); this.stopSharedCartPolling(); this.stopServicePolling(); this.stopShakeRecommendation()
  },

  ensureTableRequestGuard() {
    if (!this.tableRequestGuard) {
      this.tableRequestGuard = createTableRequestGuard(() => tableRequestScope(getTableSession()))
    }
    return this.tableRequestGuard
  },

  beginTableRequest(session) {
    this.clearStaffPointsView()
    this.syncStaffPointsOwner()
    this.finishQuantityReview(false)
    const current = session || getTableSession()
    const scope = tableRequestScope(current)
    if (this.prepaymentConsentScope !== scope) { this.prepaymentConsentScope = scope; this.setData({ prepaymentConsent: false, prepaymentAmount: '', prepaymentBusy: false }) }
    const request = this.ensureTableRequestGuard().begin(scope)
    request.scanNonce = current.scanNonce
    return request
  },
  rebaseTableRequest(request) {
    const session = getTableSession()
    if (request.scanNonce !== session.scanNonce) return false
    const rebased = this.ensureTableRequestGuard().rebase(request, tableRequestScope(session))
    if (rebased) this.visibleTableScope = request.scope
    return rebased
  },
  currentTableRequest() { return this.ensureTableRequestGuard().current() },
  isCurrentTableRequest(request) {
    return this.ensureTableRequestGuard().isCurrent(request) && request.scanNonce === getTableSession().scanNonce
  },
  invalidateTableRequests() {
    clearTimeout(this.performanceTimer)
    this.finishQuantityReview(false)
    this.ensureTableRequestGuard().invalidate()
  },

  stopWaitingPoll() {
    if (this.waitingTimer) clearTimeout(this.waitingTimer)
    this.waitingTimer = null
  },

  scheduleWaitingPoll(request) {
    this.stopWaitingPoll()
    this.waitingTimer = setTimeout(() => {
      if (request && !this.isCurrentTableRequest(request)) return
      this.preparePage(true)
    }, 6000)
  },

  stopSharedCartPolling() {
    if (this.sharedCartTimer) clearTimeout(this.sharedCartTimer)
    this.sharedCartTimer = null
    this.sharedCartPollFailures = 0
  },

  stopServicePolling() {
    if (this.serviceTimer) clearTimeout(this.serviceTimer)
    this.serviceTimer = null
  },

  scheduleServicePoll(request) {
    this.stopServicePolling()
    const expected = request || this.currentTableRequest()
    if (!expected || !this.isCurrentTableRequest(expected) || this.data.connectionState !== 'active') return
    this.serviceTimer = setTimeout(async () => {
      this.serviceTimer = null
      if (!this.isCurrentTableRequest(expected)) return
      await this.refreshServiceSummary(true, expected)
      if (this.isCurrentTableRequest(expected)) this.scheduleServicePoll(expected)
    }, this.data.serviceSummary.hasActiveTask ? 6000 : 15000)
  },

  startServicePolling(request) { this.scheduleServicePoll(request) },

  stopShakeRecommendation() {
    if (this.shakeFallbackTimer) clearTimeout(this.shakeFallbackTimer)
    this.shakeFallbackTimer = null
    if (this.shakeListener && wx.offAccelerometerChange) wx.offAccelerometerChange(this.shakeListener)
    this.shakeListener = null
    if (wx.stopAccelerometer) wx.stopAccelerometer({ fail: () => {} })
    if (this.data.shakeArmed) this.setData({ shakeArmed: false })
  },

  startSharedCartPolling(request) {
    this.stopSharedCartPolling()
    this.scheduleSharedCartPoll(5000, request)
  },

  scheduleSharedCartPoll(delay, request) {
    const expected = request || this.currentTableRequest()
    if (!expected || !this.isCurrentTableRequest(expected)
      || this.data.connectionState !== 'active') return
    this.sharedCartTimer = setTimeout(async () => {
      this.sharedCartTimer = null
      if (!this.isCurrentTableRequest(expected)) return
      if (this.data.checkoutLocked) return this.scheduleSharedCartPoll(5000, expected)
      const synchronized = await this.refreshSharedCart(true, expected)
      if (!this.isCurrentTableRequest(expected)) return
      this.sharedCartPollFailures = synchronized ? 0 : (this.sharedCartPollFailures || 0) + 1
      const nextDelay = Math.min(60000, 5000 * (2 ** Math.min(this.sharedCartPollFailures, 4)))
      this.scheduleSharedCartPoll(nextDelay, expected)
    }, delay)
  },

  async timeOrderRead(stage, request, read) {
    const startedAt = Date.now()
    let success = false
    try {
      const result = await read()
      success = true
      return result
    } finally {
      // A verified scan changes the stored table scope before preparePage rebases it.
      if (request === this.currentTableRequest()) this.recordOrderTiming(stage, startedAt, success)
    }
  },
  recordOrderTiming(stage, startedAt, success) {
    if (!['table_session', 'menu_read', 'cart_read', 'menu', 'ready', 'add', 'submit', 'first_screen_image', 'find_order', 'first_add_ready', 'image_recovered', 'image_missing'].includes(stage)) return
    if (!Number.isFinite(startedAt)) return
    if (!this.orderPerformance) this.orderPerformance = {}
    const rows = this.orderPerformance[stage] || (this.orderPerformance[stage] = [])
    rows.push({ durationMs: Math.max(0, Date.now() - startedAt), success: success !== false })
    if (rows.length > 60) rows.shift()
    if (typeof wx.getNetworkType === 'function' && ['menu','first_add_ready','add','submit','find_order','first_screen_image','image_recovered','image_missing'].includes(stage)) {
      require('../../utils/order-samples').record(stage, rows[rows.length-1].durationMs, success !== false)
    }
  },
  recordFirstAddReady() {
    if (this.firstAddReadyMeasured || !this.data.products.some(item => item.available)) return
    this.firstAddReadyMeasured = true
    this.recordOrderTiming('first_add_ready', this.orderLoadStartedAt, true)
  },
  getOrderPerformance() {
    // Count stalled first-screen images once when diagnostics are requested.
    if (this.firstScreenImages && Date.now() - this.menuDisplayStartedAt >= 15000) {
      this.firstScreenImages.forEach(() => this.recordOrderTiming('first_screen_image', this.menuDisplayStartedAt, false))
      this.firstScreenImages.clear()
    }
    const result = {}
    Object.keys(this.orderPerformance || {}).forEach(stage => {
      const rows = this.orderPerformance[stage]
      const durations = rows.filter(row => row.success).map(row => row.durationMs).sort((a,b) => a-b)
      result[stage] = { count: rows.length, failures: rows.filter(row => !row.success).length,
        failureRate: rows.filter(row => !row.success).length / rows.length,
        medianMs: durations.length ? durations[Math.ceil(durations.length * 0.5)-1] : null,
        p95Ms: durations.length ? durations[Math.ceil(durations.length * 0.95)-1] : null }
    })
    return result
  },
  recordFirstScreenImage(event) {
    const data = event.currentTarget.dataset
    if (Number(data.loadGeneration) === this.data.menuImageGeneration && event.type === 'load' && this.imageFallbackIds?.delete(data.id)) this.recordOrderTiming('image_recovered', Date.now(), true)
    if (Number(data.loadGeneration) !== this.data.menuImageGeneration
      || !this.firstScreenImages || !this.firstScreenImages.has(data.id)) return
    this.firstScreenImages.delete(data.id)
    this.recordOrderTiming('first_screen_image', this.menuDisplayStartedAt, event.type !== 'error')
  },
  rememberTableMenu(products, request, updatedAt) {
    if (request && this.isCurrentTableRequest(request)) {
      this.lastCompleteTableMenu = {scope: request.scope, owner: commandIdentityScope(), products, updatedAt}
    }
  },

  // Neither template binds products. Keep the full catalogue in the logic
  // layer for detail, translation and cart lookups. Only visibleProducts
  // should cross the rendering bridge, including thumbnail repairs.
  setMenuCatalog(products) {
    this.data.products = products
  },

  showMenuBeforeCart(menu, request, partial = false) {
    if (request && !this.isCurrentTableRequest(request)) return
    const firstDisplay = !this.data.menuLoadingMore
    const products = menuProducts(menu, firstDisplay ? null : this.data.products, true)
    if (firstDisplay) this.menuDisplayStartedAt = Date.now()
    const updatedAt = dateTime(new Date().toISOString())
    if (!partial) this.rememberTableMenu(products, request, updatedAt)
    this.setMenuCatalog(products)
    this.setData({ loading: false, browseOnly: false, menuLoadingMore: partial, menuUpdatePending: false, menuUpdatedAt: updatedAt,
      menuImageGeneration: firstDisplay ? this.data.menuImageGeneration + 1 : this.data.menuImageGeneration,
      ...menuCategoryState(products, this.data.selectedCategory, this.data.selectedSubcategory, true, this.ticketMenuRows, this.data) })
    this.applyFilters(() => {
      if (firstDisplay && (!request || this.isCurrentTableRequest(request))) this.recordOrderTiming('menu', this.orderLoadStartedAt, true)
    })
    if (firstDisplay) this.firstScreenImages = new Set(this.data.visibleProducts.slice(0,4).filter(item => item.listImageUrl || item.imageUrl).map(item => item.productId))
  },

  stopMenuWindowRefresh() {
    if (this.menuWindowTimer) clearTimeout(this.menuWindowTimer)
    this.menuWindowTimer = null
  },
  startMenuWindowRefresh(request) {
    this.stopMenuWindowRefresh()
    if (!request || !this.isCurrentTableRequest(request)) return
    // Configured boundaries are whole store-local minutes. Refresh without
    // restarting the page or changing the customer's cart/selection.
    this.menuWindowTimer = setTimeout(async () => {
      this.menuWindowTimer = null
      if (!this.isCurrentTableRequest(request)) return
      await this.refreshMenuWindow(request)
      if (this.isCurrentTableRequest(request)) this.startMenuWindowRefresh(request)
    }, 60000 - Date.now() % 60000 + 50 + Math.floor(Math.random() * 1800))
    if (this.menuWindowTimer && typeof this.menuWindowTimer.unref === 'function') this.menuWindowTimer.unref()
  },

  menuSnapshotOptions(request, browse, refresh = false) {
    const readVersion = this.menuWindowReadVersion
    const owner = commandIdentityScope(), key = JSON.stringify([request?.scope, request?.scanNonce, owner, browse])
    // A same-visit return can validate completed pages in one round trip.
    // Never display or enable cached products before server validation.
    const saved = this.menuSnapshot?.key === key ? this.menuSnapshot.value : null
    const previous = refresh || saved?.digests?.length > 1 ? saved : null
    return {previous,
      onSnapshot:value => {
        if (this.isCurrentTableRequest(request) && owner === commandIdentityScope() && this.menuWindowReadVersion === readVersion) this.menuSnapshot = {key,value}
      }}
  },
  async refreshMenuWindow(request) {
    if (!request || !this.isCurrentTableRequest(request)) return false
    const owner = commandIdentityScope()
    const readVersion = (this.menuWindowReadVersion || 0) + 1
    this.menuWindowReadVersion = readVersion
    void this.loadTableTicketOffers()
    try {
      let unchanged = false
      const options = {...this.menuSnapshotOptions(request,this.data.browseOnly,true), onUnchanged:() => {unchanged = true}}
      const menu = await (this.data.browseOnly ? getPublicMenu(options) : getMenu(options))
      if (!this.isCurrentTableRequest(request) || this.menuWindowReadVersion !== readVersion || owner !== commandIdentityScope()) return false
      if (unchanged) {
        if (this.data.menuUpdatePending) this.setData({menuUpdatePending:false})
        return true
      }
      const products = menuProducts(menu, null, !this.data.browseOnly)
      const updatedAt = dateTime(new Date().toISOString())
      if (!this.data.browseOnly) this.rememberTableMenu(products, request, updatedAt)
      const detail = this.data.detailProduct
      if (detail && !detail.issuedCouponBenefitId && !sameOrderTerms(
        this.data.products.find(item => item.productId === detail.productId),
        products.find(item => item.productId === detail.productId),
      )) {
        this.closeProductDetail()
        ;(this.dialogs || wx).showToast({title:'菜品信息已更新，请重新查看', icon:'none'})
      }
      const recommendations = menuRecommendations(this.data.recommendations, products)
      this.setMenuCatalog(products)
      this.setData({ recommendations, menuUpdatePending: false, menuUpdatedAt: updatedAt, ...menuCategoryState(products, this.data.selectedCategory, this.data.selectedSubcategory, !this.data.browseOnly, this.ticketMenuRows, this.data) })
      this.applyFilters()
      if (!this.data.browseOnly) await this.refreshSharedCart(true, request)
      return true
    } catch (_error) {
      if (this.isCurrentTableRequest(request) && this.menuWindowReadVersion === readVersion && owner === commandIdentityScope()) this.setData({ menuUpdatePending: true })
      return false
    }
  },

  async retryMenuWindow() {
    if (this.data.menuUpdateBusy) return
    const request = this.currentTableRequest()
    if (!this.isCurrentTableRequest(request)) return
    this.setData({ menuUpdateBusy: true })
    try { await this.refreshMenuWindow(request) }
    finally { if (this.isCurrentTableRequest(request)) this.setData({ menuUpdateBusy: false }) }
  },

  async preparePage(silent) {
    this.lookupInFlight = null
    this.setData({lookupChecking:false,lookupText:'',lookupMissing:false,lookupOrder:null,helpRequested:false,helpSending:false})
    this.stopMenuWindowRefresh()
    this.stopWaitingPoll()
    this.stopSharedCartPolling()
    this.stopServicePolling()
    const session = getTableSession()
    const transfer = currentTransfer(session)
    if (transfer) return this.showTableTransfer(transfer)
    const request = this.beginTableRequest(session)
    this.firstAddReadyMeasured = false
    this.imageFallbackIds = new Set()
    this.orderLoadStartedAt = Date.now()
    this.setData({ menuLoadingMore: false, menuUpdateBusy: false, firstPageAddReady: false, orderReady: false, paymentStateReady: false, membershipStatus: 'unknown', checkoutMemberInviteVisible: false, menuInviteAvailable: false, membershipTerms: null })
    const scopeChanged = this.visibleTableScope !== request.scope || this.visibleScanNonce !== request.scanNonce
    this.visibleScanNonce = request.scanNonce
    const retainedCartScope = !scopeChanged && session.cartScope
      && this.data.connectionState === 'active' && this.cartSnapshotScope === tableSessionCacheScope()
    this.visibleTableScope = request.scope
    this.cartRecovery = null
    if (scopeChanged || (this.lastCompleteTableMenu && this.lastCompleteTableMenu.owner !== commandIdentityScope())) {
      this.lastCompleteTableMenu = null
      if (this.data.products.length) {
        this.setMenuCatalog([])
        this.setData({visibleProducts: [], detailProduct: null})
      }
    }
    if (scopeChanged) {
      this.invalidateCheckoutCoupons(true, this.data.couponNeedsReview || this.data.couponSelections.length > 0 || !!this.data.pointsInput || !!this.data.couponQuote)
      this.setData({ menuUpdatePending: false, menuUpdateBusy: false, menuUpdatedAt: '' })
      this.checkoutOperation = null
      this.recommendationOperation = null
      this.stopShakeRecommendation()
      this.initialRecommendationRequested = false
      this.recommendationFeatureDisabled = false
      this.setData({
        busy: false, assistedPointsProposal: null, recommendationBusy: false, checkoutUpgradeNeedsRefresh: false,
        cartSyncing: false, cartUpdatingProductId: '', clearingCart: false, quickServiceBusy: '',
        checkoutLocked: false, pendingPayment: null, paymentResult: null, cart: [], cartVersion: 0, cartGeneration: 0,
        cartTotal: '¥0.00', cartTotalCompact: '¥0', cartCount: 0, cartQuantityByProduct: {}, cartExpanded: false, checkoutConfirmVisible: false, couponEntryOpen: false, issuedCouponPending: null, cartWritesFrozen: false,
        detailProduct: null,
        detailEditUnitIndex: -1,
        recommendations: [], recommendationPublicId: '', recommendationAttribution: null, recommendationEmpty: false, recommendationError: '', performance: null, performanceError: '', tableToolsExpanded: false, lineupExpanded: false,
        recommendationConfiguration: EMPTY_RECOMMENDATION_CONFIGURATION, recommendationQuestionVisible: false, recommendationQuestionIndex: 0, recommendationQuestion: null, recommendationAnswers: {},
      })
    }
    if (!silent) this.setData({ loading: true, error: '', success: '' })
    const recommendationScopeKey = `${session.tableToken || ''}:${session.tableCode || ''}`
    if (this.recommendationScopeKey !== recommendationScopeKey) {
      this.recommendationScopeKey = recommendationScopeKey
      this.initialRecommendationRequested = false
      this.recommendationFeatureDisabled = false
      this.setData({ recommendations: [], recommendationPublicId: '', recommendationAttribution: null, recommendationEmpty: false, recommendationError: '', recommendationConfiguration: EMPTY_RECOMMENDATION_CONFIGURATION, recommendationQuestionVisible: false, recommendationQuestionIndex: 0, recommendationQuestion: null, recommendationAnswers: {} })
    }
    const config = getRuntimeConfig()
    if (!session.tableToken && !session.tableCode && !config.isDevelopment) {
      await this.loadBrowseData('', undefined, request)
      return
    }
    let tableConfirmed = false
    try {
      const result = await this.timeOrderRead('table_session', request, getGuestSession)
      // A fixed QR is resolved to cartScope only by the verified session
      // response. Rebase this live request, but never revive an older scan.
      if (!this.rebaseTableRequest(request)) return
      if (!this.isCurrentTableRequest(request)) return
      const connected = result.data || {}
      if (connected.status === 'waiting_for_table') {
        const waitingView = {
          connectionState: 'waiting',
          connectionMessage: '请联系服务人员开台。开台后可直接下单。',
          table: connected.table || null,
        }
        if (this.data.browseCatalogLoaded) this.setData(Object.assign({ loading: false }, waitingView))
        else await this.loadBrowseData('', waitingView, request)
        if (this.isCurrentTableRequest(request)) this.scheduleWaitingPoll(request)
        return
      }
      if (!['active', 'already_active'].includes(connected.status)) {
        this.setData({ loading: false, connectionState: 'needs_scan', table: null })
        return
      }
      if (Number(connected.cartProtocolVersion) !== 2) {
        await this.loadBrowseData('', {
          connectionState: 'upgrade_required',
          connectionMessage: '本桌正在完成旧版点单。为避免两套购物车混用，请在结台后重新扫码。',
          table: connected.table || null,
        }, request)
        return
      }
      this.setData({
        connectionState: 'active',
        ...(scopeChanged || this.data.browseOnly
          ? {selectedCategory: 'all', selectedSubcategory: 'all', searchText: '', menuScrollTarget: ''} : {}),
        table: connected.table || null,
        // 只采用已发布的顾客展示名；没有时由权威服务任务决定中性状态，
        // 不把“已分配服务人员”伪装成“正在处理”。
        serviceStaffName: publicServiceName(connected.primaryServiceName),
      })
      tableConfirmed = true
      const confirmedScope = tableSessionCacheScope()
      ;[PENDING_PAYMENT_KEY, PENDING_GUEST_PAYMENT_ABANDONMENT_KEY, CHECKOUT_ATTEMPT_KEY].forEach(key => {
        const stored = wx.getStorageSync(key)
        if (stored && stored.tableScope !== confirmedScope) wx.removeStorageSync(key)
      })
      const found = currentVisitRecord(FOUND_ORDER_KEY)
      if (found) this.setData({lookupOrder:{id:found.id,state:'已找到'}})
      this.applyOrderPaymentState(null)
      await this.loadActiveData(request, connected.recommendationEnabled)
    } catch (error) {
      if (this.isCurrentTableRequest(request)) {
        const temporaryConnectionFailure = error && (error.code === 'NETWORK_ERROR'
          || [408, 429].includes(Number(error.statusCode)) || Number(error.statusCode) >= 500)
        if (!tableConfirmed && retainedCartScope && temporaryConnectionFailure) {
          // Retain the last confirmed same-table display, never its write authority.
          // A retry must revalidate the session, cart and bill before ordering resumes.
          this.setData({ loading: false, browseOnly: false, firstPageAddReady: false, orderReady: false, paymentStateReady: false,
            error: '连接暂未恢复，已保留本桌购物车显示，请重试后继续点单。' })
          return
        }
        if (tableConfirmed && !['GUEST_SESSION_INVALID','TABLE_QR_INVALID'].includes(error && error.code)) {
          this.recordOrderTiming('ready', this.orderLoadStartedAt, false)
          this.setData({ loading: false, orderReady: false, error: customerErrorMessage(error, '购物车或付款状态暂未确认，请重试；可以先浏览菜单。') })
          return
        }
        // A remembered table code alone is not proof that this visitor scanned a
        // current table QR. Only a scanned credential should produce an
        // "expired" instruction; otherwise preserve the neutral browse entry.
        const connectionError = session.tableToken
          ? customerErrorMessage(error, '桌台连接已失效，请重新扫描桌面二维码') : ''
        // Cart and menu are read in parallel. An expired cart can switch this
        // page to public prices while its old table menu is still in flight.
        const browseRequest = this.beginTableRequest(getTableSession())
        this.setData({ loading: true, menuLoadingMore: false, detailProduct: null })
        await this.loadBrowseData(connectionError, undefined, browseRequest)
      }
    } finally {
      // If a second scan overtook this load without a foreground callback, read the latest visit.
      if (this.currentTableRequest() === request && getTableSession().scanNonce !== request.scanNonce) {
        await this.onTableRescan()
      }
    }
  },

  async loadBrowseData(connectionError, view, request) {
    this.lastCompleteTableMenu = null
    const browseView = Object.assign({
      connectionState: 'needs_scan',
      connectionMessage: '',
      table: null,
    }, view || {})
    const showMenu = (menu, partial) => {
      if (request && !this.isCurrentTableRequest(request)) return false
      const firstDisplay = !this.data.menuLoadingMore
      const products = menuProducts(menu, firstDisplay ? null : this.data.products)
      if (firstDisplay) this.menuDisplayStartedAt = Date.now()
      const categoryState = menuCategoryState(
        products,
        this.data.selectedCategory,
        this.data.selectedSubcategory, false, this.ticketMenuRows, this.data,
      )
      this.setMenuCatalog(products)
      this.setData({
        loading: false,
        browseOnly: true,
        menuUpdatePending: false, menuUpdatedAt: dateTime(new Date().toISOString()),
        browseCatalogLoaded: !partial, menuLoadingMore: partial,
        menuImageGeneration: firstDisplay ? this.data.menuImageGeneration + 1 : this.data.menuImageGeneration,
        connectionState: browseView.connectionState,
        connectionMessage: browseView.connectionMessage,
        table: browseView.table,
        serviceStaffName: '',
        serviceSummary: { status: 'ready', label: '到店后可呼叫服务', detail: '扫码开台后显示本桌服务进度', live: false },
        ...categoryState,
        orderReady: false,
        error: connectionError || '',
      })
      this.applyFilters()
      if (firstDisplay) {
        this.recordOrderTiming('menu', this.orderLoadStartedAt, true)
        this.firstScreenImages = new Set(this.data.visibleProducts.slice(0,4).filter(item=>item.listImageUrl || item.imageUrl).map(item=>item.productId))
      }
      return true
    }
    try {
      const menu = await getPublicMenu({ ...this.menuSnapshotOptions(request,true), onFirstPage: rows => {
        if (this.data.loading && this.data.selectedCategory === 'all') showMenu(rows, true)
      } })
      if (!showMenu(menu, false)) return false
      this.startMenuWindowRefresh(request)
      return true
    } catch (error) {
      if (request && !this.isCurrentTableRequest(request)) return false
      this.setMenuCatalog([])
      this.setData({
        loading: false,
        browseOnly: true,
        menuUpdatePending: false, menuUpdatedAt: '',
        browseCatalogLoaded: false, menuLoadingMore: false, detailProduct: null,
        connectionState: browseView.connectionState,
        connectionMessage: browseView.connectionMessage,
        table: browseView.table,
        serviceStaffName: '',
        serviceSummary: { status: 'ready', label: '到店后可呼叫服务', detail: '扫码开台后显示本桌服务进度', live: false },
        visibleProducts: [],
        ...menuCategoryState([], this.data.selectedCategory, this.data.selectedSubcategory, false, this.ticketMenuRows, this.data),
        error: connectionError || customerErrorMessage(error, '今晚菜单暂时无法读取，请稍后再试'),
      }, () => this.applyFilters())
      return false
    }
  },

  async loadActiveData(request, recommendationEnabled) {
    // Resolve the bill independently so a stalled catalog cannot hide an earlier payment.
    const previous = wx.getStorageSync(PENDING_PAYMENT_KEY)
    const tableOrdersPromise = getTableOrders(previous?.tableScope === tableSessionCacheScope() ? previous.orderPublicId : undefined).catch(() => null)
    void this.refreshOrderPaymentState(request, tableOrdersPromise)
    const owner = commandIdentityScope()
    let firstPage = null, verifiedCart = null, canEnableActions = true
    const ownsMenu = () => this.isCurrentTableRequest(request) && owner === commandIdentityScope()
    const enableFirstPage = () => {
      if (!canEnableActions || !firstPage || !verifiedCart || !ownsMenu()) return
      if (!Array.isArray(verifiedCart.lines) || !Number.isSafeInteger(verifiedCart.generation) || verifiedCart.generation < 1
        || !Number.isSafeInteger(verifiedCart.version) || verifiedCart.version < 0) return
      if (this.updateCart(sharedCartView(verifiedCart, this.data.products), verifiedCart) === false) return
      if (!this.data.checkoutLocked && !this.data.cartWritesFrozen && !this.cartRecovery) {this.setData({ firstPageAddReady: true }); this.recordFirstAddReady()}
    }
    const coreReads = Promise.all([
      this.timeOrderRead('menu_read', request, () => getMenu({ ...this.menuSnapshotOptions(request,false), onCatalogRestart: () => {
        firstPage = null
        if (this.isCurrentTableRequest(request)) this.setData({ menuLoadingMore: false, firstPageAddReady: false, detailProduct: null })
      }, onFirstPage: rows => {
        if (ownsMenu() && (this.data.loading || !canEnableActions && !this.data.products.length) && this.data.selectedCategory === 'all') {
          this.showMenuBeforeCart(rows, request, true)
          firstPage = rows
          enableFirstPage()
        }
      } })).then(menu => { if (ownsMenu()) this.showMenuBeforeCart(menu, request) }).catch(error => {
        if (ownsMenu()) {
          const saved = this.lastCompleteTableMenu
          const temporary = error.code === 'NETWORK_ERROR' || (error.code === 'MENU_CATALOG_INCOMPLETE'
            && (error.causeCode === 'NETWORK_ERROR' || [408,425,429].includes(error.statusCode) || error.statusCode >= 500))
          if (temporary && saved && saved.scope === request.scope && saved.owner === commandIdentityScope()) {
            this.setMenuCatalog(saved.products)
            this.setData({menuUpdatedAt:saved.updatedAt, menuLoadingMore:false, detailProduct:null,
              ...menuCategoryState(saved.products, this.data.selectedCategory, this.data.selectedSubcategory, true, this.ticketMenuRows, this.data)})
            this.applyFilters()
            error = Object.assign(new Error('MENU_CACHED_READ_ONLY'), {code:'MENU_CACHED_READ_ONLY'})
          } else if (this.data.menuLoadingMore) {
            this.setMenuCatalog([])
            this.setData({ menuLoadingMore: false, visibleProducts: [], detailProduct: null })
          }
        }
        if (!request || this.isCurrentTableRequest(request)) this.recordOrderTiming('menu', this.orderLoadStartedAt, false)
        throw error
      }),
      this.timeOrderRead('cart_read', request, () => readSharedCartWithRetry(() => this.isCurrentTableRequest(request))).then(cart => { verifiedCart = cart; enableFirstPage(); return cart }),
    ]).catch(error => {
      canEnableActions = false
      if (this.isCurrentTableRequest(request)) this.setData({ firstPageAddReady: false })
      throw error
    })
    // Start the optional lineup only after bill, menu and cart have their slots.
    const performanceRead = this.readTablePerformance(request)
    const [, sharedCart] = await coreReads
    if (!ownsMenu()) return false
    // The menu is already visible. Keep image fallbacks and any category selected while the cart was loading.
    const products = this.data.products
    const cart = sharedCartView(sharedCart, products)
    const recommendations = menuRecommendations(this.data.recommendations, products)
    const recommendationAttribution = this.data.recommendationAttribution
      && recommendations.some((item) => item.productId === this.data.recommendationAttribution.selectedProductId)
      ? this.data.recommendationAttribution
      : null
    this.setData({ recommendations, recommendationAttribution })
    this.updateCart(cart, sharedCart)
    if (this.cartRecovery) this.cartRecovery.orderReady = true
    this.setData({ orderReady: !this.cartRecovery, firstPageAddReady: false }, () => {
      if (!request || this.isCurrentTableRequest(request)) {
        this.recordOrderTiming('ready', this.orderLoadStartedAt, true)
        if (this.data.orderReady && !this.data.checkoutLocked && !this.data.cartWritesFrozen) this.recordFirstAddReady()
      }
    })
    this.loadOrderExtras(request, performanceRead, recommendationEnabled)
    this.startMenuWindowRefresh(request)
    this.startSharedCartPolling(request)
    this.startServicePolling(request)
    return true
  },

  refreshOrderPaymentState(request, ordersPromise) {
    const expected = request || this.currentTableRequest()
    if (!expected || !this.isCurrentTableRequest(expected)) return Promise.resolve(false)
    if (this.orderPaymentRead && this.orderPaymentRead.request.scope === expected.scope
      && this.orderPaymentRead.request.generation === expected.generation) {
      return this.orderPaymentRead.promise
    }
    const read = { request: expected, promise: null }
    this.orderPaymentRead = read
    read.promise = (async () => {
      try {
        const orders = await (ordersPromise || getTableOrders(this.data.pendingPayment?.orderPublicId))
        // A rescan, reload or checkout recovery may have superseded this read.
        if (this.orderPaymentRead !== read || !this.isCurrentTableRequest(expected)) return false
        this.applyOrderPaymentState(orders)
        return Array.isArray(orders)
      } catch (_error) {
        return false
      } finally {
        if (this.orderPaymentRead === read) this.orderPaymentRead = null
      }
    })()
    return read.promise
  },

  applyOrderPaymentState(orders) {
    const tableOrdersAvailable = Array.isArray(orders)
    const tableOrders = tableOrdersAvailable ? orders : []
    const paymentScope = tableSessionCacheScope()
    if (wx.getStorageSync(PENDING_GUEST_PAYMENT_ABANDONMENT_KEY)) wx.removeStorageSync(PENDING_GUEST_PAYMENT_ABANDONMENT_KEY)
    let storedPending = wx.getStorageSync(PENDING_PAYMENT_KEY) || null
    let completedPayment = null
    // Pending-payment records created before table scopes existed cannot be
    // safely attributed after a new scan. Clear them before a weak-network
    // order refresh can render the previous table's payment state.
    if (storedPending && (!storedPending.tableScope || storedPending.tableScope !== paymentScope)) {
      wx.removeStorageSync(PENDING_PAYMENT_KEY)
      storedPending = null
    }
    const storedOrder = storedPending && tableOrders.find((item) => item.publicId === storedPending.orderPublicId)
    const outcome = orderPaymentResult(storedOrder)
    if (storedPending && outcome) {
      completedPayment = outcome
      if (!outcome.keepPending) {
        wx.removeStorageSync(PENDING_PAYMENT_KEY)
        wx.removeStorageSync(PENDING_GUEST_PAYMENT_ABANDONMENT_KEY)
        storedPending = null
      }
    }
    // The table bill is shared, but an unpaid payment rail is not.  Only the
    // current customer's own QR order can become a local recovery candidate;
    // a neighbor's or a waiter-held order must never lock this customer's
    // cart. Only staff can cancel a submitted order.
    const pendingFromOrders = tableOrders.find((item) => item.isMine === true
      && item.channel === 'guest_qr'
      && (item.paymentAccess === 'status_review' || Number(item.payableAmountMinor || 0) > 0)
      && ['available', 'payment_in_progress', 'status_review'].includes(item.paymentAccess))
    const pendingPayment = storedPending
      ? Object.assign({}, storedPending, {
          networkRejected: storedOrder?.canRequestCollectionHelp ?? storedPending.networkRejected,
          canContinue: Boolean(!storedPending.wechatAcceptedAt
            && storedPending.paymentPresentationState !== 'result_unknown'
            && storedPending.paymentPresentationState !== 'resolved'
            && storedPending.paymentPresentationInFlight !== true
            && tableOrdersAvailable && storedOrder
            && storedOrder.paymentAccess === 'available'),
          statusText: tableOrdersAvailable && storedOrder
            ? storedOrder.paymentAccess === 'status_review'
              ? '付款结果确认中，请勿重复支付'
              : storedPending.wechatAcceptedAt
                ? '微信支付已完成，到账确认中，请勿重复支付'
                : storedPending.statusText
            : '桌账暂时无法核对，请稍后刷新',
        })
      : (pendingFromOrders ? {
          orderPublicId: pendingFromOrders.publicId,
          networkRejected: pendingFromOrders.canRequestCollectionHelp === true,
          retryIdempotencyKey: randomId(`guest-payment-${pendingFromOrders.publicId}`),
          checkoutKind: 'guest_immediate_payment',
          paymentPresentationState: 'recovered_from_bill',
          paymentPresentationInFlight: false,
          tableScope: paymentScope,
          amountText: money(pendingFromOrders.payableAmountMinor),
          statusText: pendingFromOrders.paymentAccess === 'status_review'
            ? '付款结果确认中，请勿重复支付'
            : pendingFromOrders.paymentAccess === 'payment_in_progress'
              ? '同桌已有付款进行中，请稍候'
              : '还有一笔待付款',
          canContinue: pendingFromOrders.paymentAccess === 'available',
        } : null)
    const pendingCheckout = (() => {
      const stored = wx.getStorageSync(CHECKOUT_ATTEMPT_KEY)
      if (stored && stored.tableScope !== paymentScope) {
        wx.removeStorageSync(CHECKOUT_ATTEMPT_KEY)
        return null
      }
      return stored || null
    })()
    const checkoutLocked = Boolean(pendingCheckout)
    this.setData({
      paymentStateReady: tableOrdersAvailable,
      pendingPayment,
      paymentResult: completedPayment || (storedOrder && storedOrder.canRequestCollectionHelp === false && this.data.paymentResult?.handoffOrderId
        ? {kind:'pending',mark:'·',title:'原单状态已更新',copy:'请在本桌账单查看最新收款状态。',canRetry:false} : this.data.paymentResult),
      success: completedPayment ? (completedPayment.kind === 'success' ? completedPayment.title : '') : this.data.success,
      checkoutLocked, helpRequested: Boolean(pendingCheckout?.helpRequested),
    })

  },

  loadOrderExtras(request, performanceRead, recommendationEnabled) {
    const extras = ['benefits', 'membership', 'order_checkout', 'order_selection', 'service']
    if (recommendationEnabled === false) {
      this.hideUnavailableRecommendation()
    } else {
      extras.push('recommendation')
    }
    this.orderExtrasPending = Promise.all([performanceRead, ...extras.map(name => this.loadOrderExtra(name, request))])
  },

  hideUnavailableRecommendation() {
    this.recommendationFeatureDisabled = true
    if (this.orderExtraErrors) delete this.orderExtraErrors.recommendation
    this.setData({
      recommendations: [], recommendationAttribution: null,
      recommendationConfiguration: EMPTY_RECOMMENDATION_CONFIGURATION,
      recommendationError: '门店暂未开放推荐，请直接从菜单选择。', recommendationQuestionVisible: false,
    })
  },
  async loadOrderExtra(name, request) {
    const current = () => !request || this.isCurrentTableRequest(request)
    if (!current()) return
    const loaders = {
      benefits: async () => ({ benefitCount: (await getCustomerBenefits() || []).reduce((sum,item) => sum + Number(item.quantityAvailable || 0),0) }),
      membership: async () => {
        const result = await getMiniBootstrap('enrollment')
        return {
          membershipTerms: result && result.membershipTerms || null,
          // Only an explicit server null proves this customer is not a member.
          membershipStatus: result && result.membership === null ? 'nonmember'
            : result && result.membership ? 'member' : 'unknown',
        }
      },
      order_checkout: async () => ({ wechatNotificationPromptOptions: extractPromptPresentation(await getWechatNotificationPrompt('order_checkout')) }),
      order_selection: async () => ({ wechatOrderSelectionPromptOptions: extractPromptPresentation(await getWechatNotificationPrompt('order_selection')) }),
      service: async () => ({ serviceSummary: serviceSummaryView(await getServiceRequests(), this.data.serviceStaffName) }),
      recommendation: async () => { const result = recommendationConfiguration(await getRecommendationConfiguration()); return { recommendationConfiguration: result, recommendationQuestion: result.questions[0] || null } },
    }
    if (!loaders[name]) return
    try {
      const update = await loaders[name]()
      if (!current()) return
      if (name === 'membership') {
        update.menuInviteAvailable = update.membershipStatus === 'nonmember' && !!update.membershipTerms && !this.hasSeenOrderInvite()
      }
      this.setData(update)
      if (name === 'order_checkout') rememberPresentationOptions(name, update.wechatNotificationPromptOptions)
      if (name === 'order_selection') rememberPresentationOptions(name, update.wechatOrderSelectionPromptOptions)
      if (name === 'service') this.scheduleServicePoll(request)
      if (name === 'recommendation') { this.recommendationFeatureDisabled = false; this.ensureInitialRecommendations(request) }
      if (this.orderExtraErrors) delete this.orderExtraErrors[name]
    } catch (_error) {
      if (!current()) return
      if (!this.orderExtraErrors) this.orderExtraErrors = {}
      if (name === 'recommendation' && _error && _error.code === 'RECOMMENDATION_FEATURE_NOT_ENABLED') {
        this.hideUnavailableRecommendation()
        return
      }
      if (name === 'membership') this.setData({ membershipStatus: 'unknown' })
      this.orderExtraErrors[name] = true
      if (name === 'recommendation') this.setData({ recommendationError: '推荐暂时无法读取，点此重试；菜单仍可正常点单。' })
    }
  },

  scanTable() {
    wx.scanCode({
      onlyFromCamera: true,
      scanType: ['qrCode', 'wxCode'],
      success: (result) => {
        const query = parseScanValue(result.path || result.result)
        // A physical QR is fixed across turnovers. Mark this as an explicit
        // rescan so its new server table-session generation cannot reuse a
        // previous table's guest cookie, cart or pending payment.
        getApp().refreshRuntime({ query, forceTableScan: true })
        this.preparePage()
      },
      fail: (error) => {
        if (!String(error.errMsg || '').includes('cancel')) this.setData({ error: '没有识别到有效桌码，请扫描桌面固定二维码' })
      },
    })
  },

  retryTable() { this.preparePage() },
  retryOrderLoad() {
    if (this.data.orderReady !== false || this.data.loading || this.data.cartSyncing) return
    const recovery = this.cartRecovery
    if (recovery?.orderReady) {
      if (!recovery.retry) recovery.retry = this.refreshSharedCart(false, this.currentTableRequest())
        .finally(() => { recovery.retry = null })
      return recovery.retry
    }
    return this.preparePage()
  },
  async retryPerformance() { return this.readTablePerformance(this.currentTableRequest()) },
  async readTablePerformance(request) {
    if (this.data.connectionState !== 'active') return
    const sequence = this.performanceReadSequence = (this.performanceReadSequence || 0) + 1
    clearTimeout(this.performanceTimer)
    const isCurrent = () => sequence === this.performanceReadSequence && (!request || this.isCurrentTableRequest(request))
    const result = await loadPerformanceView(performance => {
      if (isCurrent()) this.setData({ performance, performanceError: '' })
    })
    if (!isCurrent()) return
    this.setData({ performance: result.performance, performanceError: result.error })
    if (Number.isFinite(result.refreshIn) && result.refreshIn >= 0) {
      const live = result.performance.state === '正在演出'
      const refreshIn = live ? Math.min(60, result.refreshIn) : result.refreshIn
      this.performanceTimer = setTimeout(() => {
        if (!request || !isCurrent()) return
        if (live && refreshIn === result.refreshIn) this.setData({ performance: null })
        void this.readTablePerformance(request)
      }, Math.max(1, refreshIn) * 1000)
    }
  },
  toggleTableTools() { this.setData({ tableToolsExpanded: !this.data.tableToolsExpanded }) },
  toggleLineup() { this.setData({ lineupExpanded: !this.data.lineupExpanded }) },
  onSearchInput(event) { this.setData({ searchText: event.detail.value }, () => this.applyFilters()) },
  scrollToTableMenu() {
    this.setData({ menuScrollTarget: '' }, () => this.setData({ menuScrollTarget: 'connected-menu-anchor' }))
  },
  selectCategory(event) {
    const selectedCategory = event.currentTarget.dataset.code
    const categoryState = menuCategoryState(this.data.products, selectedCategory, 'all', !this.data.browseOnly, this.ticketMenuRows, this.data)
    this.setData(Object.assign(categoryState, {menuScrollTarget:''}), () => {
      this.applyFilters()
      this.setData({menuScrollTarget:this.data.browseOnly?'browse-menu-anchor':'connected-menu-anchor'})
    })
  },
  clearMenuSearch() { this.setData({searchText:''}, () => this.applyFilters()) },
  selectSubcategory(event) {
    const code = event.currentTarget.dataset.code
    const item = this.data.subcategories.find((value) => value.code === code)
    if (!item) return
    this.setData({selectedSubcategory:code,selectedSubcategoryName:item.name,menuScrollTarget:''}, () => {
      this.applyFilters()
      this.setData({menuScrollTarget:this.data.browseOnly?'browse-menu-anchor':'connected-menu-anchor'})
    })
  },
  observeMenuImageNetwork() {
    if (this.imageNetworkListener || !wx.onNetworkStatusChange || !wx.offNetworkStatusChange) return
    let connected
    this.imageNetworkListener = state => {
      this.staffPointsOffline = !state.isConnected
      if(this.staffPointsOffline){
        this.staffPointsRead=null
        clearTimeout(this.staffPointsTimer)
        if(this.data.assistedPointsProposal || (this.assistedQuoteId && this.data.checkoutConfirmVisible)){
          this.hideReviewedStaffQuote(this.assistedQuoteId)
          this.setData({assistedPointsProposal:null,error:ASSISTED_VERIFY})
        }
      }else if(connected===false){
        void this.readStaffPoints()
      }
      if (connected !== true && state.isConnected) this.retryFailedMenuImages()
      connected = state.isConnected
    }
    wx.onNetworkStatusChange(this.imageNetworkListener)
  },
  stopMenuImageNetwork() {
    this.staffPointsOffline=false
    if (this.imageNetworkListener) wx.offNetworkStatusChange(this.imageNetworkListener)
    this.imageNetworkListener = null
  },
  retryFailedMenuImages() {
    const patch = {}
    const detail = this.data.detailProduct
    if (detail && detail.imageFailed && detail.imageUrl) patch.detailProduct = {...detail, imageFailed:false}
    const failed = this.data.products.filter(product => product.imageFailed && product.imageUrl)
    if (failed.length) {
      const urls = new Map()
      const {apiBaseUrl} = getRuntimeConfig()
      for (const product of failed) urls.set(product.productId, publicImageUrl(product.imageUrl,'menu',apiBaseUrl))
      this.data.products.forEach((product, index) => {
        if (urls.has(product.productId)) this.data.products[index] = {
          ...product, imageFailed: false, listImageUrl: urls.get(product.productId),
        }
      })
      this.data.visibleProducts.forEach((product, index) => {
        if (!urls.has(product.productId)) return
        patch[`visibleProducts[${index}].imageFailed`] = false
        patch[`visibleProducts[${index}].listImageUrl`] = urls.get(product.productId)
      })
    }
    if (Object.keys(patch).length) this.setData(patch)
  },
  productImageFailed(event){
    if (event.currentTarget.dataset.loadGeneration !== undefined
      && Number(event.currentTarget.dataset.loadGeneration) !== this.data.menuImageGeneration) return
    const id=event.currentTarget.dataset.id
    if(!id)return
    if (event.currentTarget.dataset.imageIndex !== undefined) {
      const index = this.data.products.findIndex(item => item.productId === id)
      if (index < 0) return
      const product = this.data.products[index]
      if (product.imageFailed) return
      const retryOriginal = product.listImageUrl && product.listImageUrl !== product.imageUrl
      if (retryOriginal) this.imageFallbackIds?.add(id)
      else {
        this.imageFallbackIds?.delete(id)
        this.recordOrderTiming('image_missing', Date.now(), false)
        this.recordFirstScreenImage(event)
      }
      const field = retryOriginal ? 'listImageUrl' : 'imageFailed'
      const value = retryOriginal ? product.imageUrl : true
      this.data.products[index] = { ...product, [field]: value }
      const visibleIndex = this.data.visibleProducts.findIndex(item => item.productId === id)
      if (visibleIndex >= 0) this.setData({ [`visibleProducts[${visibleIndex}].${field}`]: value })
    } else if(this.data.detailProduct && this.data.detailProduct.productId===id) {
      this.setData({detailProduct:Object.assign({},this.data.detailProduct,{imageFailed:true})})
    }
  },
  openProductDetail(event) {
    const productId = String(event.currentTarget.dataset.id || '')
    const detailProduct = this.data.products.find((item) => item.productId === productId) || null
    if (!detailProduct || this.data.checkoutMemberInviteVisible) return
    this.setData({ detailProduct:Object.assign(resetBundleChoiceSelections(detailProduct),{
        selectionSource:String(event.currentTarget.dataset.source||''), imageFailed:false,
      }),
      detailSelectionsComplete:(detailProduct.bundleChoiceGroups||[]).length===0,detailEditUnitIndex:-1 })
    this.maybeInviteCheckoutMember(this.currentTableRequest(), 'product')
  },
  closeProductDetail() { const issued = this.data.detailProduct && this.data.detailProduct.issuedCouponBenefitId; this.setData({ detailProduct: null,detailInformationExpanded:false,detailSelectionsComplete:true,detailEditUnitIndex:-1, ...(issued ? { checkoutConfirmVisible: true, couponEntryOpen: true } : {}) }) },
  toggleDetailInformation() { this.setData({ detailInformationExpanded: !this.data.detailInformationExpanded }) },
  keepProductDetailOpen() {},
  previewProductImage() {
    const imageUrl = this.data.detailProduct && this.data.detailProduct.imageUrl
    if (!imageUrl) return
    wx.previewImage({ current: imageUrl, urls: [imageUrl] })
  },
  applyFilters(onVisible) {
    const search = this.data.searchText.trim().toLowerCase()
    let descriptionPatch = {}
    if (this.data.uiLanguage && this.data.uiLanguage !== 'zh' &&
      (this.descriptionItems !== this.data.products || this.descriptionLanguage !== this.data.uiLanguage)) {
      this.descriptionItems = this.data.products
      this.descriptionLanguage = this.data.uiLanguage
      descriptionPatch = {uiMenuDescriptions: require('../../utils/language').menuDescriptions(this.data.products)}
    }
    const menuDescriptions = descriptionPatch.uiMenuDescriptions || this.data.uiMenuDescriptions || {}
    const selectedTicketDate = this.data.selectedCategory === this.data.ticketCategoryCode && this.data.ticketDay
    const elsewhere = []
    const visibleProducts = this.data.products.filter((item) => {
      const category = menuCategoryIdentity(item)
      const topCategoryMatches = this.data.selectedCategory === 'all'
        || category.topCode === this.data.selectedCategory
        || (this.data.selectedCategory === 'bundles' && item.productKind === 'bundle')
      const subcategoryMatches = this.data.selectedSubcategory === 'all'
        || category.childCode === this.data.selectedSubcategory
      const inCategory = topCategoryMatches && subcategoryMatches
      if (!search) return inCategory
      const entry = this.data.uiProducts && this.data.uiProducts[item.productId]
      const translatedName = entry && entry[0] === item.name ? entry[1] : ''
      const localChild = menuCategoryDisplayName(category.childName, item.categoryButtonLabels, this.data)
      const localRoot = menuCategoryDisplayName(category.topName, category.childCode ? item.categoryParentButtonLabels : item.categoryButtonLabels, this.data)
      const matches = [item.name, translatedName, item.description, menuDescriptions[item.productId], item.includedText,
        category.childName, category.topName, localChild, localRoot].concat(item.aliases || [], item.tasteLabels || []).join(' ').toLowerCase().includes(search)
      if (matches && !inCategory) elsewhere.push({...item, searchCategory:category.childCode ? localChild : localRoot})
      return matches && inCategory
    }).concat(elsewhere)
    const elsewhereTickets = []
    const visibleTickets = (this.ticketMenuRows || []).filter(ticket => {
      const inTicketCategory = this.data.selectedCategory === this.data.ticketCategoryCode
      if (selectedTicketDate && ticket.day !== selectedTicketDate) return false
      const category = ticket.categoryCode ? menuCategoryIdentity(ticket) : null
      const inCategory = (this.data.selectedCategory === 'all' || inTicketCategory || this.data.selectedCategory === category?.topCode)
        && (this.data.selectedSubcategory === 'all' || this.data.selectedSubcategory === category?.childCode)
      if (!search) return inCategory
      const localChild = menuCategoryDisplayName(category?.childName, ticket.categoryButtonLabels, this.data)
      const localRoot = menuCategoryDisplayName(category?.topName || '门票', category?.childCode ? ticket.categoryParentButtonLabels : ticket.categoryButtonLabels, this.data)
      const matches = ['门票', ticket.name, ticket.title, ticket.areaName, ticket.day, ticket.time, ticket.endTime,
        category?.childName, category?.topName, localChild, localRoot].join(' ').toLowerCase().includes(search)
      if (matches && !inCategory) elsewhereTickets.push({...ticket,searchCategory:category?.childCode ? localChild : localRoot})
      return matches && inCategory
    }).concat(elsewhereTickets)
    // The catalogue comes in show-time, then price order from the ticket API.
    const leadTicket = this.data.selectedCategory === 'all' && !search && visibleProducts.length
      ? visibleTickets.find(ticket => !ticket.saleText) : null
    // At a table the first choices are dishes. Keep a ticket reachable near the top.
    const leadTicketAfter = leadTicket && !this.data.browseOnly
      ? visibleProducts.slice(0, 3).filter(item => item.available).length - 1 : -1
    const ticketsFirst = !!search && this.data.selectedCategory === this.data.ticketCategoryCode
    this.setData({ ...descriptionPatch, visibleProducts, visibleTickets, ticketsFirst, leadTicket: leadTicket || null, leadTicketAfter }, onVisible)
  },

  ensureInitialRecommendations(request) {
    if (this.recommendationFeatureDisabled) return
    if (request && !this.isCurrentTableRequest(request)) return
    if (this.initialRecommendationRequested || this.data.recommendations.length || this.data.recommendationBusy) return
    this.initialRecommendationRequested = true
    void this.recommend('initial', request)
  },

  // Recommendation tools must not navigate away from the catalogue. They use
  // the current table context and simply refresh the fixed, in-page module.
  showRecommendationSurface(onReady) { return onReady() },

  onRecommend() {
    if (this.recommendationFeatureDisabled) return
    if (this.data.recommendationBusy) return
    if (this.orderExtraErrors && this.orderExtraErrors.recommendation) {
      return this.loadOrderExtra('recommendation', this.currentTableRequest())
    }
    const configuration = this.data.recommendationConfiguration
    if (!configuration.questions.length) return this.recommend('guided')
    this.setData({
      recommendationQuestionVisible: true,
      recommendationQuestionIndex: 0,
      recommendationQuestion: configuration.questions[0],
      recommendationError: '',
    })
  },

  closeRecommendationQuestions() { this.setData({ recommendationQuestionVisible: false }) },

  selectRecommendationAnswer(event) {
    const question = (this.data.recommendationConfiguration.questions || [])[this.data.recommendationQuestionIndex]
    const value = String(event.currentTarget.dataset.value || '')
    if (!question || !RECOMMENDATION_QUESTION_CODES.has(question.code)
      || !question.options.some((option) => option.value === value)) return
    const answers = Object.assign({}, this.data.recommendationAnswers, { [question.code]: value })
    const nextIndex = this.data.recommendationQuestionIndex + 1
    if (nextIndex < this.data.recommendationConfiguration.questions.length) {
      this.setData({
        recommendationAnswers: answers,
        recommendationQuestionIndex: nextIndex,
        recommendationQuestion: this.data.recommendationConfiguration.questions[nextIndex],
      })
      return
    }
    this.setData({ recommendationAnswers: answers, recommendationQuestionVisible: false }, () => this.recommend('guided'))
  },

  async recommend(intent, request) {
    if (this.recommendationFeatureDisabled) return
    const expected = request || this.currentTableRequest()
    if (!expected || !this.isCurrentTableRequest(expected)) return
    if (this.data.recommendationBusy) return
    const recommendationIntent = ['initial', 'guided', 'shake'].includes(intent) ? intent : 'guided'
    const operation = this.recommendationOperation = {}
    this.setData({ recommendationBusy: true, recommendationError: '' })
    try {
      const result = await recommendExperience(recommendationRequest(recommendationIntent, this.data.recommendationAnswers))
      if (!this.isCurrentTableRequest(expected)) return
      const recommendations = menuRecommendations(result.recommendations, this.data.products).slice(0, 3).map((item, index) => Object.assign({}, item, {
        tierText: item.marketingLabel || (index === 0 ? '今晚优先推荐' : item.tier === 'signature' ? '完整体验' : item.tier === 'enhanced' ? '今晚推荐' : '轻松开始'),
      }))
      // A later recommendation request may legitimately have no *new* safe
      // group after excluding exposed, cart, ordered, and rejected choices.
      // Keep the first layer on screen in that case instead of making the
      // page look unresponsive or quietly falling back to unavailable goods.
      const keepCurrentRecommendations = recommendationIntent !== 'initial'
        && !recommendations.length
        && this.data.recommendations.length > 0
      const visibleRecommendations = keepCurrentRecommendations ? this.data.recommendations : recommendations
      this.setData({
        recommendations: visibleRecommendations,
        recommendationEmpty: !visibleRecommendations.length,
        recommendationPublicId: recommendations.length ? result.publicId || '' : (keepCurrentRecommendations ? this.data.recommendationPublicId : ''),
        recommendationAttribution: keepCurrentRecommendations ? this.data.recommendationAttribution : null,
        recommendationError: '',
        recommendationConfiguration: recommendationConfiguration(result),
      })
      if (result.publicId && recommendations.length) {
        recordRecommendationEvent(result.publicId, 'exposed', null, {
          surface: 'guest_order_recommendations', recommendationIntent,
        }).catch(() => {})
      }
      if (!recommendations.length && recommendationIntent !== 'initial') {
        ;(this.dialogs || wx).showToast({
          title: keepCurrentRecommendations ? '这桌合适的组合已看过' : '暂时没有合适的组合',
          icon: 'none',
        })
      }
    } catch (error) {
      if (!this.isCurrentTableRequest(expected)) return
      // The first exposure is helpful, but not worth making the page look
      // broken when the recommendation service briefly reconnects. Permit a
      // later refresh rather than treating one transient failure as final.
      if (recommendationIntent === 'initial') this.initialRecommendationRequested = false
      this.setData({
        recommendationEmpty: recommendationIntent === 'initial' && !this.data.recommendations.length,
        recommendationError: customerErrorMessage(error, '今夜推荐正在更新'),
      })
    }
    finally {
      if (this.recommendationOperation === operation) {
        this.recommendationOperation = null
        this.setData({ recommendationBusy: false })
      }
    }
  },

  onShakeRecommendation() {
    if (this.data.recommendationBusy || this.data.shakeArmed) return
    const tableRequest = this.currentTableRequest()
    if (!tableRequest || !this.isCurrentTableRequest(tableRequest)) return
    if (!wx.startAccelerometer || !wx.onAccelerometerChange) return this.recommend('shake', tableRequest)
    this.setData({ shakeArmed: true, recommendationError: '' })
    let completed = false
    const refresh = () => {
      if (completed) return
      completed = true
      this.stopShakeRecommendation()
      if (wx.vibrateShort) wx.vibrateShort({ type: 'light', fail: () => {} })
      void this.recommend('shake', tableRequest)
    }
    this.shakeListener = (reading) => {
      const force = Math.abs(Number(reading && reading.x) || 0)
        + Math.abs(Number(reading && reading.y) || 0)
        + Math.abs(Number(reading && reading.z) || 0)
      if (force >= 2.45) refresh()
    }
    wx.startAccelerometer({
      interval: 'game',
      success: () => {
        wx.onAccelerometerChange(this.shakeListener)
        // A tap is still a complete, accessible way to ask for a new choice.
        // If the device is held still, refresh after a short beat instead of
        // trapping the customer in a sensor-only interaction.
        this.shakeFallbackTimer = setTimeout(refresh, 1300)
      },
      fail: refresh,
    })
  },

  async refreshServiceSummary(silent, request) {
    const expected = request || this.currentTableRequest()
    if (!expected || !this.isCurrentTableRequest(expected) || this.data.connectionState !== 'active') return false
    try {
      const response = await getServiceRequests()
      if (!this.isCurrentTableRequest(expected)) return false
      this.setData({ serviceSummary: serviceSummaryView(response, this.data.serviceStaffName) })
      return true
    } catch (error) {
      if (!this.isCurrentTableRequest(expected)) return false
      if (!silent) this.setData({ error: customerErrorMessage(error, '服务进度暂时无法读取') })
      if (!this.data.serviceSummary.hasActiveTask) {
        this.setData({ serviceSummary: serviceSummaryView(null, this.data.serviceStaffName) })
      }
      return false
    }
  },

  async requestQuickService(event) {
    const code = String(event.currentTarget.dataset.code || '')
    const request = QUICK_SERVICE_REQUESTS[code]
    if (!request || this.data.quickServiceBusy) return
    const tableRequest = this.currentTableRequest()
    if (!tableRequest || !this.isCurrentTableRequest(tableRequest)) return
    const writeGuard = this.ensureTableRequestGuard()
    const write = writeGuard.beginWrite(tableRequest.scope, 'quick-service')
    this.setData({ quickServiceBusy: code, error: '', success: '' })
    try {
      const response = await createServiceTask(request)
      if (!writeGuard.isCurrentWrite(write)) return
      const task = response.data || response
      this.setData({
        success: task.message || '请求已送达，我们会尽快到桌。',
        serviceSummary: serviceSummaryView([{ status: task.taskStatus || 'pending', detail: request.detail, requestType: request.requestType }], this.data.serviceStaffName),
      })
      await this.refreshServiceSummary(true, tableRequest)
      if (writeGuard.isCurrentWrite(write)) this.scheduleServicePoll(tableRequest)
    } catch (error) {
      if (writeGuard.isCurrentWrite(write)) this.setData({ error: customerErrorMessage(error, '请求暂时没有送达，请稍后重试') })
    } finally { if (writeGuard.finishWrite(write)) this.setData({ quickServiceBusy: '' }) }
  },

  async addProduct(event) {
    const request = this.currentTableRequest()
    if (request && !this.isCurrentTableRequest(request)) return this.refreshRescannedCart(request)
    if (this.data.checkoutLocked) return showPendingCheckoutNotice(this.dialogs)
    if (this.data.orderReady === false && !this.data.firstPageAddReady) return false
    const productId = event.currentTarget.dataset.id
    const product = this.data.products.find((item) => item.productId === productId)
    if (!product || !product.available) {
      ;(this.dialogs || wx).showToast({ title: '这款商品当前暂不可点', icon: 'none' })
      return
    }
    if(product.productKind==='bundle'&&(product.bundleChoiceGroups||[]).length){
      this.setData({ detailProduct:Object.assign(resetBundleChoiceSelections(product),{
          selectionSource:String(event.currentTarget.dataset.source||'menu_add'),
        }),
        detailInformationExpanded:false,detailSelectionsComplete:(product.bundleChoiceGroups||[]).length===0,detailEditUnitIndex:-1 })
      return
    }
    return this.commitProductAdd(productId,event.currentTarget.dataset.source||'',[])
  },

  selectBundleChoice(event){
    const detail=this.data.detailProduct
    if(!detail)return
    const groupId=String(event.currentTarget.dataset.group||'')
    const productId=String(event.currentTarget.dataset.product||'')
    const groups=(detail.bundleChoiceGroups||[]).map((group)=>{
      if(group.id!==groupId)return group
      const option=group.options.find((candidate)=>candidate.productId===productId)
      if(!option||option.available===false)return group
      const selected=group.options.filter((candidate)=>candidate.selected).map((candidate)=>candidate.productId)
      if (!selected.includes(productId) && Number(group.selectionCount)>1 && selected.length>=Number(group.selectionCount)) {
        ;(this.dialogs || wx).showToast({title:'先取消一款再更换',icon:'none'})
        return group
      }
      const next=selected.includes(productId)?selected.filter((id)=>id!==productId)
        :Number(group.selectionCount)===1?[productId]
          :selected.length>=Number(group.selectionCount)?selected:[...selected,productId]
      return Object.assign({},group,{ options:group.options.map((candidate)=>Object.assign({},candidate,{
        selected:next.includes(candidate.productId),
      })) })
    })
    const complete=groups.every((group)=>group.options.filter((option)=>option.selected).length===Number(group.selectionCount))
    const selectedProduct=Object.assign({},detail,{ bundleChoiceGroups:bundleChoiceProgress(groups) })
    selectedProduct.missingChoice=missingBundleChoice(selectedProduct.bundleChoiceGroups)
    this.setData({ detailProduct:Object.assign(selectedProduct,selectedBundleValuePresentation(selectedProduct)),detailSelectionsComplete:complete })
  },

  locateBundleChoice() {
    const missing=missingBundleChoice(bundleChoiceProgress(this.data.detailProduct?.bundleChoiceGroups || []))
    if (missing) this.setData({choiceScrollTarget:''},()=>this.setData({choiceScrollTarget:'choice-'+missing.id}))
  },

  async confirmBundleProduct(){
    if (this.data.checkoutLocked) return showPendingCheckoutNotice(this.dialogs)
    const product=this.data.detailProduct
    if(!product||product.productKind!=='bundle'||!this.data.detailSelectionsComplete)return
    const groups=(product.bundleChoiceGroups||[]).map((group)=>({
      groupId:group.id,productIds:group.options.filter((option)=>option.selected).map((option)=>option.productId),
    }))
    if(this.data.detailEditUnitIndex>=0){
      const updated=await this.replaceBundleUnitSelection(product.productId,this.data.detailEditUnitIndex,{ groups })
      if(updated)this.closeProductDetail()
      return
    }
    const added=product.issuedCouponBenefitId
      ? await this.commitIssuedCouponProduct({ productId:product.productId, issuedCouponBenefitId:product.issuedCouponBenefitId, bundleSelections:groups.length?[{ groups }]:[] })
      : await this.commitProductAdd(product.productId,product.selectionSource||'bundle_detail',groups.length?[{ groups }]:[])
    if(added)this.closeProductDetail()
  },

  editBundleUnitSelection(event){
    if(this.data.checkoutLocked||this.data.cartWritesFrozen||this.data.cartSyncing)return
    const productId=String(event.currentTarget.dataset.id||'')
    const unitIndex=Number(event.currentTarget.dataset.index)
    const line=this.data.cart.find((item)=>item.productId===productId)
    const product=this.data.products.find((item)=>item.productId===productId)
    const unit=line&&line.bundleSelections&&line.bundleSelections[unitIndex]
    if(!product||!unit||!Number.isSafeInteger(unitIndex))return
    const detailProduct=applyBundleUnitSelection(product,unit)
    const complete=(detailProduct.bundleChoiceGroups||[]).every((group)=>
      (group.options||[]).filter((option)=>option.selected).length===Number(group.selectionCount))
    this.setData({ detailProduct:Object.assign(detailProduct,{ selectionSource:'cart_edit' }),
      detailSelectionsComplete:complete,detailEditUnitIndex:unitIndex,
      detailEditPortionId:(line.portionIds||[])[unitIndex]||'',
      detailEditGeneration:this.data.cartGeneration,detailEditVersion:this.data.cartVersion,
      checkoutConfirmVisible:false,cartExpanded:false })
  },

  async replaceBundleUnitSelection(productId,unitIndex,bundleSelection){
    if (this.data.orderReady === false || this.data.busy || this.data.checkoutLocked || this.data.cartWritesFrozen) return false
    const tableRequest=this.currentTableRequest()
    if(!tableRequest||!this.isCurrentTableRequest(tableRequest)||this.data.cartSyncing)return false
    const writeGuard = this.ensureTableRequestGuard()
    const write = writeGuard.beginWrite(tableRequest.scope, 'cart')
    this.setData({ cartSyncing:true,error:'' })
    try{
      const sharedCart=await replaceSharedCartBundleSelection(
        productId,unitIndex,bundleSelection,this.data.detailEditGeneration,this.data.detailEditVersion,
        randomId('shared-cart-choice'),this.data.detailEditPortionId,
      )
      if(!writeGuard.isCurrentWrite(write))return false
      this.updateCart(sharedCartView(sharedCart,this.data.products),sharedCart)
      return true
    }catch(error){
      if(writeGuard.isCurrentWrite(write)){
        await this.recoverSharedCart(customerErrorMessage(error,'套餐选择暂时没有更新，请核对后重试'),
          () => writeGuard.isCurrentWrite(write))
      }
      return false
    }finally{
      if(writeGuard.finishWrite(write))this.setData({ cartSyncing:false })
    }
  },

  async commitProductAdd(productId,source,bundleSelections){
    if (this.data.orderReady === false && !this.data.firstPageAddReady) return false
    const product = this.data.products.find((item) => item.productId === productId)
    if(!product||!product.available)return false
    const tableRequest = this.currentTableRequest()
    if (!tableRequest || !this.isCurrentTableRequest(tableRequest)) return
    // The first concrete order action is the natural place for the benefit
    // bundle.  It is separate from the later payment-result bundle.
    // Cached optional notification prompts cannot delay the cart write.
    const notification = this.selectionNotificationPending || this.offerOrderNotifications('order_selection', tableRequest).catch(() => {})
    this.selectionNotificationPending = notification
    void notification.then(() => {
      if (this.selectionNotificationPending === notification) this.selectionNotificationPending = null
    })
    if (!this.isCurrentTableRequest(tableRequest)) return
    if (!await this.adjustSharedCart(productId, 1,bundleSelections)) return false
    if (!this.isCurrentTableRequest(tableRequest)) return false
    // 推荐只影响当前购物车。体验承诺必须在有效订单且付款门禁通过后由服务端建立，
    // 这里不能提前派发服务节点或把“选择推荐”误当作已购买权益。
    if (source === 'recommendation' && this.data.recommendationPublicId) {
      this.setData({
        recommendationAttribution: {
          recommendationPublicId: this.data.recommendationPublicId,
          selectedProductId: productId,
        },
      })
      recordRecommendationEvent(this.data.recommendationPublicId, 'selected', productId, {
        surface: 'guest_order_recommendations',
      }).catch(() => {})
    }
    return true
  },

  async rejectRecommendation(event) {
    if (this.data.checkoutLocked) return
    const tableRequest = this.currentTableRequest()
    if (!tableRequest || !this.isCurrentTableRequest(tableRequest)) return
    const productId = event.currentTarget.dataset.id
    const recommendationPublicId = this.data.recommendationPublicId
    const current = this.data.recommendations.find((item) => item.productId === productId)
    if (!current || !recommendationPublicId || current.rejecting) return
    const reasonOptions = [
      { code: 'not_now', label: '这次不需要', persistent: false },
      { code: 'dislike', label: '不喜欢这个', persistent: true },
      { code: 'allergy_or_cannot_consume', label: '过敏或不能饮用', persistent: true },
    ]
    const selectedIndex = await new Promise((resolve) => (this.dialogs || wx).showActionSheet({
      itemList: reasonOptions.map((item) => item.label),
      success: (result) => resolve(result.tapIndex),
      fail: () => resolve(-1),
    }))
    if (!this.isCurrentTableRequest(tableRequest)) return
    const selectedReason = reasonOptions[selectedIndex]
    if (!selectedReason) return
    if (selectedReason.persistent) {
      const confirmed = await new Promise((resolve) => (this.dialogs || wx).showModal({
        title: '保存为我的长期限制？',
        content: selectedReason.code === 'allergy_or_cannot_consume'
          ? `以后不会再向您推荐“${current.name}”。请注意：这不是医疗过敏档案，点单时仍需主动核对成分。`
          : `以后不会再向您推荐“${current.name}”，可在“我的今晚”随时撤回。`,
        confirmText: '确认保存',
        success: (result) => resolve(result.confirm),
        fail: () => resolve(false),
      }))
      if (!this.isCurrentTableRequest(tableRequest)) return
      if (!confirmed) return
    }
    this.setData({
      error: '',
      recommendations: this.data.recommendations.map((item) => (
        item.productId === productId ? Object.assign({}, item, { rejecting: true }) : item
      )),
    })
    try {
      await recordRecommendationEvent(recommendationPublicId, 'rejected', productId, {
        surface: 'guest_order_recommendations',
        action: selectedReason.persistent ? 'explicit_product_restriction' : 'dismiss_for_current_session',
      }, selectedReason.code)
      if (!this.isCurrentTableRequest(tableRequest)) return
      if (this.data.recommendationPublicId !== recommendationPublicId) return
      const attribution = this.data.recommendationAttribution
      this.setData({
        recommendations: this.data.recommendations.filter((item) => item.productId !== productId),
        recommendationAttribution: attribution && attribution.recommendationPublicId === recommendationPublicId
          && attribution.selectedProductId === productId ? null : attribution,
      })
    } catch (error) {
      if (!this.isCurrentTableRequest(tableRequest)) return
      if (this.data.recommendationPublicId !== recommendationPublicId) return
      this.setData({
        error: customerErrorMessage(error, '暂时无法记录，请稍后再试'),
        recommendations: this.data.recommendations.map((item) => (
          item.productId === productId ? Object.assign({}, item, { rejecting: false }) : item
        )),
      })
    }
  },

  async changeQuantity(event) {
    const request = this.currentTableRequest()
    if (request && !this.isCurrentTableRequest(request)) return this.refreshRescannedCart(request)
    if (this.data.checkoutLocked) return showPendingCheckoutNotice(this.dialogs)
    const productId = event.currentTarget.dataset.id
    const delta = Number(event.currentTarget.dataset.delta)
    const product = this.data.products.find((item) => item.productId === productId)
    if (delta > 0 && (!product || !product.available)) {
      ;(this.dialogs || wx).showToast({ title: '这款商品当前暂不可点', icon: 'none' })
      return
    }
    if(delta>0&&product&&product.productKind==='bundle'){
      this.setData({ detailProduct:Object.assign(resetBundleChoiceSelections(product),{ selectionSource:'cart_plus' }),
        detailSelectionsComplete:(product.bundleChoiceGroups||[]).length===0,detailEditUnitIndex:-1,cartExpanded:false,
        checkoutConfirmVisible:false })
      return
    }
    const item = this.data.cart.find((line) => line.productId === productId)
    if (!item) return
    const attribution = this.data.recommendationAttribution
    const removedSelectedRecommendation = Boolean(
      item && item.quantity + delta <= 0 && attribution
      && attribution.recommendationPublicId === this.data.recommendationPublicId
      && attribution.selectedProductId === productId,
    )
    if (!await this.adjustSharedCart(productId, delta)) return
    if (removedSelectedRecommendation) {
      // Only an explicit removal of the selected recommendation is an ignored fact.
      // Quantity reductions that leave the item in the cart are ambiguous and are not inferred.
      recordRecommendationEvent(attribution.recommendationPublicId, 'ignored', productId, {
        surface: 'guest_order_cart',
        action: 'removed_selected_recommendation',
      }, 'removed_from_cart').catch(() => {})
    }
  },

  onCheckoutNoteInput(event) {
    if (this.data.busy || this.data.checkoutLocked) return
    this.setData({ checkoutNote: String(event.detail.value || '').slice(0, 500) })
  },
  onLineNoteInput(event) {
    if (this.data.busy || this.data.checkoutLocked || this.data.cartWritesFrozen) return
    const portionId = event.currentTarget.dataset.portion
    if (!this.data.cart.some(line => (line.portionIds || []).includes(portionId))) return
    this.checkoutLineNotes = Object.assign({}, this.checkoutLineNotes, { [portionId]: String(event.detail.value || '').slice(0, 300) })
    this.setData({ cart: this.data.cart.map(line => Object.assign({}, line, {
      noteUnits: (line.noteUnits || []).map(unit => unit.portionId === portionId ? Object.assign({}, unit, { note: this.checkoutLineNotes[portionId] }) : unit),
    })) })
  },
  updateCart(cart, sharedCart) {
    const couponScope = tableSessionCacheScope()
    // A delayed poll/write response cannot undo an accepted revision. A new
    // table session has its own independent generation/version sequence.
    if (sharedCart && this.cartSnapshotScope === couponScope
      && (Number(sharedCart.generation) < this.data.cartGeneration
        || (Number(sharedCart.generation) === this.data.cartGeneration
          && Number(sharedCart.version) < this.data.cartVersion))) return false
    this.cartSnapshotScope = couponScope
    const noteScope = couponScope + ':' + (sharedCart ? sharedCart.generation : this.data.cartGeneration)
    if (noteScope !== this.checkoutNoteScope || !cart.length) {
      this.checkoutNoteScope = noteScope
      this.checkoutLineNotes = {}
      this.setData({ checkoutNote: '', editingNoteProduct: '' })
    }
    const retainedNotes = {}
    cart = cart.map(line => Object.assign({}, line, { noteUnits: (line.portionIds || []).map((portionId, index) => {
      const note = (this.checkoutLineNotes || {})[portionId] || ''
      if (note) retainedNotes[portionId] = note
      return { portionId, label: line.quantity > 1 ? '第' + (index + 1) + '份备注' : '菜品备注', note }
    }) }))
    this.checkoutLineNotes = retainedNotes
    const checkoutCartChanged = this.checkoutCouponScope !== couponScope || (sharedCart && (Number(sharedCart.version) !== this.data.cartVersion || Number(sharedCart.generation) !== this.data.cartGeneration))
    if (checkoutCartChanged) {
      const quote=this.data.couponQuote
      if(sharedCart && quote && this.assistedQuoteId && quote.id===this.assistedQuoteId && this.data.checkoutConfirmVisible && !this.data.busy && !this.data.checkoutLocked
        && (quote.generation!==sharedCart.generation || quote.version!==sharedCart.version)){
        const saved=currentVisitRecord(ASSISTED_CONFIRM_KEY)
        if(saved && saved.quoteId===quote.id)this.expireStaffPoints(saved.id,ASSISTED_CART_CHANGED)
        this.assistedQuoteId=null
        this.closeCheckoutConfirm()
      }
      this.ticketPreviewRequest = null
      this.setData({ ticketPreview: null, ticketPreviewLoading: false, ticketPreviewError: false })
      this.invalidateCheckoutCoupons(this.checkoutCouponScope !== couponScope, this.data.couponSelections.length > 0 || !!this.data.pointsInput || this.data.couponNeedsReview || this.data.couponQuote && this.data.couponQuote.sourceType === 'channel_quote')
      this.checkoutCouponScope = couponScope
    }
    const credit = sharedCart && sharedCart.prepayment
    const location = sharedCart && sharedCart.tableLocation || credit
    if (location && location.tableCode) {
      const table = Object.assign({}, this.data.table, { code: location.tableCode, displayName: location.tableDisplayName })
      const stored = getTableSession()
      rememberTableConnection({ status: 'active', table, cartScope: stored.cartScope })
      this.setData({ table, tableCode: location.tableCode })
      if (credit && credit.locationVersion > 0 && credit.initialFundingRequiredMinor > 0 && this.transferFundingPrompt !== stored.cartScope + ':' + credit.locationVersion) {
        this.transferFundingPrompt = stored.cartScope + ':' + credit.locationVersion
        ;(this.dialogs || wx).showModal({ title: '转台补款提醒', content: '当前桌位 ' + credit.tableCode + '，还需补足 ¥' + (credit.initialFundingRequiredMinor / 100).toFixed(2) + '。补款可继续抵扣商品。', confirmText: '核对补款', success: () => {} })
      }
    }
    const serverTotal = sharedCart && Number(sharedCart.totalAmountMinor)
    const total = Number.isSafeInteger(serverTotal) && serverTotal >= 0
      ? serverTotal
      : cart.reduce((sum, item) => sum + item.subtotalAmountMinor, 0)
    this.inviteEligibleMinor = sharedCart && sharedCart.eligibleMenuAmountMinor
    const attribution = this.data.recommendationAttribution
    const cartQuantityByProduct = {}
    for (const line of cart) {
      cartQuantityByProduct[line.productId] = (cartQuantityByProduct[line.productId] || 0) + line.quantity
    }
    this.setData({
      cartQuantityByProduct,
      invitePoints: this.data.checkoutMemberInviteVisible ? invitePoints(this.invitePolicy,this.inviteEligibleMinor) : 0,
      cart,
      prepayment: sharedCart && sharedCart.prepayment || null,
      prepaymentAmount: this.data.prepaymentAmount || (sharedCart && sharedCart.prepayment && sharedCart.prepayment.initialFundingRequiredMinor > 0 ? (sharedCart.prepayment.initialFundingRequiredMinor / 100).toFixed(2) : ''),
      minimumSpendMessage: [sharedCart && sharedCart.ticketRequired ? '本场仅限持票桌点单。同桌都可以点单。' : '',
        sharedCart && sharedCart.prepayment ? sharedCart.prepayment.message : sharedCart && sharedCart.minimumSpend ? sharedCart.minimumSpend.message : ''].filter(Boolean).join(' '),
      cartTotal: money(total),
      cartTotalCompact: compactMoney(total),
      cartCount: cart.reduce((sum, item) => sum + item.quantity, 0),
      couponReviewRequired: cart.some(item => !item.available),
      cartExpanded: false,
      checkoutConfirmVisible: cart.length || this.data.couponEntryOpen ? this.data.checkoutConfirmVisible : false,
      checkoutMemberInviteVisible: this.data.checkoutMemberInviteVisible && (this.data.inviteSource !== 'checkout' || cart.length > 0),
      cartVersion: sharedCart ? Number(sharedCart.version || 0) : this.data.cartVersion,
      cartGeneration: sharedCart ? Number(sharedCart.generation || 0) : this.data.cartGeneration,
      cartWritesFrozen: Boolean(sharedCart && sharedCart.guestWritesFrozen),
      recommendationAttribution: attribution && cart.some((item) => item.productId === attribution.selectedProductId)
        ? attribution
        : null,
    })
    const displayed=this.data.assistedPointsProposal
    if(sharedCart && displayed && !this.staffAdoption && staffCartRevision(displayed,this.data.cartGeneration,this.data.cartVersion)<0){
      this.expireStaffPoints(displayed.id,ASSISTED_CART_CHANGED)
    }
    if (checkoutCartChanged && this.data.checkoutConfirmVisible && cart.length) {
      void this.readCheckoutCouponAvailability()
      void this.readTicketCheckout()
    }
    return true
  },

  async refreshSharedCart(silent, request) {
    const expected = request || this.currentTableRequest()
    if (!expected || !this.isCurrentTableRequest(expected)
      || this.data.connectionState !== 'active' || this.data.checkoutLocked) return false
    const recovery = this.cartRecovery
    try {
      const sharedCart = await readSharedCartWithRetry(() => this.isCurrentTableRequest(expected)
        && !this.data.checkoutLocked && !this.data.cartSyncing && !this.sharedCartPollFailures)
      if (!this.isCurrentTableRequest(expected) || this.data.checkoutLocked) return false
      if (this.updateCart(sharedCartView(sharedCart, this.data.products), sharedCart) === false) return false
      // Only a read started after the conflict can restore checkout readiness.
      if (recovery && this.cartRecovery === recovery) {
        this.cartRecovery = null
        this.setData({ orderReady: recovery.orderReady, error: this.data.error===ASSISTED_CART_CHANGED ? ASSISTED_CART_CHANGED : '本桌购物车已刷新，请核对后再操作。' })
      }
      return true
    } catch (error) {
      if (!silent && this.isCurrentTableRequest(expected)) this.setData({ error: customerErrorMessage(error, '购物车暂时无法同步，请稍后重试') })
      return false
    }
  },

  async recoverSharedCart(message, ownsOperation) {
    const request = this.currentTableRequest()
    if (!request || !this.isCurrentTableRequest(request) || !ownsOperation()) return false
    const orderReady = this.cartRecovery ? this.cartRecovery.orderReady : this.data.orderReady !== false
    this.cartRecovery = { orderReady }
    this.setData({ firstPageAddReady: false, orderReady: false, checkoutConfirmVisible: false })
    const refreshed = await this.refreshSharedCart(true, request)
    if (!this.isCurrentTableRequest(request) || !ownsOperation()) return false
    if(!refreshed || this.data.error!==ASSISTED_CART_CHANGED)this.setData({ error: refreshed ? message : '购物车暂未刷新，请点此重试，核对最新商品和桌账后再提交。' })
    this.startMenuWindowRefresh(request)
    this.startSharedCartPolling(request)
    return refreshed
  },

  async adjustSharedCart(productId, delta,bundleSelections=[]) {
    if ((this.data.orderReady === false && !(this.data.firstPageAddReady && delta === 1 && this.data.products.some(p => p.productId === productId && p.available))) || this.data.busy || this.data.checkoutLocked) return false
    const tableRequest = this.currentTableRequest()
    if (!tableRequest || !this.isCurrentTableRequest(tableRequest)) return false
    if (this.data.cartSyncing) return false
    if (this.data.cartWritesFrozen) {
      this.setData({ error: '服务人员正在核对本桌点单，暂时只能查看购物车。' })
      return false
    }
    const writeGuard = this.ensureTableRequestGuard()
    const write = writeGuard.beginWrite(tableRequest.scope, 'cart')
    this.setData({ cartSyncing: true, cartUpdatingProductId: productId, error: '' })
    const feedbackStartedAt = Date.now()
    try {
      const sharedCart = await adjustSharedCart(
        productId, delta, this.data.cartGeneration, this.data.cartVersion, randomId('shared-cart-adjust'),bundleSelections,
      )
      if (!writeGuard.isCurrentWrite(write)) return false
      this.recordOrderTiming('add', feedbackStartedAt, true)
      this.updateCart(sharedCartView(sharedCart, this.data.products), sharedCart)
      return true
    } catch (error) {
      this.recordOrderTiming('add', feedbackStartedAt, false)
      if (!writeGuard.isCurrentWrite(write)) return false
      if (error && error.code === 'SHARED_CART_VERSION_CONFLICT') {
        await this.recoverSharedCart('同桌购物车已经更新，已为你刷新，请确认后再操作。',
          () => writeGuard.isCurrentWrite(write))
      } else if (uncertainCartWrite(error)) {
        await this.recoverSharedCart('本桌购物车已刷新，请核对后再操作。', () => writeGuard.isCurrentWrite(write))
      } else {
        this.setData({ error: customerErrorMessage(error, '购物车暂时无法更新，请稍后重试') })
      }
      return false
    } finally { if (writeGuard.finishWrite(write)) this.setData({ cartSyncing: false, cartUpdatingProductId: '' }) }
  },

  async clearCart() {
    if (this.data.orderReady === false || this.data.busy) return
    if (!this.data.cart.length || this.data.cartSyncing || this.data.clearingCart
      || this.data.checkoutLocked || this.data.cartWritesFrozen) return
    const currentRequest = this.currentTableRequest()
    if (!currentRequest || !this.isCurrentTableRequest(currentRequest)) return
    // Copy the request: same-table rebasing can mutate the active object while the modal is open.
    const tableRequest = Object.assign({}, currentRequest)
    const expectedGeneration = this.data.cartGeneration
    const expectedVersion = this.data.cartVersion
    const confirmed = await new Promise((resolve) => (this.dialogs || wx).showModal({
      title: '清空本桌购物车？',
      content: '同桌顾客当前加入的商品都会被移除；已提交的订单不会受影响。',
      confirmText: '清空',
      confirmColor: '#315d46',
      success: (result) => resolve(Boolean(result.confirm)),
      fail: () => resolve(false),
    }))
    if (!confirmed || !this.isCurrentTableRequest(tableRequest)) return
    if (this.data.cartSyncing || this.data.clearingCart || this.data.busy
      || this.data.checkoutLocked || this.data.cartWritesFrozen) return
    if (this.data.cartGeneration !== expectedGeneration || this.data.cartVersion !== expectedVersion) {
      this.setData({ error: '同桌购物车已经更新，未执行清空，请核对后重新操作。' })
      return
    }
    const writeGuard = this.ensureTableRequestGuard()
    const write = writeGuard.beginWrite(tableRequest.scope, 'cart')
    this.setData({ cartSyncing: true, clearingCart: true, error: '' })
    try {
      const sharedCart = await clearSharedCart(
        expectedGeneration, expectedVersion, randomId('shared-cart-clear'),
      )
      if (!writeGuard.isCurrentWrite(write)) return
      this.updateCart(sharedCartView(sharedCart, this.data.products), sharedCart)
      ;(this.dialogs || wx).showToast({ title: '已清空本桌购物车', icon: 'none' })
    } catch (error) {
      if (!writeGuard.isCurrentWrite(write)) return
      if (error && error.code === 'SHARED_CART_VERSION_CONFLICT') {
        await this.recoverSharedCart('同桌购物车已经更新，未执行清空，已为你刷新。',
          () => writeGuard.isCurrentWrite(write))
      } else if (uncertainCartWrite(error)) {
        await this.recoverSharedCart('本桌购物车已刷新，请核对后再操作。', () => writeGuard.isCurrentWrite(write))
      } else {
        this.setData({ error: customerErrorMessage(error, '购物车暂时无法清空，请稍后重试') })
      }
    } finally { if (writeGuard.finishWrite(write)) this.setData({ cartSyncing: false, clearingCart: false }) }
  },

  async removeCartLine(event) {
    if (this.data.orderReady === false || this.data.busy) return
    if (this.data.cartSyncing || this.data.checkoutLocked || this.data.cartWritesFrozen) return
    const productId=event.currentTarget.dataset.id
    const item=this.data.cart.find((line)=>line.productId===productId)
    if (!item) return
    const tableRequest = this.currentTableRequest()
    if (!tableRequest || !this.isCurrentTableRequest(tableRequest)) return
    const writeGuard = this.ensureTableRequestGuard()
    const write = writeGuard.beginWrite(tableRequest.scope, 'cart')
    this.setData({ cartSyncing:true,error:'' })
    try {
      const sharedCart=await removeSharedCartLine(
        productId,this.data.cartGeneration,this.data.cartVersion,randomId('shared-cart-remove'),
      )
      if (!writeGuard.isCurrentWrite(write)) return
      this.updateCart(sharedCartView(sharedCart,this.data.products),sharedCart)
      ;(this.dialogs || wx).showToast({ title:'已移除这件商品',icon:'none' })
    } catch (error) {
      if (!writeGuard.isCurrentWrite(write)) return
      if (error&&error.code==='SHARED_CART_VERSION_CONFLICT') {
        await this.recoverSharedCart('同桌购物车已经更新，已为你刷新，请确认后再操作。',
          () => writeGuard.isCurrentWrite(write))
      } else if (uncertainCartWrite(error)) {
        await this.recoverSharedCart('本桌购物车已刷新，请核对后再操作。', () => writeGuard.isCurrentWrite(write))
      } else {
        this.setData({ error:customerErrorMessage(error,'这件商品暂时没有移除，请稍后重试') })
      }
    } finally { if (writeGuard.finishWrite(write)) this.setData({ cartSyncing:false }) }
  },

  openService() { wx.navigateTo({ url: '/pages/service/index' }) },
  openStatus() { wx.navigateTo({ url: '/pages/status/index' }) },
  openAccount() { wx.navigateTo({ url: '/pages/account/index' }) },
  openBenefits() { wx.switchTab({ url: '/pages/profile/index' }) },
  toggleCart() { this.openCartDetails() },

  openCartDetails() {
    if (!this.data.cart.length) return
    const request = this.currentTableRequest()
    if (request && !this.isCurrentTableRequest(request)) return this.refreshRescannedCart(request)
    this.setData({ checkoutConfirmVisible: true, cartExpanded: false, error: '' })
    void this.readCheckoutCouponAvailability()
    void this.readTicketCheckout()
    this.loadCheckoutUpgrade()
  },

  hasSeenOrderInvite() {
    const key = 'mbox.order.membership-invite.v1:' + commandIdentityScope()
    const scope = tableSessionCacheScope()
    if (this.lastOrderInvite === key + ':' + scope) return true
    try { return wx.getStorageSync(key) === scope } catch (_) { return false }
  },

  openMenuMembershipInvite() {
    this.maybeInviteCheckoutMember(this.currentTableRequest(), 'menu')
  },

  maybeInviteCheckoutMember(request, source = 'checkout', resume = false) {
    if (!request || !this.isCurrentTableRequest(request) || this.data.membershipStatus !== 'nonmember'
      || !this.data.membershipTerms || !this.data.orderReady || this.data.connectionState !== 'active'
      || this.data.cartWritesFrozen || this.data.checkoutLocked || (source === 'checkout' && !this.data.cart.length)) return false
    if (this.data.checkoutMemberInviteVisible || (!resume && this.hasSeenOrderInvite())) return false
    if (!resume) {
      const key = 'mbox.order.membership-invite.v1:' + commandIdentityScope()
      const scope = tableSessionCacheScope()
      this.lastOrderInvite = key + ':' + scope
      try { wx.setStorageSync(key, scope) } catch (_) { /* This page still remembers the invitation. */ }
      this.checkoutInviteFunnelScope = request.scope
      this.membershipInviteScene = {product:'product_membership',menu:'menu_membership',checkout:'membership'}[source]
      reportCheckoutChoice(this.membershipInviteScene,'shown')
    }
    this.setData({ checkoutMemberInviteVisible: true, checkoutConfirmVisible: false, cartExpanded: false,
      checkoutEnrollMessage: '', checkoutEnrollBusy: false, checkoutStaleTermsVersion: 0, menuInviteAvailable: false, invitePoints: 0, inviteSource: source, inviteRedemption: '' })
    void this.loadCheckoutEarningPolicy(request)
    return true
  },

  async loadCheckoutEarningPolicy(request) {
    if (!request || !this.isCurrentTableRequest(request)) return
    this.invitePolicy = null
    this.setData({invitePoints: 0, inviteRedemption: '', redemptionMinorPerPoint: 0})
    try {
      const {earningPolicy, ruleDisplay} = await getMiniLoyaltyPolicy()
      if (!this.data.checkoutMemberInviteVisible || !this.isCurrentTableRequest(request)) return
      this.invitePolicy = earningPolicy
      const redemption = earningPolicy && earningPolicy.redemptionPaused === false && ruleDisplay
      const rate = redemption && redemption.redemptionMinorPerPoint
      this.setData({invitePoints: invitePoints(earningPolicy, this.inviteEligibleMinor),
        inviteRedemption: redemption && redemption.redemption || '',
        redemptionMinorPerPoint: Number.isSafeInteger(rate) && rate > 0 ? rate : 0})
    } catch (_) { /* The invitation works without an estimate. */ }
  },
  keepCheckoutMemberInviteOpen() {},

  async skipCheckoutMembership() {
    if (!this.data.checkoutMemberInviteVisible || this.data.checkoutEnrollBusy) return
    reportCheckoutChoice(this.membershipInviteScene,'skipped')
    await this.resumeAfterMembershipInvite()
  },

  async resumeAfterMembershipInvite() {
    this.setData({ checkoutMemberInviteVisible: false })
    if (this.data.inviteSource === 'checkout') await this.openCheckout()
  },

  readCheckoutMembershipDocument(event) {
    const request = this.currentTableRequest()
    if (!this.data.checkoutMemberInviteVisible || this.data.checkoutEnrollBusy || !this.isCurrentTableRequest(request)) return
    this.membershipDocumentReturn = {scope: request.scope, source: this.data.inviteSource,
      productId: this.data.inviteSource === 'product' && this.data.detailProduct && this.data.detailProduct.productId}
    const url = event.currentTarget.dataset.document === 'privacy' ? '/pages/privacy/index' : '/pages/membership-terms/index?source=mini_menu&action=view'
    wx.navigateTo({url, fail: () => { this.membershipDocumentReturn = null }})
  },

  async refreshCheckoutTerms() {
    const request = this.currentTableRequest()
    if (!this.data.checkoutMemberInviteVisible || !this.data.checkoutStaleTermsVersion || !this.isCurrentTableRequest(request)) return
    const rejectedVersion = this.data.checkoutStaleTermsVersion
    const current = () => this.isCurrentTableRequest(request) && this.data.checkoutMemberInviteVisible && this.data.checkoutStaleTermsVersion === rejectedVersion
    try {
      const terms = await getMembershipTerms()
      if (!current()) return
      if (!terms || !terms.version || terms.version === rejectedVersion) throw new Error()
      this.setData({ membershipTerms: terms, checkoutStaleTermsVersion: 0, checkoutEnrollMessage: '协议已更新，请阅读后重新确认加入。' })
    } catch (_) {
      if (current()) this.setData({ checkoutEnrollMessage: '新版协议暂未读到，可以重试或先继续点单。' })
    }
  },

  async joinFromCheckout(event) {
    const request = this.currentTableRequest()
    const terms = this.data.membershipTerms
    if (!this.data.checkoutMemberInviteVisible || this.data.checkoutEnrollBusy || this.data.checkoutStaleTermsVersion || !terms || !this.isCurrentTableRequest(request)) return
    const {code,message} = readWechatPhoneAuthorization(event, '已取消授权，你可以直接下单。')
    if (!code) {
      if (/deny|cancel/i.test(String(event && event.detail && event.detail.errMsg || ''))) {
        reportCheckoutChoice(this.membershipInviteScene,'declined')
        await this.resumeAfterMembershipInvite()
      } else this.setData({checkoutEnrollMessage:message})
      return
    }
    this.setData({checkoutEnrollBusy:true,checkoutEnrollMessage:''})
    try {
      const result = await enrollMembership(terms.version,'mini_menu',code)
      if (!this.isCurrentTableRequest(request) || !this.data.checkoutMemberInviteVisible) return
      if (!result || !result.membership) throw new Error('暂时无法确认会员状态，请重试')
      reportCheckoutChoice(this.membershipInviteScene,'joined')
      this.setData({membershipStatus:'member'})
      ;(this.dialogs || wx).showToast({title:'已加入会员',icon:'success'})
      await this.resumeAfterMembershipInvite()
    } catch (error) {
      if (this.isCurrentTableRequest(request)) this.setData({
        checkoutEnrollMessage: customerErrorMessage(error,'暂时无法加入，请稍后再试。'),
        checkoutStaleTermsVersion: error && error.code === 'MEMBERSHIP_TERMS_STALE' ? terms.version : 0,
      })
    } finally {
      if (this.isCurrentTableRequest(request)) this.setData({checkoutEnrollBusy:false})
    }
  },

  issuedCouponAttemptStorageKey() {
    const principal = wx.getStorageSync('mbox.wechat.identity.principal.v1') || {}
    return 'mbox.issued-coupon-add.v1:' + tableSessionCacheScope() + ':' + (principal.principalId || principal.memberId || 'guest')
  },
  restoreIssuedCouponAttempt() {
    if (this.data.orderReady === false || !this.currentTableRequest()) return
    let attempt
    try { attempt = wx.getStorageSync(this.issuedCouponAttemptStorageKey()) } catch (_error) { return }
    if (attempt && !attempt.resolved && typeof attempt.productId === 'string' && typeof attempt.issuedCouponBenefitId === 'string' && Array.isArray(attempt.bundleSelections)) {
      this.setData({ issuedCouponPending: attempt, cartSyncing: false, couponEntryOpen: true, checkoutConfirmVisible: true, couponPickerOpen: true,
        couponError: '请先查看购物车，确认这份商品是否已经加入。' })
    } else this.setData({ issuedCouponPending: null, ...(this.data.issuedCouponPending ? { cartSyncing: false } : {}) })
  },
  async openIssuedCouponEntry(benefitId) {
    if (this.data.orderReady === false || this.data.busy || this.data.cartSyncing || this.data.checkoutLocked || this.data.cartWritesFrozen) return
    const request = this.currentTableRequest()
    if (!request || !this.isCurrentTableRequest(request)) return
    this.restoreIssuedCouponAttempt()
    this.setData({ checkoutConfirmVisible: true, couponEntryOpen: true, cartExpanded: false, error: '' })
    await this.openCheckoutCoupons(typeof benefitId === 'string' ? benefitId : null)
    if (this.isCurrentTableRequest(request)) { this.setData({ couponEntryOpen: true }); return !this.data.couponReadFailed }
  },
  chooseIssuedCouponProduct(event) {
    if (this.data.busy || this.data.cartSyncing || this.data.issuedCouponPending) return
    const product = this.data.couponProducts.find(item => item.id === event.currentTarget.dataset.product && item.benefitId === event.currentTarget.dataset.benefit)
    if (!product) return
    if (product.productKind === 'bundle' && (product.bundleChoiceGroups || []).length) {
      this.setData({ checkoutConfirmVisible: false, detailProduct: Object.assign(resetBundleChoiceSelections(product), {
        productId: product.id, available: true, issuedCouponBenefitId: product.benefitId, selectionSource: 'issued_coupon',
        priceText: product.priceText, tasteLabels: [], bundleComponents: [], description: '使用已有兑换券，确认选款后核对原券价格。',
      }), detailInformationExpanded: false, detailSelectionsComplete: false, detailEditUnitIndex: -1 })
      return
    }
    return this.commitIssuedCouponProduct({ productId: product.id, issuedCouponBenefitId: product.benefitId, bundleSelections: [] })
  },
  retryIssuedCouponProduct() {
    if (this.data.issuedCouponPending) return this.commitIssuedCouponProduct(this.data.issuedCouponPending)
  },
  async commitIssuedCouponProduct(attempt) {
    if (this.data.orderReady === false || this.data.busy || this.data.cartSyncing || this.data.checkoutLocked || this.data.cartWritesFrozen) return false
    const request = this.currentTableRequest()
    if (!request || !this.isCurrentTableRequest(request)) return false
    if (this.data.issuedCouponPending && JSON.stringify(this.data.issuedCouponPending) !== JSON.stringify(attempt)) return false
    const storageKey = this.issuedCouponAttemptStorageKey()
    try { wx.setStorageSync(storageKey, attempt) } catch (_error) { this.setData({ couponError: '暂时无法加入购物车，请稍后再试。' }); return false }
    const guard = this.ensureTableRequestGuard(), write = guard.beginWrite(request.scope, 'cart')
    this.setData({ issuedCouponPending: attempt, cartSyncing: true, couponError: '' })
    try {
      const cart = await addIssuedCouponProduct(attempt.productId, attempt.issuedCouponBenefitId, this.data.cartGeneration, this.data.cartVersion, attempt.bundleSelections)
      try { wx.setStorageSync(storageKey, { ...attempt, resolved: true }); wx.removeStorageSync(storageKey) } catch (_error) { /* A resolved marker prevents stale intent replay after reload. */ }
      if (!guard.isCurrentWrite(write) || storageKey !== this.issuedCouponAttemptStorageKey()) return false
      this.updateCart(sharedCartView(cart, this.data.products), cart)
      const portionId = cart.issuedCouponPortionId
      const present = cart.generation === this.data.cartGeneration && this.data.cart.some(line => line.productId === attempt.productId && (line.portionIds || []).includes(portionId))
      const selections = present ? this.data.couponSelections.filter(item => item.portionId !== portionId).concat([{ portionId, benefitId: attempt.issuedCouponBenefitId }]) : this.data.couponSelections
      this.setData({ issuedCouponPending: null, couponEntryOpen: true, checkoutConfirmVisible: true, couponPickerOpen: true,
        couponSelections: selections, couponPortions: couponPortions(this.data.cart, this.data.couponItems, selections, money),
        couponQuote: null, couponQuoteTotal: '', couponNeedsReview: true,
        couponError: present ? '已加入一份并选中原券，请核对用券后金额。' : '原加入已查回，请核对当前份数并选择原券；不会再次增加商品。' })
      return true
    } catch (error) {
      const status = Number(error && (error.statusCode || error.status)), definite = status >= 400 && status < 500 && ![408, 409, 429].includes(status)
      if (definite) wx.removeStorageSync(storageKey)
      if (!guard.isCurrentWrite(write) || storageKey !== this.issuedCouponAttemptStorageKey()) return false
      this.setData({ issuedCouponPending: definite ? null : attempt, couponEntryOpen: true, checkoutConfirmVisible: true,
        couponError: customerErrorMessage(error, definite ? '原券商品暂不能加入，请核对权益或联系服务人员。' : '原加入结果未确认，请核对原加入，不要重新增加商品。') })
      if (error && error.code === 'SHARED_CART_VERSION_CONFLICT') await this.recoverSharedCart('购物车已更新，请核对原加入。', () => guard.isCurrentWrite(write))
      return false
    } finally { if (guard.finishWrite(write)) this.setData({ cartSyncing: false }) }
  },

  async refreshRescannedCart(previous) {
    // A hidden or replaced page cannot act on the new scan.
    const active = this.currentTableRequest()
    if (!previous || !active || previous.generation !== active.generation || this.isCurrentTableRequest(active)) return
    this.closeCheckoutConfirm()
    const loading = this.preparePage()
    const request = this.currentTableRequest()
    await loading
    if (!this.isCurrentTableRequest(request) || !this.data.orderReady) return
    void this.readStaffPoints()
    if (this.data.checkoutLocked) return this.checkOriginalCheckout(request)
    if (this.data.pendingPayment || this.data.error || this.data.success) return
    const message = this.data.cart.length ? '本桌购物车已刷新，请核对后再操作。' : '本桌共享购物车为空，请先加入商品'
    this.setData({ success: message })
    ;(this.dialogs || wx).showToast({ title: message, icon: 'none' })
  },

  async openCheckout() {
    if (this.data.busy || this.data.checkoutMemberInviteVisible || (!this.data.cart.length && !this.data.checkoutLocked)) return
    const tableRequest = this.currentTableRequest()
    if (!this.isCurrentTableRequest(tableRequest)) return this.refreshRescannedCart(tableRequest)
    if (this.data.checkoutLocked) return this.checkOriginalCheckout(tableRequest)
    if (this.data.orderReady === false || this.data.cartSyncing) return false
    if (this.data.cartWritesFrozen) {
      this.setData({ error: '服务人员正在核对本桌点单，完成后才能付款。' })
      return
    }
    if (this.data.cart.some((item) => !item.available && !item.couponReviewAvailable)) {
      this.setData({ error: '购物车中有暂不可用商品，请先移除后再结账。' })
      return
    }
    if (this.maybeInviteCheckoutMember(tableRequest)) return
    this.setData({ checkoutConfirmVisible: true, cartExpanded: false, error: '' })
    void this.readCheckoutCouponAvailability()
    void this.readTicketCheckout()
    this.loadCheckoutUpgrade()
  },

  closeCheckoutConfirm() {
    if (this.data.busy) return
    this.invalidateCheckoutUpgrade()
    this.checkoutCouponEpoch = (this.checkoutCouponEpoch || 0) + 1
    this.ticketPreviewRequest = null
    this.walletCheck = null
    this.couponAvailabilityRequest = null
    this.couponPickerBefore = null
    this.setData({ checkoutConfirmVisible: false, couponEntryOpen: false, couponLoading: false, pointsLoading: false, ticketPreviewLoading: false })
  },

  checkoutDraft(offerPublicId) {
    const attribution = checkoutRecommendationAttribution(offerPublicId, this.data.recommendationAttribution)
    return {
      note: this.data.checkoutNote || '',
      lineNotes: Object.entries(this.checkoutLineNotes || {}).filter(([, note]) => note.trim()).map(([portionId, note]) => ({ portionId, note: note.trim() })),
      expectedGeneration: this.data.cartGeneration,
      expectedVersion: this.data.cartVersion,
      offerPublicId: offerPublicId || null,
      prepayment: !!this.data.prepayment,
      expectedLocationVersion: this.data.prepayment ? this.data.prepayment.locationVersion : undefined,
      expectedMinimumMinor: this.data.prepayment ? this.data.prepayment.minimumMinor - this.data.prepayment.waiverMinor : undefined,
      ...(this.data.couponQuote && this.data.couponQuote.pointsUsed > 0 && this.data.couponQuote.payableMinor === 0 ? { pointsOnly: true } : {}),
      ...(this.data.couponQuote && this.data.couponQuote.sourceType === 'channel_quote' && this.data.couponQuote.payableMinor === 0 ? { channelOnly: true } : {}),
      couponQuoteId: this.data.couponQuote && this.data.couponQuote.id || null,
      ...(this.assistedQuoteId && this.data.couponQuote?.id===this.assistedQuoteId ? {staffPointsOwner:this.staffPointsOwner} : {}),
      recommendationPublicId: attribution ? attribution.recommendationPublicId : null,
      selectedRecommendationProductId: attribution ? attribution.selectedProductId : null,
      tableScope: tableSessionCacheScope(),
    }
  },

  checkoutDraftMatches(attempt) {
    if(attempt.staffPointsOwner && attempt.staffPointsOwner!==currentStaffPointsOwner())return false
    const current = this.checkoutDraft(attempt.offerPublicId)
    return Object.keys(current).every(key => JSON.stringify(current[key]) === JSON.stringify(attempt[key]))
  },

  reviewRepeatedQuantities() {
    const lines = repeatedQuantityLines(this.data.cart)
    if (!lines.length) return Promise.resolve(true)
    return new Promise((resolve) => {
      this.quantityReviewResolve = resolve
      this.setData({ quantityReviewVisible: true, quantityReviewLines: lines })
    })
  },

  confirmRepeatedQuantities() { this.finishQuantityReview(true) },
  cancelRepeatedQuantities() { this.finishQuantityReview(false) },
  finishQuantityReview(confirmed) {
    const resolve = this.quantityReviewResolve
    if (!resolve) return
    this.quantityReviewResolve = null
    this.setData({ quantityReviewVisible: false, quantityReviewLines: [] })
    resolve(confirmed === true)
  },

  async confirmCheckout() {
    if(this.staffPointsOwner && this.staffPointsOwner!==currentStaffPointsOwner()){ this.syncStaffPointsOwner(); return }
    if (!this.data.checkoutConfirmVisible || !this.data.cart.length || this.data.busy) return
    const current = this.currentTableRequest()
    if (!this.isCurrentTableRequest(current)) return this.refreshRescannedCart(current)
    const tableRequest = Object.assign({}, current)
    if (this.data.ticketPreviewLoading || this.data.pointsLoading || this.data.couponLoading) return
    if (this.data.ticketPreview?.maximumPoints && !this.data.ticketChoice) {
      this.setData({checkoutScrollTarget:''}, () => this.setData({checkoutScrollTarget:'checkout-methods'}))
      return
    }
    if (this.data.ticketChoice === 'points' && !this.data.couponQuote?.pointsUsed) {
      this.setData({pointsPickerOpen:true,pointsError:'请确认本次使用的积分'})
      return
    }
    if (this.data.orderReady === false || this.data.cartSyncing || this.data.checkoutLocked) return
    if (this.maybeInviteCheckoutMember(tableRequest)) return
    // Snapshot the final click before a prerequisite can yield to a cart poll,
    // coupon refresh or new table scan. The submitted draft stays immutable.
    const reviewedDraft = this.checkoutDraft(null)
    const operation = this.checkoutOperation = {}
    this.setData({ busy: true, error: '' })
    try {
      if (!await this.checkoutUpgradeReady()) return
      if (!this.isCurrentTableRequest(tableRequest)) return
      if (!this.couponCheckoutReady()) return
      if (!this.isCurrentTableRequest(tableRequest)) return
      if (this.data.cartWritesFrozen) {
        this.setData({ checkoutConfirmVisible: false, error: '服务人员正在核对本桌点单，完成后才能付款。' })
        return
      }
      if (this.data.cart.some((item) => !item.available && !item.couponReviewAvailable)) {
        this.setData({ error: '购物车中有暂不可用商品，请先移除后再结账。' })
        return
      }
      if (!this.checkoutDraftMatches(reviewedDraft)) {
        this.setData({ error: '确认期间购物车或优惠已变化，请重新核对后提交。' })
        return
      }
      if (!await this.reviewRepeatedQuantities()) return
      if (!this.isCurrentTableRequest(tableRequest)) return
      if (this.data.cartSyncing || this.data.cartWritesFrozen || !this.checkoutDraftMatches(reviewedDraft)) {
        this.setData({ error: '确认期间购物车或优惠已变化，请重新核对后提交。' })
        return
      }
      if (this.data.prepayment) {
        const credit = this.data.prepayment
        const payable = this.data.couponQuote ? this.data.couponQuote.payableMinor : this.data.cart.reduce((sum, item) => sum + item.subtotalAmountMinor, 0)
        const required = Math.max(credit.initialFundingRequiredMinor || 0, payable + (credit.pendingOrderDueMinor || 0) - credit.availableMinor, 0)
        if (required > 0) {
          const confirmed = await new Promise(resolve => (this.dialogs || wx).showModal({ title: '补足后完成点单', content: '本桌额度还差 ¥' + (required / 100).toFixed(2) + '。确认后补款供本桌共同点单抵扣，未消费余额按原付款处理。', confirmText: '确认补款', success: result => resolve(!!result.confirm), fail: () => resolve(false) }))
          if (!this.isCurrentTableRequest(tableRequest) || !confirmed) return
          if (!this.checkoutDraftMatches(reviewedDraft)) { this.setData({ error: '桌位或购物车已变化，请重新核对。' }); return }
          this.setData({ prepaymentAmount: (required / 100).toFixed(2), prepaymentConsent: true })
          const funding = await this.onPrepayTable()
          if (!this.isCurrentTableRequest(tableRequest)) return
          // Funding is not an order. Continue only the same reviewed intent,
          // after this payment AND a fresh server cart have been confirmed.
          if (!funding || funding.status !== 'confirmed') return
          if (this.data.orderReady === false || this.data.checkoutLocked || this.data.cartSyncing || this.data.cartWritesFrozen
            || !this.checkoutDraftMatches(reviewedDraft) || !this.couponCheckoutReady()
            || this.data.cart.some(item => !item.available && !item.couponReviewAvailable)) {
            this.setData({ success: '', error: '预付款已到账，但商品尚未提交。桌位、购物车或优惠已变化，请重新核对后提交。' })
            return
          }
          const fresh = this.data.prepayment
          const remaining = fresh && Math.max(fresh.initialFundingRequiredMinor || 0, payable + (fresh.pendingOrderDueMinor || 0) - fresh.availableMinor, 0)
          if (!fresh || !Number.isFinite(remaining) || remaining > 0) {
            this.setData({ success: '', error: '预付款已到账，但可用额度尚不足，本单未提交。请核对本桌余额和原付款，不要重复付款。' })
            return
          }
        }
      }
      // Subscription prompts stay outside the final confirm -> payment flow.
      this.setData({ checkoutConfirmVisible: false })
      this.invalidateCheckoutUpgrade()
      await this.submitOrder(null, true, null, tableRequest, reviewedDraft)
    } catch (error) {
      if (this.isCurrentTableRequest(tableRequest)) this.setData({ error: customerErrorMessage(error, '订单暂时无法提交，请稍后重试。') })
    } finally {
      if (this.checkoutOperation === operation) {
        this.checkoutOperation = null
        this.setData({ busy: false })
        if (!this.isCurrentTableRequest(tableRequest)) await this.refreshRescannedCart(tableRequest)
      }
    }
  },

  async checkOriginalCheckout(request) {
    const table = request?.scope ? request : this.currentTableRequest()
    const attempt = wx.getStorageSync(CHECKOUT_ATTEMPT_KEY)
    if (!attempt || attempt.tableScope !== tableSessionCacheScope() || !this.isCurrentTableRequest(table) || this.lookupInFlight) return
    const lookupStarted = Date.now()
    const read = this.lookupInFlight = {}
    const current = () => this.lookupInFlight === read && this.isCurrentTableRequest(table) &&
      wx.getStorageSync(CHECKOUT_ATTEMPT_KEY)?.idempotencyKey === attempt.idempotencyKey
    this.setData({lookupChecking:true,lookupMissing:false,lookupText:'正在查这笔订单'})
    try {
      const result = await getCheckoutStatus(attempt.idempotencyKey)
      if (!current()) return
      this.recordOrderTiming('find_order',lookupStarted,Boolean(result.order))
      if (result.order === null) {
        this.setData({lookupMissing:true,lookupText:'暂未查到原单，可稍后再查或请服务员核对。'})
        return
      }
      const order = result.order
      if (typeof order?.publicId !== 'string' || !order.publicId) throw new Error('订单查询结果不完整')
      const status = {paid:'已付款',unpaid:'待付款',pending:'付款确认中',partially_paid:'部分付款',refunded:'已退款',partially_refunded:'部分退款'}[order.paymentStatus] || '请查看桌账'
      const label = '已找到原单 ' + order.publicId + ' · ' + (order.status === 'cancelled' ? '已取消' : status)
      saveVisitRecord(FOUND_ORDER_KEY,order.publicId)
      wx.removeStorageSync(CHECKOUT_ATTEMPT_KEY)
      this.setData({checkoutLocked:false,checkoutConfirmVisible:false,lookupOrder:{id:order.publicId,state:order.status === 'cancelled' ? '已取消' : status},lookupText:label,success:label,error:''})
      // This lookup can finish before the initial bill. Read a bill newer than the found order.
      this.orderPaymentRead = null
      await Promise.all([this.refreshOrderPaymentState(table),this.refreshSharedCart(true,table)])
    } catch {
      if (current()) this.recordOrderTiming('find_order',lookupStarted,false)
      if (current()) this.setData({lookupText:'暂时无法核对，可再查一次或请服务员核对。'})
    } finally {
      if (this.lookupInFlight === read) {this.lookupInFlight = null; if (this.isCurrentTableRequest(table)) this.setData({lookupChecking:false})}
    }
  },
  dismissLookupResult() {
    if(this.data.lookupOrder && currentVisitRecord(FOUND_ORDER_KEY)?.id===this.data.lookupOrder.id)wx.removeStorageSync(FOUND_ORDER_KEY)
    this.setData({lookupOrder:null,success:''})
  },
  retryOriginalSubmission() {
    if (this.data.orderReady && this.data.lookupMissing && !this.data.lookupChecking && !this.data.busy) return this.retryCheckout(this.currentTableRequest())
  },
  async requestCheckoutHelp() {
    const table = this.currentTableRequest(), attempt = wx.getStorageSync(CHECKOUT_ATTEMPT_KEY)
    if (!attempt || attempt.helpRequested || this.data.helpSending || !this.isCurrentTableRequest(table) || attempt.tableScope !== tableSessionCacheScope()) return
    this.setData({helpSending:true})
    try {
      const detail = '请核对本桌点单，提交时间 ' + dateTime(attempt.createdAt) + '，核对码 ' + attempt.idempotencyKey.slice(-8)
      const response = await createServiceTask({requestType:'call_staff',detail},'checkout-help-' + attempt.idempotencyKey)
      if (!this.isCurrentTableRequest(table) || wx.getStorageSync(CHECKOUT_ATTEMPT_KEY)?.idempotencyKey !== attempt.idempotencyKey) return
      if (!['created','merged'].includes(response.data?.status)) throw new Error('暂未送达')
      wx.setStorageSync(CHECKOUT_ATTEMPT_KEY,{...attempt,helpRequested:true})
      this.setData({helpRequested:true})
    } catch { if (this.isCurrentTableRequest(table)) this.setData({lookupText:'呼叫暂未送达，可重试或直接联系现场服务员。'}) }
    finally { if (this.isCurrentTableRequest(table)) this.setData({helpSending:false}) }
  },
  async retryCheckout(request) {
    const tableRequest = request || this.currentTableRequest()
    if (!tableRequest || !this.isCurrentTableRequest(tableRequest)) return
    const attempt = wx.getStorageSync(CHECKOUT_ATTEMPT_KEY)
    if (!attempt || !Number.isSafeInteger(attempt.expectedGeneration)
      || !Number.isSafeInteger(attempt.expectedVersion)
      || attempt.tableScope !== tableSessionCacheScope()) {
      wx.removeStorageSync(CHECKOUT_ATTEMPT_KEY)
      this.setData({ checkoutLocked: false })
      return
    }
    await this.submitOrder(attempt.offerPublicId || null, false, attempt, tableRequest)
  },

  async submitOrder(offerPublicId, allowBusy, previousAttempt, request, reviewedDraft) {
    const tableRequest = Object.assign({}, request || this.currentTableRequest())
    if (!this.isCurrentTableRequest(tableRequest)) return
    if (this.data.busy && !allowBusy) return
    if (!previousAttempt && (this.data.orderReady === false || this.data.cartSyncing || this.data.checkoutLocked)) return
    const recovering = Boolean(previousAttempt && !previousAttempt.freshlyConfirmed)
    const attempt = previousAttempt || Object.assign({}, reviewedDraft || this.checkoutDraft(offerPublicId), {
      idempotencyKey: randomId('guest-order'), createdAt: new Date().toISOString(),
    })
    delete attempt.freshlyConfirmed
    if (attempt.tableScope !== tableSessionCacheScope() || (attempt.staffPointsOwner && attempt.staffPointsOwner!==currentStaffPointsOwner())) return
    const operation = this.checkoutOperation = {}
    this.setData({ busy: true })
    try {
      if (!previousAttempt && this.data.paymentStateReady === false) {
        const confirmed = await this.refreshOrderPaymentState(tableRequest)
        if (!this.isCurrentTableRequest(tableRequest)) return
        if (!confirmed) {
          this.setData({ error: '付款状态暂未确认，请稍后重试；购物车已保留。', checkoutConfirmVisible: true })
          return
        }
      }
      if (!previousAttempt && (!this.checkoutDraftMatches(attempt) || !this.couponCheckoutReady() || this.data.cartWritesFrozen)) {
        this.setData({ checkoutConfirmVisible: this.data.cart.length > 0,
          error: '确认期间购物车或优惠已变化，请核对最新商品、备注与金额后再次确认。' })
        return
      }
      // An in-flight pre-checkout bill must not overwrite the new order's
      // payment recovery record, including when retrying a persisted checkout.
      this.orderPaymentRead = null
      wx.setStorageSync(CHECKOUT_ATTEMPT_KEY, attempt)
      if(this.data.lookupOrder)this.dismissLookupResult()
      this.setData({
        busy: true,
        checkoutLocked: true, checkoutIdentityHelp: false, lookupOrder:null, lookupMissing:false,
        error: '',
        success: '',
      })
      const submitStartedAt = Date.now()
      let submitMeasured = false
      try {
        const attemptAttribution = checkoutRecommendationAttribution(attempt.offerPublicId, {
          recommendationPublicId: attempt.recommendationPublicId,
          selectedProductId: attempt.selectedRecommendationProductId,
        })
        const result = await checkoutSharedCart({
          note: attempt.note || '',
          lineNotes: attempt.lineNotes || [],
          expectedGeneration: attempt.expectedGeneration,
          expectedVersion: attempt.expectedVersion,
          ...(attempt.confirmedDuplicateOrderId ? { confirmedDuplicateOrderId: attempt.confirmedDuplicateOrderId } : {}),
          checkoutUpgradeOfferPublicId: attempt.offerPublicId,
          prepayment: attempt.prepayment === true,
          expectedLocationVersion: attempt.expectedLocationVersion,
          expectedMinimumMinor: attempt.expectedMinimumMinor,
          ...(attempt.channelOnly ? { channelOnly: true } : {}),
          ...(attempt.pointsOnly ? { pointsOnly: true } : {}),
          ...(attempt.couponQuoteId ? { couponQuoteId: attempt.couponQuoteId } : {}),
          recommendationAttribution: attemptAttribution,
        }, attempt.idempotencyKey, recovering ? undefined : () => this.checkoutOperation === operation && this.isCurrentTableRequest(tableRequest))
        this.recordOrderTiming('submit', submitStartedAt, true)
        submitMeasured = true
        if (!this.isCurrentTableRequest(tableRequest)) return
        const data = result.data || result
        if(attempt.staffPointsOwner && currentVisitRecord(ASSISTED_CONFIRM_KEY)?.quoteId===attempt.couponQuoteId){
          wx.removeStorageSync(ASSISTED_CONFIRM_KEY)
          this.staffPointsRead=null
          clearTimeout(this.staffPointsTimer)
          this.assistedQuoteId=null
        }
        if (this.checkoutInviteFunnelScope && this.checkoutInviteFunnelScope === tableRequest.scope && data.order && data.order.publicId) {
          this.checkoutInviteFunnelScope = null
          reportCheckoutChoice(this.membershipInviteScene,'order_submitted')
        }
        if ((data.prepaymentSettlement === true && data.payment === null) || ((data.pointsSettlement === true || data.channelSettlement === true) && data.payment === null && data.settlement && data.settlement.payableAmountMinor === 0)) {
          wx.removeStorageSync(CHECKOUT_ATTEMPT_KEY)
          wx.removeStorageSync(PENDING_PAYMENT_KEY)
          this.updateCart([], data.sharedCart || null)
          this.invalidateCheckoutCoupons(false, false)
          this.setData({ pendingPayment: null, checkoutLocked: false, success: data.prepaymentSettlement ? '余额支付成功' : data.channelSettlement ? '优惠已抵扣' : '积分结账成功', paymentResult: { kind: 'success', contactOrderId: data.order && data.order.publicId, mark: '✓', title: data.prepaymentSettlement ? '余额支付成功' : data.channelSettlement ? '优惠已抵扣' : '积分结账成功', copy: data.prepaymentSettlement ? '已从本桌余额扣款，订单已送出。' : data.channelSettlement ? '订单已送出，本单无需付款。' : '已使用 ' + data.pointsUsed + ' 积分，订单已送出。', canRetry: false } })
          return
        }
        const pendingPayment = {
          orderPublicId: data.order.publicId,
          paymentPublicId: data.payment && data.payment.publicId,
          retryIdempotencyKey: randomId(`guest-payment-${data.order.publicId}`),
          checkoutKind: 'guest_immediate_payment',
          paymentPresentationState: 'ready_not_presented',
          paymentPresentationInFlight: false,
          amountText: money(data.settlement && data.settlement.payableAmountMinor),
          tableScope: attempt.tableScope,
          statusText: '订单已备好，请完成付款',
          canContinue: true,
        }
        wx.setStorageSync(PENDING_PAYMENT_KEY, pendingPayment)
        wx.removeStorageSync(CHECKOUT_ATTEMPT_KEY)
        this.updateCart([], data.sharedCart || null)
        this.setData({ pendingPayment, checkoutLocked: false })
        await this.handlePaymentAction(data.payment && data.payment.providerAction, tableRequest)
      } catch (error) {
        if (!submitMeasured) this.recordOrderTiming('submit', submitStartedAt, false)
        if (!this.isCurrentTableRequest(tableRequest)) return
        const replaced = error?.code === 'ASSISTED_POINTS_REPLACED' && attempt.staffPointsOwner
        const rollback = error?.commitDisposition === 'not_committed' && error.statusCode === 409
        if (!submitMeasured && rollback && (replaced || (recovering && error.code === 'NATIVE_BUSINESS_NOT_COMMITTED'))) {
          const ownsAttempt = () => this.checkoutOperation === operation && this.isCurrentTableRequest(tableRequest)
            && (!attempt.staffPointsOwner || attempt.staffPointsOwner === currentStaffPointsOwner())
          if (!ownsAttempt() || wx.getStorageSync(CHECKOUT_ATTEMPT_KEY)?.idempotencyKey !== attempt.idempotencyKey) return
          wx.removeStorageSync(CHECKOUT_ATTEMPT_KEY)
          if (replaced) {
            const saved = currentVisitRecord(ASSISTED_CONFIRM_KEY)
            this.hideReviewedStaffQuote(attempt.couponQuoteId)
            if (saved?.quoteId === attempt.couponQuoteId) this.expireStaffPoints(saved.id, ASSISTED_REPLACED)
          }
          this.setData({checkoutLocked:false, checkoutConfirmVisible:false, lookupMissing:false, lookupText:'', helpRequested:false})
          await this.recoverSharedCart(replaced ? ASSISTED_REPLACED : '原请求未提交，请核对刷新后的购物车。', ownsAttempt)
          return
        }
        if (recovering) {
          this.setData({checkoutLocked:true, checkoutConfirmVisible:false, error:'提交结果待核对'})
          await this.checkOriginalCheckout(tableRequest)
          return
        }
        if (error && error.code === 'SHARED_CART_VERSION_CONFLICT') {
          wx.removeStorageSync(CHECKOUT_ATTEMPT_KEY)
          // A definite conflict did not submit this attempt. Release its lock
          // before refreshing: refreshSharedCart skips locked checkouts.
          this.setData({ checkoutLocked: false })
          await this.recoverSharedCart('本桌购物车已更新，请先核对最新商品和桌账，再决定是否加单。',
            () => this.checkoutOperation === operation && this.isCurrentTableRequest(tableRequest))
          return
        }
        if (error && (error.code === 'CHECKOUT_COUPON_RECONFIRM_REQUIRED' || error.code === 'COUPON_UPGRADE_REQUOTE_REQUIRED')) {
          wx.removeStorageSync(CHECKOUT_ATTEMPT_KEY)
          this.invalidateCheckoutCoupons(false, true)
          this.setData({ checkoutLocked: false, checkoutConfirmVisible: true, couponPickerOpen: false,
            error: '优惠条件已变化，本次没有创建订单。请重新核对积分或优惠券，也可取消优惠后继续。' })
          return
        }
        if (String(error && error.code || '').startsWith('CHECKOUT_UPGRADE_')) {
          wx.removeStorageSync(CHECKOUT_ATTEMPT_KEY)
          this.setData({
            error: customerErrorMessage(error, '升级内容已经变化，请重新确认后再结账。'),
            checkoutLocked: false,
          })
          return
        }
        if (error && error.code === 'GUEST_ORDER_DUPLICATE_CONFIRMATION_REQUIRED') {
          wx.removeStorageSync(CHECKOUT_ATTEMPT_KEY)
          this.setData({ checkoutLocked: false })
          await this.confirmDuplicateCheckout(error, attempt, tableRequest)
          return
        }
        if (!submitMeasured && CHECKOUT_REJECTED_BEFORE_ORDER.has(String(error && error.code || ''))) {
          wx.removeStorageSync(CHECKOUT_ATTEMPT_KEY)
          this.setData({
            checkoutIdentityHelp: error.code === 'WECHAT_IDENTITY_REQUIRED',
            error: error.code === 'WECHAT_IDENTITY_REQUIRED' ? '本次未下单，请重新扫码或请服务员协助。' : customerErrorMessage(error, '本次没有创建订单，请确认后重新提交。'),
            checkoutLocked: false,
          })
          return
        }
        this.setData({
          error: '提交结果待核对', checkoutConfirmVisible:false,
          checkoutLocked: true,
        })
        await this.checkOriginalCheckout(tableRequest)
      }
    } finally {
      // Write ownership outlives replaceable page reads. A hidden page keeps
      // its exact persisted request for recovery, but never strands busy.
      if (this.checkoutOperation === operation) {
        this.checkoutOperation = null
        this.setData({ busy: false })
        if (!this.isCurrentTableRequest(tableRequest)) await this.refreshRescannedCart(tableRequest)
      }
    }
  },

  async confirmDuplicateCheckout(error, attempt, request) {
    const conflictingOrderId = error && error.details && error.details.conflictingOrderId
    // The table guard may rebase a live request. Freeze the reviewed scope.
    const reviewedRequest = Object.assign({}, request)
    const stillReviewed = () => this.isCurrentTableRequest(reviewedRequest)
      && attempt.tableScope === tableSessionCacheScope()
      && attempt.expectedGeneration === this.data.cartGeneration
      && attempt.expectedVersion === this.data.cartVersion
    if (typeof conflictingOrderId !== 'string' || conflictingOrderId.length < 8 || conflictingOrderId.length > 128 || !stillReviewed()) {
      this.setData({ error: '同桌订单或购物车已经变化，请刷新核对后再结账。' })
      return
    }
    const confirmed = await new Promise(resolve => (this.dialogs || wx).showModal({
      title: '确认继续加单？',
      content: `本桌刚提交过相同商品（订单尾号 ${conflictingOrderId.slice(-6)}）。请先核对桌账，确认这是继续加单，避免重复点单。`,
      confirmText: '继续加单', cancelText: '返回核对',
      success: result => resolve(Boolean(result.confirm)), fail: () => resolve(false),
    }))
    if (!this.isCurrentTableRequest(reviewedRequest)) return
    if (!confirmed) { this.setData({ error: '已取消本次加单，购物车保留。' }); return }
    if (!stillReviewed()) {
      this.setData({ error: '确认期间同桌购物车已更新，请核对最新商品后重新结账。' })
      return
    }
    const confirmedAttempt = Object.assign({}, attempt, {
      idempotencyKey: randomId('guest-order'), confirmedDuplicateOrderId: conflictingOrderId, freshlyConfirmed: true,
    })
    await this.submitOrder(attempt.offerPublicId || null, true, confirmedAttempt, reviewedRequest)
  },

  async onRevokePrepayment(event) {
    if (this.data.prepaymentBusy) return
    const guard = this.currentTableRequest()
    this.setData({ prepaymentBusy: true })
    try { await revokeTablePrepayment(event.currentTarget.dataset.id); if (this.isCurrentTableRequest(guard)) { await this.refreshSharedCart(); this.setData({ success: '已停止这笔预收款的未来共享；已确认订单保持原记录，退款请联系员工办理' }) } }
    catch (error) { if (this.isCurrentTableRequest(guard)) this.setData({ error: customerErrorMessage(error, '撤销结果待核对，请重试') }) }
    finally { if (this.isCurrentTableRequest(guard)) this.setData({ prepaymentBusy: false }) }
  },
  onPrepaymentAmount(event) { this.setData({ prepaymentAmount: event.detail.value }) },
  onPrepaymentConsent(event) { this.setData({ prepaymentConsent: (event.detail.value || []).includes('shared') }) },
  async onPrepayTable() {
    if (this.data.prepaymentBusy || !this.data.prepayment) return
    const guard = this.currentTableRequest()
    if (!guard) return
    if (!this.data.prepaymentConsent) { this.setData({ error: '请先确认本桌共享预收款规则' }); return }
    const storageKey = 'mbox.table-prepayment.v1:' + tableSessionCacheScope()
    this.setData({ prepaymentBusy: true, error: '', success: '' })
    let attempt
    try {
      const ownerScope = commandIdentityScope()
      attempt = wx.getStorageSync(storageKey)
      const exists = attempt !== undefined && attempt !== null && (attempt !== '' || (typeof wx.getStorageInfoSync === 'function' && wx.getStorageInfoSync().keys.includes(storageKey)))
      if (exists && (!attempt || typeof attempt.key !== 'string' || attempt.key.length < 8
        || !Number.isSafeInteger(attempt.amount) || attempt.amount <= 0 || attempt.ownerScope !== ownerScope
        || !Number.isFinite(attempt.createdAt) || Date.now() < attempt.createdAt || Date.now() - attempt.createdAt > 23 * 3600000)) {
        throw new Error('原预付款记录无法安全恢复，请先核对原付款或联系员工，本次不会另建付款')
      }
      if (!exists) {
        const pending = this.data.prepayment.myPendingReceipts && this.data.prepayment.myPendingReceipts[0]
        const text = pending ? (pending.amountMinor / 100).toFixed(2) : String(this.data.prepaymentAmount || '')
        const amount = Math.round(Number(text) * 100)
        if (!/^\d+(\.\d{1,2})?$/.test(text) || !Number.isSafeInteger(amount) || amount <= 0) throw new Error('请输入有效的预收款金额，最多两位小数')
        attempt = { key: randomId('table-prepay'), amount, ownerScope, createdAt: Date.now(), expected: { expectedLocationVersion: this.data.prepayment.locationVersion, expectedMinimumMinor: this.data.prepayment.minimumMinor - this.data.prepayment.waiverMinor, expectedGeneration: this.data.cartGeneration, expectedVersion: this.data.cartVersion } }
        wx.setStorageSync(storageKey, attempt)
      }
      const saved = wx.getStorageSync(storageKey)
      if (!saved || saved.key !== attempt.key || saved.amount !== attempt.amount || saved.ownerScope !== ownerScope || saved.createdAt !== attempt.createdAt) throw new Error('原预付款记录无法可靠保存，本次没有提交，请重试')
      const current = () => this.isCurrentTableRequest(guard) && commandIdentityScope() === ownerScope
      const ownsAttempt = () => {
        const latest = wx.getStorageSync(storageKey)
        return latest && latest.key === attempt.key && latest.amount === attempt.amount && latest.ownerScope === ownerScope
      }
      let resolvedCleared = false
      const ownsFunding = () => current() && (resolvedCleared ? !wx.getStorageSync(storageKey) : ownsAttempt())
      let paymentConfirmed = false
      const action = await prepayTable(attempt.amount, attempt.key, attempt.expected)
      if (!current() || !ownsAttempt()) return
      if (action && action.status === 'resolved' && ['succeeded', 'partially_refunded', 'refunded', 'failed', 'closed', 'cancelled'].includes(action.terminalPaymentStatus)) {
        wx.removeStorageSync(storageKey)
        resolvedCleared = true
        paymentConfirmed = action.terminalPaymentStatus === 'succeeded'
        this.setData({ success: ['succeeded','partially_refunded','refunded'].includes(action.terminalPaymentStatus) ? '原预付款已确认，请查看最新余额' : '原付款已结束，本次未新增收款，请重新填写金额' })
      } else if (isPresentableWechatJsapiAction(action)) {
        await new Promise((resolve, reject) => wx.requestPayment(Object.assign({}, action.payload, { success: resolve, fail: reject })))
        if (!current() || !ownsAttempt()) return
        try {
          const queried = await queryPrepayment(action.paymentId)
          paymentConfirmed = !!(queried && queried.data && queried.data.status === 'succeeded'
            && (!queried.data.id || queried.data.id === action.paymentId))
        } catch (_) {
          // Provider callback may win the active-query race. Recover the exact
          // original payment command, never create a second payment intent.
          if (current() && ownsAttempt()) {
            try {
              const original = await prepayTable(attempt.amount, attempt.key, attempt.expected)
              paymentConfirmed = !!(original && original.status === 'resolved'
                && original.terminalPaymentStatus === 'succeeded' && original.paymentId === action.paymentId)
            } catch (_) { /* Unknown funding never resumes a product submission. */ }
          }
        }
        if (!ownsFunding()) return
        if (current()) this.setData({ success: '已提交付款，请查看最新余额；未确认时继续核对原付款，请勿重复付款' })
      } else {
        this.setData({ error: '预付款尚未确认，请核对原付款或联系员工处理' })
      }
      const refreshed = ownsFunding() && await this.refreshSharedCart(false, guard)
      if (!ownsFunding()) return
      if (!refreshed || !paymentConfirmed) {
        this.setData({ success: '', error: this.data.error || (action && action.status === 'resolved' && ['failed','closed','cancelled'].includes(action.terminalPaymentStatus) ? '原付款已结束，本次未新增收款，商品尚未提交。请核对后重新操作。' : '预付款结果尚待核对，商品尚未提交。请继续核对原付款，不要重复付款。') })
        return { status: 'unconfirmed' }
      }
      this.setData({ success: '预付款已到账，商品尚未提交。请完成本单确认。', error: '' })
      return { status: 'confirmed' }
    } catch (error) {
      if (error && error.code === 'TABLE_CREDIT_CHANGED' && this.isCurrentTableRequest(guard) && attempt && wx.getStorageSync(storageKey)?.key === attempt.key) { wx.removeStorageSync(storageKey); await this.refreshSharedCart() }
      if (this.isCurrentTableRequest(guard)) this.setData({ error: isWechatCancellation(error) ? '本次支付已取消，预付款尚未确认；可继续原付款或联系员工取消' : customerErrorMessage(error, '预付款结果待核对，请继续原付款') })
    } finally { if (this.isCurrentTableRequest(guard)) this.setData({ prepaymentBusy: false }) }
  },

  async handlePaymentAction(action, request) {
    const tableRequest = request || this.currentTableRequest()
    if (!tableRequest || !this.isCurrentTableRequest(tableRequest)) return
    const presentedPayment = Object.assign({}, this.data.pendingPayment)
    const ownsPayment = () => {
      const stored = wx.getStorageSync(PENDING_PAYMENT_KEY)
      return presentedPayment.tableScope === tableSessionCacheScope()
        && [this.data.pendingPayment, stored].every(pending => pending
          && pending.orderPublicId === presentedPayment.orderPublicId
          && pending.tableScope === presentedPayment.tableScope
          && pending.paymentPublicId === presentedPayment.paymentPublicId
          && pending.retryIdempotencyKey === presentedPayment.retryIdempotencyKey)
    }
    if (action && action.status === 'resolved') {
      await this.restoreResolvedPayment(action, tableRequest)
      return
    }
    if (!isPresentableWechatJsapiAction(action)) {
      const waitingForResult = !action || action.status !== 'failed'
      const networkRejected = !waitingForResult && action.failureCode === 'network_rejected'
      const identityRejected = Boolean(action && action.failureCode === 'identity_rejected')
      const configurationUnavailable = Boolean(action && action.failureCode === 'configuration_unavailable')
      const pendingPayment = Object.assign({}, this.data.pendingPayment, {
        statusText: waitingForResult ? '付款结果确认中' : '付款未完成',
        paymentPresentationState: waitingForResult ? 'result_unknown' : 'action_failed',
        networkRejected,
        paymentPresentationInFlight: false,
        canContinue: false,
      })
      wx.setStorageSync(PENDING_PAYMENT_KEY, pendingPayment)
      this.setData({ pendingPayment })
      if (!this.isCurrentTableRequest(tableRequest)) return
      this.setData({
        paymentResult: {
          kind: waitingForResult ? 'pending' : 'failed',
          handoffOrderId: networkRejected ? pendingPayment.orderPublicId : '',
          mark: waitingForResult ? '…' : '!',
          title: waitingForResult ? '正在核对付款结果'
            : networkRejected ? '当前网络未通过支付验证'
              : identityRejected ? '微信支付身份需要刷新'
                : configurationUnavailable ? '线上支付暂时不可用' : '未能发起微信支付',
          copy: waitingForResult
            ? '请在本桌账单查看原付款结果，核对期间请勿重复付款。'
            : networkRejected
              ? '本次未扣款，原订单已保留。请店员按这笔订单收款即可。'
              : identityRejected
                ? '本次没有发起扣款。请重新进入小程序刷新微信身份，或请服务员协助收款。'
                : configurationUnavailable
                  ? '本次没有发起扣款。原订单已保留，请联系服务员改用扫码、POS 或现金收款。'
                  : '本次没有发起扣款。原订单已保留，请在本桌账单核对或联系工作人员。',
          canRetry: false,
        },
      }, () => {
        if (networkRejected && this.isCurrentTableRequest(tableRequest) && this.data.paymentResult?.handoffOrderId === pendingPayment.orderPublicId) {
          reportCheckoutChoice('payment_recovery','network_refusal_shown')
        }
      })
      return
    }
    try {
      // The native sheet can hide this page. Persist the in-flight marker
      // before calling WeChat so onHide/onUnload never mistake that sheet for
      // a customer abandoning the order.
      const presentingPayment = Object.assign({}, this.data.pendingPayment, {
        paymentPresentationState: 'presenting',
        paymentPresentationInFlight: true,
        canContinue: false,
        paymentPresentationStartedAt: new Date().toISOString(),
      })
      wx.setStorageSync(PENDING_PAYMENT_KEY, presentingPayment)
      this.setData({ pendingPayment: presentingPayment })
      await new Promise((resolve, reject) => wx.requestPayment(Object.assign({}, action.payload, { success: resolve, fail: reject })))
      if (!ownsPayment()) return
      const pendingPayment = Object.assign({}, this.data.pendingPayment, {
        statusText: '微信支付已完成，正在确认到账',
        canContinue: false,
        paymentPresentationState: 'wechat_accepted',
        paymentPresentationInFlight: false,
        wechatAcceptedAt: new Date().toISOString(),
      })
      wx.setStorageSync(PENDING_PAYMENT_KEY, pendingPayment)
      this.setData({ pendingPayment, success: '' })
      // WeChat explicitly allows the subscription panel after a payment
      // callback. Keep it after payment so checkout remains one uninterrupted
      // confirm -> password flow. Authorization failure must never rewrite a
      // successful WeChat payment as a payment failure.
      const activeRequest = this.currentTableRequest()
      void this.offerOrderNotifications('order_checkout', activeRequest).catch(() => {})
      await this.confirmPaymentOutcome(pendingPayment, activeRequest)
    } catch (error) {
      if (!ownsPayment()) return
      const cancelled = isWechatCancellation(error)
      const pendingPayment = Object.assign({}, this.data.pendingPayment, {
        statusText: cancelled ? '已退出付款，原订单保留' : '付款结果确认中，请勿重复付款',
        canContinue: false,
        paymentPresentationState: cancelled ? 'cancelled' : 'result_unknown',
        paymentPresentationInFlight: false,
      })
      wx.setStorageSync(PENDING_PAYMENT_KEY, pendingPayment)
      this.setData({ pendingPayment })
      this.setData({
        error: '',
        paymentResult: {
          kind: cancelled ? 'cancelled' : 'pending',
          mark: cancelled ? '×' : '…',
          title: cancelled ? '已退出付款' : '正在核对付款结果',
          copy: cancelled
            ? '原订单已保留。你可以查看本桌账单，如需取消请联系工作人员。'
            : '请在本桌账单查看原付款结果，核对期间请勿重复付款。',
          canRetry: false,
        },
      })
    }
  },

  async restoreResolvedPayment(action, tableRequest) {
    const original = this.data.pendingPayment
    if (!original || !original.orderPublicId || original.tableScope !== tableSessionCacheScope()) {
      this.setData({ error: '已找到原结账结果，请在本桌账单核对原订单。' })
      return
    }
    const pendingPayment = Object.assign({}, original, {
      terminalPaymentStatus: action.terminalPaymentStatus,
      paymentPresentationState: 'resolved', paymentPresentationInFlight: false, canContinue: false,
      statusText: '已找到原订单，正在刷新付款状态',
    })
    wx.setStorageSync(PENDING_PAYMENT_KEY, pendingPayment)
    const checkout = wx.getStorageSync(CHECKOUT_ATTEMPT_KEY)
    if (checkout && checkout.tableScope === original.tableScope) wx.removeStorageSync(CHECKOUT_ATTEMPT_KEY)
    const abandonment = wx.getStorageSync(PENDING_GUEST_PAYMENT_ABANDONMENT_KEY)
    if (abandonment && abandonment.tableScope === original.tableScope && abandonment.orderPublicId === original.orderPublicId) {
      wx.removeStorageSync(PENDING_GUEST_PAYMENT_ABANDONMENT_KEY)
    }
    this.setData({ pendingPayment, checkoutLocked: false, paymentStateReady: false, error: '', success: '' })
    // Replace older payment reads. A late pre-checkout response cannot erase this original order.
    const read = { request: tableRequest, promise: null }
    this.orderPaymentRead = read
    read.promise = (async () => {
      try {
        const orders = await getTableOrders(original.orderPublicId)
        if (this.orderPaymentRead !== read || !this.isCurrentTableRequest(tableRequest)) return false
        const order = Array.isArray(orders) && orders.find((item) => item.publicId === original.orderPublicId)
        if (!order) throw new Error('original order readback unavailable')
        const resolvedPayment = Object.assign({}, pendingPayment, { networkRejected:order.canRequestCollectionHelp === true, statusText: '已恢复原订单，请查看本桌账单' })
        wx.setStorageSync(PENDING_PAYMENT_KEY, resolvedPayment)
        this.setData({ pendingPayment: resolvedPayment, paymentStateReady: true, paymentResult: {
          kind: 'pending', mark: '✓', title: '已恢复原订单',
          handoffOrderId: resolvedPayment.networkRejected ? original.orderPublicId : '',
          copy: '已重新读取原订单。请查看本桌账单中的最新收付款和出品进度，本次没有再次发起支付。', canRetry: false,
        } })
        return true
      } catch (_error) {
        if (this.orderPaymentRead !== read || !this.isCurrentTableRequest(tableRequest)) return false
        this.setData({ paymentResult: { kind: 'pending', mark: '…', title: '已找到原订单，正在核对状态',
          copy: '最新账单暂时无法读取，原订单恢复信息已保留。请刷新或查看本桌账单核对，不要重复支付。', canRetry: false } })
        return false
      } finally { if (this.orderPaymentRead === read) this.orderPaymentRead = null }
    })()
    await read.promise
  },

  async confirmPaymentOutcome(pendingPayment, request) {
    const tableRequest = request || this.currentTableRequest()
    if (!tableRequest || !this.isCurrentTableRequest(tableRequest)) return
    let order = null
    for (const waitMs of [0, 600, 1200]) {
      if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs))
      if (!this.isCurrentTableRequest(tableRequest)) return
      try {
        const orders = await getTableOrders(pendingPayment.orderPublicId)
        order = Array.isArray(orders)
          ? orders.find((item) => item.publicId === pendingPayment.orderPublicId) || null
          : null
      } catch (error) {
        order = null
      }
      if (orderPaymentResult(order)) break
    }
    if (!this.isCurrentTableRequest(tableRequest)) return
    const current = wx.getStorageSync(PENDING_PAYMENT_KEY)
    if (!current || current.orderPublicId !== pendingPayment.orderPublicId || current.retryIdempotencyKey !== pendingPayment.retryIdempotencyKey) return
    const result = orderPaymentResult(order)
    if (result) {
      if (!result.keepPending) wx.removeStorageSync(PENDING_PAYMENT_KEY)
      this.setData({ pendingPayment: result.keepPending ? current : null, paymentResult: result,
        success: result.kind === 'success' ? result.title : '' })
      return
    }
    const waitingPayment = Object.assign({}, pendingPayment, {
      statusText: '微信支付已完成，到账确认中',
      canContinue: false,
    })
    wx.setStorageSync(PENDING_PAYMENT_KEY, waitingPayment)
    this.setData({
      pendingPayment: waitingPayment,
      paymentResult: {
        kind: 'pending',
        mark: '…',
        title: '微信支付已完成',
        copy: '还在确认门店到账结果，此时不会让你重复付款。',
        canRetry: false,
      },
    })
  },

  showRejectedOrder() {
    const pending = this.data.pendingPayment
    if (!pending?.networkRejected || pending.tableScope !== tableSessionCacheScope()) return
    this.setData({paymentResult: {kind: 'pending', mark: '·', canRetry: false,
      title: pending.handoffRequested ? '已请店员收款' : '原单付款未完成',
      copy: pending.handoffRequested ? '店员会按原订单核对金额并收款。' : '本次未扣款，可请店员按原单收款。',
      handoffOrderId: pending.handoffRequested ? '' : pending.orderPublicId}})
  },

  async requestPaymentHandoff() {
    const pending = this.data.pendingPayment
    const guard = this.currentTableRequest()
    if (!guard || !pending || !pending.networkRejected || pending.tableScope !== tableSessionCacheScope()
      || this.data.paymentResult?.handoffOrderId !== pending.orderPublicId || this.paymentHandoffInFlight) return
    this.paymentHandoffInFlight = true
    this.setData({ paymentHandoffBusy: true })
    const isCurrent = () => this.isCurrentTableRequest(guard) && this.data.pendingPayment?.orderPublicId === pending.orderPublicId
    try {
      await createServiceTask({ requestType: 'call_staff', relatedOrderPublicId: pending.orderPublicId })
      if (isCurrent()) {
        reportCheckoutChoice('payment_recovery','handoff_accepted')
        const updated = { ...this.data.pendingPayment, handoffRequested: true }
        wx.setStorageSync(PENDING_PAYMENT_KEY, updated)
        this.setData({pendingPayment: updated})
      }
      if (isCurrent() && this.data.paymentResult?.handoffOrderId === pending.orderPublicId) {
        this.setData({ paymentResult: { kind: 'pending', mark: '✓', title: '已请店员收款',
          copy: '店员会按原订单核对金额并收款。', canRetry: false } })
      }
    } catch (error) {
      if (isCurrent()) {
        await this.refreshOrderPaymentState(guard)
        if (isCurrent() && this.data.paymentResult?.handoffOrderId === pending.orderPublicId) {
          this.setData({ paymentResult: { ...this.data.paymentResult,
            copy: customerErrorMessage(error, '暂时无法确认店员是否收到，可查看原单或再试一次。') } })
        }
      }
    } finally {
      this.paymentHandoffInFlight = false
      this.setData({ paymentHandoffBusy: false })
    }
  },

  closePaymentResult() { this.setData({ paymentResult: null }) },

  openPaymentResultAccount() {
    this.setData({ paymentResult: null })
    this.openAccount()
  },

  async retryPaymentFromResult() {
    this.setData({ paymentResult: null })
    this.openCheckout()
  },

  async offerOrderNotifications(context, request) {
    if (request && !this.isCurrentTableRequest(request)) return
    if (context === 'order_selection' && !(this.data.wechatOrderSelectionPromptOptions || []).length) return
    const promptKey = `${tableSessionCacheScope()}:${context}`
    if (!this._notificationPromptContexts) this._notificationPromptContexts = new Set()
    if (this._notificationPromptContexts.has(promptKey)) return
    this._notificationPromptContexts.add(promptKey)
    // A customer may opt into one benefit-oriented bundle while choosing, and
    // a different payment-oriented bundle when committing the order.  Neither
    // creates a second sheet for the same customer action.
    await this.ensureBalanceNotificationAuthorizations(context, request)
  },

  async ensureBalanceNotificationAuthorizations(context, request) {
    const tableRequest = request || this.currentTableRequest()
    if (!tableRequest || !this.isCurrentTableRequest(tableRequest)) return
    let options = context === 'order_selection'
      ? this.data.wechatOrderSelectionPromptOptions
      : this.data.wechatNotificationPromptOptions
    if (context === 'order_selection' && (!options || !options.length)) return
    if (!options || !options.length) {
      try {
        const prompts = await Promise.all([
          getWechatNotificationPrompt(context === 'order_selection' ? 'order_selection' : 'order_checkout'),
          getWechatNotificationPrompt('coupon_open'),
          getWechatNotificationPrompt('member_card'),
        ])
        options = mergeWechatNotificationPromptOptions(
          prompts[0] && extractPromptPresentation(prompts[0]),
          prompts[1] && extractPromptPresentation(prompts[1]),
          prompts[2] && extractPromptPresentation(prompts[2]),
        )
      } catch (_error) {
        options = []
      }
    }
    if (!this.isCurrentTableRequest(tableRequest)) return
    const result = await requestWechatSubscription(options || [])
    if (!this.isCurrentTableRequest(tableRequest) || !result.outcomes.length) return
    this.setData({
      wechatNotificationPromptOptions: applyWechatSubscriptionOutcomes(
        this.data.wechatNotificationPromptOptions, result.outcomes,
      ),
      wechatOrderSelectionPromptOptions: applyWechatSubscriptionOutcomes(
        this.data.wechatOrderSelectionPromptOptions, result.outcomes,
      ),
    })
  },

})
