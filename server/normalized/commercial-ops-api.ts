import { canReadDailyProfit, firstProfitMonth } from '../../src/shared/daily-profit.js'
import { readDailyProfit } from './daily-profit.js'
import { readMenuInsights } from './menu-insights.js'
import { reauthorizingCommands } from './staff-authorized-command.js'
import { orderHistoryAccess } from './order-history-access.js'
import {isStaffAuthenticationRequiredError,STAFF_AUTHENTICATION_REQUIRED_ERROR} from './staff-api-authentication.js'
import {CashHandoverService,CashHandoverError,type CashHandoverCommand} from './cash-handover-service.js'
import {VoucherOperationService,VoucherOperationError} from './voucher-operation-service.js'
import { randomUUID,createHash } from 'node:crypto'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import {
  IdempotencyConflictError,
  IdempotencyInProgressError,
  IdempotencyRecordError,
  type JsonCodec,
  type JsonObject,
  type JsonValue,
  type NormalizedCommandExecutor,
} from './command-executor.js'
import type { NormalizedOperationsRequestContext } from './normalized-operations-api.js'
import {
  CommercialIntegrityError,
  CommercialOpsRepository,
  CommercialRecordNotFoundError,
  CostAlreadyCorrectedError,
  SalesAttributionNotAllowedError,
  SalesRuleOverlapError,
  VoucherAlreadyRedeemedError,
  maskVoucher,
  voucherCodeDigest,
  type CostAllocationPeriod,
  type CostCategory,
  type CostRecognitionState,
  type CostSourceType,
  type EmployeeSalesAttributionEvent,
  type EmployeeSalesRule,
  type GroupVoucherRedemption,
  type OperatingCostEntry,
  type SalesAttributionMode,
  type WriteOperatingCostInput,
} from './commercial-ops-repository.js'
import {
  ProfitQueryService,
  type CostSummaryRow,
  type EmployeeSalesRow,
  type ProfitPeriod,
  type VoucherSummaryRow,
} from './profit-query-service.js'
import {
  StaffAccessDeniedError,
  StaffAccessRepository,
  StaffNotFoundError,
  type EffectiveStaffAccess,
} from './staff-access-repository.js'
import type {
  ScopedPostgresTransactionRunner,
  ScopedTransaction,
} from './transaction-runner.js'
import {
  GroupVoucherPlatformError,
  parseGroupVoucherPlatform,
  prepareHandleExpiryMs,
  readGroupVoucherPrepareHandle,
  signGroupVoucherPrepareHandle,
  type GroupVoucherFailureCode,
  type GroupVoucherPlatformRegistry,
} from './group-voucher-platforms.js'
import {
  groupVoucherPlatformLabel,
  type GroupVoucherPlatformCode,
} from '../../src/shared/group-voucher-contracts.js'

type CommandExecutorPort = Pick<NormalizedCommandExecutor, 'execute'>
type TransactionRunnerPort = Pick<ScopedPostgresTransactionRunner, 'run'>
type ProfitQueryPort = Pick<
  ProfitQueryService,
  'getProfitReport' | 'getSourcePage' | 'listEmployeeSales' | 'listCosts' | 'listVouchers'
>

export interface CommercialOpsApiOptions {
  transactions: TransactionRunnerPort
  commandExecutor: CommandExecutorPort
  queryService: ProfitQueryPort
  resolveContext(request: FastifyRequest): Promise<NormalizedOperationsRequestContext>
    | NormalizedOperationsRequestContext
  createRepository?(transaction: ScopedTransaction): CommercialOpsRepository
  createStaffAccessRepository?(transaction: ScopedTransaction): StaffAccessRepository
  createPublicId?(kind: 'cost' | 'sales-rule' | 'voucher'): string
  createVoucherOperationService?():Pick<VoucherOperationService,'list'|'find'|'redeem'|'recover'|'review'|'approve'|'reject'>
  voucherVerification?: {
    registry: GroupVoucherPlatformRegistry
    signingSecret: string
    now?(): number
  }
}

interface CostResult extends JsonObject {
  id: string
  publicId: string
  category: string
  recognitionState: string
  allocationPeriod: string
  serviceStartDate: string
  serviceEndDate: string
  cashPaidOn: string | null
  netAmountMinor: number
  taxAmountMinor: number
  grossAmountMinor: number
  currency: string
  sourceType: string
  displayName: string | null
  categoryDefinitionId: string | null
  costCenterId: string | null
  counterparty: string | null
  note: string | null
  correctsCostEntryId: string | null
  correctionReason: string | null
  recordedBusinessDate: string
  recordedAt: string
}

interface SalesRuleResult extends JsonObject {
  id: string
  productId: string
  attributionMode: string
  salesCreditBps: number
  costSource: string
  effectiveFrom: string
  effectiveUntil: string
  reason: string
  createdAt: string
}

interface AttributionResult extends JsonObject {
  id: string
  eventType: string
  orderItemId: string
  businessDate: string
  quantityDelta: string
  salesAmountDeltaMinor: number
  costAmountDeltaMinor: number | null
  currency: string
}

interface ReversalResult extends JsonObject {
  refundId: string
  reversals: JsonValue[]
}

interface VoucherResult extends JsonObject {
  id: string
  publicId: string
  platform: string
  platformCode: string | null
  campaignName: string
  voucherCodeMasked: string
  faceValueMinor: number
  settlementAmountMinor: number
  currency: string
  isSettled: boolean
  providerCertificateId: string | null
  providerVerifyId: string | null
  redeemedBusinessDate: string
  redeemedAt: string
}

export const commercialOpsApiPlugin: FastifyPluginAsync<CommercialOpsApiOptions> = async (
  app,
  options,
) => {
  const createRepository = options.createRepository ?? ((transaction) => new CommercialOpsRepository(transaction))
  const createAccess = options.createStaffAccessRepository ?? ((transaction) => new StaffAccessRepository(transaction))
  const createPublicId = options.createPublicId ?? defaultPublicId

  app.get('/commercial-ops/daily-profit', async (request, reply) => handleRoute(reply, async () => {
    reply.header('cache-control','private, no-store').header('vary','Cookie, Authorization')
    const context = await options.resolveContext(request)
    const authorize = async () => {
      const access = await resolveLiveAccess(options.transactions,createAccess,context)
      if (!canReadDailyProfit(access.roleCodes,access.permissions)) throw new StaffAccessDeniedError('无每日盈亏查看权限')
    }
    await authorize()
    const month = readString(readObject(request.query).month,'month',7,7)
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month<firstProfitMonth || month>context.businessDate.slice(0,7)) {
      throw new CommercialApiRequestError('月份超出每日盈亏查询范围')
    }
    const data = await options.transactions.run(context.scope,
      tx => readDailyProfit(tx,month,context.businessDate), {readOnly:true,isolation:'repeatable-read'})
    await authorize()
    return reply.send({data})
  }))

  app.get('/commercial-ops/menu-insights', async (request, reply) => handleRoute(reply, async () => {
    const context = await options.resolveContext(request)
    await assertLivePermission(options.transactions, createAccess, context, 'commercial.profit.view')
    const range = readRange(request.query, context.businessDate)
    const data = await options.transactions.run(context.scope,
      tx => readMenuInsights(tx, range.startDate, range.endDate), {readOnly:true})
    await assertLivePermission(options.transactions, createAccess, context, 'commercial.profit.view')
    return reply.header('cache-control','private, no-store').send({data})
  }))

  app.get('/commercial-ops/profit', async (request, reply) => handleRoute(reply, async () => {
    const context = await options.resolveContext(request)
    await assertLivePermission(options.transactions, createAccess, context, 'commercial.profit.view')
    const query = readObject(request.query ?? {})
    const period = readPeriod(query.period)
    const anchor = readDate(query.anchor ?? context.businessDate, 'anchor')
    const sourceKind = query.sourceKind
    if (sourceKind !== undefined && !['income','cost','receipt','refund','outstanding'].includes(String(sourceKind))) throw new TypeError('sourceKind无效')
    if (sourceKind === 'cost') await assertLivePermission(options.transactions, createAccess, context, 'commercial.cost.view')
    const sourcePage = query.sourcePage === undefined ? 0 : Number(query.sourcePage)
    if (!Number.isSafeInteger(sourcePage) || sourcePage < 0) throw new TypeError('sourcePage无效')
    if (query.sourceCategory !== undefined && (typeof query.sourceCategory !== 'string' || query.sourceCategory.length > 80)) throw new TypeError('sourceCategory无效')
    const filter = {
      kind: sourceKind as 'income'|'cost'|'receipt'|'refund'|'outstanding'|undefined,
      category: query.sourceCategory as string|undefined, page: sourcePage, includeCostDetails: sourceKind === 'cost',
    }
    const result = query.view === 'sources'
      ? { details: await options.queryService.getSourcePage(context.scope,period,anchor,filter) }
      : { report: await options.queryService.getProfitReport(context.scope,period,anchor,filter) }
    const access = await resolveLiveAccess(options.transactions, createAccess, context)
    if (!access.permissions.includes('commercial.profit.view')) throw new StaffAccessDeniedError('经营查询权限已变化，请重新核对')
    if (sourceKind === 'cost' && !access.permissions.includes('commercial.cost.view')) throw new StaffAccessDeniedError('费用明细权限已变化，请重新核对')
    if (result.details) return reply.send({data: result.details})
    const report = result.report
    const earliest = orderHistoryAccess(access.permissions, report.currentBusinessDate).earliestBusinessDate
    const reason = !access.permissions.includes('order.bill.print') ? '当前账号无经营报表打印权限'
      : earliest !== null && report.range.startDate < earliest ? '所选期间超出当前账号可打印的历史范围' : null
    return reply.send({ data: { ...report, printAccess: { allowed: reason === null, reason } } })
  }))

  app.get('/commercial-ops/costs', async (request, reply) => handleRoute(reply, async () => {
    const context = await options.resolveContext(request)
    await assertLivePermission(options.transactions, createAccess, context, 'commercial.cost.view')
    const range = readRange(request.query, context.businessDate)
    const rows = await options.queryService.listCosts(context.scope, range.startDate, range.endDate)
    return reply.send({ data: rows.map(toCostSummaryDto) })
  }))

  app.post('/commercial-ops/costs', async (request, reply) => handleRoute(reply, async () => {
    const context = await options.resolveContext(request)
    const body = readObject(request.body)
    const input = readCostInput(body, context, createPublicId('cost'))
    const idempotencyKey = readIdempotencyKey(request)
    const execution = await options.commandExecutor.execute({
      scope: context.scope,
      operationScope: 'commercial.cost.create',
      idempotencyKey,
      requestFingerprint: fingerprint({ input: { ...input, publicId: body.publicId ?? null }, actor: context.employeeId }),
      resultCodec: jsonCodec<CostResult>(),
    }, async (transaction) => {
      await createAccess(transaction).assertPermission(context.employeeId, 'commercial.cost.manage')
      await assertCostSourcePermission(createAccess(transaction), context.employeeId, input)
      const cost = await createRepository(transaction).createCost(input)
      const result = toCostResult(cost)
      return {
        result,
        auditEvents: [{
          actor: { type: 'employee', employeeId: context.employeeId },
          action: 'commercial.cost.created', objectType: 'operating_cost', objectId: cost.id,
          businessDate: context.businessDate,
          afterData: auditCost(result),
        }],
        outboxMessages: [{
          aggregateType: 'operating_cost', aggregateId: cost.id, aggregateVersion: 1,
          eventType: 'commercial.cost.created.v1', payload: auditCost(result),
        }],
      }
    }, async transaction => {
      // Returning a previous receipt still requires current write/source authority.
      const access = createAccess(transaction)
      await access.assertPermission(context.employeeId, 'commercial.cost.manage')
      await assertCostSourcePermission(access, context.employeeId, input)
    })
    return reply.code(execution.replayed ? 200 : 201).send({ data: execution.value, replayed: execution.replayed })
  }))

  app.post<{ Params: { costId: string } }>(
    '/commercial-ops/costs/:costId/corrections',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await options.resolveContext(request)
      const costId = readUuid(request.params.costId, 'costId')
      const body = readObject(request.body)
      const reason = readString(body.correctionReason, 'correctionReason', 1000, 2)
      const input = readCostInput(body, context, createPublicId('cost'))
      const idempotencyKey = readIdempotencyKey(request)
      const execution = await options.commandExecutor.execute({
        scope: context.scope, operationScope: 'commercial.cost.correct', idempotencyKey,
        requestFingerprint: fingerprint({ costId, input: { ...input, publicId: body.publicId ?? null }, reason, actor: context.employeeId }),
        resultCodec: jsonCodec<CostResult>(),
      }, async (transaction) => {
        await createAccess(transaction).assertPermission(context.employeeId, 'commercial.cost.manage')
        await assertCostSourcePermission(createAccess(transaction), context.employeeId, input)
        await assertEditableCost(transaction, costId, createAccess(transaction), context.employeeId)
        const cost = await createRepository(transaction).correctCost(costId, input, reason)
        const result = toCostResult(cost)
        return {
          result,
          auditEvents: [{
            actor: { type: 'employee', employeeId: context.employeeId },
            action: 'commercial.cost.corrected', objectType: 'operating_cost', objectId: cost.id,
            businessDate: context.businessDate, reason,
            metadata: { correctedCostEntryId: costId }, afterData: auditCost(result),
          }],
          outboxMessages: [{
            aggregateType: 'operating_cost', aggregateId: cost.id, aggregateVersion: 1,
            eventType: 'commercial.cost.corrected.v1',
            payload: { ...auditCost(result), correctedCostEntryId: costId },
          }],
        }
      }, async transaction => {
        const access = createAccess(transaction)
        await access.assertPermission(context.employeeId, 'commercial.cost.manage')
        await assertCostSourcePermission(access, context.employeeId, input)
        // The original row is append-only. Check its source without rerunning
        // the already-corrected state guard, which would break receipt recovery.
        await assertEditableCost(transaction, costId, access, context.employeeId)
      })
      return reply.code(execution.replayed ? 200 : 201).send({ data: execution.value, replayed: execution.replayed })
    }),
  )

  app.post('/commercial-ops/sales-rules', async (request, reply) => handleRoute(reply, async () => {
    const context = await options.resolveContext(request)
    const body = readObject(request.body)
    const idempotencyKey = readIdempotencyKey(request)
    const input = {
      productId: readUuid(body.productId, 'productId'),
      attributionMode: readAttributionMode(body.attributionMode),
      salesCreditBps: readInteger(body.salesCreditBps, 'salesCreditBps', 0, 10_000),
      costSource: readCostSource(body.costSource),
      effectiveFrom: readTimestamp(body.effectiveFrom, 'effectiveFrom'),
      effectiveUntil: readTimestamp(body.effectiveUntil, 'effectiveUntil'),
      ruleSnapshot: readSafeSnapshot(body.ruleSnapshot),
      reason: readString(body.reason, 'reason', 1000, 2),
      configuredByEmployeeId: context.employeeId,
    } as const
    const execution = await options.commandExecutor.execute({
      scope: context.scope, operationScope: 'commercial.sales-rule.create', idempotencyKey,
      requestFingerprint: fingerprint({ input, actor: context.employeeId }),
      resultCodec: jsonCodec<SalesRuleResult>(),
    }, async (transaction) => {
      await createAccess(transaction).assertPermission(context.employeeId, 'commercial.sales.rule.manage')
      const rule = await createRepository(transaction).createSalesRule(input)
      const result = toSalesRuleResult(rule)
      return {
        result,
        auditEvents: [{
          actor: { type: 'employee', employeeId: context.employeeId },
          action: 'commercial.sales_rule.created', objectType: 'employee_sales_rule', objectId: rule.id,
          businessDate: context.businessDate, reason: rule.reason, afterData: result,
        }],
        outboxMessages: [{
          aggregateType: 'employee_sales_rule', aggregateId: rule.id, aggregateVersion: 1,
          eventType: 'commercial.sales_rule.created.v1', payload: result,
        }],
      }
    }, async transaction => {
      await createAccess(transaction).assertPermission(context.employeeId, 'commercial.sales.rule.manage')
    })
    return reply.code(execution.replayed ? 200 : 201).send({ data: execution.value, replayed: execution.replayed })
  }))

  app.post('/commercial-ops/sales-attributions', async (request, reply) => handleRoute(reply, async () => {
    const context = await options.resolveContext(request)
    const body = readObject(request.body)
    const input = {
      orderItemId: readUuid(body.orderItemId, 'orderItemId'),
      explicitEmployeeId: body.employeeId === undefined ? null : readUuid(body.employeeId, 'employeeId'),
      recordedByEmployeeId: context.employeeId,
    }
    const idempotencyKey = readIdempotencyKey(request)
    const execution = await options.commandExecutor.execute({
      scope: context.scope, operationScope: 'commercial.sales-attribution.record', idempotencyKey,
      requestFingerprint: fingerprint({ input, actor: context.employeeId }),
      resultCodec: jsonCodec<AttributionResult>(),
    }, async (transaction) => {
      await createAccess(transaction).assertPermission(context.employeeId, 'commercial.sales.attribute')
      const event = await createRepository(transaction).recordSaleAttribution(input)
      const result = toAttributionResult(event)
      return {
        result,
        auditEvents: [{
          actor: { type: 'employee', employeeId: context.employeeId },
          action: 'commercial.sales_attribution.recorded', objectType: 'sales_attribution', objectId: event.id,
          businessDate: context.businessDate, afterData: result,
        }],
        outboxMessages: [{
          aggregateType: 'sales_attribution', aggregateId: event.id, aggregateVersion: 1,
          eventType: 'commercial.sales_attribution.recorded.v1', payload: result,
        }],
      }
    }, async transaction => {
      await createAccess(transaction).assertPermission(context.employeeId, 'commercial.sales.attribute')
    })
    return reply.code(execution.replayed ? 200 : 201).send({ data: execution.value, replayed: execution.replayed })
  }))

  app.post<{ Params: { refundId: string } }>(
    '/commercial-ops/refunds/:refundId/sales-reversal',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await options.resolveContext(request)
      const refundId = readUuid(request.params.refundId, 'refundId')
      const idempotencyKey = readIdempotencyKey(request)
      const execution = await options.commandExecutor.execute({
        scope: context.scope, operationScope: 'commercial.sales-attribution.refund-reversal', idempotencyKey,
        requestFingerprint: fingerprint({ refundId, actor: context.employeeId }),
        resultCodec: jsonCodec<ReversalResult>(),
      }, async (transaction) => {
        await createAccess(transaction).assertPermission(context.employeeId, 'commercial.sales.attribute')
        const events = await createRepository(transaction).reverseSalesForRefund(refundId, context.employeeId)
        const result: ReversalResult = {
          refundId,
          reversals: events.map((event) => toAttributionResult(event)),
        }
        return {
          result,
          auditEvents: [{
            actor: { type: 'employee', employeeId: context.employeeId },
            action: 'commercial.sales_attribution.refund_reversed', objectType: 'refund', objectId: refundId,
            businessDate: context.businessDate,
            afterData: { reversalCount: events.length },
          }],
          outboxMessages: events.map((event) => ({
            aggregateType: 'sales_attribution', aggregateId: event.id, aggregateVersion: 1,
            eventType: 'commercial.sales_attribution.refund_reversed.v1',
            payload: toAttributionResult(event),
          })),
        }
      }, async transaction => {
        await createAccess(transaction).assertPermission(context.employeeId, 'commercial.sales.attribute')
      })
      return reply.send({ data: execution.value, replayed: execution.replayed })
    }),
  )

  app.get('/commercial-ops/employee-sales', async (request, reply) => handleRoute(reply, async () => {
    const context = await options.resolveContext(request)
    const range = readRange(request.query, context.businessDate)
    const requested = readObject(request.query ?? {})
    const requestedEmployeeId = requested.employeeId === undefined
      ? undefined : readUuid(requested.employeeId, 'employeeId')
    const productId = requested.productId === undefined ? undefined : readUuid(requested.productId, 'productId')
    const access = await resolveLiveAccess(options.transactions, createAccess, context)
    const employeeIds = resolveEmployeeScope(access, context.employeeId, requestedEmployeeId)
    const rows = await options.queryService.listEmployeeSales(context.scope, {
      ...range, employeeIds, productId,
    })
    return reply.send({ data: rows.map(toEmployeeSalesDto) })
  }))

  const cashHandovers=new CashHandoverService(options.transactions,options.commandExecutor)
  const cashRoute=async(reply:FastifyReply,handler:()=>Promise<FastifyReply>)=>{try{return await handler()}catch(error){if(error instanceof CashHandoverError)return reply.code(409).send({error:{code:'CASH_HANDOVER_CHANGED',message:error.message,commitDisposition:error.notCommitted?'not_committed':undefined}});throw error}}
  app.get('/commercial-ops/cash-handovers',async(request,reply)=>handleRoute(reply,()=>cashRoute(reply,async()=>{
    return reply.send({data:await cashHandovers.view(await options.resolveContext(request)),meta:{protocol:1}})
  })))
  app.post('/commercial-ops/cash-handovers/commands',async(request,reply)=>handleRoute(reply,()=>cashRoute(reply,async()=>{
    const context=await options.resolveContext(request),body=readObject(request.body)
    const action=readString(body.action,'action',32)
    if(!['open','movement','count','withdraw','approve'].includes(action))throw new CommercialApiRequestError('现金交接操作无效')
    const input:CashHandoverCommand={action:action as CashHandoverCommand['action'],reason:readString(body.reason,'reason',500,4)}
    if(action!=='open'){input.id=readUuid(body.id,'id');input.expectedRevision=readInteger(body.expectedRevision,'expectedRevision',1)}
    if(action==='open'||action==='movement')input.amountMinor=readInteger(body.amountMinor,'amountMinor',0)
    if(action==='movement'){const direction=readString(body.direction,'direction',3);if(direction!=='in'&&direction!=='out')throw new CommercialApiRequestError('请选择实际存入或取出');input.direction=direction;input.reference=readString(body.reference,'reference',256,3)}
    if(action==='count'){const denominations=readObject(body.denominations);input.denominations={};for(const[key,value]of Object.entries(denominations))input.denominations[key]=readInteger(value,'张数',0)}
    if(action==='approve')input.reviewCountedMinor=readInteger(body.reviewCountedMinor,'reviewCountedMinor',0)
    const result=await cashHandovers.execute(context,readIdempotencyKey(request),input)
    return reply.send({data:result.value,replayed:result.replayed,meta:{protocol:1}})
  })))

  const voucherOperations = options.createVoucherOperationService?.() ?? (options.voucherVerification ? new VoucherOperationService(options.transactions,options.voucherVerification) : null)
  const operations=()=>{if(!voucherOperations)throw new VoucherOperationError('平台核销未配置',503);return voucherOperations}
  const operationRoute=async(reply:FastifyReply,handler:()=>Promise<FastifyReply>)=>{
    try {return await handler()} catch(error) {
      if(error instanceof VoucherOperationError)return reply.code(error.statusCode).send({error:{code:'VOUCHER_OPERATION_REVIEW',message:error.message,commitDisposition:error.notCommitted?'not_committed':undefined}})
      throw error
    }
  }
  app.get('/commercial-ops/vouchers/operations',async(request,reply)=>handleRoute(reply,()=>operationRoute(reply,async()=>{
    const context=await options.resolveContext(request)
    return reply.send({data:await operations().list(context),meta:{protocol:1}})
  })))
  app.get<{Params:{publicId:string}}>('/commercial-ops/vouchers/operations/by-public-id/:publicId',async(request,reply)=>handleRoute(reply,()=>operationRoute(reply,async()=>{const context=await options.resolveContext(request);return reply.send({data:await operations().find(context,readString(request.params.publicId,'publicId',128,8)),meta:{protocol:1}})})))
  app.post('/commercial-ops/vouchers/operations/redeem',async(request,reply)=>handleRoute(reply,()=>operationRoute(reply,async()=>{
    const context=await options.resolveContext(request),body=readObject(request.body)
    const input={platform:readPlatform(body.platform),voucherCode:readString(body.voucherCode,'voucherCode',256,4),prepareHandle:readString(body.prepareHandle,'prepareHandle',8192,16),publicId:readString(body.publicId,'publicId',128,8),orderId:body.orderId===undefined?null:readUuid(body.orderId,'orderId'),tableSessionId:body.tableSessionId===undefined?null:readUuid(body.tableSessionId,'tableSessionId')}
    return reply.send({data:await operations().redeem(context,readIdempotencyKey(request),input),meta:{protocol:1}})
  })))
  for(const action of ['recover','review','approve','reject'] as const)app.post<{Params:{operationId:string}}>(`/commercial-ops/vouchers/operations/:operationId/${action}`,async(request,reply)=>handleRoute(reply,()=>operationRoute(reply,async()=>{
    const context=await options.resolveContext(request),id=readUuid(request.params.operationId,'operationId'),body=readObject(request.body??{})
    readIdempotencyKey(request)
    if(action==='recover')return reply.send({data:await operations().recover(context,id),meta:{protocol:1}})
    if(action==='approve')return reply.send({data:await operations().approve(context,id,readUuid(body.reviewId,'reviewId')),meta:{protocol:1}})
    if(action==='reject')return reply.send({data:await operations().reject(context,id,readIdempotencyKey(request),readUuid(body.reviewId,'reviewId'),readString(body.reason,'reason',500,4)),meta:{protocol:1}})
    const outcome=readString(body.outcome,'outcome',32)
    if(outcome!=='consumed'&&outcome!=='not_consumed')throw new CommercialApiRequestError('请明确平台已核销或已证实未核销')
    const review={outcome,certificateId:readOptionalString(body.certificateId,'certificateId',256)??'',verifyId:readOptionalString(body.verifyId,'verifyId',256)??'',evidenceReference:readString(body.evidenceReference,'evidenceReference',500,4),reason:readString(body.reason,'reason',500,4)} as const
    return reply.send({data:await operations().review(context,id,review,readIdempotencyKey(request)),meta:{protocol:1}})
  })))

  app.get('/commercial-ops/vouchers', async (request, reply) => handleRoute(reply, async () => {
    const context = await options.resolveContext(request)
    await assertLivePermission(options.transactions, createAccess, context, 'commercial.voucher.view')
    const range = readRange(request.query, context.businessDate)
    const rows = await options.queryService.listVouchers(context.scope, range.startDate, range.endDate)
    return reply.send({ data: rows.map(toVoucherSummaryDto) })
  }))

  app.get('/commercial-ops/vouchers/platforms', async (request, reply) => handleRoute(reply, async () => {
    const context = await options.resolveContext(request)
    await assertLivePermission(options.transactions, createAccess, context, 'commercial.voucher.view')
    const status = options.voucherVerification?.registry.status() ?? [
      disabledPlatform('dianping'), disabledPlatform('meituan'),
      disabledPlatform('douyin'), disabledPlatform('kuaishou'),
    ]
    return reply.send({ data: status })
  }))

  app.post('/commercial-ops/vouchers/prepare', async (request, reply) => handleRoute(reply, async () => {
    const context = await options.resolveContext(request)
    const body = readObject(request.body)
    const platform = readPlatform(body.platform)
    const voucherCode = readString(body.voucherCode, 'voucherCode', 256, 4)
    await assertLivePermission(options.transactions, createAccess, context, 'commercial.voucher.redeem')
    const verification = requireVoucherVerification(options.voucherVerification)
    try {
      const prepared = await verification.registry.adapter(platform).prepare({ voucherCode })
      await recordAttempt(options, context, {
        platformCode: platform, action: 'prepare', outcome: 'success', voucherCode,
        campaignName: prepared.campaignName, message: '平台查询成功，待员工确认核销',
      })
      const nowMs = verification.now?.() ?? Date.now()
      const prepareHandle = signGroupVoucherPrepareHandle({
        platform, codeHash: voucherCodeDigest(voucherCode),
        prepareToken: prepared.prepareToken, campaignName: prepared.campaignName,
        faceValueMinor: prepared.faceValueMinor, settlementAmountMinor: prepared.settlementAmountMinor,
        currency: prepared.currency, certificateId: prepared.certificateId,
        expiresAtMs: prepareHandleExpiryMs(nowMs),
      }, verification.signingSecret)
      return reply.send({
        data: {
          platform: prepared.platform, platformLabel: groupVoucherPlatformLabel(prepared.platform),
          campaignName: prepared.campaignName, voucherCodeMasked: maskVoucher(voucherCode),
          faceValueMinor: prepared.faceValueMinor, settlementAmountMinor: prepared.settlementAmountMinor,
          currency: prepared.currency, quantity: prepared.quantity,
          statusLabel: prepared.statusLabel, expiresAt: prepared.expiresAt, prepareHandle,
        },
      })
    } catch (error) {
      await recordAttempt(options, context, {
        platformCode: platform, action: 'prepare',
        outcome: attemptOutcome(error), voucherCode, message: attemptMessage(error),
        providerCode: error instanceof GroupVoucherPlatformError ? error.code : null,
      })
      throw error
    }
  }))

  app.post('/commercial-ops/vouchers/redeem', async (request, reply) => handleRoute(reply, async () => {
    const context = await options.resolveContext(request)
    // Provider consumption is irreversible; check current access before any external call.
    await assertLivePermission(options.transactions, createAccess, context, 'commercial.voucher.redeem')
    const body = readObject(request.body)
    const voucherCode = readString(body.voucherCode, 'voucherCode', 256, 4)
    const verification = options.voucherVerification
    if(verification){
      const key=readIdempotencyKey(request),handle=readString(body.prepareHandle,'prepareHandle',8192,16)
      const platform=body.platform===undefined?readGroupVoucherPrepareHandle(handle,verification.signingSecret,verification.now?.()??Date.now()).platform:readPlatform(body.platform)
      if(body.reconciliationEntryId!==undefined)throw new CommercialApiRequestError('平台核销与到账结算分别核对，不能在消耗券时直接登记结算款')
      return operationRoute(reply,async()=>{
        const op=await operations().redeem(context,key,{platform,voucherCode,prepareHandle:handle,
          publicId:readOptionalString(body.publicId,'publicId',128,8)??'voucher-'+createHash('sha256').update(context.scope.tenantId+':'+context.scope.storeId+':'+key).digest('hex').slice(0,40),
          orderId:body.orderId===undefined?null:readUuid(body.orderId,'orderId'),tableSessionId:body.tableSessionId===undefined?null:readUuid(body.tableSessionId,'tableSessionId')})
        if(op.status==='recorded'&&op.result)return reply.code(201).send({data:op.result,replayed:false})
        return reply.code(409).send({error:{code:'VOUCHER_OPERATION_PENDING',message:'原券核销结果待核对，请在原核销事项恢复，不要重新消耗。'},operationId:op.id})
      })
    }
    let platformCode: GroupVoucherPlatformCode | null = body.platform === undefined
      ? null : parseGroupVoucherPlatform(readString(body.platform, 'platform', 64))
    let campaignName = readOptionalString(body.campaignName, 'campaignName', 128)
    let faceValueMinor = body.faceValueMinor === undefined ? 0 : readInteger(body.faceValueMinor, 'faceValueMinor', 0)
    let settlementAmountMinor = body.settlementAmountMinor === undefined
      ? 0 : readInteger(body.settlementAmountMinor, 'settlementAmountMinor', 0)
    let currency = body.currency === undefined ? 'CNY' : readCurrency(body.currency)
    let providerCertificateId: string | null = null
    if (platformCode === null) throw new CommercialApiRequestError('platform is invalid')
    const platformLabel = groupVoucherPlatformLabel(platformCode)
    const input = {
      publicId: readOptionalString(body.publicId, 'publicId', 128, 8) ?? createPublicId('voucher'),
      platform: platformLabel,
      platformCode,
      campaignName: campaignName ?? platformLabel,
      voucherCode,
      faceValueMinor,
      settlementAmountMinor,
      currency,
      orderId: body.orderId === undefined ? null : readUuid(body.orderId, 'orderId'),
      tableSessionId: body.tableSessionId === undefined ? null : readUuid(body.tableSessionId, 'tableSessionId'),
      reconciliationEntryId: body.reconciliationEntryId === undefined
        ? null : readUuid(body.reconciliationEntryId, 'reconciliationEntryId'),
      providerCertificateId,
      providerVerifyId: null as string | null,
      providerStatus: 'consumed' as const,
      redeemedByEmployeeId: context.employeeId,
      redeemedBusinessDate: context.businessDate,
    }
    const voucherHash = voucherCodeDigest(voucherCode)
    const idempotencyKey = readIdempotencyKey(request)
    const execution = await reauthorizingCommands(options.commandExecutor).execute({
      scope: context.scope, operationScope: 'commercial.voucher.redeem', idempotencyKey,
      requestFingerprint: fingerprint({
        ...input, publicId: body.publicId ?? null, voucherCode: voucherHash, actor: context.employeeId,
      }),
      resultCodec: jsonCodec<VoucherResult>(),
    }, async (transaction) => {
      await createAccess(transaction).assertPermission(context.employeeId, 'commercial.voucher.redeem')
      const voucher = await createRepository(transaction).redeemVoucher(input)
      const result = toVoucherResult(voucher)
      return {
        result,
        auditEvents: [{
          actor: { type: 'employee', employeeId: context.employeeId },
          action: 'commercial.voucher.redeemed', objectType: 'group_voucher', objectId: voucher.id,
          businessDate: context.businessDate,
          afterData: { ...result, voucherCodeHashPrefix: voucherHash.slice(0, 12) },
        }],
        outboxMessages: [{
          aggregateType: 'group_voucher', aggregateId: voucher.id, aggregateVersion: 1,
          eventType: 'commercial.voucher.redeemed.v1', payload: result,
        }],
      }
    }, async transaction => {
      await createAccess(transaction).assertPermission(context.employeeId, 'commercial.voucher.redeem')
    })
    return reply.code(execution.replayed ? 200 : 201).send({ data: execution.value, replayed: execution.replayed })
  }))
}

async function assertLivePermission(
  transactions: TransactionRunnerPort,
  createAccess: (transaction: ScopedTransaction) => StaffAccessRepository,
  context: NormalizedOperationsRequestContext,
  permission: string,
): Promise<void> {
  await transactions.run(context.scope, async (transaction) => {
    await createAccess(transaction).assertPermission(context.employeeId, permission)
  }, { readOnly: true })
}

async function resolveLiveAccess(
  transactions: TransactionRunnerPort,
  createAccess: (transaction: ScopedTransaction) => StaffAccessRepository,
  context: NormalizedOperationsRequestContext,
): Promise<EffectiveStaffAccess> {
  return transactions.run(context.scope, async (transaction) => createAccess(transaction).resolve(context.employeeId), {
    readOnly: true,
  })
}

function resolveEmployeeScope(
  access: EffectiveStaffAccess,
  actorEmployeeId: string,
  requestedEmployeeId?: string,
): string[] | undefined {
  if (access.permissions.includes('commercial.sales.view_all')) {
    return requestedEmployeeId ? [requestedEmployeeId] : undefined
  }
  if (!access.permissions.includes('commercial.sales.view')) throw new StaffAccessDeniedError('Employee sales permission is required')
  const included = new Set<string>([actorEmployeeId])
  const excluded = new Set<string>()
  for (const scope of access.dataScopes.filter((value) => value.key === 'commercial.employee_ids')) {
    const ids = readScopeIds(scope.value)
    for (const id of ids) (scope.effect === 'include' ? included : excluded).add(id)
  }
  for (const id of excluded) included.delete(id)
  if (requestedEmployeeId) {
    if (!included.has(requestedEmployeeId)) throw new StaffAccessDeniedError('Employee is outside the current data scope')
    return [requestedEmployeeId]
  }
  return [...included].toSorted()
}

function readScopeIds(value: JsonValue): string[] {
  if (typeof value === 'string') return isUuid(value) ? [value] : []
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string' && isUuid(item))
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const ids = value.employeeIds
    return Array.isArray(ids) ? ids.filter((item): item is string => typeof item === 'string' && isUuid(item)) : []
  }
  return []
}

// New clients record one amount. Legacy split fields remain readable for installed clients.
export function readRecordedAmount(body: Record<string, unknown>): { netAmountMinor: number; taxAmountMinor: number } {
  if (body.amountMinor !== undefined) {
    const amount = readInteger(body.amountMinor, 'amountMinor', 0);
    if (body.netAmountMinor !== undefined || body.taxAmountMinor !== undefined) {
      throw new CommercialApiRequestError('金额不能同时使用新旧字段');
    }
    return { netAmountMinor: amount, taxAmountMinor: 0 };
  }
  return {
    netAmountMinor: readInteger(body.netAmountMinor, 'netAmountMinor', 0),
    taxAmountMinor: body.taxAmountMinor === undefined ? 0 : readInteger(body.taxAmountMinor, 'taxAmountMinor', 0),
  };
}

export async function assertCostSourcePermission(access: Pick<StaffAccessRepository, 'assertPermission'>, employeeId: string, source: { sourceType: string; category: string }, requiredPermissions?: Set<string>): Promise<void> {
  const permissions = [
    ...(source.sourceType === 'payroll' || source.category === 'personnel' ? ['commercial.payroll.manage'] : []),
    ...(source.sourceType === 'inventory_purchase' || source.category === 'beverage_purchase' ? ['inventory.receive'] : []),
  ];
  for (const permission of permissions) {
    await access.assertPermission(employeeId, permission);
    requiredPermissions?.add(permission);
  }
}

export async function assertEditableCost(transaction: ScopedTransaction, costId: string, access: Pick<StaffAccessRepository, 'assertPermission'>, employeeId: string): Promise<void> {
  const current = await transaction.query<{ source_type: string; category: string }>(
    'SELECT source_type,category FROM mbox.operating_cost_entries WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid',
    [transaction.scope.tenantId, transaction.scope.storeId, costId],
  );
  for (const row of current.rows) await assertCostSourcePermission(access, employeeId, { sourceType: row.source_type, category: row.category });
}

export function readCostInput(
  body: Record<string, unknown>,
  context: NormalizedOperationsRequestContext,
  defaultPublicIdValue: string,
): WriteOperatingCostInput {
  return {
    publicId: readOptionalString(body.publicId, 'publicId', 128, 8) ?? defaultPublicIdValue,
    category: readEnum(body.category, COST_CATEGORIES, 'category'),
    recognitionState: readEnum(body.recognitionState, RECOGNITION_STATES, 'recognitionState'),
    allocationPeriod: readEnum(body.allocationPeriod, ALLOCATION_PERIODS, 'allocationPeriod'),
    serviceStartDate: readDate(body.serviceStartDate, 'serviceStartDate'),
    serviceEndDate: readDate(body.serviceEndDate, 'serviceEndDate'),
    cashPaidOn: body.cashPaidOn === undefined || body.cashPaidOn === null
      ? null : readDate(body.cashPaidOn, 'cashPaidOn'),
    ...readRecordedAmount(body),
    currency: readCurrency(body.currency),
    sourceType: readEnum(body.sourceType, SOURCE_TYPES, 'sourceType'),
    displayName: readOptionalString(body.displayName, 'displayName', 128),
    categoryDefinitionId: body.categoryDefinitionId === undefined || body.categoryDefinitionId === null
      ? null : readUuid(body.categoryDefinitionId, 'categoryDefinitionId'),
    costCenterId: body.costCenterId === undefined || body.costCenterId === null
      ? null : readUuid(body.costCenterId, 'costCenterId'),
    counterparty: readOptionalString(body.counterparty, 'counterparty', 128),
    note: readOptionalString(body.note, 'note', 1000),
    purchaseReceiptLineId: body.purchaseReceiptLineId === undefined
      ? null : readUuid(body.purchaseReceiptLineId, 'purchaseReceiptLineId'),
    employeeId: body.employeeId === undefined ? null : readUuid(body.employeeId, 'employeeId'),
    scheduleId: body.scheduleId === undefined ? null : readUuid(body.scheduleId, 'scheduleId'),
    sourceReference: readOptionalString(body.sourceReference, 'sourceReference', 256),
    sourceSnapshot: readSafeSnapshot(body.sourceSnapshot),
    recordedBusinessDate: context.businessDate,
    recordedByEmployeeId: context.employeeId,
  }
}

function readSafeSnapshot(value: unknown): JsonObject {
  if (value === undefined) return {}
  const snapshot = readObject(value)
  const serialized = JSON.stringify(snapshot)
  if (serialized.length > 16_384) throw new CommercialApiRequestError('snapshot is too large')
  return JSON.parse(serialized) as JsonObject
}

export function toCostResult(cost: OperatingCostEntry): CostResult {
  return {
    id: cost.id, publicId: cost.publicId, category: cost.category,
    recognitionState: cost.recognitionState, allocationPeriod: cost.allocationPeriod,
    serviceStartDate: cost.serviceStartDate, serviceEndDate: cost.serviceEndDate,
    cashPaidOn: cost.cashPaidOn, netAmountMinor: cost.netAmountMinor,
    taxAmountMinor: cost.taxAmountMinor, grossAmountMinor: cost.grossAmountMinor,
    currency: cost.currency, sourceType: cost.sourceType,
    displayName: cost.displayName, categoryDefinitionId: cost.categoryDefinitionId,
    costCenterId: cost.costCenterId, counterparty: cost.counterparty, note: cost.note,
    correctsCostEntryId: cost.correctsCostEntryId,
    correctionReason: cost.correctionReason, recordedBusinessDate: cost.recordedBusinessDate,
    recordedAt: cost.recordedAt,
  }
}

function auditCost(value: CostResult): JsonObject {
  return {
    category: value.category, recognitionState: value.recognitionState,
    allocationPeriod: value.allocationPeriod, serviceStartDate: value.serviceStartDate,
    serviceEndDate: value.serviceEndDate, cashPaidOn: value.cashPaidOn,
    netAmountMinor: value.netAmountMinor, taxAmountMinor: value.taxAmountMinor,
    grossAmountMinor: value.grossAmountMinor, currency: value.currency,
    sourceType: value.sourceType,
    displayName: value.displayName, categoryDefinitionId: value.categoryDefinitionId,
    costCenterId: value.costCenterId,
  }
}

function toSalesRuleResult(rule: EmployeeSalesRule): SalesRuleResult {
  return {
    id: rule.id, productId: rule.productId, attributionMode: rule.attributionMode,
    salesCreditBps: rule.salesCreditBps, costSource: rule.costSource,
    effectiveFrom: rule.effectiveFrom, effectiveUntil: rule.effectiveUntil,
    reason: rule.reason, createdAt: rule.createdAt,
  }
}

function toAttributionResult(event: EmployeeSalesAttributionEvent): AttributionResult {
  return {
    id: event.id, eventType: event.eventType, orderItemId: event.orderItemId,
    businessDate: event.businessDate,
    quantityDelta: event.quantityDelta, salesAmountDeltaMinor: event.salesAmountDeltaMinor,
    costAmountDeltaMinor: event.costAmountDeltaMinor, currency: event.currency,
  }
}

function toVoucherResult(value: GroupVoucherRedemption): VoucherResult {
  return {
    id: value.id, publicId: value.publicId, platform: value.platform,
    platformCode: value.platformCode ?? null, campaignName: value.campaignName,
    voucherCodeMasked: value.voucherCodeMasked,
    faceValueMinor: value.faceValueMinor, settlementAmountMinor: value.settlementAmountMinor,
    currency: value.currency, isSettled: value.reconciliationEntryId !== null,
    providerCertificateId: value.providerCertificateId ?? null,
    providerVerifyId: value.providerVerifyId ?? null,
    redeemedBusinessDate: value.redeemedBusinessDate, redeemedAt: value.redeemedAt,
  }
}

function toCostSummaryDto(value: CostSummaryRow) { return value }
function toVoucherSummaryDto(value: VoucherSummaryRow) { return value }
function toEmployeeSalesDto(value: EmployeeSalesRow) {
  return {
    employeeCode: value.employeeCode, employeeDisplayName: value.employeeDisplayName,
    productCode: value.productCode, productName: value.productName,
    categoryCode: value.categoryCode, quantity: value.quantity,
    salesAmountMinor: value.salesAmountMinor, costAmountMinor: value.costAmountMinor,
    contributionProfitMinor: value.contributionProfitMinor,
    refundReversalAmountMinor: value.refundReversalAmountMinor,
    costCoverageComplete: value.costCoverageComplete, currency: value.currency,
  }
}

function readPlatform(value: unknown): GroupVoucherPlatformCode {
  const parsed = parseGroupVoucherPlatform(readString(value, 'platform', 64))
  if (parsed === null) throw new CommercialApiRequestError('platform is invalid')
  return parsed
}

function disabledPlatform(code: GroupVoucherPlatformCode) {
  return { code, label: groupVoucherPlatformLabel(code), enabled: false, mode: 'disabled' as const }
}

function requireVoucherVerification(
  value: CommercialOpsApiOptions['voucherVerification'],
): NonNullable<CommercialOpsApiOptions['voucherVerification']> {
  if (!value) {
    throw new GroupVoucherPlatformError('团购核销未启用，请在运行配置中设置 MBOX_VOUCHER_MODE', 'unavailable')
  }
  return value
}

async function recordAttempt(
  options: CommercialOpsApiOptions,
  context: NormalizedOperationsRequestContext,
  input: {
    platformCode: GroupVoucherPlatformCode
    action: 'prepare' | 'consume'
    outcome: GroupVoucherFailureCode | 'success'
    voucherCode: string
    campaignName?: string | null
    providerCode?: string | null
    message: string
  },
): Promise<void> {
  const createRepository = options.createRepository ?? ((transaction) => new CommercialOpsRepository(transaction))
  try {
    await options.transactions.run(context.scope, async (transaction) => {
      const repository = createRepository(transaction)
      if (typeof repository.recordVoucherVerificationAttempt !== 'function') return
      await repository.recordVoucherVerificationAttempt({
        platformCode: input.platformCode, action: input.action,
        outcome: input.outcome === 'success' ? 'success' : input.outcome,
        voucherCode: input.voucherCode, campaignName: input.campaignName ?? null,
        providerCode: input.providerCode ?? null, message: input.message,
        employeeId: context.employeeId,
      })
    })
  } catch {
    // Diagnostic history must not hide a completed or failed platform outcome.
  }
}

function attemptOutcome(error: unknown): GroupVoucherFailureCode {
  return error instanceof GroupVoucherPlatformError ? error.code : 'unavailable'
}

function attemptMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 240) : '核销未完成'
}

function readRange(value: unknown, fallbackDate: string) {
  const query = readObject(value ?? {})
  const startDate = readDate(query.startDate ?? fallbackDate, 'startDate')
  const endDate = readDate(query.endDate ?? fallbackDate, 'endDate')
  if (endDate < startDate) throw new CommercialApiRequestError('date range is invalid')
  return { startDate, endDate }
}

function readObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CommercialApiRequestError('request object is invalid')
  }
  return value as Record<string, unknown>
}

function readString(value: unknown, label: string, max: number, min = 1): string {
  if (typeof value !== 'string') throw new CommercialApiRequestError(`${label} is invalid`)
  const normalized = value.trim()
  if (normalized.length < min || normalized.length > max) throw new CommercialApiRequestError(`${label} is invalid`)
  return normalized
}

function readOptionalString(value: unknown, label: string, max: number, min = 1): string | null {
  if (value === undefined || value === null || value === '') return null
  return readString(value, label, max, min)
}

function readInteger(value: unknown, label: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || Number(value) < min || Number(value) > max) {
    throw new CommercialApiRequestError(`${label} must be an integer between ${min} and ${max}`)
  }
  return Number(value)
}

function readUuid(value: unknown, label: string): string {
  const id = readString(value, label, 36, 36)
  if (!isUuid(id)) throw new CommercialApiRequestError(`${label} is invalid`)
  return id
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function readDate(value: unknown, label: string): string {
  const date = readString(value, label, 10, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new CommercialApiRequestError(`${label} must use YYYY-MM-DD`)
  }
  return date
}

function readTimestamp(value: unknown, label: string): string {
  const timestamp = readString(value, label, 64, 10)
  if (Number.isNaN(Date.parse(timestamp))) throw new CommercialApiRequestError(`${label} is invalid`)
  return new Date(timestamp).toISOString()
}

function readCurrency(value: unknown): string {
  const currency = readString(value, 'currency', 3, 3)
  if (!/^[A-Z]{3}$/.test(currency)) throw new CommercialApiRequestError('currency is invalid')
  return currency
}

function readPeriod(value: unknown): ProfitPeriod {
  return readEnum(value ?? 'day', PROFIT_PERIODS, 'period')
}

function readAttributionMode(value: unknown): SalesAttributionMode {
  return readEnum(value, ATTRIBUTION_MODES, 'attributionMode')
}

function readCostSource(value: unknown): 'order_item_snapshot' | 'none' {
  return readEnum(value ?? 'order_item_snapshot', COST_SOURCES, 'costSource')
}

function readEnum<Value extends string>(value: unknown, values: readonly Value[], label: string): Value {
  const parsed = readString(value, label, 64)
  if (!values.includes(parsed as Value)) throw new CommercialApiRequestError(`${label} is invalid`)
  return parsed as Value
}

function readIdempotencyKey(request: FastifyRequest): string {
  const value = request.headers['idempotency-key'] ?? request.headers['x-idempotency-key']
  if (Array.isArray(value) || typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{8,128}$/.test(value)) {
    throw new CommercialApiRequestError('valid idempotency key is required')
  }
  return value
}

function fingerprint(value: unknown): string { return JSON.stringify(value) }

function jsonCodec<Value>(): JsonCodec<Value> {
  return {
    encode: (value) => JSON.parse(JSON.stringify(value)) as JsonValue,
    decode: (value) => value as Value,
  }
}

function defaultPublicId(kind: 'cost' | 'sales-rule' | 'voucher'): string {
  return `${kind}-${randomUUID()}`
}

export class CommercialApiRequestError extends Error {}

async function handleRoute(reply: FastifyReply, operation: () => Promise<FastifyReply>) {
  try {
    return await operation()
  } catch (error) {
    if (isStaffAuthenticationRequiredError(error)) return reply.code(401).send({error:STAFF_AUTHENTICATION_REQUIRED_ERROR})
    if (error instanceof StaffAccessDeniedError) {
      return reply.code(403).send({ error: { code: 'COMMERCIAL_FORBIDDEN', message: '当前员工没有执行此操作的权限' } })
    }
    if (error instanceof StaffNotFoundError) {
      return reply.code(401).send({ error: { code: 'COMMERCIAL_SESSION_INVALID', message: '员工登录状态无效' } })
    }
    if (error instanceof GroupVoucherPlatformError) {
      return reply.code(error.retryable || error.code === 'unavailable' ? 503 : error.code === 'already_used' ? 409 : 400).send({
        error: {
          code: `VOUCHER_${error.code.toUpperCase()}`,
          message: error.message,
          retryable: error.retryable,
        },
      })
    }
    if (error instanceof CommercialRecordNotFoundError) {
      return reply.code(404).send({ error: { code: 'COMMERCIAL_NOT_FOUND', message: error.message } })
    }
    if (error instanceof VoucherAlreadyRedeemedError) {
      return reply.code(409).send({ error: { code: 'COMMERCIAL_CONFLICT', message: '此券已核销，请查看核销记录，无需再次办理' } })
    }
    if (error instanceof CostAlreadyCorrectedError
      || error instanceof SalesRuleOverlapError
      || error instanceof IdempotencyConflictError
      || error instanceof IdempotencyInProgressError) {
      return reply.code(409).send({ error: { code: 'COMMERCIAL_CONFLICT', message: error.message } })
    }
    if (error instanceof CommercialApiRequestError
      || error instanceof CommercialIntegrityError
      || error instanceof SalesAttributionNotAllowedError
      || error instanceof TypeError
      || error instanceof RangeError) {
      return reply.code(400).send({ error: { code: 'COMMERCIAL_REQUEST_INVALID', message: error.message } })
    }
    if (error instanceof IdempotencyRecordError) {
      return reply.code(503).send({ error: { code: 'COMMERCIAL_TEMPORARILY_UNAVAILABLE', message: '经营数据服务暂时不可用' } })
    }
    return reply.code(500).send({ error: { code: 'COMMERCIAL_INTERNAL_ERROR', message: '经营数据服务暂时不可用' } })
  }
}

const COST_CATEGORIES = [
  'beverage_purchase', 'personnel', 'performer', 'band',
  'rent', 'utilities', 'miscellaneous',
] as const satisfies readonly CostCategory[]
const RECOGNITION_STATES = ['known', 'accrual', 'actual'] as const satisfies readonly CostRecognitionState[]
const ALLOCATION_PERIODS = ['day', 'week', 'month', 'quarter', 'year'] as const satisfies readonly CostAllocationPeriod[]
const SOURCE_TYPES = [
  'inventory_purchase', 'payroll', 'performance', 'lease', 'utility_bill', 'manual',
] as const satisfies readonly CostSourceType[]
const ATTRIBUTION_MODES = ['explicit', 'order_creator', 'table_primary', 'disabled'] as const
const COST_SOURCES = ['order_item_snapshot', 'none'] as const
const PROFIT_PERIODS = ['day', 'week', 'month', 'quarter', 'year'] as const
