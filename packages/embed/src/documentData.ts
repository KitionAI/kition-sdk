/**
 * A `DocumentDataStore` in memory: a document's data lasts as long as the page. Each commit moves
 * the version on; a commit whose `expected` is not the kept version is refused
 * (`EmbedConflictError`) and writes nothing.
 */
import { EmbedConflictError } from './errors'
import type { DocumentDataStore, StoredDocumentData } from './types'

export function memoryDocumentData(): DocumentDataStore {
  const kept = new Map<string, { data: StoredDocumentData; version: string }>()
  let next = 0
  return {
    read: async (fileId, parts) => {
      const entry = kept.get(fileId)
      if (!entry) return { version: null }
      return { version: entry.version, ...Object.fromEntries(parts.map((part) => [part, entry.data[part]])) }
    },
    commit: async (fileId, parts, { expected }) => {
      const entry = kept.get(fileId)
      if ((entry?.version ?? null) !== expected) throw new EmbedConflictError(fileId, entry?.version ?? null)
      next += 1
      const version = `d${next}`
      const data: StoredDocumentData = { kdmState: entry?.data.kdmState ?? null, comments: entry?.data.comments ?? null }
      if (parts.kdmState !== undefined) data.kdmState = parts.kdmState
      if (parts.comments !== undefined) data.comments = parts.comments
      kept.set(fileId, { data, version })
      return { version }
    },
  }
}

