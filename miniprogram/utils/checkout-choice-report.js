// Keep optional aggregate analytics off the order and authorization request paths.
function reportCheckoutChoice(scene, step) {
  try {
    if (typeof wx.reportEvent === 'function') wx.reportEvent('checkout_choice', { scene, step })
  } catch (_) { /* Metrics availability must not interrupt a customer action. */ }
}
module.exports = { reportCheckoutChoice }
