// Best effort only. Never start a session, renew credentials, persist a queue
// or wait for delivery on a customer action.
const { getCustomerSessionRevision } = require('./auth')
const { request, reservationCookie } = require('./request')
const { randomId } = require('./id')

function start(page) {
  let revision, timer, observeTimer, observer, sending = false, closed = false
  const queue = [], viewed = new Map()
  function syncOwner() {
    const current = getCustomerSessionRevision()
    if (revision !== current) {
      revision = current
      queue.length = 0
      viewed.clear()
    }
  }
  function schedule() {
    if (!closed && !timer && !sending && queue.length) timer = setTimeout(flush, 4000)
  }
  async function flush(final = false) {
    clearTimeout(timer)
    timer = null
    if (sending) return
    sending = true
    try {
      syncOwner()
      if (!queue.length) return
      if (page.staffPointsOffline || page.data.busy || page.data.cartSyncing || page.data.checkoutLocked) {
        if (closed || page.staffPointsOffline) queue.length = 0
        return
      }
      const now = Date.now()
      // A tap immediately before navigation must not sit behind a screenful of views.
      if (closed && queue.length > 32) queue.sort((a,b) => Number(isView(a.kind))-Number(isView(b.kind)))
      const events = queue.splice(0, 32).map(({kind, key, at}) => ({kind, key, age: now - at}))
        .filter(row => row.age >= 0 && row.age <= 30000)
      if (!events.length || !reservationCookie()) return
      await request('/api/public/mini/menu-insights', {
        method: 'POST', requireTableSession: false,
        data: { batchId: randomId('menu'), events },
      })
    } catch (_) {
      // Drop this batch even on a lost reply. No retry traffic on weak networks.
    } finally {
      sending = false
      if (!final && closed && queue.some(event => !isView(event.kind))) {
        // One last batch of unsent actions after an in-flight send, never replay a failed batch.
        const actions = queue.filter(event => !isView(event.kind)).slice(0, 32)
        queue.splice(0, queue.length, ...actions)
        void flush(true)
      } else schedule()
    }
  }
  function isView(kind) { return kind === 'view' || kind === 'ticket_view' }
  function record(kind, key) {
    if (closed || !key || page.staffPointsOffline) return
    syncOwner()
    const at = Date.now()
    if (isView(kind)) {
      const target = kind + ':' + key
      if (queue.length >= 32 || at - (viewed.get(target) || 0) < 300000) return
      if (viewed.size >= 256) viewed.delete(viewed.keys().next().value)
      viewed.set(target, at)
    }
    if (queue.length < 64) queue.push({ kind, key, at })
    schedule()
  }
  function disconnect() {
    clearTimeout(observeTimer)
    const previous = observer
    observer = null
    try { previous?.disconnect() } catch (_) {}
  }
  return {
    tap(code, child = false) {
      if (typeof code !== 'string') return
      if (code === 'all') return record('shortcut', child ? 'child_all' : 'all')
      if (code === 'recommendation' || code === 'bundles' || code === '@tickets') return record('shortcut', code)
      record('tap', code === '@other' ? 'other' : code.replace(/^@category:/, ''))
    },
    shortcut(key) { record('shortcut', key) },
    detail(id) { record('detail', id) },
    ticket(id) { record('ticket_detail', id) },
    add(id) { record('add', id) },
    observe() {
      if (closed || (!page.createIntersectionObserver && !wx.createIntersectionObserver)) return
      disconnect()
      // Debounce quick swipes and searches. Never infer visibility from list membership.
      observeTimer = setTimeout(() => {
        try {
          if (closed || (!page.data.visibleProducts.length && !page.data.visibleTickets.length)) return
          const options = { observeAll: true, thresholds: [0, 0.5] }
          const current = page.createIntersectionObserver
            ? page.createIntersectionObserver(options) : wx.createIntersectionObserver(page, options)
          observer = current
          current.relativeToViewport().observe('.product-row', entry => {
            if (observer !== current || !(entry.intersectionRatio >= 0.5)) return
            if (entry.dataset?.ticket) record('ticket_view', entry.dataset.ticket)
            else record('view', entry.dataset?.id)
          })
        } catch (_) { disconnect() }
      }, 180)
    },
    close() {
      closed = true
      disconnect()
      void flush(true)
    },
  }
}
module.exports = { start }
