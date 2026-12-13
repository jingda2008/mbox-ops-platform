import {allPages} from './miniprogram-routes.cjs'
import assert from 'node:assert/strict'
import { readFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { chromium } from 'playwright'

const root = resolve(import.meta.dirname, '..')
async function css(path, refined = true) {
  let content = await readFile(path, 'utf8')
  for (const match of [...content.matchAll(/@import\s+"([^"]+)";/g)]) {
    content = content.replace(match[0], !refined && match[1].includes('refined-journey') ? '' : await css(resolve(dirname(path), match[1]), refined))
  }
  return content
}
const widths = [320, 375, 390, 430]

test('native-like block buttons center their labels across dock and related text actions', async () => {
  const browser = await chromium.launch({headless:true})
  const cases = [
    ['community-detail','detail-dock','','免费报名'],
    ['community-detail','detail-dock','payment-button','提交报名并支付'],
    ['community-detail','detail-dock','cancel-button','退款与联系'],
    ['community-detail','detail-dock','','查询付款结果'],
    ['profile-cards','cards-actions','cards-button primary','提交申请'],
    ['profile-marketing','contact-page','contact-button stop','停止所有营销联系'],
    ['profile-preferences','preferences-page','save-button','保存偏好'],
    ['profile','benefit-foot','','领取权益'],
    ['profile','redemption-history__row','','取消兑换'],
    ['reservations','reservation-notification-row','','开启演出提醒'],
    ['privacy','privacy-contact-row','','更新活动联系信息'],
    ['order','checkout-upgrade__actions','checkout-upgrade__decline','保留原单，继续付款']
  ]
  try {
    const page = await browser.newPage()
    for (const [base,ext] of [['miniprogram','wxss'],['alipay-miniprogram','acss']]) {
      const app = await css(resolve(root,base,'app.'+ext))
      for (const [route,parent,cls,label] of cases) {
        const source = app + await css(resolve(root,base,'pages',route,'index.'+ext))
        for (const width of widths) for (const disabled of [false,true]) {
          await page.setViewportSize({width,height:740})
          const styles = scale(source,width).replace(/env\(safe-area-inset-bottom\)/g,'34px')
          // Deliberately emulate native block text placement, not HTML button's implicit centering.
          await page.setContent(`<style>${reset}button{display:block;line-height:1.5}${styles}</style><page><view class="page"><view class="${parent}">${parent==='detail-dock'?'<view><text>免费</text><text>剩余 300 位</text></view>':''}<button class="${cls}" ${disabled?'disabled':''}><span class="fixture-label">${label}</span></button></view></view></page>`)
          const button = await page.locator('button').boundingBox()
          const text = await page.locator('.fixture-label').boundingBox()
          assert.ok(Math.abs(button.y+button.height/2-text.y-text.height/2)<=1.5,base+'/'+route+'/'+label+' vertical center')
          assert.ok(text.x>=button.x-1 && text.x+text.width<=button.x+button.width+1,'label must fit button')
          assert.ok(button.height>=44,'touch target')
          assert.ok(button.x>=-1 && button.x+button.width<=width+1,'screen overflow')
          if(base==='miniprogram' && width===375 && route==='community-detail' && label==='免费报名' && !disabled) {
            const out=resolve(root,'artifacts/button-alignment-20260910')
            await mkdir(out,{recursive:true})
            await page.locator('.detail-dock').screenshot({path:resolve(out,'free-registration-css-fixture.png')})
          }
        }
      }
    }
  } finally {await browser.close()}
})

test('custom actions keep selection, warning, consent and isolated component semantics', async () => {
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    for (const [base,ext] of [['miniprogram','wxss'],['alipay-miniprogram','acss']]) {
      const app = await css(resolve(root,base,'app.'+ext))
      const phoneClass = base === 'miniprogram' ? 'wx-phone-button' : 'alipay-phone-button'
      for (const width of widths) {
        await page.setViewportSize({width,height:740})
        const styles = 'button{line-height:1.5}' + app + await css(resolve(root,base,'pages/profile-marketing/index.'+ext))
        await page.setContent(`<style>${reset}${scale(styles,width)}</style><page><view class="page contact-page"><button class="contact-button primary">同意所选联系渠道</button><button class="contact-button stop">停止所有营销联系</button><button class="contact-button" disabled>正在保存</button><button class="chip">未选择</button><button class="chip is-on">已选择</button><button class="wx-phone-button button-hover">授权手机号</button></view></page>`)
        await page.locator('.wx-phone-button').evaluate((n,cls)=>n.className=cls+' button-hover',phoneClass)
        inside(await geometry(page,'button'),width,base+' custom actions')
        assert.notEqual(await page.locator('.stop').evaluate(n=>getComputedStyle(n).backgroundColor),await page.locator('.primary').evaluate(n=>getComputedStyle(n).backgroundColor),'withdrawal must retain warning palette')
        const shades = await page.locator('.chip').evaluateAll(ns=>ns.map(n=>getComputedStyle(n).backgroundColor))
        assert.notEqual(shades[0],shades[1])
        assert.equal(await page.locator('.'+phoneClass).evaluate(n=>getComputedStyle(n).transform),'none')
        assert.equal(await page.locator('.'+phoneClass).evaluate(n=>getComputedStyle(n).opacity),'1')
        for (const [component,cls] of [['state-panel','state__action'],['member-identities','identity-retry']]) {
          const isolated = await css(resolve(root,base,'components',component,'index.'+ext))
          await page.setContent(`<style>${reset}${scale(isolated,width)}</style><button class="${cls}">暂时未读取，请点击重新尝试</button>`)
          inside(await geometry(page,'button'),width,base+'/'+component)
          assert.ok((await page.locator('button').boundingBox()).height>=44)
          assert.equal(await page.locator('button').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(241, 244, 237)')
        }
      }
    }
  } finally { await browser.close() }
})

test('order action hierarchy preserves readable states and press geometry on both platforms', async () => {
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    for (const [platform, sheet] of [['miniprogram','wxss'],['alipay-miniprogram','acss']]) {
      const styles = await css(resolve(root,platform,'app.'+sheet)) + await css(resolve(root,platform,'pages/order/index.'+sheet))
      for (const width of widths) {
        await page.setViewportSize({width,height:740})
        await page.setContent(`<style>${reset}${scale(styles,width)}</style><page><view class="page order-page"><view class="category-grid"><button class="category-chip">鲜果与冷食</button><button class="category-chip is-active">套餐组合</button></view><button class="primary-button">确认支付</button><button class="secondary-button">继续加购</button><button class="primary-button" disabled>订单确认中</button></view></page>`)
        const action = page.locator('.primary-button:not([disabled])')
        const initial = await action.boundingBox()
        const primary = await action.evaluate(n=>getComputedStyle(n).backgroundImage)
        assert.notEqual(primary,'none')
        assert.equal(await page.locator('.secondary-button').evaluate(n=>getComputedStyle(n).backgroundImage),'none')
        const appearance = await page.locator('.category-chip').evaluateAll(ns=>ns.map(n=>{
          const style=getComputedStyle(n)
          return [style.backgroundColor,style.color,style.fontWeight]
        }))
        assert.notDeepEqual(appearance[0],appearance[1],'selection stays identifiable')
        await action.evaluate(n=>n.classList.add('button-hover'))
        await page.waitForFunction(()=>Number(getComputedStyle(document.querySelector('.button-hover')).opacity)<1)
        assert.deepEqual(await action.boundingBox(),initial,'press must not shift content')
        assert.ok(Number(await action.evaluate(n=>getComputedStyle(n).opacity))<1)
        assert.notEqual(await page.locator('[disabled]').evaluate(n=>getComputedStyle(n).backgroundImage),primary,'busy action must not resemble enabled primary')
        inside(await geometry(page,'button'),width,'soft actions/'+platform+'/'+width)
      }
    }
  } finally { await browser.close() }
})

test('WeChat scanned catalogue omits the separate decision buttons', async () => {
  const template = await readFile(resolve(root,'miniprogram/pages/order/index.wxml'),'utf8')
  assert.doesNotMatch(template, /aria-label="选购帮助"|data-code="recommendation"|bindtap="openAllBundles"/)
})

test('category grid stays inside the screen and remains pinned while the menu scrolls', async () => {
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    const styles = await css(resolve(root,'miniprogram/app.wxss')) + await css(resolve(root,'miniprogram/pages/order/index.wxss'))
    for(const width of widths) for(const browse of [true,false]) {
      await page.setViewportSize({width,height:740})
      const labels=['全部','门票','套餐组合','11月限定鸡尾酒','经典鸡尾酒','威士忌','其他烈酒','鲜果与冷食','啤酒','软饮']
      const benefits = browse ? '' : '<button class="product-benefits">12项权益可用 ›</button>'
      await page.setContent(`<style>${reset}${scale(styles,width)} .order-scroll{overflow-y:auto}</style><page><view class="page order-page"><scroll-view class="order-scroll"><view class="order-scroll__content"><view style="height:180px">扫码提示或桌台信息</view><view class="menu-tools ${browse?'menu-tools--browse':''}"><view class="category-grid">${labels.map((x,i)=>'<button class="category-chip '+(!i?'is-active':'')+'">'+x+'</button>').join('')}</view><view class="menu-filter-line"><view class="search-box"><view class="menu-search-icon"></view><input placeholder="搜索菜品、门票或场次"><button class="menu-search-clear">清除</button></view><text class="menu-result-count">198 款</text>${benefits}</view></view><view class="category-options"><button class="subcategory-option is-active" aria-pressed="true"><text class="subcategory-option__label">全部</text></button><button class="subcategory-option" aria-pressed="false"><text class="subcategory-option__label">气泡类</text></button></view><view style="height:1800px">菜品列表</view></view></scroll-view></view></page>`)
      inside(await geometry(page,'button'),width,'category/'+width)
      const grid = await page.locator('.category-grid').boundingBox()
      const columns = await page.locator('.category-grid').evaluate(n=>getComputedStyle(n).gridTemplateColumns.split(' ').length)
      assert.equal(columns, 4, 'match the uploaded four-column category layout')
      for(const chip of await geometry(page,'.category-chip')) assert.ok(chip.height >= 44, 'category touch targets remain accessible')
      const caption = page.getByRole('button',{name:'鲜果与冷食'})
      assert.equal(await caption.evaluate(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return range.getClientRects().length
      }), 1, 'five-character category fits on one line')
      const detailButton = await page.getByRole('button',{name:'气泡类'}).boundingBox()
      const searchBox = await page.locator('.search-box').boundingBox()
      assert.ok(detailButton.height >= 44 && detailButton.y >= searchBox.y + searchBox.height, 'subcategory choices are directly available below search')
      assert.ok(detailButton.width < width / 2, 'short choices fit side by side')
      const chips = await page.locator('.subcategory-option__label').evaluateAll(labels => labels.map(label => {
        const style = getComputedStyle(label)
        return { background: style.backgroundColor, border: style.borderTopStyle, height: label.getBoundingClientRect().height }
      }))
      assert.ok(chips.every(chip => chip.border === 'solid' && chip.height <= detailButton.height))
      assert.notEqual(chips[0].background, chips[1].background, 'selected and available subcategories are visibly distinct')
      assert.equal(searchBox.height, 34)
      assert.ok((await page.locator('.search-box input').boundingBox()).height >= 44)
      assert.ok(searchBox.width > width / 2)
      const clear = await page.locator('.menu-search-clear').boundingBox()
      assert.ok(clear.width >= 44 && clear.height >= 44)
      assert.ok((await page.locator('.search-box input').boundingBox()).width >= 64)
      assert.equal((await page.locator('.menu-filter-line').boundingBox()).height, searchBox.height)
      if (!browse) {
        const link = await page.locator('.product-benefits').boundingBox()
        assert.ok(link.height >= 44 && link.x >= searchBox.x + searchBox.width)
      }
      const lastCategory = await page.getByRole('button', {name:'软饮', exact:true}).boundingBox()
      assert.ok(lastCategory.y > grid.y && lastCategory.y + lastCategory.height <= grid.y + grid.height + 1, 'last row fits inside the expanded category grid')
      assert.ok(searchBox.y >= lastCategory.y + lastCategory.height - 1, 'search sits below every category')
      await page.locator('.order-scroll').evaluate(n=>{n.scrollTop=450})
      const bar=await page.locator('.menu-tools').boundingBox()
      assert.ok(Math.abs(bar.y)<2,'category bar must stick to scroll viewport')
      if(width===375 && browse) {
        const directory=resolve(root,'artifacts/menu-navigation-20260910')
        await mkdir(directory,{recursive:true})
        await page.locator('.menu-tools').screenshot({path:resolve(directory,'category-css-fixture.png')})
      }
    }
  } finally { await browser.close() }
})

test('compact pre-scan strip fits narrow screens and preserves a reachable scan action', async () => {
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    const template = await readFile(resolve(root, 'miniprogram/pages/order/index.wxml'), 'utf8')
    const strip = template.match(/<view class="browse-intro browse-intro--compact">[\s\S]*?<language-picker[^>]*\/>\s*<\/view>/)[0]
      .replace(/<language-picker[^>]*\/>/, '<language-picker style="display:block;flex:none;width:94px"><button>Language</button></language-picker>')
    const styles = await css(resolve(root, 'miniprogram/app.wxss')) + await css(resolve(root, 'miniprogram/pages/order/index.wxss'))
    for (const width of [320,360,375,390,430]) {
      await page.setViewportSize({width,height:740})
      for (const typing of [false,true]) {
        let html = strip.replace(/<text wx:elif="\{\{menuLoadingMore\}\}".*?<\/text>/, '')
          .replaceAll('{{visibleProducts.length + visibleTickets.length}}','198')
          .replace('{{searchText}}',typing?'威士忌':'')
        if (typing) {
          html = html.replace(/<view wx:if="\{\{!searchText\}\}".*?<\/view>/,'')
            .replace(/<text wx:elif="\{\{browseCatalogLoaded.*?<\/text><\/text>/,'')
        } else {
          html = html.replace(/<button wx:if="\{\{searchText\}\}"[\s\S]*?<\/button>/,'')
        }
        await page.setContent('<style>'+reset+scale(styles,width)+'</style><page><view class="page order-page"><view class="order-scroll__content">'+html+'</view></view></page>')
        const bar = await page.locator('.browse-intro--compact').boundingBox()
        const input = page.locator('.search-box input')
        const scan = page.locator('.gate-button')
        const entry = await input.boundingBox()
        const action = await scan.boundingBox()
        const lang = await page.locator('language-picker').boundingBox()
        assert.ok(bar.height <= 52 && action.height >= 44 && entry.height >= 44)
        assert.ok(entry.width >= 64 && entry.x + entry.width < action.x && action.x + action.width <= lang.x, JSON.stringify({width,typing,entry,action,lang}))
        assert.ok(lang.x + lang.width <= bar.x+bar.width+1)
        assert.equal(await page.locator('.menu-result-count').count(),1)
        await input.click({trial:true,timeout:1000})
        await scan.click({trial:true,timeout:1000})
        if (typing) await page.locator('.menu-search-clear').click({trial:true,timeout:1000})
        await page.locator('language-picker button').click({trial:true,timeout:1000})
      }
    }
  } finally { await browser.close() }
})
const reset = 'html,body{margin:0}page,view,scroll-view{display:block}page{width:100%;min-height:100vh}button{box-sizing:border-box;border:0;font-family:inherit}textarea{resize:none;font-family:inherit}text{overflow-wrap:anywhere}'
const scale = (text, width) => text.replace(/(-?[\d.]+)rpx\b/g, (_, n) => `${Number(n) * width / 750}px`)

test('long member data, receipts and performance names stay inside their WeChat sections', async () => {
  const browser = await chromium.launch({ headless: true })
  const app = await css(resolve(root, 'miniprogram/app.wxss'))
  const cases = [
    ['profile', '.profile-member-card__identity text:last-child, .metric-value',
      '<view class="profile-member-card"><view class="profile-member-card__top"><image></image><view class="profile-member-card__identity"><text>金卡会员</text><text>M-BOX GOLD PREMIER MEMBER</text><text>MBX-10987654321098-MEMBER</text></view><button>会员中心 ›</button></view></view><view class="metric-card">' +
      ['积分', '优惠券', '成长值'].map(label => `<button class="metric-item"><text class="metric-icon">值</text><text class="metric-value">987654321</text><view class="metric-label-row"><text class="metric-label">${label}</text></view></button>`).join('') + '</view>'],
    ['member-center', '.member-card__identity text:last-child',
      '<view class="member-card"><view class="member-card__top"><image></image><view class="member-card__identity"><text>金卡会员</text><text>M-BOX GOLD PREMIER MEMBER</text><text>MBX-10987654321098-MEMBER</text></view><text class="member-card__brand">M-BOX</text></view></view>'],
    ['account', '.order-card__amount',
      '<view class="panel order-card"><view class="order-card__head"><view><text>第 18 轮点单 · 已完成</text></view><view class="order-card__amount"><text>¥1,234,567.89</text><text>已付款</text></view></view></view>'],
    ['order', '.tonight-lineup text:first-child',
      '<view class="table-strip"><view class="tonight-live"><button class="lineup-toggle"><text class="tonight-live__performer">M-BOX 海派现场乐团特邀乐手周年纪念现场</text><text class="tonight-live__date">12/06</text><text class="tonight-live__time">23:30–00:15</text><view class="tonight-live__chevron"></view></button><view class="order-language-live" style="width:88px">Language</view></view><view class="tonight-lineup"><view><text>M-BOX 海派现场乐团特邀乐手周年纪念现场</text><text>23:30–次日 00:15</text></view></view></view>'],
    ['reservations', '.reservation-party, .reservation-notification-row',
      '<view class="reservation-record"><view class="reservation-card"><view><view class="reservation-date"><text>2026 年 12 月 5 日 23:00</text><text class="reservation-party">12 人</text></view><text class="reservation-meta">陆家嘴景观区周年庆演出特别预约</text></view><view class="reservation-card__side"><text>待到店确认</text><button class="reservation-cancel">取消预约</button></view></view><view class="reservation-notification-row"><text>需要时，可只为这次预约申请一次演出变更提醒</text><button>开启提醒</button></view></view>'],
  ]
  try {
    const page = await browser.newPage()
    for (const [route, selector, markup] of cases) {
      const source = app + await css(resolve(root, 'miniprogram/pages', route, 'index.wxss'))
      for (const width of widths) {
        await page.setViewportSize({width, height:740})
        await page.setContent(`<style>${reset}${scale(source,width)}</style><page><view class="page ${route}-page">${markup}</view></page>`)
        for (const box of await geometry(page, selector)) {
          assert.ok(box.x >= 0 && box.right <= width + 1 && box.scroll <= box.client + 1, `${route} at ${width}px: ${JSON.stringify(box)}`)
        }
        assert.ok(await page.locator(selector).first().evaluate(n=>getComputedStyle(n).textOverflow!=='ellipsis'), `${route} must keep the full identifier or amount readable`)
        if (route === 'order') {
          for (const box of await geometry(page, '.tonight-live__date, .tonight-live__time, .order-language-live')) {
            assert.ok(box.x >= 0 && box.right <= width + 1 && box.scroll <= box.client + 1, `live summary at ${width}px: ${JSON.stringify(box)}`)
          }
          const header = await page.locator('.tonight-live').boundingBox()
          const toggle = await page.locator('.lineup-toggle').boundingBox()
          const performer = page.locator('.tonight-live__performer')
          assert.ok((await performer.boundingBox()).width >= 26, 'leave room for the performer before truncating long names')
          assert.equal(await performer.evaluate(node => getComputedStyle(node).whiteSpace), 'nowrap')
          assert.equal(header.height, 44, 'keep the performance summary on a single row')
          assert.ok(toggle.height >= 44, 'keep the entire summary tappable')
        }
        if (route === 'profile') {
          const boxes = await geometry(page,'.metric-item')
          assert.ok(Math.max(...boxes.map(box=>box.width))-Math.min(...boxes.map(box=>box.width))<=1)
        }
        if (route === 'account' && width <= 390) {
          const box = await page.locator(selector).boundingBox()
          assert.ok(box.width >= width/2, 'long amounts can take the full card line when stacked')
        }
        if (route === 'reservations') {
          const row = page.locator('.reservation-notification-row')
          const box = await row.boundingBox()
          assert.ok(box.height <= 125, 'the reminder must not reserve empty flex space')
          assert.ok((await row.locator('button').boundingBox()).height >= 44)
          assert.equal(await page.locator('.reservation-party').evaluate(n=>getComputedStyle(n).whiteSpace),'nowrap')
        }
      }
    }
  } finally { await browser.close() }
})

async function geometry(page, selector) {
  return page.locator(selector).evaluateAll(nodes => nodes.map(node => {
    const r = node.getBoundingClientRect(), s = getComputedStyle(node)
    return { x:r.x, right:r.right, height:r.height, width:r.width, lineHeight:parseFloat(s.lineHeight), scroll:node.scrollWidth, client:node.clientWidth }
  }))
}
function inside(boxes, width, label) {
  for (const b of boxes) {
    assert.ok(b.x >= -1 && b.right <= width + 1, `${label}: horizontal overflow ${JSON.stringify(b)}`)
    assert.ok(b.height >= 44 && b.width > 0, `${label}: unusable touch target ${JSON.stringify(b)}`)
    assert.ok(b.scroll <= b.client + 1, `${label}: clipped text ${JSON.stringify(b)}`)
    assert.ok(b.lineHeight < 35, `${label}: inherited fixed line height ${JSON.stringify(b)}`)
  }
}

test('all configured page style cascades preserve compact wrapping actions in normal and disabled states', async () => {
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    const routes = allPages(JSON.parse(await readFile(resolve(root, 'miniprogram/app.json'), 'utf8')))
    assert.equal(routes.length, 28)
    assert.ok(routes.includes('pages/profile-activities/index'))
    assert.ok(routes.includes('pages/table-tickets/index'))
    assert.ok(routes.includes('pages/channel-coupons/index'))
    assert.ok(!routes.includes('pages/channel-partner/index'))
    assert.ok(routes.includes('pages/profile-bottles/index'))
    assert.ok(routes.includes('pages/profile-bottle-detail/index'))
    const app = await css(resolve(root, 'miniprogram/app.wxss'))
    for (const route of routes) {
      const template = await readFile(resolve(root, `miniprogram/${route}.wxml`), 'utf8')
      const classes = template.match(/class="([^"]+)"/)[1]
      const styles = app + await css(resolve(root, `miniprogram/${route}.wxss`))
      for (const width of widths) {
        await page.setViewportSize({width,height:740})
        // CSS-cascade fixture, not a rendered full-page or real payment acceptance claim.
        await page.setContent(`<style>${reset}${scale(styles,width)}</style><page><view class="${classes}"><view class="panel"><button class="primary-button">确认并继续</button><button class="secondary-button">网络暂时未返回，查看订单并选择下一步操作</button><button class="danger-button" disabled>正在处理，请稍候</button></view></view></page>`)
        inside(await geometry(page, 'button'), width, `${route}/${width}`)
        assert.equal(await page.locator('.primary-button').evaluate(n=>getComputedStyle(n).borderRadius),'24px')
        assert.notEqual(await page.locator('.primary-button').evaluate(n=>getComputedStyle(n).backgroundImage),'none')
        assert.equal(await page.locator('.secondary-button').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(241, 244, 237)')
        assert.equal(await page.locator('[disabled]').evaluate(n=>getComputedStyle(n).opacity),'1','disabled labels remain legible')
      }
    }
  } finally { await browser.close() }
})

test('success, cancelled, pending and failed payment sheets retain readable actions on short screens', async () => {
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    const styles = await css(resolve(root, 'miniprogram/app.wxss')) + await css(resolve(root, 'miniprogram/pages/order/index.wxss'))
    for (const width of widths) for (const kind of ['success','cancelled','pending','failed']) {
      await page.setViewportSize({width,height:480})
      await page.setContent(`<style>${reset}${scale(styles,width)}</style><page><view class="page order-page"><view class="payment-result sheet-mask"><view class="payment-result__sheet"><button class="payment-result__close compact-text-action">关闭</button><view class="payment-result__mark payment-result__mark--${kind}">!</view><text class="payment-result__title">付款状态需要确认</text><text class="payment-result__copy">这是${kind}状态的界面测试，不代表真实付款。${'订单说明和网络返回提示较长时也应该可以完整阅读。'.repeat(5)}</text><view class="payment-result__actions"><button class="secondary-button">查看本桌账单和明细</button><button class="primary-button">继续付款或返回菜单</button></view></view></view></view></page>`)
      inside(await geometry(page, '.payment-result__actions button'),width,`${kind}/${width}`)
      const sheet = page.locator('.payment-result__sheet')
      await sheet.evaluate(node => { node.scrollTop = node.scrollHeight })
      assert.ok(await page.locator('.payment-result__actions button').last().isVisible())
      const last = await page.locator('.payment-result__actions button').last().boundingBox()
      assert.ok(last.y + last.height <= 481, `${kind}/${width}: footer unreachable`)
    }
  } finally { await browser.close() }
})

test('checkout actions and long monetary values fit without losing precision', async () => {
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    const styles = await css(resolve(root,'miniprogram/app.wxss')) + await css(resolve(root,'miniprogram/pages/order/index.wxss'))
    for (const width of widths) {
      await page.setViewportSize({width,height:600})
      await page.setContent(`<style>${reset}${scale(styles,width)}</style><page><view class="page order-page"><view class="checkout-confirm__footer"><button class="secondary-button checkout-confirm__footer-button">返回继续选择套餐内容</button><button class="primary-button checkout-confirm__footer-button">确认订单并付款</button></view></view></page>`)
      inside(await geometry(page,'button'),width,`checkout/${width}`)
    }
    const account = await css(resolve(root,'miniprogram/app.wxss')) + await css(resolve(root,'miniprogram/pages/account/index.wxss'))
    await page.setViewportSize({width:320,height:600})
    await page.setContent(`<style>${reset}${scale(account,320)}</style><page><view class="page"><view class="order-card panel"><view class="order-card__head"><view><text class="list-row__title">第二轮·付款异常需要核对订单状态</text></view><view class="order-card__amount"><text class="amount">¥123,456,789.00</text><text>上一笔结果仍待确认</text></view></view></view></view></page>`)
    const amount = await geometry(page,'.order-card__amount')
    assert.ok(amount[0].right <= 321 && amount[0].scroll <= amount[0].client+1)
    assert.equal(await page.locator('.amount').innerText(),'¥123,456,789.00')
  } finally { await browser.close() }
})

test('passive WeChat empty rows are compact while retry and loading states keep platform sizing', async () => {
  const wx = await css(resolve(root,'miniprogram/components/state-panel/index.wxss'))
  const ali = await css(resolve(root,'alipay-miniprogram/components/state-panel/index.acss'))
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    for (const width of widths) {
      await page.setViewportSize({width,height:740})
      const measure = async (style,kind) => {
        const passive = kind === 'quiet'
        await page.setContent(`<style>${reset}${scale(style,width)}</style><view class="state state--${kind}">${passive ? '' : '<view class="state__mark">!</view>'}<text class="state__title">暂无记录</text>${kind === 'error' ? '<button class="state__action">重试</button>' : ''}</view>`)
        return (await page.locator('.state').boundingBox()).height
      }
      assert.ok(await measure(wx,'quiet') < 44)
      for (const kind of ['error','loading']) assert.equal(await measure(wx,kind), await measure(ali,kind))
    }
  } finally { await browser.close() }
})

test('capture before/after component fixtures with explicit non-native evidence labels', async () => {
  const out = resolve(root,'artifacts/refined-layout-20260910')
  await mkdir(out,{recursive:true})
  const browser=await chromium.launch({headless:true})
  try {
    const page=await browser.newPage({viewport:{width:375,height:700},deviceScaleFactor:2})
    for(const refined of [false,true]) {
      const styles=await css(resolve(root,'miniprogram/app.wxss'),refined)+await css(resolve(root,'miniprogram/pages/service/index.wxss'),refined)
      await page.setContent(`<style>${reset}${scale(styles,375)}</style><page><view class="page service-page"><view class="service-head"><text class="eyebrow">W01 · 桌台服务</text><text class="service-title">需要我们做什么？</text><text class="service-copy">常用需求一点即达，已提交的相同需求无需重复发送。</text></view><view class="service-grid">${['加水','正在通知','补充杯具','点单协助','买单协助','呼叫服务人员'].map((name,i)=>`<button class="service-option" ${i===1?'disabled':''}><text class="service-mark">${name[0]}</text><text class="service-item__name">${name}</text></button>`).join('')}</view><view class="custom-panel"><text class="list-row__title">其他需要</text><textarea placeholder="例如：需要两杯温水、想调整上桌节奏"></textarea><button class="primary-button">发送服务需求</button></view><view class="warning">组件布局测试 · 非微信原生截图 · 未发送服务或调用支付</view></view></page>`)
      await page.screenshot({path:resolve(out,`service-${refined?'after':'before'}.png`),fullPage:true})
    }
  } finally {await browser.close()}
})

test('scheduled menu cards keep pictures, taste tags, price and selling hours separate on narrow screens',async()=>{
 const browser=await chromium.launch({headless:true})
 try{
  const page=await browser.newPage()
  for(const [platform,ext] of [['miniprogram','wxss'],['alipay-miniprogram','acss']]){
   const styles=await css(resolve(root,platform,'app.'+ext))+await css(resolve(root,platform,'pages/order/index.'+ext))
   for(const width of widths){
    await page.setViewportSize({width,height:860})
    const cards=['12:00–18:00','18:00–次日02:00','2026-11-10至2026-11-20 周五、周六 20:00–次日01:00'].map(time=>`<view class="product-row is-scheduled"><view class="product-media"><view class="product-media__placeholder"><text>M-BOX</text></view></view><view class="product-main"><text class="product-kind">经典鸡尾酒</text><text class="product-name">龙舌兰日出</text><view class="product-tastes"><text>酸度 2/5</text><text>甜度 2/5</text></view><text class="product-copy">龙舌兰 橙汁 红石榴</text></view><view class="product-action"><view class="product-action__meta"><text class="product-price">¥98.00</text><text class="product-availability">供应时间</text><text class="product-availability-copy">${time}</text></view></view></view>`).join('')
    await page.setContent(`<style>${reset}${scale(styles,width)}</style><page><view class="page order-page"><text>销售时段卡片布局验证 · 非原生小程序截图</text><view class="product-list product-list--browse">${cards}</view></view></page>`)
    for(const card of await page.locator('.product-row').all()){
     const main=await card.locator('.product-main').boundingBox(),action=await card.locator('.product-action').boundingBox(),bounds=await card.boundingBox()
     assert.ok(action.y>=main.y+main.height-1,'price must not overlap taste or description')
     const time=await card.locator('.product-availability-copy').boundingBox()
     assert.ok(time.y+time.height<=bounds.y+bounds.height+1,'selling time must remain inside card')
     if(platform==='miniprogram'){
       const label=await card.locator('.product-availability').boundingBox()
       if(await card.locator('.product-availability-copy').innerText()==='12:00–18:00'){
         assert.ok(Math.abs(time.y-label.y)<1 && time.x>=label.x+label.width, 'afternoon tea hours share a row at '+width)
       }else if(time.y>label.y+1){
         assert.ok(Math.abs(time.x-label.x)<1, 'long hours wrap flush with the label')
       }
     }
     assert.equal(await card.locator('.product-media').evaluate(n=>getComputedStyle(n).opacity),'1')
    }
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    if(platform==='miniprogram'){
      await page.locator('.product-list').evaluate(list=>list.classList.remove('product-list--browse'))
      const tea=page.locator('.product-row').first()
      const label=await tea.locator('.product-availability').boundingBox()
      const hours=await tea.locator('.product-availability-copy').boundingBox()
      assert.ok(Math.abs(hours.y-label.y)<1 && hours.x>=label.x+label.width, 'after scan at '+width)
      await page.locator('.product-list').evaluate(list=>list.classList.add('product-list--browse'))
    }
    if(platform==='miniprogram'&&width===390){const out=resolve(root,'artifacts/selling-time-20261108');await mkdir(out,{recursive:true});await page.screenshot({path:resolve(out,'scheduled-menu-layout.png'),fullPage:true})}
   }
  }
 }finally{await browser.close()}
})

test('promotion claim and wallet ordering actions remain prominent and reachable on small screens', async () => {
  const out=resolve(root,'artifacts/channel-wallet-20261126');await mkdir(out,{recursive:true})
  const browser=await chromium.launch({headless:true})
  const offer={title:'餐后再坐一会儿',offerText:'圣培露气泡水 1 份',claimedCount:0,unavailable:null,sourceLabel:'周边合作商户',minimumText:'¥0.00',productText:'全部商品参与',claimTimeText:'2026-11-26 10:00 至 2026-11-30 23:59',timeText:'2026-11-26 10:00 至 2026-11-30 23:59',perCustomerClaims:1,perVisitUses:1}
  const item={id:'demo',title:offer.title,offerText:offer.offerText,stateText:'待使用',sourceLabel:offer.sourceLabel,productText:offer.productText,validText:offer.timeText,canUse:true}
  const context={offer,item,channelCoupons:[item],channelStale:false,busy:false,loading:false,pendingClaim:false,notice:'',selectedClaimId:''}
  const evaluate=expression=>Function(...Object.keys(context),'return ('+expression+')')(...Object.values(context))
  const render=source=>source.replace(/<template\b[^>]*\/>/g,'').replace(/<(button|text) wx:if="{{(.*?)}}"([\s\S]*?)<\/\1>/g,(all,tag,condition)=>evaluate(condition)?all:'').replace(/{{(.*?)}}/g,(_,expression)=>String(evaluate(expression)??'')).replace(/\s(?:wx:[\w-]+|disabled|loading)="[^"]*"/g,'')
  try {
    const page=await browser.newPage()
    for(const route of ['channel-coupons','profile-coupons']){
      const wxml=await readFile(resolve(root,'miniprogram/pages',route,'index.wxml'),'utf8')
      const start=wxml.indexOf(route==='channel-coupons'?'<view wx:if="{{offer && !selectedClaimId}}"':'<view wx:for="{{channelCoupons}}"')
      const end=route==='channel-coupons'?wxml.indexOf('</view>',start)+7:wxml.indexOf('    <view wx:if="{{channelError',start)
      assert.ok(start>=0 && end>start)
      const styles=await css(resolve(root,'miniprogram/app.wxss'))+await css(resolve(root,'miniprogram/pages',route,'index.wxss'))
      for(const width of [320,390,430]){
        await page.setViewportSize({width,height:740})
        await page.setContent(`<style>${reset}${scale(styles,width)}</style><page><view class="page ${route==='channel-coupons'?'channel-page':'coupons-page'}"><text style="display:block;font-size:12px;margin:12px 0">演示数据 · 浏览器样式验证</text>${render(wxml.slice(start,end))}</view></page>`)
        const button=page.getByRole('button',{name:route==='channel-coupons'?'立即领取优惠券':'去点单使用',exact:true}),box=await button.boundingBox()
        assert.ok(box.height>=48 && box.y+box.height<=740,route+' action visible without scrolling')
        assert.ok(box.width>=width-80 && box.x>=0 && box.x+box.width<=width+1,route+' full width within screen')
        assert.equal(await button.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(40, 81, 61)')
        assert.equal(await button.evaluate(el=>getComputedStyle(el).color),'rgb(255, 255, 255)')
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
        await button.click({trial:true})
        await page.screenshot({path:resolve(out,route+'-'+width+'.png'),fullPage:true})
      }
    }
  } finally {await browser.close()}
})

test('the cart keeps the subtotal, sync status and checkout action readable on narrow screens', async () => {
  const styles = await css(resolve(root, 'miniprogram/app.wxss')) + await css(resolve(root, 'miniprogram/pages/order/index.wxss'))
  const source = await readFile(resolve(root, 'miniprogram/pages/order/index.wxml'), 'utf8')
  const dock = source.slice(source.indexOf('class="cart-summary"'), source.indexOf('<view wx:if="{{checkoutConfirmVisible}}"'))
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    for (const width of [320, 360, 375, 390, 430]) {
      await page.setViewportSize({width, height:568})
      for (const [status, label] of [['', '去结账'], ['订单核对中', '查看原订单'], ['正在同步同桌选择', '去结账'], ['连接待确认，点上方提示重试', '去结账']]) {
        const markup = dock.replace(/{{cartTotalCompact}}/g, '¥12,345.67')
          .replace(/{{cartCount}}/g, '12')
          .replace(/ disabled="[^"]+"/g, '')
          .replace('class="checkout-button"', status && status !== '订单核对中' ? 'class="checkout-button" disabled' : 'class="checkout-button"')
          .replace(/<text wx:if="[^"]+">\{\{checkoutLocked \? '订单核对中'.*?\}\}<\/text>/, status ? '<text>'+status+'</text>' : '')
          .replace(/{{checkoutLocked \? '查看原订单'.*?}}/, label)
        await page.setContent('<style>'+reset+scale(styles,width)+'</style><page><view class="page order-page"><view class="cart-dock"><view '+markup+'</view></page>')
        const copy = page.locator('.cart-overview__copy')
        assert.equal(await copy.locator('text').count(), status ? 2 : 1)
        assert.equal(await page.locator('.cart-overview__badge').innerText(), '12')
        if (status) assert.equal(await copy.locator(':scope > text').innerText(), status)
        const subtotal = copy.locator('.cart-overview__amount > text')
        assert.equal(await copy.locator('.cart-overview__label').count(), 0)
        assert.equal(await subtotal.innerText(), '¥12,345.67')
        assert.equal(await subtotal.evaluate(el => getComputedStyle(el).fontSize), '15px')
        const button = await page.locator('.checkout-button').boundingBox()
        const badge = await page.locator('.cart-overview__badge').boundingBox()
        const cart = await page.locator('.cart-overview__mark').boundingBox()
        assert.ok(cart.x + cart.width < (await copy.boundingBox()).x)
        assert.ok(Math.abs(cart.x + cart.width/2 - badge.x - badge.width/2) < 1)
        assert.ok(Math.abs(cart.y + cart.height/2 - badge.y - badge.height/2) < 1)
        assert.ok(badge.width < cart.width && badge.height < cart.height)
        assert.equal(await page.locator('.checkout-button').innerText(), label)
        const summary = await page.locator('.cart-summary').boundingBox()
        const overview = await page.locator('.cart-overview').boundingBox()
        assert.ok(summary.x >= 7 && Math.abs(summary.x * 2 + summary.width - width) < 1)
        assert.equal(button.width, 96)
        assert.ok(button.height >= 44 && button.x + button.width <= width - 10)
        assert.ok(overview.height >= 44 && overview.x < 20 && overview.width >= width - 140)
        assert.ok(overview.x + overview.width <= button.x - 4)
        assert.ok(Math.abs(overview.y + overview.height/2 - button.y - button.height/2) <= 1)
        const arrow = await copy.locator('.cart-overview__chevron').boundingBox()
        const price = await subtotal.boundingBox()
        assert.ok(arrow && arrow.x >= price.x + price.width && arrow.x <= price.x + price.width + 12)
        assert.ok(arrow.x + arrow.width <= overview.x + overview.width)
        assert.ok(Math.abs(cart.y + cart.height/2 - overview.y - overview.height/2) < 1)
        if (!status && width >= 375) assert.ok((await page.locator('.cart-dock').boundingBox()).height <= 55)
        for (const element of await copy.locator('text').all()) {
          const box = await element.boundingBox()
          assert.ok(box && box.height >= 14 && box.x + box.width <= button.x)
          assert.ok(await element.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1))
        }
      }
    }
  } finally { await browser.close() }
})

test('WeChat menu keeps the full add target when the disc is smaller, pressed or disabled', async () => {
  const styles = await css(resolve(root, 'miniprogram/app.wxss')) + await css(resolve(root, 'miniprogram/pages/order/index.wxss'))
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    const action = '<view class="product-action"><view class="product-action__meta"><text class="product-price">¥98.00</text>' +
      '</view><view class="product-controls"><button class="product-add-action"><view class="product-add-face"></view></button></view></view>'
    for (const width of widths) {
      await page.setViewportSize({width,height:740})
      await page.setContent('<style>'+reset+scale(styles,width)+'</style><page><view class="page order-page">' +
        '<view class="product-list"><view class="product-row">'+action+'</view></view></view></page>')
      const button = page.locator('.product-add-action')
      const bounds = await button.boundingBox()
      const face = await page.locator('.product-add-face').boundingBox()
      assert.deepEqual([bounds.width,bounds.height,face.width,face.height],[44,44,34,34])
      assert.deepEqual([face.x - bounds.x,face.y - bounds.y],[5,5])
      const price = await page.locator('.product-price').boundingBox()
      assert.ok(price.x+price.width <= bounds.x && bounds.x+44 <= width)
      // A tap just outside the painted circle still belongs to the same product.
      await button.evaluate(el => {
        el.addEventListener('click', () => { el.dataset.taps = String(Number(el.dataset.taps || 0)+1) })
      })
      for (const x of [2,22,42]) await page.mouse.click(bounds.x+x,bounds.y+22)
      assert.equal(await button.getAttribute('data-taps'),'3')
      await button.evaluate(el => el.classList.add('button-hover'))
      const disc = page.locator('.product-add-face')
      await disc.evaluate(async el => { await Promise.all(el.getAnimations().map(animation => animation.finished)) })
      assert.deepEqual(await button.boundingBox(),bounds)
      assert.ok((await disc.boundingBox()).width < 34)
      await page.emulateMedia({reducedMotion:'reduce'})
      assert.equal((await disc.boundingBox()).width,34)
      await page.emulateMedia({reducedMotion:'no-preference'})
      await button.evaluate(el => { el.disabled=true; el.classList.remove('button-hover') })
      await page.mouse.click(bounds.x+22,bounds.y+22)
      assert.equal(await button.getAttribute('data-taps'),'3')
      assert.deepEqual(await button.boundingBox(),bounds)
    }
  } finally { await browser.close() }
})

test('selected menu cards keep both buttons, table count and price readable at narrow widths', async () => {
  const styles = await css(resolve(root, 'miniprogram/app.wxss')) + await css(resolve(root, 'miniprogram/pages/order/index.wxss'))
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    const card = (price,count,choice) => '<view class="product-row"><view></view><view></view>' +
      '<view class="product-action product-action--selected"><view class="product-action__meta"><text class="product-price">'+price+'</text></view>' +
      '<view class="product-controls"><button class="product-minus-action"><view class="product-minus-face"></view></button>' +
      '<text class="product-count">'+count+'</text>' +
      (choice?'<button class="product-choice-action">'+choice+'</button>':'<button class="product-add-action"><view class="product-add-face"></view></button>') +
      '</view></view></view>'
    const locales = await Promise.all(['en','de','fr','ja','ko','ru'].map(async code => {
      const source = await readFile(resolve(root,'miniprogram/languages',code,'index.js'),'utf8')
      return runInNewContext(source+'\nmodule.exports.labels', {module:{}})
    }))
    const sample = card('¥98.00',2) + card('¥2388.00',20,'选规格') + card('¥10000.00',20) +
      locales.map(labels => card('¥666.00',1,labels['选规格'])).join('') +
      card('¥1288.00',12,'Variante wählen') + card('¥98.00',20,'Choisir les options')
    for (const width of widths) {
      await page.setViewportSize({width,height:1024})
      await page.setContent('<style>'+reset+scale(styles,width)+'</style><page><view class="page order-page"><view class="order-scroll__content">'+
        '<view class="product-list">'+sample+'</view></view></view></page>')
      for (const row of await page.locator('.product-row').all()) {
        const metrics = await row.evaluate(el => {
          const rect = selector => el.querySelector(selector).getBoundingClientRect().toJSON()
          return {box:el.getBoundingClientRect().toJSON(),price:rect('.product-price'),minus:rect('.product-minus-action'),
            disc:rect('.product-minus-face'),label:rect('.product-count'),plus:rect('button:last-child'),
            add:el.querySelector('.product-add-face') && rect('.product-add-face'),
            overflow:el.scrollWidth>el.clientWidth+1,priceLine:parseFloat(getComputedStyle(el.querySelector('.product-price')).lineHeight)}
        })
        const {box,price,minus,disc,label,plus,overflow,priceLine}=metrics
        const info=JSON.stringify({width,...metrics})
        assert.ok(!overflow && box.left>=0 && box.right<=width+1 && minus.left>=box.left && plus.right<=box.right,info)
        assert.deepEqual([minus.width,minus.height,disc.width,disc.height],[44,44,34,34])
        const centerY = rect => rect.top + rect.height / 2
        assert.equal(label.height,34,info)
        for (const rect of [minus,disc,plus]) assert.ok(Math.abs(centerY(rect)-centerY(label))<1,info)
        if (metrics.add) {
          assert.deepEqual([metrics.add.width,metrics.add.height,plus.width,plus.height],[34,34,44,44])
          assert.ok(Math.abs(centerY(metrics.add)-centerY(label))<1,info)
          assert.ok(Math.abs((label.left-disc.right)-(metrics.add.left-label.right))<1,info)
        }
        assert.ok(plus.width>=44 && plus.height>=44 && minus.right<=label.left && label.right<=plus.left,info)
        assert.ok(price.height<=priceLine+1 && (price.right<=minus.left || price.bottom<=minus.top),info)
      }
    }
  } finally { await browser.close() }
})

test('menu, recommendation and detail cards lead with names while keeping prices and actions readable', async () => {
  const styles = await css(resolve(root, 'miniprogram/app.wxss')) + await css(resolve(root, 'miniprogram/pages/order/index.wxss'))
  const browser = await chromium.launch({headless:true})
  try {
    const page = await browser.newPage()
    const markup = [
      '<view class="product-list product-list--browse"><view class="product-row"><view class="product-media"></view>',
      '<view class="product-main"><text class="product-name">双瓶格兰威特套餐</text>',
      '<text class="product-copy">芙丝矿泉水×6 · 柿种米果×1 · 水果拼盘×1 · 格兰威特12×2</text></view>',
      '<view class="product-action"><view class="product-action__meta"><text class="product-price">¥2388.00</text><text class="product-availability">可点</text></view></view></view></view>',
      '<view class="recommend-card"><view class="recommend-body"><text class="recommend-name">龙舌兰日出</text>',
      '<text class="recommend-reason">龙舌兰 橙汁 红石榴</text><view class="recommend-foot"><view><text class="recommend-price">¥98.00</text></view>',
      '<view class="recommend-actions"><button class="recommend-reject">不合适</button><button class="recommend-select">加入购物车</button></view></view></view></view>',
      '<text class="product-detail-name">威士忌酸</text><view class="product-detail-footer"><view><text>¥98.00</text></view><button>加入购物车</button></view>'
    ].join('')
    for (const width of widths) {
      await page.setViewportSize({width,height:1024})
      await page.setContent('<style>'+reset+scale(styles,width)+'</style><page><view class="page order-page"><view class="order-scroll__content">'+markup+'</view></view></page>')
      const metrics = selector => page.locator(selector).evaluate(el => {
        const style = getComputedStyle(el)
        const bounds = el.getBoundingClientRect()
        return {size:parseFloat(style.fontSize),weight:Number(style.fontWeight),lines:bounds.height / parseFloat(style.lineHeight),x:bounds.x,y:bounds.y,right:bounds.right}
      })
      for (const [title,amount] of [['.product-name','.product-price'],['.recommend-name','.recommend-price'],['.product-detail-name','.product-detail-footer text:last-child']]) {
        const name = await metrics(title)
        const price = await metrics(amount)
        assert.ok(name.size > price.size && name.weight > price.weight && price.size >= 14)
        assert.ok(price.right <= width && price.x >= 0)
      }
      const description = await metrics('.product-copy')
      assert.ok(description.lines > 1 && description.lines < 2.1, 'show up to two lines of bundle contents')
      const price = await metrics('.product-price')
      const status = await metrics('.product-availability')
      assert.ok(price.right < status.x && Math.abs(price.y - status.y) < 5, 'short availability labels share a row with the price')
      for (const button of await geometry(page,'button')) assert.ok(button.height >= 44)
      inside(await geometry(page,'button'),width,'recommendation and details at '+width)
      assert.ok(await page.locator('.recommend-card').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    }
  } finally { await browser.close() }
})

test('WeChat scan and selected performance time stay legible on dark surfaces', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const base = 'miniprogram'
    const ext = 'wxss'
    const app = await css(resolve(root, base, 'app.' + ext))
    const order = await css(resolve(root, base, 'pages/order/index.' + ext))
    const reservation = await css(resolve(root, base, 'pages/reservations/index.' + ext))
    for (const width of [320, 360, 375, 390]) {
      await page.setViewportSize({ width, height: 740 })
      await page.setContent(`<style>${reset}${scale(app + order + reservation, width)}</style>
        <page>
          <view class="page order-page">
            <view class="browse-intro browse-intro--compact">
              <button class="primary-button gate-button">到店扫码点单</button>
            </view>
          </view>
          <view class="page reservations-page">
            <view class="show-row show-row--mini">
              <button class="show-chip is-selected"><text>现场演出</text><text>20:00 – 21:00</text></button>
              <button class="show-chip"><text>晚场</text><text>21:00 – 22:00</text></button>
            </view>
          </view>
        </page>`)
      const result = await page.evaluate(() => {
        const scan = getComputedStyle(document.querySelector('.gate-button'))
        const selected = getComputedStyle(document.querySelector('.is-selected text:last-child'))
        return {
          scan: scan.backgroundColor,
          time: selected.color,
          fits: [...document.querySelectorAll('button')].every(button => {
            const rect = button.getBoundingClientRect()
            return rect.left >= 0 && rect.right <= innerWidth + 1 && rect.height >= 44
          }),
        }
      })
      assert.deepEqual(result, { scan: 'rgb(245, 238, 229)', time: 'rgb(255, 244, 217)', fits: true }, base + ' ' + width)
    }
  } finally { await browser.close() }
})
