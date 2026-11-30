const titles = require('./language-titles')

const options = [
  { code: 'zh', name: '简体中文' }, { code: 'en', name: 'English' },
  { code: 'ja', name: '日本語' }, { code: 'ko', name: '한국어' },
  { code: 'fr', name: 'Français' }, { code: 'de', name: 'Deutsch' },
  { code: 'ru', name: 'Русский' },
]
const loaders = {
  en: () => require.async('../languages/en.js'),
  ja: () => require.async('../languages/ja.js'),
  ko: () => require.async('../languages/ko.js'),
  fr: () => require.async('../languages/fr.js'),
  de: () => require.async('../languages/de.js'),
  ru: () => require.async('../languages/ru.js'),
}
const storageKey = 'mbox.display.language.v1'
const listeners = new Set()
const defaultPack = { labels: {}, products: {} }
const productPages = new Set(['pages/home/index', 'pages/order/index', 'pages/account/index', 'pages/profile/index'])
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

function show(page) {
  if (!page || !page.setData) return
  page.dialogs = dialogs
  if ((page.data.uiLanguage || 'zh') === code) return
  const patch = { uiLanguage: code, uiLabels: pack.labels }
  if (productPages.has(page.route)) {
    patch.uiProducts = pack.products
    patch.uiNames = names
  }
  page.setData(patch)
  if (page.route === 'pages/order/index' && page.data.searchText) page.applyFilters()
  const bar = page.getTabBar && page.getTabBar()
  if (bar && bar.refresh) bar.refresh('/' + page.route)
  if (titles[page.route]) wx.setNavigationBarTitle({ title: text(titles[page.route]) })
}

async function activate(next, persist) {
  if (!options.some(option => option.code === next)) return
  const sequence = ++selectionSequence
  const nextPack = next === 'zh' ? defaultPack : await loaders[next]()
  if (sequence !== selectionSequence) return
  if (persist) wx.setStorageSync(storageKey, next)
  code = next
  pack = nextPack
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
module.exports = { options, current: () => code, text, show, restore, productName, subscribe, select: next => activate(next, true) }
