import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

function tableScope(session) {
  const token = String(session.tableToken || '').trim()
  const cartScope = String(session.cartScope || '').trim()
  if (token && cartScope) return `session:${token}:${cartScope}`
  if (token) return `scan:${String(session.scanNonce || '').trim()}:${token}`
  return `table:${String(session.tableCode || '').trim().toUpperCase()}`
}

function product(number, name) {
  return {
    productId: `product-${String(number).padStart(4, '0')}`,
    name: name || `商品 ${number}`,
  }
}

function page(...ranges) {
  return ranges.flatMap(([start, end]) => {
    const values = []
    for (let number = start; number <= end; number += 1) {
      values.push(product(number, number === 138 ? '培恩龙舌兰(银)' : undefined))
    }
    return values
  })
}

async function loadApi(state, requestHandler) {
  const source = await readFile(new URL('../miniprogram/utils/api.js', import.meta.url), 'utf8')
  const calls = []
  const context = {
    module: { exports: {} }, exports: {},
    require(specifier) {
      if (specifier === './request') return {
        deviceKey: () => 'menu-pagination-device',
        request: async (path, options) => {
          calls.push({ path, options })
          return requestHandler(path, options, calls.length)
        },
      }
      if (specifier === './id') return { randomId: (prefix) => `${prefix}-pagination-test` }
      if (specifier === './recoverable-command') return { recoverableGuestCommand: (_operation, _body, send) => send('pagination-command-test') }
      if (specifier === './session') return {
        getTableSession: () => state.session,
        rememberTableConnection: () => undefined,
        clearTableConnection: () => undefined,
      }
      if (specifier === './table-request-scope') return { tableRequestScope: tableScope }
      if (specifier === './auth') return {
        ensureCustomerSession: state.ensureCustomerSession || (async () => true),
        renewReservationSessionOnly: () => undefined,
        isCustomerSessionInvalid: () => false,
        isWechatIdentityUnavailable: () => false,
      }
      if (specifier === './recommendation-attribution') {
        return { checkoutRecommendationAttribution: () => null }
      }
      throw new Error(`unexpected require: ${specifier}`)
    },
    wx: {
      getStorageSync: () => undefined,
      setStorageSync: () => undefined,
      removeStorageSync: () => undefined,
    },
    // Keep retry tests fast while still exercising the retry boundary.
    setTimeout: (callback) => { callback(); return 1 },
    clearTimeout: () => undefined,
  }
  vm.runInNewContext(source, context, { filename: 'miniprogram/utils/api.js' })
  return { api: context.module.exports, calls }
}

async function loadCustomerError() {
  const source = await readFile(new URL('../miniprogram/utils/customer-error.js', import.meta.url), 'utf8')
  const context = { module: { exports: {} }, exports: {} }
  vm.runInNewContext(source, context, { filename: 'miniprogram/utils/customer-error.js' })
  return context.module.exports
}

function offsetOf(path) {
  return Number(new URL(path, 'https://mini.example.test').searchParams.get('offset'))
}

test('public menu loads every page beyond 100 and deduplicates a boundary repeat', async () => {
  const pages = new Map([
    [0, page([1, 100])],
    [100, [product(100), ...page([101, 199])]],
    [200, page([200, 247])],
  ])
  const state = { session: { tableCode: '' } }
  const fixture = await loadApi(state, async (path) => {
    const items = pages.get(offsetOf(path)) || []
    return { data: items, meta: { count: items.length } }
  })

  const products = await fixture.api.getPublicMenu({})

  assert.equal(products.length, 247)
  assert.equal(products.find((item) => item.productId === 'product-0138').name, '培恩龙舌兰(银)')
  assert.deepEqual(fixture.calls.map((call) => offsetOf(call.path)), [0, 100, 200])
  assert.ok(fixture.calls.every((call) => call.path.includes('limit=100')))
  assert.ok(fixture.calls.every((call) => call.path.startsWith('/api/public/mini/menu/products?')))
})

test('guest menu preserves filters and table scope across all pages', async () => {
  const state = {
    session: { tableCode: 'A01', tableToken: 'token-a', cartScope: 'cart-scope-a' },
  }
  const fixture = await loadApi(state, async (path) => {
    const offset = offsetOf(path)
    return { data: offset === 0 ? page([1, 100]) : page([101, 112]), meta: {} }
  })

  const products = await fixture.api.getMenu({ categoryCode: 'tequila & mezcal', search: '培恩/银' })

  assert.equal(products.length, 112)
  assert.deepEqual(fixture.calls.map((call) => offsetOf(call.path)), [0, 100])
  for (const call of fixture.calls) {
    const url = new URL(call.path, 'https://mini.example.test')
    assert.equal(url.searchParams.get('categoryCode'), 'tequila & mezcal')
    assert.equal(url.searchParams.get('search'), '培恩/银')
    assert.equal(call.options.expectedTableScope, 'session:token-a:cart-scope-a')
    assert.equal(call.options.guardCookiePersistence, true)
  }
})

test('menu page retries two transient failures and then completes', async () => {
  const state = { session: { tableCode: '' } }
  let secondPageAttempts = 0
  const fixture = await loadApi(state, async (path) => {
    const offset = offsetOf(path)
    if (offset === 0) return { data: page([1, 100]), meta: {} }
    secondPageAttempts += 1
    if (secondPageAttempts < 3) {
      throw Object.assign(new Error('temporary network error'), { code: 'NETWORK_ERROR' })
    }
    return { data: page([101, 138]), meta: {} }
  })

  const products = await fixture.api.getPublicMenu({})

  assert.equal(products.length, 138)
  assert.equal(secondPageAttempts, 3)
  assert.deepEqual(fixture.calls.map((call) => offsetOf(call.path)), [0, 100, 100, 100])
})

test('menu never reports a partial catalog as complete after retries are exhausted', async () => {
  const state = { session: { tableCode: '' } }
  const fixture = await loadApi(state, async (path) => {
    if (offsetOf(path) === 0) return { data: page([1, 100]), meta: {} }
    throw Object.assign(new Error('still offline'), { code: 'NETWORK_ERROR' })
  })

  await assert.rejects(fixture.api.getPublicMenu({}), (error) => {
    assert.equal(error.code, 'MENU_CATALOG_INCOMPLETE')
    assert.equal(error.causeCode, 'NETWORK_ERROR')
    assert.equal(error.failedOffset, 100)
    assert.equal(error.partialCount, 100)
    return true
  })
  assert.deepEqual(fixture.calls.map((call) => offsetOf(call.path)), [0, 100, 100, 100])
})

test('menu stops immediately when the table changes during a page request', async () => {
  const state = {
    session: { tableCode: 'A01', tableToken: 'token-a', cartScope: 'cart-scope-a' },
  }
  const fixture = await loadApi(state, async () => {
    state.session = { tableCode: 'B02', tableToken: 'token-b', cartScope: 'cart-scope-b' }
    return { data: page([1, 100]), meta: {} }
  })

  await assert.rejects(fixture.api.getMenu({}), (error) => {
    assert.equal(error.code, 'TABLE_SESSION_SCOPE_CHANGED')
    assert.equal(error.partialCount, 0)
    return true
  })
  assert.equal(fixture.calls.length, 1)
})

test('customer copy distinguishes an incomplete menu from an expired table session', async () => {
  const customerError = await loadCustomerError()

  assert.equal(
    customerError.customerErrorMessage({ code: 'MENU_CATALOG_INCOMPLETE' }, '桌台连接已失效'),
    '菜单没有完整加载，请检查网络后重试',
  )
  assert.equal(
    customerError.customerErrorMessage({ code: 'MENU_CATALOG_CHANGED' }, '桌台连接已失效'),
    '菜单正在更新，请稍后重新加载',
  )
})

test('first-page preview is emitted once, only for a validated multi-page menu', async () => {
  const session = { tableCode: '' }
  const fixture = await loadApi({ session }, async path => {
    const offset = offsetOf(path)
    return offset === 0
      ? { data: page([1, 100]), meta: { totalCount: 101, nextOffset: 100 } }
      : { data: [product(101)], meta: { totalCount: 101, nextOffset: null } }
  })
  const previews = []
  const menu = await fixture.api.getPublicMenu({ onFirstPage(rows) {
    previews.push(rows.length)
    assert.equal(fixture.calls.length, 1)
  } })
  assert.deepEqual(previews, [100])
  assert.equal(menu.length, 101)

  const single = await loadApi({ session }, async () => ({ data: [product(1)], meta: { nextOffset: null } }))
  const unexpectedPreview = () => assert.fail('a complete or invalid first page must not emit a preview')
  assert.equal((await single.api.getMenu({ onFirstPage: unexpectedPreview })).length, 1)
  const invalid = await loadApi({ session }, async () => ({ data: [product(1)], meta: { totalCount: 2, nextOffset: 0 } }))
  await assert.rejects(invalid.api.getPublicMenu({ onFirstPage: unexpectedPreview }), { code: 'MENU_CATALOG_RESPONSE_INVALID' })
})

test('public reservation schedule and capacity reads proceed when WeChat identity is unavailable', async () => {
  let identityReads = 0
  const state = {
    session: { tableCode: '' },
    ensureCustomerSession: async () => {
      identityReads += 1
      throw new Error('identity unavailable')
    },
  }
  const { api, calls } = await loadApi(state, async () => ({ data: { available: true } }))
  const [shows, capacity] = await Promise.all([
    api.getReservationPerformances('2026-12-07'),
    api.getReservationAvailability('2026-12-07T20:00:00+08:00', 2),
  ])
  assert.equal(shows.available, true)
  assert.equal(capacity.available, true)
  assert.equal(identityReads, 0)
  assert.deepEqual(calls.map(({ path, options }) => [path.split('?')[0], options.credentialDomain]), [
    ['/api/public/reservation/performances', 'none'],
    ['/api/public/reservation/availability', 'none'],
  ])
})

test('scanned menu restarts once when global ranking changes across pages and never combines revisions', async () => {
  const state = { session: { tableCode:'A01',tableToken:'token-a',cartScope:'scope-a' } }
  let count = 0, resets = 0
  const fixture=await loadApi(state,async (path,options) => {
    assert.equal(options.headers['x-mbox-menu-order'],'service-window-v1')
    const offset=offsetOf(path)
    if (!offset) count++
    return {data: offset ? page([101,101]) : (count===1? page([1,100]) : page([201,300])),
      meta:{catalogRevision:count===1&&!offset?'prior':'current',totalCount:101,nextOffset:offset?null:100}}
  })
  const products=await fixture.api.getMenu({onCatalogRestart:()=>{resets++}})
  assert.deepEqual(fixture.calls.map(call=>offsetOf(call.path)),[0,100,0,100])
  assert.equal(resets,1)
  assert.equal(products[0].productId,'product-0201')
  assert.equal(products.length,101)
})

test('minute refresh reuses unchanged pages, accepts a changed price and a shorter catalogue', async () => {
  const state = {session:{tableToken:'test',cartScope:'cart'}}
  const a='a'.repeat(24), b='b'.repeat(24), c='c'.repeat(24)
  let mode='initial', snapshot, unchanged=0
  const fixture=await loadApi(state,(path,opts)=>{
    const offset=offsetOf(path)
    if(mode==='initial')return {data:page(offset? [101,101] : [1,100]),meta:{totalCount:101,nextOffset:offset?null:100,pageDigest:offset?b:a}}
    assert.ok(opts.headers['x-mbox-menu-pages'])
    if(mode==='same')return {data:{supported:true,digests:[a,b],changed:[],count:101}}
    if(mode==='price')return {data:{supported:true,digests:[a,c],changed:[{index:1,items:[{...product(101),amountMinor:999}]}],count:101}}
    return {data:{supported:true,digests:[a],changed:[],count:100}}
  })
  const read=()=>fixture.api.getMenu({previous:snapshot,onSnapshot:v=>{snapshot=v},onUnchanged:()=>{unchanged++}})
  assert.equal((await read()).length,101)
  mode='same';await read();assert.equal(unchanged,1)
  mode='price';assert.equal((await read())[100].amountMinor,999)
  mode='shorter';assert.equal((await read()).length,100)
  assert.equal(fixture.calls.length,5)
})
