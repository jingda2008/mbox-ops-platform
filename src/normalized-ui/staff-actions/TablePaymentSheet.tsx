import { staffPaymentResult, watchStaffPaymentStatus } from './staff-payment-status'
import { useTableBarcode } from './use-table-barcode'
import { readBarcodeAttempt, type BarcodeReceipt, type TableBarcodeAttempt } from './table-barcode-recovery'
import { completeCashCollection, readPendingCashCollection, rememberCashCollection, type PendingCashCollection } from './pending-cash-collection'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Banknote, Check, ChevronDown, ChevronRight, LoaderCircle, QrCode, RefreshCcw, ScanLine, X } from 'lucide-react'
import { CustomerPaymentCodeScanner } from '../../components/CustomerPaymentCodeScanner'
import type { OnlinePaymentAction } from '../../shared/online-payment-contracts'
import { useConfirmationDialog } from '../ConfirmationDialog'
import {useModalKeyboard} from '../use-modal-keyboard'
import type {
  AssistedOrderAccess,
  StaffActionsApiPort,
  StaffTablePaymentOrder,
} from './staff-actions-api'
import { createCashReceiptReference, shortPaymentOrderLabel } from './table-payment-model'
import './table-payment-sheet.css'

export interface TablePaymentSheetProps {
  api: StaffActionsApiPort
  cardCollection?: {orderId?: string} | null
  onReview?(): void
  onViewBill?(): void
  employeeId?: string
  table: Readonly<{ code: string; activeSession: { id: string } }>
  onClose(): void
  onUpdated(message: string): void
}

/**
 * A waiter-only payment entry point for an already-created order.  It never
 * creates a new order and only receives order candidates from a server-side
 * current-table scope check.  This keeps the common “再出二维码/再扫付款码”
 * operation on the table page without turning the page into a cashier ledger.
 */
export function TablePaymentSheet({ api, table, cardCollection, onReview, onViewBill, employeeId = 'current-session', onClose, onUpdated }: TablePaymentSheetProps) {
  const { confirmAction } = useConfirmationDialog()
  const dialogRef=useRef<HTMLDivElement>(null)
  const closeRef=useRef<HTMLButtonElement>(null)
  const [access, setAccess] = useState<AssistedOrderAccess | null>(null)
  const [orders, setOrders] = useState<StaffTablePaymentOrder[]>([])
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null)
  const [selectedIds,setSelectedIds]=useState<string[]>([])
  const [collectionAmount,setCollectionAmount]=useState('')
  const [receiptMessage, setReceiptMessage] = useState<string | null>(null)
  const [action, setAction] = useState<OnlinePaymentAction | null>(null)
  const [paymentStatus, setPaymentStatus] = useState<'pending' | 'succeeded' | 'failed' | 'closed'>('pending')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [querying, setQuerying] = useState(false)
  const [scannerOpen, setScannerOpen] = useState(false)
  useModalKeyboard(dialogRef,()=>scannerOpen?setScannerOpen(false):onClose(),!scannerOpen,closeRef)
  const [error, setError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const announcedPaymentId = useRef<string | null>(null)
  const generation = useRef(0)
  const [interactionEpoch, setInteractionEpoch] = useState(0)
  const advanceGeneration = () => { generation.current += 1; setInteractionEpoch(generation.current); return generation.current }
  const writing = useRef(false)
  const [cashRecovery, setCashRecovery] = useState(() => readPendingCashCollection(table.activeSession.id))
  const [needsReview,setNeedsReview] = useState(false)
  const adjustmentPanel = useRef<HTMLDetailsElement>(null)
  const actionOrderId = useRef<string | null>(null)
  const submittedAmount = useRef<{ paymentId: string; label: string } | null>(null)
  useEffect(() => () => { generation.current += 1 }, [])

  const selected = orders.find((order) => order.id === selectedOrderId) ?? null
  const selectedOrders=orders.filter(order=>selectedIds.includes(order.id))
  const selectedTotal=selectedOrders.reduce((sum,order)=>sum+order.outstandingAmountMinor,0)
  const enteredMinor=collectionAmount.trim()===''?selectedTotal:Math.round(Number(collectionAmount)*100)
  const amountValid=/^\d+(?:\.\d{1,2})?$/.test(collectionAmount)||collectionAmount.trim()===''
  const canCollect=amountValid&&Number.isSafeInteger(enteredMinor)&&enteredMinor>0&&enteredMinor<=selectedTotal
  const ownedAction = actionOrderId.current === selectedOrderId ? action : null
  const pendingOrder = orders.find(order => order.unresolvedOnlinePaymentId)
  const activePaymentId = ownedAction?.paymentId ?? pendingOrder?.unresolvedOnlinePaymentId ?? null

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const requestGeneration = generation.current
    if (api.loadTablePaymentOrders === undefined) {
      throw new Error('本桌收款入口暂时不可用，请到收银页面处理')
    }
    const [nextAccess, candidates] = await Promise.all([
      api.loadAssistedOrderAccess(signal),
      cardCollection
        ? api.loadTablePendingReview!(table.activeSession.id, signal)
        : api.loadTablePaymentOrders(table.activeSession.id, signal),
    ])
    if (signal?.aborted || requestGeneration !== generation.current) return
    const hasPending = !Array.isArray(candidates) && candidates.attempts.length > 0
    const nextOrders = Array.isArray(candidates) ? candidates : candidates.collectibleOrders.filter(order =>
      cardCollection?.orderId ? order.id === cardCollection.orderId : !hasPending)
    setNeedsReview(hasPending)
    setAccess(nextAccess)
    setOrders(nextOrders)
    setSelectedIds(current=>current.length?current.filter(id=>nextOrders.some(order=>order.id===id)):nextOrders.map(order=>order.id))
    setCollectionAmount('')
    setSelectedOrderId((current) => (
      current !== null && nextOrders.some((order) => order.id === current)
        ? current
        : nextOrders[0]?.id ?? null
    ))
    return nextOrders
  }, [api, table.activeSession.id, cardCollection])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void refresh(controller.signal).then(() => {
      if (!controller.signal.aborted && loadAttempt > 0) {
        setAction(null)
        setPaymentStatus('pending')
      }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) {
        if (cardCollection) setOrders([])
        setError(reason instanceof Error ? reason.message : '本桌未结订单暂时无法读取')
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [loadAttempt, refresh, cardCollection])

  const finishPayment = useCallback((id: string, status: 'succeeded' | 'failed' | 'closed', message?: string) => {
    setPaymentStatus(status)
    if (status !== 'succeeded') {
      setError(message ?? '支付渠道已确认本次未成功，可以重新发起收款。')
      return
    }
    if (announcedPaymentId.current === id) return
    announcedPaymentId.current = id
    const epoch = generation.current
    const result = message ?? '本笔已确认到账'
    const receipt = submittedAmount.current?.paymentId === id && result === '本笔已确认到账'
      ? `${result} ${submittedAmount.current.label}` : result
    setReceiptMessage(receipt)
    setLoading(true)
    onUpdated(`${table.code} ${receipt}`)
    void refresh().then(() => {
      if (generation.current !== epoch) return
      setAction(null)
      setPaymentStatus('pending')
    }).catch(() => {
      if (generation.current === epoch) {
        setOrders([])
        setError('原付款状态已确认，余额刷新失败，请重新读取本桌收款。')
      }
    }).finally(() => { if (generation.current === epoch) setLoading(false) })
  }, [onUpdated, refresh, table.code])

  const terminalKey = useRef<string | null>(null)
  const finishBarcode = useCallback((receipt: BarcodeReceipt, key: string) => {
    terminalKey.current = key
    submittedAmount.current = { paymentId: receipt.id, label: money(receipt.amountMinor, receipt.currency, 2) }
    setScannerOpen(false)
    setError(null)
    if (receipt.status === 'failed' || receipt.status === 'closed') {
      finishPayment(receipt.id, receipt.status)
      setLoadAttempt(current => current + 1)
    } else {
      const message = receipt.status === 'refunded' ? '原付款已全额退款'
        : receipt.status === 'partially_refunded' ? '原付款已部分退款' : undefined
      finishPayment(receipt.id, 'succeeded', message)
    }
  }, [finishPayment])
  const barcode = useTableBarcode(api, employeeId, table.activeSession.id, finishBarcode)
  const [separateFrom, setSeparateFrom] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState<string | null>(null)
  const original = barcode.attempt ?? pendingOrder?.unresolvedPayment
  const originalKey = barcode.attempt?.key ?? (ownedAction ? null : pendingOrder?.unresolvedOnlinePaymentId)
  const originalLocked = Boolean(originalKey && originalKey !== separateFrom)
  const retry = barcode.attempt && barcode.attempt.key === retryKey && barcode.missing ? barcode.attempt : null
  const originalAmount = original ? money(original.amountMinor, original.currency, 2) : '金额待核对'

  const startSeparatePayment = async () => {
    if (!originalKey || (barcode.attempt && !barcode.receipt)) return
    const confirmed = await confirmAction({
      title: '另收一笔', description: `原付款 ${originalAmount} 仍待核对。请确认这次是独立的一笔收款。`,
      confirmLabel: '确认另收一笔', cancelLabel: '继续核对原付款',
    })
    if (confirmed) { setSeparateFrom(originalKey); setAction(null); setError(null) }
  }

  const fastStatusRead = ownedAction?.presentation === 'barcode'
  useEffect(() => {
    if (!activePaymentId || barcode.attempt || (separateFrom === activePaymentId && !ownedAction) || paymentStatus !== 'pending') return
    const epoch = generation.current
    return watchStaffPaymentStatus(signal => api.loadOnlinePaymentStatus(activePaymentId, signal), status => {
      if (epoch === generation.current) finishPayment(activePaymentId, status)
    }, fastStatusRead)
  }, [activePaymentId, api, barcode.attempt, separateFrom, ownedAction, fastStatusRead, finishPayment, interactionEpoch, paymentStatus])

  const createPayment = async (method: 'native_qr' | 'auth_code', customerAuthCode?: string) => {
    const replay = method === 'auth_code' ? retry : null
    if (writing.current || (!replay && (!selected || !canCollect || originalLocked)) || barcode.storageError) return false
    if (access?.canInitiatePayment !== true || access.onlinePaymentProvider === null || access.onlinePaymentProvider === undefined) {
      setError(paymentEntryMessage(access))
      return false
    }
    writing.current = true
    const requestGeneration = advanceGeneration()
    setReceiptMessage(null)
    setQuerying(false)
    setBusy(true)
    setError(null)
    let attempt: TableBarcodeAttempt | null = replay
    let recorded = !!replay
    const orderIds = replay?.orderIds ?? selectedOrders.map(order => order.id)
    const amountMinor = replay?.amountMinor ?? enteredMinor
    const currency = replay?.currency ?? selected!.currency
    const provider = replay?.provider ?? access.onlinePaymentProvider
    try {
      if (method === 'auth_code') {
        if (replay) {
          if (readBarcodeAttempt(employeeId, table.activeSession.id)?.key !== replay.key) throw new Error('原付款状态已更新，请重新核对')
        } else {
          const uuid = crypto.randomUUID()
          attempt = { key: 'staff-barcode-' + uuid, publicId: 'P' + uuid.replaceAll('-', ''),
            employeeId, sessionId: table.activeSession.id, orderIds, amountMinor, currency, provider }
          await barcode.save(attempt, barcode.attempt?.key === separateFrom ? separateFrom : null)
          recorded = true
        }
        if (requestGeneration !== generation.current) return false
      }
      const nextAction = await api.createOnlinePayment({
        orderId: orderIds[0]!, orderIds, amountMinor, provider,
        ...(attempt ? {barcodeAttempt:attempt} : {}),
        method,
        ...(customerAuthCode === undefined ? {} : { customerAuthCode }),
      })
      if (requestGeneration !== generation.current) return false
      if (attempt && terminalKey.current === attempt.key) return true
      actionOrderId.current = selected?.id ?? orderIds[0]!
      submittedAmount.current = {paymentId: nextAction.paymentId, label: money(amountMinor, currency, 2)}
      if (adjustmentPanel.current) adjustmentPanel.current.open = false
      setAction(nextAction)
      setPaymentStatus(nextAction.status === 'failed' ? 'failed' : 'pending')
      setScannerOpen(false)
      const result = staffPaymentResult(nextAction)
      if (result) {
        finishPayment(nextAction.paymentId, result.status, result.message)
        if (attempt) await barcode.clear(attempt.key)
        return true
      }
      onUpdated(nextAction.status === 'unknown' ? `${table.code} 正在核对原付款，请勿重复收款。` : method === 'native_qr'
        ? `${table.code} 已调出本单付款二维码；只有确认足额到账后才停止收款。`
        : `${table.code} 已受理顾客付款码；只有确认足额到账后才停止收款。`)
      return true
    } catch (reason) {
      if (requestGeneration !== generation.current) return false
      if (attempt && terminalKey.current === attempt.key) return true
      if (method === 'auth_code') {
        setScannerOpen(false)
        setRetryKey(null)
        setSeparateFrom(null)
        barcode.reload()
        barcode.check()
      }
      setError(recorded ? '本次收款回执待核对，请查原付款。' : reason instanceof Error ? reason.message : '暂时无法发起本次收款。')
      return false
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  const queryPayment = async () => {
    if (activePaymentId === null || querying) return
    const requestGeneration = generation.current
    setQuerying(true)
    setError(null)
    try {
      const status = await api.queryOnlinePayment(activePaymentId)
      if (requestGeneration !== generation.current || announcedPaymentId.current === activePaymentId) return
      if (status !== 'pending') {
        finishPayment(activePaymentId, status)
      } else {
        onUpdated(`${table.code} 支付渠道仍在处理中；可继续等待，也可明确保留旧单待核对并重新收款。`)
      }
    } catch (reason) {
      if (requestGeneration !== generation.current || announcedPaymentId.current === activePaymentId) return
      setError(reason instanceof Error ? reason.message : '暂时无法核对支付状态，请由收银处理')
    } finally {
      if (requestGeneration === generation.current) setQuerying(false)
    }
  }

  const checkOriginalPayment = async () => {
    if (!barcode.attempt) {
      if (access?.canQueryOnlinePayment) await queryPayment()
      else if (onReview) onReview()
      else setLoadAttempt(n => n + 1)
      return
    }
    const receipt = barcode.receipt
    if (receipt && access?.canQueryOnlinePayment) {
      setQuerying(true)
      try { await api.queryOnlinePayment(receipt.id) }
      catch { setError('渠道暂未返回结果，正在重读原付款记录。') }
      finally { setQuerying(false) }
    }
    barcode.check()
  }

  const sendCashCollection = async (attempt: PendingCashCollection) => {
    if (writing.current || attempt.employeeId !== employeeId) return
    const requestGeneration = generation.current
    writing.current = true; setBusy(true); setError(null); setReceiptMessage(null)
    try {
      rememberCashCollection(table.activeSession.id, attempt)
      setCashRecovery({ attempt, error: null })
      const { employeeId: _employeeId, ...body } = attempt
      await api.recordManualPayment(body)
      // The acknowledgement consumes this exact attempt even if its sheet closed.
      completeCashCollection(table.activeSession.id, attempt)
      if (requestGeneration !== generation.current) return
      setCashRecovery({ attempt: null, error: null })
      onUpdated(`${table.code} 现金收款已登记并进入日结对账。`)
      onClose()
    } catch (reason) {
      if (requestGeneration !== generation.current) return
      setError(reason instanceof Error ? reason.message : '现金登记结果尚未确认，请核对上次登记')
      if (reason instanceof Error && 'commitDisposition' in reason && reason.commitDisposition === 'not_committed') {
        completeCashCollection(table.activeSession.id, attempt)
        setCashRecovery(readPendingCashCollection(table.activeSession.id))
        try {
          const fresh = await refresh()
          if (!fresh) return
          const selectedFresh = fresh.filter(order => attempt.orderIds.includes(order.id))
          const remaining = selectedFresh.reduce((total, order) => total + order.outstandingAmountMinor, 0)
          if (attempt.expectedOutstandingMinor !== undefined && remaining !== attempt.expectedOutstandingMinor) {
            const currency = selectedFresh[0]?.currency ?? 'CNY'
            setError(`本桌待收金额已变化。原待收 ${money(attempt.expectedOutstandingMinor, currency, 2)}，当前待收 ${money(remaining, currency, 2)}，本次未登记 ${money(attempt.amountMinor, currency, 2)}。请核对原收款后再确认。`)
            if (attempt.amountMinor <= remaining) setCollectionAmount((attempt.amountMinor / 100).toFixed(2))
          }
        } catch { setOrders([]) }
      } else setCashRecovery(readPendingCashCollection(table.activeSession.id))
    } finally { writing.current = false; setBusy(false) }
  }
  const recordCashPayment = async () => {
    if (originalLocked || barcode.storageError || selected === null || !canCollect || access?.manualCollection.canRecordCash !== true || writing.current) return
    const pending = readPendingCashCollection(table.activeSession.id)
    if (pending.attempt || pending.error) { setCashRecovery(pending); return }
    const requestGeneration = generation.current
    const confirmed = await confirmAction({
      title: `确认 ${table.code} 已收到现金`,
      description: `请确认已经实际收到 ${money(enteredMinor, selected.currency)} 现金。确认后会立即计入收款、日结和小票，不可把“准备收钱”提前登记成到账。`,
      confirmLabel: '确认已收到现金', cancelLabel: '暂未收到',
    })
    if (!confirmed || requestGeneration !== generation.current || writing.current) return
    const receiptReference = createCashReceiptReference(table.code)
    await sendCashCollection({ employeeId, orderId: selectedOrders[0]!.id,
      orderIds: selectedOrders.map(order => order.id), amountMinor: enteredMinor, expectedOutstandingMinor: selectedTotal, provider: 'cash',
      receiptReference, idempotencyKey: `staff-cash-${receiptReference}` })
  }



  const qrValue = ownedAction?.presentation === 'qr' && typeof ownedAction.payload?.qrCodeUrl === 'string'
    ? ownedAction.payload.qrCodeUrl
    : null

  const waitingForBarcode = fastStatusRead && paymentStatus === 'pending'
  const methods = <PaymentButtons busy={busy || !canCollect || barcode.storageError} onlineDisabled={access?.canInitiatePayment !== true}
    canRecordCash={access?.manualCollection.canRecordCash === true && cashRecovery.attempt === null && cashRecovery.error === null}
    onQr={() => void createPayment('native_qr')} onScan={() => { setRetryKey(null); setScannerOpen(true) }} onCash={() => void recordCashPayment()} />

  return <div ref={dialogRef} tabIndex={-1} className="staff-order-overlay table-tender-overlay" role="dialog" aria-modal="true" aria-label={`${table.code}本桌收款`}>
    <section className="table-tender-sheet">
      <header className="table-tender-heading">
        <h2><span>{table.code}</span>本桌收款</h2>
        <button ref={closeRef} type="button" aria-label="关闭本桌收款" onClick={onClose}><X size={20} /></button>
      </header>
      {cashRecovery.error && <p role="alert">{cashRecovery.error}</p>}
      {cashRecovery.attempt && <section className="staff-order-error" aria-label="上次现金登记待核对">
        <strong>上次 {money(cashRecovery.attempt.amountMinor, 'CNY')} 现金登记结果待核对</strong>
        <p>核对会沿用原登记，不会再记一笔。确认结果后再办理下一笔真实收款。</p>
        {cashRecovery.attempt.employeeId === employeeId
          ? <button type="button" disabled={busy || access?.manualCollection.canRecordCash !== true} onClick={() => void sendCashCollection(cashRecovery.attempt!)}>核对上次现金登记</button>
          : <p>请由原经办员工登录核对；也可到收银页面按凭证查询。当前账号不会代为重发。</p>}
        <details><summary>登记凭证</summary>{cashRecovery.attempt.receiptReference}</details>
      </section>}
      {needsReview && onReview && <button type="button" disabled={busy} onClick={onReview}>本桌有付款待确认，查原付款</button>}
      {error !== null && <p className="staff-order-error" role="alert">{error}</p>}
      {receiptMessage && <p className="staff-payment-result is-succeeded" role="status"><Check size={18} /><strong>{receiptMessage}</strong></p>}
      {!loading && error !== null && (orders.length === 0 || paymentStatus === 'succeeded') && <button type="button" className="staff-payment-reload" onClick={() => setLoadAttempt((current) => current + 1)}><RefreshCcw size={18} />重新读取本桌收款</button>}
      {barcode.storageError && <p role="alert">本机无法读取收款记录，请到收银台核对原单。</p>}
      {originalKey && <section className="table-tender-original" aria-label="原付款待核对">
        <div className="table-tender-total"><span>原付款待核对</span><strong>{originalAmount}</strong></div>
        {original && <small>付款单号 {barcode.receipt?.publicId ?? original.publicId}</small>}
        {barcode.error ? <p role="alert">{barcode.error}</p> : barcode.attempt &&
          <p role="status">{barcode.missing ? '暂未查到原付款记录，可按原金额重新扫描。' :
            barcode.receipt ? '已找到原付款，正在等待到账结果。' : '正在查找原付款…'}</p>}
        {originalLocked ? <>
          <button type="button" disabled={busy || querying} onClick={() => void checkOriginalPayment()}><RefreshCcw size={16} />查原付款</button>
          {barcode.missing && <button type="button" disabled={busy || !access?.canInitiatePayment} onClick={() => {
            setRetryKey(barcode.attempt!.key); setScannerOpen(true)
          }}>重新扫描这笔原付款</button>}
          {(!barcode.attempt || barcode.receipt) && orders.length > 0 &&
            <button type="button" disabled={busy} onClick={() => void startSeparatePayment()}>另收一笔</button>}
        </> : <button type="button" disabled={busy} onClick={() => setSeparateFrom(null)}>返回核对原付款</button>}
      </section>}
      {originalLocked ? null : loading ? <p className="staff-order-loading"><LoaderCircle className="is-spinning" /> 正在读取本桌未结订单</p> : orders.length === 0 ? error === null && <>
        <p className="staff-actions-empty">{needsReview ? '请先核对原付款，再选择可单独收款的原单。' : cardCollection?.orderId ? '该原单当前没有可收余额，请核对最新账单。' : '本桌没有需要再次收款的订单。'}</p>
        {onViewBill&&<button type="button" className="staff-payment-reload" disabled={busy||querying} onClick={onViewBill}>查看本桌全部账单</button>}
      </> : <>
        <details className="table-tender-card" ref={adjustmentPanel}>
          <summary aria-label="查看或调整订单与金额">
            <span className="table-tender-total" aria-label="本桌本次收款合计">
              <span>本次收款</span>
              <strong>{canCollect ? money(enteredMinor, selected?.currency, 2) : '—'}</strong>
            </span>
            <span className="table-tender-adjust"><span>已选 {selectedOrders.length} 笔订单</span><b>查看或调整 <ChevronDown size={16} /></b></span>
          </summary>
          <div className="table-tender-details">
            <div className="table-tender-orders" aria-label="本桌未结订单">
              {orders.map(order => <button type="button" key={order.id} disabled={busy}
                aria-pressed={selectedIds.includes(order.id)}
                onClick={() => {
                  if (writing.current) return
                  advanceGeneration()
                  setReceiptMessage(null)
                  setQuerying(false)
                  setScannerOpen(false)
                  const nextIds = selectedIds.includes(order.id) ? selectedIds.filter(id => id !== order.id) : [...selectedIds, order.id]
                  setSelectedIds(nextIds)
                  setSelectedOrderId(nextIds.includes(order.id) ? order.id : nextIds[0] ?? null)
                  setCollectionAmount('')
                  setAction(null)
                  setPaymentStatus('pending')
                  setError(null)
                }}>
                <span className="table-tender-check">{selectedIds.includes(order.id) && <Check size={13} />}</span>
                <span title={order.publicId}>{shortPaymentOrderLabel(order.publicId)}
                  {order.hasOnlinePaymentInProgress ? <small>原支付未确认</small> : order.paymentStatus === 'partially_refunded' && <small>退款后待补收</small>}
                </span>
                <b>{money(order.outstandingAmountMinor, order.currency)}</b>
              </button>)}
            </div>
            {onViewBill&&<button type="button" className="staff-payment-reload" disabled={busy||querying} onClick={onViewBill}>查看本桌全部账单</button>}
            <label>本次收款金额（元）<input inputMode="decimal" value={collectionAmount} placeholder={(selectedTotal / 100).toFixed(2)}
              disabled={busy} onChange={event => {
                setCollectionAmount(event.target.value)
                setReceiptMessage(null)
                if (ownedAction?.presentation === 'qr') {
                  advanceGeneration()
                  setAction(null)
                  setQuerying(false)
                }
              }} /></label>
            <details className="table-tender-rules"><summary>查看分摊顺序</summary><p>按下单时间从早到晚分摊。订单与退款保留原归属，退款后补收需收银授权。</p></details>
          </div>
        </details>
        {!canCollect && <p role="alert">请在“查看或调整”中选择订单，输入不超过待收余额的金额，最多两位小数。</p>}
        {selected !== null && <section className="table-tender-actions" aria-label="再次发起本桌收款">
          {waitingForBarcode && <p className="table-tender-wait" role="status"><LoaderCircle size={17} />正在核对原付款，请勿重复收款。</p>}
          {paymentStatus !== 'succeeded' && !waitingForBarcode && methods}
          {qrValue !== null && <TablePaymentQr key={activePaymentId} value={qrValue} />}
          {activePaymentId !== null && <details className="staff-payment-history"><summary>原支付记录</summary>
            <p>{paymentStatus === 'pending' ? '后台会继续核对这笔付款的到账结果。' : paymentStatus === 'succeeded' ? '本次已确认到账' : '渠道已确认本次未成功，可再次收款。'}</p>
            {access?.canQueryOnlinePayment === true && <button type="button" className="staff-payment-query" disabled={querying} onClick={() => void queryPayment()}><RefreshCcw size={18} />{querying ? '正在读取' : '查看原支付结果'}</button>}
          </details>}
          {waitingForBarcode && <details className="table-tender-alternatives"><summary>其他收款方式</summary>{methods}</details>}
          {paymentEntryMessage(access) !== null && <p className="staff-order-payment-note">{paymentEntryMessage(access)}</p>}
          {busy && <span className="staff-payment-busy"><LoaderCircle className="is-spinning" />正在安全发起，请勿重复操作</span>}
        </section>}
      </>}
      {scannerOpen && (retry || (!originalLocked && selected) || busy) && <CustomerPaymentCodeScanner tableCode={table.code}
        amountLabel={retry ? originalAmount : money(enteredMinor, selected?.currency)}
        onClose={() => setScannerOpen(false)} onConfirm={(code) => createPayment('auth_code', code)} />}
    </section>
  </div>
}

function PaymentButtons({ busy, onlineDisabled, canRecordCash, onQr, onScan, onCash }: {
  busy: boolean
  onlineDisabled: boolean
  canRecordCash: boolean
  onQr(): void
  onScan(): void
  onCash(): void
}) {
  return <div className="table-tender-methods">
    <button type="button" className="table-tender-primary" disabled={busy || onlineDisabled} onClick={onScan}><ScanLine /><strong>扫顾客付款码</strong><ChevronRight size={18} /></button>
    <button type="button" disabled={busy || onlineDisabled} onClick={onQr}><QrCode /><strong>顾客扫二维码</strong></button>
    {canRecordCash && <button type="button" disabled={busy} onClick={onCash}><Banknote /><strong>现金收款</strong></button>}
  </div>
}

function TablePaymentQr({ value }: { value: string }) {
  const [image, setImage] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    setImage(null)
    void import('qrcode').then(({ default: QRCode }) => QRCode.toDataURL(value, {
      width: 260, margin: 1, errorCorrectionLevel: 'M',
    })).then((next) => { if (active) setImage(next) })
    return () => { active = false }
  }, [value])
  return image === null ? <LoaderCircle className="is-spinning" /> : <img className="staff-payment-qr" src={image} alt="本桌顾客扫码付款二维码" />
}

function paymentEntryMessage(access: AssistedOrderAccess | null): string | null {
  if (access === null) return '正在确认本岗位和门店的收款条件。'
  if (access.canInitiatePayment) return null
  if (access.paymentInitiationBlockReason === 'permission_required') return '当前岗位未获本桌线上收款授权。'
  if (access.paymentInitiationBlockReason === 'provider_not_configured') return '门店尚未配置可用的线上收款渠道。'
  if (access.paymentInitiationBlockReason === 'online_payment_unavailable') return '门店线上收款当前未开启。'
  return '当前无法发起线上收款，请由收银处理。'
}

function money(amountMinor: number, currency = 'CNY', minimumFractionDigits = 0): string {
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency', currency, minimumFractionDigits, maximumFractionDigits: 2,
  }).format(amountMinor / 100)
}
