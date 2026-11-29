import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { chromium } from 'playwright'
const root = resolve(import.meta.dirname, '..')
async function css(file) {
  let source = await readFile(file, 'utf8')
  for (const match of [...source.matchAll(/@import\s+"([^"]+)";/g)]) source = source.replace(match[0], await css(resolve(dirname(file), match[1])))
  return source
}
test('phone authorization belongs to the checkout invitation and ticket form, never the menu entry', async () => {
  const view = path => readFile(resolve(root, 'miniprogram', path, 'index.wxml'), 'utf8')
  const order=await view('pages/order')
  const outsideInvite=order.replace(/<view wx:if="\{\{checkoutMemberInviteVisible\}\}"[\s\S]*?(?=<view wx:if="\{\{paymentResult\}\}")/,'')
  assert.doesNotMatch(outsideInvite,/open-type="getPhoneNumber"|menu-phone-entry/)
  assert.match(order,/open-type="getPhoneNumber" bindgetphonenumber="joinFromCheckout"/)
  assert.doesNotMatch(await view('custom-tab-bar'), /open-type="getPhoneNumber"/)
  const ticket = await view('pages/table-tickets')
  assert.match(ticket, /member && phone/)
  assert.match(ticket, /open-type="getPhoneNumber" bindgetphonenumber="authorize"/)
})

test('checkout membership invitation has reachable choices above the custom tab bar', async () => {
  const source=await readFile(resolve(root,'miniprogram/pages/order/index.wxml'),'utf8')
  const start=source.indexOf('  <view wx:if="{{checkoutMemberInviteVisible}}"')
  const template=source.slice(start,source.indexOf('  <view wx:if="{{paymentResult}}"',start))
  assert.ok(template.includes('bottom: {{(customTabBarHeight || 50) + 1}}px'))
  const markup=template.replace('{{(customTabBarHeight || 50) + 1}}', '85').replaceAll('disabled="{{checkoutEnrollBusy}}"','')
  assert.ok(markup.includes('加入会员，本单预计可得 {{invitePoints}} 积分'))
  assert.ok(markup.includes('到账后可抵'))
  assert.doesNotMatch(source.slice(source.indexOf('  <view wx:if="{{checkoutConfirmVisible}}"'),start), /预计可得|到账后可抵/)
  assert.doesNotMatch(markup, /1积分＝1元/)
  const style=await css(resolve(root,'miniprogram/app.wxss'))+await css(resolve(root,'miniprogram/pages/order/index.wxss'))
  const browser=await chromium.launch({headless:true})
  try {
    const page=await browser.newPage()
    for(const [width,height] of [[320,568],[375,667],[430,932],[720,360]]) for (const secondary of ['先下单','先看菜品']) {
      await page.setViewportSize({width,height})
      await page.setContent(`<style>html,body{margin:0}view{display:block}button{box-sizing:border-box}text{overflow-wrap:anywhere}${style.replace(/(-?[\d.]+)rpx\b/g,(_,n)=>`${Number(n)*width/750}px`)}</style><view class="page order-page">${markup.replace("{{inviteSource === 'checkout' ? '先下单' : '先看菜品'}}",secondary)}</view><div style="position:fixed;bottom:0;left:0;right:0;height:85px;z-index:9999;background:white">custom navigation layer</div>`)
      for(const name of ['授权手机号并加入',secondary]) {
        const button=page.getByRole('button',{name,exact:true});await button.scrollIntoViewIfNeeded();const box=await button.boundingBox()
        assert.ok(box.height>=44&&box.x>=0&&box.x+box.width<=width+1&&box.y>=0&&box.y+box.height<=height-85);await button.click({trial:true})
      }
    }
  } finally {await browser.close()}
})

test('custom navigation keeps its buttons above the iPhone home indicator under global border-box styles', async()=>{
  const style=await readFile(resolve(root,'miniprogram/custom-tab-bar/index.wxss'),'utf8')
  const browser=await chromium.launch({headless:true})
  try {
    const page=await browser.newPage()
    for(const width of [320,375,430,720]) {
      await page.setViewportSize({width,height:667})
      await page.setContent(`<style>html,body{margin:0}view,text,button{box-sizing:border-box}${style}</style><view class="tab-bar" style="padding-bottom:34px">${['首页','预约','点单','超嗨','我的'].map(name=>`<button class="tab-item"><text>${name}</text></button>`).join('')}</view>`)
      const bar=await page.locator('.tab-bar').boundingBox();assert.equal(bar.height,85)
      for(const button of await page.getByRole('button').all()) {const box=await button.boundingBox();assert.ok(box.height>=44&&box.y+box.height<=667-34);await button.click({trial:true})}
    }
  } finally {await browser.close()}
})

test('member cards keep growth difference and next tier action fully visible on narrow screens', async () => {
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    for (const route of ['profile','member-center']) {
      const prefix = route === 'profile' ? 'profile-member-card' : 'member-card'
      const source = await readFile(resolve(root,`miniprogram/pages/${route}/index.wxml`),'utf8')
      const start = source.indexOf(`<view class="${prefix}__progress">`)
      const end = route === 'profile' ? source.indexOf('<button wx:else class="identity-card"',start) : source.indexOf('    <view wx:if="{{tierBenefitsVisible}}"',start)
      assert.ok(start >= 0 && end > start)
      const block = source.slice(start,end)
        .replace(/\{\{membership.cardGrowthText\}\}/g,'成长值 680 / 10,000')
        .replace(/\{\{membership.cardDifferenceText\}\}/g,'距银卡还差 9,320 成长值')
        .replace(/\{\{membership.cardProgressPercent\}\}/g,'7')
        .replace(/\{\{membership.cardCurrentTierText\}\}/g,'普卡')
        .replace(/\{\{membership.cardNextTierText\}\}/g,'银卡')
        .replace(/\{\{membership.cardBenefitText\}\}/g,'查看银卡权益 ›')
      const style=await css(resolve(root,'miniprogram/app.wxss'))+await css(resolve(root,`miniprogram/pages/${route}/index.wxss`))
      for (const width of [320,375,430]) {
        await page.setViewportSize({width,height:667})
        await page.setContent(`<style>html,body{margin:0}view{display:block}button{box-sizing:border-box}text{overflow-wrap:anywhere}${style.replace(/(-?[\d.]+)rpx\b/g,(_,n)=>`${Number(n)*width/750}px`)}</style><view class="page ${route==='profile'?'profile-page':'member-center-page'}"><view class="${prefix}">${block}</view>`)
        assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth+1))
        const card = await page.locator('.'+prefix).boundingBox()
        for (const text of await page.locator(`.${prefix}__progress-copy text`).all()) {
          const box=await text.boundingBox()
          assert.ok(box.x>=card.x&&box.x+box.width<=card.x+card.width+1)
          assert.ok(box.y>=card.y&&box.y+box.height<=card.y+card.height+1)
          assert.ok(await text.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'no clipped progress text')
        }
        const button=page.getByRole('button',{name:'查看银卡权益 ›'})
        assert.ok((await button.boundingBox()).height>=44)
        await button.click({trial:true})
      }
    }
  } finally {await browser.close()}
})

test('profile enrollment card fills the column and keeps its text visible on narrow screens', async () => {
  const template = await readFile(resolve(root,'miniprogram/pages/profile/index.wxml'),'utf8')
  const card = template.match(/<button wx:else class="identity-card"[\s\S]*?<\/button>/)?.[0]
  assert.ok(card?.includes('bindtap="focusJoinInvitation"'))
  const styles = await css(resolve(root,'miniprogram/app.wxss')) + await css(resolve(root,'miniprogram/pages/profile/index.wxss'))
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    for (const width of [320,375,430]) {
      await page.setViewportSize({width,height:667})
      const pixels = styles.replace(/(-?[\d.]+)rpx\b/g, (_, n) => Number(n) * width / 750 + 'px')
      await page.setContent('<style>body{margin:0}view{display:block}button:not([size=mini]){width:184px}' + pixels + '</style><view class="page profile-page">' + card + '</view>')
      const button = page.locator('.identity-card')
      assert.ok((await button.boundingBox()).width >= width - 36)
      for (const selector of ['.identity-name','.identity-sub']) {
        assert.ok(await button.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      }
      await button.click({trial:true})
    }
  } finally { await browser.close() }
})
