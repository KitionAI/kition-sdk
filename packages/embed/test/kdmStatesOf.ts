/**
 * The `kdmState` part of a document data store, read and committed alone, each commit over the
 * version just read: how tests that look only at the KDM state reach `storage.documentData`.
 */
import type { StoredKdmState } from '@kition/kit-ui-protocol'
import type { DocumentDataStore } from '../src/types'

export function kdmStatesOf(data: DocumentDataStore) {
  return {
    read: async (fileId: string) => (await data.read(fileId, ['kdmState'])).kdmState ?? null,
    write: async (fileId: string, kdmState: StoredKdmState) => {
      const { version } = await data.read(fileId, [])
      await data.commit(fileId, { kdmState }, { fileVersion: kdmState.fileStamp, expected: version })
    },
  }
}
