// BAD-1189 (FORK.md "Claude models follow the account"): a paired server's model answers belong
// to the account selected there. Selecting another one from this app moves that server's epoch,
// which drops its held answers and makes open model pickers read the server again.
const epochs = new Map<string, number>()
const listeners = new Map<string, Set<() => void>>()

export function serverAccountModelCatalogEpoch(environmentId: string): number {
  return epochs.get(environmentId) ?? 0
}

export function bumpServerAccountModelCatalog(environmentId: string): void {
  epochs.set(environmentId, serverAccountModelCatalogEpoch(environmentId) + 1)
  for (const listener of listeners.get(environmentId) ?? []) {
    listener()
  }
}

export function subscribeServerAccountModelCatalog(
  environmentId: string,
  listener: () => void
): () => void {
  const set = listeners.get(environmentId) ?? new Set()
  set.add(listener)
  listeners.set(environmentId, set)
  return () => {
    set.delete(listener)
    if (!set.size) {
      listeners.delete(environmentId)
    }
  }
}
