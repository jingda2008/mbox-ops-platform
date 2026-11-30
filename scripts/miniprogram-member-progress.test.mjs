import { memberGuardFixture } from './miniprogram-member-guard-fixture.mjs'
const memberGuards = memberGuardFixture()
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8')
const progress = { rollingGrowth: 0, upgradeThreshold: 2000, nextTier: 'silver', upgradeRemaining: 2000, evaluationWindowMonths: 12 }

async function harness(name, bootstrap = async () => ({}), platform = 'miniprogram', overrides = {}) {
  let page
  const source = await read(`${platform}/pages/${name}/index.js`)
  const platformHelper = { exports: {} }
  const helperSource = (await read(`${platform}/utils/member-card-progress.js`))
    .replace('export { memberCardProgress, progressNumber }', 'module.exports = { memberCardProgress, progressNumber }')
  vm.runInNewContext(helperSource, { module: platformHelper })
  const navigation = []
  const runtime = { getStorageSync: () => '', removeStorageSync: () => {},
    showModal: ({ success }) => success({ confirm: true }), showToast: () => {},
    navigateTo: target => navigation.push(target.url) }
  const api = new Proxy({
    getMiniBootstrap: bootstrap,
    getCustomerPreferenceFacts: async () => ({ facts: [], sources: [] }),
    getChannelWalletPage: async () => ({ items: [], nextCursor: null }),
    getReservations: async () => ({ reservations: [] }),
    getRedemptionCatalog: async () => ({ items: [] }),
    ...overrides,
  }, { get: (o, k) => o[k] || (async () => []) })
  const fallback = new Proxy({
    commandIdentityScope: () => runtime.getStorageSync('mbox.wechat.identity.principal.v1')?.principalId || 'visitor',
    getTableConnection: () => ({ status: 'none' }),
    readWechatPhoneAuthorization: () => ({code:'phone-authorized'}),
    obtainAlipayPhoneAuthorization: async () => ({code:'phone-authorized'}),
    customerErrorMessage: e => e.message,
    mergeWechatNotificationPromptOptions: () => [],
    mergeAlipayNotificationPromptOptions: () => [],
    requestWechatSubscription: async () => ({}),
    requestAlipaySubscription: async () => ({}),
    extractPromptPresentation: () => [],
    rememberPresentationOptions: () => {},
  }, { get: (o, k) => o[k] || (() => undefined) })
  const view = vm.runInNewContext(source + '\n;membershipView', {
    Page: definition => { page = definition }, wx: runtime,
    require: path => memberGuards[path.split('/').pop()] || (path.endsWith('/member-card-progress') ? platformHelper.exports
      : path.endsWith('/api') ? api : path.endsWith('/platform') ? runtime : fallback),
  })
  page.setData = patch => Object.assign(page.data, patch)
  return { view, page, navigation, runtime }
}

for (const platform of ['miniprogram', 'alipay-miniprogram']) {
for (const name of ['profile', 'member-center']) {
  test(`${platform}/${name}: zero growth displays the full track and authoritative target`, async () => {
    const { view } = await harness(name, undefined, platform)
    const result = view({ level: 'member', tierProgress: progress })
    assert.equal(result.cardProgressAvailable, true)
    assert.equal(result.cardProgressPercent, 0)
    assert.equal(result.cardGrowthText, '成长值 0 / 2,000')
    assert.equal(result.cardDifferenceText, platform === 'miniprogram' ? '距银卡还差 2,000 成长值' : '距银卡还差 2,000')
    assert.equal(result.cardProgressRetry, platform === 'miniprogram' ? undefined : false)
    assert.equal(result.qualificationGrowth, 0)
  })

  test(`${platform}/${name}: missing and invalid growth never masquerade as zero or complete`, async () => {
    const { view } = await harness(name, undefined, platform)
    for (const tierProgress of [null, undefined, {}, ...[null, undefined, '', ' ', false, NaN, Infinity, 'bad'].map(rollingGrowth => ({ ...progress, rollingGrowth }))]) {
      const result = view({ level: 'member', tierProgress })
      assert.equal(result.cardProgressAvailable, false)
      assert.equal(result.cardProgressRetry, platform === 'miniprogram' ? undefined : true)
      assert.equal(result.cardGrowthText, '成长进度暂未读取')
      assert.equal(result.qualificationGrowth, null)
    }
  })

  test(`${platform}/${name}: policy unavailable is explicit; a missing target cannot imply 100%`, async () => {
    const { view } = await harness(name, undefined, platform)
    const unavailable = view({ level: 'member', tierProgress: null, tierProgressStatus: 'rules_unavailable' })
    assert.equal(unavailable.cardDifferenceText, '升级规则待公布')
    assert.equal(unavailable.cardProgressAvailable, false)
    assert.equal(unavailable.cardNextTierText, '')
    for (const upgradeThreshold of [null, undefined, 0, -1, '', 'invalid']) {
      const result = view({ level: 'member', tierProgress: { ...progress, upgradeThreshold } })
      assert.equal(result.cardProgressAvailable, false)
      assert.equal(result.cardProgressPercent, 0)
      assert.equal(result.cardGrowthText, '成长值 0')
    }
  })

  test(`${platform}/${name}: ordinary, completed and highest tier progress remain accurate`, async () => {
    const { view } = await harness(name, undefined, platform)
    for (const [growth, expected] of [[680, 34], [2000, 100], [3000, 100], [-10, 0], ['0', 0]]) {
      assert.equal(view({ level: 'member', tierProgress: { ...progress, rollingGrowth: growth } }).cardProgressPercent, expected)
    }
    assert.match(view({ level: 'member', tierProgress: { ...progress, rollingGrowth: 2000 } }).cardDifferenceText, /成长值条件/)
    const gold = view({ level: 'gold', tierProgress: { ...progress, nextTier: null, upgradeThreshold: null } })
    assert.equal(gold.cardProgressPercent, 100)
    assert.equal(gold.cardDifferenceText, '金卡等级已达成')
    assert.equal(gold.cardNextTierText, '')
  })

  test(`${platform}/${name}: track is unconditional, zero fill is empty, and retry is connected`, async () => {
    const prefix = name === 'profile' ? 'profile-member-card' : 'member-card'
    const template = await read(`${platform}/pages/${name}/index.${platform === 'miniprogram' ? 'wxml' : 'axml'}`)
    const style = await read(`${platform}/pages/${name}/index.${platform === 'miniprogram' ? 'wxss' : 'acss'}`)
    const track = template.match(new RegExp(`<view[^>]*class="${prefix}__track"[^>]*>`))[0]
    assert.doesNotMatch(track, /(?:wx|a):if/)
    if (platform === 'miniprogram') assert.doesNotMatch(template, /cardProgressRetry|重新读取进度/)
    else assert.match(template, /(?:wx|a):if="\{\{membership.cardProgressRetry\}\}"[^>]*(?:bindtap|onTap)="load"/)
    assert.doesNotMatch(style.match(new RegExp(`\\.${prefix}__track view \\{[^}]+\\}`))[0], /min-width: [1-9]/)
    assert.equal(typeof (await harness(name, undefined, platform)).page.load, 'function')
  })
}

}

test('member center retry recovers missing progress to real zero; network error stays explicit', async () => {
  let attempt = 0
  const { page } = await harness('member-center', async () => {
    attempt++
    if (attempt === 2) throw new Error('offline')
    return { membership: { level: 'member', tierProgress: attempt === 1 ? null : progress } }
  })
  await page.load()
  assert.equal(page.data.membership.cardProgressAvailable, false)
  await page.load()
  assert.ok(page.data.error)
  await page.load()
  assert.equal(page.data.error, '')
  assert.equal(page.data.membership.cardProgressAvailable, true)
  assert.equal(page.data.membership.cardProgressPercent, 0)
  assert.equal(page.data.membership.cardProgressRetry, undefined)
})

for (const view of ['profile', 'member-center']) test('WeChat '+view+' adds each pending channel coupon once across pages and refreshes on return', async () => {
  const requests = []
  let benefits = [], claimed = true
  const { page } = await harness(view, async () => response(0), 'miniprogram', {
    getCustomerBenefits: async () => benefits,
    getChannelWalletPage: async ({ status, cursor }) => {
      assert.equal(status, 'available')
      requests.push(cursor)
      if (!claimed) return { items: [], nextCursor: null }
      if (!cursor) return { items: [{ id: 'first', offer: { quantity: 5 } }], nextCursor: 'after-first' }
      return { items: [{ id: 'first' }, { id: 'second' }], nextCursor: null }
    },
  })
  await page.load()
  assert.deepEqual(requests, [null, 'after-first'])
  assert.equal(page.data.benefitCount, 2)
  benefits = [{ quantityAvailable: 3 }]
  await page.load()
  assert.equal(page.data.benefitCount, 5)
  claimed = false
  await page.load()
  assert.equal(page.data.benefitCount, 3)
  benefits = []
  await page.load()
  assert.equal(page.data.benefitCount, 0)
})

test('WeChat profile counts coupons claimed with a WeChat identity before membership enrollment', async () => {
  const { page, runtime } = await harness('profile', async () => ({ membership: null }), 'miniprogram', {
    getChannelWalletPage: async () => ({ items: [{ id: 'claimed' }], nextCursor: null }),
  })
  runtime.getStorageSync = key => key === 'mbox.wechat.identity.principal.v1' ? { principalId: 'owner' } : ''
  await page.load()
  assert.equal(page.data.benefitCount, 1)
})

test('WeChat profile clears a previous coupon total when member benefits cannot be read', async () => {
  let offline = false
  const { page } = await harness('profile', async () => response(0), 'miniprogram', {
    getCustomerBenefits: async () => {
      if (offline) throw new Error('offline')
      return [{ quantityAvailable: 3 }]
    },
  })
  await page.load()
  assert.equal(page.data.benefitCount, 3)
  offline = true
  await page.load()
  assert.equal(page.data.benefitCount, null)
  assert.ok(page.data.benefitError)
})

test('WeChat profile keeps a failed wallet count unknown and ignores late wallet reads', async () => {
  const pending = deferred()
  let attempt = 0
  const { page } = await harness('profile', async () => response(0), 'miniprogram', {
    getChannelWalletPage: async () => {
      if (++attempt === 1) throw new Error('offline')
      if (attempt === 2) return pending.promise
      return { items: [{ id: 'current' }], nextCursor: null }
    },
  })
  await page.load()
  assert.equal(page.data.benefitCount, null)
  assert.ok(page.data.membership)
  const stale = page.load()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(attempt, 2)
  page.onHide()
  page._pageHidden = false
  await page.load()
  pending.resolve({ items: [], nextCursor: null })
  await stale
  assert.equal(page.data.benefitCount, 1)
  const template = await read('miniprogram/pages/profile/index.wxml')
  assert.match(template, /benefitCount === null \? '—' : benefitCount/)
})

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const response = growth => ({ membership: { level: 'member', tierProgress: { ...progress, rollingGrowth: growth } } })
for (const platform of ['miniprogram', 'alipay-miniprogram']) {
  for (const name of ['profile', 'member-center']) {
    for (const outcome of ['success', 'failure']) {
      test(`${platform}/${name}: stale ${outcome} cannot replace a newer successful load`, async () => {
        const old = deferred(), current = deferred()
        let count = 0
        const { page } = await harness(name, () => count++ ? current.promise : old.promise, platform)
        const first = page.load(), second = page.load()
        current.resolve(response(680)); await second
        if (outcome === 'success') old.resolve(response(0))
        else old.reject(new Error('stale failure'))
        await first
        assert.equal(page.data.membership.cardGrowthText, '成长值 680 / 2,000')
        assert.equal(page.data.error, '')
      })
    }
    for (const action of ['onHide', 'onUnload', 'invalidateMemberLoad']) {
      test(`${platform}/${name}: ${action} invalidates an in-flight read`, async () => {
        const pending = deferred()
        const { page } = await harness(name, () => pending.promise, platform)
        const first = page.load()
        page[action]()
        pending.resolve(response(0)); await first
        assert.equal(page.data.membership, null)
        page._pageHidden = false
        await page.load()
        assert.equal(page.data.membership.cardGrowthText, '成长值 0 / 2,000')
      })
    }
    test(`${platform}/${name}: coupon label opens the actual coupon wallet`, async () => {
      const { page, view, navigation } = await harness(name, undefined, platform)
      page.data.membership = view(response(0).membership)
      assert.equal(page.data.membership.cardBenefitText, platform === 'miniprogram' ? '查看银卡权益 ›' : '查看我的优惠券 ›')
      await page.openCoupons()
      assert.equal(navigation.at(-1), '/pages/profile-coupons/index')
      const template = await read(`${platform}/pages/${name}/index.${platform === 'miniprogram' ? 'wxml' : 'axml'}`)
      assert.match(template, platform === 'miniprogram'
        ? /<button[^>]*bindtap="openNextTierBenefits"[^>]*>\{\{membership.cardBenefitText\}\}<\/button>/
        : /<button[^>]*onTap="openCoupons"[^>]*>\{\{membership.cardBenefitText\}\}<\/button>/)
    })
  }
  test(`${platform}/profile: stale secondary failures cannot overwrite current rights`, async () => {
    const old = deferred(), started = deferred()
    let count = 0
    const { page } = await harness('profile', async () => response(680), platform, {
      getCustomerBenefits: () => {
        started.resolve()
        return count++ ? Promise.resolve([]) : old.promise
      },
    })
    const first = page.load()
    await started.promise
    await page.load()
    old.reject(new Error('old rights failed')); await first
    assert.equal(page.data.benefitError, '')
    assert.equal(page.data.membership.cardGrowthText, '成长值 680 / 2,000')
  })
}

for (const platform of ['miniprogram', 'alipay-miniprogram']) {
  test(`${platform}/profile: logout cannot be undone by an old member response`, async () => {
    const old = deferred()
    let count = 0
    const {page, view} = await harness('profile', () => count++ ? Promise.resolve({membership:null}) : old.promise, platform)
    page.data.membership = view(response(680).membership)
    const first = page.load()
    await page.logoutMember()
    assert.equal(page.data.membership, null)
    old.resolve(response(680)); await first
    assert.equal(page.data.membership, null)
  })
  test(`${platform}/profile: old anonymous load cannot erase successful enrollment`, async () => {
    const old = deferred()
    let count = 0
    const {page} = await harness('profile', () => count++ ? Promise.resolve(response(680)) : old.promise, platform, {
      enrollMembership: async () => response(680),
    })
    page.data.membershipTerms = {version:1}
    page.data.agreedToPolicies = true
    const first = page.load()
    await page.quickLoginAndEnroll({})
    assert.equal(page.data.membership.cardGrowthText, '成长值 680 / 2,000')
    old.resolve({membership:null}); await first
    assert.equal(page.data.membership.cardGrowthText, '成长值 680 / 2,000')
  })
}
test('profile: delayed terms fallback after a failed read cannot clear a newer membership', async () => {
  const terms = deferred(), started = deferred()
  let count = 0
  const {page} = await harness('profile', async () => {
    if (!count++) throw new Error('old bootstrap failed')
    return response(680)
  }, 'miniprogram', {getMembershipTerms: () => {started.resolve();return terms.promise}})
  const first = page.load()
  await started.promise
  await page.load()
  terms.resolve({version:1}); await first
  assert.equal(page.data.membership.cardGrowthText, '成长值 680 / 2,000')
  assert.equal(page.data.error, '')
})

for (const name of ['profile', 'member-center']) {
  test(`wechat/${name}: cumulative fallback is never substituted for unknown qualifying growth`, async () => {
    const {view} = await harness(name)
    for (const growth of [0, 680, 12000]) {
      const result = view({level:'member', lifetimeGrowth:growth, tierProgress:null, tierProgressStatus:'rules_unavailable'})
      assert.equal(result.cardGrowthText, `累计成长值 ${growth.toLocaleString('en-US')}`)
      assert.equal(result.cardProgressAvailable, false)
      assert.equal(result.cardProgressPercent, 0)
      assert.equal(result.cardDifferenceText, '升级规则待公布')
    }
    for (const growth of [null, undefined, '', false]) {
      assert.equal(view({level:'member', lifetimeGrowth:growth, tierProgress:null}).cardGrowthText, '成长进度暂未读取')
    }
  })
  test(`wechat/${name}: published 10000 and 20000 targets use qualifying growth and cap at completion`, async () => {
    const {view} = await harness(name)
    for (const [level,nextTier,threshold] of [['member','silver',10000],['silver','gold',20000]]) {
      for (const growth of [0,680,threshold,threshold+100]) {
        const result = view({level,lifetimeGrowth:90000,tierProgressStatus:'ready',tierProgress:{rollingGrowth:growth,nextTier,upgradeThreshold:threshold}})
        assert.equal(result.cardProgressPercent, Math.min(100,Math.round(growth/threshold*100)))
        assert.equal(result.cardGrowthText, `成长值 ${growth.toLocaleString('en-US')} / ${threshold.toLocaleString('en-US')}`)
        if(growth<threshold) assert.ok(result.cardDifferenceText.endsWith(`${(threshold-growth).toLocaleString('en-US')} 成长值`))
        else assert.match(result.cardDifferenceText, /已达到/)
      }
    }
  })
}

test('wechat: next-tier entry opens the correct preview, not a coupon wallet or claim', async () => {
  const profile = await harness('profile')
  profile.page.data.membership = profile.view(response(0).membership)
  profile.page.openNextTierBenefits()
  assert.equal(profile.navigation.at(-1), '/pages/member-center/index?view=next-tier-benefits')
  const benefits = [
    {id:'silver',title:'银卡礼遇',applicableTier:'silver',policyVersion:1,status:'pending'},
    {id:'gold',title:'金卡礼遇',applicableTier:'gold',policyVersion:1,status:'pending'},
    {id:'inherited',applicableTier:'member',inheritToHigherTiers:true,policyVersion:1,status:'pending'},
    {id:'not-inherited',applicableTier:'member',policyVersion:1,status:'pending'},
    {id:'old',applicableTier:'silver',policyVersion:1,status:'expired'},
    {id:'unknown',applicableTier:'silver',status:'pending'},
  ]
  const {page} = await harness('member-center',async()=>({...response(0),annualBenefitCalendar:benefits}))
  page.onLoad({view:'next-tier-benefits'})
  await page.load()
  assert.equal(page.data.tierBenefitsVisible,true)
  assert.equal(page.data.tierBenefitsTitle,'银卡权益')
  assert.deepEqual(Array.from(page.data.tierBenefits,x=>x.id),['silver','inherited'])
  page.openNextTierBenefits(); assert.equal(page.data.tierBenefitsVisible,false)
  const empty = await harness('member-center',async()=>response(0))
  await empty.page.load()
  assert.equal(empty.page.data.tierBenefits.length,0)
  const template=await read('miniprogram/pages/member-center/index.wxml')
  const preview=template.slice(template.indexOf('class="tier-benefits panel"'),template.indexOf('class="member-code-panel panel"'))
  assert.match(preview,/暂无可展示的等级权益/)
  assert.doesNotMatch(preview,/claimDailySnack|claimable|openCoupons/)
})


test('WeChat profile confirms the member and opens a queued service while subscription data is pending', async () => {
  const identity = deferred(), coupon = deferred()
  const { page, navigation } = await harness('profile', () => identity.promise, 'miniprogram', {
    getWechatNotificationPrompt: context => context === 'coupon_open' ? coupon.promise : Promise.resolve({}),
    getCustomerBenefits: async () => [{ quantityAvailable: 3 }],
  })
  const load = page.load()
  page.openOrders()
  assert.equal(page.data.loginSheetVisible, false)
  assert.deepEqual(navigation, [])
  identity.resolve(response(680))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(page.data.loading, false)
  assert.equal(page.data.membership.cardGrowthText, '成长值 680 / 2,000')
  assert.equal(page.data.benefitCount, 3)
  assert.deepEqual(navigation, ['/pages/account/index?mode=history'])
  coupon.reject(new Error('offline'))
  await load
  assert.equal(page.data.error, '')
})

test('WeChat profile opens the join sheet only after a protected menu tap resolves to a visitor', async () => {
  const identity = deferred()
  const { page, navigation } = await harness('profile', () => identity.promise)
  const load = page.load()
  page.openPreferenceSettings()
  assert.equal(page.data.loginSheetVisible, false)
  identity.resolve({ membership: null })
  await load
  assert.deepEqual(navigation, [])
  assert.equal(page.data.loginSheetVisible, true)
  assert.equal(page.pendingMembershipAction, 'preferences')
})

test('opening the coupon wallet reuses the profile subscription lookup in progress', async () => {
  const coupon = deferred()
  let reads = 0
  const { page, navigation } = await harness('profile', async () => response(680), 'miniprogram', {
    getWechatNotificationPrompt: async context => {
      if (context === 'coupon_open') { reads++; return coupon.promise }
      return {}
    },
  })
  await page.load({ identityOnly: true })
  const navigationPending = page.openCoupons()
  assert.equal(reads, 1)
  coupon.resolve({})
  await navigationPending
  assert.deepEqual(navigation, ['/pages/profile-coupons/index'])
})


test('a secondary profile read cannot populate benefits after the active identity changes', async () => {
  const rights = deferred(), started = deferred()
  const { page, runtime } = await harness('profile', async () => response(680), 'miniprogram', {
    getCustomerBenefits: () => { started.resolve(); return rights.promise },
  })
  let principalId = 'first'
  runtime.getStorageSync = key => key === 'mbox.wechat.identity.principal.v1' ? { principalId } : ''
  const load = page.load()
  await started.promise
  principalId = 'second'
  rights.resolve([{ quantityAvailable: 3 }])
  await load
  assert.equal(page.data.benefits.length, 0)
  assert.equal(page.data.benefitCount, null)
})

test('a failed identity read keeps a protected menu intent from opening a visitor login', async () => {
  const identity = deferred()
  const { page, navigation } = await harness('profile', () => identity.promise)
  const load = page.load()
  page.openOrders()
  identity.reject(new Error('offline'))
  await load
  assert.equal(page.data.identityUnavailable, true)
  assert.equal(page.data.loginSheetVisible, false)
  assert.deepEqual(navigation, [])
})
