const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '../miniprogram')
const codes = ['en', 'ja', 'ko', 'fr', 'de', 'ru']
const packs = Object.fromEntries(codes.map(code => {
  const source = fs.readFileSync(path.join(root, 'languages', code, 'index.js'), 'utf8')
  return [code, vm.runInNewContext(source + '\nmodule.exports', { module: {} })]
}))
const fries = '42a847f2-36fc-4f63-952e-7cf7d93f245b'

test('every language covers the guest catalogue, including distinct winter and glass variants', () => {
  const canonical = Object.keys(packs.en.products).sort()
  assert.ok(canonical.length >= 195)
  for (const pack of Object.values(packs)) {
    assert.deepEqual(Object.keys(pack.products).sort(), canonical)
    for (const id of canonical) {
      const [source, translated] = pack.products[id]
      assert.equal(source, packs.en.products[id][0])
      assert.ok(translated.trim())
      if (source.endsWith('（单杯）')) {
        const bottle = Object.values(pack.products).find(([name]) => name === source.slice(0, -4))
        if (bottle) assert.notEqual(translated, bottle[1])
      }
    }
    const variants = Object.values(pack.products).filter(([name]) => name.startsWith('冬恋蜜柚'))
    assert.equal(variants.length, 2)
    assert.notEqual(variants[0][1], variants[1][1])
  }
})

test('menu, cart and history render a translation only for a matching product snapshot', () => {
  const view = vm.runInNewContext(fs.readFileSync(path.join(root, 'utils/language-view.wxs'), 'utf8') + '\nmodule.exports', { module: {} })
  for (const { products, labels } of Object.values(packs)) {
    const translated = products[fries][1]
    const names = { 炸薯条: translated }
    assert.equal(view.product(products, names, labels, { productId: fries, name: '炸薯条' }), translated)
    assert.equal(view.product(products, names, labels, { productId: fries, name: '新菜' }), '新菜')
    assert.equal(view.product(products, names, labels, { productId: 'new-id', name: '炸薯条' }), '炸薯条')
    assert.equal(view.product(products, names, labels, { name: '炸薯条' }), translated)
    assert.equal(view.parts(products, names, labels, [{ productId: fries, name: '炸薯条', quantity: 2 }], ''), translated + ' ×2')
  }
})

test('manual selection supersedes a pending restore and preserves the table and cart', async () => {
  let completeRestore
  const store = new Map([['mbox.display.language.v1', 'ja']])
  const page = { route: 'pages/order/index', data: { cart: [{ productId: fries, quantity: 2 }], table: 'T1' }, setData(patch) { Object.assign(this.data, patch) } }
  const cart = page.data.cart
  const module = { exports: {} }
  const load = () => ({ 'pages/order/index': '今晚点单' })
  load.async = spec => spec.includes('/ja/') ? new Promise(resolve => { completeRestore = resolve }) : Promise.resolve(packs.fr)
  vm.runInNewContext(fs.readFileSync(path.join(root, 'utils/language.js'), 'utf8'), {
    module, require: load, getCurrentPages: () => [page], wx: {
      getStorageSync: key => store.get(key), setStorageSync: (key, value) => store.set(key, value),
      getAppBaseInfo: () => ({ language: 'en_US' }), setNavigationBarTitle() {},
    },
  })
  const language = module.exports
  const restoring = language.restore()
  await language.select('fr')
  completeRestore(packs.ja)
  await restoring
  assert.equal(language.current(), 'fr')
  assert.equal(store.get('mbox.display.language.v1'), 'fr')
  assert.equal(page.data.uiNames['炸薯条'], 'Frites')
  assert.equal(page.data.cart, cart)
  assert.equal(page.data.table, 'T1')
  await language.select('zh')
  assert.equal(language.productName(fries, '炸薯条'), '炸薯条')
  assert.equal(page.data.uiLanguage, 'zh')
})

test('home and promotion receive their visible translations and retain late-arriving content', async () => {
  const readModule = name => vm.runInNewContext(
    fs.readFileSync(path.join(root, 'utils', name + '.js'), 'utf8') + '\nmodule.exports', { module: {} })
  const store = new Map()
  const home = { route: 'pages/home/index', data: { brandStoryCard: { title: '从1999开始' } }, setData(patch) { Object.assign(this.data, patch) } }
  const calls = []
  let failOnce = true
  const load = spec => readModule(spec.slice(2))
  load.async = async spec => {
    calls.push(spec)
    if (failOnce) { failOnce = false; throw new Error('test network failure') }
    const code = spec.split('/').at(-2)
    assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'app.json'))).subPackages.some(p => p.root === 'languages/' + code))
    return packs[code]
  }
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(root, 'utils/language.js'), 'utf8'), {
    module, require: load, getCurrentPages: () => [home], wx: {
      setStorageSync: (key, value) => store.set(key, value), setNavigationBarTitle() {},
    },
  })
  const lang = module.exports
  await assert.rejects(lang.select('en'), /network failure/)
  assert.equal(lang.current(), 'zh')
  assert.equal(store.size, 0)
  await Promise.all([lang.select('en'), lang.select('en')])
  assert.equal(calls.length, 2)
  assert.equal(home.data.uiLabels['今晚，刚刚好'], packs.en.labels['今晚，刚刚好'])
  assert.equal(home.data.uiLabels['从1999开始'], packs.en.labels['从1999开始'])
  assert.equal(home.data.uiProducts, undefined)
  const dynamic = { editorialCards: [{ title: '我的优惠券' }] }
  home.setData(lang.homePatch(home.data, dynamic))
  assert.equal(home.data.uiLabels['我的优惠券'], packs.en.labels['我的优惠券'])
  assert.equal(lang.homePatch(home.data, dynamic), dynamic)
  const popup = { title: '今晚菜单', products: [{ id: fries, name: '炸薯条' }, { name: '橙汁' }] }
  const subset = lang.popupPatch('en', popup)
  assert.equal(subset.uiLabels[popup.title], packs.en.labels[popup.title])
  assert.deepEqual(Object.keys(subset.uiProducts), [fries])
  assert.equal(subset.uiProducts[fries][1], 'French fries')
  assert.equal(subset.uiNames['橙汁'], 'Orange juice')
  await lang.select('fr')
  assert.equal(home.data.uiLabels['我的优惠券'], packs.fr.labels['我的优惠券'])
  assert.equal(lang.popupPatch('fr', popup).uiProducts[fries][1], 'Frites')
  await lang.select('en')
  assert.equal(calls.length, 3)
  await lang.select('zh')
  assert.equal(lang.popupPatch('zh', popup).uiLabels, null)
})

test('six languages render the current recipe, both taste scores and staff copy on the list and detail', async () => {
  const menu = [{productId:'joy',description:'伏特加 草莓 桂花 橙皮 柠檬'},
    {productId:'new',description:'朗姆、奶油，牛奶'}, {productId:'unlisted',description:'尚未配置的新配料'}]
  const page = {route:'pages/order/index',data:{products:menu},setData(patch){Object.assign(this.data,patch)}}
  const mod = {exports:{}}, load = () => ({})
  load.async = spec => Promise.resolve(packs[spec.split('/').at(-2)])
  vm.runInNewContext(fs.readFileSync(path.join(root,'utils/language.js'),'utf8'),{
    module:mod,require:load,getCurrentPages:()=>[page],wx:{setStorageSync(){},setNavigationBarTitle(){}}
  })
  for (const code of codes) {
    await mod.exports.select(code)
    const words = packs[code].ingredients, labels = page.data.uiLabels
    assert.equal(page.data.uiMenuDescriptions.joy,['伏特加','草莓','桂花','橙皮','柠檬'].map(k=>words[k]).join(' · '))
    assert.equal(page.data.uiMenuDescriptions.new,[words['朗姆'],words['奶油'],words['牛奶']].join(' · '))
    assert.equal(page.data.uiMenuDescriptions.unlisted,undefined)
    for(const label of ['酸度','甜度']) for(let score=0;score<=5;score++) assert.equal(labels[label+' '+score+'/5'],labels[label]+' '+score+'/5')
    assert.equal(mod.exports.menuDescriptions([{...menu[0],descriptionTranslations:{[code]:'Staff translation'}}]).joy,'Staff translation')
  }
  await mod.exports.select('zh')
  assert.equal(Object.keys(page.data.uiMenuDescriptions).length,0)
  const view=fs.readFileSync(path.join(root,'pages/order/localized.wxml'),'utf8')
  assert.equal(view.split('uiMenuDescriptions[item.productId]').length-1,2)
  assert.ok(view.includes('uiMenuDescriptions[detailProduct.productId]'))
})

test('localized menu cards preserve the choice ratio and amount in each language', () => {
  const view = vm.runInNewContext(fs.readFileSync(path.join(root, 'utils/language-view.wxs'), 'utf8') + '\nmodule.exports', {module:{}})
  const page = fs.readFileSync(path.join(root, 'pages/order/localized.wxml'), 'utf8')
  for (const field of ['choice','comparison']) {
    assert.equal(page.split('i.fill(i.label(uiLabels[item.bundleCard.' + field + ']').length - 1, 2)
  }
  for (const [code, {labels}] of Object.entries(packs)) {
    for (const key of ['饮品 %1 选 %2','%1 选 %2']) {
      const text = view.fill(labels[key], 5, 2)
      assert.doesNotMatch(text, /[%选]/)
      assert.deepEqual(text.match(/\d+/g), ['ko','ja'].includes(code) ? ['5','2'] : ['2','5'], code)
    }
    for (const key of ['单点 %1 起','单点合计 %1']) {
      const text = view.fill(labels[key], '¥1,280.50')
      assert.ok(text.includes('¥1,280.50') && !text.includes('%'), code)
    }
  }
})

test('bundle savings, next-day hours and new menu names survive all six translations', () => {
  const view = vm.runInNewContext(fs.readFileSync(path.join(root, 'utils/language-view.wxs'), 'utf8') + '\nmodule.exports', { module: {} })
  for (const [code, { products, labels }] of Object.entries(packs)) {
    for (const key of ['组合省', '至少省', '次日', '任选', '还需选', '饮品五选二']) {
      assert.ok(labels[key]?.trim(), code + ' ' + key)
    }
    for (const prefix of ['组合省', '至少省']) {
      const amount = '¥1,258.50'
      assert.equal(view.savings(prefix + ' ' + amount, labels['组合省'], labels['至少省']), labels[prefix] + ' ' + amount)
    }
    assert.equal(view.hours('18:00–次日02:00', labels['次日']), '18:00–' + labels['次日'] + ' 02:00')
    assert.equal(view.hours('12:00–18:00', labels['次日']), '12:00–18:00')
    const names = new Map(Object.values(products))
    for (const name of ['下午茶套餐', '雪崽', '苹果茶', '橙汁', '柚子茶', '拿铁', '美式咖啡', '打包盒', '辅料']) {
      assert.ok(names.get(name)?.trim(), code + ' ' + name)
    }
  }
})
