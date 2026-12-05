const language = require('../../utils/language')
Component({
  properties: { compact: Boolean },
  data: { options: language.options, selected: 0, selectedName: '简体中文', busy: false },
  lifetimes: {
    attached() { this.unsubscribe = language.subscribe(() => this.refresh()); this.refresh() },
    detached() { if (this.unsubscribe) this.unsubscribe() },
  },
  methods: {
    refresh() {
      const selected = Math.max(0, language.options.findIndex(option => option.code === language.current()))
      this.setData({ selected, selectedName: language.options[selected].name })
    },
    async choose(event) {
      const option = language.options[Number(event.detail.value)]
      if (!option || this.data.busy) return
      this.setData({ busy: true })
      try { await language.select(option.code) }
      catch (_) { wx.showToast({ title: 'Try again · 请重试', icon: 'none' }) }
      finally { this.setData({busy:false}); this.refresh() }
    },
  },
})
