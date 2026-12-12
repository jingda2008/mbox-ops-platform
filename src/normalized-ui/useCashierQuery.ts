import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { NormalizedApiError, type NormalizedApiClient } from '../normalized-api'
import type { CashierWorkbenchView } from '../shared/cashier-workbench-contracts'
import { RefreshQueue } from './staff-actions/refresh-queue'
import { buildCashierQuery, type CashierScope, type CashierQuery } from './cashier-query'

type Options = CashierQuery & {
  api: Pick<NormalizedApiClient, 'getEndpoint'>
  busyKey: string | null
  refreshToken: number
  onLoginRequired(): void
  setDebtPage(page: number): void
}

export function useCashierQuery({
  api, collectionScope, page: debtPage, query, fromDate, toDate, areaId, paymentState,
  activityFilter, busyKey, refreshToken, onLoginRequired, setDebtPage,
}: Options) {
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [message, setMessage] = useState<string | null>(null)
  const [view, setView] = useState<CashierWorkbenchView | null>(null)
  const [loadedScope,setLoadedScope] = useState<CashierScope|null>(null)
  const [lastReadAt,setLastReadAt] = useState<Date | null>(null)
  const [areaOptions, setAreaOptions] = useState<Array<{ id: string; name: string }>>([])
  const read = useCallback(async (signal: AbortSignal) => {
    try {
      const search = buildCashierQuery({
        collectionScope, page: debtPage, query, areaId, paymentState, activityFilter, fromDate, toDate,
      })
      const response = await api.getEndpoint<{ data: CashierWorkbenchView }>(
        `/api/payments/workbench?${search.toString()}`, {signal},
      )
      if(signal.aborted)return
      const pagination = response.data.pagination
      if (debtPage > 0 && pagination && debtPage * pagination.pageSize >= pagination.totalCount) {
        setDebtPage(Math.max(0, Math.ceil(pagination.totalCount / pagination.pageSize) - 1))
        return
      }
      setMessage(null)
      setView(response.data)
      setLoadedScope(collectionScope)
      setLastReadAt(new Date())
      setAreaOptions((current) => {
        const next = new Map(current.map((area) => [area.id, area.name]))
        for (const order of response.data.orders) {
          if (order.areaId && order.areaName) next.set(order.areaId, order.areaName)
        }
        return [...next.entries()].map(([id, name]) => ({ id, name }))
      })
      setPhase('ready')
    } catch (error) {
      if(signal.aborted)return
      if (error instanceof NormalizedApiError && error.recovery === 'login') {
        onLoginRequired()
        throw error
      }
      setMessage(error instanceof Error ? error.message : '收银订单暂时无法读取')
      setPhase('error')
      throw error
    }
  }, [api, areaId, onLoginRequired, paymentState, query, activityFilter,collectionScope,debtPage,fromDate,toDate,setDebtPage])
  const refreshQueue = useMemo(() => new RefreshQueue(read), [read])
  const activeRefreshQueue=useRef<RefreshQueue|null>(refreshQueue)
  // Dispose on the committed query change, before any late result can paint.
  useLayoutEffect(() => {
    activeRefreshQueue.current = refreshQueue
    return () => {
      refreshQueue.cancel()
      if (activeRefreshQueue.current === refreshQueue) activeRefreshQueue.current = null
    }
  }, [refreshQueue])
  const load = useCallback(async (quiet = false) => {
    if (!quiet) { setPhase('loading'); setMessage(null) }
    await refreshQueue.request(!quiet).catch(() => { /* read already displays the error */ })
  }, [refreshQueue])

  useEffect(() => { void load() }, [load, query, refreshToken])
  useEffect(() => {
    if (phase === 'loading' || collectionScope === 'history') return
    const refresh = () => {
      if (document.visibilityState === 'visible' && busyKey === null) void load(true)
    }
    const changed = () => {
      if (document.visibilityState === 'visible' && busyKey === null) void refreshQueue.request(true).catch(() => { /* read already displays the error */ })
    }
    const timer = globalThis.setInterval(refresh, 15_000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('mbox:after-sales-changed',changed)
    return () => {
      globalThis.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('mbox:after-sales-changed',changed)
    }
  }, [busyKey, load, phase, query, refreshQueue, collectionScope])
  return { phase, setPhase, message, view, loadedScope, lastReadAt, areaOptions, refreshQueue, activeRefreshQueue, load }
}
