/**
 * Pure tab ordering rules (pin zone / free zone), extracted for unit testing.
 * Invariant: all pinned tabs come first, in stable order; free tabs follow.
 */
export interface OrderableTab {
  id: string
  pinned?: boolean
}

export function pinnedCount<T extends OrderableTab>(tabs: T[]): number {
  let n = 0
  for (const t of tabs) {
    if (t.pinned) n++
    else break
  }
  return n
}

/**
 * Pin / unpin a tab.
 * - pin: move to the end of the pinned zone (leftmost area, after existing pins)
 * - unpin: move to the front of the free zone (right after the pinned zone)
 */
export function applyPin<T extends OrderableTab>(tabs: T[], id: string, pinned: boolean): T[] {
  const idx = tabs.findIndex((t) => t.id === id)
  if (idx < 0) return tabs
  const tab = { ...tabs[idx], pinned }
  const rest = tabs.filter((t) => t.id !== id)
  const at = pinnedCount(rest)
  return [...rest.slice(0, at), tab, ...rest.slice(at)]
}

/**
 * Move a tab to `toIndex` (final position in the array).
 * Pinned tabs are clamped to the pinned zone; free tabs to the free zone —
 * a pinned tab can never be dragged out, a free tab never into the pin zone.
 */
export function moveTab<T extends OrderableTab>(tabs: T[], id: string, toIndex: number): T[] {
  const from = tabs.findIndex((t) => t.id === id)
  if (from < 0 || tabs.length < 2) return tabs
  const pins = pinnedCount(tabs)
  const isPinned = !!tabs[from].pinned
  const lo = isPinned ? 0 : pins
  const hi = isPinned ? pins - 1 : tabs.length - 1
  const to = Math.max(lo, Math.min(hi, Math.round(toIndex)))
  if (to === from) return tabs
  const next = [...tabs]
  const [tab] = next.splice(from, 1)
  next.splice(to, 0, tab)
  return next
}