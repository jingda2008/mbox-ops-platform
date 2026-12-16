import {allPages} from './miniprogram-routes.cjs'
import { loadMiniModule as loadActualDateModule } from './load-miniprogram-test-module.mjs'
const actualMiniFormat = loadActualDateModule(new URL('../miniprogram/utils/format.js', import.meta.url))
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

const menuSource = await read('miniprogram/pages/order/menu-catalog.js')
const searchSource = await read('miniprogram/pages/order/menu-search.js')
const catalog = loadActualDateModule(new URL('../miniprogram/pages/order/menu-catalog.js', import.meta.url), {
  '../../config/index': {getRuntimeConfig:()=>({apiBaseUrl:'https://menu.example.test'})},
})
const search = loadActualDateModule(new URL('../miniprogram/pages/order/menu-search.js', import.meta.url))

test('WeChat bundle cards describe actual choices and distinguish minimum prices from exact totals', async () => {
  const view = vm.runInNewContext(await read('miniprogram/utils/language-view.wxs') + '\nmodule.exports', {module:{}})
  const tea = {name:'饮品五选二',selectionCount:2,options:Array.from({length:5}, () => ({available:true}))}
  const item = {productKind:'bundle',amountMinor:8600,available:true,separateAmountFromMinor:18400,savingsFromMinor:9800}
  const menu = (groups, changes = {}) => catalog.menuProducts([{...item,bundleChoiceGroups:groups,...changes}])[0]
  const choice = ({bundleCard:card}) => view.fill(card.choice, card.total, card.count)
  const comparison = product => view.fill(product.bundleCard.comparison, product.separatePriceText)
  const product = menu([tea])
  assert.equal(choice(product), '饮品 5 选 2')
  assert.equal(comparison(product), '单点 ¥184 起')
  assert.equal(product.savingsText, '至少省 ¥98')
  assert.equal(product.bundleCard.price, '¥86')
  assert.equal(product.priceText, '¥86.00')
  assert.equal(menu([tea], {savingsFromMinor:9900}).discountVisible, false)
  assert.equal(choice(menu([{...tea,name:'任选一款',selectionCount:3,options:tea.options.slice(1)}])), '4 选 3')
  const sold = {...tea,options:tea.options.map((_,i) => ({available:i>0}))}
  assert.equal(choice(menu([sold])), '饮品 4 选 2')
  assert.equal(choice(menu([sold], {available:false,availabilityStatus:'scheduled'})), '饮品 5 选 2')
  for (const groups of [[tea,tea],[{...tea,selectionCount:6}],[{...tea,options:[]}]]) {
    assert.equal(choice(menu(groups)), '套餐组合 · 需选款')
  }
  const fixed = menu([], {amountMinor:8650,separateAmountMinor:18400,savingsAmountMinor:9750})
  assert.equal(choice(fixed), '套餐组合 · 固定搭配')
  assert.equal(comparison(fixed), '单点合计 ¥184')
  assert.equal(fixed.bundleCard.price, '¥86.50')
  assert.equal(fixed.savingsText, '组合省 ¥97.50')
  assert.equal(menu([], {productKind:'single'}).bundleCard, undefined)
})

test('customer navigation promotes familiar choices without mutating custom or operational categories', async () => {
  for (const platform of ['miniprogram', 'alipay-miniprogram']) {
    const source = await read(`${platform}/pages/order/index.js`)
    const legacyStart = source.indexOf('const LEGACY_MENU_CATEGORY_HIERARCHY =')
    const legacyEnd = source.indexOf('\nconst ', legacyStart + 1)
    const start = source.indexOf('function categoryText(')
    const end = source.indexOf('function publicServiceName(', start)
    const { identity, state } = platform === 'miniprogram'
      ? {identity: catalog.menuCategoryIdentity, state: catalog.menuCategoryState}
      : vm.runInNewContext(source.slice(legacyStart, legacyEnd) + '\n' + source.slice(start, end)
      + ';({identity:menuCategoryIdentity,state:menuCategoryState})')
    const products = [
      { productId:'a', categoryCode:'cocktail', categoryName:'鸡尾酒', categoryParentCode:'drinks', categoryParentName:'酒水' },
      { productId:'b', categoryCode:'snack', categoryName:'小食', categoryParentCode:'food', categoryParentName:'鲜果与冷食' },
      { productId:'c', categoryCode:'non_alcoholic', categoryName:'无酒精', categoryParentCode:'drinks', categoryParentName:'酒水' },
      { productId:'d', categoryCode:'wine', categoryName:'联名红酒', categoryParentCode:'collaboration', categoryParentName:'联名专区' },
      { productId:'e', categoryCode:'new_code', categoryName:'新分类' },
      { productId:'f', productKind:'bundle', categoryCode:'cocktail', available:false },
    ]
    const before = JSON.stringify(products)
    const expectedNames = platform === 'miniprogram'
      ? ['酒水','鲜果与冷食','酒水','联名专区','新分类','套餐组合']
      : ['鸡尾酒','小食与果盘','无酒精饮品','联名专区','新分类','套餐组合']
    assert.deepEqual(Array.from(products, p => identity(p).topName), expectedNames)
    const browse = state(products,'all','all',false)
    const scanned = state(products,'all','all',true)
    assert.equal(JSON.stringify(browse.categories), JSON.stringify(scanned.categories))
    assert.equal(products.filter(p => identity(p).topCode === 'bundles').length, 1, 'unavailable bundles remain in catalogue')
    const recommendation = state(products,'recommendation','all',true)
    assert.equal(recommendation.selectedCategory,'recommendation')
    assert.ok((platform === 'miniprogram' ? recommendation.categories : recommendation.categoryPreview).every(Boolean), 'helper state must not inject an undefined category')
    assert.equal(state(products,'obsolete','missing',true).selectedCategory,'all')
    assert.equal(JSON.stringify(products),before, 'display grouping must not mutate product IDs, status, or backend category')
    const productStart = source.indexOf('function salesTimeText(')
    const productEnd = source.indexOf('function serviceSummaryView(', productStart)
    const views = platform === 'miniprogram'
      ? {products:catalog.menuProducts, recommend:vm.runInNewContext(
        source.slice(source.indexOf('function menuRecommendations('),source.indexOf('function serviceSummaryView(')) + ';menuRecommendations', {money:String})}
      : vm.runInNewContext(source.slice(productStart,productEnd) + ';({products:menuProducts,recommend:menuRecommendations})', {
      menuAvailability:()=>({text:'可下单',detail:''}), bundleValuePresentation:()=>({}), customerCategoryName:p=>p.categoryName,
      getRuntimeConfig:()=>({apiBaseUrl:'https://menu.example.test'}), publicImageUrl:x=>x, money:x=>String(x),
    })
    const presented = views.products([{productId:'fixed',productKind:'bundle',available:true,bundleChoiceGroups:[]},
      {productId:'choice',productKind:'bundle',available:true,bundleChoiceGroups:[{name:'鸡尾酒',selectionCount:2,options:[]}]}])
    assert.equal(presented.find(p=>p.productId==='fixed').selectionActionText,'加入购物车')
    assert.equal(presented.find(p=>p.productId==='choice').selectionActionText,'选款并加入')
    const tasted = views.products([{productId:'taste',tasteProfile:{acidity:0,sweetness:5}},
      {productId:'unrated',tasteProfile:{acidity:null,sweetness:null}},
      {productId:'invalid',tasteProfile:{acidity:9,sweetness:'4'}}])
    assert.deepEqual(Array.from(tasted.find(p=>p.productId==='taste').tasteLabels),['酸度 0/5','甜度 5/5'])
    assert.equal(tasted.find(p=>p.productId==='unrated').tasteLabels.length,0)
    assert.equal(tasted.find(p=>p.productId==='invalid').tasteLabels.length,0)
    assert.equal(views.recommend([{productId:'choice'}],presented)[0].selectionActionText,'选款并加入')
    assert.equal(state(products,'bundles','all',true).selectedCategory,'bundles')
  }
})

test('Alipay bundle shortcut clears the previous search', async () => {
  const source = await read('alipay-miniprogram/pages/order/index.js')
  const methodStart = source.indexOf('  openAllBundles() {')
  const methodEnd = source.indexOf('  },',methodStart) + '  },'.length
  const page = vm.runInNewContext('({' + source.slice(methodStart,methodEnd) + '})')
  const data = {searchText:'不匹配搜索',searchExpanded:true}
  page.setData = (patch,done) => { Object.assign(data,patch); done() }
  page.selectCategory = event => { data.selectedCategory=event.currentTarget.dataset.code }
  page.openAllBundles()
  assert.equal(data.searchText,'')
  assert.equal(data.selectedCategory,'bundles')
})

test('WeChat configured food parent and snack child share one category and filter without losing products', async () => {
  const source = await read('miniprogram/pages/order/index.js')
  const {menuCategoryIdentity:identity, menuCategoryState:state} = catalog
  const filterStart = source.indexOf('  applyFilters(onVisible) {')
  const filterEnd = source.indexOf('  ensureInitialRecommendations(', filterStart)
  const page = vm.runInNewContext('({' + source.slice(filterStart, filterEnd) + '})', {...search})
  const products = [
    {productId:'fruit-platter',name:'果盘',categoryCode:'food',categoryName:'鲜果与冷食',categorySortOrder:4,topCategorySortOrder:4},
    {productId:'snack',name:'小食',categoryCode:'snack',categoryName:'小食',categoryParentCode:'food',categoryParentName:'鲜果与冷食',categorySortOrder:30,topCategorySortOrder:4},
  ]
  const original = JSON.stringify(products)
  for (const connected of [false,true]) {
    const result = state(products,'food','all',connected)
    assert.deepEqual(Array.from(result.categories,c=>[c.code,c.name]),[['all','全部'],['food','鲜果与冷食']])
    assert.deepEqual(Array.from(result.subcategories,c=>[c.code,c.name]),[['all','全部'],['snack','小食']])
    page.data = {...result,products,searchText:''}
    page.setData = patch => Object.assign(page.data,patch)
    page.applyFilters()
    assert.deepEqual(Array.from(page.data.visibleProducts,p=>p.productId),['fruit-platter','snack'])
    page.data.selectedSubcategory='snack';page.applyFilters()
    assert.deepEqual(Array.from(page.data.visibleProducts,p=>p.productId),['snack'])
    assert.equal(state(products,'food_menu','snack',connected).selectedCategory,'all')
  }
  assert.equal(JSON.stringify(products),original)
  assert.equal(identity({categoryCode:'beer',categoryName:'啤酒'}).topCode,'beer','configured top-level name is authoritative')
  assert.equal(identity({categoryCode:'fruit',categoryName:'艾雷岛烟熏泥煤威士忌',categoryParentCode:'weishiji',categoryParentName:'威士忌'}).topCode,'weishiji')
  assert.equal(identity({categoryCode:'snack'}).topName,'小食与果盘','missing configuration retains legacy fallback')
  assert.equal(identity({categoryCode:'snack',categoryName:'snack'}).topName,'小食与果盘')
})

test('bundle catalogue remains exhaustive and separate from scanned recommendations', async () => {
  for (const platform of ['miniprogram', 'alipay-miniprogram']) {
    const source = await read(`${platform}/pages/order/index.js`)
    const start = source.indexOf('function categoryText(')
    const end = source.indexOf('function publicServiceName(', start)
    const { identity, state } = platform === 'miniprogram'
      ? {identity: catalog.menuCategoryIdentity, state: catalog.menuCategoryState}
      : vm.runInNewContext(source.slice(start, end) +
      ';({identity:menuCategoryIdentity,state:menuCategoryState})', { LEGACY_MENU_CATEGORY_HIERARCHY: {} })
    const products = Array.from({length: 8}, (_, i) => ({
      productId: 'bundle-' + i, productKind: 'bundle',
      categoryCode: i % 2 ? 'wine' : 'cocktail', categoryName: '不同后台分类',
    }))
    if (platform === 'miniprogram') {
      assert.deepEqual(Array.from(products, p => identity(p).topCode), products.map(p => p.categoryCode))
    } else {
      assert.equal(products.filter(p => identity(p).topCode === 'bundles').length, 8)
    }
    const category = state(products, 'bundles', 'all')
    assert.equal(category.selectedCategory, 'bundles')
    assert.equal(category.categories.find(c => c.code === 'bundles').name, '套餐组合')
    assert.equal(category.categories.filter(c => c.code === 'bundles').length, 1)
    assert.equal(category.categories.some(c => c.code === 'recommendation'), false)
    const more = products.concat(Array.from({length:12},(_,i)=>({productKind:'single',categoryCode:'c'+i,categoryName:'分类'+i})))
    const connected = state(more,'c11','all',true)
    assert.equal(connected.categories.some(c => c.code === 'recommendation'), false)
    assert.equal(state(more,'recommendation','all',true).selectedCategory,'recommendation')
    if (platform === 'miniprogram') {
      for (const seated of [false, true]) {
        const menu = state(more, 'c11', 'all', seated)
        assert.equal(menu.categories.length, 16)
        assert.equal(menu.selectedCategory, 'c11')
      }
    } else {
      assert.equal(connected.categoryPreview.length, 7)
      assert.ok(connected.categoryPreview.some(c => c.code === 'c11'))
    }
    assert.equal(state(more,'recommendation','all',false).selectedCategory,'all')
    assert.match(source, /menuRecommendations\(result.recommendations, this.data.products\)\.slice\(0, 3\)/)
    const ext = platform === 'miniprogram' ? 'wxml' : 'axml'
    const template = await read(`${platform}/pages/order/index.${ext}`)
    if (platform === 'miniprogram') {
      assert.doesNotMatch(template, /browse-menu__heading|价格透明|categoryPreview|toggleCategories/)
      assert.match(template, /aria-label="到店扫码点单" bindtap="scanTable">[\s\S]*?<text>扫码点单<\/text>/)
      assert.equal((template.match(/<view class="category-grid">\s*<button wx:for="{{categories}}"[^>]*bindtap="selectCategory"/g) || []).length, 2)
      assert.doesNotMatch(template, /toggleMenuSearch|searchExpanded/)
      assert.equal((template.match(/confirm-type="search" bindinput="onSearchInput"/g) || []).length, 2)
      assert.equal((template.match(/<button wx:if="{{searchText}}" class="menu-search-clear"/g) || []).length, 2)
    }
    const scanned = template.indexOf('<block ' + (platform === 'miniprogram' ? 'wx' : 'a') + ':else>')
    const recommendation = platform === 'miniprogram' ? 'bindtap="onRecommend"' : '<text>不知道怎么选？</text>'
    assert.ok(template.indexOf(recommendation) > scanned)
    assert.doesNotMatch(template.slice(0, scanned), /recommend-entry/)
    const profile = await read(`${platform}/pages/profile/index.${ext}`)
    assert.doesNotMatch(profile, /我的夜晚|class="profile-hero"/)
  }
})

for(const platform of ['miniprogram','alipay-miniprogram'])test(`${platform}: stopped admissions preserve payment facts but block new registration`,async()=>{
  const source=await read(`${platform}/pages/community-detail/index.js`)
  const start=source.indexOf('function viewActivity(raw)'),end=source.indexOf('function viewRegistration(raw)',start)
  assert.ok(start>=0&&end>start)
  const view=vm.runInNewContext(`(${source.slice(start,end).trim()})`,{
    packageView:x=>x,list:x=>Array.isArray(x)?x:[],publicImageUrl:x=>x,KIND_NAMES:{},dateTime:x=>x,money:x=>String(x),paymentText:()=>'',publicText:(_x,fallback)=>fallback,
  })
  const original={publicId:'stopped',feeAmountMinor:2000,remainingCapacity:5,safety:{policyVersion:'s1'},refundPolicy:{policyVersion:'r1'},availablePaymentChoices:['full'],availablePaymentMethods:['jsapi','alipay_jsapi'],paymentAvailability:'available'}
  assert.equal(view(original).registrationBlocked,false)
  const stopped=view({...original,registrationClosedAt:'2026-09-10T00:00:00Z',registrationStatus:'payment_pending'})
  assert.equal(stopped.registrationBlocked,true)
  assert.equal(stopped.availabilityText,'已停止新报名')
  assert.match(stopped.paymentBlockedText,/已停止新报名/)
  assert.equal(stopped.registrationStatus,'payment_pending')
  assert.equal(stopped.paymentAvailability,'available')
  assert.equal(stopped.feeAmountMinor,2000)
})

test('home offers an explicit opt-in membership invitation', async () => {
  const [homeView, homeLogic, configSource] = await Promise.all([
    read('miniprogram/pages/home/index.wxml'),
    read('miniprogram/pages/home/index.js'),
    read('miniprogram/config/index.js'),
  ])

  assert.match(homeView, /欢迎加入 M-BOX/)
  assert.doesNotMatch(homeView, /了解权益并阅读条款/)
  assert.match(homeView, /我已阅读并同意/)
  assert.match(homeView, /\{\{membershipTerms\.title\}\}/)
  assert.doesNotMatch(homeView, /《隐私政策》/)
  assert.match(homeView, /catchtap="showMembershipTerms"/)
  assert.doesNotMatch(homeView, /catchtap="openPrivacy"/)
  assert.match(homeView, /checked="\{\{membershipInviteAgreed\}\}"/)
  assert.match(homeView, /membership-inline-card/)
  assert.match(homeView, /bindtap="openMembershipInvite"/)
  assert.match(homeView, /可先浏览首页和菜单，参与超嗨活动时再加入/)
  assert.match(homeView, /暂不加入/)
  assert.match(homeView, />授权手机号并加入<\/button>/)
  assert.match(homeView, /wx:if="\{\{membershipInviteAgreed\}\}"[^>]*class="membership-action-primary wx-phone-button"[^>]*open-type="getPhoneNumber"/)
  assert.doesNotMatch(homeView, /checked="\{\{true\}\}"/)
  assert.match(homeLogic, /membershipInviteAgreed: false/)
  assert.match(homeLogic, /onMembershipInviteAgreementChange/)
  assert.match(homeLogic, /openMembershipInvite\(\)/)
  assert.match(homeLogic, /membershipInviteVisible: false/)
  assert.doesNotMatch(homeLogic, /membershipInvitePresented/)
  assert.match(homeLogic, /cooldownHours \* 60 \* 60 \* 1000/)
  assert.match(configSource, /membershipInviteCooldownHours:\s*24/)
})

test('both direct entry pages have a language control identifiable before translation', async () => {
  const app = JSON.parse(await read('miniprogram/app.json'))
  assert.ok(app.tabBar.list.some(tab => tab.pagePath === 'pages/order/index'))
  const picker = await read('miniprogram/components/language-picker/index.wxml')
  assert.match(picker, /<text>Language\{\{busy/)
  assert.match(picker, /range-key="name"/)
  for (const route of allPages(app)) {
    const view = await read('miniprogram/' + route + '.wxml')
    if (route === 'pages/order/index') {
      const translated = await read('miniprogram/pages/order/localized.wxml')
      for (const orderView of [view, translated]) {
        assert.match(orderView, /class="order-language-loading"[^>]*>\s*<language-picker/)
        assert.match(orderView, /class="browse-intro browse-intro--compact"[\s\S]*?<language-picker/)
        assert.match(orderView, /class="order-language-live"><language-picker/)
      }
    } else {
      assert.equal((view.match(/<language-picker\b/g) || []).length, route === 'pages/home/index' ? 1 : 0)
    }
    if (route === 'pages/home/index') {
      assert.doesNotMatch(view, /home-browse-menu|primary-experience/)
      const orderEntries = view.match(/<button\b[^>]*data-url="\/pages\/order\/index"[^>]*>/g) || []
      assert.equal(orderEntries.length, 1)
      assert.match(orderEntries[0], /wx:if="{{visitState === 'active'}}"/)
      assert.match(orderEntries[0], /bindtap="openTab"/)
    }
  }
})

test('membership consent stays unchecked and phone authorization appears only after the customer checks it', async () => {
  const [termsView, termsLogic] = await Promise.all([
    read('miniprogram/pages/membership-terms/index.wxml'),
    read('miniprogram/pages/membership-terms/index.js'),
  ])

  assert.match(termsLogic, /agreedToPolicies: false/)
  assert.match(termsView, /checked="\{\{agreedToPolicies\}\}"/)
  assert.match(termsView, /wx:if="\{\{agreedToPolicies && enrollmentReady\}\}"[^>]*class="membership-action-primary wx-phone-button"[^>]*open-type="getPhoneNumber"/)
})

test('customer pages avoid duplicate status labels and backstage implementation copy', async () => {
  const [homeView, orderView, accountView, communityView, detailView, detailLogic, complaintView, memberCenterView, serviceView] = await Promise.all([
    read('miniprogram/pages/home/index.wxml'),
    read('miniprogram/pages/order/index.wxml'),
    read('miniprogram/pages/account/index.wxml'),
    read('miniprogram/pages/community/index.wxml'),
    read('miniprogram/pages/community-detail/index.wxml'),
    read('miniprogram/pages/community-detail/index.js'),
    read('miniprogram/pages/complaint/index.wxml'),
    read('miniprogram/pages/member-center/index.wxml'),
    read('miniprogram/pages/service/index.wxml'),
  ])

  assert.doesNotMatch(homeView, /<view class="section-title"><text>今晚现场<\/text><text class="section-link">/)
  assert.doesNotMatch(homeView, /状态实时同步/)
  assert.match(homeView, /<text class="performance-compact__state">/)
  assert.doesNotMatch(orderView, /自动更新|后端/)
  assert.match(accountView, /可一起支付多笔订单。/)
  assert.doesNotMatch(communityView, /报名与安排以活动详情为准/)
  assert.doesNotMatch(detailView, /安全规则版本|由店长发起|收银复核|请求编号/)
  assert.doesNotMatch(detailLogic, /安全规则版本|可核验版本|由店长发起|收银复核|请求编号/)
  assert.match(complaintView, /由值班负责人跟进/)
  assert.doesNotMatch(memberCenterView, /以系统状态为准|已授予权益/)
  assert.doesNotMatch(serviceView, /需要值班经理/)
})

test('customer checkout retains submitted orders and offers explicit current-table batch payment', async () => {
  const [orderLogic, orderView, accountLogic, accountView, alipayAccountLogic, alipayAccountView] = await Promise.all([
    read('miniprogram/pages/order/index.js'),
    read('miniprogram/pages/order/index.wxml'),
    read('miniprogram/pages/account/index.js'),
    read('miniprogram/pages/account/index.wxml'),
    read('alipay-miniprogram/pages/account/index.js'),
    read('alipay-miniprogram/pages/account/index.axml'),
  ])

  assert.doesNotMatch(orderLogic, /async handlePendingPaymentBeforeCheckout\(\)/)
  assert.doesNotMatch(orderLogic, /abandonGuestCheckout/)
  assert.doesNotMatch(orderLogic, /queuePendingGuestPaymentAbandonment/)
  assert.match(orderLogic, /paymentPresentationInFlight/)
  assert.doesNotMatch(orderLogic, /本桌付款确认中，可继续加购/)
  assert.doesNotMatch(orderLogic, /confirmText: '继续付款'/)
  assert.doesNotMatch(orderView, /class="payment-recovery"/)
  assert.match(accountLogic, /canPay: !this.historyMode&&order.status!=='cancelled'/)
  assert.match(accountLogic, /async paySelectedOrders/)
  assert.doesNotMatch(accountLogic, /async continuePayment\(/)
  assert.doesNotMatch(accountView, /bindtap="continuePayment"/)
  assert.doesNotMatch(alipayAccountLogic, /continuePayment\(/)
  assert.doesNotMatch(alipayAccountView, /onTap="continuePayment"/)
})

test('activity cards are horizontal brand-green surfaces and profile actions expose their destinations', async () => {
  const [homeView, homeLogic, homeStyle, communityView, communityStyle, profileView, profileLogic, profileStyle] = await Promise.all([
    read('miniprogram/pages/home/index.wxml'),
    read('miniprogram/pages/home/index.js'),
    read('miniprogram/pages/home/index.wxss'),
    read('miniprogram/pages/community/index.wxml'),
    read('miniprogram/pages/community/index.wxss'),
    read('miniprogram/pages/profile/index.wxml'),
    read('miniprogram/pages/profile/index.js'),
    read('miniprogram/pages/profile/index.wxss'),
  ])

  assert.match(homeView, /featured-activity-card__art/)
  assert.match(homeStyle, /\.featured-activity-card\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*row[^}]*linear-gradient\(145deg, #315d46, #214635/)
  assert.match(homeView, /class="published-content-card/)
  assert.match(homeView, /wx:if="\{\{editorialPanel\}\}" class="editorial-panel-mask"/)
  assert.match(homeView, /bindtap="openEditorialTarget"/)
  assert.match(homeLogic, /openEditorialTarget\(candidate\)/)
  assert.match(homeLogic, /card\.type === 'article' \|\| !card\.hasTarget/)
  assert.match(homeStyle, /\.published-content-card\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*row[^}]*linear-gradient\(145deg, #315d46, #214635/)
  assert.doesNotMatch(homeView, /home-campaign-mask/)
  assert.match(communityView, /hover-class="activity-card--hover"/)
  assert.match(communityStyle, /\.activity-card\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*row[^}]*linear-gradient\(145deg, #315d46, #214635/)
  assert.equal((profileView.match(/class="metric-icon"/g) || []).length, 3)
  assert.match(profileView, /class="service-chip__icon"/)
  assert.match(profileView, /bindtap="openSuperhighService"/)
  assert.doesNotMatch(profileView, /已报名的超嗨活动|registered-activities/)
  assert.doesNotMatch(profileLogic, /getActivityRegistrations|getActivityRegistrationPayment/)
  assert.match(profileLogic, /pages\/profile-activities\/index/)
  assert.match(profileStyle, /\.metric-icon\s*\{[^}]*border-radius:\s*50%/)
  assert.match(profileStyle, /\.member-content-card\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*row[^}]*background:\s*linear-gradient\(145deg, #315d46, #214635/)
})

test('activity-list dates use the shared iOS-safe time parser', async () => {
  const [communityLogic, formatLogic, activityDisplay] = await Promise.all([
    read('miniprogram/pages/community/index.js'),
    read('miniprogram/utils/format.js'),
    read('miniprogram/utils/activity-display.js'),
  ])
  const formatModule = { exports: {} }
  vm.runInNewContext(formatLogic, { module: formatModule, exports: formatModule.exports })
  const { dateInput } = formatModule.exports

  assert.equal(dateInput('2026-08-30 19:30:00+08'), '2026-08-30T19:30:00+08:00')
  assert.match(communityLogic, /dateText: activityTimeText\(item\)/)
  assert.match(activityDisplay, /parseInstant\(item.startsAt\)/)
})

test('activity registration distinguishes confirmed, payment-pending, and waitlist states', async () => {
  const [detailLogic, detailView, communityLogic, communityView, operationsPanel, operationsApi] = await Promise.all([
    read('miniprogram/pages/community-detail/index.js'),
    read('miniprogram/pages/community-detail/index.wxml'),
    read('miniprogram/pages/community/index.js'),
    read('miniprogram/pages/community/index.wxml'),
    read('src/normalized-ui/ActivityOperationsPanel.tsx'),
    read('server/normalized/activity-operations-api.ts'),
  ])

  assert.match(detailView, /'免费报名'/)
  assert.match(detailView, /'提交报名并支付'/)
  assert.match(detailView, /'提交报名'/)
  assert.match(detailView, /'加入候补'/)
  assert.match(detailView, />继续付款<\/button>/)
  assert.doesNotMatch(detailView, /确认报名/)
  assert.match(detailLogic, /报名成功，名额已为您确认。/)
  assert.match(detailLogic, /showRegistrationOutcome/)
  assert.match(detailLogic, /confirmText: '查看报名'/)
  assert.match(detailLogic, /await this\.refreshActivityAvailability\(\)/)
  assert.match(detailLogic, /完成付款后才算报名成功。/)
  assert.match(detailLogic, /requiresPaymentOnSubmit/)
  assert.match(detailLogic, /activityPackagePublicId/)
  assert.match(detailLogic, /ACTIVITY_PACKAGE_PURCHASE_LIMIT/)
  assert.match(detailView, /selectedPricing && selectedPricing\.requiresPaymentOnSubmit/)
  assert.match(detailView, /每会员限购/)
  assert.match(detailLogic, /已加入候补名单，会按报名顺序依次安排；现在无需付款。/)
  assert.match(detailLogic, /ACTIVITY_CONTACT_INVALID/)
  assert.match(detailLogic, /ACTIVITY_CONTACT_PROTECTION_UNAVAILABLE/)
  assert.match(detailLogic, /ACTIVITY_CONTACT_PROTECTION_FAILED/)
  assert.match(detailLogic, /报名服务暂时不可用，请稍后再试/)
  assert.match(detailLogic, /ACTIVITY_REGISTRATION_RESULT_UNCONFIRMED/)
  assert.match(detailLogic, /报名服务暂时繁忙，结果尚未确认/)
  assert.match(detailLogic, /请按提示调整后重新报名。/)
  assert.match(detailLogic, /shouldClearRegistrationAttempt/)
  assert.match(detailLogic, /ACTIVITY_PAYMENT_WECHAT_IDENTITY_REJECTED/)
  assert.match(detailLogic, /微信付款身份未通过验证，本次没有扣款。请点击下方按钮刷新身份后重新报名。/)
  assert.match(detailLogic, /const identityRefreshRequired = preflightIdentityRequired \|\| rejectedIdentity/)
  assert.match(detailView, /刷新身份后付款/)
  assert.match(detailView, /刷新身份后提交/)
  const customerErrors = await read('miniprogram/utils/customer-error.js')
  assert.match(customerErrors, /ACTIVITY_PAYMENT_CONFIGURATION_UNAVAILABLE/)
  assert.match(customerErrors, /ACTIVITY_PAYMENT_NETWORK_REJECTED/)
  assert.match(customerErrors, /ACTIVITY_PAYMENT_PROVIDER_REJECTED/)
  assert.match(customerErrors, /ACTIVITY_PAYMENT_RESULT_UNKNOWN/)
  assert.match(communityLogic, /REGISTRATION_STATUS_NAMES\[registration\.status\]/)
  assert.match(communityLogic, /paymentStateText/)
  assert.match(communityView, /class="activity-payment-state"/)
  assert.match(operationsPanel, /\/api\/staff\/activity-operations\/\$\{encodeURIComponent\(activity\.publicId\)\}\/publish/)
  assert.doesNotMatch(operationsPanel, /\/api\/staff\/community-activities\//)
  assert.match(operationsPanel, /重试系统候补任务/)
  assert.match(operationsPanel, /不会人工确认任何报名或改变候补顺序/)
  assert.match(operationsApi, /\/staff\/activity-operations\/:publicId\/publish/)
  assert.match(operationsApi, /\/staff\/activity-operations\/:publicId\/waitlist-retry/)
})

test('a required paid activity opens WeChat payment as part of one registration action', async () => {
  const detailLogic = await read('miniprogram/pages/community-detail/index.js')
  const storage = new Map()
  const calls = { register: 0, paymentAction: 0, paymentQuery: 0, requestPayment: 0, outcome: 0, modal: 0 }
  let pageDefinition
  const api = {
    getActivity: async () => null,
    getActivityPreview: async () => null,
    getActivityLoyaltyBenefits: async () => [],
    getActivityRegistrations: async () => [],
    registerActivity: async () => {
      calls.register += 1
      return {
        publicId: 'registration-direct-payment-001', status: 'payment_pending',
        payment: { publicId: 'activity-payment-direct-001', amountMinor: 2000, method: 'jsapi' },
      }
    },
    getActivityRegistrationPayment: async () => ({
      registrationStatus: 'payment_pending', resolutionState: 'pending', paymentPublicId: 'activity-payment-direct-001', allowedActions: ['start_payment', 'query_payment', 'cancel_registration'],
      payment: { publicId: 'activity-payment-direct-001', amountMinor: 2000, method: 'jsapi' },
    }),
    startActivityRegistrationPayment: async () => {
      calls.paymentAction += 1
      return {
        providerAction: {
          status: 'pending', presentation: 'jsapi',
          payload: { timeStamp: '1', nonceStr: 'nonce', package: 'prepay_id=demo', signType: 'RSA', paySign: 'signature' },
        },
      }
    },
    queryActivityRegistrationPayment: async () => {
      calls.paymentQuery += 1
      return {
        registrationStatus: 'confirmed', resolutionState: 'confirmed', allowedActions: [],
        payment: { publicId: 'activity-payment-direct-001', amountMinor: 2000, method: 'jsapi' },
      }
    },
    cancelActivityRegistration: async () => ({}),
    getMiniBootstrap: async () => ({}),
    getWechatNotificationPrompt: async () => ({ authorizations: [] }),
    enrollMembership: async () => ({}),
  }
  const require = (path) => {
    if (path === '../../config/index') return { getRuntimeConfig: () => ({ apiBaseUrl: 'https://audit.example.test', storeId: 'audit' }) }
    if (path === '../../utils/api') return api
    if (path === '../../utils/auth') return { ensureCustomerSession: async () => ({}) }
    if (path === '../../utils/id') return { randomId: (prefix) => `${prefix}-unit-test-key-0001` }
    if (path === '../../utils/format') return { ...actualMiniFormat, money: (minor) => `¥${(Number(minor) / 100).toFixed(2)}`, dateTime: (value) => String(value || '') }
    if (path === '../../utils/media') return { publicImageUrl: (value) => value || '' }
    if (path === '../../utils/wechat-phone') return { readWechatPhoneAuthorization: () => ({ code: '' }) }
    if (path === '../../utils/customer-error') return { customerErrorMessage: (_error, fallback) => fallback, isWechatCancellation: () => false }
    if (path === '../../utils/wechat-subscription') return {
      requestWechatSubscription: async () => ({ presented: false, outcomes: [] }),
      mergeWechatNotificationPromptOptions: (...groups) => [].concat(...groups.filter(Boolean)),
      extractPromptPresentation: (prompt) => (prompt && prompt.presentation) || [],
      ACTIVITY_REGISTRATION_SUBSCRIBE_TYPES: [],
    }
    if (path === '../../utils/wechat-subscription-presentation-cache') return {
      rememberPresentationOptions: () => [],
      resolvePresentationOptions: (...groups) => [].concat(...groups.filter(Boolean)),
    }
    if (path === '../../utils/public-share') return { enablePublicShareMenu: () => undefined, publicSharePayload: (value) => value, publicTimelinePayload: (value) => value }
    throw new Error(`unexpected mini-program dependency: ${path}`)
  }
  const wx = {
    getStorageSync: (key) => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: (key) => storage.delete(key),
    requestPayment: (options) => { calls.requestPayment += 1; options.success({}) },
    showModal: () => { calls.modal += 1; throw new Error('the required-payment path must not add a modal before WeChat payment') },
    showActionSheet: () => { throw new Error('a required payment has no alternate payment choice') },
    pageScrollTo: () => {},
    switchTab: () => {},
    navigateBack: () => {},
    navigateTo: () => {},
    showToast: () => {},
  }
  vm.runInNewContext(detailLogic, { Page: (definition) => { pageDefinition = definition }, require, wx, setTimeout, clearTimeout, Date, Promise, Object, Array, Number, String, Boolean, RegExp, Math })
  assert.ok(pageDefinition)

  const page = Object.assign({}, pageDefinition)
  const instance = Object.assign(page, {
    data: Object.assign({}, pageDefinition.data, {
      busy: false, membership: { publicId: 'member-direct-payment' }, partySize: 1, contact: '13800138000',
      ruleAcknowledged: true, registration: null, selectedPackage: null, selectedPackagePublicId: '',
      activity: {
        publicId: 'activity-direct-payment', registrationBlocked: false, packageSelectionRequired: false,
        remainingCapacity: 8, feeAmountMinor: 2000, feeBasis: 'per_registration', depositAmountMinor: 0,
        paymentMode: 'full_required', paymentAvailability: 'available', availablePaymentMethods: ['jsapi'],
        paymentDeadlineMinutes: 15, paymentRuleText: '报名后立即支付', safetyPolicyVersion: 'safety-v1', refundPolicyVersion: 'refund-v1',
      },
    }),
    setData(next, callback) { this.data = Object.assign({}, this.data, next); if (callback) callback() },
    async refreshActivityAvailability() {},
    rememberRegistration() {},
    async showRegistrationOutcome() { calls.outcome += 1 },
  })

  await instance.register()

  assert.equal(calls.register, 1)
  assert.equal(calls.paymentAction, 1)
  assert.equal(calls.requestPayment, 1)
  assert.equal(calls.paymentQuery, 1)
  assert.equal(calls.outcome, 0)
  assert.equal(calls.modal, 0)
  assert.equal(instance.data.registration.resolutionState, 'confirmed')
})

test('activity registration asks only for a phone number and guides a missed field into view', async () => {
  const [detailLogic, detailView, detailStyle, api] = await Promise.all([
    read('miniprogram/pages/community-detail/index.js'),
    read('miniprogram/pages/community-detail/index.wxml'),
    read('miniprogram/pages/community-detail/index.wxss'),
    read('server/normalized/customer-experience-api.ts'),
  ])

  assert.match(detailLogic, /function registrationContact\(value\)[\s\S]*?\^1\\d\{10\}\$/)
  assert.match(detailLogic, /focusRegistrationField\('contact'/)
  assert.match(detailLogic, /wx\.pageScrollTo\(\{[\s\S]*?selector: contact \? '#activity-registration-contact' : '#activity-registration-acknowledgement',[\s\S]*?duration: 280/)
  assert.match(detailLogic, /partySizeLimit\(activity, activityPackage\)/)
  assert.match(detailView, /id="activity-registration-contact"/)
  assert.match(detailView, /type="number"[\s\S]*?maxlength="11"[\s\S]*?focus="\{\{contactFocused\}\}"/)
  assert.match(detailView, /仅用于本次活动联系/)
  assert.match(detailView, /id="activity-registration-acknowledgement"/)
  assert.match(detailStyle, /\.registration-contact--attention/)
  assert.match(detailLogic, /REGISTRATION_ATTEMPT_MAX_AGE_MS = 15 \* 60 \* 1000/)
  assert.match(detailLogic, /function registrationAttemptPayload\(value\)[\s\S]*?Phone numbers are never persisted/)
  assert.match(detailLogic, /payload: registrationAttemptPayload\(payload\)/)
  assert.match(detailLogic, /Object\.assign\(\{\}, attempt\.payload, \{ contactSnapshot:/)
  assert.match(api, /function miniActivityRegistrationPhone\(value: unknown\)/)
  assert.match(api, /ACTIVITY_CONTACT_INVALID/)
  assert.doesNotMatch(api.slice(api.indexOf('function miniActivityRegistrationPhone'), api.indexOf('export async function protectActivityRegistrationContact')), /wechat/)
})

test('tonight ordering keeps live service separate from recommendation and delegates ranking to the server', async () => {
  const [orderLogic, orderView, orderStyle, alipayOrderStyle, servicePage, statusPage, recommendationService, guestMenuApi, recommendationRepository] = await Promise.all([
    read('miniprogram/pages/order/index.js'),
    read('miniprogram/pages/order/index.wxml'),
    read('miniprogram/pages/order/index.wxss'),
    read('alipay-miniprogram/pages/order/index.acss'),
    read('miniprogram/pages/service/index.js'),
    read('miniprogram/pages/status/index.js'),
    read('server/normalized/customer-experience-service.ts'),
    read('server/normalized/guest-commerce-service-api.ts'),
    read('server/normalized/customer-experience-repository.ts'),
  ])

  assert.match(orderView, /<button class="table-strip__service" bindtap="openStatus"><text class="table-strip__service-value">\{\{serviceSummary\.label\}\}<\/text><text class="table-strip__service-link">查看进展 ›<\/text><\/button>/)
  assert.doesNotMatch(orderView, /自动更新/)
  assert.match(orderView, /呼叫服务员/)
  assert.match(orderView, /生日\/需求/)
  assert.match(orderView, /data-code="celebration" aria-label="生日或个性化需求"/)
  assert.match(orderView, /投诉\/不满意/)
  assert.match(orderView, /帮我选/)
  assert.match(orderView, /摇一摇/)
  const recommendationIndex = orderView.indexOf('class="recommend-entry ')
  assert.ok(recommendationIndex > orderView.lastIndexOf('<view class="menu-tools">'), 'recommendations remain below the sticky category controls')
  assert.match(orderView, /class="recommend-entry [^"]*">[\s\S]*?bindtap="onRecommend"[\s\S]*?bindtap="onShakeRecommendation"/)
  assert.doesNotMatch(orderView, /这里是精选推荐|不知道怎么选|摇出今夜灵感|稍等片刻/)
  assert.match(orderView, /selectedCategory === 'recommendation'/)
  assert.match(orderView, /selectedCategory !== 'recommendation'/)
  assert.doesNotMatch(orderView, /今晚先看这三款|按本桌情况与当晚菜单实时推荐|不合适就换一组|recommendation-note/)
  assert.match(orderView, /class="recommend-question sheet-mask"[\s\S]*?bindtap="selectRecommendationAnswer"/)
  assert.match(orderView, /class="recommend-entry__actions"[^>]*aria-label="智能推荐"[\s\S]*?bindtap="onRecommend"[\s\S]*?bindtap="onShakeRecommendation"/)
  assert.ok(orderView.indexOf('class="quick-service"') < orderView.indexOf('class="recommend-entry__actions"'))
  assert.ok(orderView.indexOf('class="recommend-scroll"') < orderView.indexOf('class="recommend-entry__actions"'), 'the initial three picks appear before optional recommendation tools')
  assert.ok(orderView.indexOf('class="recommend-entry__actions"') > orderView.indexOf('class="menu-tools"'))
  assert.match(orderLogic, /showRecommendationSurface\(onReady\) \{ return onReady\(\) \}/)
  assert.match(orderLogic, /onRecommend\(\)[\s\S]*?recommendationQuestionVisible: true/)
  assert.match(orderLogic, /selectRecommendationAnswer\(event\)[\s\S]*?this\.recommend\('guided'\)/)
  assert.match(orderLogic, /getRecommendationConfiguration\(\)/)
  assert.match(orderLogic, /EMPTY_RECOMMENDATION_CONFIGURATION/)
  assert.doesNotMatch(orderLogic, /FALLBACK_RECOMMENDATION_CONFIGURATION/)
  assert.doesNotMatch(orderView, /记录今晚偏好|recommend-preference/)
  assert.ok(orderView.indexOf('class="search-box"') < orderView.indexOf('class="category-grid"'), 'browse search shares the scan row above categories')
  assert.ok(orderView.lastIndexOf('class="category-grid"') < orderView.lastIndexOf('class="search-box"'), 'after scanning, categories still precede search')
  assert.match(orderLogic, /recommendationError: customerErrorMessage\(error, '今夜推荐正在更新'\)/)
  assert.doesNotMatch(orderView, /class="recommendation-note"/)
  assert.match(orderView, /单点约 \{\{item\.separatePriceText\}\}/)
  assert.match(orderView, /\{\{item\.savingsText\}\}/)
  assert.match(orderView, /aria-label="查看\{\{item\.name\}\}大图和详情"[^>]*bindtap="openProductDetail"/)
  assert.match(orderView, /class="product-detail-mask sheet-mask"[\s\S]*?catchtap="previewProductImage"/)
  assert.match(orderView, /class="product-media__saving">\{\{item\.savingsText\}\}/)
  for (const binding of ['i.fill(item.bundleCard.choice, item.bundleCard.total, item.bundleCard.count)',
    'i.fill(item.bundleCard.comparison, item.separatePriceText)', 'item.bundleCard ? item.bundleCard.price : item.priceText']) {
    assert.equal(orderView.split('{{' + binding + '}}').length - 1, 2, 'same card in browsing and table menus')
  }
  assert.match(orderView, /class="product-detail-saving"[\s\S]*?单点合计[\s\S]*?\{\{detailProduct\.savingsText\}\}/)
  assert.match(menuSource, /function bundleValuePresentation\(item\)[\s\S]*?savingsAmountMinor === separateAmountMinor - amountMinor/)
  assert.match(orderLogic, /previewProductImage\(\)[\s\S]*?wx\.previewImage\(\{ current: imageUrl, urls: \[imageUrl\] \}\)/)
  assert.match(guestMenuApi, /component_list\.separate_amount_minor/)
  const menuQuery = guestMenuApi.slice(guestMenuApi.indexOf('export async function searchGuestCatalog('), guestMenuApi.indexOf('export function publicCatalogProduct('))
  const currencyGuard = menuQuery.match(/bool_and\(\s*component_price\.amount_minor IS NOT NULL\s+AND component_price\.currency = ([\w.]+)\s*\)\s*THEN sum\(component\.quantity \* component_price\.amount_minor\)::bigint::text\s+ELSE NULL\s+END AS separate_amount_minor/)
  assert.ok(currencyGuard, 'sum bundle components only when each has a price in the menu currency')
  if (menuQuery.includes('FROM menu_page AS product')) {
    assert.match(menuQuery, /\bprice\.currency AS standard_currency\b/)
    assert.equal(currencyGuard[1], 'product.standard_currency')
  } else {
    assert.equal(currencyGuard[1], 'price.currency')
  }
  assert.match(guestMenuApi, /savingsAmountMinor/)
  assert.match(recommendationRepository, /component_price\.amount_minor IS NOT NULL[\s\S]*?component_price\.currency = price\.currency/)
  assert.doesNotMatch(orderView, /class="recommend-fit">更适合这一桌/)
  assert.match(orderLogic, /getServiceRequests/)
  assert.match(orderLogic, /async function loadPerformanceView\([^)]*\)[\s\S]*?演出信息暂时未更新，请点一下重试/)
  assert.match(orderLogic, /async retryPerformance\(\)/)
  assert.match(orderView, /wx:elif="\{\{performanceError\}\}"[^>]*bindtap="retryPerformance"/)
  assert.match(orderStyle, /\.show-brief--retry/)
  assert.match(orderLogic, /scheduleServicePoll\(request\)[\s\S]*?\}, this\.data\.serviceSummary\.hasActiveTask \? 6000 : 15000\)/)
  assert.match(orderLogic, /async requestQuickService/)
  assert.match(orderLogic, /createTableRequestGuard/)
  assert.match(orderLogic, /beginTableRequest\(session\)/)
  assert.match(orderLogic, /if \(request && !this\.isCurrentTableRequest\(request\)\) return false/)
  assert.match(statusPage, /createTableRequestGuard/)
  assert.match(statusPage, /localRequestsKey\(request\.scope\)/)
  assert.match(servicePage, /createTableRequestGuard/)
  assert.match(servicePage, /localRequestsKey\(request\.scope\)/)
  assert.match(orderLogic, /wx\.startAccelerometer/)
  assert.match(orderLogic, /wx\.vibrateShort/)
  assert.match(orderLogic, /keepCurrentRecommendations/)
  assert.match(orderLogic, /recommendationIntent/)
  assert.match(orderLogic, /marketingLabel/)
  assert.match(recommendationService, /recommendationIntent: RecommendationIntent/)
  assert.match(orderStyle, /\.quick-service button[\s\S]*?min-height:\s*88rpx/)
  assert.match(orderStyle, /\.table-strip__service \{ min-height: 88rpx/)
  assert.match(orderStyle, /\.product-row \{[^}]*min-height:\s*0/)
  assert.match(orderStyle, /\.product-row \{[^}]*display:\s*grid[^}]*grid-template-rows:\s*274rpx 1fr auto/)
  assert.match(orderStyle, /\.product-media \{[\s\S]*?height:\s*100%/)
  assert.match(orderStyle, /\.product-main \{[^}]*min-height:\s*0[^}]*overflow:\s*hidden/)
  assert.match(orderStyle, /\.product-copy \{[^}]*display:\s*-webkit-box[^}]*-webkit-line-clamp:\s*2;[^}]*overflow:\s*hidden;[^}]*font-size:\s*12px;/)
  assert.match(orderStyle, /\.product-action \{[^}]*height:\s*auto[^}]*min-height:\s*0/)
  assert.match(alipayOrderStyle, /\.product-row \{[^}]*display:\s*grid[^}]*grid-template-rows:\s*274rpx auto minmax\(110rpx, auto\)/)
  assert.match(alipayOrderStyle, /\.product-main \{[^}]*min-height:\s*0[^}]*overflow:\s*hidden/)
  assert.doesNotMatch(orderStyle, /\.product-detail-sheet\.is-bundle \.product-detail-hero/)
  assert.match(orderStyle, /\.product-detail-choice-options \{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
  assert.ok(orderView.indexOf('class="product-detail-scroll"') < orderView.indexOf('class="product-detail-footer '), 'the fixed confirmation footer stays outside the scrolling bundle content')
  assert.match(orderView, /class="cart-line__selection"[\s\S]*?bindtap="editBundleUnitSelection"/)
  assert.match(orderLogic, /editBundleUnitSelection\(event\)[\s\S]*?applyBundleUnitSelection/)
  assert.match(orderLogic, /replaceBundleUnitSelection\(product\.productId,this\.data\.detailEditUnitIndex/)
  assert.match(orderLogic, /selectionSource:\s*'cart_plus'[\s\S]*?cartExpanded:\s*false[\s\S]*?checkoutConfirmVisible:\s*false/)
  assert.match(alipayOrderStyle, /\.product-detail-sheet\.is-bundle \.product-detail-hero \{ height:\s*320rpx/)
  assert.match(alipayOrderStyle, /\.product-detail-choice-options \{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
  assert.match(orderStyle, /\.quick-service__surface \{ min-height: 62rpx/)
  assert.match(orderStyle, /\.recommend-entry__actions \{ display: grid; grid-template-columns: 1fr 1fr/)
  assert.match(orderStyle, /\.recommend-question__options \{ display: grid;[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(orderStyle, /\.recommend-card \{ width: 520rpx; min-height: 390rpx/)
  assert.match(orderStyle, /\.product-list \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
  assert.doesNotMatch(orderView, /class="checkout-guard"/)
  assert.doesNotMatch(orderView, /订单正在确认/)
  assert.doesNotMatch(orderView, /class="checkout-recovery"/)
  assert.match(orderView, /class="cart-overview"[^>]*aria-label="查看购物车，已选\{\{cartCount\}\}件商品"[^>]*hover-class="cart-overview--pressed"[^>]*bindtap="openCartDetails"/)
  assert.match(orderView, /class="cart-overview__mark"><text class="cart-overview__badge">\{\{cartCount\}\}<\/text><\/view>/)
  assert.match(orderStyle, /\.cart-overview__mark\s*\{[^}]*min-width:\s*25px;[^}]*border:\s*1.5px solid #ecd6a6;/)
  assert.match(orderView, /wx:if="\{\{cart\.length\}\}" class="cart-overview__chevron" aria-hidden="true"/)
  assert.match(orderLogic, /openCartDetails\(\)[\s\S]*?checkoutConfirmVisible:\s*true/)
  assert.match(orderLogic, /closeCheckoutConfirm\(\)\s*\{\s*if \(this\.data\.busy\) return/)
  assert.doesNotMatch(orderLogic, /closeCheckoutConfirm\(\)\s*\{\s*if \([^)]*checkoutLocked/)
  const checkoutButton = orderView.match(/<button class="checkout-button"[^>]+>/)[0]
  const disabledExpression = checkoutButton.match(/disabled="\{\{([^}]+)\}\}"/)[1]
  const isDisabled = Function('orderReady', 'cartSyncing', 'cartWritesFrozen', 'checkoutLocked', 'cart', 'lookupChecking', 'busy', `return Boolean(${disabledExpression})`)
  assert.equal(isDisabled(true, false, true, true, []), false, 'unknown checkout stays recoverable even with an empty frozen cart')
  assert.equal(isDisabled(true, false, false, false, []), true, 'an empty fresh cart cannot submit')
  assert.equal(isDisabled(true, false, false, false, [{}]), false)
  assert.equal(isDisabled(false, false, false, false, [{}]), true)
  assert.equal(isDisabled(true, true, false, false, [{}]), true)
  assert.equal(isDisabled(true, false, true, false, [{}]), true)
  assert.doesNotMatch(orderView, /disabled="\{\{busy \|\| pendingPayment \|\| cartSyncing/)
  assert.doesNotMatch(orderView, /wx:if="\{\{cartExpanded\}\}"/)
  assert.match(servicePage, /tableSessionCacheScope/)
  assert.match(statusPage, /tableSessionCacheScope/)
})

test('Superhigh activity access invites non-members to join with native WeChat phone authorization', async () => {
  const [homeLogic, communityLogic, communityView, detailLogic, detailView, profileLogic, termsLogic, repository] = await Promise.all([
    read('miniprogram/pages/home/index.js'),
    read('miniprogram/pages/community/index.js'),
    read('miniprogram/pages/community/index.wxml'),
    read('miniprogram/pages/community-detail/index.js'),
    read('miniprogram/pages/community-detail/index.wxml'),
    read('miniprogram/pages/profile/index.js'),
    read('miniprogram/pages/membership-terms/index.js'),
    read('server/normalized/customer-experience-repository.ts'),
  ])

  assert.match(homeLogic, /openFeaturedActivity\(\)\s*\{[\s\S]*?if \(!this\.data\.membership\)[\s\S]*?pendingActivityId: activity\.publicId/)
  assert.match(homeLogic, /const pendingActivityId = this\.data\.pendingActivityId/)
  assert.match(homeLogic, /if \(pendingActivityId\)\s*\{[\s\S]*?wx\.navigateTo/)
  assert.match(communityLogic, /getMiniBootstrap, enrollMembership/)
  assert.match(communityLogic, /if \(!this\.data\.membership\)/)
  assert.match(communityLogic, /membershipInviteVisible: false/)
  assert.match(communityLogic, /enrollMembership\(terms\.version, 'mini_community', authorization\.code\)/)
  assert.match(communityView, /加入会员，解锁超嗨活动/)
  assert.match(communityView, /加入会员后即可查看活动详情并报名。/)
  assert.match(communityView, /wx:if="\{\{membershipInviteAgreed\}\}"[^>]*open-type="getPhoneNumber"[^>]*bindgetphonenumber="acceptMembershipInvite"/)
  assert.match(detailLogic, /const bootstrap = await getMiniBootstrap\('enrollment'\)/)
  assert.match(detailLogic, /getActivityPreview\(this\.data\.id\)/)
  assert.match(detailLogic, /if \(!membership\)\s*\{[\s\S]*?previewOnly: true/)
  assert.match(detailLogic, /if \(!this\.data\.membership\)/)
  assert.match(detailLogic, /enrollMembership\(terms\.version, 'mini_community', authorization\.code\)/)
  assert.match(detailView, /加入会员，解锁超嗨活动/)
  assert.match(detailView, /入会后即可继续查看本场活动的报名选项。/)
  assert.match(detailView, /open-type="getPhoneNumber"/)
  assert.match(termsLogic, /'mini_community'/)
  assert.match(repository, /ACTIVITY_MEMBERSHIP_REQUIRED/)
  assert.match(repository, /才可查看和报名超嗨活动/)
  assert.match(profileLogic, /if \(!this\.requireMembership\('superhigh'\)\) return/)
  assert.doesNotMatch(profileLogic, /if \(!this\.requireMembership\(\)\) return wx\.navigateTo/)
})

test('profile membership invitation enrolls after one explicit checkbox and one confirmation button', async () => {
  const [profileView, profileLogic] = await Promise.all([
    read('miniprogram/pages/profile/index.wxml'),
    read('miniprogram/pages/profile/index.js'),
  ])

  assert.match(profileView, /邀请加入 M-BOX 会员/)
  assert.match(profileView, /loginSheetVisible/)
  assert.match(profileView, /checked="\{\{agreedToPolicies\}\}"/)
  assert.match(profileView, /catchtap="showMembershipTerms"/)
  assert.match(profileView, /授权手机号并加入/)
  assert.match(profileView, /wx:if="\{\{agreedToPolicies\}\}"[^>]*class="membership-action-primary wx-phone-button"[^>]*bindgetphonenumber="quickLoginAndEnroll"/)
  assert.doesNotMatch(profileView, /阅读入会条款/)
  assert.match(profileLogic, /enrollMembership\(terms\.version, 'mini_profile', authorization\.code\)/)
})

test('profile opens the configured WeCom customer-service conversation through the native WeChat API', async () => {
  const [profileLogic, profileView, contactLogic, contactView, runtimeConfig] = await Promise.all([
    read('miniprogram/pages/profile/index.js'),
    read('miniprogram/pages/profile/index.wxml'),
    read('miniprogram/pages/profile-contact/index.js'),
    read('miniprogram/pages/profile-contact/index.wxml'),
    read('miniprogram/config/index.js'),
  ])

  assert.match(profileView, /联系我们/)
  assert.match(profileView, /bindtap="openContact"/)
  assert.match(profileLogic, /openContact\(\)/)
  assert.match(contactLogic, /wx\.openCustomerServiceChat\(/)
  assert.match(contactLogic, /extInfo:\s*\{\s*url\s*\}/)
  assert.match(contactLogic, /corpId/)
  assert.match(contactView, /bindtap="openCustomerService"/)
  assert.match(runtimeConfig, /wecomCorpId/)
  assert.match(runtimeConfig, /wecomCustomerServiceUrl/)
})

test('native tab bar uses a consistent icon system with a restrained green selected state', async () => {
  const appConfig = JSON.parse(await read('miniprogram/app.json'))
  const tabBar = appConfig.tabBar
  assert.equal(tabBar.color, '#817a72')
  assert.equal(tabBar.selectedColor, '#315d46')
  assert.equal(tabBar.backgroundColor, '#fffdfa')
  assert.equal(tabBar.borderStyle, 'white')
  assert.deepEqual(tabBar.list.map((item) => item.text), ['首页', '预约', '点单', '超嗨', '我的'])
  assert.equal(tabBar.list[2].pagePath, 'pages/order/index')
  for (const item of tabBar.list) {
    for (const path of [item.iconPath, item.selectedIconPath]) {
      assert.match(path, /^assets\/tabbar\/[a-z-]+\.png$/)
      const image = await readFile(new URL(`../miniprogram/${path}`, import.meta.url))
      assert.deepEqual([...image.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
      assert.ok(image.length < 40 * 1024)
    }
  }
})

test('official M-BOX artwork replaces temporary letter marks with restrained circular badges', async () => {
  const [homeView, profileView, orderView, appStyle, profileStyle, orderStyle, fullLogo, badgeLogo] = await Promise.all([
    read('miniprogram/pages/home/index.wxml'),
    read('miniprogram/pages/profile/index.wxml'),
    read('miniprogram/pages/order/index.wxml'),
    read('miniprogram/app.wxss'),
    read('miniprogram/pages/profile/index.wxss'),
    read('miniprogram/pages/order/index.wxss'),
    readFile(new URL('../miniprogram/assets/brand/mbox-logo-full.png', import.meta.url)),
    readFile(new URL('../miniprogram/assets/brand/mbox-logo-badge.png', import.meta.url)),
  ])
  assert.match(homeView, /class="brand-logo"[^>]*mbox-logo-badge\.png/)
  assert.match(homeView, /class="membership-invite-mark"[^>]*mbox-logo-badge\.png/)
  assert.match(profileView, /class="identity-avatar"[^>]*mbox-logo-badge\.png/)
  assert.match(orderView, /class="browse-intro browse-intro--compact"/)
  assert.doesNotMatch(orderView, /class="gate-logo"/)
  assert.doesNotMatch(homeView, /class="brand-mark">M</)
  assert.doesNotMatch(homeView, /class="member-invite-art"/)
  assert.match(appStyle, /\.brand-logo\s*\{[^}]*width:\s*60rpx[^}]*border-radius:\s*50%/)
  assert.match(appStyle, /\.membership-invite-mark\s*\{[^}]*width:\s*1\.25em[^}]*border-radius:\s*50%/)
  assert.match(profileStyle, /\.identity-avatar\s*\{[^}]*width:\s*56rpx[^}]*border-radius:\s*50%/)
  assert.match(orderStyle, /\.gate-logo\s*\{[^}]*width:\s*84rpx[^}]*border-radius:\s*50%/)
  for (const [image, size] of [[fullLogo, 360], [badgeLogo, 140]]) {
    assert.deepEqual([...image.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
    assert.equal(image.readUInt32BE(16), size)
    assert.equal(image.readUInt32BE(20), size)
  }
  assert.ok(fullLogo.length < 256 * 1024)
  assert.ok(badgeLogo.length < 64 * 1024)
})

test('every packaged mini-program image stays within the 200KB asset budget', async () => {
  const paths = await imagePaths(new URL('../miniprogram/assets/', import.meta.url))
  assert.ok(paths.length > 0)
  for (const path of paths) {
    const image = await readFile(path)
    assert.ok(image.length <= 200 * 1024, `${path.pathname} exceeds the 200KB image budget`)
  }
})

test('every public menu image available to the mini-program stays within the 200KB budget', async () => {
  const paths = await imagePaths(new URL('../public/menu/', import.meta.url))
  assert.ok(paths.length >= 135)
  for (const path of paths) {
    const image = await readFile(path)
    assert.ok(image.length <= 200 * 1024, `${path.pathname} exceeds the 200KB image budget`)
  }
})

test('customers can browse a read-only menu before scanning, but the browse view cannot add products', async () => {
  const [orderView, orderLogic, mediaSource, apiSource] = await Promise.all([
    read('miniprogram/pages/order/index.wxml'),
    read('miniprogram/pages/order/index.js'),
    read('miniprogram/utils/media.js'),
    read('miniprogram/utils/api.js'),
  ])
  const browseStart = orderView.indexOf("connectionState === 'needs_scan' || connectionState === 'waiting'")
  const browseEnd = orderView.indexOf('\n  <block wx:else>\n', browseStart)
  assert.ok(browseStart >= 0 && browseEnd > browseStart)
  const browseView = orderView.slice(browseStart, browseEnd)

  assert.match(browseView, /aria-label="到店扫码点单" bindtap="scanTable">[\s\S]*?<text>扫码点单<\/text>/)
  assert.doesNotMatch(browseView, /今晚菜单|可先浏览，扫码后下单|等候时可以先看菜单/)
  assert.match(browseView, /请联系服务人员开台/)
  assert.match(browseView, /bindtap="retryTable">刷新开台状态/)
  assert.doesNotMatch(browseView, /到店扫码后可下单/)
  assert.match(browseView, /\{\{item\.scheduledDisplay \? '供应时间' : item\.availabilityText\}\}/)
  assert.match(browseView, /product-list--browse/)
  assert.doesNotMatch(browseView, /preview-product-grid/)
  assert.match(browseView, /bindtap="scanTable"/)
  assert.equal((browseView.match(/bindtap="scanTable"/g) || []).length, 1)
  assert.doesNotMatch(browseView, /已到店，扫描桌码开始点单/)
  assert.doesNotMatch(browseView, /(?:bind|catch)tap="addProduct"/)
  assert.match(orderLogic, /const \{ publicImageUrl \} = require\('\.\.\/\.\.\/utils\/media'\)/)
  assert.match(menuSource, /imageUrl: publicImageUrl\(item\.imageUrl, undefined, apiBaseUrl\)/)
  assert.match(orderLogic, /if \(connected\.status === 'waiting_for_table'\)[\s\S]*?await this\.loadBrowseData\('', waitingView, request\)/)
  assert.match(orderLogic, /connectionMessage: '请联系服务人员开台。开台后可直接下单。'/)
  assert.doesNotMatch(orderLogic, /includeUnavailable/)
  assert.match(orderLogic, /const products = menuProducts\(menu, firstDisplay \? null : this\.data\.products\)/)
  assert.match(orderLogic, /function menuRecommendations\(items, products\)/)
  assert.match(orderLogic, /const recommendations = menuRecommendations\(result\.recommendations, this\.data\.products\)/)
  assert.match(orderView, /wx:elif="\{\{!item\.scheduledDisplay && item\.availabilityStatus !== 'inventory_unavailable'\}\}" class="product-unavailable" disabled="\{\{true\}\}"/)
  assert.match(mediaSource, /trimmed\.startsWith\('\/menu\/'\)/)
  assert.match(apiSource, /async function getPublicMenu\(query\) \{[\s\S]*?readMenuSnapshot\('\/api\/public\/mini\/menu\/products'/)
  assert.match(apiSource, /publicRequest\(path, \{ expectedTableScope, guardCookiePersistence: true, headers:\{'x-mbox-menu-sync':'1',\.\.\.extra\} \}\)/)
  assert.match(apiSource, /params\.push\(`limit=\$\{MENU_PAGE_SIZE\}`\)[\s\S]*?params\.push\(`offset=\$\{offset\}`\)/)
})

test('customer menu categories come from the editable backend hierarchy and reveal a configured second level only when needed', async () => {
  const [orderLogic, orderView, guestMenuApi, catalogPanel] = await Promise.all([
    read('miniprogram/pages/order/index.js'),
    read('miniprogram/pages/order/index.wxml'),
    read('server/normalized/guest-commerce-service-api.ts'),
    read('src/normalized-ui/CatalogManagementPanel.tsx'),
  ])

  assert.match(menuSource, /function menuCategoryIdentity\(item\)/)
  assert.match(menuSource, /function customerCategoryName\(item\)/)
  assert.match(menuSource, /customerCategoryName\(item\)/)
  assert.match(menuSource, /LEGACY_MENU_CATEGORY_HIERARCHY/)
  assert.match(menuSource, /cocktail: \{ name: '鸡尾酒', parentCode: 'drinks', parentName: '酒水'/)
  assert.match(menuSource, /legacyUnparentedCategory/)
  assert.match(menuSource, /return legacyCategory \? legacyCategory\.name : '其他'/)
  assert.match(menuSource, /const legacyUnconfigured = parentCode === '' && categoryName === '其他'/)
  assert.match(menuSource, /categoryParentCode/)
  assert.match(menuSource, /categoryParentName/)
  assert.match(menuSource, /topCategorySortOrder/)
  assert.match(menuSource, /function menuCategoryState\(products, selectedTopCategory, selectedSubcategory, connected = false, tickets = \[\], ticketState = \{\}, readError = ticketState\.ticketReadError\)/)
  assert.doesNotMatch(menuSource, /code: 'recommendation', name: '今夜推荐'|includeRecommendations/)
  assert.match(menuSource, /const leadingCategories = \[\{ code: 'all', name: '全部'/)
  assert.match(orderLogic, /selectSubcategory\(event\)/)
  assert.ok(searchSource.includes("category?.topCode === selectedCategory"))
  assert.ok(searchSource.includes("category?.childCode === selectedSubcategory"))
  assert.doesNotMatch(orderLogic, /function menuCategories\(items\)/)
  assert.match(orderView, /wx:if="\{\{subcategories\.length\}\}"[\s\S]*?bindtap="selectSubcategory"/)
  assert.doesNotMatch(orderView, />cocktail</)

  assert.match(guestMenuApi, /LEFT JOIN mbox\.menu_categories AS menu_category/)
  assert.match(guestMenuApi, /LEFT JOIN mbox\.menu_categories AS parent_menu_category/)
  assert.match(guestMenuApi, /const categoryName = configuredCategoryName[\s\S]*?publicCatalogCategoryFallbackName/)
  assert.match(guestMenuApi, /function publicCatalogCategoryFallbackName\([\s\S]*?return '其他'/)
  assert.match(guestMenuApi, /categoryParentCode: unconfiguredCategory \? 'other' : row\.category_parent_code/)
  assert.match(guestMenuApi, /menu_category\.guest_visible/)

  assert.match(catalogPanel, /\/api\/catalog\/menu-categories/)
  assert.match(catalogPanel, /顾客菜单分类/)
  assert.match(catalogPanel, /一级入口和二级分类都在这里配置/)
  assert.match(catalogPanel, /<label>顾客菜单分类<select/)
})

test('customer pages use Chinese release copy and the table cart is server-authoritative', async () => {
  const [orderView, orderLogic, apiSource, errorSource, sessionApi, cartRepository] = await Promise.all([
    read('miniprogram/pages/order/index.wxml'),
    read('miniprogram/pages/order/index.js'),
    read('miniprogram/utils/api.js'),
    read('miniprogram/utils/customer-error.js'),
    read('server/normalized/guest-session-api.ts'),
    read('server/normalized/guest-shared-cart-repository.ts'),
  ])
  const appConfig = JSON.parse(await read('miniprogram/app.json'))
  const views = await Promise.all(allPages(appConfig).map((page) => read(`miniprogram/${page}.wxml`)))

  for (const view of [orderView, ...views]) {
    assert.doesNotMatch(view, /开发模式|上架候选版|正式发布提示|STEP\s*0[1-3]|LIVE ORDER|TONIGHT MENU|M-BOX MEMBERSHIP|MEMBER · PERSONAL|SERVICE STATUS|TONIGHT AT M-BOX|ARTIST PROFILE|>STATUS<|>SERVICES</)
  }
  assert.match(orderView, /class="shared-cart-empty">同桌加菜自动同步/)
  assert.doesNotMatch(orderView, /本桌共享购物车暂无商品|小计|当前售价|点击查看全屏大图|详情以当晚正式菜单为准|无可用优惠券|选择抵扣积分|可不填，如一起上齐/)
  assert.match(orderView, /wx:if="\{\{detailProduct\.issuedCouponBenefitId\}\}">原券兑换价（需核对）/)
  assert.match(orderView, /catchtap="previewProductImage"/)
  assert.match(orderView, /couponAvailability === 'available'[\s\S]*?openCheckoutCoupons[\s\S]*?couponAvailability === 'error'[\s\S]*?readCheckoutCouponAvailability[\s\S]*?couponAvailability !== 'none'/)
  assert.match(orderLogic, /serviceStaffName/)
  assert.match(orderView, /class="checkout-item-price"><text>\{\{item\.quantity > 1 \? item\.subtotalText : item\.priceText\}\}/)
  assert.match(orderView, /item\.unavailableReason/)
  assert.match(orderLogic, /getSharedCart,\s*adjustSharedCart/)
  assert.match(orderLogic, /clearSharedCart/)
  assert.doesNotMatch(orderLogic, /mbox\.guest\.cart\./)
  assert.doesNotMatch(orderLogic, /setInterval\(\(\) => this\.refreshSharedCart/)
  assert.match(orderLogic, /Math\.min\(60000, 5000 \* \(2 \*\* Math\.min\(this\.sharedCartPollFailures, 4\)\)\)/)
  assert.match(apiSource, /\/api\/guest\/shared-cart/)
  assert.match(apiSource, /\/api\/guest\/shared-cart\/clear/)
  assert.match(apiSource, /expectedGeneration: input\.expectedGeneration/)
  assert.match(orderLogic, /this\.data\.cartGeneration, this\.data\.cartVersion/)
  assert.match(errorSource, /CART_PROTOCOL_UPGRADE_REQUIRED/)
  assert.match(sessionApi, /cartProtocolVersion/)
  assert.match(cartRepository, /new OrderRepository\(this\.transaction,this\.customerId\)\.assertCurrentOrderable/)
  assert.match(cartRepository, /async clear\(/)
  assert.match(cartRepository, /unavailableReason/)
  assert.match(cartRepository, /totalAmountMinor/)
})

test('recommendations stay inside the current table menu and never bypass guest ordering gates', async () => {
  const [orderLogic, recommendationRepository] = await Promise.all([
    read('miniprogram/pages/order/index.js'),
    read('server/normalized/customer-experience-repository.ts'),
  ])

  assert.match(orderLogic, /function menuRecommendations\(items, products\)/)
  assert.match(orderLogic, /\.filter\(\(product\) => product\.available\)/)
  assert.match(orderLogic, /const product = this\.data\.products\.find\(\(item\) => item\.productId === productId\)/)
  assert.match(recommendationRepository, /AND 'guest_qr'=ANY\(product\.allowed_channels\)/)
  assert.match(recommendationRepository, /mbox\.inventory_balances balance/)
  assert.match(recommendationRepository, /recipe\.status='active'/)
})

async function imagePaths(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = new URL(entry.name, directory)
    if (entry.isDirectory()) return imagePaths(new URL(`${entry.name}/`, directory))
    return /\.(?:png|jpe?g|webp)$/i.test(entry.name) ? [path] : []
  }))
  return nested.flat()
}

test('customer-facing primary controls keep a comfortable touch target and checkout contrasts with the green cart', async () => {
  const [sharedStyle, orderStyle] = await Promise.all([
    read('miniprogram/app.wxss'),
    read('miniprogram/pages/order/index.wxss'),
  ])

  assert.match(sharedStyle, /\.membership-actions button\s*\{[^}]*min-height:\s*44px/)
  assert.match(sharedStyle, /\.membership-actions \.membership-action-primary\s*\{[^}]*background:\s*#315d46/)
  for (const page of ['home','profile','community','community-detail','order','membership-terms']) {
    const template = await read(`miniprogram/pages/${page}/index.wxml`)
    assert.match(template, /class="membership-actions">\s*<button class="membership-action-secondary"[^>]*>[^<]+<\/button>\s*<button[^>]*class="membership-action-primary/, page)
  }
  assert.match(orderStyle, /\.cart-summary\s*\{[^}]*background-color:\s*#143d32;[^}]*linear-gradient\(112deg, #13382f, #244e40/)
  assert.match(orderStyle, /button\.cart-overview\s*\{[^}]*min-height:\s*44px;[^}]*color:\s*#fffcf5;/)
  assert.match(orderStyle, /\.checkout-button:not\(\[disabled\]\)\s*\{[^}]*linear-gradient\(115deg, #fff8e7, #f8ebce 52%, #efd7a6\);[^}]*color:\s*#15382f;/)
  assert.match(orderStyle, /@media\s*\(max-width:\s*390px\)/)
  assert.match(orderStyle, /\.order-page\s*\{[\s\S]*?overflow-x:\s*hidden/)
  const narrowLayout = orderStyle.slice(orderStyle.indexOf('@media (max-width: 390px)'))
  assert.match(narrowLayout, /\.order-head\s*\{[\s\S]*?margin-right:\s*-22rpx;[\s\S]*?margin-left:\s*-22rpx/)
  assert.match(narrowLayout, /\.menu-tools\s*\{[\s\S]*?margin-right:\s*-22rpx;[\s\S]*?margin-left:\s*-22rpx/)
})

test('monthly performance calendar starts at today and keeps date choices compact', async () => {
  const [logic, view, style] = await Promise.all([
    read('miniprogram/pages/performances/index.js'),
    read('miniprogram/pages/performances/index.wxml'),
    read('miniprogram/pages/performances/index.wxss'),
  ])

  assert.match(logic, /function selectedDateForMonth\(value, previousDate\)/)
  assert.match(logic, /monthValue: date\.slice\(0, 7\)/)
  assert.match(logic, /const DAYS_PER_PAGE = 5/)
  assert.match(logic, /function calendarData\(selectedDate, windowStartDate\)/)
  assert.match(logic, /changeDayPage\(event\)/)
  assert.match(logic, /onCalendarTouchEnd\(event\)/)
  assert.match(view, /fields="month" value="\{\{monthValue\}\}" start="\{\{minimumMonth\}\}"/)
  assert.match(view, /class="day-pager" aria-label="未来五日演出日期"/)
  assert.match(view, /data-direction="-1" bindtap="changeDayPage"/)
  assert.match(view, /data-direction="1" bindtap="changeDayPage"/)
  assert.match(view, /bindtouchstart="onCalendarTouchStart" bindtouchend="onCalendarTouchEnd"/)
  assert.match(view, /hover-class="day-chip--pressed"/)
  assert.match(view, /class="day-chip__date"/)
  assert.match(style, /\.day-window\{display:flex;min-width:0;flex:1;gap:8rpx\}/)
  assert.match(style, /\.day-chip\{display:flex;min-width:0/)
  assert.match(style, /\.day-chip--pressed\{transform:scale\(\.96\)/)
  assert.match(style, /font-size:20rpx/)
})

test('customer surfaces keep neutral browsing, meaningful activity labels, and reachable membership controls', async () => {
  const [communityLogic, communityView, homeConfig, memberCenterLogic, orderLogic, orderStyle, profileLogic, profileStyle] = await Promise.all([
    read('miniprogram/pages/community/index.js'),
    read('miniprogram/pages/community/index.wxml'),
    read('miniprogram/pages/home/index.json'),
    read('miniprogram/pages/member-center/index.js'),
    read('miniprogram/pages/order/index.js'),
    read('miniprogram/pages/order/index.wxss'),
    read('miniprogram/pages/profile/index.js'),
    read('miniprogram/pages/profile/index.wxss'),
  ])

  assert.doesNotMatch(communityView, /<text>\{\{activities\.length\}\}<\/text>/)
  assert.match(communityView, /wx:if="\{\{item\.sequenceText\}\}" class="activity-sequence"/)
  assert.match(communityLogic, /Number\.isInteger\(Number\(item\.sortOrder\)\) && Number\(item\.sortOrder\) > 0/)
  assert.equal(JSON.parse(homeConfig).navigationBarTitleText, 'M-BOX')
  assert.doesNotMatch(profileLogic, /成长值待核验/)
  assert.doesNotMatch(memberCenterLogic, /成长值待核验/)
  assert.ok(profileLogic.includes("require('../../utils/member-card-progress')"))
  assert.doesNotMatch(profileLogic, /成长进度暂不可显示/)
  assert.match(profileStyle, /\.profile-member-card__top button, \.profile-member-card__foot button \{[^}]*min-height: 88rpx/)
  assert.match(profileStyle, /\.profile-member-card__foot \{ min-height: 88rpx/)
  assert.match(orderLogic, /const connectionError = session\.tableToken[\s\S]*?customerErrorMessage\(error, '桌台连接已失效，请重新扫描桌面二维码'\) : ''/)
  assert.match(orderStyle, /\.quick-service \{[^}]*display: grid[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)[^}]*gap: 12rpx/)
  assert.match(orderStyle, /\.quick-service button \{[^}]*width: 100%[^}]*min-height: 88rpx[^}]*background: transparent/)
  assert.match(orderStyle, /\.quick-service__surface \{[^}]*width: 100%[^}]*min-height: 64rpx[^}]*border-radius: 32rpx[^}]*background: #eef6f1/)
})

test('customer-only reservations stay executable, performances use the public schedule, and store contact is opt-in configured', async () => {
  const [reservationLogic, reservationView, orderLogic, homeLogic, miniApi, profileLogic, profileView, contactLogic, contactView, supportService, supportApi] = await Promise.all([
    read('miniprogram/pages/reservations/index.js'),
    read('miniprogram/pages/reservations/index.wxml'),
    read('miniprogram/pages/order/index.js'),
    read('miniprogram/pages/home/index.js'),
    read('miniprogram/utils/api.js'),
    read('miniprogram/pages/profile/index.js'),
    read('miniprogram/pages/profile/index.wxml'),
    read('miniprogram/pages/profile-contact/index.js'),
    read('miniprogram/pages/profile-contact/index.wxml'),
    read('server/normalized/customer-experience-service.ts'),
    read('server/normalized/customer-experience-api.ts'),
  ])
  assert.match(reservationLogic, /EXECUTABLE_RESERVATION_STATUSES/)
  assert.match(reservationLogic, /\['pending', 'confirmed'\]/)
  assert.match(reservationLogic, /cancelCustomerReservation/)
  assert.match(reservationLogic, /\(this\.dialogs \|\| wx\)\.showModal/)
  assert.match(reservationView, /bindtap="cancelReservation"/)
  assert.match(reservationView, /取消预约/)
  assert.match(miniApi, /async function cancelCustomerReservation/)
  assert.match(reservationView, /更想坐在哪里？/)
  assert.match(reservationView, /这次想怎样相聚？/)
  assert.match(reservationView, /choice-picker/)
  assert.match(reservationView, /bindchange="onSeatChange"/)
  assert.match(reservationView, /bindchange="onOccasionChange"/)
  assert.match(reservationView, /maxlength="80"/)
  assert.match(homeLogic, /getReservationPerformances\(shanghaiDate\(\)\)/)
  assert.match(miniApi, /if \(atTable\) return \(await request\('\/api\/guest\/performances\/today'\)\)\.data/)
  assert.match(miniApi, /return getReservationPerformances\(shanghaiDate\(\)\)/)
  assert.match(homeLogic, /pages\/performances\/index/)
  assert.match(homeLogic, /hasTarget/)
  assert.match(homeLogic, /softNetworkError/)
  assert.match(profileLogic, /openContact\(\)/)
  assert.match(profileLogic, /openCoupons\(\)/)
  assert.match(profileLogic, /requestSubscribeMessage/)
  assert.match(profileView, /联系我们/)
  assert.match(profileView, /我的偏好/)
  assert.match(profileView, /会员权益/)
  assert.match(profileView, /metric-label">积分/)
  assert.match(profileView, /metric-label">优惠券/)
  assert.match(profileView, /metric-label">成长值/)
  assert.doesNotMatch(profileView, /储值余额/)
  assert.doesNotMatch(profileLogic, /openBalance\(\)/)
  assert.match(profileView, /metric-icon">积/)
  assert.match(profileView, /超嗨活动/)
  assert.match(profileView, /loginSheetVisible/)
  assert.match(profileView, /login-sheet-mask/)
  assert.match(profileLogic, /requireMembership/)
  assert.match(profileLogic, /openLoginSheet/)
  assert.match(profileView, /login-action-link/)
  assert.match(profileLogic, /openReservations\(\)\s*\{\s*wx\.switchTab\(\{ url: '\/pages\/reservations\/index' \}\)/)
  assert.doesNotMatch(orderLogic, /requireMembershipLogin/)
  assert.match(orderLogic, /wx\.scanCode\(\{/)
  assert.doesNotMatch(reservationLogic, /membershipRequired|redirectToMembershipLogin/)
  assert.match(reservationLogic, /getWechatNotificationAuthorizations/)
  assert.match(reservationLogic, /getWechatMemberServiceNotificationAuthorizations/)
  assert.match(reservationLogic, /buildReservationSubscriptionPresentation/)
  assert.match(reservationLogic, /getWechatNotificationPrompt\('reservation_submit'\)/)
  assert.match(reservationLogic, /getWechatNotificationPrompt\('activity_registration'\)/)
  assert.match(reservationLogic, /getWechatNotificationPrompt\('order_checkout'\)/)
  assert.match(reservationLogic, /getWechatNotificationPrompt\('member_card'\)/)
  assert.match(reservationLogic, /RESERVATION_SUCCESS_SUBSCRIBE_TYPES/)
  assert.match(reservationLogic, /requestWechatSubscriptionFromTap/)
  assert.match(reservationLogic, /resolvePresentationOptions/)
  assert.match(reservationLogic, /completeReservationSubmit/)
  assert.match(reservationLogic, /submitReservation\(\)[\s\S]{0,1200}?requestWechatSubscriptionFromTap/)
  assert.match(reservationLogic, /completeReservationSubmit[\s\S]{0,900}?const customerName = this\.data\.customerName\.trim\(\)/)
  assert.match(reservationLogic, /completeReservationSubmit[\s\S]{0,900}?const contact = this\.data\.contact\.trim\(\)/)
  assert.match(reservationLogic, /completeReservationSubmit[\s\S]{0,1600}?createCustomerReservation/)
  assert.match(reservationLogic, /enablePerformanceNotification[\s\S]{0,1400}?requestWechatSubscriptionFromTap/)
  assert.doesNotMatch(reservationLogic, /enablePerformanceNotification[\s\S]{0,700}?tmplIds: \[option\.templateId\]/)
  assert.doesNotMatch(reservationView, /membership-gate|请先登录会员/)
  assert.doesNotMatch(profileView, /class="login-dock"/)
  assert.match(profileView, /授权手机号并加入/)
  assert.match(profileLogic, /quickLoginAndEnroll/)
  assert.match(profileView, /退出登录/)
  assert.match(profileLogic, /logoutMember/)
  assert.match(profileLogic, /restartAnonymousCustomerSession/)
  assert.match(profileView, /访客/)
  assert.match(profileView, /profile-member-card/)
  assert.doesNotMatch(profileView, /消息提醒/)
  assert.doesNotMatch(profileView, /活动、权益与等级/)
  assert.doesNotMatch(profileView, /我的资料/)
  assert.doesNotMatch(profileView, /了解个人信息处理范围/)
  assert.doesNotMatch(profileView, /personal-entry-section/)
  assert.doesNotMatch(profileView, /bindtap="openPoints">我的积分/)
  assert.doesNotMatch(profileView, /bindtap="openCoupons">我的优惠券/)
  assert.doesNotMatch(profileView, /bindtap="openBalance">我的余额/)
  assert.doesNotMatch(profileView, /openNotificationSettings/)
  assert.match(miniApi, /getWechatMemberServiceNotificationAuthorizations/)
  assert.match(miniApi, /recordWechatMemberServiceNotificationAuthorization/)
  assert.match(contactLogic, /wx\.makePhoneCall/)
  assert.match(contactLogic, /17621392152/)
  assert.match(contactLogic, /openCustomerServiceChat/)
  assert.match(contactView, /企业微信/)
  assert.match(contactView, /拨打/)
  assert.match(supportService, /customer\.support\.contact/)
  assert.match(supportApi, /\/staff\/customer-experience\/support-contact/)
})

test('subscription messages are requested from customer actions, not a settings-page application flow', async () => {
  const [subscriptionSource, notificationLogic, notificationView, activityLogic, orderLogic, orderView, orderStyle, profileLogic] = await Promise.all([
    read('miniprogram/utils/wechat-subscription.js'),
    read('miniprogram/pages/profile-notifications/index.js'),
    read('miniprogram/pages/profile-notifications/index.wxml'),
    read('miniprogram/pages/community-detail/index.js'),
    read('miniprogram/pages/order/index.js'),
    read('miniprogram/pages/order/index.wxml'),
    read('miniprogram/pages/order/index.wxss'),
    read('miniprogram/pages/profile/index.js'),
  ])
  const recorded = []
  const presented = []
  const helperModule = { exports: {} }
  vm.runInNewContext(subscriptionSource, {
    module: helperModule,
    require: name => name === './recoverable-command' ? { commandIdentityScope: () => 'fixture-owner' } : ({
      recordWechatNotificationAuthorization: async (input) => recorded.push({ kind: 'loyalty', ...input }),
      recordWechatMemberServiceNotificationAuthorization: async (input) => recorded.push({ kind: 'member_service', ...input }),
      recordReservationPerformanceNotificationAuthorization: async (input) => recorded.push({ kind: 'reservation_performance', ...input }),
    }),
    wx: {
      requestSubscribeMessage: ({ tmplIds, success }) => {
        presented.push(tmplIds)
        success(Object.fromEntries(tmplIds.map((templateId) => [templateId, 'accept'])))
      },
    },
    // The immediate successful recordings win the race; no real timer is
    // needed in this isolated helper contract test.
    setTimeout: () => 0,
  })
  const options = ['activity_registration_confirmed', 'member_benefit_issued', 'loyalty_points_credited', 'membership_tier_changed']
    .map((notificationType, index) => ({
      apiKind: index === 2 ? 'loyalty' : 'member_service', notificationType,
      policyId: `policy-${index}`, policyVersion: 1, templateId: `template-${index}`,
      authorizationVersion: 0, usesRemaining: 0, platformResult: null,
    }))
  const result = await helperModule.exports.requestWechatSubscription(options, options.map((item) => item.notificationType))
  assert.equal(result.presented, true)
  assert.equal(presented[0].length, 3)
  assert.equal(recorded.length, 3)
  const mixedOptions = [
    { apiKind: 'member_service', notificationType: 'activity_registration_confirmed', policyId: 'policy-a', policyVersion: 1, templateId: 'template-a', authorizationVersion: 0, usesRemaining: 0, platformResult: null },
    { apiKind: 'member_service', notificationType: 'member_benefit_issued', policyId: 'policy-b', policyVersion: 1, templateId: 'template-b', authorizationVersion: 1, usesRemaining: 1, platformResult: 'accept' },
    { apiKind: 'loyalty', notificationType: 'loyalty_points_credited', policyId: 'policy-c', policyVersion: 1, templateId: 'template-c', authorizationVersion: 1, usesRemaining: 1, platformResult: 'accept' },
  ]
  presented.length = 0
  recorded.length = 0
  await helperModule.exports.requestWechatSubscription(mixedOptions, [
    'activity_registration_confirmed', 'member_benefit_issued', 'loyalty_points_credited',
  ])
  assert.equal(presented[0].length, 3)
  assert.equal(recorded.length, 1)
  assert.match(subscriptionSource, /buildWechatSubscriptionPresentationOptions/)
  assert.match(subscriptionSource, /MAX_TEMPLATE_IDS_PER_REQUEST = 3/)
  assert.doesNotMatch(subscriptionSource, /Promise\.race\(/)
  assert.match(subscriptionSource, /recordingResults\.push\(await recordAuthorizationOutcome\(option, platformResult\)\)/)
  assert.doesNotMatch(notificationLogic, /enableOption|requestSubscribeMessage/)
  assert.doesNotMatch(notificationView, /可申请的提醒|开启提醒/)
  assert.match(subscriptionSource, /extractPromptPresentation/)
  assert.match(subscriptionSource, /subscriptionCandidates/)
  assert.match(subscriptionSource, /requestWechatSubscriptionFromTap/)
  assert.match(subscriptionSource, /buildActivitySubscriptionPresentation/)
  assert.match(subscriptionSource, /activity_performance_starting/)
  assert.match(subscriptionSource, /activity_schedule_changed/)
  assert.match(subscriptionSource, /4l6FLtKAkhYAb2v45G0NxaGAXmDsyi2gsD0F7H0h2Ag/)
  assert.match(subscriptionSource, /GQl7s-_G7gsUMliU7o_g3bstB9yXO6B2pctz1rwJMkg/)
  assert.match(activityLogic, /buildActivitySubscriptionPresentation/)
  assert.match(activityLogic, /ACTIVITY_REGISTRATION_SUBSCRIBE_TYPES/)
  assert.match(activityLogic, /getWechatNotificationPrompt\('activity_registration'\)/)
  assert.match(activityLogic, /extractPromptPresentation/)
  assert.match(activityLogic, /wechatSubscriptionPresentationOptions/)
  assert.doesNotMatch(activityLogic, /getWechatNotificationAuthorizations/)
  assert.match(activityLogic, /async offerActivityRegistrationNotifications\(\)[\s\S]{0,320}?requestWechatSubscription/)
  assert.match(activityLogic, /await this\.offerActivityRegistrationNotifications\(\)[\s\S]{0,700}?choosePayment\(pricing\)/)
  assert.doesNotMatch(activityLogic, /offerActivityPaymentNotifications/)
  assert.match(orderLogic, /extractPromptPresentation\(await getWechatNotificationPrompt\(\x27order_checkout\x27\)\)/)
  assert.match(orderLogic, /extractPromptPresentation\(await getWechatNotificationPrompt\(\x27order_selection\x27\)\)/)
  assert.match(orderLogic.slice(orderLogic.indexOf('async addProduct(event)'), orderLogic.indexOf('selectBundleChoice(event)')), /return this\.commitProductAdd\(productId/)
  assert.match(orderLogic, /async commitProductAdd\(productId,[\s\S]{0,900}?offerOrderNotifications\('order_selection', tableRequest\)/)
  assert.match(orderLogic, /async confirmBundleProduct\(\)[\s\S]{0,900}?commitProductAdd\(product\.productId/)
  const checkoutOpenStart = orderLogic.indexOf('async openCheckout()')
  const checkoutOpenEnd = orderLogic.indexOf('  closeCheckoutConfirm()', checkoutOpenStart)
  const checkoutConfirmStart = orderLogic.indexOf('async confirmCheckout()')
  const checkoutConfirmEnd = orderLogic.indexOf('  async retryCheckout(request)', checkoutConfirmStart)
  assert.ok(checkoutOpenStart >= 0 && checkoutOpenEnd > checkoutOpenStart)
  assert.ok(checkoutConfirmStart >= 0 && checkoutConfirmEnd > checkoutConfirmStart)
  const openCheckoutSource = orderLogic.slice(checkoutOpenStart, checkoutOpenEnd)
  const confirmCheckoutSource = orderLogic.slice(checkoutConfirmStart, checkoutConfirmEnd)
  assert.match(openCheckoutSource, /checkoutConfirmVisible:\s*true/)
  assert.doesNotMatch(openCheckoutSource, /checkoutSharedCart|submitOrder|prepareCheckoutUpgrade|offerOrderNotifications/)
  assert.match(confirmCheckoutSource, /await this\.submitOrder\(null, true, null, tableRequest, reviewedDraft\)/)
  assert.doesNotMatch(confirmCheckoutSource, /offerOrderNotifications|requestWechatSubscription/)
  assert.doesNotMatch(confirmCheckoutSource, /prepareCheckoutUpgrade|upgradeOffer/)
  assert.match(orderView, /class="cart-overview__amount"><text>\{\{cartTotalCompact\}\}<\/text>/)
  assert.match(orderView, /wx:if="\{\{checkoutConfirmVisible\}\}"[\s\S]*?关闭[\s\S]*?确认支付/)
  assert.match(orderView, /class="checkout-confirm__close compact-text-action"[\s\S]{0,220}?bindtap="closeCheckoutConfirm"[\s\S]{0,80}?>关闭<\/button>/)
  assert.doesNotMatch(orderView.slice(orderView.indexOf('class="checkout-confirm sheet-mask"'), orderView.indexOf('wx:if="{{checkoutMemberInviteVisible}}"')), /确认后调起微信支付|核对本桌渠道优惠|继续加购/)
  assert.match(orderStyle, /\.checkout-confirm__sheet\s*\{[^}]*display:\s*grid;[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\);[^}]*max-height:\s*100%;[^}]*overflow:\s*hidden;/)
  assert.match(orderStyle, /\.checkout-confirm__sheet \.checkout-confirm__lines\s*\{[^}]*height:\s*100%;[^}]*min-height:\s*0;/)
  assert.match(orderStyle, /\.checkout-confirm__close-slot\s*\{[^}]*flex:\s*none;[^}]*min-width:\s*44px;/)
  assert.match(orderStyle, /\.checkout-confirm__close-slot \.checkout-confirm__close\s*\{[^}]*min-width:\s*44px;[^}]*height:\s*44px;[^}]*color:\s*#62594f;/)
  assert.match(orderStyle, /\.cart-summary\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 96px;/)
  assert.match(orderStyle, /\.checkout-button\s*\{[^}]*min-height:\s*44px;[^}]*white-space:\s*normal;/)
  assert.match(orderStyle, /@media \(max-width: 360px\)[\s\S]*?\.checkout-confirm__line\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\);/)
  assert.doesNotMatch(orderStyle, /\.cart-overview__copy\s*>\s*text:last-child\s*\{[^}]*display:\s*none/)
  assert.match(orderStyle, /\.checkout-confirm__footer\s*\{[\s\S]*?justify-content:\s*flex-end;/)
  assert.match(orderStyle, /\.checkout-confirm__footer button\s*\{[\s\S]*?width:\s*176rpx;[\s\S]*?min-height:\s*76rpx;/)
  assert.match(orderView, /wx:if="\{\{paymentResult\}\}"[\s\S]*?查看本桌账单[\s\S]*?继续付款/)
  assert.match(orderLogic, /async confirmPaymentOutcome\([\s\S]*?orderPaymentResult\(order\)/)
  assert.match(orderLogic, /failureCode === 'network_rejected'/)
  assert.match(orderLogic, /当前网络未通过支付验证/)
  assert.match(orderLogic, /扫码、POS 或现金收款/)
  assert.match(orderLogic, /applyWechatSubscriptionOutcomes\(\s*this\.data\.wechatNotificationPromptOptions, result\.outcomes,?\s*\)/)
  assert.match(orderLogic, /applyWechatSubscriptionOutcomes\(\s*this\.data\.wechatOrderSelectionPromptOptions, result\.outcomes,?\s*\)/)
  const paymentActionStart = orderLogic.indexOf('async handlePaymentAction')
  const paymentActionEnd = orderLogic.indexOf('async offerOrderNotifications')
  const paymentActionSource = orderLogic.slice(paymentActionStart, paymentActionEnd)
  assert.match(paymentActionSource, /wx\.requestPayment[\s\S]*?offerOrderNotifications\('order_checkout', activeRequest\)[\s\S]*?confirmPaymentOutcome/)
  assert.match(profileLogic, /getWechatNotificationPrompt\('coupon_open'\)/)
  const couponAction = profileLogic.slice(profileLogic.indexOf('  async openCoupons()'), profileLogic.indexOf('  openNotificationSettings()'))
  assert.match(couponAction, /await requestWechatSubscription\(options\)/)
})

test('WeChat community loads actual activities without Intl or a performance dependency', async () => {
  const format = {exports:{}}
  vm.runInNewContext(await read('miniprogram/utils/format.js'),{module:format})
  const display = {exports:{}}
  vm.runInNewContext(await read('miniprogram/utils/activity-display.js'),{module:display,require:()=>format.exports})
  const errors = {exports:{}}
  vm.runInNewContext(await read('miniprogram/utils/customer-error.js'),{module:errors})
  let page, performanceCalls=0, fail=false
  const activity={publicId:'community-test',title:'城市漫游',kind:'city_walk',status:'published',startsAt:'2099-01-01T10:00:00+08:00',endsAt:'2099-01-01T12:00:00+08:00',feeAmountMinor:0,assemblyLocation:'集合点'}
  const context=vm.createContext({
    Page(value){page=value;page.setData=patch=>Object.assign(page.data,patch)},
    require(name){ if (name === './format') return actualMiniFormat;
      if(name.endsWith('/api'))return {
        getTableTicketOffers:async()=>[],getActivities:async()=>{if(fail)throw new Error('Intl is not defined');return [activity]},
        getActivityRegistrations:async()=>[{activityPublicId:'community-test',status:'confirmed'}],
        getMiniBootstrap:async()=>({membership:{memberNo:'test'},membershipTerms:{version:1}}),
        getReservationPerformances:async()=>{performanceCalls++;return []},
      }
      if(name.endsWith('/format'))return format.exports
      if(name.endsWith('/activity-display'))return display.exports
      if(name.endsWith('/customer-error'))return errors.exports
      if(name.endsWith('/media'))return {publicImageUrl:()=>''}
      return {}
    },
  })
  vm.runInContext('delete globalThis.Intl',context)
  vm.runInContext(await read('miniprogram/pages/community/index.js'),context)
  await page.load()
  assert.equal(page.data.error,'')
  assert.equal(page.data.activities[0].publicId,'community-test')
  assert.equal(page.data.activities[0].registrationText,'已报名')
  assert.equal(performanceCalls,0)
  fail=true;await page.load()
  assert.equal(page.data.loading,false)
  assert.equal(page.data.error,'活动或会员服务暂时没有接上')
  fail=false;await page.load();assert.equal(page.data.error,'')
  const template=await read('miniprogram/pages/community/index.wxml')
  assert.doesNotMatch(template,/ops-section|openPerformances|openReservations|openOrder|今晚现场|今晚菜单与套餐/)
  assert.match(template,/wx:elif="\{\{error\}\}"[^>]*action-text="重新加载"[^>]*bindaction="load"/)
  assert.match(template,/wx:if="\{\{!loading && !error && !activities.length && !ticketShows.length\}\}"[^>]*class="community-quiet"/)
})

test('WeChat customer errors hide JavaScript reference failures while preserving business messages',async()=>{
  const module={exports:{}}
  vm.runInNewContext(await read('miniprogram/utils/customer-error.js'),{module})
  const message=module.exports.customerErrorMessage
  assert.equal(message({message:'Intl is not defined'},'活动暂时无法读取'),'活动暂时无法读取')
  for (const detail of ['request:fail timeout', '服务接口配置异常', '数据库字段不存在', '请求失败 HTTP 500']) {
    assert.equal(message({message:detail},'活动暂时无法读取'),'活动暂时无法读取')
  }
  assert.equal(message({message:'当前活动已结束'},'活动暂时无法读取'),'当前活动已结束')
})

test('浏览与已开台菜单都能从门票读取失败恢复到原分类或确认无票', async () => {
  const state = catalog.menuCategoryState
  const dishes = [{categoryCode:'drink', categoryName:'软饮'}]
  const tickets = [{categoryCode:'show', categoryName:'门票'}]
  for (const seated of [false, true]) {
    const failed = state(dishes,'all','all',seated,[],{ticketCategoryCode:'@tickets'},true)
    assert.ok(failed.categories.some(row => row.name === '门票'))
    const recovered = state(dishes,'@tickets','all',seated,tickets,failed,false)
    assert.equal(recovered.selectedCategory, 'show')
    const empty = state(dishes,'show','all',seated,[],recovered,false)
    assert.equal(empty.selectedCategory, 'show')
    assert.ok(empty.categories.some(row => row.name === '软饮'))
  }
})
