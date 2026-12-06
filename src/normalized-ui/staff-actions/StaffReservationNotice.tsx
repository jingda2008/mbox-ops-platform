import { CalendarDays, ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { StaffActionsApi } from './staff-actions-api'
import './staff-reservation-notice.css'

export function StaffReservationNotice({ sessionId, enabled, onNavigate }: {
  sessionId: string
  enabled: boolean
  onNavigate(route: string): void
}) {
  const api = useMemo(() => new StaffActionsApi({staffSessionId: sessionId}), [sessionId])
  const [counts, setCounts] = useState({current: 0, carryover: 0})
  const [stale, setStale] = useState(false)

  useEffect(() => {
    setCounts({current: 0, carryover: 0})
    setStale(false)
    if (!enabled) return
    const abort = new AbortController()
    let inFlight = false
    let changedDuringRead = false
    async function read() {
      if (abort.signal.aborted || inFlight || document.visibilityState !== 'visible') return
      inFlight = true
      try {
        const result = await api.loadPendingReservationCounts(abort.signal)
        if (!abort.signal.aborted) {
          setCounts(result)
          setStale(false)
        }
      } catch (error) {
        if (!abort.signal.aborted) {
          const denied = [401, 403].includes((error as {status?: number}).status ?? 0)
          if (denied) setCounts({current: 0, carryover: 0})
          setStale(!denied)
        }
      } finally {
        inFlight = false
        if (changedDuringRead) {
          changedDuringRead = false
          void read()
        }
      }
    }
    function onChange() {
      if (inFlight) changedDuringRead = true
      else void read()
    }
    void read()
    const timer = window.setInterval(read, 15_000)
    document.addEventListener('visibilitychange', read)
    window.addEventListener('online', read)
    window.addEventListener('mbox:reservations-changed', onChange)
    return () => {
      abort.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
      window.removeEventListener('online', read)
      window.removeEventListener('mbox:reservations-changed', onChange)
    }
  }, [api, enabled])

  if (!enabled || (!stale && !counts.current && !counts.carryover)) return null
  return <aside className="staff-reservation-notice" aria-label="新预约待接单提醒">
    <strong role="status"><CalendarDays size={18} aria-hidden="true" />{stale ? '预约数量待更新' : '预约待确认'}</strong>
    <div className="staff-reservation-notice-actions">
      {(['current', 'carryover'] as const).filter(range => stale || counts[range] > 0).map(range =>
        <button type="button" key={range} onClick={() => onNavigate(`/staff/reservations?range=${range}&status=pending`)}>
          {range === 'current' ? '当前及以后' : '跨日'}{!stale && <b>{counts[range]}</b>}<ChevronRight size={15} aria-hidden="true" />
        </button>)}
    </div>
  </aside>
}
