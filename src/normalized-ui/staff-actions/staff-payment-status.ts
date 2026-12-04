import type { OnlinePaymentAction, TerminalOnlinePaymentStatus } from '../../shared/online-payment-contracts'

export type StaffPaymentStatus = 'pending' | 'succeeded' | 'failed' | 'closed'

const terminalMessages: Record<TerminalOnlinePaymentStatus, string> = {
  succeeded: '本笔已确认到账',
  refunded: '原付款已全额退款',
  partially_refunded: '原付款已部分退款',
  closed: '原付款已关闭',
  failed: '本次付款未成功',
}

export function isTerminalStatus(value: unknown): value is TerminalOnlinePaymentStatus {
  return typeof value === 'string' && Object.hasOwn(terminalMessages, value)
}

export function staffPaymentResult(action: OnlinePaymentAction) {
  const status = action.terminalPaymentStatus
  if (action.status !== 'resolved' || !isTerminalStatus(status)) return null
  return {
    status: status === 'refunded' || status === 'partially_refunded' ? 'succeeded' as const : status,
    message: terminalMessages[status],
  }
}

/** Observe the local payment only. A long-running checkout must not keep polling rapidly. */
export function watchStaffPaymentStatus(
  read: (signal: AbortSignal) => Promise<StaffPaymentStatus>,
  finish: (status: Exclude<StaffPaymentStatus, 'pending'>) => void,
  fast: boolean,
): () => void {
  const controller = new AbortController()
  const started = Date.now()
  let timer: number | undefined
  let reading = false
  let done = false

  async function poll() {
    window.clearTimeout(timer)
    if (done || controller.signal.aborted || reading || document.visibilityState === 'hidden') return
    reading = true
    let status: StaffPaymentStatus = 'pending'
    try {
      status = await read(controller.signal)
    } catch {
      // A failed read leaves the original payment unresolved.
    } finally {
      reading = false
    }
    if (controller.signal.aborted) return
    if (status !== 'pending') {
      done = true
      finish(status)
      return
    }
    const elapsed = Date.now() - started
    const delay = fast && elapsed < 15_000 ? 1_000 : fast && elapsed < 45_000 ? 3_000 : 10_000
    if (!document.hidden) timer = window.setTimeout(poll, delay)
  }

  void poll()
  document.addEventListener('visibilitychange', poll)
  return () => {
    controller.abort()
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', poll)
  }
}
