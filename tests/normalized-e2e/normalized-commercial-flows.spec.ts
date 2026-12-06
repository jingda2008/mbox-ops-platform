import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

interface Fixture {
  guestUrl: string
  reservationUrl: string
  staffUrl: string
  dailyCredential: string
  employeeCode: string
  employeePin: string
  adminEmployeeCode: string
  adminEmployeePin: string
  orderableProductName: string
  bundleProductName: string
}

async function expectNoHorizontalOverflow(page: import('@playwright/test').Page) {
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    page: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
  }))
  expect(dimensions.page).toBeLessThanOrEqual(dimensions.viewport + 1)
}

async function expectTouchTargets(page: import('@playwright/test').Page, selector: string) {
  // Query and measure in one browser turn. evaluateAll first captures an array
  // handle, which can retain controls unmounted by an intervening React update.
  const targets = await page.evaluate((query) => [...document.querySelectorAll(query)]
      .filter((element) => {
        if (!element.isConnected) return false
        const style = getComputedStyle(element)
        if (style.visibility === 'hidden' || style.visibility === 'collapse') return false
        for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
          if (getComputedStyle(ancestor).display === 'none') return false
        }
        return true
      })
      .map((element) => {
        const rect = element.getBoundingClientRect()
        return {
          label: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? element.tagName,
          width: rect.width,
          height: rect.height,
        }
      }), selector)
  expect(targets.length, 'touch target checks must measure a nonempty rendered surface').toBeGreaterThan(0)
  // Keep connected zero-size controls in the failure set; never hide a real
  // undersized target merely because it has no positive bounding rectangle.
  expect(targets.filter(({ width, height }) => width < 44 || height < 44)).toEqual([])
}

async function expectReservationTouchTargets(page: import('@playwright/test').Page) {
  await expectTouchTargets(page, '[data-testid="reservation-booking"] button, [data-testid="reservation-booking"] input, [data-testid="reservation-booking"] select, [data-testid="reservation-booking"] textarea')
}

async function expectCashierTouchTargets(page: import('@playwright/test').Page) {
  await expectTouchTargets(page, '.cashier-workbench button, .cashier-workbench input, .cashier-workbench textarea')
}

async function setRenderedTextScale(page: import('@playwright/test').Page, scale: 1 | 2) {
  await page.evaluate((factor) => {
    type SavedStyle = { element: HTMLElement; fontSize: string; fontPriority: string; lineHeight: string; linePriority: string }
    const state = window as typeof window & { refundLayoutOriginalStyles?: SavedStyle[] }
    for (const saved of state.refundLayoutOriginalStyles ?? []) {
      const style = saved.element.style
      if (saved.fontSize) style.setProperty('font-size', saved.fontSize, saved.fontPriority)
      else style.removeProperty('font-size')
      if (saved.lineHeight) style.setProperty('line-height', saved.lineHeight, saved.linePriority)
      else style.removeProperty('line-height')
    }
    delete state.refundLayoutOriginalStyles
    if (factor === 1) return

    const elements = [...document.querySelectorAll('body, body *')]
      .filter((element): element is HTMLElement => element instanceof HTMLElement
        && !['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(element.tagName))
    state.refundLayoutOriginalStyles = elements.map((element) => ({
      element,
      fontSize: element.style.getPropertyValue('font-size'),
      fontPriority: element.style.getPropertyPriority('font-size'),
      lineHeight: element.style.getPropertyValue('line-height'),
      linePriority: element.style.getPropertyPriority('line-height'),
    }))
    // Sample every original size before applying any override, so inherited
    // text is doubled once. Keep viewport/layout widths unchanged; this is a
    // text-only stress check, not page zoom or a device-font acceptance claim.
    const sizes = elements.map((element) => {
      const style = getComputedStyle(element)
      return { element, font: parseFloat(style.fontSize), line: style.lineHeight }
    })
    for (const { element, font, line } of sizes) {
      element.style.setProperty('font-size', `${font * factor}px`, 'important')
      if (line !== 'normal') element.style.setProperty('line-height', `${parseFloat(line) * factor}px`, 'important')
    }
  }, scale)
}

async function expectCompleteButtonLabel(button: import('@playwright/test').Locator, label: string) {
  await expect(button).toHaveText(label)
  await expect(button).toBeEnabled()
  await button.scrollIntoViewIfNeeded()
  await button.click({ trial: true }) // Check hit testing without submitting a refund decision.
  const geometry = await button.evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const textRects: DOMRect[] = []
    let node = walker.nextNode()
    while (node) {
      if (node.textContent?.trim()) {
        const range = document.createRange()
        range.selectNodeContents(node)
        textRects.push(...range.getClientRects())
      }
      node = walker.nextNode()
    }
    return {
      width: bounds.width,
      height: bounds.height,
      textRectCount: textRects.length,
      overflowingText: textRects.filter((rect) => rect.left < bounds.left - 1 || rect.right > bounds.right + 1
        || rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1)
        .map((rect) => ({ width: rect.width, height: rect.height })),
    }
  })
  expect(geometry.width, `${label} touch width`).toBeGreaterThanOrEqual(44)
  expect(geometry.height, `${label} touch height`).toBeGreaterThanOrEqual(44)
  expect(geometry.textRectCount, `${label} must render visible text`).toBeGreaterThan(0)
  expect(geometry.overflowingText, `${label} must remain entirely inside its button`).toEqual([])
}

async function fixture(): Promise<Fixture> {
  return JSON.parse(await readFile(
    process.env.NORMALIZED_E2E_FIXTURE_FILE ?? 'artifacts/normalized-browser/fixture.json',
    'utf8',
  )) as Fixture
}

async function verifyStaffDevice(page: import('@playwright/test').Page, credential: string) {
  await page.getByLabel('门店口令').fill(credential)
  const [response] = await Promise.all([
    page.waitForResponse((candidate) => (
      candidate.request().method() === 'POST'
      && new URL(candidate.url()).pathname === '/api/auth/device-access'
    ), { timeout: 12_000 }),
    page.getByRole('button', { name: /验证设备/ }).click(),
  ])
  expect(response.status(), '设备验证必须由服务端明确成功，不能只等待下一个表单').toBe(200)
  await expect(page.getByRole('heading', { name: '员工登录' })).toBeVisible({ timeout: 12_000 })
  await expect(page.getByLabel('员工账号')).toBeVisible({ timeout: 12_000 })
}

async function guestCartItemCount(cartDock: import('@playwright/test').Locator): Promise<number> {
  if (await cartDock.count() === 0) return 0
  const copy = await cartDock.locator('.menu-cart-summary-copy strong').textContent()
  const match = copy?.match(/本次待提交\s*(\d+)\s*件/)
  if (!match) throw new Error(`无法读取购物车件数: ${copy ?? ''}`)
  return Number(match[1])
}

async function completeBundleDetailIfOpen(page: import('@playwright/test').Page): Promise<void> {
  const detail = page.locator('.menu-detail-drawer')
  if (!await detail.isVisible().catch(() => false)) return
  const groups = detail.locator('.menu-detail-choice-group')
  for (let groupIndex = 0; groupIndex < await groups.count(); groupIndex += 1) {
    const group = groups.nth(groupIndex)
    const instruction = await group.locator('header span').textContent()
    const selectionCount = Number(instruction?.match(/请选择\s*(\d+)\s*款/)?.[1] ?? 0)
    expect(selectionCount, `无法读取套餐选择数量: ${instruction ?? ''}`).toBeGreaterThan(0)
    const options = group.locator('button:not([disabled])')
    expect(await options.count()).toBeGreaterThanOrEqual(selectionCount)
    for (let optionIndex = 0; optionIndex < selectionCount; optionIndex += 1) {
      await options.nth(optionIndex).click()
    }
  }
  await detail.getByRole('button', { name: /确认选择并加入|加入购物车/ }).click()
}

test('mobile guest scans a fixed table QR, searches, orders and sees payment result', async ({ page }) => {
  const data = await fixture()
  await page.goto(data.guestUrl)
  await page.route('**/api/guest/shared-cart/lines', async (route) => {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 400))
    await route.continue()
  })
  await expect(page.getByTestId('normalized-guest-app')).toBeVisible()
  await expect(page.getByRole('button', { name: /历史已下单.*W1/ })).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await page.getByRole('button', { name: /记录今晚心情/ }).click()
  await expect(page.locator('.guest-mood-options img')).toHaveCount(6)
  await page.getByRole('button', { name: /记录今晚心情/ }).click()

  const recommendationLayout = await page.locator('.menu-recommendation-options').evaluate((element) => ({
    viewportWidth: element.clientWidth,
    contentWidth: element.scrollWidth,
    cardWidths: Array.from(element.children).map((child) => Math.round(child.getBoundingClientRect().width)),
  }))
  expect(recommendationLayout.contentWidth).toBeGreaterThan(recommendationLayout.viewportWidth)
  expect(Math.min(...recommendationLayout.cardWidths)).toBeGreaterThanOrEqual(238)

  const search = page.getByLabel('搜索菜单商品')
  await search.fill(data.bundleProductName)
  await page.getByRole('button', { name: `查看${data.bundleProductName}详情` }).first().click()
  const bundleDetail = page.getByRole('dialog', { name: `${data.bundleProductName}商品详情` })
  await expect(bundleDetail.getByText('这份组合包含')).toBeVisible()
  await expect(bundleDetail.locator('.menu-detail-components article').first()).toBeVisible()
  await bundleDetail.getByTitle('关闭商品详情').click()

  await search.fill(data.orderableProductName)
  const add = page.getByRole('button', { name: `加入${data.orderableProductName}` })
  await expect(add).toBeVisible()
  expect((await add.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(44)
  expect((await add.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
  await add.click()
  const cartDockBackground = await page.locator('.menu-cart-dock').evaluate((element) => getComputedStyle(element).backgroundColor)
  expect(cartDockBackground).not.toMatch(/rgb\((?:0|1[0-9]|2[0-9]),\s*(?:0|1[0-9]|2[0-9]),\s*(?:0|1[0-9]|2[0-9])\)/)
  await page.getByRole('button', { name: '查看已选' }).click()
  const cart = page.getByRole('dialog', { name: '购物车明细' })
  await cart.getByPlaceholder('如：少冰、不要香菜、酒水和小食一起上').fill('浏览器验收备注')
  await cart.getByRole('button', { name: /确认订单并微信支付/ }).click()
  await page.getByRole('dialog', { name: '确认上单' }).getByRole('button', { name: '确认上单' }).click()

  const resultDialog = page.getByRole('dialog', { name: '订单与支付状态' })
  await expect(resultDialog.getByRole('heading', { name: '测试订单已建立' })).toBeVisible()
  await expect(resultDialog).toContainText('没有产生真实收款')
  await expect(page.getByText('备注已保存，付款成功后将在出品与配送页面重点提示')).toBeVisible()
  await expect(page.getByText('本次应付')).toBeVisible()

  await resultDialog.getByRole('button', { name: '返回菜单' }).click()
  await page.getByRole('button', { name: /历史已下单/ }).click()
  const tableOrders = page.getByRole('dialog', { name: '本桌历史订单' })
  await expect(tableOrders).toContainText(data.orderableProductName)
  await expect(tableOrders).toContainText(/付款进行中|等待付款|准备中|已送齐/)
  await tableOrders.getByRole('button', { name: '关闭' }).click()

  await page.getByRole('button', { name: `加入${data.orderableProductName}` }).click()
  await page.getByRole('dialog', { name: '确认继续加单' }).getByRole('button', { name: '继续选商品' }).click()
  await page.getByRole('button', { name: '查看已选' }).click()
  await page.getByRole('dialog', { name: '购物车明细' }).getByRole('button', { name: /确认订单并微信支付/ }).click()
  await page.getByRole('dialog', { name: '确认上单' }).getByRole('button', { name: '确认上单' }).click()
  await expect(page.getByRole('alert')).toContainText(`本桌刚点过 ${data.orderableProductName}`)
  await expect(page.getByRole('button', { name: '确认继续加单' })).toBeVisible()
})

test('desktop guest keeps recommendations comparable without turning the cart into a dark bill bar', async ({ page }) => {
  const data = await fixture()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(data.guestUrl)
  await expect(page.getByTestId('normalized-guest-app')).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await expect(page.locator('.menu-recommendation-option')).toHaveCount(3)

  const cards = await page.locator('.menu-recommendation-option').evaluateAll((elements) => elements.map((element) => {
    const rect = element.getBoundingClientRect()
    return { left: Math.round(rect.left), top: Math.round(rect.top), width: Math.round(rect.width) }
  }))
  expect(cards).toHaveLength(3)
  expect(new Set(cards.map((card) => card.top)).size).toBe(1)
  expect(Math.min(...cards.map((card) => card.width))).toBeGreaterThanOrEqual(230)

  await page.locator('.menu-recommendation-choose').first().click()
  const dockStyle = await page.locator('.menu-cart-dock').evaluate((element) => {
    const style = getComputedStyle(element)
    return { background: style.backgroundColor, height: Math.round(element.getBoundingClientRect().height) }
  })
  expect(dockStyle.background).not.toMatch(/rgb\((?:0|1[0-9]|2[0-9]),\s*(?:0|1[0-9]|2[0-9]),\s*(?:0|1[0-9]|2[0-9])\)/)
  expect(dockStyle.height).toBeLessThanOrEqual(90)
})

test('narrow mobile guest keeps mood and service controls compact above the menu', async ({ page }) => {
  const data = await fixture()
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 800 })
    await page.goto(data.guestUrl)
    await expect(page.getByTestId('normalized-guest-app')).toBeVisible()

    const mood = page.locator('.guest-mood')
    const moodButtons = page.locator('.guest-mood-options button')
    await expect(moodButtons).toHaveCount(0)
    expect((await mood.boundingBox())?.height ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(60)
    await page.getByRole('button', { name: /记录今晚心情/ }).click()
    await expect(moodButtons).toHaveCount(6)
    const moodRows = await moodButtons.evaluateAll((buttons) => new Set(buttons.map((button) => Math.round(button.getBoundingClientRect().top))).size)
    expect(moodRows, `${width}px mood controls wrapped`).toBe(1)
    const undersizedMoodTargets = await moodButtons.evaluateAll((buttons) => buttons.filter((button) => {
      const box = button.getBoundingClientRect()
      return box.width < 44 || box.height < 44
    }).length)
    expect(undersizedMoodTargets).toBe(0)
    await page.getByRole('button', { name: /记录今晚心情/ }).click()
    expect((await page.locator('.guest-service-strip').boundingBox())?.height ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(58)
    await expect(page.locator('.guest-recommendation-entries')).toHaveCount(0)
    expect((await page.locator('.menu-recommendation-option').first().boundingBox())?.y ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(480)
    if (width === 320) {
      const quickAdd = page.getByRole('button', { name: /快速加入/ }).first()
      const checkoutDock = page.getByRole('complementary', { name: '订单结算' })
      await expect(quickAdd).toBeVisible()
      const quickAddBox = await quickAdd.boundingBox()
      expect(quickAddBox).not.toBeNull()
      expect(quickAddBox!.y + quickAddBox!.height).toBeLessThanOrEqual(568)
      expect(quickAddBox!.width).toBeGreaterThanOrEqual(44)
      expect(quickAddBox!.height).toBeGreaterThanOrEqual(44)
      const beforeCount = await guestCartItemCount(checkoutDock)
      if (beforeCount === 0) await expect(checkoutDock).toHaveCount(0)
      else await expect(checkoutDock).toBeVisible()
      await quickAdd.click()
      await completeBundleDetailIfOpen(page)
      await expect.poll(() => guestCartItemCount(checkoutDock)).toBe(beforeCount + 1)
      await expect(checkoutDock).toBeVisible()
      const dockBox = await checkoutDock.boundingBox()
      expect(dockBox).not.toBeNull()
      expect(dockBox!.x + dockBox!.width).toBeLessThanOrEqual(320)
      await page.screenshot({ path: 'artifacts/normalized-browser/audit-rc78-guest-menu-cart-320.png', fullPage: true })
    }
    if (width === 390) {
      await page.screenshot({ path: 'artifacts/normalized-browser/audit-rc78-guest-menu-390.png', fullPage: true })
    }
    await expectNoHorizontalOverflow(page)

    await page.goto(data.reservationUrl)
    await expect(page.getByTestId('reservation-booking')).toBeVisible()
    await expect(page.getByRole('button', { name: /下一步：位置与联系/ })).toBeVisible()
    await expectNoHorizontalOverflow(page)
  }
})

test('mobile guest, reservation and staff work surfaces have no serious accessibility violations', async ({ page }) => {
  const data = await fixture()
  await page.setViewportSize({ width: 320, height: 800 })

  // Hold only the performance response so the transient loading surface is
  // deterministic; a fast network must not hide an inaccessible state.
  let releasePerformance!: () => void
  const performanceHeld = new Promise<void>(resolve => { releasePerformance = resolve })
  await page.route('**/api/guest/performances/today', async route => {
    await performanceHeld
    await route.continue()
  })
  try {
    await page.goto(data.guestUrl)
    await expect(page.getByTestId('normalized-guest-app')).toBeVisible()
    await expect(page.getByRole('region', {name: '正在加载今晚演出'})).toBeVisible()
    const loading = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
    expect(loading.violations.filter(violation => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([])
  } finally {
    releasePerformance()
  }
  await expect(page.getByRole('region', {name: '正在加载今晚演出'})).toHaveCount(0)
  const guest = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(guest.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([])

  await page.goto(data.reservationUrl)
  await expect(page.getByTestId('reservation-booking')).toBeVisible()
  const reservationSchedule = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(reservationSchedule.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([])
  await page.getByRole('button', { name: /下一步：位置与联系/ }).click()
  const reservationDetails = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(reservationDetails.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([])

  await page.goto(data.staffUrl)
  await verifyStaffDevice(page, data.dailyCredential)
  await page.getByLabel('员工账号').fill(data.employeeCode)
  await page.getByLabel('四位 PIN').fill(data.employeePin)
  await page.getByRole('button', { name: /进入工作台/ }).click()
  await expect(page.getByTestId('normalized-workspace')).toBeVisible()
  const staffHome = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(staffHome.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([])

  await page.getByRole('button', { name: '预约到店', exact: true }).first().click()
  await expect(page.getByRole('heading', { name: '确认预约与到店' })).toBeVisible()
  const staffReservations = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(staffReservations.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([])

  await page.getByRole('button', { name: '工作台', exact: true }).click()
  await page.getByRole('button', { name: '现场', exact: true }).first().click()
  await expect(page.getByRole('heading', { name: '找到桌台，直接处理' })).toBeVisible()
  const staffActions = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(staffActions.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([])
})

test('mobile public reservation uses preferences without exposing exact table selection', async ({ page }) => {
  const data = await fixture()
  await page.goto(data.reservationUrl)
  await expect(page.getByTestId('reservation-booking')).toBeVisible()
  await expect(page.getByText('预约服务在线')).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await expect(page.getByRole('button', { name: /下一步：位置与联系/ })).toBeVisible()
  await expect(page.getByLabel('怎么称呼您')).toHaveCount(0)
  await page.getByRole('button', { name: /下一步：位置与联系/ }).click()
  await expect(page.getByRole('heading', { name: '位置与联系' })).toBeVisible()
  await expect(page.getByRole('button', { name: /门店帮我安排/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /靠近舞台/ })).toBeVisible()
  await expect(page.getByText('座位自选')).toHaveCount(0)
  await page.getByRole('button', { name: /靠近舞台/ }).click()
  await page.getByLabel('怎么称呼您').fill('位置偏好验收')
  await page.getByLabel('手机或微信').fill('13800138000')
  await page.getByRole('button', { name: /核对预约信息/ }).click()
  await expect(page.getByRole('heading', { name: '提交预约申请' })).toBeVisible()
  await expect(page.getByText('靠近舞台', { exact: true })).toBeVisible()
  await expect(page.getByText('这是一份预约申请')).toBeVisible()
})

test('member page never invents a development member when identity is missing', async ({ page }) => {
  await page.goto('/member')
  await expect(page.getByText('请重新扫描桌面二维码', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: '查看扫码指引' })).toHaveAttribute('href', '/guest')
  await expect(page.getByText('member-amy')).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test('a new tab with the table cookie prompts for a fresh scan before reading member benefits', async ({ page, context }) => {
  const data = await fixture()
  await page.goto(data.guestUrl)
  await expect(page.getByTestId('normalized-guest-app')).toBeVisible()
  await page.goto('/member')
  await expect(page.getByRole('heading', { name: '我的权益' })).toBeVisible()
  await page.close()
  const reopened = await context.newPage()
  const results = Promise.all(['profile', 'benefits'].map(resource =>
    reopened.waitForResponse(response => new URL(response.url()).pathname === `/api/guest/customer/${resource}`)))
  await reopened.goto('/member')
  expect((await results).map(response => response.status())).toEqual([401, 401])
  await reopened.getByRole('link', { name: '查看扫码指引' }).click()
  await expect(reopened).toHaveURL(/\/guest$/)
})

test('authenticated member page stays focused on benefits and does not expose notification settings', async ({ page }) => {
  const data = await fixture()
  await page.goto(data.guestUrl)
  await expect(page.getByTestId('normalized-guest-app')).toBeVisible()
  let consentRequests = 0
  page.on('request', (request) => {
    if (request.url().includes('/api/guest/customer/notification-consents')) consentRequests += 1
  })
  await page.goto('/member')
  await expect(page.getByRole('heading', { name: '我的权益' })).toBeVisible()
  await expect(page.getByText('消息授权', { exact: true })).toHaveCount(0)
  await expect(page.getByText('微信服务通知', { exact: true })).toHaveCount(0)
  await expect(page.getByText('短信通知', { exact: true })).toHaveCount(0)
  expect(consentRequests).toBe(0)
  await expectNoHorizontalOverflow(page)
})

test('mobile public reservation silently renews one expired session before submit', async ({ page }) => {
  const data = await fixture()
  let reservationAttempts = 0
  await page.route('**/api/public/reservations', async (route) => {
    if (route.request().method() !== 'POST' || reservationAttempts > 0) {
      await route.continue()
      return
    }
    reservationAttempts += 1
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'RESERVATION_SESSION_INVALID',
          message: '预约会话已失效，请重新进入预约页面',
        },
      }),
    })
  })

  await page.goto(data.reservationUrl)
  await expect(page.getByText('预约服务在线')).toBeVisible()
  await page.getByRole('button', { name: /下一步：位置与联系/ }).click()
  await page.getByLabel('怎么称呼您').fill('会话恢复验收')
  await page.getByLabel('手机或微信').fill('13800138001')
  await page.getByRole('button', { name: /核对预约信息/ }).click()
  await page.getByRole('button', { name: '提交预约申请' }).click()

  await expect(page.getByRole('heading', { name: '等待门店确认' })).toBeVisible()
  await expect(page.getByText('门店确认后才正式生效')).toBeVisible()
  await expect(page.getByText(/临时锁位剩余/)).toHaveCount(0)
  await expect(page.getByText(/预约锁位剩余/)).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(reservationAttempts).toBe(1)
})

test('confirmed reservation starts its ten-minute arrival retention only at the scheduled arrival time', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-08-12T21:00:01+08:00') })
  await page.route('**/api/public/reservation/session', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data: { status: 'active', recoveryScope: 'a'.repeat(64) } }),
  }))
  await page.route('**/api/public/reservations/reservation-arrival-grace-001', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      data: {
        publicId: 'reservation-arrival-grace-001', customerName: '王女士', maskedContact: '138****8000',
        guestCount: 2, arrivalAt: '2026-08-12T21:00:00+08:00', expectedEndAt: '2026-08-13T01:00:00+08:00',
        status: 'confirmed', arrivalState: 'not_arrived', note: null, seatPreference: 'stage_atmosphere',
        arrivalGraceEndsAt: '2026-08-12T21:10:00+08:00',
        reservationPolicyVersion: 1, preferredScheduleId: null,
        cancellationPolicy: {},
      },
    }),
  }))

  await page.goto('/reserve?reservation=reservation-arrival-grace-001')

  await expect(page.getByRole('heading', { name: '预约已确认' })).toBeVisible()
  await expect(page.getByText('预约到店保留剩余 09:59')).toBeVisible()
  await expect(page.getByText('本次预约为您保留到 21:10；具体位置到店后由门迎安排。')).toBeVisible()
  await expect(page.getByText('VIP1')).toHaveCount(0)
  await expect(page.getByText(/临时锁位/)).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: 'artifacts/normalized-browser/audit-rc78-reservation/reservation-confirmed-arrival-grace-430.png', fullPage: true })
})

test('submitted reservation keeps its receipt and gives actionable guidance if status lookup is unavailable', async ({ page }) => {
  const data = await fixture()
  await page.clock.install()
  await page.setViewportSize({ width: 320, height: 568 })
  let statusLookupAttempts = 0
  await page.route('**/api/public/reservations/reservation-*', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue()
      return
    }
    statusLookupAttempts += 1
    await route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'RESERVATION_NOT_FOUND', message: '没有找到对应预约' },
      }),
    })
  })

  await page.goto(data.reservationUrl)
  await expect(page.getByText('预约服务在线')).toBeVisible()
  await page.getByRole('button', { name: /下一步：位置与联系/ }).click()
  await page.getByLabel('怎么称呼您').fill('失联提示验收')
  await page.getByLabel('手机或微信').fill('13800138002')
  await page.getByRole('button', { name: /核对预约信息/ }).click()
  await page.getByRole('button', { name: '提交预约申请' }).click()
  await expect(page.getByRole('heading', { name: '等待门店确认' })).toBeVisible()
  await expect(page).toHaveURL(/reservation=reservation-/)
  const reservationPublicId = new URL(page.url()).searchParams.get('reservation')
  expect(reservationPublicId).not.toBeNull()
  const reservationReference = `…${reservationPublicId!.slice(-8)}`
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))

  await page.clock.fastForward(16_000)
  await expect.poll(() => statusLookupAttempts).toBe(1)
  await expect(page.getByRole('alert')).toContainText('自动查询已暂停')
  // The notice scrolls on the next animation frame after its text is committed.
  // Wait for the same complete-visibility condition before taking a snapshot.
  await expect.poll(async () => {
    const box = await page.getByRole('alert').boundingBox()
    return box !== null && box.y >= 0 && box.y + box.height <= 568
  }).toBe(true)
  const noticeBox = await page.getByRole('alert').boundingBox()
  expect(noticeBox).not.toBeNull()
  expect(noticeBox!.y).toBeGreaterThanOrEqual(0)
  expect(noticeBox!.y + noticeBox!.height).toBeLessThanOrEqual(568)
  await page.screenshot({ path: 'artifacts/normalized-browser/audit-rc78-reservation/reservation-status-sync-paused-320.png', fullPage: true })
  await page.clock.fastForward(60_000)
  expect(statusLookupAttempts).toBe(1)

  await page.getByRole('button', { name: '刷新确认状态' }).click()
  await expect.poll(() => statusLookupAttempts).toBe(2)
  await expect(page.getByRole('alert')).toContainText('请勿重复提交')
  await expect(page.getByRole('alert')).toContainText('预约编号')
  await expect(page.getByText('没有找到对应预约')).toHaveCount(0)
  await expect(page.locator('.reservation-reference')).toHaveText(reservationReference)
  await expect(page.getByText(reservationPublicId!, { exact: true })).toHaveCount(0)
  await page.clock.fastForward(60_000)
  expect(statusLookupAttempts).toBe(2)
})

test('opening a missing reservation link reports once without creating a 4xx polling loop', async ({ page }) => {
  await page.clock.install()
  let statusLookupAttempts = 0
  await page.route('**/api/public/reservation/session', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data: { status: 'active', recoveryScope: 'a'.repeat(64) } }),
  }))
  await page.route('**/api/public/reservations/reservation-missing-001', (route) => {
    statusLookupAttempts += 1
    return route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'RESERVATION_NOT_FOUND', message: '没有找到对应预约' },
      }),
    })
  })

  await page.goto('/reserve?reservation=reservation-missing-001')

  await expect(page.getByRole('alert')).toContainText('没有查到这条预约')
  await expect.poll(() => statusLookupAttempts).toBe(1)
  await page.clock.fastForward(60_000)
  expect(statusLookupAttempts).toBe(1)
})

test('reservation actions keep mobile touch targets at least 44px through confirm and cancel states', async ({ page }) => {
  const data = await fixture()
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto(data.reservationUrl)
  await expect(page.getByTestId('reservation-booking')).toBeVisible()
  await expect(page.getByRole('heading', { name: '选择日期和人数', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /下一步：位置与联系/ })).toBeEnabled()
  await expectReservationTouchTargets(page)
  await page.screenshot({ path: 'artifacts/normalized-browser/audit-rc78-reservation/reservation-initial-320.png', fullPage: true })

  await page.getByRole('button', { name: /下一步：位置与联系/ }).click()
  await expect(page.getByRole('heading', { name: '位置与联系' })).toBeVisible()
  await expectReservationTouchTargets(page)
  await page.screenshot({ path: 'artifacts/normalized-browser/audit-rc78-reservation/reservation-details-320.png', fullPage: true })
  await page.getByLabel('怎么称呼您').fill('触控验收')
  await page.getByLabel('手机或微信').fill('13800138004')
  await page.getByRole('button', { name: /核对预约信息/ }).click()
  await expect(page.getByRole('heading', { name: '提交预约申请' })).toBeVisible()
  await expectReservationTouchTargets(page)
  await page.screenshot({ path: 'artifacts/normalized-browser/audit-rc78-reservation/reservation-confirm-320.png', fullPage: true })

  await page.getByRole('button', { name: '提交预约申请', exact: true }).click()
  await expect(page.getByRole('heading', { name: '等待门店确认' })).toBeVisible()
  await page.getByRole('button', { name: '取消预约' }).click()
  await expect(page.getByRole('button', { name: '暂不取消' })).toBeVisible()
  await expectReservationTouchTargets(page)
  await page.waitForTimeout(160)
  await page.screenshot({ path: 'artifacts/normalized-browser/audit-rc78-reservation/reservation-pending-cancel-320.png', fullPage: true })
  const pendingAccessibility = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(pendingAccessibility.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([])
})

test('reservation status polling stops after one session renewal is still rejected', async ({ page }) => {
  const data = await fixture()
  await page.clock.install()
  let statusLookupAttempts = 0
  await page.route('**/api/public/reservations/reservation-*', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue()
      return
    }
    statusLookupAttempts += 1
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'RESERVATION_SESSION_INVALID', message: '预约连接已失效，请重新连接' },
      }),
    })
  })

  await page.goto(data.reservationUrl)
  await expect(page.getByText('预约服务在线')).toBeVisible()
  await page.getByRole('button', { name: /下一步：位置与联系/ }).click()
  await page.getByLabel('怎么称呼您').fill('续签失败验收')
  await page.getByLabel('手机或微信').fill('13800138003')
  await page.getByRole('button', { name: /核对预约信息/ }).click()
  await page.getByRole('button', { name: '提交预约申请' }).click()
  await expect(page.getByRole('heading', { name: '等待门店确认' })).toBeVisible()

  await page.clock.fastForward(16_000)
  await expect.poll(() => statusLookupAttempts).toBe(2)
  await expect(page.getByRole('button', { name: '重新连接' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('预约连接已失效')
  await page.clock.fastForward(60_000)
  expect(statusLookupAttempts).toBe(2)
})

test('mobile manager completes device verification and reaches role-scoped workspace', async ({ page }) => {
  const data = await fixture()
  await page.goto(data.staffUrl)
  await verifyStaffDevice(page, data.dailyCredential)
  await page.getByLabel('员工账号').fill(data.employeeCode)
  await page.getByLabel('四位 PIN').fill(data.employeePin)
  await page.getByRole('button', { name: /进入工作台/ }).click()

  await expect(page.getByTestId('normalized-workspace')).toBeVisible()
  await expect(page.getByRole('heading', { name: '李艳' })).toBeVisible()
  await expect(page.getByText(/店长/)).toBeVisible()
  await expect(page.getByRole('heading', { name: '现在要做什么' })).toBeVisible()
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 800 })
    await expectNoHorizontalOverflow(page)
    await expect(page.getByRole('heading', { name: '现在要做什么' })).toBeVisible()
    await expect(page.locator('.normalized-mobile-nav')).toBeVisible()
  }
  await page.locator('.staff-operating-summary > summary').click()
  const liveSummary = page.getByRole('button', { name: /营业桌台/ })
  await expect(liveSummary).toBeVisible()
  await expect(liveSummary).toContainText(/[1-9]\d* 项进行中/)

  await liveSummary.click()
  await expect(page.getByRole('heading', { name: '找到桌台，直接处理' })).toBeVisible()
  await expect(page.getByText('按需加载')).toHaveCount(0)
  await expect(page.getByText('available', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: /工作台/ }).click()

  await page.getByRole('button', { name: '预约到店', exact: true }).first().click()
  await expect(page.getByText('预约与到店', { exact: true })).toBeVisible()
  await expect(page.getByText('规范化改造中')).toHaveCount(0)
})

test('cashier pagination stays aligned as results and page boundaries change', async ({ page }, testInfo) => {
  const data = await fixture()
  const workbench = cashierWorkbenchFixture()
  const records = Array.from({ length: 5 }, (_, i) => ({
    ...workbench.orders[0], id: `order-${i}`, publicId: `ORDER-${i}`, tableCode: `VIP${i + 1}`,
  }))
  let count = records.length
  let failRead = false
  const pageSize = 2
  await page.route('**/api/payments/workbench?*', route => {
    if (failRead) return route.fulfill({ status: 503, json: { error: { message: '查询失败' } } })
    const index = Number(new URL(route.request().url()).searchParams.get('page'))
    return route.fulfill({ json: { data: {
      ...workbench, orders: records.slice(0, count).slice(index * pageSize, (index + 1) * pageSize),
      summary: { ...workbench.summary, orderCount: count, capturedPaymentCount: count, requestedRefundCount: count },
      pagination: { page: index, pageSize, totalCount: count, totalOutstandingMinor: 0 },
    } } })
  })
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/staff/payments')
  await verifyStaffDevice(page, data.dailyCredential)
  await page.getByLabel('员工账号').fill('sanmu')
  await page.getByLabel('四位 PIN').fill(data.employeePin)
  await page.getByRole('button', { name: /进入工作台/ }).click()

  const footer = page.getByRole('region', { name: '账款查询汇总' })
  const pager = footer.getByRole('navigation', { name: '账款分页' })
  const previous = pager.getByRole('button', { name: '上一页' })
  const next = pager.getByRole('button', { name: '下一页' })
  for (const number of [1, 2, 3]) {
    await expect(pager).toContainText(`第 ${number} / 3 页`)
    if (number === 1) await expect(previous).toBeDisabled()
    else await expect(previous).toBeEnabled()
    if (number === 3) await expect(next).toBeDisabled()
    else await expect(next).toBeEnabled()
    for (const width of [320, 390, 1440, 360]) {
      await page.setViewportSize({ width, height: 800 })
      await footer.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
      const [left, right] = await Promise.all([previous.boundingBox(), next.boundingBox()])
      expect(left!.y).toBe(right!.y)
      expect(left!.height).toBe(right!.height)
      expect(left!.height).toBeGreaterThanOrEqual(44)
      expect(Math.abs(left!.width - right!.width)).toBeLessThan(0.1)
      expect(left!.x + left!.width).toBeLessThan(right!.x)
      expect(await pager.locator('button').evaluateAll(buttons => buttons.every(button => {
        const { x, y, width, height } = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      }))).toBe(true)
      await expectNoHorizontalOverflow(page)
    }
    await page.screenshot({ path: testInfo.outputPath(`cashier-page-${number}-360.png`) })
    if (number < 3) await next.click()
  }
  await previous.click()
  await expect(pager).toContainText('第 2 / 3 页')
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('mbox:after-sales-changed')))
  failRead = true
  await refresh()
  const retry = page.getByRole('button', { name: '重新读取订单' })
  await expect(retry).toBeVisible()
  await expect(next).toBeDisabled()
  failRead = false
  count = pageSize
  await retry.click()
  await expect(page.getByRole('button', { name: /VIP1.*¥88\.00/ })).toBeVisible()
  await expect(page.locator('.cashier-order')).toHaveCount(pageSize)
  await expect(footer).toHaveCount(0)
  count = 0
  await refresh()
  await expect(footer).toHaveCount(0)
  await expect(page.getByText('本营业日暂无可处理订单')).toBeVisible()
})

test('mobile manager can initiate but cannot review cashier refund work', async ({ page }) => {
  const data = await fixture()
  await page.setViewportSize({ width: 320, height: 800 })
  await page.route('**/api/payments/workbench?*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data: cashierWorkbenchFixture() }),
  }))
  await page.goto(data.staffUrl)
  await verifyStaffDevice(page, data.dailyCredential)
  await page.getByLabel('员工账号').fill(data.employeeCode)
  await page.getByLabel('四位 PIN').fill(data.employeePin)
  await page.getByRole('button', { name: /进入工作台/ }).click()

  await page.getByRole('button', { name: '全部岗位入口', exact: true }).click()
  await page.getByRole('dialog', { name: '全部工作入口' }).getByRole('button', { name: /退款发起/ }).click()
  await expect(page.getByRole('heading', { name: '收银与退款' })).toBeVisible()
  await expect(page.getByText('待复核')).toBeVisible()
  await page.getByRole('button', { name: /VIP1.*¥88\.00/ }).click()
  await expect(page.getByText('原订单商品')).toBeVisible()
  await expect(page.getByRole('button', { name: '选择原商品发起退款' })).toBeVisible()
  await expect(page.getByLabel('复核说明')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '复核通过' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /进入渠道待处理/ })).toHaveCount(0)
  await expectCashierTouchTargets(page)
  await expectNoHorizontalOverflow(page)
  const accessibility = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(accessibility.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([])
  await page.screenshot({ path: 'artifacts/normalized-browser/refund-policy/manager-refund-request-320.png', fullPage: true })
})

test('cashier refresh applies current approval currency and amount without exposing stale refund actions', async ({page})=>{
  const data=await fixture()
  let limits:Record<string,number>|undefined={}
  await page.route('**/api/payments/workbench?*',route=>route.fulfill({json:{data:cashierWorkbenchFixture({canRequestRefund:false,canApproveRefund:true,canExecuteRefund:true,refundApprovalLimits:limits})}}))
  await page.goto(data.staffUrl);await verifyStaffDevice(page,data.dailyCredential)
  await page.getByLabel('员工账号').fill('sanmu');await page.getByLabel('四位 PIN').fill(data.employeePin)
  await page.getByRole('button',{name:/进入工作台/}).click()
  await expect(page.getByRole('button',{name:'收银复核',exact:true}).first()).toBeVisible()
  for(const value of [undefined,{}, {CNY:999}, {USD:50000}, {CNY:1000}] as Array<Record<string,number>|undefined>){
    limits=value;await page.setViewportSize({width:320,height:800});await page.goto('/staff/payments')
    await page.getByRole('button',{name:/VIP1.*¥88\.00/}).click()
    if(value?.CNY===1000)await expect(page.getByRole('button',{name:'复核通过',exact:true})).toBeVisible()
    else {await expect(page.getByRole('button',{name:'复核通过',exact:true})).toHaveCount(0);await expect(page.getByText(/复核额度/).first()).toBeVisible()}
    await expectNoHorizontalOverflow(page)
  }
})

test('mobile cashier can review but cannot initiate manager refund work', async ({ page }, testInfo) => {
  // Keep the global print fault visible through 200% text and short-viewport checks.
  await page.route('**/api/hardware/print-alerts',route=>route.fulfill({json:{data:{manager:true,asOf:new Date().toISOString(),alerts:[{station:'generation',failed:0,stalled:88,oldestAt:new Date().toISOString(),newestKey:'12345678-1234-4234-8234-123456789012',escalated:false}]}}}))
  const data = await fixture()
  await page.setViewportSize({ width: 320, height: 800 })
  await page.route('**/api/payments/workbench?*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data: cashierWorkbenchFixture({
      canRequestRefund: false,
      canApproveRefund: true,
      refundApprovalLimits:{CNY:200000},
      canExecuteRefund: true,
    }) }),
  }))
  await page.goto(data.staffUrl)
  await verifyStaffDevice(page, data.dailyCredential)
  await page.getByLabel('员工账号').fill('sanmu')
  await page.getByLabel('四位 PIN').fill(data.employeePin)
  await page.getByRole('button', { name: /进入工作台/ }).click()

  await page.getByRole('button', { name: '收银复核', exact: true }).first().click()
  await expect(page.getByRole('heading', { name: '收银与退款' })).toBeVisible()
  await page.getByRole('button', { name: /VIP1.*¥88\.00/ }).click()
  await expect(page.getByLabel('复核说明')).toBeVisible()
  await expect(page.getByRole('button', { name: '复核驳回' })).toBeVisible()
  await expect(page.getByRole('button', { name: '复核通过' })).toBeVisible()
  await page.getByLabel('复核说明').fill('隔离页面核对原商品和退款金额')
  const decisionRequests: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/refunds/')) {
      decisionRequests.push(request.url())
    }
  })
  const navigationStyles = () => page.locator('.normalized-mobile-nav button').evaluateAll((buttons) => buttons.map((button) => {
    const computed = getComputedStyle(button)
    const inline = (button as HTMLElement).style
    return { fontSize: computed.fontSize, color: computed.color, inlineFontSize: inline.fontSize, inlineLineHeight: inline.lineHeight, inlineColor: inline.color }
  }))
  const originalNavigationStyles = await navigationStyles()
  expect(originalNavigationStyles.every((style) => style.fontSize === '11px' && style.inlineFontSize === '' && style.inlineColor === '')).toBe(true)
  for (const width of [320, 390]) {
    await setRenderedTextScale(page, 1)
    await page.setViewportSize({ width, height: 800 })
    const originalFontSize = await page.getByRole('button', { name: '复核通过', exact: true })
      .evaluate((element) => parseFloat(getComputedStyle(element).fontSize))
    for (const scale of [1, 2] as const) {
      await setRenderedTextScale(page, scale)
      const actualFontSize = await page.getByRole('button', { name: '复核通过', exact: true })
        .evaluate((element) => parseFloat(getComputedStyle(element).fontSize))
      expect(actualFontSize).toBeCloseTo(originalFontSize * scale)
      for (const label of ['复核驳回', '复核通过']) {
        await expectCompleteButtonLabel(page.getByRole('button', { name: label, exact: true }), label)
      }
      const buttons = await page.locator('.cashier-decision-form .cashier-action-row button')
        .evaluateAll((elements) => elements.map((element) => {
          const rect = element.getBoundingClientRect()
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
        }))
      expect(buttons).toHaveLength(2)
      const [reject, approve] = buttons
      expect(reject.right <= approve.left + 1 || approve.right <= reject.left + 1
        || reject.bottom <= approve.top + 1 || approve.bottom <= reject.top + 1,
      'refund decision buttons must not overlap').toBe(true)
      await expect(page.getByRole('button', { name: '选择原商品发起退款' })).toHaveCount(0)
      await expectCashierTouchTargets(page)
      await expectNoHorizontalOverflow(page)
      await page.screenshot({ path: testInfo.outputPath(`cashier-refund-review-${width}-${scale * 100}.png`) })
    }
  }
  await setRenderedTextScale(page, 1)
  await page.setViewportSize({ width: 320, height: 800 })
  expect(await navigationStyles(), 'Axe must check restored production navigation styles after the 200% layout checks').toEqual(originalNavigationStyles)
  expect(decisionRequests, 'layout checks must not submit refund decisions').toEqual([])
  await expect(page.getByRole('button', { name: '选择原商品发起退款' })).toHaveCount(0)
  await expectCashierTouchTargets(page)
  await expectNoHorizontalOverflow(page)
  const accessibility = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(accessibility.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([])
  await page.screenshot({ path: 'artifacts/normalized-browser/refund-policy/cashier-refund-review-320.png', fullPage: true })
})

test('mobile administrator publishes a permission and sees server-verified feedback in view', async ({ page }) => {
  const data = await fixture()
  await page.goto(data.staffUrl)
  await verifyStaffDevice(page, data.dailyCredential)
  await page.getByLabel('员工账号').fill(data.adminEmployeeCode)
  await page.getByLabel('四位 PIN').fill(data.adminEmployeePin)
  await page.getByRole('button', { name: /进入工作台/ }).click()

  await expect(page.getByRole('heading', { name: '乌鸦' })).toBeVisible()
  await page.getByLabel('现在要做什么').getByRole('button', { name: '系统配置', exact: true }).click()
  await expect(page.getByRole('heading', { name: '管理员控制中心' })).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await page.getByRole('button', { name: /岗位权限/ }).click()
  const editorHeading = page.getByRole('heading', { name: '岗位权限' })
  await expect(editorHeading).toBeVisible()
  await expect.poll(() => editorHeading.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return rect.top >= 0 && rect.bottom <= window.innerHeight
  })).toBe(true)
  await page.getByLabel('选择岗位').selectOption({ label: '系统管理员（1人）' })
  await page.getByPlaceholder('搜索权限名称').fill('订单折扣')
  const checkbox = page.getByRole('checkbox')
  await expect(checkbox).toHaveCount(1)
  await checkbox.check()
  await page.getByLabel('发布原因').fill('浏览器验收岗位职责调整')
  await page.getByRole('button', { name: '发布1项修改' }).click()

  const feedback = page.getByRole('status').filter({ hasText: '配置已发布并复核' })
  await expect(feedback).toBeVisible()
  await expect(feedback).toContainText('下方展示当前权限')
  const publishedPermissions = await page.request.get('/api/staff-access/overview')
  expect(publishedPermissions.ok()).toBe(true)
  const publishedOverview = (await publishedPermissions.json()).data
  expect(publishedOverview.roles.find((role: { code: string; permissionCodes: string[] }) => role.code === 'ADMIN')?.permissionCodes).toContain('order.discount')
  await expect.poll(() => feedback.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return rect.top >= 0 && rect.bottom <= window.innerHeight
  })).toBe(true)

  await page.getByRole('button', { name: /审批与范围/ }).click()
  await page.getByLabel('选择岗位').selectOption({ label: '系统管理员（1人）' })
  await page.getByLabel('订单折扣启用').check()
  await page.getByLabel('订单折扣单次上限').fill('1000')
  await page.getByRole('button', { name: '发布1项修改' }).click()
  await expect(page.getByRole('status').filter({ hasText: '1项配置已发布并复核' })).toBeVisible()

  await page.getByRole('button', { name: /入口与设备/ }).click()
  await page.getByLabel('选择岗位').selectOption({ label: '系统管理员（1人）' })
  await page.getByLabel('设备高频入口').check()
  await page.getByRole('button', { name: '发布1项修改' }).click()
  await expect(page.getByRole('status').filter({ hasText: '1项配置已发布并复核' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: 'artifacts/normalized-browser/staff-access-admin-mobile.png', fullPage: true })
})

test('mobile manager payment choices stay synchronized with two guests at the same table', async ({ page, browser }) => {
  const data = await fixture()
  await page.goto(data.staffUrl)
  await verifyStaffDevice(page, data.dailyCredential)
  await page.getByLabel('员工账号').fill(data.employeeCode)
  await page.getByLabel('四位 PIN').fill(data.employeePin)
  await page.getByRole('button', { name: /进入工作台/ }).click()

  await page.getByRole('button', { name: '现场', exact: true }).first().click()
  await expect(page.getByRole('heading', { name: '找到桌台，直接处理' })).toBeVisible()
  await page.getByRole('button', { name: /^W1 \d+人 · / }).click()
  const tableActions = page.getByRole('dialog', { name: 'W1桌台操作' })
  await expect(tableActions).toBeVisible()
  await expect(tableActions.getByRole('button', { name: '协助点单' })).toBeVisible()
  await expect(tableActions.getByRole('button', { name: '赠送商品' })).toBeHidden()
  await tableActions.locator('.staff-table-more > summary').click()
  await expect(tableActions.getByRole('button', { name: '赠送商品' })).toBeVisible()
  const memberBenefitTasks = tableActions.getByRole('region', { name: 'W1会员权益' })
  await expect(memberBenefitTasks).toBeVisible()
  await expect(memberBenefitTasks).toContainText('当前范围暂无待办')

  await tableActions.getByRole('button', { name: '协助点单' }).click()
  const paidSheet = page.getByRole('dialog', { name: 'W1协助点单' })
  await paidSheet.getByRole('button',{name:'挂桌账',exact:true}).click()
  await paidSheet.getByLabel('搜索菜单商品').fill(data.orderableProductName)
  await paidSheet.getByRole('button', { name: `加入${data.orderableProductName}` }).click()
  await paidSheet.getByRole('button', { name: '查看已选' }).click()
  await paidSheet.getByRole('dialog', { name: '购物车明细' }).getByRole('button', { name: '核对无误，确认下单' }).click()
  await paidSheet.getByRole('dialog', { name: '确认上单' }).getByRole('button', { name: '确认上单' }).click()
  await expect(page.getByRole('status', { name: '操作结果', exact: true })).toContainText('W1 已挂桌账，未收齐，已送制作')

  await tableActions.getByRole('button', { name: '本桌收款' }).click()
  const tablePayment = page.getByRole('dialog', { name: 'W1本桌收款' })
  const adjustment = tablePayment.getByLabel('查看或调整订单与金额')
  const existingPayment = tablePayment.getByRole('button', { name: '另收一笔' })
  await expect(adjustment.or(existingPayment)).toBeVisible()
  if (await existingPayment.isVisible()) {
    await existingPayment.click()
    await page.getByRole('alertdialog', { name: '另收一笔' }).getByRole('button', { name: '确认另收一笔' }).click()
  }
  const amountInput = tablePayment.getByLabel('本次收款金额（元）')
  await expect(amountInput).toBeHidden()
  await adjustment.click()
  await amountInput.fill('0.01')
  await expect(tablePayment.getByLabel('本桌本次收款合计')).toContainText('0.01')
  await amountInput.fill('')
  await adjustment.click()
  await expect(tablePayment.getByRole('button', { name: '顾客扫二维码' })).toBeVisible()
  await expect(tablePayment.getByRole('button', { name: '扫顾客付款码' })).toBeVisible()
  await expect(tablePayment.getByRole('button', { name: '现金收款' })).toBeVisible()
  await tablePayment.getByRole('button', { name: '现金收款' }).click()
  const cashConfirmation = page.getByRole('alertdialog', { name: '确认 W1 已收到现金' })
  await expect(cashConfirmation).toContainText('已经实际收到')
  await cashConfirmation.getByRole('button', { name: '暂未收到' }).click()
  await tablePayment.getByRole('button', { name: '关闭本桌收款' }).click()

  await tableActions.getByRole('button', { name: '协助点单' }).click()
  const immediateSheet = page.getByRole('dialog', { name: 'W1协助点单' })
  await immediateSheet.getByRole('button', { name: '立即结算' }).click()
  await immediateSheet.getByLabel('搜索菜单商品').fill(data.orderableProductName)
  await immediateSheet.getByRole('button', { name: `加入${data.orderableProductName}` }).click()
  await immediateSheet.getByRole('button', { name: '查看已选' }).click()
  await immediateSheet.getByRole('dialog', { name: '购物车明细' }).getByRole('button', { name: '核对无误，确认下单' }).click()
  await immediateSheet.getByRole('dialog', { name: '确认上单' }).getByRole('button', { name: '确认上单' }).click()
  await expect(immediateSheet.getByRole('button', { name: /客人扫二维码/ })).toBeVisible()
  await expect(immediateSheet.getByRole('button', { name: /扫客人付款码/ })).toBeVisible()
  await immediateSheet.getByRole('button', { name: /扫客人付款码/ }).click()
  const scanner = page.getByRole('dialog', { name: /本次收款/ })
  await expect(scanner.getByText('客户付款码')).toBeVisible()
  await scanner.getByTitle('关闭').click()
  const staffQrResponse = page.waitForResponse((response) => (
    response.request().method() === 'POST' && response.url().endsWith('/api/payments')
  ))
  await immediateSheet.getByRole('button', { name: /客人扫二维码/ }).click()
  const staffQrBody = await (await staffQrResponse).json() as {
    data: { providerAction: { paymentId: string; orderPublicId: string } }
  }
  await expect(immediateSheet.getByText('测试付款动作已建立')).toBeVisible()
  await immediateSheet.getByRole('button', { name: '完成演练' }).click()

  await tableActions.getByRole('button', { name: '本桌收款' }).click()
  const reopenedTablePayment = page.getByRole('dialog', { name: 'W1本桌收款' })
  await expect(reopenedTablePayment.getByRole('button', { name: '查原付款', exact: true })).toBeVisible()
  await expect(reopenedTablePayment.getByRole('button', { name: '顾客扫二维码' })).toHaveCount(0)
  await reopenedTablePayment.getByRole('button', { name: '另收一笔' }).click()
  await page.getByRole('alertdialog', { name: '另收一笔' }).getByRole('button', { name: '确认另收一笔' }).click()
  await expect(reopenedTablePayment.getByRole('button', { name: '顾客扫二维码' })).toBeEnabled()
  await expect(reopenedTablePayment.getByRole('button', { name: '未到账，重新收款' })).toHaveCount(0)
  await reopenedTablePayment.getByRole('button', { name: '关闭本桌收款' }).click()

  await tableActions.getByRole('button', { name: '协助点单' }).click()
  const barcodeSheet = page.getByRole('dialog', { name: 'W1协助点单' })
  await barcodeSheet.getByRole('button', { name: '立即结算' }).click()
  await barcodeSheet.getByLabel('搜索菜单商品').fill(data.orderableProductName)
  await barcodeSheet.getByRole('button', { name: `加入${data.orderableProductName}` }).click()
  await barcodeSheet.getByRole('button', { name: '查看已选' }).click()
  await barcodeSheet.getByRole('dialog', { name: '购物车明细' }).getByRole('button', { name: '核对无误，确认下单' }).click()
  await barcodeSheet.getByRole('dialog', { name: '确认上单' }).getByRole('button', { name: '确认上单' }).click()
  await barcodeSheet.getByRole('button', { name: /扫客人付款码/ }).click()
  const barcodeScanner = page.getByRole('dialog', { name: /本次收款/ })
  await barcodeScanner.getByLabel('客户付款码').fill('134567890123456789')
  const barcodeResponse = page.waitForResponse((response) => (
    response.request().method() === 'POST' && response.url().endsWith('/api/payments')
  ))
  await barcodeScanner.getByRole('button', { name: '确认发起收款' }).click()
  const barcodeBody = await (await barcodeResponse).json() as {
    data: { providerAction: { orderPublicId: string } }
  }
  await expect(barcodeSheet.getByText('测试付款动作已建立')).toBeVisible()
  await barcodeSheet.getByRole('button', { name: '完成演练' }).click()

  if (!await tableActions.getByRole('button', { name: '赠送商品' }).isVisible()) await tableActions.locator('.staff-table-more > summary').click()
  await tableActions.getByRole('button', { name: '赠送商品' }).click()
  const giftSheet = page.getByRole('dialog', { name: 'W1赠送商品' })
  await expect(giftSheet).toContainText('按本人岗位额度执行，赠送原因全程留痕')
  await expect(giftSheet.getByText('会员权益')).toHaveCount(0)
  await giftSheet.getByLabel('搜索点单商品').fill(data.orderableProductName)
  await giftSheet.getByRole('button', { name: `添加${data.orderableProductName}` }).click()
  await giftSheet.getByLabel('赠送原因').fill('浏览器验收生日关怀')
  await giftSheet.getByRole('button', { name: '确认赠送并出品' }).click()
  await expect(page.getByRole('status', { name: '操作结果', exact: true })).toContainText('W1 商品已赠送并发送出品')

  await page.goto(data.guestUrl)
  await expect(page.getByTestId('normalized-guest-app')).toBeVisible()
  await page.getByRole('button', { name: /历史已下单.*W1/ }).click()
  const syncedOrders = page.getByRole('dialog', { name: '本桌历史订单' })
  await expect(async () => {
    expect(await syncedOrders.getByText('服务员协助点单').count()).toBeGreaterThanOrEqual(4)
  }).toPass()
  const staffQrOrder = syncedOrders.getByTestId(`guest-table-order-${staffQrBody.data.providerAction.orderPublicId}`)
  await expect(staffQrOrder).toContainText('等待付款')
  await expect(staffQrOrder.getByRole('button', { name: /微信支付/ })).toBeEnabled()

  const barcodeOrder = syncedOrders.getByTestId(`guest-table-order-${barcodeBody.data.providerAction.orderPublicId}`)
  await expect(barcodeOrder).toContainText('等待付款')
  await expect(barcodeOrder.getByRole('button', { name: /微信支付/ })).toBeEnabled()

  const secondGuestContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: 'zh-CN',
  })
  const secondGuest = await secondGuestContext.newPage()
  await secondGuest.goto(data.guestUrl)
  await expect(secondGuest.getByTestId('normalized-guest-app')).toBeVisible()
  await secondGuest.getByRole('button', { name: /历史已下单.*W1/ }).click()
  const secondGuestOrders = secondGuest.getByRole('dialog', { name: '本桌历史订单' })
  await expect(async () => {
    expect(await secondGuestOrders.getByText('服务员协助点单').count()).toBeGreaterThanOrEqual(4)
  }).toPass()
  await expect(secondGuestOrders.getByTestId(`guest-table-order-${staffQrBody.data.providerAction.orderPublicId}`)).toContainText(data.orderableProductName)
  await expect(secondGuestOrders.getByTestId(`guest-table-order-${barcodeBody.data.providerAction.orderPublicId}`)).toContainText('等待付款')
  await secondGuestContext.close()
})

test('two guests see the same server cart before either one checks out', async ({ page, browser }) => {
  const data = await fixture()
  const secondGuestContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  const secondGuest = await secondGuestContext.newPage()
  const sharedCartRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/api/guest/shared-cart')) sharedCartRequests.push(request.url())
  })

  try {
    await page.goto(data.guestUrl)
    await secondGuest.goto(data.guestUrl)
    await expect(page.getByTestId('normalized-guest-app')).toBeVisible()
    await expect(secondGuest.getByTestId('normalized-guest-app')).toBeVisible()

    const firstCart = page.getByRole('complementary', { name: '订单结算' })
    const secondCart = secondGuest.getByRole('complementary', { name: '订单结算' })
    await expect(firstCart).toBeVisible()
    await expect(secondCart).toBeVisible()
    const beforeCount = await guestCartItemCount(firstCart)
    await page.getByLabel('搜索菜单商品').fill(data.orderableProductName)
    const add = page.getByRole('button', { name: `加入${data.orderableProductName}` })
    const increase = page.getByRole('button', { name: `增加${data.orderableProductName}` })
    await expect(add.or(increase)).toBeVisible()
    if (await add.isVisible()) await add.click()
    else await increase.click()

    await expect.poll(() => guestCartItemCount(firstCart)).toBe(beforeCount + 1)
    await expect.poll(() => guestCartItemCount(secondCart)).toBe(beforeCount + 1)
    await expect(firstCart).toBeVisible()
    await expect(secondCart).toBeVisible()
    expect(sharedCartRequests.some((url) => url.endsWith('/api/guest/shared-cart/lines'))).toBe(true)
  } finally {
    await secondGuestContext.close()
  }
})

function cashierWorkbenchFixture(actions: {
  canRequestRefund: boolean
  canApproveRefund: boolean
  canExecuteRefund: boolean
  refundApprovalLimits?: Record<string, number>
} = {
  canRequestRefund: true,
  canApproveRefund: false,
  canExecuteRefund: false,
}) {
  return {
    businessDate: '2026-08-13',
    query: '',
    actions: {
      ...actions,
      canViewReconciliation: false,
      canManageKdsException: false,
    },
    summary: {
      orderCount: 1,
      capturedPaymentCount: 1,
      requestedRefundCount: 1,
      processingRefundCount: 0,
    },
    orders: [{
      id: 'order-browser-refund-001',
      publicId: 'ORDER-VIP1-BROWSER-001',
      tableCode: 'VIP1',
      channel: 'staff_assisted',
      status: 'completed',
      paymentStatus: 'paid',
      outstandingAmountMinor: 0,
      totalAmountMinor: 8_800,
      currency: 'CNY',
      submittedAt: '2026-08-13T12:00:00.000Z',
      createdAt: '2026-08-13T11:59:00.000Z',
      items: [{
        id: 'item-browser-refund-001',
        productName: '精酿啤酒',
        quantity: 1,
        totalAmountMinor: 8_800,
        status: 'delivered',
      }],
      kdsTasks: [],
      payments: [{
        id: 'payment-browser-refund-001',
        publicId: 'PAYMENT-BROWSER-001',
        provider: 'postar',
        method: 'native_qr',
        providerTransactionId: 'POSTAR-BROWSER-001',
        amountMinor: 8_800,
        currency: 'CNY',
        status: 'succeeded',
        succeededAt: '2026-08-13T12:02:00.000Z',
        createdAt: '2026-08-13T12:01:00.000Z',
        reservedRefundAmountMinor: 1_000,
        remainingRefundableMinor: 7_800,
        refundableItems: [{
          id: 'item-browser-refund-001',
          productName: '精酿啤酒',
          quantity: 1,
          totalAmountMinor: 8_800,
          status: 'delivered',
          reservedRefundAmountMinor: 1_000,
          remainingRefundableMinor: 7_800,
        }],
        refunds: [{
          id: 'refund-browser-001',
          publicId: 'REFUND-BROWSER-001',
          paymentId: 'payment-browser-refund-001',
          providerRefundId: null,
          amountMinor: 1_000,
          currency: 'CNY',
          status: 'requested',
          reason: '商品未出品',
          requestedByEmployeeId: '00000000-0000-4000-8000-000000000099',
          requestedByEmployeeName: '三沐',
          approvedByEmployeeId: null,
          approvedByEmployeeName: null,
          decisionReason: null,
          receiptReference: null,
          completedAt: null,
          createdAt: '2026-08-13T12:05:00.000Z',
          allocations: [{ orderItemId: 'item-browser-refund-001', amountMinor: 1_000 }],
        }],
      }],
    }],
  }
}

test('the cashier can use ordinary orders while the activity totals load, fail and retry', async ({ page }) => {
  const data = await fixture()
  const ordinary = cashierWorkbenchFixture()
  await page.route('**/api/payments/workbench?*', route => route.fulfill({
    json: {data: {...ordinary, activityRegistrations: [], actions: {...ordinary.actions, canUseActivityCashier: true}}},
  }))
  await page.goto(data.staffUrl)
  await verifyStaffDevice(page, data.dailyCredential)
  await page.getByLabel('员工账号').fill(data.employeeCode)
  await page.getByLabel('四位 PIN').fill(data.employeePin)
  await page.getByRole('button', {name:/进入工作台/}).click()
  await expect(page.getByTestId('normalized-workspace')).toBeVisible()
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let attempts = 0
  await page.route('**/api/payments/workbench/todo-summary', async route => {
    if (++attempts === 1) {
      await pending
      await route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: '汇总暂时不可用' } } })
      return
    }
    await route.fulfill({ json: { data: { asOf: new Date().toISOString(), activities: {
      pendingPayment: 0, requestedRefund: 2, processingRefund: 0,
    } } } })
  })
  try {
    await page.clock.install()
    await page.goto('/staff/payments')
    const order = page.locator('[data-cashier-order-id]').first()
    await expect(order).toBeVisible()
    await expect(page.getByText('正在读取活动收银待办…')).toBeVisible()
    release()
    await page.getByRole('button', {name: '重读完整活动待办'}).click()
    await expect(page.getByRole('button', {name: /2.*活动待复核/})).toBeVisible()
    await expect(order).toBeVisible()
    await page.clock.pauseAt(new Date(Date.now()+250))
    const filtered = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/payments/workbench'
      && new URL(response.url()).searchParams.get('paymentState') === 'unpaid')
    await page.locator('.cashier-workbench-filters').getByLabel('支付状态').selectOption('unpaid')
    expect((await filtered).status()).toBe(200)
    expect(attempts).toBe(2)
    const nextSummary = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/payments/workbench/todo-summary')
    await page.clock.fastForward(15_000)
    expect((await nextSummary).status()).toBe(200)
  } finally {
    release()
    await page.unrouteAll({ behavior: 'wait' })
  }
})
