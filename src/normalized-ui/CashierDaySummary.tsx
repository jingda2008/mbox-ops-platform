import {useEffect, useId, useState} from 'react'
import {ChevronDown, Printer} from 'lucide-react'
import type {NormalizedApiClient} from '../normalized-api'
import type {OperatingHistory} from '../shared/operating-history'
import {hasPendingDailyPrint, OrderBillPrintButton} from './OrderBillPrintButton'

interface DaySummaryProps {
  api: NormalizedApiClient
  businessDate: string
  revision: unknown
  printEmployeeId?: string
}

const money = (value: number | undefined) => value === undefined ? '—' : `¥${(value / 100).toFixed(2)}`

function DaySummaryTools({api, businessDate, printEmployeeId, salesMinor}: Omit<DaySummaryProps, 'revision'> & {salesMinor?: number}) {
  const panelId = useId()
  const [showBasis, setShowBasis] = useState(false)
  const [printState, setPrintState] = useState<'unopened' | 'open' | 'closed'>(() =>
    printEmployeeId && hasPendingDailyPrint(printEmployeeId, businessDate) ? 'open' : 'unopened')
  const showPrint = printState === 'open'
  return <>
    <div className="cashier-day-tools">
      <button type="button" aria-expanded={showBasis} aria-controls={panelId + '-basis'} onClick={() => setShowBasis(!showBasis)}>
        统计口径<ChevronDown size={14} aria-hidden="true" />
      </button>
      {printEmployeeId && <button type="button" className="cashier-day-print-toggle" aria-expanded={showPrint}
        aria-controls={panelId + '-print'} onClick={() => setPrintState(showPrint ? 'closed' : 'open')}>
        <Printer size={16} aria-hidden="true" />打印营业汇总<ChevronDown size={14} aria-hidden="true" />
      </button>}
    </div>
    <div id={panelId + '-basis'} hidden={!showBasis} className="cashier-day-basis">
      销售额 {money(salesMinor)}。销售按订单营业日，收退款按资金入账营业日。结果待确认的付款暂不计入收款。
    </div>
    {printEmployeeId && <div id={panelId + '-print'} hidden={!showPrint} className="cashier-day-print">
      {printState !== 'unopened' && <OrderBillPrintButton api={api} employeeId={printEmployeeId} orderId="" businessDate={businessDate} compactDailyReport />}
    </div>}
  </>
}

export function CashierDaySummary({api, businessDate, revision, printEmployeeId}: DaySummaryProps) {
  const [history, setHistory] = useState<OperatingHistory | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    void api.getEndpoint<{data: OperatingHistory}>(`/api/operations/history?businessDate=${businessDate}&view=summary`, {signal: controller.signal})
      .then(result => { if (!controller.signal.aborted) setHistory(result.data) })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '营业金额暂未刷新') })
    return () => controller.abort()
  }, [api, businessDate, revision])
  const data = history?.businessDate === businessDate ? history : null
  if (data?.financialSummaryVisible === false) return null
  const totals = data?.receipts.reduce((sum, row) => ({
    received: sum.received + row.receivedMinor, refunded: sum.refunded + row.refundedMinor,
    net: sum.net + row.netMinor, recovered: sum.recovered + (row.historicalCollectionMinor ?? 0),
  }), {received: 0, refunded: 0, net: 0, recovered: 0})
  return <section className="cashier-day-summary" aria-label="本营业日金额">
    <header><strong>营业日 <time dateTime={businessDate}>{businessDate}</time></strong>
      <small>{data ? `更新 ${new Date(data.generatedAt).toLocaleTimeString('zh-CN', {timeZone:'Asia/Shanghai', hour:'2-digit', minute:'2-digit', hour12:false})}` : error ? '更新失败' : '读取中'}</small>
    </header>
    <div className="cashier-day-net"><span>净收</span><strong>{money(totals?.net)}</strong></div>
    <div className="cashier-day-metrics">
      <span>收款<b>{money(totals?.received)}</b></span><span>退款<b>{money(totals?.refunded)}</b></span>
      <span>待收<b>{money(data?.summary ? Number(data.summary.outstandingMinor) : undefined)}</b></span>
    </div>
    {totals && totals.recovered !== 0 && <p>收款中含关桌欠款补收 {money(totals.recovered)}</p>}
    {error && <p role="alert">{error}。{data ? '当前显示上次读取的金额。' : '营业金额暂未读取。'}</p>}
    <DaySummaryTools key={businessDate + ':' + (printEmployeeId ?? '')} api={api} businessDate={businessDate}
      printEmployeeId={printEmployeeId} salesMinor={data?.summary ? Number(data.summary.orderAmountMinor) : undefined} />
  </section>
}
