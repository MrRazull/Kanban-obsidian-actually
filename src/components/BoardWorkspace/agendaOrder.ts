/** Restore visible entries according to the session order, including parked items. */
export function orderAgendaEntries<T extends { itemId: string }>(
  agenda: readonly T[],
  order: readonly string[]
): T[] {
  const byId = new Map(agenda.map((entry) => [entry.itemId, entry]));
  const ordered: T[] = [];
  order.forEach((itemId) => {
    const entry = byId.get(itemId);
    if (!entry) return;
    byId.delete(itemId);
    ordered.push(entry);
  });
  return [...ordered, ...byId.values()];
}

/** Move an agenda card around its adjacent visible peer without losing parked IDs. */
export function moveAgendaOrder(
  order: readonly string[],
  itemId: string,
  targetId: string,
  delta: -1 | 1
): string[] {
  const remaining = order.filter((id) => id !== itemId);
  const targetIndex = remaining.indexOf(targetId);
  if (targetIndex < 0) return order.slice();
  remaining.splice(targetIndex + (delta > 0 ? 1 : 0), 0, itemId);
  return remaining;
}
