const { getMiniBootstrap } = require('../../utils/api')
const { getRuntimeConfig } = require('../../config/index')

const STORE_PHONE = '17621392152'

Page({
  data: { loading: true, error: '', contact: null },

  onLoad(query) {
    const order=query && query.order
    if(typeof order==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(order)) this.setData({order})
  },
  copyOrderNumber() { if(this.data.order) wx.setClipboardData({data:this.data.order}) },
  onShow() {
    if (typeof getApp === 'function') getApp()?.language?.show(this);
     this.load() },

  async load() {
    this.setData({ loading: true, error: '' })
    try {
      const bootstrap = await getMiniBootstrap('contact')
      const remote = bootstrap.supportContact || null
      this.setData({
        loading: false,
        contact: {
          phone: (remote && remote.phone) || STORE_PHONE,
          phoneLabel: (remote && remote.phoneLabel) || '门店电话',
          wecomQrImageUrl: remote && remote.wecomQrImageUrl || '',
          wecomName: remote && remote.wecomName || '企业微信',
        },
      })
    } catch (_error) {
      this.setData({
        loading: false,
        contact: {
          phone: STORE_PHONE,
          phoneLabel: '门店电话',
          wecomQrImageUrl: '',
          wecomName: '企业微信',
        },
      })
    }
  },

  callStore() {
    const phone = (this.data.contact && this.data.contact.phone) || STORE_PHONE
    wx.makePhoneCall({ phoneNumber: String(phone) }).catch(() => {
      ;(this.dialogs || wx).showToast({ title: '暂时无法拨打', icon: 'none' })
    })
  },

  previewWecomQr() {
    const url = this.data.contact && this.data.contact.wecomQrImageUrl
    if (!url) return
    wx.previewImage({ current: url, urls: [url] })
  },

  openCustomerService() {
    const config = getRuntimeConfig()
    const url = String(config.wecomCustomerServiceUrl || '').trim()
    const corpId = String(config.wecomCorpId || '').trim()
    if (!url || !corpId) {
      ;(this.dialogs || wx).showModal({
        title: '客服暂未开通',
        content: '客服暂时无法连接。你可以稍后再试，或先拨打门店电话。',
        showCancel: false,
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
      fail(error) {
        const raw = String((error && (error.errMsg || error.message)) || '')
        ;(this.dialogs || wx).showModal({
          title: '暂时无法打开客服',
          content: /not\s*bind|未绑定/i.test(raw)
          ? '微信客服暂时无法连接。也可先拨打门店电话。'
            : '微信客服暂时无法打开，请稍后重试或拨打门店电话。',
          showCancel: false,
        })
      },
    })
  },
})
