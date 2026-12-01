const { reportCheckoutChoice } = require('../../utils/checkout-choice-report')
const { request } = require('../../utils/request')
const { tableSessionCacheScope } = require('../../utils/session')

function contactPath(id) { return '/api/guest/orders/' + encodeURIComponent(id) + '/call-contact' }

Component({
  properties: { uiLabels: Object, uiProducts: Object, uiNames: Object, orderId: String },
  data: { resolved: false, available: false, authorized: false, busy: false, message: '', showDetails: false },
  lifetimes: {
    attached() { this.mounted = true; this.load(this.data.orderId) },
    detached() { this.mounted = false; this.activeOrder = null },
  },
  observers: { orderId(id) { if (this.mounted) this.load(id) } },
  methods: {
    finish() {
      if (this.data.available && !this.data.authorized) reportCheckoutChoice('order_phone','skipped')
      this.triggerEvent('finish')
    },
    openBill() { this.triggerEvent('bill') },
    toggleDetails() { this.setData({showDetails: !this.data.showDetails}) },
    async load(id) {
      const active = this.activeOrder = { id, scope: tableSessionCacheScope() }
      this.setData({ resolved: false, available: false, authorized: false, busy: false, message: '', showDetails: false })
      if (!id) return
      try {
        const { data } = await request(contactPath(id))
        if (this.isCurrent(active)) {
          this.setData({ resolved: true, available: data.available === true, authorized: data.authorized === true })
          if (data.available && !data.authorized) reportCheckoutChoice('order_phone','shown')
        }
      } catch (_) {
        if (this.isCurrent(active)) this.setData({ resolved: true })
      }
    },
    isCurrent(active) {
      return active && active === this.activeOrder && active.id === this.data.orderId && active.scope === tableSessionCacheScope()
    },
    async authorize(event) {
      const active = this.activeOrder
      if (!this.isCurrent(active) || !this.data.available || this.data.authorized || this.data.busy) return
      const code = event.detail && event.detail.code
      if (!code) { this.setData({ message: '未授权手机号，订单已正常提交。' }); return }
      this.setData({ busy: true, message: '' })
      try {
        const { data } = await request(contactPath(active.id), { method: 'POST', data: { phoneAuthorizationCode: code } })
        if (this.isCurrent(active)) {
          this.setData({ authorized: data.authorized === true })
          if (data.authorized) reportCheckoutChoice('order_phone','authorized')
        }
      } catch (_) {
        if (this.isCurrent(active)) this.setData({ message: '未能确认本单联系电话，可重试或点「直接完成」。' })
      } finally {
        if (this.isCurrent(active)) this.setData({ busy: false })
      }
    },
  },
})
