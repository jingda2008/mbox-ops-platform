const language = require('../../utils/language')
Component({
  data: { options: language.options, selected: 0, label: '简体中文', busy: false },
  lifetimes: {
    attached() { this.unsubscribe = language.subscribe(() => this.refresh()); this.refresh() },
    detached() { if (this.unsubscribe) this.unsubscribe() },
  },
  methods: {
    refresh() {
      const selected = language.options.findIndex(option => option.code === language.current())
      this.setData({ selected, label: selected ? language.options[selected].name : '简体中文' })
    },
    async choose(event) {
      const option = language.options[Number(event.detail.value)]
      if (!option || this.data.busy) return
      this.setData({ busy: true })
      try { await language.select(option.code) }
      catch (_) { wx.showToast({title: language.text('语言包加载失败，请重试'), icon: 'none'}) }
      finally { this.setData({busy:false}); this.refresh() }
    },
  },
})
