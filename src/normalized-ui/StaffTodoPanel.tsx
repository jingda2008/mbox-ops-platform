import { createPortal } from 'react-dom'
import { CircleCheck, RefreshCw } from 'lucide-react'
import {beijingDisplayTime} from './beijing-display-time'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { NormalizedApiClient, NormalizedApiError } from '../normalized-api'
import type { StaffBootstrapView } from '../shared/normalized-contracts'
import { staffTodoSources, uniqueStaffTodos, type StaffTodo } from './staff-todo-model'
import { useStaffViewState } from './staff-view-state'

interface TodoCount { total: number; action: number; waiting: number; asOf: string; activities?: { pendingPayment: number; requestedRefund: number; processingRefund: number } }
interface CountResult { id: string; label: string; count: TodoCount | null; error: boolean }

interface SourceResult { id: string; label: string; route: string; items: StaffTodo[]; error: string | null; limited: boolean }
const domainLabels = { service: '服务', member: '会员', refund: '退款', print: '打印' }

export function StaffTodoPanel({ api, bootstrap, onNavigate, onLoginRequired, shortcutHost, onShortcut }: {
  shortcutHost?: HTMLElement | null; onShortcut?(): void
  api: NormalizedApiClient; bootstrap: StaffBootstrapView; onNavigate?(route: string): void; onLoginRequired?(): void
}) {
  const signature = `${bootstrap.staff.id}:${bootstrap.access.permissions.join(',')}:${bootstrap.navigation.map(item => item.code).join(',')}`
  const latest = useRef(bootstrap)
  latest.current = bootstrap
  const sources = useMemo(() => staffTodoSources(latest.current), [signature])
  const [results, setResults] = useState<SourceResult[]>([])
  const [counts, setCounts] = useState<CountResult[]>([])
  const [loading, setLoading] = useState(true)
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  const [savedFilter, setFilter] = useStaffViewState<'all' | StaffTodo['domain']>('home:todo-domain', 'all')
  const [stateFilter, setStateFilter] = useStaffViewState<StaffTodo['state']>('home:todo-state', 'action')
  const [limit, setLimit] = useState(12)
  const request = useRef<AbortController | null>(null)
  const login = useRef(onLoginRequired)
  login.current = onLoginRequired
  const load = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    const countedSources = sources.filter(source => source.id === 'refunds' || source.id === 'printing')
    const summaryReads = countedSources.map(async source => {
      const response = await api.getEndpoint<{ data: TodoCount & { refunds?: Omit<TodoCount, 'asOf'> } }>(source.id === 'refunds' ? '/api/payments/workbench/todo-summary' : '/api/hardware/print-jobs/summary', { signal: controller.signal })
      const count = source.id === 'refunds' ? { ...response.data.refunds!, asOf: response.data.asOf, activities: response.data.activities } : response.data
      if (!count || ![count.total, count.action, count.waiting, ...(count.activities ? [count.activities.pendingPayment, count.activities.requestedRefund, count.activities.processingRefund] : [])].every(value => Number.isSafeInteger(value) && value >= 0) || typeof count.asOf !== 'string') throw new Error('待办汇总不完整')
      return count
    })
    const summaryBySource = new Map(countedSources.map((source, index) => [source.id, summaryReads[index]]))
    const countResults = Promise.allSettled(summaryReads.map(async (promise, index) => {
      const source = countedSources[index]
      let row: CountResult
      try { row = { id: source.id, label: source.label, count: await promise, error: false } }
      catch (error) {
        row = { id: source.id, label: source.label, count: null, error: true }
        if (error instanceof NormalizedApiError && error.recovery === 'login' && !controller.signal.aborted) login.current?.()
      }
      if (!controller.signal.aborted) setCounts(previous => [...previous.filter(item => item.id !== row.id), row])
      if (row.error) throw new Error('部分汇总未更新')
    }))
    const settled = await Promise.allSettled(sources.map(async source => {
      let items: StaffTodo[] = []
      let error: string | null = null
      let denied = false
      try {
        const count = await summaryBySource.get(source.id)?.catch((reason: unknown) => {
          if (reason instanceof NormalizedApiError && (reason.status === 403 || reason.recovery === 'login')) throw reason
          return null
        })
        if (!count || count.total || count.action || count.waiting) {
          const response = await api.getEndpoint<{data:unknown}>(source.endpoint, {signal:controller.signal})
          items = source.map(response.data)
        }
      } catch (reason) {
        denied = reason instanceof NormalizedApiError && (reason.status === 403 || reason.recovery === 'login')
        if (reason instanceof NormalizedApiError && reason.recovery === 'login' && !controller.signal.aborted) login.current?.()
        error = denied ? '当前权限已变更，请刷新工作台核对' : '读取失败，当前结果可能不完整'
      }
      if (!controller.signal.aborted) setResults(previous => [...previous.filter(item=>item.id!==source.id), {
        id:source.id,label:source.label,route:source.route,items:denied?[]:error?previous.find(item=>item.id===source.id)?.items??[]:items,
        error,limited:source.limit!==undefined,
      }])
      if (error) throw new Error(error)
    }))
    const countsSettled = await countResults
    if (controller.signal.aborted) return
    setLoading(false)
    if ([...settled, ...countsSettled].every(result => result.status === 'fulfilled')) {
      setUpdatedAt(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }))
    }
  }, [api, sources])
  useEffect(() => {
    void load()
    const refresh = () => { if (document.visibilityState === 'visible') void load() }
    const timer = window.setInterval(refresh, 30_000)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => { request.current?.abort(); window.clearInterval(timer); window.removeEventListener('online', refresh); document.removeEventListener('visibilitychange', refresh) }
  }, [load])
  if (sources.length === 0) return null
  const domains = new Set(sources.map(source => source.domain))
  const filter = savedFilter !== 'all' && domains.has(savedFilter) ? savedFilter : 'all'
  const visibleResults = results.filter(result => sources.some(source => source.id === result.id))
  const visibleCounts = counts.filter(item => sources.some(source => source.id === item.id))
  const todos = uniqueStaffTodos(visibleResults.flatMap(result => result.items))
  const errors = visibleResults.filter(result => result.error)
  const staleIds = new Set(errors.flatMap(result => result.items.map(item => item.id)))
  const scoped = filter === 'all' ? todos : todos.filter(todo => todo.domain === filter)
  const matching = scoped.filter(todo => todo.state === stateFilter)
  const completeRead = !loading && visibleResults.length === sources.length && !errors.length
    && !visibleCounts.some(item => item.error)
  const actionCount = scoped.filter(todo => todo.state === 'action').length
  const waitingCount = scoped.length - actionCount
  const oldestAction = stateFilter === 'action' ? matching.filter(todo => !staleIds.has(todo.id) && todo.time)
    .sort((a, b) => a.time!.localeCompare(b.time!))[0] : undefined
  const ordered = oldestAction ? [oldestAction, ...matching.filter(todo => todo.id !== oldestAction.id)] : matching
  const currentActionCount = todos.filter(todo => !staleIds.has(todo.id) && todo.state === 'action').length
  const fullyEmpty = updatedAt && visibleResults.length === sources.length && !errors.length && !todos.length
    && visibleCounts.every(({count}) => count && count.total === 0 && count.action === 0 && count.waiting === 0
      && Object.values(count.activities ?? {}).every(value => value === 0))
  if (fullyEmpty) return <section className="normalized-section staff-unified-todos staff-todos-clear" aria-labelledby="staff-todo-title">
    <h2 id="staff-todo-title"><CircleCheck size={20} aria-hidden="true"/>待办事项</h2><small role="status">暂无待办 · {updatedAt} 更新</small>
    <button type="button" aria-label="刷新待办" disabled={loading} onClick={() => void load()}><RefreshCw size={17}/></button>
  </section>
  return <section className="normalized-section staff-unified-todos" aria-labelledby="staff-todo-title">
    {shortcutHost && !loading && (currentActionCount > 0 || visibleCounts.some(row => !row.error && row.count && row.count.action > 0)) && createPortal(
      <button type="button" onClick={() => { setFilter('all'); setStateFilter('action'); onShortcut?.() }}>
        <strong>{currentActionCount ? `当前待处理 · 已列出 ${currentActionCount} 项` : '当前有待处理事项'}</strong><span>去处理 ›</span>
      </button>, shortcutHost)}
    <div className="normalized-section-heading">
      <div>
        <h2 id="staff-todo-title">待办事项</h2>
        <small>{loading ? '正在读取各业务待办' : completeRead && updatedAt
          ? `已加载 ${todos.length} 项 · ${updatedAt} 更新`
          : updatedAt ? `最近全部核对成功 ${updatedAt}` : '尚未完整读取各业务待办'}</small>
      </div>
      <button type="button" className="staff-todo-refresh" aria-label="刷新待办" disabled={loading} onClick={() => void load()}>
        <RefreshCw size={17} aria-hidden="true" />刷新
      </button>
    </div>
    <div className="staff-todo-filters">
      <div role="group" aria-label="待办处理状态">
        <button type="button" aria-label="现在可处理" aria-description={completeRead ? `已加载的待办中有 ${actionCount} 项` : undefined} aria-pressed={stateFilter === 'action'} onClick={() => setStateFilter('action')}>
          现在可处理{completeRead && <b>{actionCount}</b>}
        </button>
        <button type="button" aria-label="等待处理" aria-description={completeRead ? `已加载的待办中有 ${waitingCount} 项` : undefined} aria-pressed={stateFilter === 'waiting'} onClick={() => setStateFilter('waiting')}>
          等待处理{completeRead && <b>{waitingCount}</b>}
        </button>
      </div>
      <select aria-label="待办业务" value={filter} onChange={event => setFilter(event.target.value as typeof filter)}>
        <option value="all">全部业务</option>
        {[...domains].map(key => <option value={key} key={key}>{domainLabels[key]}</option>)}
      </select>
    </div>
    {errors.length > 0 && <div role="alert"><strong>部分待办未能更新</strong>{errors.map(result => <p key={result.id}>{result.label}：{result.error}。<button type="button" onClick={() => onNavigate?.(result.route)}>进入原业务核对</button></p>)}</div>}
    {matching.length === 0 ? <div className="staff-todo-empty" role="status">
      {loading ? '正在读取待办，请稍候' : !completeRead ? '部分数据未更新，请先重试。'
        : scoped.length > 0 ? <>
          {stateFilter === 'action' ? '当前筛选下只有等待中的事项。' : '当前筛选下只有可处理事项。'}
          <button type="button" onClick={() => setStateFilter(stateFilter === 'action' ? 'waiting' : 'action')}>
            {stateFilter === 'action' ? '查看等待事项' : '查看可处理事项'}
          </button>
        </> : filter !== 'all' && todos.length > 0 ? <>
          {domainLabels[filter]}暂无匹配明细。
          <button type="button" onClick={() => {setFilter('all'); setStateFilter(currentActionCount ? 'action' : 'waiting')}}>查看全部业务</button>
        </> : '已加载的待办中没有符合条件的事项。'}
    </div> : <div className="staff-todo-list">{ordered.slice(0, limit).map(todo => <article key={todo.id} data-todo-id={todo.id} className={todo.state === 'action' && !staleIds.has(todo.id) ? 'is-action' : undefined}>
      <div><small>{todo.id === oldestAction?.id ? '最早一条 · ' : ''}{domainLabels[todo.domain]} · {todo.owner}</small><strong>{todo.title}</strong><p>{todo.detail}</p>{staleIds.has(todo.id) && <em>上次数据，处理前需重新核对</em>}</div>
      <button type="button" disabled={!onNavigate} onClick={() => onNavigate?.(todo.route)}>{todo.next}</button>
    </article>)}</div>}
    {matching.length > limit && <button type="button" onClick={() => setLimit(value => value + 12)}>显示更多待办（还有 {matching.length - limit} 项）</button>}
    {visibleCounts.filter(item => !item.count || item.count.total > 0 || item.count.action > 0 || item.count.waiting > 0 || Object.values(item.count.activities ?? {}).some(value => value > 0)).map(item => <div key={item.id} className="staff-todo-authoritative-summary">
      {item.count ? <><p>{item.label}完整授权范围：共 {item.count.total} 项，当前可处理 {item.count.action} 项、等待处理 {item.count.waiting} 项；截至 {beijingDisplayTime(item.count.asOf)}（北京时间）。</p>{item.count.activities && <div>{([['unpaid', '活动待收款', item.count.activities.pendingPayment], ['requested', '活动待复核', item.count.activities.requestedRefund], ['processing', '活动待退款', item.count.activities.processingRefund]] as const).filter(([, , count]) => count > 0).map(([filter, label, count]) => <button type="button" key={filter} disabled={!onNavigate} onClick={() => onNavigate?.(`/staff/payments?activityFilter=${filter}`)}>{label} {count} 项</button>)}</div>}</> : <p role="alert">{item.label}完整范围汇总暂未读取，数量未知；上方仅显示已加载的待办。<button type="button" onClick={() => void load()}>重读待办汇总</button></p>}
    </div>)}
    {visibleResults.some(result => result.limited) && <details><summary>查询范围与更多记录</summary><p>此处合并当前权限可读取的服务、会员、退款和打印记录，同一业务记录只计一次。退款按前 100 个订单及报名读取，打印按前 100 条失败记录读取；更早事项请进入对应业务继续查询。</p>{visibleResults.filter(result => result.limited).map(result => <button key={result.id} type="button" onClick={() => onNavigate?.(result.route)}>全部{result.label}记录</button>)}</details>}
  </section>
}
