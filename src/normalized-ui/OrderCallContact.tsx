import {useEffect,useState} from 'react'
import {useConfirmationDialog} from './ConfirmationDialog'

export function OrderCallContact({load,end}: {load: () => Promise<{contact:string}>; end?: () => Promise<unknown>}) {
  const { confirmAction } = useConfirmationDialog()
  const [ended,setEnded] = useState(false)
  const [phone,setPhone] = useState('')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  useEffect(() => {
    if (!phone) return
    const timer = window.setTimeout(() => setPhone(''), 30000)
    return () => window.clearTimeout(timer)
  },[phone])
  async function reveal() {
    setBusy(true)
    setError('')
    try { setPhone((await load()).contact) }
    catch (reason) { setError(reason instanceof Error ? reason.message : '无法读取本单联系电话') }
    finally { setBusy(false) }
  }
  async function finish() {
    if (!end || !await confirmAction({
      title: '结束本单电话联系？',
      description: '确认后将删除这笔订单保存的联系电话。',
      confirmLabel: '删除号码',
      cancelLabel: '保留号码',
      tone: 'danger',
    })) return
    setBusy(true)
    try { await end(); setPhone(''); setEnded(true) }
    catch (reason) { setError(reason instanceof Error ? reason.message : '删除失败，请重试') }
    finally { setBusy(false) }
  }
  if (ended) return <p>本单联系电话已删除</p>
  return <p>{phone ? <a href={`tel:${phone}`}>拨打本单联系人 {phone}</a>
    : <button type="button" onClick={reveal} disabled={busy}>查看本单联系电话</button>}
    {end && <button type="button" disabled={busy} onClick={finish}>结束本单电话联系</button>}
    {error && <small role="alert">{error}</small>}</p>
}
