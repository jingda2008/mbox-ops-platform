import { useCallback, useEffect, useState } from 'react'
import type { StaffActionsApiPort } from './staff-actions-api'
import { barcodeStorageKey, readBarcodeAttempt, replaceBarcodeAttempt, type BarcodeReceipt, type TableBarcodeAttempt } from './table-barcode-recovery'
import { isTerminalStatus, watchStaffPaymentStatus } from './staff-payment-status'

function load(employee: string, session: string) {
  try { return {attempt:readBarcodeAttempt(employee, session), storageError:false} }
  catch { return {attempt:null, storageError:true} }
}

export function useTableBarcode(api: StaffActionsApiPort, employee: string, session: string, terminal: (receipt: BarcodeReceipt, key: string) => void) {
  const [saved, setSaved] = useState(() => load(employee, session))
  const [result, setResult] = useState<{key:string; receipt:BarcodeReceipt | null} | null>(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const key = saved.attempt?.key
  const reload = useCallback(() => setSaved(load(employee, session)), [employee, session])
  useEffect(() => {
    reload()
    const sync = (event: StorageEvent) => {
      if (event.key === null || event.key === barcodeStorageKey(employee, session)) reload()
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [reload, employee, session])

  const attempt = saved.attempt
  useEffect(() => {
    if (!attempt || !api.lookupBarcodeReceipt) return
    let settled: BarcodeReceipt | null = null
    return watchStaffPaymentStatus(async signal => {
      try {
        const receipt = await api.lookupBarcodeReceipt!(attempt, signal)
        if (signal.aborted) return 'pending'
        setError('')
        setResult({key:attempt.key, receipt})
        if (receipt && isTerminalStatus(receipt.status)) {
          settled = receipt
          return 'succeeded'
        }
      } catch {
        if (!signal.aborted) { setResult(null); setError('暂时无法读取原付款，请重试。') }
      }
      return 'pending'
    }, () => {
      if (!settled) return
      terminal(settled, attempt.key)
      void replaceBarcodeAttempt(employee, session, attempt.key, null).then(reload).catch(reload)
    }, true)
  }, [api, attempt, employee, session, terminal, reload, revision])

  return {
    attempt, storageError:saved.storageError, error, reload,
    receipt:result?.key === key ? result?.receipt : null,
    missing:!!attempt && result !== null && result.key === key && result.receipt === null,
    check:() => {setError(''); setRevision(n => n+1)},
    save:async (next:TableBarcodeAttempt, previous:string|null) => {
      const changed = await replaceBarcodeAttempt(employee, session, previous, next)
      reload()
      if (!changed) throw new Error('本桌已有原付款待核对，请先查原付款。')
    },
    clear:async (key:string) => {await replaceBarcodeAttempt(employee,session,key,null); reload()},
  }
}
