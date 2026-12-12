import {readCheckoutQuote} from './checkout-quote-reader.js'
import { tableManagementApiPlugin } from './table-management-api.js'
import { TableManagementCommandService } from './table-management-repository.js'
import { GuestSessionService, hashTableQrCredential } from './guest-session-repository.js'
import { GuestRequestContextResolver, HeaderGuestDeviceFingerprintResolver } from './guest-request-context.js'
import { ChannelDistributionRepository } from './channel-distribution-repository.js'
import { TablePrepaymentRepository } from './table-prepayment-repository.js'
import { grantFixtureStaffPermissions } from './staff-permission.test-helper.js'
import {ProfitQueryService} from './profit-query-service.js'
import { CustomerExperienceService } from './customer-experience-service.js'
import { MembershipConfigurationDraftService } from './membership-configuration-draft-service.js'
import { PostgresMembershipConfigurationDraftRepository } from './membership-configuration-draft-repository.js'
import {CommerceCommandService} from './commerce-command-service.js'
import {guestCommerceServiceApiPlugin} from './guest-commerce-service-api.js'
import {ItemAfterSalesCommandService} from './item-after-sales-command-service.js'
import {ItemAfterSalesOperatingEffects} from './item-after-sales-operating-effects.js'
import {ItemAfterSalesQuery} from './item-after-sales-query.js'
import {PaymentFulfillmentRepository} from './payment-fulfillment-repository.js'
import {CheckoutPointsRepository} from './checkout-points-repository.js'
import Fastify from 'fastify'
import {NormalizedCommandExecutor,appendOutboxMessage} from './command-executor.js'
import {loadGuestTableOrders} from './guest-table-orders-query.js'
import {readCheckoutPrintSummary} from './checkout-print-summary.js'
import {PrintTicketSourceRepository} from './print-ticket-source.js'
import {nativeMemberGiftApiPlugin} from './native-member-gift-api.js'
import {loadGiftBenefitProducts} from './gift-benefit-products.js'
import {assertRuntimeDatabasePool} from './runtime-database-identity.js'
import {randomUUID} from 'node:crypto'
import {beforeAll,afterAll,describe,it,expect} from 'vitest'
import {Pool} from 'pg'
import {runNormalizedMigrations} from '../migrate-normalized.js'
import {ScopedPostgresTransactionRunner,type PostgresPool} from './transaction-runner.js'
import {MemberGiftCampaignRepository} from './member-gift-campaign-repository.js'
import {CouponCalendarRepository} from './coupon-calendar-repository.js'
import {CustomerRepository,CustomerCommandService} from './customer-repository.js'
import {MemberGiftDeliveryWorker} from './member-gift-delivery-worker.js'
import {MemberCardRepository} from './member-card-repository.js'
import {StackingPricingDraftRepository} from './stacking-pricing-draft-repository.js'
import {DEFAULT_STACKING_POLICY} from './stacking-pricing.js'
import {CheckoutCouponRepository} from './checkout-coupon-repository.js'
import {CheckoutUpgradePricingRepository} from './checkout-upgrade-pricing-repository.js'
import {CheckoutUpgradeManagementRepository} from './checkout-upgrade-management-repository.js'
import {CheckoutUpgradeEvaluationRepository} from './checkout-upgrade-evaluation-repository.js'
import {CheckoutUpgradeOpportunityRepository} from './checkout-upgrade-opportunity-repository.js'
import {BenefitRepository,BenefitCommandService} from './benefit-repository.js'
import {customerBenefitApiPlugin} from './customer-benefit-api.js'
import {createGiftOrderPort} from './gift-order-fulfillment.js'
import type {GuestSharedCart} from './guest-shared-cart-repository.js'
import {CheckoutCouponQuoteRepository} from './checkout-coupon-quote-repository.js'
import {GuestSharedCartRepository} from './guest-shared-cart-repository.js'
import {seedActiveGuestTableAuthority} from './guest-table-authority.test-helper.js'
import {PricingAuthorizationPolicy} from './pricing-authorization-policy.js'
import {PostgresPricingAuthority} from './postgres-pricing-authority.js'
import {OrderRepository} from './order-repository.js'
import {saveProductServiceWindow} from './product-service-window-repository.js'
import {DEFAULT_PRODUCT_SERVICE_WINDOW} from '../../src/shared/product-service-window.js'
import {validateProductPaymentWindow} from './product-payment-window.js'
import {CheckoutCouponLifecycleRepository,noCouponFulfillmentHistorySql} from './checkout-coupon-lifecycle-repository.js'
import {PaymentRepository} from './payment-repository.js'
import {PaymentCommandService} from './payment-command-service.js'
import {NormalizedPaymentCapabilityAuthorization} from './payment-security-policy.js'
import {NormalizedProviderObservationAuthority,VerifiedProviderObservationService} from './provider-verification-observation.js'
import {CheckoutCouponRecoveryWorker} from './checkout-coupon-recovery-worker.js'
import {CheckoutCouponRefundReviewRepository,cashierCouponRefundReviewCountSql} from './checkout-coupon-refund-review-repository.js'
const url=process.env.TEST_NORMALIZED_DATABASE_URL
const runtimeUrl=process.env.TEST_NORMALIZED_RUNTIME_DATABASE_URL
;(url&&runtimeUrl?describe:describe.skip)('published member gift campaign delivery',()=>{
  const tenantId=randomUUID(),storeId=randomUUID(),editor=randomUUID(),approver=randomUUID(),publisher=randomUUID(),denied=randomUUID(),role=randomUUID(),productId=randomUUID()
  const scope={tenantId,storeId},businessDate='2026-09-09'
  let runtime:Pool
  let pool:Pool,runner:ScopedPostgresTransactionRunner,calendarId:string
  const run=<T>(action:(repo:MemberGiftCampaignRepository)=>Promise<T>)=>runner.run(scope,tx=>action(new MemberGiftCampaignRepository(tx)))
  beforeAll(async()=>{
    await runNormalizedMigrations(url!);pool=new Pool({connectionString:url,max:8});runtime=new Pool({connectionString:runtimeUrl,options:'-c search_path=pg_catalog',max:8});await assertRuntimeDatabasePool(runtime,runtimeUrl!);runner=new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool)
    await pool.query("INSERT INTO mbox.tenants(id,code,name) VALUES($1,$2,'Gift test')",[tenantId,`gift-${tenantId.slice(0,8)}`])
    await pool.query("INSERT INTO mbox.stores(id,tenant_id,code,name) VALUES($1,$2,'gift-test','Gift test')",[storeId,tenantId])
    for(const [id,code] of [[editor,'EDITOR'],[approver,'APPROVER'],[publisher,'PUBLISHER'],[denied,'DENIED']])await pool.query('INSERT INTO mbox.employees(id,tenant_id,store_id,employee_code,display_name) VALUES($1,$2,$3,$4,$4)',[id,tenantId,storeId,code])
    await pool.query("INSERT INTO mbox.roles(id,tenant_id,store_id,code,name) VALUES($1,$2,$3,'GIFT_REVIEW','Gift review')",[role,tenantId,storeId])
    for(const employeeId of [editor,approver,publisher])await pool.query("INSERT INTO mbox.employee_roles(tenant_id,store_id,employee_id,role_id,starts_at) VALUES($1,$2,$3,$4,clock_timestamp()-interval '1 minute')",[tenantId,storeId,employeeId,role])
    for(const code of ['loyalty.configuration.edit','loyalty.configuration.view','loyalty.configuration.approve','loyalty.policy.publish','member.card.manage','member.card.review','loyalty.redemption.fulfill','table.view_all','loyalty.account.view']){
      await pool.query('INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name) VALUES($1,$2,$3,$3) ON CONFLICT(tenant_id,store_id,code) DO NOTHING',[tenantId,storeId,code])
      await pool.query('INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id) SELECT $1,$2,$3,id FROM mbox.staff_permission_definitions WHERE tenant_id=$1 AND store_id=$2 AND code=$4',[tenantId,storeId,role,code])
    }
    await pool.query("INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,fulfillment_station,cost_amount_minor) VALUES($1,$2,$3,'GIFT_SNACK','Test snack','snack','kitchen',100)",[productId,tenantId,storeId])
    await pool.query("INSERT INTO mbox.product_prices(tenant_id,store_id,product_id,price_type,amount_minor,currency,valid_from) VALUES($1,$2,$3,'standard',1000,'CNY',clock_timestamp()-interval '1 day')",[tenantId,storeId,productId])
    const from=new Date(Date.now()-86400000).toISOString(),until=new Date(Date.now()+30*86400000).toISOString()
    const saved=await runner.run(scope,tx=>new CouponCalendarRepository(tx).save({code:'GIFT_CAL',rule:{timezone:'Asia/Shanghai',dateBasis:'natural',businessDayStartMinute:0,dateFrom:from.slice(0,10),dateThrough:until.slice(0,10),validFrom:from,validUntil:until,weekdays:[1,2,3,4,5,6,7],weekStartsOn:1,windows:[{startMinute:0,endMinute:1440}],excludedDates:[],relativeValidity:{days:3,basis:'elapsed'}},limits:{perCustomerDay:null,perCustomerWeek:null,perCustomerCampaign:null},employeeId:editor,businessDate,reason:'隔离发券测试',requestKey:randomUUID(),expectedVersion:0}))
    calendarId=saved.id
    for(const [action,employeeId] of [['approve',approver],['publish',publisher]] as const)await runner.run(scope,tx=>new CouponCalendarRepository(tx).decide({versionId:calendarId,action,employeeId,businessDate,reason:'隔离发券测试'}))
  })
  afterAll(async()=>{await runtime?.end();await pool?.end()})
  async function customer(){const id=randomUUID();await pool.query('INSERT INTO mbox.customers(id,tenant_id,store_id,public_id) VALUES($1,$2,$3,$4)',[id,tenantId,storeId,`gift-${id}`]);await pool.query("INSERT INTO mbox.customer_memberships(tenant_id,store_id,customer_id,member_no,level) VALUES($1,$2,$3,$4,'gold')",[tenantId,storeId,id,`MBX-${id.slice(0,18).toUpperCase()}`]);return id}
  async function campaign(overrides:Record<string,unknown>={}){
    const rule={trigger:'targeted',cardProjectId:null,audience:{minimumTier:'member',cardCodes:[],cardMatch:'any',tierAndCards:'and'},quantityPerCustomer:1,maximumQuantity:2,maximumDailyQuantity:2,maximumCostMinor:200,maximumDailyCostMinor:200,maximumUnitCostMinor:100,budgetDateBasis:'natural',budgetDayStartMinute:0,currency:'CNY',availableFrom:new Date(Date.now()-3600000).toISOString(),availableUntil:new Date(Date.now()+86400000).toISOString(),couponCalendarVersionId:calendarId,productIds:[productId],...overrides}
    const input={code:`GIFT_${randomUUID().slice(0,8).toUpperCase()}`,name:'测试赠品',rule,employeeId:editor,businessDate,reason:'隔离测试规则',requestKey:randomUUID()}
    const created=await run(repo=>repo.create(input))
    expect(await run(repo=>repo.create(input))).toEqual({...created,replayed:true})
    for(const [action,employeeId] of [['approve',approver],['publish',publisher]] as const)await run(repo=>repo.decide({versionId:created.versionId,action,employeeId,businessDate,reason:'核实预算规则'}))
    return created.versionId
  }

  it('issues once with frozen expiry and blocks a third grant at the aggregate budget',async()=>{
    const versionId=await campaign(),customers=await Promise.all([customer(),customer(),customer()])
    const jobs=[]
    for(const customerId of customers)jobs.push(await run(repo=>repo.enqueue({versionId,customerId,cycleKey:'launch'})))
    expect((await run(repo=>repo.deliver(jobs[0]!.jobId))).status).toBe('issued')
    expect(await run(repo=>repo.deliver(jobs[0]!.jobId))).toMatchObject({status:'issued',replayed:true})
    expect((await run(repo=>repo.deliver(jobs[1]!.jobId))).status).toBe('issued')
    expect(await run(repo=>repo.deliver(jobs[2]!.jobId))).toMatchObject({status:'blocked',reason:'campaign_quantity_exceeded'})
    const rows=(await pool.query('SELECT quantity_total,EXTRACT(epoch FROM(valid_until-valid_from))::int AS seconds FROM mbox.benefits WHERE tenant_id=$1 AND store_id=$2 AND customer_id=ANY($3::uuid[])',[tenantId,storeId,customers])).rows
    expect(rows).toHaveLength(2);expect(rows.every(r=>r.quantity_total===1&&r.seconds===259200)).toBe(true)
    expect((await pool.query('SELECT count(*)::int AS n FROM mbox.orders WHERE tenant_id=$1 AND store_id=$2',[tenantId,storeId])).rows[0].n).toBe(0)
  })
  it('locks authoritative gift products without direct UPDATE rights and keeps other scopes invisible',async()=>{
    const versionId=await campaign(),id=await customer()
    const job=await run(repo=>repo.enqueue({versionId,customerId:id,cycleKey:'key-share-proof'}))
    await run(repo=>repo.deliver(job.jobId))
    const benefit=(await pool.query('SELECT id FROM mbox.benefits WHERE tenant_id=$1 AND store_id=$2 AND customer_id=$3',[tenantId,storeId,id])).rows[0].id
    await expect(runner.run(scope,tx=>tx.query('UPDATE mbox.benefit_allowed_products SET product_id=product_id WHERE benefit_id=$1',[benefit]))).rejects.toMatchObject({code:'42501'})
    expect((await runner.run({tenantId,storeId:randomUUID()},tx=>loadGiftBenefitProducts(tx,benefit))).rows).toHaveLength(0)
    await runner.run(scope,async tx=>{
      const products=await loadGiftBenefitProducts(tx,benefit)
      expect(products.rows).toEqual([{product_id:productId,original_product_id:null,configured_reason:null}])
      const admin=await pool.connect()
      try{
        await admin.query('BEGIN');await admin.query("SET LOCAL lock_timeout='100ms'")
        await expect(admin.query('DELETE FROM mbox.benefit_allowed_products WHERE benefit_id=$1',[benefit])).rejects.toMatchObject({code:'55P03'})
      }finally{await admin.query('ROLLBACK');admin.release()}
    })
    expect((await pool.query('SELECT count(*)::int n FROM mbox.benefit_allowed_products WHERE benefit_id=$1',[benefit])).rows[0].n).toBe(1)
  })
  it('issues coupon and dessert atomically once per customer and includes both in the budget',async()=>{
    const versionId=await campaign({dessertProductId:productId,maximumUnitCostMinor:200,maximumCostMinor:400,maximumDailyCostMinor:400,highlightMetrics:['issued','redeemed','remaining','cost']}),id=await customer()
    const job=await run(repo=>repo.enqueue({versionId,customerId:id,cycleKey:'first'})),issued=await run(repo=>repo.deliver(job.jobId))
    expect(issued.status).toBe('issued');expect('dessertBenefitId' in issued&&issued.dessertBenefitId).toBeTruthy()
    expect((await pool.query('SELECT quantity_total FROM mbox.benefits WHERE customer_id=$1',[id])).rows).toHaveLength(2)
    const repeated=await run(repo=>repo.enqueue({versionId,customerId:id,cycleKey:'different-batch'}));expect(repeated.jobId).toBe(job.jobId)
    await run(repo=>repo.deliver(job.jobId));expect((await pool.query('SELECT count(*)::int AS n FROM mbox.benefits WHERE customer_id=$1',[id])).rows[0].n).toBe(2)
    expect((await run(repo=>repo.find(versionId))).highlights).toMatchObject({issued:'1',redeemed:'0',remaining:'1',cost:'200'})
    const id2=await customer(),job2=await run(repo=>repo.enqueue({versionId,customerId:id2,cycleKey:'test-rollback'}))
    await expect(runner.run(scope,async tx=>{await new MemberGiftCampaignRepository(tx).deliver(job2.jobId);throw new Error('injected transaction failure')})).rejects.toThrow('injected')
    expect((await pool.query('SELECT count(*)::int AS n FROM mbox.benefits WHERE customer_id=$1',[id2])).rows[0].n).toBe(0)
    expect((await run(repo=>repo.deliver(job2.jobId))).status).toBe('issued')
    await expect(campaign({dessertProductId:productId,maximumUnitCostMinor:100})).rejects.toThrow('预算不足')
  })
  it('budgets the costliest concrete bundle choice and rechecks cost increases before issuance',async()=>{
    const bundle=randomUUID(),base=randomUUID(),cheap=randomUUID(),expensive=randomUUID(),group=randomUUID()
    for(const [id,kind,cost] of [[bundle,'bundle',100],[base,'single',100],[cheap,'single',200],[expensive,'single',800]] as const){
      await pool.query("INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,product_kind,fulfillment_station,inventory_control_mode,cost_amount_minor,guest_visible) VALUES($1,$2,$3,$4,'Isolated budget sample','snack',$5,'none','not_managed',$6,true)",[id,tenantId,storeId,'COST-'+id,kind,cost])
      await pool.query("INSERT INTO mbox.product_prices(tenant_id,store_id,product_id,price_type,amount_minor,currency,valid_from) VALUES($1,$2,$3,'standard',2000,'CNY',clock_timestamp()-interval '1 minute')",[tenantId,storeId,id])
    }
    await pool.query('INSERT INTO mbox.product_bundle_components(tenant_id,store_id,bundle_product_id,component_product_id,quantity,sort_order) VALUES($1,$2,$3,$4,1,1)',[tenantId,storeId,bundle,base])
    await pool.query("INSERT INTO mbox.product_bundle_choice_groups(id,tenant_id,store_id,bundle_product_id,code,display_name,selection_count) VALUES($1,$2,$3,$4,'CHOICE','任选一款',1)",[group,tenantId,storeId,bundle])
    for(const id of [cheap,expensive])await pool.query('INSERT INTO mbox.product_bundle_choice_options(tenant_id,store_id,choice_group_id,component_product_id,quantity) VALUES($1,$2,$3,$4,1)',[tenantId,storeId,group,id])
    // Future-visit coupons may be issued before tonight's selling window.
    await pool.query("UPDATE mbox.products SET available_from=((clock_timestamp() AT TIME ZONE 'Asia/Shanghai')+interval '1 hour')::time,available_until=((clock_timestamp() AT TIME ZONE 'Asia/Shanghai')+interval '2 hours')::time WHERE id=$1",[bundle])
    const budget={productIds:[bundle],maximumUnitCostMinor:500,maximumCostMinor:4000,maximumDailyCostMinor:4000}
    await expect(campaign(budget)).rejects.toThrow('预算不足')
    const versionId=await campaign({...budget,maximumUnitCostMinor:1000})
    expect((await pool.query('SELECT unit_cost_minor FROM mbox.member_gift_campaign_products WHERE campaign_version_id=$1',[versionId])).rows[0].unit_cost_minor).toBe('900')
    const first=await customer(),job=await run(repo=>repo.enqueue({versionId,customerId:first,cycleKey:'cost-first'}))
    expect(await run(repo=>repo.deliver(job.jobId))).toMatchObject({status:'issued'})
    expect((await pool.query('SELECT estimated_cost_minor FROM mbox.member_gift_delivery_jobs WHERE id=$1',[job.jobId])).rows[0].estimated_cost_minor).toBe('900')
    await pool.query('UPDATE mbox.products SET cost_amount_minor=1200 WHERE id=$1',[expensive])
    const nextCustomer=await customer()
    const next=await run(repo=>repo.enqueue({versionId,customerId:nextCustomer,cycleKey:'cost-increased'}))
    expect(await run(repo=>repo.deliver(next.jobId))).toMatchObject({status:'blocked',reason:'unit_cost_exceeded'})
    expect((await pool.query('SELECT quantity_total,quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE customer_id=$1',[first])).rows).toEqual([{quantity_total:1,quantity_reserved:0,quantity_redeemed:0}])
  })
  it('binds a fixed-price promise to immutable published terms without creating free orders or cash-value discounts',async()=>{
    const stacking=await runner.run(scope,tx=>new StackingPricingDraftRepository(tx).save({code:`LOW_${randomUUID().slice(0,8).toUpperCase()}`,policy:DEFAULT_STACKING_POLICY,employeeId:editor,businessDate,reason:'低价券独立计价',requestKey:randomUUID(),expectedVersion:0}))
    for(const [action,employeeId] of [['approve',approver],['publish',publisher]] as const)await runner.run(scope,tx=>new StackingPricingDraftRepository(tx).decide({versionId:stacking.id,action,employeeId,businessDate,reason:'低价券独立计价'}))
    const versionId=await campaign({pricingKind:'fixed_price',fixedPriceMinor:990,stackingVersionId:stacking.id}),customerId=await customer()
    expect((await run(repo=>repo.options(editor,'stacking',stacking.code))).items).toEqual(expect.arrayContaining([expect.objectContaining({id:stacking.id,code:stacking.code})]))
    const job=await run(repo=>repo.enqueue({versionId,customerId,cycleKey:'low-price'})),issued=await run(repo=>repo.deliver(job.jobId))
    expect(issued.status).toBe('issued')
    const row=(await pool.query(`SELECT b.id,b.benefit_type,b.value_amount_minor,p.fixed_price_minor,p.stacking_version_id,p.campaign_version_id FROM mbox.benefits b JOIN mbox.benefit_coupon_price_promises p ON p.benefit_id=b.id WHERE b.customer_id=$1`,[customerId])).rows[0]
    expect(row).toMatchObject({benefit_type:'discount',value_amount_minor:'0',fixed_price_minor:'990',stacking_version_id:stacking.id,campaign_version_id:versionId})
    expect((await pool.query('SELECT count(*)::int AS n FROM mbox.orders WHERE tenant_id=$1 AND store_id=$2',[tenantId,storeId])).rows[0].n).toBe(0)
    await expect(pool.query('UPDATE mbox.benefit_coupon_price_promises SET fixed_price_minor=1 WHERE campaign_version_id=$1',[versionId])).rejects.toThrow()
    await expect(pool.query('UPDATE mbox.member_gift_campaign_versions SET fixed_price_minor=1 WHERE id=$1',[versionId])).rejects.toThrow('immutable')
    await runner.run(scope,tx=>new StackingPricingDraftRepository(tx).decide({versionId:stacking.id,action:'stop_issuing',employeeId:publisher,businessDate,reason:'停止新发不撤旧券'}))
    expect((await run(repo=>repo.options(editor,'stacking',stacking.code))).items).toHaveLength(0)
    const nextCustomer=await customer()
    const next=await run(repo=>repo.enqueue({versionId,customerId:nextCustomer,cycleKey:'stopped-rule'}))
    expect(await run(repo=>repo.deliver(next.jobId))).toMatchObject({status:'blocked',reason:'stacking_policy_closed'})
    expect((await pool.query('SELECT count(*)::int AS n FROM mbox.benefit_coupon_price_promises WHERE campaign_version_id=$1',[versionId])).rows[0].n).toBe(1)
    const wallet=await runner.run(scope,tx=>new BenefitRepository(tx).listWalletForCustomer(customerId,null,20))
    expect(wallet.items[0]?.pricePromise).toMatchObject({kind:'fixed_price',fixedPriceMinor:990,products:[{id:productId,name:'Test snack'}]})
    const portionId=randomUUID(),cart:GuestSharedCart={id:randomUUID(),publicId:'isolated-coupon-quote',tableSessionId:randomUUID(),generation:1,version:1,status:'open',guestWritesFrozen:false,lines:[{productId,portionIds:[portionId],quantity:1,name:'Test snack',unitPriceMinor:1000,subtotalAmountMinor:1000,currency:'CNY',available:true,unavailableReason:null,bundleSelections:[]}],totalAmountMinor:1000,currency:'CNY',updatedAt:new Date().toISOString()}
    const quoteInput={customerId,cart,expectedGeneration:1,expectedVersion:1,selections:[{benefitId:row.id as string,portionId}],channel:'guest_qr' as const}
    const quote=await runner.run(scope,tx=>new CheckoutCouponRepository(tx).quote(quoteInput))
    expect(quote).toMatchObject({orderAuthorization:false,inventoryReserved:false,price:{subtotalMinor:1000,discountMinor:10,payableMinor:990}})
    expect(quote.lineAllocations[0]).toMatchObject({unitPriceMinor:1000,discountAmountMinor:10})
    await expect(runner.run(scope,tx=>new CheckoutUpgradePricingRepository(tx).compare({cart,customerId,portionId,targetProductId:randomUUID(),selections:quoteInput.selections,channel:'guest_qr'}),{readOnly:true})).rejects.toThrow('商品池')
    const upgradeSource=randomUUID(),upgradeTarget=randomUUID(),upgradePortion=randomUUID()
    await pool.query(`INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,product_kind,fulfillment_station,inventory_control_mode,cost_amount_minor,guest_visible) VALUES($1,$3,$4,'COMPARE-SOURCE','Compare source','test','single','none','not_managed',100,true),($2,$3,$4,'COMPARE-TARGET','Compare target','test','bundle','none','not_managed',200,true)`,[upgradeSource,upgradeTarget,tenantId,storeId])
    await pool.query(`INSERT INTO mbox.product_prices(tenant_id,store_id,product_id,price_type,amount_minor,currency,valid_from) VALUES($1,$2,$3,'standard',2000,'CNY',clock_timestamp()-interval '1 day'),($1,$2,$4,'standard',3000,'CNY',clock_timestamp()-interval '1 day')`,[tenantId,storeId,upgradeSource,upgradeTarget])
    await pool.query('INSERT INTO mbox.product_bundle_components(tenant_id,store_id,bundle_product_id,component_product_id,quantity,sort_order) VALUES($1,$2,$3,$4,2,1)',[tenantId,storeId,upgradeTarget,upgradeSource])
    const comparisonCart:GuestSharedCart={...cart,lines:[...cart.lines,{...cart.lines[0]!,productId:upgradeSource,portionIds:[upgradePortion],name:'Compare source'}]}
    const comparison=await runner.run(scope,tx=>new CheckoutUpgradePricingRepository(tx).compare({cart:comparisonCart,customerId,portionId:upgradePortion,targetProductId:upgradeTarget,selections:quoteInput.selections,channel:'guest_qr'}),{readOnly:true})
    expect(comparison).toMatchObject({pricingBasis:'fixed_coupon_and_standard',cartChanged:false,inventoryReserved:false,addedPayableMinor:1000,before:{price:{payableMinor:2990,discountMinor:10}},after:{price:{payableMinor:3990,discountMinor:10}}})
    expect((await pool.query('SELECT quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE id=$1',[row.id])).rows[0]).toEqual({quantity_reserved:0,quantity_redeemed:0})
    const otherCustomer=await customer()
    await expect(runner.run(scope,tx=>new CheckoutCouponRepository(tx).quote({...quoteInput,customerId:otherCustomer}))).rejects.toThrow('不属于')
    await expect(runner.run(scope,tx=>new CheckoutCouponRepository(tx).quote({...quoteInput,selections:[{benefitId:row.id as string,portionId:randomUUID()}]}))).rejects.toThrow('商品池')
    expect((await pool.query('SELECT quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE id=$1',[row.id])).rows[0]).toEqual({quantity_reserved:0,quantity_redeemed:0})
    const areaId=randomUUID(),tableId=randomUUID(),sessionId=randomUUID()
    await pool.query("INSERT INTO mbox.areas(id,tenant_id,store_id,code,name,area_type) VALUES($1,$2,$3,'QUOTE','Quote','indoor')",[areaId,tenantId,storeId])
    await pool.query("INSERT INTO mbox.tables(id,tenant_id,store_id,area_id,code,display_name,capacity) VALUES($1,$2,$3,$4,'QUOTE01','QUOTE01',2)",[tableId,tenantId,storeId,areaId])
    await pool.query("INSERT INTO mbox.table_sessions(id,tenant_id,store_id,table_id,public_id,business_date,guest_count,status) VALUES($1,$2,$3,$4,'coupon-quote-session',CURRENT_DATE,2,'open')",[sessionId,tenantId,storeId,tableId])
    const originalMode=(await pool.query('SELECT inventory_control_mode FROM mbox.products WHERE id=$1',[productId])).rows[0].inventory_control_mode
    await pool.query("UPDATE mbox.products SET inventory_control_mode='not_managed' WHERE id=$1",[productId])
    try{
      let currentCart=await runner.run(scope,async tx=>{
        const carts=new GuestSharedCartRepository(tx),opened=await carts.readOpen(sessionId,`GSC${randomUUID().replaceAll('-','').toUpperCase()}`)
        await tx.query('INSERT INTO mbox.guest_shared_cart_lines(tenant_id,store_id,cart_id,product_id,quantity) VALUES($1,$2,$3,$4,1)',[tenantId,storeId,opened.id,productId])
        await tx.query('UPDATE mbox.guest_shared_carts SET version=version+1 WHERE id=$1',[opened.id])
        return carts.readOpen(sessionId,opened.publicId)
      })
      const retainedCouponPortion=currentCart.lines[0]!.portionIds![0]!
      const withSource=await runner.run(scope,tx=>new GuestSharedCartRepository(tx).adjust(sessionId,currentCart.publicId,{productId:upgradeSource,delta:1,expectedGeneration:currentCart.generation,expectedVersion:currentCart.version,operationId:'coupon-upgrade-add-source',actorSessionRef:'guest:coupon-upgrade-test'}))
      const rule=await runner.run(scope,tx=>new CheckoutUpgradeManagementRepository(tx).insertRuleDraft({code:'COUPON_UPGRADE_INTEGRATION',name:'Coupon upgrade integration',sourceProductId:upgradeSource,targetProductId:upgradeTarget,minimumPartySize:1,maximumPartySize:4,occasionTags:[],alcoholPreferenceTags:[],promptTitle:'保留原选择',promptBody:'原券仍在另一份小食使用',callToAction:'核对升级',priority:1,offerValidMinutes:5,minimumGrossMarginBasisPoints:1000,employeeId:editor,qualification:{maximumAddMinor:1000,maximumAddBasisPoints:6000,minimumContributionMinor:1000,minimumIncrementalContributionMinor:100,positiveFitReason:'保留具体原饮品与其他商品券，增量份数适配两人',maximumQuantitiesPerPerson:[{productId:upgradeSource,quantity:1}],excludedProductIds:[]}}))
      await runner.run(scope,tx=>new CheckoutUpgradeManagementRepository(tx).approveRule(rule.id,approver,'核对用券'))
      await runner.run(scope,tx=>new CheckoutUpgradeManagementRepository(tx).publishRule(rule.id,publisher,'仅隔离库'))
      const capacity=await runner.run(scope,tx=>new CheckoutUpgradeManagementRepository(tx).draftCapacity({stationCode:'kitchen',reason:'隔离测试用券小食的实际制作能力',employeeId:editor,windows:[{startsAt:new Date(Date.now()-60000).toISOString(),endsAt:new Date(Date.now()+3600000).toISOString(),capacityLimitUnits:100}]}))
      await runner.run(scope,tx=>new CheckoutUpgradeManagementRepository(tx).approveCapacity(capacity.id,approver))
      await runner.run(scope,tx=>new CheckoutUpgradeManagementRepository(tx).publishCapacity(capacity.id,publisher))
      const upgradeInput={ruleId:rule.id,tableSessionId:sessionId,customerId,portionId:withSource.lines.find(line=>line.productId===upgradeSource)!.portionIds![0]!,expectedGeneration:withSource.generation,expectedVersion:withSource.version,occasion:null,alcoholPreference:null,selections:[{benefitId:row.id as string,portionId:retainedCouponPortion}]}
      const eligible=await runner.run(scope,tx=>new CheckoutUpgradeEvaluationRepository(tx).evaluate(upgradeInput),{readOnly:true})
      if(!eligible.eligible)throw new Error('Expected isolated coupon upgrade: '+eligible.reason)
      const offer=await runner.run(scope,tx=>new CheckoutUpgradeOpportunityRepository(tx).offerOnce(eligible,{customerId,requestKey:'coupon-upgrade-opportunity'}))
      await pool.query("INSERT INTO mbox.customer_experience_features(tenant_id,store_id,feature_code,rollout_state,reason,approved_by_employee_id) VALUES($1,$2,'checkout_upgrade','pilot','仅隔离测试用券升级',$3) ON CONFLICT(tenant_id,store_id,feature_code) DO UPDATE SET rollout_state='pilot'",[tenantId,storeId,publisher])
      const accepted=await runner.run(scope,async tx=>{
        await tx.query('SET LOCAL ROLE mbox_runtime')
        return new CheckoutUpgradeOpportunityRepository(tx).accept(offer!.id,{customerId,tableSessionId:sessionId,actorSessionRef:'guest:coupon-upgrade-test'})
      })
      expect(accepted.opportunity).toMatchObject({status:'accepted',upgradedPayableMinor:3990})
      expect(accepted.opportunity!.acceptedQuoteId).toBeTruthy()
      const upgradedQuote=await runner.run(scope,tx=>new CheckoutCouponQuoteRepository(tx).find(accepted.opportunity!.acceptedQuoteId!,customerId))
      expect(upgradedQuote).toMatchObject({payableMinor:3990,discountMinor:10,current:true,couponsReserved:false})
      expect(upgradedQuote.lines.find(line=>line.benefitId===row.id)?.portionId).toBe(retainedCouponPortion)
      expect((await pool.query('SELECT quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE id=$1',[row.id])).rows[0]).toEqual({quantity_reserved:0,quantity_redeemed:0})
      const noUpgradePolicy=await runner.run(scope,tx=>new StackingPricingDraftRepository(tx).save({code:'AFTER_UPGRADE_DENY',policy:{...DEFAULT_STACKING_POLICY,allowBundlePrice:true,allowCheckoutUpgrade:false},employeeId:editor,businessDate,reason:'先升级后选券也不得绕过',requestKey:randomUUID(),expectedVersion:0}))
      for(const [action,employeeId] of [['approve',approver],['publish',publisher]] as const)await runner.run(scope,tx=>new StackingPricingDraftRepository(tx).decide({versionId:noUpgradePolicy.id,action,employeeId,businessDate,reason:'核对升级限制'}))
      const noUpgradeCampaign=await campaign({pricingKind:'fixed_price',fixedPriceMinor:2500,stackingVersionId:noUpgradePolicy.id,productIds:[upgradeTarget],maximumUnitCostMinor:500,maximumCostMinor:1000,maximumDailyCostMinor:1000})
      const noUpgradeJob=await run(repo=>repo.enqueue({versionId:noUpgradeCampaign,customerId,cycleKey:'after-upgrade'}))
      const noUpgradeGift=await run(repo=>repo.deliver(noUpgradeJob.jobId))
      if(noUpgradeGift.status!=='issued')throw new Error('Expected isolated fixed coupon')
      const noUpgradeBenefit=(await pool.query('SELECT benefit_id FROM mbox.member_gift_delivery_jobs WHERE id=$1',[noUpgradeJob.jobId])).rows[0].benefit_id as string
      await expect(runner.run(scope,tx=>new CheckoutCouponRepository(tx).quote({customerId,cart:accepted.cart!,expectedGeneration:accepted.cart!.generation,expectedVersion:accepted.cart!.version,selections:[{benefitId:noUpgradeBenefit,portionId:accepted.opportunity!.replacementPortionId!}],channel:'guest_qr'}))).rejects.toThrow('不能用于升级套餐')
      expect((await pool.query('SELECT quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE id=$1',[noUpgradeBenefit])).rows[0]).toEqual({quantity_reserved:0,quantity_redeemed:0})
      currentCart=await runner.run(scope,tx=>new GuestSharedCartRepository(tx).removeLine(sessionId,currentCart.publicId,{productId:upgradeTarget,expectedGeneration:accepted.cart!.generation,expectedVersion:accepted.cart!.version,operationId:'coupon-upgrade-remove-target',actorSessionRef:'guest:coupon-upgrade-test'}))
      expect(await runner.run(scope,tx=>new CheckoutCouponQuoteRepository(tx).find(upgradedQuote.id,customerId))).toMatchObject({current:false})
      const prepareInput={customerId,tableSessionId:sessionId,expectedGeneration:currentCart.generation,expectedVersion:currentCart.version,selections:[{benefitId:row.id as string,portionId:currentCart.lines[0]!.portionIds![0]!}],requestKey:randomUUID()}
      const prepare=()=>runner.run(scope,tx=>new CheckoutCouponQuoteRepository(tx).prepare(prepareInput))
      const prepared=await prepare()
      const readBack=await runner.run(scope,tx=>readCheckoutQuote(tx,prepared.id,customerId))
      expect({...readBack,replayed:false}).toEqual(prepared)
      await expect(runner.run(scope,tx=>readCheckoutQuote(tx,prepared.id,otherCustomer))).rejects.toThrow('不属于')
      expect(prepared).toMatchObject({current:true,payableMinor:990,couponsReserved:false,orderAuthorization:false,replayed:false})
      expect(await prepare()).toEqual({...prepared,replayed:true})
      await expect(pool.query(`INSERT INTO mbox.checkout_coupon_quote_lines SELECT tenant_id,store_id,quote_id,99,portion_id,product_id,standard_minor,discount_minor,line_fingerprint,benefit_id FROM mbox.checkout_coupon_quote_lines WHERE quote_id=$1 LIMIT 1`,[prepared.id])).rejects.toThrow('Sealed quote')
      await expect(runner.run(scope,tx=>tx.query(`INSERT INTO mbox.checkout_coupon_quotes(tenant_id,store_id,cart_id,cart_generation,cart_version,table_session_id,customer_id,subtotal_minor,discount_minor,payable_minor,currency,expires_at,request_key,request_fingerprint) SELECT tenant_id,store_id,cart_id,cart_generation,cart_version,table_session_id,customer_id,subtotal_minor,discount_minor,payable_minor,currency,expires_at,$2,request_fingerprint FROM mbox.checkout_coupon_quotes WHERE id=$1`,[prepared.id,randomUUID()]))).rejects.toThrow('sealed')
      await expect(runner.run(scope,tx=>new CheckoutCouponQuoteRepository(tx).find(prepared.id,otherCustomer))).rejects.toThrow('不属于')
      await expect(pool.query('UPDATE mbox.checkout_coupon_quote_lines SET discount_minor=1000 WHERE quote_id=$1',[prepared.id])).rejects.toThrow()
      await pool.query('UPDATE mbox.guest_shared_carts SET version=version+1 WHERE id=$1',[currentCart.id])
      expect(await prepare()).toMatchObject({id:prepared.id,current:false,replayed:true})
      expect((await pool.query('SELECT quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE id=$1',[row.id])).rows[0]).toEqual({quantity_reserved:0,quantity_redeemed:0})
      await pool.query("INSERT INTO mbox.table_session_customers(tenant_id,store_id,table_session_id,customer_id,relationship) VALUES($1,$2,$3,$4,'primary')",[tenantId,storeId,sessionId,customerId])
      const actorRef=await seedActiveGuestTableAuthority(pool,{tenantId,storeId,tableSessionId:sessionId,customerId})
      const ready=await runner.run(scope,tx=>new CheckoutCouponQuoteRepository(tx).prepare({...prepareInput,expectedVersion:prepareInput.expectedVersion+1,requestKey:randomUUID()}))
      const lines=[{productId,quantity:1}]
      const pricePolicy=new PricingAuthorizationPolicy(new PostgresPricingAuthority())
      const authorize=async(tx:Parameters<Parameters<typeof runner.run>[1]>[0])=>{
        await tx.query("UPDATE mbox.guest_shared_carts SET status='submitting',version=version+1 WHERE id=$1",[currentCart.id])
        return pricePolicy.authorize(tx,{scope,actor:{type:'guest',ref:actorRef},tableSessionId:sessionId,channel:'guest_qr',lines},{sourceType:'checkout_quote',sourceId:ready.id})
      }
      await expect(runner.run(scope,async tx=>{await authorize(tx);throw new Error('injected order failure')})).rejects.toThrow('injected order failure')
      expect((await pool.query('SELECT quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE id=$1',[row.id])).rows[0]).toEqual({quantity_reserved:0,quantity_redeemed:0})
      const placed=await runner.run(scope,async tx=>{
        const authority=await authorize(tx)
        const order=await new OrderRepository(tx).createSubmitted({tableSessionId:sessionId,publicId:`coupon-order-${randomUUID()}`,channel:'guest_qr',settlementMode:'immediate_payment',createdByCustomerId:customerId,lines},authority)
        await pricePolicy.consume(tx,authority!,order.id)
        return order
      })
      expect(placed).toMatchObject({totalAmountMinor:990,discountAmountMinor:10})
      expect((await pool.query('SELECT quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE id=$1',[row.id])).rows[0]).toEqual({quantity_reserved:1,quantity_redeemed:0})
      expect((await pool.query('SELECT order_id FROM mbox.checkout_coupon_order_links WHERE quote_id=$1',[ready.id])).rows[0].order_id).toBe(placed.id)
      const complete=()=>runner.run(scope,tx=>new CheckoutCouponLifecycleRepository(tx).redeemPaidOrder(placed.id))
      await expect(complete()).rejects.toThrow('confirmed paid')
      const temporarilyCancel=(tx:Parameters<Parameters<typeof runner.run>[1]>[0])=>tx.query("UPDATE mbox.orders SET status='cancelled',cancelled_at=clock_timestamp(),fulfillment_state='cancelled',fulfillment_expires_at=NULL,fulfillment_activated_at=NULL,fulfillment_released_at=clock_timestamp() WHERE id=$1",[placed.id])
      await expect(runner.run(scope,async tx=>{
        await temporarilyCancel(tx)
        expect(await new CheckoutCouponLifecycleRepository(tx).releaseCancelledOrderHolds(placed.id)).toEqual({released:1})
        expect(await new CheckoutCouponLifecycleRepository(tx).releaseCancelledOrderHolds(placed.id)).toEqual({released:0})
        await tx.query('SET CONSTRAINTS ALL IMMEDIATE')
        throw Error('restore isolated unpaid cancellation branch')
      })).rejects.toThrow('restore isolated unpaid cancellation branch')
      expect((await pool.query('SELECT quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE id=$1',[row.id])).rows[0]).toEqual({quantity_reserved:1,quantity_redeemed:0})
      const payment=await runner.run(scope,tx=>new PaymentRepository(tx).createForOrder({orderId:placed.id,publicId:`coupon-pay-${randomUUID()}`,provider:'postar',method:'jsapi',initialStatus:'pending',principal:{type:'guest',tableSessionId:sessionId,customerId,guestSessionId:actorRef.slice('guest-session:'.length)}}))
      await expect(complete()).rejects.toThrow('confirmed paid')
      await expect(runner.run(scope,async tx=>{
        await temporarilyCancel(tx)
        expect(await new CheckoutCouponLifecycleRepository(tx).releaseCancelledOrderHolds(placed.id)).toEqual({released:0})
        throw Error('restore isolated unknown payment branch')
      })).rejects.toThrow('restore isolated unknown payment branch')
      expect(await new CheckoutCouponRecoveryWorker(runner).runBatch(scope,'coupon-test-worker')).toMatchObject({examined:0,released:0,failed:0})
      const originalTransactionId=randomUUID()
      await new VerifiedProviderObservationService(runner).recordPayment({scope,provider:'postar',verificationKind:'callback_signature',
        providerEventId:randomUUID(),integrationRef:'isolated-coupon-success',paymentPublicId:payment.publicId,
        providerTransactionId:originalTransactionId,reportedAmountMinor:990,reportedCurrency:'CNY',status:'succeeded',occurredAt:new Date().toISOString()})
      await expect(runner.run(scope,async tx=>{
        await tx.query("UPDATE mbox.payments SET status='closed' WHERE id=$1",[payment.id])
        await temporarilyCancel(tx)
        expect(await new CheckoutCouponLifecycleRepository(tx).releaseCancelledOrderHolds(placed.id)).toEqual({released:0})
        throw Error('restore isolated unposted success branch')
      })).rejects.toThrow('restore isolated unposted success branch')
      await runner.run(scope,async tx=>{
        const payments=new PaymentRepository(tx)
        await payments.applySucceededCallback({paymentPublicId:payment.publicId,provider:'postar',providerTransactionId:originalTransactionId,reportedAmountMinor:990,reportedCurrency:'CNY'})
        await payments.syncOrderPaymentStatus(placed.id)
      })
      expect(await complete()).toEqual({redeemed:1})
      expect(await complete()).toEqual({redeemed:0})
      await expect(runner.run(scope,async tx=>{
        await tx.query("UPDATE mbox.orders SET fulfillment_state='active',fulfillment_activated_at=clock_timestamp(),fulfillment_expires_at=NULL WHERE id=$1",[placed.id])
        await tx.query(`INSERT INTO mbox.kds_tasks(tenant_id,store_id,order_item_id,station_code,quantity,status,accepted_at,cancelled_at)
          SELECT tenant_id,store_id,id,'kitchen',quantity,'cancelled',clock_timestamp(),clock_timestamp() FROM mbox.order_items WHERE order_id=$1 LIMIT 1`,[placed.id])
        expect((await tx.query<{safe:boolean}>(`SELECT ${noCouponFulfillmentHistorySql} AS safe FROM mbox.orders o WHERE o.id=$1`,[placed.id])).rows[0]?.safe).toBe(false)
        await temporarilyCancel(tx)
        expect(await new CheckoutCouponLifecycleRepository(tx).releaseCancelledOrderHolds(placed.id)).toEqual({released:0})
        throw Error('restore isolated produced cancellation branch')
      })).rejects.toThrow('restore isolated produced cancellation branch')
      expect((await pool.query('SELECT quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE id=$1',[row.id])).rows[0]).toEqual({quantity_reserved:0,quantity_redeemed:1})
      expect((await pool.query('SELECT count(*)::int AS n FROM mbox.benefit_redemptions WHERE benefit_id=$1',[row.id])).rows[0].n).toBe(1)
      const refundId=randomUUID(),reservationId=(await pool.query('SELECT reservation_id FROM mbox.checkout_coupon_quote_reservations WHERE quote_id=$1',[ready.id])).rows[0].reservation_id as string
      const reviews=<T>(work:(repo:CheckoutCouponRefundReviewRepository)=>Promise<T>)=>runner.run(scope,tx=>work(new CheckoutCouponRefundReviewRepository(tx)))
      const decision={employeeId:publisher,businessDate,refundId,reservationId,action:'no_return' as const,reason:'已制作商品按原规则不返券',evidenceReference:'隔离测试原规则及客服记录'}
      // Local financial-state fixture only; no live refund or provider call.
      await pool.query(`INSERT INTO mbox.refunds(id,tenant_id,store_id,payment_id,public_id,amount_minor,status,reason,requested_by_employee_id,approved_by_employee_id,decision_reason)
        VALUES($1,$2,$3,$4,$5,100,'processing','隔离部分退款',$6,$7,'隔离审核')`,[refundId,tenantId,storeId,payment.id,`coupon-refund-${randomUUID()}`,editor,approver])
      expect((await reviews(repo=>repo.list(editor))).items).toHaveLength(0)
      await expect(reviews(repo=>repo.decide(decision))).rejects.toThrow('退款未成功')
      await pool.query("UPDATE mbox.refunds SET status='succeeded',provider_refund_id=$2,completed_at=clock_timestamp() WHERE id=$1",[refundId,`isolated-refund-${randomUUID()}`])
      expect((await reviews(repo=>repo.list(editor))).items).toMatchObject([{refund_id:refundId,reservation_id:reservationId,refund_amount_minor:'100',status:'redeemed'}])
      expect((await pool.query(`SELECT ${cashierCouponRefundReviewCountSql} AS n FROM mbox.orders orders WHERE id=$1`,[placed.id])).rows[0].n).toBe(1)
      await expect(reviews(repo=>repo.decide({...decision,employeeId:denied}))).rejects.toThrow()
      await expect(reviews(repo=>repo.decide({...decision,reservationId:randomUUID()}))).rejects.toThrow('不属于同一订单')
      const native=Fastify();await native.register(nativeMemberGiftApiPlugin,{transactions:runner,commands:new NormalizedCommandExecutor(runner),resolveContext:request=>({scope,employeeId:String(request.headers['x-test-actor']??publisher),businessDate})})
      const nativeRows=(await native.inject('/staff/native-member-gifts/refund-pending')).json().data.rows
      const nativeRow=nativeRows.find((r:{refund_id:string})=>r.refund_id===refundId),nativeKey='native-business-'+randomUUID()
      const nativeDecision={refundId,reservationId,expectedVersion:nativeRow.nativeVersion,action:decision.action,reason:decision.reason,evidenceReference:decision.evidenceReference}
      const nativeSend=(payload:unknown,key=nativeKey,actor=publisher)=>native.inject({method:'POST',url:'/staff/native-member-gifts/refund',headers:{'idempotency-key':key,'x-test-actor':actor},payload})
      try{
       const rejected=await nativeSend({...nativeDecision,expectedVersion:'0'.repeat(64)},'native-business-'+randomUUID());expect(rejected.statusCode,rejected.body).toBe(409);expect(rejected.json().error.commitDisposition).toBe('not_committed')
       const recorded=await nativeSend(nativeDecision);expect(recorded.statusCode,recorded.body).toBe(200);expect(recorded.json().data.row).toMatchObject({refund_id:refundId,reservation_id:reservationId,action:'no_return'})
       expect((await nativeSend({...nativeDecision,action:'external_compensation'},'native-business-'+randomUUID())).statusCode).toBe(409)
       await pool.query('DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND idempotency_key=$2',[tenantId,nativeKey]);const replay=await nativeSend(nativeDecision);expect(replay.statusCode,replay.body).toBe(200);expect(replay.json().meta.replayed).toBe(true)
       await pool.query("UPDATE mbox.employees SET status='suspended' WHERE id=$1",[publisher]);try{expect((await nativeSend(nativeDecision)).statusCode).toBe(403)}finally{await pool.query("UPDATE mbox.employees SET status='active' WHERE id=$1",[publisher])}
       expect((await native.inject('/staff/native-member-gifts/refund-resolved')).json().data.rows.some((r:{refund_id:string})=>r.refund_id===refundId)).toBe(true)
      }finally{await native.close()}

      expect(await reviews(repo=>repo.decide(decision))).toEqual({recorded:true,replayed:true})
      await expect(reviews(repo=>repo.decide({...decision,action:'external_compensation'}))).rejects.toThrow('不能覆盖历史')
      expect((await reviews(repo=>repo.list(editor))).items).toHaveLength(0)
      expect((await reviews(repo=>repo.list(editor,'resolved'))).items).toMatchObject([{action:'no_return',reason:decision.reason}])
      expect((await pool.query(`SELECT ${cashierCouponRefundReviewCountSql} AS n FROM mbox.orders orders WHERE id=$1`,[placed.id])).rows[0].n).toBe(0)
      await expect(pool.query("UPDATE mbox.checkout_coupon_refund_decisions SET reason='修改历史' WHERE refund_id=$1",[refundId])).rejects.toThrow('append-only')
      expect((await pool.query('SELECT quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE id=$1',[row.id])).rows[0]).toEqual({quantity_reserved:0,quantity_redeemed:1})
      expect((await pool.query('SELECT amount_minor FROM mbox.refunds WHERE id=$1',[refundId])).rows[0].amount_minor).toBe('100')
      const secondRefundId=randomUUID()
      const successfulRefundFixture=(id:string)=>pool.query(`INSERT INTO mbox.refunds(id,tenant_id,store_id,payment_id,public_id,amount_minor,status,reason,requested_by_employee_id,approved_by_employee_id,decision_reason,completed_at,provider_refund_id)
        VALUES($1,$2,$3,$4,$5,100,'succeeded','隔离部分退款',$6,$7,'隔离审核',clock_timestamp(),$8)`,[id,tenantId,storeId,payment.id,`coupon-refund-${randomUUID()}`,editor,approver,`isolated-refund-${randomUUID()}`])
      await successfulRefundFixture(secondRefundId)
      const thirdRefundId=randomUUID();await successfulRefundFixture(thirdRefundId)
      const replacementCampaign=await campaign(),replacementJob=await run(repo=>repo.enqueue({versionId:replacementCampaign,customerId,cycleKey:'replacement'}))
      const replacement=await run(repo=>repo.deliver(replacementJob.jobId));expect(replacement.status).toBe('issued')
      const replacementId='benefitId' in replacement?replacement.benefitId:''
      const otherReplacementJob=await run(repo=>repo.enqueue({versionId:replacementCampaign,customerId:otherCustomer,cycleKey:'replacement'}))
      const otherReplacement=await run(repo=>repo.deliver(otherReplacementJob.jobId));expect(otherReplacement.status).toBe('issued')
      const otherReplacementId='benefitId' in otherReplacement?otherReplacement.benefitId:''
      const replacementDecision={...decision,refundId:secondRefundId,action:'replacement_coupon' as const,replacementBenefitId:replacementId,reason:'双方确认补发一份小食，关联已有活动实际发券'}
      const choices=await reviews(repo=>repo.replacementOptions(publisher,secondRefundId,reservationId))
      expect(choices.items).toEqual(expect.arrayContaining([expect.objectContaining({id:replacementId,quantity_total:1})]))
      expect(choices.items.some(item=>item.id===otherReplacementId)).toBe(false)
      await expect(reviews(repo=>repo.decide({...replacementDecision,replacementBenefitId:otherReplacementId}))).rejects.toThrow('补偿券不存在')
      await expect(reviews(repo=>repo.decide({...replacementDecision,replacementBenefitId:row.id as string}))).rejects.toThrow('补偿券不存在')
      await expect(reviews(repo=>repo.decide({...replacementDecision,replacementBenefitId:randomUUID()}))).rejects.toThrow('补偿券不存在')
      const nativeReplacement=Fastify();await nativeReplacement.register(nativeMemberGiftApiPlugin,{transactions:runner,commands:new NormalizedCommandExecutor(runner),resolveContext:()=>({scope,employeeId:publisher,businessDate})})
      try{
       const rows=(await nativeReplacement.inject('/staff/native-member-gifts/refund-pending')).json().data.rows,selected=rows.find((r:{refund_id:string})=>r.refund_id===secondRefundId)
       const options=await nativeReplacement.inject(`/staff/native-member-gifts/refund-options?refundId=${secondRefundId}&reservationId=${reservationId}`);expect(options.statusCode,options.body).toBe(200);expect(options.json().data.rows.some((r:{id:string})=>r.id===replacementId)).toBe(true)
       const body={refundId:secondRefundId,reservationId,expectedVersion:selected.nativeVersion,action:'replacement_coupon',reason:replacementDecision.reason,evidenceReference:decision.evidenceReference,replacementBenefitId:replacementId}
       const send=(payload:unknown)=>nativeReplacement.inject({method:'POST',url:'/staff/native-member-gifts/refund',headers:{'idempotency-key':'native-business-'+randomUUID()},payload})
       const other=await send({...body,replacementBenefitId:otherReplacementId});expect(other.statusCode,other.body).toBe(409)
       const saved=await send(body);expect(saved.statusCode,saved.body).toBe(200);expect(saved.json().data.row).toMatchObject({replacement_benefit_id:replacementId,replacement_quantity:1,action:'replacement_coupon'})
      }finally{await nativeReplacement.close()}

      expect(await reviews(repo=>repo.decide(replacementDecision))).toEqual({recorded:true,replayed:true})
      expect((await reviews(repo=>repo.list(editor,'resolved'))).items).toEqual(expect.arrayContaining([expect.objectContaining({refund_id:secondRefundId,action:'replacement_coupon',replacement_benefit_id:replacementId,replacement_quantity:1})]))
      expect((await reviews(repo=>repo.replacementOptions(publisher,secondRefundId,reservationId))).items.some(item=>item.id===replacementId)).toBe(false)
      // Already issued through an approved campaign, not minted or consumed by review.
      expect((await pool.query('SELECT quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE id=$1',[replacementId])).rows[0]).toEqual({quantity_reserved:0,quantity_redeemed:0})
      await expect(reviews(repo=>repo.decide({...replacementDecision,refundId:thirdRefundId}))).rejects.toThrow('不能重复使用')
      await expect(pool.query(`INSERT INTO mbox.checkout_coupon_refund_decisions(tenant_id,store_id,refund_id,reservation_id,action,reason,evidence_reference,decided_by_employee_id,replacement_benefit_id,replacement_quantity) VALUES($1,$2,$3,$4,'replacement_coupon','隔离越权反例','隔离凭证',$5,$6,1)`,[tenantId,storeId,thirdRefundId,reservationId,publisher,otherReplacementId])).rejects.toThrow('same customer')
    }finally{await pool.query('UPDATE mbox.products SET inventory_control_mode=$2 WHERE id=$1',[productId,originalMode])}
  })
  it('cannot reuse a merged identity to receive the same campaign cycle twice',async()=>{
    const versionId=await campaign(),source=await customer(),target=await customer()
    const job=await run(repo=>repo.enqueue({versionId,customerId:source,cycleKey:'launch'}));await run(repo=>repo.deliver(job.jobId))
    await runner.run(scope,tx=>new CustomerRepository(tx).merge(source,target))
    expect(await run(repo=>repo.enqueue({versionId,customerId:target,cycleKey:'launch'}))).toMatchObject({jobId:job.jobId,status:'issued',replayed:true})
    await expect(pool.query("UPDATE mbox.member_gift_delivery_jobs SET status='pending',benefit_id=NULL,completed_at=NULL WHERE id=$1",[job.jobId])).rejects.toThrow('immutable')
  })
  it('blocks stopped campaigns without revoking issued benefits or disguising legacy grade as a live tier',async()=>{
    const versionId=await campaign(),customerId=await customer(),job=await run(repo=>repo.enqueue({versionId,customerId,cycleKey:'before'}))
    const result=await run(repo=>repo.deliver(job.jobId));expect(result.status).toBe('issued')
    await expect(run(repo=>repo.decide({versionId,action:'stop',employeeId:denied,businessDate,reason:'无权停发'}))).rejects.toThrow()
    await run(repo=>repo.decide({versionId,action:'stop',employeeId:publisher,businessDate,reason:'活动停止新发'}))
    await expect(run(repo=>repo.enqueue({versionId,customerId,cycleKey:'after'}))).rejects.toThrow('不接受')
    expect((await pool.query('SELECT status FROM mbox.benefits WHERE id=$1',['benefitId' in result?result.benefitId:null])).rows[0].status).toBe('issued')
    const gold=await campaign({audience:{minimumTier:'gold',cardCodes:[],cardMatch:'any',tierAndCards:'and'}})
    await expect(run(repo=>repo.enqueue({versionId:gold,customerId,cycleKey:'launch'}))).rejects.toThrow('不符合')
    await expect(pool.query('UPDATE mbox.member_gift_campaign_versions SET maximum_cost_minor=999 WHERE id=$1',[versionId])).rejects.toThrow('immutable')
    await expect(pool.query('UPDATE mbox.member_gift_campaign_products SET unit_cost_minor=0 WHERE campaign_version_id=$1',[versionId])).rejects.toThrow('immutable')
  })
  it('persists retry backoff across worker instances and recovers without duplicate issuance',async()=>{
    const versionId=await campaign(),customerId=await customer(),job=await run(repo=>repo.enqueue({versionId,customerId,cycleKey:'retry'}))
    await pool.query('UPDATE mbox.products SET cost_amount_minor=NULL WHERE id=$1',[productId])
    try{
      await new MemberGiftDeliveryWorker(runner).runBatch(scope,'gift-test-worker')
      const row=(await pool.query('SELECT status,attempts,next_attempt_at>clock_timestamp() AS delayed FROM mbox.member_gift_delivery_jobs WHERE id=$1',[job.jobId])).rows[0]
      expect(row).toMatchObject({status:'blocked',attempts:1,delayed:true})
      await new MemberGiftDeliveryWorker(runner).runBatch(scope,'gift-test-restarted')
      expect((await pool.query('SELECT attempts FROM mbox.member_gift_delivery_jobs WHERE id=$1',[job.jobId])).rows[0].attempts).toBe(1)
    }finally{await pool.query('UPDATE mbox.products SET cost_amount_minor=100 WHERE id=$1',[productId])}
    await pool.query('UPDATE mbox.member_gift_delivery_jobs SET next_attempt_at=clock_timestamp() WHERE id=$1',[job.jobId])
    await Promise.all([new MemberGiftDeliveryWorker(runner).runBatch(scope,'gift-worker-one'),new MemberGiftDeliveryWorker(runner).runBatch(scope,'gift-worker-two')])
    expect((await pool.query('SELECT status,attempts FROM mbox.member_gift_delivery_jobs WHERE id=$1',[job.jobId])).rows[0]).toMatchObject({status:'issued',attempts:2})
    expect((await pool.query('SELECT count(*)::int AS n FROM mbox.benefits WHERE customer_id=$1',[customerId])).rows[0].n).toBe(1)
  })
  it('serializes concurrent different-customer grants at a shared campaign budget',async()=>{
    const versionId=await campaign({maximumQuantity:1,maximumDailyQuantity:1,maximumCostMinor:100,maximumDailyCostMinor:100})
    const ids=await Promise.all([customer(),customer()]),jobs=[]
    for(const customerId of ids)jobs.push(await run(repo=>repo.enqueue({versionId,customerId,cycleKey:'concurrent'})))
    await Promise.allSettled(jobs.map(j=>run(repo=>repo.deliver(j.jobId))))
    for(const job of jobs)await run(repo=>repo.deliver(job.jobId))
    expect((await pool.query("SELECT count(*)::int AS n,sum(estimated_cost_minor)::int AS cost FROM mbox.member_gift_delivery_jobs WHERE campaign_version_id=$1 AND status='issued'",[versionId])).rows[0]).toEqual({n:1,cost:100})
  })

  it('long-term simple cards keep reward deduplication by member and campaign cycle across revoke and reapply',async()=>{
    const customerId=await customer(),code=`SIMPLE_${randomUUID().slice(0,8).toUpperCase()}`
    const project=await runner.run(scope,tx=>new MemberCardRepository(tx).createProject({flowMode:'simple',openImmediately:true,code,name:'长期测试卡',terms:'',kind:'interest',availableFrom:new Date(Date.now()-3600000).toISOString(),availableUntil:null,cooperationConfirmed:false,cooperationValidUntil:null,cooperationReference:null,employeeId:editor,businessDate}))
    const applyAndReview=()=>runner.run(scope,async tx=>{const repo=new MemberCardRepository(tx),application=await repo.apply({projectId:project.projectId,customerId,acceptedProjectVersion:1,businessDate});return repo.review({applicationId:application.applicationId,decision:'approve',employeeId:editor,businessDate,reason:''})})
    const first=await applyAndReview()
    const versionId=await campaign({audience:{minimumTier:null,cardCodes:[code],cardMatch:'any',tierAndCards:'and'}})
    const one=await run(repo=>repo.enqueue({versionId,customerId,cycleKey:'period-1'}));expect((await run(repo=>repo.deliver(one.jobId))).status).toBe('issued')
    await runner.run(scope,tx=>new MemberCardRepository(tx).changeCard({cardId:first.cardId!,action:'revoke',employeeId:editor,businessDate,reason:'核实后重申'}))
    await applyAndReview()
    expect(await run(repo=>repo.enqueue({versionId,customerId,cycleKey:'period-1'}))).toMatchObject({jobId:one.jobId,replayed:true})
    const two=await run(repo=>repo.enqueue({versionId,customerId,cycleKey:'period-2'}));expect(two.jobId).not.toBe(one.jobId)
    expect((await run(repo=>repo.deliver(two.jobId))).status).toBe('issued')
    expect((await pool.query('SELECT count(*)::int n FROM mbox.benefits WHERE customer_id=$1',[customerId])).rows[0].n).toBe(2)
  })
  it('recovers a committed approval after campaign stop, retains a visible obligation and never rewrites the card',async()=>{
    const customerId=await customer()
    const project=await runner.run(scope,tx=>new MemberCardRepository(tx).createProject({code:`ENTRY_${randomUUID().slice(0,8).toUpperCase()}`,name:'入卡礼测试',terms:'领取资格与营销许可独立，赠券以审批活动为准。',kind:'interest',availableFrom:new Date(Date.now()-3600000).toISOString(),availableUntil:new Date(Date.now()+86400000).toISOString(),cooperationConfirmed:false,cooperationValidUntil:null,cooperationReference:null,employeeId:editor,businessDate}))
    await runner.run(scope,tx=>new MemberCardRepository(tx).setProjectState({projectId:project.projectId,state:'open',employeeId:publisher,businessDate,reason:'开放测试卡'}))
    const versionId=await campaign({trigger:'card_entry',cardProjectId:project.projectId})
    const application=await runner.run(scope,tx=>new MemberCardRepository(tx).apply({projectId:project.projectId,customerId,acceptedProjectVersion:1,businessDate}))
    const approved=await runner.run(scope,tx=>new MemberCardRepository(tx).review({applicationId:application.applicationId,decision:'approve',employeeId:approver,businessDate,reason:'一人审核通过'}))
    // Simulates no running grant worker between approval and stop.
    await run(repo=>repo.decide({versionId,action:'stop',employeeId:publisher,businessDate,reason:'停发后核对遗留任务'}))
    await new MemberGiftDeliveryWorker(runner).runBatch(scope,'gift-recovery')
    const jobs=await run(repo=>repo.selfJobs(customerId))
    expect(jobs.items).toHaveLength(1);expect(jobs.items[0]).toMatchObject({status:'blocked',quantity:1,benefit_id:null})
    expect(JSON.stringify(jobs)).not.toMatch(/cost|audience|customer_id|last_error/)
    expect((await pool.query('SELECT status FROM mbox.member_cards WHERE id=$1',[approved.cardId])).rows[0].status).toBe('active')
    await new MemberGiftDeliveryWorker(runner).runBatch(scope,'gift-recovery-again')
    expect((await run(repo=>repo.selfJobs(customerId))).items).toHaveLength(1)
    await expect(run(repo=>repo.controlJob({jobId:jobs.items[0]!.id,action:'retry',employeeId:publisher,businessDate,reason:'不能绕过停发'}))).rejects.toThrow('已经停止')
  })
  it('does not fall back to old active membership after the canonical member is deactivated',async()=>{
    const versionId=await campaign(),source=await customer(),target=await customer()
    await runner.run(scope,tx=>new CustomerRepository(tx).merge(source,target))
    await pool.query("UPDATE mbox.customer_memberships SET status='suspended' WHERE customer_id=$1",[target])
    await expect(run(repo=>repo.enqueue({versionId,customerId:source,cycleKey:'inactive'}))).rejects.toThrow('不符合')
    expect((await run(repo=>repo.selfJobs(target))).items).toHaveLength(0)
  })
  it('authorizes option searches, returns human-readable versions and rejects a full customer export',async()=>{
    await expect(run(repo=>repo.options(denied,'products'))).rejects.toThrow()
    await expect(run(repo=>repo.options(editor,'customers'))).rejects.toThrow('至少2字')
    expect((await run(repo=>repo.options(editor,'calendars','GIFT_CAL'))).items).toContainEqual({id:calendarId,code:'GIFT_CAL',name:'GIFT_CAL · 第1版'})
    expect((await run(repo=>repo.options(editor,'products','Test snack'))).items).toContainEqual({id:productId,name:'Test snack',code:'GIFT_SNACK'})
    expect((await run(repo=>repo.options(editor,'products','%'))).items).toHaveLength(0)
  })
  it('locks points from original lots, settles zero without money, and restores cancelled holds once',async()=>{
    await pool.query(`INSERT INTO mbox.loyalty_policy_versions(tenant_id,store_id,policy_code,version,status,points_numerator,points_denominator_minor,growth_numerator,growth_denominator_minor,rounding_mode,points_validity_months,effective_from,drafted_by_employee_id,approved_by_employee_id,approved_at,published_by_employee_id,published_at,publication_mode,reason,points_rounding_scope,cash_redemption_enabled)
      VALUES($1,$2,'BASE',1,'published',1,1000,1,100,'floor',18,clock_timestamp()-interval '1 minute',$3,$4,clock_timestamp()-interval '1 minute',$5,clock_timestamp()-interval '1 minute','separated','隔离积分结账测试','order',true)`,[tenantId,storeId,editor,approver,publisher])
    for(const code of ['refund.request','refund.approve','refund.execute']){
      await pool.query('INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name) VALUES($1,$2,$3,$3) ON CONFLICT DO NOTHING',[tenantId,storeId,code])
      await pool.query('INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id) SELECT $1,$2,$3,id FROM mbox.staff_permission_definitions WHERE tenant_id=$1 AND store_id=$2 AND code=$4 ON CONFLICT DO NOTHING',[tenantId,storeId,role,code])
    }
    await pool.query("INSERT INTO mbox.role_approval_limits(tenant_id,store_id,role_id,approval_code,amount_minor,currency) VALUES($1,$2,$3,'refund.approve',100000,'CNY')",[tenantId,storeId,role])
    const customer=randomUUID(),membership=randomUUID(),area=randomUUID(),product=randomUUID()
    await pool.query("INSERT INTO mbox.customers(id,tenant_id,store_id,public_id,status) VALUES($1,$2,$3,$4,'active')",[customer,tenantId,storeId,`points-${customer}`])
    await pool.query("INSERT INTO mbox.customer_memberships(id,tenant_id,store_id,customer_id,member_no,level,status) VALUES($1,$2,$3,$4,$5,'member','active')",[membership,tenantId,storeId,customer,`MBX${membership.replaceAll('-','').slice(0,12).toUpperCase()}`])
    await pool.query('INSERT INTO mbox.loyalty_accounts(tenant_id,store_id,membership_id,customer_id,available_points) VALUES($1,$2,$3,$4,30)',[tenantId,storeId,membership,customer])
    await pool.query("INSERT INTO mbox.loyalty_point_lots(tenant_id,store_id,membership_id,customer_id,source_type,source_id,original_points,remaining_points,available_at,expires_at) VALUES($1,$2,$3,$4,'legacy_balance','fixture',30,30,clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 year')",[tenantId,storeId,membership,customer])
    await pool.query("INSERT INTO mbox.areas(id,tenant_id,store_id,code,name,area_type) VALUES($1,$2,$3,'POINTS','Points','indoor')",[area,tenantId,storeId])
    await pool.query("INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,fulfillment_station,inventory_control_mode) VALUES($1,$2,$3,'POINTS_ITEM','Points item','snack','none','not_managed')",[product,tenantId,storeId])
    await pool.query("INSERT INTO mbox.product_prices(tenant_id,store_id,product_id,price_type,amount_minor,currency,valid_from) VALUES($1,$2,$3,'standard',1000,'CNY',clock_timestamp()-interval '1 day')",[tenantId,storeId,product])
    const bundle=randomUUID()
    await pool.query("INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,product_kind,fulfillment_station,inventory_control_mode) VALUES($1,$2,$3,'POINTS_BUNDLE','Points bundle','snack','bundle','none','not_managed')",[bundle,tenantId,storeId])
    await pool.query("INSERT INTO mbox.product_prices(tenant_id,store_id,product_id,price_type,amount_minor,currency,valid_from) VALUES($1,$2,$3,'standard',2000,'CNY',clock_timestamp()-interval '1 day')",[tenantId,storeId,bundle])
    await pool.query('INSERT INTO mbox.product_bundle_components(tenant_id,store_id,bundle_product_id,component_product_id,quantity,sort_order) VALUES($1,$2,$3,$4,2,1)',[tenantId,storeId,bundle,product])
    const printer=randomUUID()
    await pool.query("INSERT INTO mbox.devices(id,tenant_id,store_id,code,name,device_type,station_code,connectivity_status) VALUES($1,$2,$3,'POINTS_PRINTER','隔离积分打印机','printer','cashier','offline')",[printer,tenantId,storeId])
    await pool.query("INSERT INTO mbox.printer_routes(tenant_id,store_id,code,name,station_code,printer_device_id) VALUES($1,$2,'POINTS_CASHIER','积分收银','cashier',$3)",[tenantId,storeId,printer])
    const bills=async(orderId:string,sessionId:string)=>runner.run(scope,async tx=>{
      const source=await appendOutboxMessage(tx,{aggregateType:'manual_print_request',aggregateId:randomUUID(),aggregateVersion:1,eventType:'manual.order-bill.requested.v1',payload:{orderId}})
      const tableSource=await appendOutboxMessage(tx,{aggregateType:'manual_print_request',aggregateId:randomUUID(),aggregateVersion:1,eventType:'manual.table-bill.requested.v1',payload:{tableSessionId:sessionId}})
      const repository=new PrintTicketSourceRepository(tx,true)
      const orderJob=(await repository.materializeManualOrderBill(source,orderId,'隔离验收'))[0]!
      return {orderJobId:orderJob.id,order:orderJob.printSnapshot,
        table:(await repository.materializeManualTableBill(tableSource,sessionId,'隔离验收'))[0]!.printSnapshot}
    })
    for(const [points,expireBeforeReturn] of [[5,false],[6,false],[10,false],[20,false],[10,true],[200,false]] as const){
      const startingBalance=points===200?300:expireBeforeReturn?40:30
      if(points===200){
        // Synthetic balance and price exist only in this disposable test database.
        await pool.query("INSERT INTO mbox.loyalty_point_lots(tenant_id,store_id,membership_id,customer_id,source_type,source_id,original_points,remaining_points,available_at,expires_at) VALUES($1,$2,$3,$4,'legacy_balance','revenue-fixture',270,270,clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 year')",[tenantId,storeId,membership,customer])
        await pool.query('UPDATE mbox.loyalty_accounts SET available_points=300 WHERE membership_id=$1',[membership])
        await pool.query('UPDATE mbox.product_prices SET amount_minor=70000 WHERE product_id=$1',[product])
      }
      let expiringLot:string|undefined
      if(expireBeforeReturn){
        expiringLot=randomUUID()
        await pool.query("INSERT INTO mbox.loyalty_point_lots(id,tenant_id,store_id,membership_id,customer_id,source_type,source_id,original_points,remaining_points,available_at,expires_at) VALUES($1,$2,$3,$4,$5,'legacy_balance','expiry-fixture',10,10,clock_timestamp()-interval '1 day',clock_timestamp()+interval '10 seconds')",[expiringLot,tenantId,storeId,membership,customer])
        await pool.query('UPDATE mbox.loyalty_accounts SET available_points=40 WHERE membership_id=$1',[membership])
      }
      const selectedProduct=points===20?bundle:product,total=points===200?70000:points===20?2000:1000
      await pool.query('UPDATE mbox.table_session_customer_participations SET left_at=clock_timestamp() WHERE tenant_id=$1 AND store_id=$2 AND customer_id=$3 AND left_at IS NULL',[tenantId,storeId,customer])
      const table=randomUUID(),session=randomUUID()
      await pool.query("INSERT INTO mbox.tables(id,tenant_id,store_id,area_id,code,display_name,capacity) VALUES($1,$2,$3,$4,$5,$5,2)",[table,tenantId,storeId,area,`P${points}${expireBeforeReturn?"E":""}`])
      await pool.query("INSERT INTO mbox.table_sessions(id,tenant_id,store_id,table_id,public_id,business_date,guest_count,status) VALUES($1,$2,$3,$4,$5,CURRENT_DATE,2,'open')",[session,tenantId,storeId,table,`points-session-${points}${expireBeforeReturn?"E":""}`])
      await pool.query("INSERT INTO mbox.table_session_customers(tenant_id,store_id,table_session_id,customer_id,relationship) VALUES($1,$2,$3,$4,'primary')",[tenantId,storeId,session,customer])
      const actorRef=await seedActiveGuestTableAuthority(pool,{tenantId,storeId,tableSessionId:session,customerId:customer})
      const cart=await runner.run(scope,async tx=>{const carts=new GuestSharedCartRepository(tx),c=await carts.readOpen(session,`GSC${randomUUID().replaceAll('-','').toUpperCase()}`);await tx.query('INSERT INTO mbox.guest_shared_cart_lines(tenant_id,store_id,cart_id,product_id,quantity) VALUES($1,$2,$3,$4,1)',[tenantId,storeId,c.id,selectedProduct]);await tx.query('UPDATE mbox.guest_shared_carts SET version=version+1 WHERE id=$1',[c.id]);return carts.readOpen(session,c.publicId)})
      const input={customerId:customer,tableSessionId:session,expectedGeneration:cart.generation,expectedVersion:cart.version,selections:[],points,requestKey:randomUUID()}
      const quote=await runner.run(scope,tx=>new CheckoutCouponQuoteRepository(tx).prepare(input))
      expect(quote).toMatchObject({pointsUsed:points,discountMinor:points*100,payableMinor:total-points*100,current:true})
      expect(await runner.run(scope,tx=>new CheckoutCouponQuoteRepository(tx).prepare(input))).toMatchObject({id:quote.id,replayed:true})
      const policy=new PricingAuthorizationPolicy(new PostgresPricingAuthority()),lines=[{productId:selectedProduct,quantity:1,...(points===5?{note:'少冰'}:{})}]
      const place=async(tx:Parameters<Parameters<typeof runner.run>[1]>[0])=>{
        await tx.query("UPDATE mbox.guest_shared_carts SET status='submitting',version=version+1 WHERE id=$1",[cart.id])
        const auth=await policy.authorize(tx,{scope,actor:{type:'guest',ref:actorRef},tableSessionId:session,channel:'guest_qr',lines},{sourceType:'checkout_quote',sourceId:quote.id})
        const order=await new OrderRepository(tx).createSubmitted({tableSessionId:session,publicId:`points-order-${randomUUID()}`,channel:'guest_qr',settlementMode:'immediate_payment',createdByCustomerId:customer,lines},auth)
        await policy.consume(tx,auth!,order.id);await new PaymentFulfillmentRepository(tx).prepareSubmittedOrder(order,{priorityByOrderItemId:new Map(order.items.map(i=>[i.id,0])),dueAtByOrderItemId:new Map(order.items.map(i=>[i.id,new Date(Date.now()+600000).toISOString()]))});return order
      }
      if(points===5){
        await expect(runner.run(scope,async tx=>{
          await tx.query("UPDATE mbox.guest_shared_carts SET status='submitting',version=version+1 WHERE id=$1",[cart.id])
          return policy.authorize(tx,{scope,actor:{type:'guest',ref:actorRef},tableSessionId:session,channel:'guest_qr',
            lines:[{...lines[0]!,productId:bundle}]},{sourceType:'checkout_quote',sourceId:quote.id})
        })).rejects.toThrow('报价商品、份数或选项已变化')
      }
      await expect(runner.run(scope,async tx=>{await place(tx);throw Error('rollback points order')})).rejects.toThrow('rollback points order')
      expect((await pool.query('SELECT count(*)::int AS n FROM mbox.checkout_point_holds WHERE quote_id=$1',[quote.id])).rows[0].n).toBe(0)
      let order
      if(points*100===total){
        await pool.query('UPDATE mbox.table_sessions SET guest_cart_protocol_version=2 WHERE id=$1',[session])
        const commands=new NormalizedCommandExecutor(runner),app=Fastify()
        let providerCalls=0
        const forbidden=()=>{providerCalls++;throw Error('A zero order must not call a money provider')}
        await app.register(guestCommerceServiceApiPlugin,{prefix:'/api',transactions:runner,commandExecutor:commands,commerce:new CommerceCommandService(commands,new PostgresPricingAuthority()),payments:{} as never,onlinePayments:{assertAvailable:forbidden,create:forbidden} as never,paymentMode:'wechat_jsapi',paymentActionSecret:'points-integration-key-at-least-32-bytes',
          resolveGuestContext:async()=>({scope,sessionKind:'table' as const,customerId:customer,tableSessionId:session,reservationId:null,tableCode:'POINTS',tableDisplayName:'Points',businessDate,expiresAt:new Date(Date.now()+3600000).toISOString(),capabilities:['guest.order.create','guest.session.read'],actorRef}),resolveDeviceFingerprint:()=> 'points-http-integration-device-1234'})
        try{
          const balance=await app.inject({method:'GET',url:'/api/guest/shared-cart/points'})
          expect(balance.statusCode,balance.body).toBe(200);expect(balance.json().data.availablePoints).toBe(startingBalance)
          const call={method:'POST' as const,url:'/api/guest/shared-cart/points-settlement',headers:{'idempotency-key':randomUUID()},payload:{expectedGeneration:cart.generation,expectedVersion:cart.version,couponQuoteId:quote.id}}
          const response=await app.inject(call);expect(response.statusCode,response.body).toBe(201)
          expect(response.json().data).toMatchObject({payment:null,pointsSettlement:true,pointsUsed:points,settlement:{payableAmountMinor:0}})
          const replay=await app.inject(call);expect(replay.statusCode,replay.body).toBe(200)
          expect(replay.json().meta.replayed).toBe(true);expect(replay.json().data.order.publicId).toBe(response.json().data.order.publicId)
          const wrong=await app.inject({...call,payload:{...call.payload,expectedVersion:cart.version+1}});expect(wrong.statusCode).toBe(409)
          expect(providerCalls).toBe(0)
          const id=(await pool.query('SELECT id FROM mbox.orders WHERE public_id=$1',[response.json().data.order.publicId])).rows[0].id
          order=await runner.run(scope,tx=>new OrderRepository(tx).getSubmittedForFulfillment(id))
        }finally{await app.close()}
      }else order=await runner.run(scope,place)
      if(points===5)expect((await pool.query('SELECT note FROM mbox.order_items WHERE order_id=$1',[order.id])).rows[0]?.note).toBe('少冰')
      expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE membership_id=$1',[membership])).rows[0].available_points).toBe(startingBalance-points)
      if(points*100===total){
        expect((await runner.run(scope,tx=>tx.query('SELECT mbox.order_consumption_settled($1,$2,$3) AS settled',[tenantId,storeId,order.id]))).rows[0]!.settled).toBe(true)
        await runner.run(scope,async tx=>{
          await tx.query("UPDATE mbox.orders SET payment_status='paid' WHERE id=$1",[order.id])
          expect((await new PaymentFulfillmentRepository(tx).activatePaidOrder(order!.id)).financialAttributionEligible).toBe(true)
        })
        expect((await pool.query('SELECT status FROM mbox.checkout_point_holds WHERE quote_id=$1',[quote.id])).rows[0].status).toBe('consumed')
        expect((await pool.query('SELECT count(*)::int n FROM mbox.payments WHERE order_id=$1',[order.id])).rows[0].n).toBe(0)
        expect(await runner.run(scope,tx=>readCheckoutPrintSummary(tx,[order!.id]))).toMatchObject({received:0,due:0,state:'paid'})
        const paidBills=await bills(order.id,session)
        for(const snapshot of [paidBills.order,paidBills.table]){
          expect(snapshot).toMatchObject({title:'结账单',checkoutState:'paid',totalAmountMinor:0})
          expect(snapshot.lines).toEqual(expect.arrayContaining([expect.objectContaining({name:`积分抵扣 ${points} 分（已扣除）`,totalAmountMinor:points*100})]))
          expect(snapshot.subtitle).not.toMatch(/已确认收款|未确认收款|不代表已付款/)
        }
        const service=new ItemAfterSalesCommandService(new NormalizedCommandExecutor(runner),new ItemAfterSalesOperatingEffects())
        const request={scope,employeeId:editor,businessDate,reason:'顾客退回未制作商品',idempotencyKey:randomUUID(),orderItemId:order.items.find(i=>points===20?i.parentOrderItemId!==null:i.parentOrderItemId===null)!.id,quantity:1}
        const asked=await service.request(request)
        expect(asked.value.status).toBe('requested')
        expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE membership_id=$1',[membership])).rows[0].available_points).toBe(startingBalance-points)
        const decision={scope,employeeId:editor,businessDate,reason:'核对积分退回',idempotencyKey:randomUUID(),caseId:asked.value.caseId,decision:'approved' as const}
        await expect(service.decide(decision)).rejects.toThrow('另一位')
        const view=await new ItemAfterSalesQuery(runner).item({scope,employeeId:approver,itemId:order.items.find(i=>points===20?i.parentOrderItemId!==null:i.parentOrderItemId===null)!.id})
        expect(view.cases[0]).toMatchObject({canApprove:true,pointsReturn:{approvalAmountMinor:points*100}})
        if(expiringLot)await pool.query('SELECT pg_sleep(GREATEST(0,EXTRACT(epoch FROM(expires_at-clock_timestamp())))+0.02) FROM mbox.loyalty_point_lots WHERE id=$1',[expiringLot])
        const approved=await service.decide({...decision,employeeId:approver,idempotencyKey:randomUUID()})
        expect(approved.value.stoppedQuantity).toBe(1)
        expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE membership_id=$1',[membership])).rows[0].available_points).toBe(points===20?20:30)
        expect(await runner.run(scope,tx=>new CheckoutPointsRepository(tx).restoreStoppedCase(asked.value.caseId))).toBe(0)
        const guestOrders=await runner.run(scope,tx=>loadGuestTableOrders(tx,session,customer))
        expect(guestOrders.find(o=>o.publicId===order.publicId)).toMatchObject({
          points:{used:points,restored:10,credited:expireBeforeReturn?0:10},
          pricingLabel:`积分抵扣 ${points} 分，已返还 10 分，恢复可用 ${expireBeforeReturn?0:10} 分${expireBeforeReturn?'（10 分原批次已过期）':''}`,
        })
        expect((await pool.query('SELECT print_snapshot FROM mbox.print_jobs WHERE id=$1',[paidBills.orderJobId])).rows[0].print_snapshot).toEqual(paidBills.order)
        const returnedBills=await bills(order.id,session)
        for(const snapshot of [returnedBills.order,returnedBills.table]){
          expect(snapshot.lines).toEqual(expect.arrayContaining([
            expect.objectContaining({name:'原抵扣积分累计返还',quantity:10,note:expireBeforeReturn?'累计恢复可用 0 分；其中 10 分已过期，不恢复可用余额':'累计恢复可用 10 分'}),
          ]))
        }
        expect((await pool.query('SELECT count(*)::int n FROM mbox.refunds WHERE order_id=$1',[order.id])).rows[0].n).toBe(0)
        if(points===20){
          const second=await service.request({...request,idempotencyKey:randomUUID()})
          await service.decide({...decision,employeeId:approver,caseId:second.value.caseId,idempotencyKey:randomUUID()})
          expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE membership_id=$1',[membership])).rows[0].available_points).toBe(30)
        }


      }else if(points===6||points===200){
        // Exercise the complete application lifecycle. Only channel observations
        // are fixtures: no real WeChat call, cash transfer or production data.
        const cashAmount=total-points*100,firstRefund=points===200?10000:100
        const firstRestored=Math.floor(points*firstRefund/cashAmount)
        const reports=new ProfitQueryService(runner)
        const beforeCash=(await reports.getProfitReport(scope,'day',businessDate)).revenue.cash
        const orderDate=(await pool.query('SELECT business_date::text AS order_date FROM mbox.orders WHERE id=$1',[order.id])).rows[0].order_date
        const beforeAccrual=(await reports.getProfitReport(scope,'day',orderDate)).revenue.accrual.reconciledRevenueMinor
        const commands=new NormalizedCommandExecutor(runner)
        const service=new PaymentCommandService(commands,new NormalizedPaymentCapabilityAuthorization(),new NormalizedProviderObservationAuthority())
        const observations=new VerifiedProviderObservationService(runner)
        const metadata=()=>({scope,businessDate,idempotencyKey:randomUUID(),requestFingerprint:randomUUID()})
        const payment=await runner.run(scope,tx=>new PaymentRepository(tx).createForOrder({orderId:order.id,publicId:`points-cash-${randomUUID()}`,provider:'wechat',method:'jsapi',initialStatus:'pending',principal:{type:'guest',tableSessionId:session,customerId:customer,guestSessionId:actorRef.slice('guest-session:'.length)}}))
        expect(payment.amountMinor).toBe(cashAmount)
        const transactionId=`isolated-payment-${randomUUID()}`,occurredAt=new Date().toISOString()
        const paymentObservation=await observations.recordPayment({scope,provider:'wechat',verificationKind:'callback_signature',providerEventId:randomUUID(),integrationRef:'isolated-points-payment',paymentPublicId:payment.publicId,providerTransactionId:transactionId,reportedAmountMinor:cashAmount,reportedCurrency:'CNY',status:'succeeded',occurredAt,evidence:{isolatedFixture:true}})
        const capture={...metadata(),actor:{type:'integration' as const,ref:'isolated-points-payment'},verifiedObservationId:paymentObservation,paymentPublicId:payment.publicId,provider:'wechat' as const,providerTransactionId:transactionId,reportedAmountMinor:cashAmount,reportedCurrency:'CNY',occurredAt}
        await service.recordSucceededCallback(capture)
        expect((await service.recordSucceededCallback(capture)).replayed).toBe(true)
        expect(await runner.run(scope,tx=>readCheckoutPrintSummary(tx,[order.id]))).toMatchObject({received:cashAmount,due:0,state:'paid'})
        const afterCash=(await reports.getProfitReport(scope,'day',businessDate)).revenue.cash
        expect(afterCash.paymentReceiptsMinor-beforeCash.paymentReceiptsMinor).toBe(cashAmount)
        expect((await pool.query('SELECT growth_value FROM mbox.loyalty_accounts WHERE membership_id=$1',[membership])).rows[0].growth_value).toBe(cashAmount/100)
        expect(afterCash.netReceiptsMinor-beforeCash.netReceiptsMinor).toBe(cashAmount)
        expect((await reports.getProfitReport(scope,'day',orderDate)).revenue.accrual.reconciledRevenueMinor-beforeAccrual).toBe(cashAmount)
        expect((await pool.query('SELECT subtotal_amount_minor::int subtotal,discount_amount_minor::int discount,total_amount_minor::int payable FROM mbox.orders WHERE id=$1',[order.id])).rows[0]).toEqual({subtotal:total,discount:points*100,payable:cashAmount})
        expect((await pool.query("SELECT count(*)::int n,sum(amount_minor)::int amount FROM mbox.reconciliation_entries WHERE payment_id=$1 AND entry_type='payment'",[payment.id])).rows[0]).toEqual({n:1,amount:cashAmount})
        for(const amount of [firstRefund,cashAmount-firstRefund]){
          const requested=await service.requestRefund({...metadata(),actor:{type:'employee',employeeId:editor},paymentId:payment.id,publicId:`points-refund-${randomUUID()}`,reason:'隔离积分退款验收，不出品',purpose:'return_goods',allocations:[{orderItemId:order.items[0]!.id,amountMinor:amount}]})
          const refund=requested.value.id
          expect(requested.value.status).toBe('requested')
          const balanceBefore=startingBalance-points+(amount===firstRefund?0:firstRestored)+Math.floor((amount===firstRefund?cashAmount:cashAmount-firstRefund)/1000)
          expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE membership_id=$1',[membership])).rows[0].available_points).toBe(balanceBefore)
          await expect(service.approveRefund({...metadata(),actor:{type:'employee',employeeId:editor},refundId:refund,decisionReason:'申请人不得自审'})).rejects.toThrow()
          await service.approveRefund({...metadata(),actor:{type:'employee',employeeId:approver},refundId:refund,decisionReason:'测试审批人独立审核'})
          await service.beginRefundExecution({...metadata(),actor:{type:'employee',employeeId:approver},refundId:refund})
          expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE membership_id=$1',[membership])).rows[0].available_points).toBe(balanceBefore)
          const providerRefundId=`isolated-refund-${randomUUID()}`,returnedAt=new Date().toISOString()
          const observationId=await observations.recordRefund({scope,provider:'wechat',verificationKind:'callback_signature',providerEventId:randomUUID(),integrationRef:'isolated-points-refund',refundPublicId:requested.value.publicId,providerTransactionId:providerRefundId,originalProviderTransactionId:transactionId,reportedAmountMinor:amount,reportedCurrency:'CNY',status:'succeeded',occurredAt:returnedAt,evidence:{isolatedFixture:true}})
          const result={...metadata(),actor:{type:'integration' as const,ref:'isolated-points-refund'},verifiedObservationId:observationId,refundPublicId:requested.value.publicId,provider:'wechat' as const,succeeded:true,providerRefundId,originalProviderTransactionId:transactionId,reportedAmountMinor:amount,reportedCurrency:'CNY',occurredAt:returnedAt}
          expect((await service.recordProviderRefundResult(result)).value.status).toBe('succeeded')
          expect((await service.recordProviderRefundResult(result)).replayed).toBe(true)
          expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE membership_id=$1',[membership])).rows[0].available_points).toBe(amount===firstRefund?startingBalance-points+firstRestored+Math.floor((cashAmount-firstRefund)/1000):startingBalance)
          expect((await pool.query('SELECT status FROM mbox.payments WHERE id=$1',[payment.id])).rows[0].status).toBe(amount===firstRefund?'partially_refunded':'refunded')
          expect((await pool.query('SELECT payment_status FROM mbox.orders WHERE id=$1',[order.id])).rows[0].payment_status).toBe(amount===firstRefund?'partially_refunded':'refunded')
          expect((await pool.query("SELECT count(*)::int n FROM mbox.reconciliation_entries WHERE refund_id=$1 AND entry_type='refund'",[refund])).rows[0].n).toBe(1)
          expect(await runner.run(scope,tx=>new CheckoutPointsRepository(tx).restoreRefund(order.id,refund))).toBe(0)
          const refundSnapshot=await runner.run(scope,async tx=>{
            const source=await appendOutboxMessage(tx,{aggregateType:'refund',aggregateId:refund,aggregateVersion:1,eventType:'refund.succeeded.v1',payload:{refundId:refund}})
            return (await new PrintTicketSourceRepository(tx).materializeCashierRefund(source,refund))[0]!.printSnapshot
          })
          const cumulativeRefund=amount===firstRefund?firstRefund:cashAmount
          const currentCash=(await reports.getProfitReport(scope,'day',businessDate)).revenue.cash
          expect(currentCash.netReceiptsMinor-beforeCash.netReceiptsMinor).toBe(cashAmount-cumulativeRefund)
          expect(currentCash.refundsMinor-beforeCash.refundsMinor).toBe(-cumulativeRefund)
          expect((await reports.getProfitReport(scope,'day',orderDate)).revenue.accrual.reconciledRevenueMinor-beforeAccrual).toBe(cashAmount-cumulativeRefund)
          expect(refundSnapshot.totalAmountMinor).toBe(amount)
          expect(refundSnapshot.lines).toEqual(expect.arrayContaining([expect.objectContaining({name:'原抵扣积分累计返还',quantity:amount===firstRefund?firstRestored:points})]))

        }
        expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE membership_id=$1',[membership])).rows[0].available_points).toBe(startingBalance)
      }else{
        await pool.query("UPDATE mbox.orders SET status='cancelled',cancelled_at=clock_timestamp(),fulfillment_state='cancelled',fulfillment_expires_at=NULL,fulfillment_activated_at=NULL,fulfillment_released_at=clock_timestamp() WHERE id=$1",[order.id])
        expect(await runner.run(scope,tx=>new CheckoutPointsRepository(tx).releaseCancelled(order.id))).toBe(points)
        expect(await runner.run(scope,tx=>new CheckoutPointsRepository(tx).releaseCancelled(order.id))).toBe(0)
        expect((await pool.query('SELECT available_points FROM mbox.loyalty_accounts WHERE membership_id=$1',[membership])).rows[0].available_points).toBe(30)
      }
      const pointNotices=(await pool.query('SELECT event_key,event_type,points_delta FROM mbox.official_points_notifications WHERE membership_id=$1',[membership])).rows
      const ledgerEntries=(await pool.query('SELECT id FROM mbox.loyalty_point_ledger WHERE membership_id=$1',[membership])).rows
      expect(pointNotices.filter(n=>n.event_key.startsWith('ledger:')).map(n=>n.event_key).sort()).toEqual(ledgerEntries.map(l=>'ledger:'+l.id).sort())
      expect(pointNotices.some(n=>n.event_type==='checkout_hold')).toBe(true)
      if(points*100===total)expect(pointNotices.some(n=>n.event_type==='checkout_settled'&&n.points_delta===0)).toBe(true)
      if(expireBeforeReturn)expect(pointNotices.some(n=>n.event_type==='expired_return')).toBe(true)
    }
  // This integration includes a deliberate database-clock expiry wait of up to
  // 10 seconds plus six complete settlement/refund/printing flows. Keep the
  // global 5-second limit unchanged; this is not a latency acceptance test.
  },30_000)

  it('creates, edits, previews, independently approves and publishes the cash rule with the restricted runtime login',async()=>{
    await grantFixtureStaffPermissions(pool, scope, [editor,publisher], ['loyalty.policy.manage','loyalty.policy.publish'])
    const staff=(employeeId:string)=>({scope,employeeId,businessDate})
    const experience=new CustomerExperienceService(runner,new NormalizedCommandExecutor(runner),{updateProfile:async()=>{throw Error('unused')}})
    const draft=await experience.draftLoyaltyPolicy(staff(editor),{policyCode:'BASE',pointsNumerator:1,pointsDenominatorMinor:1000,growthNumerator:1,growthDenominatorMinor:100,roundingMode:'floor',pointsValidityMonths:18,pointsRoundingScope:'order',cashRedemptionEnabled:false,reason:'确认逐单实付规则',idempotencyKey:randomUUID()})
    const configuration=new MembershipConfigurationDraftService(new PostgresMembershipConfigurationDraftRepository(runner,scope))
    const original=await configuration.get('base_points',draft.value.id)
    expect(original.content).toMatchObject({pointsRoundingScope:'order',cashRedemptionEnabled:false})
    const edited=await configuration.edit({domain:'base_points',publicId:draft.value.id,expectedRevision:original.revision,employeeId:editor,reason:'开启一分抵一元',content:{...original.content,domain:'base_points',pointsNumerator:1,pointsDenominatorMinor:1000,growthNumerator:1,growthDenominatorMinor:100,roundingMode:'floor',pointsValidityMonths:18,pointsRoundingScope:'order',cashRedemptionEnabled:true}})
    const preview=await configuration.preview('base_points',draft.value.id,approver)
    const approval={domain:'base_points' as const,publicId:draft.value.id,expectedRevision:edited.revision,reason:'核实逐单金额与积分负债',impactPreviewPublicId:preview.publicId}
    await expect(configuration.approve({...approval,approverEmployeeId:editor})).rejects.toThrow()
    await configuration.approve({...approval,approverEmployeeId:approver})
    await expect(runner.run(scope,tx=>tx.query('UPDATE mbox.loyalty_policy_versions SET cash_redemption_enabled=false WHERE id=$1',[draft.value.id]))).rejects.toThrow()
    // The publication test shares this store with active checkout fixtures. Schedule the new rule for tomorrow.
    const published=await experience.publishLoyaltyPolicy(staff(publisher),{policyId:draft.value.id,effectiveFrom:new Date(Date.now()+86_400_000).toISOString(),effectiveUntil:null,reason:'隔离库发布规则验证',idempotencyKey:randomUUID()})
    expect(published.value.status).toBe('published')
    expect((await experience.listLoyaltyPolicies(staff(editor))).find(p=>p.id===draft.value.id)).toMatchObject({cashRedemptionEnabled:true,pointsRoundingScope:'order'})
  })

  async function promisedCouponFixture(fixed:boolean,bundle=false){
    const customerId=await customer(),product=randomUUID(),area=randomUUID(),table=randomUUID(),session=randomUUID()
    await pool.query("INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,fulfillment_station,cost_amount_minor,inventory_control_mode) VALUES($1::uuid,$2,$3,$1::text,'原券菜品','snack','kitchen',100,'not_managed')",[product,tenantId,storeId])
    await pool.query("INSERT INTO mbox.product_prices(tenant_id,store_id,product_id,price_type,amount_minor,currency,valid_from) VALUES($1,$2,$3,'standard',1000,'CNY',clock_timestamp()-interval '1 day')",[tenantId,storeId,product])
    let component:string|null=null,group:string|null=null
    if(bundle){
      component=randomUUID();group=randomUUID()
      await pool.query("UPDATE mbox.products SET product_kind='bundle',fulfillment_station='none' WHERE id=$1",[product])
      await pool.query("INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,fulfillment_station,cost_amount_minor,inventory_control_mode) VALUES($1::uuid,$2,$3,$1::text,'原券自选子菜','snack','kitchen',100,'not_managed')",[component,tenantId,storeId])
      await pool.query("INSERT INTO mbox.product_prices(tenant_id,store_id,product_id,price_type,amount_minor,currency,valid_from) VALUES($1,$2,$3,'standard',1200,'CNY',clock_timestamp()-interval '1 day')",[tenantId,storeId,component])
      await pool.query("INSERT INTO mbox.product_bundle_choice_groups(id,tenant_id,store_id,bundle_product_id,code,display_name,selection_count) VALUES($1,$2,$3,$4,'CHOICE','选择菜品',1)",[group,tenantId,storeId,product])
      await pool.query('INSERT INTO mbox.product_bundle_choice_options(tenant_id,store_id,choice_group_id,component_product_id,quantity) VALUES($1,$2,$3,$4,1)',[tenantId,storeId,group,component])
    }
    const extra:Record<string,unknown>={productIds:[product]}
    if(fixed){
      const stacking=await runner.run(scope,tx=>new StackingPricingDraftRepository(tx).save({code:`PROMISE_${randomUUID().slice(0,8).toUpperCase()}`,policy:{...DEFAULT_STACKING_POLICY,allowBundlePrice:bundle},employeeId:editor,businessDate,reason:'原券报价测试',requestKey:randomUUID(),expectedVersion:0}))
      for(const [action,employeeId] of [['approve',approver],['publish',publisher]] as const)await runner.run(scope,tx=>new StackingPricingDraftRepository(tx).decide({versionId:stacking.id,action,employeeId,businessDate,reason:'原券报价测试'}))
      Object.assign(extra,{pricingKind:'fixed_price',fixedPriceMinor:990,stackingVersionId:stacking.id})
    }
    const versionId=await campaign(extra),job=await run(repo=>repo.enqueue({versionId,customerId,cycleKey:'original'}))
    expect((await run(repo=>repo.deliver(job.jobId))).status).toBe('issued')
    const benefitId=(await pool.query('SELECT benefit_id FROM mbox.member_gift_delivery_jobs WHERE id=$1',[job.jobId])).rows[0].benefit_id as string
    await pool.query("INSERT INTO mbox.areas(id,tenant_id,store_id,code,name,area_type) VALUES($1::uuid,$2,$3,'PROM_'||upper(substr($1::text,1,8)),'Promise','indoor')",[area,tenantId,storeId])
    await pool.query("INSERT INTO mbox.tables(id,tenant_id,store_id,area_id,code,display_name,capacity) VALUES($1::uuid,$2,$3,$4,'PR'||upper(substr($1::text,1,8)),'Promise',2)",[table,tenantId,storeId,area])
    await pool.query("INSERT INTO mbox.table_sessions(id,tenant_id,store_id,table_id,public_id,business_date,guest_count,status) VALUES($1::uuid,$2,$3,$4,$1::text,CURRENT_DATE,2,'open')",[session,tenantId,storeId,table])
    await pool.query("INSERT INTO mbox.table_session_customers(tenant_id,store_id,table_session_id,customer_id,relationship) VALUES($1,$2,$3,$4,'primary')",[tenantId,storeId,session,customerId])
    const actorRef=await seedActiveGuestTableAuthority(pool,{tenantId,storeId,tableSessionId:session,customerId})
    await runner.run(scope,tx=>saveProductServiceWindow(tx,product,{...DEFAULT_PRODUCT_SERVICE_WINDOW,dateFrom:'2100-01-01'}))
    await pool.query('UPDATE mbox.products SET guest_visible=false WHERE id=$1',[product])
    if(component){
      await runner.run(scope,tx=>saveProductServiceWindow(tx,component!,{...DEFAULT_PRODUCT_SERVICE_WINDOW,dateFrom:'2100-01-01'}))
      await pool.query('UPDATE mbox.products SET guest_visible=false WHERE id=$1',[component])
    }
    return{customerId,product,benefitId,session,actorRef,component,bundleSelections:group&&component?[{groups:[{groupId:group,productIds:[component]}]}]:[]}
  }

  it('fulfills an already issued gift under its original calendar after new menu hiding and sale windows',async()=>{
    const f=await promisedCouponFixture(false)
    await expect(runner.run(scope,tx=>new OrderRepository(tx,f.customerId).quoteCurrent([{productId:f.product,quantity:1}],'guest_qr'))).rejects.toThrow()
    const reservation=await runner.run(scope,tx=>new BenefitRepository(tx).reserve({benefitId:f.benefitId,customerId:f.customerId,tableSessionId:f.session,quantity:1,expiresAt:new Date(Date.now()+60_000).toISOString(),reservationIdempotencyKey:randomUUID(),reservationFingerprint:'original-gift'},f.actorRef))
    const input={benefitId:f.benefitId,benefitReservationId:reservation.id,customerId:f.customerId,tableSessionId:f.session,quantity:1,selectedProductId:f.product,redeemedByEmployeeId:editor,businessDate,redemptionIdempotencyKey:randomUUID(),redemptionFingerprint:'original-gift',authorizationSource:{kind:'employee',employeeId:editor}}
    const redeem=()=>runner.run(scope,tx=>new BenefitRepository(tx).redeem(input,{createGiftOrder:async(transaction)=>{
      const policy=new PricingAuthorizationPolicy(new PostgresPricingAuthority()),lines=[{productId:f.product,quantity:1}]
      const authority=await policy.authorize(transaction,{scope,actor:{type:'employee',employeeId:editor},tableSessionId:f.session,channel:'cashier',lines,benefitFulfillmentReservationId:reservation.id},{sourceType:'benefit',sourceId:f.benefitId})
      const order=await new OrderRepository(transaction).createSubmitted({tableSessionId:f.session,publicId:`old-gift-${randomUUID()}`,channel:'cashier',settlementMode:'immediate_payment',createdByEmployeeId:editor,lines},authority)
      await policy.consume(transaction,authority!,order.id)
      await new PaymentFulfillmentRepository(transaction).activateComplimentaryBenefitOrder(order.id,f.benefitId)
      return{reference:order.publicId}
    }},undefined,editor))
    const redeemed=await redeem()
    expect(await redeem()).toMatchObject({id:redeemed.id})
    expect((await pool.query('SELECT quantity_redeemed FROM mbox.benefits WHERE id=$1',[f.benefitId])).rows[0].quantity_redeemed).toBe(1)
    expect((await pool.query("SELECT total_amount_minor FROM mbox.orders WHERE public_id=$1",[redeemed.giftOrderReference])).rows[0].total_amount_minor).toBe('0')
  })

  it.each([false,true])('keeps an original fixed-price coupon usable through cart, quote, order and payment (bundle=%s) without admitting an uncovered portion',async(bundle)=>{
    const f=await promisedCouponFixture(true,bundle)
    const awaitedOtherCustomer=await customer()
    let cart=await runner.run(scope,tx=>new GuestSharedCartRepository(tx,f.customerId).readOpen(f.session,`GSC${randomUUID().replaceAll('-','').toUpperCase()}`))
    const input={productId:f.product,bundleSelections:f.bundleSelections,delta:1,expectedGeneration:cart.generation,expectedVersion:cart.version,actorSessionRef:f.actorRef,operationId:randomUUID()}
    await expect(runner.run(scope,tx=>new GuestSharedCartRepository(tx,f.customerId).adjust(f.session,cart.publicId,input))).rejects.toThrow()
    await expect(runner.run(scope,tx=>new OrderRepository(tx,awaitedOtherCustomer).quoteCurrent([{productId:f.product,quantity:1,bundleSelections:f.bundleSelections}],'guest_qr',false,[{requestIndex:0,benefitId:f.benefitId}]))).rejects.toThrow()
    cart=await runner.run(scope,tx=>new GuestSharedCartRepository(tx,f.customerId).adjust(f.session,cart.publicId,{...input,operationId:randomUUID(),issuedCouponBenefitId:f.benefitId}))
    const replay=await runner.run(scope,async tx=>new GuestSharedCartRepository(tx,f.customerId).adjust(f.session,cart.publicId,{...input,operationId:(await tx.query<{id:string}>("SELECT scope_operation_id AS id FROM mbox.guest_shared_cart_operations WHERE cart_id=$1 AND payload ? 'issuedCouponBenefitId'",[cart.id])).rows[0]!.id,issuedCouponBenefitId:f.benefitId}))
    expect(replay.issuedCouponPortionId).toBe(cart.issuedCouponPortionId)
    expect(replay.lines[0]!.quantity).toBe(1)
    expect(cart.issuedCouponPortionId).toBe(cart.lines[0]!.portionIds![0])
    const wallet=await runner.run(scope,tx=>new BenefitRepository(tx).listWalletForCustomer(f.customerId,null,20))
    if(bundle)expect(wallet.items.find(b=>b.id===f.benefitId)?.pricePromise?.products[0]?.bundleChoiceGroups[0]?.options[0]).toMatchObject({productId:f.component,available:true})
    expect(cart.lines[0]).toMatchObject({available:false,couponReviewAvailable:true})
    await expect(runner.run(scope,tx=>new OrderRepository(tx,f.customerId).quoteCurrent([{productId:f.product,quantity:2,bundleSelections:bundle?[...f.bundleSelections,...f.bundleSelections]:[]}],'guest_qr',false,[{requestIndex:0,benefitId:f.benefitId}]))).rejects.toThrow('次数不足')
    const selection={benefitId:f.benefitId,portionId:cart.lines[0]!.portionIds![0]!}
    const quote=await runner.run(scope,tx=>new CheckoutCouponQuoteRepository(tx).prepare({customerId:f.customerId,tableSessionId:f.session,expectedGeneration:cart.generation,expectedVersion:cart.version,selections:[selection],requestKey:randomUUID()}))
    expect(quote.payableMinor).toBe(990)
    const extraPortion=randomUUID(),mixed={...cart,lines:[{...cart.lines[0]!,quantity:2,portionIds:[selection.portionId,extraPortion]}]}
    await expect(runner.run(scope,tx=>new CheckoutCouponRepository(tx).quote({customerId:f.customerId,cart:mixed,expectedGeneration:cart.generation,expectedVersion:cart.version,selections:[selection],channel:'guest_qr'}))).rejects.toThrow('暂不可售')
    await expect(runner.run(scope,tx=>new GuestSharedCartRepository(tx,f.customerId).beginCheckout(f.session,cart.publicId,{expectedGeneration:cart.generation,expectedVersion:cart.version,operationId:randomUUID(),actorSessionRef:f.actorRef}))).rejects.toThrow('暂不可售')
    const inventoryId=randomUUID(),recipeId=randomUUID(),stockProduct=f.component??f.product
    await pool.query("UPDATE mbox.products SET inventory_control_mode='tracked' WHERE id=$1",[stockProduct])
    await pool.query("INSERT INTO mbox.inventory_items(id,tenant_id,store_id,sku,name,item_type,base_unit) VALUES($1::uuid,$2,$3,$1::text,'原券用料','ingredient','ml')",[inventoryId,tenantId,storeId])
    await pool.query("INSERT INTO mbox.recipes(id,tenant_id,store_id,product_id,version,yield_quantity,status,effective_at) VALUES($1,$2,$3,$4,1,1,'active',clock_timestamp()-interval '1 day')",[recipeId,tenantId,storeId,stockProduct])
    await pool.query('INSERT INTO mbox.recipe_items(tenant_id,store_id,recipe_id,inventory_item_id,quantity) VALUES($1,$2,$3,$4,1)',[tenantId,storeId,recipeId,inventoryId])
    await pool.query('INSERT INTO mbox.inventory_balances(tenant_id,store_id,inventory_item_id,on_hand_quantity) VALUES($1,$2,$3,0)',[tenantId,storeId,inventoryId])
    const commerce=new CommerceCommandService(new NormalizedCommandExecutor(runner),new PostgresPricingAuthority(),{inventoryEnforcementMode:'strict'})
    await expect(runner.run(scope,async tx=>{
      await new GuestSharedCartRepository(tx,f.customerId).beginCheckout(f.session,cart.publicId,{expectedGeneration:cart.generation,expectedVersion:cart.version,operationId:randomUUID(),actorSessionRef:f.actorRef,couponQuoteId:quote.id})
      return commerce.submitOrderInTransaction(tx,{scope,actor:{type:'guest',ref:f.actorRef},businessDate,idempotencyKey:randomUUID(),tableSessionId:f.session,publicId:`old-stock-${randomUUID()}`,channel:'guest_qr',settlementMode:'immediate_payment',createdByCustomerId:f.customerId,lines:[{productId:f.product,quantity:1,bundleSelections:f.bundleSelections}],pricingAuthorization:{sourceType:'checkout_quote',sourceId:quote.id}})
    })).rejects.toThrow(/库存|Insufficient/)
    expect((await pool.query('SELECT quantity_reserved FROM mbox.benefits WHERE id=$1',[f.benefitId])).rows[0].quantity_reserved).toBe(0)
    await pool.query("UPDATE mbox.products SET inventory_control_mode='not_managed' WHERE id=$1",[stockProduct])
    const order=await runner.run(scope,async tx=>{
      await new GuestSharedCartRepository(tx,f.customerId).beginCheckout(f.session,cart.publicId,{expectedGeneration:cart.generation,expectedVersion:cart.version,operationId:randomUUID(),actorSessionRef:f.actorRef,couponQuoteId:quote.id})
      const policy=new PricingAuthorizationPolicy(new PostgresPricingAuthority()),lines=[{productId:f.product,quantity:1,bundleSelections:f.bundleSelections}]
      const authority=await policy.authorize(tx,{scope,actor:{type:'guest',ref:f.actorRef},tableSessionId:f.session,channel:'guest_qr',lines},{sourceType:'checkout_quote',sourceId:quote.id})
      const order=await new OrderRepository(tx).createSubmitted({tableSessionId:f.session,publicId:`old-price-${randomUUID()}`,channel:'guest_qr',settlementMode:'immediate_payment',createdByCustomerId:f.customerId,lines},authority)
      await policy.consume(tx,authority!,order.id)
      return order
    })
    expect(order.totalAmountMinor).toBe(990)
    const payment=await runner.run(scope,tx=>new PaymentRepository(tx).createForOrder({orderId:order.id,publicId:`old-price-pay-${randomUUID()}`,provider:'simulation',method:'jsapi',initialStatus:'pending',principal:{type:'guest',tableSessionId:f.session,customerId:f.customerId,guestSessionId:f.actorRef.slice('guest-session:'.length)}}))
    const deadline=await runner.run(scope,tx=>validateProductPaymentWindow(tx,payment.id,new Date(Date.now()+300_000).toISOString()))
    expect(Date.parse(deadline)).toBeLessThanOrEqual(Date.parse(quote.expiresAt))
    await pool.query('UPDATE mbox.product_prices SET amount_minor=1500 WHERE product_id=$1',[f.product])
    expect(Date.parse(await runner.run(scope,tx=>validateProductPaymentWindow(tx,payment.id,new Date(Date.now()+300_000).toISOString())))).toBeLessThanOrEqual(Date.parse(quote.expiresAt))
    if(bundle){
      await pool.query("UPDATE mbox.products SET status='sold_out' WHERE id=$1",[f.component])
      await expect(runner.run(scope,tx=>validateProductPaymentWindow(tx,payment.id,new Date(Date.now()+300_000).toISOString()))).rejects.toThrow('商品供应时间')
      await pool.query("UPDATE mbox.products SET status='active' WHERE id=$1",[f.component])
    }
    await pool.query("UPDATE mbox.products SET status='inactive' WHERE id=$1",[f.product])
    await expect(runner.run(scope,tx=>validateProductPaymentWindow(tx,payment.id,new Date(Date.now()+300_000).toISOString()))).rejects.toThrow('商品供应时间')
    await pool.query("UPDATE mbox.products SET status='active',guest_visible=true WHERE id=$1",[f.product])
    await pool.query('UPDATE mbox.product_prices SET amount_minor=1000 WHERE product_id=$1',[f.product])
    await runner.run(scope,tx=>saveProductServiceWindow(tx,f.product,DEFAULT_PRODUCT_SERVICE_WINDOW))
    if(f.component){
      await pool.query('UPDATE mbox.products SET guest_visible=true WHERE id=$1',[f.component])
      await runner.run(scope,tx=>saveProductServiceWindow(tx,f.component!,DEFAULT_PRODUCT_SERVICE_WINDOW))
    }
    await pool.query("UPDATE mbox.benefits SET status='revoked' WHERE id=$1",[f.benefitId])
    // Ordinary product eligibility must never salvage a now-invalid discounted promise.
    await expect(runner.run(scope,tx=>validateProductPaymentWindow(tx,payment.id,new Date(Date.now()+300_000).toISOString()))).rejects.toThrow('商品供应时间')
  })

  it('does not restore revoked or expired coupons, sold-out products or legacy daily hours',async()=>{
    const f=await promisedCouponFixture(true)
    const quote=()=>runner.run(scope,tx=>new OrderRepository(tx,f.customerId).quoteCurrent([{productId:f.product,quantity:1}],'guest_qr',false,[{requestIndex:0,benefitId:f.benefitId}]))
    await pool.query("UPDATE mbox.products SET status='sold_out' WHERE id=$1",[f.product])
    await expect(quote()).rejects.toThrow()
    await pool.query("UPDATE mbox.products SET status='active',available_from=((clock_timestamp() AT TIME ZONE 'Asia/Shanghai')+interval '1 hour')::time,available_until=((clock_timestamp() AT TIME ZONE 'Asia/Shanghai')+interval '2 hours')::time WHERE id=$1",[f.product])
    await expect(quote()).rejects.toThrow()
    await pool.query('UPDATE mbox.products SET available_from=NULL,available_until=NULL WHERE id=$1',[f.product])
    await pool.query("UPDATE mbox.benefits SET status='revoked' WHERE id=$1",[f.benefitId])
    await expect(quote()).rejects.toThrow('已失效')
    const expired=await promisedCouponFixture(true)
    await pool.query("UPDATE mbox.benefits SET valid_from=clock_timestamp()-interval '2 days',valid_until=clock_timestamp()-interval '1 day' WHERE id=$1",[expired.benefitId])
    await expect(runner.run(scope,tx=>new OrderRepository(tx,expired.customerId).quoteCurrent([{productId:expired.product,quantity:1}],'guest_qr',false,[{requestIndex:0,benefitId:expired.benefitId}]))).rejects.toThrow('已失效')
  })

  it('redeems a hidden issued configurable gift through the real staff wallet endpoint and production adapter exactly once',async()=>{
    const f=await promisedCouponFixture(false,true)
    const commands=new NormalizedCommandExecutor(runner)
    const commerce=new CommerceCommandService(commands,new PostgresPricingAuthority(),{inventoryEnforcementMode:'strict'})
    const app=Fastify()
    await app.register(customerBenefitApiPlugin,{prefix:'/api',transactions:runner,
      customers:new CustomerCommandService(commands),benefits:new BenefitCommandService(commands,createGiftOrderPort(commerce)),
      resolveStaffContext:()=>({scope,employeeId:editor,businessDate}),
      resolveSelfContext:()=>({scope,customerId:f.customerId,tableSessionId:f.session,businessDate,actorRef:f.actorRef}),
      resolveGuestContext:()=>({scope,customerId:f.customerId,tableSessionId:f.session,businessDate,actorRef:f.actorRef})})
    try{
      const memberNo=(await pool.query('SELECT member_no FROM mbox.customer_memberships WHERE customer_id=$1',[f.customerId])).rows[0].member_no
      const lookup=await app.inject({method:'POST',url:'/api/staff/native-benefit-wallet/lookup',payload:{code:memberNo}})
      expect(lookup.statusCode,lookup.body).toBe(200)
      const gift=lookup.json().data.items.find((item:{id:string})=>item.id===f.benefitId)
      expect(gift.products[0].bundleChoiceGroups[0].options[0]).toMatchObject({productId:f.component,available:true})
      const command=(action:string,payload:unknown,key=`native-business-${randomUUID()}`)=>app.inject({method:'POST',url:`/api/staff/native-benefit-wallet/commands/${action}`,headers:{'idempotency-key':key},payload})
      const base={benefitId:f.benefitId,customerId:f.customerId,tableSessionId:f.session,quantity:1}
      const reserve=await command('reserve',{...base,expectedVersion:gift.version})
      expect(reserve.statusCode,reserve.body).toBe(200)
      const input={...base,reservationId:reserve.json().data.result.id,selectedProductId:f.product,bundleSelections:f.bundleSelections}
      for(const patch of [
        {bundleSelections:undefined},
        {selectedProductId:productId},
        {bundleSelections:[{groups:[{groupId:f.bundleSelections[0]!.groups[0]!.groupId,productIds:[productId]}]}]},
      ]){
        const denied=await command('redeem',{...input,...patch})
        expect(denied.statusCode,denied.body).toBeGreaterThanOrEqual(400)
        expect(denied.statusCode,denied.body).toBeLessThan(500)
      }
      await pool.query("UPDATE mbox.products SET status='sold_out' WHERE id=$1",[f.component])
      const unavailable=await command('redeem',input)
      expect(unavailable.statusCode,unavailable.body).toBeGreaterThanOrEqual(400)
      expect(unavailable.statusCode,unavailable.body).toBeLessThan(500)
      expect((await pool.query('SELECT quantity_redeemed FROM mbox.benefits WHERE id=$1',[f.benefitId])).rows[0].quantity_redeemed).toBe(0)
      expect((await pool.query('SELECT count(*)::int AS count FROM mbox.orders WHERE table_session_id=$1',[f.session])).rows[0].count).toBe(0)
      await pool.query("UPDATE mbox.products SET status='active' WHERE id=$1",[f.component])
      const key=`native-business-${randomUUID()}`,success=await command('redeem',input,key)
      expect(success.statusCode,success.body).toBe(200)
      const replay=await command('redeem',input,key)
      expect(replay.statusCode,replay.body).toBe(200)
      expect(replay.json().meta.replayed).toBe(true)
      const order=(await pool.query('SELECT id,total_amount_minor,fulfillment_state FROM mbox.orders WHERE public_id=$1',[success.json().data.result.giftOrderReference])).rows[0]
      expect(order).toMatchObject({total_amount_minor:'0',fulfillment_state:'active'})
      const child=(await pool.query('SELECT product_id,quantity,product_snapshot FROM mbox.order_items WHERE order_id=$1 AND parent_order_item_id IS NOT NULL',[order.id])).rows
      expect(child).toHaveLength(1)
      expect(child[0]).toMatchObject({product_id:f.component,quantity:1,product_snapshot:{bundleChoiceGroupId:f.bundleSelections[0]!.groups[0]!.groupId}})
      expect((await pool.query('SELECT quantity_redeemed FROM mbox.benefits WHERE id=$1',[f.benefitId])).rows[0].quantity_redeemed).toBe(1)
      expect((await pool.query('SELECT count(*)::int AS count FROM mbox.orders WHERE table_session_id=$1',[f.session])).rows[0].count).toBe(1)
    }finally{await app.close()}
  })

  async function fourTableCheckoutFixture(historyFor?: 'coupon'|'channel'|'prepaid') {
    const args=[tenantId,storeId], product=randomUUID(),area=randomUUID(), deviceSecret='local-tender-contention-fixture-32-characters'
    const day=(await runner.run(scope,tx=>tx.query<{d:string}>('SELECT mbox.current_operating_business_date($1,$2)::text d',args))).rows[0]!.d
    await pool.query("INSERT INTO mbox.areas(id,tenant_id,store_id,code,name,area_type) VALUES($3,$1,$2,$4,'模拟区域','indoor')",[...args,area,area.slice(0,8)])
    await pool.query("INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,fulfillment_station,cost_amount_minor,inventory_control_mode) VALUES($3,$1,$2,$4,'测试商品','snack','none',100,'not_managed')",[...args,product,product.slice(0,8)])
    await pool.query("INSERT INTO mbox.product_prices(tenant_id,store_id,product_id,amount_minor,valid_from) VALUES($1,$2,$3,10000,now()-interval '1 day')",[...args,product])
    await pool.query(`INSERT INTO mbox.loyalty_policy_versions(tenant_id,store_id,policy_code,version,status,points_numerator,points_denominator_minor,growth_numerator,growth_denominator_minor,rounding_mode,points_validity_months,effective_from,drafted_by_employee_id,approved_by_employee_id,approved_at,published_by_employee_id,published_at,publication_mode,reason,points_rounding_scope,cash_redemption_enabled)
      VALUES($1,$2,'BASE',1,'published',1,1000,1,100,'floor',18,now()-interval '1 day',$3,$4,now(),$5,now(),'separated','模拟积分结账','order',true) ON CONFLICT (tenant_id,store_id,policy_code,version) DO NOTHING`,[...args,editor,approver,publisher])
    const sessions=new GuestSessionService(runner,{resolveAnonymous:async()=>{throw Error('expected known test member')}},deviceSecret)
    const context=new GuestRequestContextResolver({resolve:()=>scope},new HeaderGuestDeviceFingerprintResolver(),sessions)
    const commands=new NormalizedCommandExecutor(runner)
    const payments=new PaymentCommandService(commands,new NormalizedPaymentCapabilityAuthorization(),new NormalizedProviderObservationAuthority())
    const providerPaymentIds:string[]=[]
    const app=Fastify()
    await app.register(guestCommerceServiceApiPlugin,{transactions:runner,commandExecutor:commands,commerce:new CommerceCommandService(commands,new PostgresPricingAuthority()),payments,
      onlinePayments:{assertAvailable:()=>{},assertGuestJsapiReady:async()=> 'jsapi',create:async({paymentId}:{paymentId:string})=>{
        providerPaymentIds.push(paymentId)
        return {status:'pending',paymentId,presentation:'jsapi',payload:{}}
      }} as never,
      resolveGuestContext:(req,purpose)=>context.resolve(req,purpose),resolveDeviceFingerprint:req=>context.resolveDeviceFingerprint(req),
      paymentMode:'wechat_jsapi',paymentActionSecret:deviceSecret})
    try {
      const devices=await Promise.all(['points','coupon','channel','prepaid'].map(async name=>{
        const cid=await customer(),table=randomUUID(),session=randomUUID(),qr='test-'+randomUUID(),device='device-'+cid
        await pool.query("INSERT INTO mbox.customer_identities(tenant_id,store_id,customer_id,identity_kind,identity_hash) VALUES($1,$2,$3::uuid,'wechat',encode(digest($3::text,'sha256'),'hex'))",[...args,cid])
        await pool.query("INSERT INTO mbox.tables(id,tenant_id,store_id,area_id,code,display_name,capacity,qr_version) VALUES($3,$1,$2,$4,$5,$5,4,1)",[...args,table,area,name+table.slice(0,8)])
        await pool.query('INSERT INTO mbox.table_qr_credentials(tenant_id,store_id,table_id,qr_version,credential_hash) VALUES($1,$2,$3,1,$4)',[...args,table,hashTableQrCredential(deviceSecret,scope,qr)])
        await pool.query("INSERT INTO mbox.table_sessions(id,tenant_id,store_id,table_id,public_id,business_date,guest_count,status,guest_cart_protocol_version,opened_by_employee_id,primary_service_employee_id,capacity_at_open) VALUES($3::uuid,$1,$2,$4,$3::text,$5,1,'open',2,$6,$6,4)",[...args,session,table,day,editor])
        const scan=await sessions.scanTable({scope,businessDate:day,tableQrToken:qr,customerId:cid,deviceFingerprint:device})
        if(scan.status!=='active')throw Error('test scan did not create a new guest')
        const call=(path:string,body?:Record<string,unknown>,key=randomUUID())=>app.inject({method:body?'POST':'GET',url:'/guest/shared-cart'+path,headers:{'x-mbox-guest-device':device,'x-mbox-guest-session':scan.sessionToken,'idempotency-key':key},...(body?{payload:body}:{})})
        const ok=async(path:string,body?:Record<string,unknown>)=>{const r=await call(path,body);expect(r.statusCode,r.body).toBe(200);return r.json().data}
        const empty=await ok(''),cart=await ok('/lines',{productId:product,delta:1,expectedVersion:empty.version,expectedGeneration:empty.generation})
        return {name,cid,session,table,qr,ok,call,cart,version:{expectedGeneration:cart.generation,expectedVersion:cart.version}}
      }))
      const hot=devices[0]!,coupon=devices[1]!,channel=devices[2]!,prepaid=devices[3]!
      const member=(await pool.query('SELECT id FROM mbox.customer_memberships WHERE customer_id=$1',[hot.cid])).rows[0].id
      await pool.query('INSERT INTO mbox.loyalty_accounts(tenant_id,store_id,membership_id,customer_id,available_points) VALUES($1,$2,$3,$4,200) ON CONFLICT (tenant_id,store_id,membership_id) DO UPDATE SET available_points=200',[...args,member,hot.cid])
      await pool.query("INSERT INTO mbox.loyalty_point_lots(tenant_id,store_id,membership_id,customer_id,source_type,source_id,original_points,remaining_points,available_at,expires_at) VALUES($1,$2,$3,$4,'legacy_balance','fixture',200,200,now()-interval '1 day',now()+interval '1 year')",[...args,member,hot.cid])
      const hotQuote=await hot.ok('/points-quote',{...hot.version,points:100})
      const stack=await runner.run(scope,tx=>new StackingPricingDraftRepository(tx).save({code:'LOW_'+randomUUID().slice(0,8).replaceAll('-','').toUpperCase(),policy:DEFAULT_STACKING_POLICY,employeeId:editor,businessDate:day,reason:'并发测试用券',requestKey:randomUUID(),expectedVersion:0}))
      for(const [action,employeeId] of [['approve',approver],['publish',publisher]] as const)await runner.run(scope,tx=>new StackingPricingDraftRepository(tx).decide({versionId:stack.id,action,employeeId,businessDate:day,reason:'隔离并发测试'}))
      const versionId=await campaign({productIds:[product],pricingKind:'fixed_price',fixedPriceMinor:8000,stackingVersionId:stack.id})
      const job=await run(repo=>repo.enqueue({versionId,customerId:coupon.cid,cycleKey:'concurrent-sale'}))
      expect(await run(repo=>repo.deliver(job.jobId))).toMatchObject({status:'issued'})
      const benefitId=(await pool.query('SELECT id FROM mbox.benefits WHERE customer_id=$1',[coupon.cid])).rows[0].id
      const couponQuote=await coupon.ok('/coupon-quote',{...coupon.version,selections:[{benefitId,portionId:coupon.cart.lines[0].portionIds[0]}]})
      expect(couponQuote.payableMinor).toBe(8000)
      const partner=randomUUID(),promoter=randomUUID(),promotion=randomUUID()
      await pool.query('INSERT INTO mbox.channel_store_limits(tenant_id,store_id,claim_limit,capacity_limit,cost_limit_minor) VALUES($1,$2,10000,10000,10000000) ON CONFLICT DO NOTHING',args)
      await pool.query("INSERT INTO mbox.channel_partners(id,tenant_id,store_id,name,settlement_subject) VALUES($3,$1,$2,$4,'商户')",[...args,partner,partner])
      await pool.query("INSERT INTO mbox.channel_promoters(id,tenant_id,store_id,partner_id,name) VALUES($3,$1,$2,$4,'测试')",[...args,promoter,partner])
      await pool.query("INSERT INTO mbox.channel_campaigns(id,tenant_id,store_id,title,claim_limit,capacity_limit,cost_limit_minor,accepting_claims,staff_entry_enabled,self_entry_enabled) VALUES($3,$1,$2,'模拟测试',100,100,1000000,true,true,true)",[...args,promotion])
      const now=Date.now(),when=(offset:number)=>new Date(now+offset).toISOString()
      const batch=await runner.run(scope,tx=>new ChannelDistributionRepository(tx).createBatch({campaignId:promotion,promoterId:promoter,contract:{version:'local'},rule:{
        title:'模拟渠道抵扣',totalClaims:3,perCustomerClaims:1,perVisitUses:1,claimFrom:when(-3600000),claimUntil:when(3600000),useFrom:when(-3600000),useUntil:when(7200000),
        minimumMinor:0,eligibleProductIds:[product],offer:{kind:'credit',amountMinor:10000},allowStacking:false,visitDiscountCapMinor:null,commissionBps:0,observationDays:7}}))
      await pool.query('UPDATE mbox.channel_batches SET accepting_claims=true WHERE id=$1',[batch.id])
      const claim=await runner.run(scope,tx=>new ChannelDistributionRepository(tx).issue(String(batch.offerCode),channel.cid,'self',false))
      const activation=await runner.run(scope,tx=>new ChannelDistributionRepository(tx).activate(claim.claimId,channel.cid,channel.session,'employee:'+editor))
      const historyTable=devices.find(device=>device.name===historyFor)
      const history=historyTable && await runner.run(scope,async tx=>{
        const order=await new OrderRepository(tx).createSubmitted({tableSessionId:historyTable.session,publicId:randomUUID(),channel:'staff_assisted',lines:[{productId:product,quantity:2}],createdByEmployeeId:editor})
        return order.id
      })
      if(history){
        await pool.query("UPDATE mbox.order_items SET status='delivered' WHERE order_id=$1",[history])
        await pool.query("INSERT INTO mbox.payments(id,tenant_id,store_id,order_id,public_id,provider,provider_transaction_id,method,amount_minor,status,succeeded_at) VALUES($3::uuid,$1,$2,$4,$3::text,'cash',$3::text,'cash',20000,'succeeded',now())",[...args,randomUUID(),history])
        await pool.query("UPDATE mbox.orders SET status='completed',payment_status='paid',completed_at=now() WHERE id=$1",[history])
      }
      const channelQuote=await channel.ok('/channel-quote',channel.version)
      expect(channelQuote.payableMinor).toBe(0)
      await pool.query("UPDATE mbox.table_sessions SET minimum_spend_mode='prepaid',minimum_spend_minor=15000 WHERE id=$1",[prepaid.session])
      const deposit=await runner.run(scope,tx=>new PaymentRepository(tx).createForTablePrepayment({tableSessionId:prepaid.session,customerId:prepaid.cid,publicId:randomUUID(),amountMinor:15000,provider:'postar',method:'jsapi'}))
      await pool.query("UPDATE mbox.payments SET status='succeeded',succeeded_at=now(),provider_transaction_id=id::text WHERE id=$1",[deposit.id])
      const requests=[
        {device:hot,path:'/points-settlement',body:{...hot.version,couponQuoteId:hotQuote.id}},
        {device:coupon,path:'/checkout',body:{...coupon.version,couponQuoteId:couponQuote.id}},
        {device:channel,path:'/channel-settlement',body:{...channel.version,couponQuoteId:channelQuote.id}},
        {device:prepaid,path:'/prepayment-settlement',body:prepaid.version},
      ].map(s=>({...s,key:randomUUID()}))
      const captureCouponPayment=async(paymentPublicId:string)=>{
        // Deliver the same synthetic success observation twice after the coupon checkout.
        const integrationRef='isolated-tender-payment',providerTransactionId=randomUUID(),occurredAt=new Date().toISOString()
        const observation=await new VerifiedProviderObservationService(runner).recordPayment({scope,provider:'postar',verificationKind:'callback_signature',providerEventId:randomUUID(),integrationRef,paymentPublicId,providerTransactionId,reportedAmountMinor:8000,reportedCurrency:'CNY',status:'succeeded',occurredAt})
        const capture={scope,businessDate:day,actor:{type:'integration' as const,ref:integrationRef},verifiedObservationId:observation,paymentPublicId,provider:'postar' as const,providerTransactionId,reportedAmountMinor:8000,reportedCurrency:'CNY',occurredAt,idempotencyKey:randomUUID(),requestFingerprint:randomUUID()}
        expect((await payments.recordSucceededCallback(capture)).value.status).toBe('succeeded')
        expect((await payments.recordSucceededCallback(capture)).replayed).toBe(true)
      }
      return {app,args,area,day,sessions,devices,history,member,hotQuote,benefitId,channelQuote,activation,deposit,requests,providerPaymentIds,captureCouponPayment}
    } catch(error){await app.close();throw error}
  }

  it.each(['simultaneous','channel-queued-first','coupon-first','all-in-flight-retry'] as const)('settles four tables once under cart contention (%s)',async schedule=>{
    const holdAllCarts = schedule === 'all-in-flight-retry'
    const {app,args,devices,member,hotQuote,benefitId,channelQuote,activation,deposit,requests,providerPaymentIds,captureCouponPayment}=await fourTableCheckoutFixture()
    const [hot,coupon,channel,prepaid]=devices
    if(!hot||!coupon||!channel||!prepaid)throw Error("Missing table fixture")
    try {
      const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))
      const holder=await pool.connect(),pending:Promise<void>[]=[],errors:unknown[]=[]
      const orderIds:string[]=[],paymentIds:string[]=[],elapsed:number[]=[],timedOut:boolean[]=[]
      let couponPaymentCompleted=false
      const replayOrderIds:string[]=[]
      const start=(i:number,retry=false)=>{
        const request=requests[i]!,at=performance.now()
        pending.push(request.device.call(request.path,request.body,request.key).then(async response=>{
          expect(response.statusCode,request.device.name+' '+response.body).toBe(retry?200:201)
          const data=response.json().data
          if(retry){expect(response.json().meta.replayed).toBe(true);replayOrderIds[i]=data.order.publicId}
          else {elapsed[i]=Math.round(performance.now()-at);orderIds[i]=data.order.publicId;paymentIds[i]=data.payment?.publicId
            if(request.device===coupon){await captureCouponPayment(paymentIds[i]!);couponPaymentCompleted=true}
          }
        }).catch(error=>{errors.push(String(error))}))
      }
      const waitForBlock=async(pid:number,requestIndex?:number)=>{
        for(let i=0;i<200;i++){
          const wait=(await pool.query('SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',[pid])).rows[0]
          if(wait)return Number(wait.pid)
          if(requestIndex!==undefined && elapsed[requestIndex]!==undefined)return null
          await sleep(10)
        }
        throw Error('Expected a blocked database transaction')
      }
      try{
        await holder.query('BEGIN')
        const pid=(await holder.query('SELECT pg_backend_pid() pid')).rows[0].pid
        const heldSessions=holdAllCarts?devices.map(device=>device.session):[hot.session]
        expect((await holder.query("SELECT id FROM mbox.guest_shared_carts WHERE table_session_id=ANY($1::uuid[]) AND status='open' ORDER BY id FOR UPDATE",[heldSessions])).rowCount).toBe(heldSessions.length)
        start(0)
        const hotPid=await waitForBlock(pid)
        if(hotPid===null)throw Error('The points checkout must be waiting on its cart')
        if(schedule==='simultaneous'||holdAllCarts){
          start(1)
          start(2)
        }else{
          const first=schedule==='channel-queued-first'?2:1
          start(first)
          // Dispatch the next table once the first checkout either completes or queues behind the hot one.
          await waitForBlock(hotPid,first)
          start(first===2?1:2)
        }
        start(3)
        await sleep(10000)
        const waiters=await pool.query('SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',[pid])
        expect(waiters.rowCount).toBe(heldSessions.length)
        for(let i=0;i<4;i++){timedOut[i]=elapsed[i]===undefined;start(i,true)}
        await sleep(1000)
        expect(timedOut).toEqual([true,holdAllCarts,holdAllCarts,holdAllCarts])
        if(!holdAllCarts){
          expect(couponPaymentCompleted).toBe(true)
          expect(replayOrderIds.slice(1)).toEqual(orderIds.slice(1))
        }
      }finally{await holder.query('ROLLBACK');holder.release();await Promise.all(pending)}
      console.info('cross_tender_contention',JSON.stringify({schedule,elapsed,timedOut,errors}))
      expect(errors).toEqual([])
      expect(replayOrderIds).toEqual(orderIds)
      expect(couponPaymentCompleted).toBe(true)
      for(const [i,r] of requests.entries()){
        const replay=await r.device.call(r.path,r.body,r.key)
        expect(replay.statusCode,replay.body).toBe(200)
        expect(replay.json().data.order.publicId).toBe(orderIds[i])
        const stale=await r.device.call(r.path,r.body,randomUUID())
        expect(stale.statusCode,stale.body).toBeGreaterThanOrEqual(400)
        expect(stale.statusCode,stale.body).toBeLessThan(500)
        expect((await pool.query('SELECT public_id FROM mbox.orders WHERE table_session_id=$1',[r.device.session])).rows).toEqual([{public_id:orderIds[i]}])
      }
      const pointDebits=await pool.query("SELECT source_id,points_delta FROM mbox.loyalty_point_ledger WHERE tenant_id=$1 AND store_id=$2 AND membership_id=$3 AND entry_type='redeem'",[...args,member])
      expect(pointDebits.rows).toEqual([{source_id:hotQuote.id,points_delta:-100}])
      const paymentRow=(await pool.query('SELECT id FROM mbox.payments WHERE public_id=$1',[paymentIds[1]])).rows[0]
      expect([...new Set(providerPaymentIds)]).toEqual([paymentRow.id])
      expect((await pool.query('SELECT quantity_reserved,quantity_redeemed FROM mbox.benefits WHERE id=$1',[benefitId])).rows[0]).toEqual({quantity_reserved:0,quantity_redeemed:1})
      expect((await pool.query('SELECT quantity FROM mbox.benefit_redemptions WHERE benefit_id=$1',[benefitId])).rows).toEqual([{quantity:1}])
      expect((await pool.query('SELECT status,amount_minor::int amount FROM mbox.payments WHERE order_id=(SELECT id FROM mbox.orders WHERE public_id=$1)',[orderIds[1]])).rows).toEqual([{status:'succeeded',amount:8000}])
      expect((await pool.query('SELECT amount_minor::int amount FROM mbox.channel_price_applications WHERE quote_id=$1',[channelQuote.id])).rows).toEqual([{amount:10000}])
      expect((await pool.query('SELECT applied_discount_minor::int amount FROM mbox.channel_activations WHERE id=$1',[activation.activationId])).rows).toEqual([{amount:10000}])
      expect((await pool.query('SELECT amount_minor::int amount FROM mbox.table_prepayment_allocations WHERE payment_id=$1',[deposit.id])).rows).toEqual([{amount:10000}])
      expect((await runner.run(scope,tx=>new TablePrepaymentRepository(tx).snapshot(prepaid.session)))?.availableMinor).toBe(5000)
    }finally{await app.close()}
  },45000)
  const movementCases = (['transfer','split'] as const).flatMap(operation =>
    (['ordinary','movement-first','checkout-first'] as const).flatMap(order =>
      (order==='ordinary' ? ['coupon'] as const : ['coupon','channel','prepaid'] as const).map(tender=>({operation,order,tender}))))
  it.each(movementCases)('reconciles four checkouts during staff $operation ($order, $tender)', async ({operation,order,tender})=>{
    const fixture=await fourTableCheckoutFixture(tender)
    const {app,day,area,args,sessions,requests,benefitId,channelQuote,deposit,member}=fixture
    const affected=requests.find(request=>request.device.name===tender)!
    const source=affected.device, destination=randomUUID(),staff=Fastify()
    const staffKey=randomUUID()
    const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))
    const holder=await pool.connect()
    try {
      await grantFixtureStaffPermissions(pool,scope,[editor],['table.view_all','table.transfer','table.participation.manage'])
      await staff.register(tableManagementApiPlugin,{transactions:runner,commands:new TableManagementCommandService(new NormalizedCommandExecutor(runner)),resolveContext:()=>({scope,employeeId:editor,businessDate:day})})
      await pool.query("INSERT INTO mbox.tables(id,tenant_id,store_id,area_id,code,display_name,capacity) VALUES($1,$2,$3,$4,$5,'目的桌',4)",[destination,...args,area,destination.slice(0,8)])
      await pool.query('UPDATE mbox.table_sessions SET guest_count=2 WHERE id=$1',[source.session])
      const companion=await customer()
      const companionScan=await sessions.scanTable({scope,businessDate:day,tableQrToken:source.qr,customerId:companion,deviceFingerprint:'companion-'+companion})
      expect(companionScan.status).toBe('active')
      const participation=(await pool.query('SELECT public_id FROM mbox.table_session_customer_participations WHERE table_session_id=$1 AND customer_id=$2 AND left_at IS NULL',[source.session,source.cid])).rows[0]
      const location=(await pool.query('SELECT location_version FROM mbox.table_sessions WHERE id=$1',[source.session])).rows[0]
      const guard={movementRevision:'0',sourceTableId:source.table,sourceLocationVersion:Number(location.location_version),sourceGuestCount:2,targetGuestCount:0,targetCapacity:4}
      const move=()=>staff.inject({method:'POST',url:'/table-management/sessions/'+source.session+(operation==='transfer'?'/transfer':'/participant-movements'),headers:{'idempotency-key':staffKey},payload:operation==='transfer'
        ? {targetTableId:destination,expectedSourceTableId:source.table,expectedLocationVersion:guard.sourceLocationVersion}
        : {movementHistoryConfirmed:true,movementGuard:guard,movementKind:'participant_split',targetTableId:destination,targetTableSessionId:null,movedGuestCount:1,participantPublicIds:[participation.public_id],reason:'隔离并发拆桌'}})
      const elapsed:Record<string,number>={}
      const submit=async (request:typeof affected)=>{
        const at=performance.now()
        const response=await request.device.call(request.path,request.body,request.key)
        if(request!==affected && request.device.name==='coupon' && response.statusCode===201){
          await fixture.captureCouponPayment(response.json().data.payment.publicId)
        }
        elapsed[request.device.name]=Math.round(performance.now()-at)
        return response
      }
      const waitForWaiter=async(pid:number)=>{
        const deadline=Date.now()+4000
        while(Date.now()<deadline){
          const rows=(await pool.query('SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',[pid])).rows
          if(rows.length)return Number(rows[0].pid)
          await sleep(10)
        }
        throw new Error('Expected database wait behind '+pid)
      }
      const submissions=new Map<string,ReturnType<typeof submit>>()
      let oldCodeScan:ReturnType<typeof sessions.scanTable>|undefined
      let staffRequest:ReturnType<typeof move>|undefined
      let inFlightRetry:ReturnType<typeof source.call>|undefined
      let waitingAtTimeout:string[]=[]
      let movementLocks:{mode:string;granted:boolean;count:number}[]=[]
      const launchOthers=()=>{for(const request of requests)if(!submissions.has(request.device.name))submissions.set(request.device.name,submit(request))}
      try {
        if(order==='ordinary'){
          launchOthers()
          staffRequest=move()
        }else{
          await holder.query('BEGIN')
          const pid=Number((await holder.query('SELECT pg_backend_pid() pid')).rows[0].pid)
          if(order==='checkout-first'){
            await holder.query("SELECT id FROM mbox.guest_shared_carts WHERE table_session_id=$1 AND status='open' FOR UPDATE",[source.session])
            submissions.set(tender,submit(affected))
            const checkoutPid=await waitForWaiter(pid)
            staffRequest=move()
            await waitForWaiter(checkoutPid)
          }else{
            await holder.query('SELECT id FROM mbox.tables WHERE id=$1 FOR UPDATE',[destination])
            staffRequest=move()
            const staffPid=await waitForWaiter(pid)
            if(operation==='transfer' && tender==='channel'){
              oldCodeScan=sessions.scanTable({scope,businessDate:day,tableQrToken:source.qr,customerId:companion,deviceFingerprint:'companion-'+companion})
              await waitForWaiter(staffPid)
            }
          }
          launchOthers()
          await sleep(10000)
          movementLocks=(await pool.query(`SELECT mode,granted,count(*)::int AS count FROM pg_locks
            WHERE locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
            AND objsubid=1 AND ((classid::bigint<<32)|objid::bigint)=hashtextextended($1,0)
            GROUP BY mode,granted ORDER BY mode,granted`,['table-customer-movement:'+args.join(':')])).rows
          waitingAtTimeout=requests.map(r=>r.device.name).filter(name=>elapsed[name]===undefined)
          inFlightRetry=source.call(affected.path,affected.body,affected.key)
          await sleep(1000)
        }
      }finally{if(order!=='ordinary')await holder.query('ROLLBACK')}
      const movement=await staffRequest!
      if(oldCodeScan)expect((await oldCodeScan).status).toBe('waiting_for_table')
      const initial=await Promise.all(requests.map(r=>submissions.get(r.device.name)!))
      const retryDuring=await inFlightRetry
      const couponResponse=initial[1]!
      if(tender==='coupon' && couponResponse.statusCode<300)await fixture.captureCouponPayment(couponResponse.json().data.payment.publicId)
      const retryAfter=await source.call(affected.path,affected.body,affected.key)
      const stale=await source.call(affected.path,affected.body,randomUUID())
      console.info('four_table_staff_move',JSON.stringify({operation,order,tender,elapsed,waitingAtTimeout,movementLocks,staff:movement.statusCode,reason:movement.json().error,
        checkouts:initial.map(r=>r.statusCode),duplicate:retryDuring?.statusCode,after:retryAfter.statusCode,afterReason:retryAfter.json().error?.code,fresh:stale.statusCode}))
      expect([200,409],movement.body).toContain(movement.statusCode)
      const moved=movement.statusCode===200
      if(order!=='ordinary'){
        expect(waitingAtTimeout).toEqual([tender])
        const pendingCouponBlocksSplit=operation==='split' && order==='checkout-first' && tender==='coupon'
        expect(moved,movement.body).toBe(!pendingCouponBlocksSplit)
      }
      if(operation==='transfer')expect(moved,movement.body).toBe(true)
      if(moved)expect([401,403,409],retryAfter.body).toContain(retryAfter.statusCode)
      else expect(movement.json().error.code).toBe('TABLE_PARTICIPANT_NOT_COMMITTED')
      for(const [i,request] of requests.entries()){
        const response=initial[i]!, table=request.device
        if(request!==affected)expect(response.statusCode,response.body).toBe(201)
        else if(order==='checkout-first'||!moved)expect([200,201],response.body).toContain(response.statusCode)
        else if(order==='movement-first')expect([401,403,409],response.body).toContain(response.statusCode)
        const accepted=response.statusCode<300
        if(!accepted)expect([401,403,409],response.body).toContain(response.statusCode)
        const rows=(await pool.query('SELECT public_id,created_by_customer_id FROM mbox.orders WHERE table_session_id=$1 AND id<>$2',[table.session,fixture.history])).rows
        expect(rows).toEqual(accepted?[{public_id:response.json().data.order.publicId,created_by_customer_id:table.cid}]:[])
        const current=(await pool.query('SELECT table_id FROM mbox.table_sessions WHERE id=$1',[table.session])).rows[0]
        expect(current.table_id).toBe(request===affected&&moved&&operation==='transfer'?destination:table.table)
      }
      for(const response of [retryDuring,retryAfter]){
        if(!response)continue
        if(response.statusCode<300)expect(response.json().data.order.publicId).toBe(initial[requests.indexOf(affected)]!.json().data.order.publicId)
        else expect([401,403,409],response.body).toContain(response.statusCode)
      }
      expect(stale.statusCode,stale.body).toBeGreaterThanOrEqual(400)
      expect(stale.statusCode,stale.body).toBeLessThan(500)
      const events=(await pool.query('SELECT source_table_session_id,target_table_session_id,source_table_id,target_table_id FROM mbox.table_customer_movement_events WHERE source_table_session_id=$1',[source.session])).rows
      expect(events).toHaveLength(moved?1:0)
      if(moved){
        const destinationSession=operation==='transfer'?source.session:movement.json().data.targetTableSessionId
        expect(events[0]).toMatchObject({source_table_id:source.table,target_table_id:destination,target_table_session_id:destinationSession})
        const present=(await pool.query('SELECT table_session_id FROM mbox.table_session_customer_participations WHERE customer_id=$1 AND left_at IS NULL',[source.cid])).rows
        expect(present).toEqual([{table_session_id:destinationSession}])
        if(operation==='split'){
          expect((await pool.query('SELECT id FROM mbox.orders WHERE table_session_id=$1',[destinationSession])).rowCount).toBe(0)
          expect((await pool.query('SELECT table_session_id FROM mbox.table_session_customer_participations WHERE customer_id=$1 AND left_at IS NULL',[companion])).rows).toEqual([{table_session_id:source.session}])
        }
      }
      const history=await pool.query('SELECT o.table_session_id,p.amount_minor::int amount,p.status FROM mbox.orders o JOIN mbox.payments p ON p.order_id=o.id WHERE o.id=$1',[fixture.history])
      expect(history.rows).toEqual([{table_session_id:source.session,amount:20000,status:'succeeded'}])
      const paid=couponResponse.statusCode<300
      expect((await pool.query('SELECT table_session_id,quantity FROM mbox.benefit_redemptions WHERE benefit_id=$1',[benefitId])).rows).toEqual(paid?[{table_session_id:requests[1]!.device.session,quantity:1}]:[])
      expect((await pool.query('SELECT quantity_redeemed,quantity_reserved FROM mbox.benefits WHERE id=$1',[benefitId])).rows[0]).toEqual({quantity_redeemed:paid?1:0,quantity_reserved:0})
      const used=await pool.query('SELECT applied_discount_minor::int amount FROM mbox.channel_activations WHERE id=$1',[fixture.activation.activationId])
      expect(used.rows).toEqual([{amount:initial[2]!.statusCode<300?10000:0}])
      const allocated=initial[3]!.statusCode<300
      expect((await runner.run(scope,tx=>new TablePrepaymentRepository(tx).snapshot(requests[3]!.device.session)))?.availableMinor).toBe(allocated?5000:15000)
      const couponPayments=await pool.query('SELECT p.amount_minor::int amount,p.status FROM mbox.payments p JOIN mbox.orders o ON o.id=p.order_id WHERE o.table_session_id=$1 AND o.id<>$2',[requests[1]!.device.session,fixture.history])
      expect(couponPayments.rows).toEqual(paid?[{amount:8000,status:'succeeded'}]:[])
      expect(new Set(fixture.providerPaymentIds).size).toBe(paid?1:0)
      expect((await pool.query('SELECT o.table_session_id,a.amount_minor::int amount FROM mbox.channel_price_applications a JOIN mbox.orders o ON o.id=a.order_id WHERE a.quote_id=$1',[channelQuote.id])).rows).toEqual(initial[2]!.statusCode<300?[{table_session_id:requests[2]!.device.session,amount:10000}]:[])
      expect((await pool.query('SELECT o.table_session_id,a.amount_minor::int amount FROM mbox.table_prepayment_allocations a JOIN mbox.orders o ON o.id=a.order_id WHERE a.payment_id=$1',[deposit.id])).rows).toEqual(allocated?[{table_session_id:requests[3]!.device.session,amount:10000}]:[])
      expect((await pool.query("SELECT points_delta FROM mbox.loyalty_point_ledger WHERE membership_id=$1 AND entry_type='redeem'",[member])).rows).toEqual([{points_delta:-100}])
    }finally{holder.release();await staff.close();await app.close()}
  },35000)

})
