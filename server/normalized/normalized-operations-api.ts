import { ticketCapacityConflict } from './reservation-policy-lock.js'
import { staffAuthorizedCommands } from './staff-authorized-command.js'
import { registerNativeServiceRoutes } from './native-service-api.js'
import {ExperiencePlanLifecycleRepository,ExperiencePlanLifecycleConflict} from './experience-plan-lifecycle-repository.js'
import {QuantityRedeliveryRepository} from './quantity-redelivery-repository.js'
import {ItemQuantityConflict} from './order-item-quantity-plan.js'
import { randomUUID } from 'node:crypto'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import type {
  AuditActor,
  CommandExecution,
  JsonCodec,
  JsonObject,
  JsonValue,
  NormalizedCommandExecutor,
} from './command-executor.js'
import {
  IdempotencyConflictError,
  IdempotencyInProgressError,
  IdempotencyRecordError,
} from './command-executor.js'
import type { OperationsQueryService } from './operations-query-service.js'
import { StaffNotFoundError } from './operations-query-service.js'
import type { ServiceTask, ServiceTaskRepository, ServiceTaskStatus } from './service-task-repository.js'
import {
  ServiceTaskNotFoundError,
  ServiceTaskSessionMismatchError,
  ServiceTaskTransitionError,
} from './service-task-repository.js'
import type {
  TableSession,
  TableSessionCommandService,
  TableSessionRepository,
} from './table-session-repository.js'
import {
  TableAlreadyOpenError,
  TableNotFoundError,
  TableSessionNotFoundError,
  TableSessionTransitionError,
  TableUnavailableError,
} from './table-session-repository.js'
import {
  StaffAccessDeniedError,
  StaffNotFoundError as AuthenticatedStaffNotFoundError,
} from './staff-access-repository.js'
import {
  NormalizedAuthenticationRequiredError,
  NormalizedStoreUnavailableError,
  TrustedStoreScopeError,
} from './normalized-request-context.js'
import { businessDayClosureCodec, closeAwaitingBusinessDays } from './business-day-closure.js'
import { StaffSessionNotFoundError } from './staff-session-repository.js'
import {
  readTableSessionClosureState,
  type TableSessionClosureBlocker,
} from './table-session-closure-blockers.js'
import type { ScopedTransaction, StoreScope } from './transaction-runner.js'
import type {
  CloseTableAfterCustomerLeftInput,
  CloseTableAfterCustomerLeftResult,
} from './table-customer-left-turnover-repository.js'
import {
  CustomerLeftTableTurnoverConflictError,
  CustomerLeftTableTurnoverForbiddenError,
  CustomerLeftTableTurnoverNotFoundError,
} from './table-customer-left-turnover-repository.js'
import {
  EmployeeTableAccessDeniedError,
  assertEmployeeTableSessionAccess,
} from './employee-table-access.js'

export interface NormalizedOperationsRequestContext {
  scope: Readonly<StoreScope>
  employeeId: string
  businessDate: string
  capabilities: readonly string[]
}

type OperationsQueryPort = Pick<OperationsQueryService, 'getStaffView'> & Partial<Pick<OperationsQueryService,'getOperatingHistory'|'getManualDayEndPreview'|'getNativeServiceEmployees'|'getServiceTaskReceipt'>>
type TableSessionCommandPort = Pick<TableSessionCommandService, 'open'>
type CommandExecutorPort = Pick<NormalizedCommandExecutor, 'execute'>
type TableSessionRepositoryPort = Pick<TableSessionRepository, 'beginClosing' | 'completeClosing'>
type CustomerLeftTableTurnoverRepositoryPort = Pick<
  { close(input: Readonly<CloseTableAfterCustomerLeftInput>): Promise<CloseTableAfterCustomerLeftResult> },
  'close'
>
type ServiceTaskRepositoryPort = Pick<
  ServiceTaskRepository,
  'create' | 'findById' | 'acknowledge' | 'start' | 'complete' | 'cancel'
>

export interface NormalizedOperationsApiOptions {
  operationsQuery: OperationsQueryPort
  tableSessions: TableSessionCommandPort
  commandExecutor: CommandExecutorPort
  resolveContext(request: FastifyRequest): Promise<NormalizedOperationsRequestContext>
    | NormalizedOperationsRequestContext
  createTableSessionRepository(transaction: ScopedTransaction): TableSessionRepositoryPort
  createCustomerLeftTableTurnoverRepository?: (
    transaction: ScopedTransaction,
  ) => CustomerLeftTableTurnoverRepositoryPort
  createServiceTaskRepository(transaction: ScopedTransaction): ServiceTaskRepositoryPort
  createPublicId?: (kind: 'table-session' | 'service-task') => string
}

type TaskTransition = 'acknowledge' | 'start' | 'complete' | 'cancel'

interface ApiErrorBody {
  error: {
    code: string
    message: string
  }
}

interface GuestCartFreezeResult {
  tableSessionId: string
  frozen: boolean
  reason: string | null
  updatedAt: string
  cartVersion: number | null
}

class RequestValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RequestValidationError'
  }
}

class ActorBindingError extends Error {
  constructor() {
    super('请求中的员工身份与当前登录员工不一致')
    this.name = 'ActorBindingError'
  }
}

class CapabilityDeniedError extends Error {
  constructor(public readonly capability: string) {
    super(`当前员工缺少操作权限：${capability}`)
    this.name = 'CapabilityDeniedError'
  }
}

class UnsettledTableSessionError extends Error {
  constructor(
    public readonly blockers: readonly TableSessionClosureBlocker[],
    public readonly outstandingOrderCount: number,
    public readonly outstandingAmountMinor: number,
  ) {
    const descriptions = blockers.map((blocker) => {
      if (blocker.code === 'ORDER_UNSETTLED' && outstandingAmountMinor > 0) {
        return `${outstandingOrderCount}笔未结订单（待收¥${(outstandingAmountMinor / 100).toFixed(2)}）`
      }
      const wording: Partial<Record<TableSessionClosureBlocker['code'], string>> = {
        ORDER_UNSETTLED: '笔订单状态未完成',
        ORDER_ITEM_UNRESOLVED: '项出品未完成',
        KDS_ACTIVE: '项出品任务状态未完成',
        PAYMENT_PENDING: '笔支付结果待确认',
        INVENTORY_RESERVED: '项库存预留未释放',
        REFUND_PENDING: '笔退款仍在处理',
        SERVICE_ACTIVE: '项桌台服务待办未完成',
        PRICING_RESERVED: '项定价授权仍在占用',
        SONG_ACTIVE: '项点歌请求未完成',
        BENEFIT_RESERVED: '项会员权益暂留未处理',
        EXPERIENCE_ACTIVE: '项顾客体验计划未结束',
        REDEMPTION_PENDING: '项会员兑换待履约',
        CHECKOUT_OFFER_ACTIVE: '项结账加单报价待处理',
      }
      return `${blocker.count}${wording[blocker.code] ?? `项${blocker.label}`}`
    })
    const onlyNeedsCollection = blockers.length === 1
      && blockers[0]?.code === 'ORDER_UNSETTLED'
      && outstandingAmountMinor > 0
    super(`本桌仍有${descriptions.join('、')}，${onlyNeedsCollection ? '请先完成收款再关台' : '请先处理完成再关台'}`)
    this.name = 'UnsettledTableSessionError'
  }
}

export const normalizedOperationsApiPlugin: FastifyPluginAsync<NormalizedOperationsApiOptions> = async (
  app,
  options,
) => {
  const createPublicId = options.createPublicId ?? defaultPublicId
  await registerNativeServiceRoutes(app,options)
  app.get('/business-days/end-current/preview',async(request,reply)=>handleRoute(reply,async()=>{
    await resolveAndValidateContext(options,request)
    return reply.code(410).send({error:{code:'MANUAL_BUSINESS_DAY_END_DISABLED',message:'不支持提前结束营业日，系统会按门店设定时间自动切日。'}})
  }))
  app.get('/operations/history', async (request,reply)=>handleRoute(reply,async()=>{
    const context=await resolveAndValidateContext(options,request)
    if (!context.capabilities.some(permission => ['reconciliation.view','order.history.view','order.history.all'].includes(permission))) {
      requireCapability(context,'order.history.view')
    }
    const requested=readObject(request.query,'查询条件')
    const rememberedDateChanged = requested.rememberedOn !== undefined && requested.rememberedOn !== context.businessDate
    const { view } = requested
    const query: typeof requested = rememberedDateChanged ? (view === undefined ? {} : { view }) : requested
    const businessDate=typeof query.businessDate==='string'?query.businessDate:context.businessDate
    const endDate=typeof query.endDate==='string'?query.endDate:businessDate
    const workKind = query.workKind
    if(workKind!==undefined&&!['prepared','delivered'].includes(String(workKind)))throw new RequestValidationError('履约历史类型无效')
    const page=Number(query.page??0)
    const table=typeof query.table==='string'?query.table.trim():''
    const employee=typeof query.employee==='string'?query.employee.trim():''
    const search=typeof query.search==='string'?query.search.trim():''
    const area=typeof query.area==='string'?query.area.trim():''
    const paymentStatus=typeof query.paymentStatus==='string'?query.paymentStatus:''
    if(search.length>80||area.length>80||!['','unpaid','pending','partially_paid','paid','partially_refunded','refunded'].includes(paymentStatus))throw new RequestValidationError('搜索或支付状态无效')
    if(!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)||!Number.isFinite(Date.parse(businessDate))
      ||new Date(businessDate).toISOString().slice(0,10)!==businessDate
      ||!/^\d{4}-\d{2}-\d{2}$/.test(endDate)||!Number.isFinite(Date.parse(endDate))
      ||new Date(endDate).toISOString().slice(0,10)!==endDate||endDate<businessDate
      ||Date.parse(endDate)-Date.parse(businessDate)>366*86400000
      ||!Number.isSafeInteger(page)||page<0||page>2000||table.length>80||employee.length>80) throw new RequestValidationError('查询日期、页码或筛选条件无效')
    if(!options.operationsQuery.getOperatingHistory) return reply.code(503).send({error:{message:'历史查询暂不可用'}})
    if(query.exportAll!==undefined&&query.exportAll!=='true')throw new RequestValidationError('导出参数无效')
    if (query.view !== undefined && (workKind || query.exportAll || (query.view !== 'orders' && query.view !== 'summary')
      || (query.view === 'summary' && (page || table || employee || search || area || paymentStatus)))) {
      throw new RequestValidationError('营业汇总查询参数无效')
    }
    const data = await options.operationsQuery.getOperatingHistory(context.scope, context.employeeId, {
      businessDate, endDate, table, employee, page,
      ...(query.view === 'summary' || query.view === 'orders' ? { view: query.view } : {}),
      ...(workKind ? { workKind: workKind as 'prepared' | 'delivered' } : {}),
      ...(search ? { search } : {}), ...(area ? { area } : {}), ...(paymentStatus ? { paymentStatus } : {}),
      ...(query.exportAll === 'true' ? { exportAll: true } : {}),
      ...(query.strictDates === 'true' ? { strictDates: true } : {}),
    })
    return reply.send({ data, currentBusinessDate: context.businessDate })
  }))

  app.get('/operations', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveAndValidateContext(options, request)
    requireCapability(context, 'dashboard.view')
    const view = await options.operationsQuery.getStaffView(
      context.scope,
      context.employeeId,
    )
    return reply.send({ data: view })
  }))

  app.post('/table-sessions', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveAndValidateContext(options, request)
    requireCapability(context, 'table.open')
    const body = readObject(request.body, '请求正文')
    assertActorBinding(body, context.employeeId)
    const idempotencyKey = readIdempotencyKey(request)
    const input = readOpenTableInput(body)
    const publicId = input.publicId ?? createPublicId('table-session')
    const execution = await options.tableSessions.open({
      scope: context.scope,
      actor: employeeActor(context.employeeId),
      idempotencyKey,
      requestFingerprint: fingerprint(request, context, {
        table: input.table,
        guestCount: input.guestCount,
        capacityOverrideReason: input.capacityOverrideReason,
        guestProfileSnapshot: input.guestProfileSnapshot,
        publicId: input.publicId ?? null,
        primaryServiceEmployeeId: input.primaryServiceEmployeeId ?? null,
      }),
      table: input.table,
      publicId,
      businessDate: context.businessDate,
      guestCount: input.guestCount,
      capacityOverrideReason: input.capacityOverrideReason,
      guestProfileSnapshot: input.guestProfileSnapshot,
      openedByEmployeeId: context.employeeId,
      primaryServiceEmployeeId: input.primaryServiceEmployeeId,
    })
    return reply.code(execution.replayed ? 200 : 201).send(executionResponse(execution))
  }))

  app.post<{ Params: { sessionId: string } }>(
    '/table-sessions/:sessionId/begin-closing',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await resolveAndValidateContext(options, request)
      requireCapability(context, 'table.close')
      const body = readOptionalObject(request.body)
      assertActorBinding(body, context.employeeId)
      const sessionId = readUuid(request.params.sessionId, 'sessionId')
      const idempotencyKey = readIdempotencyKey(request)
      const execution = await executeTableTransition(
        options,
        context,
        sessionId,
        'begin-closing',
        idempotencyKey,
        fingerprint(request, context, { sessionId }),
      )
      return reply.send(executionResponse(execution))
    }),
  )

  app.post<{ Params: { sessionId: string } }>(
    '/table-sessions/:sessionId/close',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await resolveAndValidateContext(options, request)
      requireCapability(context, 'table.close')
      const body = readOptionalObject(request.body)
      assertActorBinding(body, context.employeeId)
      const sessionId = readUuid(request.params.sessionId, 'sessionId')
      const idempotencyKey = readIdempotencyKey(request)
      const execution = await executeTableTransition(
        options,
        context,
        sessionId,
        'close',
        idempotencyKey,
        fingerprint(request, context, { sessionId }),
      )
      return reply.send(executionResponse(execution))
    }),
  )

  app.post<{ Params: { sessionId: string } }>(
    '/table-sessions/:sessionId/close-after-customer-left',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await resolveAndValidateContext(options, request)
      requireCapability(context, 'table.close')
      requireCapability(context, 'table.turnover_unsettled')
      const body = readOptionalObject(request.body)
      assertActorBinding(body, context.employeeId)
      const sessionId = readUuid(request.params.sessionId, 'sessionId')
      const reasonNote = readOptionalString(body.reasonNote, 'reasonNote', 500)
        ?? '顾客已离店，财务后续处理不阻断物理翻台'
      const idempotencyKey = readIdempotencyKey(request)
      const execution = await executeCustomerLeftTableTurnover(
        options,
        context,
        sessionId,
        reasonNote,
        idempotencyKey,
        fingerprint(request, context, { sessionId, reasonNote }),
      )
      return reply.send(executionResponse(execution))
    }),
  )

  app.post<{ Params: { sessionId: string } }>(
    '/table-sessions/:sessionId/guest-cart-freeze',
    async (request, reply) => handleRoute(reply, async () => {
      const context = await resolveAndValidateContext(options, request)
      requireCapability(context, 'guest.cart.freeze')
      const body = readObject(request.body, '请求正文')
      assertActorBinding(body, context.employeeId)
      const tableSessionId = readUuid(request.params.sessionId, 'sessionId')
      const frozen = readBoolean(body.frozen, 'frozen')
      const reason = frozen ? readString(body.reason, 'reason', 500, 2) : null
      const idempotencyKey = readIdempotencyKey(request)
      const execution = await options.commandExecutor.execute({
        scope: context.scope,
        operationScope: 'guest-shared-cart.freeze',
        idempotencyKey,
        requestFingerprint: fingerprint(request, context, { tableSessionId, frozen, reason }),
        resultCodec: guestCartFreezeCodec,
      }, async (transaction) => {
        await assertEmployeeTableSessionAccess(transaction, {
          employeeId: context.employeeId,
          tableSessionId,
          requiredPermissionCodes: ['guest.cart.freeze'],
          lockTableSession: true,
        })
        const updated = await transaction.query<{
          id: string
          business_date: string
          updated_at: string
        }>(`
          UPDATE mbox.table_sessions
          SET guest_cart_writes_frozen=$4::boolean,
            guest_cart_frozen_by_employee_id=CASE WHEN $4::boolean THEN $5::uuid ELSE NULL END,
            guest_cart_freeze_reason=CASE WHEN $4::boolean THEN $6::text ELSE NULL END,
            guest_cart_frozen_at=CASE WHEN $4::boolean THEN clock_timestamp() ELSE NULL END,
            updated_at=clock_timestamp()
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
            AND status IN ('open','closing')
          RETURNING id,business_date::text,updated_at::text
        `, [
          transaction.scope.tenantId,
          transaction.scope.storeId,
          tableSessionId,
          frozen,
          context.employeeId,
          reason,
        ])
        const session = updated.rows[0]
        if (!session) throw new TableSessionNotFoundError(tableSessionId)
        const cart = await transaction.query<{ version: number | string }>(`
          UPDATE mbox.guest_shared_carts
          SET version=version+1,updated_at=clock_timestamp()
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND table_session_id=$3::uuid
            AND status='open'
          RETURNING version
        `, [transaction.scope.tenantId, transaction.scope.storeId, tableSessionId])
        const result: GuestCartFreezeResult = {
          tableSessionId,
          frozen,
          reason,
          updatedAt: session.updated_at,
          cartVersion: cart.rows[0] ? Number(cart.rows[0].version) : null,
        }
        const resultJson = guestCartFreezeToJson(result)
        return {
          result,
          auditEvents: [{
            actor: employeeActor(context.employeeId),
            action: frozen ? 'guest_shared_cart.writes_frozen' : 'guest_shared_cart.writes_unfrozen',
            objectType: 'table_session',
            objectId: tableSessionId,
            businessDate: session.business_date,
            afterData: resultJson,
            reason,
          }],
          outboxMessages: [{
            aggregateType: 'table_session',
            aggregateId: tableSessionId,
            aggregateVersion: cart.rows[0] ? Number(cart.rows[0].version) : 1,
            eventType: frozen
              ? 'guest_shared_cart.writes_frozen.v1'
              : 'guest_shared_cart.writes_unfrozen.v1',
            payload: resultJson,
          }],
        }
      })
      return reply.send(executionResponse(execution))
    }),
  )

  app.post('/business-days/end-current',async(request,reply)=>handleRoute(reply,async()=>{
    await resolveAndValidateContext(options,request)
    return reply.code(410).send({error:{code:'MANUAL_BUSINESS_DAY_END_DISABLED',message:'不支持提前结束营业日，系统会按门店设定时间自动切日。'}})
  }))

  app.post('/business-days/close-pending', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveAndValidateContext(options, request)
    requireCapability(context, 'business_day.close')
    const body = readOptionalObject(request.body)
    assertActorBinding(body, context.employeeId)
    const idempotencyKey = readIdempotencyKey(request)
    const execution = await options.commandExecutor.execute({
      scope: context.scope,
      operationScope: 'business-day.close-pending',
      idempotencyKey,
      requestFingerprint: fingerprint(request, context, {}),
      resultCodec: businessDayClosureCodec,
    }, async (transaction) => closeAwaitingBusinessDays(
      transaction,
      employeeActor(context.employeeId),
      'manual_pending_business_day_close',
    ))
    return reply.send(executionResponse(execution))
  }))

  app.get<{ Params: { taskId: string } }>('/service-tasks/:taskId/receipt', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveAndValidateContext(options, request)
    requireCapability(context, 'dashboard.view')
    const id = readUuid(request.params.taskId, 'taskId')
    if (!options.operationsQuery.getServiceTaskReceipt) return reply.code(503).send({error:{message:'原任务回执暂时无法读取'}})
    return reply.send({ data: await options.operationsQuery.getServiceTaskReceipt(context.scope, context.employeeId, id) })
  }))

  app.post('/service-tasks', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveAndValidateContext(options, request)
    requireCapability(context, 'service.execute')
    const body = readObject(request.body, '请求正文')
    assertActorBinding(body, context.employeeId)
    const idempotencyKey = readIdempotencyKey(request)
    const input = readCreateTaskInput(body, context.employeeId)
    const publicId = input.publicId ?? createPublicId('service-task')
    const execution = await staffAuthorizedCommands(options.commandExecutor, context.employeeId, 'service.execute', true).execute({
      scope: context.scope,
      operationScope: 'service-task.create',
      idempotencyKey,
      requestFingerprint: fingerprint(request, context, {
        ...input,
        publicId: input.publicId ?? null,
      }),
      resultCodec: serviceTaskCodec,
    }, async (transaction) => {
      const task = await options.createServiceTaskRepository(transaction).create({
        ...input,
        publicId,
        source: 'employee',
        createdByEmployeeId: context.employeeId,
        actor: { type: 'employee', employeeId: context.employeeId },
        eventIdempotencyKey: `${idempotencyKey}:created`,
      })
      return {
        result: task,
        auditEvents: [{
          actor: employeeActor(context.employeeId),
          action: 'service_task.created',
          objectType: 'service_task',
          objectId: task.id,
          businessDate: context.businessDate,
          afterData: serviceTaskToJson(task),
        }],
        outboxMessages: [{
          aggregateType: 'service_task',
          aggregateId: task.id,
          aggregateVersion: 1,
          eventType: 'service_task.created.v1',
          payload: serviceTaskToJson(task),
        }],
      }
    })
    return reply.code(execution.replayed ? 200 : 201).send(executionResponse(execution))
  }))

  const transitions: readonly TaskTransition[] = ['acknowledge', 'start', 'complete', 'cancel']
  for (const transition of transitions) {
    app.post<{ Params: { taskId: string } }>(
      `/service-tasks/:taskId/${transition}`,
      async (request, reply) => handleRoute(reply, async () => {
        const context = await resolveAndValidateContext(options, request)
        requireCapability(context, 'service.execute')
        const body = readOptionalObject(request.body)
        assertActorBinding(body, context.employeeId)
        const taskId = readUuid(request.params.taskId, 'taskId')
        const note = readOptionalString(body.note, 'note', 1_000)
        const idempotencyKey = readIdempotencyKey(request)
        const execution = await executeTaskTransition(
          options,
          context,
          taskId,
          transition,
          note,
          idempotencyKey,
          fingerprint(request, context, { taskId, transition, note }),
        )
        return reply.send(executionResponse(execution))
      }),
    )
  }
}

async function executeTableTransition(
  options: NormalizedOperationsApiOptions,
  context: NormalizedOperationsRequestContext,
  sessionId: string,
  transition: 'begin-closing' | 'close',
  idempotencyKey: string,
  requestFingerprint: string,
): Promise<CommandExecution<TableSession>> {
  return options.commandExecutor.execute({
    scope: context.scope,
    operationScope: `table-session.${transition}`,
    idempotencyKey,
    requestFingerprint,
    resultCodec: tableSessionCodec,
  }, async (transaction) => {
    await assertEmployeeTableSessionAccess(transaction, {
      employeeId: context.employeeId,
      tableSessionId: sessionId,
      requiredPermissionCodes: ['table.close'],
      lockTableSession: true,
    })
    const repository = options.createTableSessionRepository(transaction)
    // Do not move a table into the intermediate closing state until it is actually
    // eligible to close. Otherwise an unpaid or unfulfilled order leaves staff
    // with a table that cannot be resumed through the ordinary close flow.
    if (transition === 'begin-closing' || transition === 'close') {
      await assertTableSessionSettled(transaction, sessionId)
    }
    const session = transition === 'begin-closing'
      ? await repository.beginClosing(sessionId, context.employeeId)
      : await repository.completeClosing(sessionId, context.employeeId)
    const action = transition === 'begin-closing'
      ? 'table_session.closing_started'
      : 'table_session.closed'
    const eventType = transition === 'begin-closing'
      ? 'table_session.closing_started.v1'
      : 'table_session.closed.v1'
    return {
      result: session,
      auditEvents: [{
        actor: employeeActor(context.employeeId),
        action,
        objectType: 'table_session',
        objectId: session.id,
        businessDate: session.businessDate,
        afterData: tableSessionToJson(session),
      }],
      outboxMessages: [{
        aggregateType: 'table_session',
        aggregateId: session.id,
        aggregateVersion: transition === 'begin-closing' ? 2 : 3,
        eventType,
        payload: tableSessionToJson(session),
      }],
    }
  })
}

async function assertTableSessionSettled(transaction: ScopedTransaction, sessionId: string): Promise<void> {
  const state = await readTableSessionClosureState(transaction, sessionId)
  if (state.blockers.length > 0) {
    throw new UnsettledTableSessionError(
      state.blockers,
      state.outstandingOrderCount,
      state.outstandingAmountMinor,
    )
  }
}

async function executeCustomerLeftTableTurnover(
  options: NormalizedOperationsApiOptions,
  context: NormalizedOperationsRequestContext,
  sessionId: string,
  reasonNote: string,
  idempotencyKey: string,
  requestFingerprint: string,
): Promise<CommandExecution<CloseTableAfterCustomerLeftResult>> {
  if (options.createCustomerLeftTableTurnoverRepository === undefined) {
    throw new Error('Customer-left table turnover is not configured')
  }
  return options.commandExecutor.execute({
    scope: context.scope,
    operationScope: 'table-session.close-after-customer-left',
    idempotencyKey,
    requestFingerprint,
    resultCodec: customerLeftTableTurnoverCodec,
  }, async (transaction) => {
    await assertEmployeeTableSessionAccess(transaction, {
      employeeId: context.employeeId,
      tableSessionId: sessionId,
      requiredPermissionCodes: ['table.close', 'table.turnover_unsettled'],
      lockTableSession: true,
    })
    const result = await options.createCustomerLeftTableTurnoverRepository!(transaction).close({
      scope: context.scope,
      tableSessionId: sessionId,
      employeeId: context.employeeId,
      businessDate: context.businessDate,
      reasonNote,
      idempotencyKey,
    })
    return {
      result,
      auditEvents: [{
        actor: employeeActor(context.employeeId),
        action: 'table_session.closed_after_customer_left',
        objectType: 'table_session',
        objectId: result.tableSessionId,
        businessDate: context.businessDate,
        afterData: customerLeftTableTurnoverToJson(result),
        reason: reasonNote,
      }],
      outboxMessages: [{
        businessEventKey: `table-session-customer-left:${result.eventId}`,
        aggregateType: 'table_session',
        aggregateId: result.tableSessionId,
        aggregateVersion: 3,
        eventType: 'table_session.closed_after_customer_left.v1',
        payload: customerLeftTableTurnoverToJson(result),
      }],
    }
  })
}

async function executeTaskTransition(
  options: NormalizedOperationsApiOptions,
  context: NormalizedOperationsRequestContext,
  taskId: string,
  transition: TaskTransition,
  note: string | null,
  idempotencyKey: string,
  requestFingerprint: string,
): Promise<CommandExecution<ServiceTask>> {
  return options.commandExecutor.execute({
    scope: context.scope,
    operationScope: `service-task.${transition}`,
    idempotencyKey,
    requestFingerprint,
    resultCodec: serviceTaskCodec,
  }, async (transaction) => {
    const repository = options.createServiceTaskRepository(transaction)
    const currentTask = await repository.findById(taskId)
    if (currentTask === null) throw new ServiceTaskNotFoundError(taskId)
    if (currentTask.taskType === 'guest.complaint') {
      requireCapability(context, 'service.manage')
      if ((transition === 'complete' || transition === 'cancel') && (note?.trim().length ?? 0) < 4) {
        throw new RequestValidationError('投诉处理结果至少需要4个字')
      }
    }
    const transitionInput = {
      taskId,
      actor: { type: 'employee' as const, employeeId: context.employeeId },
      note,
      eventIdempotencyKey: `${idempotencyKey}:${transition}`,
    }
    const lifecycle = currentTask.taskType.startsWith('experience.') ? new ExperiencePlanLifecycleRepository(transaction) : null
    const experienceCue = lifecycle ? await lifecycle.lockByTask(currentTask) : null
    if (experienceCue && transition === 'complete') lifecycle!.assertActionable(experienceCue)
    const redelivery = currentTask.taskType === 'goods.redelivery' ? new QuantityRedeliveryRepository(transaction) : null
    const original = redelivery ? await redelivery.lockForTask(taskId) : null
    let task: ServiceTask
    if (redelivery && original && transition === 'complete') {
      await redelivery.complete({redeliveryId:original.id,employeeId:context.employeeId,reason:note?.trim()||'确认原实物已补送给客人',eventKey:`${idempotencyKey}:complete`})
      task = (await repository.findById(taskId))!
    } else task = await repository[transition](transitionInput)
    if (experienceCue && transition === 'complete') await lifecycle!.complete(experienceCue, { employeeId: context.employeeId, note, task })
    return {
      result: task,
      auditEvents: [{
        actor: employeeActor(context.employeeId),
        action: `service_task.${task.status}`,
        objectType: 'service_task',
        objectId: task.id,
        businessDate: context.businessDate,
        afterData: serviceTaskToJson(task),
        reason: note,
      }],
      outboxMessages: [{
        aggregateType: 'service_task',
        aggregateId: task.id,
        aggregateVersion: taskVersion(task.status),
        eventType: `service_task.${task.status}.v1`,
        payload: serviceTaskToJson(task),
      }],
    }
  })
}

function readOpenTableInput(body: JsonObject) {
  const tableId = readOptionalString(body.tableId, 'tableId', 80)
  const tableCode = readOptionalString(body.tableCode, 'tableCode', 64)
  if ((tableId === null) === (tableCode === null)) {
    throw new RequestValidationError('tableId和tableCode必须且只能提供一个')
  }
  return {
    table: tableId === null
      ? { kind: 'code' as const, value: tableCode! }
      : { kind: 'id' as const, value: readUuid(tableId, 'tableId') },
    primaryServiceEmployeeId: body.primaryServiceEmployeeId === undefined ? undefined : readUuid(body.primaryServiceEmployeeId, '主服务员'),
    guestCount: readInteger(body.guestCount, 'guestCount', 1, 200),
    capacityOverrideReason: readOptionalString(body.capacityOverrideReason, 'capacityOverrideReason', 1_000),
    guestProfileSnapshot: readOptionalJsonObject(body.guestProfileSnapshot, 'guestProfileSnapshot'),
    publicId: readOptionalString(body.publicId, 'publicId', 128, 8),
  }
}

function readCreateTaskInput(body: JsonObject, employeeId: string) {
  if(body.taskType==='goods.redelivery')throw new RequestValidationError('请从原商品安排补送，保留实际商品份数')
  if (body.source !== undefined && body.source !== 'employee') {
    throw new ActorBindingError()
  }
  return {
    tableId: readUuid(body.tableId, 'tableId'),
    tableSessionId: readUuid(body.tableSessionId, 'tableSessionId'),
    publicId: readOptionalString(body.publicId, 'publicId', 128, 8),
    taskType: readPatternString(body.taskType, 'taskType', /^[a-z][a-z0-9_.-]{1,63}$/),
    title: readString(body.title, 'title', 160),
    detail: readOptionalString(body.detail, 'detail', 2_000),
    priority: readPriority(body.priority),
    requestedRoleCode: readOptionalString(body.requestedRoleCode, 'requestedRoleCode', 64),
    assignedEmployeeId: readOptionalUuid(body.assignedEmployeeId, 'assignedEmployeeId'),
    backupEmployeeId: readOptionalUuid(body.backupEmployeeId, 'backupEmployeeId'),
    requestCount: body.requestCount === undefined
      ? 1
      : readInteger(body.requestCount, 'requestCount', 1, 100),
    requestSnapshot: readOptionalJsonObject(body.requestSnapshot, 'requestSnapshot'),
    dueAt: readOptionalTimestamp(body.dueAt, 'dueAt'),
    escalateAt: readOptionalTimestamp(body.escalateAt, 'escalateAt'),
    nextActionAt: readOptionalTimestamp(body.nextActionAt, 'nextActionAt'),
    createdByEmployeeId: employeeId,
  }
}

async function resolveAndValidateContext(
  options: NormalizedOperationsApiOptions,
  request: FastifyRequest,
): Promise<NormalizedOperationsRequestContext> {
  const context = await options.resolveContext(request)
  readUuid(context.scope.tenantId, 'tenantId')
  readUuid(context.scope.storeId, 'storeId')
  readUuid(context.employeeId, 'employeeId')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(context.businessDate)) {
    throw new RequestValidationError('businessDate必须使用YYYY-MM-DD格式')
  }
  if (!Array.isArray(context.capabilities) || context.capabilities.some((value) => typeof value !== 'string')) {
    throw new RequestValidationError('员工权限上下文无效')
  }
  return context
}

function requireCapability(context: NormalizedOperationsRequestContext, capability: string): void {
  if (!context.capabilities.includes(capability)) throw new CapabilityDeniedError(capability)
}

function assertActorBinding(body: JsonObject, employeeId: string): void {
  for (const field of ['actorId', 'employeeId', 'createdByEmployeeId', 'openedByEmployeeId']) {
    const claimed = body[field]
    if (claimed === undefined) continue
    if (typeof claimed !== 'string' || claimed !== employeeId) throw new ActorBindingError()
  }
}

function readIdempotencyKey(request: FastifyRequest): string {
  const raw = request.headers['idempotency-key']
  if (Array.isArray(raw)) throw new RequestValidationError('Idempotency-Key只能提供一个值')
  if (typeof raw !== 'string') throw new RequestValidationError('缺少Idempotency-Key请求头')
  const value = raw.trim()
  if (value.length < 8 || value.length > 160) {
    throw new RequestValidationError('Idempotency-Key长度必须为8到160个字符')
  }
  return value
}

function readObject(value: unknown, label: string): JsonObject {
  if (!isJsonObject(value)) throw new RequestValidationError(`${label}必须是JSON对象`)
  return value
}

function readOptionalObject(value: unknown): JsonObject {
  if (value === undefined || value === null || value === '') return {}
  return readObject(value, '请求正文')
}

function readOptionalJsonObject(value: JsonValue | undefined, label: string): JsonObject {
  if (value === undefined || value === null) return {}
  if (!isJsonObject(value)) throw new RequestValidationError(`${label}必须是JSON对象`)
  return value
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: JsonValue | undefined, label: string, maximum: number, minimum = 1): string {
  if (typeof value !== 'string') throw new RequestValidationError(`${label}必须是字符串`)
  const normalized = value.trim()
  if (normalized.length < minimum || normalized.length > maximum) {
    throw new RequestValidationError(`${label}长度必须为${minimum}到${maximum}个字符`)
  }
  return normalized
}

function readOptionalString(
  value: JsonValue | undefined,
  label: string,
  maximum: number,
  minimum = 1,
): string | null {
  if (value === undefined || value === null) return null
  return readString(value, label, maximum, minimum)
}

function readPatternString(
  value: JsonValue | undefined,
  label: string,
  pattern: RegExp,
): string {
  const text = readString(value, label, 128)
  if (!pattern.test(text)) throw new RequestValidationError(`${label}格式无效`)
  return text
}

function readInteger(
  value: JsonValue | undefined,
  label: string,
  minimum: number,
  maximum: number,
): number {
  if (!Number.isInteger(value) || typeof value !== 'number' || value < minimum || value > maximum) {
    throw new RequestValidationError(`${label}必须是${minimum}到${maximum}之间的整数`)
  }
  return value
}

function readBoolean(value: JsonValue | undefined, label: string): boolean {
  if (typeof value !== 'boolean') throw new RequestValidationError(`${label}必须是布尔值`)
  return value
}

function readUuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new RequestValidationError(`${label}必须是有效UUID`)
  }
  return value
}

function readOptionalUuid(value: JsonValue | undefined, label: string): string | null {
  if (value === undefined || value === null) return null
  return readUuid(value, label)
}

function readOptionalTimestamp(value: JsonValue | undefined, label: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new RequestValidationError(`${label}必须是有效ISO时间`)
  }
  return value
}

function readPriority(value: JsonValue | undefined): 'low' | 'normal' | 'high' | 'urgent' {
  if (value === undefined) return 'normal'
  if (value === 'low' || value === 'normal' || value === 'high' || value === 'urgent') return value
  throw new RequestValidationError('priority必须是low、normal、high或urgent')
}

function fingerprint(
  request: FastifyRequest,
  context: NormalizedOperationsRequestContext,
  payload: JsonObject,
): string {
  return stableStringify({
    method: request.method,
    path: request.routeOptions.url ?? request.url.split('?')[0] ?? request.url,
    tenantId: context.scope.tenantId,
    storeId: context.scope.storeId,
    employeeId: context.employeeId,
    payload,
  })
}

function stableStringify(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (isJsonObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key]!)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function employeeActor(employeeId: string): AuditActor {
  return { type: 'employee', employeeId }
}

function executionResponse<Value>(execution: CommandExecution<Value>) {
  return {
    data: execution.value,
    meta: { replayed: execution.replayed },
  }
}

function defaultPublicId(kind: 'table-session' | 'service-task'): string {
  return `${kind}-${randomUUID()}`
}

function taskVersion(status: ServiceTaskStatus): number {
  if (status === 'pending') return 1
  if (status === 'acknowledged') return 2
  if (status === 'in_progress') return 3
  return 4
}

const tableSessionCodec: JsonCodec<TableSession> = {
  encode: tableSessionToJson,
  decode: (value) => decodeRecord<TableSession>(value, ['id', 'tableId', 'tableCode', 'status']),
}

const serviceTaskCodec: JsonCodec<ServiceTask> = {
  encode: serviceTaskToJson,
  decode: (value) => decodeRecord<ServiceTask>(value, ['id', 'tableId', 'tableSessionId', 'status']),
}

const customerLeftTableTurnoverCodec: JsonCodec<CloseTableAfterCustomerLeftResult> = {
  encode: customerLeftTableTurnoverToJson,
  decode: (value) => decodeRecord<CloseTableAfterCustomerLeftResult>(value, [
    'eventId', 'tableSessionId', 'tableCode', 'sourceBusinessDate', 'actionBusinessDate', 'occurredAt',
  ]),
}

const guestCartFreezeCodec: JsonCodec<GuestCartFreezeResult> = {
  encode: guestCartFreezeToJson,
  decode: (value) => {
    if (!isJsonObject(value)
      || typeof value.tableSessionId !== 'string'
      || typeof value.frozen !== 'boolean'
      || (value.reason !== null && typeof value.reason !== 'string')
      || typeof value.updatedAt !== 'string'
      || (value.cartVersion !== null && !Number.isSafeInteger(value.cartVersion))) {
      throw new TypeError('Stored guest cart freeze result is invalid')
    }
    return value as unknown as GuestCartFreezeResult
  },
}

function decodeRecord<Value>(value: unknown, required: readonly string[]): Value {
  if (!isJsonObject(value) || required.some((field) => typeof value[field] !== 'string')) {
    throw new TypeError('Stored command result is invalid')
  }
  return value as unknown as Value
}

function tableSessionToJson(session: TableSession): JsonObject {
  return {
    id: session.id,
    tableId: session.tableId,
    tableCode: session.tableCode,
    publicId: session.publicId,
    businessDate: session.businessDate,
    guestCount: session.guestCount,
    capacityAtOpen: session.capacityAtOpen,
    capacityOverrideReason: session.capacityOverrideReason,
    capacityOverriddenByEmployeeId: session.capacityOverriddenByEmployeeId,
    guestProfileSnapshot: session.guestProfileSnapshot,
    status: session.status,
    openedByEmployeeId: session.openedByEmployeeId,
    closedByEmployeeId: session.closedByEmployeeId,
    openedAt: session.openedAt,
    closedAt: session.closedAt,
  }
}

function guestCartFreezeToJson(result: GuestCartFreezeResult): JsonObject {
  return {
    tableSessionId: result.tableSessionId,
    frozen: result.frozen,
    reason: result.reason,
    updatedAt: result.updatedAt,
    cartVersion: result.cartVersion,
  }
}

function serviceTaskToJson(task: ServiceTask): JsonObject {
  return {
    id: task.id,
    tableId: task.tableId,
    tableSessionId: task.tableSessionId,
    publicId: task.publicId,
    taskType: task.taskType,
    title: task.title,
    detail: task.detail,
    priority: task.priority,
    status: task.status,
    source: task.source,
    requestedRoleCode: task.requestedRoleCode,
    assignedEmployeeId: task.assignedEmployeeId,
    backupEmployeeId: task.backupEmployeeId,
    requestCount: task.requestCount,
    requestSnapshot: task.requestSnapshot,
    dueAt: task.dueAt,
    escalateAt: task.escalateAt,
    nextActionAt: task.nextActionAt,
    acknowledgedAt: task.acknowledgedAt,
    completedAt: task.completedAt,
    cancelledAt: task.cancelledAt,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }
}

function customerLeftTableTurnoverToJson(result: CloseTableAfterCustomerLeftResult): JsonObject {
  return {
    eventId: result.eventId,
    tableSessionId: result.tableSessionId,
    tableCode: result.tableCode,
    sourceBusinessDate: result.sourceBusinessDate,
    actionBusinessDate: result.actionBusinessDate,
    cancelledOrderCount: result.cancelledOrderCount,
    pendingPaymentCount: result.pendingPaymentCount,
    deliveredUnpaidAmountMinor: result.deliveredUnpaidAmountMinor,
    cancelledServiceTaskCount: result.cancelledServiceTaskCount,
    occurredAt: result.occurredAt,
    replayed: result.replayed,
  }
}

async function handleRoute(
  reply: FastifyReply,
  operation: () => Promise<FastifyReply>,
): Promise<FastifyReply> {
  try {
    return await operation()
  } catch (error) {
    const mapped = mapError(error)
    if (mapped.statusCode >= 500) {
      reply.request.log.error({ errorCode: safeErrorCode(error) }, 'normalized operations request failed')
    }
    return reply.code(mapped.statusCode).send(mapped.body)
  }
}

function safeErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code.slice(0, 64)
  }
  return error instanceof Error ? error.name.slice(0, 64) : 'UNKNOWN_ERROR'
}

function mapError(error: unknown): { statusCode: number; body: ApiErrorBody } {
  const capacity = ticketCapacityConflict(error)
  if (capacity) return apiError(409, capacity.code, capacity.message)
  if (typeof error === 'object' && error !== null && 'code' in error && ['P2701','P2702'].includes(String(error.code))) return { statusCode:409,body:{error:{code:'TABLE_SERVICE_CONFLICT',message:(error instanceof Error ? error.message : '请确认本次主服务员')}} }
  if (error instanceof NormalizedAuthenticationRequiredError || error instanceof StaffSessionNotFoundError) {
    return apiError(401, 'AUTH_REQUIRED', '登录信息无效或已过期，请重新登录')
  }
  if (error instanceof StaffAccessDeniedError) {
    return apiError(403, 'STAFF_ACCESS_FORBIDDEN', '当前员工无权执行此操作')
  }
  if (error instanceof AuthenticatedStaffNotFoundError) {
    return apiError(403, 'STAFF_ACCESS_FORBIDDEN', '当前员工无权执行此操作')
  }
  if (error instanceof TrustedStoreScopeError || error instanceof NormalizedStoreUnavailableError) {
    return apiError(403, 'STORE_ACCESS_FORBIDDEN', error.message)
  }
  if (error instanceof ActorBindingError) return apiError(403, 'ACTOR_BINDING_FORBIDDEN', error.message)
  if (error instanceof CapabilityDeniedError) {
    return apiError(403, 'CAPABILITY_FORBIDDEN', error.message)
  }
  if (error instanceof EmployeeTableAccessDeniedError) {
    return apiError(403, 'TABLE_ACCESS_FORBIDDEN', error.message)
  }
  if (error instanceof RequestValidationError || error instanceof TypeError) {
    return apiError(400, 'REQUEST_INVALID', error.message)
  }
  if (error instanceof StaffNotFoundError) return apiError(404, 'STAFF_NOT_FOUND', error.message)
  if (error instanceof TableNotFoundError) return apiError(404, 'TABLE_NOT_FOUND', error.message)
  if (error instanceof TableSessionNotFoundError) {
    return apiError(404, 'TABLE_SESSION_NOT_FOUND', error.message)
  }
  if (error instanceof ServiceTaskNotFoundError) {
    return apiError(404, 'SERVICE_TASK_NOT_FOUND', error.message)
  }
  if (error instanceof ServiceTaskSessionMismatchError) {
    return apiError(409, 'SERVICE_TASK_SESSION_MISMATCH', '桌台当前营业桌次已变化，请刷新后重试')
  }
  if (error instanceof TableUnavailableError) return apiError(409, 'TABLE_UNAVAILABLE', error.message)
  if (error instanceof TableAlreadyOpenError) return apiError(409, 'TABLE_ALREADY_OPEN', error.message)
  if (error instanceof TableSessionTransitionError) {
    return apiError(409, 'TABLE_SESSION_TRANSITION_CONFLICT', error.message)
  }
  if (error instanceof UnsettledTableSessionError) {
    return apiError(409, 'TABLE_SESSION_UNSETTLED', error.message)
  }
  if (error instanceof CustomerLeftTableTurnoverNotFoundError) {
    return apiError(404, 'TABLE_SESSION_NOT_FOUND', error.message)
  }
  if (error instanceof CustomerLeftTableTurnoverForbiddenError) {
    return apiError(403, 'CAPABILITY_FORBIDDEN', '当前员工无权执行顾客离店立即翻台')
  }
  if (error instanceof CustomerLeftTableTurnoverConflictError) {
    return apiError(409, 'TABLE_CUSTOMER_LEFT_TURNOVER_CONFLICT', error.message)
  }
  if (error instanceof ExperiencePlanLifecycleConflict) return apiError(409,error.code,error.message)
  if (error instanceof ItemQuantityConflict) return apiError(409,error.code,error.message)
  if (error instanceof ServiceTaskTransitionError) {
    return apiError(409, 'SERVICE_TASK_TRANSITION_CONFLICT', error.message)
  }
  if (error instanceof IdempotencyConflictError) {
    return apiError(409, 'IDEMPOTENCY_CONFLICT', error.message)
  }
  if (error instanceof IdempotencyInProgressError) {
    return apiError(409, 'IDEMPOTENCY_IN_PROGRESS', error.message)
  }
  if (error instanceof IdempotencyRecordError) {
    return apiError(500, 'IDEMPOTENCY_STORAGE_ERROR', '请求处理记录异常，请稍后重试')
  }
  return apiError(500, 'INTERNAL_ERROR', '服务暂时不可用，请稍后重试')
}

function apiError(statusCode: number, code: string, message: string) {
  return { statusCode, body: { error: { code, message } } }
}
