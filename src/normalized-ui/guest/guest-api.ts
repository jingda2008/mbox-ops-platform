import type { GuestMenuProduct, GuestMood } from './guest-model.js'
import type { MenuRecommendationScene } from '../../shared/contracts.js'
import type { MenuBundleUnitSelection } from '../../shared/contracts.js'
import type { OnlinePaymentAction } from '../../shared/online-payment-contracts.js'

export type { OnlinePaymentAction } from '../../shared/online-payment-contracts.js'

export type GuestApiFailureKind = 'timeout' | 'network' | 'http' | 'invalid_response' | 'aborted'

export class GuestApiError extends Error {
  readonly kind: GuestApiFailureKind
  readonly status: number | null
  readonly code: string
  readonly retryAt: string | null
  readonly details: Record<string, unknown> | null

  constructor(
    message: string,
    kind: GuestApiFailureKind,
    status: number | null = null,
    code = 'GUEST_API_ERROR',
    retryAt: string | null = null,
    details: Record<string, unknown> | null = null,
  ) {
    super(message)
    this.name = 'GuestApiError'
    this.kind = kind
    this.status = status
    this.code = code
    this.retryAt = retryAt
    this.details = details
  }

  get retryable(): boolean {
    return this.kind === 'timeout' || this.kind === 'network' || this.status === 429 || (this.status ?? 0) >= 500
  }
}

export interface GuestSessionView {
  status: 'active' | 'already_active' | 'waiting_for_table'
  message?: string
  table: { code: string; displayName: string }
  businessDate?: string
  expiresAt?: string
  cartScope?: string | null
  // Sessions opened before the shared-cart migration remain on v1 until they
  // close. Missing is treated as v1 so a mixed-version rollout fails safe.
  cartProtocolVersion?: 1 | 2 | null
  capabilities?: string[]
}

export interface GuestOrderResult {
  prepaymentSettlement?:boolean
  cart: {
    itemCount: number
    lineCount: number
    items: Array<{
      productId: string
      name: string
      quantity: number
      unitAmountMinor: number
      totalAmountMinor: number
      currency: string
      note: string | null
    }>
  }
  order: {
    publicId: string
    status: string
    paymentStatus: string
    note: string | null
    attentionRequired: boolean
    kdsNotice: string | null
  }
  settlement: {
    subtotalAmountMinor: number
    discountAmountMinor: number
    payableAmountMinor: number
    currency: string
  }
  payment: {
    publicId: string
    mode: 'wechat_jsapi' | 'wechat_native_qr' | 'simulation'
    provider: string
    method: string
    status: string
    simulated: boolean
    providerAction: OnlinePaymentAction
  } | null
}

export interface GuestSharedCart {
  prepayment?: {mode:'prepaid';minimumMinor:number;waiverMinor:number;availableMinor:number;qualifyingGoodsMinor:number;shortfallMinor:number;initialFundingRequiredMinor:number;differenceChargingEnabled:false;message:string;myPendingReceipts:Array<{id:string;publicId:string;amountMinor:number}>;mySharedReceipts:Array<{id:string;publicId:string;availableMinor:number}>}
  minimumSpend?: {minimumMinor:number;consumedMinor:number;cartMinor:number;shortfallMinor:number;message:string}
  cartPublicId: string
  generation: number
  version: number
  status: 'open' | 'submitting' | 'submitted' | 'expired'
  guestWritesFrozen: boolean
  lines: Array<{
    productId: string
    name: string
    quantity: number
    unitPriceMinor: number | null
    subtotalAmountMinor: number | null
    currency: string | null
    available: boolean
    unavailableReason: string | null
    portionIds?: string[]
    bundleSelections?: MenuBundleUnitSelection[]
  }>
  totalAmountMinor: number | null
  currency: string | null
  updatedAt: string
  allowedActions: string[]
}

export interface GuestSharedCartCheckoutResult extends GuestOrderResult {
  sharedCart: GuestSharedCart
}

export interface GuestTableOrder {
  tableServiceEnded?: boolean
  publicId: string
  round: number
  channel: 'guest_qr' | 'staff_assisted' | 'cashier' | 'reservation' | 'integration'
  sourceText: string
  status: 'submitted' | 'confirmed' | 'fulfilling' | 'completed'
  visibility: 'shared'
  isMine: boolean
  createdAt: string
  paymentStatus: 'unpaid' | 'pending' | 'partially_paid' | 'paid' | 'partially_refunded' | 'refunded'
  paymentAccess: 'available' | 'staff_collecting' | 'payment_in_progress' | 'status_review' | 'not_required'
  payableAmountMinor: number
  receivableReductionMinor?: number
  receivableIncreaseMinor?: number
  settlementReviewRequired?: boolean
  currency: string
  items: Array<{
    id?: string
    progressText?: string
    components?: Array<{ name: string; quantity: number; progressText?: string }>
    productId: string
    name: string
    quantity: number
    status: 'submitted' | 'accepted' | 'preparing' | 'ready' | 'delivered' | 'cancelled'
  }>
}

export interface GuestMenuCatalogResult {
  products: GuestMenuProduct[]
  partySize: number
  recommendationScene?: MenuRecommendationScene
}

export type GuestPerformancePhase = 'no_schedule' | 'upcoming' | 'live' | 'between' | 'ended'

export interface GuestPerformanceSchedule {
  id: string
  performerStageName: string
  performerProfile: {
    bio?: string
    imageUrl?: string
    genres?: string[]
    styles?: string[]
    highlights?: string[]
  }
  startsAt: string
  endsAt: string
  status: 'scheduled' | 'performing' | 'completed' | 'cancelled'
  sortOrder: number
}

export interface GuestDailyPerformanceView {
  timezone: string
  localDate: string
  phase: GuestPerformancePhase
  current: GuestPerformanceSchedule | null
  next: GuestPerformanceSchedule | null
  startsInSeconds: number | null
  remainingSeconds: number | null
  schedules: GuestPerformanceSchedule[]
}

export interface GuestServiceResult {
  status: 'created' | 'merged' | 'rate_limited'
  message: string
  retryAt?: string | null
}

export interface GuestCheckoutAbandonmentView {
  orderPublicId: string
  operationalState: 'cancelled'
  paymentState: 'not_required' | 'reconciliation_pending'
}

export interface GuestApiClientOptions {
  fetch?: typeof fetch
  defaultTimeoutMs?: number
}

interface RequestOptions {
  signal?: AbortSignal
  idempotencyKey?: string
}

export class GuestApiClient {
  private readonly send: typeof fetch
  private readonly timeoutMs: number
  private readonly deviceKey: string

  constructor(
    deviceKey: string,
    options: Readonly<GuestApiClientOptions> = {},
  ) {
    this.deviceKey = deviceKey
    this.send = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.timeoutMs = validTimeout(options.defaultTimeoutMs ?? 8_000)
  }

  async scanTable(tableQrToken: string, options: Readonly<RequestOptions> = {}): Promise<GuestSessionView> {
    const body = await this.request<unknown>('/api/guest/session/scan', {
      method: 'POST',
      body: { tableQrToken, deviceKey: this.deviceKey },
      signal: options.signal,
    })
    const data = responseData(body)
    if (!isSessionView(data)) throw invalidResponse()
    return data
  }

  async waitForTable(tableQrToken: string, options: Readonly<RequestOptions> = {}): Promise<{status:'ready_for_scan';table:GuestSessionView['table']} | (GuestSessionView & {status:'waiting_for_table'})> {
    const data = responseData(await this.request<unknown>('/api/guest/session/wait', {
      method: 'POST', body: { tableQrToken, deviceKey: this.deviceKey }, signal: options.signal,
    }))
    if (isObject(data) && data.status === 'ready_for_scan' && isObject(data.table)
      && typeof data.table.code === 'string' && typeof data.table.displayName === 'string') {
      return {status:'ready_for_scan', table:{code:data.table.code,displayName:data.table.displayName}}
    }
    if (isSessionView(data) && data.status === 'waiting_for_table') return {...data,status:'waiting_for_table'}
    throw invalidResponse()
  }

  async loadSession(options: Readonly<RequestOptions> = {}): Promise<GuestSessionView> {
    const body = await this.request<unknown>('/api/guest/session', { method: 'GET', signal: options.signal })
    const data = responseData(body)
    if (!isSessionView(data) || data.status !== 'active') throw invalidResponse()
    return data
  }

  async searchMenu(search = '', options: Readonly<RequestOptions> = {}): Promise<GuestMenuCatalogResult> {
    const products: GuestMenuProduct[] = []
    let partySize = 1
    let recommendationScene: MenuRecommendationScene | undefined
    const pageSize = 100
    for (let offset = 0; offset < 1_000; offset += pageSize) {
      const query = new URLSearchParams({ search: search.trim(), limit: String(pageSize), offset: String(offset) })
      const body = await this.request<unknown>(`/api/guest/menu/products?${query.toString()}`, {
        method: 'GET', signal: options.signal,
      })
      const data = responseData(body)
      if (!Array.isArray(data) || !data.every(isMenuProduct)) throw invalidResponse()
      const meta = responseMeta(body)
      if (Number.isSafeInteger(meta.partySize) && Number(meta.partySize) >= 1 && Number(meta.partySize) <= 200) {
        partySize = Number(meta.partySize)
      }
      if (isRecommendationScene(meta.recommendationScene)) recommendationScene = meta.recommendationScene
      products.push(...data.map((product, index) => ({
        ...product,
        serverRecommendationOrder: offset + index,
      })))
      if (data.length < pageSize) break
    }
    return { products, partySize, recommendationScene }
  }

  async submitOrder(
    input: Readonly<{
      items: Array<{ productId: string; quantity: number; note?: string; bundleSelections?:MenuBundleUnitSelection[] }>
      note: string | null
      confirmedDuplicateOrderId?: string
    }>,
    options: Readonly<RequestOptions> & { idempotencyKey: string },
  ): Promise<GuestOrderResult> {
    const body = await this.request<unknown>('/api/guest/orders', {
      method: 'POST', body: input, signal: options.signal, idempotencyKey: options.idempotencyKey,
    })
    const data = responseData(body)
    if (!isOrderResult(data)) throw invalidResponse()
    return data
  }

  async loadSharedCart(options: Readonly<RequestOptions> = {}): Promise<GuestSharedCart> {
    const body = await this.request<unknown>('/api/guest/shared-cart', {
      method: 'GET', signal: options.signal,
    })
    const data = responseData(body)
    if (!isSharedCart(data)) throw invalidResponse()
    return data
  }

  async adjustSharedCart(
    input: Readonly<{ productId: string; delta: number; expectedGeneration: number; expectedVersion: number;
      bundleSelections?:readonly MenuBundleUnitSelection[] }>,
    options: Readonly<RequestOptions> & { idempotencyKey: string },
  ): Promise<GuestSharedCart> {
    const body = await this.request<unknown>('/api/guest/shared-cart/lines', {
      method: 'POST', body: input, signal: options.signal, idempotencyKey: options.idempotencyKey,
    })
    const data = responseData(body)
    if (!isSharedCart(data)) throw invalidResponse()
    return data
  }

  async removeSharedCartLine(
    input:Readonly<{ productId:string;expectedGeneration:number;expectedVersion:number }>,
    options:Readonly<RequestOptions>&{ idempotencyKey:string },
  ):Promise<GuestSharedCart> {
    const body=await this.request<unknown>(`/api/guest/shared-cart/lines/${encodeURIComponent(input.productId)}`,{
      method:'DELETE',body:{ expectedGeneration:input.expectedGeneration,expectedVersion:input.expectedVersion },
      signal:options.signal,idempotencyKey:options.idempotencyKey,
    })
    const data=responseData(body)
    if (!isSharedCart(data)) throw invalidResponse()
    return data
  }

  async replaceSharedCartBundleSelection(
    input:Readonly<{ productId:string;unitIndex:number;bundleSelection:MenuBundleUnitSelection;
      expectedGeneration:number;expectedVersion:number }>,
    options:Readonly<RequestOptions>&{ idempotencyKey:string },
  ):Promise<GuestSharedCart>{
    const body=await this.request<unknown>(
      `/api/guest/shared-cart/lines/${encodeURIComponent(input.productId)}/bundle-selections/${input.unitIndex}`,
      { method:'PUT',body:{
        bundleSelection:input.bundleSelection,
        expectedGeneration:input.expectedGeneration,
        expectedVersion:input.expectedVersion,
      },signal:options.signal,idempotencyKey:options.idempotencyKey },
    )
    const data=responseData(body)
    if(!isSharedCart(data))throw invalidResponse()
    return data
  }

  async revokeTablePrepayment(paymentId:string):Promise<void>{
    await this.request('/api/guest/table-prepayment/revoke',{method:'POST',body:{paymentId},idempotencyKey:`prepay-revoke-${paymentId}`})
  }
  async prepayTable(amountMinor:number,options:Readonly<RequestOptions>&{idempotencyKey:string}):Promise<OnlinePaymentAction>{
    const result=await this.request<unknown>('/api/guest/table-prepayment',{method:'POST',body:{amountMinor,sharedTableConsent:'v1'},idempotencyKey:options.idempotencyKey})
    const data=responseData(result);if(!isOnlinePaymentAction(data))throw invalidResponse();return data
  }
  async queryPrepayment(paymentId:string):Promise<void>{
    await this.request(`/api/payments/${encodeURIComponent(paymentId)}/provider-query`,{method:'POST',body:{},idempotencyKey:`prepay-query-${crypto.randomUUID()}`})
  }

  async checkoutSharedCart(
    input: Readonly<{
      prepayment?:boolean
      expectedGeneration: number
      expectedVersion: number
      note: string | null
      lineNotes?: Array<{ portionId: string; note: string }>
      confirmedDuplicateOrderId?: string
    }>,
    options: Readonly<RequestOptions> & { idempotencyKey: string },
  ): Promise<GuestSharedCartCheckoutResult> {
    const {prepayment,...payload}=input
    const body = await this.request<unknown>(prepayment?'/api/guest/shared-cart/prepayment-settlement':'/api/guest/shared-cart/checkout', {
      method: 'POST', body: payload, signal: options.signal, idempotencyKey: options.idempotencyKey,
    })
    const data = responseData(body)
    if (!isSharedCartCheckoutResult(data)) throw invalidResponse()
    return data
  }

  async loadTableOrders(options: Readonly<RequestOptions> = {}): Promise<GuestTableOrder[]> {
    const body = await this.request<unknown>('/api/guest/orders/table', {
      method: 'GET', signal: options.signal,
    })
    const data = responseData(body)
    if (!Array.isArray(data) || !data.every(isTableOrder)) throw invalidResponse()
    return data
  }

  async loadTodayPerformance(options: Readonly<RequestOptions> = {}): Promise<GuestDailyPerformanceView> {
    const body = await this.request<unknown>('/api/guest/performances/today', {
      method: 'GET', signal: options.signal,
    })
    const data = responseData(body)
    if (!isDailyPerformance(data)) throw invalidResponse()
    return data
  }

  async payTableOrder(
    orderPublicId: string,
    options: Readonly<RequestOptions> & { idempotencyKey: string },
  ): Promise<OnlinePaymentAction> {
    const body = await this.request<unknown>(
      `/api/guest/orders/${encodeURIComponent(orderPublicId)}/payment`,
      { method: 'POST', body: {}, signal: options.signal, idempotencyKey: options.idempotencyKey },
    )
    const data = responseData(body)
    if (!isOnlinePaymentAction(data)) throw invalidResponse()
    return data
  }

  async abandonCheckout(
    orderPublicId: string,
    options: Readonly<RequestOptions> & { idempotencyKey: string },
  ): Promise<GuestCheckoutAbandonmentView> {
    const body = await this.request<unknown>(
      `/api/guest/orders/${encodeURIComponent(orderPublicId)}/abandon-checkout`,
      { method: 'POST', body: {}, signal: options.signal, idempotencyKey: options.idempotencyKey },
    )
    const data = responseData(body)
    if (!isObject(data)
      || typeof data.orderPublicId !== 'string'
      || data.operationalState !== 'cancelled'
      || !['not_required', 'reconciliation_pending'].includes(String(data.paymentState))) {
      throw invalidResponse()
    }
    return data as unknown as GuestCheckoutAbandonmentView
  }

  async requestService(
    input: Readonly<{ requestType: 'call_staff' | 'complaint' | 'custom'; detail: string | null }>,
    options: Readonly<RequestOptions> & { idempotencyKey: string },
  ): Promise<GuestServiceResult> {
    const body = await this.request<unknown>('/api/guest/service-requests', {
      method: 'POST', body: input, signal: options.signal, idempotencyKey: options.idempotencyKey,
      acceptDataOnError: true,
    })
    const data = responseData(body)
    if (!isServiceResult(data)) throw invalidResponse()
    return data
  }

  async recordMood(
    mood: GuestMood,
    options: Readonly<RequestOptions> & { idempotencyKey: string },
  ): Promise<{ recorded: true; mood: GuestMood; occurredAt: string }> {
    const body = await this.request<unknown>('/api/guest/mood', {
      method: 'POST', body: { mood }, signal: options.signal, idempotencyKey: options.idempotencyKey,
    })
    const data = responseData(body)
    if (!isObject(data) || data.recorded !== true || data.mood !== mood || typeof data.occurredAt !== 'string') {
      throw invalidResponse()
    }
    return data as { recorded: true; mood: GuestMood; occurredAt: string }
  }

  private async request<Data>(
    url: string,
    options: Readonly<{
      method: 'GET' | 'POST' | 'PUT' | 'DELETE'
      body?: unknown
      signal?: AbortSignal
      idempotencyKey?: string
      acceptDataOnError?: boolean
    }>,
  ): Promise<Data> {
    const controller = new AbortController()
    let timedOut = false
    const abortFromCaller = () => controller.abort(options.signal?.reason)
    if (options.signal?.aborted) abortFromCaller()
    else options.signal?.addEventListener('abort', abortFromCaller, { once: true })
    const timer = globalThis.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, this.timeoutMs)
    const headers = new Headers({ accept: 'application/json', 'x-mbox-guest-device': this.deviceKey })
    if (options.body !== undefined) headers.set('content-type', 'application/json')
    if (options.idempotencyKey !== undefined) headers.set('idempotency-key', options.idempotencyKey)

    try {
      const response = await this.send(url, {
        method: options.method,
        headers,
        credentials: 'include',
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: controller.signal,
      })
      const body = await readJson(response)
      if (!response.ok && !(options.acceptDataOnError === true && hasData(body))) {
        throw responseError(response, body)
      }
      return body as Data
    } catch (error) {
      if (error instanceof GuestApiError) throw error
      if (timedOut) throw new GuestApiError('处理时间有点长，请再试一次。', 'timeout')
      if (options.signal?.aborted) throw new GuestApiError('操作已取消。', 'aborted')
      throw new GuestApiError('网络好像走神了，请检查网络后重试。', 'network')
    } finally {
      globalThis.clearTimeout(timer)
      options.signal?.removeEventListener('abort', abortFromCaller)
    }
  }
}

function responseError(response: Response, body: unknown): GuestApiError {
  const error = isObject(body) && isObject(body.error) ? body.error : null
  const message = typeof error?.message === 'string' ? error.message : friendlyStatus(response.status)
  const code = typeof error?.code === 'string' ? error.code : 'HTTP_ERROR'
  const retryAt = typeof error?.retryAt === 'string' ? error.retryAt : null
  const details = isObject(error?.details) ? error.details : null
  return new GuestApiError(message, 'http', response.status, code, retryAt, details)
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    throw new GuestApiError('服务返回内容暂时无法读取，请重试。', 'invalid_response', response.status)
  }
}

function responseData(value: unknown): unknown {
  if (!isObject(value) || !('data' in value)) throw invalidResponse()
  return value.data
}

function responseMeta(value: unknown): Record<string, unknown> {
  return isObject(value) && isObject(value.meta) ? value.meta : {}
}

function hasData(value: unknown): boolean {
  return isObject(value) && 'data' in value
}

function isSessionView(value: unknown): value is GuestSessionView {
  if (!isObject(value) || !['active', 'already_active', 'waiting_for_table'].includes(String(value.status))) return false
  if (typeof value.message !== 'string' && value.status !== 'active') return false
  if (value.status !== 'waiting_for_table' && (typeof value.cartScope !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(value.cartScope))) return false
  return isObject(value.table)
    && typeof value.table.code === 'string'
    && typeof value.table.displayName === 'string'
    && (value.cartProtocolVersion === undefined || value.cartProtocolVersion === null || value.cartProtocolVersion === 1 || value.cartProtocolVersion === 2)
}

function isSharedCart(value: unknown): value is GuestSharedCart {
  return isObject(value)
    && typeof value.cartPublicId === 'string'
    && Number.isSafeInteger(value.generation)
    && Number.isSafeInteger(value.version)
    && ['open', 'submitting', 'submitted', 'expired'].includes(String(value.status))
    && typeof value.guestWritesFrozen === 'boolean'
    && Array.isArray(value.lines)
    && value.lines.every((line) => isObject(line)
      && typeof line.productId === 'string'
      && (line.portionIds === undefined || Array.isArray(line.portionIds) && line.portionIds.every(id => typeof id === 'string'))
      && typeof line.name === 'string'
      && Number.isSafeInteger(line.quantity)
      && (line.unitPriceMinor === null || Number.isSafeInteger(line.unitPriceMinor))
      && (line.subtotalAmountMinor === null || Number.isSafeInteger(line.subtotalAmountMinor))
      && (line.currency === null || typeof line.currency === 'string')
      && typeof line.available === 'boolean'
      && (line.unavailableReason === null || typeof line.unavailableReason === 'string')
      && (line.bundleSelections===undefined||isBundleSelections(line.bundleSelections)))
    && (value.totalAmountMinor === null || Number.isSafeInteger(value.totalAmountMinor))
    && (value.currency === null || typeof value.currency === 'string')
    && typeof value.updatedAt === 'string'
    && Array.isArray(value.allowedActions)
    && value.allowedActions.every((action) => typeof action === 'string')
}

function isBundleSelections(value:unknown):boolean{
  return Array.isArray(value)&&value.every((unit)=>isObject(unit)&&Array.isArray(unit.groups)
    &&unit.groups.every((group)=>isObject(group)&&typeof group.groupId==='string'
      &&Array.isArray(group.productIds)&&group.productIds.every((productId)=>typeof productId==='string')))
}

function isMenuProduct(value: unknown): value is GuestMenuProduct {
  return isObject(value)
    && typeof value.productId === 'string'
    && typeof value.code === 'string'
    && typeof value.name === 'string'
    && typeof value.categoryCode === 'string'
    && typeof value.categoryName === 'string'
    && (value.categoryParentCode === undefined || value.categoryParentCode === null || typeof value.categoryParentCode === 'string')
    && (value.categoryParentName === undefined || value.categoryParentName === null || typeof value.categoryParentName === 'string')
    && ['none', 'cocktail', 'beer', 'wine', 'sparkling', 'spirits', 'non_alcoholic', 'mixed'].includes(String(value.beverageFamily))
    && Number.isSafeInteger(value.amountMinor)
    && (value.amountMinor as number) >= 0
    && typeof value.currency === 'string'
    && (value.specification === null || typeof value.specification === 'string')
    && Array.isArray(value.aliases)
    && value.aliases.every((alias) => typeof alias === 'string')
    && Array.isArray(value.tags)
    && value.tags.every((tag) => typeof tag === 'string')
    && (value.imageUrl === null || typeof value.imageUrl === 'string')
    && (value.description === null || typeof value.description === 'string')
    && Number.isSafeInteger(value.sortOrder)
    && (value.availableFrom === null || typeof value.availableFrom === 'string')
    && (value.availableUntil === null || typeof value.availableUntil === 'string')
    && typeof value.guestVisible === 'boolean'
    && typeof value.requiresFulfillment === 'boolean'
    && Number.isSafeInteger(value.maxOrderQuantity)
    && typeof value.fulfillmentStation === 'string'
    && (value.productKind === 'single' || value.productKind === 'bundle')
    && Array.isArray(value.bundleComponents)
    && value.bundleComponents.every((component) => isObject(component)
      && typeof component.productId === 'string'
      && typeof component.name === 'string'
      && Number.isSafeInteger(component.quantity)
      && (component.quantity as number) > 0)
    && (value.fixedSeparateAmountMinor===undefined||value.fixedSeparateAmountMinor===null||Number.isSafeInteger(value.fixedSeparateAmountMinor))
    && (value.separateAmountFromMinor===undefined||value.separateAmountFromMinor===null||Number.isSafeInteger(value.separateAmountFromMinor))
    && (value.savingsFromMinor===undefined||value.savingsFromMinor===null||Number.isSafeInteger(value.savingsFromMinor))
    && (value.bundleChoiceGroups===undefined||(Array.isArray(value.bundleChoiceGroups)
    && value.bundleChoiceGroups.every((group)=>isObject(group)
      &&typeof group.id==='string'&&typeof group.code==='string'&&typeof group.name==='string'
      &&Number.isSafeInteger(group.selectionCount)&&(group.selectionCount as number)>0
      &&Array.isArray(group.options)&&group.options.every((option)=>isObject(option)
        &&typeof option.productId==='string'&&typeof option.name==='string'
        &&Number.isSafeInteger(option.quantity)&&(option.quantity as number)>0
        &&(option.amountMinor===undefined||option.amountMinor===null||Number.isSafeInteger(option.amountMinor))
        &&(option.currency===undefined||option.currency===null||typeof option.currency==='string')
        &&typeof option.available==='boolean'
        &&(option.unavailableReason===null||typeof option.unavailableReason==='string')))))
    && isObject(value.recommendation)
    && typeof value.recommendation.enabled === 'boolean'
    && Number.isSafeInteger(value.recommendation.priority)
    && typeof value.recommendation.badge === 'string'
    && typeof value.recommendation.headline === 'string'
    && typeof value.recommendation.reason === 'string'
    && Number.isSafeInteger(value.recommendation.minimumPartySize)
    && Number.isSafeInteger(value.recommendation.maximumPartySize)
    && Array.isArray(value.recommendation.sceneTags)
    && Array.isArray(value.recommendation.intentTags)
    && Array.isArray(value.recommendation.tasteTags)
    && Array.isArray(value.recommendation.dwellTags)
    && typeof value.recommendation.singleWaveEligible === 'boolean'
    && Number.isSafeInteger(value.recommendation.expectedPrepMinutes)
    && Number.isSafeInteger(value.recommendation.holdMinutes)
    && (value.recommendation.upgradeProductId === null || typeof value.recommendation.upgradeProductId === 'string')
    && typeof value.available === 'boolean'
}

function isTableOrder(value: unknown): value is GuestTableOrder {
  return isObject(value)
    && typeof value.publicId === 'string'
    && Number.isSafeInteger(value.round)
    && typeof value.channel === 'string'
    && typeof value.sourceText === 'string'
    && typeof value.status === 'string'
    && value.visibility === 'shared'
    && typeof value.isMine === 'boolean'
    && typeof value.createdAt === 'string'
    && typeof value.paymentStatus === 'string'
    && ['available', 'staff_collecting', 'payment_in_progress', 'status_review', 'not_required'].includes(String(value.paymentAccess))
    && Number.isSafeInteger(value.payableAmountMinor)
    && (value.receivableIncreaseMinor === undefined || (Number.isSafeInteger(value.receivableIncreaseMinor) && Number(value.receivableIncreaseMinor) >= 0))
    && (value.receivableReductionMinor === undefined || (Number.isSafeInteger(value.receivableReductionMinor) && Number(value.receivableReductionMinor) >= 0))
    && (value.tableServiceEnded === undefined || typeof value.tableServiceEnded === 'boolean')
    && (value.settlementReviewRequired === undefined || typeof value.settlementReviewRequired === 'boolean')
    && typeof value.currency === 'string'
    && Array.isArray(value.items)
    && value.items.every((item) => isObject(item)
      && typeof item.productId === 'string'
      && typeof item.name === 'string'
      && Number.isSafeInteger(item.quantity)
      && typeof item.status === 'string'
      && (item.id === undefined || typeof item.id === 'string')
      && (item.progressText === undefined || typeof item.progressText === 'string')
      && (item.components === undefined || (Array.isArray(item.components) && item.components.every(component => isObject(component)
        && typeof component.name === 'string' && Number.isSafeInteger(component.quantity)
        && (component.progressText === undefined || typeof component.progressText === 'string')))))
}

function isDailyPerformance(value: unknown): value is GuestDailyPerformanceView {
  return isObject(value)
    && typeof value.timezone === 'string'
    && typeof value.localDate === 'string'
    && ['no_schedule', 'upcoming', 'live', 'between', 'ended'].includes(String(value.phase))
    && (value.current === null || isPerformanceSchedule(value.current))
    && (value.next === null || isPerformanceSchedule(value.next))
    && (value.startsInSeconds === null || Number.isSafeInteger(value.startsInSeconds))
    && (value.remainingSeconds === null || Number.isSafeInteger(value.remainingSeconds))
    && Array.isArray(value.schedules)
    && value.schedules.every(isPerformanceSchedule)
}

function isPerformanceSchedule(value: unknown): value is GuestPerformanceSchedule {
  return isObject(value)
    && typeof value.id === 'string'
    && typeof value.performerStageName === 'string'
    && isObject(value.performerProfile)
    && (value.performerProfile.bio === undefined || typeof value.performerProfile.bio === 'string')
    && (value.performerProfile.imageUrl === undefined || typeof value.performerProfile.imageUrl === 'string')
    && stringArrayOrUndefined(value.performerProfile.genres)
    && stringArrayOrUndefined(value.performerProfile.styles)
    && stringArrayOrUndefined(value.performerProfile.highlights)
    && typeof value.startsAt === 'string'
    && typeof value.endsAt === 'string'
    && ['scheduled', 'performing', 'completed', 'cancelled'].includes(String(value.status))
    && Number.isSafeInteger(value.sortOrder)
}

function stringArrayOrUndefined(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every((item) => typeof item === 'string'))
}

function isOrderResult(value: unknown): value is GuestOrderResult {
  return isObject(value)
    && isObject(value.cart)
    && Number.isSafeInteger(value.cart.itemCount)
    && Number.isSafeInteger(value.cart.lineCount)
    && Array.isArray(value.cart.items)
    && isObject(value.order)
    && typeof value.order.publicId === 'string'
    && typeof value.order.status === 'string'
    && typeof value.order.paymentStatus === 'string'
    && typeof value.order.attentionRequired === 'boolean'
    && isObject(value.settlement)
    && Number.isSafeInteger(value.settlement.payableAmountMinor)
    && typeof value.settlement.currency === 'string'
    && ((value.prepaymentSettlement===true&&value.payment===null&&value.order.paymentStatus==='paid') || (isObject(value.payment)
    && ['wechat_jsapi', 'wechat_native_qr', 'simulation'].includes(String(value.payment.mode))
    && typeof value.payment.status === 'string'
    && typeof value.payment.simulated === 'boolean'
    && isOnlinePaymentAction(value.payment.providerAction)))
}

function isSharedCartCheckoutResult(value: unknown): value is GuestSharedCartCheckoutResult {
  return isOrderResult(value) && isObject(value) && isSharedCart(value.sharedCart)
}

function isOnlinePaymentAction(value: unknown): value is OnlinePaymentAction {
  return isObject(value)
    && typeof value.paymentId === 'string'
    && typeof value.paymentPublicId === 'string'
    && typeof value.orderPublicId === 'string'
    && (value.status === 'pending' || value.status === 'unknown' || value.status === 'failed'
      || value.status === 'resolved' && value.payload === null
        && ['succeeded', 'partially_refunded', 'refunded', 'failed', 'closed'].includes(String(value.terminalPaymentStatus)))
    && ['jsapi', 'alipay_jsapi', 'qr', 'barcode'].includes(String(value.presentation))
    && typeof value.expiresAt === 'string'
    && (value.payload === null || isObject(value.payload))
}

function isServiceResult(value: unknown): value is GuestServiceResult {
  return isObject(value)
    && ['created', 'merged', 'rate_limited'].includes(String(value.status))
    && typeof value.message === 'string'
}

function isRecommendationScene(value: unknown): value is MenuRecommendationScene {
  return typeof value === 'string'
    && ['unsure', 'date', 'brothers', 'besties', 'friends', 'business', 'celebration'].includes(value)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalidResponse(): GuestApiError {
  return new GuestApiError('服务返回内容暂时无法识别，请重试。', 'invalid_response')
}

function friendlyStatus(status: number): string {
  if (status === 401) return '这次桌边服务已结束，请重新扫描桌面二维码。'
  if (status === 403) return '当前桌面入口不能使用这项服务。'
  if (status === 409) return '当前桌台状态已经变化，请刷新后再试。'
  if (status === 429) return '操作有点快，我们已经在处理，请稍等一下。'
  if (status >= 500) return '店内服务暂时繁忙，请稍后再试。'
  return '这次没有处理成功，请检查后重试。'
}

function validTimeout(value: number): number {
  if (!Number.isSafeInteger(value) || value < 100 || value > 120_000) {
    throw new TypeError('defaultTimeoutMs must be an integer between 100 and 120000')
  }
  return value
}
