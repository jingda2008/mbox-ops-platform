const { beijingDate, beijingDateTime } = require('../../utils/format')
const { getMiniBootstrap, getMiniLoyaltyLedger } = require('../../utils/api')
const { commandIdentityScope } = require('../../utils/recoverable-command')
const { customerErrorMessage } = require('../../utils/customer-error')

const POINT_TYPE_NAMES = {
  earn: '消费积分到账',
  redeem: '积分兑换',
  expire: '积分到期',
  reverse: '退款积分冲回',
  supplement: '补发积分',
  adjust: '人工调整',
  restore: '积分返还',
}
const GROWTH_TYPE_NAMES = {
  earn: '消费成长值到账',
  reverse: '退款成长值冲回',
  supplement: '补发成长值',
  adjust: '人工调整成长值',
}

function shortDate(value) { return beijingDateTime(value, '') }

function signed(value) {
  const amount = Number(value || 0)
  return `${amount > 0 ? '+' : ''}${amount}`
}

function shortReference(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return ''
  return text.length <= 18 ? text : `…${text.slice(-12)}`
}

function ledgerMeta(item) {
  const parts = []
  const reference = shortReference(item.sourceReference)
  if (reference) parts.push(`关联单号 ${reference}`)
  if (Number.isInteger(item.policyVersion)) parts.push(`规则V${item.policyVersion}`)
  if (item.expiresAt) parts.push(`有效至 ${beijingDate(item.expiresAt)}`)
  return parts.join(' · ')
}

Page({
  data: {
    loading: true,
    error: '',
    ledgerLoading: false, ledgerError: '', ruleDisplay: null, membership: null,
    tab: 'points', rulesExpanded: false,
    points: [], hasPoints: false,
    growth: [], hasGrowth: false,
    processing: [],
  },

  onLoad(query) { this.setData({ tab: query?.tab === 'growth' ? 'growth' : 'points' }) },
  onShow() {
    if (typeof getApp === 'function') getApp()?.language?.show(this);
     this.load() },
  onHide() { this.clearMemberRead() },
  onUnload() { this.clearMemberRead() },
  clearMemberRead() {
    this.memberScope = null
    this.readGeneration = (this.readGeneration || 0) + 1
    this.setData({ rulesExpanded: false, ledgerLoading: false, ledgerError: '', ruleDisplay: null, membership: null, points: [], hasPoints: false, growth: [], hasGrowth: false, processing: [], loading: false, error: '' })
  },

  async load() {
    const generation = this.readGeneration = (this.readGeneration || 0) + 1
    this.setData({ loading: true, error: '', ledgerLoading: false, ledgerError: '', ruleDisplay: null, membership: null, points: [], hasPoints: false, growth: [], hasGrowth: false, processing: [] })
    const ledgerRequest = this.readLedger()
    try {
      const bootstrap = await getMiniBootstrap('points')
      if (generation !== this.readGeneration) return
      const membership = bootstrap.membership || null
      this.memberScope = commandIdentityScope()
      this.setData({
        loading: false,
        ledgerLoading: Boolean(membership),
        membership: membership && {
          pointsBalance: membership.pointsBalance,
          growthValue: membership.growthValue,
          expiryText: membership.pointsExpiry && membership.pointsExpiry.expiringWithin30Days > 0
            ? `近30天有 ${membership.pointsExpiry.expiringWithin30Days} 积分将到期，最近到期日 ${beijingDate(membership.pointsExpiry.nextExpiryAt)}`
            : '',
          debtText: Number(membership.pendingRecoveryPoints || 0) > 0
            ? `当前有 ${membership.pendingRecoveryPoints} 积分欠额；新到账积分会优先冲抵，期间暂不可兑换。`
            : '',
        },
      })
      if (membership) await this.showLedger(generation, ledgerRequest)
    } catch (error) {
      if (generation !== this.readGeneration) return
      this.setData({ loading: false, error: customerErrorMessage(error, '会员资料暂时无法读取') })
    }
  },

  async readLedger() {
    try { return { ledger: await getMiniLoyaltyLedger(), owner: commandIdentityScope() } }
    catch (error) { return { error } }
  },

  checkMemberScope(resultScope) {
    if (this.memberScope === commandIdentityScope() && (resultScope === undefined || resultScope === this.memberScope)) return true
    this.clearMemberRead()
    this.setData({ error: '会员身份已变化，请重新读取当前状态；原请求结果仍需核对。' })
    return false
  },

  retryLedger() {
    if (this.data.membership && !this.data.ledgerLoading && this.checkMemberScope()) {
      this.setData({ ledgerLoading: true, ledgerError: '' })
      return this.showLedger(this.readGeneration, this.readLedger())
    }
  },

  async showLedger(generation, request) {
    const result = await request
    if (generation !== this.readGeneration || !this.data.membership || !this.checkMemberScope(result.owner)) return
    if (!Array.isArray(result.ledger?.points) || !Array.isArray(result.ledger?.growth)) {
      this.setData({ ledgerLoading: false, ledgerError: customerErrorMessage(result.error, '积分明细暂时无法读取') })
      return
    }
    const ledger = result.ledger
    this.setData({
      ledgerLoading: false, ledgerError: '', ruleDisplay: ledger.ruleDisplay || null,
      hasPoints: (ledger.points || []).length > 0,
      hasGrowth: (ledger.growth || []).length > 0,
      points: (ledger.points || []).map((item) => ({
        id: item.id,
        title: POINT_TYPE_NAMES[item.entryType] || '积分变动',
        description: item.description || '以门店记录为准',
        metaText: ledgerMeta(item),
        amountText: signed(item.pointsDelta),
        balanceText: `余额 ${item.balanceAfter}`,
        occurredAt: shortDate(item.occurredAt),
        positive: Number(item.pointsDelta || 0) > 0,
      })),
      growth: (ledger.growth || []).map((item) => ({
        id: item.id,
        title: GROWTH_TYPE_NAMES[item.entryType] || '成长值变动',
        description: item.description || '以门店记录为准',
        metaText: ledgerMeta(item),
        amountText: signed(item.growthDelta),
        balanceText: `成长值 ${item.balanceAfter}`,
        occurredAt: shortDate(item.occurredAt),
        positive: Number(item.growthDelta || 0) > 0,
      })),
      processing: (ledger.processing || []).slice(0, 5).map((item) => ({
        key: item.key,
        title: item.title || '积分确认进展',
        message: item.message || '门店正在确认本次记录。',
        referenceText: shortReference(item.sourceReference)
          ? `关联单号 ${shortReference(item.sourceReference)}`
          : '',
        updatedAt: shortDate(item.updatedAt),
        active: Boolean(item.active),
      })),
    })
  },

  toggleRules() { this.setData({ rulesExpanded: !this.data.rulesExpanded }) },

  switchTab(event) {
    const tab = event.currentTarget.dataset.tab
    if (tab === 'points' || tab === 'growth') this.setData({ tab })
  },

  openMembership() { wx.switchTab({ url: '/pages/profile/index' }) },
})
