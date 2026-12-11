const { orderSampleIdentity, sendOrderSamples } = require('./api')
const { getRuntimeConfig } = require('../config/index')

const networkTypes = ['wifi', '2g', '3g', '4g', '5g', 'none']
const pending = []
let sampled
let network = 'unknown'
let batch = null
let timer = null
let sending = false
let owner

function syncOwner() {
  const current = orderSampleIdentity()
  if (current !== owner) {
    owner = current
    batch = null
    pending.length = 0
  }
}

function updateNetwork(value) {
  network = networkTypes.includes(value.networkType) ? value.networkType : 'unknown'
  if (value.isConnected && (batch || pending.length)) schedule()
}

function schedule() {
  if (timer || sending) return
  timer = setTimeout(() => {
    timer = null
    void flush()
  }, 5000)
}

async function flush() {
  syncOwner()
  if (sending || network === 'none' || (!batch && !pending.length)) return
  sending = true
  let outgoing
  try {
    if (!batch) {
      const config = getRuntimeConfig()
      if (!config.miniProgramVersion) { pending.length = 0; return }
      batch = {
        batchId: [Date.now().toString(36), Math.random().toString(36).slice(2), Math.random().toString(36).slice(2)].join('-'),
        version: config.miniProgramVersion,
        environment: config.envVersion,
        samples: pending.splice(0, 32),
      }
    }
    outgoing = batch
    await sendOrderSamples(outgoing, owner)
    if (batch === outgoing) batch = null
  } catch (error) {
    // Keep the original batch across temporary authentication or network failures.
    const status = error && error.statusCode
    if (batch === outgoing && (error?.code === 'COMMAND_RECOVERY_SCOPE_CHANGED'
      || (status >= 400 && status < 500 && ![401, 408, 429].includes(status)))) batch = null
  } finally {
    sending = false
    if (!batch && pending.length) schedule()
  }
}

function record(stage, ms, ok) {
  if (sampled === undefined) {
    sampled = Math.random() < 0.1
    if (sampled) {
      // An unavailable network API must never interrupt an order operation.
      try {
        wx.getNetworkType({ success: updateNetwork })
        if (wx.onNetworkStatusChange) wx.onNetworkStatusChange(updateNetwork)
      } catch { network = 'unknown' }
    }
  }
  if (!sampled) return
  syncOwner()
  if (pending.length < 64) pending.push({ stage, network, ms: Math.min(120000, Math.max(0, Math.round(ms))), ok })
  schedule()
}

module.exports = { record }
