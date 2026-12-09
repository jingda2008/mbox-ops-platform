const titles = require('./language-titles')
const viewKeys = require('./language-view-keys')

const options = [
  { code: 'zh', name: '简体中文' }, { code: 'en', name: 'English' },
  { code: 'ja', name: '日本語' }, { code: 'ko', name: '한국어' },
  { code: 'fr', name: 'Français' }, { code: 'de', name: 'Deutsch' },
  { code: 'ru', name: 'Русский' },
]
const loaders = {
  en: () => require.async('../languages/en/index.js'),
  ja: () => require.async('../languages/ja/index.js'),
  ko: () => require.async('../languages/ko/index.js'),
  fr: () => require.async('../languages/fr/index.js'),
  de: () => require.async('../languages/de/index.js'),
  ru: () => require.async('../languages/ru/index.js'),
}
const storageKey = 'mbox.display.language.v1'
const listeners = new Set()
const cachedPacks = new Map()
const defaultPack = { labels: {}, products: {} }
const productPages = new Set(['pages/order/index', 'pages/account/index', 'pages/profile/index'])
let code = 'zh'
let pack = defaultPack
let names = {}
let selectionSequence = 0

function text(value) {
  return typeof value === 'string' && typeof pack.labels[value] === 'string' ? pack.labels[value] : value
}

function dialog(method, original) {
  const translated = { ...original }
  for (const field of ['title', 'content', 'confirmText', 'cancelText']) {
    if (typeof original[field] === 'string') translated[field] = text(original[field])
  }
  // WeChat limits custom modal button captions. Keep the approved original
  // when the translated caption exceeds its native display limit.
  for (const field of ['confirmText', 'cancelText']) {
    if (translated[field] && translated[field].replace(/[^\x00-\x7f]/g, 'xx').length > 8) translated[field] = original[field]
  }
  if (original.itemList) translated.itemList = original.itemList.map(text)
  return wx[method](translated)
}
const dialogs = {
  showToast: options => dialog('showToast', options),
  showModal: options => dialog('showModal', options),
  showActionSheet: options => dialog('showActionSheet', options),
}

function collectLabels(value, extra, existing) {
  if (typeof value === 'string') {
    if (typeof pack.labels[value] === 'string' && (!existing || existing[value] !== pack.labels[value])) {
      extra[value] = pack.labels[value]
    }
  } else if (Array.isArray(value)) {
    value.forEach(item => collectLabels(item, extra, existing))
  } else if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (key !== 'uiLabels') collectLabels(value[key], extra, existing)
    }
  }
}

// Published shows, articles and error messages may arrive after a language
// switch. Send any new translations together with the data that needs them.
function homePatch(data, patch) {
  if (code === 'zh' || data.uiLanguage !== code) return patch
  const extra = {}
  collectLabels(patch, extra, data.uiLabels)
  return Object.keys(extra).length ? { ...patch, uiLabels: { ...data.uiLabels, ...extra } } : patch
}

function popupPatch(locale, popup) {
  if (code === 'zh' || locale !== code) return { uiLabels: null, uiProducts: null, uiNames: null }
  const uiLabels = {}, uiProducts = {}, uiNames = {}
  collectLabels(viewKeys['launch-popup'], uiLabels)
  collectLabels(popup.title, uiLabels)
  for (const item of popup.products || []) {
    const id = item.productId || item.id
    if (id && pack.products[id]) uiProducts[id] = pack.products[id]
    else if (!id && names[item.name]) uiNames[item.name] = names[item.name]
    collectLabels(item.name, uiLabels)
  }
  return { uiLabels, uiProducts, uiNames }
}

// Resolve menu copy once per menu/language change. The renderer receives only
// translated strings for actual products, including when the stored recipe changes.
function menuDescriptions(products) {
  const result = {}
  if (code === 'zh') return result
  const ingredients = pack.ingredients || {}
  for (const product of products || []) {
    const source = product.description
    if (!source) continue
    let translated = (product.descriptionTranslations || {})[code] || pack.labels[source]
    if (!translated) {
      const parts = source.trim().split(/[\s、，,·]+/).filter(Boolean)
      if (parts.length && parts.every(part => typeof ingredients[part] === 'string')) {
        translated = parts.map(part => ingredients[part]).join(' · ')
      }
    }
    if (translated) result[product.productId] = translated
  }
  return result
}

function showOperatingDisplay(page) {
  const config = typeof getApp === 'function' && getApp()?.globalData?.config
  if (config && titles[page.route]) require('./wechat-page-display').show(page, config, code, text(titles[page.route]))
}

function show(page) {
  if (!page || !page.setData) return
  page.dialogs = dialogs
  if ((page.data.uiLanguage || 'zh') === code) return showOperatingDisplay(page)
  const patch = { uiLanguage: code, uiLabels: pack.labels }
  if (code !== 'zh' && page.route === 'pages/home/index') {
    patch.uiLabels = {}
    collectLabels(viewKeys.home, patch.uiLabels)
    collectLabels(page.data, patch.uiLabels)
  }
  if (productPages.has(page.route)) {
    patch.uiProducts = pack.products
    patch.uiNames = names
  }
  if (page.route === 'pages/order/index') patch.uiMenuDescriptions = menuDescriptions(page.data.products)
  page.setData(patch)
  if (page.route === 'pages/order/index' && page.data.searchText) page.applyFilters()
  const bar = page.getTabBar && page.getTabBar()
  if (bar && bar.refresh) bar.refresh('/' + page.route)
  if (titles[page.route]) wx.setNavigationBarTitle({ title: text(titles[page.route]) })
  page._operatingTitle = undefined
  showOperatingDisplay(page)
}

async function activate(next, persist) {
  if (!options.some(option => option.code === next)) return
  const sequence = ++selectionSequence
  let nextPack = defaultPack
  if (next !== 'zh') {
    if (!cachedPacks.has(next)) {
      cachedPacks.set(next, loaders[next]().catch(error => {
        cachedPacks.delete(next)
        throw error
      }))
    }
    nextPack = await cachedPacks.get(next)
  }
  if (sequence !== selectionSequence) return
  if (persist) wx.setStorageSync(storageKey, next)
  code = next
  pack = nextPack
  if (next !== 'zh') {
    for (const taste of ['酸度','甜度']) {
      for (let score=0; score<=5; score++) pack.labels[taste+' '+score+'/5'] = pack.labels[taste]+' '+score+'/5'
    }
  }
  names = {}
  for (const id of Object.keys(pack.products)) {
    const [source, translated] = pack.products[id]
    names[source] = translated
  }
  const pages = getCurrentPages()
  show(pages[pages.length - 1])
  listeners.forEach(listener => listener())
}

function restore() {
  const saved = wx.getStorageSync(storageKey)
  const system = typeof wx.getAppBaseInfo === 'function' && wx.getAppBaseInfo().language
  const next = saved || String(system || 'zh').toLowerCase().split(/[-_]/)[0]
  if (next !== 'zh') return activate(next, false).catch(() => {})
}

function productName(id, source) {
  const entry = pack.products[id]
  return entry && entry[0] === source ? entry[1] : source
}
function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
module.exports = { options, menuDescriptions, current: () => code, text, show, restore, homePatch, popupPatch, productName, subscribe, select: next => activate(next, true) }
