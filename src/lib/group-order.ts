/**
 * Pure group ordering rules. The `groups` array order is the single source of
 * truth for sidebar ordering, so no extra persisted `order` field is needed.
 */
export interface OrderableGroup {
  id: string
}

function sameOrder<T extends OrderableGroup>(a: T[], b: T[]): boolean {
  return a.length === b.length && a.every((item, index) => item.id === b[index]?.id)
}

/** Move a group to a final zero-based index, clamping out-of-range input. */
export function moveGroupToIndex<T extends OrderableGroup>(groups: T[], id: string, toIndex: number): T[] {
  const from = groups.findIndex((group) => group.id === id)
  if (from < 0 || groups.length < 2 || !Number.isFinite(toIndex)) return groups
  const to = Math.max(0, Math.min(groups.length - 1, Math.round(toIndex)))
  if (to === from) return groups

  const next = [...groups]
  const [group] = next.splice(from, 1)
  next.splice(to, 0, group)
  return next
}

/**
 * Move a group before or after a target group. Target identity (rather than a
 * precomputed index) keeps drag sorting correct when hidden/filtered groups are
 * present and the source has already been removed from the array.
 */
export function moveGroupRelative<T extends OrderableGroup>(
  groups: T[],
  id: string,
  targetId: string,
  before: boolean
): T[] {
  const from = groups.findIndex((group) => group.id === id)
  if (from < 0 || id === targetId) return groups
  const target = groups.findIndex((group) => group.id === targetId)
  if (target < 0) return groups

  const next = [...groups]
  const [group] = next.splice(from, 1)
  const targetAfterRemoval = next.findIndex((item) => item.id === targetId)
  if (targetAfterRemoval < 0) return groups
  next.splice(targetAfterRemoval + (before ? 0 : 1), 0, group)

  return sameOrder(groups, next) ? groups : next
}
