const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '../miniprogram')
const codes = ['en', 'ja', 'ko', 'fr', 'de', 'ru']
const packs = Object.fromEntries(codes.map(code => {
  const source = fs.readFileSync(path.join(root, 'languages', code + '.js'), 'utf8')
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
  load.async = spec => spec.includes('/ja.') ? new Promise(resolve => { completeRestore = resolve }) : Promise.resolve(packs.fr)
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
