import {barTicketHistory} from './bar-ticket-history.js'
import {resolveFulfillmentAllowedStations} from './fulfillment-query-service.js'
import {purchaseReceiptLines} from './ticket-receipt-format.js'
import { staffAuthorizedCommands } from './staff-authorized-command.js'
import {authorizeHardwarePrintSource, stockReturnSourceAccess, authorizeStockReturnReplay, HardwareSourceAccessDeniedError} from './hardware-source-access.js'
import {InventoryReturnCostProjectionBusyError} from './inventory-return-cost-projection.js'
import {registerNativeHardware} from './native-hardware-management.js'
import { buildDailyReportLines, type DailyReportOptions } from './daily-report-format.js'
import { readOperatingHistory } from './operating-history-query.js'
import { ProfitQueryService, profitPeriodRange } from './profit-query-service.js'
import { createHash, randomUUID } from 'node:crypto'
import { PRINT_TICKET_KINDS, type PrintPolicyKind } from '../../src/shared/print-ticket-policy.js'
import { lockPrintTicketPolicy, readPrintTicketPolicies, writePrintTicketPolicy } from './print-ticket-policy-repository.js'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import {
  NativeCommandNotCommittedError,
  IdempotencyConflictError,
  IdempotencyInProgressError,
  IdempotencyRecordError,
  appendOutboxMessage,
  type JsonCodec,
  type JsonObject,
  type NormalizedCommandExecutor,
} from './command-executor.js'
import {
  HardwareConflictError,
  HardwareNotFoundError,
  HardwarePolicyError,
  HardwareRepository,
  type DeviceStation,
  type HardwareStation,
  type PrintJobStatus,
} from './hardware-repository.js'
import type { NormalizedOperationsRequestContext } from './normalized-operations-api.js'
import { NormalizedAuthenticationRequiredError } from './normalized-request-context.js'
import { StaffSessionNotFoundError } from './staff-session-repository.js'
import type { ScopedPostgresTransactionRunner, ScopedTransaction } from './transaction-runner.js'
import {StaffAccessRepository, StaffAccessDeniedError, StaffNotFoundError} from './staff-access-repository.js'
import { readPrintAlerts } from './print-alert-query.js'
import type {ReceiptPhoneKeys} from './print-receipt-member.js'
import {PrintTicketSourceRepository} from './print-ticket-source.js'
import {DeliveryBatchRepository} from './delivery-batch-repository.js'
import {OrderStockReturnRepository} from './order-stock-return-repository.js'
import {InventoryConflictError} from './inventory-repository.js'
import {assertEmployeeTableSessionAccess, EmployeeTableAccessDeniedError} from './employee-table-access.js'

type TransactionPort = Pick<ScopedPostgresTransactionRunner, 'run'>
type CommandPort = Pick<NormalizedCommandExecutor, 'execute'>

export interface HardwareApiOptions {
  receiptPhoneKeys?:ReceiptPhoneKeys
  transactions: TransactionPort
  commands: CommandPort
  resolveContext(request: FastifyRequest): Promise<NormalizedOperationsRequestContext> | NormalizedOperationsRequestContext
  createRepository?(transaction: ScopedTransaction): HardwareRepository
}

class HardwareRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HardwareRequestError'
  }
}

class HardwareAccessDeniedError extends Error {
  constructor() {
    super('当前岗位无权执行此操作')
    this.name = 'HardwareAccessDeniedError'
  }
}

export const hardwareApiPlugin: FastifyPluginAsync<HardwareApiOptions> = async (app, options) => {
  await registerNativeHardware(app,options)
  app.get('/hardware/print-alerts', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    reply.header('cache-control', 'private, no-store')
    const data = await options.transactions.run(context.scope,
      tx => readPrintAlerts(tx, context.employeeId), { readOnly: true })
    return reply.send({ data })
  }))
  app.post('/hardware/ticket-payments/:paymentId/receipt',async(request,reply)=>handle(reply,async()=>{
    const context=await options.resolveContext(request)
    const paymentId=readUuid(readObject(request.params).paymentId,'paymentId')
    const body={paymentId}
    const check=(tx:ScopedTransaction)=>authorizeHardwarePrintSource(tx,context.employeeId,{kind:'ticketPayment',id:paymentId})
    const result=await options.commands.execute({...command(request,context,'ticket.receipt.print',body,codec()),
      authorizeReplay:async tx=>{await check(tx)}},async tx=>{
      const purchase=(await tx.query<{order_no:string;title:string}>(`SELECT r.public_id AS order_no,a.title
        FROM mbox.payments pay JOIN mbox.community_activity_registrations r
          ON (r.tenant_id,r.store_id,r.id)=(pay.tenant_id,pay.store_id,pay.activity_registration_id)
        JOIN mbox.community_activities a ON (a.tenant_id,a.store_id,a.id)=(r.tenant_id,r.store_id,r.activity_id)
        WHERE (pay.tenant_id,pay.store_id,pay.id)=($1,$2,$3)`,[tx.scope.tenantId,tx.scope.storeId,paymentId])).rows[0]
      const printer=new PrintTicketSourceRepository(tx,true,options.receiptPhoneKeys)
      const receipt=await printer.activityPaymentReceipt(paymentId)
      if(!purchase||!receipt)throw new HardwarePolicyError('未找到已收款门票')
      const requestId=randomUUID()
      const source=await appendOutboxMessage(tx,{aggregateType:'manual_print_request',aggregateId:requestId,aggregateVersion:1,
        eventType:'manual.ticket-receipt.requested.v1',payload:{paymentId,employeeId:context.employeeId}})
      const jobs=await printer.materializePurchaseReceipt(source,{...receipt,subtitle:'门票收款小票',
        lines:purchaseReceiptLines(receipt,purchase.order_no,purchase.title)})
      return outcome(context,'manual.ticket-receipt.queued.v1','manual_print_request',requestId,'打印门票收款小票',
        {requestId,jobIds:jobs.map(job=>job.id),status:'queued'})
    },async tx=>{await check(tx)})
    return reply.code(result.replayed?200:202).send({data:result.value,replayed:result.replayed})
  }))
  app.post('/hardware/operating-report', async(request,reply)=>handle(reply,async()=>{
    const context=await options.resolveContext(request)
    requireAny(context,['commercial.profit.view'])
    requireAny(context,['order.bill.print'])
    const body=readObject(request.body??{})
    const period=readEnum(body.period,['day','month','year']) as 'day'|'month'|'year'
    const anchorDate=readString(body.anchorDate,'anchorDate',10,10)
    try { profitPeriodRange(period,anchorDate) } catch { throw new HardwareRequestError('请选择有效经营期间') }
    let operatorLabel=''
    const execution=await options.commands.execute({
      ...command(request,context,'operating.report.print',body,codec()),
      transactionIsolation:'repeatable-read',
      retainReceipt:true,
    },async tx=>{
      const report=await new ProfitQueryService(options.transactions).getProfitReportInTransaction(tx,period,anchorDate)
      const requestId=randomUUID()
      const sourceId=await appendOutboxMessage(tx,{aggregateType:'manual_print_request',aggregateId:requestId,aggregateVersion:1,
        eventType:'manual.operating-report.requested.v1',payload:{period,anchorDate,asOf:report.asOf,employeeId:context.employeeId}})
      const jobs=await new PrintTicketSourceRepository(tx,true,options.receiptPhoneKeys).materializeManualOperatingReport(sourceId,operatorLabel,report)
      if(!jobs.length)throw new HardwarePolicyError('收银打印路由不可用，请检查原打印设备；经营数据未改变')
      return outcome(context,'manual.operating-report.queued.v1','manual_print_request',requestId,'打印经营汇总',
        {requestId,period,anchorDate,asOf:report.asOf,jobIds:jobs.map(job=>job.id),status:'queued'})
    },async tx=>{
      operatorLabel=await authorizeHardwarePrintSource(tx,context.employeeId,{kind:'operating',period,anchorDate})
    })
    return reply.code(execution.replayed?200:202).send({data:execution.value,replayed:execution.replayed})
  }))
  app.post('/operations/delivery-batches',async(request,reply)=>handle(reply,async()=>{
    const context=await options.resolveContext(request),body=readObject(request.body)
    requireAny(context,['kds.deliver'])
    if(!Array.isArray(body.items))throw new HardwareRequestError('请选择配送菜品')
    const items=body.items.map(value=>{const item=readObject(value);return {taskId:readUuid(item.taskId,'taskId'),quantity:optionalInteger(item.quantity,1,9999)??0}})
    const result=await options.commands.execute(command(request,context,'delivery.batch.create',body,codec()),async tx=>{
      const access=await new StaffAccessRepository(tx).resolve(context.employeeId)
      if(!access.permissions.includes('kds.deliver'))throw new HardwareAccessDeniedError()
      const batch=await new DeliveryBatchRepository(tx).create(context.employeeId,items)
      await assertEmployeeTableSessionAccess(tx,{employeeId:context.employeeId,tableSessionId:batch.tableSessionId,allTablePermissionCodes:['kds.deliver'],requiredPermissionCodes:['kds.deliver']})
      return outcome(context,'delivery.batch.ready.v1','delivery_batch',batch.id,'确认本批备齐',batch)
    },async tx=>{
      await new StaffAccessRepository(tx).assertPermission(context.employeeId,'kds.deliver')
    })
    return reply.code(result.replayed?200:202).send({data:result.value,replayed:result.replayed})
  }))
  app.post('/operations/order-items/:itemId/stock-return',async(request,reply)=>handle(reply,async()=>{
    const context=await options.resolveContext(request),body=readObject(request.body)
    requireAny(context,['inventory.receive'])
    const itemId=readUuid(readObject(request.params).itemId,'itemId')
    const result=await options.commands.execute({
      ...command(request,context,'order.stock-return',body,codec()),
      authorizeReplay:(tx,authorization)=>authorizeStockReturnReplay(tx,context.employeeId,itemId,authorization),
    },async tx=>{
      const source=await stockReturnSourceAccess(tx,context.employeeId,itemId)
      if(!source.visible)throw new HardwareSourceAccessDeniedError()
      try{
        const value=await new OrderStockReturnRepository(tx).record({orderItemId:itemId,employeeId:context.employeeId,
          quantity:optionalInteger(body.quantity,1,9999)??0,disposition:readEnum(body.disposition,['unmade','returned_unopened']) as 'unmade'|'returned_unopened',
          reason:readString(body.reason,'reason',1000,3),unopenedConfirmed:body.unopenedConfirmed===true})
        return {...outcome(context,'order.stock-return.recorded.v1','order_stock_return',value.id,body.reason,value),
          replayAuthorization:{version:1,itemId,returnId:value.id,workException:source.workException}}
      }catch(error){if(error instanceof InventoryConflictError)throw new OrderStockReturnConflictError(error.message);throw error}
    })
    return reply.code(result.replayed?200:201).send({data:result.value,replayed:result.replayed})
  }))
  app.post('/hardware/table-sessions/:sessionId/bill',async(request,reply)=>handle(reply,async()=>{
    const context=await options.resolveContext(request);requireAny(context,['order.bill.print'])
    const sessionId=readUuid(readObject(request.params).sessionId,'sessionId'),body={...readObject(request.body??{}),sessionId}
    let operatorLabel=''
    const result=await options.commands.execute(command(request,context,'table.bill.print',body,codec()),async tx=>{
      const id=randomUUID(),source=await appendOutboxMessage(tx,{aggregateType:'manual_print_request',aggregateId:id,aggregateVersion:1,eventType:'manual.table-bill.requested.v1',payload:{sessionId,employeeId:context.employeeId}})
      const jobs=await new PrintTicketSourceRepository(tx,true,options.receiptPhoneKeys).materializeManualTableBill(source,sessionId,operatorLabel)
      if(!jobs.length)throw new HardwarePolicyError('当前没有可用的账单打印路由，请在设备管理配置收银路由')
      return outcome(context,'manual.table-bill.queued.v1','manual_print_request',id,'订单中心整桌次账单',{requestId:id,jobCount:jobs.length,jobIds:jobs.map(job=>job.id),status:'queued'})
    },async tx=>{operatorLabel=await authorizeHardwarePrintSource(tx,context.employeeId,{kind:'table',id:sessionId})});return reply.code(result.replayed?200:201).send({data:result.value,replayed:result.replayed})
  }))
  app.post('/hardware/orders/:orderId/bill',async(request,reply)=>handle(reply,async()=>{
    const context=await options.resolveContext(request)
    requireAny(context,['order.bill.print'])
    const orderId=readUuid(readObject(request.params).orderId,'orderId'),body=readObject(request.body??{})
    let operatorLabel=''
    const execution=await options.commands.execute(command(request,context,'order.bill.print',body,codec()),async tx=>{
      const requestId=randomUUID()
      const sourceId=await appendOutboxMessage(tx,{aggregateType:'manual_print_request',aggregateId:requestId,aggregateVersion:1,
        eventType:'manual.order-bill.requested.v1',payload:{orderId,employeeId:context.employeeId}})
      const jobs=await new PrintTicketSourceRepository(tx,true,options.receiptPhoneKeys).materializeManualOrderBill(sourceId,orderId,operatorLabel)
      if(!jobs.length)throw new HardwarePolicyError('当前没有可用的账单打印路由；订单和收款未受影响')
      return outcome(context,'manual.order-bill.queued.v1','manual_print_request',requestId,'订单中心手动打印',
        {requestId,orderId,jobIds:jobs.map(job=>job.id),status:'queued'})
    },async tx=>{operatorLabel=await authorizeHardwarePrintSource(tx,context.employeeId,{kind:'order',id:orderId})})
    return reply.code(execution.replayed?200:202).send({data:execution.value,replayed:execution.replayed})
  }))
  for (const previewOnly of [false,true]) app.post(previewOnly ? '/hardware/business-days/:businessDate/report-preview' : '/hardware/business-days/:businessDate/report',async(request,reply)=>handle(reply,async()=>{
    const context=await options.resolveContext(request)
    requireAny(context,['order.bill.print'])
    const date=readString(readObject(request.params).businessDate,'businessDate',10,10)
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)throw new HardwareRequestError('请选择有效营业日')
    const body=readObject(request.body??{})
    const endDate=body.endDate===undefined?date:readString(body.endDate,'endDate',10,10)
    if(!/^\d{4}-\d{2}-\d{2}$/.test(endDate)||!Number.isFinite(Date.parse(endDate))||new Date(endDate).toISOString().slice(0,10)!==endDate||endDate<date||Date.parse(endDate)-Date.parse(date)>365*86400000)throw new HardwareRequestError('请选择有效起止营业日，最多366天；不会截断报表')
    const mode=body.mode??'summary',grouping=body.grouping??'none'
    if(!['summary','details','both'].includes(String(mode))||!['none','products','categories','bundles'].includes(String(grouping)))throw new HardwareRequestError('请选择有效打印内容')
    const reportOptions={mode,grouping} as DailyReportOptions
    if(previewOnly){
      const data=await options.transactions.run(context.scope,async tx=>{
        await authorizeHardwarePrintSource(tx,context.employeeId,{kind:'day',date})
        const snapshot=await readOperatingHistory(tx,{businessDate:date,endDate,table:'',employee:'',page:0,exportAll:true,allowFinancialSummary:true})
        const lines=buildDailyReportLines(snapshot,date,endDate,reportOptions)
        return {businessDate:date,endDate,...reportOptions,templateVersion:2,generatedAt:snapshot.generatedAt,
          orderCount:snapshot.orders.filter(order=>(order.businessDate??date)>=date).length,logicalRows:lines.length,
          estimatedPages:Math.max(1,Math.ceil(lines.length/60)),lines}
      },{readOnly:true,isolation:'repeatable-read'})
      return reply.send({data})
    }
    let operatorLabel=''
    const execution=await options.commands.execute(command(request,context,'business-day.report.print',body,codec()),async tx=>{
      const requestId=randomUUID()
      const sourceId=await appendOutboxMessage(tx,{aggregateType:'manual_print_request',aggregateId:requestId,aggregateVersion:1,
        eventType:'manual.daily-report.requested.v1',payload:{businessDate:date,endDate,...reportOptions,templateVersion:2,employeeId:context.employeeId}})
      const jobs=await new PrintTicketSourceRepository(tx,true,options.receiptPhoneKeys).materializeManualDailyReport(sourceId,date,operatorLabel,endDate,reportOptions)
      if(!jobs.length)throw new HardwarePolicyError('收银打印路由不可用；请在设备管理检查路由，营业日未结束')
      return outcome(context,'manual.daily-report.queued.v1','manual_print_request',requestId,'收银打印营业日报',
        {requestId,businessDate:date,endDate,jobIds:jobs.map(job=>job.id),status:'queued'})
    },async tx=>{operatorLabel=await authorizeHardwarePrintSource(tx,context.employeeId,{kind:'day',date})})
    return reply.code(execution.replayed?200:202).send({data:execution.value,replayed:execution.replayed})
  }))
  app.get('/hardware/print-ticket-policies', async (request,reply) => handle(reply,async()=>{
    const context=await options.resolveContext(request)
    requireAny(context,['hardware.manage','printer.manage'])
    const rows=await options.transactions.run(context.scope,readPrintTicketPolicies,{readOnly:true})
    return reply.send({data:rows})
  }))

  app.post('/hardware/print-ticket-policies', async (request,reply) => handle(reply,async()=>{
    const context=await options.resolveContext(request)
    requireAny(context,['hardware.manage','printer.manage'])
    const body=readObject(request.body)
    const ticketKind=readEnum(body.ticketKind,[...PRINT_TICKET_KINDS]) as PrintPolicyKind
    if(typeof body.enabled!=='boolean')throw new HardwareRequestError('enabled必须为布尔值')
    const enabled=body.enabled,copies=body.copies===null?null:optionalInteger(body.copies,1,5)
    if(copies===undefined)throw new HardwareRequestError('请指定1至5份或沿用路由')
    const reason=readString(body.reason,'reason',1000,3)
    const execution=await options.commands.execute(command(request,context,'print.ticket-policy.update',body,codec()),async tx=>{
      await lockPrintTicketPolicy(tx,ticketKind)
      const before=(await readPrintTicketPolicies(tx)).find(row=>row.ticketKind===ticketKind)
      await writePrintTicketPolicy(tx,{ticketKind,enabled,copies})
      return outcome(context,'print.ticket-policy.updated.v1','store',context.scope.storeId,reason,{ticketKind,enabled,copies},before)
    })
    return reply.send({data:execution.value,replayed:execution.replayed})
  }))

  const repository = (transaction: ScopedTransaction) => (
    options.createRepository?.(transaction) ?? new HardwareRepository(transaction)
  )

  // Authorization belongs before the receipt claim too. Workflow state checks
  // (failed/printed/retired) stay in the handler so recovery never re-executes work.
  const authorizeCurrent = async (tx: ScopedTransaction, context: NormalizedOperationsRequestContext, permissions: string[]) => {
    const access = await new StaffAccessRepository(tx).resolve(context.employeeId)
    const current = {...context, capabilities: access.permissions}
    requireAny(current, permissions)
    return current
  }
  const authorizePrintJob = async (tx: ScopedTransaction, context: NormalizedOperationsRequestContext, jobId: string, permission: string) => {
    const current = await authorizeCurrent(tx, context, [permission, 'printer.manage'])
    const original = await repository(tx).getById(jobId)
    if (!original) throw new HardwareNotFoundError('打印任务不存在')
    if (!printStationsFor(current).includes(original.stationCode)) throw new HardwareAccessDeniedError()
  }
  const authorizeDevice = async (tx: ScopedTransaction, context: NormalizedOperationsRequestContext, deviceId: string, permission: string, commandType?: string) => {
    const current = await authorizeCurrent(tx, context, [permission, 'printer.manage'])
    const printerOnly = !hasCapability(current, permission)
    if (printerOnly) {
      if (commandType && !['test_print', 'reconnect', 'ping'].includes(commandType)) throw new HardwareAccessDeniedError()
      const device = (await tx.query<{device_type: string}>(
        'SELECT device_type FROM mbox.devices WHERE tenant_id=$1 AND store_id=$2 AND id=$3',
        [context.scope.tenantId, context.scope.storeId, deviceId],
      )).rows[0]
      if (!device) throw new HardwareNotFoundError('设备不存在')
      if (device.device_type !== 'printer') throw new HardwareAccessDeniedError()
    }
    return printerOnly
  }

  app.get('/hardware/devices', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    requireAny(context, ['hardware.view', 'hardware.view_all', 'hardware.command', 'hardware.manage', 'printer.manage'])
    const printerManagerOnly = hasCapability(context, 'printer.manage')
      && !hasAnyCapability(context, ['hardware.view', 'hardware.view_all', 'hardware.command', 'hardware.manage'])
    const stations = printerManagerOnly ? undefined : deviceStationsFor(context)
    const data = await options.transactions.run(
      context.scope,
      (transaction) => repository(transaction).listDevices(stations),
      { readOnly: true },
    )
    return reply.send({ data: printerManagerOnly ? data.filter((device) => device.deviceType === 'printer') : data })
  }))

  app.get('/hardware/print-requests/:requestId', async(request,reply)=>handle(reply,async()=>{
    const context=await options.resolveContext(request)
    requireAny(context,['order.bill.print'])
    const requestId=readUuid(readObject(request.params).requestId,'requestId')
    const data=await options.transactions.run(context.scope,async tx=>{
      const source=(await tx.query<{id:string;message_type:string;payload:unknown}>(`
        SELECT id,message_type,payload FROM mbox.outbox_messages WHERE tenant_id=$1 AND store_id=$2
          AND aggregate_type='manual_print_request' AND aggregate_id=$3::uuid
          AND payload->>'employeeId'=$4::text
      `,[context.scope.tenantId,context.scope.storeId,requestId,context.employeeId])).rows[0]
      if(!source)throw new HardwareAccessDeniedError()
      const payload=readObject(source.payload)
      if(source.message_type==='manual.ticket-receipt.requested.v1')await authorizeHardwarePrintSource(tx,context.employeeId,{kind:'ticketPayment',id:readUuid(payload.paymentId,'paymentId')})
      else if(source.message_type==='manual.order-bill.requested.v1')await authorizeHardwarePrintSource(tx,context.employeeId,{kind:'order',id:readUuid(payload.orderId,'orderId')})
      else if(source.message_type==='manual.table-bill.requested.v1')await authorizeHardwarePrintSource(tx,context.employeeId,{kind:'table',id:readUuid(payload.sessionId,'sessionId')})
      else if(source.message_type==='manual.daily-report.requested.v1')await authorizeHardwarePrintSource(tx,context.employeeId,{kind:'day',date:readString(payload.businessDate,'businessDate',10,10)})
      else if(source.message_type==='manual.operating-report.requested.v1')await authorizeHardwarePrintSource(tx,context.employeeId,{kind:'operating',period:readEnum(payload.period,['day','month','year']) as 'day'|'month'|'year',anchorDate:readString(payload.anchorDate,'anchorDate',10,10)})
      else throw new HardwareSourceAccessDeniedError()

      return (await tx.query<{id:string;status:string;stationCode:string;failureCode:string|null}>(`
        SELECT id,status,station_code AS "stationCode",last_error_code AS "failureCode"
        FROM mbox.print_jobs WHERE tenant_id=$1 AND store_id=$2 AND source_outbox_message_id=$3
        ORDER BY created_at,id
      `,[context.scope.tenantId,context.scope.storeId,source.id])).rows
    },{readOnly:true})
    return reply.send({data})
  }))

  app.get('/hardware/print-jobs/summary', async(request,reply)=>handle(reply,async()=>{
    const context=await options.resolveContext(request)
    requireAny(context,['print.view','print.view_all','print.reprint','hardware.manage','printer.manage'])
    const stations=printStationsFor(context)
    const data=await options.transactions.run(context.scope,async tx=>{
      const row=(await tx.query<{total:string;actionable:string;as_of:string}>(`
        SELECT count(*)::text AS total,
          count(*) FILTER(WHERE $4::boolean OR (job.status='failed' AND $5::boolean))::text AS actionable,
          CURRENT_TIMESTAMP::text AS as_of
        FROM mbox.print_jobs job JOIN mbox.devices device
          ON (device.tenant_id,device.store_id,device.id)=(job.tenant_id,job.store_id,job.printer_device_id)
        WHERE job.tenant_id=$1 AND job.store_id=$2 AND job.station_code=ANY($3::text[])
          AND job.status IN ('failed','dead')`,[context.scope.tenantId,context.scope.storeId,stations,
        hasAnyCapability(context,['print.reprint','printer.manage']),hasCapability(context,'print.retry')])).rows[0]!
      const total=Number(row.total),action=Number(row.actionable)
      return {total,action,waiting:total-action,asOf:row.as_of}
    },{readOnly:true})
    return reply.send({data})
  }))

  app.get('/hardware/print-jobs', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    requireAny(context, ['print.view', 'print.view_all', 'print.reprint', 'hardware.manage', 'printer.manage'])
    const stations = printStationsFor(context)
    const query = readObject(request.query ?? {})
    const requestedStation = optionalEnum(query.station, ['bar', 'kitchen', 'cashier']) as HardwareStation | undefined
    if (requestedStation && !stations.includes(requestedStation)) throw new HardwareAccessDeniedError()
    const statuses = optionalCsv(query.status, ['pending', 'printing', 'printed', 'failed', 'dead', 'cancelled']) as PrintJobStatus[] | undefined
    const data = await options.transactions.run(
      context.scope,
      (transaction) => repository(transaction).listPrintJobs({
        stations: requestedStation ? [requestedStation] : stations,
        statuses,
        limit: optionalInteger(query.limit, 1, 200),
      }),
      { readOnly: true },
    )
    return reply.send({ data })
  }))

  app.get('/hardware/print-sources', async (request, reply) => handle(reply, async () => {
    const context=await options.resolveContext(request)
    requireAny(context,['hardware.manage','printer.manage'])
    const page=optionalInteger(readObject(request.query).page,0,2000)??0
    const data=await options.transactions.run(context.scope,async tx=>(await tx.query(`
      SELECT id,ticket_kind AS "ticketKind",status,attempts,last_error_code AS "lastErrorCode",
        created_at::text AS "createdAt",next_attempt_at::text AS "nextAttemptAt",job_count AS "jobCount"
      FROM mbox.print_source_jobs WHERE tenant_id=$1 AND store_id=$2
        AND status IN ('pending','retry','dead','skipped')
      ORDER BY CASE status WHEN 'dead' THEN 0 WHEN 'retry' THEN 1 ELSE 2 END,created_at DESC,id LIMIT 51 OFFSET $3`,
      [context.scope.tenantId,context.scope.storeId,page*50])).rows,{readOnly:true})
    return reply.send({ data: data.slice(0, 50), ...(data.length > 50 ? { hasMore: true } : {}) })
  }))

  app.post('/hardware/print-sources/:sourceId/retry', async (request, reply) => handle(reply, async () => {
    const context=await options.resolveContext(request)
    requireAny(context,['hardware.manage','printer.manage'])
    const body=readObject(request.body),sourceId=readUuid(readObject(request.params).sourceId,'sourceId')
    const reason=readString(body.reason,'reason',1000,3)
    const execution=await options.commands.execute(command(request,context,'print.source.retry',body,codec()),async tx=>{
      const updated=await tx.query<{id:string}>(`UPDATE mbox.print_source_jobs SET status='pending',attempts=0,
        next_attempt_at=clock_timestamp(),last_error_code=NULL
        WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND status IN ('retry','dead') RETURNING id`,
        [context.scope.tenantId,context.scope.storeId,sourceId])
      if(!updated.rows[0])throw new HardwareConflictError('仅失败的票据生成任务可重试；已完成或已跳过的任务不可重复生成')
      return outcome(context,'print.source.retried.v1','print_source',sourceId,reason,{id:sourceId,status:'pending'})
    })
    return reply.send({data:execution.value,replayed:execution.replayed})
  }))

  app.get('/hardware/printer-routes', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    requireAny(context, ['hardware.view_all', 'hardware.manage', 'printer.manage'])
    const data = await options.transactions.run(
      context.scope,
      (transaction) => repository(transaction).listPrinterRoutes(),
      { readOnly: true },
    )
    return reply.send({ data })
  }))

  app.get('/hardware/work', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    const stations = printStationsFor(context)
    const includeDelivery = context.capabilities.includes('work.delivery')
    if (stations.length === 0 && !includeDelivery) throw new HardwareAccessDeniedError()
    const data = await options.transactions.run(context.scope, async (transaction) => {
      const store = repository(transaction)
      return {
        production: stations.length > 0
          ? await store.listPrintJobs({ stations, statuses: ['pending', 'printing', 'failed', 'dead'], limit: 100 })
          : [],
        delivery: includeDelivery ? await store.listDeliveryWork(100) : [],
      }
    }, { readOnly: true })
    return reply.send({ data })
  }))

  app.post('/hardware/devices', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    const body = readObject(request.body)
    const reason = readString(body.reason, 'reason', 1000, 3)
    const deviceType = readEnum(body.deviceType, ['printer', 'kds_display', 'cash_drawer', 'headset', 'controller'])
    requireAny(context, ['hardware.manage', 'printer.manage'])
    if (!hasCapability(context, 'hardware.manage') && deviceType !== 'printer') throw new HardwareAccessDeniedError()
    const execution = await staffAuthorizedCommands(options.commands, context.employeeId, deviceType === 'printer' ? ['hardware.manage', 'printer.manage'] : 'hardware.manage', true).execute(command(request, context, 'hardware.device.create', body, codec()), async (transaction) => {
      const result = await repository(transaction).createDevice({
        code: readString(body.code, 'code', 64),
        name: readString(body.name, 'name', 120),
        deviceType: deviceType as never,
        stationCode: optionalEnum(body.stationCode, ['bar', 'kitchen', 'cashier', 'service']) as DeviceStation | undefined,
        capabilities: optionalStringArray(body.capabilities),
        configSnapshot: optionalObject(body.configSnapshot),
        printBridgeId: optionalUuid(body.printBridgeId, 'printBridgeId'),
        windowsQueueName: optionalString(body.windowsQueueName, 'windowsQueueName', 180),
        printProfile: optionalEnum(body.printProfile, ['escpos_58', 'escpos_80', 'windows_text']) as never,
      })
      return outcome(context, 'hardware.device.created.v1', 'device', result.id, reason, result)
    })
    return reply.code(execution.replayed ? 200 : 201).send({ data: execution.value, replayed: execution.replayed })
  }))

  app.patch('/hardware/devices/:deviceId', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    const body = readObject(request.body)
    const reason = readString(body.reason, 'reason', 1000, 3)
    requireAny(context, ['hardware.manage', 'printer.manage'])
    let printerManagerOnly = hasCapability(context, 'printer.manage') && !hasCapability(context, 'hardware.manage')
    const deviceId = readUuid(readObject(request.params).deviceId, 'deviceId')
    const execution = await options.commands.execute(command(request, context, 'hardware.device.update', body, codec()), async (transaction) => {
      const changed = await repository(transaction).updateDevice({
        id: deviceId,
        name: optionalString(body.name, 'name', 120),
        stationCode: optionalEnum(body.stationCode, ['bar', 'kitchen', 'cashier', 'service']) as DeviceStation | undefined,
        status: optionalEnum(body.status, ['active', 'paused', 'retired']) as never,
        printBridgeId: optionalUuid(body.printBridgeId, 'printBridgeId'),
        windowsQueueName: optionalString(body.windowsQueueName, 'windowsQueueName', 180),
        printProfile: optionalEnum(body.printProfile, ['escpos_58', 'escpos_80', 'windows_text']) as never,
        printerOnly: printerManagerOnly,
      })
      return outcome(
        context,
        'hardware.device.updated.v1',
        'device',
        changed.device.id,
        reason,
        changed.device,
        changed.before,
      )
    }, async tx => {
      printerManagerOnly = await authorizeDevice(tx, context, deviceId, 'hardware.manage')
    })
    return reply.send({ data: execution.value, replayed: execution.replayed })
  }))

  app.put('/hardware/printer-routes/:routeCode', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    requireAny(context, ['hardware.manage', 'printer.manage'])
    const body = readObject(request.body)
    const reason = readString(body.reason, 'reason', 1000, 3)
    const routeCode = readString(readObject(request.params).routeCode, 'routeCode', 64)
    const execution = await options.commands.execute(command(request, context, 'hardware.route.upsert', body, codec()), async (transaction) => {
      const store = repository(transaction)
      const before = await store.getPrinterRouteByCode(routeCode, true)
      const result = await store.upsertPrinterRoute({
        code: routeCode,
        name: readString(body.name, 'name', 120),
        stationCode: readEnum(body.stationCode, ['bar', 'kitchen', 'cashier']) as HardwareStation,
        productCategoryCode: optionalString(body.productCategoryCode, 'productCategoryCode', 64),
        printerDeviceId: readUuid(body.printerDeviceId, 'printerDeviceId'),
        copies: optionalInteger(body.copies, 1, 5),
        priority: optionalInteger(body.priority, 0, 1000),
        status: optionalEnum(body.status, ['active', 'paused', 'retired']) as never,
      })
      return outcome(context, 'hardware.route.configured.v1', 'printer_route', result.id, reason, result, before ?? undefined)
    })
    return reply.send({ data: execution.value, replayed: execution.replayed })
  }))

  app.post('/hardware/print-jobs/:jobId/retry', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    requireAny(context, ['print.retry', 'printer.manage'])
    const body = readObject(request.body)
    const reason = readString(body.reason, 'reason', 1000, 3)
    const jobId = readUuid(readObject(request.params).jobId, 'jobId')
    const execution = await options.commands.execute(command(request, context, 'print.job.retry', body, codec()), async (transaction) => {
      const result = await repository(transaction).retryPrintJob(jobId, context.employeeId, reason)
      return outcome(context, 'print.job.manual_retry.v1', 'print_job', result.id, reason, result)
    }, tx => authorizePrintJob(tx, context, jobId, 'print.retry'))
    return reply.send({ data: execution.value, replayed: execution.replayed })
  }))

  async function authorizeBar(tx: ScopedTransaction, employeeId: string) {
    const actor = await new StaffAccessRepository(tx).resolve(employeeId)
    if (!actor.permissions.includes('kds.prepare') || !resolveFulfillmentAllowedStations(actor.dataScopes).includes('bar')) {
      throw new HardwareAccessDeniedError()
    }
  }
  app.get('/hardware/bar-tickets', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    const query = readObject(request.query)
    const day = query.day === undefined ? context.businessDate : readString(query.day,'营业日',10,10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0,10) !== day) throw new HardwareRequestError('营业日无效')
    const table = optionalString(query.table,'桌号',64)
    const tickets = await options.transactions.run(context.scope, async tx => {
      await authorizeBar(tx,context.employeeId)
      return table ? barTicketHistory(tx,{day,table}) : []
    },{readOnly:true})
    return reply.header('cache-control','private, no-store').send({data:{day,tickets}})
  }))
  app.post('/hardware/bar-tickets/:jobId/reprint', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    const id = readUuid(readObject(request.params).jobId,'原票')
    const body = readObject(request.body)
    if (body.confirmMissingPaper !== true) throw new HardwareRequestError('请先核实吧台未出纸')
    const authorize = (tx:ScopedTransaction) => authorizeBar(tx,context.employeeId)
    const reason = '吧台现场确认原票未出纸'
    const execution = await options.commands.execute({
      ...command(request,context,'bar.ticket.reprint',body,codec()),authorizeReplay:authorize,
    },async tx => {
      const store = repository(tx)
      const job = await store.getById(id,true)
      if (!job || job.stationCode !== 'bar' || job.sourceType !== 'kds' || job.printSnapshot.kind !== 'bar_production'
        || job.printSnapshot.test === true || job.reprintOfJobId) throw new HardwareNotFoundError('未找到吧台原酒水制作单')
      const copy = await store.reprintPrintJob(id,context.employeeId,reason,commandIdempotencyKey(request),true)
      const result = {id:copy.id,originalId:id,status:copy.status,existing:copy.alreadyReprinted===true}
      return copy.alreadyReprinted ? {result,auditEvents:[],outboxMessages:[]} :
        outcome(context,'bar.ticket.reprinted.v1','print_job',copy.id,reason,result)
    },authorize)
    return reply.code(execution.replayed || execution.value.existing === true ? 200 : 202).send({data:execution.value,replayed:execution.replayed})
  }))
  app.post('/hardware/print-jobs/:jobId/reprint', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    requireAny(context, ['print.reprint', 'printer.manage'])
    const body = readObject(request.body)
    const reason = readString(body.reason, 'reason', 1000, 3)
    const jobId = readUuid(readObject(request.params).jobId, 'jobId')
    const execution = await options.commands.execute(command(request, context, 'print.job.reprint', body, codec()), async (transaction) => {
      const store = repository(transaction)
      const result = await store.reprintPrintJob(
        jobId,
        context.employeeId,
        reason,
        commandIdempotencyKey(request),
        ...(body.confirmMissingPaper === true ? [true] as const : []),
      )
      if (result.alreadyReprinted) return {result:{...result},auditEvents:[],outboxMessages:[]}
      return outcome(context, 'print.job.reprinted.v1', 'print_job', result.id, reason, result)
    }, tx => authorizePrintJob(tx, context, jobId, 'print.reprint'))
    return reply.send({ data: execution.value, replayed: execution.replayed })
  }))

  app.post('/hardware/devices/:deviceId/commands', async (request, reply) => handle(reply, async () => {
    const context = await options.resolveContext(request)
    const body = readObject(request.body)
    const commandType = readEnum(body.commandType, ['test_print', 'reconnect', 'ping', 'open_cash_drawer', 'restart'])
    let printerManagerOnly = hasCapability(context, 'printer.manage') && !hasCapability(context, 'hardware.command')
    requireAny(context, ['hardware.command', 'printer.manage'])
    if (printerManagerOnly && !['test_print', 'reconnect', 'ping'].includes(commandType)) throw new HardwareAccessDeniedError()
    const reason = readString(body.reason, 'reason', 1000, 3)
    const deviceId = readUuid(readObject(request.params).deviceId, 'deviceId')
    const execution = await options.commands.execute(command(request, context, 'hardware.command.request', body, codec()), async (transaction) => {
      const result = await repository(transaction).requestHardwareCommand({
        publicId: `hardware-command-${randomUUID()}`,
        deviceId,
        commandType: commandType as never,
        requestedByEmployeeId: context.employeeId,
        reason,
        payloadSnapshot: optionalObject(body.payloadSnapshot),
        printerOnly: printerManagerOnly,
      })
      return outcome(context, 'hardware.command.requested.v1', 'hardware_command', result.id, reason, result)
    }, async tx => {
      printerManagerOnly = await authorizeDevice(tx, context, deviceId, 'hardware.command', commandType)
    })
    return reply.code(execution.replayed ? 200 : 202).send({ data: execution.value, replayed: execution.replayed })
  }))
}

function command<Result>(
  request: FastifyRequest,
  context: NormalizedOperationsRequestContext,
  operationScope: string,
  body: Record<string, unknown>,
  resultCodec: JsonCodec<Result>,
) {
  const value = request.headers['idempotency-key'] ?? request.headers['x-idempotency-key']
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{8,128}$/.test(value)) {
    throw new HardwareRequestError('缺少有效的幂等键')
  }
  return {
    scope: context.scope,
    operationScope,
    idempotencyKey: value,
    requestFingerprint: createHash('sha256').update(JSON.stringify({
      employeeId: context.employeeId,
      method: request.method,
      url: request.url,
      body,
    })).digest('hex'),
    resultCodec,
  }
}

function outcome(
  context: NormalizedOperationsRequestContext,
  eventType: string,
  objectType: string,
  objectId: string,
  reasonValue: unknown,
  result: object,
  before?: object,
) {
  const reason = typeof reasonValue === 'string' && reasonValue.trim() ? reasonValue.trim() : '现场设备配置'
  return {
    result: result as Record<string, unknown>,
    auditEvents: [{
      actor: { type: 'employee' as const, employeeId: context.employeeId },
      action: eventType,
      objectType,
      objectId,
      businessDate: context.businessDate,
      reason,
      ...(before === undefined ? {} : { beforeData: before as JsonObject }),
      afterData: result as JsonObject,
    }],
    outboxMessages: [{
      aggregateType: objectType,
      aggregateId: objectId,
      aggregateVersion: 1,
      eventType,
      payload: { id: objectId },
    }],
  }
}

function deviceStationsFor(context: NormalizedOperationsRequestContext): DeviceStation[] | undefined {
  if (context.capabilities.includes('hardware.view_all') || context.capabilities.includes('hardware.manage')) return undefined
  const stations: DeviceStation[] = []
  if (context.capabilities.includes('work.bar')) stations.push('bar')
  if (context.capabilities.includes('work.kitchen')) stations.push('kitchen')
  if (context.capabilities.includes('work.cashier')) stations.push('cashier')
  if (context.capabilities.includes('work.delivery')) stations.push('service')
  return stations
}

function printStationsFor(context: NormalizedOperationsRequestContext): HardwareStation[] {
  if (context.capabilities.includes('print.view_all') || context.capabilities.includes('printer.manage')
    || context.capabilities.includes('hardware.manage')) return ['bar', 'kitchen', 'cashier']
  const stations: HardwareStation[] = []
  if (context.capabilities.includes('work.bar')) stations.push('bar')
  if (context.capabilities.includes('work.kitchen')) stations.push('kitchen')
  if (context.capabilities.includes('work.cashier')) stations.push('cashier')
  if (context.capabilities.includes('print.reprint')) stations.push('cashier')
  return stations
}

function commandIdempotencyKey(request: FastifyRequest): string {
  const value = request.headers['idempotency-key'] ?? request.headers['x-idempotency-key']
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{8,128}$/.test(value)) {
    throw new HardwareRequestError('缺少有效的幂等键')
  }
  return value
}

function requireAny(context: NormalizedOperationsRequestContext, capabilities: readonly string[]) {
  if (!hasAnyCapability(context, capabilities)) throw new HardwareAccessDeniedError()
}

function hasCapability(context: NormalizedOperationsRequestContext, capability: string) {
  return context.capabilities.includes(capability)
}

function hasAnyCapability(context: NormalizedOperationsRequestContext, capabilities: readonly string[]) {
  return capabilities.some((capability) => hasCapability(context, capability))
}

function codec<Result extends Record<string, unknown>>(): JsonCodec<Result> {
  return {
    encode: (value) => value as JsonObject,
    decode: (value) => readObject(value) as Result,
  }
}

function readObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HardwareRequestError('请求数据格式无效')
  return value as Record<string, unknown>
}

function optionalObject(value: unknown): JsonObject | undefined {
  if (value === undefined || value === null) return undefined
  return readObject(value) as JsonObject
}

function readString(value: unknown, field: string, maximum: number, minimum = 1) {
  if (typeof value !== 'string') throw new HardwareRequestError(`${field}格式无效`)
  const normalized = value.trim()
  if (normalized.length < minimum || normalized.length > maximum) throw new HardwareRequestError(`${field}格式无效`)
  return normalized
}

function optionalString(value: unknown, field: string, maximum: number) {
  if (value === undefined || value === null || value === '') return undefined
  return readString(value, field, maximum)
}

function readUuid(value: unknown, field: string) {
  const normalized = readString(value, field, 36, 36)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalized)) {
    throw new HardwareRequestError(`${field}格式无效`)
  }
  return normalized
}

function optionalUuid(value: unknown, field: string) {
  if (value === undefined || value === null || value === '') return undefined
  return readUuid(value, field)
}

function readEnum(value: unknown, choices: readonly string[]) {
  const normalized = readString(value, '枚举值', 64)
  if (!choices.includes(normalized)) throw new HardwareRequestError('枚举值无效')
  return normalized
}

function optionalEnum(value: unknown, choices: readonly string[]) {
  if (value === undefined || value === null || value === '') return undefined
  return readEnum(value, choices)
}

function optionalInteger(value: unknown, minimum: number, maximum: number) {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) throw new HardwareRequestError('整数参数无效')
  return parsed
}

function optionalCsv(value: unknown, choices: readonly string[]) {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw new HardwareRequestError('筛选参数无效')
  return value.split(',').map((item) => readEnum(item.trim(), choices))
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw new HardwareRequestError('capabilities格式无效')
  return value.map((item) => readString(item, 'capability', 64))
}

class OrderStockReturnConflictError extends HardwareConflictError {}
async function handle(reply: FastifyReply, operation: () => Promise<FastifyReply>) {
  try {
    return await operation()
  } catch (caught) {
    const error=caught instanceof NativeCommandNotCommittedError?caught.original:caught
    if (error instanceof NormalizedAuthenticationRequiredError || error instanceof StaffSessionNotFoundError) {
      return reply.code(401).send({ error: { code: 'AUTH_REQUIRED', message: '登录信息无效或已过期，请重新登录' } })
    }
    if (error instanceof StaffAccessDeniedError || error instanceof StaffNotFoundError) {
      return reply.code(403).send({ error: { code: 'HARDWARE_FORBIDDEN', message: '当前岗位无权执行此操作' } })
    }
    if (error instanceof HardwareAccessDeniedError || error instanceof HardwareSourceAccessDeniedError || error instanceof EmployeeTableAccessDeniedError) {
      return reply.code(403).send({ error: { code: 'HARDWARE_FORBIDDEN', message: error.message } })
    }
    if (error instanceof HardwareNotFoundError) {
      return reply.code(404).send({ error: { code: 'HARDWARE_NOT_FOUND', message: error.message } })
    }
    if (error instanceof InventoryReturnCostProjectionBusyError) return reply.code(503).send({error:{code:error.code,message:error.message,retryable:true}})
    if (error instanceof OrderStockReturnConflictError) return reply.code(409).send({error:{code:'STOCK_RETURN_CONFLICT',message:error.message}})
    if (error instanceof HardwareConflictError || error instanceof IdempotencyConflictError || error instanceof IdempotencyInProgressError) {
      return reply.code(409).send({ error: { code: 'HARDWARE_CONFLICT', message: error.message } })
    }
    if (error instanceof HardwareRequestError || error instanceof HardwarePolicyError) {
      return reply.code(400).send({ error: { code: 'HARDWARE_REQUEST_INVALID', message: error.message } })
    }
    if (error instanceof IdempotencyRecordError) {
      return reply.code(503).send({ error: { code: 'HARDWARE_TEMPORARILY_UNAVAILABLE', message: '设备服务暂时不可用' } })
    }
    return reply.code(500).send({ error: { code: 'HARDWARE_INTERNAL_ERROR', message: '设备服务暂时不可用' } })
  }
}
