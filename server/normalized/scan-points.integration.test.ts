import { StaffSessionNotFoundError } from './staff-session-repository.js'
import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { Pool } from 'pg'
import sharp from 'sharp'
import { beforeAll, afterAll, it, expect, describe, vi } from 'vitest'
import { runNormalizedMigrations } from '../migrate-normalized.js'
import { grantFixtureStaffPermissions } from './staff-permission.test-helper.js'
import { ScopedPostgresTransactionRunner } from './transaction-runner.js'
import { NormalizedCommandExecutor } from './command-executor.js'
import { LoyaltyOperationalControlService } from './loyalty-operational-control-service.js'
import { CheckoutPointsRepository } from './checkout-points-repository.js'
import { channelDistributionApiPlugin } from './channel-distribution-api.js'
import { LoyaltyPointsExpiryWorker } from './loyalty-points-expiry-worker.js'

const adminUrl = process.env.TEST_NORMALIZED_DATABASE_URL,
  runtimeUrl = process.env.TEST_NORMALIZED_RUNTIME_DATABASE_URL
const integration = adminUrl && runtimeUrl ? describe : describe.skip
integration('printed points entry with real roles, receipts and lot balances', () => {
  const scope = { tenantId: randomUUID(), storeId: randomUUID() },
    args = [scope.tenantId, scope.storeId]
  const admin = randomUUID(),
    owner = randomUUID(),
    other = randomUUID(),
    staff = [admin, owner, other]
  const app = Fastify(),
    render = vi.fn(async (_: unknown) =>
      sharp({ create: { width: 8, height: 8, channels: 3, background: 'white' } })
        .png()
        .toBuffer(),
    )
  let db: Pool, runtime: Pool, runner: ScopedPostgresTransactionRunner
  const path = '/staff/channel/scan-points',
    guest = '/public/mini/channel/scan-points'
  const get = (user: string, url = path) => app.inject({ url, headers: { user } })
  const post = (user: string, payload: object, url = path, key: string = randomUUID()) =>
    app.inject({ method: 'POST', url, headers: { user, 'idempotency-key': key }, payload })
  async function member(debt = 0) {
    const customer = randomUUID(),
      m = randomUUID()
    await db.query('INSERT INTO mbox.customers(tenant_id,store_id,id,public_id) VALUES($1,$2,$3::uuid,$3::text)', [
      ...args,
      customer,
    ])
    await db.query(
      "INSERT INTO mbox.customer_memberships(tenant_id,store_id,customer_id,id,member_no,level,status) VALUES($1,$2,$3,$4,$5,'member','active')",
      [...args, customer, m, 'MBX' + m.slice(0, 8).toUpperCase()],
    )
    await db.query(
      'INSERT INTO mbox.loyalty_accounts(tenant_id,store_id,customer_id,membership_id,pending_recovery_points) VALUES($1,$2,$3,$4,$5)',
      [...args, customer, m, debt],
    )
    return customer
  }
  beforeAll(async () => {
    await runNormalizedMigrations(adminUrl!)
    db = new Pool({ connectionString: adminUrl })
    runtime = new Pool({ connectionString: runtimeUrl })
    runner = new ScopedPostgresTransactionRunner(runtime)
    await db.query("INSERT INTO mbox.tenants(id,code,name) VALUES($1,$2,'Scan')", [
      scope.tenantId,
      'scan-' + scope.tenantId,
    ])
    await db.query("INSERT INTO mbox.stores(tenant_id,id,code,name) VALUES($1,$2,'scan','Scan')", args)
    for (const [i, e] of staff.entries()) {
      const role = ['ADMIN', 'OWNER', 'SERVER'][i]!
      await db.query(
        'INSERT INTO mbox.employees(tenant_id,store_id,id,employee_code,display_name) VALUES($1,$2,$3,$4,$4)',
        [...args, e, role],
      )
      await db.query(
        'INSERT INTO mbox.roles(tenant_id,store_id,code,name) VALUES($1,$2,$3,$3) ON CONFLICT DO NOTHING',
        [...args, role],
      )
      await db.query(
        "INSERT INTO mbox.employee_roles(tenant_id,store_id,employee_id,role_id,starts_at) SELECT $1,$2,$3,id,clock_timestamp()-interval '1 day' FROM mbox.roles WHERE tenant_id=$1 AND store_id=$2 AND code=$4",
        [...args, e, role],
      )
    }
    await grantFixtureStaffPermissions(db, scope, staff, ['loyalty.promotion.view', 'loyalty.operations.control'])
    await db.query(
      `INSERT INTO mbox.loyalty_policy_versions(tenant_id,store_id,policy_code,version,status,points_numerator,points_denominator_minor,growth_numerator,growth_denominator_minor,rounding_mode,points_validity_months,effective_from,drafted_by_employee_id,approved_by_employee_id,approved_at,published_by_employee_id,published_at,publication_mode,reason,points_rounding_scope,cash_redemption_enabled)
     VALUES($1,$2,'BASE',1,'published',1,1000,1,100,'floor',18,now()-interval '1 day',$3,$4,now(),$5,now(),'separated','隔离测试','order',true)`,
      [...args, ...staff],
    )
    await app.register(channelDistributionApiPlugin, {
      webScope: scope,
      transactions: runner,
      commands: new NormalizedCommandExecutor(runner),
      miniCode: { appId: 'wxTest', render },
      resolveStaffContext: (req) => {
        if (!req.headers.user) throw new StaffSessionNotFoundError()
        return { scope, employeeId: String(req.headers.user), businessDate: '2026-12-17' }
      },
      resolveSelfContext: (req) => ({
        scope,
        customerId: String(req.headers.user),
        tableSessionId: null,
        actorRef: 'customer:' + req.headers.user,
        businessDate: '2026-12-17',
      }),
      resolveGuestContext: () => {
        throw Error('must not require a table')
      },
    })
    await app.ready()
  })
  afterAll(async () => {
    await app.close()
    await runtime?.end()
    await db?.end()
  })
  const settings = {
    title: '扫码福利',
    enabled: true,
    points: 50,
    claimLimit: 2,
    startsAt: new Date(Date.now() - 60000).toISOString(),
    endsAt: new Date(Date.now() + 3600000).toISOString(),
    validDays: 3,
    expiresAt: null,
  }
  const propose = async (change: object, who = admin) => {
    const result = await post(who, { kind: 'propose', change })
    expect(result.statusCode, result.body).toBe(200)
    return { kind: 'approve', requestId: result.json().data.id }
  }
  const approve = async (input: object, who = owner) => {
    const result = await post(who, input)
    expect(result.statusCode, result.body).toBe(200)
  }
  const version = async () => {
    const r = (await get(admin)).json().data.current
    return { roundId: r?.id ?? null, revision: r?.revision ?? 0 }
  }
  const available = (id: string) => runner.run(scope, (tx) => new CheckoutPointsRepository(tx).available(id))
  it('rejects an expired staff session before reading, changing or generating codes', async () => {
    for (const url of [path, path + '/code']) {
      const response = await app.inject({ url })
      expect(response.statusCode).toBe(401)
      expect(response.json().error.code).toBe('AUTH_REQUIRED')
    }
    expect((await app.inject({ url: path, method: 'POST', payload: {} })).statusCode).toBe(401)
    expect(render).not.toHaveBeenCalled()
  })

  it('requires two different officers, keeps a fixed code and serializes both per-member and total limits', async () => {
    const v0 = await version()
    expect(
      (
        await post(admin, {
          kind: 'propose',
          change: { action: 'next', ...v0, settings: { ...settings, points: 0 } },
        })
      ).statusCode,
    ).toBe(400)
    const scheduled = await propose({
      action: 'next',
      ...v0,
      settings: { ...settings, startsAt: new Date(Date.now() + 900000).toISOString() },
    })
    expect((await post(admin, { kind: 'propose', change: { action: 'next', ...v0, settings } })).statusCode).toBe(409)
    await db.query("UPDATE mbox.employees SET status='suspended' WHERE id=$1", [admin])
    const revoked = await post(owner, scheduled)
    expect(revoked.statusCode).toBe(409)
    expect(revoked.json().error.message).toContain('发起人权限已变化')
    await db.query("UPDATE mbox.employees SET status='active' WHERE id=$1", [admin])
    expect((await post(owner, { ...scheduled, kind: 'dismiss' })).statusCode).toBe(200)
    expect((await post(owner, scheduled)).statusCode).toBe(409)
    const one = await member(),
      two = await member(),
      three = await member()
    expect((await get(other)).statusCode).toBe(403)
    expect((await get(other, path + '/code')).statusCode).toBe(403)
    expect((await get(admin, path + '/code')).statusCode).toBe(200)
    const first = await propose({ action: 'next', ...(await version()), settings })
    expect((await get(one, guest)).json().data.state).toBe('closed')
    expect((await post(admin, first)).statusCode).toBe(409)
    expect((await post(other, first)).statusCode).toBe(403)
    await approve(first)
    const controls = new LoyaltyOperationalControlService(runner, new NormalizedCommandExecutor(runner))
    const ctx = { scope, businessDate: '2026-12-17', employeeId: admin, actorRef: 'employee:' + admin }
    await controls.set(ctx, {
      capability: 'points_accrual',
      operation: 'pause',
      reason: '测试暂停发分',
      reviewAt: null,
      expectedVersion: 0,
      idempotencyKey: randomUUID(),
    })
    expect((await post(one, await version(), guest)).statusCode).toBe(409)
    await controls.set(
      { ...ctx, employeeId: owner, actorRef: 'employee:' + owner },
      {
        capability: 'points_accrual',
        operation: 'resume',
        reason: '测试恢复发分',
        reviewAt: null,
        expectedVersion: 1,
        idempotencyKey: randomUUID(),
      },
    )
    const body = await version()
    expect((await get(one, guest)).json().data).toMatchObject({ ...body, state: 'open', points: 50 })
    expect((await post(one, { ...body, points: 10000 }, guest)).statusCode).toBe(400)
    const key = randomUUID()
    const attempts = await Promise.all([post(one, body, guest, key), post(one, body, guest), post(one, body, guest)])
    for (const attempt of attempts) expect(attempt.statusCode, attempt.body).toBe(200)
    expect(attempts.filter((r) => !r.json().data.reused)).toHaveLength(1)
    expect((await post(one, body, guest, key)).json().meta.replayed).toBe(true)
    expect((await get(one, guest)).json().data.state).toBe('claimed')
    expect((await available(one)).availablePoints).toBe(50)
    const race = await Promise.all([post(two, body, guest), post(three, body, guest)])
    expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409])
    expect((await get(admin)).json().data.current.claimed).toBe(2)
    expect(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM mbox.scan_points_claims WHERE round_id=$1 AND expires_at-claimed_at=interval '72 hours'",
          [body.roundId],
        )
      ).rows[0].n,
    ).toBe(2)
    const stop = await propose({ action: 'toggle', ...body, enabled: false }, owner)
    expect((await get(one, guest)).json().data.state).toBe('claimed')
    await approve(stop, admin)
    expect((await get(one, guest)).json().data.state).toBe('closed')
    expect((await post(await member(), body, guest)).statusCode).toBe(409)
    await approve(await propose({ action: 'toggle', ...(await version()), enabled: true }))
    expect((await post(one, await version(), guest)).json().data.reused).toBe(true)
    const expiresAt = new Date(Date.now() + 7200000).toISOString()
    const revised = { ...settings, points: 27, claimLimit: 6, validDays: null, expiresAt }
    await approve(await propose({ action: 'edit', ...(await version()), settings: revised }))
    const late = await member(5)
    expect((await post(late, body, guest)).statusCode).toBe(409)
    expect((await post(late, await version(), guest)).json().data).toMatchObject({
      points: 27,
      credited: 22,
      expiresAt,
    })
    expect((await available(late)).availablePoints).toBe(22)
    expect((await get(one, guest)).json().data.points).toBe(50)
    await approve(await propose({ action: 'toggle', ...(await version()), enabled: false }))
    await approve(await propose({ action: 'next', ...(await version()), settings: revised }))
    const current = await version()
    expect(current.roundId).not.toBe(body.roundId)
    const blocked = async () => {
      expect((await get(one, guest)).json().data).toMatchObject({ state: 'unused', retryAt: expect.any(String) })
      expect((await post(one, current, guest)).statusCode).toBe(409)
      expect((await get(admin)).json().data.current.claimed).toBe(0)
    }
    await blocked()
    const area = randomUUID(),
      table = randomUUID(),
      session = randomUUID(),
      cart = randomUUID()
    await db.query(
      "INSERT INTO mbox.areas(tenant_id,store_id,id,code,name,area_type) VALUES($1,$2,$3,'A','Test','indoor')",
      [...args, area],
    )
    await db.query(
      "INSERT INTO mbox.tables(tenant_id,store_id,id,area_id,code,display_name,capacity) VALUES($1,$2,$3,$4,'T1','T1',4)",
      [...args, table, area],
    )
    await db.query(
      'INSERT INTO mbox.table_sessions(tenant_id,store_id,id,table_id,public_id,business_date,guest_count) VALUES($1,$2,$3,$4,$5,current_date,2)',
      [...args, session, table, randomUUID()],
    )
    await db.query(
      'INSERT INTO mbox.guest_shared_carts(tenant_id,store_id,id,table_session_id,public_id,generation,version) VALUES($1,$2,$3,$4,$5,1,1)',
      [...args, cart, session, 'GSC' + randomUUID().replaceAll('-', '').toUpperCase()],
    )
    const quote = randomUUID()
    const policy = (await available(one)).policyId
    const product = randomUUID(),
      line = randomUUID()
    await db.query(
      "INSERT INTO mbox.products(tenant_id,store_id,id,code,name,category_code,fulfillment_station) VALUES($1,$2,$3,'SCAN','Fixture','drink','none')",
      [...args, product],
    )
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      await client.query(
        'INSERT INTO mbox.guest_shared_cart_lines(tenant_id,store_id,id,cart_id,product_id,quantity) VALUES($1,$2,$3,$4,$5,1)',
        [...args, line, cart, product],
      )
      const portion = (
        await client.query(
          'SELECT id FROM mbox.guest_shared_cart_portions WHERE tenant_id=$1 AND store_id=$2 AND line_id=$3',
          [...args, line],
        )
      ).rows[0].id
      await client.query(
        `INSERT INTO mbox.checkout_coupon_quotes(tenant_id,store_id,id,customer_id,cart_id,table_session_id,cart_generation,cart_version,subtotal_minor,discount_minor,payable_minor,currency,expires_at,request_key,request_fingerprint,points_used,points_policy_id)
      VALUES($1,$2,$3,$4,$5,$6,1,1,1000,200,800,'CNY',now()+interval '5 minutes','gift-quote',repeat('a',64),2,$7)`,
        [...args, quote, one, cart, session, policy],
      )
      await client.query(
        "INSERT INTO mbox.checkout_coupon_quote_lines(tenant_id,store_id,quote_id,request_index,portion_id,product_id,standard_minor,discount_minor,line_fingerprint) VALUES($1,$2,$3,0,$4,$5,1000,200,repeat('b',64))",
        [...args, quote, portion, product],
      )
      await client.query(
        'INSERT INTO mbox.checkout_coupon_quote_seals(tenant_id,store_id,quote_id) VALUES($1,$2,$3)',
        [...args, quote],
      )
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    await runner.run(scope, (tx) => new CheckoutPointsRepository(tx).reserve(quote, one))
    await blocked()
    await db.query("UPDATE mbox.checkout_point_holds SET status='consumed' WHERE quote_id=$1", [quote])
    expect((await get(one, guest)).json().data.state).toBe('open')
    const restore = (amount: number) =>
      db.query(
        `WITH updated AS (
      UPDATE mbox.checkout_point_holds SET restored_points=$2 WHERE quote_id=$1 RETURNING quote_id)
      UPDATE mbox.checkout_point_lots SET restored_points=$2 WHERE quote_id IN (SELECT quote_id FROM updated)`,
        [quote, amount],
      )
    await restore(1)
    expect((await get(one, guest)).json().data.state).toBe('open')
    await restore(2)
    await blocked()
    await db.query(
      "UPDATE mbox.scan_points_claims SET claimed_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE round_id=$1 AND customer_id=$2",
      [body.roundId, one],
    )
    expect((await get(one, guest)).json().data.state).toBe('open')
    expect((await post(one, current, guest)).json().data).toMatchObject({ points: 27, reused: false, expiresAt })
    expect((await available(one)).availablePoints).toBe(75)
    expect((await get(owner, path + '/code')).statusCode).toBe(200)
    expect(render.mock.calls[0]![0]).toEqual(render.mock.calls[1]![0])
    expect(render.mock.calls[0]![0]).toMatchObject({ scene: 'CH_MBOXPOINTS', environment: 'release' })
    await db.query(
      "UPDATE mbox.loyalty_point_lots SET available_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE tenant_id=$1 AND customer_id=$2 AND original_points=27",
      [scope.tenantId, one],
    )
    expect((await new LoyaltyPointsExpiryWorker(runner).runBatch(scope, 'test-worker')).expiredPoints).toBe(27)
    expect((await available(one)).availablePoints).toBe(48)
    await approve(
      await propose({
        action: 'edit',
        ...current,
        settings: { ...settings, startsAt: new Date(Date.now() + 900000).toISOString() },
      }),
    )
    const fresh = await member()
    expect((await get(fresh, guest)).json().data.state).toBe('closed')
    expect((await post(fresh, await version(), guest)).statusCode).toBe(409)
    await db.query(
      "UPDATE mbox.scan_points_rounds SET starts_at=now()-interval '2 hours',ends_at=now()-interval '1 hour' WHERE id=$1",
      [current.roundId],
    )
    expect((await post(fresh, await version(), guest)).statusCode).toBe(409)
    expect((await get(fresh, '/public/mini/scan-points/status')).json().data.state).toBe('closed')
    expect((await get(admin)).json().data.current).toMatchObject({ claimed: 1, issued: 27 })
  }, 20000)
})
