const { money } = require('../../utils/format')
const { publicImageUrl } = require('../../utils/media')
const { getRuntimeConfig } = require('../../config/index')

const LEGACY_MENU_CATEGORY_HIERARCHY = Object.freeze({
  cocktail: { name: '鸡尾酒', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 10 },
  beer: { name: '啤酒', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 20 },
  wine: { name: '葡萄酒', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 30 },
  sparkling: { name: '起泡酒', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 40 },
  whisky: { name: '威士忌', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 50 },
  spirits: { name: '烈酒', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 60 },
  non_alcoholic: { name: '无酒精', parentCode: 'drinks', parentName: '酒水', parentSortOrder: 20, sortOrder: 70 },
  fruit: { name: '鲜果', parentCode: 'food', parentName: '鲜果与冷食', parentSortOrder: 30, sortOrder: 10 },
  cold_food: { name: '冷食', parentCode: 'food', parentName: '鲜果与冷食', parentSortOrder: 30, sortOrder: 20 },
  snack: { name: '小食', parentCode: 'food', parentName: '鲜果与冷食', parentSortOrder: 30, sortOrder: 30 },
})

function compactMoney(amount) {
  const minor = Number(amount || 0)
  if (!Number.isSafeInteger(minor)) return money(amount)
  const absolute = Math.abs(minor)
  const yuan = Math.floor(absolute / 100)
  const cents = absolute % 100
  const grouped = String(yuan).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${minor < 0 ? '-' : ''}¥${grouped}${cents ? `.${String(cents).padStart(2, '0')}` : ''}`
}

function bundleValuePresentation(item) {
  const amountMinor = Number(item.amountMinor)
  const configurable = Array.isArray(item.bundleChoiceGroups) && item.bundleChoiceGroups.length > 0
  const separateAmountMinor = Number(configurable ? item.separateAmountFromMinor : item.separateAmountMinor)
  const savingsAmountMinor = Number(configurable ? item.savingsFromMinor : item.savingsAmountMinor)
  const discountVisible = item.productKind === 'bundle'
    && Number.isSafeInteger(amountMinor) && amountMinor >= 0
    && Number.isSafeInteger(separateAmountMinor) && separateAmountMinor > amountMinor
    && Number.isSafeInteger(savingsAmountMinor) && savingsAmountMinor === separateAmountMinor - amountMinor
  return {
    discountVisible,
    separatePriceText: discountVisible ? compactMoney(separateAmountMinor) : '',
    savingsText: discountVisible ? `${configurable ? '至少省' : '组合省'} ${compactMoney(savingsAmountMinor)}` : '',
  }
}

// A merchant's group name can contain an outdated count. Only use it to
// identify the subject. The selectable options and selectionCount set the rule.
function bundleCard(item) {
  const groups = item.bundleChoiceGroups || []
  const card = {
    price: compactMoney(item.amountMinor),
    choice: groups.length ? '套餐组合 · 需选款' : '套餐组合 · 固定搭配',
    comparison: groups.length ? '单点 %1 起' : '单点合计 %1',
  }
  if (groups.length !== 1) return card
  const { name, options, selectionCount } = groups[0]
  if (!Array.isArray(options) || !Number.isInteger(selectionCount) || selectionCount < 1) return card
  // Outside service hours show the configured set. During service don't
  // advertise sold-out options as choices.
  const total = item.available ? options.filter(option => option.available !== false).length : options.length
  if (total < selectionCount) return card
  card.choice = /^饮品(?:[一二三四五六七八九十0-9]+选[一二三四五六七八九十0-9]+)?$/.test(String(name || '').replace(/\s/g, ''))
    ? '饮品 %1 选 %2' : '%1 选 %2'
  card.total = total
  card.count = selectionCount
  return card
}

function salesTimeText(item) {
  const source = String(item.supplyDescription || item.availabilityDetail || '').trim()
  const description = source.match(/供应条件（([^）]+)）：([^。]+)/)
  if (description) {
    const zone = description[1].split('，')[0]
    return (zone === '北京时间' ? '' : zone + ' ') + description[2].replace(/^每天\s+/, '')
  }
  // Older responses can contain a dated window without the supply header.
  if (/\d{2}:\d{2}/.test(source)) return source.replace(/^[^。]*。/, '').replace(/。请.*$/, '').replace(/[。；]+$/, '').trim()
  if (item.availableFrom && item.availableUntil) {
    const from = String(item.availableFrom).slice(0, 5), until = String(item.availableUntil).slice(0, 5)
    return from + '–' + (until <= from ? '次日' : '') + until
  }
  return ''
}

function menuAvailability(item) {
  if (item.available) return { text: '可点', detail: '当前桌可直接加入购物车' }
  if (item.availabilityStatus === 'configuration_incomplete') {
    return { text: '暂不可点', detail: '这款暂未开放' }
  }
  if (item.availabilityStatus === 'inventory_unavailable') {
    return { text: '已售罄', detail: '这款暂时售罄' }
  }
  if (item.availabilityStatus === 'scheduled') {
    if (item.availabilityDetail) return { text: '暂不可点', detail: item.availabilityDetail }
    const range = item.availableFrom && item.availableUntil ? `供应时间 ${item.availableFrom}-${item.availableUntil}` : '当前不在供应时段'
    return { text: '暂不可点', detail: range }
  }
  return { text: '暂不可点', detail: '当前暂不能下单' }
}

// Compatibility with a backend that predates the negotiated table menu.
function legacyMenuTier(item, salesTime) {
  if (!item.available) return 2
  const ranges = salesTime.match(/\d{2}:\d{2}[–-](?:次日)?\d{2}:\d{2}/g) || []
  return ranges.some(range => range.slice(0, 5) !== range.slice(-5)) ? 0 : 1
}

function menuProducts(items, firstPageProducts, prioritizeAvailable = false) {
  // Pagination retains the first record for each ID. Reuse its view model only
  // when finishing that same read, including any thumbnail fallback already shown.
  const firstPage = firstPageProducts && new Map(firstPageProducts.map(item => [item.productId, item]))
  const {apiBaseUrl} = getRuntimeConfig()
  const serverOrdered = prioritizeAvailable && items?.length > 0
    && items.every(item => Number.isInteger(item.menuPosition) && item.menuPosition > 0 && Number.isInteger(item.menuTier))
  const products = (items || []).map((item) => {
    if (firstPage && firstPage.has(item.productId)) return firstPage.get(item.productId)
    const availability = menuAvailability(item)
    const salesTime = salesTimeText(item)
    const categoryName = customerCategoryName(item)
    return Object.assign({}, item, bundleValuePresentation(item), {
      categoryName,
      ...(categoryName !== item.categoryName ? { sourceCategoryName: item.categoryName || '' } : {}),
      tasteLabels: [...new Set((Array.isArray((item.recommendation || {}).tasteTags) ? item.recommendation.tasteTags : []).map(tag => ({ refreshing: '清爽', layered: '层次丰富', strong: '浓郁' })[tag]).filter(Boolean))].concat(
        ['acidity','sweetness'].filter(key => item.tasteProfile && Number.isInteger(item.tasteProfile[key]) && item.tasteProfile[key]>=0 && item.tasteProfile[key]<=5)
          .map(key => `${key==='acidity'?'酸度':'甜度'} ${item.tasteProfile[key]}/5`)),
      priceText: money(item.amountMinor),
      selectionActionText: (item.bundleChoiceGroups || []).length ? '选款并加入' : '加入购物车',
      ...(item.productKind === 'bundle' ? { bundleCard: bundleCard(item) } : {}),
      includedText: (item.bundleComponents || []).map((line) => `${line.name || '组合内容'}×${line.quantity || 1}`).join(' · '),
      imageUrl: publicImageUrl(item.imageUrl, undefined, apiBaseUrl),
      listImageUrl: publicImageUrl(item.imageUrl, 'menu', apiBaseUrl),
      salesTimeText: salesTime,
      saleRank: serverOrdered ? item.menuTier : legacyMenuTier(item, salesTime),
      scheduledDisplay: !item.available && item.availabilityStatus === 'scheduled' && !!salesTime,
      availabilityText: availability.text,
      availabilityDetail: availability.detail,
      bundleChoiceGroups:(item.bundleChoiceGroups||[]).map((group)=>Object.assign({},group,{
        options:(group.options||[]).map((option)=>Object.assign({},option,{ selected:false })),
      })),
    })
  })
  if (serverOrdered) return products
  return products.sort((left, right) => {
    if (prioritizeAvailable && left.saleRank !== right.saleRank) return left.saleRank - right.saleRank
    const bundleOrder = Number(right.productKind === 'bundle') - Number(left.productKind === 'bundle')
    return bundleOrder || (left.sortOrder || 0) - (right.sortOrder || 0)
  })
}

function categoryText(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : ''
  return text || fallback
}

// Store codes accept letters, digits, dots, dashes and underscores. Keep virtual
// navigation keys separate from merchant-defined categories with the same name.
function menuNavigationCode(code, name) {
  if (code === 'all' || code === 'recommendation') return '@category:' + code
  if (code === 'other' && name === '其他') return '@other'
  return code
}

function hasCatalogCategory(item) {
  return Boolean(item && (Number.isInteger(item.categorySortOrder) || item.categoryParentName))
}

function legacyMenuValue(entries, code) {
  return Object.prototype.hasOwnProperty.call(entries, code) ? entries[code] : undefined
}

function customerCategoryName(item) {
  const categoryCode = categoryText(item && item.categoryCode, 'other').toLowerCase()
  const categoryName = categoryText(item && (item.sourceCategoryName ?? item.categoryName), '')
  const legacyCategory = legacyMenuValue(LEGACY_MENU_CATEGORY_HIERARCHY, categoryCode)
  // Old servers may echo an operational category code as its display name.
  // Do not expose that code to customers while the server is being upgraded;
  // the category configuration becomes authoritative as soon as it is present.
  if (categoryName && hasCatalogCategory(item)) return categoryName
  if (!categoryName || categoryName.toLowerCase() === categoryCode) return legacyCategory ? legacyCategory.name : '其他'
  return categoryName
}

function menuCategoryIdentity(item) {
  const categoryCode = categoryText(item && item.categoryCode, 'other')
  const normalizedCategoryCode = categoryCode.toLowerCase()
  const rawCategoryName = categoryText(item && (item.sourceCategoryName ?? item.categoryName), '')
  const categoryName = customerCategoryName(item)
  const parentCode = categoryText(item && item.categoryParentCode, '')
  const parentName = categoryText(item && item.categoryParentName, '')
  const configured = rawCategoryName && hasCatalogCategory(item)
  // Older catalogues may only supply an internal code for a bundle.
  if (item && item.productKind === 'bundle' && !parentCode
    && !configured && (!rawCategoryName || rawCategoryName.toLowerCase() === normalizedCategoryCode)) {
    return { topCode: 'bundles', topName: '套餐组合', topSortOrder: -0.5,
      childCode: '', childName: '', childSortOrder: 0 }
  }
  const categorySortOrder = Number.isFinite(Number(item && item.categorySortOrder))
    ? Number(item.categorySortOrder) : 9000
  const topCategorySortOrder = Number.isFinite(Number(item && item.topCategorySortOrder))
    ? Number(item.topCategorySortOrder) : categorySortOrder
  const legacyCategory = legacyMenuValue(LEGACY_MENU_CATEGORY_HIERARCHY, normalizedCategoryCode)
  // Only synthesize customer groups for old responses without category configuration.
  // Explicit names and parent codes are authoritative, including the default food/drinks roots.
  const customerGroups = {
    cocktail: ['cocktails', '鸡尾酒', 10], beer: ['beers', '啤酒', 20],
    wine: ['wines', '葡萄酒与起泡酒', 30], sparkling: ['wines', '葡萄酒与起泡酒', 30],
    whisky: ['spirits_menu', '威士忌与烈酒', 40], spirits: ['spirits_menu', '威士忌与烈酒', 40],
    fruit: ['food_menu', '小食与果盘', 50], cold_food: ['food_menu', '小食与果盘', 50],
    snack: ['food_menu', '小食与果盘', 50], non_alcoholic: ['soft_drinks', '无酒精饮品', 60],
  }
  const customerGroup = legacyMenuValue(customerGroups, normalizedCategoryCode)
  if (!configured && customerGroup && parentCode === ''
    && (!rawCategoryName || rawCategoryName.toLowerCase() === normalizedCategoryCode)) {
    return { topCode: customerGroup[0], topName: customerGroup[1], topSortOrder: customerGroup[2],
      childCode: normalizedCategoryCode, childName: categoryName, childSortOrder: categorySortOrder }
  }
  const legacyUnparentedCategory = !configured && parentCode === '' && legacyCategory
    && (!rawCategoryName || rawCategoryName.toLowerCase() === normalizedCategoryCode)
  if (legacyUnparentedCategory) {
    return {
      topCode: legacyCategory.parentCode,
      topName: legacyCategory.parentName,
      topSortOrder: legacyCategory.parentSortOrder,
      childCode: normalizedCategoryCode,
      childName: legacyCategory.name,
      childSortOrder: Number.isFinite(Number(item && item.categorySortOrder))
        ? Number(item.categorySortOrder) : legacyCategory.sortOrder,
    }
  }
  const legacyUnconfigured = parentCode === '' && categoryName === '其他' && !configured
  if (legacyUnconfigured) {
    return {
      topCode: '@uncategorized',
      topName: '未分类',
      topSortOrder: 9000,
      childCode: '',
      childName: '',
      childSortOrder: 9000,
    }
  }
  return {
    topCode: menuNavigationCode(parentCode || categoryCode, parentName || categoryName),
    topName: parentName || categoryName,
    topSortOrder: topCategorySortOrder,
    childCode: parentCode ? menuNavigationCode(categoryCode, categoryName) : '',
    childName: parentCode ? categoryName : '',
    childSortOrder: categorySortOrder,
  }
}

function menuCategoryState(products, selectedTopCategory, selectedSubcategory, connected = false, tickets = [], ticketState = {}, readError = ticketState.ticketReadError) {
  const previousTicketCode = readError || selectedTopCategory === ticketState.ticketCategoryCode ? ticketState.ticketCategoryCode : ''
  const roots = new Map()
  const childrenByRoot = new Map()
  const rootsWithDirectItems = new Set()
  const timedRoots = new Set()
  const timedChildren = new Set()
  const categoryOrder = (left, right, timed) => Number(timed.has(right.code)) - Number(timed.has(left.code))
    || left.sortOrder - right.sortOrder || left.name.localeCompare(right.name, 'zh-CN')
  ;(products || []).concat(tickets.filter(ticket => ticket.categoryCode)).forEach((item) => {
    const category = menuCategoryIdentity(item)
    if (item.productKind === 'bundle') {
      if (category.topCode !== 'bundles') rootsWithDirectItems.add('bundles')
      if (connected && item.saleRank === 0) timedRoots.add('bundles')
    }
    if (!category.childCode) rootsWithDirectItems.add(category.topCode)
    if (connected && item.saleRank === 0) {
      timedRoots.add(category.topCode)
      timedChildren.add(category.childCode)
    }
    const existingRoot = roots.get(category.topCode)
    if (!existingRoot || category.topSortOrder < existingRoot.sortOrder) {
      const monthly = /^(\d{1,2}月限定)(.{1,4})$/.exec(category.topName)
      roots.set(category.topCode, { code: category.topCode, name: category.topName, buttonLabels: (category.childCode ? item.categoryParentButtonLabels : item.categoryButtonLabels) || {}, monthLabel: monthly ? monthly[1] : '', monthSubject: monthly ? monthly[2] : '', sortOrder: category.topSortOrder })
    }
    if (category.childCode) {
      const children = childrenByRoot.get(category.topCode) || new Map()
      const existingChild = children.get(category.childCode)
      if (!existingChild || category.childSortOrder < existingChild.sortOrder) {
        children.set(category.childCode, { code: category.childCode, name: category.childName, buttonLabels: item.categoryButtonLabels || {}, sortOrder: category.childSortOrder })
      }
      childrenByRoot.set(category.topCode, children)
    }
  })
  // Keep the all-bundles shortcut even if every bundle belongs to a store category.
  if (rootsWithDirectItems.has('bundles') && !roots.has('bundles')) {
    roots.set('bundles', { code: 'bundles', name: '套餐组合', sortOrder: -0.5 })
  }
  const configuredTickets = Array.from(roots.values()).find(category => category.name === '门票')
  // A renamed store category must not inherit the old ticket shortcut.
  const fallbackTicketCode = previousTicketCode && !roots.has(previousTicketCode) ? previousTicketCode : '@tickets'
  const ticketCategoryCode = configuredTickets ? configuredTickets.code : fallbackTicketCode
  if (configuredTickets && tickets.some(ticket => !ticket.categoryCode || menuCategoryIdentity(ticket).topCode !== ticketCategoryCode)) {
    rootsWithDirectItems.add(ticketCategoryCode)
  }
  if ((tickets.length || previousTicketCode) && !roots.has(ticketCategoryCode)) roots.set(ticketCategoryCode, {code: ticketCategoryCode, name: '门票', sortOrder: -1})
  // Keep the full catalogue independent from the connected-only recommendation tab.
  const leadingCategories = [{ code: 'all', name: '全部', sortOrder: -2 }]
  const categories = leadingCategories.concat(
    Array.from(roots.values()).sort((left, right) => categoryOrder(left, right, timedRoots)),
  )
  if (previousTicketCode && selectedTopCategory === previousTicketCode) selectedTopCategory = ticketCategoryCode
  const fallbackTopCode = 'all'
  const topCode = (connected && selectedTopCategory === 'recommendation')
    || categories.some((item) => item.code === selectedTopCategory) ? selectedTopCategory : fallbackTopCode
  const children = topCode === 'all'
    ? []
    : Array.from((childrenByRoot.get(topCode) || new Map()).values())
      .sort((left, right) => categoryOrder(left, right, timedChildren))
  // A sole child is still a named store destination. Add “全部” only if it
  // offers a different view (siblings, or items assigned directly to the root).
  const showAllChildren = children.length > 1 || (children.length === 1 && rootsWithDirectItems.has(topCode))
  const subcategories = showAllChildren ? [{ code: 'all', name: '全部', sortOrder: -1 }, ...children] : children
  const subcategoryCode = subcategories.some((item) => item.code === selectedSubcategory)
    ? selectedSubcategory : 'all'
  return {
    categories,
    ticketCategoryCode,
    selectedSubcategoryName: (subcategories.find((item) => item.code === subcategoryCode) || {name:'全部'}).name,
    selectedCategory: topCode,
    subcategories,
    selectedSubcategory: subcategoryCode,
  }
}

function menuCategoryDisplayName(name, labels, view) {
  const label = labels?.[view.uiLanguage || 'zh'] || view.uiNames?.[name] || view.uiLabels?.[name]
  return typeof label === 'string' ? label : name
}

module.exports = {
  menuProducts, menuCategoryState, menuCategoryIdentity, menuCategoryDisplayName,
  compactMoney, bundleValuePresentation,
}
