export interface TableBarcodeAttempt {
  key: string
  publicId: string
  employeeId: string
  sessionId: string
  orderIds: string[]
  amountMinor: number
  currency: string
  provider: 'postar' | 'simulation'
}

export interface BarcodeReceipt {
  id: string
  publicId: string
  amountMinor: number
  currency: string
  status: string
}

export const barcodeStorageKey = (employeeId: string, sessionId: string) =>
  `mbox.table-barcode.v1:${employeeId}:${sessionId}`

export function readBarcodeAttempt(employeeId: string, sessionId: string): TableBarcodeAttempt | null {
  const raw = localStorage.getItem(barcodeStorageKey(employeeId, sessionId))
  if (raw === null) return null
  const attempt = JSON.parse(raw)
  const prefix = 'staff-barcode-'
  if (!attempt || attempt.employeeId !== employeeId || attempt.sessionId !== sessionId
    || typeof attempt.key !== 'string' || !/^staff-barcode-[a-f0-9-]{36}$/.test(attempt.key)
    || attempt.publicId !== 'P' + attempt.key.slice(prefix.length).replaceAll('-', '')
    || !Number.isSafeInteger(attempt.amountMinor) || attempt.amountMinor < 1 || typeof attempt.currency !== 'string'
    || !['postar', 'simulation'].includes(attempt.provider) || !Array.isArray(attempt.orderIds)
    || !attempt.orderIds.length || !attempt.orderIds.every((id: unknown) => typeof id === 'string')) {
    throw new Error('本机收款记录无法识别，请到收银台核对原单。')
  }
  return attempt
}

/** Serialize journal reservations between tabs. Only immutable payment details are stored. */
export async function replaceBarcodeAttempt(
  employeeId: string, sessionId: string, expected: string | null, next: TableBarcodeAttempt | null,
) {
  const storageKey = barcodeStorageKey(employeeId, sessionId)
  const update = () => {
    if ((readBarcodeAttempt(employeeId, sessionId)?.key ?? null) !== expected) return false
    if (next) localStorage.setItem(storageKey, JSON.stringify(next))
    else localStorage.removeItem(storageKey)
    return true
  }
  if (navigator.locks) return navigator.locks.request(storageKey, update)

  // Older WebViews use a serialized IndexedDB transaction to protect the same journal.
  return new Promise<boolean>((resolve, reject) => {
    const open = indexedDB.open('mbox-payment-journal-locks', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('locks')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('locks', 'readwrite')
      let changed = false
      tx.objectStore('locks').get(storageKey).onsuccess = () => {
        try { changed = update() } catch { tx.abort() }
      }
      tx.oncomplete = () => { db.close(); resolve(changed) }
      tx.onabort = () => { db.close(); reject(new Error('本机无法保存付款记录，请核对原单。')) }
    }
  })
}
