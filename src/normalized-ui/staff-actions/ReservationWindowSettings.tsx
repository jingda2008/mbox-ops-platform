import {CalendarRange, ChevronDown} from 'lucide-react'
import {useRef, useState} from 'react'
import type {ReservationReception, ReservationWindow} from './reservation-reception'
import {StaffActionsApiError} from './staff-actions-api'

type SaveAttempt = {policy: ReservationWindow; key: string}

export function ReservationWindowSettings({api}:{api:Pick<ReservationReception,'readWindow'|'saveWindow'>}) {
  const [current, setCurrent] = useState<ReservationWindow | null>(null)
  const [days, setDays] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState<SaveAttempt | null>(null)
  const [message, setMessage] = useState<{text:string;error:boolean} | null>(null)
  const inFlight = useRef(false)
  const maxAdvanceDays = Number(days)
  const canSave = current !== null && Number.isInteger(maxAdvanceDays) && maxAdvanceDays >= 1
    && maxAdvanceDays <= 365 && maxAdvanceDays !== current.maxAdvanceDays

  async function read() {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setMessage(null)
    try {
      const policy = await api.readWindow()
      setCurrent(policy)
      setDays(String(policy.maxAdvanceDays))
      setAttempt(null)
    } catch {
      setCurrent(null)
      setMessage({text:'可预约范围暂时无法读取，请重试。',error:true})
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function save() {
    if (inFlight.current || !current || (!attempt && !canSave)) return
    const pending = attempt ?? {policy:{version:current.version,maxAdvanceDays},key:crypto.randomUUID()}
    inFlight.current = true
    setBusy(true)
    setAttempt(pending)
    setMessage(null)
    try {
      const policy = await api.saveWindow(pending.policy,pending.key)
      setCurrent(policy)
      setDays(String(policy.maxAdvanceDays))
      setAttempt(null)
      setMessage({text:`已保存，顾客最多可提前 ${policy.maxAdvanceDays} 天预约。`,error:false})
    } catch (error) {
      if (error instanceof StaffActionsApiError && error.code === 'RESERVATION_WINDOW_CHANGED') {
        setCurrent(null)
        setAttempt(null)
        setMessage({text:'预约范围已被更新，请重新读取后再保存。',error:true})
      } else {
        setMessage({text:'保存结果待确认，请核对本次保存。',error:true})
      }
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return <details className="staff-reservation-window" onToggle={event=>{
    if (event.currentTarget.open && !attempt) void read()
  }}>
    <summary><CalendarRange size={17} aria-hidden="true" /><strong>可预约范围</strong>
      {current && <span>未来 {current.maxAdvanceDays} 天</span>}
      <ChevronDown size={16} aria-hidden="true" />
    </summary>
    <form onSubmit={event=>{event.preventDefault();void save()}}>
      {current && <label htmlFor="reservation-advance-days">最多提前（天）
        <input id="reservation-advance-days" type="number" inputMode="numeric" min={1} max={365} step={1}
          value={days} onChange={event=>setDays(event.target.value)} disabled={busy||attempt!==null} required />
      </label>}
      {current && <p>可设 1–365 天。保存后用于新预约和改期，已登记的预约照常接待。</p>}
      {busy && <p role="status">{attempt ? '正在核对保存…' : '正在读取预约范围…'}</p>}
      {message && <p role={message.error?'alert':'status'}>{message.text}</p>}
      {!current && !busy && <button type="button" onClick={()=>void read()}>重新读取</button>}
      {current && <button type="submit" disabled={busy||(!attempt&&!canSave)}>{attempt?'核对本次保存':'保存范围'}</button>}
    </form>
  </details>
}
