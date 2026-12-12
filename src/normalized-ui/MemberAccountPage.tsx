import { useState, type FormEvent } from 'react'
import { ShieldCheck } from 'lucide-react'
import type { NormalizedApiClient, StaffAuthView } from '../normalized-api'
import type { BusinessDayBlockerFact } from '../shared/business-day-closure-contracts'
import { StaffModuleFrame, type StaffModuleToolbar } from './StaffModuleFrame'
import { useStaffViewState } from './staff-view-state'
import './customer-experience-management-panel.css'

export function MemberAccountPage({ api, auth, toolbar, initialBlockerFact }: {
  api: NormalizedApiClient
  auth: StaffAuthView
  toolbar: StaffModuleToolbar
  initialBlockerFact: BusinessDayBlockerFact | null
}) {
  const [revision, setRevision] = useState(0)
  return <StaffModuleFrame title="会员账户查询" icon={ShieldCheck} toolbar={toolbar} initialBlockerFact={initialBlockerFact} onRefresh={() => setRevision(value => value + 1)}>
    <div className="staff-module-body customer-experience-management">
      <MemberAccountLookupPanel key={revision} api={api} auth={auth} />
    </div>
  </StaffModuleFrame>
}

interface StaffMemberAccountView {
  memberNo: string
  membershipStatus: string
  tier: 'member' | 'silver' | 'gold'
  availablePoints: number
  pendingRecoveryPoints: number
  lifetimeGrowth: number
  qualificationGrowth: number
  tierQualificationGrowth: number | null
  tierPeriodEndsAt: string | null
  updatedAt: string
  pointEntries: Array<{ entryType: string; delta: number; balanceAfter: number; reason: string; occurredAt: string }>
  growthEntries: Array<{ entryType: string; delta: number; balanceAfter: number; reason: string; occurredAt: string }>
}

function MemberAccountLookupPanel({ api, auth }: { api: NormalizedApiClient; auth: StaffAuthView }) {
  const canView = auth.permissions.includes('loyalty.account.view')
  const [memberNo, setMemberNo] = useStaffViewState('member:lookup', '')
  const [account, setAccount] = useState<StaffMemberAccountView | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  if (!canView) return null

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (memberNo.trim().length < 1 || busy) return
    setBusy(true); setNotice(''); setAccount(null)
    try {
      const response = await api.getEndpoint<{ data: StaffMemberAccountView }>(`/api/staff/loyalty/accounts?memberNo=${encodeURIComponent(memberNo.trim())}`)
      setAccount(response.data)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '会员账户暂时无法读取')
    } finally { setBusy(false) }
  }

  return <section className="staff-module-summary member-account-panel"><div>
    <form className="staff-module-form" onSubmit={(event) => void submit(event)}>
      <label><span className="staff-phone-label">会员号</span><input minLength={3} maxLength={64} value={memberNo} placeholder="请输入完整会员号" onChange={(event) => setMemberNo(event.target.value)} /></label>
      <button type="submit" disabled={busy || memberNo.trim().length < 1}>{busy ? '正在查询' : '查询账户'}</button>
    </form>
    {notice && <p className="staff-module-notice" role="status">{notice}</p>}
    {account !== null && <>
      <div className="staff-metric-grid">
        <article><small>当前等级</small><strong>{({ member: '普卡', silver: '银卡', gold: '金卡' } as const)[account.tier]}</strong></article>
        <article><small>可用积分</small><strong>{account.availablePoints}</strong></article>
        <article><small>资格成长值</small><strong>{account.qualificationGrowth}</strong></article>
        <article><small>累计成长值</small><strong>{account.lifetimeGrowth}</strong></article>
        <article><small>本等级周期评定时的成长值</small><strong>{account.tierQualificationGrowth ?? '暂无'}</strong></article>
        <article><small>待追回积分</small><strong>{account.pendingRecoveryPoints}</strong></article>
      </div>
      <p className="staff-module-footnote">会员号 {account.memberNo} · {({active:'有效会员',suspended:'会员已暂停',expired:'会员已过期',cancelled:'会员已注销',inactive:'会员未启用'} as Record<string,string>)[account.membershipStatus] ?? '会员状态待确认'} · 数据更新 {new Date(account.updatedAt).toLocaleString('zh-CN')}</p>
      <div className="activity-admin-list"><header><strong>最近积分流水</strong><small>最多20条</small></header>{account.pointEntries.length === 0 ? <p>暂无积分流水。</p> : account.pointEntries.map((entry, index) => <article key={`point-${entry.occurredAt}-${index}`}><div><strong>{entry.delta > 0 ? '+' : ''}{entry.delta}积分 · 余额{entry.balanceAfter}</strong><small>{entry.reason} · {new Date(entry.occurredAt).toLocaleString('zh-CN')}</small></div></article>)}</div>
      <div className="activity-admin-list"><header><strong>最近成长值流水</strong><small>最多20条</small></header>{account.growthEntries.length === 0 ? <p>暂无成长值流水。</p> : account.growthEntries.map((entry, index) => <article key={`growth-${entry.occurredAt}-${index}`}><div><strong>{entry.delta > 0 ? '+' : ''}{entry.delta}成长值 · 累计{entry.balanceAfter}</strong><small>{entry.reason} · {new Date(entry.occurredAt).toLocaleString('zh-CN')}</small></div></article>)}</div>
    </>}
  </div></section>
}
