import { createActivityContactProtectionKeyring } from './personal-contact-protection.js'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiScheduledExecutionPort } from './ai-capability-center.js'
import {
  NormalizedWorkerAdapterConfigurationError,
  NormalizedWorkerHealthTracker,
  NORMALIZED_EXTERNAL_ADAPTER_CAPABILITIES,
  createNormalizedWorkerRuntime,
  loadNormalizedWorkerAdapters,
  type NormalizedWorkerAdapters,
} from './normalized-worker-runtime.js'
import { ScopedPostgresTransactionRunner, type PostgresPoolClient } from './transaction-runner.js'

const scope = {
  tenantId: '91000000-0000-4000-8000-000000000001',
  storeId: '91000000-0000-4000-8000-000000000002',
}
const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => (
    rm(directory, { recursive: true, force: true })
  )))
})

describe('NormalizedWorkerRuntime', () => {
  it('leaves pilot callbacks and all notification delivery untouched by default',async()=>{
    const seen:string[]=[]
    const runtime=createNormalizedWorkerRuntime({
      scope,workerId:'disabled',intervalMs:1000,hashSecret:'0123456789abcdef0123456789abcdef',
      transactions:fakeTransactions(sql=>{seen.push(sql);return emptyOrStoreClock(sql)}),
      aiExecutions:aiExecutions(),adapters:adapters(),
      officialPointsProtection:createActivityContactProtectionKeyring(null,'isolated-identity-test'),
      pointsOwnerPilotOnly:true,wechatLoyaltyNotification:{recipients:vi.fn(),delivery:vi.fn()} as never,
    })
    const {workers}=await runtime.runOnce()
    expect(workers.socialCallbacks).toBeNull()
    expect(workers.officialPointsNotifications).toBeNull()
    expect(workers.wechatLoyaltyNotification).toBeNull()
    expect(seen.join(' ')).not.toMatch(/social_callback_events|social_broadcasts|official_points_notifications/)
  })

  it('runs only social ingress in the owner pilot, including when delivery adapters exist',async()=>{
    const seen:string[]=[]
    const runtime=createNormalizedWorkerRuntime({
      scope,workerId:'ingress',intervalMs:1000,hashSecret:'0123456789abcdef0123456789abcdef',
      transactions:fakeTransactions(sql=>{seen.push(sql);return emptyOrStoreClock(sql)}),
      aiExecutions:aiExecutions(),adapters:adapters(),
      officialPointsProtection:createActivityContactProtectionKeyring(null,'isolated-identity-test'),
      pointsOwnerPilotOnly:true,socialCallbackEnabled:true,wechatLoyaltyNotification:{recipients:vi.fn(),delivery:vi.fn()} as never,
    })
    const result=await runtime.runOnce()
    expect(result.workers.socialCallbacks).toEqual({processed:0,failed:0})
    expect(result.workers.officialPointsNotifications).toBeNull()
    expect(result.workers.wechatLoyaltyNotification).toBeNull()
    expect(seen.join(' ')).toContain('social_callback_events')
    expect(seen.join(' ')).not.toMatch(/social_broadcasts|bottle_custody_challenges|official_points_notifications/)
  })

  it('assembles every normalized worker and isolates a reservation worker failure', async () => {
    const errors: string[] = []
    const transactions = fakeTransactions((sql) => {
      if (sql.includes('FROM mbox.reservations AS reservation')) {
        throw new Error('reservation database path unavailable')
      }
      return emptyOrStoreClock(sql)
    })
    const runtime = createNormalizedWorkerRuntime({
      scope,
      workerId: 'normalized-worker-test',
      intervalMs: 1_000,
      hashSecret: '0123456789abcdef0123456789abcdef',
      transactions,
      aiExecutions: aiExecutions(),
      adapters: adapters(),
      onError: (worker) => errors.push(worker),
    })

    const result = await runtime.runOnce()

    expect(result.failures).toEqual(['reservation-expiry'])
    expect(result.workers.serviceSla).not.toBeNull()
    expect(result.workers.loyaltyRedemptionRecovery).not.toBeNull()
    expect(result.workers.businessDay?.businessDate).toBe('2026-08-11')
    expect(result.workers.sop).not.toBeNull()
    expect(result.workers.aiScheduled).not.toBeNull()
    expect(result.workers.print).not.toBeNull()
    expect(result.workers.outbox).not.toBeNull()
    expect(result.workers.notification).not.toBeNull()
    expect(result.workers.memberGiftDelivery).toMatchObject({discovered:0,issued:0,blocked:0,failed:0})
    expect(errors).toEqual(['reservation-expiry'])
  })

  it('waits for an in-flight cycle during graceful shutdown and is safe to stop twice', async () => {
    let release: (() => void) | undefined
    let serviceQueryStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => { serviceQueryStarted = resolve })
    const pending = new Promise<void>((resolve) => { release = resolve })
    const transactions = fakeTransactions(async (sql) => {
      if (sql.includes('FROM mbox.service_tasks AS task')) {
        serviceQueryStarted?.()
        await pending
      }
      return emptyOrStoreClock(sql)
    })
    const runtime = createNormalizedWorkerRuntime({
      scope,
      workerId: 'normalized-worker-test',
      intervalMs: 60_000,
      hashSecret: '0123456789abcdef0123456789abcdef',
      transactions,
      aiExecutions: aiExecutions(),
      adapters: adapters(),
    })

    runtime.start()
    await started
    let stopped = false
    const stopping = runtime.stop().then(() => { stopped = true })
    await Promise.resolve()
    expect(stopped).toBe(false)
    release?.()
    await stopping
    expect(stopped).toBe(true)
    await expect(runtime.stop()).resolves.toBeUndefined()
  })

  it('rejects incomplete adapters instead of installing success placeholders', () => {
    expect(() => createNormalizedWorkerRuntime({
      scope,
      workerId: 'normalized-worker-test',
      intervalMs: 1_000,
      hashSecret: '0123456789abcdef0123456789abcdef',
      transactions: fakeTransactions(emptyOrStoreClock),
      aiExecutions: aiExecutions(),
      adapters: { preflight: async () => undefined } as unknown as NormalizedWorkerAdapters,
    })).toThrowError(NormalizedWorkerAdapterConfigurationError)
  })

  it('runs database-only maintenance without claiming SOP, print, outbox, or notification work', async () => {
    const sql: string[] = []
    const runtime = createNormalizedWorkerRuntime({
      scope,
      workerId: 'normalized-core-worker',
      intervalMs: 1_000,
      hashSecret: '0123456789abcdef0123456789abcdef',
      transactions: fakeTransactions((statement) => {
        sql.push(statement)
        return emptyOrStoreClock(statement)
      }),
      aiExecutions: aiExecutions(),
      adapters: null,
    })

    const result = await runtime.runOnce()

    expect(result.failures).toEqual([])
    expect(result.workers.serviceSla).not.toBeNull()
    expect(result.workers.loyaltyRedemptionRecovery).not.toBeNull()
    expect(result.workers.reservationExpiry).not.toBeNull()
    expect(result.workers.businessDay).not.toBeNull()
    expect(result.workers.aiScheduled).not.toBeNull()
    expect(result.workers.sop).toBeNull()
    expect(result.workers.print).toBeNull()
    expect(result.workers.outbox).toBeNull()
    expect(result.workers.notification).toBeNull()
    expect(result.workers.wechatLoyaltyNotification).toBeNull()
    expect(result.workers.reservationPerformanceNotification).toBeNull()
    expect(sql.some((statement) => statement.includes('FROM mbox.sop_step_executions'))).toBe(false)
    for (const statement of sql.filter(query => query.includes('FROM mbox.outbox_messages'))) {
      expect(statement).toContain('productionItemIds')
      expect(statement).not.toMatch(/(?:UPDATE|DELETE FROM) mbox\.outbox_messages/)
      expect(statement.match(/FOR UPDATE OF [\w, ]+? SKIP LOCKED/g)).toEqual(
        [expect.stringMatching(/^FOR UPDATE OF (?:order_row|s,o) SKIP LOCKED$/)])
    }
    expect(sql.some((statement) => statement.includes('FROM mbox.notifications'))).toBe(false)
    // Maintenance can retire untouched cancelled-order tickets. Device claims require a delivery adapter.
    const printReads=sql.filter(statement=>statement.includes('FROM mbox.print_jobs'))
    expect(printReads.length).toBeGreaterThan(0)
    for(const statement of printReads){
      if (statement.includes('source_order_cancelled')) {
        expect(statement).toContain("job.status='pending' AND job.attempts=0")
        expect(statement).toContain("ord.status='cancelled' AND NOT mbox.order_production_allowed")
        expect(statement).toContain("SET status='cancelled'")
        expect(statement).toContain('INSERT INTO mbox.print_job_events')
        expect(statement).not.toMatch(/SET status='printing'|DELETE FROM mbox\.print_jobs/)
        continue
      }
      if (statement.includes('productionItemIds')) {
        expect(statement).toContain('FOR UPDATE OF s,o SKIP LOCKED')
      } else {
        expect(statement).toContain('INSERT INTO mbox.print_incidents')
        expect(statement).not.toContain('FOR UPDATE')
      }
      expect(statement).not.toMatch(/(?:UPDATE|DELETE FROM) mbox\.print_jobs/)
    }
  })

  it('assembles the loyalty subscription-message worker only with explicit formal adapters', async () => {
    const preflight = vi.fn(async () => undefined)
    const resolveRecipient = vi.fn(async () => null)
    const runtime = createNormalizedWorkerRuntime({
      scope,
      workerId: 'normalized-wechat-notification-test',
      intervalMs: 1_000,
      hashSecret: '0123456789abcdef0123456789abcdef',
      transactions: fakeTransactions(emptyOrStoreClock),
      aiExecutions: aiExecutions(),
      adapters: null,
      wechatLoyaltyNotification: {
        recipients: { resolveMiniProgramNotificationRecipient: resolveRecipient },
        delivery: {
          preflight,
          send: async () => ({ outcome: 'accepted', providerReference: null }),
        },
      },
    })

    const result = await runtime.runOnce()

    expect(result.failures).toEqual([])
    expect(result.workers.wechatLoyaltyNotification).toMatchObject({
      expiryJobsCreated: 0,
      claimed: 0,
    })
    expect(preflight).toHaveBeenCalledOnce()
    expect(resolveRecipient).not.toHaveBeenCalled()
  })

  it('assembles the reservation-context message worker only with its explicit typed adapter', async () => {
    const preflight = vi.fn(async () => undefined)
    const sendTemplate = vi.fn()
    const runtime = createNormalizedWorkerRuntime({
      scope,
      workerId: 'normalized-reservation-notification-test',
      intervalMs: 1_000,
      hashSecret: '0123456789abcdef0123456789abcdef',
      transactions: fakeTransactions(emptyOrStoreClock),
      aiExecutions: aiExecutions(),
      adapters: null,
      reservationPerformanceNotification: {
        recipients: { resolveMiniProgramNotificationRecipient: vi.fn() },
        delivery: { preflight, sendTemplate },
      },
    })

    const result = await runtime.runOnce()

    expect(result.failures).toEqual([])
    expect(result.workers.reservationPerformanceNotification).toMatchObject({
      claimed: 0, suppressed: 0,
    })
    expect(preflight).toHaveBeenCalledOnce()
    expect(sendTemplate).not.toHaveBeenCalled()
  })
})

describe('NormalizedWorkerHealthTracker', () => {
  it('reports startup, healthy cycles, failures, and stale workers without hiding integration status', () => {
    const tracker = new NormalizedWorkerHealthTracker(2_000, false)
    expect(tracker.snapshot(0)).toMatchObject({ status: 'starting', integrationWorkersEnabled: false })
    tracker.report({
      startedAt: '2026-08-12T00:00:00.000Z',
      completedAt: '2026-08-12T00:00:01.000Z',
      workers: {
        serviceSla: null, reservationExpiry: null, idempotencyCleanup: null,
        staffLoginRateLimitCleanup: null, businessDay: null, sop: null,
        aiScheduled: null, print: null, outbox: null, notification: null,
      },
      failures: [],
    })
    const completed = Date.parse('2026-08-12T00:00:01.000Z')
    expect(tracker.snapshot(completed + 5_000).status).toBe('healthy')
    expect(tracker.snapshot(completed + 10_001).status).toBe('degraded')

    tracker.report({
      startedAt: '2026-08-12T00:00:02.000Z',
      completedAt: '2026-08-12T00:00:03.000Z',
      workers: {
        serviceSla: null, reservationExpiry: null, idempotencyCleanup: null,
        staffLoginRateLimitCleanup: null, businessDay: null, sop: null,
        aiScheduled: null, print: null, outbox: null, notification: null,
      },
      failures: ['business-day'],
    })
    expect(tracker.snapshot(Date.parse('2026-08-12T00:00:04.000Z'))).toMatchObject({
      status: 'degraded', failures: ['business-day'],
    })
  })
})

describe('loadNormalizedWorkerAdapters', () => {
  it('loads the release module without claiming unconfigured channel work',async()=>{
    const loaded=await loadNormalizedWorkerAdapters(new URL('../../deploy/aliyun/commercial-worker-adapters.mjs',import.meta.url).pathname,{scope,commitSha:'audit',schemaFlavor:'normalized-core-v1'})
    expect(loaded.capabilities).toEqual([])
    const runtime=createNormalizedWorkerRuntime({scope,workerId:'audit',intervalMs:1000,hashSecret:'0123456789abcdef0123456789abcdef',transactions:fakeTransactions(emptyOrStoreClock),aiExecutions:aiExecutions(),adapters:loaded})
    const result=await runtime.runOnce()
    for(const name of ['outbox','notification','print','sop'] as const)expect(result.workers[name]).toBeNull()
    await expect(loaded.outbox({} as never)).rejects.toThrow('channel_not_configured')
  })
  it.each(['({skipped:true})','undefined','({status:"accepted",providerReference:""})'])('rejects a fake delivery receipt %s',async receipt=>{
    const path=await adapterModule(`export async function createNormalizedWorkerAdapters(){return {
      protocolVersion:2,capabilities:['outbox.deliver','notification.deliver','print.deliver','sop.execute'],
      preflight:async()=>({protocolVersion:2,capabilities:['outbox.deliver','notification.deliver','print.deliver','sop.execute']}),
      outbox:async()=>${receipt},notification:async()=>${receipt},print:{print:async()=>${receipt}},sop:{execute:async()=>({skipped:true})}
    }}`)
    const loaded=await loadNormalizedWorkerAdapters(path,{scope,commitSha:'audit',schemaFlavor:'normalized-core-v1'})
    await expect(loaded.outbox({} as never)).rejects.toThrow('delivery_receipt_invalid')
    await expect(loaded.notification({} as never)).rejects.toThrow('delivery_receipt_invalid')
    await expect(loaded.print.print({} as never)).rejects.toThrow('delivery_receipt_invalid')
    await expect(loaded.sop.execute({} as never)).rejects.toThrow()
  })
  it('loads and preflights an explicitly configured adapter module', async () => {
    const path = await adapterModule(`
      export async function createNormalizedWorkerAdapters(context) {
        if (!context.scope.storeId) throw new Error('scope missing')
        return {
          protocolVersion: 2,
          capabilities: ['outbox.deliver', 'notification.deliver', 'print.deliver', 'sop.execute'],
          preflight: async () => ({protocolVersion:2, capabilities:['outbox.deliver','notification.deliver','print.deliver','sop.execute']}),
          outbox: async () => ({status:'accepted',providerReference:'provider-123'}),
          notification: async () => undefined,
          print: { print: async () => undefined },
          sop: { execute: async () => ({ state: 'completed' }) }
        }
      }
    `)
    const loaded = await loadNormalizedWorkerAdapters(path, {
      scope,
      commitSha: 'abcdef1234567',
      schemaFlavor: 'normalized-core-v1',
    })
    expect(typeof loaded.outbox).toBe('function')
    await expect(loaded.outbox({} as never)).resolves.toBeUndefined()
    expect(typeof loaded.print.print).toBe('function')
  })

  it('fails closed on adapter preflight without leaking the provider error text', async () => {
    const path = await adapterModule(`
      export async function createNormalizedWorkerAdapters() {
        return {
          protocolVersion: 2,
          capabilities: ['outbox.deliver', 'notification.deliver', 'print.deliver', 'sop.execute'],
          preflight: async () => { throw new Error('provider-secret-detail') },
          outbox: async () => ({status:'accepted',providerReference:'provider-123'}),
          notification: async () => undefined,
          print: { print: async () => undefined },
          sop: { execute: async () => ({ state: 'completed' }) }
        }
      }
    `)
    await expect(loadNormalizedWorkerAdapters(path, {
      scope,
      commitSha: 'abcdef1234567',
      schemaFlavor: 'normalized-core-v1',
    })).rejects.toMatchObject({
      name: 'NormalizedWorkerAdapterConfigurationError',
      message: expect.not.stringContaining('provider-secret-detail'),
    })
  })

  it('rejects legacy modules without a versioned receipt contract', async () => {
    const path = await adapterModule(`
      export async function createNormalizedWorkerAdapters() {
        return {
          capabilities: ['outbox.deliver', 'notification.deliver', 'print.deliver', 'sop.execute'],
          preflight: async () => undefined,
          outbox: async () => undefined,
          notification: async () => undefined,
          print: { print: async () => undefined },
          sop: { execute: async () => ({ state: 'completed' }) }
        }
      }
    `)
    await expect(loadNormalizedWorkerAdapters(path, {
      scope,
      commitSha: 'abcdef1234567',
      schemaFlavor: 'normalized-core-v1',
    })).rejects.toMatchObject({
      name: 'NormalizedWorkerAdapterConfigurationError',
      message: expect.stringContaining('protocol_version_required'),
    })
  })
})

function adapters(): NormalizedWorkerAdapters {
  return {
    capabilities: NORMALIZED_EXTERNAL_ADAPTER_CAPABILITIES,
    preflight: vi.fn(async () => undefined),
    outbox: vi.fn(async () => undefined),
    notification: vi.fn(async () => undefined),
    print: { print: vi.fn(async () => undefined) },
    sop: { execute: vi.fn(async () => ({ state: 'completed' as const })) },
  }
}

function aiExecutions(): AiScheduledExecutionPort {
  return { executeClaimedScheduled: vi.fn(async () => 'succeeded') }
}

function fakeTransactions(
  respond: (sql: string) => Promise<Readonly<{ rows: Record<string, unknown>[]; rowCount: number }>>
    | Readonly<{ rows: Record<string, unknown>[]; rowCount: number }>,
): ScopedPostgresTransactionRunner {
  const client: PostgresPoolClient = {
    query: async <Row extends Record<string, unknown>>(sql: string) => {
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql.trim()) || sql.includes("set_config('app.tenant_id'")) {
        return { rows: [] as Row[], rowCount: 0 }
      }
      const result = await respond(sql)
      return { rows: result.rows as Row[], rowCount: result.rowCount }
    },
    release: vi.fn(),
  }
  return new ScopedPostgresTransactionRunner({
    connect: vi.fn(async () => client),
    end: vi.fn(async () => undefined),
  })
}

function emptyOrStoreClock(sql: string) {
  if (sql.includes("FROM (VALUES('points_accrual')")) {
    return {
      rows: ['points_accrual','points_redemption','wechat_notification'].map((capability) => ({
        capability,state:'active',control_version:0,reason:null,review_at:null,
        changed_by_employee_id:null,changed_at:null,pending_accrual_count:0,
      })),
      rowCount: 3,
    }
  }
  if (sql.includes('AS business_date') && sql.includes('FROM mbox.stores')) {
    return {
      rows: [{ business_date: '2026-08-11', timezone: 'Asia/Shanghai', cutoff: '06:00:00' }],
      rowCount: 1,
    }
  }
  return { rows: [], rowCount: 0 }
}

async function adapterModule(source: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'mbox-worker-adapter-'))
  temporaryDirectories.push(directory)
  const path = join(directory, 'adapter.mjs')
  await writeFile(path, source, 'utf8')
  return path
}
