import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChartNoAxesCombined, ChevronLeft, ChevronRight, RefreshCw, X } from 'lucide-react'
import { NormalizedApiError, type NormalizedApiClient } from '../normalized-api'
import { firstProfitMonth, type DailyProfitReport, type ProfitDay } from '../shared/daily-profit'
import { beijingUpdatedAt } from './operating-dashboard-presentation'
import './daily-profit.css'

type Props = { api: NormalizedApiClient; current: string; anchor: string; onLoginRequired(): void }
const yuan = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const money = (value: number) => (value < 0 ? '−' : '') + '¥' + yuan.format(Math.abs(value) / 100)
const signed = (value: number) => (value > 0 ? '+' : '') + money(value)
const tone = (value: number | null) => (value === null || value === 0 ? '' : value > 0 ? 'dp-win' : 'dp-loss')
const costs = [
  ['materials', '商品用料'],
  ['staff', '常驻人工及附加工资'],
  ['singer', '歌手及伴奏'],
  ['band', '乐队'],
  ['venue', '房租、物业及水电'],
  ['benefits', '社保及福利'],
  ['marketing', '营销'],
  ['living', '宿舍及员工餐'],
  ['processing', '支付手续费'],
  ['reserve', '税费预留'],
  ['other', '其他费用'],
] as const

function validDailyProfit(data: DailyProfitReport, month: string) {
  if (
    (data?.salaryMonth !== null && !/^\d{4}-\d{2}$/.test(data?.salaryMonth)) ||
    !Number.isSafeInteger(data?.monthlyBudget) ||
    data?.month !== month ||
    !Array.isArray(data.days) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(data.current) ||
    !Number.isFinite(Date.parse(data.asOf)) ||
    month > data.current.slice(0, 7)
  )
    return false
  const count =
    month === data.current.slice(0, 7)
      ? Number(data.current.slice(-2))
      : new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate()
  return (
    data.days.length === count &&
    data.days.every(
      (row, index) =>
        row?.date === month + '-' + String(index + 1).padStart(2, '0') &&
        Array.isArray(row.missing) &&
        row.missing.every((item) => typeof item === 'string') &&
        [row.cost, row.repriced, row.imputed, ...costs.map(([key]) => row[key])].every(Number.isSafeInteger) &&
        costs.reduce((sum, [key]) => sum + row[key], 0) === row.cost &&
        (row.net === null || Number.isSafeInteger(row.net)) &&
        (row.net === null || row.missing.length ? row.profit === null : row.profit === row.net - row.cost),
    )
  )
}

export function DailyProfit(props: Props) {
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const sheet = dialog.current,
      opener = trigger.current
    if (!open || !sheet) return
    const close = () => setOpen(false)
    sheet.showModal()
    window.addEventListener('popstate', close)
    return () => {
      window.removeEventListener('popstate', close)
      sheet.close()
      opener?.focus({ preventScroll: true })
    }
  }, [open])
  if (props.current.slice(0, 7) < firstProfitMonth || props.anchor.slice(0, 7) < firstProfitMonth) return null
  return (
    <>
      <button type="button" className="dp-entry" ref={trigger} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <ChartNoAxesCombined aria-hidden size={19} />
        每日盈亏<small>按净实收估算</small>
        <ChevronRight aria-hidden size={18} />
      </button>
      {open &&
        createPortal(
          <dialog ref={dialog} className="daily-profit" aria-label="每日盈亏" onCancel={() => setOpen(false)}>
            <ProfitScreen {...props} close={() => setOpen(false)} />
          </dialog>,
          document.body,
        )}
    </>
  )
}

function ProfitScreen({ api, current, anchor, onLoginRequired, close }: Props & { close(): void }) {
  const [month, select] = useState(anchor.slice(0, 7))
  const [reload, refresh] = useState(0)
  const [result, setResult] = useState<DailyProfitReport | null>(null)
  const [error, setError] = useState('')
  const login = useRef(onLoginRequired)
  login.current = onLoginRequired
  const months: string[] = []
  for (let m = current.slice(0, 7); m >= firstProfitMonth;) {
    months.push(m)
    m = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 1, 0)).toISOString().slice(0, 7)
  }
  const index = months.indexOf(month)
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    setResult(null)
    void api
      .getEndpoint<{ data: DailyProfitReport }>('/api/commercial-ops/daily-profit?month=' + month, {
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (controller.signal.aborted) return
        if (!validDailyProfit(data, month)) throw new Error('金额不完整')
        setResult(data)
      })
      .catch((reason) => {
        if (controller.signal.aborted) return
        if (reason instanceof NormalizedApiError && reason.recovery === 'login') login.current()
        setError(
          reason instanceof NormalizedApiError && reason.status === 403
            ? '查看权限已变化，请返回经营分析。'
            : '每日盈亏读取失败，请重试。',
        )
      })
    return () => controller.abort()
  }, [api, month, reload])
  const report = result?.month === month ? result : null
  return (
    <>
      <header>
        <button type="button" aria-label="关闭每日盈亏" onClick={close}>
          <X size={21} />
        </button>
        <h2>
          每日盈亏 <small>估算</small>
        </h2>
        <button
          type="button"
          aria-label="刷新每日盈亏"
          disabled={!report && !error}
          onClick={() => refresh((n) => n + 1)}
        >
          <RefreshCw size={18} />
        </button>
      </header>
      <div className="dp-month">
        <button
          type="button"
          aria-label="上个月"
          disabled={index === months.length - 1}
          onClick={() => select(months[index + 1])}
        >
          <ChevronLeft />
        </button>
        <select aria-label="盈亏月份" value={month} onChange={(e) => select(e.target.value)}>
          {months.map((m) => (
            <option key={m} value={m}>
              {m.slice(0, 4)} 年 {Number(m.slice(5))} 月
            </option>
          ))}
        </select>
        <button type="button" aria-label="下个月" disabled={index <= 0} onClick={() => select(months[index - 1])}>
          <ChevronRight />
        </button>
      </div>
      <div className="dp-scroll" key={month} aria-live="polite">
        {error ? (
          <div role="alert">
            {error}
            <button type="button" onClick={() => refresh((n) => n + 1)}>
              重新读取
            </button>
          </div>
        ) : report ? (
          <ProfitChart report={report} />
        ) : (
          <p role="status">正在读取 {month} 营业数据…</p>
        )}
      </div>
    </>
  )
}

export function ProfitChart({ report }: { report: DailyProfitReport }) {
  const { days, current, month, salaryMonth } = report
  const ended = days.filter((d) => d.date < current)
  const counted = ended.filter((d) => d.profit !== null)
  const total = counted.reduce((sum, d) => sum + d.profit!, 0)
  const wins = counted.filter((d) => d.profit! > 0).length,
    losses = counted.filter((d) => d.profit! < 0).length
  const flat = counted.length - wins - losses,
    missing = ended.length - counted.length
  const scale = Math.max(1, ...days.map((d) => Math.abs(d.profit ?? 0)))
  return (
    <>
      <section aria-label="已结束营业日盈亏" className="dp-total">
        <div>
          <span>已结束 · {counted.length} 天</span>
          <strong className={tone(total)}>{counted.length ? signed(total) : '暂无可计数据'}</strong>
        </div>
        <p>
          盈利 {wins} 天　亏损 {losses} 天{flat > 0 && '　持平 ' + flat + ' 天'}
          {missing > 0 && '　待核 ' + missing + ' 天'}
        </p>
        <p>未结束和待核日期不计入合计</p>
        {report.monthlyBudget > 0 && <p>营销及食宿暂估 · 月预算 {money(report.monthlyBudget)}</p>}
      </section>
      <details className="dp-method">
        <summary>估算口径与费用假设</summary>
        <p>
          按营业日净实收减估算成本，含门票及退款。与经营概览按原订单日期计算的利润可能不同。手工补录收入不计入净实收。
        </p>
        <p>用料按订单日净份数计算，套餐只计组件。优先用下单成本，缺失或异常时用现价、定价表或同类商品估价。</p>
        <p>
          {salaryMonth
            ? salaryMonth === month
              ? '工资采用当月账本。'
              : '工资暂按 ' + salaryMonth + ' 账本估算。'
            : '缺工资账本。'}
          服务人员、场地及歌手按天分摊。按汇总工资估算岗位成本。周一仅计歌手与伴奏，整月乐队预算分到其他日期。
        </p>
        <p>
          缺单据时，营销、宿舍及员工餐按历史预算估算，水电和社保等沿用近月账单。手续费暂按非现金净收的
          0.3%，税费预留按净实收的 1%，均非结算金额。
        </p>
        <p>北京时间 {beijingUpdatedAt(report.asOf)} 更新</p>
      </details>
      <div className="dp-labels">
        <span>营业日</span>
        <span>亏损　│　盈利</span>
        <span>盈亏金额</span>
      </div>
      {[...days].reverse().map((row) => (
        <Day key={row.date} row={row} current={current} scale={scale} />
      ))}
    </>
  )
}

function Day({ row, current, scale }: { row: ProfitDay; current: string; scale: number }) {
  const { date, net, profit } = row
  const pending = (key: (typeof costs)[number][0]) =>
    (row.missing.includes('工资') && ['staff', 'singer', 'band'].includes(key)) ||
    (key === 'venue' && row.missing.some((name) => ['房租', '物业', '水电'].includes(name))) ||
    (key === 'other' && row.missing.includes('活动或损耗成本')) ||
    (net === null && ['processing', 'reserve'].includes(key))
  const weekday = '周' + '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()]
  const partial = date === current
  return (
    <details className="dp-day">
      <summary className={tone(profit)}>
        <span>
          {date.slice(-2)} <small>{weekday}</small>
          {partial && <em>未结束</em>}
        </span>
        <span className="dp-axis" aria-hidden>
          {!!profit && <i style={{ width: (50 * Math.abs(profit)) / scale + '%' }} />}
        </span>
        <strong>
          {profit === null ? (net === null ? '缺收款记录' : '成本待核') : profit === 0 ? '持平 ¥0.00' : signed(profit)}
        </strong>
      </summary>
      <div className="dp-lines">
        {net === null && <p>没有收退款记录，暂不判断盈亏。</p>}
        {row.missing.length > 0 && <p>待核对{row.missing.join('、')}，暂不合计成本。</p>}
        <div>
          <b>净实收</b>
          <b>{net === null ? '待核' : money(net)}</b>
        </div>
        <div>
          <b>估算总成本</b>
          <b>{row.missing.length || net === null ? '待核' : money(row.cost)}</b>
        </div>
        {costs.map(([key, label]) => (
          <div key={key}>
            <span>
              {label}
              {key === 'band' && weekday === '周一' && '（周一无乐队）'}
            </span>
            <span>{pending(key) ? '待核' : money(row[key])}</span>
          </div>
        ))}
        <p>
          用料中按现价重算 {money(row.repriced)}，按定价表或同类估算 {money(row.imputed)}。
        </p>
      </div>
    </details>
  )
}
