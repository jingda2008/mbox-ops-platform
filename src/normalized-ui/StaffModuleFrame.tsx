import type { ReactNode } from 'react'
import { RefreshCw, type LucideIcon } from 'lucide-react'
import type { BusinessDayBlockerFact } from '../shared/business-day-closure-contracts'
import { shortPublicReference } from './public-reference'
import './staff-module-panel.css'

export type StaffModuleToolbar = { back: ReactNode; tools: ReactNode; navigation: ReactNode }

export function StaffModuleFrame({ title, icon: Icon, toolbar, onRefresh, loading = false, initialBlockerFact = null, children }: {
  title: string
  toolbar?: StaffModuleToolbar
  icon: LucideIcon
  onRefresh?(): void
  loading?: boolean
  initialBlockerFact?: BusinessDayBlockerFact | null
  children: ReactNode
}) {
  return <section className="staff-module-panel" aria-label={title} data-action-reveal>
    <header className="staff-module-bar" data-refresh={onRefresh ? 'available' : 'hidden'}>
      {toolbar?.back ?? <Icon size={20} aria-hidden="true" />}
      <h1>{title}</h1>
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
