/**
 * A `DocumentDataStore` in memory: a document's data lasts as long as the page. Each commit moves
 * the version on; a commit whose `expected` is not the kept version is refused
 * (`EmbedConflictError`) and writes nothing.
 */
import { EmbedConflictError } from './errors'
import type { DocumentDataStore, KitionComments, StoredDocumentData } from './types'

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

/**
 * Two comments parts merged by id (KitEmbed R3), for a commit that lost the race to another
 * editor's: every thread and comment of either (union, so neither editor's new comment is lost); a
 * thread both have keeps `ours`' state (resolved, anchor) and order, the others' threads after; of a
 * comment both have, the newer (`created`, `ours` on a tie) wins. The format, role and file are
 * `ours`'. `theirs` `null`: `ours` as it is.
 */
export function mergeCommentParts(ours: KitionComments | null, theirs: KitionComments | null): KitionComments | null {
  if (!theirs) return ours
  if (!ours) return theirs
  const newer = <T extends { created?: string }>(mine: T, other: T) => ((other.created ?? '') > (mine.created ?? '') ? other : mine)
  const theirThreads = new Map(theirs.threads.map((thread) => [thread.id, thread]))
  const threads = ours.threads.map((thread) => {
    const other = theirThreads.get(thread.id)
    if (!other) return thread
    theirThreads.delete(thread.id)
    const others = new Map(other.comments.map((comment) => [comment.id, comment]))
    const comments = thread.comments.map((comment) => {
      const twin = others.get(comment.id)
      others.delete(comment.id)
      return twin ? newer(comment, twin) : comment
    })
    return { ...thread, comments: [...comments, ...others.values()] }
  })
  return { ...ours, threads: [...threads, ...theirThreads.values()] }
}
