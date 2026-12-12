import { loadMiniModule as loadActualDateModule } from './load-miniprogram-test-module.mjs'
const actualMiniFormat = loadActualDateModule(new URL('../miniprogram/utils/format.js', import.meta.url))
import { memberGuardFixture } from './miniprogram-member-guard-fixture.mjs'
const memberGuards = memberGuardFixture()
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { loadMiniModule } from './load-miniprogram-test-module.mjs'

const GUEST_COOKIE_KEY = 'mbox.http.cookie.guest.v2'
const RESERVATION_COOKIE_KEY = 'mbox.http.cookie.reservation.v2'
const PENDING_PAYMENT_KEY = 'mbox.pending.guest.payment.v1'
const CHECKOUT_ATTEMPT_KEY = 'mbox.pending.guest.checkout.v1'

for (const platform of ['miniprogram', 'alipay-miniprogram']) {
  test(`${platform} never awaits prior order release to review a separate cart`, async () => {
    const source=await readFile(new URL(`../${platform}/pages/order/index.js`,import.meta.url),'utf8')
    if (platform==='miniprogram') {assert.doesNotMatch(source,/abandonGuestCheckout|queuePendingGuestPaymentAbandonment/);return}
    const start=source.indexOf('  async handlePendingPaymentBeforeCheckout() {')
    const end=source.indexOf('\n  async openCheckout()',start)
    assert.ok(start>=0&&end>start)
    const actions=vm.runInNewContext('({'+source.slice(start,end)+'})')
    const record={idempotencyKey:'prior-order-stable-key',orderPublicId:'prior-order'}
    let requested=0
    const page={data:{pendingPayment:{orderPublicId:'prior-order'}},queuePendingGuestPaymentAbandonment:()=>record,
      executePendingGuestPaymentAbandonment:value=>{assert.equal(value,record);requested++;return new Promise(()=>{})}}
    const result=await Promise.race([actions.handlePendingPaymentBeforeCheckout.call(page),new Promise(resolve=>setTimeout(()=>resolve('blocked'),50))])
    assert.equal(result,false)
    assert.equal(requested,1)
    assert.equal(page.data.pendingPayment.orderPublicId,'prior-order')
  })
}

function guestPaymentAbandonmentModule(platform = 'miniprogram') {
  return loadMiniModule(new URL(`../${platform}/utils/guest-payment-abandonment.js`, import.meta.url))
}

for (const client of ['miniprogram', 'alipay-miniprogram']) {
  test(client + ' preserves payments under review, including old queued exits', () => {
    const policy = loadMiniModule(new URL('../' + client + '/utils/guest-payment-abandonment.js', import.meta.url))
    if (client === 'miniprogram') {
      assert.deepEqual(Object.keys(policy), ['PENDING_GUEST_PAYMENT_ABANDONMENT_KEY'])
      return
    }
    const pending = { tableScope: 'scope', orderPublicId: 'test-order-0001', checkoutKind: 'guest_immediate_payment' }
    for (const state of ['result_unknown', 'recovered_from_bill', 'presenting']) {
      assert.equal(policy.createGuestPaymentAbandonmentRecord({ ...pending, paymentPresentationState: state }, 'scope', () => 'abandon-key'), null)
    }
    const record = policy.createGuestPaymentAbandonmentRecord({ ...pending, paymentPresentationState: 'cancelled' }, 'scope', () => 'abandon-key')
    const order = { publicId: pending.orderPublicId, payableAmountMinor: 15800, paymentStatus: 'pending', paymentAccess: 'payment_in_progress' }
    assert.equal(policy.isRetryableGuestPaymentAbandonment(record, 'scope', order), true)
    assert.equal(policy.isRetryableGuestPaymentAbandonment({ ...record, reason: 'result_unknown' }, 'scope', order), false)
  })
}

function scope(session) {
  const token = String(session.tableToken || '').trim()
  const cartScope = String(session.cartScope || '').trim()
  if (token && cartScope) return `session:${token}:${cartScope}`
  return token ? `scan:${String(session.scanNonce || '').trim()}:${token}` : `table:${String(session.tableCode || '').trim().toUpperCase()}`
}

function requestGuard() {
  let generation = 0
  let active = null
  return {
    begin(requestScope) {
      active = { scope: String(requestScope || ''), generation: generation + 1 }
      generation = active.generation
      return active
    },
    current() { return active },
    isCurrent(request, current) {
      return Boolean(request && active && request.generation === active.generation
        && request.scope === active.scope && current() === request.scope)
    },
    rebase(request, nextScope) {
      if (!request || !active || request.generation !== active.generation || request.scope !== active.scope) return false
      active.scope = String(nextScope || '')
      request.scope = active.scope
      return true
    },
    invalidate() { generation += 1; active = null },
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

async function loadSessionModule(storage) {
  const source = await readFile(new URL('../miniprogram/utils/session.js', import.meta.url), 'utf8')
  const app = { globalData: {} }
  const context = { require: name => { if (name === './format') return actualMiniFormat; throw new Error(name) },
    module: { exports: {} }, exports: {}, getApp: () => app,
    wx: {
      getStorageSync: (key) => storage.get(key), setStorageSync: (key, value) => storage.set(key, value),
      removeStorageSync: (key) => storage.delete(key),
    },
  }
  vm.runInNewContext(source, context, { filename: 'miniprogram/utils/session.js' })
  return context.module.exports
}

async function loadCustomerErrorModule() {
  const source = await readFile(new URL('../miniprogram/utils/customer-error.js', import.meta.url), 'utf8')
  const context = { module: { exports: {} }, exports: {} }
  vm.runInNewContext(source, context, { filename: 'miniprogram/utils/customer-error.js' })
  return context.module.exports
}

async function loadApiRaceModule(state) {
  const source = await readFile(new URL('../miniprogram/utils/api.js', import.meta.url), 'utf8')
  const calls = []
  const remembered = []
  const context = {
    module: { exports: {} }, exports: {},
    require(specifier) { if (specifier === './format') return actualMiniFormat;
      if (specifier === '../../utils/checkout-coupons') return loadMiniModule(new URL('../miniprogram/utils/checkout-coupons.js', import.meta.url))
      if (specifier === '../../utils/checkout-upgrade') return loadMiniModule(new URL('../miniprogram/utils/checkout-upgrade.js', import.meta.url))
      if (specifier === './request') return {
        deviceKey: () => 'device-table-race',
        request: (path, options) => {
          const pending = deferred()
          calls.push({ path, options, pending })
          return pending.promise
        },
      }
      if (specifier === './id') return { randomId: (prefix) => `${prefix}-scope-test` }
      if (specifier === './recoverable-command') return { recoverableGuestCommand: (_operation, _body, send) => send('scope-command-test') }
      if (specifier === './session') return {
        getTableSession: () => state.session,
        rememberTableConnection: (value) => {
          remembered.push(value)
          state.session = Object.assign({}, state.session, {
            tableCode: value && value.table ? value.table.code : state.session.tableCode,
            cartScope: value && value.cartScope ? value.cartScope : '',
          })
          state.storage.set('mbox.table.connection.state', Object.assign({}, value, { scanNonce: state.session.scanNonce }))
        },
        clearTableConnection: () => { state.cleared += 1 },
      }
      if (specifier === './table-request-scope') return { tableRequestScope: scope }
      if (specifier === './auth') return {
        ensureWechatIdentity: async () => true, ensureCustomerSession: async () => true, renewReservationSessionOnly: () => undefined,
        isCustomerSessionInvalid: () => false, isWechatIdentityUnavailable: () => false,
      }
      if (specifier === './recommendation-attribution') return { checkoutRecommendationAttribution: () => null }
      throw new Error(`unexpected require: ${specifier}`)
    },
    wx: {
      getStorageSync: (key) => state.storage.get(key), setStorageSync: (key, value) => state.storage.set(key, value),
      removeStorageSync: (key) => state.storage.delete(key),
    },
  }
  vm.runInNewContext(source, context, { filename: 'miniprogram/utils/api.js' })
  return { api: context.module.exports, calls, remembered }
}

async function loadRequestRaceModule(state) {
  const source = await readFile(new URL('../miniprogram/utils/request.js', import.meta.url), 'utf8')
  const calls = []
  const context = {
    module: { exports: {} }, exports: {},
    require(specifier) { if (specifier === './format') return actualMiniFormat;
      if (specifier === './table-transfer') return loadActualDateModule(new URL('../miniprogram/utils/table-transfer.js', import.meta.url))
      if (specifier === '../../utils/checkout-coupons') return loadMiniModule(new URL('../miniprogram/utils/checkout-coupons.js', import.meta.url))
      if (specifier === '../../utils/checkout-upgrade') return loadMiniModule(new URL('../miniprogram/utils/checkout-upgrade.js', import.meta.url))
      if (specifier === '../config/index') return { getRuntimeConfig: () => ({
        apiBaseUrl: 'https://mini.example.test', storeId: 'mbox-lujiazui', requestTimeoutMs: 10_000,
      }) }
      if (specifier === './session') return { getTableSession: () => state.session }
      if (specifier === './table-request-scope') return { tableRequestScope: scope }
      throw new Error(`unexpected require: ${specifier}`)
    },
    wx: {
      getStorageSync: (key) => state.storage.get(key), setStorageSync: (key, value) => state.storage.set(key, value),
      removeStorageSync: (key) => state.storage.delete(key),
      request: (input) => calls.push(input),
    },
  }
  vm.runInNewContext(source, context, { filename: 'miniprogram/utils/request.js' })
  return { request: context.module.exports.request, calls }
}

async function loadHomePage(state) {
  const source = await readFile(new URL('../miniprogram/pages/home/index.js', import.meta.url), 'utf8')
  let definition = null
  const guard = requestGuard()
  const api = {
    getMiniBootstrap: async () => state.bootstrapDeferred ? state.bootstrapDeferred.promise : ({ membership: null, membershipTerms: null, activities: [], content: [] }),
    getReservations: async () => ({ reservations: [] }),
    getReservationPerformances: async () => null,
    getCustomerBenefits: async () => [],
    enrollMembership: async () => ({}),
    getGuestSession: async () => {
      state.guestSessionReads += 1
      if (state.resolvedTableCode) state.session = Object.assign({}, state.session, {
        tableCode: state.resolvedTableCode, cartScope: state.resolvedCartScope || '',
      })
      return { data: {
        status: 'active', table: { code: state.session.tableCode, displayName: state.session.tableCode },
        guestCount: 2, primaryServiceName: '小李',
      }, warning: '' }
    },
  }
  const app = { refreshRuntime: () => state.session }
  const context = {
    module: { exports: {} }, exports: {}, Page: (value) => { definition = value }, getApp: () => app,
    require(specifier) { if (specifier === './format') return actualMiniFormat;
      if (specifier === '../../utils/checkout-coupons') return loadMiniModule(new URL('../miniprogram/utils/checkout-coupons.js', import.meta.url))
      if (specifier === '../../utils/checkout-upgrade') return loadMiniModule(new URL('../miniprogram/utils/checkout-upgrade.js', import.meta.url))
      if (specifier === '../../utils/api') return api
      if (specifier === '../../config/index') return { getRuntimeConfig: () => ({ isDevelopment: false }) }
      if (specifier === '../../utils/session') return { getTableSession: () => state.session }
      if (specifier === '../../utils/table-request-scope') return {
        tableRequestScope: scope,
        createTableRequestGuard: (read) => ({
          begin: (value) => guard.begin(value),
          rebase: (request, nextScope) => guard.rebase(request, nextScope),
          isCurrent: (request) => guard.isCurrent(request, read),
          invalidate: () => guard.invalidate(),
        }),
      }
      if (specifier === '../../utils/format') return { ...actualMiniFormat, dateTime: (value) => String(value || '') }
      if (specifier === '../../utils/activity-display') return loadMiniModule(new URL('../miniprogram/utils/activity-display.js', import.meta.url))
      if (specifier === '../../utils/wechat-phone') return { readWechatPhoneAuthorization: () => ({ code: '' }) }
      if (specifier === '../../utils/media') return { publicImageUrl: (value) => value || '' }
      if (specifier === '../../utils/customer-error') return { customerErrorMessage: (_error, fallback) => fallback }
      if (specifier === '../../utils/public-share') return { enablePublicShareMenu: () => undefined, publicSharePayload: (value) => value, publicTimelinePayload: (value) => value }
      throw new Error(`unexpected require: ${specifier}`)
    },
    wx: {
      getStorageSync: (key) => state.storage.get(key), setStorageSync: (key, value) => state.storage.set(key, value),
      removeStorageSync: (key) => state.storage.delete(key), stopPullDownRefresh: () => undefined,
    },
    setTimeout, clearTimeout,
  }
  vm.runInNewContext(source, context, { filename: 'miniprogram/pages/home/index.js' })
  const page = Object.assign({}, definition, { data: JSON.parse(JSON.stringify(definition.data)) })
  page.setData = (patch) => Object.assign(page.data, patch)
  return page
}

async function loadOrderPage(state) {
  const source = await readFile(new URL('../miniprogram/pages/order/index.js', import.meta.url), 'utf8')
  let definition = null
  const guard = requestGuard()
  const calls = { abandonGuestCheckout: [], checkoutSharedCart: [], requestPayment: [], recommendExperience: [] }
  const context = {
    module: { exports: {} }, exports: {}, Page: (value) => { definition = value },
    getApp: () => ({ refreshRuntime: () => state.session }),
    require(specifier) { if (specifier === './format') return actualMiniFormat;
      if (specifier.startsWith('./') && !specifier.startsWith('../')) {
        return loadMiniModule(new URL('../miniprogram/pages/order/' + specifier + '.js', import.meta.url), {
          '../../config/index': context.require('../../config/index'),
          '../../utils/media': context.require('../../utils/media'),
        })
      }
      if (specifier === '../../utils/table-transfer') return loadActualDateModule(new URL('../miniprogram/utils/table-transfer.js', import.meta.url))
      if (specifier === '../../utils/checkout-choice-report') return loadMiniModule(new URL('../miniprogram/utils/checkout-choice-report.js', import.meta.url))
      if (specifier === '../../utils/wechat-phone') return loadMiniModule(new URL('../miniprogram/utils/wechat-phone.js', import.meta.url))
      if (specifier === '../../utils/checkout-coupons') return loadMiniModule(new URL('../miniprogram/utils/checkout-coupons.js', import.meta.url))
      if (specifier === '../../utils/checkout-upgrade') return loadMiniModule(new URL('../miniprogram/utils/checkout-upgrade.js', import.meta.url))
      if (specifier === '../../utils/api') return {
        getGuestSession: async () => {
          state.session = Object.assign({}, state.session, {
            tableCode: state.resolvedTableCode || state.session.tableCode,
            cartScope: state.resolvedCartScope || '',
          })
          return { data: {
            status: 'active', cartProtocolVersion: 2,
            table: { code: state.session.tableCode, displayName: state.session.tableCode },
          }, warning: '' }
        },
        getMenu: async () => [], getPublicMenu: async () => [], recommendExperience: async (input) => {
          calls.recommendExperience.push(input)
          return { recommendations: [], inputConfiguration: state.recommendationConfiguration && state.recommendationConfiguration.inputConfiguration }
        },
        getRecommendationConfiguration: async () => state.recommendationConfiguration || { inputConfiguration: { version: 1, questions: [] } },
        recordRecommendationEvent: async () => undefined,
        getCheckoutStatus: async () => ({order:null}),
        checkoutSharedCart: async (input, idempotencyKey) => {
          calls.checkoutSharedCart.push({ input, idempotencyKey })
          if (state.checkoutError) throw state.checkoutError
          return state.checkoutResult || null
        },
        getSharedCart: async () => {
          state.sharedCartReads = (state.sharedCartReads || 0) + 1
          if (state.sharedCartError) throw state.sharedCartError
          if (state.sharedCartDeferred) return state.sharedCartDeferred.promise
          return state.sharedCart || { lines: [], version: 0, generation: 0 }
        },
        adjustSharedCart: async () => null, removeSharedCartLine: async () => null, clearSharedCart: async () => null,
        getTableOrders: async () => {
          if (Array.isArray(state.tableOrders)) return state.tableOrders
          throw new Error('weak network')
        },
        abandonGuestCheckout: async (orderPublicId, idempotencyKey) => {
          calls.abandonGuestCheckout.push({ orderPublicId, idempotencyKey })
          if (state.abandonCheckoutError) throw state.abandonCheckoutError
          if (state.abandonCheckoutDeferred) return state.abandonCheckoutDeferred.promise
          return state.abandonCheckoutResult || { operationalState: 'cancelled', paymentState: 'reconciliation_pending' }
        },
        getTodayPerformances: async () => null, getCustomerBenefits: async () => [], getMiniBootstrap: async () => null,
        getWechatNotificationPrompt: async () => ({ available: false, authorizations: [] }),
        getWechatNotificationAuthorizations: async () => ({ available: false, authorizations: [] }),
        recordWechatNotificationAuthorization: async () => undefined, createServiceTask: async () => null,
        getServiceRequests: async () => null,
      }
      if (specifier === '../../utils/auth') return {observeMemberIdentity: () => () => {}}
      if (specifier === '../../config/index') return { getRuntimeConfig: () => ({ isDevelopment: false, membershipInviteCooldownHours: 24 }) }
      if (specifier === '../../utils/session') return {
        getTableSession: () => state.session,
        tableSessionCacheScope: (session) => `cache.${scope(session || state.session)}`,
      }
      if (specifier === '../../utils/table-request-scope') return {
        tableRequestScope: scope,
        createTableRequestGuard: (read) => ({
          begin: (value) => guard.begin(value),
          current: () => guard.current(),
          rebase: (request, nextScope) => guard.rebase(request, nextScope),
          isCurrent: (request) => guard.isCurrent(request, read),
          invalidate: () => guard.invalidate(),
        }),
      }
      if (specifier === '../../utils/id') return { randomId: (prefix) => `${prefix}-scope-test` }
      if (specifier === '../../utils/guest-payment-abandonment') return guestPaymentAbandonmentModule()
      if (specifier === '../../utils/format') return { ...actualMiniFormat, money: (value) => `¥${Number(value || 0) / 100}`, dateTime: (value) => String(value || '') }
      if (specifier === '../../utils/recommendation-attribution') return { checkoutRecommendationAttribution: () => null }
      if (specifier === '../../utils/media') return { publicImageUrl: (value) => value || '' }
      if (specifier === '../../utils/public-share') return { enablePublicShareMenu: () => undefined, publicSharePayload: (value) => value, publicTimelinePayload: (value) => value }
      if (specifier === '../../utils/customer-error') return {
        customerErrorMessage: (error, fallback) => ({
          GUEST_ORDER_ACCESS_FORBIDDEN: '这笔订单不属于当前桌位，请重新扫描当前桌面的二维码',
          GUEST_CHECKOUT_CONFIGURATION_UNAVAILABLE: '暂时无法发起微信支付，本次没有创建订单，请联系服务员',
          ONLINE_PAYMENT_UNAVAILABLE: '暂时无法发起在线支付，本次没有创建订单，请联系服务员',
          WECHAT_IDENTITY_REQUIRED: '微信支付身份需要刷新，请重新扫描当前桌面的二维码或重新进入小程序后再试',
        })[error && error.code] || fallback,
        isWechatCancellation: (error) => /cancel/i.test(String(error && error.errMsg || '')),
      }
      if (specifier === '../../utils/alipay-payment') return { isPresentableAlipayTradeAction: action => Boolean(action && action.status === 'pending' && action.payload && action.payload.tradeNO) }
      if (specifier === '../../utils/wechat-payment') return {
        isPresentableWechatJsapiAction: (action) => Boolean(action && action.status === 'pending'
          && action.presentation === 'jsapi' && action.payload
          && ['timeStamp', 'nonceStr', 'package', 'signType', 'paySign'].every((key) => (
            typeof action.payload[key] === 'string' && action.payload[key].trim().length > 0
          ))),
      }
      if (specifier === '../../utils/recoverable-command') return { commandIdentityScope: () => 'fixture-owner' }
      if (specifier === '../../utils/wechat-subscription') return {
        requestWechatSubscription: async () => ({ presented: false, outcomes: [] }),
        mergeWechatNotificationPromptOptions: (...groups) => [].concat(...groups.filter(Boolean)),
        extractPromptPresentation: (prompt) => (prompt && prompt.presentation) || [],
      }
      if (specifier === '../../utils/wechat-subscription-presentation-cache') return {
        rememberPresentationOptions: () => [],
      }
      throw new Error(`unexpected require: ${specifier}`)
    },
    wx: {
      getStorageSync: (key) => state.storage.get(key), setStorageSync: (key, value) => state.storage.set(key, value),
      removeStorageSync: (key) => state.storage.delete(key),
      requestPayment: (options) => {
        calls.requestPayment.push(options)
        if (state.requestPaymentError) options.fail(state.requestPaymentError)
        else options.success({ errMsg: 'requestPayment:ok' })
      },
      showToast: (input) => {
        if (!state.toasts) state.toasts = []
        state.toasts.push(input)
      },
      showModal: (input) => {
        if (!state.modals) state.modals = []
        state.modals.push(input)
        if (input.success) input.success({ confirm: state.modalConfirm === true })
      },
    },
    setTimeout, clearTimeout,
  }
  vm.runInNewContext(source, context, { filename: 'miniprogram/pages/order/index.js' })
  const page = Object.assign({}, definition, { data: JSON.parse(JSON.stringify(definition.data)) })
  page.setData = (patch, callback) => { Object.assign(page.data, patch); if (callback) callback() }
  // This fixture starts in a ready table; preparePage explicitly resets it when exercised.
  page.data.orderReady = true
  page.updateCart = () => undefined
  page.applyFilters = () => undefined
  page.startSharedCartPolling = () => undefined
  page.scheduleServicePoll = () => undefined
  page.ensureInitialRecommendations = () => undefined
  return { page, calls, updateCart: definition.updateCart }
}

async function loadAccountPage(state, platform = 'miniprogram') {
  const source = await readFile(new URL(`../${platform}/pages/account/index.js`, import.meta.url), 'utf8')
  let definition = null
  const guard = requestGuard()
  const context = {
    module: { exports: {} }, exports: {}, Page: (value) => { definition = value },
    require(specifier) { if (specifier === './format') return actualMiniFormat;
      if (memberGuards[specifier.split('/').pop()]) return memberGuards[specifier.split('/').pop()]
      if (specifier === '../../utils/platform') return context.wx
      if (specifier === '../../utils/checkout-coupons') return loadMiniModule(new URL('../miniprogram/utils/checkout-coupons.js', import.meta.url))
      if (specifier === '../../utils/checkout-upgrade') return loadMiniModule(new URL('../miniprogram/utils/checkout-upgrade.js', import.meta.url))
      if (specifier === '../../utils/api') return {
        getTableOrders: () => state.orderReads.shift().promise,
        getCustomerOrderHistory: () => state.historyReads.shift().promise,
        retryOrderPayment: async () => {
          state.retryPaymentCalls = Number(state.retryPaymentCalls || 0) + 1
          if (state.retryPaymentError) throw state.retryPaymentError
          return state.retryPaymentAction || null
        },
      }
      if (specifier === '../../config/index') return { getRuntimeConfig: () => ({ isDevelopment: false }) }
      if (specifier === '../../utils/session') return {
        getTableSession: () => state.session,
        tableSessionCacheScope: (session) => `cache.${scope(session)}`,
      }
      if (specifier === '../../utils/table-request-scope') return {
        tableRequestScope: scope,
        createTableRequestGuard: (read) => ({
          begin: (value) => guard.begin(value),
          isCurrent: (request) => guard.isCurrent(request, read),
          invalidate: () => guard.invalidate(),
        }),
      }
      if (specifier === '../../utils/id') return { randomId: (prefix) => `${prefix}-scope-test` }
      if (specifier === '../../utils/guest-payment-abandonment') return guestPaymentAbandonmentModule(platform)
      if (specifier === '../../utils/format') return { ...actualMiniFormat, money: (value) => `¥${Number(value || 0) / 100}`, dateTime: (value) => String(value || '') }
      if (specifier === '../../utils/customer-error') return {
        customerErrorMessage: (error, fallback) => error && error.code === 'GUEST_ORDER_ACCESS_FORBIDDEN'
          ? '这笔订单不属于当前桌位，请重新扫描当前桌面的二维码' : fallback,
        isWechatCancellation: () => false,
      }
      if (specifier === '../../utils/alipay-payment') return { isPresentableAlipayTradeAction: action => Boolean(action && action.status === 'pending' && action.payload && action.payload.tradeNO) }
      if (specifier === '../../utils/wechat-payment') return {
        isPresentableWechatJsapiAction: (action) => Boolean(action && action.status === 'pending'
          && action.presentation === 'jsapi' && action.payload
          && ['timeStamp', 'nonceStr', 'package', 'signType', 'paySign'].every((key) => (
            typeof action.payload[key] === 'string' && action.payload[key].trim().length > 0
          ))),
      }
      throw new Error(`unexpected require: ${specifier}`)
    },
    wx: {
      getStorageSync: (key) => state.storage.get(key), setStorageSync: (key, value) => state.storage.set(key, value),
      removeStorageSync: (key) => state.storage.delete(key),
      requestPayment: (options) => {
        state.requestPaymentCalls = Number(state.requestPaymentCalls || 0) + 1
        if (state.requestPaymentError) options.fail(state.requestPaymentError)
        else options.success({})
      },
      stopPullDownRefresh: () => undefined,
    },
  }
  vm.runInNewContext(source, context, { filename: 'miniprogram/pages/account/index.js' })
  const page = Object.assign({}, definition, { data: JSON.parse(JSON.stringify(definition.data)) })
  page.setData = (patch) => Object.assign(page.data, patch)
  return page
}

test('a changed table token clears only the guest cookie and prior table connection', async () => {
  const tokenA = 'A'.repeat(32)
  const tokenB = 'B'.repeat(32)
  const storage = new Map([
    ['mbox.table.session', { tableCode: 'A01', tableToken: tokenA }],
    ['mbox.connected.table.token', tokenA],
    ['mbox.table.connection.state', { status: 'active' }],
    [GUEST_COOKIE_KEY, '__Host-mbox_guest_session=guest-a'],
    [RESERVATION_COOKIE_KEY, 'mbox_reservation_session=reservation-kept'],
  ])
  const session = await loadSessionModule(storage)
  session.applyLaunchSession({ query: { tableToken: tokenB, tableCode: 'B02' } }, {
    isDevelopment: false, defaultTableCode: '', defaultTableToken: '',
  })
  assert.equal(storage.get(GUEST_COOKIE_KEY), undefined)
  assert.equal(storage.get(RESERVATION_COOKIE_KEY), 'mbox_reservation_session=reservation-kept')
  assert.equal(storage.get('mbox.connected.table.token'), undefined)
  assert.equal(storage.get('mbox.table.connection.state'), undefined)
})

test('an explicit rescan of the same fixed QR clears the prior cart generation before requesting the next turn', async () => {
  const token = 'F'.repeat(32)
  const storage = new Map([
    ['mbox.table.session', {
      tableCode: 'VIP1', tableToken: token, cartScope: 'cart-scope-for-turn-a-000000001', scanNonce: 'scan-turn-a',
    }],
    ['mbox.connected.table.token', token],
    ['mbox.table.connection.state', { status: 'active', scanNonce: 'scan-turn-a' }],
    [GUEST_COOKIE_KEY, '__Host-mbox_guest_session=guest-a'],
    [PENDING_PAYMENT_KEY, { orderPublicId: 'order-a', tableScope: 'old-scope' }],
    [RESERVATION_COOKIE_KEY, 'mbox_reservation_session=reservation-kept'],
  ])
  const sessionModule = await loadSessionModule(storage)
  const session = sessionModule.applyLaunchSession({
    query: { tableToken: token, tableCode: 'VIP1' }, forceTableScan: true,
  }, { isDevelopment: false, defaultTableCode: '', defaultTableToken: '' })

  assert.equal(session.cartScope, '')
  assert.notEqual(session.scanNonce, 'scan-turn-a')
  assert.equal(storage.get(GUEST_COOKIE_KEY), undefined)
  assert.equal(storage.get(PENDING_PAYMENT_KEY), undefined)
  assert.equal(storage.get(RESERVATION_COOKIE_KEY), 'mbox_reservation_session=reservation-kept')
  assert.equal(storage.get('mbox.connected.table.token'), undefined)
  assert.equal(storage.get('mbox.table.connection.state'), undefined)
})

test('wrong-table payment recovery has a direct rescan instruction', async () => {
  const customerError = await loadCustomerErrorModule()
  assert.equal(
    customerError.customerErrorMessage({ code: 'GUEST_ORDER_ACCESS_FORBIDDEN' }, 'fallback'),
    '这笔订单不属于当前桌位，请重新扫描当前桌面的二维码',
  )
  assert.equal(
    customerError.customerErrorMessage({ code: 'GUEST_SESSION_INVALID' }, 'fallback'),
    '桌台连接已失效，请重新扫描桌面二维码',
  )
})

test('a delayed A guest-session response cannot overwrite B connection state or connected token', async () => {
  const state = { session: { tableCode: 'A01', tableToken: 'token-a', scanNonce: 'scan-a' }, storage: new Map(), cleared: 0 }
  const fixture = await loadApiRaceModule(state)
  const pending = fixture.api.getGuestSession()
  // A scanned session first refreshes the WeChat identity before issuing its
  // guarded scan request; let that intentional async boundary schedule it.
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(fixture.calls[0].options.expectedTableScope, 'scan:scan-a:token-a')
  assert.equal(fixture.calls[0].options.guardCookiePersistence, true)

  state.session = { tableCode: 'B02', tableToken: 'token-b', scanNonce: 'scan-b' }
  fixture.calls[0].pending.resolve({ data: { status: 'active', table: { code: 'A01' } } })
  await assert.rejects(pending, (error) => error && error.code === 'TABLE_SESSION_SCOPE_CHANGED')
  assert.deepEqual(fixture.remembered, [])
  assert.equal(state.storage.get('mbox.connected.table.token'), undefined)
})

test('a fixed QR rescan keeps B when B resolves before the prior A turnover response', async () => {
  const state = {
    session: { tableCode: 'A01', tableToken: 'fixed-token', scanNonce: 'scan-turn-a' },
    storage: new Map(), cleared: 0,
  }
  const fixture = await loadApiRaceModule(state)
  const pendingA = fixture.api.getGuestSession()
  await new Promise((resolve) => setTimeout(resolve, 0))
  state.session = { tableCode: '', tableToken: 'fixed-token', scanNonce: 'scan-turn-b' }
  const pendingB = fixture.api.getGuestSession()
  await new Promise((resolve) => setTimeout(resolve, 0))

  fixture.calls[1].pending.resolve({ data: {
    status: 'active', table: { code: 'VIP1' }, cartScope: 'cart-scope-for-turn-b-000000002',
  } })
  await pendingB
  fixture.calls[0].pending.resolve({ data: {
    status: 'active', table: { code: 'VIP1' }, cartScope: 'cart-scope-for-turn-a-000000001',
  } })
  await assert.rejects(pendingA, (error) => error && error.code === 'TABLE_SESSION_SCOPE_CHANGED')

  assert.equal(state.session.cartScope, 'cart-scope-for-turn-b-000000002')
  assert.equal(state.storage.get('mbox.connected.table.token'), 'fixed-token')
  assert.deepEqual(fixture.remembered.map((value) => value.cartScope), ['cart-scope-for-turn-b-000000002'])
})

test('a delayed ordinary guest-order response cannot replace B guest cookie and cannot clear reservation cookie', async () => {
  const state = {
    session: { tableCode: 'A01', tableToken: 'token-a', cartScope: 'cart-scope-for-turn-a-000000001' },
    storage: new Map([
      [GUEST_COOKIE_KEY, '__Host-mbox_guest_session=guest-a'],
      [RESERVATION_COOKIE_KEY, 'mbox_reservation_session=reservation-kept'],
    ]),
  }
  const fixture = await loadRequestRaceModule(state)
  const pending = fixture.request('/api/guest/orders/table', { requireTableSession: false })
  state.session = { tableCode: 'B02', tableToken: 'token-b', cartScope: 'cart-scope-for-turn-b-000000002' }
  state.storage.set(GUEST_COOKIE_KEY, '__Host-mbox_guest_session=guest-b')
  fixture.calls[0].success({
    statusCode: 200, data: { ok: true },
    header: { 'Set-Cookie': '__Host-mbox_guest_session=guest-a-late; Path=/; HttpOnly' },
  })
  await pending
  assert.equal(state.storage.get(GUEST_COOKIE_KEY), '__Host-mbox_guest_session=guest-b')
  assert.equal(state.storage.get(RESERVATION_COOKIE_KEY), 'mbox_reservation_session=reservation-kept')
})

test('a delayed A response from the same fixed QR cannot replace B turnover guest cookie', async () => {
  const state = {
    session: { tableCode: 'VIP1', tableToken: 'fixed-token', cartScope: 'cart-scope-for-turn-a-000000001' },
    storage: new Map([
      [GUEST_COOKIE_KEY, '__Host-mbox_guest_session=guest-a'],
      [RESERVATION_COOKIE_KEY, 'mbox_reservation_session=reservation-kept'],
    ]),
  }
  const fixture = await loadRequestRaceModule(state)
  const pending = fixture.request('/api/guest/orders/table', { requireTableSession: false })
  state.session = { tableCode: 'VIP1', tableToken: 'fixed-token', cartScope: 'cart-scope-for-turn-b-000000002' }
  state.storage.set(GUEST_COOKIE_KEY, '__Host-mbox_guest_session=guest-b')
  fixture.calls[0].success({
    statusCode: 200, data: { ok: true },
    header: { 'Set-Cookie': '__Host-mbox_guest_session=guest-a-late; Path=/; HttpOnly' },
  })
  await pending
  assert.equal(state.storage.get(GUEST_COOKIE_KEY), '__Host-mbox_guest_session=guest-b')
  assert.equal(state.storage.get(RESERVATION_COOKIE_KEY), 'mbox_reservation_session=reservation-kept')
})

test('Home refreshes from an unscanned launch after a table scan and displays only the current table', async () => {
  const state = { session: { tableCode: '', tableToken: '' }, storage: new Map(), guestSessionReads: 0 }
  const page = await loadHomePage(state)
  page.onLoad({})
  await page.loadData()
  assert.equal(page.data.hasTableSession, false)
  assert.equal(page.data.visitState, 'prearrival')

  state.session = { tableCode: 'B02', tableToken: 'token-b' }
  await page.loadData()
  assert.equal(state.guestSessionReads, 1)
  assert.equal(page.data.hasTableSession, true)
  assert.equal(page.data.table.code, 'B02')
  assert.equal(page.data.visitState, 'active')
})

test('a token-only scan stays current when the guest-session response resolves its table code', async () => {
  const state = {
    session: { tableCode: '', tableToken: 'token-b', scanNonce: 'scan-b' },
    resolvedTableCode: 'B02', resolvedCartScope: 'cart-scope-for-turn-b-000000002',
    storage: new Map(), guestSessionReads: 0,
  }
  const page = await loadHomePage(state)
  page.onLoad({})
  await page.loadData()
  assert.equal(state.guestSessionReads, 1)
  assert.equal(page.data.visitState, 'active')
  assert.equal(page.data.table.code, 'B02')
  assert.equal(page.visibleTableScope, scope(state.session))
})

test('Order keeps a token-only scan active and clears an unscoped A pending payment during a weak B-table refresh', async () => {
  const state = {
    session: { tableCode: '', tableToken: 'token-b', scanNonce: 'scan-b' },
    resolvedTableCode: 'B02', resolvedCartScope: 'cart-scope-for-turn-b-000000002',
    storage: new Map([[PENDING_PAYMENT_KEY, {
      orderPublicId: 'order-a', retryIdempotencyKey: 'retry-a', amountText: '¥88.00',
    }]]),
  }
  const { page, calls } = await loadOrderPage(state)
  await page.preparePage()
  assert.equal(page.data.connectionState, 'active')
  assert.equal(page.data.table.code, 'B02')
  assert.equal(page.visibleTableScope, scope(state.session))
  assert.equal(page.data.pendingPayment, null)
  assert.equal(state.storage.get(PENDING_PAYMENT_KEY), undefined)
  assert.equal(typeof page.continuePayment, 'undefined')
  assert.equal(calls.abandonGuestCheckout.length, 0)
})

test('Order does not reopen payment after WeChat accepted it while the server is still confirming', async () => {
  const session = { tableCode: 'A01', tableToken: 'token-a', cartScope: 'cart-scope-for-turn-a-000000001' }
  const paymentScope = `cache.${scope(session)}`
  const state = {
    session,
    resolvedTableCode: 'A01',
    resolvedCartScope: 'cart-scope-for-turn-a-000000001',
    storage: new Map([[PENDING_PAYMENT_KEY, {
      orderPublicId: 'order-awaiting-callback',
      retryIdempotencyKey: 'retry-awaiting-callback',
      amountText: '¥68',
      tableScope: paymentScope,
      statusText: '微信支付已完成，正在确认到账',
      canContinue: false,
      wechatAcceptedAt: '2026-08-28T00:00:00.000Z',
    }]]),
    tableOrders: [{
      publicId: 'order-awaiting-callback', paymentStatus: 'unpaid', payableAmountMinor: 6800,
      paymentAccess: 'available',
    }],
  }
  const { page, calls } = await loadOrderPage(state)

  await page.preparePage()

  assert.equal(page.data.pendingPayment.canContinue, false)
  assert.match(page.data.pendingPayment.statusText, /到账确认中/)
  assert.equal(typeof page.continuePayment, 'undefined')
  assert.equal(calls.abandonGuestCheckout.length, 0)
})

test('Order renders only the server-owned three questions and sends exactly those answers for guided recommendations', async () => {
  const state = {
    session: { tableCode: 'A01', tableToken: 'token-a', cartScope: 'cart-scope-for-turn-a-000000001' },
    resolvedTableCode: 'A01', resolvedCartScope: 'cart-scope-for-turn-a-000000001', storage: new Map(),
    recommendationConfiguration: { inputConfiguration: { version: 7, questions: [
      { code: 'occasion', title: '今晚想怎么喝？', options: [{ value: 'friends', label: '朋友聚一聚' }, { value: 'other', label: '随便看看' }] },
      { code: 'alcoholPreference', title: '更喜欢哪种感觉？', options: [{ value: 'cocktail', label: '清爽好入口' }, { value: 'undecided', label: '都可以' }] },
      { code: 'experienceLevel', title: '今晚想从哪种开始？', options: [{ value: 'comfortable', label: '轻松尝尝' }, { value: 'enhanced', label: '来一组刚好' }] },
    ] } },
  }
  const { page, calls } = await loadOrderPage(state)
  await page.preparePage()
  await page.orderExtrasPending
  page.onRecommend()
  assert.equal(page.data.recommendationQuestionVisible, true)
  assert.equal(page.data.recommendationQuestion.title, '今晚想怎么喝？')
  page.selectRecommendationAnswer({ currentTarget: { dataset: { value: 'friends' } } })
  page.selectRecommendationAnswer({ currentTarget: { dataset: { value: 'cocktail' } } })
  page.selectRecommendationAnswer({ currentTarget: { dataset: { value: 'enhanced' } } })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(page.data.recommendationQuestionVisible, false)
  assert.deepEqual(JSON.parse(JSON.stringify(calls.recommendExperience)), [{
    recommendationIntent: 'guided', occasion: 'friends', alcoholPreference: 'cocktail', experienceLevel: 'enhanced',
  }])
})

test('Leaving a legacy pending checkout retains its original order', async () => {
  const paymentScope = 'cache.session:fixed-token:cart-scope-for-turn-b-000000002'
  const wrongTable = Object.assign(new Error('wrong table'), { code: 'GUEST_ORDER_ACCESS_FORBIDDEN', statusCode: 409 })
  const state = {
    session: { tableCode: '', tableToken: 'fixed-token', scanNonce: 'scan-b' },
    resolvedTableCode: 'VIP1', resolvedCartScope: 'cart-scope-for-turn-b-000000002',
    abandonCheckoutError: wrongTable,
    storage: new Map(),
  }
  const { page, calls } = await loadOrderPage(state)
  await page.preparePage()
  const pending = {
    orderPublicId: 'order-abandon-0001', retryIdempotencyKey: 'retry-abandon-0001',
    tableScope: paymentScope, canContinue: true,
  }
  state.storage.set(PENDING_PAYMENT_KEY, pending)
  page.setData({ pendingPayment: pending })
  page.onHide()
  assert.equal(calls.abandonGuestCheckout.length, 0)
  assert.equal(state.storage.get(PENDING_PAYMENT_KEY), pending)

})

test('an unknown checkout result stays pending when the customer leaves the order page', async () => {
  const state = {
    session: { tableCode: '', tableToken: 'fixed-token', scanNonce: 'scan-b' },
    resolvedTableCode: 'VIP1', resolvedCartScope: 'cart-scope-for-turn-b-000000002', storage: new Map(),
  }
  const { page, calls } = await loadOrderPage(state)
  await page.preparePage()
  const pending = { orderPublicId: 'order-unknown-0001', retryIdempotencyKey: 'retry-unknown-0001',
    checkoutKind: 'guest_immediate_payment', tableScope: 'cache.session:fixed-token:cart-scope-for-turn-b-000000002' }
  state.storage.set(PENDING_PAYMENT_KEY, pending)
  page.setData({ pendingPayment: pending })
  await page.handlePaymentAction({ status: 'unknown', payload: null })
  assert.equal(page.data.paymentResult.kind, 'pending')
  page.onHide()
  assert.equal(calls.abandonGuestCheckout.length, 0)
  assert.equal(state.storage.get(PENDING_PAYMENT_KEY).paymentPresentationState, 'result_unknown')
})

test('reopening a bill discards an obsolete cancellation instruction without cancelling the ordered goods', async () => {
  const session = {tableCode:'VIP1', tableToken:'fixed-token', cartScope:'cart-scope-for-turn-b-000000002'}
  const legacyKey = 'mbox.pending.guest.payment.abandon.v1'
  const state = {session, storage:new Map([[legacyKey,{orderPublicId:'previous'}]]), orderReads:[{promise:Promise.resolve([])}]}
  const page = await loadAccountPage(state,'miniprogram')
  page.onLoad({})
  await page.loadData()
  assert.equal(state.storage.has(legacyKey), false)
})

test('Account drops an A pending-payment record and late A orders after a B table switch', async () => {
  const aOrders = deferred()
  const bOrders = deferred()
  const state = {
    session: { tableCode: 'VIP1', tableToken: 'fixed-token', cartScope: 'cart-scope-for-turn-a-000000001' },
    storage: new Map([[PENDING_PAYMENT_KEY, {
      orderPublicId: 'order-a', retryIdempotencyKey: 'retry-a', tableScope: 'cache.session:fixed-token:cart-scope-for-turn-a-000000001',
    }]]),
    orderReads: [aOrders, bOrders],
  }
  const page = await loadAccountPage(state)
  page.onLoad()
  const firstLoad = page.loadData()
  await Promise.resolve()
  page.setData({ busyOrderId: 'order-a' })

  state.session = { tableCode: 'VIP1', tableToken: 'fixed-token', cartScope: 'cart-scope-for-turn-b-000000002' }
  const secondLoad = page.loadData()
  bOrders.resolve([{ publicId: 'order-b', round: 1, status: 'submitted', paymentStatus: 'unpaid', payableAmountMinor: 8800, paymentAccess: 'available', items: [] }])
  await secondLoad
  aOrders.resolve([{ publicId: 'order-a', round: 1, status: 'submitted', paymentStatus: 'unpaid', payableAmountMinor: 8800, paymentAccess: 'available', items: [] }])
  await firstLoad

  assert.equal(state.storage.get(PENDING_PAYMENT_KEY), undefined)
  assert.deepEqual(page.data.orders.map((item) => item.publicId), ['order-b'])
  assert.equal(page.data.tableCode, 'VIP1')
  assert.equal(page.data.busyOrderId, '')
})

test('Account clears an unscoped legacy pending-payment record before showing a table bill', async () => {
  const orders = deferred()
  const state = {
    session: { tableCode: 'B02', tableToken: 'token-b' },
    storage: new Map([[PENDING_PAYMENT_KEY, {
      orderPublicId: 'legacy-order', retryIdempotencyKey: 'legacy-retry',
    }]]),
    orderReads: [orders],
  }
  const page = await loadAccountPage(state)
  page.onLoad()
  const load = page.loadData()
  assert.equal(state.storage.get(PENDING_PAYMENT_KEY), undefined)
  orders.resolve([])
  await load
})

test('微信桌账保留未决原单，旧读回不能清除同一原单的新收款尝试', async () => {
  const session = { tableCode: 'A01', tableToken: 'token', cartScope: 'active' }
  const pending = { orderPublicId: 'original', retryIdempotencyKey: 'first', tableScope: 'cache.' + scope(session) }
  const state = { session, storage: new Map([[PENDING_PAYMENT_KEY, pending]]), orderReads: [] }
  const page = await loadAccountPage(state)
  page.onLoad()
  const original = { publicId: 'original', status: 'submitted', paymentAccess: 'not_required',
    totalAmountMinor: 9800, payableAmountMinor: 0, items: [] }
  for (const status of [{ paymentStatus: 'pending' }, { paymentStatus: 'unpaid' }, { paymentStatus: 'paid', settlementReviewRequired: true }]) {
    state.orderReads.push({ promise: Promise.resolve([{ ...original, ...status }]) })
    await page.loadData()
    assert.equal(state.storage.get(PENDING_PAYMENT_KEY), pending)
  }
  const delayed = deferred()
  state.orderReads.push(delayed)
  const read = page.loadData()
  const newer = { ...pending, retryIdempotencyKey: 'second' }
  state.storage.set(PENDING_PAYMENT_KEY, newer)
  delayed.resolve([{ ...original, paymentStatus: 'paid' }])
  await read
  assert.equal(state.storage.get(PENDING_PAYMENT_KEY), newer)
  state.orderReads.push({ promise: Promise.resolve([{ ...original, status: 'cancelled', paymentStatus: 'unpaid' }]) })
  await page.loadData()
  assert.equal(state.storage.has(PENDING_PAYMENT_KEY), false)
})

test('Account permits an explicit batch payment for a current-table unpaid order', async () => {
  const state = {
    session: { tableCode: 'VIP1', tableToken: 'fixed-token', cartScope: 'cart-scope-for-turn-b-000000002' },
    storage: new Map(),
    orderReads: [{ promise: Promise.resolve([{
      publicId: 'order-c', round: 1, status: 'submitted', paymentStatus: 'unpaid',
      payableAmountMinor: 8800, paymentAccess: 'available', items: [],
    }]) }],
  }
  const page = await loadAccountPage(state)
  page.onLoad()
  await page.loadData()

  assert.equal(page.data.orders[0].canPay, true)
  assert.deepEqual(Array.from(page.data.selectedPublicIds), ['order-c'])
  assert.equal(typeof page.continuePayment, 'undefined')
})

for(const platform of ['miniprogram','alipay-miniprogram']){
  test(`${platform} loads own history without a table and leaves pending payment recovery untouched`, async () => {
    const pending = { orderPublicId: 'current-pending', tableScope: 'another-active-scope' }
    const state = { session: {}, storage: new Map([['mbox.pending.guest.payment.v1', pending]]), orderReads: [],
      historyReads: [{ promise: Promise.resolve([{ publicId: 'historic', status: 'completed', paymentStatus: 'refunded',
        totalAmountMinor: 2000, discountAmountMinor: 0, payableAmountMinor: 2000, items: [] }]) }] }
    const page = await loadAccountPage(state, platform)
    page.onLoad({ mode: 'history' }); await page.loadData()
    assert.equal(page.data.orders[0].totalText, '¥20')
    assert.equal(page.data.orders[0].canPay, false)
    if (platform === 'miniprogram') assert.equal(page.data.orders[0].paymentHint, '')
    else assert.match(page.data.orders[0].paymentHint, /保留原桌订单/)
    assert.equal(page.data.orders[0].roundText, '原桌号未留存')
    if (platform==='alipay-miniprogram') assert.equal(page.queuePendingGuestPaymentAbandonment(), null)
    page.onHide()
    assert.equal(state.storage.get('mbox.pending.guest.payment.v1'), pending)
  })
  test(`${platform} retains paid order totals, frozen item prices and independent selections`,async()=>{
    const state={session:{tableCode:'AP01',tableToken:'test-token'},storage:new Map(),orderReads:[{promise:Promise.resolve([{
      publicId:'paid-order',round:1,status:'fulfilling',paymentStatus:'paid',paymentAccess:'not_required',
      totalAmountMinor:1500,discountAmountMinor:500,payableAmountMinor:0,createdAt:'2026-09-09T12:00:00Z',paidAt:'2026-09-09T12:01:00Z',
      items:[{id:'portion-a',productId:'same-product',name:'套餐',quantity:1,unitPriceMinor:1000,totalAmountMinor:750,components:[{name:'鸡尾酒A',quantity:1}]},
        {id:'portion-b',productId:'same-product',name:'套餐',quantity:1,unitPriceMinor:1000,totalAmountMinor:750,components:[{name:'鸡尾酒B',quantity:1}]}],
    }])}]}
    const page=await loadAccountPage(state,platform);page.onLoad();await page.loadData()
    const order=page.data.orders[0]
    assert.equal(order.totalText,'¥15');assert.equal(order.payableText,'¥0');assert.equal(order.discountText,'¥5')
    assert.equal(order.items[0].unitPriceText,'¥10');assert.equal(order.items[0].totalText,'¥7.5')
    assert.equal(order.items[0].componentsText,'鸡尾酒A ×1');assert.equal(order.items[1].componentsText,'鸡尾酒B ×1')
    assert.notEqual(order.items[0].key,order.items[1].key);assert.equal(order.canPay,false)
    assert.equal(order.paidAtText,'2026-09-09T12:01:00Z')
  })
}

test('guest cart opens a review sheet before it creates an order or starts payment', async () => {
  const state = {
    session: { tableCode: 'A01', tableToken: 'token-a', cartScope: 'cart-scope-for-turn-a-000000001' },
    storage: new Map(),
  }
  const { page } = await loadOrderPage(state)
  const request = { scope: scope(state.session), generation: 1 }
  let noticeCalls = 0
  let submitCalls = 0
  page.currentTableRequest = () => request
  page.isCurrentTableRequest = (value) => Boolean(value && value.scope === request.scope && value.generation === request.generation && value.scope === scope(state.session))
  page.offerOrderNotifications = async () => { noticeCalls += 1 }
  page.submitOrder = async () => { submitCalls += 1 }
  page.setData({
    cart: [{ productId: 'product-001', name: '测试酒水', quantity: 2, available: true }],
    busy: false, pendingPayment: null, checkoutLocked: false, cartWritesFrozen: false,
    checkoutConfirmVisible: false,
  })

  await page.openCheckout()

  assert.equal(page.data.checkoutConfirmVisible, true)
  assert.equal(noticeCalls, 0)
  assert.equal(submitCalls, 0)

  const submitting = page.confirmCheckout()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(page.data.quantityReviewVisible, true)
  page.confirmRepeatedQuantities()
  await submitting

  assert.equal(page.data.checkoutConfirmVisible, false)
  assert.equal(noticeCalls, 0)
  assert.equal(submitCalls, 1)
})

test('a prior payment confirmation never freezes cart edits and a new cart still opens its review sheet', async () => {
  const state = {
    session: { tableCode: 'A01', tableToken: 'token-a', cartScope: 'cart-scope-for-turn-a-000000001' },
    storage: new Map(),
  }
  const { page } = await loadOrderPage(state)
  const request = { scope: scope(state.session), generation: 1 }
  let cartAdjustments = 0
  page.currentTableRequest = () => request
  page.isCurrentTableRequest = (value) => Boolean(value && value.scope === request.scope && value.generation === request.generation && value.scope === scope(state.session))
  page.adjustSharedCart = async () => { cartAdjustments += 1; return true }
  page.setData({
    products: [{ productId: 'product-001', available: true }],
    cart: [{ productId: 'product-001', quantity: 1, available: true }],
    pendingPayment: { orderPublicId: 'order-pending', amountText: '¥88.00', canContinue: false },
    checkoutLocked: false,
    cartWritesFrozen: false,
    cartSyncing: false,
    busy: false,
    checkoutConfirmVisible: false,
  })

  await page.changeQuantity({ currentTarget: { dataset: { id: 'product-001', delta: '1' } } })
  assert.equal(cartAdjustments, 1)

  await page.openCheckout()
  assert.equal(page.data.checkoutConfirmVisible, true)
  assert.equal(state.toasts, undefined)
})

test('shared cart checkout launches WeChat payment immediately after the single confirmation', async () => {
  const state = {
    session: { tableCode: 'A01', tableToken: 'token-a', cartScope: 'cart-scope-for-turn-a-000000001' },
    storage: new Map(),
    checkoutResult: {
      data: {
        order: { publicId: 'guest-order-direct-pay-0001' },
        settlement: { payableAmountMinor: 6800 },
        sharedCart: { lines: [], generation: 2, version: 0 },
        payment: {
          publicId: 'guest-payment-direct-pay-0001',
          providerAction: {
            status: 'pending',
            presentation: 'jsapi',
            payload: { timeStamp: '1', nonceStr: 'nonce', package: 'prepay_id=test', signType: 'RSA', paySign: 'sign' },
          },
        },
      },
    },
    tableOrders: [{
      publicId: 'guest-order-direct-pay-0001', paymentStatus: 'paid', payableAmountMinor: 0,
    }],
  }
  const { page, calls } = await loadOrderPage(state)
  let notificationPromptCalls = 0
  const request = { scope: scope(state.session), generation: 1 }
  page.currentTableRequest = () => request
  page.isCurrentTableRequest = (value) => Boolean(value && value.scope === request.scope && value.generation === request.generation && value.scope === scope(state.session))
  page.offerOrderNotifications = async (context) => {
    assert.equal(calls.requestPayment.length, 1)
    assert.equal(context, 'order_checkout')
    notificationPromptCalls += 1
  }
  page.setData({
    cart: [{ productId: 'product-001', name: '测试酒水', quantity: 1, available: true }],
    cartGeneration: 1,
    cartVersion: 1,
    busy: false,
    pendingPayment: null,
    checkoutLocked: false,
  })

  await page.submitOrder(null, false, null, request)

  assert.equal(calls.checkoutSharedCart.length, 1)
  assert.equal(calls.requestPayment.length, 1)
  assert.equal(notificationPromptCalls, 1)
  assert.equal(page.data.checkoutLocked, false)
  assert.equal('checkoutGuardVisible' in page.data, false)
  assert.equal(page.data.pendingPayment, null)
  assert.equal(page.data.paymentResult.title, '付款成功')
  assert.equal(state.storage.get(CHECKOUT_ATTEMPT_KEY), undefined)
})

function conflictState() {
  return {
    session: { tableCode: 'W20', tableToken: 'test-token', cartScope: 'test-cart-scope' },
    storage: new Map(),
    checkoutError: Object.assign(new Error('cart changed'), { code: 'SHARED_CART_VERSION_CONFLICT' }),
    sharedCart: { lines: [], generation: 2, version: 0, totalAmountMinor: 0 },
  }
}

async function conflictPage(state) {
  const result = await loadOrderPage(state)
  const { page, updateCart } = result
  page.updateCart = updateCart
  const request = page.beginTableRequest(state.session)
  page.setData({ connectionState: 'active', cart: [{ productId: 'old-product', quantity: 5, available: true }],
    cartCount: 5, cartGeneration: 1, cartVersion: 7, paymentStateReady: true })
  return { ...result, request }
}

test('checkout conflict reads the actual next cart instead of retaining already-submitted items', async () => {
  const state = conflictState()
  const { page, calls, request } = await conflictPage(state)
  let polls = 0
  page.startSharedCartPolling = () => { polls++ }
  await page.submitOrder(null, false, null, request)
  assert.equal(state.sharedCartReads, 1)
  assert.equal(page.data.cart.length, 0)
  assert.equal(page.data.cartCount, 0)
  assert.equal(page.data.cartGeneration, 2)
  assert.equal(page.data.cartVersion, 0)
  assert.equal(page.data.checkoutLocked, false)
  assert.equal(page.data.orderReady, true)
  assert.equal(state.storage.has(CHECKOUT_ATTEMPT_KEY), false)
  assert.equal(calls.checkoutSharedCart.length, 1)
  assert.equal(calls.requestPayment.length, 0)
  assert.equal(polls, 1)
})

test('checkout conflict with a failed refresh prevents another submission of the stale cart', async () => {
  const state = conflictState()
  state.sharedCartError = new Error('offline')
  const { page, calls, request } = await conflictPage(state)
  await page.submitOrder(null, false, null, request)
  assert.equal(state.sharedCartReads, 1)
  assert.equal(page.data.orderReady, false)
  assert.equal(page.data.checkoutLocked, false)
  assert.match(page.data.error, /未刷新/)
  await page.openCheckout()
  assert.equal(page.data.checkoutConfirmVisible, false)
  page.setData({ checkoutConfirmVisible: true })
  await page.confirmCheckout()
  assert.equal(calls.checkoutSharedCart.length, 1)
  assert.equal(calls.requestPayment.length, 0)
})

test('late checkout conflict refresh cannot change a newly selected table', async () => {
  const state = conflictState()
  state.sharedCartDeferred = deferred()
  const { page, request } = await conflictPage(state)
  const work = page.submitOrder(null, false, null, request)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(state.sharedCartReads, 1)
  state.session = { tableCode: 'W21', tableToken: 'other-token', cartScope: 'other-cart' }
  page.beginTableRequest(state.session)
  page.setData({ error: 'new table state', orderReady: false, checkoutLocked: true, cartGeneration: 9 })
  state.sharedCartDeferred.resolve(state.sharedCart)
  await work
  assert.equal(page.data.error, 'new table state')
  assert.equal(page.data.orderReady, false)
  assert.equal(page.data.checkoutLocked, true)
  assert.equal(page.data.cartGeneration, 9)
})

test('definite pre-order checkout rejection unlocks the cart and explains that no order was created', async () => {
  const configurationError = Object.assign(new Error('wrong guest payment mode'), {
    code: 'GUEST_CHECKOUT_CONFIGURATION_UNAVAILABLE',
    statusCode: 503,
  })
  const state = {
    session: { tableCode: 'A01', tableToken: 'token-a', cartScope: 'cart-scope-for-turn-a-000000001' },
    storage: new Map(),
    checkoutError: configurationError,
  }
  const { page, calls } = await loadOrderPage(state)
  const request = { scope: scope(state.session), generation: 1 }
  page.currentTableRequest = () => request
  page.isCurrentTableRequest = (value) => Boolean(value && value.scope === request.scope && value.generation === request.generation && value.scope === scope(state.session))
  page.setData({ cart: [{ productId: 'product-001', quantity: 1, available: true }], cartGeneration: 1, cartVersion: 1 })

  await page.submitOrder(null, false, null, request)

  assert.equal(calls.checkoutSharedCart.length, 1)
  assert.equal(calls.requestPayment.length, 0)
  assert.equal(page.data.checkoutLocked, false)
  assert.equal('checkoutGuardVisible' in page.data, false)
  assert.equal(state.storage.get(CHECKOUT_ATTEMPT_KEY), undefined)
  assert.match(page.data.error, /没有创建订单/)
})

test('the previous online-payment-unavailable response also unlocks without creating a second attempt', async () => {
  const state = {
    session: { tableCode: 'A01', tableToken: 'token-a', cartScope: 'cart-scope-for-turn-a-000000001' },
    storage: new Map(),
    checkoutError: Object.assign(new Error('online payment unavailable'), {
      code: 'ONLINE_PAYMENT_UNAVAILABLE',
      statusCode: 503,
    }),
  }
  const { page, calls } = await loadOrderPage(state)
  const request = { scope: scope(state.session), generation: 1 }
  page.currentTableRequest = () => request
  page.isCurrentTableRequest = (value) => Boolean(value && value.scope === request.scope && value.generation === request.generation && value.scope === scope(state.session))
  page.setData({ cart: [{ productId: 'product-001', quantity: 1, available: true }], cartGeneration: 1, cartVersion: 1 })

  await page.submitOrder(null, false, null, request)

  assert.equal(calls.checkoutSharedCart.length, 1)
  assert.equal(page.data.checkoutLocked, false)
  assert.equal('checkoutGuardVisible' in page.data, false)
  assert.equal(state.storage.get(CHECKOUT_ATTEMPT_KEY), undefined)
  assert.match(page.data.error, /没有创建订单/)
})

for (const code of ['CHECKOUT_COUPON_RECONFIRM_REQUIRED', 'COUPON_UPGRADE_REQUOTE_REQUIRED']) {
  test(`${code} reopens price confirmation without retaining a locked checkout attempt`, async () => {
    const state = {
      session: { tableCode: 'A01', tableToken: 'token-a', cartScope: 'cart-scope-for-turn-a-000000001' },
      storage: new Map(), checkoutError: Object.assign(new Error('reconfirm price'), { code }),
    }
    const { page, calls } = await loadOrderPage(state)
    const request = { scope: scope(state.session), generation: 1 }
    page.currentTableRequest = () => request
    page.isCurrentTableRequest = (value) => Boolean(value && value.scope === request.scope && value.generation === request.generation && value.scope === scope(state.session))
    page.setData({ cart: [{ productId: 'product-001', quantity: 1, available: true }], cartGeneration: 1, cartVersion: 1 })
    await page.submitOrder(null, false, null, request)
    assert.equal(page.data.checkoutLocked, false)
    assert.equal(page.data.checkoutConfirmVisible, true)
    assert.equal(page.data.couponNeedsReview, true)
    assert.equal(state.storage.get(CHECKOUT_ATTEMPT_KEY), undefined)
    assert.equal(calls.requestPayment.length, 0)
  })
}

test('unknown checkout result preserves and retries the same idempotent attempt without a blocking sheet', async () => {
  const networkError = Object.assign(new Error('connection reset'), { code: 'NETWORK_ERROR' })
  const state = {
    session: { tableCode: 'A01', tableToken: 'token-a', cartScope: 'cart-scope-for-turn-a-000000001' },
    storage: new Map(),
    checkoutError: networkError,
  }
  const { page, calls } = await loadOrderPage(state)
  const request = { scope: scope(state.session), generation: 1 }
  page.currentTableRequest = () => request
  page.isCurrentTableRequest = (value) => Boolean(value && value.scope === request.scope && value.generation === request.generation && value.scope === scope(state.session))
  page.setData({ cart: [{ productId: 'product-001', quantity: 1, available: true }], cartGeneration: 1, cartVersion: 1 })

  await page.submitOrder(null, false, null, request)
  const retainedAttempt = state.storage.get(CHECKOUT_ATTEMPT_KEY)
  assert.ok(retainedAttempt)
  assert.equal(page.data.checkoutLocked, true)

  state.checkoutError = null
  state.checkoutResult = {
    data: {
      order: { publicId: 'guest-order-recovered-0001' },
      settlement: { payableAmountMinor: 6800 },
      sharedCart: { lines: [], generation: 2, version: 0 },
      payment: {
          publicId: 'guest-payment-recovered-0001',
          providerAction: {
            status: 'pending', presentation: 'jsapi',
          payload: { timeStamp: '1', nonceStr: 'nonce', package: 'prepay_id=test', signType: 'RSA', paySign: 'sign' },
        },
      },
    },
  }
  await page.openCheckout()
  assert.equal(page.data.lookupMissing,true)
  assert.equal(calls.checkoutSharedCart.length,1)
  await page.retryOriginalSubmission()

  assert.equal(calls.checkoutSharedCart.length, 2)
  assert.equal(calls.checkoutSharedCart[1].idempotencyKey, calls.checkoutSharedCart[0].idempotencyKey)
  assert.equal(calls.requestPayment.length, 1)
  assert.equal(state.storage.get(CHECKOUT_ATTEMPT_KEY), undefined)
})

for (const platform of ['miniprogram', 'alipay-miniprogram']) {
  test(`${platform}: quantity after-sales keeps original prices and separates unresolved orders from payable balance`, async () => {
    const original = { round: 1, status: 'fulfilling', paymentStatus: 'unpaid', totalAmountMinor: 4000, discountAmountMinor: 0,
      items: [{ id: 'original-water', productId: 'water', name: '水', quantity: 5, unitPriceMinor: 800, totalAmountMinor: 4000,
        progressText: '已停止 2 份 · 准备中 3 份' }] }
    const state = { session: { tableCode: 'B05', tableToken: 'current-token' }, storage: new Map(), orderReads: [{ promise: Promise.resolve([
      { ...original, publicId: 'stopped-two', paymentAccess: 'available', payableAmountMinor: 2400, receivableReductionMinor: 1600 },
      { ...original, publicId: 'review-bundle', totalAmountMinor: 3900, discountAmountMinor: 100, paymentAccess: 'status_review', payableAmountMinor: 0,
        settlementReviewRequired: true, items: [{ name: '原套餐', quantity: 1, unitPriceMinor: 3900, totalAmountMinor: 3900,
          components: [{ name: '水', quantity: 5, progressText: '暂停 2 份 · 准备中 3 份' }] }] },
      { ...original, publicId: 'stopped-all', paymentAccess: 'not_required', payableAmountMinor: 0, receivableReductionMinor: 4000 },
    ]) }] }
    const page = await loadAccountPage(state, platform); page.onLoad(); await page.loadData()
    assert.equal(page.data.error, '')
    assert.equal(page.data.outstandingText, '¥24'); assert.equal(page.data.settlementReviewCount, 1)
    assert.deepEqual(Array.from(page.data.selectedPublicIds), ['stopped-two'])
    const [partial, review, whole] = page.data.orders
    assert.equal(partial.totalText, '¥40'); assert.equal(partial.receivableReductionText, '¥16')
    assert.equal(partial.items[0].quantity, 5); assert.equal(partial.items[0].unitPriceText, '¥8'); assert.equal(partial.items[0].totalText, '¥40')
    assert.equal(partial.items[0].statusText, '已停止 2 份 · 准备中 3 份')
    assert.equal(review.canPay, false); assert.match(review.paymentHint, /停止金额待员工核对/)
    assert.equal(review.items[0].componentsText, '水 ×5（暂停 2 份 · 准备中 3 份）')
    assert.equal(whole.paymentText, '无需再付款'); assert.equal(whole.canPay, false)
    state.orderReads.push({ promise: Promise.resolve([{ ...original, publicId: 'replacement-table', paymentAccess: 'available', payableAmountMinor: 4000 }]) })
    state.session = { tableCode: 'B06', tableToken: 'new-token' }
    await page.loadData()
    assert.equal(page.data.settlementReviewCount, 0); assert.equal(page.data.outstandingText, '¥40')
    assert.equal(page.data.orders[0].receivableReductionText, '')
    assert.deepEqual(Array.from(page.data.selectedPublicIds), ['replacement-table'])
  })
}


test('WeChat home table scan does not wait for optional homepage content', async () => {
  const content = deferred()
  const state = { session: { tableCode: 'A01', tableToken: 'token-a', scanNonce: 'scan-a' }, storage: new Map(), guestSessionReads: 0, bootstrapDeferred: content }
  const page = await loadHomePage(state)
  const loading = page.loadData()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(state.guestSessionReads, 1)
  assert.equal(page.data.canEnter, true)
  assert.equal(page.data.loading, false)
  content.resolve({ membership: null, activities: [], content: [] })
  await loading
  assert.equal(page.data.table.code, 'A01')
  assert.equal(state.guestSessionReads, 1)
})

test('微信桌账读取失败时清空金额和付款选择，重试成功才能显示零余额',async()=>{
  const first=deferred(), failed=deferred(), recovered=deferred()
  const state={session:{tableCode:'A1',tableToken:'fixed-token'},storage:new Map(),orderReads:[first,failed,recovered]}
  const page=await loadAccountPage(state)
  page.onLoad()
  first.resolve([{publicId:'order-A',status:'submitted',payableAmountMinor:100,paymentAccess:'available',items:[]}])
  await page.loadData()
  assert.equal(page.data.selectedPublicIds.length,1)
  const next=page.loadData()
  failed.reject(Error('expired'));await next
  assert.equal(page.data.readFailed,true)
  assert.equal(page.data.outstandingText,'')
  assert.equal(page.data.selectedPublicIds.length,0)
  recovered.resolve([]);await page.retryRead()
  assert.equal(page.data.readFailed,false)
  assert.equal(page.data.outstandingText,'¥0')
})

test('a verified transfer blocks old-cart writes and a late response cannot block the freshly scanned table', async () => {
  const state = { session: {tableCode:'VIP5',tableToken:'old-token',cartScope:'visit',scanNonce:'first-scan'}, storage:new Map() }
  const transport = await loadRequestRaceModule(state)
  const path = '/api/guest/shared-cart/lines'
  const write = () => transport.request(path,{method:'POST',data:{delta:1}})
  const message = '本桌已转至 A11，请扫描 A11 桌上的桌码继续点单。'
  const moved = {statusCode:409,data:{error:{code:'GUEST_TABLE_TRANSFERRED',message}}}
  const first=write(),late=write()
  transport.calls[0].success(moved)
  await assert.rejects(first,{message})
  await assert.rejects(write(),{message})
  assert.equal(transport.calls.length,2)
  state.session={...state.session,tableCode:'A11',tableToken:'new-token',scanNonce:'second-scan'}
  transport.calls[1].success(moved)
  await assert.rejects(late,{message})
  const fresh=write()
  transport.calls[2].success({statusCode:200,data:{ok:true}})
  await fresh
})

test('WeChat history keeps delivery instructions for goods still being prepared', async () => {
  const order = { publicId: 'historic', status: 'fulfilling', paymentStatus: 'paid',
    totalAmountMinor: 45000, refundedAmountMinor: 26400, netCollectedMinor: 18600,
    items: [{ name: '饮品', status: 'preparing', quantity: 1 }] }
  const state = { session: {}, storage: new Map(), orderReads: [], historyReads: [{ promise: Promise.resolve([order]) }] }
  const page = await loadAccountPage(state)
  page.onLoad({ mode: 'history' })
  await page.loadData()
  assert.match(page.data.orders[0].paymentHint, /协调送达/)
  assert.equal(page.data.orders[0].paymentText, '部分退款')
  page.onHide()
})
