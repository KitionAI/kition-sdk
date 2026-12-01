import { useSyncExternalStore } from 'react'
import { KitRpcError, type KitHistoryAuthor, type KitSidePeer } from '@kition/kit-ui-protocol'

/** One read-only preview's author outlines, retained even before its canvas mounts. */
export function historyAuthors(peer: KitSidePeer) {
  let entries: KitHistoryAuthor[] = []
  const listeners = new Set<() => void>()
  function replace(next: KitHistoryAuthor[]) {
    entries = next
    for (const listener of listeners) listener()
    return {}
  }
  peer.handle('history/showAuthors', (params) => {
    if (!Array.isArray(params) || !params.every(entry => entry && typeof entry.author?.principal === 'string' &&
      typeof entry.author.name === 'string' && (entry.author.color === undefined || typeof entry.author.color === 'string') &&
      Array.isArray(entry.objects) && entry.objects.every(id => typeof id === 'string'))) {
      throw new KitRpcError(-32602, 'Expected authors with lists of object ids')
    }
    return replace(params)
  })
  peer.handle('history/clearAuthors', () => replace([]))
  return {
    get: () => entries,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

const empty: KitHistoryAuthor[] = []
const absent: ReturnType<typeof historyAuthors> = { get: () => empty, subscribe: () => () => {} }

export function useHistoryAuthors(store = absent) {
  return useSyncExternalStore(store.subscribe, store.get, store.get)
}
