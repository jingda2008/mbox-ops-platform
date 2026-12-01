const { beijingDate, parseInstant, money, dateTime } = require('../../utils/format')
const { beginMemberAction, invalidateMemberActions } = require('../../utils/member-page-action')
const { memberCardProgress: buildMemberCardProgress, progressNumber } = require('../../utils/member-card-progress')
const { availableCouponCount } = require('../../utils/member-pagination')
const { commandIdentityScope } = require('../../utils/recoverable-command')
const { getCustomerBenefits, getChannelWalletPage, getMiniBootstrap, claimAnnualDailySnack } = require('../../utils/api')
const { customerErrorMessage } = require('../../utils/customer-error')
const { getRuntimeConfig } = require('../../config/index')

const LEVEL_NAMES = { member: '普卡会员', silver: '银卡会员', gold: '金卡会员' }
const LEVEL_ENGLISH = { member: 'M-BOX MEMBER', silver: 'SILVER MEMBER', gold: 'GOLD MEMBER' }
const CARD_LEVEL_NAMES = { member: '普卡', silver: '银卡', gold: '金卡' }
const MEMBER_CARD_PREVIEW_PROGRESS = {
  member: { rollingGrowth: 680, upgradeThreshold: 2000, upgradeRemaining: 1320, nextTier: 'silver' },
  silver: { rollingGrowth: 3680, upgradeThreshold: 5000, upgradeRemaining: 1320, nextTier: 'gold' },
  gold: { rollingGrowth: 5680, upgradeThreshold: null, upgradeRemaining: null, nextTier: null },
}
const BENEFIT_NAMES = {
  gift_product: '赠送好礼', discount: '折扣权益', credit: '金额权益', access: '专属资格', other: '会员权益',
}
const BENEFIT_STATUS_NAMES = { issued: '可使用', reserved: '已暂留', consumed: '已使用', fulfilled: '已使用', expired: '已失效', revoked: '已撤回' }
const ANNUAL_STATUS_NAMES = {
  pending: '待生效', available: '可使用', reserved: '已暂留', redeemed: '已核销',
  cancelled: '已取消', expired: '已过期', tier_invalid: '等级失效',
  confirming: '结果确认中', renewal_unlock: '续级后可解锁',
}
const CALENDAR_FILTERS = [
  { value: 'all', name: '全部状态' },
  { value: 'pending', name: '待生效' },
  { value: 'available', name: '可使用' },
  { value: 'reserved', name: '已暂留' },
  { value: 'redeemed', name: '已核销' },
  { value: 'cancelled', name: '已取消' },
  { value: 'expired', name: '已过期' },
  { value: 'tier_invalid', name: '等级失效' },
  { value: 'confirming', name: '结果确认中' },
  { value: 'renewal_unlock', name: '续级后可解锁' },
]

function number(value) { return Number.isFinite(Number(value)) ? Number(value) : 0 }

function memberCardPreviewLevel() {
  try {
    const options = wx.getEnterOptionsSync ? wx.getEnterOptionsSync() : wx.getLaunchOptionsSync()
    const level = options && options.query && options.query.memberCardPreview
    return getRuntimeConfig().isDevelopment && ['member', 'silver', 'gold'].includes(level) ? level : ''
  } catch (_error) {
    return ''
  }
}

function memberCardProgress(level, progress, previewLevel, status, lifetimeGrowth) {
  return buildMemberCardProgress(level,
    previewLevel ? MEMBER_CARD_PREVIEW_PROGRESS[level] : progress,
    previewLevel ? 'ready' : status, lifetimeGrowth)
}

function membershipView(item) {
  const previewLevel = memberCardPreviewLevel()
  const displayLevel = previewLevel || item.level
  const progress = item.tierProgress || null
  const reportedGrowth = progressNumber(item.qualificationGrowth)
  const qualificationGrowth = reportedGrowth !== null ? reportedGrowth : progressNumber(progress && progress.rollingGrowth)
  const nextLevel = progress && progress.nextTier ? LEVEL_NAMES[progress.nextTier] : ''
  const nextText = !progress || qualificationGrowth === null || !nextLevel || progressNumber(progress.upgradeRemaining) === null
    ? '当前等级权益以页面说明为准'
    : progress.upgradeRemaining > 0
      ? `距离${nextLevel}还差 ${progress.upgradeRemaining} 成长值`
      : `已达到${nextLevel}成长值条件，升级结果会在这里更新`
  const periodAt = progress && (progress.periodStatus === 'grace' ? progress.graceEndsAt : progress.periodEndsAt)
  const threshold = progress && number(progress.upgradeThreshold)
  const progressPercent = threshold && qualificationGrowth !== null
    ? Math.max(0, Math.min(100, Math.round((qualificationGrowth / threshold) * 100))) : 0
  return Object.assign({
    memberNo: item.memberNo,
    memberCodeQrDataUrl: item.memberCodeQrDataUrl || '',
    level: displayLevel,
    levelText: LEVEL_NAMES[displayLevel] || 'M-BOX会员',
    levelEnglish: LEVEL_ENGLISH[displayLevel] || 'MEMBER',
    pointsBalance: number(item.pointsBalance),
    growthValue: number(item.growthValue),
    lifetimeGrowth: number(item.lifetimeGrowth === undefined ? item.growthValue : item.lifetimeGrowth),
    tierQualificationGrowth: item.tierQualificationGrowth === null || item.tierQualificationGrowth === undefined
      ? null : number(item.tierQualificationGrowth),
    qualificationGrowth,
    qualificationGrowthText: qualificationGrowth === null ? '暂未统计' : String(qualificationGrowth),
    qualificationText: progress && qualificationGrowth !== null
      ? `近${progress.evaluationWindowMonths}个月成长值 ${qualificationGrowth}`
      : '成长记录会在这里持续更新',
    qualificationProgressText: threshold && qualificationGrowth !== null
      ? `升级进度 ${qualificationGrowth} / ${threshold}` : '',
    progressPercent,
    periodText: periodAt ? `当前等级有效期至 ${beijingDate(periodAt)}` : '等级有效期以会员说明为准',
    nextText,
    estimatedSpendText: item.estimatedSpendToNextTierMinor !== null
      && item.estimatedSpendToNextTierMinor !== undefined
      && Number.isFinite(Number(item.estimatedSpendToNextTierMinor))
      ? `按当前会员规则估算还需消费 ${money(Number(item.estimatedSpendToNextTierMinor))}` : '',
    annualBenefitCounts: item.annualBenefitCounts || { preview: 0, granted: 0, available: 0 },
    updatedText: item.updatedAt ? `数据更新于 ${dateTime(item.updatedAt)}` : '',
  }, memberCardProgress(displayLevel, progress, previewLevel, item.tierProgressStatus,
    item.lifetimeGrowth === undefined ? item.growthValue : item.lifetimeGrowth))
}

function benefitView(item) {
  const display = item.display || {}
  const quantity = number(item.remainingQuantity === undefined ? item.quantityAvailable : item.remainingQuantity)
  const starts = item.validFrom ? beijingDate(item.validFrom) : ''
  const ends = item.validUntil ? beijingDate(item.validUntil) : ''
  return {
    id: item.id,
    title: display.title || display.name || (typeof item.name === 'string' && !/^[A-Z][A-Z0-9_]+$/.test(item.name) ? item.name : '') || BENEFIT_NAMES[item.type] || '会员权益',
    description: display.description || display.summary || item.description || '使用条件以权益详情和现场确认为准',
    quantity,
    quantityText: `可用 ${quantity} 份`,
    validText: ends ? `有效至 ${ends}` : '有效期以权益详情为准',
    periodText: starts && ends ? `${starts} 至 ${ends}` : (starts ? `${starts} 起可使用` : '时间以权益详情为准'),
    valueText: number(item.valueAmountMinor) > 0 ? money(item.valueAmountMinor) : '',
    status: item.status || 'issued',
    statusText: BENEFIT_STATUS_NAMES[item.status] || '状态待确认',
  }
}

function ledgerView(item, kind) {
  const delta = number(kind === 'points' ? item.pointsDelta : item.growthDelta)
  return {
    id: item.id,
    title: item.description || '会员记录',
    timeText: dateTime(item.occurredAt || item.availableAt),
    amountText: `${delta >= 0 ? '+' : ''}${delta}${kind === 'points' ? ' 积分' : ' 成长值'}`,
    positive: delta >= 0,
  }
}

function calendarItems(items, index) {
  const filter = CALENDAR_FILTERS[index] || CALENDAR_FILTERS[0]
  return items.filter((item) => filter.value === 'all' || item.status === filter.value)
}

function annualBenefitView(item) {
  const starts = item.windowStartsOn || item.date || ''
  const ends = item.windowEndsOn || starts
  return {
    id: item.id,
    title: item.title || '年度会员礼遇',
    periodText: starts && ends ? (starts === ends ? starts : `${starts} 至 ${ends}`) : '时间以礼遇说明为准',
    status: item.status || 'pending',
    factState: item.factState || 'preview',
    statusText: ANNUAL_STATUS_NAMES[item.status] || '状态待确认',
    quantityText: annualBenefitStatusText(item),
    conditionsText: Array.isArray(item.conditions) ? item.conditions.join(' · ') : '',
    ruleText: [item.store && item.store.name, item.timezone, item.cycleKey ? `周期 ${item.cycleKey}` : '',
      item.applicableTier ? `${CARD_LEVEL_NAMES[item.applicableTier] || '会员'}适用` : ''].filter(Boolean).join(' · '),
    giftText: item.gift && item.gift.name ? `礼遇：${item.gift.name}` : '',
    substituteText: Array.isArray(item.substitutes) && item.substitutes.length
      ? `可替代：${item.substitutes.map((candidate) => candidate.name).join('、')}` : '',
    canApplyReason: item.canApplyReason || '',
    claimable: item.claimable === true,
  }
}

function nextTierBenefits(items, tier) {
  const rank = { member: 0, silver: 1, gold: 2 }
  return items.filter(item => Number(item.policyVersion) > 0
    && !['cancelled', 'expired', 'redeemed'].includes(item.status)
    && (item.applicableTier === tier
      || (item.inheritToHigherTiers === true && rank[item.applicableTier] < rank[tier])))
    .map(annualBenefitView)
}

function annualBenefitStatusText(item) {
  if (item.kind === 'daily_snack' && item.currentFulfillmentStatus === 'ready') return '已核销，出品待取；无需重新申请'
  if (item.kind === 'daily_snack' && item.currentFulfillmentStatus === 'pending') return '已核销，正在制作；无需重新申请'
  if (item.claimable) return '入座后可申请，等待服务人员确认'
  if (item.factState === 'continuous_qualification') return '根据现场可用座位优先安排，不承诺固定桌位；无需一次性核销'
  if (item.kind === 'daily_snack' && item.factState === 'reserved') return '已暂留，等待服务人员确认'
  if (item.kind === 'daily_snack' && item.factState === 'awaiting_fulfillment') return '服务人员已确认，正在等待制作或送达'
  if (item.kind === 'daily_snack' && item.factState === 'fulfilled') return '已完成制作并送达'
  if (item.kind === 'daily_snack' && item.factState === 'cancelled') return '本次申请已取消，名额已释放'
  if (item.kind === 'daily_snack' && item.factState === 'expired') return '暂留超时已自动释放'
  return item.redeemable ? '可在到店后使用' : '尚未生成可使用权益'
}

Page({
  data: {
    loading: true, error: '', benefitCount:null, benefitReadFailed:false, growthDetailsVisible:false, membership: null, benefits: [], points: [], growth: [], processing: [], annualCalendar: [],
    calendarFilters: CALENDAR_FILTERS, calendarFilterIndex: 0, calendarItems: [], dailySnackBusy: false,
    dailySnackClaim: null, memberCodePreviewVisible: false,
    tierBenefitsVisible: false, tierBenefits: [], tierBenefitsTitle: '',
  },

  onLoad(options) {
    this.setData({ tierBenefitsVisible: Boolean(options && options.view === 'next-tier-benefits') })
  },

  toggleGrowthDetails() { this.setData({growthDetailsVisible: !this.data.growthDetailsVisible}) },

  openNextTierBenefits() {
    if (!this.data.membership) return
    this.setData({ tierBenefitsVisible: !this.data.tierBenefitsVisible })
  },

  onShow() {
    if (typeof getApp === 'function') getApp()?.language?.show(this)
    this._pageHidden = false; this.load() },
  onHide() { this._pageHidden = true; this.invalidateMemberLoad(); invalidateMemberActions(this); this.clearPrivateState(); this.closeMemberCodePreview() },

  openMemberCodePreview() {
    if (this.data.loading || this.data.error || !this.data.membership || !this.data.membership.memberCodeQrDataUrl) return
    this.setData({ memberCodePreviewVisible: true })
  },

  closeMemberCodePreview() { this.setData({ memberCodePreviewVisible: false }) },
  keepMemberCodePreviewOpen() {},

  onUnload() { this._pageHidden = true; this.invalidateMemberLoad(); invalidateMemberActions(this); this.clearPrivateState() },

  clearPrivateState() { this.setData({ benefitCount:null, benefitReadFailed:false, growthDetailsVisible:false, membership: null, benefits: [], points: [], growth: [], processing: [], annualCalendar: [], calendarItems: [], tierBenefits: [], tierBenefitsTitle: '', dailySnackClaim: null, dailySnackBusy: false, memberCodePreviewVisible: false }) },

  invalidateMemberLoad() { this._memberLoadGeneration = (this._memberLoadGeneration || 0) + 1 },

  async load() {
    if (this._pageHidden) return
    this.clearPrivateState()
    this.invalidateMemberLoad()
    const generation = this._memberLoadGeneration
    const isCurrent = () => !this._pageHidden && generation === this._memberLoadGeneration

    if (isCurrent()) this.setData({ loading: true, error: '', memberCodePreviewVisible: false })
    try {
      const bootstrap = await getMiniBootstrap('center')
      if (!isCurrent()) return
      const annualCalendar = (bootstrap.annualBenefitCalendar || []).map(annualBenefitView)
      const membership = bootstrap && bootstrap.membership ? membershipView(bootstrap.membership) : null
      if (isCurrent()) this.setData({
        loading: false,
        membership,
        tierBenefits: membership ? nextTierBenefits(bootstrap.annualBenefitCalendar || [], membership.cardBenefitTier) : [],
        tierBenefitsTitle: membership ? `${CARD_LEVEL_NAMES[membership.cardBenefitTier]}权益` : '',
        points: (bootstrap.points || []).slice(0, 5).map((item) => ledgerView(item, 'points')),
        growth: (bootstrap.growth || []).slice(0, 5).map((item) => ledgerView(item, 'growth')),
        processing: (bootstrap.processing || []).slice(0, 5),
        annualCalendar,
        calendarFilterIndex: 0,
        calendarItems: calendarItems(annualCalendar, 0),
      })
      if (membership) {
        const owner = commandIdentityScope()
        const sameMember = () => isCurrent() && commandIdentityScope() === owner
        try {
          const rows = await getCustomerBenefits()
          if (!sameMember()) return
          const benefits = rows.map(benefitView)
          this.setData({benefits})
          const quantity = benefits.reduce((total, item) => total + item.quantity, 0)
          const count = await availableCouponCount(this, quantity, getChannelWalletPage, sameMember)
          if (sameMember()) this.setData({benefitCount:count})
        } catch (_) {
          if (sameMember()) this.setData({benefitCount:null, benefitReadFailed:true})
        }
      }
    } catch (error) {
      if (!isCurrent()) return
      if (isCurrent()) this.setData({ loading: false, error: customerErrorMessage(error, '会员中心暂时无法读取') })
    }
  },

  onCalendarFilter(event) {
    const index = Math.max(0, Math.min(CALENDAR_FILTERS.length - 1, number(event.detail.value)))
    this.setData({ calendarFilterIndex: index, calendarItems: calendarItems(this.data.annualCalendar, index) })
  },

  async claimDailySnack() {
    if (this.data.dailySnackBusy) return
    const action = beginMemberAction(this, 'daily-snack', { table: true })
    if (!action) return
    this.setData({ dailySnackBusy: true, error: '' })
    try {
      const claim = await claimAnnualDailySnack()
      if (!action.current()) return
      const expiresAt = parseInstant(claim && claim.expiresAt)
      if (!claim || typeof claim.claimCode !== 'string' || !claim.claimCode.trim() || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error('核销码尚未确认，请刷新核对后重试')
      const expires = dateTime(claim.expiresAt)
      this.setData({ dailySnackClaim: {
        claimCode: claim.claimCode,
        claimCodeQrDataUrl: claim.claimCodeQrDataUrl || '',
        expiresText: expires,
      } })
      ;(this.dialogs || wx).showToast({ title: '已生成核销码', icon: 'success' })
    } catch (error) {
      if (!action.current()) return
      this.setData({ error: customerErrorMessage(error, '每日点心暂时无法申请') })
    } finally { if (action.owned()) this.setData({ dailySnackBusy: false }); action.finish() }
  },

  closeDailySnackClaim() { this.setData({ dailySnackClaim: null }) },

  openPoints(event) { wx.navigateTo({ url: event?.currentTarget?.dataset?.tab === 'growth' ? '/pages/points/index?tab=growth' : '/pages/points/index' }) },
  openCoupons() { wx.navigateTo({ url: '/pages/profile-coupons/index' }) },
  backToProfile() { wx.switchTab({ url: '/pages/profile/index' }) },
})
