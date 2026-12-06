import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runNormalizedMigrations } from '../migrate-normalized.js'
import {
  PostgresOrderCancellationRepository,
  UnpaidOrderCancellationConflictError,
} from './order-cancellation-repository.js'
import {
  OrderSettlementExceptionForbiddenError,
  PostgresOrderSettlementExceptionRepository,
} from './order-settlement-exception-repository.js'
import { ScopedPostgresTransactionRunner, type PostgresPool } from './transaction-runner.js'

const databaseUrl = process.env.TEST_NORMALIZED_DATABASE_URL
const integration = databaseUrl ? describe : describe.skip

integration('unpaid order cancellation', () => {
  const tenantId = randomUUID()
  const storeId = randomUUID()
  const areaId = randomUUID()
  const tableId = randomUUID()
  const employeeId = randomUUID()
  const roleId = randomUUID()
  let pool: Pool
  let repository: PostgresOrderCancellationRepository
  let settlementRepository: PostgresOrderSettlementExceptionRepository
  let actionBusinessDate: string
  let sourceBusinessDate: string

  beforeAll(async () => {
    await runNormalizedMigrations(databaseUrl!)
    pool = new Pool({ connectionString: databaseUrl, max: 4 })
    repository = new PostgresOrderCancellationRepository(
      new ScopedPostgresTransactionRunner(pool as unknown as PostgresPool),
    )
    settlementRepository = new PostgresOrderSettlementExceptionRepository(
      new ScopedPostgresTransactionRunner(pool as unknown as PostgresPool),
    )
    await pool.query(`INSERT INTO mbox.tenants(id,code,name) VALUES($1,$2,'Cancellation Tenant')`, [
      tenantId, `cancel-${tenantId.slice(0, 8)}`,
    ])
    await pool.query(`INSERT INTO mbox.stores(id,tenant_id,code,name) VALUES($1,$2,$3,'Cancellation Store')`, [
      storeId, tenantId, `cancel-${storeId.slice(0, 8)}`,
    ])
    await pool.query(`INSERT INTO mbox.areas(id,tenant_id,store_id,code,name,area_type,sort_order)
      VALUES($1,$2,$3,'MAIN','主区','indoor',1)`, [areaId, tenantId, storeId])
    await pool.query(`INSERT INTO mbox.tables(id,tenant_id,store_id,area_id,code,display_name,capacity)
      VALUES($1,$2,$3,$4,'C01','C01',4)`, [tableId, tenantId, storeId, areaId])
    await pool.query(`INSERT INTO mbox.employees(id,tenant_id,store_id,employee_code,display_name)
      VALUES($1,$2,$3,'cashier','收银员')`, [employeeId, tenantId, storeId])
    await pool.query(`INSERT INTO mbox.roles(id,tenant_id,store_id,code,name)
      VALUES($1,$2,$3,'CASHIER','收银员')`, [roleId, tenantId, storeId])
    await pool.query(`INSERT INTO mbox.employee_roles(tenant_id,store_id,employee_id,role_id)
      VALUES($1,$2,$3,$4)`, [tenantId, storeId, employeeId, roleId])
    await pool.query(`INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name)
      VALUES($1,$2,'order.cancel_unpaid','取消未付款订单')
      ON CONFLICT(tenant_id,store_id,code) DO UPDATE SET status='active'`, [tenantId, storeId])
    await pool.query(`INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id)
      SELECT $1,$2,$3,id FROM mbox.staff_permission_definitions
      WHERE tenant_id=$1 AND store_id=$2 AND code='order.cancel_unpaid'`, [tenantId, storeId, roleId])
    await pool.query(`INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name)
      VALUES($1,$2,'order.settle_exception','异常结清')
      ON CONFLICT(tenant_id,store_id,code) DO UPDATE SET status='active'`, [tenantId, storeId])
    await pool.query(`INSERT INTO mbox.role_permission_assignments(tenant_id,store_id,role_id,permission_id)
      SELECT $1,$2,$3,id FROM mbox.staff_permission_definitions
      WHERE tenant_id=$1 AND store_id=$2 AND code='order.settle_exception'`, [tenantId, storeId, roleId])
    const businessDates = await pool.query<{ action_business_date: string; source_business_date: string }>(`
      SELECT authoritative.business_date::text AS action_business_date,
        (authoritative.business_date - 1)::text AS source_business_date
      FROM mbox.stores store
      CROSS JOIN LATERAL (
        SELECT ((clock_timestamp() AT TIME ZONE store.timezone)-store.business_day_cutoff)::date
          AS business_date
      ) authoritative
      WHERE store.tenant_id=$1 AND store.id=$2`, [tenantId, storeId])
    actionBusinessDate = businessDates.rows[0]!.action_business_date
    sourceBusinessDate = businessDates.rows[0]!.source_business_date
  })

  afterAll(async () => { await pool?.end() })

  it('preserves delivered facts, cancels only unfinished work and replays the original result', async () => {
    const fixture = await createOrder('unpaid', null, true)
    const input = {
      scope: { tenantId, storeId },
      orderId: fixture.orderId,
      employeeId,
      businessDate: actionBusinessDate,
      reasonCode: 'test_cleanup' as const,
      reasonNote: '跨营业日测试订单，现场确认未付款',
      idempotencyKey: `cancel-unpaid:${randomUUID()}`,
    }
    const first = await repository.cancel(input)
    const replay = await repository.cancel(input)

    expect(first).toMatchObject({
      orderPublicId: fixture.publicId,
      sourceBusinessDate,
      actionBusinessDate,
      deliveredItemCount: 1,
      cancelledItemCount: 1,
      cancelledKdsTaskCount: 1,
      releasedInventoryReservationCount: 1,
      replayed: false,
    })
    expect(replay).toEqual({ ...first, replayed: true })
    const order = await pool.query(`SELECT status,payment_status FROM mbox.orders WHERE id=$1`, [fixture.orderId])
    expect(order.rows[0]).toEqual({ status: 'cancelled', payment_status: 'unpaid' })
    const items = await pool.query(`SELECT status FROM mbox.order_items WHERE order_id=$1 ORDER BY created_at,id`, [fixture.orderId])
    expect(items.rows.map((row) => row.status).sort()).toEqual(['cancelled', 'delivered'])
    const evidence = await pool.query(`SELECT count(*)::integer AS count FROM mbox.order_cancellation_events
      WHERE order_id=$1`, [fixture.orderId])
    expect(evidence.rows[0]?.count).toBe(1)
    const inventory = await pool.query(`SELECT balance.reserved_quantity::text,reservation.status
      FROM mbox.inventory_order_reservations reservation
      JOIN mbox.inventory_balances balance
        ON balance.tenant_id=reservation.tenant_id AND balance.store_id=reservation.store_id
       AND balance.inventory_item_id=reservation.inventory_item_id
      WHERE reservation.order_id=$1`, [fixture.orderId])
    expect(inventory.rows[0]).toEqual({ reserved_quantity: '0.000000', status: 'released' })
  })

  it('fails closed while a payment outcome is still pending', async () => {
    const fixture = await createOrder('unpaid', 'pending')
    await expect(repository.cancel({
      scope: { tenantId, storeId },
      orderId: fixture.orderId,
      employeeId,
      businessDate: actionBusinessDate,
      reasonCode: 'guest_left',
      reasonNote: '客人离店，但支付结果尚未明确',
      idempotencyKey: `cancel-unpaid:${randomUUID()}`,
    })).rejects.toBeInstanceOf(UnpaidOrderCancellationConflictError)
    const order = await pool.query(`SELECT status FROM mbox.orders WHERE id=$1`, [fixture.orderId])
    expect(order.rows[0]?.status).toBe('submitted')
  })

  it.each([['manager_comp','店长确认已送达部分免单结清'],['uncollectible','核对客户已离店，原已送达金额无法收回']] as const)(
    'lets a manager close a delivered unpaid receivable for %s with explicit evidence', async (reasonCode,reasonNote) => {
    const fixture = await createOrder('unpaid', null, true)
    await repository.cancel({
      scope: { tenantId, storeId }, orderId: fixture.orderId, employeeId, businessDate: actionBusinessDate,
      reasonCode: 'guest_left', reasonNote: '客人离店且未付款，取消未送达部分',
      idempotencyKey: `cancel-before-settlement:${randomUUID()}`,
    })
    const input = {
      scope: { tenantId, storeId }, orderId: fixture.orderId, employeeId, businessDate: actionBusinessDate,
      reasonCode, reasonNote,
      idempotencyKey: `settlement-exception:${randomUUID()}`,
    }
    const first = await settlementRepository.settle(input)
    const replay = await settlementRepository.settle(input)
    expect(first).toMatchObject({
      orderPublicId: fixture.publicId, sourceBusinessDate, actionBusinessDate,
      settledAmountMinor: 100, replayed: false,
    })
    expect(replay).toEqual({ ...first, replayed: true })
    const evidence = await pool.query(`SELECT reason_code,reason_note,actor_employee_id,settled_amount_minor::text
      FROM mbox.order_settlement_exception_events WHERE order_id=$1`, [fixture.orderId])
    expect(evidence.rows[0]).toEqual({reason_code:reasonCode,reason_note:reasonNote,actor_employee_id:employeeId,settled_amount_minor:'100'})
    expect((await pool.query('SELECT count(*)::int AS n FROM mbox.payments WHERE order_id=$1',[fixture.orderId])).rows[0].n).toBe(0)
  })

  it('keeps test cleanup owner-only even when another role can settle an exception', async () => {
    const fixture = await createOrder('unpaid', null)
    await repository.cancel({
      scope: { tenantId, storeId }, orderId: fixture.orderId, employeeId, businessDate: actionBusinessDate,
      reasonCode: 'guest_left', reasonNote: '客人离店且未付款，订单已取消',
      idempotencyKey: `cancel-before-test-cleanup:${randomUUID()}`,
    })
    await expect(settlementRepository.settle({
      scope: { tenantId, storeId }, orderId: fixture.orderId, employeeId, businessDate: actionBusinessDate,
      reasonCode: 'test_cleanup', reasonNote: '测试数据清理已现场确认',
      idempotencyKey: `test-cleanup-settlement:${randomUUID()}`,
    })).rejects.toBeInstanceOf(OrderSettlementExceptionForbiddenError)
  })

  it('serializes concurrent retries into one cancellation fact', async () => {
    const fixture = await createOrder('unpaid', null, true)
    const input = {
      scope: { tenantId, storeId },
      orderId: fixture.orderId,
      employeeId,
      businessDate: actionBusinessDate,
      reasonCode: 'test_cleanup' as const,
      reasonNote: '并发重试测试订单，现场确认未付款',
      idempotencyKey: `cancel-unpaid:${randomUUID()}`,
    }
    const results = await Promise.all([repository.cancel(input), repository.cancel(input)])

    expect(results.map((result) => result.replayed).sort()).toEqual([false, true])
    expect(results[0]?.eventId).toBe(results[1]?.eventId)
    const evidence = await pool.query(`SELECT count(*)::integer AS count
      FROM mbox.order_cancellation_events WHERE order_id=$1`, [fixture.orderId])
    expect(evidence.rows[0]?.count).toBe(1)
  })

  it('keeps cancellation and settlement usable after manual day end and attributes new orders to the new day',async()=>{
    const original=await createOrder('unpaid',null,true)
    const cancellation={scope:{tenantId,storeId},orderId:original.orderId,employeeId,businessDate:actionBusinessDate,
      reasonCode:'guest_left' as const,reasonNote:'跨营业日前原取消请求',idempotencyKey:`cross-day-cancel:${randomUUID()}`}
    const settlement={...cancellation,reasonCode:'manager_comp' as const,reasonNote:'跨营业日前原免单请求',idempotencyKey:`cross-day-settle:${randomUUID()}`}
    const cancellationReceipt=await repository.cancel(cancellation)
    const settlementReceipt=await settlementRepository.settle(settlement)
    await pool.query(`INSERT INTO mbox.manual_business_day_ends(tenant_id,store_id,business_date,next_business_date,calendar_business_date,employee_id,reason,ledger_snapshot)
      VALUES($1,$2,$3::date,$3::date+1,$3::date,$4,'隔离验证提前日结','[]')`,[tenantId,storeId,actionBusinessDate,employeeId])
    const next=(await pool.query('SELECT ($1::date+1)::text AS day',[actionBusinessDate])).rows[0].day
    expect(await repository.cancel({...cancellation,businessDate:next})).toEqual({...cancellationReceipt,replayed:true})
    expect(await settlementRepository.settle({...settlement,businessDate:next})).toEqual({...settlementReceipt,replayed:true})
    await expect(repository.cancel({...cancellation,businessDate:next,reasonNote:'不能更改原操作原因'})).rejects.toBeInstanceOf(UnpaidOrderCancellationConflictError)
    const fixture=await createOrder('unpaid',null,true)
    const cancelled=await repository.cancel({scope:{tenantId,storeId},orderId:fixture.orderId,employeeId,businessDate:next,
      reasonCode:'guest_left',reasonNote:'提前日结后客人离店取消未送达',idempotencyKey:`next-day-cancel:${randomUUID()}`})
    expect(cancelled).toMatchObject({sourceBusinessDate:next,actionBusinessDate:next})
    const settled=await settlementRepository.settle({scope:{tenantId,storeId},orderId:fixture.orderId,employeeId,businessDate:next,
      reasonCode:'manager_comp',reasonNote:'提前日结后确认已送达免单',idempotencyKey:`next-day-settle:${randomUUID()}`})
    expect(settled).toMatchObject({sourceBusinessDate:next,actionBusinessDate:next,settledAmountMinor:100})
  })

  async function createOrder(
    paymentStatus: 'unpaid',
    paymentIntent: 'pending' | null,
    reserveInventory = false,
  ) {
    const orderTableId = randomUUID()
    const sessionId = randomUUID()
    const orderId = randomUUID()
    const publicId = `order-${randomUUID()}`
    const deliveredProductId = randomUUID()
    const pendingProductId = randomUUID()
    const deliveredItemId = randomUUID()
    const pendingItemId = randomUUID()
    await pool.query(`INSERT INTO mbox.tables(id,tenant_id,store_id,area_id,code,display_name,capacity)
      VALUES($1,$2,$3,$4,$5,$5,4)`, [
      orderTableId, tenantId, storeId, areaId, `C-${randomUUID().slice(0, 8)}`,
    ])
    await pool.query(`INSERT INTO mbox.table_sessions(
      id,tenant_id,store_id,table_id,public_id,business_date,guest_count,capacity_at_open,
      guest_profile_snapshot,status,opened_by_employee_id
    ) VALUES($1,$2,$3,$4,$5,$7::date,2,4,'{}','open',$6)`, [
      sessionId, tenantId, storeId, orderTableId, `session-${randomUUID()}`, employeeId,
      sourceBusinessDate,
    ])
    await pool.query(`INSERT INTO mbox.products(
      id,tenant_id,store_id,code,name,category_code,fulfillment_station,product_snapshot
    ) VALUES
      ($1,$3,$4,$5,'已送达饮品','drink','bar','{}'),
      ($2,$3,$4,$6,'未制作饮品','drink','bar','{}')`, [
      deliveredProductId, pendingProductId, tenantId, storeId,
      `D-${randomUUID().slice(0, 8)}`, `P-${randomUUID().slice(0, 8)}`,
    ])
    await pool.query(`INSERT INTO mbox.orders(
      id,tenant_id,store_id,table_session_id,public_id,created_by_employee_id,channel,status,payment_status,
      subtotal_amount_minor,discount_amount_minor,total_amount_minor
    ) VALUES($1,$2,$3,$4,$5,(SELECT id FROM mbox.employees WHERE tenant_id=$2 AND store_id=$3 ORDER BY id LIMIT 1),'staff_assisted','submitted',$6,200,0,200)`, [
      orderId, tenantId, storeId, sessionId, publicId, paymentStatus,
    ])
    await pool.query(`INSERT INTO mbox.order_items(
      id,tenant_id,store_id,order_id,product_id,quantity,unit_price_minor,discount_amount_minor,
      total_amount_minor,fulfillment_station,product_snapshot,status
    ) VALUES
      ($1,$3,$4,$5,$6,1,100,0,100,'bar','{}','delivered'),
      ($2,$3,$4,$5,$7,1,100,0,100,'bar','{}','submitted')`, [
      deliveredItemId, pendingItemId, tenantId, storeId, orderId, deliveredProductId, pendingProductId,
    ])
    await pool.query(`INSERT INTO mbox.kds_tasks(
      tenant_id,store_id,order_item_id,station_code,status,quantity
    ) VALUES($1,$2,$3,'bar','pending',1)`, [tenantId, storeId, pendingItemId])
    if (reserveInventory) {
      const inventoryItemId = randomUUID()
      await pool.query(`INSERT INTO mbox.inventory_items(
        id,tenant_id,store_id,sku,name,item_type,base_unit
      ) VALUES($1,$2,$3,$4,'测试酒水库存','bottle','bottle')`, [
        inventoryItemId, tenantId, storeId, `INV-${randomUUID().slice(0, 8)}`,
      ])
      await pool.query(`INSERT INTO mbox.inventory_balances(
        tenant_id,store_id,inventory_item_id,on_hand_quantity,reserved_quantity
      ) VALUES($1,$2,$3,5,1)`, [tenantId, storeId, inventoryItemId])
      await pool.query(`INSERT INTO mbox.inventory_order_reservations(
        tenant_id,store_id,order_id,order_item_id,inventory_item_id,quantity,status,expires_at
      ) VALUES($1,$2,$3,$4,$5,1,'reserved',clock_timestamp()+interval '10 minutes')`, [
        tenantId, storeId, orderId, pendingItemId, inventoryItemId,
      ])
    }
    if (paymentIntent !== null) {
      await pool.query(`INSERT INTO mbox.payments(
        tenant_id,store_id,order_id,public_id,provider,method,amount_minor,status
      ) VALUES($1,$2,$3,$4,'postar','native_qr',200,$5)`, [
        tenantId, storeId, orderId, `payment-${randomUUID()}`, paymentIntent,
      ])
    }
    return { orderId, publicId }
  }
})
