import { readOperatingHistory } from './operating-history-query.js'
import { KdsRepository } from './kds-repository.js'
import { InventoryRepository } from './inventory-repository.js'
import { RefundFulfillmentRepository } from './refund-fulfillment-repository.js'
import { readTables } from './operations-query-service.js'
import { listTableOrderDetailsForSession } from './commerce-kds-api.js'
import { OnlinePaymentService } from './online-payment-service.js'
import { GuestImmediateCheckoutReconciliationService } from './guest-immediate-checkout-reconciliation-service.js'
import { StaleGuestImmediatePaymentWorker } from './stale-guest-immediate-payment-worker.js'
import {PaymentProviderActionRepository} from './payment-provider-action-repository.js'
import { applyProviderQueryObservation, reconcileStalePendingOnlinePayment } from './pending-online-payment-reconciliation.js'
import {historicalPaymentDisplayAllowlist,repairHistoricalPaymentDisplays} from '../../scripts/repair-five-historical-payment-displays.mjs'
import Fastify from 'fastify'
import {paymentFinanceApiPlugin} from './payment-finance-api.js'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Pool } from 'pg'
import { runNormalizedMigrations, unwrapNormalizedMigrationTransaction } from '../migrate-normalized.js'
import { NormalizedCommandExecutor, type AuditActor } from './command-executor.js'
import { PaymentCommandService } from './payment-command-service.js'
import { NormalizedPaymentCapabilityAuthorization, type PaymentCapabilityAuthorizationPort } from './payment-security-policy.js'
import { StaffAccessManagementService } from './staff-access-management-service.js'
import type { StaffPermissionDeploymentChange } from '../../src/shared/normalized-contracts.js'
import {
  NormalizedProviderObservationAuthority,
  VerifiedProviderObservationService,
} from './provider-verification-observation.js'
import {
  ScopedPostgresTransactionRunner,
  type PostgresPool,
} from './transaction-runner.js'

const databaseUrl = process.env.TEST_NORMALIZED_DATABASE_URL
const integration = databaseUrl ? describe : describe.skip

const tenantId = 'ca500000-0000-4000-8000-000000000001'
const storeId = 'ca500000-0000-4000-8000-000000000002'
const requesterId = 'ca500000-0000-4000-8000-000000000003'
const approverId = 'ca500000-0000-4000-8000-000000000004'
const cashierId = 'ca500000-0000-4000-8000-000000000005'
const areaId = 'ca500000-0000-4000-8000-000000000006'
const productId = 'ca500000-0000-4000-8000-000000000007'
const businessDate = '2026-08-12'
let providerObservationRecorder: VerifiedProviderObservationService

const allowAll: PaymentCapabilityAuthorizationPort = {
  assertEmployeeCapability: async () => undefined,
  assertEmployeeOrderAccess: async () => undefined,
  assertRefundRequestLimit: async () => undefined,
  assertRefundApproval: async () => undefined,
}

interface CashierFixture {
  orderId: string
  itemIds: string[]
  totals: number[]
  total: number
  sessionId: string
}

interface FinancialSnapshot {
  order_status: string
  payment_status: string
  gross_paid_minor: string
  refunded_minor: string
  net_minor: string
  pending_payments: string
  payment_entries: string
  refund_entries: string
  refund_entry_minor: string
}

integration('normalized cashier payment and refund extreme scenarios', () => {
  let pool: Pool
  let service: PaymentCommandService

  beforeAll(async () => {
    await runNormalizedMigrations(databaseUrl!)
    pool = new Pool({ connectionString: databaseUrl, max: 12 })
    const runner = new ScopedPostgresTransactionRunner(asPool(pool))
    providerObservationRecorder = new VerifiedProviderObservationService(runner)
    service = new PaymentCommandService(
      new NormalizedCommandExecutor(runner),
      allowAll,
      new NormalizedProviderObservationAuthority(),
    )
    await seedFoundation(pool)
  })

  afterAll(async () => {
    await pool?.end()
  })

  const scope = { tenantId, storeId }
  const run = <T,>(work: (tx: import('./transaction-runner.js').ScopedTransaction) => Promise<T>) => new ScopedPostgresTransactionRunner(asPool(pool)).run(scope, work)
  const tableState = async (sessionId: string) => (await run(tx => readTables(tx, cashierId, true))).find(table => table.activeSession?.id === sessionId)?.activeSession

  it.each([
    { collected: 0, status: 'closed' }, { collected: 600, status: 'closed' },
    { collected: 1200, status: 'closed' }, { collected: 1200, status: 'failed' },
  ] as const)('settles the old $status JSAPI attempt when another tender collected $collected', async ({ collected, status }) => {
    const order = await createOrder(pool, [1200])
    if (collected > 0) {
      await service.recordManual({
        ...metadata(randomUUID(), actor(cashierId)), orderId: order.orderId, orderIds: [order.orderId],
        publicId: randomUUID(), provider: 'cash', method: 'cash', amountMinor: collected,
        expectedOutstandingMinor: 1200, evidence: { collectedByEmployeeId: cashierId, receiptReference: randomUUID() },
      })
    }
    const full = collected === 1200
    await pool.query(`UPDATE mbox.orders SET channel='guest_qr',settlement_mode='immediate_payment',
      fulfillment_state=CASE WHEN $2 THEN 'active' ELSE 'awaiting_payment' END,
      fulfillment_activated_at=CASE WHEN $2 THEN now() END,
      fulfillment_expires_at=CASE WHEN NOT $2 THEN now()+interval '10 minutes' END WHERE id=$1`, [order.orderId,full])
    if (!full) await pool.query("UPDATE mbox.order_items SET status='submitted' WHERE order_id=$1", [order.orderId])
    const id=randomUUID(), publicId=randomUUID(), providerId=randomUUID()
    await pool.query(`INSERT INTO mbox.payments
      (id,tenant_id,store_id,order_id,public_id,provider,method,amount_minor,currency,status,created_at)
      VALUES ($1,$2,$3,$4,$5,'postar','jsapi',1200,'CNY','pending',now()-interval '5 minutes')`,
      [id,tenantId,storeId,order.orderId,publicId])
    await pool.query(`INSERT INTO mbox.payment_reconciliation_states(payment_id,tenant_id,store_id,next_query_at)
      VALUES($1,$2,$3,now()) ON CONFLICT DO NOTHING`,[id,tenantId,storeId])
    const runner=new ScopedPostgresTransactionRunner(asPool(pool))
    const reconciliation=new GuestImmediateCheckoutReconciliationService(
      new NormalizedCommandExecutor(runner),new NormalizedProviderObservationAuthority())
    const observedAt=new Date().toISOString()
    let externalQueries=0
    if (full) {
      await providerObservationRecorder.recordPayment({scope,provider:'postar',verificationKind:'active_query_binding',
        providerEventId:randomUUID(),integrationRef:'postar-close-payment',paymentPublicId:publicId,
        providerTransactionId:providerId,reportedAmountMinor:1200,reportedCurrency:'CNY',status,
        settlementChannel:'wechat',occurredAt:observedAt,evidence:{}})
    }
    const online = new OnlinePaymentService(runner,'worker-test-secret-at-least-thirty-two-bytes',{
      provider:'postar',environment:'test',agencyId:'TESTAGENCY',merchantId:'TESTMERCHANT',publicKey:'TESTPUBLICKEY',
      callbackUrl:'https://example.test/callback',timeoutMs:1000,wechat:null,
    },{
      createPayment:async()=>{throw Error('unexpected create')},closePayment:async()=>{throw Error('unexpected close')},
      queryRefund:async()=>{throw Error('unexpected refund query')},requestRefund:async()=>{throw Error('unexpected refund')},
      queryPayment:async()=>{
        externalQueries++
        if (full) throw Error('offline provider must not block a saved terminal observation')
        return {paymentIntentId:publicId,providerTransactionId:providerId,status,amount:1200,
        currency:'CNY',merchantId:'TESTMERCHANT',occurredAt:observedAt,settlementChannel:'wechat'}
      },
    })
    let observation: string | undefined
    const worker = new StaleGuestImmediatePaymentWorker({
      onlinePayments: {
        listStaleGuestImmediateCheckoutPaymentCandidates:async (...args)=>(await online.listStaleGuestImmediateCheckoutPaymentCandidates(...args)).filter(row=>row.id===id),
        closeSystem:input=>online.closeSystem(input),
        recordAutomaticPaymentQueryOutcome:(...args)=>online.recordAutomaticPaymentQueryOutcome(...args),
      },
      payments:service,
      reconciliation:{
        commitTerminal:async command=>{
          observation=command.verifiedObservationId
          const results=await Promise.all([reconciliation.commitTerminal(command),reconciliation.commitTerminal(command)])
          expect(results.map(r=>r.replayed).sort()).toEqual([false,true])
          return results[0]!
        },
        abandonUnresolved:input=>reconciliation.abandonUnresolved(input),
      },
    })
    const batch=await worker.runBatch(scope,'guest-test',businessDate)
    expect(externalQueries).toBe(full?0:1)
    expect(batch.queriedPaymentIds).toEqual([id])
    expect(batch.failedPaymentIds).toEqual([])
    expect(batch.terminalAbandonedPaymentIds).toEqual(collected?[]:[id])
    expect((await worker.runBatch(scope,'guest-test',businessDate)).claimed).toBe(0)
    const state=async()=> (await pool.query(`
      SELECT o.status,o.payment_status,o.fulfillment_state,i.status AS item_status,p.status AS attempt,
        coalesce((p.provider_snapshot->>'guestCheckoutAbandoned')::boolean,false) AS abandoned,
        r.phase, v.consumed_at IS NOT NULL AS consumed,
        (SELECT count(*)::int FROM mbox.guest_immediate_checkout_abandonment_events WHERE payment_id=p.id) AS retirements,
        (SELECT count(*)::int FROM mbox.kds_tasks WHERE order_item_id=i.id) AS tasks,
        (SELECT count(*)::int FROM mbox.reconciliation_entries WHERE payment_id=p.id AND entry_type='payment') AS receipts
      FROM mbox.orders o JOIN mbox.order_items i ON i.order_id=o.id JOIN mbox.payments p ON p.order_id=o.id
      JOIN mbox.payment_reconciliation_states r ON r.payment_id=p.id
      JOIN mbox.verified_provider_observations v ON v.id=$2 WHERE p.id=$1`,[id, observation])).rows[0]
    const after=await state()
    expect(after).toMatchObject({status:collected?'submitted':'cancelled', payment_status:full?'paid':collected?'partially_paid':'unpaid',
      fulfillment_state:full?'active':collected?'awaiting_payment':'cancelled', item_status:full?'delivered':collected?'submitted':'cancelled',
      attempt:status,abandoned:!collected,phase:'stopped',consumed:true,retirements:collected?0:1,tasks:0,receipts:0})
    const actual=await pool.query("SELECT coalesce(sum(amount_minor),0)::int AS net FROM mbox.order_payment_facts WHERE order_id=$1 AND status='succeeded'",[order.orderId])
    expect(actual.rows[0].net).toBe(collected)
    if (full || collected === 0) {
      await succeedPaymentCallback(service,{publicId,amountMinor:1200},providerId)
      await succeedPaymentCallback(service,{publicId,amountMinor:1200},providerId)
      expect(await state()).toMatchObject({attempt:'succeeded',status:full?'submitted':'cancelled',fulfillment_state:full?'active':'cancelled',
        item_status:full?'delivered':'cancelled',tasks:0,retirements:full?0:1,receipts:1})
      const followups=await pool.query('SELECT count(*)::int AS n FROM mbox.guest_immediate_checkout_late_capture_refund_followups WHERE payment_id=$1',[id])
      expect(followups.rows[0].n).toBe(full?0:1)
    }
  })

  it.each(['failed','closed','succeeded'] as const)('applies %s through the production-length worker identity and real command transaction',async status=>{
    const fixture=await createOrder(pool,[1200]),payment=await initiateOnlinePayment(service,fixture.orderId)
    const runner=new ScopedPostgresTransactionRunner(asPool(pool))
    const online=new OnlinePaymentService(runner,'worker-test-secret-at-least-thirty-two-bytes',{
      provider:'postar',environment:'test',agencyId:'TESTAGENCY',merchantId:'TESTMERCHANT',publicKey:'TESTPUBLICKEY',
      callbackUrl:'https://example.test/callback',timeoutMs:1000,wechat:null,
    },{createPayment:async()=>{throw new Error('unexpected create')},closePayment:async()=>{throw new Error('unexpected close')},
      requestRefund:async()=>{throw new Error('unexpected refund')},queryRefund:async()=>{throw new Error('unexpected refund query')},
      queryPayment:async()=>({paymentIntentId:payment.publicId,providerTransactionId:`worker-tx-${payment.id}`,status,
        amount:1200,currency:'CNY',merchantId:'TESTMERCHANT',occurredAt:'2026-08-12T12:00:00Z'})})
    const worker=new StaleGuestImmediatePaymentWorker({onlinePayments:{
      listStaleGuestImmediateCheckoutPaymentCandidates:async()=>[],listStalePendingPostarPaymentIds:async()=>(await pool.query("SELECT id FROM mbox.payments WHERE id=$1 AND status IN('created','pending')",[payment.id])).rows.map(row=>row.id),
      closeSystem:input=>online.closeSystem(input),querySystem:input=>online.querySystem(input),
      recordAutomaticPaymentQueryOutcome:(...args)=>online.recordAutomaticPaymentQueryOutcome(...args),
    },payments:service,reconciliation:{commitTerminal:async()=>{throw new Error('unexpected retire')},abandonUnresolved:async()=>{throw new Error('unexpected abandon')}}})
    const workerId='w'.repeat(17)+':stale-guest-immediate-payment-reconciliation'
    for(let attempt=0;attempt<2;attempt++){
      const batch=await worker.runBatch(scope,workerId,businessDate,{now:()=>1789780800000})
      expect(batch.failedPaymentIds).toEqual([])
      expect(batch.generalReconciliationFailed).toBe(false)
    }
    expect((await pool.query('SELECT status FROM mbox.payments WHERE id=$1',[payment.id])).rows[0].status).toBe(status)
    expect((await pool.query('SELECT count(*)::int count FROM mbox.reconciliation_entries WHERE payment_id=$1',[payment.id])).rows[0].count).toBe(status==='succeeded'?1:0)
    expect((await pool.query('SELECT count(*)::int count FROM mbox.verified_provider_observations WHERE payment_id=$1 AND consumed_at IS NULL',[payment.id])).rows[0].count).toBe(0)
  })

  it('persists typed pre-dispatch failure without receipts and preserves an already captured payment',async()=>{
    const fixture=await createOrder(pool,[1000])
    const payment=await initiateOnlinePayment(service,fixture.orderId)
    await pool.query(`INSERT INTO mbox.payment_provider_actions(tenant_id,store_id,payment_id,presentation,initiated_by_type,initiated_by_ref,state,expires_at)
      VALUES($1,$2,$3,'qr','employee',$4,'creating',clock_timestamp()+interval '5 minutes')`,[tenantId,storeId,payment.id,cashierId])
    const mark=()=>run(tx=>new PaymentProviderActionRepository(tx,'isolated-action-test-secret-at-least-32-bytes')
      .markFailed(payment.id,'POSTAR_CREATE_NOT_SUBMITTED_INVALID_REQUEST','not_submitted'))
    await mark()
    expect((await pool.query('SELECT status,provider_snapshot FROM mbox.payments WHERE id=$1',[payment.id])).rows[0])
      .toMatchObject({status:'failed',provider_snapshot:{providerStatus:'not_submitted',errorCode:'POSTAR_CREATE_NOT_SUBMITTED_INVALID_REQUEST'}})
    expect(await financialSnapshot(pool,fixture.orderId)).toMatchObject({payment_status:'unpaid',payment_entries:'0',gross_paid_minor:'0'})
    await mark()
    expect(await financialSnapshot(pool,fixture.orderId)).toMatchObject({payment_status:'unpaid',payment_entries:'0'})
    const paidFixture=await createOrder(pool,[1000])
    const paid=await captureOnlinePayment(service,paidFixture.orderId)
    await run(tx=>new PaymentProviderActionRepository(tx,'isolated-action-test-secret-at-least-32-bytes')
      .markFailed(paid.id,'POSTAR_CREATE_NOT_SUBMITTED_INVALID_REQUEST','not_submitted'))
    expect(await financialSnapshot(pool,paidFixture.orderId)).toMatchObject({payment_status:'paid',payment_entries:'1',gross_paid_minor:'1000'})
  })

  async function stockFixture(status: 'pending' | 'accepted' | 'preparing' | 'failed', reservation: 'reserved' | 'consumed' | 'direct') {
    const fixture = await createOrder(pool, [4000, 1000])
    const payment = await captureOnlinePayment(service, fixture.orderId)
    const item = fixture.itemIds[0]!, inventory = randomUUID(), movement = randomUUID(), task = randomUUID()
    await pool.query("UPDATE mbox.order_items SET status='submitted' WHERE id=$1", [item])
    await pool.query("INSERT INTO mbox.kds_tasks(id,tenant_id,store_id,order_item_id,station_code,status,quantity,accepted_at) VALUES($1,$2,$3,$4,'bar',$5,1,CASE WHEN $5='pending' THEN NULL ELSE clock_timestamp() END)", [task,tenantId,storeId,item,status])
    if (status === 'preparing' || status === 'failed') await pool.query("INSERT INTO mbox.kds_task_events(tenant_id,store_id,kds_task_id,event_type,from_status,to_status) VALUES($1,$2,$3,'task.preparing','accepted','preparing')",[tenantId,storeId,task])
    await pool.query("INSERT INTO mbox.inventory_items(id,tenant_id,store_id,sku,name,item_type,base_unit) VALUES($1::uuid,$2,$3,($1::uuid)::text,'退款测试库存','bottle','bottle')",[inventory,tenantId,storeId])
    if(reservation!=='reserved') await pool.query("INSERT INTO mbox.inventory_movements(id,tenant_id,store_id,inventory_item_id,movement_type,quantity_delta,reference_type,reference_id,order_item_id,unit_cost_minor) VALUES($1,$2,$3,$4,'sale',-4,'order_item',$5,$5,300)",[movement,tenantId,storeId,inventory,item])
    await pool.query("INSERT INTO mbox.inventory_balances(tenant_id,store_id,inventory_item_id,on_hand_quantity,reserved_quantity) VALUES($1,$2,$3,$4,$5)",[tenantId,storeId,inventory,reservation==='reserved'?10:6,reservation==='reserved'?4:0])
    if(reservation!=='direct') await pool.query("INSERT INTO mbox.inventory_order_reservations(tenant_id,store_id,order_id,order_item_id,inventory_item_id,quantity,status,movement_id,consumed_at,expires_at) VALUES($1,$2,$3,$4,$5,4,$6,$7,CASE WHEN $6='consumed' THEN clock_timestamp() ELSE NULL END,CASE WHEN $6='reserved' THEN clock_timestamp()+interval '1 hour' ELSE NULL END)",[tenantId,storeId,fixture.orderId,item,inventory,reservation,reservation==='consumed'?movement:null])
    return {...fixture,payment,item,inventory,task}
  }
  const inventoryState = async (inventory: string) => (await pool.query("SELECT on_hand_quantity::text AS stock,reserved_quantity::text AS reserved FROM mbox.inventory_balances WHERE inventory_item_id=$1",[inventory])).rows[0]

  it.each(['price_adjustment','service_compensation','duplicate_payment'] as const)('does not cancel goods or restore stock for %s even at full item amount',async purpose=>{
    const f=await stockFixture('pending','consumed')
    const refund=await requestRefund(service,f.payment.id,[allocation(f,0,4000)],purpose)
    expect(refund.purpose).toBe(purpose)
    await approveRefund(service,refund.id)
    await recordProviderRefund(service,f.payment,refund,true)
    expect(await inventoryState(f.inventory)).toEqual({stock:'6.000000',reserved:'0.000000'})
    expect((await pool.query('SELECT status FROM mbox.kds_tasks WHERE id=$1',[f.task])).rows[0].status).toBe('pending')
    await expect(pool.query("UPDATE mbox.refunds SET purpose='return_goods' WHERE id=$1",[refund.id])).rejects.toThrow('refund purpose is immutable')
  })
  it('does not combine compensation and a partial goods refund into a full item cancellation',async()=>{
    const f=await stockFixture('pending','reserved')
    for(const [amount,purpose] of [[1000,'service_compensation'],[3000,'return_goods']] as const){
      const refund=await requestRefund(service,f.payment.id,[allocation(f,0,amount)],purpose)
      await approveRefund(service,refund.id);await recordProviderRefund(service,f.payment,refund,true)
    }
    expect(await inventoryState(f.inventory)).toEqual({stock:'10.000000',reserved:'4.000000'})
    expect((await pool.query('SELECT status FROM mbox.kds_tasks WHERE id=$1',[f.task])).rows[0].status).toBe('pending')
  })

  it.each(['reserved','consumed','direct'] as const)('cancels unstarted refunded goods and restores %s stock only once', async reservation => {
    const f = await stockFixture('accepted',reservation)
    const refund=await succeedOnlineRefund(service,f.payment,[allocation(f,0,4000)])
    expect(await inventoryState(f.inventory)).toEqual({stock:'10.000000',reserved:'0.000000'})
    expect((await pool.query('SELECT status FROM mbox.kds_tasks WHERE id=$1',[f.task])).rows[0].status).toBe('cancelled')
    expect((await pool.query('SELECT status FROM mbox.order_items WHERE id=$1',[f.itemIds[1]])).rows[0].status).toBe('delivered')
    await expect(run(tx=>new KdsRepository(tx,{assertCanPrepare:async()=>undefined}).startPreparing({taskId:f.task,actorEmployeeId:cashierId}))).rejects.toThrow('cannot transition')
    const retry=await run(tx=>new RefundFulfillmentRepository(tx).synchronize(f.orderId,refund.id))
    expect(retry).toEqual({cancelledItemIds:[],restoredInventoryRecords:0})
    expect(await inventoryState(f.inventory)).toEqual({stock:'10.000000',reserved:'0.000000'})
    expect(await tableState(f.sessionId)).toMatchObject({financialState:'partially_refunded',refundedAmountMinor:4000,netCollectedAmountMinor:1000})
    const publicId=(await pool.query('SELECT public_id FROM mbox.orders WHERE id=$1',[f.orderId])).rows[0].public_id
    const history=await run(tx=>readOperatingHistory(tx,{businessDate:'2020-01-01',endDate:'2030-01-01',table:'',employee:'',page:0,search:publicId,allowFinancialSummary:false}))
    expect(history.orders[0]?.items.find(item=>item.id===f.item)?.returnedQuantity).toBe(1)
  })
  it('subtracts an existing direct stock return before restoring the remaining consumption',async()=>{
    const f=await stockFixture('pending','direct')
    await pool.query("INSERT INTO mbox.inventory_movements(tenant_id,store_id,inventory_item_id,movement_type,quantity_delta,reference_type,reference_id,order_item_id,reason) VALUES($1,$2,$3,'return',2,'order_item',$4,$4,'原部分实物退库')",[tenantId,storeId,f.inventory,f.item])
    await pool.query('UPDATE mbox.inventory_balances SET on_hand_quantity=8 WHERE inventory_item_id=$1',[f.inventory])
    await succeedOnlineRefund(service,f.payment,[allocation(f,0,4000)])
    expect(await inventoryState(f.inventory)).toEqual({stock:'10.000000',reserved:'0.000000'})
    const rows=await pool.query("SELECT quantity_delta::text,unit_cost_minor FROM mbox.inventory_movements WHERE order_item_id=$1 AND reference_type='refund_unmade'",[f.item])
    expect(rows.rows).toEqual([{quantity_delta:'2.000000',unit_cost_minor:'300.000000'}])
  })

  it.each(['preparing','failed'] as const)('preserves production evidence and consumed materials for %s tasks',async status=>{
    const f=await stockFixture(status,'consumed')
    await succeedOnlineRefund(service,f.payment,[allocation(f,0,4000)])
    expect(await inventoryState(f.inventory)).toEqual({stock:'6.000000',reserved:'0.000000'})
    expect((await pool.query('SELECT status FROM mbox.kds_tasks WHERE id=$1',[f.task])).rows[0].status).toBe(status)
  })
  it('does not guess returned quantities from a partial cash amount',async()=>{
    const f=await stockFixture('pending','reserved')
    await succeedOnlineRefund(service,f.payment,[allocation(f,0,1000)])
    expect(await inventoryState(f.inventory)).toEqual({stock:'10.000000',reserved:'4.000000'})
    expect((await pool.query('SELECT status FROM mbox.kds_tasks WHERE id=$1',[f.task])).rows[0].status).toBe('pending')
  })
  it('serializes a production start racing a refund without returning used materials',async()=>{
    const f=await stockFixture('accepted','reserved')
    const results=await Promise.allSettled([
      run(async tx=>{
        await tx.query('SELECT id FROM mbox.kds_tasks WHERE id=$1 FOR UPDATE',[f.task])
        await new KdsRepository(tx,{assertCanPrepare:async()=>undefined}).startPreparing({taskId:f.task,actorEmployeeId:cashierId})
        await new InventoryRepository(tx).consumeOrderItemReservations(f.item)
      }),
      succeedOnlineRefund(service,f.payment,[allocation(f,0,4000)]),
    ])
    expect(results[1]?.status).toBe('fulfilled')
    const task=(await pool.query('SELECT status FROM mbox.kds_tasks WHERE id=$1',[f.task])).rows[0].status
    if(task==='preparing'){
      expect(results[0]?.status).toBe('fulfilled')
      expect(await inventoryState(f.inventory)).toEqual({stock:'6.000000',reserved:'0.000000'})
    }else{
      expect(task).toBe('cancelled')
      expect(results[0]?.status).toBe('rejected')
      expect(await inventoryState(f.inventory)).toEqual({stock:'10.000000',reserved:'0.000000'})
    }
  })

  it('keeps fully refunded unmade orders in table history and prioritizes a new real debt',async()=>{
    const f=await stockFixture('pending','consumed')
    await pool.query("UPDATE mbox.order_items SET status='submitted' WHERE id=$1",[f.itemIds[1]])
    await succeedOnlineRefund(service,f.payment,f.itemIds.map((_,index)=>allocation(f,index,f.totals[index]!)))
    expect(await tableState(f.sessionId)).toMatchObject({financialState:'refunded',refundedAmountMinor:5000,netCollectedAmountMinor:0})
    const details=await run(tx=>listTableOrderDetailsForSession(tx,f.sessionId))
    expect(details).toHaveLength(1)
    expect(details[0]?.paymentStatus).toBe('refunded')
    expect(details[0]?.items.every(item=>item.fulfillmentStatus==='cancelled')).toBe(true)
    await createOrder(pool,[1000],f.sessionId)
    expect(await tableState(f.sessionId)).toMatchObject({financialState:'unpaid',unpaidOrderCount:1,refundedAmountMinor:5000})
  })

  it('refunds one selected product without changing the other product amounts', async () => {
    const fixture = await createOrder(pool, [8800, 6800, 9800])
    const payment = await captureOnlinePayment(service, fixture.orderId)
    await succeedOnlineRefund(service, payment, [allocation(fixture, 1, 6800)])

    const snapshot = await financialSnapshot(pool, fixture.orderId)
    expect(snapshot).toMatchObject({
      order_status: 'submitted',
      payment_status: 'partially_refunded',
      gross_paid_minor: '25400',
      refunded_minor: '6800',
      net_minor: '18600',
      payment_entries: '1',
      refund_entries: '1',
      refund_entry_minor: '-6800',
    })
  })

  it('supports a total-amount partial refund while preserving item-level allocation evidence', async () => {
    const fixture = await createOrder(pool, [10000, 8000])
    const payment = await captureOnlinePayment(service, fixture.orderId)
    const refund = await succeedOnlineRefund(service, payment, [
      allocation(fixture, 0, 3000),
      allocation(fixture, 1, 2000),
    ])

    expect(refund.amountMinor).toBe(5000)
    expect(refund.allocations).toEqual([
      allocation(fixture, 0, 3000),
      allocation(fixture, 1, 2000),
    ].toSorted((left, right) => left.orderItemId.localeCompare(right.orderItemId)))
    expect(await financialSnapshot(pool, fixture.orderId)).toMatchObject({
      payment_status: 'partially_refunded',
      refunded_minor: '5000',
      net_minor: '13000',
    })
  })

  it('fully refunds every order item and marks both payment and order refunded', async () => {
    const fixture = await createOrder(pool, [1, 6800, 9800])
    const payment = await captureOnlinePayment(service, fixture.orderId)
    await succeedOnlineRefund(service, payment, fixture.itemIds.map((_, index) => (
      allocation(fixture, index, fixture.totals[index]!)
    )))

    const snapshot = await financialSnapshot(pool, fixture.orderId)
    expect(snapshot).toMatchObject({
      payment_status: 'refunded',
      gross_paid_minor: String(fixture.total),
      refunded_minor: String(fixture.total),
      net_minor: '0',
    })
    const paymentStatus = await pool.query<{ status: string }>(
      'SELECT status FROM mbox.payments WHERE id=$1::uuid',
      [payment.id],
    )
    expect(paymentStatus.rows[0]?.status).toBe('refunded')
  })

  it('allows successive partial refunds to reach the exact full amount but rejects one cent over', async () => {
    const fixture = await createOrder(pool, [10000])
    const payment = await captureOnlinePayment(service, fixture.orderId)
    await succeedOnlineRefund(service, payment, [allocation(fixture, 0, 3000)])

    await expect(requestRefund(service, payment.id, [allocation(fixture, 0, 7001)]))
      .rejects.toThrow(/Cumulative refunds cannot exceed|Cumulative refund exceeds/)
    await succeedOnlineRefund(service, payment, [allocation(fixture, 0, 7000)])

    expect(await financialSnapshot(pool, fixture.orderId)).toMatchObject({
      payment_status: 'refunded',
      refunded_minor: '10000',
      net_minor: '0',
      refund_entries: '2',
      refund_entry_minor: '-10000',
    })
  })

  it('re-collects exactly the refunded amount after a partial refund and returns the order to paid', async () => {
    const fixture = await createOrder(pool, [8800, 6800])
    const original = await captureOnlinePayment(service, fixture.orderId)
    await succeedOnlineRefund(service, original, [allocation(fixture, 1, 6800)])
    await authorizeRecollection(service, fixture.orderId)

    const replacement = await initiateOnlinePayment(service, fixture.orderId)
    expect(replacement.amountMinor).toBe(6800)
    expect((await financialSnapshot(pool, fixture.orderId)).payment_status).toBe('partially_refunded')
    await succeedPaymentCallback(service, replacement)

    expect(await financialSnapshot(pool, fixture.orderId)).toMatchObject({
      payment_status: 'paid',
      gross_paid_minor: '22400',
      refunded_minor: '6800',
      net_minor: '15600',
      pending_payments: '0',
      payment_entries: '2',
      refund_entries: '1',
    })
  })

  it('requires an explicit cashier authorization before a refunded balance can be collected again', async () => {
    const fixture = await createOrder(pool, [8800])
    const original = await captureOnlinePayment(service, fixture.orderId)
    await succeedOnlineRefund(service, original, [allocation(fixture, 0, 8800)])

    await expect(initiateOnlinePayment(service, fixture.orderId))
      .rejects.toThrow('退款后的订单须先由收银确认“重新收款”后才能再次扣款')
  })

  it('consumes refund recollection authorization once during concurrent collection', async () => {
    const fixture = await createOrder(pool, [8800, 6800])
    const original = await captureOnlinePayment(service, fixture.orderId)
    await succeedOnlineRefund(service, original, fixture.itemIds.map((_, index) => (
      allocation(fixture, index, fixture.totals[index]!)
    )))
    await authorizeRecollection(service, fixture.orderId)

    const attempts = await Promise.allSettled([
      initiateOnlinePayment(service, fixture.orderId),
      initiateOnlinePayment(service, fixture.orderId),
    ])
    const succeeded = attempts.filter((attempt) => attempt.status === 'fulfilled')
    const rejected = attempts.filter((attempt) => attempt.status === 'rejected')
    expect(succeeded).toHaveLength(2)
    expect(rejected).toHaveLength(0)
    expect(new Set(succeeded.map(result => (result as PromiseFulfilledResult<Awaited<ReturnType<typeof initiateOnlinePayment>>>).value.id)).size).toBe(1)
    expect((succeeded[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof initiateOnlinePayment>>>).value.amountMinor)
      .toBe(fixture.total)
    expect(await financialSnapshot(pool, fixture.orderId)).toMatchObject({
      payment_status: 'refunded',
      pending_payments: '1',
    })
  })

  it('returns a fully refunded order to paid after the replacement payment callback succeeds', async () => {
    const fixture = await createOrder(pool, [8800, 6800])
    const original = await captureOnlinePayment(service, fixture.orderId)
    await succeedOnlineRefund(service, original, fixture.itemIds.map((_, index) => (
      allocation(fixture, index, fixture.totals[index]!)
    )))
    await authorizeRecollection(service, fixture.orderId)

    const replacement = await initiateOnlinePayment(service, fixture.orderId)
    await succeedPaymentCallback(service, replacement)

    expect(await financialSnapshot(pool, fixture.orderId)).toMatchObject({
      payment_status: 'paid',
      gross_paid_minor: '31200',
      refunded_minor: '15600',
      net_minor: '15600',
      pending_payments: '0',
      payment_entries: '2',
      refund_entries: '1',
    })
  })

  it('replays an identical payment request once and rejects the same key with another fingerprint', async () => {
    const fixture = await createOrder(pool, [8800])
    const idempotencyKey = `payment-replay-${randomUUID()}`
    const input = {
      ...metadata(idempotencyKey, actor(cashierId)),
      orderId: fixture.orderId,
      publicId: `pay-${randomUUID()}`,
      provider: 'postar' as const,
      method: 'native_qr' as const,
      principal: { type: 'employee' as const, employeeId: cashierId },
    }

    const first = await service.initiate(input)
    const replay = await service.initiate(input)
    expect(first.replayed).toBe(false)
    expect(replay.replayed).toBe(true)
    expect(replay.value.id).toBe(first.value.id)
    expect((await financialSnapshot(pool, fixture.orderId)).pending_payments).toBe('1')

    await expect(service.initiate({
      ...input,
      requestFingerprint: JSON.stringify({ key: idempotencyKey, changed: true }),
    })).rejects.toThrow(/Idempotency key conflicts/)
  })

  it('requires a fresh balance confirmation before a second same-amount cash receipt', async () => {
    const fixture = await createOrder(pool, [8800])
    const collect = (employeeId: string, expectedOutstandingMinor: number, amountMinor: number) => ({
      ...metadata(`manual-table-${randomUUID()}`, actor(employeeId)),
      orderId: fixture.orderId,
      orderIds: [fixture.orderId],
      publicId: `manual-${randomUUID()}`,
      provider: 'cash' as const,
      method: 'cash' as const,
      evidence: { receiptReference: randomReference('cash'), collectedByEmployeeId: employeeId },
      amountMinor,
      expectedOutstandingMinor,
      occurredAt: '2026-08-12T12:00:00.000Z',
    })
    const first = collect(cashierId, 8800, 123)
    const stale = collect(approverId, 8800, 123)
    const cashLedger = async () => (await pool.query(`
      SELECT COUNT(*)::int AS entries, COALESCE(SUM(entry.amount_minor), 0)::int AS amount
      FROM mbox.reconciliation_entries entry
      JOIN mbox.payments payment ON (payment.tenant_id, payment.store_id, payment.id) = (entry.tenant_id, entry.store_id, entry.payment_id)
      JOIN mbox.order_payment_allocations allocation ON (allocation.tenant_id, allocation.store_id, allocation.batch_id) = (payment.tenant_id, payment.store_id, payment.order_batch_id)
      WHERE allocation.order_id = $1 AND entry.entry_type = 'payment'`, [fixture.orderId])).rows[0]
    await service.recordManual(first)
    await expect(service.recordManual(stale)).rejects.toThrow('本桌待收金额已变化')
    expect(await cashLedger()).toEqual({ entries: 1, amount: 123 })
    await service.recordManual(collect(approverId, 8677, 123))
    expect((await service.recordManual(first)).replayed).toBe(true)
    const full = await Promise.allSettled([
      service.recordManual(collect(cashierId, 8554, 8554)),
      service.recordManual(collect(approverId, 8554, 8554)),
    ])
    expect(full.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(await cashLedger()).toEqual({ entries: 3, amount: 8800 })
    expect(await financialSnapshot(pool, fixture.orderId)).toMatchObject({ payment_status: 'paid' })
  })

  it('reuses concurrent equivalent attempts and blocks new collection after confirmed full payment', async () => {
    const fixture = await createOrder(pool, [8800])
    const [first, second] = await Promise.all([initiateOnlinePayment(service, fixture.orderId), initiateOnlinePayment(service, fixture.orderId)])
    expect(first.id).toBe(second.id)
    const original = await pool.query('SELECT status,retry_released_at FROM mbox.payments WHERE order_id=$1', [fixture.orderId])
    expect(original.rows).toHaveLength(1)
    expect(original.rows.every(row => ['created','pending'].includes(row.status) && row.retry_released_at === null)).toBe(true)
    await succeedPaymentCallback(service, first)
    await expect(initiateOnlinePayment(service, fixture.orderId)).rejects.toThrow('the order has no outstanding balance')
    expect(await financialSnapshot(pool, fixture.orderId)).toMatchObject({ payment_status: 'paid', gross_paid_minor: '8800', payment_entries: '1' })
    expect((await pool.query('SELECT total_amount_minor::text FROM mbox.orders WHERE id=$1', [fixture.orderId])).rows[0].total_amount_minor).toBe('8800')
  })

  it('records an unreleased attempt that succeeds late as overcollection without reopening payment', async () => {
    const fixture = await createOrder(pool, [8800])
    const original = await initiateOnlinePayment(service, fixture.orderId)
    const replacement = await initiateOnlinePayment(service, fixture.orderId, 'auth_code')
    const settledReplacement = await succeedPaymentCallback(service, replacement)
    await succeedPaymentCallback(service, original)

    expect(await financialSnapshot(pool, fixture.orderId)).toMatchObject({
      payment_status: 'paid',
      gross_paid_minor: '17600',
      refunded_minor: '0',
      net_minor: '17600',
      pending_payments: '0',
      payment_entries: '2',
    })
    await expect(initiateOnlinePayment(service, fixture.orderId))
      .rejects.toThrow('the order has no outstanding balance')
    const order = await pool.query<{ total_amount_minor: string }>(
      'SELECT total_amount_minor::text FROM mbox.orders WHERE id=$1::uuid',
      [fixture.orderId],
    )
    expect(order.rows[0]?.total_amount_minor).toBe('8800')

    await succeedOnlineRefund(service, settledReplacement, [allocation(fixture, 0, 8800)])
    expect(await financialSnapshot(pool, fixture.orderId)).toMatchObject({
      payment_status: 'paid',
      gross_paid_minor: '17600',
      refunded_minor: '8800',
      net_minor: '8800',
      payment_entries: '2',
      refund_entries: '1',
    })
    await expect(initiateOnlinePayment(service, fixture.orderId))
      .rejects.toThrow('the order has no outstanding balance')
  })

  it('serializes concurrent refund requests so reserved refunds cannot exceed payment or item value', async () => {
    const fixture = await createOrder(pool, [10000])
    const payment = await captureOnlinePayment(service, fixture.orderId)
    const attempts = await Promise.allSettled([
      requestRefund(service, payment.id, [allocation(fixture, 0, 7000)]),
      requestRefund(service, payment.id, [allocation(fixture, 0, 7000)]),
    ])

    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1)
    expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(1)
    const reserved = await pool.query<{ amount: string; count: string }>(`
      SELECT COALESCE(SUM(amount_minor),0)::text AS amount, count(*)::text AS count
      FROM mbox.refunds WHERE payment_id=$1::uuid AND status='requested'
    `, [payment.id])
    expect(reserved.rows[0]).toEqual({ amount: '7000', count: '1' })
  })

  it('releases a rejected request, but keeps an approved or processing refund reserved', async () => {
    const fixture = await createOrder(pool, [10000])
    const payment = await captureOnlinePayment(service, fixture.orderId)
    const rejected = await requestRefund(service, payment.id, [allocation(fixture, 0, 7000)])
    await rejectRefund(service, rejected.id)
    const replacement = await requestRefund(service, payment.id, [allocation(fixture, 0, 10000)])
    await approveRefund(service, replacement.id)

    await expect(requestRefund(service, payment.id, [allocation(fixture, 0, 1)]))
      .rejects.toThrow(/Cumulative refunds cannot exceed|Cumulative refund exceeds/)
  })

  it('does not write money evidence for a failed provider refund and permits a fresh request', async () => {
    const fixture = await createOrder(pool, [10000])
    const payment = await captureOnlinePayment(service, fixture.orderId)
    const failed = await requestRefund(service, payment.id, [allocation(fixture, 0, 4000)])
    await approveRefund(service, failed.id)
    await executeRefund(service, failed.id)
    await recordProviderRefund(service, payment, failed, false)

    expect(await financialSnapshot(pool, fixture.orderId)).toMatchObject({
      payment_status: 'paid',
      refunded_minor: '0',
      refund_entries: '0',
    })
    await expect(executeRefund(service, failed.id)).rejects.toThrow(/requires human approval/)
    const fresh = await requestRefund(service, payment.id, [allocation(fixture, 0, 4000)])
    expect(fresh.status).toBe('requested')
  })

  it('treats duplicate successful refund callbacks as a no-op and rejects conflicting evidence', async () => {
    const fixture = await createOrder(pool, [10000])
    const payment = await captureOnlinePayment(service, fixture.orderId)
    const refund = await requestRefund(service, payment.id, [allocation(fixture, 0, 2500)])
    await approveRefund(service, refund.id)
    await executeRefund(service, refund.id)
    const providerRefundId = randomReference('postar-refund-replay')
    const first = await recordProviderRefund(service, payment, refund, true, { providerRefundId })
    const replay = await recordProviderRefund(service, payment, refund, true, { providerRefundId })
    expect(first.status).toBe('succeeded')
    expect(replay.status).toBe('succeeded')
    expect((await financialSnapshot(pool, fixture.orderId)).refund_entries).toBe('1')

    await expect(recordProviderRefund(service, payment, refund, false, { providerRefundId: randomReference('conflict') }))
      .rejects.toThrow(/terminal result conflicts|callback/)
  })

  it('rejects wrong provider amount, currency and original transaction without changing processing state', async () => {
    const fixture = await createOrder(pool, [10000])
    const payment = await captureOnlinePayment(service, fixture.orderId)
    const refund = await requestRefund(service, payment.id, [allocation(fixture, 0, 2500)])
    await approveRefund(service, refund.id)
    await executeRefund(service, refund.id)

    await expect(recordProviderRefund(service, payment, refund, true, { amountMinor: 2499 }))
      .rejects.toThrow(/amount/)
    await expect(recordProviderRefund(service, payment, refund, true, { currency: 'USD' }))
      .rejects.toThrow(/currency/)
    await expect(recordProviderRefund(service, payment, refund, true, { originalTransactionId: 'WRONG-TX' }))
      .rejects.toThrow(/original transaction/)

    const state = await pool.query<{ status: string; provider_refund_id: string | null }>(
      'SELECT status, provider_refund_id FROM mbox.refunds WHERE id=$1::uuid',
      [refund.id],
    )
    expect(state.rows[0]).toEqual({ status: 'processing', provider_refund_id: null })
    expect((await financialSnapshot(pool, fixture.orderId)).refund_entries).toBe('0')
  })

  it('automatically numbers a cash refund and replays without a second ledger entry', async () => {
    const fixture = await createOrder(pool, [1200])
    const cash = await recordManualPayment(service, fixture.orderId, 'cash')
    const refund = await requestRefund(service, cash.id, [allocation(fixture, 0, 1200)])
    await approveRefund(service, refund.id)
    await executeRefund(service, refund.id)
    const input = { ...metadata(`cash-auto-refund-${randomUUID()}`, actor(approverId)),
      refundId: refund.id, succeeded: true, receiptReference: '', occurredAt: '2026-08-12T13:00:00.000Z' }
    const result = await service.recordManualRefundResult(input)
    expect(result.value.providerRefundId).toBe(`CASH-REFUND-${refund.id}`)
    expect((await service.recordManualRefundResult(input)).replayed).toBe(true)
    expect((await financialSnapshot(pool, fixture.orderId)).refund_entries).toBe('1')
  })

  it('records cash refund and physical-POS recollection with separate immutable references', async () => {
    const fixture = await createOrder(pool, [12800])
    const cash = await recordManualPayment(service, fixture.orderId, 'cash')
    const refund = await requestRefund(service, cash.id, [allocation(fixture, 0, 2800)])
    await approveRefund(service, refund.id)
    await executeRefund(service, refund.id)
    await service.recordManualRefundResult({
      ...metadata(`manual-refund-${randomUUID()}`, actor(approverId)),
      refundId: refund.id,
      succeeded: true,
      receiptReference: randomReference('cash-refund'),
      occurredAt: '2026-08-12T13:00:00.000Z',
    })
    await authorizeRecollection(service, fixture.orderId)
    const replacement = await recordManualPayment(service, fixture.orderId, 'physical_pos')

    expect(replacement.amountMinor).toBe(2800)
    expect(await financialSnapshot(pool, fixture.orderId)).toMatchObject({
      payment_status: 'paid',
      gross_paid_minor: '15600',
      refunded_minor: '2800',
      net_minor: '12800',
      payment_entries: '2',
      refund_entries: '1',
    })
    const references = await pool.query<{ provider_reference: string }>(`
      SELECT provider_reference FROM mbox.reconciliation_entries
      WHERE payment_id IN ($1::uuid,$2::uuid) ORDER BY occurred_at,id
    `, [cash.id, replacement.id])
    expect(new Set(references.rows.map((row) => row.provider_reference)).size).toBe(3)
    const sources=await pool.query(`SELECT ticket_kind,aggregate_id FROM mbox.print_source_jobs
      WHERE tenant_id=$1 AND store_id=$2 AND aggregate_id=ANY($3::uuid[]) ORDER BY ticket_kind,aggregate_id`,
      [tenantId,storeId,[cash.id,replacement.id,refund.id]])
    expect(sources.rows.filter(row=>row.ticket_kind==='payment')).toHaveLength(2)
    expect(sources.rows.filter(row=>row.ticket_kind==='refund')).toEqual([{ticket_kind:'refund',aggregate_id:refund.id}])
  })

  it('rolls back a duplicate cash or POS receipt reference instead of inventing a second payment', async () => {
    const first = await createOrder(pool, [8800])
    const second = await createOrder(pool, [6800])
    const receiptReference = randomReference('physical-pos-receipt')
    await recordManualPayment(service, first.orderId, 'physical_pos', { receiptReference })

    await expect(recordManualPayment(service, second.orderId, 'physical_pos', { receiptReference }))
      .rejects.toMatchObject({ code: '23505' })
    expect(await financialSnapshot(pool, second.orderId)).toMatchObject({
      payment_status: 'unpaid',
      gross_paid_minor: '0',
      payment_entries: '0',
    })
  })

  it('books a later-day refund on the actual refund business date without rewriting the sale day', async () => {
    const fixture = await createOrder(pool, [10000])
    const payment = await captureOnlinePayment(service, fixture.orderId)
    const refund = await requestRefund(service, payment.id, [allocation(fixture, 0, 4000)])
    await approveRefund(service, refund.id)
    await executeRefund(service, refund.id)
    await recordProviderRefund(service, payment, refund, true, {
      businessDate: '2026-08-13',
      occurredAt: '2026-08-13T04:00:00.000Z',
    })

    const entries = await pool.query<{ entry_type: string; business_date: string }>(`
      SELECT entry_type, business_date::text
      FROM mbox.reconciliation_entries
      WHERE payment_id=$1::uuid
      ORDER BY occurred_at,id
    `, [payment.id])
    expect(entries.rows).toEqual([
      { entry_type: 'payment', business_date: '2026-08-12' },
      { entry_type: 'refund', business_date: '2026-08-13' },
    ])
  })

  it('rejects zero, negative, cross-order and cancelled-item refund allocations', async () => {
    const first = await createOrder(pool, [10000])
    const second = await createOrder(pool, [5000])
    const payment = await captureOnlinePayment(service, first.orderId)

    await expect(requestRefund(service, payment.id, [{ orderItemId: first.itemIds[0]!, amountMinor: 0 }]))
      .rejects.toThrow(/positive/)
    await expect(requestRefund(service, payment.id, [{ orderItemId: first.itemIds[0]!, amountMinor: -1 }]))
      .rejects.toThrow(/positive/)
    await expect(requestRefund(service, payment.id, [{ orderItemId: second.itemIds[0]!, amountMinor: 1 }]))
      .rejects.toThrow(/do not belong/)
    await pool.query('UPDATE mbox.order_items SET status=\'cancelled\' WHERE id=$1::uuid', [first.itemIds[0]])
    await expect(requestRefund(service, payment.id, [{ orderItemId: first.itemIds[0]!, amountMinor: 1 }]))
      .rejects.toThrow(/cancelled/)
  })

  it('supports a historical closed-table refund without touching the new table session', async () => {
    const historical = await createOrder(pool, [8800])
    const payment = await captureOnlinePayment(service, historical.orderId)
    await pool.query('UPDATE mbox.table_sessions SET status=\'closed\', closed_at=clock_timestamp() WHERE id=$1::uuid', [historical.sessionId])
    const current = await createOrder(pool, [6800])
    await succeedOnlineRefund(service, payment, [allocation(historical, 0, 8800)])

    expect((await financialSnapshot(pool, historical.orderId)).payment_status).toBe('refunded')
    expect(await financialSnapshot(pool, current.orderId)).toMatchObject({
      payment_status: 'unpaid',
      gross_paid_minor: '0',
      refunded_minor: '0',
    })
  })
  it('captures one real payment for three original orders with stable partial allocation and exactly one ledger entry',async()=>{
    const first=await createOrder(pool,[1200]),second=await createOrder(pool,[2300],first.sessionId),third=await createOrder(pool,[3400],first.sessionId)
    await pool.query("UPDATE mbox.orders SET submitted_at='2026-09-11T10:00:00Z'::timestamptz+CASE WHEN id=$1 THEN interval '0 minutes' WHEN id=$2 THEN interval '1 minute' ELSE interval '2 minutes' END WHERE id=ANY($3::uuid[])",[first.orderId,second.orderId,[first.orderId,second.orderId,third.orderId]])
    const payment=(await service.initiate({...metadata(`batch-init-${randomUUID()}`,actor(cashierId)),orderId:first.orderId,orderIds:[third.orderId,first.orderId,second.orderId],amountMinor:2500,
      publicId:`batch-payment-${randomUUID()}`,provider:'postar',method:'native_qr',principal:{type:'employee',employeeId:cashierId}})).value
    expect(payment).toMatchObject({payableKind:'order_batch',orderId:null,amountMinor:2500,orderBatchId:expect.any(String)})
    const captured=await succeedPaymentCallback(service,payment)
    const rows=(await pool.query('SELECT order_id,amount_minor::int AS amount FROM mbox.order_payment_facts WHERE id=$1 ORDER BY amount_minor',[payment.id])).rows
    expect(rows).toEqual([{order_id:first.orderId,amount:1200},{order_id:second.orderId,amount:1300}])
    expect((await pool.query('SELECT count(*)::int AS count,sum(amount_minor)::int AS amount FROM mbox.reconciliation_entries WHERE payment_id=$1',[payment.id])).rows[0]).toEqual({count:1,amount:2500})
    expect((await pool.query('SELECT id,payment_status FROM mbox.orders WHERE id=ANY($1::uuid[]) ORDER BY total_amount_minor',[[first.orderId,second.orderId,third.orderId]])).rows.map(row=>row.payment_status)).toEqual(['paid','partially_paid','unpaid'])
    const rest=(await service.initiate({...metadata(`batch-rest-${randomUUID()}`,actor(cashierId)),orderId:second.orderId,orderIds:[second.orderId,third.orderId],publicId:`batch-rest-${randomUUID()}`,provider:'postar',method:'native_qr',principal:{type:'employee',employeeId:cashierId}})).value
    expect(rest.amountMinor).toBe(4400)
    await pool.query(`INSERT INTO mbox.loyalty_accrual_deferred_orders(tenant_id,store_id,order_id,payment_id,pause_control_version,payment_succeeded_at)
      VALUES($1,$2,$3,$5,1,clock_timestamp()),($1,$2,$4,$5,1,clock_timestamp())`,[tenantId,storeId,first.orderId,second.orderId,payment.id])
    await expect(pool.query(`INSERT INTO mbox.loyalty_accrual_deferred_orders(tenant_id,store_id,order_id,payment_id,pause_control_version,payment_succeeded_at)
      VALUES($1,$2,$3,$4,1,clock_timestamp())`,[tenantId,storeId,third.orderId,payment.id])).rejects.toMatchObject({code:'23503'})

    await succeedPaymentCallback(service,rest)
    expect((await pool.query('SELECT payment_status FROM mbox.orders WHERE id=ANY($1::uuid[])',[[first.orderId,second.orderId,third.orderId]])).rows.every(row=>row.payment_status==='paid')).toBe(true)
    await expect(requestRefund(service,captured.id,[allocation(second,0,1400)])).rejects.toThrow('分摊金额')
    const refunded=await succeedOnlineRefund(service,captured,[allocation(first,0,1200)])
    expect(refunded.orderId).toBe(first.orderId)
    expect((await pool.query('SELECT id,payment_status FROM mbox.orders WHERE id=ANY($1::uuid[]) ORDER BY total_amount_minor',[[first.orderId,second.orderId,third.orderId]])).rows.map(row=>row.payment_status)).toEqual(['refunded','paid','paid'])
    expect((await pool.query('SELECT amount_minor::int AS amount FROM mbox.reconciliation_entries WHERE refund_id=$1',[refunded.id])).rows).toEqual([{amount:-1200}])
  })
  it('recovers a rolled-back batch capture from durable provider proof without another channel query', async () => {
    const fixture = await createOrder(pool,[138000])
    const payment = (await service.initiate({...metadata(`recover-init-${randomUUID()}`,actor(cashierId)),
      orderId:fixture.orderId,orderIds:[fixture.orderId],publicId:`recover-${randomUUID()}`,
      provider:'postar',method:'native_qr',principal:{type:'employee',employeeId:cashierId}})).value
    const observationId = await providerObservationRecorder.recordPayment({scope:{tenantId,storeId},provider:'postar',
      verificationKind:'active_query_binding',providerEventId:`recover-proof-${randomUUID()}`,integrationRef:'postar-active-query',
      paymentPublicId:payment.publicId,providerTransactionId:`recover-tx-${randomUUID()}`,reportedAmountMinor:138000,
      reportedCurrency:'CNY',status:'succeeded',settlementChannel:'wechat',occurredAt:'2026-08-12T16:39:11.000Z',evidence:{tradeState:'SUCCESS'}})
    let failOnce = true
    const recoveryRunner = new ScopedPostgresTransactionRunner({
      connect: async () => {
        const client = await pool.connect()
        return {
          query: async (sql: string, values?: unknown[]) => {
            if (failOnce && sql.includes('INSERT INTO mbox.outbox_messages')) {
              failOnce = false
              throw Object.assign(new Error('simulated local application failure'),{code:'23514'})
            }
            return client.query(sql,values)
          },
          release: () => client.release(),
        }
      },
      end: async () => {},
    })
    const recoveryCommands = new PaymentCommandService(new NormalizedCommandExecutor(recoveryRunner),allowAll,new NormalizedProviderObservationAuthority())
    let channelCalls = 0
    const unavailable = async (): Promise<never> => {channelCalls++;throw new Error('channel offline')}
    const onlinePayments = new OnlinePaymentService(recoveryRunner,'test-secret-at-least-thirty-two-bytes',{
      provider:'postar',environment:'test',agencyId:'TESTAGENCY',merchantId:'TESTMERCHANT',publicKey:'TESTPUBLICKEY',
      callbackUrl:'https://example.test/callback',timeoutMs:1000,wechat:null,
    },{createPayment:unavailable,queryPayment:unavailable,closePayment:unavailable,requestRefund:unavailable,queryRefund:unavailable})
    const context = {scope:{tenantId,storeId},businessDate,actor:{type:'integration' as const,ref:'postar-active-query'}}
    await expect(reconcileStalePendingOnlinePayment({onlinePayments,commands:recoveryCommands},context,payment.id,'recover-attempt-1')).rejects.toThrow('Verified payment observation could not be applied')
    expect((await pool.query('SELECT count(*)::int count FROM mbox.reconciliation_entries WHERE payment_id=$1',[payment.id])).rows[0].count).toBe(0)
    expect((await pool.query('SELECT consumed_at FROM mbox.verified_provider_observations WHERE id=$1',[observationId])).rows[0].consumed_at).toBeNull()
    const [firstReader, secondReader] = await Promise.all([
      onlinePayments.querySystem({scope:{tenantId,storeId},paymentId:payment.id,queryBindingId:'recover-reader-one'}),
      onlinePayments.querySystem({scope:{tenantId,storeId},paymentId:payment.id,queryBindingId:'recover-reader-two'}),
    ])
    await Promise.all([
      applyProviderQueryObservation(recoveryCommands,context,firstReader,'recover-attempt-2'),
      applyProviderQueryObservation(recoveryCommands,context,secondReader,'recover-attempt-3'),
    ])
    expect((await financialSnapshot(pool,fixture.orderId)).payment_status).toBe('paid')
    expect((await pool.query('SELECT count(*)::int count,sum(amount_minor)::text amount FROM mbox.reconciliation_entries WHERE payment_id=$1',[payment.id])).rows[0]).toEqual({count:1,amount:'138000'})
    expect((await pool.query('SELECT consumed_at FROM mbox.verified_provider_observations WHERE id=$1',[observationId])).rows[0].consumed_at).not.toBeNull()
    expect(channelCalls).toBe(0)
  })

  it('records a partial batch receipt without activating an immediate-payment order',async()=>{
    const fixture=await createOrder(pool,[1000])
    const payment=(await service.initiate({...metadata(`partial-immediate-${randomUUID()}`,actor(cashierId)),orderId:fixture.orderId,orderIds:[fixture.orderId],amountMinor:500,publicId:`partial-${randomUUID()}`,provider:'postar',method:'native_qr',principal:{type:'employee',employeeId:cashierId}})).value
    await pool.query("UPDATE mbox.orders SET settlement_mode='immediate_payment',fulfillment_state='awaiting_payment',fulfillment_activated_at=NULL,fulfillment_expires_at=clock_timestamp()+interval '10 minutes' WHERE id=$1",[fixture.orderId])
    await succeedPaymentCallback(service,payment)
    expect((await pool.query('SELECT payment_status,fulfillment_state FROM mbox.orders WHERE id=$1',[fixture.orderId])).rows[0]).toEqual({payment_status:'partially_paid',fulfillment_state:'awaiting_payment'})
    expect((await pool.query('SELECT count(*)::int count FROM mbox.kds_tasks task JOIN mbox.order_items item ON item.id=task.order_item_id WHERE item.order_id=$1',[fixture.orderId])).rows[0].count).toBe(0)
  })
  it('serializes competing batch captures and retains both real receipts without reopening collection',async()=>{
    const first=await createOrder(pool,[1300]),second=await createOrder(pool,[1700],first.sessionId)
    const make=(method:'native_qr'|'auth_code'='native_qr')=>service.initiate({...metadata(`batch-race-${randomUUID()}`,actor(cashierId)),orderId:first.orderId,orderIds:[first.orderId,second.orderId],publicId:`batch-race-${randomUUID()}`,provider:'postar',method,principal:{type:'employee',employeeId:cashierId}})
    const attempts=await Promise.all([make(),make('auth_code')])
    await Promise.all(attempts.map(attempt=>succeedPaymentCallback(service,attempt.value)))
    const rows=(await pool.query('SELECT order_id,sum(amount_minor)::int amount FROM mbox.order_payment_facts WHERE id=ANY($1::uuid[]) GROUP BY order_id ORDER BY amount',[attempts.map(value=>value.value.id)])).rows
    expect(rows).toEqual([{order_id:first.orderId,amount:2600},{order_id:second.orderId,amount:3400}])
    expect((await pool.query("SELECT count(*)::int count,sum(amount_minor)::int amount FROM mbox.reconciliation_entries WHERE payment_id=ANY($1::uuid[]) AND entry_type='payment'",[attempts.map(value=>value.value.id)])).rows[0]).toEqual({count:2,amount:6000})
    const signals=(await pool.query("SELECT subject_id FROM mbox.payment_financial_monitoring_signals WHERE signal='order_overcollected' AND subject_id=ANY($1::uuid[])",[[first.orderId,second.orderId]])).rows
    expect(signals).toHaveLength(2)
    await expect(make()).rejects.toThrow()
    await expect(service.initiate({...metadata(`batch-other-${randomUUID()}`,actor(cashierId)),orderId:first.orderId,orderIds:[first.orderId,(await createOrder(pool,[100])).orderId],publicId:`batch-other-${randomUUID()}`,provider:'postar',method:'native_qr',principal:{type:'employee',employeeId:cashierId}})).rejects.toThrow('同一桌次')
  })
  it('keeps a cancelled closed-table batch late capture refundable without producing again',async()=>{
    const fixture=await createOrder(pool,[700])
    const payment=(await service.initiate({...metadata(`late-batch-${randomUUID()}`,actor(cashierId)),orderId:fixture.orderId,orderIds:[fixture.orderId],publicId:`late-batch-${randomUUID()}`,provider:'postar',method:'native_qr',principal:{type:'employee',employeeId:cashierId}})).value
    await pool.query(`INSERT INTO mbox.order_cancellation_events(tenant_id,store_id,order_id,order_public_id,actor_employee_id,source_business_date,action_business_date,reason_code,reason_note,delivered_item_count,cancelled_item_count,cancelled_kds_task_count,released_inventory_reservation_count,idempotency_key,request_sha256,occurred_at)
      SELECT tenant_id,store_id,id,public_id,$2,business_date,business_date,'guest_left','客人离店取消本单',0,1,0,0,$3,repeat('a',64),'2026-08-12T10:00:00Z' FROM mbox.orders WHERE id=$1`,[fixture.orderId,cashierId,`cancel-${randomUUID()}`])
    await pool.query("UPDATE mbox.order_items SET status='cancelled' WHERE order_id=$1",[fixture.orderId])
    await pool.query("UPDATE mbox.orders SET status='cancelled',fulfillment_state='cancelled',fulfillment_activated_at=NULL,fulfillment_expires_at=NULL,fulfillment_released_at=clock_timestamp() WHERE id=$1",[fixture.orderId])
    await pool.query("UPDATE mbox.table_sessions SET status='closed',closed_at=clock_timestamp() WHERE id=$1",[fixture.sessionId])
    const captured=await succeedPaymentCallback(service,payment)
    expect((await pool.query("SELECT signal FROM mbox.payment_financial_monitoring_signals WHERE subject_id=$1 AND signal='cancelled_order_captured'",[fixture.orderId])).rowCount).toBe(1)
    expect((await pool.query('SELECT fulfillment_state FROM mbox.orders WHERE id=$1',[fixture.orderId])).rows[0].fulfillment_state).toBe('cancelled')
    await succeedOnlineRefund(service,captured,[allocation(fixture,0,700)])
    expect((await pool.query("SELECT signal FROM mbox.payment_financial_monitoring_signals WHERE subject_id=$1 AND signal='cancelled_order_captured'",[fixture.orderId])).rowCount).toBe(0)
  })
  it('repairs only the five cancelled historical displays, preserves payment facts, and is idempotent',async()=>{
    for(const [paymentId,orderId,amount] of historicalPaymentDisplayAllowlist){
      const fixture=await createOrder(pool,[amount],undefined,orderId)
      await pool.query("INSERT INTO mbox.payments(id,tenant_id,store_id,order_id,public_id,provider,method,amount_minor,currency,status) VALUES($1,$2,$3,$4,$5,'postar','native_qr',$6,'CNY','pending')",[paymentId,tenantId,storeId,orderId,`history-${paymentId}`,amount])
      await pool.query("UPDATE mbox.orders SET status='cancelled',payment_status='pending' WHERE id=$1",[orderId])
      await pool.query("UPDATE mbox.table_sessions SET status='closed',closed_at=clock_timestamp() WHERE id=$1",[fixture.sessionId])
      await pool.query("INSERT INTO mbox.payment_reconciliation_states(payment_id,tenant_id,store_id,phase,stop_reason,automatic_query_stopped_at) VALUES($1,$2,$3,'stopped','finance_review_required',clock_timestamp())",[paymentId,tenantId,storeId])
    }
    const unrelated=await createOrder(pool,[9900])
    const client=await pool.connect()
    try{
      await client.query('BEGIN')
      const repaired=await repairHistoricalPaymentDisplays(client,{tenantId,storeId})
      expect(repaired.changed).toHaveLength(5)
      expect((await repairHistoricalPaymentDisplays(client,{tenantId,storeId})).changed).toEqual([])
      expect((await client.query("SELECT count(*)::int count FROM mbox.audit_events WHERE action='payment.historical_display_reconciled' AND tenant_id=$1",[tenantId])).rows[0].count).toBe(5)
      await client.query('ROLLBACK')
      expect((await client.query('SELECT payment_status FROM mbox.orders WHERE id=$1',[historicalPaymentDisplayAllowlist[0]![1]])).rows[0].payment_status).toBe('pending')
      expect((await financialSnapshot(pool,unrelated.orderId)).gross_paid_minor).toBe('0')
    }finally{await client.query('ROLLBACK');client.release()}
  })
  it('backfills finance management only to finance roles already allowed to view, without changing payment authority',async()=>{
    const schemaBefore=(await pool.query('SELECT schema_version FROM mbox.normalized_schema_metadata WHERE singleton=true')).rows
    const client=await pool.connect()
    try{
      await client.query('BEGIN')
      const financeRole=randomUUID(),serverRole=randomUUID()
      await client.query("INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name) VALUES($1,$2,'reconciliation.view','查看财务') ON CONFLICT(tenant_id,store_id,code) DO NOTHING",[tenantId,storeId])
      await client.query("INSERT INTO mbox.roles(id,tenant_id,store_id,code,name) VALUES($1,$3,$4,'CASHIER','收银'),($2,$3,$4,'SERVER','服务员')",[financeRole,serverRole,tenantId,storeId])
      await client.query("INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id) SELECT $1,$2,r.id,p.id FROM mbox.roles r JOIN mbox.staff_permission_definitions p ON p.tenant_id=r.tenant_id AND p.store_id=r.store_id WHERE r.id=ANY($3::uuid[]) AND p.code='reconciliation.view'",[tenantId,storeId,[financeRole,serverRole]])
      const before=(await client.query("SELECT role_id,permission_id FROM mbox.role_permission_assignments WHERE role_id=ANY($1::uuid[]) ORDER BY role_id,permission_id",[[financeRole,serverRole]])).rows
      const migration=await readFile(new URL('../../database/normalized-migrations/197_payment_finance_management_permission.sql',import.meta.url),'utf8')
      await client.query(unwrapNormalizedMigrationTransaction(migration));await client.query(unwrapNormalizedMigrationTransaction(migration))
      const grants=(await client.query("SELECT r.code,p.code permission FROM mbox.role_permission_assignments a JOIN mbox.roles r ON r.id=a.role_id JOIN mbox.staff_permission_definitions p ON p.id=a.permission_id WHERE r.id=ANY($1::uuid[]) ORDER BY r.code,p.code",[[financeRole,serverRole]])).rows
      expect(grants.filter(row=>row.permission==='reconciliation.manage')).toEqual([{code:'CASHIER',permission:'reconciliation.manage'}])
      const after=(await client.query("SELECT a.role_id,a.permission_id FROM mbox.role_permission_assignments a JOIN mbox.staff_permission_definitions p ON p.id=a.permission_id WHERE a.role_id=ANY($1::uuid[]) AND p.code<>'reconciliation.manage' ORDER BY a.role_id,a.permission_id",[[financeRole,serverRole]])).rows
      expect(after).toEqual(before)
    }finally{await client.query('ROLLBACK');client.release()}
    expect((await pool.query('SELECT schema_version FROM mbox.normalized_schema_metadata WHERE singleton=true')).rows).toEqual(schemaBefore)
  })
  it('separates finance case ownership from collection and refuses to resolve an unknown payment',async()=>{
    const fixture=await createOrder(pool,[7300]),pending=await initiateOnlinePayment(service,fixture.orderId)
    const role=randomUUID(),runner=new ScopedPostgresTransactionRunner(asPool(pool))
    await pool.query("INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name) VALUES($1,$2,'reconciliation.view','查看财务'),($1,$2,'reconciliation.manage','管理财务') ON CONFLICT(tenant_id,store_id,code) DO NOTHING",[tenantId,storeId])
    await pool.query("INSERT INTO mbox.roles(id,tenant_id,store_id,code,name) VALUES($1,$2,$3,'FINANCE_CASE','财务核对')",[role,tenantId,storeId])
    await pool.query('INSERT INTO mbox.employee_roles(tenant_id,store_id,employee_id,role_id) VALUES($1,$2,$3,$4)',[tenantId,storeId,cashierId,role])
    await pool.query("INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id) SELECT $1,$2,$3,id FROM mbox.staff_permission_definitions WHERE tenant_id=$1 AND store_id=$2 AND code IN ('reconciliation.view','reconciliation.manage')",[tenantId,storeId,role])
    const app=Fastify()
    await app.register(paymentFinanceApiPlugin,{transactions:runner,commands:new NormalizedCommandExecutor(runner),resolveContext:()=>({scope:{tenantId,storeId},employeeId:cashierId,businessDate} as never)})
    try{
      const list=await app.inject({method:'GET',url:'/payments/finance-review'})
      expect(list.statusCode).toBe(200)
      expect(list.json().data.find((row:{id:string})=>row.id===pending.id)?.linkedOrdersDueMinor).toBe('7300')
      const financeTransaction=`finance-tx-${randomUUID()}`
      const financeProof=await providerObservationRecorder.recordPayment({scope:{tenantId,storeId},provider:'postar',
        verificationKind:'active_query_binding',providerEventId:`finance-proof-${randomUUID()}`,integrationRef:'postar-active-query',
        paymentPublicId:pending.publicId,providerTransactionId:financeTransaction,reportedAmountMinor:7300,
        reportedCurrency:'CNY',status:'succeeded',settlementChannel:'wechat',occurredAt:'2026-08-12T12:00:00.000Z',evidence:{tradeState:'SUCCESS'}})
      for(let attempt=0;attempt<2;attempt++){
        const alert=(await app.inject({method:'GET',url:'/payments/finance-review'})).json()
        expect(alert.urgentCount).toBeGreaterThan(0)
        expect(alert.data.filter((row:{id:string})=>row.id===pending.id)).toHaveLength(1)
        expect(alert.data.find((row:{id:string})=>row.id===pending.id).financialSignals).toContain('confirmed_payment_not_applied')
      }
      expect((await pool.query('SELECT count(*)::int count FROM mbox.payment_finance_cases WHERE payment_id=$1',[pending.id])).rows[0].count).toBe(0)
      const send=(key:string,resolve:boolean)=>app.inject({method:'POST',url:`/payments/${pending.id}/finance-review`,headers:{'idempotency-key':key},payload:{note:'渠道仍未返回最终结果，继续核对',resolve}})
      const saved=await send('finance-case-save-1',false)
      expect(saved.statusCode).toBe(200)
      expect(saved.json().data).toMatchObject({ownerEmployeeId:cashierId,status:'reviewing'})
      expect((await send('finance-case-save-1',false)).json().replayed).toBe(true)
      const blockedClose=await send('finance-case-close-1',true)
      expect(blockedClose.statusCode).toBe(400)
      expect(blockedClose.json().error.commitDisposition).toBe('not_committed')
      expect((await pool.query('SELECT status FROM mbox.payments WHERE id=$1',[pending.id])).rows[0].status).toBe('pending')
      await service.recordProviderQueryResult({...metadata(`finance-apply-${randomUUID()}`,{type:'integration',ref:'postar-active-query'}),
        paymentPublicId:pending.publicId,verifiedObservationId:financeProof,provider:'postar',providerTransactionId:financeTransaction,
        reportedAmountMinor:7300,reportedCurrency:'CNY',settlementChannel:'wechat',status:'succeeded',providerSnapshot:{tradeState:'SUCCESS'},occurredAt:'2026-08-12T12:00:00.000Z'})
      const recovered=(await app.inject({method:'GET',url:'/payments/finance-review'})).json().data.find((row:{id:string})=>row.id===pending.id)
      expect(recovered.financialSignals??[]).not.toContain('confirmed_payment_not_applied')
      expect((await send('finance-case-resolved-1',true)).statusCode).toBe(200)
      const resolvedList=(await app.inject({method:'GET',url:'/payments/finance-review'})).json()
      expect(resolvedList.data.some((row:{id:string})=>row.id===pending.id)).toBe(false)

      // A historical pending attempt can share a cancelled order with the actual receipt.
      const sibling=randomUUID()
      await pool.query(`INSERT INTO mbox.payments(id,tenant_id,store_id,order_id,public_id,provider,method,amount_minor,currency,status)
        VALUES($1,$2,$3,$4,$5,'postar','native_qr',7300,'CNY','pending')`,
        [sibling,tenantId,storeId,fixture.orderId,`pending-sibling-${sibling}`])
      await pool.query("UPDATE mbox.orders SET status='cancelled' WHERE id=$1",[fixture.orderId])
      const cancelledList=(await app.inject({method:'GET',url:'/payments/finance-review'})).json()
      expect(cancelledList.data.find((row:{id:string})=>row.id===pending.id)).toMatchObject({
        status:'succeeded',financialSignals:['cancelled_order_captured'],
      })
      expect(cancelledList.data.find((row:{id:string})=>row.id===sibling)).toMatchObject({
        status:'pending',financialSignals:null,linkedOrdersDueMinor:'0',
      })
      expect(cancelledList.urgentCount).toBe(resolvedList.urgentCount+1)
      await pool.query('DELETE FROM mbox.employee_roles WHERE tenant_id=$1 AND store_id=$2 AND employee_id=$3 AND role_id=$4',[tenantId,storeId,cashierId,role])
      expect((await send('finance-case-revoked-1',false)).statusCode).toBe(403)
      expect((await send('finance-case-save-1',false)).statusCode).toBe(403)
      expect((await app.inject({method:'GET',url:'/payments/finance-review'})).statusCode).toBe(403)
    }finally{await app.close()}
  })


  it('configures another reviewer atomically, preserves self-review and amount guards, and supports rejection', async () => {
    const runner = new ScopedPostgresTransactionRunner(asPool(pool))
    const commands = new NormalizedCommandExecutor(runner)
    const management = new StaffAccessManagementService(runner, commands)
    const guarded = new PaymentCommandService(commands, new NormalizedPaymentCapabilityAuthorization(), new NormalizedProviderObservationAuthority())
    const reviewerRole = randomUUID(), administratorRole = randomUUID()
    await pool.query(`INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name)
      VALUES($1,$2,'refund.approve','复核退款'),($1,$2,'staff.access.configure','配置权限')
      ON CONFLICT(tenant_id,store_id,code) DO NOTHING`, [tenantId,storeId])
    await pool.query(`INSERT INTO mbox.roles(id,tenant_id,store_id,code,name)
      VALUES($1,$3,$4,'CONFIG_REVIEWER','可配置审核人'),($2,$3,$4,'CONFIG_ADMIN','配置管理员')`, [reviewerRole,administratorRole,tenantId,storeId])
    await pool.query(`INSERT INTO mbox.employee_roles(tenant_id,store_id,employee_id,role_id)
      VALUES($1,$2,$3,$5),($1,$2,$4,$5),($1,$2,$3,$6)`, [tenantId,storeId,approverId,cashierId,reviewerRole,administratorRole])
    await pool.query(`INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id)
      SELECT $1,$2,$3,id FROM mbox.staff_permission_definitions WHERE tenant_id=$1 AND store_id=$2 AND code='staff.access.configure'`, [tenantId,storeId,administratorRole])
    const deploy = async (changes: StaffPermissionDeploymentChange[]) => management.deployPermissions({
      scope, actorEmployeeId: approverId, businessDate, idempotencyKey: randomUUID(), requestFingerprint: JSON.stringify(changes), reason: '隔离退款复核配置验证', changes,
      expectedVersion: (await management.getOverview({scope,actorEmployeeId:approverId})).configurationVersion,
    })
    const grant: StaffPermissionDeploymentChange = { kind:'role_permission',roleId:reviewerRole,permissionCode:'refund.approve',enabled:true }
    const limit = (amountMinor: number | null, enabled = true): StaffPermissionDeploymentChange => ({
      kind:'role_approval_limit',roleId:reviewerRole,approvalCode:'refund.approve',amountMinor,currency:'CNY',enabled,rules:{requiresReason:true,requiresSecondActor:true},
    })
    await expect(deploy([grant])).rejects.toThrow('缺少有效退款复核额度')
    for (const amount of [null,0]) await expect(deploy([grant,limit(amount)])).rejects.toThrow('必须配置大于0')
    const before = await management.getOverview({scope,actorEmployeeId:approverId})
    expect(before.roles.find(role=>role.id===reviewerRole)?.permissionCodes).not.toContain('refund.approve')
    const saved = await deploy([grant,limit(3000)])
    expect(saved.changes.every(change=>change.applied)).toBe(true)
    expect(saved.overview.roles.find(role=>role.id===reviewerRole)?.approvalLimits).toContainEqual(expect.objectContaining({code:'refund.approve',amountMinor:3000,enabled:true}))
    const fixture = await createOrder(pool,[6001])
    const payment = await captureOnlinePayment(service,fixture.orderId)
    const request = (amountMinor: number) => service.requestRefund({ ...metadata(randomUUID(),actor(cashierId)),
      paymentId:payment.id,publicId:randomUUID(),reason:'收银发起由其他人复核',allocations:[{orderItemId:fixture.itemIds[0]!,amountMinor}],
    }).then(result=>result.value)
    const refund = await request(3000)
    await expect(guarded.approveRefund({...metadata(randomUUID(),actor(cashierId)),refundId:refund.id,decisionReason:'不能自审'})).rejects.toMatchObject({refundReviewBlock:'self'})
    await expect(guarded.rejectRefund({...metadata(randomUUID(),actor(cashierId)),refundId:refund.id,decisionReason:'不能自拒'})).rejects.toMatchObject({refundReviewBlock:'self'})
    await deploy([{kind:'employee_override',employeeId:approverId,permissionCode:'refund.approve',effect:'deny'}])
    await expect(rejectRefund(guarded,refund.id)).rejects.toMatchObject({refundReviewBlock:'permission'})
    await deploy([{kind:'employee_override',employeeId:approverId,permissionCode:'refund.approve',effect:null}])
    expect((await rejectRefund(guarded,refund.id)).status).toBe('rejected')
    const tooLarge = await request(3001)
    await expect(approveRefund(guarded,tooLarge.id)).rejects.toMatchObject({refundReviewBlock:'limit_exceeded'})
    await expect(rejectRefund(guarded,tooLarge.id)).rejects.toMatchObject({refundReviewBlock:'limit_exceeded'})
    await deploy([limit(3001)])
    expect((await approveRefund(guarded,tooLarge.id)).status).toBe('processing')
    const remaining = await request(3000)
    await deploy([limit(3001,false)])
    await expect(rejectRefund(guarded,remaining.id)).rejects.toMatchObject({refundReviewBlock:'limit_missing'})
    expect((await pool.query('SELECT status FROM mbox.refunds WHERE id=$1',[remaining.id])).rows[0].status).toBe('requested')
  })

})

async function seedFoundation(pool: Pool): Promise<void> {
  await pool.query(`
    INSERT INTO mbox.tenants(id,code,name) VALUES ($1::uuid,'cashier_extremes','Cashier Extremes')
    ON CONFLICT (id) DO NOTHING
  `, [tenantId])
  await pool.query(`
    INSERT INTO mbox.stores(id,tenant_id,code,name) VALUES ($1::uuid,$2::uuid,'cashier_store','Cashier Store')
    ON CONFLICT (id) DO NOTHING
  `, [storeId, tenantId])
  await pool.query(`
    INSERT INTO mbox.employees(id,tenant_id,store_id,employee_code,display_name) VALUES
      ($1::uuid,$4::uuid,$5::uuid,'REFUND_REQUESTER','退款申请人'),
      ($2::uuid,$4::uuid,$5::uuid,'REFUND_APPROVER','退款审批人'),
      ($3::uuid,$4::uuid,$5::uuid,'CASHIER','收银员')
    ON CONFLICT (id) DO UPDATE SET status='active'
  `, [requesterId, approverId, cashierId, tenantId, storeId])
  await pool.query(`
    INSERT INTO mbox.areas(id,tenant_id,store_id,code,name,area_type)
    VALUES ($1::uuid,$2::uuid,$3::uuid,'CASHIER','收银测试区','indoor')
    ON CONFLICT (id) DO NOTHING
  `, [areaId, tenantId, storeId])
  await pool.query(`
    INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,fulfillment_station)
    VALUES ($1::uuid,$2::uuid,$3::uuid,'CASHIER_PRODUCT','收银测试商品','test','bar')
    ON CONFLICT (id) DO NOTHING
  `, [productId, tenantId, storeId])
}

async function createOrder(pool: Pool, totals: number[],existingSessionId?:string,fixedOrderId?:string): Promise<CashierFixture> {
  const tableId = randomUUID()
  const sessionId = existingSessionId??randomUUID()
  const orderId = fixedOrderId??randomUUID()
  const itemIds = totals.map(() => randomUUID())
  const total = totals.reduce((sum, amount) => sum + amount, 0)
  const code = `C${randomUUID().slice(0, 8)}`
  if(!existingSessionId){
  await pool.query(`
    INSERT INTO mbox.tables(id,tenant_id,store_id,area_id,code,display_name,capacity)
    VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$5,8)
  `, [tableId, tenantId, storeId, areaId, code])
  await pool.query(`
    INSERT INTO mbox.table_sessions(
      id,tenant_id,store_id,table_id,public_id,business_date,guest_count,status)
    VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6::date,2,'open')
  `, [sessionId, tenantId, storeId, tableId, `session-${randomUUID()}`, businessDate])
  }
  await pool.query(`
    INSERT INTO mbox.orders(
      id,tenant_id,store_id,table_session_id,public_id,channel,status,
      subtotal_amount_minor,discount_amount_minor,total_amount_minor,currency,payment_status)
    VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,'staff_assisted','submitted',
      $6::bigint,0,$6::bigint,'CNY','unpaid')
  `, [orderId, tenantId, storeId, sessionId, `order-${randomUUID()}`, total])
  for (let index = 0; index < totals.length; index += 1) {
    await pool.query(`
      INSERT INTO mbox.order_items(
        id,tenant_id,store_id,order_id,product_id,quantity,unit_price_minor,
        discount_amount_minor,total_amount_minor,currency,fulfillment_station,product_snapshot,status)
      VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,1,$6::bigint,
        0,$6::bigint,'CNY','bar',$7::jsonb,'delivered')
    `, [
      itemIds[index], tenantId, storeId, orderId, productId, totals[index],
      JSON.stringify({ name: `测试商品${index + 1}`, originalUnitPriceMinor: totals[index] }),
    ])
  }
  return { orderId, itemIds, totals, total, sessionId }
}

async function initiateOnlinePayment(service: PaymentCommandService, orderId: string, method:'native_qr'|'auth_code'='native_qr') {
  const publicId = `pay-${randomUUID()}`
  const key = `init-${randomUUID()}`
  return (await service.initiate({
    ...metadata(key, actor(cashierId)),
    orderId,
    publicId,
    provider: 'postar',
    method,
    principal: { type: 'employee', employeeId: cashierId },
  })).value
}

async function captureOnlinePayment(service: PaymentCommandService, orderId: string) {
  const payment = await initiateOnlinePayment(service, orderId)
  return succeedPaymentCallback(service, payment)
}

async function authorizeRecollection(service: PaymentCommandService, orderId: string) {
  return (await service.authorizeRecollection({
    ...metadata(`recollect-authorize-${randomUUID()}`, actor(cashierId)),
    orderId,
    reason: '退款后由收银确认采用新的收款方式',
  })).value
}

async function succeedPaymentCallback(
  service: PaymentCommandService,
  payment: { publicId: string; amountMinor: number },
  transaction = randomReference('postar-payment'),
) {
  const integrationRef = 'postar-test'
  const occurredAt = '2026-08-12T12:00:00.000Z'
  const providerSnapshot = { signatureVerified: true, tradeState: 'SUCCESS' }
  const verifiedObservationId = await providerObservationRecorder.recordPayment({
    scope: { tenantId, storeId },
    provider: 'postar',
    verificationKind: 'callback_signature',
    providerEventId: randomReference('postar-payment-event'),
    integrationRef,
    paymentPublicId: payment.publicId,
    providerTransactionId: transaction,
    reportedAmountMinor: payment.amountMinor,
    reportedCurrency: 'CNY',
    status: 'succeeded',
    settlementChannel: 'wechat',
    occurredAt,
    evidence: providerSnapshot,
  })
  return (await service.recordSucceededCallback({
    ...metadata(`pay-callback-${randomUUID()}`, { type: 'integration', ref: integrationRef }),
    verifiedObservationId,
    paymentPublicId: payment.publicId,
    provider: 'postar',
    providerTransactionId: transaction,
    reportedAmountMinor: payment.amountMinor,
    reportedCurrency: 'CNY',
    settlementChannel: 'wechat',
    providerSnapshot,
    occurredAt,
  })).value
}

async function recordManualPayment(
  service: PaymentCommandService,
  orderId: string,
  provider: 'cash' | 'physical_pos',
  options: { receiptReference?: string } = {},
) {
  const key = `manual-pay-${randomUUID()}`
  return (await service.recordManual({
    ...metadata(key, actor(cashierId)),
    orderId,
    publicId: `manual-${randomUUID()}`,
    provider,
    method: provider === 'cash' ? 'cash' : 'card',
    evidence: {
      receiptReference: options.receiptReference ?? randomReference(provider),
      collectedByEmployeeId: cashierId,
      ...(provider === 'physical_pos' ? { terminalId: 'POS-TEST-01' } : {}),
    },
    occurredAt: '2026-08-12T12:00:00.000Z',
  })).value
}

async function requestRefund(
  service: PaymentCommandService,
  paymentId: string,
  allocations: { orderItemId: string; amountMinor: number }[],
  purpose?: import('../../src/shared/refund-purpose.js').RefundPurpose,
) {
  const key = `refund-request-${randomUUID()}`
  return (await service.requestRefund({
    ...metadata(key, actor(requesterId)),
    paymentId,
    publicId: `refund-${randomUUID()}`,
    reason: '收银极端场景验收',
    allocations,
    purpose,
    requestEvidence: { source: 'cashier_extreme_acceptance' },
  })).value
}

async function approveRefund(service: PaymentCommandService, refundId: string) {
  return (await service.approveRefund({
    ...metadata(`refund-approve-${randomUUID()}`, actor(approverId)),
    refundId,
    decisionReason: '核对订单、支付和商品后同意退款',
  })).value
}

async function rejectRefund(service: PaymentCommandService, refundId: string) {
  return (await service.rejectRefund({
    ...metadata(`refund-reject-${randomUUID()}`, actor(approverId)),
    refundId,
    decisionReason: '退款金额或商品选择有误，退回更正',
  })).value
}

async function executeRefund(service: PaymentCommandService, refundId: string) {
  return (await service.beginRefundExecution({
    ...metadata(`refund-execute-${randomUUID()}`, actor(approverId)),
    refundId,
  })).value
}

async function succeedOnlineRefund(
  service: PaymentCommandService,
  payment: { id: string; publicId: string; providerTransactionId: string | null; amountMinor: number },
  allocations: { orderItemId: string; amountMinor: number }[],
) {
  const refund = await requestRefund(service, payment.id, allocations)
  await approveRefund(service, refund.id)
  await executeRefund(service, refund.id)
  return recordProviderRefund(service, payment, refund, true)
}

async function recordProviderRefund(
  service: PaymentCommandService,
  payment: { providerTransactionId: string | null },
  refund: { publicId: string; amountMinor: number },
  succeeded: boolean,
  override: {
    providerRefundId?: string
    originalTransactionId?: string
    amountMinor?: number
    currency?: string
    businessDate?: string
    occurredAt?: string
  } = {},
) {
  const integrationRef = 'postar-test'
  const providerRefundId = override.providerRefundId ?? randomReference('postar-refund')
  const originalProviderTransactionId = override.originalTransactionId ?? payment.providerTransactionId!
  const reportedAmountMinor = override.amountMinor ?? refund.amountMinor
  const reportedCurrency = override.currency ?? 'CNY'
  const occurredAt = override.occurredAt ?? '2026-08-12T13:00:00.000Z'
  const providerSnapshot = { signatureVerified: true, refundState: succeeded ? 'SUCCESS' : 'FAILED' }
  const verifiedObservationId = await providerObservationRecorder.recordRefund({
    scope: { tenantId, storeId },
    provider: 'postar',
    verificationKind: 'callback_signature',
    providerEventId: randomReference('postar-refund-event'),
    integrationRef,
    refundPublicId: refund.publicId,
    providerTransactionId: providerRefundId,
    originalProviderTransactionId,
    reportedAmountMinor,
    reportedCurrency,
    status: succeeded ? 'succeeded' : 'failed',
    occurredAt,
    evidence: providerSnapshot,
  })
  return (await service.recordProviderRefundResult({
    ...metadata(
      `refund-result-${randomUUID()}`,
      { type: 'integration', ref: integrationRef },
      override.businessDate,
    ),
    verifiedObservationId,
    refundPublicId: refund.publicId,
    provider: 'postar',
    providerRefundId,
    originalProviderTransactionId,
    reportedAmountMinor,
    reportedCurrency,
    succeeded,
    providerSnapshot,
    occurredAt,
  })).value
}

async function financialSnapshot(pool: Pool, orderId: string): Promise<FinancialSnapshot> {
  const result = await pool.query<FinancialSnapshot>(`
    SELECT order_row.status AS order_status,
      order_row.payment_status,
      COALESCE((SELECT SUM(amount_minor) FROM mbox.payments
        WHERE order_id=order_row.id AND status IN ('succeeded','partially_refunded','refunded')),0)::text AS gross_paid_minor,
      COALESCE((SELECT SUM(refund.amount_minor) FROM mbox.refunds refund
        JOIN mbox.payments payment ON payment.id=refund.payment_id
        WHERE payment.order_id=order_row.id AND refund.status='succeeded'),0)::text AS refunded_minor,
      (COALESCE((SELECT SUM(amount_minor) FROM mbox.payments
        WHERE order_id=order_row.id AND status IN ('succeeded','partially_refunded','refunded')),0)
        - COALESCE((SELECT SUM(refund.amount_minor) FROM mbox.refunds refund
          JOIN mbox.payments payment ON payment.id=refund.payment_id
          WHERE payment.order_id=order_row.id AND refund.status='succeeded'),0))::text AS net_minor,
      (SELECT count(*)::text FROM mbox.payments
        WHERE order_id=order_row.id AND status IN ('created','pending')) AS pending_payments,
      (SELECT count(*)::text FROM mbox.reconciliation_entries entry
        JOIN mbox.payments payment ON payment.id=entry.payment_id
        WHERE payment.order_id=order_row.id AND entry.entry_type='payment') AS payment_entries,
      (SELECT count(*)::text FROM mbox.reconciliation_entries entry
        JOIN mbox.payments payment ON payment.id=entry.payment_id
        WHERE payment.order_id=order_row.id AND entry.entry_type='refund') AS refund_entries,
      COALESCE((SELECT SUM(entry.amount_minor)::text FROM mbox.reconciliation_entries entry
        JOIN mbox.payments payment ON payment.id=entry.payment_id
        WHERE payment.order_id=order_row.id AND entry.entry_type='refund'),'0') AS refund_entry_minor
    FROM mbox.orders order_row WHERE order_row.id=$1::uuid
  `, [orderId])
  if (!result.rows[0]) throw new Error(`Missing financial snapshot for ${orderId}`)
  return result.rows[0]
}

function allocation(fixture: CashierFixture, index: number, amountMinor: number) {
  return { orderItemId: fixture.itemIds[index]!, amountMinor }
}

function actor(employeeId: string): Extract<AuditActor, { type: 'employee' }> {
  return { type: 'employee', employeeId }
}

function metadata(key: string, value: AuditActor, date = businessDate) {
  return {
    scope: { tenantId, storeId },
    actor: value,
    businessDate: date,
    idempotencyKey: key,
    requestFingerprint: JSON.stringify({ key }),
  }
}

function randomReference(prefix: string): string {
  return `${prefix}-${randomUUID()}`
}

function asPool(pool: Pool): PostgresPool {
  return pool as unknown as PostgresPool
}
