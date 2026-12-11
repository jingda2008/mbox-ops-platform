import {menuDescriptionTranslations} from '../../src/shared/menu-description-translations.js'
import { findCallableGuestOrder, saveOrderCallContact } from './guest-order-call-contact.js'
import type { ActivityContactProtectionKeyring } from './personal-contact-protection.js'
import type { MembershipRecoveryPhoneAuthorizationPort } from './membership-recovery-service.js'
import {DiningTicketRequiredError} from './ticket-dining-session.js'
import {adoptAssistedPoints,readAssistedPoints} from './assisted-points-proposal.js'
import { NativeCommandNotCommittedError } from './command-executor.js'
import { ChannelPricingRepository } from './channel-pricing-repository.js'
import { ChannelDistributionRepository } from './channel-distribution-repository.js'
import { isCurrentAdoptedProposal } from './assisted-points-status.js'
import { AssistedPointsReplacedError, findCheckoutPriceQuote, lockCheckoutPriceSource } from './channel-checkout-quote.js'
import {LoyaltyAccrualRepository} from './loyalty-accrual-repository.js'
import {RecommendationFinancialAttributionRepository} from './recommendation-financial-attribution-repository.js'
import {TablePrepaymentRepository,TablePrepaymentError} from './table-prepayment-repository.js'
import {TableMinimumSpendNotMetError} from './table-minimum-spend.js'
import { ProductSaleQuantityUnavailableError } from './product-sale-quantity-repository.js'
import { customerSupplyProjection, customerSupplyCopy } from './product-supply-presentation.js'
import {IssuedCouponPromiseError} from './issued-coupon-product-promise.js'
import { createHash, randomUUID } from 'node:crypto'
import { IdempotencyConflictError, IdempotencyInProgressError, IdempotencyReceiptUnavailableError } from './command-executor.js'
import { InventoryReturnCostProjectionBusyError } from './inventory-return-cost-projection.js'
import { GuestServiceReceiptUnattributedError, readGuestServiceReceipt, saveGuestServiceReceipt } from './guest-service-command-receipt.js'
import { publicProductTasteProfile } from '../../src/shared/product-taste-profile.js'
import { checkoutLinesWithNotes, StaleCheckoutLineNoteError, type CheckoutLineNote } from './checkout-line-notes.js'
import {CheckoutPointsRepository} from './checkout-points-repository.js'
import {hasCheckoutTicket} from './ticket-dining-session.js'
import {CheckoutCouponQuoteRepository} from './checkout-coupon-quote-repository.js'
import {CheckoutUpgradeCandidateRepository} from './checkout-upgrade-candidate-repository.js'
import {CheckoutUpgradeOpportunityRepository} from './checkout-upgrade-opportunity-repository.js'
import {CheckoutCartPricingError, quoteCheckoutCart} from './checkout-cart-pricing.js'
import {CheckoutCouponRepository} from './checkout-coupon-repository.js'
import {CouponCalendarError} from './coupon-calendar.js'
import {StackingPricingError, DEFAULT_STACKING_POLICY} from './stacking-pricing.js'
import {PricingAuthorizationDeniedError} from './pricing-authorization-policy.js'
import {BenefitUnavailableError,BenefitOwnershipError} from './benefit-repository.js'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import type {
  AuditActor,
  CommandExecution,
  CommandOutcome,
  JsonCodec,
  JsonObject,
  NormalizedCommandExecutor,
} from './command-executor.js'
import {
  GuestTablePositionChangedError,
  type CommerceCommandService,
  type SubmittedCommerceResult,
} from './commerce-command-service.js'
import { CustomerExperienceRequestError } from './customer-experience-repository.js'
import {
  GuestOrderDuplicateConfirmationRequiredError,
  GuestOrderRateLimitedError,
} from './guest-order-safety.js'
import {
  GuestBehaviorRepository,
  GuestBehaviorSessionUnavailableError,
} from './guest-behavior-repository.js'
import {
  GuestServiceFeedbackStateError,
  GuestServiceRepository,
  GuestServiceRequestNotFoundError,
  GuestCollectionOrderUnavailableError,
  GuestServiceSessionUnavailableError,
  type GuestServiceFeedbackAction,
  type GuestServiceFeedbackResult,
  type GuestServiceRequestResult,
  type GuestServiceRequestType,
} from './guest-service-repository.js'
import { loadGuestTableOrders } from './guest-table-orders-query.js'
import {
  GuestSharedCartEmptyError,
  GuestSharedCartFrozenError,
  GuestSharedCartLimitError,
  GuestSharedCartOperationConflictError,
  GuestSharedCartRateLimitedError,
  GuestSharedCartRepository,
  GuestSharedCartVersionConflictError,
  type GuestSharedCart,
  type GuestSharedCartCheckoutTransition,
} from './guest-shared-cart-repository.js'
import {
  GuestAuthenticationRequiredError,
  GuestCapabilityDeniedError,
  GuestDeviceBindingError,
  GuestStoreScopeError,
  type GuestRequestContext,
  requireGuestCapability,
} from './guest-request-context.js'
import { OrderRepository, OrderProductUnavailableError, TableSessionUnavailableForOrderError } from './order-repository.js'
import type { InitiatePaymentCommand, PaymentCommandService } from './payment-command-service.js'
import { PaymentRepository,OrderNotPayableError, PaymentCapturePendingError, type Payment } from './payment-repository.js'
import { GuestCheckoutCaptureConfirmedError, PaymentFulfillmentRepository } from './payment-fulfillment-repository.js'
import { FulfillmentCapacityUnavailableError } from './fulfillment-capacity-repository.js'
import type { OnlinePaymentAction, OnlinePaymentService } from './online-payment-service.js'
import { AlipayPaymentIdentityRequiredError } from './online-payment-service.js'
import {
  OnlinePaymentAlreadyResolvedError,
  OnlinePaymentUnavailableError,
  OnlinePaymentUnknownError,
} from './online-payment-service.js'
import {
  PaymentProviderActionRepository,
  GuestOrderPaymentAccessError,
  ProviderPaymentInProgressError,
  ProviderPaymentMethodConflictError,
  ProviderPaymentUnknownError,
  WechatPaymentIdentityRequiredError,
} from './payment-provider-action-repository.js'
import { PostarPaymentRejectedError } from '../postar-adapter.js'
import {
  lockBoundGuestTablePosition,
  lockBoundGuestCheckoutPosition,
  requireGuestSessionIdFromActorRef,
} from './guest-table-authority.js'
import { ReservationGuestSessionInvalidError } from './reservation-guest-session.js'
import { GuestTableTransferredError, GuestSessionInvalidError, GuestTableSessionEndedError } from './guest-session-repository.js'
import { publicMiniProgramImageUrl } from './media-asset-url.js'
import type {
  ScopedPostgresTransactionRunner,
  ScopedTransaction,
  StoreScope,
} from './transaction-runner.js'

export type GuestCheckoutPaymentMode = 'wechat_jsapi' | 'alipay_jsapi' | 'wechat_native_qr' | 'simulation'

export interface GuestCommerceServiceApiOptions {
  orderCallContact?: { phone: MembershipRecoveryPhoneAuthorizationPort; protection: ActivityContactProtectionKeyring }
  transactions: Pick<ScopedPostgresTransactionRunner, 'run'>
  commandExecutor: Pick<NormalizedCommandExecutor, 'execute'>
  commerce: Pick<CommerceCommandService, 'submitOrder'>
    & Partial<Pick<CommerceCommandService, 'submitOrderInTransaction'>>
  payments: Pick<PaymentCommandService, 'initiate'>
    & Partial<Pick<PaymentCommandService, 'initiateInTransaction' | 'recordProviderQueryResult'>>
  onlinePayments: Pick<OnlinePaymentService, 'create' | 'assertGuestJsapiReady' | 'assertGuestAlipayJsapiReady' | 'assertAvailable' | 'resolveActivePayment'>
    & Partial<Pick<OnlinePaymentService, 'close'>>
  resolveGuestContext(request: FastifyRequest, purpose?: 'optional-upgrade'): Promise<GuestRequestContext> | GuestRequestContext
  resolvePublicContext(request: FastifyRequest): Promise<{ scope: Readonly<StoreScope>; customerId?:string }> | { scope: Readonly<StoreScope>; customerId?:string }
  resolveDeviceFingerprint(request: FastifyRequest): string
  paymentMode: GuestCheckoutPaymentMode
  resolvePaymentMode?: (
    scope: Readonly<StoreScope>,
    request?: FastifyRequest,
  ) => Promise<GuestCheckoutPaymentMode | null>
  paymentActionSecret: string
  deviceServiceLimitPerMinute?: number
  tableServiceLimitPerMinute?: number
  createPublicId?: (kind: 'order' | 'payment' | 'service', seed: string) => string
}

interface CatalogMenuRow extends Record<string, unknown> {
  display_tier?: number
  display_position?: number
  catalog_revision?: string
  catalog_count?: number
  id: string
  code: string
  name: string
  category_code: string
  category_name: string | null
  category_parent_code: string | null
  category_button_labels?: Record<string,string>
  parent_button_labels?: Record<string,string>
  category_parent_name: string | null
  category_sort_order: number | null
  top_category_sort_order: number | null
  fulfillment_station: string
  product_kind: 'single' | 'bundle'
  bundle_configuration_ready?: boolean
  bundle_components: unknown
  bundle_choice_groups: unknown
  fixed_separate_amount_minor: string | null
  minimum_choice_amount_minor: string | null
  /** Compatibility alias used by older catalog projections and fixtures. */
  separate_amount_minor?: string | null
  product_snapshot: JsonObject
  guest_visible: boolean
  search_text: string
  recommendation_beverage_family: string
  recommendation_enabled: boolean
  recommendation_min_guests: number
  recommendation_max_guests: number
  recommendation_priority: number
  recommendation_scene_tags: string[]
  recommendation_intent_tags: string[]
  recommendation_taste_tags: string[]
  recommendation_dwell_tags: string[]
  recommendation_single_wave_eligible: boolean
  recommendation_expected_prep_minutes: number
  recommendation_hold_minutes: number
  recommendation_upgrade_product_id: string | null
  menu_sort_order: number
  available_from: string | null
  available_until: string | null
  max_order_quantity: number
  supply_presentation?: unknown
  within_availability: boolean
  cost_amount_minor: string | null
  status: string
  amount_minor: string | null
  currency: string | null
  guest_count: number
  guest_profile_snapshot: JsonObject
  inventory_configuration_complete: boolean
  inventory_available: boolean
}

interface GuestServiceCommandResult {
  status: 'created' | 'merged' | 'rate_limited'
  requestType: GuestServiceRequestType
  taskPublicId: string | null
  taskStatus: string | null
  requestCount: number | null
  workflow: 'visible_then_complete' | 'manager_attention' | null
  dimension: 'table' | 'device' | null
  retryAt: string | null
}

interface GuestMoodCommandResult {
  recorded: true
  mood: GuestMood
  occurredAt: string
}

type GuestMood = 'happy' | 'excited' | 'listening' | 'social' | 'celebrating' | 'quiet' | 'tired' | 'uncomfortable'

const MOODS = new Set<GuestMood>([
  'happy', 'excited', 'listening', 'social', 'celebrating', 'quiet', 'tired', 'uncomfortable',
])

export const guestCommerceServiceApiPlugin: FastifyPluginAsync<GuestCommerceServiceApiOptions> = async (
  app,
  options,
) => {
  const createPublicId = options.createPublicId ?? deterministicPublicId

  app.get('/public/mini/menu/products', { compress: { threshold: 2048, encodings: ['gzip'] } }, async (request, reply) => handleRoute(reply, async () => {
    reply.header('Cache-Control','private, no-store')
    const context = await options.resolvePublicContext(request)
    const query = readMenuQuery(request.query)
    const tokens = menuSyncTokens(request.headers['x-mbox-menu-pages'], query)
    const readQuery = tokens ? {...query, limit: syncPageSize * maxSyncPages + 1} : query
    const products = await options.transactions.run(context.scope, (transaction) => (
      searchGuestCatalog(transaction, null, readQuery, context.customerId??null)
    ))
    if (tokens) return reply.send({data:menuChanges(products,tokens)})
    const items = products.map(publicCatalogProduct)
    return reply.send({
      data: items,
      meta: { ...(request.headers['x-mbox-menu-sync'] === '1' ? {pageDigest:menuDigest(items)} : {}), search: query.search, categoryCode: query.categoryCode, count: products.length,
        partySize: null, recommendationScene: null, orderingRequiresTableScan: true },
    })
  }))

  app.get('/guest/menu/products', { compress: { threshold: 2048, encodings: ['gzip'] } }, async (request, reply) => handleRoute(reply, async () => {
    reply.header('Cache-Control','private, no-store')
    const context = await requireTableContext(options, request, 'guest.menu.read')
    const query = readMenuQuery(request.query)
    const tableMenuOrder = request.headers['x-mbox-menu-order'] === 'service-window-v1'
    const tokens = menuSyncTokens(request.headers['x-mbox-menu-pages'], query)
    const readQuery = tokens ? {...query, limit: syncPageSize * maxSyncPages + 1} : query
    const products = await options.transactions.run(context.scope, async (transaction) => {
      if (!await lockBoundGuestTablePosition(transaction, context)) {
        throw new GuestAuthenticationRequiredError()
      }
      return searchGuestCatalog(transaction, context.tableSessionId, { ...readQuery, tableMenuOrder }, context.customerId)
    })
    if (tokens) return reply.send({data:menuChanges(products,tokens)})
    const items = products.map(publicCatalogProduct)
    return reply.send({
      data: items,
      meta: { ...(request.headers['x-mbox-menu-sync'] === '1' ? {pageDigest:menuDigest(items)} : {}),
        search: query.search,
        categoryCode: query.categoryCode,
        count: products.length,
        ...(products[0]?.catalog_count !== undefined ? {
          totalCount: products[0].catalog_count,
          catalogRevision: products[0].catalog_revision,
          nextOffset: query.offset + products.length < products[0].catalog_count ? query.offset + products.length : null,
        } : {}),
        partySize: products[0]?.guest_count ?? null,
        recommendationScene: products[0] === undefined
          ? null
          : publicRecommendationScene(products[0].guest_profile_snapshot),
      },
    })
  }))

  app.post('/guest/orders', async (request, reply) => handleRoute(reply, async () => {
    const context = await requireTableContext(options, request, 'guest.order.create')
    await options.transactions.run(context.scope, async (transaction) => {
      if (!await lockBoundGuestTablePosition(transaction, context)) throw new GuestAuthenticationRequiredError()
      await requireGuestCartProtocol(transaction, context.tableSessionId, 1)
    })
    const paymentMode = await effectivePaymentMode(options, context.scope, request)
    assertGuestSelfPaymentMode(paymentMode)
    options.onlinePayments.assertAvailable(paymentMode === 'simulation' ? 'simulation' : 'postar')
    // Resolve the server-side WeChat payer before creating an order.  This is
    // the same safety boundary used by the shared-cart checkout: a missing
    // identity is recoverable by the customer and must not leave an unpaid
    // order behind.
    const paymentMethod = await guestCheckoutPaymentMethod(options, context, paymentMode)
    const input = readGuestOrder(request.body)
    const idempotencyKey = readIdempotencyKey(request)
    const actor = guestActor(context)
    const orderExecution = await options.commerce.submitOrder({
      scope: context.scope,
      actor,
      businessDate: context.businessDate,
      idempotencyKey,
      tableSessionId: context.tableSessionId,
      publicId: createPublicId('order', `${context.scope.storeId}:${idempotencyKey}`),
      channel: 'guest_qr',
      settlementMode: 'immediate_payment',
      lines: input.items,
      note: input.note,
      createdByCustomerId: context.customerId,
      confirmedDuplicateOrderPublicId: input.confirmedDuplicateOrderId,
      checkoutUpgradeOfferPublicId: input.checkoutUpgradeOfferPublicId,
      ...(input.recommendationPublicId === null ? {} : {
        recommendationAttribution: {
          recommendationPublicId: input.recommendationPublicId,
          selectedProductId: input.selectedRecommendationProductId!,
        },
      }),
    })
    const payment = await initiateGuestPayment(
      options, context, orderExecution.value, idempotencyKey, createPublicId, paymentMode, paymentMethod,
    )
    const providerAction = await createGuestProviderAction(
      options,
      context,
      payment.value,
      orderExecution.value.order.publicId,
      request.ip,
      paymentMode,
    )
    return reply.code(orderExecution.replayed ? 200 : 201).send(
      checkoutResponse(orderExecution, payment, paymentMode, providerAction),
    )
  }))

  app.route<{Params:{orderId:string};Body:{phoneAuthorizationCode?:unknown}}>({
    method: ['GET','POST'], url: '/guest/orders/:orderId/call-contact',
    handler: async (request,reply) => handleRoute(reply,async () => {
      reply.header('cache-control','no-store')
      const guest = await requireTableContext(options,request,'guest.session.read')
      const id = request.params.orderId
      const service = options.orderCallContact
      const lookup = (tx: ScopedTransaction) => findCallableGuestOrder(tx,guest,id)
      const order = service && id.length <= 128 ? await options.transactions.run(guest.scope,lookup) : null
      if (request.method==='GET') return reply.send({data:{available:Boolean(order),authorized:Boolean(order?.authorized)}})
      if (!service || !order) throw new GuestApiRequestError('ORDER_CONTACT_UNAVAILABLE','本单暂不能留联系电话',409)
      if (!order.authorized) {
        const code = request.body?.phoneAuthorizationCode
        if (typeof code!=='string' || code.length<8 || code.length>512) throw new GuestApiRequestError('PHONE_CODE_INVALID','请重新点击授权手机号',400)
        const proof = await service.phone.verify({authorizationCode:code,customerId:guest.customerId,provider:'wechat'})
        await options.transactions.run(guest.scope,async tx => {
          const current = await lookup(tx)
          if (!current) throw new GuestApiRequestError('ORDER_CONTACT_ENDED','订单已变化，未保存手机号',409)
          if (!current.authorized) await saveOrderCallContact(tx,current.id,proof.e164Phone,service.protection)
        })
      }
      return reply.send({data:{authorized:true}})
    }),
  })

  app.get('/guest/orders/table', async (request, reply) => handleRoute(reply, async () => {
    const context = await requireTableContext(options, request, 'guest.session.read')
    const orders = await options.transactions.run(context.scope, async (transaction) => {
      if (!await lockBoundGuestTablePosition(transaction,context)) {
        throw new GuestAuthenticationRequiredError()
      }
      const recovery = (request.query as { recoveryOrderId?: string }).recoveryOrderId
      return loadGuestTableOrders(transaction, context.tableSessionId, context.customerId,
        recovery === undefined ? undefined : readPublicId(recovery, 'recoveryOrderId'))
    })
    return reply.send({ data: orders, meta: { count: orders.length } })
  }))

  app.get('/guest/shared-cart', async (request, reply) => handleRoute(reply, async () => {
    const context = await requireTableContext(options, request, 'guest.session.read')
    const cart = await options.transactions.run(context.scope, async (transaction) => {
      if (!await lockBoundGuestTablePosition(transaction, context)) throw new GuestAuthenticationRequiredError()
      await requireGuestCartProtocol(transaction, context.tableSessionId, 2)
      return new GuestSharedCartRepository(transaction, context.customerId).readOpen(
        context.tableSessionId,
        createSharedCartPublicId(),
      )
    })
    return reply.send({ data: publicSharedCart(cart) })
  }))

  app.post('/guest/shared-cart/lines', async (request, reply) => handleRoute(reply, async () => {
    const context = await requireTableContext(options, request, 'guest.order.create')
    const input = readSharedCartAdjustment(request.body)
    const operationId = readIdempotencyKey(request)
    await recordSharedCartWriteAttempt(options,context,operationId,'adjust')
    const cart = await options.transactions.run(context.scope, async (transaction) => {
      if (!await lockBoundGuestTablePosition(transaction, context)) throw new GuestAuthenticationRequiredError()
      await requireGuestCartProtocol(transaction, context.tableSessionId, 2)
      return new GuestSharedCartRepository(transaction, context.customerId).adjust(context.tableSessionId, createSharedCartPublicId(), {
        ...input,
        operationId,
        actorSessionRef: context.actorRef,
      })
    })
    return reply.send({ data: publicSharedCart(cart) })
  }))

  app.put<{ Params:{ productId:string;unitIndex:string } }>(
    '/guest/shared-cart/lines/:productId/bundle-selections/:unitIndex',
    async (request,reply)=>handleRoute(reply,async()=>{
      const context=await requireTableContext(options,request,'guest.order.create')
      const input=readSharedCartBundleSelectionReplacement(request.body)
      const operationId=readIdempotencyKey(request)
      await recordSharedCartWriteAttempt(options,context,operationId,'replace_selection')
      const cart=await options.transactions.run(context.scope,async(transaction)=>{
        if(!await lockBoundGuestTablePosition(transaction,context))throw new GuestAuthenticationRequiredError()
        await requireGuestCartProtocol(transaction,context.tableSessionId,2)
        return new GuestSharedCartRepository(transaction, context.customerId).replaceBundleSelection(
          context.tableSessionId,createSharedCartPublicId(),{
            ...input,
            productId:readUuid(request.params.productId,'productId'),
            unitIndex:readInteger(Number(request.params.unitIndex),'unitIndex',0,19),
            operationId,actorSessionRef:context.actorRef,
          },
        )
      })
      return reply.send({ data:publicSharedCart(cart) })
    }),
  )

  app.delete<{ Params:{ productId:string } }>('/guest/shared-cart/lines/:productId',async (request,reply) => (
    handleRoute(reply,async () => {
      const context=await requireTableContext(options,request,'guest.order.create')
      const input=readSharedCartClear(request.body)
      const operationId=readIdempotencyKey(request)
      await recordSharedCartWriteAttempt(options,context,operationId,'remove')
      const cart=await options.transactions.run(context.scope,async (transaction) => {
        if (!await lockBoundGuestTablePosition(transaction,context)) throw new GuestAuthenticationRequiredError()
        await requireGuestCartProtocol(transaction,context.tableSessionId,2)
        return new GuestSharedCartRepository(transaction, context.customerId).removeLine(
          context.tableSessionId,createSharedCartPublicId(),{
            ...input,productId:readUuid(request.params.productId,'productId'),operationId,
            actorSessionRef:context.actorRef,
          },
        )
      })
      return reply.send({ data:publicSharedCart(cart) })
    })
  ))

  app.post('/guest/shared-cart/clear', async (request, reply) => handleRoute(reply, async () => {
    const context = await requireTableContext(options, request, 'guest.order.create')
    const input = readSharedCartClear(request.body)
    const operationId = readIdempotencyKey(request)
    await recordSharedCartWriteAttempt(options,context,operationId,'clear')
    const cart = await options.transactions.run(context.scope, async (transaction) => {
      if (!await lockBoundGuestTablePosition(transaction, context)) throw new GuestAuthenticationRequiredError()
      await requireGuestCartProtocol(transaction, context.tableSessionId, 2)
      return new GuestSharedCartRepository(transaction, context.customerId).clear(context.tableSessionId, createSharedCartPublicId(), {
        ...input,
        operationId,
        actorSessionRef: context.actorRef,
      })
    })
    return reply.send({ data: publicSharedCart(cart) })
  }))

  app.post('/guest/shared-cart/upgrade-opportunity',async(request,reply)=>handleRoute(reply,async()=>{
    let preparationReason='unreported'
    let opportunity = null
    try {
      const context=await requireTableContext(options,request,'guest.order.create','optional-upgrade')
      const body=readStrictObject(request.body,'升级推荐请求',['expectedGeneration','expectedVersion','occasion','alcoholPreference','selections'])
      const expectedGeneration=readInteger(body.expectedGeneration,'expectedGeneration',1,2_147_483_647),expectedVersion=readInteger(body.expectedVersion,'expectedVersion',0,2_147_483_647)
      const occasion=readOptionalString(body.occasion,'occasion',120)??null,alcoholPreference=readOptionalString(body.alcoholPreference,'alcoholPreference',120)??null
      const rawSelections=body.selections??[]
      if(!Array.isArray(rawSelections)||rawSelections.length>10)throw new GuestApiRequestError('COUPON_SELECTION_INVALID','最多选择10份券权益')
      const selections=rawSelections.map(raw=>{const value=readStrictObject(raw,'用券份次',['benefitId','portionId']);return{benefitId:readUuid(value.benefitId,'benefitId'),portionId:readUuid(value.portionId,'portionId')}})
      const requestKey=readIdempotencyKey(request)
      opportunity=await options.transactions.run(context.scope,async tx=>{
        await tx.query("SET LOCAL lock_timeout='150ms'")
        await tx.query("SET LOCAL statement_timeout='500ms'")
        const authorizePosition = async () => {
          if (!await lockBoundGuestTablePosition(tx,context)) throw new GuestAuthenticationRequiredError()
        }
        return new CheckoutUpgradeCandidateRepository(tx,reason=>{preparationReason=reason},authorizePosition).prepare({customerId:context.customerId,tableSessionId:context.tableSessionId,expectedGeneration,expectedVersion,occasion,alcoholPreference,selections,requestKey})
      })
    } catch (error) {
      // Both guest authentication and candidate evaluation can contend with checkout.
      // Their transactions have rolled back. No guest data or write is returned.
      if (!(error instanceof Error) || !('code' in error) || error.code !== '55P03') throw error
      preparationReason='lock_timeout'
    }
    try{request.log.info({event:'checkout_upgrade_preparation',reason:preparationReason},'Checkout upgrade preparation decision')}catch{/* Logging is not a checkout dependency. */}
    reply.header('cache-control','no-store')
    return{data:opportunity}
  }))

  app.post<{Params:{opportunityId:string}}>('/guest/shared-cart/upgrade-opportunity/:opportunityId',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await requireTableContext(options,request,'guest.order.create'),id=readUuid(request.params.opportunityId,'opportunityId')
    const body=readStrictObject(request.body,'升级决定',['action','variantId'])
    if(body.action!=='accept'&&body.action!=='decline')throw new GuestApiRequestError('UPGRADE_ACTION_INVALID','请明确接受升级或保留原订单')
    const action=body.action
    const variantId=body.variantId===undefined?undefined:readUuid(body.variantId,'variantId')
    if(action==='decline'&&variantId)throw new GuestApiRequestError('UPGRADE_ACTION_INVALID','保留原单无需选择升级菜品')
    try{
      const result=await options.transactions.run(context.scope,async tx=>{
        await tx.query("SET LOCAL lock_timeout='150ms'")
        await tx.query("SET LOCAL statement_timeout='1500ms'")
        if(!await lockBoundGuestTablePosition(tx,context))throw new GuestAuthenticationRequiredError()
        const repository=new CheckoutUpgradeOpportunityRepository(tx)
        if(action==='decline')return{opportunity:await repository.decline(id,context.customerId,context.tableSessionId),cart:null,replayed:false}
        return repository.accept(id,{customerId:context.customerId,tableSessionId:context.tableSessionId,actorSessionRef:context.actorRef,...(variantId?{variantId}:{})})
      })
      reply.header('cache-control','no-store')
      return{data:{opportunity:result.opportunity,cart:result.cart?publicSharedCart(result.cart):null,replayed:result.replayed}}
    }catch(error){
      if(error instanceof CheckoutCartPricingError)throw new GuestApiRequestError('CHECKOUT_UPGRADE_RECONFIRM_REQUIRED',error.message,409)
      throw error
    }
  }))

  app.get('/guest/shared-cart/points',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await requireTableContext(options,request,'guest.order.create')
    const data=await options.transactions.run(context.scope,async tx=>{
      if(!await lockBoundGuestTablePosition(tx,context))throw new GuestAuthenticationRequiredError()
      const query = readStrictObject(request.query, '积分额度', ['generation', 'version','view'])
      const preview = query.view === 'checkout'
      if (preview && !await hasCheckoutTicket(tx,context.customerId)) return {ticketCheckout:false}
      const policy = await new CheckoutPointsRepository(tx).available(context.customerId)
      if (query.generation === undefined && query.version === undefined) return policy
      const expectedGeneration = readInteger(Number(query.generation), 'generation', 1, 2_147_483_647)
      const expectedVersion = readInteger(Number(query.version), 'version', 0, 2_147_483_647)
      const cart = await new GuestSharedCartRepository(tx, context.customerId).readOpen(context.tableSessionId, createSharedCartPublicId())
      const standard = await quoteCheckoutCart(new OrderRepository(tx, context.customerId), cart, {
        expectedGeneration, expectedVersion, channel: 'guest_qr',
        policy: { ...DEFAULT_STACKING_POLICY, allowPoints: true, allowBundlePrice: true, allowCheckoutUpgrade: true },
        effects: [],
      })
      return { ...policy, ...(preview ? {ticketCheckout:true,standardMinor:standard.price.subtotalMinor} : {}),
        maximumPoints: Math.min(policy.availablePoints, Math.floor(standard.price.subtotalMinor / policy.minorPerPoint)) }
    })
    reply.header('cache-control','no-store');return{data}
  }))
  app.get('/guest/shared-cart/assisted-points',async(request,reply)=>handleRoute(reply,async()=>{
    const ctx=await requireTableContext(options,request,'guest.order.create')
    const previous=(request.query as {previousId?:string}).previousId
    const previousId=previous===undefined ? null : readUuid(previous,'previousId')
    const result=await options.transactions.run(ctx.scope,async tx=>{
      if(!await lockBoundGuestTablePosition(tx,ctx))throw new GuestAuthenticationRequiredError()
      const data=await readAssistedPoints(tx,ctx.tableSessionId,ctx.customerId)
      if(data || !previousId)return {data}
      return {data,previousAdopted:await isCurrentAdoptedProposal(tx,ctx.tableSessionId,ctx.customerId,previousId)}
    })
    return reply.header('cache-control','no-store').send(result)
  }))
  app.post('/guest/shared-cart/assisted-points',async(request,reply)=>handleRoute(reply,async()=>{
    const ctx=await requireTableContext(options,request,'guest.order.create')
    const body=readStrictObject(request.body,'本人确认',['id']),id=readUuid(body.id,'id')
    const execution=await options.commandExecutor.execute<JsonObject>({scope:ctx.scope,operationScope:'guest.assisted_points.adopt',
      idempotencyKey:readIdempotencyKey(request),requestFingerprint:JSON.stringify({id,customer:ctx.customerId,session:ctx.tableSessionId}),
      retainReceipt:true,resultCodec:{encode:v=>v,decode:v=>v as JsonObject}},async tx=>{
      if(!await lockBoundGuestTablePosition(tx,ctx))throw new GuestAuthenticationRequiredError()
      const adopted=await adoptAssistedPoints(tx,ctx,id)
      return {result:{cart:publicSharedCart(adopted.cart) as JsonObject,notes:adopted.notes,quote:adopted.quote},
        auditEvents:[{actor:guestActor(ctx),action:'order.assisted_points.adopted',objectType:'assisted_points_proposal',objectId:id,
          businessDate:ctx.businessDate,afterData:{points:adopted.quote.pointsUsed}}],outboxMessages:[]}
    },async tx=>{if(!await lockBoundGuestTablePosition(tx,ctx))throw new GuestAuthenticationRequiredError()})
    return reply.send({data:execution.value,meta:{replayed:execution.replayed}})
  }))
  app.post('/guest/shared-cart/points-quote',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await requireTableContext(options,request,'guest.order.create')
    const body=readStrictObject(request.body,'积分报价',['expectedGeneration','expectedVersion','points'])
    const requestKey=readIdempotencyKey(request),points=readInteger(body.points,'points',1,2_000_000_000)
    const expectedGeneration=readInteger(body.expectedGeneration,'expectedGeneration',1,2_147_483_647),expectedVersion=readInteger(body.expectedVersion,'expectedVersion',0,2_147_483_647)
    await recordSharedCartWriteAttempt(options,context,requestKey,'checkout')
    const q=await options.transactions.run(context.scope,async tx=>{
      if(!await lockBoundGuestTablePosition(tx,context))throw new GuestAuthenticationRequiredError()
      return new CheckoutCouponQuoteRepository(tx).prepare({customerId:context.customerId,tableSessionId:context.tableSessionId,expectedGeneration,expectedVersion,selections:[],points,requestKey})
    })
    reply.header('cache-control','no-store')
    return{data:{id:q.id,generation:q.generation,version:q.version,current:q.current,expiresAt:q.expiresAt,pointsUsed:q.pointsUsed,subtotalMinor:q.subtotalMinor,discountMinor:q.discountMinor,payableMinor:q.payableMinor,currency:q.currency}}
  }))
  app.post('/guest/shared-cart/points-settlement',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await requireTableContext(options,request,'guest.order.create'),input=readSharedCartCheckout(request.body)
    if(!input.couponQuoteId)throw new CheckoutCartPricingError('请先确认积分抵扣报价')
    if(!options.commerce.submitOrderInTransaction)throw new Error('Shared cart checkout service is unavailable')
    const submit=options.commerce.submitOrderInTransaction.bind(options.commerce),idempotencyKey=readIdempotencyKey(request)
    await recordSharedCartWriteAttempt(options,context,idempotencyKey,'checkout')
    const execution=await options.commandExecutor.execute<JsonObject>({scope:context.scope,operationScope:'guest.shared-cart.points-settlement',idempotencyKey,
      requestFingerprint:stableJson({customerId:context.customerId,tableSessionId:context.tableSessionId,...input}),resultCodec:{encode:value=>value,decode:value=>jsonObject(value)}},async tx=>{
      await new ChannelDistributionRepository(tx).lockIdentity('shared')
      if(!await lockBoundGuestCheckoutPosition(tx,context))throw new GuestAuthenticationRequiredError()
      await requireGuestCartProtocol(tx,context.tableSessionId,2)
      const quote=await findCheckoutPriceQuote(tx,context,input.couponQuoteId!)
      if(!quote.current||quote.pointsUsed<1||quote.payableMinor!==0||quote.tableSessionId!==context.tableSessionId||quote.generation!==input.expectedGeneration||quote.version!==input.expectedVersion)throw new CheckoutCartPricingError('全积分报价已失效，请重新核对购物车')
      const carts=new GuestSharedCartRepository(tx,context.customerId)
      const cart=await carts.beginCheckout(context.tableSessionId,createSharedCartPublicId(),{expectedGeneration:input.expectedGeneration,expectedVersion:input.expectedVersion,operationId:idempotencyKey,actorSessionRef:context.actorRef})
      const order=await submit(tx,{scope:context.scope,actor:guestActor(context),businessDate:context.businessDate,idempotencyKey:`points-order-${createHash('sha256').update(idempotencyKey).digest('hex').slice(0,48)}`,publicId:createPublicId('order',`${context.scope.storeId}:${idempotencyKey}`),tableSessionId:context.tableSessionId,channel:'guest_qr',settlementMode:'immediate_payment',lines:checkoutLinesWithNotes(cart.lines,input.lineNotes,true),pricingAuthorization:{sourceType:'checkout_quote',sourceId:quote.id},note:input.note,createdByCustomerId:context.customerId,confirmedDuplicateOrderPublicId:input.confirmedDuplicateOrderId,checkoutUpgradeOfferPublicId:input.checkoutUpgradeOfferPublicId,...(input.recommendationPublicId===null?{}:{recommendationAttribution:{recommendationPublicId:input.recommendationPublicId,selectedProductId:input.selectedRecommendationProductId!}})})
      const changed=await tx.query("UPDATE mbox.orders SET payment_status='paid' WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND mbox.order_fully_settled_by_points($1,$2,$3)",[context.scope.tenantId,context.scope.storeId,order.result.order.id])
      if(changed.rowCount!==1)throw new CheckoutCartPricingError('积分扣减尚未确认，未完成结账')
      const activation=await new PaymentFulfillmentRepository(tx).activatePaidOrder(order.result.order.id)
      if(!activation.activated)throw new CheckoutCartPricingError('全积分订单未进入出品，请核对原订单')
      const transition=await carts.completeCheckout(cart,{orderId:order.result.order.id,expectedVersion:input.expectedVersion,operationId:idempotencyKey,actorSessionRef:context.actorRef,nextCartPublicId:createSharedCartPublicId()})
      const data:JsonObject={order:{publicId:order.result.order.publicId,status:order.result.order.status,paymentStatus:'paid'},payment:null,pointsSettlement:true,pointsUsed:quote.pointsUsed,settlement:{subtotalAmountMinor:quote.subtotalMinor,discountAmountMinor:quote.discountMinor,payableAmountMinor:0,currency:quote.currency},sharedCart:publicSharedCart(transition.nextCart) as JsonObject}
      const payload={orderId:order.result.order.id,settlementKind:'points',pointsUsed:quote.pointsUsed,inventoryMovementCount:activation.inventoryConsumptions.length,kdsTaskCount:activation.kdsTasks.length}
      return{result:data,auditEvents:[...order.auditEvents,{actor:guestActor(context),action:'order.points_settled',objectType:'order',objectId:order.result.order.id,businessDate:context.businessDate,afterData:payload}],outboxMessages:[...order.outboxMessages,{businessEventKey:`points-settlement:${order.result.order.id}`,aggregateType:'order',aggregateId:order.result.order.id,aggregateVersion:2,eventType:'order.fulfillment_activated_after_payment.v1',payload},{aggregateType:'guest_shared_cart',aggregateId:cart.id,aggregateVersion:transition.submittedCart.version,eventType:'guest.shared_cart.submitted.v1',payload:publicSharedCart(transition.submittedCart) as JsonObject}]}
    })
    const cart=await options.transactions.run(context.scope,tx=>new GuestSharedCartRepository(tx,context.customerId).readOpen(context.tableSessionId,createSharedCartPublicId()))
    reply.header('cache-control','no-store')
    return reply.code(execution.replayed?200:201).send({data:{...execution.value,sharedCart:publicSharedCart(cart)},meta:{replayed:execution.replayed}})
  }))

  app.post('/guest/shared-cart/channel-settlement',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await requireTableContext(options,request,'guest.order.create'),input=readSharedCartCheckout(request.body)
    if(!input.couponQuoteId)throw new CheckoutCartPricingError('请先确认渠道优惠抵扣报价')
    if(!options.commerce.submitOrderInTransaction)throw new Error('Shared cart checkout service is unavailable')
    const submit=options.commerce.submitOrderInTransaction.bind(options.commerce),idempotencyKey=readIdempotencyKey(request)
    await recordSharedCartWriteAttempt(options,context,idempotencyKey,'checkout')
    const execution=await options.commandExecutor.execute<JsonObject>({scope:context.scope,operationScope:'guest.shared-cart.channel-settlement',idempotencyKey,retainReceipt:true,rejectExpiredReceipt:true,authorizeReplay:async tx=>{await new ChannelDistributionRepository(tx).lockIdentity('shared');if(!await lockBoundGuestCheckoutPosition(tx,context))throw new GuestAuthenticationRequiredError()},
      requestFingerprint:stableJson({customerId:context.customerId,tableSessionId:context.tableSessionId,...input}),resultCodec:{encode:value=>value,decode:value=>jsonObject(value)}},async tx=>{
      await new ChannelDistributionRepository(tx).lockIdentity('shared')
      if(!await lockBoundGuestCheckoutPosition(tx,context))throw new GuestAuthenticationRequiredError()
      await requireGuestCartProtocol(tx,context.tableSessionId,2)
      const quote=await findCheckoutPriceQuote(tx,context,input.couponQuoteId!)
      if(!quote.current||quote.sourceType!=='channel_quote'||quote.payableMinor!==0||quote.tableSessionId!==context.tableSessionId||quote.generation!==input.expectedGeneration||quote.version!==input.expectedVersion)throw new CheckoutCartPricingError('全额渠道优惠报价已失效，请重新核对购物车')
      const carts=new GuestSharedCartRepository(tx,context.customerId)
      const cart=await carts.beginCheckout(context.tableSessionId,createSharedCartPublicId(),{expectedGeneration:input.expectedGeneration,expectedVersion:input.expectedVersion,operationId:idempotencyKey,actorSessionRef:context.actorRef})
      const order=await submit(tx,{scope:context.scope,actor:guestActor(context),businessDate:context.businessDate,idempotencyKey:`channel-order-${createHash('sha256').update(idempotencyKey).digest('hex').slice(0,48)}`,publicId:createPublicId('order',`${context.scope.storeId}:${idempotencyKey}`),tableSessionId:context.tableSessionId,channel:'guest_qr',settlementMode:'immediate_payment',lines:checkoutLinesWithNotes(cart.lines,input.lineNotes,true),pricingAuthorization:{sourceType:'channel_quote',sourceId:quote.id},note:input.note,createdByCustomerId:context.customerId,confirmedDuplicateOrderPublicId:input.confirmedDuplicateOrderId,checkoutUpgradeOfferPublicId:input.checkoutUpgradeOfferPublicId,...(input.recommendationPublicId===null?{}:{recommendationAttribution:{recommendationPublicId:input.recommendationPublicId,selectedProductId:input.selectedRecommendationProductId!}})})
      const changed=await tx.query("UPDATE mbox.orders SET payment_status='paid' WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND mbox.order_fully_settled_by_channel($1,$2,$3)",[context.scope.tenantId,context.scope.storeId,order.result.order.id])
      if(changed.rowCount!==1)throw new CheckoutCartPricingError('渠道优惠扣减尚未确认，未完成结账')
      const activation=await new PaymentFulfillmentRepository(tx).activatePaidOrder(order.result.order.id)
      if(!activation.activated&&!activation.financialAttributionEligible)throw new CheckoutCartPricingError('全额渠道优惠订单未进入出品，请核对原订单')
      const transition=await carts.completeCheckout(cart,{orderId:order.result.order.id,expectedVersion:input.expectedVersion,operationId:idempotencyKey,actorSessionRef:context.actorRef,nextCartPublicId:createSharedCartPublicId()})
      const data:JsonObject={order:{publicId:order.result.order.publicId,status:order.result.order.status,paymentStatus:'paid'},payment:null,channelSettlement:true,settlement:{subtotalAmountMinor:quote.subtotalMinor,discountAmountMinor:quote.discountMinor,payableAmountMinor:0,currency:quote.currency},sharedCart:publicSharedCart(transition.nextCart) as JsonObject}
      const payload={orderId:order.result.order.id,settlementKind:'channel_coupon',inventoryMovementCount:activation.inventoryConsumptions.length,kdsTaskCount:activation.kdsTasks.length}
      return{result:data,auditEvents:[...order.auditEvents,{actor:guestActor(context),action:'order.channel_settled',objectType:'order',objectId:order.result.order.id,businessDate:context.businessDate,afterData:payload}],outboxMessages:[...order.outboxMessages,{businessEventKey:`channel-settlement:${order.result.order.id}`,aggregateType:'order',aggregateId:order.result.order.id,aggregateVersion:2,eventType:'order.fulfillment_activated_after_payment.v1',payload},{aggregateType:'guest_shared_cart',aggregateId:cart.id,aggregateVersion:transition.submittedCart.version,eventType:'guest.shared_cart.submitted.v1',payload:publicSharedCart(transition.submittedCart) as JsonObject}]}
    })
    const cart=await options.transactions.run(context.scope,tx=>new GuestSharedCartRepository(tx,context.customerId).readOpen(context.tableSessionId,createSharedCartPublicId()))
    reply.header('cache-control','no-store')
    return reply.code(execution.replayed?200:201).send({data:{...execution.value,sharedCart:publicSharedCart(cart)},meta:{replayed:execution.replayed}})
  }))

  app.post('/guest/table-prepayment/revoke',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await requireTableContext(options,request,'guest.order.create'),body=readStrictObject(request.body,'撤销共享',['paymentId']),paymentId=readUuid(body.paymentId,'paymentId'),key=readIdempotencyKey(request)
    const result=await options.commandExecutor.execute<JsonObject>({scope:context.scope,operationScope:'guest.table-prepayment.revoke',idempotencyKey:key,requestFingerprint:stableJson({paymentId,customerId:context.customerId,sessionId:context.tableSessionId}),resultCodec:{encode:v=>v,decode:jsonObject}},async tx=>{
      const repo=new TablePrepaymentRepository(tx);await repo.lock(context.tableSessionId)
      if(!await lockBoundGuestCheckoutPosition(tx,context))throw new GuestAuthenticationRequiredError()
      const snapshot=await repo.revoke(context.tableSessionId,context.customerId,paymentId)
      return{result:JSON.parse(JSON.stringify(snapshot)),auditEvents:[{actor:guestActor(context),action:'table.prepayment_sharing_revoked',objectType:'payment',objectId:paymentId,businessDate:context.businessDate,afterData:{futureSharingAllowed:false,originalOrdersPreserved:true}}],outboxMessages:[]}
    });return reply.send({data:result.value})
  }))

  app.post('/guest/table-prepayment',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await requireTableContext(options,request,'guest.order.create')
    const body=readStrictObject(request.body,'预收款',['amountMinor','sharedTableConsent','expectedLocationVersion','expectedMinimumMinor','expectedGeneration','expectedVersion'])
    if(body.sharedTableConsent!=='v1')throw new TablePrepaymentError('TABLE_PREPAYMENT_CONSENT_REQUIRED','请确认预收款供本桌共同点单使用，余额按原付款退回，差额收费未启用')
    const amountMinor=readInteger(body.amountMinor,'amountMinor',1,100_000_000),key=readIdempotencyKey(request)
    const expectedLocationVersion=body.expectedLocationVersion===undefined?undefined:readInteger(body.expectedLocationVersion,'expectedLocationVersion',0,2_147_483_647)
    const expectedMinimumMinor=body.expectedMinimumMinor===undefined?undefined:readInteger(body.expectedMinimumMinor,'expectedMinimumMinor',0,100_000_000)
    const expectedGeneration=body.expectedGeneration===undefined?undefined:readInteger(body.expectedGeneration,'expectedGeneration',1,2_147_483_647)
    const expectedVersion=body.expectedVersion===undefined?undefined:readInteger(body.expectedVersion,'expectedVersion',0,2_147_483_647)
    const mode=await effectivePaymentMode(options,context.scope,request);assertGuestSelfPaymentMode(mode)
    options.onlinePayments.assertAvailable(mode==='simulation'?'simulation':'postar')
    const method=await guestCheckoutPaymentMethod(options,context,mode)
    const execution=await options.commandExecutor.execute<JsonObject>({scope:context.scope,operationScope:'guest.table-prepayment',idempotencyKey:key,retainReceipt:true,rejectExpiredReceipt:true,authorizeReplay:async tx=>{await new TablePrepaymentRepository(tx).lock(context.tableSessionId);if(!await lockBoundGuestCheckoutPosition(tx,context))throw new GuestAuthenticationRequiredError()},requestFingerprint:stableJson({customerId:context.customerId,tableSessionId:context.tableSessionId,amountMinor,consent:'v1',expectedLocationVersion,expectedMinimumMinor,expectedGeneration,expectedVersion}),resultCodec:{encode:v=>v,decode:jsonObject}},async tx=>{
      const session=await new TablePrepaymentRepository(tx).lock(context.tableSessionId)
      await new TablePrepaymentRepository(tx).assertCurrent(context.tableSessionId,expectedLocationVersion,expectedMinimumMinor)
      if(session.minimum_spend_mode!=='prepaid')throw new TablePrepaymentError('TABLE_PREPAYMENT_NOT_ENABLED','本桌未启用预收款，请按当前点单方式提交')
      if(!await lockBoundGuestCheckoutPosition(tx,context))throw new GuestAuthenticationRequiredError()
      const payment=await new PaymentRepository(tx).createForTablePrepayment({tableSessionId:context.tableSessionId,customerId:context.customerId,amountMinor,provider:mode==='simulation'?'simulation':'postar',method,publicId:createPublicId('payment',`${context.scope.storeId}:${key}`)})
      if(expectedGeneration!==undefined&&expectedVersion!==undefined&&['created','pending'].includes(payment.status)){
        const cart=await new GuestSharedCartRepository(tx,context.customerId).readOpen(context.tableSessionId,createSharedCartPublicId())
        if(cart.generation!==expectedGeneration||cart.version!==expectedVersion)throw new TablePrepaymentError('TABLE_CREDIT_CHANGED','购物车已变化，请重新核对补款')
        await new TablePrepaymentRepository(tx).holdCartBalance(context.tableSessionId,cart,payment.id)
      }
      return {result:{paymentId:payment.id},auditEvents:[{actor:guestActor(context),action:'table.prepayment_requested',objectType:'payment',objectId:payment.id,businessDate:context.businessDate,afterData:{amountMinor:payment.amountMinor,sharedTableConsent:'v1',differenceChargingEnabled:false}}],outboxMessages:[]}
    })
    const stored=await options.transactions.run(context.scope,tx=>new PaymentProviderActionRepository(tx,options.paymentActionSecret).resolvePaymentContext(String(execution.value.paymentId),guestPaymentPrincipal(context),{lock:false}))
    const action=await createGuestProviderAction(options,context,paymentFromContext(stored),stored.publicId,request.ip,mode)
    return reply.send({data:action,meta:{replayed:execution.replayed}})
  }))

  app.post('/guest/shared-cart/prepayment-settlement',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await requireTableContext(options,request,'guest.order.create'),input=readSharedCartCheckout(request.body)
    if(!options.commerce.submitOrderInTransaction)throw new Error('Shared cart checkout service is unavailable')
    const submit=options.commerce.submitOrderInTransaction.bind(options.commerce),idempotencyKey=readIdempotencyKey(request)
    await recordSharedCartWriteAttempt(options,context,idempotencyKey,'checkout')
    const execution=await options.commandExecutor.execute<JsonObject>({scope:context.scope,operationScope:'guest.shared-cart.prepayment-settlement',idempotencyKey,retainReceipt:true,rejectExpiredReceipt:true,authorizeReplay:async tx=>{await new TablePrepaymentRepository(tx).lock(context.tableSessionId);if(!await lockBoundGuestCheckoutPosition(tx,context))throw new GuestAuthenticationRequiredError()},
      requestFingerprint:stableJson({customerId:context.customerId,tableSessionId:context.tableSessionId,...input}),resultCodec:{encode:value=>value,decode:value=>jsonObject(value)}},async tx=>{
      const source=input.couponQuoteId ? await lockCheckoutPriceSource(tx,input.couponQuoteId) : null
      const prepayment=new TablePrepaymentRepository(tx);await prepayment.lock(context.tableSessionId)
      await prepayment.assertCurrent(context.tableSessionId,input.expectedLocationVersion,input.expectedMinimumMinor)
      if(!await lockBoundGuestCheckoutPosition(tx,context))throw new GuestAuthenticationRequiredError()
      await requireGuestCartProtocol(tx,context.tableSessionId,2)
      const quote=input.couponQuoteId && source ? await findCheckoutPriceQuote(tx,context,input.couponQuoteId,source) : null
      if(quote&&(!quote.current||quote.tableSessionId!==context.tableSessionId||quote.generation!==input.expectedGeneration||quote.version!==input.expectedVersion))throw new CheckoutCartPricingError('优惠报价已失效，请重新确认')
      const carts=new GuestSharedCartRepository(tx,context.customerId)
      const cart=await carts.beginCheckout(context.tableSessionId,createSharedCartPublicId(),{expectedGeneration:input.expectedGeneration,expectedVersion:input.expectedVersion,operationId:idempotencyKey,actorSessionRef:context.actorRef})
      const order=await submit(tx,{scope:context.scope,actor:guestActor(context),businessDate:context.businessDate,idempotencyKey:`prepaid-order-${createHash('sha256').update(idempotencyKey).digest('hex').slice(0,48)}`,publicId:createPublicId('order',`${context.scope.storeId}:${idempotencyKey}`),tableSessionId:context.tableSessionId,channel:'guest_qr',prepaymentSettlement:true,settlementMode:'immediate_payment',lines:checkoutLinesWithNotes(cart.lines,input.lineNotes,Boolean(quote)),...(quote?{pricingAuthorization:{sourceType:quote.sourceType,sourceId:quote.id}}:{}),note:input.note,createdByCustomerId:context.customerId,confirmedDuplicateOrderPublicId:input.confirmedDuplicateOrderId,checkoutUpgradeOfferPublicId:input.checkoutUpgradeOfferPublicId,...(input.recommendationPublicId===null?{}:{recommendationAttribution:{recommendationPublicId:input.recommendationPublicId,selectedProductId:input.selectedRecommendationProductId!}})})
      const allocated=await prepayment.allocate(context.tableSessionId,order.result.order.id)
      const activation=await new PaymentFulfillmentRepository(tx).activatePaidOrder(order.result.order.id,{...(allocated.paymentIds[0]?{paymentId:allocated.paymentIds[0]}:{}),metadata:{settlementKind:'table_prepayment'}})
      if(!activation.activated&&!(quote?.sourceType==='channel_quote'&&quote.payableMinor===0&&activation.financialAttributionEligible))throw new CheckoutCartPricingError('订单尚未进入出品，请核对原订单')
      if(allocated.paymentIds[0]){
        await new RecommendationFinancialAttributionRepository(tx).recordPaidForOrder({paymentId:allocated.paymentIds[0],orderId:order.result.order.id,actorRef:context.actorRef})
        await new LoyaltyAccrualRepository(tx).recordPaidOrder({paymentId:allocated.paymentIds[0],orderId:order.result.order.id,occurredAt:new Date().toISOString()})
      }
      const transition=await carts.completeCheckout(cart,{orderId:order.result.order.id,expectedVersion:input.expectedVersion,operationId:idempotencyKey,actorSessionRef:context.actorRef,nextCartPublicId:createSharedCartPublicId()})
      const data:JsonObject={cart:{itemCount:cart.lines.reduce((sum,line)=>sum+line.quantity,0),lineCount:cart.lines.length,items:order.result.order.items.filter(item=>item.billable).map(item=>({productId:item.productId,name:publicString(item.productSnapshot.name)??'',quantity:item.quantity,unitAmountMinor:item.unitPriceMinor,totalAmountMinor:item.totalAmountMinor,currency:item.currency,note:item.note}))},order:{publicId:order.result.order.publicId,status:order.result.order.status,paymentStatus:'paid',note:input.note,attentionRequired:Boolean(input.note?.trim())||order.result.order.items.some(item=>Boolean(item.note?.trim())),kdsNotice:null},payment:null,prepaymentSettlement:true,settlement:{subtotalAmountMinor:order.result.order.subtotalAmountMinor,discountAmountMinor:order.result.order.discountAmountMinor,payableAmountMinor:allocated.amountMinor,currency:'CNY'},sharedCart:publicSharedCart(transition.nextCart) as JsonObject}
      const payload={orderId:order.result.order.id,settlementKind:'table_prepayment',amountMinor:allocated.amountMinor,paymentIds:allocated.paymentIds,inventoryMovementCount:activation.inventoryConsumptions.length,kdsTaskCount:activation.kdsTasks.length}
      return{result:data,auditEvents:[...order.auditEvents,{actor:guestActor(context),action:'order.prepayment_settled',objectType:'order',objectId:order.result.order.id,businessDate:context.businessDate,afterData:payload}],outboxMessages:[...order.outboxMessages,{businessEventKey:`prepayment-settlement:${order.result.order.id}`,aggregateType:'order',aggregateId:order.result.order.id,aggregateVersion:2,eventType:'order.fulfillment_activated_after_payment.v1',payload},{aggregateType:'guest_shared_cart',aggregateId:cart.id,aggregateVersion:transition.submittedCart.version,eventType:'guest.shared_cart.submitted.v1',payload:publicSharedCart(transition.submittedCart) as JsonObject}]}

    })
    const cart=await options.transactions.run(context.scope,tx=>new GuestSharedCartRepository(tx,context.customerId).readOpen(context.tableSessionId,createSharedCartPublicId()))
    reply.header('cache-control','no-store')
    return reply.code(execution.replayed?200:201).send({data:{...execution.value,sharedCart:publicSharedCart(cart)},meta:{replayed:execution.replayed}})
  }))

  app.post('/guest/shared-cart/channel-quote',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await requireTableContext(options,request,'guest.order.create')
    const body=readStrictObject(request.body,'渠道报价',['expectedGeneration','expectedVersion','lineNotes'])
    const generation=readInteger(body.expectedGeneration,'expectedGeneration',1,2_147_483_647),version=readInteger(body.expectedVersion,'expectedVersion',0,2_147_483_647)
    const notes=readCheckoutLineNotes(body.lineNotes)
    const data=await options.transactions.run(context.scope,async tx=>{
      await new ChannelDistributionRepository(tx).lockIdentity('shared')
      if(!await lockBoundGuestCheckoutPosition(tx,context))throw new GuestAuthenticationRequiredError()
      const cart=await new GuestSharedCartRepository(tx,context.customerId).readOpen(context.tableSessionId,createSharedCartPublicId())
      if(cart.generation!==generation||cart.version!==version)throw new CheckoutCartPricingError('购物车已变化，请刷新后重新报价')
      const q=await new ChannelPricingRepository(tx).prepare({tableSessionId:context.tableSessionId,customerId:context.customerId,actorRef:context.actorRef,channel:'guest_qr',cart:{id:cart.id,generation,version},lines:checkoutLinesWithNotes(cart.lines,notes,true)})
      return{id:q.id,sourceType:'channel_quote',generation,version,current:true,expiresAt:q.expiresAt,pointsUsed:0,subtotalMinor:q.subtotalMinor,discountMinor:q.discountMinor,payableMinor:q.payableMinor,currency:q.currency}
    })
    reply.header('cache-control','no-store');return{data}
  }))

  app.post('/guest/shared-cart/coupon-availability', async (request, reply) => handleRoute(reply, async () => {
    const context = await requireTableContext(options, request, 'guest.order.create')
    const body = readStrictObject(request.body, '本单优惠券', ['expectedGeneration', 'expectedVersion', 'candidates'])
    const expectedGeneration = readInteger(body.expectedGeneration, 'expectedGeneration', 1, 2_147_483_647)
    const expectedVersion = readInteger(body.expectedVersion, 'expectedVersion', 0, 2_147_483_647)
    if (!Array.isArray(body.candidates) || body.candidates.length > 8) throw new GuestApiRequestError('COUPON_SELECTION_INVALID', '请重新查看优惠券')
    const candidates = body.candidates.map(value => {
      const pair = readStrictObject(value, '优惠券', ['benefitId','portionId'])
      return {benefitId:readUuid(pair.benefitId,'benefitId'),portionId:readUuid(pair.portionId,'portionId')}
    })
    const data = await options.transactions.run(context.scope, async tx => {
      if (!await lockBoundGuestTablePosition(tx, context)) throw new GuestAuthenticationRequiredError()
      const cart = await new GuestSharedCartRepository(tx, context.customerId).findCurrentOpen(context.tableSessionId)
      if (!cart || cart.guestWritesFrozen || cart.generation !== expectedGeneration || cart.version !== expectedVersion) throw new CheckoutCartPricingError('订单已变化，请重新查看优惠券')
      const bound = await tx.query<{present:boolean}>(`SELECT EXISTS(
        SELECT 1 FROM mbox.channel_visit_tables t
        JOIN mbox.channel_visits v ON (v.tenant_id,v.store_id,v.id)=(t.tenant_id,t.store_id,t.visit_id)
        JOIN mbox.channel_activations a ON (a.tenant_id,a.store_id,a.visit_id)=(v.tenant_id,v.store_id,v.id)
        JOIN mbox.channel_claims c ON (c.tenant_id,c.store_id,c.id)=(a.tenant_id,a.store_id,a.claim_id)
        WHERE t.tenant_id=$1 AND t.store_id=$2 AND t.table_session_id=$3 AND t.detached_at IS NULL
          AND v.closed_at IS NULL AND a.status IN ('active','fulfilled') AND NOT c.voided
      ) AS present`, [context.scope.tenantId,context.scope.storeId,context.tableSessionId])
      const tableOffer = bound.rows[0]?.present === true
      const coupons = new CheckoutCouponRepository(tx)
      for (const candidate of candidates) {
        try {
          await coupons.quote({customerId:context.customerId,cart,expectedGeneration,expectedVersion,selections:[candidate],channel:'guest_qr'})
          return {available:true,tableOffer}
        } catch (error) {
          if (!(error instanceof CheckoutCartPricingError || error instanceof CouponCalendarError || error instanceof StackingPricingError || error instanceof BenefitUnavailableError || error instanceof BenefitOwnershipError || error instanceof PricingAuthorizationDeniedError)) throw error
        }
      }
      return {available:false,tableOffer}
    })
    reply.header('cache-control','no-store')
    return {data}
  }))
  app.post('/guest/shared-cart/coupon-quote',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await requireTableContext(options,request,'guest.order.create')
    const body=readStrictObject(request.body,'券报价请求',['expectedGeneration','expectedVersion','selections'])
    if(!Array.isArray(body.selections)||body.selections.length<1||body.selections.length>10)throw new GuestApiRequestError('COUPON_SELECTION_INVALID','请选择1至10份券权益')
    const selections=body.selections.map(raw=>{const selection=readStrictObject(raw,'用券份次',['benefitId','portionId']);return{benefitId:readUuid(selection.benefitId,'benefitId'),portionId:readUuid(selection.portionId,'portionId')}})
    const expectedGeneration=readInteger(body.expectedGeneration,'expectedGeneration',1,2_147_483_647),expectedVersion=readInteger(body.expectedVersion,'expectedVersion',0,2_147_483_647)
    const requestKey=readIdempotencyKey(request)
    await recordSharedCartWriteAttempt(options,context,requestKey,'checkout')
    const quote=await options.transactions.run(context.scope,async tx=>{
      if(!await lockBoundGuestTablePosition(tx,context))throw new GuestAuthenticationRequiredError()
      return new CheckoutCouponQuoteRepository(tx).prepare({customerId:context.customerId,tableSessionId:context.tableSessionId,expectedGeneration,expectedVersion,selections,requestKey})
    })
    reply.header('cache-control','no-store')
    return{data:{id:quote.id,generation:quote.generation,version:quote.version,current:quote.current,expiresAt:quote.expiresAt,currency:quote.currency,subtotalMinor:quote.subtotalMinor,discountMinor:quote.discountMinor,payableMinor:quote.payableMinor,couponsReserved:false,
      lines:quote.lines.map(line=>({portionId:line.portionId,productId:line.productId,benefitId:line.benefitId,standardMinor:line.standardMinor,discountMinor:line.discountMinor,payableMinor:line.standardMinor-line.discountMinor}))}}
  }))

  app.get('/guest/shared-cart/checkout-status', async (request, reply) => handleRoute(reply, async () => {
    reply.header('Cache-Control','private, no-store')
    const context = await requireTableContext(options, request, 'guest.session.read')
    const key = readIdempotencyKey(request)
    const publicId = createPublicId('order', `${context.scope.storeId}:${key}`)
    const order = await options.transactions.run(context.scope, async tx => {
      if (!await lockBoundGuestTablePosition(tx,context)) throw new GuestAuthenticationRequiredError()
      return (await tx.query<{publicId:string;paymentStatus:string;status:string}>(`
        SELECT public_id AS "publicId", payment_status AS "paymentStatus", status FROM mbox.orders
        WHERE tenant_id=$1 AND store_id=$2 AND table_session_id=$3 AND created_by_customer_id=$4
          AND public_id=$5 AND channel='guest_qr'
      `, [context.scope.tenantId,context.scope.storeId,context.tableSessionId,context.customerId,publicId])).rows[0] ?? null
    })
    return reply.send({data:{order}})
  }))

  app.post('/guest/shared-cart/checkout', {
    preSerialization: async (request, reply, payload) => {
      if (isRecord(payload)) {
        const error = isRecord(payload.error) ? payload.error : null
        const data = isRecord(payload.data) ? payload.data : null
        const payment = data && isRecord(data.payment) ? data.payment : null
        const action = payment && isRecord(payment.providerAction) ? payment.providerAction : null
        request.log.info({event:'guest_checkout_outcome', status:reply.statusCode,
          code:error?.code ?? action?.failureCode ?? action?.status ?? 'completed',
          replayed:isRecord(payload.meta) && payload.meta.replayed === true,
          durationMs:Math.round(reply.elapsedTime)}, 'Guest checkout outcome')
      }
      return payload
    },
  }, async (request, reply) => handleRoute(reply, async () => {
    const context = await requireTableContext(options, request, 'guest.order.create')
    const input = readSharedCartCheckout(request.body)
    const idempotencyKey = readIdempotencyKey(request)
    const requestFingerprint = stableJson({
        tableSessionId: context.tableSessionId,
        customerId: context.customerId,
        expectedGeneration: input.expectedGeneration,
        expectedVersion: input.expectedVersion,
        note: input.note,
        ...(input.lineNotes.length ? { lineNotes: input.lineNotes } : {}),
        confirmedDuplicateOrderId: input.confirmedDuplicateOrderId,
        checkoutUpgradeOfferPublicId: input.checkoutUpgradeOfferPublicId,
        recommendationPublicId: input.recommendationPublicId,
        selectedRecommendationProductId: input.selectedRecommendationProductId,
        ...(input.couponQuoteId?{couponQuoteId:input.couponQuoteId}:{}),
      })
    // A committed terminal checkout is a readback, even after new online sales
    // have been paused or the customer's payment identity has expired.
    const recovered = await recoverTerminalSharedCheckout(options, context, idempotencyKey, requestFingerprint)
    if (recovered) {
      const mode: GuestCheckoutPaymentMode = recovered.value.payment.provider === 'simulation' ? 'simulation'
        : String(request.headers['x-mbox-client-platform'] ?? '').toLowerCase() === 'alipay' ? 'alipay_jsapi' : 'wechat_jsapi'
      const action = resolvedPaymentAction(recovered.payment, recovered.value.order.order.publicId, mode)
      const response = checkoutResponse({value:recovered.value.order,replayed:true},
        {value:recovered.value.payment,replayed:true},mode,action)
      return reply.send({...response,data:{...response.data,sharedCart:publicSharedCart(recovered.value.cart)}})
    }
    const paymentMode = await effectivePaymentMode(options, context.scope, request)
    assertGuestSelfPaymentMode(paymentMode)
    options.onlinePayments.assertAvailable(paymentMode === 'simulation' ? 'simulation' : 'postar')
    await recordSharedCartWriteAttempt(options,context,idempotencyKey,'checkout')
    const paymentMethod = await guestCheckoutPaymentMethod(options, context, paymentMode)
    const paymentCommand = await guestPaymentCommand(
      context, idempotencyKey, createPublicId, paymentMode, paymentMethod,
    )
    if (!options.commerce.submitOrderInTransaction || !options.payments.initiateInTransaction) {
      throw new Error('Shared cart checkout service is unavailable')
    }
    const submitOrderInTransaction = options.commerce.submitOrderInTransaction.bind(options.commerce)
    const initiatePaymentInTransaction = options.payments.initiateInTransaction.bind(options.payments)
    const execution = await options.commandExecutor.execute({
      scope: context.scope,
      operationScope: 'guest.shared-cart.checkout',
      idempotencyKey,
      requestFingerprint,
      resultCodec: sharedCartCheckoutCodec,
    }, async (transaction) => {
      const source=input.couponQuoteId ? await lockCheckoutPriceSource(transaction,input.couponQuoteId) : null
      if (!await lockBoundGuestCheckoutPosition(transaction, context)) throw new GuestAuthenticationRequiredError()
      await requireGuestCartProtocol(transaction, context.tableSessionId, 2)
      if(input.couponQuoteId && source){
        const quote=await findCheckoutPriceQuote(transaction,context,input.couponQuoteId,source)
        if(!quote.current||quote.tableSessionId!==context.tableSessionId||quote.generation!==input.expectedGeneration||quote.version!==input.expectedVersion)throw new CheckoutCartPricingError('优惠报价已失效，请重新选择优惠或按原价提交')
      }
      const repository = new GuestSharedCartRepository(transaction, context.customerId)
      const cart = await repository.beginCheckout(context.tableSessionId, createSharedCartPublicId(), {
        expectedGeneration: input.expectedGeneration,
        expectedVersion: input.expectedVersion,
        operationId: idempotencyKey,
        actorSessionRef: context.actorRef,
        ...(input.couponQuoteId && source==='checkout_quote'?{couponQuoteId:input.couponQuoteId}:{}),
      })
      const checkoutLines = checkoutLinesWithNotes(cart.lines, input.lineNotes, Boolean(input.couponQuoteId))
      const orderOutcome = await submitOrderInTransaction(transaction, {
        scope: context.scope,
        actor: guestActor(context),
        businessDate: context.businessDate,
        idempotencyKey: `shared-cart-order-${createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 48)}`,
        tableSessionId: context.tableSessionId,
        publicId: createPublicId('order', `${context.scope.storeId}:${idempotencyKey}`),
        channel: 'guest_qr',
        settlementMode: 'immediate_payment',
        lines: checkoutLines,
        ...(input.couponQuoteId && source ? {pricingAuthorization:{sourceType:source,sourceId:input.couponQuoteId}}:{}),
        note: input.note,
        createdByCustomerId: context.customerId,
        confirmedDuplicateOrderPublicId: input.confirmedDuplicateOrderId,
        checkoutUpgradeOfferPublicId: input.checkoutUpgradeOfferPublicId,
        ...(input.recommendationPublicId === null ? {} : {
          recommendationAttribution: {
            recommendationPublicId: input.recommendationPublicId,
            selectedProductId: input.selectedRecommendationProductId!,
          },
        }),
      })
      const paymentOutcome = await initiatePaymentInTransaction(transaction, {
        ...paymentCommand,
        orderId: orderOutcome.result.order.id,
        requestFingerprint: stableJson({
          orderId: orderOutcome.result.order.id,
          publicId: paymentCommand.publicId,
          provider: paymentCommand.provider,
          method: paymentCommand.method,
          customerId: context.customerId,
          tableSessionId: context.tableSessionId,
        }),
      })
      const completedCart = await repository.completeCheckout(cart, {
        orderId: orderOutcome.result.order.id,
        expectedVersion: input.expectedVersion,
        operationId: idempotencyKey,
        actorSessionRef: context.actorRef,
        nextCartPublicId: createSharedCartPublicId(),
      })
      return combineSharedCartCheckoutOutcomes(completedCart, orderOutcome, paymentOutcome, context)
    })
    const providerAction = await createGuestProviderAction(
        options, context, execution.value.payment, execution.value.order.order.publicId, request.ip, paymentMode,
    )
    const response = checkoutResponse(
      { value: execution.value.order, replayed: execution.replayed },
      { value: execution.value.payment, replayed: execution.replayed },
      paymentMode,
      providerAction,
    )
    return reply.code(execution.replayed ? 200 : 201).send({
      ...response,
      data: { ...response.data, sharedCart: publicSharedCart(execution.value.cart) },
    })
  }))

  app.post('/guest/orders/payment-batch',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await requireTableContext(options,request,'guest.order.create')
    const body=request.body as {orderPublicIds?:unknown}|null
    if(!body||!Array.isArray(body.orderPublicIds)||body.orderPublicIds.length<1||body.orderPublicIds.length>100)throw new TypeError('请选择1至100笔本桌未结订单')
    const publicIds=body.orderPublicIds.map(value=>readPublicId(value,'订单号')).sort()
    if(new Set(publicIds).size!==publicIds.length)throw new TypeError('同一订单不能重复选择')
    const key=readIdempotencyKey(request)
    const recovered=await recoverGuestBatchPayment(options,context,key,publicIds)
    if(recovered && ['succeeded','partially_refunded','refunded','failed','closed'].includes(recovered.status)) {
      return reply.send({data:resolvedPaymentAction(new OnlinePaymentAlreadyResolvedError(
        recovered,recovered.status as NonNullable<OnlinePaymentAction['terminalPaymentStatus']>),publicIds[0]!,options.paymentMode),meta:{replayed:true}})
    }
    const mode=await effectivePaymentMode(options,context.scope,request)
    assertGuestSelfPaymentMode(mode)
    options.onlinePayments.assertAvailable(mode==='simulation'?'simulation':'postar')
    if(recovered) {
      const action=await createGuestProviderAction(options,context,paymentFromContext(recovered),publicIds[0]!,request.ip,mode)
      return reply.send({data:action,meta:{replayed:true}})
    }
    const orderIds=await options.transactions.run(context.scope,async tx=>{
      const visible=await loadGuestTableOrders(tx,context.tableSessionId,context.customerId)
      if(publicIds.some(id=>!visible.some(order=>order.publicId===id&&order.paymentAccess==='available'&&order.status!=='cancelled'&&order.payableAmountMinor>0)))throw new TypeError('所选订单已结清、已取消或不属于当前可查看桌账，请刷新后重选')
      return (await tx.query<{id:string}>(`SELECT id FROM mbox.orders WHERE tenant_id=$1 AND store_id=$2 AND table_session_id=$3 AND public_id=ANY($4::text[]) ORDER BY id`,[context.scope.tenantId,context.scope.storeId,context.tableSessionId,publicIds])).rows.map(row=>row.id)
    })
    const method=await guestCheckoutPaymentMethod(options,context,mode)
    const payment=await options.payments.initiate({scope:context.scope,actor:guestActor(context),businessDate:context.businessDate,idempotencyKey:key,
      requestFingerprint:stableJson({orderIds,method,customerId:context.customerId,tableSessionId:context.tableSessionId}),orderId:orderIds[0]!,orderIds,
      publicId:createPublicId('payment',`${context.scope.storeId}:${key}`),provider:mode==='simulation'?'simulation':'postar',method,principal:guestPaymentPrincipal(context),providerSnapshot:{channel:'guest_table_batch'}})
    const action=await createGuestProviderAction(options,context,payment.value,publicIds[0]!,request.ip,mode)
    return reply.send({data:action,meta:{replayed:payment.replayed}})
  }))

  app.post<{ Params: { orderPublicId: string } }>(
    '/guest/orders/:orderPublicId/payment',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await requireTableContext(options, request, 'guest.order.create')
      const paymentMode = await effectivePaymentMode(options, context.scope, request)
      assertGuestSelfPaymentMode(paymentMode)
      options.onlinePayments.assertAvailable(paymentMode === 'simulation' ? 'simulation' : 'postar')
      const orderPublicId = readPublicId(request.params.orderPublicId, 'orderPublicId')
      const resolved = await options.transactions.run(context.scope, async (transaction) => (
        new PaymentProviderActionRepository(transaction, options.paymentActionSecret)
          .resolveOrderForGuest(orderPublicId, guestPaymentPrincipal(context))
      ))
      let payment: CommandExecution<Payment>
      if (resolved.activePaymentId === null) {
        const method = await guestCheckoutPaymentMethod(options, context, paymentMode)
        const idempotencyKey = readIdempotencyKey(request)
        try {
          payment = await options.payments.initiate({
            scope: context.scope,
            actor: guestActor(context),
            businessDate: context.businessDate,
            idempotencyKey,
            requestFingerprint: stableJson({ orderId: resolved.orderId, method, customerId: context.customerId }),
            orderId: resolved.orderId,
            publicId: createPublicId('payment', `${context.scope.storeId}:${idempotencyKey}`),
            provider: paymentMode === 'simulation' ? 'simulation' : 'postar',
            method,
            principal: guestPaymentPrincipal(context),
            providerSnapshot: { channel: 'guest_table_order' },
          })
        } catch (error) {
          if (!(error instanceof OrderNotPayableError)) throw error
          const active = await options.onlinePayments.resolveActivePayment({
            scope: context.scope,
            orderId: resolved.orderId,
            principal: guestPaymentPrincipal(context),
          })
          if (active === null) throw error
          payment = { value: paymentFromContext(active), replayed: true }
        }
      } else {
        const value = await options.transactions.run(context.scope, async (transaction) => (
          new PaymentProviderActionRepository(transaction, options.paymentActionSecret)
            .resolvePaymentContext(resolved.activePaymentId!,guestPaymentPrincipal(context),{ lock:false })
        ))
        if (value.provider !== 'simulation' && value.method !== 'jsapi') {
          throw new OnlinePaymentUnavailableError(
            paymentMode === 'alipay_jsapi'
              ? '这笔订单的支付宝付款无法在小程序中打开，请刷新支付宝身份或呼叫员工协助核对'
              : '这笔订单的微信付款无法在小程序中打开，请刷新微信身份或呼叫员工协助核对',
          )
        }
        payment = { value: paymentFromContext(value), replayed: true }
      }
      const action = await createGuestProviderAction(
        options, context, payment.value, orderPublicId, request.ip, paymentMode,
      )
      return reply.send({ data: action, meta: { replayed: payment.replayed } })
    }),
  )

  // Legacy clients send this on page exit. Leaving the payment sheet must not void an order.
  app.post('/guest/orders/:orderPublicId/abandon-checkout', async (request, reply) => handleRoute(reply, async () => {
    await requireTableContext(options, request, 'guest.order.create')
    throw new GuestApiRequestError('ORDER_CONTACT_STORE', '如需取消已提交的订单，请联系工作人员。', 409)
  }))

  app.post('/guest/service-requests', async (request, reply) => handleRoute(reply, async () => {
    const context = await requireTableContext(options, request, 'guest.service.create')
    const input = readServiceRequest(request.body)
    const deviceFingerprint = options.resolveDeviceFingerprint(request)
    const idempotencyKey = readIdempotencyKey(request)
    const requestFingerprint = stableJson({ requestType: input.requestType, detail: input.detail, relatedOrderPublicId: input.relatedOrderPublicId })
    const receiptIdentity = { idempotencyKey, tableSessionId: context.tableSessionId, customerId: context.customerId,
      actorRef: context.actorRef, deviceFingerprint, requestFingerprint }
    const permanent = await options.transactions.run(context.scope, transaction => readGuestServiceReceipt(transaction, receiptIdentity, guestServiceResultCodec))
    if (permanent !== null) return reply.send({ data: serviceResponse(permanent), meta: { replayed: true } })
    let permanentReplayed = false
    const execution = await options.commandExecutor.execute({
      scope: context.scope,
      operationScope: 'guest.service.request',
      idempotencyKey,
      requestFingerprint,
      resultCodec: guestServiceResultCodec,
      retryCompletedAfter: (result) => result.status === 'rate_limited' ? result.retryAt : null,
    }, async (transaction) => {
      const accepted = await readGuestServiceReceipt(transaction, receiptIdentity, guestServiceResultCodec)
      if (accepted !== null) {
        permanentReplayed = true
        return { result: accepted, auditEvents: [], outboxMessages: [] }
      }
      const service = new GuestServiceRepository(transaction, {
        deviceLimitPerMinute: options.deviceServiceLimitPerMinute,
        tableLimitPerMinute: options.tableServiceLimitPerMinute,
        createPublicId: () => createPublicId('service', `${context.tableSessionId}:${idempotencyKey}`),
      })
      const result = await service.request({
        tableSessionId: context.tableSessionId,
        customerId: context.customerId,
        actorRef: context.actorRef,
        deviceFingerprint,
        requestType: input.requestType,
        detail: input.detail,
        relatedOrderPublicId: input.relatedOrderPublicId,
      })
      const commandResult = toGuestServiceCommandResult(result, input.requestType)
      if (result.status !== 'rate_limited') await saveGuestServiceReceipt(transaction, receiptIdentity, commandResult, guestServiceResultCodec)
      const behaviorType = result.status === 'rate_limited'
        ? 'guest.service.rate_limited'
        : result.status === 'merged'
          ? 'guest.service.merged'
          : 'guest.service.requested'
      const behavior = await new GuestBehaviorRepository(transaction).record({
        tableSessionId: context.tableSessionId,
        customerId: context.customerId,
        behaviorType,
        behaviorCode: input.requestType,
        behaviorData: serviceBehaviorData(commandResult),
        actorRef: context.actorRef,
        deviceFingerprint,
      })
      return {
        result: commandResult,
        auditEvents: [{
          actor: guestActor(context),
          action: behaviorType,
          objectType: 'guest_behavior',
          objectId: behavior.id,
          businessDate: context.businessDate,
          afterData: serviceBehaviorData(commandResult),
          reason: input.requestType === 'complaint' ? '客人提交投诉或不满意反馈' : null,
        }],
        outboxMessages: [{
          businessEventKey: `guest-service:${behavior.id}`,
          aggregateType: 'guest_behavior',
          aggregateId: behavior.id,
          aggregateVersion: 1,
          eventType: `${behaviorType}.v1`,
          payload: {
            tableSessionId: context.tableSessionId,
            requestType: input.requestType,
            result: serviceBehaviorData(commandResult),
          },
        }],
      }
    })
    // A concurrent completion can make the transport executor replay directly.
    // Recheck its permanent identity before exposing that result to this caller.
    if (execution.replayed && execution.value.status !== 'rate_limited') {
      const accepted = await options.transactions.run(context.scope, transaction => readGuestServiceReceipt(transaction, receiptIdentity, guestServiceResultCodec))
      if (accepted === null) throw new GuestApiRequestError('GUEST_SERVICE_RECEIPT_REVIEW_REQUIRED', '原服务记录需由服务员核对，请勿重复提交。', 409)
    }
    const statusCode = execution.value.status === 'rate_limited'
      ? 429
      : execution.replayed || permanentReplayed || execution.value.status === 'merged' ? 200 : 201
    return reply.code(statusCode).send({
      data: serviceResponse(execution.value),
      meta: { replayed: execution.replayed || permanentReplayed },
    })
  }))

  app.get('/guest/service-requests', async (request, reply) => handleRoute(reply, async () => {
    const context = await requireTableContext(options, request, 'guest.session.read')
    const requests = await options.transactions.run(context.scope, async (transaction) => {
      if (!await lockBoundGuestTablePosition(transaction,context)) {
        throw new GuestAuthenticationRequiredError()
      }
      return new GuestServiceRepository(transaction).listOwned(context.tableSessionId, context.customerId)
    })
    return reply.send({
      data: requests,
      meta: { count: requests.length },
    })
  }))

  app.post<{ Params: { publicId: string } }>(
    '/guest/service-requests/:publicId/feedback',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await requireTableContext(options, request, 'guest.service.create')
      const publicId = readPublicId(request.params.publicId, 'publicId')
      const action = readServiceFeedback(request.body)
      const idempotencyKey = readIdempotencyKey(request)
      const execution = await options.commandExecutor.execute({
        scope: context.scope,
        operationScope: 'guest.service.feedback',
        idempotencyKey,
        requestFingerprint: stableJson({ publicId, action }),
        authorizeReplay: transaction => new GuestServiceRepository(transaction).assertFeedbackAccess({ ...context, publicId }),
        resultCodec: guestServiceFeedbackCodec,
      }, async (transaction) => {
        const result = await new GuestServiceRepository(transaction).feedback({
          tableSessionId: context.tableSessionId,
          customerId: context.customerId,
          actorRef: context.actorRef,
          publicId,
          action,
        })
        return {
          result,
          auditEvents: result.changed ? [{
            actor: guestActor(context),
            action: `guest.service.${action === 'confirm' ? 'confirmed' : 'escalated'}`,
            objectType: 'service_task',
            objectId: result.taskId,
            businessDate: context.businessDate,
            afterData: {
              publicId: result.publicId,
              action: result.action,
              taskStatus: result.taskStatus,
            },
          }] : [],
          outboxMessages: result.changed ? [{
            businessEventKey: `guest-service-feedback:${result.taskId}:${result.action}`,
            aggregateType: 'service_task',
            aggregateId: result.taskId,
            aggregateVersion: 1,
            eventType: `guest.service.${action === 'confirm' ? 'confirmed' : 'escalated'}.v1`,
            payload: {
              publicId: result.publicId,
              action: result.action,
              taskStatus: result.taskStatus,
            },
          }] : [],
        }
      })
      return reply.send({
        data: {
          publicId: execution.value.publicId,
          action: execution.value.action,
          taskStatus: execution.value.taskStatus,
          recorded: true,
          occurredAt: execution.value.occurredAt,
        },
        meta: { replayed: execution.replayed || !execution.value.changed },
      })
    }),
  )

  app.post('/guest/mood', async (request, reply) => handleRoute(reply, async () => {
    const context = await requireTableContext(options, request, 'guest.service.create')
    const mood = readMood(request.body)
    const deviceFingerprint = options.resolveDeviceFingerprint(request)
    const idempotencyKey = readIdempotencyKey(request)
    const execution = await options.commandExecutor.execute({
      scope: context.scope,
      operationScope: 'guest.mood.select',
      idempotencyKey,
      requestFingerprint: stableJson({ mood, customerId: context.customerId, tableSessionId: context.tableSessionId }),
      authorizeReplay: async transaction => {
        if (!await lockBoundGuestTablePosition(transaction, context)) throw new GuestAuthenticationRequiredError()
      },
      resultCodec: guestMoodResultCodec,
    }, async (transaction) => {
      const behavior = await new GuestBehaviorRepository(transaction).record({
        tableSessionId: context.tableSessionId,
        customerId: context.customerId,
        behaviorType: 'guest.mood.selected',
        behaviorCode: mood,
        behaviorData: { source: 'guest_table_page' },
        actorRef: context.actorRef,
        deviceFingerprint,
      })
      const result: GuestMoodCommandResult = { recorded: true, mood, occurredAt: behavior.occurredAt }
      return {
        result,
        auditEvents: [{
          actor: guestActor(context),
          action: 'guest.mood.selected',
          objectType: 'guest_behavior',
          objectId: behavior.id,
          businessDate: context.businessDate,
          afterData: { mood, createsServiceTask: false },
        }],
        outboxMessages: [{
          businessEventKey: `guest-mood:${behavior.id}`,
          aggregateType: 'guest_behavior',
          aggregateId: behavior.id,
          aggregateVersion: 1,
          eventType: 'guest.mood.selected.v1',
          payload: {
            tableSessionId: context.tableSessionId,
            customerId: context.customerId,
            mood,
            createsServiceTask: false,
          },
        }],
      }
    })
    return reply.code(execution.replayed ? 200 : 201).send({
      data: execution.value,
      meta: { replayed: execution.replayed, createsServiceTask: false },
    })
  }))
}

const verifiedGuestRequests = new WeakMap<FastifyRequest, GuestCommerceServiceApiOptions>()

async function requireTableContext(
  options: GuestCommerceServiceApiOptions,
  request: FastifyRequest,
  capability: string,
  purpose?: 'optional-upgrade',
): Promise<GuestRequestContext & { tableSessionId: string; businessDate: string }> {
  const context = await options.resolveGuestContext(request, purpose)
  requireGuestCapability(context, capability)
  if (context.sessionKind !== 'table' || context.tableSessionId === null || context.businessDate === null) {
    throw new GuestApiRequestError('TABLE_SESSION_REQUIRED', '请扫描已开台桌面的二维码后再继续', 409)
  }
  verifiedGuestRequests.set(request,options)
  return context as GuestRequestContext & { tableSessionId: string; businessDate: string }
}

class GuestCartProtocolVersionError extends Error {
  constructor(expectedVersion: 1 | 2) {
    super(expectedVersion === 2
      ? '本桌正在完成旧版点单，请在结台后更新小程序再继续点单'
      : '当前桌次已升级为共享购物车，请更新小程序后继续点单')
    this.name = 'GuestCartProtocolVersionError'
  }
}

async function requireGuestCartProtocol(
  transaction: ScopedTransaction,
  tableSessionId: string,
  expectedVersion: 1 | 2,
): Promise<void> {
  const result = await transaction.query<{ id: string }>(`
    SELECT id
    FROM mbox.table_sessions
    WHERE tenant_id=$1::uuid
      AND store_id=$2::uuid
      AND id=$3::uuid
      AND status='open'
      AND guest_cart_protocol_version=$4::smallint
    FOR KEY SHARE
  `, [transaction.scope.tenantId, transaction.scope.storeId, tableSessionId, expectedVersion])
  if (result.rows[0] === undefined) throw new GuestCartProtocolVersionError(expectedVersion)
}

const syncPageSize = 100
const maxSyncPages = 10
function menuSyncTokens(header: unknown, query: {limit:number;offset:number}): string[] | null {
  if (query.limit !== syncPageSize || query.offset !== 0 || typeof header !== 'string'
    || !/^[a-f0-9]{24}(,[a-f0-9]{24}){0,9}$/.test(header)) return null
  return header.split(',')
}
function menuDigest(items: ReturnType<typeof publicCatalogProduct>[]) {
  return createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0,24)
}
function menuChanges(rows: CatalogMenuRow[], tokens: string[]) {
  if (rows.length > maxSyncPages * syncPageSize) return {supported:false}
  const digests: string[] = [], changed: {index:number;items:ReturnType<typeof publicCatalogProduct>[]}[] = []
  for (let i = 0; i < rows.length || i === 0; i += syncPageSize) {
    const items = rows.slice(i, i + syncPageSize).map(publicCatalogProduct)
    const digest = menuDigest(items), index = digests.length
    digests.push(digest)
    if (tokens[index] !== digest) changed.push({index,items})
  }
  return {supported:true, digests, changed, count:rows.length}
}

export async function searchGuestCatalog(
  transaction: ScopedTransaction,
  tableSessionId: string | null,
  query: Readonly<{ search: string; categoryCode: string | null; limit: number; offset: number; productIds?: readonly string[]; includeSoldOut?: boolean; tableMenuOrder?: boolean }>,
  customerId: string | null = null,
): Promise<CatalogMenuRow[]> {
  // Staff preview requests the same table-menu order without binding a guest or occupying a table.
  const ranked = query.tableMenuOrder === true
  const pageOrder = `recommendation_rank, product.recommendation_priority DESC, guest_menu_position,
    bundle_rank, margin_rank DESC, product.category_code, product.name, product.id`
  const searchPattern = `%${escapeLike(query.search)}%`
  const result = await transaction.query<CatalogMenuRow>(`
    WITH menu_candidates AS MATERIALIZED (
      SELECT product.*, price.amount_minor AS standard_price, price.currency AS standard_currency,
        store.timezone AS store_timezone, COALESCE(current_session.guest_count, 2) AS menu_guest_count,
        COALESCE(current_session.guest_profile_snapshot, '{}'::jsonb) AS menu_guest_profile,
        menu_category.display_name AS category_name,
        menu_category.parent_code AS category_parent_code,
        parent_menu_category.display_name AS category_parent_name,
        menu_category.button_labels AS category_button_labels, parent_menu_category.button_labels AS parent_button_labels,
        menu_category.sort_order AS category_sort_order,
        COALESCE(parent_menu_category.sort_order,menu_category.sort_order) AS top_category_sort_order,
        CASE WHEN product.recommendation_enabled
        AND product.cost_amount_minor IS NOT NULL
        AND price.amount_minor > product.cost_amount_minor
        AND product.recommendation_min_guests <= COALESCE(current_session.guest_count, 2)
        AND product.recommendation_max_guests >= COALESCE(current_session.guest_count, 2)
        THEN 0
        WHEN product.recommendation_enabled THEN 1
        ELSE 2
      END AS recommendation_rank,
      COALESCE((SELECT min(mi.sort_order) FROM mbox.member_card_menu_items mi JOIN mbox.member_cards card ON card.tenant_id=mi.tenant_id AND card.store_id=mi.store_id AND card.project_id=mi.project_id JOIN mbox.member_card_projects cp ON cp.tenant_id=card.tenant_id AND cp.store_id=card.store_id AND cp.id=card.project_id WHERE mi.tenant_id=product.tenant_id AND mi.store_id=product.store_id AND mi.product_id=product.id AND mi.active AND mi.exclusive AND mbox.customer_has_usable_member_card(card.tenant_id,card.store_id,card.project_id,$9::uuid,true) AND mbox.service_window_deadline(mi.tenant_id,mi.store_id,mi.product_id,mi.project_id,true) IS NOT NULL),product.menu_sort_order) AS guest_menu_position,
      CASE WHEN product.product_kind = 'bundle' THEN 0 ELSE 1 END AS bundle_rank,
      CASE
        WHEN product.cost_amount_minor IS NOT NULL AND price.amount_minor > product.cost_amount_minor
        THEN price.amount_minor - product.cost_amount_minor
        ELSE 0
      END AS margin_rank
      FROM mbox.products AS product
      LEFT JOIN mbox.table_sessions AS current_session
        ON current_session.tenant_id = product.tenant_id
        AND current_session.store_id = product.store_id
        AND current_session.id = $3::uuid
        AND current_session.status = 'open'
      JOIN mbox.stores AS store
        ON store.tenant_id=product.tenant_id AND store.id=product.store_id AND store.status='active'
      LEFT JOIN mbox.menu_categories AS menu_category
        ON menu_category.tenant_id=product.tenant_id
       AND menu_category.store_id=product.store_id
       AND menu_category.code=product.category_code
      LEFT JOIN mbox.menu_categories AS parent_menu_category
        ON parent_menu_category.tenant_id=menu_category.tenant_id
       AND parent_menu_category.store_id=menu_category.store_id
       AND parent_menu_category.code=menu_category.parent_code
      LEFT JOIN LATERAL (
        SELECT amount_minor, currency
        FROM mbox.product_prices
        WHERE tenant_id = product.tenant_id
          AND store_id = product.store_id
          AND product_id = product.id
          AND price_type = 'standard'
          AND valid_from <= clock_timestamp()
          AND (valid_until IS NULL OR valid_until > clock_timestamp())
        ORDER BY valid_from DESC, id DESC
        LIMIT 1
      ) AS price ON true
      WHERE product.tenant_id = $1::uuid
        AND product.store_id = $2::uuid
        AND ($3::uuid IS NULL OR current_session.id IS NOT NULL)
        AND (product.status = 'active' OR ($11::boolean AND product.status = 'sold_out'))
        AND mbox.product_visible_now(product.tenant_id,product.store_id,product.id,$9::uuid)
        -- Unconfigured legacy codes stay visible until staff explicitly map
        -- them.  Once configured, parent and child visibility is authoritative
        -- for the customer menu without altering the product itself.
        AND mbox.menu_category_visible_at(product.tenant_id,product.store_id,product.category_code,statement_timestamp())
        AND (menu_category.id IS NULL OR (
          menu_category.guest_visible
          AND (parent_menu_category.id IS NULL OR parent_menu_category.guest_visible)
        ))
        AND 'guest_qr'=ANY(product.allowed_channels)
        AND price.amount_minor IS NOT NULL
        AND ($10::uuid[] IS NULL OR product.id=ANY($10::uuid[]))
        AND ($4::text IS NULL OR product.category_code = $4)
        AND (
          $5 = ''
          OR product.name ILIKE $6 ESCAPE '\\'
          OR product.code ILIKE $6 ESCAPE '\\'
          OR product.search_text ILIKE $6 ESCAPE '\\'
        )
      ${ranked ? '' : `ORDER BY ${pageOrder} LIMIT $7 OFFSET $8`}
    ), checked_menu AS ${ranked ? 'MATERIALIZED' : 'NOT MATERIALIZED'} (
      SELECT product.*,
        ${ranked ? `(product.available_from <> product.available_until OR EXISTS (
          SELECT 1 FROM mbox.product_service_windows w
          WHERE (w.tenant_id,w.store_id,w.product_id)=(product.tenant_id,product.store_id,product.id)
            AND w.sale_end_minute-w.sale_start_minute < 1440
            AND (w.card_project_id IS NULL OR (NOT product.guest_visible AND EXISTS (
              SELECT 1 FROM mbox.member_card_menu_items mi
              WHERE (mi.tenant_id,mi.store_id,mi.product_id,mi.project_id)=(w.tenant_id,w.store_id,w.product_id,w.card_project_id)
                AND mi.active AND mi.exclusive
                AND mbox.customer_has_usable_member_card(mi.tenant_id,mi.store_id,mi.project_id,$9::uuid,true)
                AND mbox.service_window_deadline(mi.tenant_id,mi.store_id,mi.product_id,mi.project_id,false) IS NOT NULL
            )))
        )) AS limited_hours,` : ''}
      (
        product.product_kind = 'single'
        OR (
          (EXISTS (
            SELECT 1 FROM mbox.product_bundle_components component
            WHERE component.tenant_id = product.tenant_id
              AND component.store_id = product.store_id
              AND component.bundle_product_id = product.id
          ) OR EXISTS (
            SELECT 1 FROM mbox.product_bundle_choice_groups choice_group
            WHERE choice_group.tenant_id=product.tenant_id
              AND choice_group.store_id=product.store_id
              AND choice_group.bundle_product_id=product.id
          ))
          AND NOT EXISTS (
            SELECT 1
            FROM mbox.product_bundle_components component
            JOIN mbox.products component_product
              ON component_product.tenant_id = component.tenant_id
              AND component_product.store_id = component.store_id
              AND component_product.id = component.component_product_id
            WHERE component.tenant_id = product.tenant_id
              AND component.store_id = product.store_id
              AND component.bundle_product_id = product.id
              AND component_product.status <> 'active'
          )
          AND NOT EXISTS (
            SELECT 1 FROM mbox.product_bundle_choice_groups choice_group
            WHERE choice_group.tenant_id=product.tenant_id
              AND choice_group.store_id=product.store_id
              AND choice_group.bundle_product_id=product.id
              AND choice_group.selection_count>(
                SELECT count(*) FROM mbox.product_bundle_choice_options choice_option
                JOIN mbox.products option_product
                  ON option_product.tenant_id=choice_option.tenant_id
                 AND option_product.store_id=choice_option.store_id
                 AND option_product.id=choice_option.component_product_id
                WHERE choice_option.tenant_id=choice_group.tenant_id
                  AND choice_option.store_id=choice_group.store_id
                  AND choice_option.choice_group_id=choice_group.id
                  AND option_product.status='active' AND option_product.guest_visible
                  AND 'guest_qr'=ANY(option_product.allowed_channels)
              )
          )
        )
      ) AS bundle_configuration_ready,
      COALESCE(choice_group_list.items, '[]'::jsonb) AS bundle_choice_groups,
      choice_group_list.minimum_choice_amount_minor,
      (mbox.product_purchase_deadline(product.tenant_id,product.store_id,product.id,$9::uuid) IS NOT NULL) AS within_availability,
      COALESCE(inventory_readiness.configuration_complete, false) AS inventory_configuration_complete,
      (COALESCE(inventory_stock.available, false) AND mbox.product_sale_quantity_available(product.tenant_id,product.store_id,product.id)) AS inventory_available
      FROM menu_candidates AS product
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'id',choice_group.id,
        'code',choice_group.code,
        'name',choice_group.display_name,
        'selectionCount',choice_group.selection_count,
        'options',COALESCE(choice_options.items,'[]'::jsonb)
      ) ORDER BY choice_group.sort_order,choice_group.id) AS items,
      CASE WHEN count(*)=0 THEN '0'
        WHEN bool_and(choice_minimum.amount_minor IS NOT NULL)
          THEN sum(choice_minimum.amount_minor)::bigint::text
        ELSE NULL END AS minimum_choice_amount_minor
      FROM mbox.product_bundle_choice_groups choice_group
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
          'productId',option_product.id,
          'name',option_product.name,
          'quantity',choice_option.quantity,
          'amountMinor',option_price.amount_minor,
          'currency',option_price.currency,
          'available',(
            option_product.status='active' AND option_product.guest_visible
            AND 'guest_qr'=ANY(option_product.allowed_channels)
            AND option_inventory.configuration_complete
            AND option_inventory.available
            AND mbox.product_sale_quantity_available(option_product.tenant_id,option_product.store_id,option_product.id,choice_option.quantity)
            AND mbox.product_base_service_deadline(option_product.tenant_id,option_product.store_id,option_product.id) IS NOT NULL
            AND (option_product.available_from IS NULL OR option_product.available_until IS NULL
              OR (option_product.available_from<option_product.available_until
                AND (clock_timestamp() AT TIME ZONE product.store_timezone)::time>=option_product.available_from
                AND (clock_timestamp() AT TIME ZONE product.store_timezone)::time<option_product.available_until)
              OR (option_product.available_from>=option_product.available_until
                AND ((clock_timestamp() AT TIME ZONE product.store_timezone)::time>=option_product.available_from
                  OR (clock_timestamp() AT TIME ZONE product.store_timezone)::time<option_product.available_until)))
          ),
          'unavailableReason',CASE
            WHEN option_product.status<>'active' THEN '当前已停用'
            WHEN NOT option_product.guest_visible OR NOT ('guest_qr'=ANY(option_product.allowed_channels)) THEN '当前不对顾客开放'
            WHEN NOT option_inventory.configuration_complete THEN '配方正在更新'
            WHEN NOT option_inventory.available OR NOT mbox.product_sale_quantity_available(option_product.tenant_id,option_product.store_id,option_product.id,choice_option.quantity) THEN '当前剩余数量不足'
            WHEN mbox.product_base_service_deadline(option_product.tenant_id,option_product.store_id,option_product.id) IS NULL THEN '当前不在可售时间'
            WHEN NOT (option_product.available_from IS NULL OR option_product.available_until IS NULL
              OR (option_product.available_from<option_product.available_until
                AND (clock_timestamp() AT TIME ZONE product.store_timezone)::time>=option_product.available_from
                AND (clock_timestamp() AT TIME ZONE product.store_timezone)::time<option_product.available_until)
              OR (option_product.available_from>=option_product.available_until
                AND ((clock_timestamp() AT TIME ZONE product.store_timezone)::time>=option_product.available_from
                  OR (clock_timestamp() AT TIME ZONE product.store_timezone)::time<option_product.available_until)))
              THEN '当前不在可售时间'
            ELSE NULL END
        ) ORDER BY choice_option.sort_order,choice_option.id) AS items
        FROM mbox.product_bundle_choice_options choice_option
        JOIN mbox.products option_product
          ON option_product.tenant_id=choice_option.tenant_id
         AND option_product.store_id=choice_option.store_id
         AND option_product.id=choice_option.component_product_id
        LEFT JOIN LATERAL (
          SELECT current_price.amount_minor,current_price.currency
          FROM mbox.product_prices current_price
          WHERE current_price.tenant_id=option_product.tenant_id
            AND current_price.store_id=option_product.store_id
            AND current_price.product_id=option_product.id
              AND current_price.price_type='standard'
              AND current_price.valid_from<=clock_timestamp()
              AND (current_price.valid_until IS NULL OR current_price.valid_until>clock_timestamp())
              AND current_price.currency=product.standard_currency
            ORDER BY current_price.valid_from DESC,current_price.id DESC LIMIT 1
        ) option_price ON true
        LEFT JOIN LATERAL (
          SELECT
            option_product.inventory_control_mode='not_managed'
              OR option_product.fulfillment_station NOT IN ('bar','kitchen')
              OR EXISTS (
                SELECT 1 FROM mbox.recipes recipe
                WHERE recipe.tenant_id=option_product.tenant_id
                  AND recipe.store_id=option_product.store_id
                  AND recipe.product_id=option_product.id
                  AND recipe.status='active' AND recipe.effective_at<=statement_timestamp()
                  AND EXISTS (
                    SELECT 1 FROM mbox.recipe_items recipe_item
                    WHERE recipe_item.tenant_id=recipe.tenant_id
                      AND recipe_item.store_id=recipe.store_id
                      AND recipe_item.recipe_id=recipe.id AND recipe_item.quantity>0
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM mbox.recipe_items recipe_item
                    LEFT JOIN mbox.inventory_items inventory_item
                      ON inventory_item.tenant_id=recipe_item.tenant_id
                     AND inventory_item.store_id=recipe_item.store_id
                     AND inventory_item.id=recipe_item.inventory_item_id
                    LEFT JOIN mbox.inventory_balances balance
                      ON balance.tenant_id=recipe_item.tenant_id
                     AND balance.store_id=recipe_item.store_id
                     AND balance.inventory_item_id=recipe_item.inventory_item_id
                    WHERE recipe_item.tenant_id=recipe.tenant_id
                      AND recipe_item.store_id=recipe.store_id
                      AND recipe_item.recipe_id=recipe.id
                      AND (inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL)
                  )
              ) AS configuration_complete,
            option_product.inventory_control_mode='not_managed'
              OR option_product.fulfillment_station NOT IN ('bar','kitchen')
              OR EXISTS (
                SELECT 1 FROM mbox.recipes recipe
                WHERE recipe.tenant_id=option_product.tenant_id
                  AND recipe.store_id=option_product.store_id
                  AND recipe.product_id=option_product.id
                  AND recipe.status='active' AND recipe.effective_at<=statement_timestamp()
                  AND EXISTS (
                    SELECT 1 FROM mbox.recipe_items recipe_item
                    WHERE recipe_item.tenant_id=recipe.tenant_id
                      AND recipe_item.store_id=recipe.store_id
                      AND recipe_item.recipe_id=recipe.id AND recipe_item.quantity>0
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM mbox.recipe_items recipe_item
                    LEFT JOIN mbox.inventory_items inventory_item
                      ON inventory_item.tenant_id=recipe_item.tenant_id
                     AND inventory_item.store_id=recipe_item.store_id
                     AND inventory_item.id=recipe_item.inventory_item_id
                    LEFT JOIN mbox.inventory_balances balance
                      ON balance.tenant_id=recipe_item.tenant_id
                     AND balance.store_id=recipe_item.store_id
                     AND balance.inventory_item_id=recipe_item.inventory_item_id
                    WHERE recipe_item.tenant_id=recipe.tenant_id
                      AND recipe_item.store_id=recipe.store_id
                      AND recipe_item.recipe_id=recipe.id
                      AND (inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL
                        OR balance.on_hand_quantity-balance.reserved_quantity
                          < recipe_item.quantity*choice_option.quantity)
                  )
              ) AS available
        ) option_inventory ON true
        WHERE choice_option.tenant_id=choice_group.tenant_id
          AND choice_option.store_id=choice_group.store_id
          AND choice_option.choice_group_id=choice_group.id
      ) choice_options ON true
      LEFT JOIN LATERAL (
        SELECT CASE WHEN count(*)=choice_group.selection_count
          THEN sum(candidate.line_amount)::bigint ELSE NULL END AS amount_minor
        FROM (
          SELECT choice_option.quantity*option_price.amount_minor AS line_amount
          FROM mbox.product_bundle_choice_options choice_option
          JOIN mbox.products option_product
            ON option_product.tenant_id=choice_option.tenant_id
           AND option_product.store_id=choice_option.store_id
           AND option_product.id=choice_option.component_product_id
          JOIN LATERAL (
            SELECT current_price.amount_minor,current_price.currency
            FROM mbox.product_prices current_price
            WHERE current_price.tenant_id=option_product.tenant_id
              AND current_price.store_id=option_product.store_id
              AND current_price.product_id=option_product.id
              AND current_price.price_type='standard'
              AND current_price.valid_from<=clock_timestamp()
              AND (current_price.valid_until IS NULL OR current_price.valid_until>clock_timestamp())
              AND current_price.currency=product.standard_currency
            ORDER BY current_price.valid_from DESC,current_price.id DESC LIMIT 1
          ) option_price ON true
          WHERE choice_option.tenant_id=choice_group.tenant_id
            AND choice_option.store_id=choice_group.store_id
            AND choice_option.choice_group_id=choice_group.id
          ORDER BY line_amount,choice_option.id
          LIMIT choice_group.selection_count
        ) candidate
      ) choice_minimum ON true
      WHERE choice_group.tenant_id=product.tenant_id
        AND choice_group.store_id=product.store_id
        AND choice_group.bundle_product_id=product.id
    ) AS choice_group_list ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(bool_and(
        required_product.inventory_control_mode = 'not_managed'
        OR required_product.fulfillment_station NOT IN ('bar', 'kitchen')
        OR EXISTS (
          SELECT 1
          FROM mbox.recipes AS recipe
          WHERE recipe.tenant_id=product.tenant_id AND recipe.store_id=product.store_id
            AND recipe.product_id=required_product.product_id
            AND recipe.status='active' AND recipe.effective_at<=statement_timestamp()
            AND EXISTS (
              SELECT 1 FROM mbox.recipe_items AS recipe_item
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
            )
            AND NOT EXISTS (
              SELECT 1
              FROM mbox.recipe_items AS recipe_item
              LEFT JOIN mbox.inventory_items AS inventory_item
                ON inventory_item.tenant_id=recipe_item.tenant_id
               AND inventory_item.store_id=recipe_item.store_id
               AND inventory_item.id=recipe_item.inventory_item_id
              LEFT JOIN mbox.inventory_balances AS balance
                ON balance.tenant_id=recipe_item.tenant_id
               AND balance.store_id=recipe_item.store_id
               AND balance.inventory_item_id=recipe_item.inventory_item_id
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
                AND (inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL)
            )
        )
      ), true) AS configuration_complete
      FROM (
        SELECT product.id AS product_id, product.fulfillment_station, product.inventory_control_mode
        WHERE COALESCE(product.product_kind, 'single')<>'bundle'
        UNION ALL
        SELECT component_product.id, component_product.fulfillment_station, component_product.inventory_control_mode
        FROM mbox.product_bundle_components AS component
        JOIN mbox.products AS component_product
          ON component_product.tenant_id=component.tenant_id
         AND component_product.store_id=component.store_id
         AND component_product.id=component.component_product_id
        WHERE component.tenant_id=product.tenant_id AND component.store_id=product.store_id
          AND component.bundle_product_id=product.id
          AND COALESCE(product.product_kind, 'single')='bundle'
      ) AS required_product
    ) AS inventory_readiness ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(bool_and(
        required_product.inventory_control_mode='not_managed'
        OR required_product.fulfillment_station NOT IN ('bar','kitchen')
        OR EXISTS (
          SELECT 1 FROM mbox.recipes recipe
          WHERE recipe.tenant_id=product.tenant_id AND recipe.store_id=product.store_id
            AND recipe.product_id=required_product.product_id
            AND recipe.status='active' AND recipe.effective_at<=statement_timestamp()
            AND EXISTS (
              SELECT 1 FROM mbox.recipe_items recipe_item
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
            )
            AND NOT EXISTS (
              SELECT 1 FROM mbox.recipe_items recipe_item
              LEFT JOIN mbox.inventory_items inventory_item
                ON inventory_item.tenant_id=recipe_item.tenant_id
               AND inventory_item.store_id=recipe_item.store_id
               AND inventory_item.id=recipe_item.inventory_item_id
              LEFT JOIN mbox.inventory_balances balance
                ON balance.tenant_id=recipe_item.tenant_id AND balance.store_id=recipe_item.store_id
               AND balance.inventory_item_id=recipe_item.inventory_item_id
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
                AND (inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL
                  OR balance.on_hand_quantity-balance.reserved_quantity
                    < recipe_item.quantity*required_product.multiplier)
            )
        )
      ),true) AS available
      FROM (
        SELECT product.id AS product_id,product.fulfillment_station,product.inventory_control_mode,
          1::numeric AS multiplier
        WHERE COALESCE(product.product_kind,'single')<>'bundle'
        UNION ALL
        SELECT component_product.id,component_product.fulfillment_station,
          component_product.inventory_control_mode,component.quantity::numeric
        FROM mbox.product_bundle_components component
        JOIN mbox.products component_product
          ON component_product.tenant_id=component.tenant_id
         AND component_product.store_id=component.store_id
         AND component_product.id=component.component_product_id
        WHERE component.tenant_id=product.tenant_id AND component.store_id=product.store_id
          AND component.bundle_product_id=product.id
          AND COALESCE(product.product_kind,'single')='bundle'
      ) required_product
    ) AS inventory_stock ON true
    ),
    ${ranked ? `
      menu_tiers AS (
        SELECT id, guest_menu_position, bundle_rank, category_code, name,
          CASE WHEN NOT (bundle_configuration_ready AND within_availability
            AND inventory_configuration_complete AND inventory_available)
            OR EXISTS (
              SELECT 1 FROM jsonb_array_elements(bundle_choice_groups) AS g
              WHERE (g->>'selectionCount')::int > (
                SELECT count(*) FROM jsonb_array_elements(g->'options') AS opt WHERE opt->'available' = 'true'::jsonb
              )
            ) THEN 2 WHEN limited_hours THEN 0 ELSE 1 END AS display_tier
        FROM checked_menu
      ), catalog_order AS MATERIALIZED (
        SELECT id, display_tier, row_number() OVER (
          ORDER BY display_tier, guest_menu_position, bundle_rank, category_code, name, id
        )::int AS display_position
        FROM menu_tiers
      ), menu_page AS (
        SELECT product.*, page.display_tier, page.display_position, summary.catalog_count, summary.catalog_revision
        FROM (SELECT * FROM catalog_order ORDER BY display_position LIMIT $7 OFFSET $8) AS page
        JOIN checked_menu AS product USING (id)
        CROSS JOIN (SELECT count(*)::int AS catalog_count,
          md5(string_agg(id::text || ':' || display_tier::text, ',' ORDER BY display_position)) AS catalog_revision
          FROM catalog_order) AS summary
      )` : 'menu_page AS (SELECT * FROM checked_menu)'}
    SELECT ${ranked ? 'product.display_tier, product.display_position, product.catalog_count, product.catalog_revision,' : ''}
      product.id, product.code, product.name, product.category_code,
      product.category_name, product.category_parent_code, product.category_parent_name, product.category_button_labels, product.parent_button_labels, product.category_sort_order, product.top_category_sort_order,
      product.fulfillment_station, product.product_kind,
      product.bundle_configuration_ready,
      COALESCE(component_list.items, '[]'::jsonb) AS bundle_components,
      product.bundle_choice_groups,
      component_list.separate_amount_minor AS fixed_separate_amount_minor,
      product.minimum_choice_amount_minor,
      product.product_snapshot, true AS guest_visible, product.search_text,
      product.recommendation_beverage_family,
      product.recommendation_enabled, product.recommendation_min_guests,
      product.recommendation_max_guests, product.recommendation_priority,
      product.recommendation_scene_tags, product.recommendation_intent_tags,
      product.recommendation_taste_tags, product.recommendation_dwell_tags,
      product.recommendation_single_wave_eligible,
      product.recommendation_expected_prep_minutes, product.recommendation_hold_minutes,
      product.recommendation_upgrade_product_id, product.menu_sort_order,
      to_char(product.available_from, 'HH24:MI') AS available_from,
      to_char(product.available_until, 'HH24:MI') AS available_until,
      product.max_order_quantity, ${customerSupplyProjection('product','$9')},
      product.within_availability,
      product.cost_amount_minor::text, product.status,
      LEAST(product.standard_price,mbox.customer_card_price(product.tenant_id,product.store_id,product.id,$9::uuid))::text AS amount_minor, product.standard_currency AS currency,
      product.menu_guest_count AS guest_count,
      product.menu_guest_profile AS guest_profile_snapshot,
      product.inventory_configuration_complete, product.inventory_available
    FROM menu_page AS product
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(
          jsonb_build_object(
            'productId', component_product.id,
            'name', component_product.name,
            'quantity', component.quantity
          ) ORDER BY component.sort_order, component.id
        ) AS items,
        CASE
          WHEN count(*) = 0 THEN '0'
          WHEN bool_and(
            component_price.amount_minor IS NOT NULL
            AND component_price.currency = product.standard_currency
          )
          THEN sum(component.quantity * component_price.amount_minor)::bigint::text
          ELSE NULL
        END AS separate_amount_minor
      FROM mbox.product_bundle_components AS component
      JOIN mbox.products AS component_product
        ON component_product.tenant_id = component.tenant_id
        AND component_product.store_id = component.store_id
        AND component_product.id = component.component_product_id
      LEFT JOIN LATERAL (
        SELECT candidate.amount_minor, candidate.currency
        FROM mbox.product_prices AS candidate
        WHERE candidate.tenant_id = component_product.tenant_id
          AND candidate.store_id = component_product.store_id
          AND candidate.product_id = component_product.id
          AND candidate.price_type = 'standard'
          AND candidate.valid_from <= clock_timestamp()
          AND (candidate.valid_until IS NULL OR candidate.valid_until > clock_timestamp())
        ORDER BY candidate.valid_from DESC, candidate.id DESC
        LIMIT 1
      ) AS component_price ON true
      WHERE component.tenant_id = product.tenant_id
        AND component.store_id = product.store_id
        AND component.bundle_product_id = product.id
    ) AS component_list ON true
    ORDER BY ${ranked ? 'product.display_position' : pageOrder}
  `, [
    transaction.scope.tenantId,
    transaction.scope.storeId,
    tableSessionId,
    query.categoryCode,
    query.search,
    searchPattern,
    query.limit,
    query.offset,
    customerId,
    query.productIds??null,
    query.includeSoldOut === true,
  ])
  return result.rows
}

export function publicCatalogProduct(row: CatalogMenuRow) {
  const source = jsonObject(row.product_snapshot.source)
  const amountMinor = publicMinorAmount(row.amount_minor)
  const bundleChoiceGroups=publicBundleChoiceGroups(row.bundle_choice_groups)
  const fixedSeparateAmountMinor=publicMinorAmount(
    row.fixed_separate_amount_minor??row.separate_amount_minor??null,
  )
  const minimumChoiceAmountMinor=bundleChoiceGroups.length===0
    ?0:publicMinorAmount(row.minimum_choice_amount_minor)
  const separateAmountCandidate=fixedSeparateAmountMinor!==null&&minimumChoiceAmountMinor!==null
    ?fixedSeparateAmountMinor+minimumChoiceAmountMinor:null
  const separateAmountFromMinor=row.product_kind==='bundle'
    && separateAmountCandidate!==null&&Number.isSafeInteger(separateAmountCandidate)
    ?separateAmountCandidate:null
  const separateAmountMinor = row.product_kind === 'bundle' && bundleChoiceGroups.length===0
    ? separateAmountFromMinor
    : null
  const savingsAmountMinor = amountMinor !== null
    && separateAmountMinor !== null
    && separateAmountMinor > amountMinor
    ? separateAmountMinor - amountMinor
    : null
  const savingsFromMinor=amountMinor!==null&&separateAmountFromMinor!==null
    &&separateAmountFromMinor>amountMinor?separateAmountFromMinor-amountMinor:null
  const choiceGroupsReady=bundleChoiceGroups.every((group)=>
    group.options.filter((option)=>option.available).length>=group.selectionCount)
  const baseAvailabilityStatus = row.bundle_configuration_ready === false
    ? 'configuration_incomplete' : publicCatalogAvailabilityStatus(row)
  const availabilityStatus=baseAvailabilityStatus==='available'&&!choiceGroupsReady
    ?'inventory_unavailable':baseAvailabilityStatus
  const configuredCategoryName = publicString(row.category_name)
  const categoryName = configuredCategoryName
    ?? publicCatalogCategoryFallbackName(row.category_code, row.product_snapshot, source)
  const unconfiguredCategory = configuredCategoryName === null
  const supplyCopy = customerSupplyCopy(row.supply_presentation)
  const description=publicString(row.product_snapshot.description) ?? publicString(source.description)
  const descriptionTranslations=menuDescriptionTranslations(row.product_snapshot.menuDescriptionI18n,description || '')
  return {
    productId: row.id,
    ...(row.display_position !== undefined ? { menuPosition: row.display_position, menuTier: row.display_tier } : {}),
    code: row.code,
    name: row.name,
    categoryCode: row.category_code,
    // The editable catalog hierarchy is the primary display source.  A
    // legacy snapshot is only a compatibility fallback; never show a raw
    // operational category code such as "cocktail" to a customer.
    categoryName,
    ...(row.category_button_labels && Object.keys(row.category_button_labels).length ? {categoryButtonLabels:row.category_button_labels} : {}),
    ...(row.parent_button_labels && Object.keys(row.parent_button_labels).length ? {categoryParentButtonLabels:row.parent_button_labels} : {}),
    // A current product import can briefly contain an unknown operational
    // code.  Keep it in one safe "其他" top-level bucket until staff maps it;
    // never turn the code itself into a customer-facing label.
    categoryParentCode: unconfiguredCategory ? 'other' : row.category_parent_code,
    categoryParentName: unconfiguredCategory ? '其他' : publicString(row.category_parent_name),
    categorySortOrder: row.category_sort_order === null ? 9000 : Number(row.category_sort_order),
    topCategorySortOrder: row.top_category_sort_order === null
      ? (row.category_sort_order === null ? 9000 : Number(row.category_sort_order))
      : Number(row.top_category_sort_order),
    beverageFamily: publicBeverageFamily(row.recommendation_beverage_family),
    specification: publicString(row.product_snapshot.specification)
      ?? publicString(source.specification),
    aliases: publicStringArray(row.product_snapshot.aliases ?? source.aliases),
    tags: publicStringArray(row.product_snapshot.tags ?? source.tags),
    imageUrl: publicMiniProgramImageUrl(publicString(row.product_snapshot.imageUrl))
      ?? publicMiniProgramImageUrl(publicString(source.imageUrl)),
    description,
    ...(Object.keys(descriptionTranslations).length ? {descriptionTranslations} : {}),
    tasteProfile: publicProductTasteProfile(row.product_snapshot.tasteProfile),
    sortOrder: row.menu_sort_order,
    availableFrom: row.available_from,
    availableUntil: row.available_until,
    guestVisible: row.guest_visible,
    requiresFulfillment: row.product_kind === 'bundle' || row.fulfillment_station !== 'none',
    maxOrderQuantity: row.max_order_quantity,
    amountMinor,
    currency: row.currency,
    fulfillmentStation: row.fulfillment_station,
    productKind: row.product_kind,
    bundleComponents: publicBundleComponents(row.bundle_components),
    bundleChoiceGroups,
    fixedSeparateAmountMinor,
    separateAmountFromMinor,
    separateAmountMinor,
    savingsAmountMinor,
    savingsFromMinor,
    recommendation: publicRecommendation(row, amountMinor),
    supplyDescription: supplyCopy.description,
    availabilityDetail: availabilityStatus === 'scheduled' && row.supply_presentation ? supplyCopy.unavailableText : null,
    availabilityStatus,
    available: availabilityStatus === 'available',
  }
}

function publicMinorAmount(value: string | null): number | null {
  if (value === null) return null
  const amount = Number(value)
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : null
}

function publicCatalogCategoryFallbackName(
  categoryCode: string,
  snapshot: JsonObject,
  source: JsonObject,
): string {
  const normalizedCode = categoryCode.trim().toLowerCase()
  for (const candidate of [snapshot.categoryName, source.categoryName]) {
    const name = publicString(candidate)
    if (name !== null && name.trim().toLowerCase() !== normalizedCode) return name
  }
  return '其他'
}

function publicCatalogAvailabilityStatus(row: CatalogMenuRow): 'available' | 'configuration_incomplete' | 'inventory_unavailable' | 'scheduled' | 'unavailable' {
  // Keep the public menu's status order aligned with assisted ordering: a missing
  // recipe/configuration takes precedence over a time-window label, then stock.
  if (row.status !== 'active' || row.amount_minor === null) return 'unavailable'
  if (!row.inventory_configuration_complete) return 'configuration_incomplete'
  if (!row.inventory_available) return 'inventory_unavailable'
  if (row.within_availability === false) return 'scheduled'
  return 'available'
}

function publicRecommendation(row: CatalogMenuRow, amountMinor: number | null) {
  const source = jsonObject(row.product_snapshot.recommendation)
  const costAmount = row.cost_amount_minor === null ? null : Number(row.cost_amount_minor)
  const serverApproved = amountMinor !== null && costAmount !== null && amountMinor > costAmount
  return {
    enabled: row.recommendation_enabled && serverApproved,
    priority: row.recommendation_priority,
    badge: publicString(source.badge) ?? '',
    headline: publicString(source.headline) ?? '',
    reason: publicString(source.reason) ?? '',
    minimumPartySize: row.recommendation_min_guests,
    maximumPartySize: row.recommendation_max_guests,
    sceneTags: row.recommendation_scene_tags,
    intentTags: row.recommendation_intent_tags,
    tasteTags: row.recommendation_taste_tags,
    dwellTags: row.recommendation_dwell_tags,
    singleWaveEligible: row.recommendation_single_wave_eligible,
    expectedPrepMinutes: row.recommendation_expected_prep_minutes,
    holdMinutes: row.recommendation_hold_minutes,
    upgradeProductId: row.recommendation_upgrade_product_id,
  }
}

function publicBeverageFamily(value: unknown) {
  const allowed = ['none', 'cocktail', 'beer', 'wine', 'sparkling', 'spirits', 'non_alcoholic', 'mixed'] as const
  return typeof value === 'string' && allowed.includes(value as typeof allowed[number]) ? value : 'none'
}

function publicBundleComponents(value: unknown): Array<{ productId: string; name: string; quantity: number }> {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const component = jsonObject(item)
    return typeof component.productId === 'string'
      && typeof component.name === 'string'
      && Number.isSafeInteger(component.quantity)
      && Number(component.quantity) > 0
      ? [{
          productId: component.productId,
          name: component.name,
          quantity: Number(component.quantity),
        }]
      : []
  })
}

function publicBundleChoiceGroups(value:unknown){
  if(!Array.isArray(value))return []
  return value.flatMap((rawGroup)=>{
    const group=jsonObject(rawGroup)
    if(typeof group.id!=='string'||typeof group.code!=='string'||typeof group.name!=='string'
      ||!Number.isSafeInteger(group.selectionCount)||Number(group.selectionCount)<1
      ||!Array.isArray(group.options))return []
    const options=group.options.flatMap((rawOption)=>{
      const option=jsonObject(rawOption)
      return typeof option.productId==='string'&&typeof option.name==='string'
        &&Number.isSafeInteger(option.quantity)&&Number(option.quantity)>0
        ? [{ productId:option.productId,name:option.name,quantity:Number(option.quantity),
          amountMinor:option.amountMinor===null?null:publicMinorAmount(String(option.amountMinor)),
          currency:publicString(option.currency),
          available:option.available===true,
          unavailableReason:publicString(option.unavailableReason), }]:[]
    })
    return [{ id:group.id,code:group.code,name:group.name,
      selectionCount:Number(group.selectionCount),options }]
  })
}

async function initiateGuestPayment(
  options: GuestCommerceServiceApiOptions,
  context: GuestRequestContext & { tableSessionId: string; businessDate: string },
  commerce: SubmittedCommerceResult,
  orderIdempotencyKey: string,
  createPublicId: NonNullable<GuestCommerceServiceApiOptions['createPublicId']>,
  paymentMode: GuestCheckoutPaymentMode,
  paymentMethod: GuestCheckoutPaymentMethod,
): Promise<CommandExecution<Payment>> {
  return options.payments.initiate(await guestPaymentCommand(
    context, orderIdempotencyKey, createPublicId, paymentMode, paymentMethod, commerce.order.id,
  ))
}

type GuestCheckoutPaymentMethod = Extract<Payment['method'], 'jsapi' | 'native_qr'>

async function guestCheckoutPaymentMethod(
  options: GuestCommerceServiceApiOptions,
  context: GuestRequestContext & { tableSessionId: string; businessDate: string },
  paymentMode: GuestCheckoutPaymentMode,
): Promise<GuestCheckoutPaymentMethod> {
  if (paymentMode === 'simulation') return 'native_qr'
  if (paymentMode === 'alipay_jsapi') {
    return options.onlinePayments.assertGuestAlipayJsapiReady(context.scope, context.customerId)
  }
  return options.onlinePayments.assertGuestJsapiReady(context.scope, context.customerId)
}

async function guestPaymentCommand(
  context: GuestRequestContext & { tableSessionId: string; businessDate: string },
  orderIdempotencyKey: string,
  createPublicId: NonNullable<GuestCommerceServiceApiOptions['createPublicId']>,
  paymentMode: GuestCheckoutPaymentMode,
  method: GuestCheckoutPaymentMethod,
  orderId = 'shared-cart-order-pending',
): Promise<InitiatePaymentCommand> {
  // WeChat is the customer-facing channel; Postar is the acquiring provider
  // whose order and callback identities must match the persisted payment.
  const provider = paymentMode === 'simulation' ? 'simulation' : 'postar'
  const idempotencyKey = `guest-pay-${createHash('sha256').update(orderIdempotencyKey).digest('hex').slice(0, 48)}`
  const publicId = createPublicId('payment', `${context.scope.storeId}:${idempotencyKey}`)
  return {
    scope: context.scope,
    actor: guestActor(context),
    businessDate: context.businessDate,
    idempotencyKey,
    requestFingerprint: stableJson({
      orderId,
      publicId,
      provider,
      method,
      customerId: context.customerId,
      tableSessionId: context.tableSessionId,
    }),
    orderId,
    publicId,
    provider,
    method,
    principal: guestPaymentPrincipal(context),
    providerSnapshot: { source: 'guest_checkout', configuredMode: paymentMode },
  }
}

function assertGuestSelfPaymentMode(mode: GuestCheckoutPaymentMode): void {
  if (mode === 'wechat_native_qr') {
    throw new GuestApiRequestError(
      'GUEST_CHECKOUT_CONFIGURATION_UNAVAILABLE',
      '顾客小程序支付配置异常；本次没有创建订单，请联系服务员',
      503,
    )
  }
}

interface SharedCartCheckoutResult {
  cart: GuestSharedCart
  order: SubmittedCommerceResult
  payment: Payment
}

const sharedCartCheckoutCodec: JsonCodec<SharedCartCheckoutResult> = {
  encode: (value) => JSON.parse(JSON.stringify(value)) as JsonObject,
  decode: (value) => {
    const record = jsonObject(value)
    if (!isRecord(value) || !isRecord(record.cart) || !isRecord(record.order) || !isRecord(record.payment)) {
      throw new TypeError('Stored shared cart checkout result is invalid')
    }
    return value as unknown as SharedCartCheckoutResult
  },
}

function combineSharedCartCheckoutOutcomes(
  transition: GuestSharedCartCheckoutTransition,
  order: CommandOutcome<SubmittedCommerceResult>,
  payment: CommandOutcome<Payment>,
  context: GuestRequestContext & { businessDate: string },
): CommandOutcome<SharedCartCheckoutResult> {
  const cart=transition.submittedCart
  const cartSnapshot = publicSharedCart(cart) as JsonObject
  return {
    result: { cart:transition.nextCart, order: order.result, payment: payment.result },
    auditEvents: [
      ...order.auditEvents,
      ...payment.auditEvents,
      {
        actor: guestActor(context), action: 'guest.shared_cart.submitted', objectType: 'guest_shared_cart',
        objectId: cart.id, businessDate: context.businessDate, afterData: {
          ...cartSnapshot, orderId: order.result.order.id, orderPublicId: order.result.order.publicId,
        },
      },
    ],
    outboxMessages: [
      ...order.outboxMessages,
      ...payment.outboxMessages,
      {
        aggregateType: 'guest_shared_cart', aggregateId: cart.id, aggregateVersion: cart.version,
        eventType: 'guest.shared_cart.submitted.v1',
        payload: { ...cartSnapshot, orderPublicId: order.result.order.publicId },
      },
    ],
  }
}

async function recordSharedCartWriteAttempt(
  options:GuestCommerceServiceApiOptions,
  context:GuestRequestContext&{tableSessionId:string;businessDate:string},
  operationId:string,
  action:'adjust'|'replace_selection'|'remove'|'clear'|'checkout',
):Promise<void>{
  const allowed=await options.transactions.run(context.scope,async transaction=>{
    if(!await lockBoundGuestTablePosition(transaction,context))throw new GuestAuthenticationRequiredError()
    await requireGuestCartProtocol(transaction,context.tableSessionId,2)
    return new GuestSharedCartRepository(transaction, context.customerId).recordWriteAttempt({
      tableSessionId:context.tableSessionId,
      actorSessionRef:context.actorRef,
      operationId,
      action,
    })
  })
  if(!allowed)throw new GuestSharedCartRateLimitedError()
}

function publicSharedCart(cart: GuestSharedCart) {
  const guestMayWrite = cart.status === 'open' && !cart.guestWritesFrozen
  const hasLines = cart.lines.length > 0
  const hasBundleSelections=cart.lines.some((line)=>line.bundleSelections.length>0)
  const mayCheckout = guestMayWrite
    && hasLines
    && cart.totalAmountMinor !== null
    && cart.lines.every((line) => line.available)
  return {
    ...(cart.issuedCouponPortionId?{issuedCouponPortionId:cart.issuedCouponPortionId}:{}),
    ...(cart.prepayment?{prepayment:{...cart.prepayment}}:{}),
    ...(cart.ticketRequired ? {ticketRequired:true} : {}),
    ...(cart.minimumSpend ? {minimumSpend: {...cart.minimumSpend}} : {}),
    ...(cart.eligibleMenuAmountMinor !== undefined ? {eligibleMenuAmountMinor:cart.eligibleMenuAmountMinor} : {}),
    cartPublicId: cart.publicId,
    generation: cart.generation,
    version: cart.version,
    status: cart.status,
    guestWritesFrozen: cart.guestWritesFrozen,
    lines: cart.lines.map((line) => ({
      productId: line.productId,
      quantity: line.quantity,
      portionIds: [...(line.portionIds??[])],
      name: line.name,
      unitPriceMinor: line.unitPriceMinor,
      subtotalAmountMinor: line.subtotalAmountMinor,
      currency: line.currency,
      available: line.available,
      couponReviewAvailable: line.couponReviewAvailable===true,
      unavailableReason: line.unavailableReason,
      bundleSelections:line.bundleSelections.map((unit)=>({ groups:unit.groups.map((group)=>({
        groupId:group.groupId,productIds:[...group.productIds],
      })) })),
    })),
    totalAmountMinor: cart.totalAmountMinor,
    currency: cart.currency,
    updatedAt: cart.updatedAt,
    allowedActions: guestMayWrite ? [
      'adjust',
      ...(hasBundleSelections?['replace_selection']:[]),
      ...(hasLines ? ['remove', 'clear'] : []),
      ...(mayCheckout ? ['checkout'] : []),
    ] : [],
  }
}

function createSharedCartPublicId(): string {
  const token = randomUUID().replace(/-/g, '').toUpperCase()
  return `GSC${token}`
}

async function effectivePaymentMode(
  options: GuestCommerceServiceApiOptions,
  scope: Readonly<StoreScope>,
  request?: FastifyRequest,
): Promise<GuestCheckoutPaymentMode> {
  const mode = options.resolvePaymentMode === undefined
    ? options.paymentMode
    : await options.resolvePaymentMode(scope, request)
  if (mode === null) throw new OnlinePaymentUnavailableError('门店已暂停线上支付，请联系服务员')
  return mode
}

async function createGuestProviderAction(
  options: GuestCommerceServiceApiOptions,
  context: GuestRequestContext & { tableSessionId: string },
  payment: Payment,
  orderPublicId: string,
  clientIp: string,
  paymentMode: GuestCheckoutPaymentMode,
): Promise<OnlinePaymentAction> {
  if (payment.method === 'auth_code') {
    throw new ProviderPaymentMethodConflictError('本笔正在由员工扫描付款码收款，请勿从桌码重复支付')
  }
  if (payment.provider !== 'simulation' && payment.method !== 'jsapi') {
    throw new OnlinePaymentUnavailableError(
      paymentMode === 'alipay_jsapi'
        ? '顾客小程序仅支持支付宝内支付；收银二维码请由员工在收银设备上发起'
        : '顾客小程序仅支持微信内支付；收银二维码请由员工在收银设备上发起',
    )
  }
  try {
    return await options.onlinePayments.create({
      scope: context.scope,
      paymentId: payment.id,
      principal: guestPaymentPrincipal(context),
      clientIp,
      operatorId: 'MBOXGUEST',
      jsapiPayWay: paymentMode === 'alipay_jsapi' ? 'alipay' : 'wechat',
    })
  } catch (error) {
    if (error instanceof OnlinePaymentAlreadyResolvedError) {
      return resolvedPaymentAction(error, orderPublicId, paymentMode)
    }
    if (error instanceof PostarPaymentRejectedError) {
      return unavailablePaymentAction(payment, orderPublicId, 'failed', paymentFailureCode(error))
    }
    // The order/payment command already committed before this external call.
    // Return a typed failed presentation, rather than an opaque 5xx that
    // hides the order identifier and prevents the Mini Program from releasing
    // its own cancelled checkout.
    if (error instanceof OnlinePaymentUnavailableError) {
      return unavailablePaymentAction(payment, orderPublicId, 'failed', 'configuration_unavailable')
    }
    // The identity is preflighted before checkout, but it can still be
    // revoked between the committed order and the provider action request.
    // No provider charge has been created in this branch, so preserve the
    // public order id for the guest and staff to reconcile.
    if (error instanceof WechatPaymentIdentityRequiredError
      || error instanceof AlipayPaymentIdentityRequiredError) {
      return unavailablePaymentAction(payment, orderPublicId, 'failed', 'identity_rejected')
    }
    if (error instanceof PaymentCapturePendingError) return unavailablePaymentAction(payment, orderPublicId, 'pending')
    if (error instanceof ProviderPaymentInProgressError) return unavailablePaymentAction(payment, orderPublicId, 'pending')
    if (error instanceof ProviderPaymentUnknownError || error instanceof OnlinePaymentUnknownError) {
      return unavailablePaymentAction(payment, orderPublicId, 'unknown')
    }
    throw error
  }
}


function resolvedPaymentAction(
  resolved: OnlinePaymentAlreadyResolvedError, orderPublicId: string, paymentMode: GuestCheckoutPaymentMode,
): OnlinePaymentAction {
  return {
    paymentId: resolved.context.id, paymentPublicId: resolved.context.publicId,
    payableKind: resolved.context.payableKind, orderPublicId: resolved.context.orderPublicId ?? orderPublicId,
    status: 'resolved', terminalPaymentStatus: resolved.paymentStatus,
    presentation: paymentMode === 'alipay_jsapi' ? 'alipay_jsapi' : resolved.context.method === 'jsapi' ? 'jsapi' : 'qr',
    expiresAt: new Date().toISOString(), payload: null,
  }
}

async function recoverGuestBatchPayment(
  options: GuestCommerceServiceApiOptions, context: GuestRequestContext & {tableSessionId:string},
  key: string, publicIds: readonly string[],
): Promise<Awaited<ReturnType<PaymentProviderActionRepository['resolvePaymentContext']>>|null> {
  return options.transactions.run(context.scope, async transaction => {
    const receipt=(await transaction.query<{request_sha256:string;response_snapshot:{result:unknown}}>(`
      SELECT request_sha256,response_snapshot FROM mbox.idempotency_records
      WHERE tenant_id=$1 AND store_id=$2 AND operation_scope='payment.initiate'
        AND idempotency_key=$3 AND status='completed'
    `,[context.scope.tenantId,context.scope.storeId,key])).rows[0]
    if(!receipt)return null
    const value=jsonObject(receipt.response_snapshot.result)
    const id=readUuid(value.id,'原付款编号')
    const orderIds=(await transaction.query<{id:string}>(`
      SELECT id FROM mbox.orders WHERE tenant_id=$1 AND store_id=$2
        AND table_session_id=$3 AND public_id=ANY($4::text[]) ORDER BY id
    `,[context.scope.tenantId,context.scope.storeId,context.tableSessionId,publicIds])).rows.map(row=>row.id)
    const fingerprint=stableJson({orderIds,method:value.method,customerId:context.customerId,tableSessionId:context.tableSessionId})
    if(orderIds.length!==publicIds.length||receipt.request_sha256!==createHash('sha256').update(fingerprint).digest('hex')) {
      throw new IdempotencyConflictError('payment.initiate',key)
    }
    // Current guest/table authority remains mandatory even for an old receipt.
    // No balance, provider preflight or new-payment policy can erase a terminal result.
    return new PaymentProviderActionRepository(transaction,options.paymentActionSecret)
      .resolvePaymentContext(id,guestPaymentPrincipal(context))
  })
}

async function recoverTerminalSharedCheckout(
  options: GuestCommerceServiceApiOptions, context: GuestRequestContext & {tableSessionId:string},
  key: string, fingerprint: string,
): Promise<{value:SharedCartCheckoutResult;payment:OnlinePaymentAlreadyResolvedError}|null> {
  return options.transactions.run(context.scope, async transaction => {
    const receipt = (await transaction.query<{request_sha256:string;response_snapshot:{result:unknown}}>(`
      SELECT request_sha256,response_snapshot FROM mbox.idempotency_records
      WHERE tenant_id=$1 AND store_id=$2 AND operation_scope='guest.shared-cart.checkout'
        AND idempotency_key=$3 AND status='completed'
    `,[context.scope.tenantId,context.scope.storeId,key])).rows[0]
    if (!receipt) return null
    if (receipt.request_sha256 !== createHash('sha256').update(fingerprint).digest('hex')) {
      throw new GuestApiRequestError('IDEMPOTENCY_CONFLICT','原结账标识不能用于不同的请求，请恢复原操作',409)
    }
    if (!await lockBoundGuestTablePosition(transaction,context)) throw new GuestAuthenticationRequiredError()
    const value = sharedCartCheckoutCodec.decode(receipt.response_snapshot.result)
    const payment = await new PaymentProviderActionRepository(transaction,options.paymentActionSecret)
      .resolvePaymentContext(value.payment.id,guestPaymentPrincipal(context))
    if (!['succeeded','partially_refunded','refunded','failed','closed'].includes(payment.status)) return null
    const currentOrder = (await transaction.query<{status:typeof value.order.order.status;payment_status:typeof value.order.order.paymentStatus}>(`
      SELECT status,payment_status FROM mbox.orders
      WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND table_session_id=$4
    `,[context.scope.tenantId,context.scope.storeId,value.order.order.id,context.tableSessionId])).rows[0]
    if (!currentOrder) throw new GuestAuthenticationRequiredError()
    // Do not replace a later cart generation with the original empty receipt.
    const cart = await new GuestSharedCartRepository(transaction,context.customerId)
      .readOpen(context.tableSessionId,createSharedCartPublicId())
    return {value:{...value,cart,order:{...value.order,order:{...value.order.order,
      status:currentOrder.status,paymentStatus:currentOrder.payment_status}}},
      payment:new OnlinePaymentAlreadyResolvedError(payment,payment.status as NonNullable<OnlinePaymentAction['terminalPaymentStatus']>)}
  })
}

function unavailablePaymentAction(
  payment: Payment,
  orderPublicId: string,
  status: Extract<OnlinePaymentAction['status'], 'pending' | 'unknown' | 'failed'>,
  failureCode?: OnlinePaymentAction['failureCode'],
): OnlinePaymentAction {
  const presentation = payment.method === 'jsapi' ? 'jsapi'
    : payment.method === 'auth_code' ? 'barcode'
      : 'qr'
  return {
    paymentId: payment.id,
    paymentPublicId: payment.publicId,
    orderPublicId,
    status,
    presentation,
    expiresAt: new Date().toISOString(),
    payload: null,
    ...(failureCode === undefined ? {} : { failureCode }),
  }
}

function paymentFailureCode(error: Readonly<PostarPaymentRejectedError>): OnlinePaymentAction['failureCode'] {
  if (error.reason === 'IP_RISK_REJECTED') return 'network_rejected'
  if (error.reason === 'APPID_OPENID_MISMATCH' || error.reason === 'OPENID_INVALID') {
    return 'identity_rejected'
  }
  if (error.reason === 'MERCHANT_APPID_NOT_LINKED'
    || error.reason === 'MERCHANT_VERIFICATION_REQUIRED'
    || error.reason === 'MINIPROGRAM_PAYMENT_RESTRICTED') {
    return 'configuration_unavailable'
  }
  return 'provider_rejected'
}

function checkoutResponse(
  orderExecution: CommandExecution<SubmittedCommerceResult>,
  paymentExecution: CommandExecution<Payment>,
  mode: GuestCheckoutPaymentMode,
  providerAction: OnlinePaymentAction,
) {
  const order = orderExecution.value.order
  const payment = paymentExecution.value
  const billedItems = order.items.filter((item) => item.billable)
  const attentionRequired = Boolean(order.note?.trim()) || order.items.some((item) => Boolean(item.note?.trim()))
  return {
    data: {
      cart: {
        itemCount: billedItems.reduce((sum, item) => sum + item.quantity, 0),
        lineCount: billedItems.length,
        items: billedItems.map((item) => ({
          productId: item.productId,
          name: publicString(item.productSnapshot.name) ?? '',
          quantity: item.quantity,
          unitAmountMinor: item.unitPriceMinor,
          totalAmountMinor: item.totalAmountMinor,
          currency: item.currency,
          note: item.note,
        })),
      },
      order: {
        publicId: order.publicId,
        status: order.status,
        paymentStatus: order.paymentStatus,
        note: order.note,
        attentionRequired,
        kdsNotice: attentionRequired ? '备注已保存，付款成功后将在出品与配送页面重点提示' : null,
      },
      settlement: {
        subtotalAmountMinor: order.subtotalAmountMinor,
        discountAmountMinor: order.discountAmountMinor,
        payableAmountMinor: order.totalAmountMinor,
        currency: order.currency,
      },
      payment: {
        publicId: payment.publicId,
        mode: providerAction.presentation === 'alipay_jsapi'
          ? 'alipay_jsapi'
          : providerAction.presentation === 'jsapi'
            ? 'wechat_jsapi'
            : mode === 'simulation' ? 'simulation' : 'wechat_native_qr',
        provider: payment.provider,
        method: payment.method,
        status: providerAction.status === 'resolved' ? providerAction.terminalPaymentStatus
          : providerAction.status === 'failed' ? 'failed' : payment.status,
        simulated: mode === 'simulation',
        providerAction,
      },
    },
    meta: {
      replayed: orderExecution.replayed && paymentExecution.replayed,
      orderReplayed: orderExecution.replayed,
      paymentReplayed: paymentExecution.replayed,
    },
  }
}

function toGuestServiceCommandResult(
  result: GuestServiceRequestResult,
  requestType: GuestServiceRequestType,
): GuestServiceCommandResult {
  if (result.status === 'rate_limited') {
    return {
      status: result.status,
      requestType,
      taskPublicId: null,
      taskStatus: null,
      requestCount: null,
      workflow: null,
      dimension: result.dimension,
      retryAt: result.retryAt,
    }
  }
  return {
    status: result.status,
    requestType,
    taskPublicId: result.task.publicId,
    taskStatus: result.task.status,
    requestCount: result.requestCount,
    workflow: result.workflow,
    dimension: null,
    retryAt: null,
  }
}

function serviceBehaviorData(result: GuestServiceCommandResult): JsonObject {
  return {
    status: result.status,
    requestType: result.requestType,
    taskPublicId: result.taskPublicId,
    requestCount: result.requestCount,
    workflow: result.workflow,
    rateLimitDimension: result.dimension,
    retryAt: result.retryAt,
  }
}

function serviceResponse(result: GuestServiceCommandResult) {
  if (result.status === 'rate_limited') {
    return {
      status: result.status,
      message: '请求较多，这次尚未受理；请稍后恢复本次请求。',
      retryAt: result.retryAt,
    }
  }
  return {
    status: result.status,
    taskPublicId: result.taskPublicId,
    requestCount: result.requestCount,
    workflow: result.workflow,
    message: result.requestType === 'complaint'
      ? '已收到，值班经理会尽快到桌了解情况'
      : result.status === 'merged'
        ? '这件事我们记着呢，伙伴正在赶来'
        : '收到，我们马上来照顾您',
  }
}

function readGuestOrder(value: unknown): {
  items: Array<{ productId: string; quantity: number; note?: string | null; bundleSelections?: ReturnType<typeof readBundleSelections> }>
  note: string | null
  confirmedDuplicateOrderId: string | null
  checkoutUpgradeOfferPublicId: string | null
  recommendationPublicId: string | null
  selectedRecommendationProductId: string | null
} {
  const body = readStrictObject(value, '请求正文', [
    'items', 'note', 'confirmedDuplicateOrderId', 'checkoutUpgradeOfferPublicId',
    'recommendationPublicId', 'selectedRecommendationProductId',
  ])
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50) {
    throw new GuestApiRequestError('ORDER_ITEMS_INVALID', '请选择1至50项商品后再下单')
  }
  const seen = new Set<string>()
  const items = body.items.map((raw, index) => {
    const item = readStrictObject(raw, `items[${index}]`, ['productId', 'quantity', 'note', 'bundleSelections'])
    const productId = readUuid(item.productId, `items[${index}].productId`)
    if (seen.has(productId)) {
      throw new GuestApiRequestError('ORDER_DUPLICATE_PRODUCT', '相同商品请合并数量后再下单')
    }
    seen.add(productId)
    const quantity = readInteger(item.quantity, `items[${index}].quantity`, 1, 999)
    const note = readOptionalString(item.note, `items[${index}].note`, 300)
    const bundleSelections=readBundleSelections(item.bundleSelections,`items[${index}].bundleSelections`,quantity)
    return { productId, quantity, note, ...(bundleSelections.length>0?{ bundleSelections }: {}) }
  })
  const confirmedDuplicateOrderId = readOptionalString(
    body.confirmedDuplicateOrderId,
    'confirmedDuplicateOrderId',
    128,
  )
  if (confirmedDuplicateOrderId !== null && confirmedDuplicateOrderId.length < 8) {
    throw new GuestApiRequestError('DUPLICATE_CONFIRMATION_INVALID', '重复订单确认信息无效')
  }
  const checkoutUpgradeOfferPublicId = readOptionalString(
    body.checkoutUpgradeOfferPublicId,
    'checkoutUpgradeOfferPublicId',
    128,
  )
  if (checkoutUpgradeOfferPublicId !== null) {
    throw new GuestApiRequestError('CHECKOUT_UPGRADE_RECONFIRM_REQUIRED', '旧版升级建议已失效，请刷新购物车核对具体菜品后重新确认；尚未发起付款', 409)
  }
  const recommendationPublicId = readOptionalString(
    body.recommendationPublicId,
    'recommendationPublicId',
    128,
  )
  if (recommendationPublicId !== null && recommendationPublicId.length < 8) {
    throw new GuestApiRequestError('RECOMMENDATION_ATTRIBUTION_INVALID', '推荐编号无效')
  }
  const selectedRecommendationProductId = body.selectedRecommendationProductId === undefined
    || body.selectedRecommendationProductId === null
    ? null
    : readUuid(body.selectedRecommendationProductId, 'selectedRecommendationProductId')
  if ((recommendationPublicId === null) !== (selectedRecommendationProductId === null)) {
    throw new GuestApiRequestError(
      'RECOMMENDATION_ATTRIBUTION_INVALID',
      '推荐编号和所选推荐商品必须同时提供',
    )
  }
  return {
    items,
    note: readOptionalString(body.note, 'note', 500),
    confirmedDuplicateOrderId,
    checkoutUpgradeOfferPublicId,
    recommendationPublicId,
    selectedRecommendationProductId,
  }
}

function readSharedCartAdjustment(value: unknown): {
  productId: string
  delta: number
  expectedGeneration: number
  expectedVersion: number
  bundleSelections: ReturnType<typeof readBundleSelections>
  issuedCouponBenefitId?: string
} {
  const body = readStrictObject(value, '共享购物车请求', [
    'productId', 'delta', 'expectedGeneration', 'expectedVersion', 'bundleSelections','issuedCouponBenefitId',
  ])
  const delta=readInteger(body.delta, 'delta', -99, 99)
  return {
    productId: readUuid(body.productId, 'productId'),
    delta,
    expectedGeneration: readInteger(body.expectedGeneration, 'expectedGeneration', 1, 2_147_483_647),
    expectedVersion: readInteger(body.expectedVersion, 'expectedVersion', 0, 2_147_483_647),
    bundleSelections:readBundleSelections(body.bundleSelections,'bundleSelections',Math.max(0,delta)),
    ...(body.issuedCouponBenefitId===undefined?{}:{issuedCouponBenefitId:readUuid(body.issuedCouponBenefitId,'issuedCouponBenefitId')}),
  }
}

function readBundleSelections(value:unknown,label:string,maxUnits:number){
  if(value===undefined||value===null)return []
  if(!Array.isArray(value)||value.length>maxUnits) {
    throw new GuestApiRequestError('BUNDLE_SELECTION_INVALID',`${label}与新增套餐数量不一致`,400)
  }
  return value.map((rawUnit,unitIndex)=>{
    const unit=readStrictObject(rawUnit,`${label}[${unitIndex}]`,['groups'])
    if(!Array.isArray(unit.groups)||unit.groups.length<1||unit.groups.length>20) {
      throw new GuestApiRequestError('BUNDLE_SELECTION_INVALID','套餐选择组无效',400)
    }
    return { groups:unit.groups.map((rawGroup,groupIndex)=>{
      const group=readStrictObject(rawGroup,`${label}[${unitIndex}].groups[${groupIndex}]`,['groupId','productIds'])
      if(!Array.isArray(group.productIds)||group.productIds.length<1||group.productIds.length>20) {
        throw new GuestApiRequestError('BUNDLE_SELECTION_INVALID','套餐所选菜品无效',400)
      }
      return { groupId:readUuid(group.groupId,'groupId'),
        productIds:group.productIds.map((productId)=>readUuid(productId,'selectedProductId')) }
    }) }
  })
}

function readSharedCartClear(value: unknown): {
  expectedGeneration: number
  expectedVersion: number
} {
  const body = readStrictObject(value, '清空共享购物车请求', ['expectedGeneration', 'expectedVersion'])
  return {
    expectedGeneration: readInteger(body.expectedGeneration, 'expectedGeneration', 1, 2_147_483_647),
    expectedVersion: readInteger(body.expectedVersion, 'expectedVersion', 0, 2_147_483_647),
  }
}

function readSharedCartBundleSelectionReplacement(value:unknown):{
  expectedGeneration:number
  expectedVersion:number
  portionId?:string
  bundleSelection:ReturnType<typeof readBundleSelections>[number]
}{
  const body=readStrictObject(value,'修改套餐选择请求',[
    'expectedGeneration','expectedVersion','bundleSelection','portionId',
  ])
  const bundleSelection=readBundleSelections(
    body.bundleSelection===undefined?undefined:[body.bundleSelection],
    'bundleSelection',1,
  )[0]
  if(!bundleSelection){
    throw new GuestApiRequestError('BUNDLE_SELECTION_INVALID','套餐选择不能为空',400)
  }
  return {
    expectedGeneration:readInteger(body.expectedGeneration,'expectedGeneration',1,2_147_483_647),
    expectedVersion:readInteger(body.expectedVersion,'expectedVersion',0,2_147_483_647),
    bundleSelection,
    ...(body.portionId===undefined?{}:{portionId:readUuid(body.portionId,'portionId')}),
  }
}

function readSharedCartCheckout(value: unknown): {
  expectedLocationVersion?:number
  expectedMinimumMinor?:number
  lineNotes: CheckoutLineNote[]
  couponQuoteId:string|null
  expectedGeneration: number
  expectedVersion: number
  note: string | null
  confirmedDuplicateOrderId: string | null
  checkoutUpgradeOfferPublicId: string | null
  recommendationPublicId: string | null
  selectedRecommendationProductId: string | null
} {
  const body = readStrictObject(value, '共享购物车结账请求', [
    'lineNotes','expectedLocationVersion','expectedMinimumMinor',
    'couponQuoteId',
    'expectedGeneration', 'expectedVersion', 'note', 'confirmedDuplicateOrderId', 'checkoutUpgradeOfferPublicId',
    'recommendationPublicId', 'selectedRecommendationProductId',
  ])
  const confirmedDuplicateOrderId = readOptionalString(
    body.confirmedDuplicateOrderId, 'confirmedDuplicateOrderId', 128,
  )
  if (confirmedDuplicateOrderId !== null && confirmedDuplicateOrderId.length < 8) {
    throw new GuestApiRequestError('DUPLICATE_CONFIRMATION_INVALID', '重复订单确认信息无效')
  }
  const checkoutUpgradeOfferPublicId = readOptionalString(
    body.checkoutUpgradeOfferPublicId, 'checkoutUpgradeOfferPublicId', 128,
  )
  if (checkoutUpgradeOfferPublicId !== null) {
    throw new GuestApiRequestError('CHECKOUT_UPGRADE_RECONFIRM_REQUIRED', '旧版升级建议已失效，请刷新购物车核对具体菜品后重新确认；尚未发起付款', 409)
  }
  const couponQuoteId=body.couponQuoteId===undefined||body.couponQuoteId===null?null:readUuid(body.couponQuoteId,'couponQuoteId')
  if(couponQuoteId&&checkoutUpgradeOfferPublicId)throw new GuestApiRequestError('COUPON_UPGRADE_REQUOTE_REQUIRED','请先确认套餐选择再重新获取券报价，不能把原套餐报价用于另一款套餐')
  const recommendationPublicId = readOptionalString(
    body.recommendationPublicId, 'recommendationPublicId', 128,
  )
  if (recommendationPublicId !== null && recommendationPublicId.length < 8) {
    throw new GuestApiRequestError('RECOMMENDATION_ATTRIBUTION_INVALID', '推荐编号无效')
  }
  const selectedRecommendationProductId = body.selectedRecommendationProductId === undefined
    || body.selectedRecommendationProductId === null
    ? null
    : readUuid(body.selectedRecommendationProductId, 'selectedRecommendationProductId')
  if ((recommendationPublicId === null) !== (selectedRecommendationProductId === null)) {
    throw new GuestApiRequestError(
      'RECOMMENDATION_ATTRIBUTION_INVALID', '推荐编号和所选推荐商品必须同时提供',
    )
  }
  return {
    expectedLocationVersion:body.expectedLocationVersion===undefined?undefined:readInteger(body.expectedLocationVersion,'expectedLocationVersion',0,2_147_483_647),
    expectedMinimumMinor:body.expectedMinimumMinor===undefined?undefined:readInteger(body.expectedMinimumMinor,'expectedMinimumMinor',0,100_000_000),
    lineNotes: readCheckoutLineNotes(body.lineNotes),
    expectedGeneration: readInteger(body.expectedGeneration, 'expectedGeneration', 1, 2_147_483_647),
    expectedVersion: readInteger(body.expectedVersion, 'expectedVersion', 0, 2_147_483_647),
    note: readOptionalString(body.note, 'note', 500),
    confirmedDuplicateOrderId,
    couponQuoteId,
    checkoutUpgradeOfferPublicId,
    recommendationPublicId,
    selectedRecommendationProductId,
  }
}

function readCheckoutLineNotes(value: unknown): CheckoutLineNote[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) throw new GuestApiRequestError('CART_NOTE_INVALID', '菜品备注数量无效')
  const seen = new Set<string>()
  return value.map(raw => {
    const entry = readStrictObject(raw, '菜品备注', ['portionId', 'note'])
    const portionId = readUuid(entry.portionId, 'portionId')
    if (seen.has(portionId)) throw new GuestApiRequestError('CART_NOTE_INVALID', '同一份菜品不能重复填写备注')
    seen.add(portionId)
    return { portionId, note: readOptionalString(entry.note, 'note', 300) || '' }
  })
}

function readServiceRequest(value: unknown): {
  requestType: GuestServiceRequestType
  detail: string | null
  relatedOrderPublicId: string | null
} {
  const body = readStrictObject(value, '请求正文', ['requestType', 'detail', 'relatedOrderPublicId'])
  if (typeof body.requestType !== 'string'
    || !['call_staff', 'complaint', 'custom'].includes(body.requestType)) {
    throw new GuestApiRequestError('SERVICE_REQUEST_INVALID', '请选择需要的服务类型')
  }
  const requestType = body.requestType as GuestServiceRequestType
  const detail = readOptionalString(body.detail, 'detail', 500)
  if (requestType === 'custom' && (detail === null || detail.length < 2)) {
    throw new GuestApiRequestError('SERVICE_DETAIL_REQUIRED', '请简单说说您需要什么，我们好马上安排')
  }
  const relatedOrderPublicId = body.relatedOrderPublicId === undefined || body.relatedOrderPublicId === null
    ? null : readPublicId(body.relatedOrderPublicId, 'relatedOrderPublicId')
  if (relatedOrderPublicId !== null && requestType !== 'complaint' && (requestType !== 'call_staff' || detail !== null)) {
    throw new GuestApiRequestError('SERVICE_REQUEST_INVALID', '只有订单问题可以关联订单')
  }
  return { requestType, detail, relatedOrderPublicId }
}

function readServiceFeedback(value: unknown): GuestServiceFeedbackAction {
  const body = readStrictObject(value, '请求正文', ['action'])
  if (body.action !== 'confirm' && body.action !== 'escalate') {
    throw new GuestApiRequestError('SERVICE_FEEDBACK_INVALID', '请选择确认完成或再次催办')
  }
  return body.action
}

function readMood(value: unknown): GuestMood {
  const body = readStrictObject(value, '请求正文', ['mood'])
  if (typeof body.mood !== 'string' || !MOODS.has(body.mood as GuestMood)) {
    throw new GuestApiRequestError('MOOD_INVALID', '请选择当前最符合您的状态')
  }
  return body.mood as GuestMood
}

function readMenuQuery(value: unknown): { search: string; categoryCode: string | null; limit: number; offset: number } {
  const query = jsonObject(value)
  const allowed = new Set(['search', 'categoryCode', 'limit', 'offset'])
  for (const key of Object.keys(query)) {
    if (!allowed.has(key)) throw new GuestApiRequestError('MENU_QUERY_INVALID', `不支持的菜单查询条件: ${key}`)
  }
  return {
    search: readOptionalString(query.search, 'search', 80) ?? '',
    categoryCode: readOptionalString(query.categoryCode, 'categoryCode', 64),
    limit: query.limit === undefined ? 50 : readIntegerString(query.limit, 'limit', 1, 100),
    offset: query.offset === undefined ? 0 : readIntegerString(query.offset, 'offset', 0, 10_000),
  }
}

function readIdempotencyKey(request: FastifyRequest): string {
  const header = request.headers['idempotency-key']
  if (Array.isArray(header) || typeof header !== 'string'
    || header.trim().length < 8 || header.trim().length > 128) {
    throw new GuestApiRequestError('IDEMPOTENCY_KEY_REQUIRED', '请求标识缺失，请刷新后重试')
  }
  return header.trim()
}

function guestActor(context: GuestRequestContext): AuditActor {
  return { type: 'guest', ref: context.actorRef }
}

function guestPaymentPrincipal(context: GuestRequestContext & { tableSessionId: string }) {
  return {
    type:'guest' as const,
    tableSessionId:context.tableSessionId,
    customerId:context.customerId,
    guestSessionId:requireGuestSessionIdFromActorRef(context.actorRef),
  }
}

function deterministicPublicId(kind: 'order' | 'payment' | 'service', seed: string): string {
  const prefix = kind === 'order' ? 'O' : kind === 'payment' ? 'P' : 'S'
  return `${prefix}${createHash('sha256').update(seed).digest('hex').slice(0, 32)}`
}

function readPublicId(value: unknown, name: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9-]{8,128}$/.test(value)) {
    throw new GuestApiRequestError('INVALID_PUBLIC_ID', `${name}格式无效`)
  }
  return value
}

function paymentFromContext(value: Awaited<ReturnType<PaymentProviderActionRepository['resolvePaymentContext']>>): Payment {
  return {
    id: value.id,
    payableKind: value.payableKind,
    orderId: value.orderId,
    activityRegistrationId: null,
    activityRegistrationCycle: null,
    publicId: value.publicId,
    provider: value.provider,
    providerTransactionId: value.providerTransactionId,
    settlementChannel: null,
    method: value.method,
    amountMinor: value.amountMinor,
    currency: value.currency,
    status: value.status as Payment['status'],
    providerSnapshot: {},
    retryReleasedAt: null,
    retryReleaseReason: null,
    succeededAt: null,
    createdAt: value.createdAt,
    updatedAt: value.createdAt,
  }
}

class GuestApiRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode = 400,
  ) {
    super(message)
    this.name = 'GuestApiRequestError'
  }
}

async function handleRoute(reply: FastifyReply, operation: () => Promise<unknown>): Promise<unknown> {
  try {
    return await operation()
  } catch (error) {
    const cause=error instanceof NativeCommandNotCommittedError ? error.original : error
    if(cause instanceof AssistedPointsReplacedError)return reply.code(409).send({error:{code:'ASSISTED_POINTS_REPLACED',message:cause.message,commitDisposition:'not_committed'}})
    if(error instanceof NativeCommandNotCommittedError && (error.original instanceof PricingAuthorizationDeniedError||error.original instanceof CheckoutCartPricingError||error.original instanceof GuestAuthenticationRequiredError))return reply.code(409).send({error:{code:'NATIVE_BUSINESS_NOT_COMMITTED',message:error.original.message,commitDisposition:'not_committed'}})
    // A durable receipt records a rolled-back attempt. Preserve the original
    // business classifier (duplicate confirmation, stock, table credit, etc.).
    if(error instanceof NativeCommandNotCommittedError)return handleRoute(reply,async()=>{throw error.original})
    if (error instanceof InventoryReturnCostProjectionBusyError) {
      return reply.code(503).send({ error: { code: error.code, message: error.message, retryable: true } })
    }
    if (error instanceof GuestServiceReceiptUnattributedError) {
      return reply.code(409).send({ error: { code: 'GUEST_SERVICE_RECEIPT_REVIEW_REQUIRED', message: error.message } })
    }
    if (error instanceof IdempotencyReceiptUnavailableError) return reply.code(409).send({error:{code:'IDEMPOTENCY_RECEIPT_UNAVAILABLE',message:'原支付请求需要核对，请查询原付款；旧请求不会重新收款。'}})
    if (error instanceof IdempotencyConflictError || error instanceof IdempotencyInProgressError) {
      return reply.code(409).send({ error: {
        code: error instanceof IdempotencyConflictError ? 'IDEMPOTENCY_CONFLICT' : 'IDEMPOTENCY_IN_PROGRESS',
        message: '原请求正在确认或内容不一致，请恢复原请求，不要重复提交。',
      } })
    }
    if(error instanceof IssuedCouponPromiseError)return reply.code(422).send({ok:false,error:{code:'ISSUED_COUPON_UNAVAILABLE',message:error.message}})
    if(error instanceof CheckoutCartPricingError||error instanceof CouponCalendarError||error instanceof StackingPricingError||error instanceof PricingAuthorizationDeniedError||error instanceof BenefitUnavailableError||error instanceof BenefitOwnershipError){
      return reply.code(409).send({error:{code:'CHECKOUT_COUPON_RECONFIRM_REQUIRED',message:error instanceof BenefitOwnershipError?'优惠券不属于当前会员，请重新选择':error.message}})
    }
    if (error instanceof StaleCheckoutLineNoteError) return reply.code(409).send({error:{code:'CART_NOTE_STALE',message:error.message}})
    if (error instanceof GuestCollectionOrderUnavailableError) return reply.code(409).send({error:{code:'ORDER_COLLECTION_UNAVAILABLE',message:error.message}})
    if (error instanceof GuestApiRequestError) {
      if (reply.request.routeOptions.url?.endsWith('/guest/shared-cart/checkout')) {
        reply.log.info({ event: 'guest_checkout_rejected', code: error.code }, 'Guest checkout rejected')
      }
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } })
    }
    // A transfer can commit between authentication and the write-side position lock.
    const verified = verifiedGuestRequests.get(reply.request)
    if (verified && (error instanceof GuestAuthenticationRequiredError || error instanceof GuestTablePositionChangedError)) {
      try { await verified.resolveGuestContext(reply.request) }
      catch (current) { if (current instanceof GuestTableTransferredError) return reply.code(409).send({error:{code:current.code,message:current.message}}) }
    }
    if (error instanceof GuestTableTransferredError) {
      return reply.code(409).send({ error: { code: error.code, message: error.message } })
    }
    if (error instanceof GuestAuthenticationRequiredError
      || error instanceof GuestDeviceBindingError
      || error instanceof ReservationGuestSessionInvalidError
      || error instanceof GuestSessionInvalidError) {
      return reply.code(401).send({ error: { code: 'GUEST_SESSION_INVALID', message: error.message } })
    }
    if (error instanceof GuestStoreScopeError) {
      return reply.code(403).send({ error: { code: 'STORE_ACCESS_FORBIDDEN', message: error.message } })
    }
    if (error instanceof GuestOrderPaymentAccessError) {
      if (error.reason === 'guest_not_at_current_table') {
        return reply.code(401).send({ error: { code: 'GUEST_SESSION_INVALID', message: error.message } })
      }
      return reply.code(409).send({ error: { code: 'GUEST_ORDER_ACCESS_FORBIDDEN', message: error.message } })
    }
    if (error instanceof GuestCapabilityDeniedError) {
      return reply.code(403).send({ error: { code: 'GUEST_CAPABILITY_DENIED', message: '当前入口不能执行这项操作' } })
    }
    if (error instanceof GuestBehaviorSessionUnavailableError
      || error instanceof GuestServiceSessionUnavailableError
      || error instanceof TableSessionUnavailableForOrderError
      || error instanceof GuestTableSessionEndedError
      || error instanceof GuestTablePositionChangedError) {
      return reply.code(409).send({ error: { code: 'TABLE_SESSION_ENDED', message: '这桌已经结束服务，请重新扫描桌面二维码' } })
    }
    if (error instanceof GuestServiceRequestNotFoundError) {
      return reply.code(404).send({ error: { code: 'SERVICE_REQUEST_NOT_FOUND', message: error.message } })
    }
    if (error instanceof GuestServiceFeedbackStateError) {
      return reply.code(409).send({ error: { code: 'SERVICE_FEEDBACK_STATE_CONFLICT', message: error.message } })
    }
    if (error instanceof ProductSaleQuantityUnavailableError) return reply.code(409).send({error:{code:'PRODUCT_SALE_QUANTITY_UNAVAILABLE',message:error.reason}})
    if(error instanceof TablePrepaymentError)return reply.code(409).send({error:{code:error.code,message:error.message}})
    if (error instanceof DiningTicketRequiredError) return reply.code(409).send({error:{code:'DINING_TICKET_REQUIRED',message:error.message}})
    if (error instanceof TableMinimumSpendNotMetError) return reply.code(409).send({error:{code:'TABLE_MINIMUM_SPEND_NOT_MET',message:error.message,details:error.details}})
    if (error instanceof OrderProductUnavailableError) {
      return reply.code(409).send({ error: { code: 'PRODUCT_UNAVAILABLE', message: '有商品暂时无法供应，请返回购物车调整后再试' } })
    }
    if (error instanceof GuestCartProtocolVersionError) {
      return reply.code(409).send({ error: { code: 'CART_PROTOCOL_UPGRADE_REQUIRED', message: error.message } })
    }
    if (error instanceof FulfillmentCapacityUnavailableError) {
      return reply.code(409).send({ error: { code: error.code, message: error.message } })
    }
    if (error instanceof CustomerExperienceRequestError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } })
    }
    if (error instanceof GuestOrderDuplicateConfirmationRequiredError) {
      return reply.code(409).send({ error: {
        code: 'GUEST_ORDER_DUPLICATE_CONFIRMATION_REQUIRED',
        message: error.message,
        details: {
          conflictingOrderId: error.conflictingOrderPublicId,
          conflictingOrderCreatedAt: error.conflictingOrderCreatedAt,
        },
      } })
    }
    if (error instanceof GuestOrderRateLimitedError) {
      return reply.code(429).send({ error: {
        code: 'GUEST_ORDER_RATE_LIMITED',
        message: error.message,
        retryAt: error.retryAt,
        details: { dimension: error.dimension },
      } })
    }
    if (error instanceof PaymentCapturePendingError) return reply.code(409).send({error:{code:error.code,message:error.message}})
    if (error instanceof GuestCheckoutCaptureConfirmedError) {
      return reply.code(409).send({ error: { code: 'GUEST_CHECKOUT_ALREADY_PAID', message: error.message } })
    }
    if (error instanceof OrderNotPayableError) {
      return reply.code(409).send({ error: { code: 'ORDER_NOT_PAYABLE', message: '订单已提交，但当前无法创建支付，请稍后重试或呼叫服务员' } })
    }
    if (error instanceof ProviderPaymentInProgressError) {
      return reply.code(409).send({ error: { code: 'PAYMENT_IN_PROGRESS', message: error.message } })
    }
    if (error instanceof ProviderPaymentMethodConflictError) {
      return reply.code(409).send({ error: { code: 'PAYMENT_METHOD_LOCKED', message: error.message } })
    }
    if (error instanceof ProviderPaymentUnknownError || error instanceof OnlinePaymentUnknownError) {
      return reply.code(409).send({ error: { code: 'PAYMENT_STATUS_UNKNOWN', message: error.message } })
    }
    if (error instanceof WechatPaymentIdentityRequiredError) {
      return reply.code(409).send({ error: { code: 'WECHAT_IDENTITY_REQUIRED', message: error.message } })
    }
    if (error instanceof OnlinePaymentUnavailableError) {
      return reply.code(503).send({ error: { code: 'ONLINE_PAYMENT_UNAVAILABLE', message: error.message } })
    }
    if (error instanceof GuestSharedCartVersionConflictError) {
      return reply.code(409).send({ error: {
        code: 'SHARED_CART_VERSION_CONFLICT',
        message: error.message,
        ...(error.latestCart === null ? {} : { details: { latestSharedCart: publicSharedCart(error.latestCart) } }),
      } })
    }
    if (error instanceof GuestSharedCartEmptyError) {
      return reply.code(409).send({ error: { code: 'SHARED_CART_EMPTY', message: error.message } })
    }
    if (error instanceof GuestSharedCartOperationConflictError) {
      return reply.code(409).send({ error: { code: 'SHARED_CART_OPERATION_CONFLICT', message: error.message } })
    }
    if (error instanceof GuestSharedCartLimitError) {
      return reply.code(409).send({ error: { code: 'SHARED_CART_LIMIT_EXCEEDED', message: error.message } })
    }
    if (error instanceof GuestSharedCartRateLimitedError) {
      return reply.code(429).send({ error: { code: 'SHARED_CART_RATE_LIMITED', message: error.message } })
    }
    if (error instanceof GuestSharedCartFrozenError) {
      return reply.code(423).send({ error: { code: 'SHARED_CART_WRITES_FROZEN', message: error.message } })
    }
    if (error instanceof PostarPaymentRejectedError) {
      return reply.code(409).send({ error: { code: 'PROVIDER_PAYMENT_REJECTED', message: '支付机构未受理本次付款，请核对后重试' } })
    }
    if (error instanceof TypeError) {
      if (reply.request.routeOptions.url?.endsWith('/guest/shared-cart/checkout')) {
        reply.log.info({ event: 'guest_checkout_rejected', code: 'INVALID_REQUEST' }, 'Guest checkout rejected')
      }
      return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: error.message } })
    }
    reply.log.error({ err: error }, 'normalized guest commerce/service API failed')
    return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: '暂时没有处理成功，请稍后再试' } })
  }
}

function readStrictObject(value: unknown, name: string, allowedKeys: readonly string[]): JsonObject {
  const object = jsonObject(value)
  const allowed = new Set(allowedKeys)
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) {
      throw new GuestApiRequestError('UNTRUSTED_FIELD', `${name}不允许提交字段: ${key}`)
    }
  }
  return object
}

function jsonObject(value: unknown): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as JsonObject
    : {}
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readUuid(value: unknown, name: string): string {
  if (typeof value !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new GuestApiRequestError('INVALID_UUID', `${name}格式无效`)
  }
  return value
}

function readInteger(value: unknown, name: string, minimum: number, maximum: number): number {
  if (!Number.isInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new GuestApiRequestError('INVALID_NUMBER', `${name}必须是${minimum}至${maximum}之间的整数`)
  }
  return value as number
}

function readIntegerString(value: unknown, name: string, minimum: number, maximum: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return readInteger(parsed, name, minimum, maximum)
}

function readOptionalString(value: unknown, name: string, maximum: number): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.trim().length > maximum) {
    throw new GuestApiRequestError('INVALID_TEXT', `${name}格式无效或超过${maximum}个字符`)
  }
  return value.trim()
}

function publicString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function publicStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string').slice(0, 20)
  if (typeof value === 'string') return value.split(/[,，]/).map((item) => item.trim()).filter(Boolean).slice(0, 20)
  return []
}

function publicRecommendationScene(value: unknown): string | null {
  const snapshot = jsonObject(value)
  const allowed = new Set(['unsure', 'date', 'brothers', 'besties', 'friends', 'business', 'celebration'])
  const candidates = [snapshot.recommendationScene, snapshot.scene, snapshot.occasion]
  return candidates.find((candidate): candidate is string => typeof candidate === 'string' && allowed.has(candidate)) ?? null
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`)
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

const guestServiceResultCodec: JsonCodec<GuestServiceCommandResult> = {
  encode: (value) => ({ ...value }),
  decode: (value) => {
    const row = jsonObject(value)
    if (typeof row.status !== 'string' || typeof row.requestType !== 'string') {
      throw new TypeError('Stored guest service result is invalid')
    }
    return row as unknown as GuestServiceCommandResult
  },
}

const guestServiceFeedbackCodec: JsonCodec<GuestServiceFeedbackResult> = {
  encode: (value) => ({ ...value }),
  decode: (value) => {
    const row = jsonObject(value)
    if (typeof row.taskId !== 'string'
      || typeof row.publicId !== 'string'
      || (row.action !== 'confirm' && row.action !== 'escalate')
      || typeof row.taskStatus !== 'string'
      || typeof row.changed !== 'boolean'
      || typeof row.occurredAt !== 'string') {
      throw new TypeError('Stored guest service feedback result is invalid')
    }
    return row as unknown as GuestServiceFeedbackResult
  },
}

const guestMoodResultCodec: JsonCodec<GuestMoodCommandResult> = {
  encode: (value) => ({ ...value }),
  decode: (value) => {
    const row = jsonObject(value)
    if (row.recorded !== true || typeof row.mood !== 'string' || typeof row.occurredAt !== 'string') {
      throw new TypeError('Stored guest mood result is invalid')
    }
    return row as unknown as GuestMoodCommandResult
  },
}
