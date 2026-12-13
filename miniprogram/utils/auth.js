const { parseInstant } = require('./format')
const { getRuntimeConfig } = require('../config/index')
const {
  request, deviceKey, storeWechatIdentityToken, clearWechatIdentityToken, clearReservationCookie, reservationCookie,
} = require('./request')
const { randomId } = require('./id')

const EXPIRY_KEY = 'mbox.public.session.expiresAt'
const ASSERTION_KEY = 'mbox.public.identity.assertion'
const WECHAT_EXPIRY_KEY = 'mbox.wechat.identity.expiresAt.v1'
const WECHAT_PRINCIPAL_KEY = 'mbox.wechat.identity.principal.v1'
const MEMBER_LOGGED_OUT_KEY = 'mbox.membership.loggedOut.v1'
let inFlightSession = null
let inFlightIdentity = null
let identityGeneration = 0
let sessionRevision = 0
const memberListeners = new Set()
function observeMemberIdentity(listener) {
  memberListeners.add(listener)
  return () => memberListeners.delete(listener)
}
function notifyMemberIdentity() {
  for (const listener of memberListeners) listener()
}
function assertIdentityGeneration(generation) {
  if (identityGeneration !== generation) throw Object.assign(new Error('登录身份已变化，请重新确认本人身份。'), { code: 'COMMAND_RECOVERY_SCOPE_CHANGED' })
}

function isMembershipLoggedOut() {
  return wx.getStorageSync(MEMBER_LOGGED_OUT_KEY) === '1'
}

function markMembershipLoggedOut() {
  identityGeneration += 1
  inFlightIdentity = null
  inFlightSession = null
  wx.setStorageSync(MEMBER_LOGGED_OUT_KEY, '1')
  notifyMemberIdentity()
}

function clearMembershipLoggedOut() {
  wx.removeStorageSync(MEMBER_LOGGED_OUT_KEY)
  notifyMemberIdentity()
}

function anonymousAssertion() {
  let value = wx.getStorageSync(ASSERTION_KEY)
  if (typeof value === 'string' && value.length >= 16) return value
  value = randomId('mini-anonymous-identity')
  wx.setStorageSync(ASSERTION_KEY, value)
  return value
}

function wxLogin() {
  return new Promise((resolve, reject) => {
    wx.login({
      timeout: 10_000,
      success(result) {
        if (result && typeof result.code === 'string' && result.code.trim()) return resolve(result.code.trim())
        reject(new Error('微信登录未返回有效凭证'))
      },
      fail(error) {
        reject(new Error((error && error.errMsg) || '微信登录失败'))
      },
    })
  })
}

function assertWechatIdentityConfig(config) {
  const missing = []
  if (!config.identityTenantId) missing.push('identityTenantId')
  if (!config.identityStoreId) missing.push('identityStoreId')
  if (!config.wechatAppId) missing.push('wechatAppId')
  if (missing.length) throw new Error(`微信身份配置不完整：${missing.join('、')}`)
}

function isCustomerSessionInvalid(error) {
  const message = String((error && error.message) || '')
  const code = String((error && error.code) || '')
  return Boolean(error && error.statusCode === 401)
    || code === 'RESERVATION_SESSION_INVALID'
    || code === 'AUTHENTICATION_REQUIRED'
    || /预约会话已失效|登录状态已失效|登录或桌边会话已过期|重新进入预约/.test(message)
}

function isWechatIdentityUnavailable(error) {
  const message = String((error && error.message) || '')
  const code = String((error && error.code) || '')
  return code === 'WECHAT_IDENTITY_UNAVAILABLE'
    || code === 'ROUTE_NOT_FOUND'
    || /请求的页面或接口不存在|ROUTE_NOT_FOUND/.test(message)
}

async function authenticateWechat(config, checkoutOnly = false) {
  const generation = identityGeneration
  assertWechatIdentityConfig(config)
  try {
    const challengeAttemptId = randomId('wechat-challenge')
    const [challenge, code] = await Promise.all([request('/api/wechat/challenges', {
      method: 'POST',
      requireTableSession: false,
      data: {
        tenantId: config.identityTenantId,
        storeId: config.identityStoreId,
        appId: config.wechatAppId,
        idempotencyKey: challengeAttemptId,
      },
    }), wxLogin()])
    assertIdentityGeneration(generation)
    const authenticated = await request('/api/wechat/code-authentication', {
      method: 'POST',
      requireTableSession: false,
      data: {
        tenantId: config.identityTenantId,
        storeId: config.identityStoreId,
        appId: config.wechatAppId,
        code,
        state: challenge.state,
        nonce: challenge.nonce,
        idempotencyKey: randomId('wechat-authentication'),
      },
    })
    assertIdentityGeneration(generation)
    if (checkoutOnly) {
      const prior = wx.getStorageSync(WECHAT_PRINCIPAL_KEY)
      if (!authenticated.principal || !authenticated.principal.principalId ||
          (prior && prior.principalId !== authenticated.principal.principalId)) {
        throw new Error('微信身份已变化，请重新扫描桌码。')
      }
      return authenticated.accessToken
    }
    const prior = wx.getStorageSync(WECHAT_PRINCIPAL_KEY)
    if (!isMembershipLoggedOut() && prior && prior.principalId && prior.principalId !== authenticated.principal?.principalId) {
      throw Object.assign(new Error('微信身份已变化，请重新确认本人身份。'), { code: 'COMMAND_RECOVERY_SCOPE_CHANGED' })
    }
    storeWechatIdentityToken(authenticated.accessToken)
    wx.setStorageSync(WECHAT_EXPIRY_KEY, authenticated.expiresAt || '')
    wx.setStorageSync(WECHAT_PRINCIPAL_KEY, authenticated.principal || null)
    notifyMemberIdentity()
    return authenticated.accessToken
  } catch (error) {
    if (isWechatIdentityUnavailable(error) || (error && error.statusCode === 404)) {
      const unavailable = new Error('微信身份服务暂时未开通')
      unavailable.code = 'WECHAT_IDENTITY_UNAVAILABLE'
      throw unavailable
    }
    throw error
  }
}

// Table scans need the verified WeChat bearer, not the separate reservation
// cookie. Share authentication with app startup without waiting for that cookie.
function ensureWechatIdentity(force) {
  const config = getRuntimeConfig()
  if (!config.wechatIdentityEnabled || isMembershipLoggedOut()) return Promise.resolve(null)
  if (inFlightIdentity) return inFlightIdentity
  const expiry = parseInstant(wx.getStorageSync(WECHAT_EXPIRY_KEY) || '')
  const token = wx.getStorageSync('mbox.wechat.identity.accessToken.v1')
  if (!force && expiry > Date.now() + 60_000 && typeof token === 'string' && token.length >= 32) return Promise.resolve(token)
  const pending = authenticateWechat(config)
  inFlightIdentity = pending
  pending.finally(() => {
    if (inFlightIdentity === pending) inFlightIdentity = null
  }).catch(() => undefined)
  return pending
}

// 入会/认领会员时取一枚服务端可校验的微信身份令牌，让服务端把本微信绑到会员上。
// 登出后也会重新走 wx.login + 服务端 code2session（不碰 access_token 接口）；失败返回 null，不阻断入会。
async function obtainWechatIdentityForMembership() {
  const config = getRuntimeConfig()
  if (!config.wechatIdentityEnabled) return null
  try {
    if (!isMembershipLoggedOut()) {
      const token = await ensureWechatIdentity(false)
      if (typeof token === 'string' && token.length >= 32) return token
    }
    return await authenticateWechat(config)
  } catch (_error) {
    if (_error && _error.code === 'COMMAND_RECOVERY_SCOPE_CHANGED') throw _error
    return null
  }
}

async function issueReservationSession(provider, providerAssertion) {
  const generation = identityGeneration
  const response = await request('/api/public/reservation/session', {
    isCurrentIdentity: () => identityGeneration === generation,
    method: 'POST',
    requireTableSession: false,
    headers: { 'idempotency-key': randomId('public-session') },
    data: {
      provider,
      providerAssertion,
      deviceFingerprint: deviceKey(),
    },
  })
  assertIdentityGeneration(generation)
  const data = response.data || response
  wx.setStorageSync(EXPIRY_KEY, data.expiresAt || '')
  sessionRevision += 1
  return { generation, revision: sessionRevision }
}

async function openReservationSession(force) {
  const generation = identityGeneration
  const config = getRuntimeConfig()

  let provider = 'anonymous'
  let providerAssertion = anonymousAssertion()

  // 会员主动退出后保持匿名浏览，直到再次授权手机号入会；避免微信身份立刻把旧会员拉回来导致“退不出去”。
  if (config.wechatIdentityEnabled && !isMembershipLoggedOut()) {
    providerAssertion = await ensureWechatIdentity(force)
    provider = 'wechat'
  } else if (!config.isDevelopment && !isMembershipLoggedOut()) {
    throw new Error('正式小程序尚未启用微信身份，已停止匿名访问')
  }

  assertIdentityGeneration(generation)
  return issueReservationSession(provider, providerAssertion)
}

function ensureCustomerSession(force, rejectedSession) {
  if (rejectedSession) assertIdentityGeneration(rejectedSession.generation)
  if (inFlightSession) return inFlightSession
  if (rejectedSession && rejectedSession.revision !== sessionRevision) force = false
  const expiry = parseInstant(wx.getStorageSync(EXPIRY_KEY) || '')
  if (!force && expiry > Date.now() + 60_000 && reservationCookie()) {
    return Promise.resolve({ generation: identityGeneration, revision: sessionRevision })
  }
  wx.removeStorageSync(EXPIRY_KEY)
  const pending = openReservationSession(Boolean(force))
  inFlightSession = pending
  pending.finally(() => {
    if (inFlightSession === pending) inFlightSession = null
  }).catch(() => undefined)
  return pending
}

function clearCustomerSession() {
  identityGeneration += 1
  inFlightIdentity = null
  inFlightSession = null
  wx.removeStorageSync(EXPIRY_KEY)
  clearReservationCookie()
  wx.removeStorageSync(WECHAT_EXPIRY_KEY)
  wx.removeStorageSync(WECHAT_PRINCIPAL_KEY)
  clearWechatIdentityToken()
  notifyMemberIdentity()
}

function rotateAnonymousAssertion() {
  wx.removeStorageSync(ASSERTION_KEY)
  return anonymousAssertion()
}

async function restartAnonymousCustomerSession() {
  clearCustomerSession()
  rotateAnonymousAssertion()
  markMembershipLoggedOut()
  await ensureCustomerSession(true)
}

module.exports = {
  observeMemberIdentity,
  getCustomerSessionRevision: () => identityGeneration + ':' + sessionRevision,
  getCustomerIdentityGeneration: () => identityGeneration,
  ensureCustomerSession,
  ensureWechatIdentity,
  obtainWechatIdentityForMembership,
  obtainWechatCheckoutToken: () => authenticateWechat(getRuntimeConfig(), true),
  clearCustomerSession,
  restartAnonymousCustomerSession,
  isCustomerSessionInvalid,
  isWechatIdentityUnavailable,
  isMembershipLoggedOut,
  markMembershipLoggedOut,
  clearMembershipLoggedOut,
}
