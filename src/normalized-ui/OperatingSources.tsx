import { useEffect, useState, type RefObject } from 'react'
import { ListFilter } from 'lucide-react'
import { NormalizedApiError, type NormalizedApiClient } from '../normalized-api'
import type { OperatingDashboardProjection, OperatingDashboardSourceQuery } from '../shared/operating-dashboard'
import { beijingUpdatedAt, dashboardMoney, operatingDashboardPath, type DashboardReport } from './operating-dashboard-presentation'

type PageResult = Pick<OperatingDashboardProjection,'sources'> & { asOf: string }
export function OperatingSources({api, report, source, setSource, canReadCost, filterRef, onLoginRequired, onDenied}: {
  api: NormalizedApiClient; report: DashboardReport; source: OperatingDashboardSourceQuery; canReadCost: boolean
  setSource(query: OperatingDashboardSourceQuery): void; filterRef: RefObject<HTMLSelectElement | null>
  onLoginRequired: RefObject<() => void>; onDenied(): void
}) {
  const path = source.kind || source.category || source.page
    ? operatingDashboardPath({period: report.period, anchor: report.range.startDate},source) + '&view=sources' : ''
  const [result,setResult] = useState<{key:string; value?:PageResult; error?:string} | null>(null)
  const [retry,setRetry] = useState(0)
  const key = report.asOf + path + ':' + retry
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    void api.getEndpoint<{data: PageResult}>(path,{signal:controller.signal}).then(({data}) => {
      if (!Array.isArray(data?.sources?.rows) || !Number.isSafeInteger(data.sources.total) || typeof data.asOf !== 'string') throw new Error('经营来源明细不完整')
      if (!controller.signal.aborted) setResult({key,value:data})
    }).catch(reason => {
      if (controller.signal.aborted) return
      if (reason instanceof NormalizedApiError && reason.recovery === 'login') onLoginRequired.current()
      if (reason instanceof NormalizedApiError && reason.status === 403) { onDenied(); return }
      setResult({key,error:reason instanceof Error ? reason.message : '来源明细暂未读取'})
    })
    return () => controller.abort()
  },[api,path,key,onLoginRequired,onDenied])
  const current: { value?: PageResult; error?: string } | null = path ? result?.key === key ? result : null : {value:report}
  const page = current?.value?.sources
  const categoryLabel = (source.kind === 'cost' ? report.costBreakdown : report.incomeBreakdown).find(row => row.code === source.category)?.label
  return <section className="operating-detail-card" aria-label="经营来源明细">
    <div className="operating-section-head"><h2><ListFilter aria-hidden="true" size={19}/>来源明细</h2>
      <div className="operating-source-controls"><label>来源类型<select ref={filterRef} value={source.kind ?? ''} onChange={event => setSource(event.target.value ? {kind:event.target.value as OperatingDashboardSourceQuery['kind']} : {})}>
        <option value="">全部类型</option><option value="income">经营收入</option>{canReadCost && <option value="cost">经营成本</option>}<option value="receipt">实际收款</option><option value="refund">成功退款</option><option value="outstanding">本期待收</option>
      </select></label>{source.category && <button type="button" onClick={() => setSource({kind:source.kind})}>{categoryLabel} · 清除分类筛选</button>}</div>
    </div>
    {!current && <p role="status">正在读取来源明细…</p>}
    {current?.error && <p role="alert">{current.error} <button type="button" onClick={() => setRetry(value => value + 1)}>重试明细</button></p>}
    {page && <>
      {page.rows.length > 0 ? <><p>共 {page.total} 条 · 第 {page.page+1} 页{path && current?.value && ' · 明细更新于 '+beijingUpdatedAt(current.value.asOf)}</p>
        <div className="operating-source-list">{page.rows.map(row => <details key={row.kind+':'+row.id}>
          <summary><span>{row.label}<small>{row.businessDate ?? '归属待核对'}{row.missingCount > 0 && <em> · {row.missingCount} 项待补充</em>}</small></span><strong>{dashboardMoney(row.amountMinor)}</strong></summary>
          <dl><dt>来源单号</dt><dd>{row.publicId}</dd><dt>原始金额</dt><dd>{row.originalAmountMinor === undefined ? '—' : dashboardMoney(row.originalAmountMinor)}</dd></dl>
        </details>)}</div></> : <p className="operating-empty-line">所选来源范围暂无记录。</p>}
      {(page.page > 0 || page.hasMore) && <div className="operating-source-controls"><button type="button" disabled={page.page === 0} onClick={() => setSource({...source,page:page.page-1})}>上一页来源</button><button type="button" disabled={!page.hasMore} onClick={() => setSource({...source,page:page.page+1})}>下一页来源</button></div>}
    </>}
  </section>
}
