/**
 * A `KdmStateStore` in memory: the KDM state lasts as long as the page.
 */
import type { StoredKdmState } from '@kition/kit-ui-protocol'
import type { KdmStateStore } from './types'

export function memoryKdmStateStore(): KdmStateStore {
  const kdmStates = new Map<string, StoredKdmState>()
  return {
    read: async (fileId) => kdmStates.get(fileId) ?? null,
    write: async (fileId, kdmState) => {
      kdmStates.set(fileId, kdmState)
    },
  }
}
