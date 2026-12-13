import { useEffect, useRef, type ReactNode } from 'react'
import { RefreshCw, type LucideIcon } from 'lucide-react'
import type { BusinessDayBlockerFact } from '../shared/business-day-closure-contracts'
import { shortPublicReference } from './public-reference'
import './staff-module-panel.css'

export type StaffModuleToolbar = { back: ReactNode; tools: ReactNode; navigation: ReactNode }

export function StaffModuleFrame({ title, icon: Icon, toolbar, onPhoneNavigation, onRefresh, loading = false, initialBlockerFact = null, children }: {
  title: string
  toolbar?: StaffModuleToolbar
  onPhoneNavigation?(host: HTMLDivElement | null): void
  icon: LucideIcon
  onRefresh?(): void
  loading?: boolean
  initialBlockerFact?: BusinessDayBlockerFact | null
  children: ReactNode
}) {
  // Move only the navigation controls. The active module, query and dialogs stay mounted.
  const navigationSlot = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!onPhoneNavigation || typeof window.matchMedia !== 'function') return
    const phone = window.matchMedia('(max-width: 759px)')
    const sync = () => onPhoneNavigation(phone.matches ? navigationSlot.current : null)
    sync()
    phone.addEventListener('change', sync)
    return () => {
      phone.removeEventListener('change', sync)
      onPhoneNavigation(null)
    }
  }, [onPhoneNavigation])

  return <section className="staff-module-panel" aria-label={title} data-action-reveal>
    <header className="staff-module-bar" data-refresh={onRefresh ? 'available' : 'hidden'}>
      {toolbar?.back ?? <Icon size={20} aria-hidden="true" />}
      <h1>{title}</h1>
      {onPhoneNavigation && <div ref={navigationSlot} className="staff-module-navigation-slot" />}
      {onRefresh && <button
        type="button"
        aria-label={`刷新${title}`}
        onClick={onRefresh}
        disabled={loading}
      >
        <RefreshCw size={18} className={loading ? 'is-spinning' : ''} />
      </button>}
      {toolbar?.tools}
    </header>
    {toolbar?.navigation}
    {initialBlockerFact !== null && <aside className="staff-module-blocker-fact" data-blocker-fact-id={initialBlockerFact.id}>
      <small>上一营业日尚未完成的事项</small>
      <strong>{initialBlockerFact.title}</strong>
      <p>{initialBlockerFact.orderPublicId ? `订单 ${shortPublicReference(initialBlockerFact.orderPublicId)} · ` : ''}{initialBlockerFact.reference}</p>
      <span>{initialBlockerFact.statusLabel}{initialBlockerFact.quantityText ? ` · ${initialBlockerFact.quantityText}` : ''}{initialBlockerFact.amountMinor !== null ? ` · ¥${(Math.abs(initialBlockerFact.amountMinor) / 100).toFixed(2)}` : ''}</span>
      <em>按本页任务直接办理；处理结果在对应记录中查看。</em>
    </aside>}
    {children}
  </section>
}
