export interface MenuOrderSlot {
  id: string
  tier: number
  sortOrder: number
}

export interface MenuOrderChange {
  id: string
  before: number
  after: number
}

/** Keep the current numeric slots wherever their tied items still have the
 * original relative order. Split ties only when needed to express the edit. */
function reassignTier(slots: MenuOrderSlot[], desired: MenuOrderSlot[]): MenuOrderChange[] {
  if (slots.every((slot, i) => slot.id === desired[i]!.id)) return []
  const originalIndex = new Map(slots.map((s, i) => [s.id, i]))
  const steps = slots.map((slot, i) => {
    if (!i) return 0
    const prev = desired[i - 1]!, next = desired[i]!
    const canKeepTie = slot.sortOrder === slots[i - 1]!.sortOrder && prev.sortOrder === next.sortOrder
      && originalIndex.get(prev.id)! < originalIndex.get(next.id)!
    return canKeepTie ? 0 : 1
  })
  function pushLater(values:number[]) {
    values[0] = Math.max(0, values[0]!)
    for (let i=1; i<values.length; i++) values[i] = Math.max(values[i]!, values[i-1]! + steps[i]!)
    return values
  }
  function pullEarlier(values:number[]) {
    values[values.length-1] = Math.min(100000, values[values.length-1]!)
    for (let i=values.length-2; i>=0; i--) values[i] = Math.min(values[i]!, values[i+1]! - steps[i+1]!)
    return values
  }
  const original = slots.map(slot => slot.sortOrder)
  const changesFor = (values:number[]) => desired.flatMap((item,i) =>
    item.sortOrder === values[i] ? [] : [{id:item.id, before:item.sortOrder, after:values[i]!}])
  const later = changesFor(pullEarlier(pushLater([...original])))
  const earlier = changesFor(pushLater(pullEarlier([...original])))
  return earlier.length < later.length ? earlier : later
}

export function scanMenuOrderChanges(slots: MenuOrderSlot[], orderedIds: string[]): MenuOrderChange[] {
  const selected = new Set(orderedIds)
  const byId = new Map(slots.map(slot => [slot.id, slot]))
  if (selected.size !== orderedIds.length || orderedIds.some(id => !byId.has(id))) throw new Error('商品列表已变化，请刷新菜单后重新排序')
  let next = 0
  const desired = slots.map(slot => selected.has(slot.id) ? byId.get(orderedIds[next++]!)! : slot)
  if (desired.some((item,i) => item.tier !== slots[i]!.tier)) throw new Error('限时可点、常规可点和暂不可点的商品只能分别排序')
  const changes: MenuOrderChange[] = []
  for (const tier of new Set(slots.map(s => s.tier))) {
    changes.push(...reassignTier(slots.filter(s => s.tier === tier), desired.filter(s => s.tier === tier)))
  }
  return changes
}
