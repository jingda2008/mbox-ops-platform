import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

test('membership and consent actions override native half-width without overflowing action groups', async () => {
  for (const [root, extension] of [['miniprogram', 'wxss'], ['alipay-miniprogram', 'acss']]) {
    const cards = await read(`${root}/pages/profile-cards/index.${extension}`)
    const marketing = await read(`${root}/pages/profile-marketing/index.${extension}`)
    assert.match(cards, /\.member-cards-page \.cards-button\{width:100%;min-width:0\}/)
    assert.match(cards, /\.member-cards-page \.cards-actions \.cards-button\{width:auto;flex:1 1 160rpx\}/)
    assert.match(marketing, /\.contact-page \.contact-button\{width:100%;min-width:0\}/)
  }
})

const listFiles = async (directory) => {
  const entries = await readdir(new URL(`../${directory}/`, import.meta.url), { withFileTypes: true })
  const nested = await Promise.all(entries.map(async (entry) => {
    const relativePath = `${directory}/${entry.name}`
    return entry.isDirectory() ? listFiles(relativePath) : [relativePath]
  }))
  return nested.flat()
}

test('persistent customer actions occupy layout rows instead of covering scrollable content', async () => {
  const [orderView, orderStyle, detailView, detailStyle, termsView, termsStyle] = await Promise.all([
    read('miniprogram/pages/order/index.wxml'),
    read('miniprogram/pages/order/index.wxss'),
    read('miniprogram/pages/community-detail/index.wxml'),
    read('miniprogram/pages/community-detail/index.wxss'),
    read('miniprogram/pages/membership-terms/index.wxml'),
    read('miniprogram/pages/membership-terms/index.wxss'),
  ])

  assert.match(orderView, /class="order-scroll"[\s\S]*?class="order-scroll__content"[\s\S]*?<\/view>\s*<\/scroll-view>\s*<view wx:if="\{\{recommendationQuestionVisible/)
  assert.match(orderView, /<\/scroll-view>\s*<view wx:if="\{\{recommendationQuestionVisible[\s\S]*?class="cart-dock"/)
  assert.match(orderStyle, /\.order-page\s*\{[^}]*display:\s*flex;[^}]*height:\s*100vh;[^}]*overflow:\s*hidden;/)
  assert.match(orderStyle, /\.order-scroll\s*\{[^}]*height:\s*0;[^}]*flex:\s*1 1 auto;/)
  assert.match(orderStyle, /\.cart-dock\s*\{[^}]*position:\s*relative;/)
  assert.match(orderStyle, /Keep the native tab bar[\s\S]*?\.checkout-button\s*\{[^}]*width:\s*auto;[^}]*max-width:\s*100%;[^}]*justify-self:\s*stretch;/)

  assert.match(detailView, /class="detail-scroll"[\s\S]*?class="detail-scroll__content"[\s\S]*?<\/view>\s*<\/scroll-view>\s*<view class="detail-dock">/)
  assert.match(detailStyle, /\.detail-scroll\s*\{[^}]*height:\s*0;[^}]*flex:\s*1 1 auto;/)
  assert.match(detailStyle, /\.detail-dock\s*\{[^}]*position:\s*relative;/)

  assert.match(termsView, /class="terms-scroll"[\s\S]*?<\/view>\s*<\/scroll-view>\s*<view wx:if="\{\{terms && allowEnrollment && !membership\}\}" class="terms-dock">/)
  assert.match(termsStyle, /\.terms-scroll\s*\{[^}]*height:\s*0;[^}]*flex:\s*1 1 auto;/)
  assert.match(termsStyle, /\.terms-dock\s*\{[^}]*position:\s*relative;/)
})

test('tab pages do not double-count the native tab-bar safe area or force viewport width', async () => {
  const [appStyle, orderStyle, profileStyle] = await Promise.all([
    read('miniprogram/app.wxss'),
    read('miniprogram/pages/order/index.wxss'),
    read('miniprogram/pages/profile/index.wxss'),
  ])

  assert.match(appStyle, /\.home-page,[\s\S]*?\.profile-page\s*\{\s*padding-bottom:\s*48rpx;/)
  assert.doesNotMatch(orderStyle, /width:\s*100vw/)
  assert.match(orderStyle, /Tab pages already sit above WeChat's native tab bar[\s\S]*?\.checkout-confirm\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*100%;/)
  assert.match(profileStyle, /\.profile-page\s*\{[^}]*padding:\s*0 28rpx 48rpx;/)
  const profileView = await read('miniprogram/pages/profile/index.wxml')
  assert.match(profileView, /class="login-sheet-mask" style="bottom: {{\(customTabBarHeight \|\| 50\) \+ 1}}px"/)
  assert.match(profileView, /<scroll-view scroll-y class="login-sheet-scroll">/)
  assert.match(profileStyle, /\.login-sheet-scroll\s*\{[^}]*height:\s*100%;/)
  assert.doesNotMatch(profileView, /class="login-sheet__logo"/)
})

test('customer sheets scroll within the area above the custom navigation', async () => {
  const appStyle = await read('miniprogram/app.wxss')
  assert.match(appStyle, /\.tab-sheet-scroll\s*\{[^}]*height:\s*100%;/)
  assert.match(appStyle, /\.tab-sheet-frame\s*\{[^}]*min-height:\s*calc\(100vh - var\(--tab-clearance\)\)/)
  for (const [page, masks] of [
    ['home', ['performance-panel-mask', 'editorial-panel-mask', 'member-invite-mask']],
    ['community', ['community-member-mask']],
    ['order', ['recommend-question sheet-mask', 'payment-result sheet-mask']],
  ]) {
    const markup = await read(`miniprogram/pages/${page}/index.wxml`)
    for (const mask of masks) {
      const start = markup.indexOf(`class="${mask}"`)
      assert.ok(start >= 0, mask)
      const opening = markup.slice(start, markup.indexOf('>', start) + 1)
      assert.ok(opening.includes('--tab-clearance: {{(customTabBarHeight || 50) + 1}}px; bottom: var(--tab-clearance)'), mask)
      assert.match(markup.slice(start + opening.length), /^\s*<scroll-view scroll-y class="tab-sheet-scroll">\s*<view class="tab-sheet-frame/)
    }
  }
})

test('non-tab detail actions retain the physical device safe area and flexible narrow-screen buttons', async () => {
  const [detailStyle, termsStyle] = await Promise.all([
    read('miniprogram/pages/community-detail/index.wxss'),
    read('miniprogram/pages/membership-terms/index.wxss'),
  ])

  assert.match(detailStyle, /\.detail-dock\s*\{[^}]*env\(safe-area-inset-bottom\)/)
  assert.match(detailStyle, /\.detail-dock > button\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*46%;[^}]*white-space:\s*normal;/)
  assert.match(termsStyle, /\.terms-dock\s*\{[^}]*env\(safe-area-inset-bottom\)/)
})

test('only modal masks remain fixed across mini-program pages', async () => {
  const styleFiles = (await listFiles('miniprogram/pages')).filter((path) => path.endsWith('.wxss'))
  const fixedSelectors = []

  for (const path of styleFiles) {
    const style = await read(path)
    for (const match of style.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/position\s*:\s*fixed/.test(match[2])) {
        fixedSelectors.push(`${path}: ${match[1].replace(/\/\*[\s\S]*?\*\//g, '').trim()}`)
      }
    }
  }

  assert.deepEqual(fixedSelectors.sort(), [
    'miniprogram/pages/community-detail/index.wxss: .detail-member-mask',
    'miniprogram/pages/community/index.wxss: .community-member-mask',
    'miniprogram/pages/home/index.wxss: .editorial-panel-mask',
    'miniprogram/pages/home/index.wxss: .member-invite-mask',
    'miniprogram/pages/home/index.wxss: .performance-panel-mask',
    'miniprogram/pages/member-center/index.wxss: .member-code-preview-mask',
    'miniprogram/pages/order/index.wxss: .quantity-review-mask',
    'miniprogram/pages/order/index.wxss: .sheet-mask',
    'miniprogram/pages/profile/index.wxss: .login-sheet-mask',
    'miniprogram/pages/profile/index.wxss: .login-sheet-mask',
  ])
})
