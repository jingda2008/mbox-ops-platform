// Only published presentation data is cached here. Order and payment calls keep their own scopes.
const { request } = require('./request')
const publicRead = { requireTableSession: false, credentialDomain: 'none' }
const refreshInterval = 120000
let currentStore

function storeFor(config) {
  const key = 'mbox.wechat.page-display.v1:' + config.apiBaseUrl + ':' + config.storeId
  if (currentStore && currentStore.key === key) return currentStore
  let cached
  try { cached = wx.getStorageSync(key) } catch (_) {}
  const age = cached ? Date.now() - cached.fetchedAt : NaN
  const valid = cached && cached.pages && typeof cached.pages === 'object' && !Array.isArray(cached.pages)
  const fresh = valid && age >= 0 && age < refreshInterval
  currentStore = { key, pages: valid ? cached.pages : {}, nextRead: fresh ? cached.fetchedAt + refreshInterval : 0, stories: new Map() }
  return currentStore
}

function refresh(store) {
  if (store.pending) return store.pending
  if (Date.now() < store.nextRead) return null
  store.nextRead = Date.now() + refreshInterval
  store.pending = Promise.resolve().then(() => request('/api/public/mini/page-display', publicRead))
    .then(({ data }) => {
      if (!data || !data.pages || typeof data.pages !== 'object' || Array.isArray(data.pages)) return
      store.pages = data.pages
      try { wx.setStorageSync(store.key, { pages: data.pages, fetchedAt: Date.now() }) } catch (_) {}
    }).catch(() => {}).finally(() => { store.pending = null })
  return store.pending
}

function displayStory(store, page, settings, lang, active) {
  const revision = settings.hasStories && settings.revision
  const key = revision ? revision + '/' + lang : ''
  if (page._operatingStory !== key) {
    if (page.data.storyTitle) page.applyPublishedStory(null)
    page._operatingStory = key
  }
  if (!key || page._shownStory === key && page.data.storyTitle) return
  if (!store.stories.has(key)) {
    const read = request('/api/public/mini/brand-story?lang=' + encodeURIComponent(lang), publicRead)
      .then(({ data }) => {
        if (!data || data.revision !== revision) throw new Error('Story revision changed')
        return data.story
      }).catch(() => { store.stories.delete(key); return null })
    // One title per locale and revision is sufficient for this store session.
    for (const prior of store.stories.keys()) if (!prior.startsWith(revision + '/')) store.stories.delete(prior)
    store.stories.set(key, read)
  }
  store.stories.get(key).then(story => {
    if (active() && page._operatingStory === key && story && !(page._shownStory === key && page.data.storyTitle)) {
      page.applyPublishedStory(story)
      page._shownStory = key
    }
  })
}

function show(page, config, lang, defaultTitle) {
  const match = /^pages\/([a-z-]+)\/index$/.exec(page.route || '')
  if (!match || !config.apiBaseUrl || !config.storeId) return
  const store = storeFor(config)
  const visit = page._displayVisit = (page._displayVisit || 0) + 1
  function active() {
    if (store !== currentStore || page._displayVisit !== visit || (page.data.uiLanguage || 'zh') !== lang) return false
    const stack = typeof getCurrentPages === 'function' ? getCurrentPages() : []
    return !stack.length || stack[stack.length-1] === page
  }
  function apply() {
    if (!active()) return
    // The fixed gift code shares the coupon route but owns its navigation title.
    if (match[1] === 'channel-coupons' && page.data.pointsEntry) return
    const settings = store.pages[match[1]] || {}
    const title = settings.titles && settings.titles[lang]
    if ((title || page._operatingTitle) && title !== page._operatingTitle) {
      wx.setNavigationBarTitle({ title: title || defaultTitle })
    }
    page._operatingTitle = title
    const revision = settings.revision || ''
    if (page.applyOperatingDisplay && revision !== (page._operatingRevision || '')) page.applyOperatingDisplay(settings)
    page._operatingRevision = revision
    if (page.applyPublishedStory) displayStory(store, page, settings, lang, active)
  }
  apply()
  const read = refresh(store)
  if (read) read.then(apply)
}
module.exports = { show }
