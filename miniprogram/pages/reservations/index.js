const { parseInstant, money, dateTime, beijingDate } = require('../../utils/format')
const {
  getReservations,
  getReservationAvailability,
  getReservationPerformances,
  createCustomerReservation,
  getPendingCustomerReservation,
  recoverCustomerReservation,
  cancelCustomerReservation,
  getReservationPerformanceImpacts,
  acknowledgeReservationPerformanceImpact,
  getReservationPerformanceNotificationAuthorizations,
  getWechatNotificationPrompt,
  getWechatNotificationAuthorizations,
  getWechatMemberServiceNotificationAuthorizations,
} = require('../../utils/api')
const { randomId } = require('../../utils/id')
const { getRuntimeConfig } = require('../../config/index')
const { customerErrorCode, customerErrorMessage } = require('../../utils/customer-error')
const { enablePublicShareMenu, publicSharePayload, publicTimelinePayload } = require('../../utils/public-share')
const {
  requestWechatSubscriptionFromTap,
  mergeWechatNotificationPromptOptions,
  extractPromptPresentation,
  buildReservationSubscriptionPresentation,
  RESERVATION_SUCCESS_SUBSCRIBE_TYPES,
} = require('../../utils/wechat-subscription')
const {
  rememberPresentationOptions,
  resolvePresentationOptions,
} = require('../../utils/wechat-subscription-presentation-cache')

const STATUS_NAMES = { pending: '等待门店确认', confirmed: '预约已确认', arrived: '已经到店', seated: '已经入座', cancelled: '已取消', no_show: '未到店', expired: '已失效' }
// “我的预约”只保留顾客仍能执行或等待门店确认的记录。到店、入座、过期等
// 历史仍由服务端和员工端保留，不能为了简化页面而删除业务事实。
const EXECUTABLE_RESERVATION_STATUSES = new Set(['pending', 'confirmed'])
const DEFAULT_SEATS = [
  { code: 'no_preference', name: '由门店安排', copy: '交给现场团队按人数和当晚情况安排' },
  { code: 'comfortable_booth', name: '舒适卡座', copy: '适合多人交流与较完整的桌面服务' },
  { code: 'stage_atmosphere', name: '靠近舞台', copy: '更接近演出氛围，现场音量也会更高' },
  { code: 'quiet_chat', name: '适合聊天', copy: '优先考虑相对便于交谈的位置' },
  { code: 'outdoor_view', name: '外景位置', copy: '以天气和当晚开放情况为准' },
]
const DEFAULT_OCCASIONS = [
  { code: '', name: '普通到店' }, { code: 'date', name: '约会' }, { code: 'friends', name: '朋友聚会' },
  { code: 'business', name: '商务沟通' }, { code: 'birthday', name: '生日庆祝' }, { code: 'proposal', name: '特别安排' },
]

function orderedOptions(options, order, selected) {
  const sorted = options.slice()
  if (order && order.length) {
    const rank = code => { const index = order.indexOf(code || 'normal'); return index < 0 ? order.length : index }
    sorted.sort((left,right) => rank(left.code) - rank(right.code))
  }
  return { options: sorted, index: Math.max(0, sorted.findIndex(item => selected && item.code === selected.code)) }
}

function shanghaiDate(days) {
  return new Date(Date.now() + days * 86400000 + 8 * 3600000).toISOString().slice(0, 10)
}

function performanceRows(view, reservationDate) {
  return (view && view.schedules || []).filter((item) => item.status !== 'cancelled').map((item) => {
    const start = dateTime(item.startsAt)
    const end = dateTime(item.endsAt)
    const startDay = beijingDate(item.startsAt, '')
    const endDay = beijingDate(item.endsAt, '')
    const nextDay = startDay && beijingDate(parseInstant(item.startsAt) + 86400000)
    const endLabel = endDay === startDay ? end.slice(6) : endDay === nextDay ? '次日 ' + end.slice(6) : end
    const startLabel = startDay === reservationDate ? start.slice(6) : start
    return {
      id: item.id, name: item.performerStageName,
      timeText: startDay && endDay ? start + '–' + endLabel : '时间待定',
      shortTimeText: startDay && endDay ? startLabel + '–' + endLabel : '时间待定',
      imageUrl: item.performerProfile && item.performerProfile.imageUrl,
    }
  })
}

function impactView(impact) {
  const revision = impact.revision || {}
  const kind = revision.kind
  const title = kind === 'rescheduled' ? '演出时间有调整' : kind === 'replaced' ? '演出已换场' : '原演出已取消'
  const resultingScheduleEligible = (impact.eligibleSchedules || []).some((schedule) => (
    schedule.id === revision.resultingScheduleId
  ))
  const acceptLabel = kind === 'cancelled' || !resultingScheduleEligible
    ? '保留预约，不选演出' : kind === 'rescheduled' ? '接受改期' : '接受换场'
  const previousText = revision.previousStartsAt ? `${revision.previousPerformerStageName || '原演出'} · ${dateTime(revision.previousStartsAt)}` : ''
  const resultingText = revision.resultingStartsAt && kind !== 'cancelled'
    ? `${revision.resultingPerformerStageName || '调整后演出'} · ${dateTime(revision.resultingStartsAt)}` : ''
  return Object.assign({}, impact, {
    title, acceptLabel, previousText, resultingText,
    pending: !impact.acknowledgement,
    eligibleSchedules: (impact.eligibleSchedules || []).map((schedule) => Object.assign({}, schedule, {
      timeText: dateTime(schedule.startsAt),
    })),
  })
}

Page({
  data: {
    loading: true, checking: false, submitting: false, loadingShows: false, showsError: '',
    error: '', success: '', isDevelopment: false,
    reservations: [], showForm: true, step: 1, cancelBusyId: '',
    reservationRecoveryReady: false, pendingReservation: null,
    impactsError: '', impactBusyId: '', impactNotice: '',
    expandedImpactId: '', impactAttempts: {},
    notificationBusyId: '', notificationNotice: '',
    customerName: '', contact: '', partySize: 2, reservationDate: '', reservationTime: '20:00', minimumDate: '', maximumDate: '',
    seatOptions: DEFAULT_SEATS, seatIndex: 0, occasionOptions: DEFAULT_OCCASIONS, occasionIndex: 0, occasionNote: '',
    performances: [], selectedPerformanceId: '', selectedPerformance: null,
    availability: null, availabilityText: '选择时间和人数后确认容量', depositText: '', maxGuestCount: 200,
  },

  onLoad() {
    this.setData({ isDevelopment: getRuntimeConfig().isDevelopment, minimumDate: shanghaiDate(0), maximumDate: shanghaiDate(90), reservationDate: shanghaiDate(1) })
  },
  applyOperatingDisplay(settings) {
    this.seatOrder = settings.seats
    const seats = orderedOptions(this.availableSeats || DEFAULT_SEATS, settings.seats, this.data.seatOptions[this.data.seatIndex])
    const occasions = orderedOptions(DEFAULT_OCCASIONS, settings.occasions, this.data.occasionOptions[this.data.occasionIndex])
    this.setData({ seatOptions: seats.options, seatIndex: seats.index, occasionOptions: occasions.options, occasionIndex: occasions.index })
  },

  onShow() {
    if (typeof getApp === 'function') getApp()?.language?.show(this);
     if (typeof this.getTabBar === 'function') { const bar = this.getTabBar(); if (bar && bar.refresh) bar.refresh('/pages/reservations/index') } enablePublicShareMenu(); this.loadData(true) },
  onHide() { this.invalidateReservationReads() },
  onUnload() { this.invalidateReservationReads() },
  invalidateReservationReads() {
    this.pageGeneration = (this.pageGeneration || 0) + 1
    this._reservationSubmitPending = false
    this._presentationOptions = []
    this.loadGeneration = (this.loadGeneration || 0) + 1
    this.availabilityGeneration = (this.availabilityGeneration || 0) + 1
    this.performanceGeneration = (this.performanceGeneration || 0) + 1
    this.presentationGeneration = (this.presentationGeneration || 0) + 1
    this.setData({ reservations: [], pendingReservation: null, reservationRecoveryReady: false,
      availability: null, performances: [], loading: false, submitting: false, checking: false, loadingShows: false, showsError: '',
      cancelBusyId: '', impactBusyId: '', notificationBusyId: '' })
  },

  onShareAppMessage() {
    return publicSharePayload({
      title: '约一晚现场音乐 · M-BOX 到店预约',
      path: '/pages/reservations/index',
    })
  },

  onShareTimeline() {
    return publicTimelinePayload({
      title: '约一晚现场音乐 · M-BOX 到店预约',
      path: '/pages/reservations/index',
    })
  },
  onPullDownRefresh() { this.loadData().finally(() => wx.stopPullDownRefresh()) },

  async loadData(reusePending = false) {
    const generation = this.loadGeneration = (this.loadGeneration || 0) + 1
    this.setData({ loading: true, error: '', reservationRecoveryReady: false, pendingReservation: null })
    try {
      this._presentationOptions = []
      this.presentationGeneration = (this.presentationGeneration || 0) + 1
      this.presentationRead = null
      const [records, recovery] = await Promise.allSettled([getReservations(reusePending), getPendingCustomerReservation()])
      if (generation !== this.loadGeneration) return
      if (recovery.status === 'rejected') throw recovery.reason
      const pendingReservation = recovery.value
      if (records.status === 'rejected') {
        this.setData({ pendingReservation })
        throw records.reason
      }
      const data = records.value
      if (!data || !Array.isArray(data.reservations)) throw new Error('预约列表尚未完整读取，请重试核对')
      const now = Date.now()
      const reservations = Array.from(data.reservations).filter((item) => {
        if (!EXECUTABLE_RESERVATION_STATUSES.has(item.status)) return false
        const arrivalMs = parseInstant(item.arrivalAt)
        // 已过到店时间较久的预约视为不可执行，不再占用“我的预约”。
        if (Number.isFinite(arrivalMs) && arrivalMs < now - 12 * 60 * 60 * 1000) return false
        return true
      }).map((item) => ({
        ...item,
        statusText: STATUS_NAMES[item.status] || '状态待确认',
        scheduledAtText: dateTime(item.arrivalAt),
        partySize: item.guestCount,
        seatName: (this.data.seatOptions.find((option) => option.code === item.seatPreference) || this.data.seatOptions[0]).name,
        priorityBooking: item.priorityBooking || null,
        priorityText: item.priorityBooking
          ? '门店会优先安排；具体座位以到店时现场安排为准。'
          : '',
        active: true,
        canCancel: item.canCancelSelf !== false
          && EXECUTABLE_RESERVATION_STATUSES.has(item.status)
          && (
            !item.customerCancelUntil
            || (Number.isFinite(parseInstant(item.customerCancelUntil))
              && parseInstant(item.customerCancelUntil) > now)
          ),
      })).sort((left, right) => String(right.arrivalAt).localeCompare(String(left.arrivalAt)))
      const showForm = !pendingReservation && reservations.length === 0
      this.setData({ loading: false, reservationRecoveryReady: true, pendingReservation, reservations, impactsError: '', showForm })
      if (reservations.length) {
        this.notificationRead = getReservationPerformanceNotificationAuthorizations().catch(() => ({ authorizations: [] }))
        this.notificationRead.then(result => {
          if (generation !== this.loadGeneration) return
          const options = new Map((result.authorizations || []).map(option => [option.reservationPublicId, option]))
          this.setData({ reservations: this.data.reservations.map(row => ({ ...row, performanceNotificationOption: options.get(row.publicId) || null })) })
        })
        this.loadReservationImpacts(generation)
      } else {
        this.notificationRead = null
      }
      if (showForm) {
        this.preloadWechatSubscriptionPresentationOptions().catch(() => {})
        await Promise.all([this.checkAvailability(), this.loadPerformances()])
      }
    } catch (error) { if (generation === this.loadGeneration) this.setData({ loading: false, error: customerErrorMessage(error, '暂时无法查看预约，请稍后刷新') }) }
  },

  async loadReservationImpacts(generation) {
    try {
      const result = await getReservationPerformanceImpacts()
      if (generation !== this.loadGeneration) return
      const pending = new Map()
      for (const impact of (result.impacts || []).map(impactView)) {
        if (impact.pending && !pending.has(impact.reservationPublicId)) pending.set(impact.reservationPublicId, impact)
      }
      this.setData({ reservations: this.data.reservations.map(row => ({ ...row, performanceImpact: pending.get(row.publicId) || null })) })
    } catch (error) {
      if (generation === this.loadGeneration) this.setData({ impactsError: '演出调整状态暂时无法读取，请重试' })
    }
  },

  retryImpacts() { this.loadData() },
  toggleImpactSchedules(event) {
    const impactId = event.currentTarget.dataset.impact
    this.setData({ expandedImpactId: this.data.expandedImpactId === impactId ? '' : impactId, impactNotice: '' })
  },
  async acknowledgeImpact(event) {
    const impactId = event.currentTarget.dataset.impact
    const decision = event.currentTarget.dataset.decision
    const selectedScheduleId = event.currentTarget.dataset.schedule || null
    if (!impactId || this.data.impactBusyId) return
    const generation = this.pageGeneration || 0
    const signature = `${decision}:${selectedScheduleId || ''}`
    const previous = this.data.impactAttempts[impactId]
    const attempt = previous && previous.signature === signature
      ? previous : { signature, key: randomId(`reservation-performance-${decision}`) }
    this.setData({
      impactBusyId: impactId, impactNotice: '',
      [`impactAttempts.${impactId}`]: attempt,
    })
    try {
      await acknowledgeReservationPerformanceImpact(
        impactId, decision, selectedScheduleId, attempt.key,
      )
      if (generation !== (this.pageGeneration || 0)) return
      this.setData({
        impactNotice: decision === 'reselect' ? '已更新演出偏好，预约仍然有效。' : '已确认演出调整，预约仍然有效。',
        expandedImpactId: '',
        [`impactAttempts.${impactId}`]: null,
      })
      await this.loadData()
    } catch (error) {
      if (generation !== (this.pageGeneration || 0)) return
      this.setData({ impactNotice: `${customerErrorMessage(error, '确认未完成')}；选择已保留，可直接重试。` })
    } finally { if (generation === (this.pageGeneration || 0)) this.setData({ impactBusyId: '' }) }
  },

  async enablePerformanceNotification(event) {
    const reservationPublicId = event.currentTarget.dataset.reservation
    const reservation = this.data.reservations.find((item) => item.publicId === reservationPublicId)
    const option = reservation && reservation.performanceNotificationOption
    if (!option || this.data.notificationBusyId || typeof wx.requestSubscribeMessage !== 'function') return
    const generation = this.pageGeneration || 0
    this.setData({ notificationBusyId: reservationPublicId, notificationNotice: '' })
    try {
      const performanceOption = Object.assign({}, option, {
        apiKind: 'reservation_performance',
        notificationType: 'reservation_performance_revised',
        reservationPublicId,
      })
      const options = mergeWechatNotificationPromptOptions(
        [performanceOption],
        this._presentationOptions,
      )
      const result = await requestWechatSubscriptionFromTap(options, RESERVATION_SUCCESS_SUBSCRIBE_TYPES)
      if (generation !== (this.pageGeneration || 0)) return
      const outcomeIndex = (result.outcomes || []).findIndex((item) => item.option.templateId === option.templateId)
      const outcome = (result.outcomes || [])[outcomeIndex]
      const recording = (result.recordingResults || [])[outcomeIndex]
      if (recording && recording.writebackError) {
        this.setData({ notificationNotice: '提醒选择尚未保存确认，请刷新后重试；预约本身不受影响。' })
        return
      }
      const platformResult = outcome && outcome.platformResult
      if (!['accept', 'reject', 'ban'].includes(platformResult)) {
        this.setData({ notificationNotice: '未完成提醒选择，可稍后再试。' })
        return
      }
      this.setData({
        notificationNotice: platformResult === 'accept'
          ? '本次预约的演出变更提醒已申请。' : '未开启提醒，不影响预约和到店。',
      })
      await this.loadData()
    } catch (error) {
      if (generation !== (this.pageGeneration || 0)) return
      this.setData({
        notificationNotice: customerErrorCode(error) === 'NETWORK_ERROR'
          ? `${customerErrorMessage(error, '提醒授权未完成')}；授权结果已保留，可直接重试。`
          : `${customerErrorMessage(error, '提醒授权未完成')}；请刷新预约后重试。`,
      })
    } finally { if (generation === (this.pageGeneration || 0)) this.setData({ notificationBusyId: '' }) }
  },

  arrivalAt() { return `${this.data.reservationDate}T${this.data.reservationTime}:00+08:00` },

  async checkAvailability() {
    const generation = this.availabilityGeneration = (this.availabilityGeneration || 0) + 1
    if (this.data.partySize < 1 || this.data.partySize > this.data.maxGuestCount) {
      this.setData({ checking: false, availabilityReadFailed: false, availability: null, availabilityText: '请先填写有效人数' })
      return
    }
    const arrivalAt = this.arrivalAt()
    const partySize = this.data.partySize
    const current = () => generation === this.availabilityGeneration && arrivalAt === this.arrivalAt() && partySize === this.data.partySize
    this.setData({ checking: true, availabilityReadFailed: false, availability: null, depositText: '' })
    try {
      const availability = await getReservationAvailability(arrivalAt, partySize)
      if (!current()) return
      const rule = availability.depositRule || {}
      this.availableSeats = Array.isArray(availability.seatPreferences) && availability.seatPreferences.length
        ? availability.seatPreferences : (this.availableSeats || DEFAULT_SEATS)
      const seats = orderedOptions(this.availableSeats, this.seatOrder, this.data.seatOptions[this.data.seatIndex])
      this.setData({
        availability: { ...availability, nearbySlots: (availability.nearbySlots || []).map(slot =>
          new Date(parseInstant(slot) + 8 * 3600000).toISOString().slice(11,16)) },
        seatOptions: seats.options, seatIndex: seats.index,
        maxGuestCount: Number(availability.maximumGuestCount || availability.maxGuestCount || this.data.maxGuestCount),
        availabilityText: availability.acceptingReservations ? '当前时段可提交，具体位置由门店确认' : '当前容量不足，请调整时间或人数',
        depositText: rule.enabled ? `需付${money(rule.amountMinor || 0)}定金 · ${rule.ruleText || '提交前再次确认'}` : '当前不要求线上定金',
      })
    } catch (error) {
      if (!current()) return
      this.setData({ availability: null, availabilityReadFailed: true, availabilityText: '暂时查不到这个时段的余位，你选的时间和人数已保留。', depositText: '' })
    } finally { if (current()) this.setData({ checking: false }) }
  },

  async loadPerformances() {
    const generation = this.performanceGeneration = (this.performanceGeneration || 0) + 1
    const date = this.data.reservationDate
    const current = () => generation === this.performanceGeneration && date === this.data.reservationDate
    this.setData({ loadingShows: true, showsError: '' })
    try {
      const view = await getReservationPerformances(date)
      if (!current()) return
      const performances = performanceRows(view, date)
      const selectedPerformanceId = performances.some((item) => item.id === this.data.selectedPerformanceId) ? this.data.selectedPerformanceId : ''
      const maxAdvanceDays = view.maxAdvanceDays
      this.setData({
        ...(Number.isInteger(maxAdvanceDays) && maxAdvanceDays >= 1 && maxAdvanceDays <= 365
          ? { maximumDate: shanghaiDate(maxAdvanceDays) } : {}),
        performances,
        selectedPerformanceId,
        selectedPerformance: performances.find((item) => item.id === selectedPerformanceId) || null,
      })
    } catch (error) { if (current()) this.setData({ performances: [], selectedPerformanceId: '', selectedPerformance: null, showsError: customerErrorMessage(error, '演出场次暂时无法读取，请重试') }) }
    finally { if (current()) this.setData({ loadingShows: false }) }
  },

  startNewReservation() {
    if (!this.data.reservationRecoveryReady || this.data.pendingReservation || this.data.submitting) return
    this.setData({ showForm: true, step: 1, error: '', success: '' }, () => {
      this.preloadWechatSubscriptionPresentationOptions().catch(() => {})
      this.checkAvailability()
      this.loadPerformances()
    })
  },
  closeForm() { if (this.data.reservations.length) this.setData({ showForm: false, error: '' }) },

  async cancelReservation(event) {
    const publicId = event.currentTarget.dataset.id
    const reservation = this.data.reservations.find((item) => item.publicId === publicId)
    if (!publicId || !reservation || !reservation.canCancel || this.data.cancelBusyId) return
    const generation = this.pageGeneration || 0
    this.setData({ cancelBusyId: publicId })
    const confirmed = await new Promise((resolve) => {
      ;(this.dialogs || wx).showModal({
        title: '取消预约',
        content: `确认取消 ${reservation.scheduledAtText} · ${reservation.partySize}人 的预约吗？`,
        confirmText: '确认取消',
        cancelText: '再想想',
        success: (result) => resolve(Boolean(result.confirm)),
        fail: () => {
          ;(this.dialogs || wx).showToast({ title: '尚未取消预约，请稍后再试', icon: 'none' })
          resolve(false)
        },
      })
    })
    if (generation !== (this.pageGeneration || 0)) return
    if (!confirmed) { this.setData({ cancelBusyId: '' }); return }
    this.setData({ cancelBusyId: publicId, error: '', success: '' })
    try {
      await cancelCustomerReservation(publicId)
      if (generation !== (this.pageGeneration || 0)) return
      this.setData({ success: '预约已取消。' })
      await this.loadData()
    } catch (error) {
      if (generation === (this.pageGeneration || 0)) this.setData({ error: customerErrorMessage(error, '取消预约失败，请稍后重试或联系门店') })
    } finally {
      if (generation === (this.pageGeneration || 0)) this.setData({ cancelBusyId: '' })
    }
  },

  onNameInput(event) { this.setData({ customerName: event.detail.value }) },
  onContactInput(event) { this.setData({ contact: event.detail.value }) },
  onPartySizeInput(event) { this.setData({ partySize: Number(event.detail.value) || 0, availability: null, availabilityReadFailed: false, checking: false, depositText: '', availabilityText: '填写人数后查询余位' }) },
  onPartySizeConfirm() { this.checkAvailability() },
  onDateChange(event) {
    this.setData({ reservationDate: event.detail.value }, () => Promise.all([this.checkAvailability(), this.loadPerformances()]))
  },
  chooseNearbySlot(event) {
    const time = event.currentTarget.dataset.time
    if (!this.data.availability?.nearbySlots?.includes(time) || this.data.checking) return
    this.setData({ reservationTime: time }, () => this.checkAvailability())
  },
  onTimeChange(event) { this.setData({ reservationTime: event.detail.value }, () => this.checkAvailability()) },
  onSeatChange(event) { this.setData({ seatIndex: Number(event.detail.value) }) },
  onOccasionChange(event) { this.setData({ occasionIndex: Number(event.detail.value) }) },
  chooseSeat(event) { this.setData({ seatIndex: Number(event.currentTarget.dataset.index) }) },
  chooseOccasion(event) { this.setData({ occasionIndex: Number(event.currentTarget.dataset.index) }) },
  onNoteInput(event) { this.setData({ occasionNote: event.detail.value }) },
  selectPerformance(event) {
    const id = event.currentTarget.dataset.id
    const selectedPerformanceId = this.data.selectedPerformanceId === id ? '' : id
    this.setData({
      selectedPerformanceId,
      selectedPerformance: this.data.performances.find((item) => item.id === selectedPerformanceId) || null,
    })
  },

  nextStep() {
    if (this.data.step === 1) {
      if (this.data.partySize < 1 || this.data.partySize > this.data.maxGuestCount) {
        return this.setData({ error: `预约人数需在1至${this.data.maxGuestCount}人之间` })
      }
      if (this.data.checking) return
      if (!this.data.availability) return this.checkAvailability()
      if (!this.data.availability.acceptingReservations) {
        return this.setData({ error: '请先选择当前可接受预约的时间与人数' })
      }
    }
    const step = Math.min(3, this.data.step + 1)
    this.setData({ step, error: '' }, () => {
      if (step === 3) this.preloadWechatSubscriptionPresentationOptions().catch(() => {})
    })
  },
  previousStep() { this.setData({ step: Math.max(1, this.data.step - 1), error: '' }) },

  preloadWechatSubscriptionPresentationOptions() {
    if (this.presentationRead) return this.presentationRead
    const read = this.readWechatSubscriptionPresentationOptions()
    this.presentationRead = read
    read.then(options => {
      if (!options.length && this.presentationRead === read) this.presentationRead = null
    })
    return read
  },

  async readWechatSubscriptionPresentationOptions() {
    const generation = this.presentationGeneration = (this.presentationGeneration || 0) + 1
    try {
      const empty = { presentation: [], authorizations: [] }
      // reservation_submit presentationPolicy returns the published reservation
      // template even when the guest has no existing reservation yet.  Without it,
      // first-time submit falls back to member/loyalty fillers only.
      const [loyalty, memberService, performance, reservationPrompt, activityPrompt, checkoutPrompt, memberPrompt, couponPrompt] = await Promise.all([
        getWechatNotificationAuthorizations().catch(() => ({ authorizations: [] })),
        getWechatMemberServiceNotificationAuthorizations().catch(() => ({ authorizations: [] })),
        this.notificationRead || getReservationPerformanceNotificationAuthorizations().catch(() => ({ authorizations: [] })),
        getWechatNotificationPrompt('reservation_submit').catch(() => empty),
        getWechatNotificationPrompt('activity_registration').catch(() => empty),
        getWechatNotificationPrompt('order_checkout').catch(() => empty),
        getWechatNotificationPrompt('member_card').catch(() => empty),
        getWechatNotificationPrompt('coupon_open').catch(() => empty),
      ])
      if (generation !== this.presentationGeneration) return []
      const performanceOptions = (performance.authorizations || []).map((item) => Object.assign({}, item, {
        apiKind: 'reservation_performance',
        notificationType: 'reservation_performance_revised',
      }))
      const options = buildReservationSubscriptionPresentation(
        extractPromptPresentation(reservationPrompt),
        performanceOptions,
        (memberService.authorizations || []).map((item) => Object.assign({}, item, { apiKind: 'member_service' })),
        (loyalty.authorizations || []).map((item) => Object.assign({}, item, { apiKind: 'loyalty' })),
        extractPromptPresentation(activityPrompt),
        extractPromptPresentation(checkoutPrompt),
        extractPromptPresentation(memberPrompt),
        extractPromptPresentation(couponPrompt),
      )
      this._presentationOptions = options
      rememberPresentationOptions('reservation_submit', options)
      rememberPresentationOptions('activity_registration', extractPromptPresentation(activityPrompt))
      rememberPresentationOptions('order_checkout', extractPromptPresentation(checkoutPrompt))
      rememberPresentationOptions('member_card', extractPromptPresentation(memberPrompt))
      return options
    } catch (_error) {
      return this._presentationOptions || []
    }
  },

  reservationDraftSignature() {
    const data = this.data
    return JSON.stringify([data.customerName, data.contact, data.partySize, data.reservationDate, data.reservationTime,
      data.seatOptions[data.seatIndex], data.occasionOptions[data.occasionIndex], data.occasionNote, data.selectedPerformanceId])
  },

  submitReservation() {
    if (this.data.pendingReservation) return this.recoverReservation()
    if (!this.data.reservationRecoveryReady) return
    if (this.data.submitting || this._reservationSubmitPending) return
    const customerName = this.data.customerName.trim()
    const contact = this.data.contact.trim()
    if (!customerName) {
      this.setData({ error: '请填写预约称呼', success: '' })
      return
    }
    if (contact.length < 3) {
      this.setData({ error: '请填写可联系的手机号或微信', success: '' })
      return
    }
    const options = resolvePresentationOptions(
      'reservation_submit',
      this._presentationOptions,
    )
    const generation = this.pageGeneration || 0
    const draftSignature = this.reservationDraftSignature()
    this._reservationSubmitPending = true
    requestWechatSubscriptionFromTap(options, RESERVATION_SUCCESS_SUBSCRIBE_TYPES).finally(() => {
      if (generation !== (this.pageGeneration || 0)) return
      this._reservationSubmitPending = false
      if (draftSignature !== this.reservationDraftSignature()) {
        this.setData({ error: '预约内容已变化，请核对后重新确认提交。' })
        return
      }
      this.completeReservationSubmit()
    })
  },

  reservationSubmissionFailed(error) {
    if (error && error.pendingReservation) {
      this.setData({ pendingReservation: error.pendingReservation, showForm: false,
        error: error.code === 'RESERVATION_SUBMISSION_EXPIRED'
          ? customerErrorMessage(error, '请联系门店核对原预约。')
          : '预约提交结果暂未确认，请查询并恢复原预约；原填写内容已经保留。' })
    } else if (error && error.code === 'RESERVATION_SUBMISSION_SCOPE_CHANGED') {
      this.setData({ reservationRecoveryReady: false, pendingReservation: null, showForm: false,
        error: customerErrorMessage(error, '预约身份已变化，请重新读取本人预约。') })
    } else {
      this.setData({ error: customerErrorMessage(error, '预约提交失败') })
    }
  },

  async recoverReservation() {
    if (this.data.submitting || !this.data.reservationRecoveryReady) return
    const generation = this.pageGeneration || 0
    this.setData({ submitting: true, error: '', success: '' })
    try {
      const original = await recoverCustomerReservation()
      if (generation !== (this.pageGeneration || 0)) return
      this.setData({ pendingReservation: null, showForm: false,
        success: original ? '已找回原预约，请核对下方最新预约状态。' : '' })
      await this.loadData()
    } catch (error) { if (generation === (this.pageGeneration || 0)) this.reservationSubmissionFailed(error) }
    finally { if (generation === (this.pageGeneration || 0)) this.setData({ submitting: false }) }
  },

  async completeReservationSubmit() {
    if (this.data.submitting) return
    if (this.data.pendingReservation) return this.recoverReservation()
    if (!this.data.reservationRecoveryReady) return
    const customerName = this.data.customerName.trim()
    const contact = this.data.contact.trim()
    if (!customerName || contact.length < 3) {
      this.setData({ error: !customerName ? '请填写预约称呼' : '请填写可联系的手机号或微信', success: '' })
      return
    }
    if (!this.data.seatOptions[this.data.seatIndex] || !this.data.occasionOptions[this.data.occasionIndex]) {
      this.setData({ error: '请重新选择有效的位置和到店场景。' })
      return
    }
    const draftSignature = this.reservationDraftSignature()
    const generation = this.pageGeneration || 0
    this.setData({ submitting: true, error: '', success: '' })
    try {
      const availability = await getReservationAvailability(this.arrivalAt(), this.data.partySize)
      if (generation !== (this.pageGeneration || 0)) return
      if (draftSignature !== this.reservationDraftSignature()) throw new Error('预约内容已变化，请核对后重新确认提交。')
      if (!availability.acceptingReservations) throw new Error('当前时间容量已经变化，请重新选择')
      const occasion = this.data.occasionOptions[this.data.occasionIndex]
      const show = this.data.performances.find((item) => item.id === this.data.selectedPerformanceId)
      const noteParts = [
        occasion.code ? `到店场景：${occasion.name}` : '',
        this.data.occasionNote.trim(),
      ].filter(Boolean)
      await createCustomerReservation({
        customerName, contact, partySize: this.data.partySize, scheduledAt: this.arrivalAt(),
        seatPreference: this.data.seatOptions[this.data.seatIndex].code, note: noteParts.join('；') || null,
        reservationPolicyVersion: Number((availability.depositRule || {}).policyVersion),
        preferredScheduleId: show ? show.id : null,
      })
      if (generation !== (this.pageGeneration || 0)) return
      this.setData({ success: '预约已提交，门店确认后会更新状态。', occasionNote: '', showForm: false, step: 1 })
      await this.loadData()
    } catch (error) { if (generation === (this.pageGeneration || 0)) this.reservationSubmissionFailed(error) }
    finally { if (generation === (this.pageGeneration || 0)) this.setData({ submitting: false }) }
  },
})
