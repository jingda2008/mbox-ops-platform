import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LoyaltyAccrualRepository,
  LoyaltyInsufficientBalanceError,
  LoyaltyInsufficientEligibleLotsError,
} from './loyalty-accrual-repository.js'
import { registerManualPointsRoutes } from './manual-points-api.js'
import { ManualPointsService } from './manual-points-service.js'
import { createActivityContactProtectionKeyring } from './personal-contact-protection.js'
import { ScryptCredentialHasher } from './staff-auth-command-service.js'
import { StaffAccessRepository } from './staff-access-repository.js'
import type { ScopedPostgresTransactionRunner, ScopedTransaction } from './transaction-runner.js'

const scope = { tenantId: randomUUID(), storeId: randomUUID() }
const ownerId = randomUUID()
const cashierId = randomUUID()
const memberCustomerId = randomUUID()
const memberId = randomUUID()
const memberNo = 'MBX100001'
const phone = '13800138901'
const policyId = randomUUID()
const protection = createActivityContactProtectionKeyring(null, 'manual-points-unit-test-secret')

interface LotRow {
  id: string
  remaining_points: number
  source_type: string
  status: 'available' | 'ticket_hold' | 'consumed' | 'reversed'
  expires_at: string | null
}

function createFakeRunner(options: {
  availablePoints: number
  lots: LotRow[]
  staffRoleCodes?: Record<string, string[]>
  staffPermissions?: Record<string, string[]>
  ambiguousPhone?: boolean
  missingMember?: boolean
  injectGenericRangeError?: boolean
  pendingRequest?: {
    id: string
    membership_id: string
    customer_id: string
    member_no: string
    policy_version_id: string
    points_delta: number
    requested_by_employee_id: string
    owner_cashier_review: boolean
  }
}) {
  let availablePoints = options.availablePoints
  const lots = options.lots.map((l) => ({ ...l }))
  const insertedRequests: Array<unknown[]> = []
  const insertedDecisions: Array<unknown[]> = []
  const roleCodesByEmp = options.staffRoleCodes ?? {
    [ownerId]: ['OWNER'],
    [cashierId]: ['CASHIER'],
  }
  const permsByEmp = options.staffPermissions ?? {
    [ownerId]: ['loyalty.adjust.manual'],
    [cashierId]: ['loyalty.owner.review'],
  }
  vi.spyOn(StaffAccessRepository.prototype, 'resolve').mockImplementation(async (employeeId: string) => ({
    employeeId,
    employeeCode: employeeId,
    displayName: employeeId === ownerId ? 'Owner' : 'Cashier',
    roleCodes: roleCodesByEmp[employeeId] ?? [],
    roleNames: roleCodesByEmp[employeeId] ?? [],
    permissions: permsByEmp[employeeId] ?? [],
    deniedPermissions: [],
    dataScopes: [],
    approvalLimits: [],
    navigation: [],
    resolvedAt: new Date().toISOString(),
  }))
  const phoneHashes = new Set(protection.protectPhone('+86' + phone).matchHashes)

  const tx: ScopedTransaction = {
    scope,
    async query<T extends Record<string, unknown>>(sql: string, values: readonly unknown[] = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim()
      if (normalized.startsWith('SELECT pg_advisory_xact_lock')) {
        return { rows: [] as T[], rowCount: 0 }
      }
      if (normalized.includes('FROM mbox.employees e') && normalized.includes('WHERE e.tenant_id=$1')) {
        const empId = String(values[2])
        return {
          rows: [{
            id: empId,
            employee_code: empId,
            display_name: empId === ownerId ? 'Owner' : 'Cashier',
            status: 'active',
          }] as unknown as T[],
          rowCount: 1,
        }
      }
      if (normalized.includes('FROM mbox.employee_roles') && normalized.includes('JOIN mbox.roles')) {
        const empId = String(values[2])
        const roles = roleCodesByEmp[empId] ?? []
        return {
          rows: roles.map((code) => ({ code })) as unknown as T[],
          rowCount: roles.length,
        }
      }
      if (normalized.includes('FROM mbox.staff_permission_definitions') && normalized.includes('employee_roles')) {
        const empId = String(values[2])
        const perms = permsByEmp[empId] ?? []
        return {
          rows: perms.map((code) => ({ code })) as unknown as T[],
          rowCount: perms.length,
        }
      }
      if (normalized.includes("p.code='loyalty.owner.review'")) {
        return { rows: [{ '?column?': 1 }] as unknown as T[], rowCount: 1 }
      }
      if (normalized.includes('WITH identities AS')) {
        if (options.missingMember) return { rows: [] as T[], rowCount: 0 }
        const rawText = String(values[2])
        const hashes = (values[3] as string[]) ?? []
        const matchedByPhone = hashes.some((h) => phoneHashes.has(h))
        const matchedByNo = rawText === memberNo
        if (!matchedByPhone && !matchedByNo) return { rows: [] as T[], rowCount: 0 }
        if (matchedByPhone && options.ambiguousPhone) {
          return {
            rows: [
              { root: memberCustomerId, id: memberId, customer_id: memberCustomerId, member_no: memberNo, tail: '8901' },
              { root: randomUUID(), id: randomUUID(), customer_id: randomUUID(), member_no: 'MBX100002', tail: '8901' },
            ] as unknown as T[],
            rowCount: 2,
          }
        }
        return {
          rows: [{
            root: memberCustomerId,
            id: memberId,
            customer_id: memberCustomerId,
            member_no: memberNo,
            tail: '8901',
          }] as unknown as T[],
          rowCount: 1,
        }
      }
      if (normalized.startsWith('SELECT a.available_points FROM mbox.loyalty_accounts a')) {
        return { rows: [{ available_points: availablePoints }] as unknown as T[], rowCount: 1 }
      }
      if (normalized.includes('SELECT m.id,m.customer_id,a.available_points,a.pending_recovery_points FROM mbox.customer_memberships m')) {
        if (values[2] !== memberNo) return { rows: [] as T[], rowCount: 0 }
        return {
          rows: [{
            id: memberId,
            customer_id: memberCustomerId,
            available_points: availablePoints,
            pending_recovery_points: 0,
          }] as unknown as T[],
          rowCount: 1,
        }
      }
      if (normalized.includes('SELECT id FROM mbox.loyalty_policy_versions')) {
        return { rows: [{ id: policyId }] as unknown as T[], rowCount: 1 }
      }
      if (normalized.includes('SELECT COALESCE(SUM(remaining_points), 0)::int AS deductible_points FROM mbox.loyalty_point_lots')) {
        const occurredAt = new Date(String(values[3])).getTime()
        const includeTableTicket = values[4] === true
        const sum = lots
          .filter((l) => l.status === 'available' && l.remaining_points > 0)
          .filter((l) => includeTableTicket || l.source_type !== 'table_ticket')
          .filter((l) => l.expires_at === null || new Date(l.expires_at).getTime() > occurredAt)
          .reduce((acc, l) => acc + l.remaining_points, 0)
        return { rows: [{ deductible_points: sum }] as unknown as T[], rowCount: 1 }
      }
      if (normalized.includes('SELECT membership.id AS membership_id, account.id AS account_id')) {
        if (options.injectGenericRangeError) {
          throw new RangeError('Unexpected arithmetic overflow')
        }
        return {
          rows: [{
            membership_id: memberId,
            account_id: randomUUID(),
            available_points: availablePoints,
            pending_recovery_points: 0,
            growth_value: 0,
            policy_version_id: policyId,
            points_validity_months: 18,
          }] as unknown as T[],
          rowCount: 1,
        }
      }
      if (normalized.includes('SELECT id, remaining_points FROM mbox.loyalty_point_lots')) {
        const occurredAt = new Date(String(values[3])).getTime()
        const includeTableTicket = values[4] === true
        const eligible = lots
          .filter((l) => l.status === 'available' && l.remaining_points > 0)
          .filter((l) => includeTableTicket || l.source_type !== 'table_ticket')
          .filter((l) => l.expires_at === null || new Date(l.expires_at).getTime() > occurredAt)
          .map((l) => ({ id: l.id, remaining_points: l.remaining_points }))
        return { rows: eligible as unknown as T[], rowCount: eligible.length }
      }
      if (normalized.startsWith('UPDATE mbox.loyalty_point_lots')) {
        const lot = lots.find((l) => l.id === values[2])
        if (lot) {
          lot.remaining_points = Number(values[3])
          if (lot.remaining_points === 0) lot.status = values[4] as LotRow['status']
        }
        return { rows: [] as T[], rowCount: 1 }
      }
      if (normalized.startsWith('INSERT INTO mbox.loyalty_point_lot_movements')) {
        return { rows: [] as T[], rowCount: 1 }
      }
      if (normalized.startsWith('UPDATE mbox.loyalty_accounts')) {
        availablePoints = Number(values[3])
        return { rows: [] as T[], rowCount: 1 }
      }
      if (normalized.startsWith('UPDATE mbox.customer_memberships')) {
        return { rows: [] as T[], rowCount: 1 }
      }
      if (normalized.startsWith('INSERT INTO mbox.loyalty_point_ledger')) {
        return { rows: [{ id: randomUUID(), expires_at: null }] as unknown as T[], rowCount: 1 }
      }
      if (normalized.includes('SELECT 1 FROM mbox.loyalty_point_ledger')) {
        return { rows: [{ '?column?': 1 }] as unknown as T[], rowCount: 1 }
      }
      if (normalized.includes('FROM mbox.loyalty_manual_receipts')) {
        return { rows: [] as T[], rowCount: 0 }
      }
      if (normalized.startsWith('INSERT INTO mbox.loyalty_manual_requests')) {
        insertedRequests.push([...values])
        return { rows: [] as T[], rowCount: 1 }
      }
      if (normalized.includes('FROM mbox.loyalty_manual_requests r JOIN mbox.customer_memberships m')) {
        return {
          rows: options.pendingRequest ? [options.pendingRequest as unknown as T] : [],
          rowCount: options.pendingRequest ? 1 : 0,
        }
      }
      if (normalized.includes('FROM mbox.loyalty_manual_decisions')) {
        return { rows: [] as T[], rowCount: 0 }
      }
      if (normalized.startsWith('INSERT INTO mbox.loyalty_manual_decisions')) {
        insertedDecisions.push([...values])
        return { rows: [] as T[], rowCount: 1 }
      }
      if (normalized.startsWith('INSERT INTO mbox.audit_events') || normalized.startsWith('INSERT INTO mbox.loyalty_manual_receipts')) {
        return { rows: [] as T[], rowCount: 1 }
      }
      throw new Error('Unhandled SQL in fake runner: ' + normalized)
    },
  }

  const runner: Pick<ScopedPostgresTransactionRunner, 'run'> = {
    async run(_scope, work) {
      return work(tx)
    },
  }

  return {
    runner,
    tx,
    getAvailablePoints: () => availablePoints,
    getLots: () => lots,
    insertedRequests,
    insertedDecisions,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('ManualPointsService phone lookup, table_ticket deduction and pre-check', () => {
  const futureExpiry = new Date(Date.now() + 86400_000 * 30).toISOString()
  const pastExpiry = new Date(Date.now() - 86400_000).toISOString()

  it('exposes read-only member-lookup guarded by loyalty.adjust.manual and computes deductible points with valid table_ticket lots', async () => {
    const fake = createFakeRunner({
      availablePoints: 900,
      lots: [
        { id: randomUUID(), remaining_points: 600, source_type: 'table_ticket', status: 'available', expires_at: futureExpiry },
        { id: randomUUID(), remaining_points: 200, source_type: 'table_ticket', status: 'ticket_hold', expires_at: futureExpiry },
        { id: randomUUID(), remaining_points: 100, source_type: 'table_ticket', status: 'available', expires_at: pastExpiry },
      ],
    })
    let actor = ownerId
    const app = Fastify()
    await app.register(
      async (a) =>
        registerManualPointsRoutes(a, {
          transactions: fake.runner,
          activityContactProtection: protection,
          resolveStaffContext: () => ({ scope, employeeId: actor, actorRef: 'employee:' + actor, businessDate: '2027-01-01' }),
        }),
      { prefix: '/api' },
    )
    await app.ready()

    const byPhone = await app.inject({
      method: 'POST',
      url: '/api/staff/loyalty/manual-points/member-lookup',
      payload: { memberNo: phone },
    })
    expect(byPhone.statusCode).toBe(200)
    expect(byPhone.headers['cache-control']).toContain('no-store')
    expect(byPhone.json().data).toEqual({
      memberNo,
      phoneTail: '8901',
      availablePoints: 900,
      deductiblePoints: 600,
    })

    const byMemberNo = await app.inject({
      method: 'POST',
      url: '/api/staff/loyalty/manual-points/member-lookup',
      payload: { memberNo },
    })
    expect(byMemberNo.statusCode).toBe(200)
    expect(byMemberNo.json().data.memberNo).toBe(memberNo)

    // Cashier without loyalty.adjust.manual cannot call member-lookup
    actor = cashierId
    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/staff/loyalty/manual-points/member-lookup',
      payload: { memberNo: phone },
    })
    expect(forbidden.statusCode).toBe(403)
    await app.close()
  })

  it('rejects ambiguous and missing phone numbers with clean 409 MANUAL_POINTS_MEMBER', async () => {
    const dupFake = createFakeRunner({ availablePoints: 1000, lots: [], ambiguousPhone: true })
    const dupApp = Fastify()
    await dupApp.register(
      async (a) =>
        registerManualPointsRoutes(a, {
          transactions: dupFake.runner,
          activityContactProtection: protection,
          resolveStaffContext: () => ({ scope, employeeId: ownerId, actorRef: 'employee:' + ownerId, businessDate: '2027-01-01' }),
        }),
      { prefix: '/api' },
    )
    await dupApp.ready()

    const dupRes = await dupApp.inject({
      method: 'POST',
      url: '/api/staff/loyalty/manual-points/member-lookup',
      payload: { memberNo: phone },
    })
    expect(dupRes.statusCode).toBe(409)
    expect(dupRes.json().error).toMatchObject({
      code: 'MANUAL_POINTS_MEMBER',
      message: '号码对应多个会员，请先核实会员身份',
    })
    await dupApp.close()

    const missingFake = createFakeRunner({ availablePoints: 0, lots: [], missingMember: true })
    const missingSvc = new ManualPointsService(missingFake.runner, undefined, protection)
    await expect(
      missingSvc.lookupMember({ scope, employeeId: ownerId, actorRef: 'employee:' + ownerId, businessDate: '2027-01-01' }, phone),
    ).rejects.toMatchObject({
      code: 'MANUAL_POINTS_MEMBER',
      message: '未找到有效会员，请核对完整手机号或会员号',
    })
  })

  it('submits large (>500) deduction requests by phone and member number, and distinguishes balance vs eligible-lot shortfall', async () => {
    vi.stubEnv('MBOX_OWNER_CASHIER_REVIEW', '1')
    const fake = createFakeRunner({
      availablePoints: 900,
      lots: [
        { id: randomUUID(), remaining_points: 600, source_type: 'table_ticket', status: 'available', expires_at: futureExpiry },
        { id: randomUUID(), remaining_points: 200, source_type: 'table_ticket', status: 'ticket_hold', expires_at: futureExpiry },
        { id: randomUUID(), remaining_points: 100, source_type: 'table_ticket', status: 'available', expires_at: pastExpiry },
      ],
    })
    const svc = new ManualPointsService(fake.runner, undefined, protection)
    const ownerCtx = { scope, employeeId: ownerId, actorRef: 'employee:' + ownerId, businessDate: '2027-01-01' }

    // 1. Account balance shortfall (> 900)
    await expect(
      svc.request(ownerCtx, { memberNo: phone, pointsDelta: -950, reason: '测试余额不足预检' }, randomUUID()),
    ).rejects.toMatchObject({
      code: 'MANUAL_POINTS_BALANCE',
      message: '当前会员账户可用积分不足，未提交扣减申请',
      commitDisposition: 'not_committed',
    })

    // 2. Account balance enough (<= 900), but eligible non-held unexpired lots only 600
    await expect(
      svc.request(ownerCtx, { memberNo: phone, pointsDelta: -700, reason: '测试可扣批次不足预检' }, randomUUID()),
    ).rejects.toMatchObject({
      code: 'MANUAL_POINTS_BALANCE',
      message: '当前会员可扣减的有效积分批次不足（可能已过期或处于退票冻结中），未提交扣减申请',
      commitDisposition: 'not_committed',
    })

    // 3. Valid large (>500) deduction by phone succeeds
    const byPhone = await svc.request(ownerCtx, { memberNo: phone, pointsDelta: -600, reason: '手机号提交大额扣分' }, randomUUID())
    expect(byPhone.value).toMatchObject({ status: 'requested', pointsDelta: -600, balance: 900 })

    // 4. Valid large (>500) deduction by member number succeeds
    const byNo = await svc.request(ownerCtx, { memberNo, pointsDelta: -550, reason: '会员号提交大额扣分' }, randomUUID())
    expect(byNo.value).toMatchObject({ status: 'requested', pointsDelta: -550, balance: 900 })
    expect(fake.insertedRequests).toHaveLength(2)
  })

  it('allows direct owner deduction and cashier-approved deduction from valid table_ticket lots while keeping refund/default exclusion intact', async () => {
    const lotId = randomUUID()
    const holdLotId = randomUUID()
    const fake = createFakeRunner({
      availablePoints: 800,
      lots: [
        { id: lotId, remaining_points: 600, source_type: 'table_ticket', status: 'available', expires_at: futureExpiry },
        { id: holdLotId, remaining_points: 200, source_type: 'table_ticket', status: 'ticket_hold', expires_at: futureExpiry },
      ],
    })

    // Default adjustPoints without includeTableTicket still excludes table_ticket (keeps refund/other paths unchanged)
    const repo = new LoyaltyAccrualRepository(fake.tx)
    await expect(
      repo.adjustPoints({
        customerId: memberCustomerId,
        pointsDelta: -100,
        reason: '非手工路径不扣购票赠分',
        sourceType: 'service_recovery',
        sourceId: randomUUID(),
        employeeId: ownerId,
        idempotencyKey: randomUUID(),
        occurredAt: new Date().toISOString(),
      }),
    ).rejects.toBeInstanceOf(LoyaltyInsufficientEligibleLotsError)

    // Direct owner deduction by phone consumes valid table_ticket lot
    const hash = await new ScryptCredentialHasher().hash('0123456')
    const svc = new ManualPointsService(
      fake.runner,
      { hash, limiter: { consume: async () => {}, recordResult: async () => {} } },
      protection,
    )
    const ownerCtx = { scope, employeeId: ownerId, actorRef: 'employee:' + ownerId, businessDate: '2027-01-01' }
    const direct = await svc.deduct(
      ownerCtx,
      { memberNo: phone, pointsDelta: -50, reason: '老板手机号直接扣购票赠分' },
      randomUUID(),
      '0123456',
    )
    expect(direct.value).toMatchObject({ status: 'deducted', balance: 750, availableDelta: -50 })
    expect(fake.getLots().find((l) => l.id === lotId)?.remaining_points).toBe(550)
    expect(fake.getLots().find((l) => l.id === holdLotId)?.remaining_points).toBe(200)

    // Cashier approval of >500 request consumes remaining 550 from valid table_ticket lot
    const reqId = randomUUID()
    const approveFake = createFakeRunner({
      availablePoints: 750,
      lots: [
        { id: lotId, remaining_points: 550, source_type: 'table_ticket', status: 'available', expires_at: futureExpiry },
        { id: holdLotId, remaining_points: 200, source_type: 'table_ticket', status: 'ticket_hold', expires_at: futureExpiry },
      ],
      pendingRequest: {
        id: reqId,
        membership_id: memberId,
        customer_id: memberCustomerId,
        member_no: memberNo,
        policy_version_id: policyId,
        points_delta: -550,
        requested_by_employee_id: ownerId,
        owner_cashier_review: true,
      },
    })
    const approveSvc = new ManualPointsService(approveFake.runner, undefined, protection)
    const cashierCtx = { scope, employeeId: cashierId, actorRef: 'employee:' + cashierId, businessDate: '2027-01-01' }
    const approved = await approveSvc.decide(
      cashierCtx,
      { requestId: reqId, decision: 'approve', reason: '收银复核通过购票赠分扣减' },
      randomUUID(),
    )
    expect(approved.value).toMatchObject({ status: 'approved', balance: 200, availableDelta: -550 })
    expect(approveFake.getLots().find((l) => l.id === lotId)?.status).toBe('consumed')
    expect(approveFake.getLots().find((l) => l.id === holdLotId)?.remaining_points).toBe(200)
  })

  it('does not misclassify generic RangeError as insufficient points and separates balance vs lot errors on decision', async () => {
    const reqId = randomUUID()
    const rangeErrFake = createFakeRunner({
      availablePoints: 1000,
      lots: [],
      injectGenericRangeError: true,
      pendingRequest: {
        id: reqId,
        membership_id: memberId,
        customer_id: memberCustomerId,
        member_no: memberNo,
        policy_version_id: policyId,
        points_delta: -600,
        requested_by_employee_id: ownerId,
        owner_cashier_review: true,
      },
    })
    const svc = new ManualPointsService(rangeErrFake.runner, undefined, protection)
    const cashierCtx = { scope, employeeId: cashierId, actorRef: 'employee:' + cashierId, businessDate: '2027-01-01' }
    await expect(
      svc.decide(cashierCtx, { requestId: reqId, decision: 'approve', reason: '测试泛型异常不误报' }, randomUUID()),
    ).rejects.toThrow('Unexpected arithmetic overflow')

    // Distinct LoyaltyInsufficientBalanceError check directly
    const lowBalanceFake = createFakeRunner({ availablePoints: 100, lots: [] })
    await expect(
      new LoyaltyAccrualRepository(lowBalanceFake.tx).adjustPoints({
        customerId: memberCustomerId,
        pointsDelta: -200,
        reason: '余额不足',
        sourceType: 'manual',
        sourceId: randomUUID(),
        employeeId: ownerId,
        idempotencyKey: randomUUID(),
        occurredAt: new Date().toISOString(),
        includeTableTicket: true,
      }),
    ).rejects.toBeInstanceOf(LoyaltyInsufficientBalanceError)
  })
})
