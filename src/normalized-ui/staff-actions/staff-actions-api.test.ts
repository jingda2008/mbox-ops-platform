import { describe, expect, it, vi } from 'vitest'
import { StaffActionsApi, StaffActionsApiError } from './staff-actions-api'

describe('StaffActionsApi', () => {
  it('passes the server preview guard unchanged when submitting participant movement',async()=>{
    const guard={movementRevision:'0',sourceTableId:'table-a',sourceLocationVersion:7,sourceGuestCount:2,targetGuestCount:0,targetCapacity:8}
    const send=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({data:{movementGuard:guard}})))
      .mockResolvedValueOnce(new Response(JSON.stringify({data:{eventId:'event',targetTableSessionId:'new-target',movedParticipantCount:1,revokedGuestSessionCount:0,occurredAt:'2026-11-15T01:00:00Z',targetCapacityAtMovement:8,targetGuestCountBefore:0,targetGuestCountAfter:1},meta:{replayed:false}})))
      .mockImplementation(async()=>new Response(JSON.stringify({data:[]})))
    const stored=new Map<string,string>(),commandStorage={getItem:(k:string)=>stored.get(k)??null,setItem:(k:string,v:string)=>{stored.set(k,v)},removeItem:(k:string)=>{stored.delete(k)}}
    const api=new StaffActionsApi({fetch:send,staffSessionId:'bound-movement-session',commandStorage})
    const input={sourceTableSessionId:'source',movementKind:'participant_split' as const,targetTableId:'target',targetTableSessionId:null,movedGuestCount:1,participantPublicIds:['person']}
    const preview=await api.previewParticipantMovement(input)
    await api.moveParticipants({...input,reason:'现场核对',movementGuard:preview.movementGuard})
    expect(JSON.parse(String(send.mock.calls[1]![1]?.body))).toEqual({...input,reason:'现场核对',movementGuard:guard})
  })
  it('retries an uncertain member attendance with the original key and binds cancellation to its visit',async()=>{
    const visit={id:'visit-original',businessDate:'2026-09-26',checkedInAt:'2026-09-26T03:00:00Z',employeeName:'员工',status:'checked_in'}
    const send=vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('connection lost after commit'))
      .mockResolvedValueOnce(new Response(JSON.stringify({data:visit})))
      .mockResolvedValueOnce(new Response(JSON.stringify({data:{...visit,status:'cancelled'}})))
    let sequence=0
    const api=new StaffActionsApi({fetch:send,staffSessionId:'bound-session',createIdempotencyKey:()=>`visit-${++sequence}`})
    await expect(api.checkInMemberVisit('MBX-RETRY01','2026-09-26')).rejects.toMatchObject({code:'NETWORK_ERROR'})
    await expect(api.checkInMemberVisit('MBX-RETRY01','2026-09-26')).resolves.toMatchObject({id:'visit-original'})
    const headers=send.mock.calls.map(([,init])=>new Headers(init?.headers))
    expect(headers[0]!.get('idempotency-key')).toBe(headers[1]!.get('idempotency-key'))
    await api.cancelMemberVisit('MBX-RETRY01','2026-09-26','visit-original')
    expect(JSON.parse(String(send.mock.calls[2]![1]?.body))).toMatchObject({code:'MBX-RETRY01',visitId:'visit-original',businessDate:'2026-09-26'})
  })
  it('reports malformed or unavailable attendance reads without a false pending mutation',async()=>{
    const send=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({data:{}})))
      .mockResolvedValueOnce(new Response('unavailable',{status:503}))
    const api=new StaffActionsApi({fetch:send})
    await expect(api.loadMemberVisit('MBX-123456')).rejects.toMatchObject({code:'INVALID_RESPONSE'})
    await expect(api.loadMemberVisit('MBX-123456')).rejects.toMatchObject({message:'读取失败，请刷新重试'})
  })
  it('isolates bar requests while preserving the original kitchen command body for recovery',async()=>{
    const send=vi.fn<typeof fetch>().mockImplementation(async()=>new Response(JSON.stringify({data:{batchId:'batch',action:'release',quantity:0,released:true}}),{status:200}))
    const api=new StaffActionsApi({fetch:send,staffSessionId:'session'})
    const command={action:'release' as const,batchId:'batch',expectedOwnershipVersion:2}
    await api.runKitchenCommand('employee',command,'same-original-key')
    await api.runKitchenCommand('employee',command,'same-original-key','bar')
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual({employeeId:'employee',command})
    expect(JSON.parse(String(send.mock.calls[1][1]?.body))).toEqual({employeeId:'employee',command,stationCode:'bar'})
    expect(new Headers(send.mock.calls[1][1]?.headers).get('idempotency-key')).toBe('same-original-key')
    await api.loadKitchenBoard(undefined,'bar')
    expect(String(send.mock.calls[2][0])).toContain('/kitchen-board?station=bar')
    await api.loadKitchenHandoffPreview('batch','bar')
    expect(String(send.mock.calls[3][0])).toContain('/handoff-preview?batchId=batch&station=bar')
  })

  it('gives the same safe read recovery for JSON and non-JSON server failures', async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({error:{code:'INTERNAL_ERROR',message:'数据库连接异常'}}),{status:503}))
      .mockResolvedValueOnce(new Response('<h1>Gateway failure</h1>',{status:502}))
    const api = new StaffActionsApi({fetch:send})
    await expect(api.loadOperations()).rejects.toMatchObject({message:'读取失败，请刷新重试',status:503})
    await expect(api.loadOperations()).rejects.toMatchObject({message:'读取失败，请刷新重试',status:502})
  })

  it.each(['QUANTITY_UNAVAILABLE','QUANTITY_BATCH_NOT_ENABLED','SHARED_PICKUP_REQUIRED'])('clears definite %s without losing an in-progress original result',async(code)=>{
    const send=vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({error:{code,message:'本次数量未执行'}}),{status:409}))
      .mockResolvedValueOnce(new Response(JSON.stringify({error:{code:'IDEMPOTENCY_IN_PROGRESS',message:'处理中'}}),{status:409}))
      .mockResolvedValueOnce(new Response('{}',{status:200}))
    const action=code==='SHARED_PICKUP_REQUIRED'?'deliver':'complete'
    let sequence=0
    const api=new StaffActionsApi({fetch:send,createIdempotencyKey:()=>`correction-${++sequence}`})
    await expect(api.runKdsAction('task-1',action,2)).rejects.toMatchObject({code})
    expect(api.pendingKdsActions()).toHaveLength(0)
    await expect(api.runKdsAction('task-1',action,1)).rejects.toMatchObject({code:'IDEMPOTENCY_IN_PROGRESS'})
    expect(api.pendingKdsActions()).toMatchObject([{quantity:1}])
    await api.recoverKdsResults()
    const keys=send.mock.calls.map(([,init])=>new Headers(init?.headers).get('idempotency-key'))
    expect(keys[0]).not.toBe(keys[1]);expect(keys[2]).toBe(keys[1])
  })

  it('loads the complete read-only assisted catalog instead of the management first page', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 }))
    const api = new StaffActionsApi({ fetch: send })

    await expect(api.loadAssistedOrderCatalog()).resolves.toEqual([])

    expect(send).toHaveBeenCalledWith('/api/catalog/assisted-order-products', expect.objectContaining({
      method: 'GET', credentials: 'include',
    }))
  })

  it('uses the normalized table command contract and never reports success from a failed response', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      error: { code: 'CAPACITY_OVERRIDE_REASON_REQUIRED', message: '请填写加座说明' },
    }), { status: 422, headers: { 'content-type': 'application/json' } }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'open-key-0001' })

    await expect(api.openTable({ tableId: 'table-1', guestCount: 6 })).rejects.toMatchObject({
      code: 'CAPACITY_OVERRIDE_REASON_REQUIRED', status: 422,
    })
    expect(send).toHaveBeenCalledWith('/api/table-management/sessions/open', expect.objectContaining({
      method: 'POST', credentials: 'include',
    }))
    const headers = send.mock.calls[0]?.[1]?.headers as Headers
    expect(headers.get('x-idempotency-key')).toBe('staff-action-open-key-0001')
  })

  it('sends only the normalized recommendation occasion with an open-table command', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: {} }), { status: 201 }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'open-scene-key-0001' })

    await api.openTable({
      tableId: 'table-1',
      guestCount: 2,
      guestProfileSnapshot: { recommendationScene: 'friends' },
    })

    expect(send).toHaveBeenCalledWith('/api/table-management/sessions/open', expect.objectContaining({
      body: JSON.stringify({
        tableId: 'table-1',
        guestCount: 2,
        guestProfileSnapshot: { recommendationScene: 'friends' },
      }),
    }))
  })

  it('keeps the server reference on an unexpected order failure for staff escalation', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      error: {
        code: 'INTERNAL_ERROR',
        message: '服务暂时不可用，请稍后重试',
        referenceId: 'req-order-17',
      },
    }), { status: 500, headers: { 'content-type': 'application/json' } }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'order-error-key-0001' })

    await expect(api.submitAssistedOrder({
      tableSessionId: 'session-1',
      assistedOrderContextToken: 'T'.repeat(43),
      orderMode: 'paid',
      items: [{ productId: 'product-1', quantity: 1 }],
      settlementMode: 'immediate_payment',
    })).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      status: 500,
      referenceId: 'req-order-17',
      message: '本次操作结果尚未确认，请核对原操作后重试',
    })
  })

  it('marks a close as partial when begin-closing succeeded but close did not', async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: {} }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'CONFLICT', message: '状态已变化' } }), {
        status: 409, headers: { 'content-type': 'application/json' },
      }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'close-key-0001' })

    await expect(api.closeTable('session-1')).rejects.toEqual(expect.objectContaining({
      code: 'TABLE_CLOSE_PARTIAL', partialMutation: true,
    } satisfies Partial<StaffActionsApiError>))
    expect(send).toHaveBeenNthCalledWith(1, '/api/table-sessions/session-1/begin-closing', expect.any(Object))
    expect(send).toHaveBeenNthCalledWith(2, '/api/table-sessions/session-1/close', expect.any(Object))
    const beginHeaders = send.mock.calls[0]?.[1]?.headers as Headers
    const closeHeaders = send.mock.calls[1]?.[1]?.headers as Headers
    expect(beginHeaders.get('idempotency-key')).toBe('staff-close-session-1-begin')
    expect(closeHeaders.get('idempotency-key')).toBe('staff-close-session-1-complete')
  })

  it('resumes an already-closing table without trying to begin closing twice', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: {} }), { status: 200 }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'close-key-0002' })

    await api.closeTable('session-1', 'closing')

    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('/api/table-sessions/session-1/close', expect.any(Object))
    const headers = send.mock.calls[0]?.[1]?.headers as Headers
    expect(headers.get('idempotency-key')).toBe('staff-close-session-1-complete')
  })

  it('uses the explicit customer-left turnover command instead of pretending the table was paid', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      data: { eventId: 'turnover-1' }, meta: { replayed: false },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'turnover-key-0001' })

    await api.closeTableAfterCustomerLeft('session-1', '顾客已离店，收款没有明确成功结果')

    const [url, request] = send.mock.calls[0]!
    expect(url).toBe('/api/table-sessions/session-1/close-after-customer-left')
    expect(request?.method).toBe('POST')
    expect(new Headers(request?.headers).get('idempotency-key')).toBe('staff-customer-left-turnover-session-1-turnover-key-0001')
    expect(request?.body).toBe(JSON.stringify({ reasonNote: '顾客已离店，收款没有明确成功结果' }))
  })

  it('loads and updates staff reservations through normalized routes', async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: {} }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: {} }), { status: 200 }))
    const api = new StaffActionsApi({ fetch: send })

    await expect(api.loadReservations()).resolves.toEqual([])
    await api.actOnReservation('reservation-1', 'confirm')
    await api.actOnReservation('reservation-1', 'complete')

    expect(send).toHaveBeenNthCalledWith(1, '/api/staff/reservations', expect.objectContaining({ method: 'GET' }))
    expect(send).toHaveBeenNthCalledWith(2, '/api/staff/reservations/reservation-1/confirm', expect.objectContaining({ method: 'POST' }))
    expect(send).toHaveBeenNthCalledWith(3, '/api/staff/reservations/reservation-1/complete', expect.objectContaining({ method: 'POST' }))
  })

  it('requests carryover and explicit history reservation scopes without substituting browser dates', async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }))
    const api = new StaffActionsApi({ fetch: send })

    await api.loadReservations({ range: 'carryover' })
    await api.loadReservations({
      range: 'history', from: '2026-08-20T16:00:00.000Z', to: '2026-08-22T16:00:00.000Z',
    })

    expect(send.mock.calls[0]?.[0]).toBe('/api/staff/reservations?range=carryover')
    expect(String(send.mock.calls[1]?.[0])).toContain('range=history')
    expect(String(send.mock.calls[1]?.[0])).toContain('from=2026-08-20T16%3A00%3A00.000Z')
  })

  it('requests carryover and explicit history reservation scopes without substituting browser dates', async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }))
    const api = new StaffActionsApi({ fetch: send })

    await api.loadReservations({ range: 'carryover' })
    await api.loadReservations({
      range: 'history', from: '2026-08-20T16:00:00.000Z', to: '2026-08-22T16:00:00.000Z',
    })

    expect(send.mock.calls[0]?.[0]).toBe('/api/staff/reservations?range=carryover')
    expect(String(send.mock.calls[1]?.[0])).toContain('range=history')
    expect(String(send.mock.calls[1]?.[0])).toContain('from=2026-08-20T16%3A00%3A00.000Z')
  })

  it('sends only supported KDS actions to the authoritative KDS endpoint', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: {} }), { status: 200 }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'kds-key-0001' })

    await api.runKdsAction('task-1', 'deliver')
    expect(send).toHaveBeenCalledWith('/api/commerce/kds/task-1/actions', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ action: 'deliver' }),
    }))

    await api.cancelKdsTask('task-2', '上一营业日误留任务，现场已核对')
    expect(send).toHaveBeenLastCalledWith('/api/commerce/kds/task-2/manager-cancel', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        reasonCode: 'prior_business_day_cleanup',
        reasonNote: '上一营业日误留任务，现场已核对',
      }),
    }))

    await api.runKdsAction('task-3', 'remake')
    expect(send).toHaveBeenLastCalledWith('/api/commerce/kds/task-3/remake', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        reasonCode: 'production_remake',
        reasonNote: '现场确认后重新制作',
      }),
    }))
  })

  it('reuses an uncertain KDS attempt and gives distinct actions their own key', async () => {
    const send = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockImplementation(async () => new Response(JSON.stringify({ data: {} }), { status: 200 }))
    let count = 0
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => `attempt-${++count}` })
    await expect(api.runKdsAction('task-a', 'deliver')).rejects.toThrow()
    await api.runKdsAction('task-b', 'complete')
    await api.runKdsAction('task-a', 'deliver')
    const keys = send.mock.calls.map((call) => new Headers(call[1]?.headers).get('idempotency-key'))
    expect(keys).toEqual(['staff-action-attempt-1', 'staff-action-attempt-2', 'staff-action-attempt-1'])
    await api.runKdsAction('task-a', 'remake')
    expect(new Headers(send.mock.calls[3]?.[1]?.headers).get('idempotency-key')).toBe('staff-action-attempt-3')
  })

  it('restores the exact partial KDS command across a reload before allowing a different quantity',async()=>{
    const values=new Map<string,string>()
    const commandStorage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value)},removeItem:(key:string)=>{values.delete(key)}}
    const send=vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('response lost')).mockImplementation(async()=>new Response(JSON.stringify({data:{}}),{status:200}))
    const first=new StaffActionsApi({fetch:send,commandStorage,createIdempotencyKey:()=> 'original-quantity'})
    await expect(first.runKdsAction('task-q','complete',2)).rejects.toThrow()
    const restored=new StaffActionsApi({fetch:send,commandStorage,createIdempotencyKey:()=> 'next-quantity'})
    expect(restored.pendingKdsActions()).toEqual([{taskId:'task-q',action:'complete',quantity:2}])
    await expect(restored.runKdsAction('task-q','complete',1)).rejects.toMatchObject({code:'KDS_ORIGINAL_COMMAND_PENDING'})
    expect(send).toHaveBeenCalledTimes(1)
    await restored.recoverKdsResults()
    expect(send.mock.calls[1][1]?.body).toBe(send.mock.calls[0][1]?.body)
    expect(new Headers(send.mock.calls[1][1]?.headers).get('idempotency-key')).toBe('staff-action-original-quantity')
    expect(restored.pendingKdsActions()).toEqual([])
    await restored.runKdsAction('task-q','complete',1)
    expect(new Headers(send.mock.calls[2][1]?.headers).get('idempotency-key')).toBe('staff-action-next-quantity')
    expect(JSON.parse(String(send.mock.calls[2][1]?.body))).toEqual({action:'complete',quantity:1})
  })

  it('binds assisted ordering to the current table context and sends gift mode without a client authority id', async () => {
    const token = 'T'.repeat(43)
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { token } }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'order-1', orderMode: 'gift', totalAmountMinor: 0, currency: 'CNY',
        amounts: { grossAmount: 6800, discountAmount: 0, giftAmount: 6800, payableAmount: 0 },
        paymentNextStep: { status: 'deferred', action: 'settle_table_later' },
      }), { status: 201 }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'gift-key-0001' })

    await expect(api.issueAssistedOrderContext({ tableSessionId: 'session-1' })).resolves.toBe(token)
    await api.submitAssistedOrder({
      tableSessionId: 'session-1', assistedOrderContextToken: token, orderMode: 'gift',
      giftReason: '生日关怀', items: [{ productId: 'product-1', quantity: 1 }],
      settlementMode: 'table_tab',
    })

    expect(send).toHaveBeenNthCalledWith(1, '/api/commerce/assisted-order-contexts', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ tableSessionId: 'session-1' }),
    }))
    const orderRequest = send.mock.calls[1]?.[1]
    const headers = orderRequest?.headers as Headers
    expect(headers.get('x-assisted-order-context')).toBe(token)
    expect(headers.get('idempotency-key')).toBe('staff-order-gift-key-0001')
    expect(orderRequest?.body).toBe(JSON.stringify({
      tableSessionId: 'session-1', assistedOrderContextToken: token, orderMode: 'gift',
      giftReason: '生日关怀', items: [{ productId: 'product-1', quantity: 1 }],
      settlementMode: 'table_tab',
    }))
    expect(String(orderRequest?.body)).not.toContain('sourceId')
  })

  it('accepts a batch root without inventing an original order and retains explicit manual retry identity',async()=>{
    const action={paymentId:'batch-root',paymentPublicId:'BATCH-ROOT',orderPublicId:null,payableKind:'order_batch',status:'pending',presentation:'qr',expiresAt:'2026-09-11T10:00:00Z',payload:{qrCodeUrl:'isolated-test'}}
    const send=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({data:{providerAction:action}}),{status:201})).mockRejectedValue(new TypeError('response lost'))
    const api=new StaffActionsApi({fetch:send,createIdempotencyKey:()=> 'batch-api-test'})
    const orderIds=['22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333']
    await expect(api.createOnlinePayment({orderId:orderIds[0]!,orderIds,amountMinor:1500,provider:'postar',method:'native_qr'})).resolves.toEqual(action)
    expect(JSON.parse(String(send.mock.calls[0]![1]!.body))).toMatchObject({orderIds,amountMinor:1500})
    const input={orderId:orderIds[0]!,orderIds,amountMinor:1500,provider:'cash' as const,receiptReference:'cash-same-receipt',idempotencyKey:'manual-same-operation'}
    await expect(api.recordManualPayment(input)).rejects.toThrow()
    await expect(api.recordManualPayment(input)).rejects.toThrow()
    expect(new Headers(send.mock.calls[1]![1]!.headers).get('idempotency-key')).toBe('manual-same-operation')
    expect(new Headers(send.mock.calls[2]![1]!.headers).get('idempotency-key')).toBe('manual-same-operation')
  })

  it('accepts confirmed barcode receipts only for the matching root payment and status', async () => {
    const action = { paymentId:'batch', paymentPublicId:'BATCH-RECEIPT', payableKind:'order_batch', orderPublicId:null,
      status:'resolved', terminalPaymentStatus:'succeeded', presentation:'barcode', expiresAt:'2026-12-03T12:00:00Z', payload:null }
    const data = { id:action.paymentId, publicId:action.paymentPublicId, status:'succeeded', providerAction:action }
    const send = vi.fn<typeof fetch>()
    const api = new StaffActionsApi({fetch:send})
    const input = {orderId:'order', provider:'postar' as const, method:'auth_code' as const, customerAuthCode:'250000000000000000'}
    send.mockResolvedValueOnce(Response.json({data}))
    await expect(api.createOnlinePayment(input)).resolves.toEqual(action)
    for (const different of [{id:'other'}, {publicId:'other'}, {status:'pending'}]) {
      send.mockResolvedValueOnce(Response.json({data:{...data, ...different}}))
      await expect(api.createOnlinePayment(input)).rejects.toThrow('回执不匹配')
    }
  })

  it('starts exactly the staff-selected payment path for the assisted order', async () => {
    const providerAction = {
      paymentId: '11111111-1111-4111-8111-111111111111',
      paymentPublicId: 'PSTAFF0001',
      orderPublicId: 'OSTAFF0001',
      status: 'pending',
      presentation: 'barcode',
      expiresAt: '2026-08-13T13:05:00.000Z',
      payload: { providerState: 'processing' },
    }
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      data: { providerAction }, meta: { replayed: false },
    }), { status: 201, headers: { 'content-type': 'application/json' } }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'payment-key-0001' })

    await expect(api.createOnlinePayment({
      orderId: '22222222-2222-4222-8222-222222222222',
      provider: 'postar',
      method: 'auth_code',
      customerAuthCode: '134567890123456789',
    })).resolves.toEqual(providerAction)

    const [, request] = send.mock.calls[0]!
    expect(send.mock.calls[0]?.[0]).toBe('/api/payments')
    expect(new Headers(request?.headers).get('idempotency-key')).toBe('staff-payment-payment-key-0001')
    expect(JSON.parse(String(request?.body))).toEqual({
      orderId: '22222222-2222-4222-8222-222222222222',
      provider: 'postar',
      method: 'auth_code',
      customerAuthCode: '134567890123456789',
    })
  })

  it('requires an explicit nullable unresolved payment id in the table collection response', async () => {
    const paymentId = '11111111-1111-4111-8111-111111111111'
    const valid = {
      id: '22222222-2222-4222-8222-222222222222',
      publicId: 'ORDER-A01-0001',
      currency: 'CNY',
      paymentStatus: 'unpaid',
      outstandingAmountMinor: 2_000,
      hasOnlinePaymentInProgress: true,
      unresolvedOnlinePaymentId: paymentId,
    }
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [valid] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{
        ...valid,
        unresolvedOnlinePaymentId: undefined,
      }] }), { status: 200 }))
    const api = new StaffActionsApi({ fetch: send })

    await expect(api.loadTablePaymentOrders?.('33333333-3333-4333-8333-333333333333')).resolves.toEqual([valid])
    await expect(api.loadTablePaymentOrders?.('33333333-3333-4333-8333-333333333333')).rejects.toMatchObject({
      code: 'INVALID_TABLE_PAYMENT_RESPONSE',
    })
  })

  it('reads only product delivery progress from the active table order-details endpoint', async () => {
    const valid = {
      publicId: 'ORDER-A01-0001',
      paymentStatus: 'partially_refunded', totalAmountMinor: 3600,
      items: [{
        id: '22222222-2222-4222-8222-222222222222',
        productName: '金汤力',
        quantity: 2,
        fulfillmentStation: 'bar',
        fulfillmentStatus: 'ready_for_delivery',
        includedInBundle: false, unitPriceMinor: 1800, totalAmountMinor: 3600,
        refundedAmountMinor: 1800,
      }],
    }
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [valid] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{
        ...valid,
        items: [{ ...valid.items[0], fulfillmentStatus: 'made_up' }],
      }] }), { status: 200 }))
    const api = new StaffActionsApi({ fetch: send })

    await expect(api.loadTableOrderDetails?.('33333333-3333-4333-8333-333333333333')).resolves.toEqual([valid])
    await expect(api.loadTableOrderDetails?.('33333333-3333-4333-8333-333333333333')).rejects.toMatchObject({
      code: 'INVALID_TABLE_ORDER_DETAILS_RESPONSE',
    })
    expect(send.mock.calls[0]?.[0]).toBe('/api/commerce/table-sessions/33333333-3333-4333-8333-333333333333/order-details')
  })

  it('records confirmed table cash collection through the existing audited manual-payment command', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      data: { id: '11111111-1111-4111-8111-111111111111', status: 'succeeded' },
      meta: { replayed: false },
    }), { status: 201, headers: { 'content-type': 'application/json' } }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'cash-key-0001' })

    await api.recordManualPayment({
      orderId: '22222222-2222-4222-8222-222222222222',
      provider: 'cash',
      receiptReference: 'CASH-A01-20260827203000-1234abcd',
    })

    const [url, request] = send.mock.calls[0]!
    expect(url).toBe('/api/payments/manual')
    expect(request?.method).toBe('POST')
    expect(new Headers(request?.headers).get('idempotency-key')).toBe('staff-manual-payment-cash-key-0001')
    expect(JSON.parse(String(request?.body))).toEqual({
      orderId: '22222222-2222-4222-8222-222222222222',
      provider: 'cash',
      method: 'cash',
      receiptReference: 'CASH-A01-20260827203000-1234abcd',
    })
  })

  it('queries the original provider payment instead of creating another charge', async () => {
    const paymentId = '11111111-1111-4111-8111-111111111111'
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      data: { id: paymentId, status: 'succeeded' }, meta: { replayed: false },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'query-key-0001' })

    await expect(api.queryOnlinePayment(paymentId)).resolves.toBe('succeeded')
    const [url, request] = send.mock.calls[0]!
    expect(url).toBe(`/api/payments/${paymentId}/provider-query`)
    expect(new Headers(request?.headers).get('idempotency-key')).toBe('staff-payment-query-query-key-0001')
    expect(request?.method).toBe('POST')
  })

  it('records an explicit unresolved-payment release before a waiter retries collection', async () => {
    const paymentId = '11111111-1111-4111-8111-111111111111'
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      data: { id: paymentId, status: 'pending', retryReleasedAt: '2026-08-26T10:00:00.000Z' },
      meta: { replayed: false },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'query-close-key-0001' })

    await api.releaseUnresolvedPaymentForRetry(paymentId, '顾客未确认到账，保留旧支付待核对并重新收款')

    const [url, request] = send.mock.calls[0]!
    expect(url).toBe(`/api/payments/${paymentId}/retry-release`)
    expect(request?.method).toBe('POST')
    expect(new Headers(request?.headers).get('idempotency-key')).toBe(`staff-payment-retry-release-${paymentId}-query-close-key-0001`)
    expect(request?.body).toBe(JSON.stringify({ reason: '顾客未确认到账，保留旧支付待核对并重新收款' }))
  })

  it('only reads the persisted payment outcome for the assisted order auto-refresh', async () => {
    const paymentId = '11111111-1111-4111-8111-111111111111'
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      data: { id: paymentId, status: 'succeeded' },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const api = new StaffActionsApi({ fetch: send })

    await expect(api.loadOnlinePaymentStatus(paymentId)).resolves.toBe('succeeded')
    const [url, request] = send.mock.calls[0]!
    expect(url).toBe(`/api/payments/${paymentId}/status`)
    expect(request?.method).toBe('GET')
    expect(new Headers(request?.headers).get('idempotency-key')).toBeNull()
  })

  it('keeps the table observation contract aligned with the server and reuses the saved urgency choice', async () => {
    const draft = {
      publicId: 'observation-0001', status: 'draft', inputKind: 'text', rawContent: '红色那杯太甜',
      parseConfidence: 0.98, needsImmediateAction: true, serviceTaskId: null,
      candidates: [{
        id: 'candidate-1', mentionIndex: 0, rawMention: '红色那杯', orderItemId: 'item-1',
        productId: 'product-1', productName: '暮色鸡尾酒', rank: 1, confidence: 0.98, matchKind: 'search_text',
      }],
      clarificationRequired: false, clarificationPrompt: null,
    }
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: draft }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: {
        publicId: draft.publicId, status: 'confirmed', serviceTaskId: 'task-1', events: [],
      } }), { status: 200 }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'observation-key-0001' })

    await expect(api.parseObservation({
      tableSessionId: 'session-1', rawContent: draft.rawContent, needsImmediateAction: true,
    })).resolves.toEqual(draft)
    await expect(api.confirmObservation({
      observationPublicId: draft.publicId,
      candidateId: 'candidate-1', confidence: 0.96, rawExcerpt: draft.rawContent,
      expressionKind: 'customer_quote', eventType: 'too_sweet', degree: 'most',
    })).resolves.toEqual({ publicId: draft.publicId, status: 'confirmed', serviceTaskId: 'task-1' })

    expect(send.mock.calls[0]?.[0]).toBe('/api/staff/table-sessions/session-1/observations/parse')
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual({
      inputKind: 'text', rawContent: draft.rawContent, needsImmediateAction: true,
    })
    expect(send.mock.calls[1]?.[0]).toBe('/api/staff/observations/observation-0001/confirm')
    expect(JSON.parse(String(send.mock.calls[1]?.[1]?.body))).toEqual({ events: [{
      expressionKind: 'customer_quote', scopeKind: 'product', eventType: 'too_sweet', degree: 'most', reasonCode: null,
      candidateId: 'candidate-1', confidence: 0.96, rawExcerpt: draft.rawContent,
    }] })
  })

  it('loads authoritative recent observations and sends an append-only correction with a reason', async () => {
    const event = {
      id: '83000000-0000-4000-8000-000000000011',
      eventGroupId: '83000000-0000-4000-8000-000000000012', revision: 1,
      expressionKind: 'customer_quote', scopeKind: 'product', eventType: 'too_sweet', degree: 'most',
      reasonCode: null, seatLabel: null, customerId: null, productId: '83000000-0000-4000-8000-000000000013',
      productName: '暮色鸡尾酒', orderItemId: '83000000-0000-4000-8000-000000000014',
      selectedCandidateId: '83000000-0000-4000-8000-000000000015', confidence: 0.96,
      rawExcerpt: '客人说红色那杯太甜', needsImmediateAction: true,
      serviceTaskId: '83000000-0000-4000-8000-000000000016', createdAt: '2026-08-16T12:00:00.000Z',
    } as const
    const history = {
      items: [{
        publicId: 'observation-history-0001', inputKind: 'text', rawContent: event.rawExcerpt,
        parseConfidence: 0.96, needsImmediateAction: true, serviceTaskId: event.serviceTaskId,
        serviceTaskStatus: 'assigned', recordedBy: '服务员A', confirmedBy: '服务员A',
        confirmedAt: event.createdAt, events: [event], revisions: [],
      }],
      permissions: { canCorrect: true, canViewRaw: true },
    }
    const revised = { ...event, revision: 2, eventType: 'praise' }
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: history }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: revised }), { status: 200 }))
    const api = new StaffActionsApi({ fetch: send, createIdempotencyKey: () => 'observation-revise-key-0001' })

    await expect(api.loadRecentObservations('session-1')).resolves.toEqual(history)
    await expect(api.reviseObservation({
      observationPublicId: history.items[0].publicId,
      eventId: event.id,
      reason: '客人补充说明，实际是称赞',
      replacement: {
        expressionKind: 'customer_quote', scopeKind: 'product', eventType: 'praise', degree: null,
        reasonCode: null, seatLabel: null, customerId: null, candidateId: event.selectedCandidateId,
        productId: event.productId, confidence: event.confidence, rawExcerpt: event.rawExcerpt,
      },
    })).resolves.toMatchObject({ revision: 2, eventType: 'praise' })

    expect(send.mock.calls[0]?.[0]).toBe('/api/staff/table-sessions/session-1/observations/recent')
    expect(send.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ method: 'GET' }))
    expect(send.mock.calls[1]?.[0]).toBe(`/api/staff/observations/${history.items[0].publicId}/events/${event.id}/revise`)
    const reviseRequest = send.mock.calls[1]?.[1]
    expect(new Headers(reviseRequest?.headers).get('idempotency-key')).toBe('staff-observation-revise-observation-revise-key-0001')
    expect(JSON.parse(String(reviseRequest?.body))).toMatchObject({
      reason: '客人补充说明，实际是称赞', replacement: { eventType: 'praise', candidateId: event.selectedCandidateId },
    })
  })

  it('fails closed when an observation response does not match the typed contract', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      data: { publicId: 'observation-0002', status: 'draft', overallConfidence: 0.9 },
    }), { status: 201 }))
    const api = new StaffActionsApi({ fetch: send })

    await expect(api.parseObservation({
      tableSessionId: 'session-1', rawContent: '记录原话', needsImmediateAction: false,
    })).rejects.toMatchObject({ code: 'INVALID_OBSERVATION_RESPONSE' })
  })

  it('loads and modifies only an existing table recommendation through the strict staff contract',async()=>{
    const session={
      recommendationPublicId:'recommendation-1',tableSessionId:'session/1',createdAt:'2026-08-16T01:00:00.000Z',
      options:[
        { productId:'product-1',productName:'舒适方案',rank:1,tier:'comfortable',amountMinor:12800,currency:'CNY' },
        { productId:'product-2',productName:'完整体验',rank:2,tier:'enhanced',amountMinor:16800,currency:'CNY' },
      ],
    }
    const modification={
      eventId:'event-1',recommendationPublicId:'recommendation-1',tableSessionId:'session/1',
      sourceProductId:'product-1',sourceProductName:'舒适方案',targetProductId:'product-2',targetProductName:'完整体验',
      reasonCode:'customer_request',employeeId:'employee-1',occurredAt:'2026-08-16T01:01:00.000Z',
    }
    const send=vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data:session }),{ status:200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data:modification }),{ status:201 }))
    const api=new StaffActionsApi({ fetch:send,createIdempotencyKey:()=> 'recommendation-key-0001' })
    await expect(api.loadTableRecommendation('session/1')).resolves.toEqual(session)
    await expect(api.modifyTableRecommendation({
      recommendationPublicId:'recommendation-1',sourceProductId:'product-1',targetProductId:'product-2',
      reasonCode:'customer_request',
    })).resolves.toEqual(modification)
    expect(send.mock.calls[0]?.[0]).toBe('/api/staff/customer-experience/recommendations?tableSessionId=session%2F1')
    const [url,request]=send.mock.calls[1]!
    expect(url).toBe('/api/staff/customer-experience/recommendations/recommendation-1/modifications')
    expect(new Headers(request?.headers).get('idempotency-key'))
      .toBe('staff-recommendation-modification-recommendation-key-0001')
    expect(JSON.parse(String(request?.body))).toEqual({
      sourceProductId:'product-1',targetProductId:'product-2',reasonCode:'customer_request',
    })
  })
})

it('isolates pending kitchen commands between employees without requiring assisted ordering', async () => {
  const stored = new Map<string, string>()
  const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value) } }
  let actor = 'chef-a', offline = true
  const sent: Array<{ key: string | null; body: string }> = []
  const send = vi.fn<typeof fetch>(async (url, init) => {
    if (url === '/api/operations') return new Response(JSON.stringify({ data: { actor: { id: actor }, tasks: [], tables: [] } }))
    sent.push({ key: new Headers(init?.headers).get('idempotency-key'), body: String(init?.body) })
    if (offline) throw new Error('lost response')
    return new Response('{}')
  })
  const a = new StaffActionsApi({ fetch: send, commandStorage: storage, createIdempotencyKey: () => 'original' })
  await a.loadOperations(); await expect(a.runKdsAction('task-1', 'complete', 1)).rejects.toThrow()
  actor = 'chef-b'
  const b = new StaffActionsApi({ fetch: send, commandStorage: storage })
  await b.loadOperations(); expect(b.pendingKdsActions()).toEqual([]); await b.recoverKdsResults()
  expect(sent).toHaveLength(1)
  actor = 'chef-a'; offline = false
  const restored = new StaffActionsApi({ fetch: send, commandStorage: storage })
  await restored.loadOperations(); expect(restored.pendingKdsActions()).toMatchObject([{ taskId: 'task-1', quantity: 1 }])
  await restored.recoverKdsResults(); expect(sent[1]).toEqual(sent[0]); expect(restored.pendingKdsActions()).toEqual([])
})

it('settles a late command under its original employee after a session identity changes', async () => {
  const stored = new Map<string, string>()
  let actor = 'chef-a', finish!: (value: Response) => void
  const send = vi.fn<typeof fetch>(async url => url === '/api/operations'
    ? new Response(JSON.stringify({ data: { actor: { id: actor }, tables: [], tasks: [] } }))
    : new Promise<Response>(resolve => { finish = resolve }))
  const api = new StaffActionsApi({ fetch: send, commandStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value) } } })
  await api.loadOperations(); const command = api.runKdsAction('task-1', 'complete', 1)
  actor = 'chef-b'; await api.loadOperations(); finish(new Response('{}')); await command
  expect(api.pendingKdsActions()).toEqual([])
  expect(JSON.parse(stored.get('mbox-kds-pending-v2:chef-a')!)).toEqual({})
  expect(stored.has('mbox-kds-pending-v2:chef-b')).toBe(false)
})

it('keeps unowned legacy recovery evidence and blocks automatic replays or a new command for that task', async () => {
  const legacy = JSON.stringify({ 'current-session:old-task:complete': { key: 'old-key', quantity: 1 } })
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: { actor: { id: 'chef-a' }, tasks: [], tables: [] } })))
  const setItem = vi.fn()
  const api = new StaffActionsApi({ fetch: send, commandStorage: { getItem: key => key.endsWith(':current-session') ? legacy : null, setItem } })
  await api.loadOperations(); expect(api.pendingKdsActions()).toEqual([])
  expect(api.unattributedKdsTaskIds()).toEqual(['old-task'])
  await api.recoverKdsResults()
  await expect(api.runKdsAction('old-task', 'complete', 1)).rejects.toMatchObject({ code: 'KDS_LEGACY_OWNER_UNKNOWN' })
  expect(send).toHaveBeenCalledTimes(1); expect(setItem).not.toHaveBeenCalled()
})

it('stops a multi-command recovery when the employee changes between responses', async () => {
  const stored = new Map<string, string>()
  let actor = 'chef-a', offline = true, finish!: (value: Response) => void
  const commands: string[] = []
  const api = new StaffActionsApi({ commandStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value) } },
    fetch: vi.fn<typeof fetch>(async url => {
      if (url === '/api/operations') return new Response(JSON.stringify({ data: { actor: { id: actor }, tasks: [], tables: [] } }))
      commands.push(String(url))
      if (offline) throw new Error('lost response')
      return new Promise<Response>(resolve => { finish = resolve })
    }) })
  await api.loadOperations()
  for (const task of ['one', 'two']) await expect(api.runKdsAction(task, 'complete', 1)).rejects.toThrow()
  offline = false
  const recovering = api.recoverKdsResults()
  const rejected = expect(recovering).rejects.toMatchObject({ code: 'KDS_ACTOR_CHANGED' })
  actor = 'chef-b'; await api.loadOperations()
  finish(new Response('{}')); await rejected
  expect(commands).toHaveLength(3)
  expect(api.pendingKdsActions()).toEqual([])
  actor = 'chef-a'; await api.loadOperations()
  expect(api.pendingKdsActions()).toEqual([{ taskId: 'two', action: 'complete', quantity: 1 }])
})
