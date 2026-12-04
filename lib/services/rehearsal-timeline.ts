/** Absolute rehearsal timestamps keep the existing live cursor behavior
 * without interpreting midnight or weekday as a new service. */
export function rehearsalCursorSpan(nodes: readonly { id: string; dueAt: string; sortOrder: number }[], now: number) {
  if (!Number.isFinite(now)) return null;
  const sorted = nodes.map(node => ({ ...node, at: Date.parse(node.dueAt) }))
    .filter(node => Number.isFinite(node.at))
    .sort((a, b) => a.at - b.at || a.sortOrder - b.sortOrder);
  const first = sorted[0];
  const last = sorted.at(-1);
  if (!first || !last) return null;
  if (now <= first.at) return { previousId: first.id, nextId: first.id, ratio: 0 };
  if (now >= last.at) return { previousId: last.id, nextId: last.id, ratio: 0 };
  const nextIndex = sorted.findIndex(node => node.at > now);
  const previous = sorted[nextIndex - 1];
  const next = sorted[nextIndex];
  return { previousId: previous.id, nextId: next.id, ratio: (now - previous.at) / (next.at - previous.at) };
}

export function rehearsalItemCompleted(item: { id: string; isCompleted: boolean }, pending: { itemId: string; completed: boolean } | null) {
  return pending?.itemId === item.id ? pending.completed : item.isCompleted;
}


/** Reconcile only writes covered by this authoritative snapshot. A stale GET
 * cannot discard a newer click; scope loss aborts any outstanding write. */
export function reconcileRehearsalItems<T extends { owner: string; rehearsalId: string; itemId: string; controller: AbortController }>(
  writes: Map<string, T>, acknowledged: readonly T[], rehearsalId: string | null, owner: string,
) {
  for (const item of writes.values()) {
    if (!rehearsalId || item.rehearsalId !== rehearsalId || item.owner !== owner) {
      item.controller.abort();
      writes.delete(item.itemId);
    }
  }
  for (const item of acknowledged) {
    if (writes.get(item.itemId) === item) writes.delete(item.itemId);
  }
}
