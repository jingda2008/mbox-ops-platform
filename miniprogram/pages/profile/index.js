const { beijingDate, parseInstant, dateTime, money } = require('../../utils/format')
const { commandIdentityScope } = require('../../utils/recoverable-command')
const { availableCouponCount } = require('../../utils/member-pagination')
const { beginMemberAction, invalidateMemberActions } = require('../../utils/member-page-action')
const { memberCardProgress: buildMemberCardProgress, progressNumber } = require('../../utils/member-card-progress')
const {
  getMiniBootstrap,
  getCustomerBenefits,
  getChannelWalletPage,
  getReservations,
  startMembershipRecovery,
  verifyMembershipRecovery,
  getCustomerPreferenceFacts,
  declareCustomerPreference,
  withdrawCustomerPreferenceSource,
  reserveCustomerBenefit,
  getRedemptionCatalog,
  getRedemptions,
  createRedemption,
  cancelRedemption: cancelRedemptionRequest,
  getProductRestrictions,
  withdrawProductRestriction,
  getWechatNotificationAuthorizations,
  getWechatNotificationPrompt,
  recordWechatNotificationAuthorization,
  enrollMembership,
  getMembershipTerms,
  logoutWechatIdentity,
} = require('../../utils/api')
const { restartAnonymousCustomerSession } = require('../../utils/auth')
const { consumeMembershipLoginRedirect, consumeMembershipLoginDestination } = require('../../utils/membership-gate')
const { getTableConnection } = require('../../utils/session')
const { readWechatPhoneAuthorization } = require('../../utils/wechat-phone')
const { getRuntimeConfig } = require('../../config/index')
const { publicImageUrl } = require('../../utils/media')
const { customerErrorCode, customerErrorMessage } = require('../../utils/customer-error')
const { requestWechatSubscription, mergeWechatNotificationPromptOptions, extractPromptPresentation } = require('../../utils/wechat-subscription')
const { rememberPresentationOptions } = require('../../utils/wechat-subscription-presentation-cache')

const LEVEL_NAMES = { member: '普卡会员', silver: '银卡会员', gold: '金卡会员' }
const LEVEL_ENGLISH = { member: 'M-BOX MEMBER', silver: 'SILVER MEMBER', gold: 'GOLD MEMBER' }
const MEMBER_CARD_PREVIEW_PROGRESS = {
  member: { rollingGrowth: 680, upgradeThreshold: 2000, upgradeRemaining: 1320, nextTier: 'silver' },
  silver: { rollingGrowth: 3680, upgradeThreshold: 5000, upgradeRemaining: 1320, nextTier: 'gold' },
  gold: { rollingGrowth: 5680, upgradeThreshold: null, upgradeRemaining: null, nextTier: null },
}
const BENEFIT_NAMES = { gift_product: '赠送好礼', discount: '折扣权益', credit: '金额权益', access: '专属资格', other: '会员权益' }
const REDEMPTION_STATUS_NAMES = {
  authorizing: '正在确认', awaiting_fulfillment: '待门店交付', fulfilled: '已交付',
  cancelled: '已取消并返还积分', failed: '未完成', expired: '已失效',
}
const PREFERENCE_KEY_NAMES = {
  'beverage.family': '常喝酒水', 'taste.note': '口味倾向', 'music.style': '音乐偏好',
  'service.intensity': '服务方式', 'seat.preference': '座位偏好', 'dietary.note': '饮食说明',
}
const PREFERENCE_VALUE_NAMES = {
  cocktail: '鸡尾酒', wine: '葡萄酒', sparkling: '起泡酒', beer: '啤酒',
  spirits: '烈酒', non_alcoholic: '无酒精', mixed: '都可以', none: '不饮酒',
  quiet: '少打扰', balanced: '适度照顾', hosted: '希望被安排',
}
const PREFERENCE_TYPE_OPTIONS = [
  { key: 'beverage.family', name: '常喝酒水', inputKind: 'select' },
  { key: 'service.intensity', name: '服务方式', inputKind: 'select' },
  { key: 'taste.note', name: '口味倾向', inputKind: 'text', placeholder: '例如：清爽、少甜' },
  { key: 'music.style', name: '音乐偏好', inputKind: 'text', placeholder: '例如：流行、爵士' },
  { key: 'seat.preference', name: '座位偏好', inputKind: 'text', placeholder: '例如：相对安静' },
  { key: 'dietary.note', name: '饮食说明', inputKind: 'text', placeholder: '仅填写与推荐有关的饮食说明' },
]
const PREFERENCE_SELECT_VALUES = {
  'beverage.family': [
    { code: 'cocktail', name: '鸡尾酒' }, { code: 'wine', name: '葡萄酒' },
    { code: 'sparkling', name: '起泡酒' }, { code: 'beer', name: '啤酒' },
    { code: 'spirits', name: '烈酒' }, { code: 'non_alcoholic', name: '无酒精' },
    { code: 'mixed', name: '都可以' }, { code: 'none', name: '不饮酒' },
  ],
  'service.intensity': [
    { code: 'quiet', name: '少打扰' }, { code: 'balanced', name: '适度照顾' },
    { code: 'hosted', name: '希望被安排' },
  ],
}
const CONTENT_CARD_TYPE_NAMES = {
  activity: '活动推荐', presale: '活动预告', benefit: '权益介绍',
  article: '内容推荐', return_offer: '到店内容', show: '演出推荐',
}
const CONTENT_CARD_SIMPLE_TARGETS = new Set([
  '/pages/home/index', '/pages/reservations/index', '/pages/order/index',
  '/pages/community/index', '/pages/profile/index', '/pages/songs/index', '/pages/privacy/index',
])
const CONTENT_CARD_TAB_TARGETS = new Set([
  '/pages/home/index', '/pages/reservations/index', '/pages/order/index',
  '/pages/community/index', '/pages/profile/index',
])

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
  // 仅供开发者工具的编译模式预览；生产环境和普通启动均保留服务端返回等级。
  const previewLevel = memberCardPreviewLevel()
  const displayLevel = previewLevel || item.level
  const progress = item.tierProgress
  const qualificationGrowth = progressNumber(progress && progress.rollingGrowth)
  const nextTierName = progress && progress.nextTier ? LEVEL_NAMES[progress.nextTier] : ''
  const upgradeText = !progress || qualificationGrowth === null || !nextTierName || progressNumber(progress.upgradeRemaining) === null
    ? ''
    : progress.upgradeRemaining > 0
      ? `距${nextTierName}还差 ${progress.upgradeRemaining} 成长值`
      : `已达到${nextTierName}成长值条件`
  const retainText = !progress || qualificationGrowth === null || progressNumber(progress.retainRemaining) === null
    ? ''
    : progress.retainRemaining > 0
      ? `本周期保级还差 ${progress.retainRemaining} 成长值`
      : '本周期已达到保级成长值条件'
  const periodAt = progress && (progress.periodStatus === 'grace' ? progress.graceEndsAt : progress.periodEndsAt)
  const periodText = !periodAt
    ? ''
    : progress.periodStatus === 'grace'
      ? `保级宽限至 ${beijingDate(periodAt)}`
      : `本级周期至 ${beijingDate(periodAt)}`
  const expiry = item.pointsExpiry
  return Object.assign({}, item, {
    level: displayLevel,
    levelText: LEVEL_NAMES[displayLevel] || 'M-BOX会员',
    levelEnglish: LEVEL_ENGLISH[displayLevel] || 'MEMBER',
    qualificationGrowth,
    qualificationText: qualificationGrowth === null
      ? '成长记录会在这里持续更新'
      : `近${progress.evaluationWindowMonths}个月成长值 ${qualificationGrowth}`,
    upgradeText,
    cardDifferenceText: upgradeText || '下一等级权益，敬请期待',
    retainText,
    periodText,
    expiryText: expiry
      ? `近30天有 ${expiry.expiringWithin30Days} 积分将到期，最近 ${beijingDate(expiry.nextExpiryAt)}`
      : '',
  }, memberCardProgress(displayLevel, progress, previewLevel, item.tierProgressStatus,
    item.lifetimeGrowth === undefined ? item.growthValue : item.lifetimeGrowth))
}

function benefitView(item) {
  const display = item.display || {}
  const quantityAvailable = Number(item.quantityAvailable === undefined ? item.remainingQuantity : item.quantityAvailable) || 0
  return Object.assign({}, item, {
    title: display.title || display.name || BENEFIT_NAMES[item.type] || '会员权益',
    description: display.description || display.summary || display.usage || '使用条件以权益详情和现场确认为准',
    typeText: BENEFIT_NAMES[item.type] || '会员权益',
    quantityAvailable,
    quantityText: `×${quantityAvailable}`,
    valueText: item.valueAmountMinor > 0 ? money(item.valueAmountMinor) : '',
    validText: item.validUntil === null ? '长期有效' : beijingDate(item.validUntil, '有效期待核对'),
  })
}

function safeContentCardTarget(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return ''
  if (CONTENT_CARD_SIMPLE_TARGETS.has(value)) return value
  const matched = value.match(/^\/pages\/community-detail\/index\?id=([^&#]+)$/)
  if (!matched) return ''
  try {
    const publicId = decodeURIComponent(matched[1]).trim()
    return /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/.test(publicId)
      ? `/pages/community-detail/index?id=${encodeURIComponent(publicId)}` : ''
  } catch (_error) {
    return ''
  }
}

function memberContentCardView(item) {
  const targetPath = safeContentCardTarget(item.targetPath)
  return {
    code: item.code,
    typeText: CONTENT_CARD_TYPE_NAMES[item.type] || '内容推荐',
    title: item.title,
    summary: item.summary,
    imageUrl: publicImageUrl(item.imageUrl),
    ctaLabel: item.ctaLabel || '查看',
    targetPath,
    hasTarget: Boolean(targetPath),
    priority: Number(item.priority || 0),
  }
}

function preferenceValueName(key, value) {
  return PREFERENCE_VALUE_NAMES[value] || value || PREFERENCE_KEY_NAMES[key] || '未填写'
}

function preferenceEditorState(index) {
  const option = PREFERENCE_TYPE_OPTIONS[index] || PREFERENCE_TYPE_OPTIONS[0]
  const values = PREFERENCE_SELECT_VALUES[option.key] || []
  return {
    preferenceTypeIndex: index,
    preferenceUsesPicker: option.inputKind === 'select',
    preferenceValueOptions: values,
    preferenceValueIndex: 0,
    preferenceTextValue: '',
    preferenceInputPlaceholder: option.placeholder || '',
  }
}

function customerPreferenceView(snapshot) {
  const facts = ((snapshot && snapshot.facts) || []).map((fact) => ({
    viewKey: `${fact.key}:${fact.value}`,
    key: fact.key,
    value: fact.value,
    keyText: PREFERENCE_KEY_NAMES[fact.key] || '到店偏好',
    valueText: preferenceValueName(fact.key, fact.value),
    isActive: fact.status === 'active',
    statusText: fact.status === 'active' ? '当前有效' : '依据不足',
    evidenceText: `支持${Number(fact.supportingEvidenceCount || 0)}条${Number(fact.contraryEvidenceCount || 0) > 0 ? ` · 相反${Number(fact.contraryEvidenceCount)}条` : ''}`,
    lastEvidenceText: fact.lastEvidenceAt ? beijingDate(fact.lastEvidenceAt) : '',
  }))
  const sources = ((snapshot && snapshot.sources) || []).slice(0, 8).map((source) => ({
    publicId: source.publicId,
    keyText: PREFERENCE_KEY_NAMES[source.key] || '到店偏好',
    valueText: preferenceValueName(source.key, source.value),
    sourceText: source.sourceKind === 'customer_declaration' ? '本人填写' : '到店确认',
    relationText: source.polarity === 'contradicts' ? '已标记不符合' : '支持此偏好',
    createdAtText: source.createdAt ? beijingDate(source.createdAt) : '',
    withdrawn: source.withdrawn === true,
  }))
  return {
    preferenceFacts: facts,
    preferenceSources: sources,
    preferenceSourceCount: ((snapshot && snapshot.sources) || []).length,
    preferenceActiveCount: facts.filter((fact) => fact.isActive).length,
  }
}

function clearMemberLocalCache() {
  wx.removeStorageSync('mbox.member.avatarUrl')
  wx.removeStorageSync('mbox.member.displayName')
}

function profileReservations(data) {
  return (data.reservations || []).filter((item) => {
    if (!['pending', 'confirmed'].includes(item.status)) return false
    const arrivalMs = parseInstant(item.arrivalAt)
    if (Number.isFinite(arrivalMs) && arrivalMs < Date.now() - 12 * 60 * 60 * 1000) return false
    return true
  }).map((item) => ({
    publicId: item.publicId, title: `${dateTime(item.arrivalAt)} · ${item.guestCount}人`, statusText: ({ pending: '等待确认', confirmed: '预约已确认' })[item.status] || '状态待确认',
  })).slice(0, 3)
}

function profileRedemptionItems(catalog) {
  return ((catalog && catalog.items) || []).map((item) => {
    const display = item.display || {}
    const inventoryText = item.remainingDailyInventory === null
      ? (item.remainingInventory === null ? '数量以页面确认结果为准' : `剩余 ${item.remainingInventory} 份`)
      : `今日剩余 ${item.remainingDailyInventory} 份`
    return Object.assign({}, item, {
      description: display.description || display.subtitle || '积分兑换指定商品或权益；结账抵扣以门店已发布规则为准',
      inventoryText,
      availableUntilText: item.availableUntil ? beijingDate(item.availableUntil) : '',
      actionText: item.eligible ? `${item.pointsRequired}积分兑换` : (item.ineligibleReason || '暂不可兑换'),
    })
  })
}

// Reset secondary views when confirming a fresh identity. Unknown coupon counts stay blank.
const emptyProfileSections = {
  benefits: [], benefitCount: null, reservations: [], redemptionItems: [], redemptions: [],
  showRedemptions: false, productRestrictions: [], expiryNotificationOption: null,
  benefitError: '', redemptionError: '', preferenceError: '',
  wechatNotificationAuthorizations: [], wechatSubscriptionPresentationOptions: [],
  wechatMemberCardPresentationOptions: [], ...customerPreferenceView(null),
}

const defaultPrimaryServices = ['orders','reservations','tickets','activities']
const defaultPersonalServices = ['bottles','preferences','benefits','contact']

Page({
  applyOperatingDisplay(settings) {
    this.setData({ primaryServices: settings.primaryServices || defaultPrimaryServices,
      personalServices: settings.personalServices || defaultPersonalServices })
  },
  data: {
    primaryServices: defaultPrimaryServices, personalServices: defaultPersonalServices,
    loading: true, identityUnavailable: false, busy: false, logoutBusy: false, recoveryBusy: false, recoveryMessage: '', benefitBusyId: '', redemptionBusyId: '',
    ...emptyProfileSections,
    error: '', membership: null, points: [], contentCards: [],
    membershipTerms: null, supportContact: null, agreedToPolicies: false,
    restrictionBusyId: '', preferenceBusyId: '', showPreferenceEvidence: false, showPreferenceEditor: false,
    preferenceTypeOptions: PREFERENCE_TYPE_OPTIONS, ...preferenceEditorState(0),
    hasTableContext: false, avatarUrl: '', displayName: '', loginSheetVisible: false, loginError: '',
    miniProgramVersion: '',
  },

  onLoad() {
    this.setData({ miniProgramVersion: getRuntimeConfig().miniProgramVersion || '' })
  },

  onShow() {
    if (typeof getApp === 'function') getApp()?.language?.show(this)
    this._pageHidden = false
    this.openLoginAfterRead = consumeMembershipLoginRedirect()
    if (typeof this.getTabBar === 'function') {
      const bar = this.getTabBar()
      if (bar && bar.refresh) bar.refresh('/pages/profile/index')
    }
    return this.load({ identityOnly: true })
  },

  onHide() {
    this._pageHidden = true
    this.invalidateMemberLoad()
    invalidateMemberActions(this)
    this.pendingMembershipAction = ''
    this.pendingServiceEntry = ''
    this.openLoginAfterRead = false
    this.setData({ busy: false, recoveryBusy: false, logoutBusy: false, preferenceBusyId: '',
      restrictionBusyId: '', benefitBusyId: '', redemptionBusyId: '' })
  },

  onUnload() { this.onHide() },

  invalidateMemberLoad() {
    this._memberLoadGeneration = (this._memberLoadGeneration || 0) + 1
    this.couponPromptRead = null
  },

  readCouponPrompt() {
    const owner = commandIdentityScope()
    if (this.couponPromptRead && this.couponPromptRead.owner === owner) return this.couponPromptRead.promise
    const entry = { owner }
    entry.promise = getWechatNotificationPrompt('coupon_open').finally(() => {
      if (this.couponPromptRead === entry) this.couponPromptRead = null
    })
    this.couponPromptRead = entry
    return entry.promise
  },

  async load({ identityOnly = false } = {}) {
    if (this._pageHidden) return false
    this.invalidateMemberLoad()
    const generation = this._memberLoadGeneration
    const isCurrent = () => !this._pageHidden && generation === this._memberLoadGeneration
    this.setData({ loading: true, identityUnavailable: false, benefitCount: null, error: '' })

    let membership
    try {
      const data = await getMiniBootstrap('profile')
      if (!isCurrent()) return false
      membership = data.membership ? membershipView(data.membership) : null
      this.setData({
        ...emptyProfileSections,
        loading: false, membership,
        membershipTerms: data.membershipTerms || null,
        supportContact: data.supportContact || null,
        points: (data.points || []).slice(0, 8),
        contentCards: (data.content || []).map(memberContentCardView)
          .sort((left, right) => left.priority - right.priority).slice(0, 3),
        hasTableContext: ['active', 'already_active'].includes(getTableConnection().status),
        displayName: wx.getStorageSync('mbox.member.displayName') || '',
        avatarUrl: wx.getStorageSync('mbox.member.avatarUrl') || '',
      })
    } catch (error) {
      if (!isCurrent()) return false
      this.setData({
        ...emptyProfileSections, loading: false, identityUnavailable: true,
        error: customerErrorMessage(error, '会员信息暂时无法读取') || '会员信息暂时无法读取',
        membership: null, membershipTerms: null, supportContact: null, points: [], contentCards: [],
      })
      try {
        const membershipTerms = await getMembershipTerms()
        if (isCurrent()) this.setData({ membershipTerms })
      } catch (_) { /* The identity error already offers a retry. */ }
      return false
    }

    const owner = commandIdentityScope()
    const sameProfile = () => isCurrent() && commandIdentityScope() === owner
    const extras = this.loadProfileSections(membership, sameProfile)
    if (typeof this.getTabBar === 'function') {
      const bar = this.getTabBar()
      if (bar && bar.refresh) bar.refresh('/pages/profile/index')
    }
    if (this.pendingServiceEntry || this.openLoginAfterRead) {
      this.openLoginAfterRead = false
      if (this.pendingServiceEntry) this.pendingMembershipAction = this.pendingServiceEntry
      this.pendingServiceEntry = ''
      if (membership) this.continuePendingMembershipAction()
      else this.openLoginSheet()
    }
    if (!identityOnly) await extras
    return true
  },

  async loadProfileSections(membership, isCurrent) {
    const read = async (request, apply, onError) => {
      try {
        const value = await request
        if (isCurrent()) await apply(value)
      } catch (error) {
        if (isCurrent() && onError) onError(error)
      }
    }
    const updateRedemptions = (redemptionItems, redemptions) => this.setData({
      redemptionItems, redemptions,
      showRedemptions: Boolean(membership && (redemptionItems.length || redemptions.length)),
    })
    const prompt = (context, field, request) => read(request, result => {
      const options = extractPromptPresentation(result)
      this.setData({ [field]: options })
      rememberPresentationOptions(context, options)
    })
    await Promise.all([
      read(getCustomerBenefits(), async rows => {
        const benefits = rows.map(benefitView)
        const count = benefits.reduce((sum, item) => sum + item.quantityAvailable, 0)
        const hasWalletIdentity = Boolean(membership || wx.getStorageSync('mbox.wechat.identity.principal.v1'))
        this.setData({ benefits, benefitCount: hasWalletIdentity ? null : count })
        if (hasWalletIdentity) await this.loadCouponCount(count, isCurrent)
      }, error => this.setData({ benefitError: customerErrorMessage(error, '权益暂时不可读取') })),
      read(getReservations(), data => this.setData({ reservations: profileReservations(data) })),
      read(getRedemptionCatalog(), data => updateRedemptions(profileRedemptionItems(data), this.data.redemptions),
        error => this.setData({ redemptionError: customerErrorMessage(error, '兑换项目暂时不可读取') })),
      read(getRedemptions(), rows => updateRedemptions(this.data.redemptionItems, rows.slice(0, 5).map(item => ({
        ...item, statusText: REDEMPTION_STATUS_NAMES[item.status] || '状态待确认',
        canCancel: item.status === 'awaiting_fulfillment',
      })))),
      read(getProductRestrictions(), rows => this.setData({ productRestrictions: rows.map(item => ({
        ...item, restrictionText: item.restrictionType === 'allergy_or_cannot_consume' ? '过敏或不能饮用' : '不喜欢',
      })) })),
      read(getWechatNotificationAuthorizations(), result => {
        const authorizations = result.authorizations || []
        const expiryNotificationOption = membership && membership.expiryText
          ? authorizations.find(item => item.notificationType === 'loyalty_points_expiring'
            && item.usesRemaining <= 0 && item.platformResult !== 'ban') || null : null
        this.setData({ wechatNotificationAuthorizations: authorizations, expiryNotificationOption })
      }),
      prompt('coupon_open', 'wechatSubscriptionPresentationOptions', this.readCouponPrompt()),
      prompt('member_card', 'wechatMemberCardPresentationOptions', getWechatNotificationPrompt('member_card')),
      read(getCustomerPreferenceFacts(), data => this.setData(customerPreferenceView(data)),
        error => this.setData({ preferenceError: customerErrorMessage(error, '偏好暂时不可读取') })),
    ])
  },

  async loadCouponCount(memberBenefitCount, isCurrent) {
    try {
      const count = await availableCouponCount(this, memberBenefitCount, getChannelWalletPage, isCurrent)
      if (isCurrent()) this.setData({ benefitCount: count })
    } catch (_error) {
      if (isCurrent()) this.setData({ benefitCount: null })
    }
  },

  focusJoinInvitation() {
    if (this.data.membership) {
      this.openMemberCenter()
      return
    }
    this.openLoginSheet()
  },

  async becomeMember() {
    if (this.data.busy) return
    if (this.data.membership) {
      ;(this.dialogs || wx).showToast({ title: '您已经是会员', icon: 'none' })
      return
    }
    this.openLoginSheet()
  },

  openMemberCenter() {
    if (!this.requireMembership('member-center')) return
    wx.navigateTo({ url: '/pages/member-center/index' })
  },

  openOrderHistory() {
    wx.navigateTo({ url: '/pages/account/index?mode=history' })
  },

  noop() {},

  requireMembership(pendingAction) {
    if ((this.data.loading && this._memberLoadGeneration) || this.data.identityUnavailable) {
      this.pendingServiceEntry = typeof pendingAction === 'string' ? pendingAction : ''
      if (this.data.identityUnavailable) void this.load({ identityOnly: true })
      return false
    }
    if (this.data.membership) return true
    this.pendingMembershipAction = typeof pendingAction === 'string' ? pendingAction : ''
    this.openLoginSheet()
    return false
  },

  openLoginSheet() {
    if (this.data.membership) return
    this.setData({ loginSheetVisible: true, agreedToPolicies: false, recoveryMessage: '', loginError: '', error: '' })
  },

  closeLoginSheet() {
    const destination = typeof consumeMembershipLoginDestination === 'function' && consumeMembershipLoginDestination()
    if (destination === '/pages/table-tickets/index?view=mine') wx.navigateTo({url: destination})
    this.pendingMembershipAction = ''
    this.setData({ loginSheetVisible: false, recoveryMessage: '', loginError: '' })
  },

  continuePendingMembershipAction() {
    const action = this.pendingMembershipAction || ''
    this.pendingMembershipAction = ''
    if (!this.data.membership) return
    const cardDestination = typeof consumeMembershipLoginDestination === 'function' ? consumeMembershipLoginDestination() : null
    if (!action && cardDestination) { wx.navigateTo({ url: cardDestination }); return }
    const destinations = {
      'member-center': ['/pages/member-center/index', 'navigateTo'],
      reservations: ['/pages/reservations/index', 'switchTab'],
      points: ['/pages/points/index', 'navigateTo'],
      orders: ['/pages/account/index?mode=history', 'navigateTo'],
      bottles: ['/pages/profile-bottles/index', 'navigateTo'],
      preferences: ['/pages/profile-preferences/index', 'navigateTo'],
      contact: ['/pages/profile-contact/index', 'navigateTo'],
      coupons: ['/pages/profile-coupons/index', 'navigateTo'],
    }
    if (action === 'superhigh') {
      void this.openSuperhighService()
      return
    }
    const destination = destinations[action]
    if (!destination) return
    wx[destination[1]]({ url: destination[0] })
  },

  openPrivacy() { wx.navigateTo({ url: '/pages/privacy/index' }) },


  openCustomerService() {
    const config = getRuntimeConfig()
    const url = String(config.wecomCustomerServiceUrl || '').trim()
    const corpId = String(config.wecomCorpId || '').trim()
    if (!url) {
      ;(this.dialogs || wx).showToast({ title: '客服暂时无法连接', icon: 'none' })
      return
    }
    if (!corpId) {
      ;(this.dialogs || wx).showModal({
        title: '客服暂未开通',
        content: '客服暂时无法连接。你可以稍后再试，或使用门店公布的联系方式。',
        showCancel: false,
        confirmText: '知道了',
      })
      return
    }
    if (typeof wx.openCustomerServiceChat !== 'function') {
      ;(this.dialogs || wx).showToast({ title: '当前微信版本过低，请升级后重试', icon: 'none' })
      return
    }
    wx.openCustomerServiceChat({
      extInfo: { url },
      corpId,
      fail() {
        ;(this.dialogs || wx).showModal({
          title: '暂时无法打开微信客服',
          content: '请稍后再试，或使用门店公布的联系方式。',
          showCancel: false,
          confirmText: '知道了',
        })
      },
    })
  },

  onAgreementChange(event) {
    const values = event && event.detail && Array.isArray(event.detail.value) ? event.detail.value : []
    this.setData({ agreedToPolicies: values.indexOf('agree') >= 0 })
  },

  remindAgreement() {
    ;(this.dialogs || wx).showToast({ title: '请先勾选并同意会员协议', icon: 'none' })
  },

  async logoutMember() {
    const action = beginMemberAction(this, 'identity')
    if (!action) return
    try {
      if (this.data.logoutBusy || !this.data.membership) return
      const confirmed = await new Promise((resolve) => (this.dialogs || wx).showModal({
        title: '退出登录',
        content: '退出后需重新授权手机号登录；同一手机号会回到已有的 6 位会员号',
        confirmText: '退出',
        cancelText: '取消',
        success: (result) => resolve(Boolean(result.confirm)),
        fail: () => resolve(false),
      }))
      if (!confirmed || !action.current()) return
      this.invalidateMemberLoad()
      this.setData({ logoutBusy: true })
      try {
        try {
          await logoutWechatIdentity()
        } catch (_error) {
          // 服务端注销失败时仍清除本地会话，避免卡在半登录态。
        }
        if (!action.current()) return
        this.invalidateMemberLoad()
        clearMemberLocalCache()
        this.pendingMembershipAction = ''
        // 进入显式退出态（匿名浏览），在再次授权手机号前不要用微信身份自动拉回会员。
        await restartAnonymousCustomerSession()
        if (!action.owned() || this._pageHidden) return
        this.setData({
          agreedToPolicies: false,
          loginSheetVisible: false,
          membership: null,
          displayName: '',
          avatarUrl: '',
          recoveryMessage: '',
          error: '',
          benefitError: '',
          redemptionError: '',
          preferenceError: '',
          benefits: [],
          benefitCount: 0,
          points: [],
          reservations: [],
          redemptionItems: [],
          redemptions: [],
          showRedemptions: false,
          productRestrictions: [],
          contentCards: [],
        })
        ;(this.dialogs || wx).showToast({ title: '已退出登录', icon: 'success', duration: 1200 })
        await this.load({ identityOnly: true })
      } finally {
        if (action.owned()) this.setData({ logoutBusy: false })
      }
    } finally { action.finish() }
  },

  async quickLoginAndEnroll(event) {
    const action = beginMemberAction(this, 'identity', { authentication: true })
    if (!action) return
    try {
      if (this.data.busy) return
      if (!this.data.agreedToPolicies) {
        this.remindAgreement()
        return
      }
      if (this.data.membership) {
        ;(this.dialogs || wx).showToast({ title: '您已经是会员', icon: 'none' })
        return
      }
      const terms = this.data.membershipTerms
      if (!terms) {
        ;(this.dialogs || wx).showModal({
          title: '暂时无法登录',
          content: '当前会员协议尚未发布，暂不能新加入会员。点单和找回原会员不受影响。',
          showCancel: false,
          confirmText: '知道了',
        })
        return
      }
      const authorization = readWechatPhoneAuthorization(event)
      if (!authorization.code) {
        this.setData({ loginError: authorization.message, recoveryMessage: '' })
        ;(this.dialogs || wx).showToast({ title: authorization.message, icon: 'none' })
        return
      }
      this.invalidateMemberLoad()
      this.setData({ busy: true, loginError: '', recoveryMessage: '' })
      try {
        const result = await enrollMembership(terms.version, 'mini_profile', authorization.code)
        if (!action.current()) return
        action.bindIdentity()
        this.invalidateMemberLoad()
        const membership = result && result.membership ? membershipView(result.membership) : null
        if (!membership) throw new Error('会员状态暂时未刷新，请再试一次')
        this.setData({ loginSheetVisible: false, error: '', membership })
        ;(this.dialogs || wx).showToast({ title: '登录成功', icon: 'success', duration: 1200 })
        try {
          await this.load({ identityOnly: true })
        } catch (_error) {
          // 入会已成功；刷新失败不能把登录打回失败态。
        }
        if (!action.current()) return
        if (!this.data.membership) this.setData({ membership })
        this.continuePendingMembershipAction()
      } catch (error) {
        if (!action.current()) return
        this.pendingMembershipAction = ''
        const friendly = customerErrorMessage(error, '登录暂时没有完成')
        this.setData({ loginError: friendly, loginSheetVisible: true })
        ;(this.dialogs || wx).showToast({ title: friendly, icon: 'none', duration: 2800 })
      } finally {
        if (action.owned()) this.setData({ busy: false })
      }
    } finally { action.finish() }
  },

  onAgreePrivacyAuthorization() {},

  showMembershipTerms() {
    wx.navigateTo({ url: '/pages/membership-terms/index?source=mini_profile&action=view' })
  },

  openMembershipBenefits() {
    if (!this.requireMembership('member-center')) return
    this.showMembershipTerms()
  },

  async enableExpiryReminder() {
    const action = beginMemberAction(this, 'reminder')
    if (!action) return
    try {
      let option = this.data.expiryNotificationOption
      if (!option || typeof wx.requestSubscribeMessage !== 'function') return
      try {
        try {
          const fresh = await getWechatNotificationAuthorizations()
          if (!action.current()) return
          const match = ((fresh && fresh.authorizations) || []).find((item) => (
            item.notificationType === 'loyalty_points_expiring'
            && Number(item.usesRemaining || 0) <= 0
            && item.platformResult !== 'ban'
          ))
          if (match) option = match
        } catch (_freshError) {}
        if (!action.current()) return
        const options = mergeWechatNotificationPromptOptions(
          [Object.assign({}, option, { apiKind: 'loyalty' })],
          this.data.wechatMemberCardPresentationOptions,
          this.data.wechatSubscriptionPresentationOptions,
        )
        const result = await requestWechatSubscription(options)
        if (!action.current()) return
        const outcomeIndex = (result.outcomes || []).findIndex((item) => item.option.templateId === option.templateId)
        const outcome = (result.outcomes || [])[outcomeIndex]
        const platformResult = outcome && outcome.platformResult
        if (!['accept', 'reject', 'ban'].includes(platformResult)) return
        const recording = (result.recordingResults || [])[outcomeIndex]
        if (recording && recording.writebackError) {
          ;(this.dialogs || wx).showToast({ title: '提醒设置保存失败，请重试', icon: 'none' })
          return
        }
        this.setData({ expiryNotificationOption: null })
        ;(this.dialogs || wx).showToast({
          title: platformResult === 'accept' ? '到期提醒已申请' : '未开启到期提醒',
          icon: 'none',
        })
      } catch (_error) {
        // Reminder permission is optional and never blocks membership use.
      }
    } finally { action.finish() }
  },

  async recoverMembership(event) {
    const action = beginMemberAction(this, 'identity', { authentication: true })
    if (!action) return
    try {
      if (this.data.recoveryBusy) return
      if (!this.data.agreedToPolicies) {
        this.remindAgreement()
        return
      }
      const authorization = readWechatPhoneAuthorization(event)
      if (!authorization.code) {
        this.setData({ recoveryMessage: authorization.message, loginError: '' })
        ;(this.dialogs || wx).showToast({ title: authorization.message, icon: 'none' })
        return
      }
      this.invalidateMemberLoad()
      this.setData({ recoveryBusy: true, recoveryMessage: '', loginError: '' })
      try {
        const challenge = await startMembershipRecovery()
        if (!action.current()) return
        if (!action.sameIdentity()) return
        const result = await verifyMembershipRecovery(challenge.challengePublicId, authorization.code)
        if (!action.current()) return
        action.bindIdentity()
        this.invalidateMemberLoad()
        this.setData({ recoveryMessage: result.message || '找回申请已经提交' })
        if (result.status === 'completed') {
          const membership = result.membership ? membershipView(result.membership) : null
          this.setData({
            loginSheetVisible: false,
            error: '',
            ...(membership ? { membership } : {}),
          })
          ;(this.dialogs || wx).showToast({ title: '会员已找回', icon: 'success' })
          try {
            await this.load({ identityOnly: true })
          } catch (_error) {
            // 找回已成功；刷新失败不能把登录打回失败态。
          }
          if (!action.current()) return
          if (membership && !this.data.membership) this.setData({ membership })
          this.continuePendingMembershipAction()
        }
      } catch (error) {
        if (!action.current()) return
        const code = String((error && error.code) || '')
        const friendly = code === 'MEMBERSHIP_RECOVERY_PHONE_NOT_CONFIGURED'
          ? '会员手机号校验暂时不可用，请稍后重试或联系门店协助找回'
          : customerErrorCode(error) === 'ROUTE_NOT_FOUND'
            ? '会员找回服务暂时不可用。请稍后重试；若仍失败，请联系门店协助找回。'
            : customerErrorMessage(error, '历史会员找回暂时没有完成')
        this.setData({ recoveryMessage: friendly, loginSheetVisible: true })
        ;(this.dialogs || wx).showToast({ title: friendly, icon: 'none', duration: 3500 })
      } finally {
        if (action.owned()) this.setData({ recoveryBusy: false })
      }
    } finally { action.finish() }
  },

  togglePreferenceEditor() {
    this.setData({ showPreferenceEditor: !this.data.showPreferenceEditor })
  },

  togglePreferenceEvidence() {
    this.setData({ showPreferenceEvidence: !this.data.showPreferenceEvidence })
  },

  onPreferenceTypeChange(event) {
    this.setData(preferenceEditorState(Number(event.detail.value)))
  },

  onPreferenceValueChange(event) {
    this.setData({ preferenceValueIndex: Number(event.detail.value) })
  },

  onPreferenceTextInput(event) {
    this.setData({ preferenceTextValue: event.detail.value })
  },

  applyCustomerPreferenceSnapshot(snapshot) {
    this.setData(customerPreferenceView(snapshot))
  },

  async submitCustomerPreference() {
    const action = beginMemberAction(this, 'preference')
    if (!action) return
    try {
      if (this.data.preferenceBusyId) return
      const type = this.data.preferenceTypeOptions[this.data.preferenceTypeIndex]
      const selected = this.data.preferenceValueOptions[this.data.preferenceValueIndex]
      const value = this.data.preferenceUsesPicker
        ? selected && selected.code
        : String(this.data.preferenceTextValue || '').trim()
      if (!type || !value) return this.setData({ preferenceError: '请先填写偏好内容' })
      this.setData({ preferenceBusyId: 'create', preferenceError: '' })
      try {
        const snapshot = await declareCustomerPreference({ key: type.key, value, polarity: 'supports' })
        if (!action.current()) return
        this.applyCustomerPreferenceSnapshot(snapshot)
        this.setData({ showPreferenceEditor: false, preferenceTextValue: '' })
        ;(this.dialogs || wx).showToast({ title: '偏好已记录', icon: 'success' })
      } catch (error) {
        if (!action.current()) return
        this.setData({ preferenceError: customerErrorMessage(error, '偏好暂时无法记录') })
      } finally {
        if (action.owned()) this.setData({ preferenceBusyId: '' })
      }
    } finally { action.finish() }
  },

  async correctCustomerPreference(event) {
    const action = beginMemberAction(this, 'preference')
    if (!action) return
    try {
      const key = event.currentTarget.dataset.key
      const value = event.currentTarget.dataset.value
      if (!key || !value || this.data.preferenceBusyId) return
      const confirmed = await new Promise((resolve) => (this.dialogs || wx).showModal({
        title: '纠正这项偏好？',
        content: `“${preferenceValueName(key, value)}”将标记为不符合；原记录保留为历史依据。`,
        confirmText: '确认纠正',
        success: (result) => resolve(result.confirm), fail: () => resolve(false),
      }))
      if (!confirmed || !action.current()) return
      const busyId = `correct:${key}:${value}`
      this.setData({ preferenceBusyId: busyId, preferenceError: '' })
      try {
        const snapshot = await declareCustomerPreference({ key, value, polarity: 'contradicts' })
        if (!action.current()) return
        this.applyCustomerPreferenceSnapshot(snapshot)
        ;(this.dialogs || wx).showToast({ title: '已记录纠正', icon: 'success' })
      } catch (error) {
        if (!action.current()) return
        this.setData({ preferenceError: customerErrorMessage(error, '这项纠正暂时没有保存') })
      } finally {
        if (action.owned()) this.setData({ preferenceBusyId: '' })
      }
    } finally { action.finish() }
  },

  async withdrawCustomerPreference(event) {
    const action = beginMemberAction(this, 'preference')
    if (!action) return
    try {
      const publicId = event.currentTarget.dataset.id
      const source = this.data.preferenceSources.find((item) => item.publicId === publicId)
      if (!source || source.withdrawn || this.data.preferenceBusyId) return
      const confirmed = await new Promise((resolve) => (this.dialogs || wx).showModal({
        title: '撤回这条依据？',
        content: '撤回后它不再影响推荐，历史记录仍会保留。',
        confirmText: '确认撤回',
        success: (result) => resolve(result.confirm), fail: () => resolve(false),
      }))
      if (!confirmed || !action.current()) return
      this.setData({ preferenceBusyId: publicId, preferenceError: '' })
      try {
        const snapshot = await withdrawCustomerPreferenceSource(publicId, '顾客本人在我的页面撤回偏好依据')
        if (!action.current()) return
        this.applyCustomerPreferenceSnapshot(snapshot)
        ;(this.dialogs || wx).showToast({ title: '已撤回', icon: 'success' })
      } catch (error) {
        if (!action.current()) return
        this.setData({ preferenceError: customerErrorMessage(error, '这条依据暂时无法撤回') })
      } finally {
        if (action.owned()) this.setData({ preferenceBusyId: '' })
      }
    } finally { action.finish() }
  },

  openMemberContentCard(event) {
    const card = this.data.contentCards.find((item) => item.code === event.currentTarget.dataset.code)
    const targetPath = card && safeContentCardTarget(card.targetPath)
    if (!targetPath) {
      ;(this.dialogs || wx).showToast({ title: '该内容暂不支持跳转', icon: 'none' })
      return
    }
    if (CONTENT_CARD_TAB_TARGETS.has(targetPath)) {
      wx.switchTab({ url: targetPath })
      return
    }
    wx.navigateTo({ url: targetPath })
  },

  async withdrawRestriction(event) {
    const action = beginMemberAction(this, 'restriction')
    if (!action) return
    try {
      const publicId = event.currentTarget.dataset.id
      const restriction = this.data.productRestrictions.find((item) => item.publicId === publicId)
      if (!restriction || this.data.restrictionBusyId) return
      const confirmed = await new Promise((resolve) => (this.dialogs || wx).showModal({
        title: '恢复这项推荐？',
        content: `撤回后，“${restriction.productName}”可以再次进入您的推荐结果。`,
        confirmText: '确认撤回',
        success: (result) => resolve(result.confirm), fail: () => resolve(false),
      }))
      if (!confirmed || !action.current()) return
      this.setData({ restrictionBusyId: publicId, error: '' })
      try {
        await withdrawProductRestriction(publicId, '顾客本人在我的页面撤回')
        if (!action.current()) return
        this.setData({
          productRestrictions: this.data.productRestrictions.filter((item) => item.publicId !== publicId),
        })
        ;(this.dialogs || wx).showToast({ title: '已恢复推荐', icon: 'success' })
      } catch (error) {
        if (!action.current()) return
        this.setData({ error: customerErrorMessage(error, '暂时无法撤回，请稍后再试') })
      } finally {
        if (action.owned()) this.setData({ restrictionBusyId: '' })
      }
    } finally { action.finish() }
  },

  async requestBenefitUse(event) {
    const action = beginMemberAction(this, 'benefit', { table: true })
    if (!action) return
    try {
      if (this.data.benefitBusyId) return
      if (!this.requireMembership()) return
      const id = event.currentTarget.dataset.id
      if (!this.data.hasTableContext) return (this.dialogs || wx).showModal({ title: '到店后使用', content: '请入座并扫描桌码后申请使用，现场人员确认后才会核销。', showCancel: false })
      this.setData({ benefitBusyId: id, benefitError: '' })
      try {
        await reserveCustomerBenefit(id, 1)
        if (!action.current()) return
        ;(this.dialogs || wx).showModal({ title: '已经申请使用', content: '权益已经为本桌暂留，需由服务人员完成实际交付和核销。', showCancel: false })
        await this.load({ identityOnly: true })
      } catch (error) { if (!action.current()) return; this.setData({ benefitError: customerErrorMessage(error, '权益暂时无法申请使用') }) }
      finally { if (action.owned()) this.setData({ benefitBusyId: '' }) }
    } finally { action.finish() }
  },

  async redeemItem(event) {
    const action = beginMemberAction(this, 'redemption', { table: true })
    if (!action) return
    try {
      if (!this.requireMembership()) return
      const id = event.currentTarget.dataset.id
      const item = this.data.redemptionItems.find((candidate) => candidate.publicId === id)
      if (!item || !item.eligible || this.data.redemptionBusyId) return
      if (item.requiresTableSession && !this.data.hasTableContext) {
        return (this.dialogs || wx).showModal({ title: '请先扫码入座', content: '该兑换需要有效桌次，入座扫描桌码后才能确认。', showCancel: false })
      }
      const confirmed = await new Promise((resolve) => (this.dialogs || wx).showModal({
        title: `确认使用 ${item.pointsRequired} 积分`,
        content: `${item.name}\n${item.description}\n此处兑换完整商品或权益；结账抵扣请在确认订单时选择积分。`,
        confirmText: '确认兑换',
        success: (result) => resolve(result.confirm), fail: () => resolve(false),
      }))
      if (!confirmed || !action.current()) return
      this.setData({ redemptionBusyId: id, redemptionError: '' })
      try {
        await createRedemption(id)
        if (!action.current()) return
        ;(this.dialogs || wx).showModal({ title: '兑换已确认', content: '积分已扣减并生成交付记录；需要制作的商品现已进入对应出品工位。', showCancel: false })
        await this.load({ identityOnly: true })
      } catch (error) { if (!action.current()) return; this.setData({ redemptionError: customerErrorMessage(error, '兑换没有完成') }) }
      finally { if (action.owned()) this.setData({ redemptionBusyId: '' }) }
    } finally { action.finish() }
  },

  async cancelRedemption(event) {
    const action = beginMemberAction(this, 'redemption', { table: true })
    if (!action) return
    try {
      if (!this.requireMembership('member-center')) return
      const id = event.currentTarget.dataset.id
      if (!id || this.data.redemptionBusyId) return
      const confirmed = await new Promise((resolve) => (this.dialogs || wx).showModal({
        title: '取消这次兑换？',
        content: '只有商品尚未开始制作时才能取消；成功取消后按原积分批次返还。',
        confirmText: '确认取消', confirmColor: '#8b3d2f',
        success: (result) => resolve(result.confirm), fail: () => resolve(false),
      }))
      if (!confirmed || !action.current()) return
      this.setData({ redemptionBusyId: id, redemptionError: '' })
      try { await cancelRedemptionRequest(id, '顾客在交付前取消兑换'); if (!action.current()) return; await this.load({ identityOnly: true }) }
      catch (error) { if (!action.current()) return; this.setData({ redemptionError: customerErrorMessage(error, '兑换暂时不能取消') }) }
      finally { if (action.owned()) this.setData({ redemptionBusyId: '' }) }
    } finally { action.finish() }
  },

  openReservations() {
    wx.switchTab({ url: '/pages/reservations/index' })
  },
  openSuperhighService() {
    if (!this.requireMembership('superhigh')) return
    wx.navigateTo({ url: '/pages/profile-activities/index' })
  },
  openPoints(event) {
    if (!this.requireMembership('points')) return
    wx.navigateTo({ url: event?.currentTarget?.dataset?.tab === 'growth' ? '/pages/points/index?tab=growth' : '/pages/points/index' })
  },
  openOrders() {
    if (!this.requireMembership('orders')) return
    this.openOrderHistory()
  },
  openPreferenceSettings() {
    if (!this.requireMembership('preferences')) return
    wx.navigateTo({ url: '/pages/profile-preferences/index' })
  },
  openBottles() {
    if (!this.requireMembership('bottles')) return
    wx.navigateTo({ url: '/pages/profile-bottles/index' })
  },
  openMarketingPreferences() {
    wx.navigateTo({ url: '/pages/profile-marketing/index' })
  },
  openContact() {
    if (!this.requireMembership('contact')) return
    wx.navigateTo({ url: '/pages/profile-contact/index' })
  },
  openNextTierBenefits() {
    if (!this.data.membership) return
    wx.navigateTo({ url: '/pages/member-center/index?view=next-tier-benefits' })
  },
  async openCoupons() {
    const action = beginMemberAction(this, 'navigation')
    if (!action) return
    try {
      if (!this.requireMembership('coupons')) return
      let options = this.data.wechatSubscriptionPresentationOptions || []
      try {
        const prompt = await this.readCouponPrompt()
        if (!action.current()) return
        options = extractPromptPresentation(prompt) || options
        this.setData({ wechatSubscriptionPresentationOptions: options })
        rememberPresentationOptions('coupon_open', options)
      } catch (_error) {
        // Fall back to the options already loaded with the profile page.
      }
      if (!action.current()) return
      await requestWechatSubscription(options)
      if (!action.current()) return
      wx.navigateTo({ url: '/pages/profile-coupons/index' })
    } finally { action.finish() }
  },
  openNotificationSettings() {
    if (!this.requireMembership('notifications')) return
    wx.navigateTo({ url: '/pages/profile-notifications/index' })
  },
})
