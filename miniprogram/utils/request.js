const { currentTransfer, recordTransfer } = require('./table-transfer')
const { parseInstant } = require('./format')
const { getRuntimeConfig } = require('../config/index')
const { getTableSession, clearTableConnection } = require('./session')
const { tableRequestScope } = require('./table-request-scope')

const LEGACY_COOKIE_KEY = 'mbox.http.cookie.v1'
const RESERVATION_COOKIE_NAME = 'mbox_reservation_session'
const GUEST_COOKIE_NAME = '__Host-mbox_guest_session'
const RESERVATION_COOKIE_KEY = 'mbox.http.cookie.reservation.v2'
const GUEST_COOKIE_KEY = 'mbox.http.cookie.guest.v2'
const DEVICE_KEY = 'mbox.device.key.v1'
const WECHAT_TOKEN_KEY = 'mbox.wechat.identity.accessToken.v1'
let credentialGeneration = 0
function identityScope() {
  return JSON.stringify([wx.getStorageSync('mbox.wechat.identity.principal.v1') || null, wx.getStorageSync('mbox.membership.loggedOut.v1') || null])
}

// The guest cookie and the WeChat member have separate lifetimes on one device.
const GUEST_MEMBER_KEY = 'mbox.guest.member-binding.v1'
function guestMember() {
  const principal = wx.getStorageSync('mbox.wechat.identity.principal.v1')
  return !wx.getStorageSync('mbox.membership.loggedOut.v1') && principal?.principalId || ''
}
function confirmedGuestMember() {
  const binding = wx.getStorageSync(GUEST_MEMBER_KEY)
  const member = guestMember()
  return !!member && binding?.member === member && binding.confirmed === true && !!wx.getStorageSync(GUEST_COOKIE_KEY)
}
function guestCookieNeedsIdentityRefresh() {
  if (!wx.getStorageSync(GUEST_COOKIE_KEY)) return false
  const binding = wx.getStorageSync(GUEST_MEMBER_KEY)
  const member = guestMember()
  return binding ? binding.member !== member || (!!member && !binding.verified) : !!member
}

const COOKIE_STORAGE_KEYS = Object.freeze({
  [RESERVATION_COOKIE_NAME]: RESERVATION_COOKIE_KEY,
  [GUEST_COOKIE_NAME]: GUEST_COOKIE_KEY,
})

function deviceKey() {
  let value = wx.getStorageSync(DEVICE_KEY)
  if (typeof value === 'string' && value.length >= 8) return value
  value = `mini-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`
  wx.setStorageSync(DEVICE_KEY, value)
  return value
}

function removeHeader(headers, name) {
  Object.keys(headers).forEach((key) => {
    if (key.toLowerCase() === name) delete headers[key]
  })
}

function parseCookiePair(value) {
  if (typeof value !== 'string') return null
  const pair = value.split(';', 1)[0].trim()
  const separator = pair.indexOf('=')
  if (separator <= 0) return null
  const name = pair.slice(0, separator).trim()
  const cookieValue = pair.slice(separator + 1).trim()
  if (!Object.prototype.hasOwnProperty.call(COOKIE_STORAGE_KEYS, name)) return null
  if (cookieValue && !/^[^\s,;]+$/.test(cookieValue)) return null
  return { name, value: cookieValue, pair: `${name}=${cookieValue}` }
}

function migrateLegacyCookie() {
  const legacy = wx.getStorageSync(LEGACY_COOKIE_KEY)
  if (!legacy) return
  const parsed = parseCookiePair(legacy)
  if (parsed) wx.setStorageSync(COOKIE_STORAGE_KEYS[parsed.name], parsed.pair)
  wx.removeStorageSync(LEGACY_COOKIE_KEY)
}

function storedCookie(name) {
  migrateLegacyCookie()
  const value = wx.getStorageSync(COOKIE_STORAGE_KEYS[name])
  const parsed = parseCookiePair(value)
  return parsed && parsed.name === name && parsed.value ? parsed.pair : ''
}

function reservationCookie() {
  return storedCookie(RESERVATION_COOKIE_NAME)
}

function requestCredentialDomain(path) {
  const normalized = String(path || '').split('?', 1)[0]
  if (normalized === '/api/public' || normalized.startsWith('/api/public/')) return 'reservation'
  if (normalized === '/api/guest' || normalized.startsWith('/api/guest/')) return 'guest'
  return 'none'
}

function isCreateRedemptionRequest(path, settings) {
  return String(path || '').split('?', 1)[0] === '/api/public/mini/redemptions'
    && String((settings && settings.method) || 'GET').toUpperCase() === 'POST'
}

function isWechatGuestScanRequest(path, settings) {
  return String(path || '').split('?', 1)[0] === '/api/guest/session/scan'
    && String((settings && settings.method) || 'GET').toUpperCase() === 'POST'
}

function buildHeaders(path, extraHeaders, settings) {
  const config = getRuntimeConfig()
  const requestedDomain = settings && settings.credentialDomain
  const anonymous = requestedDomain === 'none'
  const session = anonymous ? {} : getTableSession()
  const headers = Object.assign({
    accept: 'application/json',
    'x-mbox-store-id': config.storeId,
    ...(anonymous ? {} : {
      'x-mbox-guest-device': deviceKey(),
      'x-mbox-table-code': session.tableCode || '',
    }),
  }, extraHeaders || {})
  if (settings.data !== undefined && settings.data !== null) {
    headers['content-type'] = 'application/json'
  }
  removeHeader(headers, 'cookie')
  if (requestedDomain && !['none', 'wechat_identity', 'reservation+guest', 'guest+wechat_identity'].includes(requestedDomain)) {
    throw new Error('请求凭证域无效')
  }
  if (requestedDomain === 'reservation+guest' && !isCreateRedemptionRequest(path, settings)) {
    throw new Error('双会话凭证仅限创建会员兑换')
  }
  if (requestedDomain === 'guest+wechat_identity' && !isWechatGuestScanRequest(path, settings)) {
    throw new Error('微信身份仅可随桌码扫描请求发送')
  }
  const domain = requestedDomain === 'reservation+guest'
    ? 'reservation+guest'
    : requestedDomain === 'guest+wechat_identity' ? 'guest'
    : requestedDomain === 'none' ? 'none' : requestCredentialDomain(path)
  if (anonymous) {
    // A shared acquisition preview is public copy, not a continuation of an
    // existing member or table context.  Do not let caller headers reattach it.
    removeHeader(headers, 'authorization')
    removeHeader(headers, 'x-mbox-guest-device')
    removeHeader(headers, 'x-mbox-table-code')
  }
  if (domain !== 'none') removeHeader(headers, 'authorization')
  const cookies = []
  if (domain === 'reservation' || domain === 'reservation+guest') {
    const reservationCookie = storedCookie(RESERVATION_COOKIE_NAME)
    if (reservationCookie) cookies.push(reservationCookie)
  }
  if (domain === 'guest' || domain === 'reservation+guest') {
    const guestCookie = storedCookie(GUEST_COOKIE_NAME)
    if (guestCookie) cookies.push(guestCookie)
  }
  if (cookies.length) headers.cookie = cookies.join('; ')

  if (settings && settings.credentialDomain === 'wechat_identity') {
    if (domain !== 'none') throw new Error('微信身份凭证不能发送到预约或桌台会话接口')
    const hasExplicitAuthorization = Object.keys(headers).some((key) => key.toLowerCase() === 'authorization')
    if (!hasExplicitAuthorization) {
      const identityToken = wx.getStorageSync(WECHAT_TOKEN_KEY)
      if (typeof identityToken !== 'string' || identityToken.length < 32 || identityToken.includes(' ')) {
        throw new Error('微信身份会话无效')
      }
      headers.authorization = `Bearer ${identityToken}`
    }
  }
  if (settings && settings.credentialDomain === 'guest+wechat_identity') {
    const identityToken = settings.scanIdentityToken === undefined ? wx.getStorageSync(WECHAT_TOKEN_KEY) : settings.scanIdentityToken
    // A table scan may still create a browse-only guest session if WeChat
    // login is temporarily unavailable.  It must never fabricate a bearer or
    // send it to another guest endpoint.
    if (typeof identityToken === 'string' && identityToken.length >= 32 && !identityToken.includes(' ')) {
      headers.authorization = `Bearer ${identityToken}`
    }
  }
  return headers
}

function splitSetCookieHeader(value) {
  if (typeof value !== 'string') return []
  return value.split(/,(?=\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=)/g).map((part) => part.trim()).filter(Boolean)
}

function allSetCookieValues(headers, responseCookies) {
  const values = []
  Object.keys(headers || {}).forEach((key) => {
    if (key.toLowerCase() !== 'set-cookie') return
    const raw = headers[key]
    if (Array.isArray(raw)) raw.forEach((value) => values.push(...splitSetCookieHeader(value)))
    else values.push(...splitSetCookieHeader(raw))
  })
  if (Array.isArray(responseCookies)) {
    responseCookies.forEach((value) => values.push(...splitSetCookieHeader(value)))
  }
  return values
}

function cookieWasCleared(setCookieValue, parsed) {
  if (!parsed.value) return true
  const attributes = String(setCookieValue).split(';').slice(1).map((value) => value.trim())
  for (const attribute of attributes) {
    const separator = attribute.indexOf('=')
    const name = (separator < 0 ? attribute : attribute.slice(0, separator)).trim().toLowerCase()
    const value = separator < 0 ? '' : attribute.slice(separator + 1).trim()
    if (name === 'max-age' && Number(value) <= 0) return true
    if (name === 'expires') {
      const expiry = Date.parse(value)
      if (Number.isFinite(expiry) && expiry <= Date.now()) return true
    }
  }
  return false
}

function rememberCookies(headers, responseCookies, options) {
  const allowGuest = !options || options.allowGuest !== false
  allSetCookieValues(headers, responseCookies).forEach((setCookieValue) => {
    const parsed = parseCookiePair(setCookieValue)
    if (!parsed) return
    // A delayed response from a previous table must not replace (or clear)
    // the current table's guest session.  Reservation and identity domains
    // deliberately remain outside this table-scope guard.
    if (parsed.name === GUEST_COOKIE_NAME && !allowGuest) return
    if (parsed.name === RESERVATION_COOKIE_NAME && options.allowReservation === false) return
    const storageKey = COOKIE_STORAGE_KEYS[parsed.name]
    if (parsed.name === GUEST_COOKIE_NAME) wx.removeStorageSync(GUEST_MEMBER_KEY)
    if (cookieWasCleared(setCookieValue, parsed)) wx.removeStorageSync(storageKey)
    else {
      wx.setStorageSync(storageKey, parsed.pair)
      if (parsed.name === GUEST_COOKIE_NAME && options.scanBinding) wx.setStorageSync(GUEST_MEMBER_KEY, options.scanBinding)
    }
  })
}

function attachErrorDetails(error, detail) {
  const details = detail && detail.details
  if (error.code !== 'GUEST_ORDER_DUPLICATE_CONFIRMATION_REQUIRED'
    || !details || typeof details !== 'object' || Array.isArray(details)) return
  const id = details.conflictingOrderId
  if (typeof id !== 'string' || id.length < 8 || id.length > 128 || /[\s\x00-\x1f]/.test(id)) return
  error.details = { conflictingOrderId: id }
  if (typeof details.conflictingOrderCreatedAt === 'string'
    && details.conflictingOrderCreatedAt.length <= 64 && Number.isFinite(parseInstant(details.conflictingOrderCreatedAt))) {
    error.details.conflictingOrderCreatedAt = details.conflictingOrderCreatedAt
  }
}

function request(path, options) {
  const config = getRuntimeConfig()
  const session = getTableSession()
  const settings = options || {}
  const generation = credentialGeneration, identity = identityScope()
  // Every credentialed request captures the current table identity.  A guest
  // Set-Cookie can be returned by any authenticated route, not just the scan
  // endpoint, so protecting only callers that remembered to opt in leaves a
  // cross-table race on orders, carts and payment recovery.
  const guardGuestCookiePersistence = settings.credentialDomain !== 'none'
  const expectedTableScope = guardGuestCookiePersistence
    ? String(settings.expectedTableScope || tableRequestScope(session))
    : null
  const reservationAtSend = settings.credentialDomain === 'none' ? '' : reservationCookie()
  const analytics = path === '/api/public/mini/menu-insights'
  const issuingReservation = path === '/api/public/reservation/session' && settings.method === 'POST'
  const guestRequest = requestCredentialDomain(path) === 'guest'
  const transfer = guestRequest && currentTransfer(session)
  if (transfer) return Promise.reject(Object.assign(new Error(transfer), { code: 'GUEST_TABLE_TRANSFERRED', statusCode: 409 }))
  if (!config.apiBaseUrl || !config.storeId) return Promise.reject(new Error('尚未配置 API 地址或门店编号'))
  if (settings.requireTableSession !== false && !session.tableCode) return Promise.reject(new Error('请先扫描桌码进入当前桌次'))
  return new Promise((resolve, reject) => {
    const header = buildHeaders(path, settings.headers, settings)
    const scan = isWechatGuestScanRequest(path,settings)
    const assistedPoints = path.split('?',1)[0] === '/api/guest/shared-cart/assisted-points'
    const member = scan || assistedPoints ? guestMember() : ''
    const guestAtScan = scan && wx.getStorageSync(GUEST_COOKIE_KEY)
    if (assistedPoints) {
      const binding = wx.getStorageSync(GUEST_MEMBER_KEY)
      if (!member || !binding?.verified || binding.member !== member || !header.cookie || (settings.method==='POST' && !confirmedGuestMember())) {
        throw new Error('请先确认当前会员与本桌的连接，再核对代点积分')
      }
    }
    wx.request({
      url: `${config.apiBaseUrl}${path}`,
      method: settings.method || 'GET',
      data: settings.data,
      header,
      timeout: analytics ? 1800 : config.requestTimeoutMs,
      success(response) {
        try {
          if (settings.credentialDomain !== 'none' && (generation !== credentialGeneration || identity !== identityScope()
            || (settings.isCurrentIdentity && !settings.isCurrentIdentity()))) {
            reject(Object.assign(new Error('登录身份已变化，已忽略旧请求结果，请核对当前状态。'), { code: 'COMMAND_RECOVERY_SCOPE_CHANGED' }))
            return
          }
          // An anonymous public preview must not turn a server misconfiguration
          // into a newly persisted member or guest session on the device.
          const scannedVisit = scan && member && header.authorization && response.statusCode===200 &&
            settings.data?.expectedCartScope && response.data?.data?.cartScope===settings.data.expectedCartScope
          if (!analytics && settings.credentialDomain !== 'none') {
            const guestCookieScopeMatches = expectedTableScope === null
              || tableRequestScope(getTableSession()) === expectedTableScope
            // A late response for an expired cookie may clear it after its replacement arrived.
            rememberCookies(response.header, response.cookies, {
              allowGuest: guestCookieScopeMatches,
              scanBinding: scan && {member,verified: !!member && !!header.authorization, confirmed: !!scannedVisit && response.data.data.status==='active'},
              allowReservation: issuingReservation || reservationAtSend === reservationCookie(),
            })
            if (issuingReservation && response.statusCode >= 200 && response.statusCode < 300 &&
                !allSetCookieValues(response.header, response.cookies).some(value => {
                  const parsed = parseCookiePair(value)
                  return parsed && parsed.name === RESERVATION_COOKIE_NAME && !cookieWasCleared(value, parsed)
                })) throw Object.assign(new Error('预约会话凭据未收到，请重试。'), { code: 'RESERVATION_COOKIE_MISSING' })
          }
          // A same-device scan can validate the member and reuse the cookie issued seconds earlier.
          if (scannedVisit && response.data.data.status==='already_active' &&
            expectedTableScope===tableRequestScope(getTableSession()) && guestAtScan && guestAtScan===wx.getStorageSync(GUEST_COOKIE_KEY)) {
            const binding=wx.getStorageSync(GUEST_MEMBER_KEY)
            if(binding?.verified && binding.member===member)wx.setStorageSync(GUEST_MEMBER_KEY,{...binding,confirmed:true})
          }
          if (response.statusCode >= 200 && response.statusCode < 300) return resolve(response.data)
          const body = response.data || {}
          const detail = body.error || (response.statusCode === 429 && body.data && body.data.status === 'rate_limited' ? body.data : body)
          const error = new Error(detail.message || `请求失败（${response.statusCode}）`)
          error.code = detail.code || (detail.status === 'rate_limited' ? 'GUEST_SERVICE_RATE_LIMITED' : 'HTTP_ERROR')
          error.statusCode = response.statusCode
          const currentSession = getTableSession()
          if (guestRequest && error.code === 'GUEST_TABLE_TRANSFERRED' && expectedTableScope === tableRequestScope(currentSession)
            && session.scanNonce === currentSession.scanNonce) recordTransfer(session, error.message)

          if (detail.commitDisposition === 'not_committed') error.commitDisposition = 'not_committed'
          attachErrorDetails(error, detail)
          if (typeof detail.retryAt === 'string') error.retryAt = detail.retryAt
          // A rejected guest call is the first reliable evidence that this
          // device's table credential has ended. Do not leave a stale local
          // table binding to keep polling carts and service tasks as 5xx/401.
          // Scope-check first so an old A response can never clear a newer B.
          if (requestCredentialDomain(path) === 'guest'
            && ['GUEST_SESSION_INVALID', 'TABLE_SESSION_ENDED'].includes(error.code)
            && expectedTableScope !== null
            && tableRequestScope(getTableSession()) === expectedTableScope) {
            clearTableConnection()
          }
          reject(error)
        } catch (error) { reject(error) }
      },
      fail(error) {
        const requestError = new Error(error.errMsg || '网络连接失败')
        requestError.code = 'NETWORK_ERROR'
        reject(requestError)
      },
    })
  })
}

function storeWechatIdentityToken(token) {
  if (typeof token !== 'string' || token.length < 32 || token.includes(' ')) {
    throw new Error('微信身份会话格式无效')
  }
  wx.setStorageSync(WECHAT_TOKEN_KEY, token)
}

function clearWechatIdentityToken() {
  credentialGeneration += 1
  wx.removeStorageSync(WECHAT_TOKEN_KEY)
  wx.removeStorageSync(RESERVATION_COOKIE_KEY)
}

function clearReservationCookie() {
  credentialGeneration += 1
  wx.removeStorageSync(RESERVATION_COOKIE_KEY)
  wx.removeStorageSync(LEGACY_COOKIE_KEY)
}

module.exports = { request, confirmedGuestMember, guestCookieNeedsIdentityRefresh, deviceKey, storeWechatIdentityToken, clearWechatIdentityToken, clearReservationCookie, reservationCookie }
