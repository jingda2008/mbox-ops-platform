const { createServiceTask, getTableOrders } = require('../../utils/api')
const { getRuntimeConfig } = require('../../config/index')
const { getTableSession, tableSessionCacheScope } = require('../../utils/session')
const { createTableRequestGuard, tableRequestScope } = require('../../utils/table-request-scope')
const { customerErrorMessage } = require('../../utils/customer-error')

const LOCAL_REQUESTS_KEY = 'mbox.guest.service.requests.v3'

function localRequestsKey(scope) {
  return `${LOCAL_REQUESTS_KEY}.${scope || tableSessionCacheScope()}`
}

function cachedRequests(scope) {
  const stored = wx.getStorageSync(localRequestsKey(scope))
  if (Array.isArray(stored)) return { tasks: stored, savedAt: null }
  if (stored && typeof stored === 'object' && Array.isArray(stored.tasks)) return stored
  return { tasks: [], savedAt: null }
}

Page({
  data: {
    submittingId: '', error: '', success: '', isDevelopment: false, tableCode: '', note: '', customOpen: false,
    complaintOrders: [{ publicId: '', label: '整桌问题（不指定订单）' }], complaintOrderIndex: 0,
    serviceTypes: [
      { id: 'clear_table', name: '清理桌面', detail: '请到桌收空杯、空瓶，清理桌面。', mark: '✦' },
      { id: 'ice', name: '加冰', detail: '顾客需要加冰', mark: '冰' },
      { id: 'tableware', name: '补充杯具', detail: '顾客需要补充杯具或餐具', mark: '杯' },
      { id: 'order_help', name: '点单协助', detail: '顾客需要点单协助', mark: '单' },
      { id: 'bill_help', name: '买单协助', detail: '顾客需要买单协助', mark: '账' },
      { id: 'call_staff', name: '呼叫服务人员', detail: '', mark: '人' },
    ],
  },

  onLoad() {
    this.serviceScope = tableRequestScope(getTableSession())
    this.ensureTableRequestGuard()
    this.setData({ tableCode: getTableSession().tableCode, isDevelopment: getRuntimeConfig().isDevelopment })
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.language?.show(this)
    const scope = tableRequestScope(getTableSession())
    if (this.serviceScope !== scope) {
      this.serviceScope = scope
      this.setData({ submittingId: '', note: '', customOpen: false, error: '', success: '', complaintOrderIndex: 0, complaintOrders: [{ publicId: '', label: '整桌问题（不指定订单）' }] })
    }
    this.setData({ tableCode: getTableSession().tableCode })
    this.loadComplaintOrders()
  },
  onHide() { this.invalidateTableRequests() },
  onUnload() { this.invalidateTableRequests() },

  ensureTableRequestGuard() {
    if (!this.tableRequestGuard) {
      this.tableRequestGuard = createTableRequestGuard(() => tableRequestScope(getTableSession()))
    }
    return this.tableRequestGuard
  },
  beginTableRequest() { return this.ensureTableRequestGuard().begin(tableRequestScope(getTableSession())) },
  isCurrentTableRequest(request) { return this.ensureTableRequestGuard().isCurrent(request) },
  invalidateTableRequests() { this.ensureTableRequestGuard().invalidate() },

  async loadComplaintOrders() {
    const request = this.beginTableRequest()
    try {
      const orders = await getTableOrders()
      if (!this.isCurrentTableRequest(request)) return
      const complaintOrders = [{ publicId: '', label: '整桌问题（不指定订单）' }].concat(
        (orders || []).map((order) => ({
          publicId: order.publicId,
          label: `${String(order.publicId || '').slice(-8)} · ${(order.items || []).slice(0, 2).map((item) => item.name).join('、') || '订单'}`,
        })),
      )
      const selected = this.data.complaintOrders[this.data.complaintOrderIndex]
      const complaintOrderIndex = Math.max(0, complaintOrders.findIndex((order) => order.publicId === (selected && selected.publicId)))
      this.setData({ tableCode: getTableSession().tableCode, complaintOrders, complaintOrderIndex })
    } catch (_) {}
  },

  toggleCustom() { this.setData({ customOpen: !this.data.customOpen }) },
  onNoteInput(event) { if (!this.data.submittingId) this.setData({ note: String(event.detail.value || '').slice(0, 300) }) },
  onComplaintOrderChange(event) { const index = Number(event.detail.value); if (!this.data.submittingId && Number.isInteger(index) && index >= 0 && index < this.data.complaintOrders.length) this.setData({ complaintOrderIndex: index }) },

  requestService(event) {
    const item = this.data.serviceTypes.find((value) => value.id === event.currentTarget.dataset.id)
    if (!item) return
    return this.submitService(item.id, item.id === 'call_staff' ? 'call_staff' : 'custom', item.detail)
  },

  submitCustomRequest() {
    const note = this.data.note.trim()
    if (note.length < 2) return this.setData({ error: '请简单说明需要什么，我们好马上安排', success: '' })
    return this.submitService('custom', 'custom', note)
  },

  requestManager() {
    const selected = this.data.complaintOrders[this.data.complaintOrderIndex]
    return this.submitService('manager', 'complaint', '顾客请求值班经理到桌协助', selected && selected.publicId)
  },

  async submitService(id, requestType, detail, relatedOrderPublicId) {
    if (this.data.submittingId) return
    const guard = this.ensureTableRequestGuard()
    const request = guard.beginWrite(tableRequestScope(getTableSession()), 'service')
    this.setData({ submittingId: id, error: '', success: '' })
    try {
      const response = await createServiceTask({ requestType, detail, relatedOrderPublicId })
      if (!guard.isCurrentWrite(request)) return
      const task = response.data || response
      const record = {
        publicId: task.taskPublicId || `local-${Date.now()}`,
        requestType,
        name: id === 'manager' ? '门店协助' : (this.data.serviceTypes.find((item) => item.id === id) || {}).name || '个性化需求',
        detail,
        status: task.taskStatus || 'pending',
        statusText: '等待接单',
        createdAt: new Date().toISOString(),
      }
      const stored = cachedRequests(request.scope)
      wx.setStorageSync(localRequestsKey(request.scope), {
        savedAt: new Date().toISOString(),
        tasks: [record].concat(stored.tasks.filter((item) => item.publicId !== record.publicId)).slice(0, 30),
      })
      this.setData({ tableCode: getTableSession().tableCode, success: task.message || '收到，我们马上来照顾您。', ...(id === 'custom' ? { note: '', customOpen: false } : {}) })
    } catch (error) {
      if (guard.isCurrentWrite(request)) this.setData({ error: customerErrorMessage(error, '呼叫是否送达还未确认，请稍后查看服务进度') })
    } finally { if (guard.finishWrite(request)) this.setData({ submittingId: '' }) }
  },

  openStatus() { wx.navigateTo({ url: '/pages/status/index' }) },
})
