import { catalogApiPlugin, CATALOG_PRODUCT_MANAGE_PERMISSION } from './catalog-api.js'
import { grantFixtureStaffPermissions } from './staff-permission.test-helper.js'
import { createHash, randomUUID } from 'node:crypto'
import Fastify, { type FastifyInstance } from 'fastify'
import { Pool, type PoolClient } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { runNormalizedMigrations } from '../migrate-normalized.js'
import { NormalizedCommandExecutor } from './command-executor.js'
import type { SubmittedCommerceResult } from './commerce-command-service.js'
import {
  GuestOrderDuplicateConfirmationRequiredError,
  GuestOrderRateLimitedError,
} from './guest-order-safety.js'
import {
  guestCommerceServiceApiPlugin,
  type GuestCommerceServiceApiOptions,
} from './guest-commerce-service-api.js'
import {
  GuestAuthenticationRequiredError,
  GuestStoreScopeError,
  type GuestRequestContext,
} from './guest-request-context.js'
import { readTables } from './operations-query-service.js'
import { PaymentFulfillmentRepository } from './payment-fulfillment-repository.js'
import { PaymentCommandService } from './payment-command-service.js'
import { NormalizedPaymentCapabilityAuthorization } from './payment-security-policy.js'
import { NormalizedProviderObservationAuthority, VerifiedProviderObservationService } from './provider-verification-observation.js'
import { LoyaltyAccrualRepository } from './loyalty-accrual-repository.js'
import type { Payment } from './payment-repository.js'
import {
  OnlinePaymentService,
  OnlinePaymentUnavailableError,
  OnlinePaymentUnknownError,
} from './online-payment-service.js'
import { PaymentProviderActionRepository, WechatPaymentIdentityRequiredError } from './payment-provider-action-repository.js'
import { PostarPaymentRejectedError } from '../postar-adapter.js'
import { FulfillmentCapacityUnavailableError } from './fulfillment-capacity-repository.js'
import { ServiceTaskRepository } from './service-task-repository.js'
import { lockBoundGuestTablePosition, lockBoundGuestCheckoutPosition } from './guest-table-authority.js'
import { seedActiveGuestTableAuthority } from './guest-table-authority.test-helper.js'
import {CheckoutCouponRepository} from './checkout-coupon-repository.js'
import {CheckoutCouponQuoteRepository} from './checkout-coupon-quote-repository.js'
import {CheckoutUpgradeCandidateRepository} from './checkout-upgrade-candidate-repository.js'
import {CheckoutUpgradeOpportunityRepository} from './checkout-upgrade-opportunity-repository.js'
import {CheckoutCartPricingError} from './checkout-cart-pricing.js'
import { ReservationGuestSessionInvalidError } from './reservation-guest-session.js'
import { GuestTableTransferredError, GuestSessionInvalidError, GuestTableSessionEndedError } from './guest-session-repository.js'
import { GuestSharedCartRepository } from './guest-shared-cart-repository.js'
import {
  ScopedPostgresTransactionRunner,
  type PostgresPool,
  type PostgresPoolClient,
  type ScopedTransaction,
} from './transaction-runner.js'

const databaseUrl = process.env.TEST_NORMALIZED_DATABASE_URL
const integration = databaseUrl ? describe : describe.skip
const tenantId = '11111111-1111-4111-8111-111111111111'
const storeId = '22222222-2222-4222-8222-222222222222'
const customerId = '33333333-3333-4333-8333-333333333333'
const tableSessionId = '44444444-4444-4444-8444-444444444444'
const productId = '55555555-5555-4555-8555-555555555555'
const orderId = '66666666-6666-4666-8666-666666666666'
const orderItemId = '77777777-7777-4777-8777-777777777777'
const operationalOrderItemId = '77777777-7777-4777-8777-777777777778'
const paymentId = '88888888-8888-4888-8888-888888888888'

const context: GuestRequestContext = {
  scope: { tenantId, storeId },
  sessionKind: 'table',
  customerId,
  tableSessionId,
  reservationId: null,
  tableCode: 'VIP1',
  tableDisplayName: 'VIP 1',
  businessDate: '2026-08-11',
  expiresAt: '2026-08-11T15:00:00.000Z',
  capabilities: ['guest.session.read', 'guest.menu.read', 'guest.order.create', 'guest.service.create'],
  actorRef: 'guest-session:99999999-9999-4999-8999-999999999999',
}

const apps: FastifyInstance[] = []

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
})

describe('guest commerce/service API trust boundaries', () => {
  it.each(['paused','unavailable','identity_expired','changed_request','lost_table_position'])(
    'authorizes original terminal checkout recovery before new-payment preflights: %s', async scenario => {
      const resolveMode = vi.fn(async () => null);
      const value = fixture({resolvePaymentMode:resolveMode,onlinePayments:{
        assertAvailable:vi.fn(()=>{throw new OnlinePaymentUnavailableError()}),
        assertGuestJsapiReady:vi.fn(async()=>{throw new WechatPaymentIdentityRequiredError()}),
      } as never});
      const originalQuery = value.query.getMockImplementation()!;
      const fingerprint = JSON.stringify({checkoutUpgradeOfferPublicId:null,confirmedDuplicateOrderId:null,customerId,
        expectedGeneration:1,expectedVersion:2,note:null,recommendationPublicId:null,selectedRecommendationProductId:null,tableSessionId});
      const savedCart = {publicId:'original-next-cart',status:'open',generation:2,version:1,lines:[],guestWritesFrozen:false,totalAmountMinor:0,currency:'CNY',updatedAt:new Date().toISOString()};
      const saved = {order:commerceResult(),payment:paymentResult('postar','jsapi'),cart:savedCart};
      value.query.mockImplementation((async(sql:string)=>{
        if(sql.includes('FROM mbox.idempotency_records')) return {rows:[{request_sha256:createHash('sha256').update(fingerprint).digest('hex'),response_snapshot:{result:saved}}],rowCount:1};
        if(sql.includes('SELECT status,payment_status FROM mbox.orders')) return {rows:[{status:'submitted',payment_status:'paid'}],rowCount:1};
        if(scenario==='lost_table_position' && sql.includes('lock_active_table_guest_session_position')) return {rows:[{participation_id:null}],rowCount:1};
        return originalQuery(sql);
      }) as never);
      const contextRead = vi.spyOn(PaymentProviderActionRepository.prototype,'resolvePaymentContext').mockResolvedValue({
        id:paymentId,publicId:'guest-payment-public-0001',payableKind:'order',orderPublicId:'guest-order-public-0001',
        provider:'postar',method:'jsapi',status:'succeeded',amountMinor:13600,currency:'CNY',
      } as never);
      const cartRead = vi.spyOn(GuestSharedCartRepository.prototype,'readOpen').mockResolvedValue({...savedCart,publicId:'current-cart',generation:3,version:7} as never);
      try {
        const response = await value.app.inject({method:'POST',url:'/api/guest/shared-cart/checkout',
          headers:{'idempotency-key':'original-checkout-recovery'},payload:{expectedGeneration:1,expectedVersion:scenario==='changed_request'?3:2}});
        if(scenario==='changed_request') {expect(response.statusCode,response.body).toBe(409);expect(contextRead).not.toHaveBeenCalled();}
        else if(scenario==='lost_table_position') {expect(response.statusCode,response.body).toBe(401);expect(contextRead).not.toHaveBeenCalled();}
        else {
          expect(response.statusCode,response.body).toBe(200);
          expect(response.json()).toMatchObject({data:{order:{publicId:'guest-order-public-0001',paymentStatus:'paid'},
            payment:{status:'succeeded',providerAction:{status:'resolved',terminalPaymentStatus:'succeeded',payload:null}},
            sharedCart:{cartPublicId:'current-cart',generation:3,version:7}},meta:{replayed:true}});
        }
        expect(resolveMode).not.toHaveBeenCalled();
        expect(value.onlinePayments.assertAvailable).not.toHaveBeenCalled();
        expect(value.onlinePayments.assertGuestJsapiReady).not.toHaveBeenCalled();
        expect(value.onlinePayments.create).not.toHaveBeenCalled();
        expect(value.options.commandExecutor.execute).not.toHaveBeenCalled();
      } finally {contextRead.mockRestore();cartRead.mockRestore();}
    },
  );
  it.each(['succeeded','partially_refunded','refunded','failed','closed'] as const)(
    'recovers a committed shared checkout against current %s payment without another provider action', async status => {
      const submit = vi.fn(), initiate = vi.fn();
      const value = fixture({
        commerce: { submitOrderInTransaction: submit } as never,
        payments: { initiateInTransaction: initiate } as never,
        commandExecutor: {execute:vi.fn(async()=>({replayed:true,value:{
          order:commerceResult(),payment:paymentResult('postar','jsapi'),
          cart:{publicId:'next-cart',status:'open',generation:2,version:1,lines:[],guestWritesFrozen:false,totalAmountMinor:0,currency:'CNY',updatedAt:new Date().toISOString()},
        }}))} as never,
      });
      const load = vi.spyOn(PaymentProviderActionRepository.prototype,'resolvePaymentContext').mockResolvedValue({
        id:paymentId,publicId:'guest-payment-public-0001',payableKind:'order',orderPublicId:'guest-order-public-0001',
        provider:'postar',method:'jsapi',status,amountMinor:13600,currency:'CNY',
      } as never);
      const claim = vi.spyOn(PaymentProviderActionRepository.prototype,'claim');
      const createProvider = vi.fn();
      const online = new OnlinePaymentService(value.transactions as never,'terminal-test-secret-at-least-32-bytes',null,{createPayment:createProvider} as never);
      value.onlinePayments.create.mockImplementation(input => online.create(input) as never);
      try {
        const response = await value.app.inject({method:'POST',url:'/api/guest/shared-cart/checkout',
          headers:{'idempotency-key':`shared-terminal-${status}`},payload:{expectedGeneration:1,expectedVersion:2}});
        expect(response.statusCode,response.body).toBe(200);
        expect(response.json()).toMatchObject({data:{order:{publicId:'guest-order-public-0001'},payment:{
          publicId:'guest-payment-public-0001',status,providerAction:{status:'resolved',terminalPaymentStatus:status,payload:null},
        }},meta:{replayed:true}});
        expect(submit).not.toHaveBeenCalled(); expect(initiate).not.toHaveBeenCalled();
        expect(claim).not.toHaveBeenCalled(); expect(createProvider).not.toHaveBeenCalled();
        expect(load).toHaveBeenCalledWith(paymentId,expect.objectContaining({type:'guest',customerId,tableSessionId}));
      } finally {load.mockRestore();claim.mockRestore();}
    },
  );
  it.each([
    [{ portionId: 'not-a-uuid', note: '少冰' }],
    [{ portionId: productId, note: 'a'.repeat(301) }],
    [{ portionId: productId, note: '少冰', amountMinor: 1 }],
    [{ portionId: productId, note: 'A' }, { portionId: productId, note: 'B' }],
  ].map(lineNotes => ({ lineNotes })))('rejects invalid portion instructions before checkout: %j', async ({ lineNotes }) => {
    const value = fixture()
    const response = await value.app.inject({ method: 'POST', url: '/api/guest/shared-cart/checkout', headers: { 'idempotency-key': 'invalid-line-notes' }, payload: { expectedGeneration: 1, expectedVersion: 2, lineNotes } })
    expect(response.statusCode).toBe(400)
  })
  it.each(['/api/guest/orders','/api/guest/shared-cart/checkout'])('rejects legacy upgrade authority at %s without executing a payment',async url=>{
    const value=fixture()
    const response=await value.app.inject({method:'POST',url,headers:{'idempotency-key':'legacy-upgrade-block-0001'},payload:{...(url.includes('shared-cart')?{expectedGeneration:1,expectedVersion:2}:{items:[{productId,quantity:1}]}),checkoutUpgradeOfferPublicId:'old-unqualified-offer'}})
    expect(response.statusCode).toBe(409)
    expect(response.body).toContain('CHECKOUT_UPGRADE_RECONFIRM_REQUIRED')
    expect(value.commerce.submitOrder).not.toHaveBeenCalled()
  })
  it.each([{customerId},{targetProductId:productId},{payableMinor:1},{eligible:true}])('rejects client upgrade authority overrides %j',async override=>{
    const value=fixture(),response=await value.app.inject({method:'POST',url:'/api/guest/shared-cart/upgrade-opportunity',headers:{'idempotency-key':'upgrade-untrusted-request'},payload:{expectedGeneration:1,expectedVersion:2,...override}})
    expect(response.statusCode).toBe(400)
    expect(response.json().error.code).toBe('UNTRUSTED_FIELD')
  })
  it('binds the optional recommendation to actual guest identity and cart version',async()=>{
    const prepare=vi.spyOn(CheckoutUpgradeCandidateRepository.prototype,'prepare').mockResolvedValue(null)
    try{
      const value=fixture(),response=await value.app.inject({method:'POST',url:'/api/guest/shared-cart/upgrade-opportunity',headers:{'idempotency-key':'upgrade-bound-request'},payload:{expectedGeneration:1,expectedVersion:2}})
      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual({data:null})
      expect(prepare).toHaveBeenCalledWith({customerId,tableSessionId,expectedGeneration:1,expectedVersion:2,occasion:null,alcoholPreference:null,selections:[],requestKey:'upgrade-bound-request'})
      expect(response.headers['cache-control']).toBe('no-store')
    }finally{prepare.mockRestore()}
  })
  it('returns the verified destination when a transfer wins the race with a cart write',async()=>{
    const resolveGuestContext=vi.fn().mockResolvedValueOnce(context).mockRejectedValueOnce(new GuestTableTransferredError('A11'))
    const value=fixture({resolveGuestContext})
    value.query.mockResolvedValue({rows:[{participation_id:null}],rowCount:1} as never)
    const response=await value.app.inject({method:'POST',url:'/api/guest/shared-cart/lines',headers:{'idempotency-key':'old-cart-after-transfer'},
      payload:{productId,delta:1,expectedGeneration:1,expectedVersion:0}})
    expect(response.statusCode).toBe(409)
    expect(response.json().error).toEqual({code:'GUEST_TABLE_TRANSFERRED',message:'本桌已转至 A11，请扫描 A11 桌上的桌码继续点单。'})
    expect(resolveGuestContext).toHaveBeenCalledTimes(2)
  })
  it('omits the optional offer when the guest position lock times out', async () => {
    const value = fixture()
    const query = value.query.getMockImplementation()!
    value.query.mockImplementation(async sql => {
      if (sql.includes(' AS enabled')) return { rows: [{ enabled: true }], rowCount: 1 } as Awaited<ReturnType<typeof query>>
      if (sql.includes('lock_active_table_guest_session_position')) {
        throw Object.assign(new Error('lock timeout'), { code: '55P03' })
      }
      return query(sql)
    })
    const response = await value.app.inject({ method: 'POST', url: '/api/guest/shared-cart/upgrade-opportunity',
      headers: { 'idempotency-key': 'contended-upgrade-request' }, payload: { expectedGeneration: 1, expectedVersion: 2 } })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ data: null })
    expect(value.commerce.submitOrder).not.toHaveBeenCalled()
  })
  it('maps upgrade rejection independently from payment uncertainty and coupon conflict',async()=>{
    const accept=vi.spyOn(CheckoutUpgradeOpportunityRepository.prototype,'accept').mockRejectedValue(new CheckoutCartPricingError('价格变化，未更改原购物车'))
    try{
      const value=fixture(),response=await value.app.inject({method:'POST',url:`/api/guest/shared-cart/upgrade-opportunity/${productId}`,payload:{action:'accept'}})
      expect(response.statusCode).toBe(409)
      expect(response.json().error.code).toBe('CHECKOUT_UPGRADE_RECONFIRM_REQUIRED')
      expect(accept).toHaveBeenCalledWith(productId,{customerId,tableSessionId,actorSessionRef:context.actorRef})
    }finally{accept.mockRestore()}
  })
  it('checks coupon applicability without persisting a quote, using the authenticated cart and owner', async () => {
    const cart = vi.spyOn(GuestSharedCartRepository.prototype,'findCurrentOpen').mockResolvedValue({generation:1,version:2,guestWritesFrozen:false} as never)
    const quote = vi.spyOn(CheckoutCouponRepository.prototype,'quote').mockRejectedValueOnce(new CheckoutCartPricingError('本单不适用')).mockResolvedValue({} as never)
    const persist = vi.spyOn(CheckoutCouponQuoteRepository.prototype,'prepare')
    try {
      const value=fixture()
      const input={expectedGeneration:1,expectedVersion:2,candidates:[{benefitId:productId,portionId:orderItemId}]}
      for(const available of [false,true]){
        const response=await value.app.inject({method:'POST',url:'/api/guest/shared-cart/coupon-availability',payload:input})
        expect(response.statusCode,response.body).toBe(200)
        expect(response.json().data.available).toBe(available)
      }
      expect(cart).toHaveBeenCalledWith(tableSessionId)
      expect(quote).toHaveBeenCalledWith(expect.objectContaining({customerId,selections:input.candidates,channel:'guest_qr'}))
      expect(persist).not.toHaveBeenCalled()
    } finally {cart.mockRestore();quote.mockRestore();persist.mockRestore()}
  })
  it.each([{customerId},{payableMinor:1},{discountMinor:6800},{policy:{allowOtherCoupons:true}},{selections:[{benefitId:productId,portionId:productId,amountMinor:1}]}])('rejects client coupon ownership or price overrides %j',async override=>{
    const value=fixture()
    const response=await value.app.inject({method:'POST',url:'/api/guest/shared-cart/coupon-quote',headers:{'idempotency-key':'coupon-quote-untrusted'},payload:{expectedGeneration:1,expectedVersion:2,selections:[{benefitId:productId,portionId:productId}],...override}})
    expect(response.statusCode).toBe(400)
    expect(response.json().error.code).toBe('UNTRUSTED_FIELD')
  })
  it('binds quote identity to the authenticated table and excludes private costing from its response',async()=>{
    const prepare=vi.spyOn(CheckoutCouponQuoteRepository.prototype,'prepare').mockResolvedValue({id:productId,generation:1,version:2,current:true,expiresAt:new Date(Date.now()+120000).toISOString(),currency:'CNY',subtotalMinor:1000,discountMinor:10,payableMinor:990,customerId,lines:[{portionId:productId,productId,benefitId:productId,standardMinor:1000,discountMinor:10,lineFingerprint:'private-fingerprint'}]} as never)
    try{
      const value=fixture(),response=await value.app.inject({method:'POST',url:'/api/guest/shared-cart/coupon-quote',headers:{'idempotency-key':'coupon-quote-authority'},payload:{expectedGeneration:1,expectedVersion:2,selections:[{benefitId:productId,portionId:productId}]}})
      expect(response.statusCode).toBe(200)
      expect(prepare).toHaveBeenCalledWith(expect.objectContaining({customerId:context.customerId,tableSessionId:context.tableSessionId,requestKey:'coupon-quote-authority'}))
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.json().data).toMatchObject({payableMinor:990,couponsReserved:false})
      expect(JSON.stringify(response.json())).not.toMatch(/private-fingerprint|customerId/)
    }finally{prepare.mockRestore()}
  })
  it('classifies stale coupon quotes as recoverable confirmation conflicts',async()=>{
    const prepare=vi.spyOn(CheckoutCouponQuoteRepository.prototype,'prepare').mockRejectedValue(new CheckoutCartPricingError('购物车已变化，请重新确认'))
    try{
      const value=fixture(),response=await value.app.inject({method:'POST',url:'/api/guest/shared-cart/coupon-quote',headers:{'idempotency-key':'coupon-quote-conflict'},payload:{expectedGeneration:1,expectedVersion:2,selections:[{benefitId:productId,portionId:productId}]}})
      expect(response.statusCode).toBe(409);expect(response.json().error.code).toBe('CHECKOUT_COUPON_RECONFIRM_REQUIRED')
    }finally{prepare.mockRestore()}
  })
  it('allows an authenticated mini-program customer to browse the current menu without a table session', async () => {
    const resolvePublicContext = vi.fn(async () => ({ scope: context.scope }))
    const value = fixture({
      resolvePublicContext,
      resolveGuestContext: async () => { throw new GuestAuthenticationRequiredError() },
    })
    const response = await value.app.inject({
      method: 'GET',
      url: '/api/public/mini/menu/products?search=qingdao',
    })

    expect(response.statusCode).toBe(200)
    expect(resolvePublicContext).toHaveBeenCalledOnce()
    expect(response.json()).toMatchObject({
      data: [{
        productId, name: '青岛啤酒', amountMinor: 6800,
        separateAmountMinor: null, savingsAmountMinor: null,
        availabilityStatus: 'available', available: true,
      }],
      meta: { partySize: null, recommendationScene: null, orderingRequiresTableScan: true },
    })
    expect(value.query).toHaveBeenCalledOnce()
    expect(value.query.mock.calls[0]?.[1]).toEqual(expect.arrayContaining([null, 'qingdao']))
  })

  it('keeps an active bundle visible but unavailable when its components are disabled', async () => {
    const value = fixture({}, {product_kind:'bundle',name:'组成待恢复套餐',bundle_configuration_ready:false})
    for (const path of ['/api/public/mini/menu/products','/api/guest/menu/products']) {
      const response = await value.app.inject({method:'GET',url:path})
      expect(response.statusCode).toBe(200)
      expect(response.json().data[0]).toMatchObject({name:'组成待恢复套餐',available:false,availabilityStatus:'configuration_incomplete'})
    }
    const sql=String(value.query.mock.calls[0]?.[0])
    expect(sql).toContain('AS bundle_configuration_ready')
    expect(sql.slice(sql.indexOf("WHERE product.tenant_id = $1::uuid"),sql.indexOf("LIMIT $7 OFFSET $8"))).not.toContain("component_product.status <> 'active'")
  })

  it('returns bundle savings from complete current component prices instead of asking the client to estimate', async () => {
    const value = fixture({}, {
      name: '双杯鸡尾酒组合',
      product_kind: 'bundle',
      bundle_components: [
        { productId: '55555555-5555-4555-8555-555555555556', name: '鸡尾酒 A', quantity: 1 },
        { productId: '55555555-5555-4555-8555-555555555557', name: '鸡尾酒 B', quantity: 1 },
      ],
      amount_minor: '14800',
      separate_amount_minor: '16800',
    })
    const response = await value.app.inject({ method: 'GET', url: '/api/public/mini/menu/products' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      data: [{
        productId,
        productKind: 'bundle',
        amountMinor: 14800,
        separateAmountMinor: 16800,
        savingsAmountMinor: 2000,
      }],
    })
    const catalogSql = value.query.mock.calls[0]?.[0]
    expect(catalogSql).toContain('bool_and(')
    expect(catalogSql).toContain('component_price.amount_minor IS NOT NULL')
    expect(catalogSql).toContain('component_price.currency = product.standard_currency')
  })

  it('returns an authentication response when the public mini-program session has expired', async () => {
    const value = fixture({
      resolvePublicContext: async () => { throw new ReservationGuestSessionInvalidError() },
    })
    const response = await value.app.inject({ method: 'GET', url: '/api/public/mini/menu/products' })

    expect(response.statusCode).toBe(401)
    expect(response.json()).toMatchObject({ error: { code: 'GUEST_SESSION_INVALID' } })
    expect(value.query).not.toHaveBeenCalled()
  })

  it('returns an authentication response instead of a server error when the guest session is missing', async () => {
    const value = fixture({
      resolveGuestContext: async () => { throw new GuestAuthenticationRequiredError() },
    })
    const response = await value.app.inject({
      method: 'GET',
      url: '/api/guest/menu/products',
    })
    expect(response.statusCode).toBe(401)
    expect(response.json()).toMatchObject({ error: { code: 'GUEST_SESSION_INVALID' } })
    expect(value.query).not.toHaveBeenCalled()
  })

  it.each([
    ['/api/guest/shared-cart', new GuestSessionInvalidError(), 401, 'GUEST_SESSION_INVALID'],
    ['/api/guest/service-requests', new GuestSessionInvalidError(), 401, 'GUEST_SESSION_INVALID'],
    ['/api/guest/shared-cart', new GuestTableSessionEndedError(), 409, 'TABLE_SESSION_ENDED'],
    ['/api/guest/service-requests', new GuestTableSessionEndedError(), 409, 'TABLE_SESSION_ENDED'],
  ])('maps a stale table guest session from %s instead of leaking a 500', async (url, error, statusCode, code) => {
    const value = fixture({ resolveGuestContext: async () => { throw error } })
    const response = await value.app.inject({ method: 'GET', url })

    expect(response.statusCode).toBe(statusCode)
    expect(response.json()).toMatchObject({ error: { code } })
    expect(value.query).not.toHaveBeenCalled()
  })

  it('returns a forbidden response when the trusted store scope is invalid', async () => {
    const value = fixture({
      resolveGuestContext: async () => { throw new GuestStoreScopeError() },
    })
    const response = await value.app.inject({
      method: 'GET',
      url: '/api/guest/menu/products',
    })
    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ error: { code: 'STORE_ACCESS_FORBIDDEN' } })
    expect(value.query).not.toHaveBeenCalled()
  })

  it('searches the normalized menu search field without exposing internal snapshots', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'GET',
      url: '/api/guest/menu/products?search=qingdao&limit=20',
    })
    expect(response.statusCode).toBe(200)
    expect(value.query).toHaveBeenCalledWith(
      expect.stringContaining('product.search_text ILIKE'),
      expect.arrayContaining(['qingdao']),
    )
    const catalogSql = value.query.mock.calls.find(([sql]) => sql.includes('product.recommendation_priority'))?.[0]
    expect(catalogSql).toContain('product.recommendation_priority DESC')
    expect(catalogSql).toContain('product.recommendation_beverage_family')
    expect(catalogSql).toContain("'guest_qr'=ANY(product.allowed_channels)")
    expect(catalogSql).not.toContain("product.product_snapshot -> 'recommendation'")
    expect(response.json()).toMatchObject({
      data: [{
        productId,
        name: '青岛啤酒',
        beverageFamily: 'beer',
        specification: '330ml',
        amountMinor: 6800,
        availabilityStatus: 'available',
        available: true,
        recommendation: { enabled: true },
      }],
      meta: { partySize: 2, recommendationScene: 'date' },
    })
    expect(response.body).not.toMatch(/internalCost|costAmount|grossMargin|contributionAmount|catalogContributionScore|contributionPositive/)
  })

  it('returns the configurable customer category hierarchy instead of exposing an internal category code', async () => {
    const value = fixture()
    const response = await value.app.inject({ method: 'GET', url: '/api/guest/menu/products' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      data: [{
        categoryCode: 'beer',
        categoryName: '啤酒',
        categoryParentCode: 'drinks',
        categoryParentName: '酒水',
        categorySortOrder: 20,
        topCategorySortOrder: 20,
      }],
    })
    const catalogSql = value.query.mock.calls.find(([sql]) => sql.includes('FROM mbox.products AS product'))?.[0]
    expect(catalogSql).toContain('LEFT JOIN mbox.menu_categories AS menu_category')
    expect(catalogSql).toContain('LEFT JOIN mbox.menu_categories AS parent_menu_category')
    expect(catalogSql).toContain('menu_category.guest_visible')
    expect(response.body).not.toContain('categoryName":"beer')
  })

  it('does not read table-scoped menu context after the exact guest position is revoked', async () => {
    const query = vi.fn(async () => ({ rows: [{ participation_id: null }], rowCount: 1 }))
    const value = fixture({
      transactions: {
        run: vi.fn(async (_scope, operation) => operation({
          scope: context.scope, query,
        } as unknown as ScopedTransaction)),
      },
    })
    const response = await value.app.inject({ method: 'GET', url: '/api/guest/menu/products' })
    expect(response.statusCode).toBe(401)
    expect(query).toHaveBeenCalledOnce()
    expect(query.mock.calls[0]?.[0]).toContain('lock_active_table_guest_session_position')
  })

  it('rejects client-supplied identity, table, scope and price fields before creating an order', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-untrusted-0001' },
      payload: {
        customerId: 'attacker-customer',
        tableSessionId: 'attacker-table',
        items: [{ productId, quantity: 1, unitPriceMinor: 1 }],
      },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: { code: 'UNTRUSTED_FIELD' } })
    expect(value.commerce.submitOrder).not.toHaveBeenCalled()
  })

  it('uses only authenticated context and returns explicit checkout/payment intent state', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-valid-0001' },
      payload: {
        items: [{ productId, quantity: 2, note: '少冰' }],
        note: '一起上，生日桌',
      },
    })
    expect(response.statusCode).toBe(201)
    expect(value.commerce.submitOrder).toHaveBeenCalledWith(expect.objectContaining({
      scope: context.scope,
      tableSessionId,
      channel: 'guest_qr',
      settlementMode: 'immediate_payment',
      createdByCustomerId: customerId,
      lines: [{ productId, quantity: 2, note: '少冰' }],
      note: '一起上，生日桌',
    }))
    expect(value.payments.initiate).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'postar',
      method: 'jsapi',
      principal: {
        type: 'guest',tableSessionId,customerId,
        guestSessionId:'99999999-9999-4999-8999-999999999999',
      },
    }))
    expect(response.json()).toMatchObject({
      data: {
        cart: { itemCount: 2, lineCount: 1 },
        order: {
          publicId: 'guest-order-public-0001',
          attentionRequired: true,
          kdsNotice: '备注已保存，付款成功后将在出品与配送页面重点提示',
        },
        settlement: { payableAmountMinor: 13_600, currency: 'CNY' },
        payment: {
          mode: 'wechat_jsapi',
          provider: 'postar',
          method: 'jsapi',
          status: 'pending',
          simulated: false,
          providerAction: paymentAction('jsapi'),
        },
      },
    })
  })

  it('rejects a legacy upgrade reference before any order command can bypass qualification', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-upgrade-atomic-0001' },
      payload: {
        items: [{ productId, quantity: 1 }],
        checkoutUpgradeOfferPublicId: 'checkout-upgrade-public-0001',
      },
    })

    expect(response.statusCode).toBe(409)
    expect(response.body).toContain('CHECKOUT_UPGRADE_RECONFIRM_REQUIRED')
    expect(value.commerce.submitOrder).not.toHaveBeenCalled()
  })

  it('forwards an optional server recommendation attribution into the order command', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-recommendation-0001' },
      payload: {
        items: [{ productId, quantity: 1 }],
        recommendationPublicId: 'recommendation-public-0001',
        selectedRecommendationProductId: productId,
      },
    })

    expect(response.statusCode).toBe(201)
    expect(value.commerce.submitOrder).toHaveBeenCalledWith(expect.objectContaining({
      recommendationAttribution: {
        recommendationPublicId: 'recommendation-public-0001',
        selectedProductId: productId,
      },
    }))
  })

  it('rejects a partial recommendation attribution without invoking commerce', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-recommendation-invalid-0001' },
      payload: {
        items: [{ productId, quantity: 1 }],
        recommendationPublicId: 'recommendation-public-0001',
      },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: { code: 'RECOMMENDATION_ATTRIBUTION_INVALID' } })
    expect(value.commerce.submitOrder).not.toHaveBeenCalled()
  })

  it('does not create a guest order when the store has closed online payment', async () => {
    const value = fixture({ resolvePaymentMode: vi.fn(async () => null) })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-policy-closed-0001' },
      payload: { items: [{ productId, quantity: 1 }] },
    })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toMatchObject({ error: { code: 'ONLINE_PAYMENT_UNAVAILABLE' } })
    expect(value.commerce.submitOrder).not.toHaveBeenCalled()
    expect(value.payments.initiate).not.toHaveBeenCalled()
  })

  it('requires a WeChat payment identity before submitting a regular guest order', async () => {
    const value = fixture({
      onlinePayments: {
        assertAvailable: vi.fn(),
        assertGuestJsapiReady: vi.fn(async () => {
          throw new WechatPaymentIdentityRequiredError()
        }),
        assertGuestAlipayJsapiReady: vi.fn(async () => 'jsapi' as const),
        resolveActivePayment: vi.fn(async () => null),
        create: vi.fn(),
      },
    })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-identity-required-0001' },
      payload: { items: [{ productId, quantity: 1 }] },
    })

    expect(response.statusCode).toBe(409)
    expect(response.json()).toMatchObject({ error: { code: 'WECHAT_IDENTITY_REQUIRED' } })
    expect(value.onlinePayments.assertGuestJsapiReady).toHaveBeenCalledWith(context.scope, customerId)
    expect(value.commerce.submitOrder).not.toHaveBeenCalled()
    expect(value.payments.initiate).not.toHaveBeenCalled()
  })

  it('forwards only the public conflicting order confirmation to server-authoritative validation', async () => {
    const value = fixture()
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-confirmed-0001' },
      payload: {
        items: [{ productId, quantity: 2 }],
        confirmedDuplicateOrderId: 'guest-order-existing-0001',
      },
    })

    expect(response.statusCode).toBe(201)
    expect(value.commerce.submitOrder).toHaveBeenCalledWith(expect.objectContaining({
      confirmedDuplicateOrderPublicId: 'guest-order-existing-0001',
    }))
  })

  it('returns actionable duplicate and rate-limit responses without creating payment', async () => {
    const duplicate = fixture({
      commerce: {
        submitOrder: vi.fn(async () => {
          throw new GuestOrderDuplicateConfirmationRequiredError(
            'guest-order-existing-0001',
            '2026-08-13T12:00:00.000Z',
          )
        }),
      } as never,
    })
    const duplicateResponse = await duplicate.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-duplicate-0001' },
      payload: { items: [{ productId, quantity: 1 }] },
    })
    expect(duplicateResponse.statusCode).toBe(409)
    expect(duplicateResponse.json()).toMatchObject({ error: {
      code: 'GUEST_ORDER_DUPLICATE_CONFIRMATION_REQUIRED',
      details: { conflictingOrderId: 'guest-order-existing-0001' },
    } })
    expect(duplicate.payments.initiate).not.toHaveBeenCalled()

    const limited = fixture({
      commerce: {
        submitOrder: vi.fn(async () => {
          throw new GuestOrderRateLimitedError('customer', '2026-08-13T12:01:00.000Z')
        }),
      } as never,
    })
    const limitedResponse = await limited.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-limited-0001' },
      payload: { items: [{ productId, quantity: 1 }] },
    })
    expect(limitedResponse.statusCode).toBe(429)
    expect(limitedResponse.json()).toMatchObject({ error: {
      code: 'GUEST_ORDER_RATE_LIMITED',
      retryAt: '2026-08-13T12:01:00.000Z',
      details: { dimension: 'customer' },
    } })
    expect(limited.payments.initiate).not.toHaveBeenCalled()
  })

  it('returns a stable capacity error without starting payment', async () => {
    const value = fixture({
      commerce: {
        submitOrder: vi.fn(async () => {
          throw new FulfillmentCapacityUnavailableError(
            'FULFILLMENT_CAPACITY_EXCEEDED',
            '该出品时段的可用产能已满，请稍后重试或调整商品',
          )
        }),
      } as never,
    })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-capacity-0001' },
      payload: { items: [{ productId, quantity: 1 }] },
    })

    expect(response.statusCode).toBe(409)
    expect(response.json()).toMatchObject({ error: {
      code: 'FULFILLMENT_CAPACITY_EXCEEDED',
    } })
    expect(value.payments.initiate).not.toHaveBeenCalled()
  })

  it('shares table order settlement state without payer identity or provider evidence', async () => {
    const value = fixture()
    const response = await value.app.inject({ method: 'GET', url: '/api/guest/orders/table' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ data: [{
      publicId: 'shared-order-0001', round: 1, visibility: 'shared', isMine: false,
      pricingKind: 'gift', pricingLabel: '门店赠送',
      paymentAccess: 'available',
      items: [{ productId, name: '青岛啤酒', quantity: 2, status: 'preparing' }],
    }] })
    expect(response.body).not.toMatch(/customerId|providerTransaction|providerSnapshot|openid|authCode/i)
    expect(response.body).not.toContain(tableSessionId)
    expect(response.json()).toMatchObject({ meta: { count: 1 } })
    expect(response.json().meta).not.toHaveProperty('tableSessionId')
  })

  it('does not return an employee-created QR to the same guest phone', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('lock_active_table_guest_session_position')) {
        return { rows: [{ participation_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }], rowCount:1 }
      }
      if (sql.includes('SELECT ordering.id AS order_id')) {
        return { rows: [{ order_id: orderId, payment_id: paymentId }], rowCount: 1 }
      }
      if (sql.includes('SELECT payment.id, payment.payable_kind, payment.order_id')) {
        return { rows: [{
          id: paymentId,
          payable_kind: 'order',
          order_id: orderId,
          activity_registration_id: null,
          activity_registration_public_id: null,
          order_public_id: 'staff-order-public-0001',
          public_id: 'staff-payment-public-0001',
          provider: 'postar',
          method: 'native_qr',
          amount_minor: '13600',
          currency: 'CNY',
          status: 'pending',
          table_session_id: tableSessionId,
          table_code: 'VIP1',
          created_at: '2026-08-14T12:00:00.000Z',
        }], rowCount: 1 }
      }
      if (sql.includes('SELECT EXISTS')) return { rows: [{ linked: true }], rowCount: 1 }
      throw new Error(`Unexpected query: ${sql}`)
    })
    const transaction = { scope: context.scope, query } as unknown as ScopedTransaction
    const create = vi.fn(async () => ({
      ...paymentAction('qr'),
      paymentId,
      paymentPublicId: 'staff-payment-public-0001',
      orderPublicId: 'staff-order-public-0001',
    }))
    const value = fixture({
      transactions: { run: vi.fn(async (_scope, operation) => operation(transaction)) },
      onlinePayments: {
        assertAvailable: vi.fn(),
        resolveGuestMethod: vi.fn(async () => 'native_qr' as const),
        resolveActivePayment: vi.fn(async () => null),
        create,
      },
    })

    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders/staff-order-public-0001/payment',
      headers: { 'idempotency-key': 'guest-continues-staff-payment-0001' },
      payload: {},
    })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toMatchObject({ error: { code: 'ONLINE_PAYMENT_UNAVAILABLE' } })
    expect(value.options.payments.initiate).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    const paymentContextSql = query.mock.calls.find(([sql]) => String(sql).includes('SELECT payment.id, payment.payable_kind, payment.order_id'))?.[0]
    expect(paymentContextSql).not.toContain('FOR SHARE')
  })

  it('fails closed if a guest loses the table position after order resolution but before active-payment replay', async () => {
    let positionChecks = 0
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('SELECT ordering.id AS order_id')) {
        return { rows: [{ order_id: orderId, payment_id: paymentId }], rowCount: 1 }
      }
      if (sql.includes('lock_active_table_guest_session_position')) {
        positionChecks += 1
        return { rows: [{ participation_id: positionChecks === 1 ? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' : null }], rowCount: 1 }
      }
      if (sql.includes('SELECT payment.id, payment.payable_kind, payment.order_id')) {
        return { rows: [{
          id: paymentId, payable_kind: 'order', order_id: orderId,
          activity_registration_id: null, activity_registration_public_id: null,
          order_public_id: 'staff-order-public-0001', public_id: 'staff-payment-public-0001',
          provider: 'postar', method: 'native_qr', amount_minor: '13600', currency: 'CNY', status: 'pending',
          table_session_id: tableSessionId, table_code: 'VIP1', created_at: '2026-08-14T12:00:00.000Z',
        }], rowCount: 1 }
      }
      throw new Error(`Unexpected query: ${sql}`)
    })
    const create = vi.fn(async () => paymentAction('qr'))
    const value = fixture({
      transactions: { run: vi.fn(async (_scope, operation) => operation({ scope: context.scope, query } as unknown as ScopedTransaction)) },
      onlinePayments: {
        assertAvailable: vi.fn(), resolveGuestMethod: vi.fn(async () => 'native_qr' as const),
        resolveActivePayment: vi.fn(async () => null), create,
      },
    })

    const response = await value.app.inject({
      method: 'POST', url: '/api/guest/orders/staff-order-public-0001/payment',
      headers: { 'idempotency-key': 'guest-revoked-before-active-replay-0001' }, payload: {},
    })

    expect(response.statusCode).toBe(401)
    expect(response.json()).toMatchObject({ error: { code: 'GUEST_SESSION_INVALID' } })
    expect(value.payments.initiate).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('returns the stable cross-table conflict before any provider action when active payment context changes', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('SELECT ordering.id AS order_id')) {
        return { rows: [{ order_id: orderId, payment_id: paymentId }], rowCount: 1 }
      }
      if (sql.includes('lock_active_table_guest_session_position')) {
        return { rows: [{ participation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }], rowCount: 1 }
      }
      if (sql.includes('SELECT payment.id, payment.payable_kind, payment.order_id')) {
        return { rows: [{
          id: paymentId, payable_kind: 'order', order_id: orderId,
          activity_registration_id: null, activity_registration_public_id: null,
          order_public_id: 'staff-order-public-0001', public_id: 'staff-payment-public-0001',
          provider: 'postar', method: 'native_qr', amount_minor: '13600', currency: 'CNY', status: 'pending',
          table_session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', table_code: 'VIP2', created_at: '2026-08-14T12:00:00.000Z',
        }], rowCount: 1 }
      }
      throw new Error(`Unexpected query: ${sql}`)
    })
    const create = vi.fn(async () => paymentAction('qr'))
    const value = fixture({
      transactions: { run: vi.fn(async (_scope, operation) => operation({ scope: context.scope, query } as unknown as ScopedTransaction)) },
      onlinePayments: {
        assertAvailable: vi.fn(), resolveGuestMethod: vi.fn(async () => 'native_qr' as const),
        resolveActivePayment: vi.fn(async () => null), create,
      },
    })

    const response = await value.app.inject({
      method: 'POST', url: '/api/guest/orders/staff-order-public-0001/payment',
      headers: { 'idempotency-key': 'guest-changed-before-provider-action-0001' }, payload: {},
    })

    expect(response.statusCode).toBe(409)
    expect(response.json()).toMatchObject({ error: { code: 'GUEST_ORDER_ACCESS_FORBIDDEN' } })
    expect(value.payments.initiate).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('fails closed when a guest tries to resume an order from another table', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('SELECT ordering.id AS order_id')) return { rows: [], rowCount: 0 }
      throw new Error(`Unexpected query: ${sql}`)
    })
    const create = vi.fn(async () => paymentAction('jsapi'))
    const value = fixture({
      transactions: { run: vi.fn(async (_scope, operation) => operation({
        scope: context.scope, query,
      } as unknown as ScopedTransaction)) },
      onlinePayments: {
        assertAvailable: vi.fn(), resolveGuestMethod: vi.fn(async () => 'jsapi' as const),
        resolveActivePayment: vi.fn(async () => null), create,
      },
    })

    const response = await value.app.inject({
      method: 'POST', url: '/api/guest/orders/other-table-order-public-0001/payment',
      headers: { 'idempotency-key': 'guest-other-table-payment-0001' }, payload: {},
    })

    expect(response.statusCode).toBe(409)
    expect(response.json()).toMatchObject({ error: { code: 'GUEST_ORDER_ACCESS_FORBIDDEN' } })
    expect(value.options.payments.initiate).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('returns an authentication response when the guest is no longer at the current table', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('SELECT ordering.id AS order_id')) {
        return { rows: [{ order_id: orderId, payment_id: null }], rowCount: 1 }
      }
      if (sql.includes('lock_active_table_guest_session_position')) return { rows: [{ participation_id: null }], rowCount: 1 }
      throw new Error(`Unexpected query: ${sql}`)
    })
    const create = vi.fn(async () => paymentAction('jsapi'))
    const value = fixture({
      transactions: { run: vi.fn(async (_scope, operation) => operation({
        scope: context.scope, query,
      } as unknown as ScopedTransaction)) },
      onlinePayments: {
        assertAvailable: vi.fn(), resolveGuestMethod: vi.fn(async () => 'jsapi' as const),
        resolveActivePayment: vi.fn(async () => null), create,
      },
    })

    const response = await value.app.inject({
      method: 'POST', url: '/api/guest/orders/current-table-order-public-0001/payment',
      headers: { 'idempotency-key': 'guest-revoked-table-payment-0001' }, payload: {},
    })

    expect(response.statusCode).toBe(401)
    expect(response.json()).toMatchObject({ error: { code: 'GUEST_SESSION_INVALID' } })
    expect(value.options.payments.initiate).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('labels simulation as pending test confirmation instead of pretending it is paid', async () => {
    const value = fixture({ paymentMode: 'simulation' })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-simulation-0001' },
      payload: { items: [{ productId, quantity: 1 }] },
    })
    expect(response.statusCode).toBe(201)
    expect(value.payments.initiate).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'simulation', method: 'native_qr',
    }))
    expect(response.json()).toMatchObject({
      data: { payment: {
        mode: 'simulation',
        status: 'pending',
        simulated: true,
        providerAction: paymentAction('qr'),
      } },
    })
  })

  it('keeps the created order visible and identifies an IP-risk rejection', async () => {
    const value = fixture({
      onlinePayments: {
        assertAvailable: vi.fn(),
        resolveGuestMethod: vi.fn(async () => 'jsapi' as const),
        resolveActivePayment: vi.fn(async () => null),
        create: vi.fn(async () => { throw new PostarPaymentRejectedError('test rejection', {
          operation: 'CREATE_JSAPI', providerCode: 'RISK01', providerMessage: 'IP地址异常',
        }) }),
      },
    })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-provider-rejected-0001' },
      payload: { items: [{ productId, quantity: 1 }] },
    })

    expect(response.statusCode).toBe(201)
    expect(value.commerce.submitOrder).toHaveBeenCalledOnce()
    expect(response.json()).toMatchObject({ data: {
      order: { publicId: 'guest-order-public-0001' },
      payment: {
        status: 'failed',
        providerAction: {
          orderPublicId: 'guest-order-public-0001',
          status: 'failed',
          presentation: 'jsapi',
          payload: null,
          failureCode: 'network_rejected',
        },
      },
    } })
  })

  it('returns a cancellable failed payment action when provider availability is lost after checkout commits', async () => {
    const value = fixture({
      onlinePayments: {
        assertAvailable: vi.fn(),
        resolveGuestMethod: vi.fn(async () => 'jsapi' as const),
        resolveActivePayment: vi.fn(async () => null),
        create: vi.fn(async () => { throw new OnlinePaymentUnavailableError('provider unavailable') }),
      },
    })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-provider-unavailable-0001' },
      payload: { items: [{ productId, quantity: 1 }] },
    })

    expect(response.statusCode).toBe(201)
    expect(value.commerce.submitOrder).toHaveBeenCalledOnce()
    expect(response.json()).toMatchObject({ data: {
      order: { publicId: 'guest-order-public-0001' },
      payment: {
        status: 'failed',
        providerAction: {
          orderPublicId: 'guest-order-public-0001',
          status: 'failed',
          presentation: 'jsapi',
          payload: null,
        },
      },
    } })
  })

  it('returns a cancellable failed payment action when the WeChat identity expires after checkout commits', async () => {
    const value = fixture({
      onlinePayments: {
        assertAvailable: vi.fn(),
        assertGuestJsapiReady: vi.fn(async () => 'jsapi' as const),
        assertGuestAlipayJsapiReady: vi.fn(async () => 'jsapi' as const),
        resolveActivePayment: vi.fn(async () => null),
        create: vi.fn(async () => { throw new WechatPaymentIdentityRequiredError() }),
      },
    })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-identity-expired-0001' },
      payload: { items: [{ productId, quantity: 1 }] },
    })

    expect(response.statusCode).toBe(201)
    expect(value.commerce.submitOrder).toHaveBeenCalledOnce()
    expect(response.json()).toMatchObject({ data: {
      order: { publicId: 'guest-order-public-0001' },
      payment: { status: 'failed', providerAction: { status: 'failed', payload: null } },
    } })
  })

  it('refuses a native-QR store policy before it creates a guest self-payment order', async () => {
    const value = fixture({
      onlinePayments: {
        assertAvailable: vi.fn(),
        resolveGuestMethod: vi.fn(async () => 'native_qr' as const),
        resolveActivePayment: vi.fn(async () => null),
        create: vi.fn(async () => { throw new OnlinePaymentUnknownError() }),
      },
      paymentMode: 'wechat_native_qr',
    })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/orders',
      headers: { 'idempotency-key': 'guest-order-provider-unknown-0001' },
      payload: { items: [{ productId, quantity: 1 }] },
    })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toMatchObject({ error: { code: 'GUEST_CHECKOUT_CONFIGURATION_UNAVAILABLE' } })
    expect(value.commerce.submitOrder).not.toHaveBeenCalled()
  })

  it('refuses a native-QR store policy before a shared cart can create an order', async () => {
    const value = fixture({ paymentMode: 'wechat_native_qr' })
    const response = await value.app.inject({
      method: 'POST',
      url: '/api/guest/shared-cart/checkout',
      headers: { 'idempotency-key': 'guest-shared-cart-native-qr-0001' },
      payload: { expectedGeneration: 1, expectedVersion: 1 },
    })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toMatchObject({
      error: { code: 'GUEST_CHECKOUT_CONFIGURATION_UNAVAILABLE' },
    })
    expect(value.options.commandExecutor.execute).not.toHaveBeenCalled()
    expect(value.commerce.submitOrder).not.toHaveBeenCalled()
  })
})

integration('guest service and mood API with PostgreSQL', () => {
  let pool: Pool
  let transactions: ScopedPostgresTransactionRunner
  let commandExecutor: NormalizedCommandExecutor
  let integrationContext: GuestRequestContext
  let integrationTenantId: string
  let integrationStoreId: string
  let integrationSessionId: string
  let integrationCustomerId: string
  let integrationProductId: string
  let integrationStockedProductId: string
  let integrationStockItemId: string
  let integrationNotManagedProductId: string
  let app: FastifyInstance

  beforeAll(async () => {
    await runNormalizedMigrations(databaseUrl!)
    pool = new Pool({ connectionString: databaseUrl, max: 12 })
    transactions = new ScopedPostgresTransactionRunner(asPool(pool))
    commandExecutor = new NormalizedCommandExecutor(transactions)
    integrationTenantId = randomUUID()
    integrationStoreId = randomUUID()
    integrationCustomerId = randomUUID()
    integrationSessionId = randomUUID()
    integrationProductId = randomUUID()
    integrationStockedProductId = randomUUID()
    integrationStockItemId = randomUUID()
    integrationNotManagedProductId = randomUUID()
    const areaId = randomUUID()
    const tableId = randomUUID()
    await pool.query(
      `INSERT INTO mbox.tenants (id, code, name) VALUES ($1::uuid, $2, 'Guest API integration tenant')`,
      [integrationTenantId, `gapi-tenant-${integrationTenantId.slice(0, 8)}`],
    )
    await pool.query(
      `INSERT INTO mbox.stores (id, tenant_id, code, name, timezone, business_day_cutoff)
       VALUES ($1::uuid, $2::uuid, $3, 'Guest API integration store', 'Asia/Shanghai', '06:00')`,
      [integrationStoreId, integrationTenantId, `gapi-store-${integrationStoreId.slice(0, 8)}`],
    )
    await pool.query(
      `INSERT INTO mbox.areas (id, tenant_id, store_id, code, name, area_type)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'GA', 'Guest API', 'indoor')`,
      [areaId, integrationTenantId, integrationStoreId],
    )
    await pool.query(
      `INSERT INTO mbox.tables (id, tenant_id, store_id, area_id, code, display_name, capacity, qr_version)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'VIP3', 'VIP 3', 6, 1)`,
      [tableId, integrationTenantId, integrationStoreId, areaId],
    )
    await pool.query(
      `INSERT INTO mbox.customers (id, tenant_id, store_id, public_id) VALUES ($1::uuid, $2::uuid, $3::uuid, $4)`,
      [integrationCustomerId, integrationTenantId, integrationStoreId, `gapi-customer-${integrationCustomerId.slice(0, 8)}`],
    )
    await pool.query(
      `INSERT INTO mbox.products (
         id, tenant_id, store_id, code, name, category_code, fulfillment_station,
         product_kind, guest_visible, search_text, status
       ) VALUES (
         $1::uuid, $2::uuid, $3::uuid, $4, '公开菜单测试饮品', 'drink', 'bar',
         'single', true, $4 || ' 公开菜单测试饮品', 'active'
       )`,
      [integrationProductId, integrationTenantId, integrationStoreId, `PUBLIC-${integrationProductId.slice(0, 8)}`],
    )
    await pool.query(
      `INSERT INTO mbox.products (
         id, tenant_id, store_id, code, name, category_code, fulfillment_station,
         product_kind, guest_visible, search_text, status
       ) VALUES (
         $1::uuid, $2::uuid, $3::uuid, $4, '公开菜单库存饮品', 'drink', 'bar',
         'single', true, $4 || ' 公开菜单库存饮品', 'active'
       )`,
      [integrationStockedProductId, integrationTenantId, integrationStoreId, `STOCK-${integrationStockedProductId.slice(0, 8)}`],
    )
    await pool.query(
      `INSERT INTO mbox.products (
         id, tenant_id, store_id, code, name, category_code, fulfillment_station,
         product_kind, inventory_control_mode, guest_visible, search_text, status
       ) VALUES (
         $1::uuid, $2::uuid, $3::uuid, $4, '公开菜单测试小食', 'food', 'kitchen',
         'single', 'not_managed', true, $4 || ' 公开菜单测试小食', 'active'
       )`,
      [integrationNotManagedProductId, integrationTenantId, integrationStoreId, `PUBLIC-${integrationNotManagedProductId.slice(0, 8)}`],
    )
    await pool.query(
      `INSERT INTO mbox.product_prices (
         tenant_id, store_id, product_id, price_type, amount_minor, currency, valid_from
       ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'standard', 6800, 'CNY', clock_timestamp() - interval '1 minute')`,
      [integrationTenantId, integrationStoreId, integrationProductId],
    )
    await pool.query(
      `INSERT INTO mbox.product_prices (
         tenant_id, store_id, product_id, price_type, amount_minor, currency, valid_from
       ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'standard', 8800, 'CNY', clock_timestamp() - interval '1 minute')`,
      [integrationTenantId, integrationStoreId, integrationStockedProductId],
    )
    await pool.query(
      `INSERT INTO mbox.product_prices (
         tenant_id, store_id, product_id, price_type, amount_minor, currency, valid_from
       ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'standard', 3800, 'CNY', clock_timestamp() - interval '1 minute')`,
      [integrationTenantId, integrationStoreId, integrationNotManagedProductId],
    )
    const recipeId = randomUUID()
    await pool.query(
      `INSERT INTO mbox.inventory_items (
         id, tenant_id, store_id, sku, name, item_type, base_unit
       ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, '库存菜单测试瓶', 'bottle', 'bottle')`,
      [integrationStockItemId, integrationTenantId, integrationStoreId, `STOCK-${integrationStockItemId.slice(0, 8)}`],
    )
    await pool.query(
      `INSERT INTO mbox.inventory_balances (
         tenant_id, store_id, inventory_item_id, on_hand_quantity, reserved_quantity
       ) VALUES ($1::uuid, $2::uuid, $3::uuid, 0, 0)`,
      [integrationTenantId, integrationStoreId, integrationStockItemId],
    )
    await pool.query(
      `INSERT INTO mbox.recipes (
         id, tenant_id, store_id, product_id, version, yield_quantity, status, effective_at
       ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 1, 1, 'active', clock_timestamp() - interval '1 minute')`,
      [recipeId, integrationTenantId, integrationStoreId, integrationStockedProductId],
    )
    await pool.query(
      `INSERT INTO mbox.recipe_items (
         tenant_id, store_id, recipe_id, inventory_item_id, quantity
       ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 1)`,
      [integrationTenantId, integrationStoreId, recipeId, integrationStockItemId],
    )
    await pool.query(
      `INSERT INTO mbox.table_sessions (
         id, tenant_id, store_id, table_id, public_id, business_date, guest_count, status
       ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, DATE '2026-08-11', 2, 'open')`,
      [integrationSessionId, integrationTenantId, integrationStoreId, tableId, `gapi-session-${integrationSessionId.slice(0, 8)}`],
    )
    await pool.query(
      `INSERT INTO mbox.table_session_customers (
         tenant_id, store_id, table_session_id, customer_id, relationship
       ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'primary')`,
      [integrationTenantId, integrationStoreId, integrationSessionId, integrationCustomerId],
    )
    const integrationActorRef=await seedActiveGuestTableAuthority(pool,{
      tenantId:integrationTenantId,storeId:integrationStoreId,
      tableSessionId:integrationSessionId,customerId:integrationCustomerId,
    })
    integrationContext = {
      scope: { tenantId: integrationTenantId, storeId: integrationStoreId },
      sessionKind: 'table',
      customerId: integrationCustomerId,
      tableSessionId: integrationSessionId,
      reservationId: null,
      tableCode: 'VIP3',
      tableDisplayName: 'VIP 3',
      businessDate: '2026-08-11',
      expiresAt: '2026-08-11T15:00:00.000Z',
      capabilities: ['guest.session.read', 'guest.menu.read', 'guest.service.create', 'guest.order.create'],
      actorRef: integrationActorRef,
    }
    app = Fastify()
    app.register(guestCommerceServiceApiPlugin, {
      prefix: '/api',
      transactions,
      commandExecutor,
      commerce: { submitOrder: vi.fn() } as never,
      payments: { initiate: vi.fn() } as never,
      onlinePayments: {
        assertAvailable: vi.fn(),
        resolveGuestMethod: vi.fn(async () => 'native_qr'),
        resolveActivePayment: vi.fn(async () => null),
        create: vi.fn(),
      } as never,
      resolveGuestContext: async () => integrationContext,
      resolvePublicContext: async () => ({ scope: integrationContext.scope }),
      resolveDeviceFingerprint: () => 'wechat-device-api-postgres-0001',
      paymentMode: 'simulation',
      paymentActionSecret: 'integration-payment-action-secret-32-bytes',
      deviceServiceLimitPerMinute: 2,
      tableServiceLimitPerMinute: 20,
    })
    await app.ready()
  })

  afterAll(async () => {
    await app?.close()
    await pool?.end()
  })

  it('reproduces the old lock upgrade cycle and lets checkout/service complete with table-first locks', async () => {
    const start = async () => {
      const client = await pool.connect()
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.store_id',$2,true)", [integrationTenantId,integrationStoreId])
      await client.query("SET LOCAL statement_timeout='5s'")
      return client
    }
    const scoped = (client: Awaited<ReturnType<typeof start>>): ScopedTransaction => ({
      scope: integrationContext.scope,
      query: (sql, values) => client.query(sql, values ? [...values] : undefined),
    })
    const waitBlocked = async (pid: number) => {
      for (let n=0;n<150;n++) {
        const state=await pool.query('SELECT cardinality(pg_blocking_pids($1)) AS count',[pid])
        if (state.rows[0].count>0) return
        await new Promise(resolve=>setTimeout(resolve,10))
      }
      throw new Error('reader did not reach controlled lock wait')
    }
    const finalTableLock = (client: Awaited<ReturnType<typeof start>>) => client.query(
      'SELECT id FROM mbox.table_sessions WHERE id=$1::uuid FOR UPDATE',[integrationSessionId])
    for (const fixed of [false,true]) {
      const writer=await start(), reader=await start()
      try {
        const readerPid=(await reader.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
        expect(await (fixed ? lockBoundGuestCheckoutPosition : lockBoundGuestTablePosition)(scoped(writer),integrationContext)).toBe(true)
        const reading=lockBoundGuestTablePosition(scoped(reader),integrationContext)
          .then(async result=>{await reader.query('COMMIT');return {ok:result,code:null}})
          .catch(async (error: {code:string})=>{await reader.query('ROLLBACK');return {ok:false,code:error.code}})
        await waitBlocked(readerPid)
        const writing=finalTableLock(writer)
          .then(async()=>{await writer.query('COMMIT');return {ok:true,code:null}})
          .catch(async (error: {code:string})=>{await writer.query('ROLLBACK');return {ok:false,code:error.code}})
        const result=await Promise.all([reading,writing])
        if (fixed) expect(result.every(value=>value.ok)).toBe(true)
        else expect(result.map(value=>value.code)).toContain('40P01')
      } finally {
        await writer.query('ROLLBACK'); await reader.query('ROLLBACK')
        writer.release();reader.release()
      }
    }
  }, 15000)

  it('keeps submitted goods and their fulfillment state when a legacy guest tries to cancel', async () => {
    const abandonedOrderId = randomUUID()
    const abandonedItemId = randomUUID()
    const publicId = `guest-abandon-${abandonedOrderId.slice(0, 12)}`
    await pool.query(`
      INSERT INTO mbox.orders(
        id,tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,
        settlement_mode,subtotal_amount_minor,discount_amount_minor,total_amount_minor,currency,
        created_by_customer_id,submitted_at
      ) VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,'guest_qr','submitted','unpaid',
        'immediate_payment',6800,0,6800,'CNY',$6::uuid,clock_timestamp())
    `, [
      abandonedOrderId, integrationTenantId, integrationStoreId, integrationSessionId, publicId,
      integrationCustomerId,
    ])
    await pool.query(`
      INSERT INTO mbox.order_items(
        id,tenant_id,store_id,order_id,product_id,quantity,unit_price_minor,discount_amount_minor,
        total_amount_minor,currency,fulfillment_station,product_snapshot,status
      ) VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,1,6800,0,6800,'CNY','bar','{}'::jsonb,'submitted')
    `, [
      abandonedItemId, integrationTenantId, integrationStoreId, abandonedOrderId, integrationNotManagedProductId,
    ])

    const abandon = () => app.inject({
      method: 'POST',
      url: `/api/guest/orders/${publicId}/abandon-checkout`,
      headers: { 'idempotency-key': `guest-abandon-checkout-${abandonedOrderId.slice(0, 12)}` },
    })
    for (let attempt=0; attempt<2; attempt++) {
      const response = await abandon()
      expect(response.statusCode).toBe(409)
      expect(response.json().error.code).toBe('ORDER_CONTACT_STORE')
    }

    const state = await pool.query<{
      order_status: string
      fulfillment_state: string
      item_status: string
      active_kds_count: string
      reserved_inventory_count: string
    }>(`
      SELECT ordering.status AS order_status,ordering.fulfillment_state,item.status AS item_status,
        (SELECT count(*)::text FROM mbox.kds_tasks task
          WHERE task.tenant_id=ordering.tenant_id AND task.store_id=ordering.store_id
            AND task.order_item_id=item.id AND task.status IN ('pending','accepted','preparing','ready')) AS active_kds_count,
        (SELECT count(*)::text FROM mbox.inventory_order_reservations reservation
          WHERE reservation.tenant_id=ordering.tenant_id AND reservation.store_id=ordering.store_id
            AND reservation.order_id=ordering.id AND reservation.status='reserved') AS reserved_inventory_count
      FROM mbox.orders ordering
      JOIN mbox.order_items item ON item.tenant_id=ordering.tenant_id AND item.store_id=ordering.store_id
        AND item.order_id=ordering.id
      WHERE ordering.tenant_id=$1::uuid AND ordering.store_id=$2::uuid AND ordering.id=$3::uuid
    `, [integrationTenantId, integrationStoreId, abandonedOrderId])
    expect(state.rows).toEqual([{
      order_status: 'submitted', fulfillment_state: expect.not.stringMatching(/^cancelled$/), item_status: 'submitted',
      active_kds_count: '0', reserved_inventory_count: '0',
    }])
  })

  it.each(['after exit', 'before exit'] as const)('handles a verified JSAPI capture %s', async timing => {
    const abandonedOrderId = randomUUID()
    const abandonedItemId = randomUUID()
    const abandonedPaymentId = randomUUID()
    const orderPublicId = `guest-jsapi-abandon-${abandonedOrderId.slice(0, 12)}`
    const paymentPublicId = `payment-jsapi-abandon-${abandonedPaymentId.slice(0, 12)}`
    await pool.query(`
      INSERT INTO mbox.orders(
        id,tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,
        settlement_mode,subtotal_amount_minor,discount_amount_minor,total_amount_minor,currency,
        created_by_customer_id,submitted_at
      ) VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,'guest_qr','submitted','pending',
        'immediate_payment',25600,0,25600,'CNY',$6::uuid,clock_timestamp())
    `, [
      abandonedOrderId, integrationTenantId, integrationStoreId, integrationSessionId, orderPublicId,
      integrationCustomerId,
    ])
    await pool.query(`
      INSERT INTO mbox.order_items(
        id,tenant_id,store_id,order_id,product_id,quantity,unit_price_minor,discount_amount_minor,
        total_amount_minor,currency,fulfillment_station,product_snapshot,status
      ) VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,1,25600,0,25600,'CNY','bar','{}'::jsonb,'submitted')
    `, [
      abandonedItemId, integrationTenantId, integrationStoreId, abandonedOrderId, integrationNotManagedProductId,
    ])
    await pool.query(`
      INSERT INTO mbox.payments(
        id,tenant_id,store_id,order_id,public_id,provider,method,amount_minor,currency,status,provider_snapshot
      ) VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,'postar','jsapi',25600,'CNY','pending',
        '{}'::jsonb)
    `, [abandonedPaymentId, integrationTenantId, integrationStoreId, abandonedOrderId, paymentPublicId])

    const paymentEvidence = {
      scope: integrationContext.scope, provider: 'postar' as const, paymentPublicId,
      providerTransactionId: randomUUID(), reportedAmountMinor: 25600, reportedCurrency: 'CNY',
      occurredAt: new Date().toISOString(), integrationRef: 'postar-integration',
    }
    const observationId = timing === 'before exit'
      ? await new VerifiedProviderObservationService(transactions).recordPayment({
          ...paymentEvidence, providerEventId: randomUUID(), verificationKind: 'callback_signature', status: 'succeeded',
        })
      : null
    const response = await app.inject({
      method: 'POST',
      url: `/api/guest/orders/${orderPublicId}/abandon-checkout`,
      headers: { 'idempotency-key': `guest-jsapi-abandon-${abandonedOrderId.slice(0, 16)}` },
    })
    const capturedId = observationId ?? await new VerifiedProviderObservationService(transactions).recordPayment({
      ...paymentEvidence, providerEventId: randomUUID(), verificationKind: 'callback_signature', status: 'succeeded',
    })
    expect(response.statusCode, response.body).toBe(409)
    expect(response.json().error.code).toBe('ORDER_CONTACT_STORE')
    const release = await transactions.run(integrationContext.scope, tx =>
      new PaymentFulfillmentRepository(tx).releaseAfterDefinitiveFailure(abandonedOrderId, 'another attempt closed'))
    expect(release.released).toBe(false)
    const payments = new PaymentCommandService(new NormalizedCommandExecutor(transactions),
      new NormalizedPaymentCapabilityAuthorization(), new NormalizedProviderObservationAuthority())
    const callback = { ...paymentEvidence, verifiedObservationId: capturedId,
      actor: { type: 'integration' as const, ref: paymentEvidence.integrationRef },
      idempotencyKey: randomUUID(), requestFingerprint: paymentPublicId, businessDate: integrationContext.businessDate }
    const accrual = vi.spyOn(LoyaltyAccrualRepository.prototype, 'recordPaidOrder')
      .mockRejectedValueOnce(Object.assign(new Error('deadlock during accrual'), { code: '40P01' }))
    try {
      expect((await payments.recordSucceededCallback(callback)).replayed).toBe(false)
      expect((await payments.recordSucceededCallback(callback)).replayed).toBe(true)
      expect(accrual).toHaveBeenCalledTimes(2)
    } finally { accrual.mockRestore() }
    const result = await pool.query(`
      SELECT o.status,o.payment_status,o.fulfillment_state,
        (SELECT count(*)::int FROM mbox.kds_tasks WHERE order_item_id=$2) AS tasks,
        (SELECT count(*)::int FROM mbox.print_source_jobs WHERE aggregate_id=o.id AND ticket_kind='production') AS tickets,
        (SELECT count(*)::int FROM mbox.outbox_messages WHERE aggregate_id=o.id
          AND message_type='order.fulfillment_activated_after_payment.v1') AS activations,
        (SELECT count(*)::int FROM mbox.guest_immediate_checkout_abandonment_events WHERE order_id=o.id) AS exits,
        (SELECT count(*)::int FROM mbox.guest_immediate_checkout_late_capture_refund_followups WHERE order_id=o.id) AS followups
      FROM mbox.orders o WHERE o.id=$1`, [abandonedOrderId, abandonedItemId])
    expect(result.rows).toEqual([{ status:'submitted', payment_status:'paid', fulfillment_state:'active',
      tasks:1, tickets:1, activations:1, exits:0, followups:0 }])
  })

  it('looks up only the original checkout for the current guest and table without creating an order', async()=>{
    const key='checkout-status-'+randomUUID()
    const publicId='O'+createHash('sha256').update(integrationStoreId+':'+key).digest('hex').slice(0,32)
    const read=async(idempotencyKey:string)=>{
      const result=await app.inject({method:'GET',url:'/api/guest/shared-cart/checkout-status',headers:{'idempotency-key':idempotencyKey}})
      expect(result.statusCode,result.body).toBe(200)
      return result.json().data.order
    }
    expect(await read(key)).toBeNull()
    await pool.query(`INSERT INTO mbox.orders(tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,
      settlement_mode,created_by_customer_id,submitted_at) VALUES($1,$2,$3,$4,'guest_qr','submitted','unpaid','immediate_payment',$5,clock_timestamp())`,
      [integrationTenantId,integrationStoreId,integrationSessionId,publicId,integrationCustomerId])
    expect(await read(key)).toEqual({publicId,paymentStatus:'unpaid',status:'submitted'})
    expect(await read(key+'-another')).toBeNull()
    await pool.query('UPDATE mbox.orders SET created_by_customer_id=NULL WHERE tenant_id=$1 AND store_id=$2 AND public_id=$3',[integrationTenantId,integrationStoreId,publicId])
    expect(await read(key)).toBeNull()
  })

  it('ranks the complete scanned menu before pagination and reads staff changes on the next request', async () => {
    const marker = 'RANK-' + randomUUID().slice(0, 8)
    const ids = [integrationTenantId, integrationStoreId, marker]
    // Put the limited dish in the last legacy page and explicitly mark a
    // high-priority incomplete bundle. Both must be ranked by actual eligibility.
    await pool.query(`WITH items AS (
      INSERT INTO mbox.products (tenant_id,store_id,code,name,category_code,fulfillment_station,
        product_kind,inventory_control_mode,guest_visible,status,menu_sort_order,available_from,available_until)
      SELECT $1,$2,$3||'-'||n, '样品 '||n,'drink','none',
        CASE WHEN n=1 THEN 'bundle' ELSE 'single' END,'not_managed',true,'active',n,
        CASE WHEN n=202 THEN ((now() AT TIME ZONE 'Asia/Shanghai')-interval '2 hours')::time
          END,
        CASE WHEN n=202 THEN ((now() AT TIME ZONE 'Asia/Shanghai')+interval '2 hours')::time
          END
      FROM generate_series(1,202) n RETURNING id
    ) INSERT INTO mbox.product_prices(tenant_id,store_id,product_id,price_type,amount_minor,currency,valid_from)
      SELECT $1,$2,id,'standard',6800,'CNY',now()-interval '1 minute' FROM items`, ids)
    await pool.query(`INSERT INTO mbox.product_service_windows
      (tenant_id,store_id,product_id,weekdays,sale_start_minute,sale_end_minute,visible_start_minute,visible_end_minute)
      SELECT tenant_id,store_id,id,ARRAY[1,2,3,4,5,6,7]::smallint[],0,1440,0,1440
      FROM mbox.products WHERE tenant_id=$1 AND store_id=$2 AND code=$3||'-2'`,ids)
    const read = async (offset: number, ranked: boolean, publicMenu = false) => {
      const response = await app.inject({method:'GET',
        url: `/api/${publicMenu ? 'public/mini' : 'guest'}/menu/products?search=${marker}&limit=100&offset=${offset}`,
        headers: ranked ? {'x-mbox-menu-order':'service-window-v1','x-mbox-menu-sync':'1'} : {},
      })
      expect(response.statusCode, response.body.slice(0, 300)).toBe(200)
      return response.json()
    }
    const legacy = await read(0, false)
    expect(legacy.data[0].menuPosition).toBeUndefined()
    expect(legacy.data.some((p: {code:string}) => p.code === marker+'-202')).toBe(false)
    expect((await read(0, true, true)).data[0].menuPosition).toBeUndefined()
    const first = await read(0, true)
    expect(first.data[0]).toMatchObject({code:marker+'-202',menuPosition:1,menuTier:0,available:true})
    expect(first.data[1]).toMatchObject({code:marker+'-2',menuTier:1,available:true})
    expect(first.meta).toMatchObject({totalCount:202,nextOffset:100})
    const second = await read(100, true), last = await read(200, true)
    const digests = [first, second, last].map(page => page.meta.pageDigest).join(',')
    const delta = async () => (await app.inject({method:'GET',
      url:`/api/guest/menu/products?search=${marker}&limit=100&offset=0`,
      headers:{'x-mbox-menu-order':'service-window-v1','x-mbox-menu-pages':digests}})).json().data
    expect(await delta()).toMatchObject({supported:true,count:202,changed:[]})
    await pool.query("UPDATE mbox.products SET name=name||' 新' WHERE tenant_id=$1 AND store_id=$2 AND code=$3||'-150'", ids)
    const update = await delta()
    expect(update.changed.map((page:{index:number})=>page.index)).toEqual([1])
    expect(update.changed[0].items.some((item:{name:string})=>item.name.endsWith(' 新'))).toBe(true)
    expect(second.meta.catalogRevision).toBe(first.meta.catalogRevision)
    expect(last.meta).toMatchObject({catalogRevision:first.meta.catalogRevision,nextOffset:null})
    const combined = [...first.data,...second.data,...last.data]
    expect(new Set(combined.map(p => p.productId)).size).toBe(202)
    expect(combined.map(p => p.menuPosition)).toEqual(Array.from({length:202},(_,i)=>i+1))
    expect(combined.at(-1)).toMatchObject({code:marker+'-1',menuTier:2,available:false})
    const employeeId = randomUUID()
    const scope = integrationContext.scope
    await pool.query(`INSERT INTO mbox.employees(id,tenant_id,store_id,employee_code,display_name)
      VALUES ($1,$2,$3,'menu-qa','测试商品管理员')`, [employeeId,scope.tenantId,scope.storeId])
    await grantFixtureStaffPermissions(pool,scope,[employeeId],[CATALOG_PRODUCT_MANAGE_PERMISSION])
    const staff = Fastify()
    apps.push(staff)
    staff.register(catalogApiPlugin,{
      prefix:'/api',transactions,commandExecutor,
      resolveContext:()=>({scope,employeeId,businessDate:'2026-08-11',capabilities:[]}),
    })
    const save = async (code:string, fields:Record<string,unknown>) => {
      const product = combined.find(row=>row.code===marker+'-'+code)
      const result = await staff.inject({method:'PATCH',url:'/api/catalog/products/'+product.productId,
        headers:{'idempotency-key':randomUUID()},payload:fields})
      expect(result.statusCode,result.body.slice(0,300)).toBe(200)
    }
    await save('202',{availableFrom:null,availableUntil:null,menuSortOrder:400})
    await save('100',{menuSortOrder:0})
    const changed = await read(0,true)
    expect(changed.data[0]).toMatchObject({code:marker+'-100',menuTier:1})
    expect(changed.meta.catalogRevision).not.toBe(first.meta.catalogRevision)
    await pool.query(`UPDATE mbox.products SET sale_remaining_quantity=0
      WHERE tenant_id=$1 AND store_id=$2 AND code=$3||'-100'`, ids)
    expect((await read(200,true)).data).toContainEqual(expect.objectContaining({
      code:marker+'-100',menuTier:2,available:false,
    }))

    // The staff editor's structured hours can vary independently of legacy time fields.
    const {rows:[{start}]} = await pool.query<{start:number}>(`SELECT CASE
      WHEN extract(hour FROM now() AT TIME ZONE 'Asia/Shanghai')<12 THEN 0 ELSE 720 END AS start`)
    await save('201',{serviceWindow:{weekdays:[1,2,3,4,5,6,7],saleStartMinute:start,saleEndMinute:start+720,
      visibleStartMinute:0,visibleEndMinute:1440}})
    expect((await read(0,true)).data[0]).toMatchObject({code:marker+'-201',menuTier:0,available:true})
  })

  it('lists all active bundles with disabled components without enabling ordering or exposing stopped bundles', async () => {
    const marker = 'BROWSE-' + randomUUID().slice(0,8)
    const component = randomUUID()
    await pool.query(`INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,fulfillment_station,product_kind,guest_visible,status)
      VALUES($1,$2,$3,$4,'停用的组成单品','drink','bar','single',true,'inactive')`,
      [component,integrationTenantId,integrationStoreId,marker+'-component'])
    for(let i=0;i<6;i++) {
      const id=randomUUID()
      await pool.query(`INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,fulfillment_station,product_kind,guest_visible,status)
        VALUES($1,$2,$3,$4,$4,'bundles','bar','bundle',true,$5)`,
        [id,integrationTenantId,integrationStoreId,marker+'-'+i,i===5?'inactive':'active'])
      await pool.query(`INSERT INTO mbox.product_prices(tenant_id,store_id,product_id,price_type,amount_minor,currency,valid_from)
        VALUES($1,$2,$3,'standard',12000,'CNY',now()-interval '1 minute')`,[integrationTenantId,integrationStoreId,id])
      await pool.query(`INSERT INTO mbox.product_bundle_components(tenant_id,store_id,bundle_product_id,component_product_id,quantity)
        VALUES($1,$2,$3,$4,1)`,[integrationTenantId,integrationStoreId,id,component])
    }
    for(const route of ['/api/public/mini/menu/products','/api/guest/menu/products']) {
      const response=await app.inject({method:'GET',url:route+'?limit=100&search='+marker})
      expect(response.statusCode).toBe(200)
      expect(response.json().data).toHaveLength(5)
      expect(response.json().data.every((p:{available:boolean;availabilityStatus:string})=>
        !p.available && p.availabilityStatus==='configuration_incomplete')).toBe(true)
    }
  })

  it('loads a public read-only menu without a table session and fails closed when inventory setup is incomplete', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/public/mini/menu/products?search=${integrationProductId.slice(0, 8)}`,
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      data: [{ productId: integrationProductId, name: '公开菜单测试饮品', availabilityStatus: 'configuration_incomplete', available: false }],
      meta: { partySize: null, recommendationScene: null, orderingRequiresTableScan: true },
    })
  })

  it('keeps explicitly not-managed food orderable without inventing an inventory recipe', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/public/mini/menu/products?search=${integrationNotManagedProductId.slice(0, 8)}`,
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      data: [{ productId: integrationNotManagedProductId, name: '公开菜单测试小食', availabilityStatus: 'available', available: true }],
    })
  })

  it('hides a configured tracked drink at zero stock and restores it after stock is recorded', async () => {
    const unavailable = await app.inject({
      method: 'GET',
      url: `/api/public/mini/menu/products?search=${integrationStockedProductId.slice(0, 8)}`,
    })
    expect(unavailable.statusCode).toBe(200)
    expect(unavailable.json()).toMatchObject({
      data: [{ productId: integrationStockedProductId, availabilityStatus: 'inventory_unavailable', available: false }],
    })

    await pool.query(
      `UPDATE mbox.inventory_balances
       SET on_hand_quantity=2, updated_at=clock_timestamp()
       WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND inventory_item_id=$3::uuid`,
      [integrationTenantId, integrationStoreId, integrationStockItemId],
    )
    const available = await app.inject({
      method: 'GET',
      url: `/api/public/mini/menu/products?search=${integrationStockedProductId.slice(0, 8)}`,
    })
    expect(available.statusCode).toBe(200)
    expect(available.json()).toMatchObject({
      data: [{ productId: integrationStockedProductId, availabilityStatus: 'available', available: true }],
    })
  })

  it('records mood, audit and outbox without creating an employee task', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/guest/mood',
      headers: { 'idempotency-key': 'guest-mood-postgres-0001' },
      payload: { mood: 'happy' },
    })
    expect(response.statusCode).toBe(201)
    expect(response.json()).toMatchObject({
      data: { recorded: true, mood: 'happy' },
      meta: { createsServiceTask: false },
    })
    const evidence = await pool.query<{ behaviors: string; tasks: string; audits: string; outbox: string }>(`
      SELECT
        (SELECT count(*)::text FROM mbox.guest_behavior_events
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid
            AND table_session_id = $3::uuid AND behavior_type = 'guest.mood.selected') AS behaviors,
        (SELECT count(*)::text FROM mbox.service_tasks
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid
            AND table_session_id = $3::uuid) AS tasks,
        (SELECT count(*)::text FROM mbox.audit_events
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid
            AND action = 'guest.mood.selected') AS audits,
        (SELECT count(*)::text FROM mbox.outbox_messages
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid
            AND message_type = 'guest.mood.selected.v1') AS outbox
    `, [integrationTenantId, integrationStoreId, integrationSessionId])
    expect(evidence.rows[0]).toEqual({ behaviors: '1', tasks: '0', audits: '1', outbox: '1' })
  })

  it('merges concurrent service clicks, persists rate limiting, then blocks stale session writes', async () => {
    const submit = (key: string) => app.inject({
      method: 'POST',
      url: '/api/guest/service-requests',
      headers: { 'idempotency-key': key },
      payload: { requestType: 'call_staff' },
    })
    const [first, second] = await Promise.all([
      submit('guest-service-api-concurrent-0001'),
      submit('guest-service-api-concurrent-0002'),
    ])
    expect([first.statusCode, second.statusCode].toSorted()).toEqual([200, 201])
    expect([first.json().data.status, second.json().data.status].toSorted()).toEqual(['created', 'merged'])

    const limited = await submit('guest-service-api-limited-0003')
    expect(limited.statusCode).toBe(429)
    expect(limited.json()).toMatchObject({
      data: { status: 'rate_limited', message: '请求较多，这次尚未受理；请稍后恢复本次请求。' },
    })
    const evidence = await pool.query<{ tasks: string; groups: string; behaviors: string; audits: string; outbox: string }>(`
      SELECT
        (SELECT count(*)::text FROM mbox.service_tasks
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid
            AND table_session_id = $3::uuid) AS tasks,
        (SELECT count(*)::text FROM mbox.guest_service_request_groups
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid
            AND table_session_id = $3::uuid) AS groups,
        (SELECT count(*)::text FROM mbox.guest_behavior_events
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid
            AND table_session_id = $3::uuid
            AND behavior_type LIKE 'guest.service.%') AS behaviors,
        (SELECT count(*)::text FROM mbox.audit_events
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid
            AND action LIKE 'guest.service.%') AS audits,
        (SELECT count(*)::text FROM mbox.outbox_messages
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid
            AND message_type LIKE 'guest.service.%.v1') AS outbox
    `, [integrationTenantId, integrationStoreId, integrationSessionId])
    expect(evidence.rows[0]).toEqual({ tasks: '1', groups: '1', behaviors: '3', audits: '3', outbox: '3' })

    const visible = await app.inject({ method: 'GET', url: '/api/guest/service-requests' })
    expect(visible.statusCode).toBe(200)
    expect(visible.json()).toMatchObject({
      data: [{ requestType: 'call_staff', status: 'pending', publicServiceName: null }],
      meta: { count: 1 },
    })
    expect(visible.body).not.toMatch(/detail|requestSnapshot|customerId|employeeId/i)
    const taskPublicId = visible.json().data[0].publicId as string
    const escalate = () => app.inject({
      method: 'POST',
      url: `/api/guest/service-requests/${taskPublicId}/feedback`,
      headers: { 'idempotency-key': 'guest-service-feedback-escalate-0001' },
      payload: { action: 'escalate' },
    })
    const escalated = await escalate()
    expect(escalated.statusCode).toBe(200)
    expect(escalated.json()).toMatchObject({
      data: { publicId: taskPublicId, action: 'escalate', recorded: true },
      meta: { replayed: false },
    })
    const escalatedReplay = await escalate()
    expect(escalatedReplay.statusCode).toBe(200)
    expect(escalatedReplay.json()).toMatchObject({ meta: { replayed: true } })
    const prematureConfirm = await app.inject({
      method: 'POST',
      url: `/api/guest/service-requests/${taskPublicId}/feedback`,
      headers: { 'idempotency-key': 'guest-service-feedback-confirm-early-0001' },
      payload: { action: 'confirm' },
    })
    expect(prematureConfirm.statusCode).toBe(409)
    expect(prematureConfirm.json()).toMatchObject({ error: { code: 'SERVICE_FEEDBACK_STATE_CONFLICT' } })

    const activeTask = await transactions.run(integrationContext.scope, (transaction) => (
      new ServiceTaskRepository(transaction).findActiveByTableSession(integrationSessionId)
    ), { readOnly: true })
    await transactions.run(integrationContext.scope, (transaction) => (
      new ServiceTaskRepository(transaction).complete({
        taskId: activeTask[0]!.id,
        actor: { type: 'system' },
        eventIdempotencyKey: 'guest-service-api-complete-0001',
      })
    ))
    const confirm = () => app.inject({
      method: 'POST',
      url: `/api/guest/service-requests/${taskPublicId}/feedback`,
      headers: { 'idempotency-key': 'guest-service-feedback-confirm-0001' },
      payload: { action: 'confirm' },
    })
    const confirmed = await confirm()
    expect(confirmed.statusCode).toBe(200)
    expect(confirmed.json()).toMatchObject({
      data: { publicId: taskPublicId, action: 'confirm', taskStatus: 'completed', recorded: true },
      meta: { replayed: false },
    })
    expect((await confirm()).json()).toMatchObject({ meta: { replayed: true } })
    const feedbackEvidence = await pool.query<{ escalations: string; confirmations: string; audits: string }>(`
      SELECT
        (SELECT count(*)::text FROM mbox.service_task_events
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid
            AND service_task_id = $3::uuid AND event_type = 'guest.escalated') AS escalations,
        (SELECT count(*)::text FROM mbox.service_task_events
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid
            AND service_task_id = $3::uuid AND event_type = 'guest.confirmed') AS confirmations,
        (SELECT count(*)::text FROM mbox.audit_events
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid
            AND object_id = $3::text AND action LIKE 'guest.service.%') AS audits
    `, [integrationTenantId, integrationStoreId, activeTask[0]!.id])
    expect(feedbackEvidence.rows[0]).toEqual({ escalations: '1', confirmations: '1', audits: '2' })

    const ownedContext = integrationContext
    integrationContext = { ...integrationContext, customerId: randomUUID() }
    const forbidden = await app.inject({ method: 'GET', url: '/api/guest/service-requests' })
    integrationContext = ownedContext
    expect(forbidden.statusCode).toBe(401)
    expect(forbidden.json()).toMatchObject({ error: { code: 'GUEST_SESSION_INVALID' } })

    await pool.query(`
      UPDATE mbox.table_sessions SET status = 'closing'
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND id = $3::uuid
    `, [integrationTenantId, integrationStoreId, integrationSessionId])
    const stale = await app.inject({
      method: 'POST',
      url: '/api/guest/mood',
      headers: { 'idempotency-key': 'guest-mood-after-turnover-0001' },
      payload: { mood: 'quiet' },
    })
    expect(stale.statusCode).toBe(409)
    expect(stale.json()).toMatchObject({ error: { code: 'TABLE_SESSION_ENDED' } })
    const history = await pool.query<{ count: string }>(`
      SELECT count(*)::text AS count FROM mbox.guest_behavior_events
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND table_session_id = $3::uuid
    `, [integrationTenantId, integrationStoreId, integrationSessionId])
    expect(history.rows[0]?.count).toBe('4')
  })
})

function fixture(
  overrides: Partial<GuestCommerceServiceApiOptions> = {},
  catalogRowOverrides: Record<string, unknown> = {},
) {
  const { onlinePayments: onlinePaymentOverrides, ...optionOverrides } = overrides
  const paymentMode = overrides.paymentMode ?? 'wechat_jsapi'
  const query = vi.fn(async (sql: string) => sql.includes('FROM mbox.idempotency_records') ? ({rows:[],rowCount:0}) : sql.includes('lock_active_table_guest_session_position') ? ({
    rows:[{ participation_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],rowCount:1,
  }) : sql.includes('order_balances AS MATERIALIZED (') ? ({
    rows: [{
      public_id: 'shared-order-0001', round_number: 1, channel: 'guest_qr',
      order_status: 'submitted', visibility: 'shared', is_mine: false,
      order_created_at: '2026-08-11T12:00:00.000Z', payment_status: 'unpaid',
      payment_access: 'available', payable_amount_minor: '13600', currency: 'CNY', product_id: productId,
      pricing_kind: 'gift',
      paid_at: null, total_amount_minor: '13600', subtotal_amount_minor: '13600', discount_amount_minor: '0',
      item_id: 'shared-order-item-0001', unit_price_minor: '6800', item_total_amount_minor: '13600', components: [],
      product_name: '青岛啤酒', quantity: 2, item_status: 'preparing',
    }],
    rowCount: 1,
  }) : ({
    rows: [Object.assign({
      id: productId,
      code: 'BEER-QD-330',
      name: '青岛啤酒',
      category_code: 'beer',
      category_name: '啤酒',
      category_parent_code: 'drinks',
      category_parent_name: '酒水',
      category_sort_order: 20,
      top_category_sort_order: 20,
      fulfillment_station: 'bar',
      product_kind: 'single',
      bundle_components: [],
      separate_amount_minor: null,
      product_snapshot: {
        specification: '330ml', aliases: ['青啤'], pinyin: 'qingdao pijiu', beverageFamily: 'wine',
        internalCost: 1234,
      },
      guest_visible: true,
      search_text: 'BEER-QD-330 青岛啤酒 青啤 qingdao pijiu 330ml',
      recommendation_beverage_family: 'beer',
      recommendation_enabled: true,
      recommendation_min_guests: 1,
      recommendation_max_guests: 4,
      recommendation_priority: 800,
      recommendation_scene_tags: ['date', 'friends'],
      recommendation_intent_tags: ['relaxed'],
      recommendation_taste_tags: ['refreshing'],
      recommendation_dwell_tags: ['one_set'],
      recommendation_single_wave_eligible: true,
      recommendation_expected_prep_minutes: 3,
      recommendation_hold_minutes: 10,
      recommendation_upgrade_product_id: null,
      menu_sort_order: 20,
      available_from: null,
      available_until: null,
      max_order_quantity: 50,
      within_availability: true,
      cost_amount_minor: '1800',
      status: 'active',
      amount_minor: '6800',
      currency: 'CNY',
      guest_count: 2,
      guest_profile_snapshot: { recommendationScene: 'date' },
      inventory_configuration_complete: true,
      inventory_available: true,
    }, catalogRowOverrides)],
    rowCount: 1,
  }))
  const transaction = { scope: context.scope, query } as unknown as ScopedTransaction
  const transactions: GuestCommerceServiceApiOptions['transactions'] = {
    run: vi.fn(async (_scope, operation) => operation(transaction)),
  }
  const commerce = {
    submitOrder: vi.fn(async () => ({ value: commerceResult(), replayed: false })),
  }
  const payments = {
    initiate: vi.fn(async (input: { provider: Payment['provider']; method: Payment['method'] }) => ({
      value: paymentResult(input.provider, input.method),
      replayed: false,
    })),
  }
  const onlinePayments = {
    assertAvailable: vi.fn(),
    assertGuestJsapiReady: vi.fn(async () => 'jsapi' as const),
    assertGuestAlipayJsapiReady: vi.fn(async () => 'jsapi' as const),
    resolveActivePayment: vi.fn(async () => null),
    create: vi.fn(async () => paymentAction(paymentMode === 'simulation' ? 'qr' : 'jsapi')),
    ...(onlinePaymentOverrides ?? {}),
  }
  const options: GuestCommerceServiceApiOptions = {
    transactions,
    commandExecutor: { execute: vi.fn() } as never,
    commerce,
    payments,
    resolveGuestContext: async () => context,
    resolvePublicContext: async () => ({ scope: context.scope }),
    resolveDeviceFingerprint: () => 'wechat-device-api-unit-test-0001',
    paymentMode,
    paymentActionSecret: 'unit-payment-action-secret-at-least-32-bytes',
    createPublicId: (kind) => `guest-${kind}-public-0001`,
    ...optionOverrides,
    onlinePayments,
  }
  const app = Fastify()
  apps.push(app)
  app.register(guestCommerceServiceApiPlugin, { prefix: '/api', ...options })
  return { app, options, transactions, query, commerce, payments, onlinePayments }
}

function paymentAction(presentation: 'jsapi' | 'qr' | 'barcode') {
  return {
    paymentId,
    paymentPublicId: 'guest-payment-public-0001',
    orderPublicId: 'guest-order-public-0001',
    status: 'pending' as const,
    presentation,
    expiresAt: '2026-08-11T12:05:00.000Z',
    payload: presentation === 'jsapi'
      ? { appId: 'wx-app-1', package: 'prepay_id=test' }
      : { qrCodeUrl: 'https://pay.example.test/order/1' },
  }
}

function commerceResult(): SubmittedCommerceResult {
  return {
    order: {
      id: orderId,
      tableSessionId,
      publicId: 'guest-order-public-0001',
      channel: 'guest_qr',
      settlementMode: 'immediate_payment',
      status: 'submitted',
      paymentStatus: 'unpaid',
      subtotalAmountMinor: 13_600,
      discountAmountMinor: 0,
      totalAmountMinor: 13_600,
      currency: 'CNY',
      note: '一起上，生日桌',
      createdByEmployeeId: null,
      createdByCustomerId: customerId,
      createdAt: '2026-08-11T12:00:00.000Z',
      submittedAt: '2026-08-11T12:00:00.000Z',
      items: [{
        id: orderItemId,
        orderId,
        productId,
        parentOrderItemId: null,
        billable: true,
        consumesInventory: true,
        quantity: 2,
        unitPriceMinor: 6800,
        discountAmountMinor: 0,
        totalAmountMinor: 13_600,
        currency: 'CNY',
        fulfillmentStation: 'bar',
        productSnapshot: { name: '青岛啤酒' },
        costSnapshot: {},
        status: 'submitted',
        note: '少冰',
        createdAt: '2026-08-11T12:00:00.000Z',
      }, {
        id: operationalOrderItemId,
        orderId,
        productId: '55555555-5555-4555-8555-555555555556',
        parentOrderItemId: orderItemId,
        billable: false,
        consumesInventory: true,
        quantity: 2,
        unitPriceMinor: 0,
        discountAmountMinor: 0,
        totalAmountMinor: 0,
        currency: 'CNY',
        fulfillmentStation: 'bar',
        productSnapshot: { name: '套餐履约子项' },
        costSnapshot: {},
        status: 'submitted',
        note: '少冰',
        createdAt: '2026-08-11T12:00:00.000Z',
      }],
    },
    kdsTasks: [],
    inventoryConsumptions: [],
    paymentNextStep: {
      status: 'required',
      action: 'create_payment_intent',
      orderId,
      amountMinor: 13_600,
      currency: 'CNY',
      paymentStatus: 'unpaid',
    },
  }
}

function paymentResult(provider: Payment['provider'], method: Payment['method']): Payment {
  return {
    id: paymentId,
    orderId,
    publicId: 'guest-payment-public-0001',
    provider,
    providerTransactionId: null,
    method,
    amountMinor: 13_600,
    currency: 'CNY',
    status: 'pending',
    providerSnapshot: {},
    succeededAt: null,
    createdAt: '2026-08-11T12:00:00.000Z',
    updatedAt: '2026-08-11T12:00:00.000Z',
  }
}

function asPool(pool: Pool): PostgresPool {
  return {
    connect: async () => asClient(await pool.connect()),
    end: async () => pool.end(),
  }
}

function asClient(client: PoolClient): PostgresPoolClient {
  return {
    query: (text, values) => client.query(text, values === undefined ? undefined : [...values]),
    release: (error) => client.release(error),
  }
}
