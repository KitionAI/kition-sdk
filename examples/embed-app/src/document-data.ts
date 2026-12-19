/**
 * The example's document data (`storage.documentData`): each file's KDM state and comments part,
 * kept in memory for this page and committed together. Versions count commits (`d1`, `d2`, …); a
 * commit over a version that moved on (two editors of one file commenting at once) is refused with
 * `EmbedConflictError` and writes nothing. The comments part is public JSON: `comments(fileId)` is
 * what an inbox would read, without starting the kit.
 */
import { EmbedConflictError, type DocumentDataStore, type KitionComments, type StoredDocumentData } from '@kition/sdk/embed'

export class DocumentDataMemory {
  private readonly kept = new Map<string, { data: StoredDocumentData; version: string }>()
  private commits = 0

  /** The comments part kept for a file, as the page could list it. */
  comments(fileId: string): KitionComments | null {
    return this.kept.get(fileId)?.data.comments ?? null
  }

  store(): DocumentDataStore {
    return {
      read: async (fileId, parts) => {
        const entry = this.kept.get(fileId)
        if (!entry) return { version: null }
        return { version: entry.version, ...(parts.includes('kdmState') ? { kdmState: entry.data.kdmState } : {}), ...(parts.includes('comments') ? { comments: entry.data.comments } : {}) }
      },
      commit: async (fileId, parts, { expected }) => {
        const entry = this.kept.get(fileId)
        if ((entry?.version ?? null) !== expected) throw new EmbedConflictError(fileId, entry?.version ?? null)
        this.commits += 1
        const data: StoredDocumentData = {
          kdmState: parts.kdmState !== undefined ? parts.kdmState : (entry?.data.kdmState ?? null),
          comments: parts.comments !== undefined ? parts.comments : (entry?.data.comments ?? null),
        }
        const version = `d${this.commits}`
        this.kept.set(fileId, { data, version })
        return { version }
      },
    }
  }
}
