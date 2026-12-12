// Compare revisions only after the page has validated the request owner.
// A new visit has an independent counter, even at the same physical table.
function resolveCartSnapshot(current, incoming, context) {
  const { sharedCart, lines } = incoming
  const { scope } = context
  const generation = sharedCart ? Number(sharedCart.generation || 0) : current.generation
  const version = sharedCart ? Number(sharedCart.version || 0) : current.version
  if (sharedCart && current.scope === scope &&
    (generation < current.generation || (generation === current.generation && version < current.version))) {
    return { accepted: false }
  }
  // An equal revision can still update the location, payment policy or write freeze.
  const noteScope = scope + ':' + (sharedCart ? sharedCart.generation : current.generation)
  const clearNotes = noteScope !== current.noteScope || !lines.length
  const notes = clearNotes ? {} : current.notes || {}
  const retainedNotes = {}
  const cartQuantityByProduct = {}
  let cartCount = 0
  const cart = lines.map(line => {
    cartQuantityByProduct[line.productId] = (cartQuantityByProduct[line.productId] || 0) + line.quantity
    cartCount += line.quantity
    const noteUnits = (line.portionIds || []).map((portionId, index) => {
      const note = notes[portionId] || ''
      if (note) retainedNotes[portionId] = note
      return { portionId, label: line.quantity > 1 ? '第' + (index + 1) + '份备注' : '菜品备注', note }
    })
    return { ...line, noteUnits }
  })
  const serverTotal = sharedCart && Number(sharedCart.totalAmountMinor)
  const total = Number.isSafeInteger(serverTotal) && serverTotal >= 0
    ? serverTotal
    : cart.reduce((sum, item) => sum + item.subtotalAmountMinor, 0)
  const checkoutCartChanged = current.couponScope !== scope
    || Boolean(sharedCart && (version !== current.version || generation !== current.generation))
  return { accepted:true, cart, cartCount, cartQuantityByProduct, version, generation, total,
    clearNotes, noteScope, retainedNotes, checkoutCartChanged }
}

module.exports = { resolveCartSnapshot }
