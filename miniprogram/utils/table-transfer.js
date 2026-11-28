// Keep a transfer tied to the verified visit and the physical scan that received it.
let notice = null
const listeners = new Set()

function currentTransfer(session) {
  return notice && session && session.cartScope === notice.cartScope && session.scanNonce === notice.scanNonce
    ? notice.message : ''
}

function recordTransfer(session, message) {
  if (!session || !session.cartScope || !session.scanNonce || !message || currentTransfer(session) === message) return
  notice = { cartScope: session.cartScope, scanNonce: session.scanNonce, message }
  for (const listener of listeners) listener(message)
}

function observeTransfers(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

module.exports = { currentTransfer, recordTransfer, observeTransfers }
