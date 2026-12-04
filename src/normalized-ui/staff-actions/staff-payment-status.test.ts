import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watchStaffPaymentStatus, type StaffPaymentStatus } from './staff-payment-status'

describe('staff barcode status feedback', () => {
  let page: EventTarget & { visibilityState: string; hidden: boolean }
  beforeEach(() => {
    vi.useFakeTimers()
    page = Object.assign(new EventTarget(), { visibilityState: 'visible', hidden: false })
    vi.stubGlobal('document', page)
    vi.stubGlobal('window', { setTimeout, clearTimeout })
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('reports a local success at the next early read and stops, including after a failed read', async () => {
    const read = vi.fn<() => Promise<StaffPaymentStatus>>().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce('pending').mockResolvedValue('succeeded')
    const finish = vi.fn()
    const stop = watchStaffPaymentStatus(read, finish, true)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(finish).toHaveBeenCalledExactlyOnceWith('succeeded')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(read).toHaveBeenCalledTimes(3)
    stop()
  })

  it('waits while hidden, makes only one concurrent read and discards a reply after closing', async () => {
    let resolve!: (s: StaffPaymentStatus) => void
    const read = vi.fn((_signal: AbortSignal) => new Promise<StaffPaymentStatus>(r => { resolve = r }))
    const finish = vi.fn()
    page.hidden = true
    page.visibilityState = 'hidden'
    const stop = watchStaffPaymentStatus(read, finish, true)
    expect(read).not.toHaveBeenCalled()
    page.hidden = false
    page.visibilityState = 'visible'
    page.dispatchEvent(new Event('visibilitychange'))
    page.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(read).toHaveBeenCalledTimes(1)
    stop()
    expect(read.mock.calls[0]![0].aborted).toBe(true)
    resolve('succeeded')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(finish).not.toHaveBeenCalled()
  })
})
