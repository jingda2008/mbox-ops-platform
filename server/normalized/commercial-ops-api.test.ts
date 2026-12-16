import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { commercialOpsApiPlugin, type CommercialOpsApiOptions } from './commercial-ops-api.js'
import { createGroupVoucherPlatformRegistry,readGroupVoucherPrepareHandle } from './group-voucher-platforms.js'
import { StaffAccessDeniedError, type EffectiveStaffAccess } from './staff-access-repository.js'
import {voucherCodeDigest} from './commercial-ops-repository.js'
import {VoucherOperationError} from './voucher-operation-service.js'
import type { ScopedTransaction } from './transaction-runner.js'

const tenantId = randomUUID()
const storeId = randomUUID()
const employeeId = randomUUID()
const scopedEmployeeId = randomUUID()
const outsideEmployeeId = randomUUID()
const costId = randomUUID()
const voucherId = randomUUID()
const apps: FastifyInstance[] = []

afterEach(async () => Promise.all(apps.splice(0).map((app) => app.close())))

describe('commercialOpsApiPlugin', () => {
  it('requires owner and all three finance permissions before and after the daily read', async () => {
    const permissions = ['commercial.profit.view','commercial.cost.view','commercial.payroll.view']
    const access = effectiveAccess({roleCodes:['OWNER'],permissions})
    const url = '/api/commercial-ops/daily-profit?month=2026-10'
    for (const denied of [effectiveAccess({permissions}),...permissions.map(code=>({...access,permissions:permissions.filter(p=>p!==code)}))]) {
      const fixture = buildFixture({access:denied,businessDate:'2026-10-12'})
      expect((await fixture.app.inject(url)).statusCode).toBe(403)
      expect(fixture.transaction.query).not.toHaveBeenCalled()
    }
    const fixture = buildFixture({access,businessDate:'2026-10-12'})
    for (const month of ['2026-08','2026-11','2026-00','2026-9','invalid']) {
      expect((await fixture.app.inject('/api/commercial-ops/daily-profit?month='+month)).statusCode).toBe(400)
    }
    const response = await fixture.app.inject(url)
    expect(response.statusCode,response.body).toBe(200)
    expect(response.headers['cache-control']).toBe('private, no-store')
    expect(response.json().data.days).toHaveLength(12)
    expect(response.json().data.days[0].profit).toBeNull()
    expect(fixture.transactions.run).toHaveBeenCalledWith({tenantId,storeId},expect.any(Function),{readOnly:true,isolation:'repeatable-read'})
    fixture.resolve.mockResolvedValueOnce(access).mockResolvedValueOnce(effectiveAccess())
    const revoked = await fixture.app.inject(url)
    expect(revoked.statusCode).toBe(403)
    expect(revoked.body).not.toContain('salaryMonth')
  })

  it('protects menu metrics before and after reading', async () => {
    const fixture=buildFixture()
    const url='/api/commercial-ops/menu-insights'
    expect((await fixture.app.inject(url)).json()).toEqual({data:{firstDay:null,rows:[],items:[],shortcuts:[]}})
    expect(fixture.assertPermission).toHaveBeenCalledWith(employeeId,'commercial.profit.view')
    fixture.assertPermission.mockResolvedValueOnce(effectiveAccess()).mockRejectedValueOnce(new StaffAccessDeniedError('revoked'))
    expect((await fixture.app.inject(url)).statusCode).toBe(403)
    expect((await buildFixture({denyPermission:true}).app.inject(url)).statusCode).toBe(403)
  })

  it('withholds cost sources when their separate permission is revoked while the report is loading', async () => {
    const access = effectiveAccess()
    const fixture = buildFixture({ access })
    fixture.getProfitReport.mockImplementation(async () => {
      access.permissions = access.permissions.filter(permission => permission !== 'commercial.cost.view')
      return { currentBusinessDate: '2026-08-11', range: { startDate: '2026-08-01', endDate: '2026-08-11' },
        sources: { rows: [{ publicId: 'protected-cost-source' }] } }
    })
    const response = await fixture.app.inject('/api/commercial-ops/profit?sourceKind=cost')
    expect(response.statusCode, response.body).toBe(403)
    expect(response.body).not.toContain('protected-cost-source')
    expect(fixture.assertPermission).toHaveBeenCalledWith(employeeId, 'commercial.cost.view')
  })

  it('keeps cost details separately authorized and reports actor-specific print eligibility', async () => {
    const fixture=buildFixture()
    fixture.getProfitReport.mockResolvedValue({currentBusinessDate:'2026-08-11',range:{startDate:'2026-08-01',endDate:'2026-08-11'}})
    const response=await fixture.app.inject('/api/commercial-ops/profit?period=month&anchor=2026-08-11&sourceKind=cost&sourcePage=2')
    expect(response.statusCode,response.body).toBe(200)
    expect(fixture.assertPermission).toHaveBeenCalledWith(employeeId,'commercial.cost.view')
    expect(fixture.getProfitReport).toHaveBeenCalledWith({tenantId,storeId},'month','2026-08-11',{
      kind:'cost',category:undefined,page:2,includeCostDetails:true,
    })
    expect(response.json().data.printAccess).toEqual({allowed:false,reason:'当前账号无经营报表打印权限'})
    expect((await fixture.app.inject('/api/commercial-ops/profit?sourcePage=-1')).statusCode).toBe(400)
  })

  it('does not let the caller grant cost detail or bypass the existing print history boundary', async () => {
    const fixture=buildFixture({access:effectiveAccess({permissions:['commercial.profit.view','order.bill.print']})})
    fixture.getProfitReport.mockResolvedValue({currentBusinessDate:'2026-08-11',range:{startDate:'2026-08-01',endDate:'2026-08-11'}})
    const result=await fixture.app.inject('/api/commercial-ops/profit?includeCostDetails=true')
    expect(result.statusCode,result.body).toBe(200)
    expect(fixture.getProfitReport.mock.calls[0]?.[3]).toMatchObject({includeCostDetails:false})
    expect(result.json().data.printAccess).toEqual({allowed:false,reason:'所选期间超出当前账号可打印的历史范围'})
  })

  it('checks live database permission and never returns source, supplier or payroll snapshots', async () => {
    const fixture = buildFixture()
    const response = await fixture.app.inject({
      method: 'POST', url: '/api/commercial-ops/costs',
      headers: { 'idempotency-key': 'commercial-cost-api-0001' },
      payload: {
        category: 'personnel', recognitionState: 'actual', allocationPeriod: 'month',
        serviceStartDate: '2026-08-01', serviceEndDate: '2026-08-31', cashPaidOn: '2026-08-31',
        netAmountMinor: 30_000, taxAmountMinor: 0, currency: 'CNY', sourceType: 'payroll',
        employeeId: scopedEmployeeId,
        sourceSnapshot: { salaryAccount: 'private-account', supplierPhone: '13800000000' },
      },
    })
    expect(response.statusCode).toBe(201)
    expect(fixture.assertPermission).toHaveBeenCalledWith(employeeId, 'commercial.cost.manage')
    expect(JSON.stringify(response.json())).not.toMatch(/salaryAccount|supplierPhone|13800000000|sourceSnapshot/)
    expect(JSON.stringify(fixture.outcomes)).not.toMatch(/salaryAccount|supplierPhone|13800000000/)
  })

  it('hashes the voucher in the idempotency fingerprint and emits only a mask', async () => {
    const fixture = buildFixture()
    const rawCode = 'MT-SECRET-778899'
    const response = await fixture.app.inject({
      method: 'POST', url: '/api/commercial-ops/vouchers/redeem',
      headers: { 'idempotency-key': 'commercial-voucher-api-0001' },
      payload: {
        platform: '美团', campaignName: '双人组合', voucherCode: rawCode,
        faceValueMinor: 20_000, settlementAmountMinor: 18_800, currency: 'CNY',
      },
    })
    expect(response.statusCode).toBe(201)
    expect(JSON.stringify(fixture.commands)).not.toContain(rawCode)
    expect(JSON.stringify(fixture.outcomes)).not.toContain(rawCode)
    expect(response.json()).toMatchObject({ data: { voucherCodeMasked: 'MT********99' } })
  })

  it('prepares then consumes a simulated platform voucher and never returns the raw code', async () => {
    const fixture = buildFixture({ voucherVerification: simulationVerification() })
    const prepared = await fixture.app.inject({
      method: 'POST', url: '/api/commercial-ops/vouchers/prepare',
      payload: { platform: 'meituan', voucherCode: 'MT-OK-778899' },
    })
    expect(prepared.statusCode).toBe(200)
    expect(JSON.stringify(prepared.json())).not.toContain('MT-OK-778899')
    expect(prepared.json()).toMatchObject({
      data: { platform: 'meituan', platformLabel: '美团', campaignName: '美团门店团购券' },
    })
    const handle = prepared.json().data.prepareHandle as string
    expect(handle.length).toBeGreaterThan(16)

    const redeemed = await fixture.app.inject({
      method: 'POST', url: '/api/commercial-ops/vouchers/redeem',
      headers: { 'idempotency-key': 'commercial-voucher-api-0002' },
      payload: { platform: 'meituan', voucherCode: 'MT-OK-778899', prepareHandle: handle },
    })
    expect(redeemed.statusCode).toBe(201)
    expect(JSON.stringify(redeemed.json())).not.toContain('MT-OK-778899')
    expect(redeemed.json()).toMatchObject({
      data: { platform: '美团', platformCode: 'meituan', voucherCodeMasked: 'MT********99' },
    })
    expect(fixture.recordAttempt).toHaveBeenCalled()
  })

  it('does not consume a prepared voucher after live redemption permission is revoked', async () => {
    const verification = simulationVerification()
    const consume = vi.spyOn(verification.registry.adapter('meituan'), 'consume')
    const fixture = buildFixture({ voucherVerification: verification })
    const prepared = await fixture.app.inject({
      method: 'POST', url: '/api/commercial-ops/vouchers/prepare',
      payload: { platform: 'meituan', voucherCode: 'MT-OK-778899' },
    })
    expect(prepared.statusCode).toBe(200)
    fixture.assertPermission.mockRejectedValue(new StaffAccessDeniedError('revoked'))
    const redeemed = await fixture.app.inject({
      method: 'POST', url: '/api/commercial-ops/vouchers/redeem',
      headers: { 'idempotency-key': 'commercial-voucher-revoked-0001' },
      payload: {
        platform: 'meituan', voucherCode: 'MT-OK-778899',
        prepareHandle: prepared.json().data.prepareHandle,
      },
    })
    expect(redeemed.statusCode).toBe(403)
    expect(consume).not.toHaveBeenCalled()
    expect(fixture.commands).toHaveLength(0)
  })

  it('rejects already used, missing and mismatched prepare handles before consuming', async () => {
    const fixture = buildFixture({ voucherVerification: simulationVerification() })
    const used = await fixture.app.inject({
      method: 'POST', url: '/api/commercial-ops/vouchers/prepare',
      payload: { platform: 'dianping', voucherCode: 'USED-123456' },
    })
    expect(used.statusCode).toBe(409)
    expect(used.json()).toMatchObject({ error: { code: 'VOUCHER_ALREADY_USED' } })

    const missing = await fixture.app.inject({
      method: 'POST', url: '/api/commercial-ops/vouchers/prepare',
      payload: { platform: 'douyin', voucherCode: 'MISS-000001' },
    })
    expect(missing.statusCode).toBe(400)
    expect(missing.json()).toMatchObject({ error: { code: 'VOUCHER_NOT_FOUND' } })

    const prepared = await fixture.app.inject({
      method: 'POST', url: '/api/commercial-ops/vouchers/prepare',
      payload: { platform: 'kuaishou', voucherCode: 'KS-OK-123456' },
    })
    const mismatched = await fixture.app.inject({
      method: 'POST', url: '/api/commercial-ops/vouchers/redeem',
      headers: { 'idempotency-key': 'commercial-voucher-api-0003' },
      payload: {
        platform: 'kuaishou', voucherCode: 'OTHER-CODE-99',
        prepareHandle: prepared.json().data.prepareHandle,
      },
    })
    expect(mismatched.statusCode).toBe(400)
    expect(mismatched.json().error.message).toMatch(/券码与查询结果不一致/)
  })

  it('lists only the four platforms and refuses prepare when verification is not wired', async () => {
    const listed = await buildFixture({ voucherVerification: simulationVerification() }).app.inject({
      method: 'GET', url: '/api/commercial-ops/vouchers/platforms',
    })
    expect(listed.json().data).toEqual([
      expect.objectContaining({ code: 'dianping', label: '大众点评', enabled: true, mode: 'test' }),
      expect.objectContaining({ code: 'meituan', label: '美团', enabled: true, mode: 'test' }),
      expect.objectContaining({ code: 'douyin', label: '抖音', enabled: true, mode: 'test' }),
      expect.objectContaining({ code: 'kuaishou', label: '快手', enabled: true, mode: 'test' }),
    ])
    const disabled = await buildFixture().app.inject({
      method: 'POST', url: '/api/commercial-ops/vouchers/prepare',
      payload: { platform: 'meituan', voucherCode: 'MT-OK-778899' },
    })
    expect(disabled.statusCode).toBe(503)
    expect(disabled.json()).toMatchObject({ error: { code: 'VOUCHER_UNAVAILABLE' } })
  })

  it('limits employee statistics to live own/data-scope access and removes internal employee ids', async () => {
    const fixture = buildFixture({
      access: effectiveAccess({
        permissions: ['commercial.sales.view'],
        dataScopes: [{ key: 'commercial.employee_ids', effect: 'include', value: [scopedEmployeeId] }],
      }),
    })
    const response = await fixture.app.inject({
      method: 'GET',
      url: `/api/commercial-ops/employee-sales?startDate=2026-08-01&endDate=2026-08-31&employeeId=${scopedEmployeeId}`,
    })
    expect(response.statusCode).toBe(200)
    expect(fixture.listEmployeeSales).toHaveBeenCalledWith({ tenantId, storeId }, expect.objectContaining({
      employeeIds: [scopedEmployeeId],
    }))
    expect(JSON.stringify(response.json())).not.toContain(scopedEmployeeId)

    const denied = await fixture.app.inject({
      method: 'GET',
      url: `/api/commercial-ops/employee-sales?startDate=2026-08-01&endDate=2026-08-31&employeeId=${outsideEmployeeId}`,
    })
    expect(denied.statusCode).toBe(403)
  })

  it('passes the empty effective employee allowlist unchanged and rejects an explicitly excluded employee', async () => {
    const fixture = buildFixture({ access: effectiveAccess({ permissions: ['commercial.sales.view'], dataScopes: [
      { key: 'commercial.employee_ids', effect: 'include', value: [scopedEmployeeId] },
      { key: 'commercial.employee_ids', effect: 'exclude', value: [employeeId, scopedEmployeeId] },
    ] }) })
    fixture.listEmployeeSales.mockResolvedValue([])
    const path = '/api/commercial-ops/employee-sales?startDate=2026-08-01&endDate=2026-08-31'
    const response = await fixture.app.inject(path)
    expect(response.statusCode).toBe(200)
    expect(response.json().data).toEqual([])
    expect(fixture.listEmployeeSales).toHaveBeenCalledWith({ tenantId, storeId }, expect.objectContaining({ employeeIds: [] }))
    expect((await fixture.app.inject(path + '&employeeId=' + employeeId)).statusCode).toBe(403)
  })

  it('rejects a mutation when current database permission is denied even if token capabilities claim it', async () => {
    const fixture = buildFixture({ denyPermission: true })
    const response = await fixture.app.inject({
      method: 'POST', url: '/api/commercial-ops/costs',
      headers: { 'idempotency-key': 'commercial-cost-denied-0001' },
      payload: {
        category: 'rent', recognitionState: 'known', allocationPeriod: 'month',
        serviceStartDate: '2026-08-01', serviceEndDate: '2026-08-31',
        netAmountMinor: 30_000, currency: 'CNY', sourceType: 'lease',
      },
    })
    expect(response.statusCode).toBe(403)
    expect(fixture.createCost).not.toHaveBeenCalled()
  })
})

function buildFixture(overrides: {
  access?: EffectiveStaffAccess
  businessDate?: string
  denyPermission?: boolean
  voucherVerification?: CommercialOpsApiOptions['voucherVerification']
} = {}) {
  const transaction = {
    scope: { tenantId, storeId },
    query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
  } as unknown as ScopedTransaction
  const commands: unknown[] = []
  const outcomes: unknown[] = []
  const transactions = {
    run: vi.fn(async (_scope, operation) => operation(transaction)),
  } as CommercialOpsApiOptions['transactions']
  const commandExecutor = {
    execute: vi.fn(async (command, handler, beforeClaim) => {
      commands.push(command)
      await beforeClaim?.(transaction)
      const outcome = await handler(transaction)
      outcomes.push(outcome)
      return { value: outcome.result, replayed: false }
    }),
  } as CommercialOpsApiOptions['commandExecutor']
  const assertPermission = vi.fn(async () => {
    if (overrides.denyPermission) throw new StaffAccessDeniedError('denied')
    return overrides.access ?? effectiveAccess()
  })
  const resolve = vi.fn(async () => overrides.access ?? effectiveAccess())
  const createCost = vi.fn(async () => ({
    id: costId, publicId: 'cost-api-public-0001', category: 'personnel',
    recognitionState: 'actual', allocationPeriod: 'month',
    serviceStartDate: '2026-08-01', serviceEndDate: '2026-08-31', cashPaidOn: '2026-08-31',
    netAmountMinor: 30_000, taxAmountMinor: 0, grossAmountMinor: 30_000, currency: 'CNY',
    sourceType: 'payroll', purchaseReceiptLineId: null, employeeId: scopedEmployeeId,
    scheduleId: null, sourceReference: null,
    sourceSnapshot: { salaryAccount: 'private-account', supplierPhone: '13800000000' },
    correctsCostEntryId: null, correctionReason: null, recordedBusinessDate: '2026-08-11',
    recordedByEmployeeId: employeeId, recordedAt: '2026-08-11T12:00:00.000Z',
  } as const))
  const redeemVoucher = vi.fn(async (input: { platform: string; platformCode?: string | null }) => ({
    id: voucherId, publicId: 'voucher-api-public-0001', platform: input.platform,
    platformCode: input.platformCode ?? null, campaignName: '双人组合',
    voucherCodeMasked: 'MT********99', faceValueMinor: 20_000, settlementAmountMinor: 18_800,
    currency: 'CNY', orderId: null, tableSessionId: null, reconciliationEntryId: null,
    providerCertificateId: null, providerVerifyId: 'sim-verify', providerStatus: 'consumed',
    redeemedByEmployeeId: employeeId, redeemedBusinessDate: '2026-08-11',
    redeemedAt: '2026-08-11T12:00:00.000Z',
  }))
  const recordVoucherVerificationAttempt = vi.fn(async () => undefined)
  const listEmployeeSales = vi.fn(async () => [{
    employeeId: scopedEmployeeId, employeeCode: 'TOM', employeeDisplayName: 'Tom',
    productId: randomUUID(), productCode: 'BEER', productName: '啤酒', categoryCode: 'beer',
    quantity: '2.000000', salesAmountMinor: 13_600, costAmountMinor: 4_000,
    contributionProfitMinor: 9_600, refundReversalAmountMinor: 0,
    costCoverageComplete: true, currency: 'CNY',
  }])
  const getProfitReport=vi.fn()
  const queryService = {
    getProfitReport, listEmployeeSales,
    listCosts: vi.fn(async () => []), listVouchers: vi.fn(async () => []),
  } as unknown as CommercialOpsApiOptions['queryService']
  const app = Fastify()
  apps.push(app)
  app.register(commercialOpsApiPlugin, {
    prefix: '/api', transactions, commandExecutor, queryService,
    resolveContext: () => ({
      scope: { tenantId, storeId }, employeeId, businessDate: overrides.businessDate ?? '2026-08-11',
      capabilities: ['commercial.cost.manage', 'commercial.sales.view_all'],
    }),
    createStaffAccessRepository: () => ({ assertPermission, resolve } as never),
    createRepository: () => ({
      createCost, correctCost: vi.fn(), createSalesRule: vi.fn(),
      recordSaleAttribution: vi.fn(), reverseSalesForRefund: vi.fn(), redeemVoucher,
      recordVoucherVerificationAttempt,
    } as never),
    createPublicId: (kind) => `${kind}-api-generated-0001`,
    createVoucherOperationService:overrides.voucherVerification?()=>({redeem:async(context,key,input)=>{
      const handle=readGroupVoucherPrepareHandle(input.prepareHandle,overrides.voucherVerification!.signingSecret,overrides.voucherVerification!.now?.()??Date.now())
      if(handle.codeHash!==voucherCodeDigest(input.voucherCode))throw new VoucherOperationError('券码与查询结果不一致',400)
      await overrides.voucherVerification!.registry.adapter(input.platform).consume({voucherCode:input.voucherCode,prepareToken:handle.prepareToken,requestId:key})
      return {status:'recorded',result:{platform:'美团',platformCode:input.platform,voucherCodeMasked:'MT********99'},id:voucherId} as never
    }} as Pick<import('./voucher-operation-service.js').VoucherOperationService,'list'|'find'|'redeem'|'recover'|'review'|'approve'|'reject'>):undefined,
    voucherVerification: overrides.voucherVerification,
  })
  return { app, commands, outcomes, resolve, transaction, transactions, assertPermission, createCost, getProfitReport, listEmployeeSales, recordAttempt: recordVoucherVerificationAttempt }
}

function simulationVerification(): NonNullable<CommercialOpsApiOptions['voucherVerification']> {
  return {
    registry: createGroupVoucherPlatformRegistry({
      mode: 'test', timeoutMs: 8_000,
      platforms: { dianping: null, meituan: null, douyin: null, kuaishou: null },
    }, { now: () => Date.parse('2026-09-20T04:00:00.000Z') }),
    signingSecret: '0123456789abcdef0123456789abcdef',
    now: () => Date.parse('2026-09-20T04:00:00.000Z'),
  }
}

function effectiveAccess(overrides: Partial<EffectiveStaffAccess> = {}): EffectiveStaffAccess {
  return {
    employeeId, employeeCode: 'MANAGER', displayName: 'Manager', roleCodes: ['MANAGER'],
    roleNames: ['Manager'], permissions: [
      'commercial.cost.manage', 'commercial.cost.view', 'commercial.profit.view',
      'commercial.sales.view_all', 'commercial.voucher.redeem', 'commercial.voucher.view',
    ],
    deniedPermissions: [], dataScopes: [], approvalLimits: [], navigation: [],
    resolvedAt: '2026-08-11T12:00:00.000Z', ...overrides,
  }
}
