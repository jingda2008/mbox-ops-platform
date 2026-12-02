import { ChevronDown } from 'lucide-react'
import { useState } from 'react'
import type { StaffBootstrapView } from '../shared/normalized-contracts'

const groups = [
  { label: '查询与办理', codes: ['member-report', 'member-fulfillment', 'member-exceptions'] },
  { label: '权益与规则', codes: ['member-overview', 'member-rule-drafts', 'member-rule-approvals', 'member-rule-publish'] },
]
const labels: Record<string, string> = {
  'member-report':'会员报表', 'member-accounts': '查会员', 'member-fulfillment': '待领取', 'member-exceptions': '异常处理',
  'member-management': '会员办理与活动', 'member-overview': '等级与权益',
  'member-rule-drafts': '规则草稿', 'member-rule-approvals': '待审批', 'member-rule-publish': '待发布',
}

export function StaffMemberNavigation({ entries, activeRoute, onNavigate }: {
  entries: StaffBootstrapView['navigation']; activeRoute: string; onNavigate(route: string): void
}) {
  const [expanded, setExpanded] = useState(false)
  const button = (entry: StaffBootstrapView['navigation'][number]) => <button type="button" key={entry.code}
    aria-current={entry.route === activeRoute ? 'page' : undefined} onClick={() => onNavigate(entry.route)} aria-label={labels[entry.code]}>{entry.code === 'member-management' ? '办理与活动' : labels[entry.code]}</button>
  const primary = ['member-accounts', 'member-management'].flatMap(code => entries.filter(entry => entry.code === code))
  const current = entries.find(entry => entry.code.startsWith('member-') && entry.route === activeRoute && !primary.some(item => item.code === entry.code))
  if (current) primary.push(current)
  const availableGroups = groups.map(group => ({ label: group.label, entries: group.codes.flatMap(code => entries.filter(entry => entry.code === code && entry.code !== current?.code)) }))
    .filter(group => group.entries.length > 0)
  return <nav className="staff-member-workspace" aria-label="会员工作台">
    {primary.map(button)}
    {availableGroups.length > 0 && <button type="button" className="staff-member-more" aria-label="更多会员功能" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>更多<ChevronDown size={14} aria-hidden="true" /></button>}
    {expanded && availableGroups.map(group => <div key={group.label} role="group" aria-label={group.label}>
      <small>{group.label}</small>{group.entries.map(button)}
    </div>)}
  </nav>
}
