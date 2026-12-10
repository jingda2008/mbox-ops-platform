import { NormalizedApiError } from '../normalized-api'
import { useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'

export interface ScanOrderItem {
  id: string
  name: string
  position: number
  tier: number
}

export function ScanMenuOrderEditor({items, onCancel, onSave}: {
  items: ScanOrderItem[]
  onCancel: () => void
  onSave: (ids: string[], movedId: string) => Promise<void>
}) {
  const [order, setOrder] = useState(items)
  const [moved, setMoved] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const dirty = order.some((item, i) => item.id !== items[i]!.id)
  function move(index:number, delta:number) {
    const next = [...order], other = index + delta
    if (!next[other] || next[other]!.tier !== next[index]!.tier) return
    next[index] = order[other]!
    next[other] = order[index]!
    setMoved(order[index]!.id)
    setOrder(next)
    setError('')
  }
  async function save() {
    if (saving || !dirty) return
    setSaving(true)
    try { await onSave(order.map(item => item.id), moved) }
    catch (cause) {
      setConflict(cause instanceof NormalizedApiError && cause.status === 409)
      setError(cause instanceof Error ? cause.message : '排序未能确认，请重试')
    }
    finally {setSaving(false)}
  }
  return <section className="scan-order-editor" aria-label="调整扫码菜单顺序">
    <header><strong>调整菜单顺序</strong><small>数字是扫码菜单中的位置。用箭头调整，保存后生效。</small>
      <div><button type="button" disabled={saving} onClick={onCancel}>{conflict ? '读取最新菜单' : '取消'}</button>
        <button type="button" disabled={saving || conflict || !dirty} onClick={() => void save()}>{saving ? '保存中' : '保存顺序'}</button></div>
      {error && <p role="alert">{error}</p>}</header>
    <ol>{order.map((item, i) => <li key={item.id}>
      {(i === 0 || order[i-1]!.tier !== item.tier) && <h4>{['限时可点','常规可点','暂不可点'][item.tier]}</h4>}
      <div className={moved === item.id ? 'is-moved' : ''}><b>{items[i]!.position}</b><strong>{item.name}</strong>
        <button type="button" aria-label={'上移'+item.name} disabled={saving || conflict || order[i-1]?.tier !== item.tier} onClick={() => move(i,-1)}><ArrowUp size={16}/></button>
        <button type="button" aria-label={'下移'+item.name} disabled={saving || conflict || order[i+1]?.tier !== item.tier} onClick={() => move(i,1)}><ArrowDown size={16}/></button>
      </div></li>)}</ol>
  </section>
}
