/**
 * The document's comment threads for the page (`comments` events, `KitEmbed 1.1`; their mentions
 * and `commentChanged`, `KitEmbed 1.10`), read from the kit's KDM state. Comment threads are objects of the reserved types `CommentThread` and `Comment`
 * (KitModel rule M23), the same in every kit, so a copy of the KDM state read with a schema of
 * only those two types finds them without knowing the kit. The copy is read-only: it loads the
 * kit's snapshot and follows the KDM state's changes (`kdmState/export` since its version), and is
 * made only while someone listens.
 *
 * The ids it gives are in the command form (document-data plan 04 section 2): a thread is
 * `thread:<id>` and a comment `comment:<id>`, the same strings `comment.list`, the comments part and
 * the shared comment commands' parameters use, so a page that mirrors the threads replies with the
 * ids it heard. PDF and Design, whose comment commands are their own, name their comments their own
 * way in their commands.
 */
import { COMMENT_MENTIONS_DEF, COMMENT_THREAD_TYPE, COMMENT_THREAD_TYPE_DEF, COMMENT_TYPE, COMMENT_TYPE_DEF, KdmState, commentThreads, parseSchema, type CommentThread, type Schema } from '@kition/kdm'
import type { EmbedComment, EmbedCommentChange, EmbedCommentThread } from './types'

/** The KDM state as the copy reads it: the kit's `kdmState/export`. */
export type CommentSource = {
  exportChanges: (since: ArrayBuffer) => Promise<{ changes: ArrayBuffer }>
}

const buffer = (bytes: Uint8Array) => bytes.slice().buffer as ArrayBuffer

/**
 * A schema of the comment types alone, for `kit`'s documents of any schema version: it loads any
 * of the kit's documents and takes their changes without knowing the kit's own types. A comment's
 * `mentions` are declared, so a kit that keeps them has them read.
 */
export function commentSchema(kit: string): Schema {
  return parseSchema({
    kdm: 1,
    kit,
    // A document's minimum schema version is at most this, so every version of the kit's documents opens.
    schemaVersion: 0xffff_ffff,
    root: COMMENT_THREAD_TYPE,
    types: { [COMMENT_THREAD_TYPE]: COMMENT_THREAD_TYPE_DEF, [COMMENT_TYPE]: { ...COMMENT_TYPE_DEF, fields: { ...COMMENT_TYPE_DEF.fields, mentions: COMMENT_MENTIONS_DEF } } },
  })
}

/** The threads with their ids in the command form: `thread:<id>` and `comment:<id>`. */
function commandIds(threads: CommentThread[]): CommentThread[] {
  return threads.map((thread) => ({ ...thread, id: `thread:${thread.id}`, comments: thread.comments.map((comment) => ({ ...comment, id: `comment:${comment.id}` })) }))
}

/** Follows one kit's KDM state and answers its comment threads, ids in the command form. */
export class CommentReader {
  private readonly schema: Schema
  private copy: KdmState | null = null

  constructor(kit: string) {
    this.schema = commentSchema(kit)
  }

  /** The threads as the KDM state holds them now. */
  async threads(source: CommentSource): Promise<CommentThread[]> {
    if (this.copy) {
      try {
        const { changes } = await source.exportChanges(buffer(this.copy.version().encode()))
        if (changes.byteLength) this.copy.importChanges(new Uint8Array(changes))
        return commandIds(commentThreads(this.copy))
      } catch {
        // Another KDM state, or changes this copy cannot follow: start over from the kit's snapshot.
        this.copy = null
      }
    }
    const { changes } = await source.exportChanges(new ArrayBuffer(0))
    this.copy = KdmState.load(this.schema, new Uint8Array(changes))
    return commandIds(commentThreads(this.copy))
  }

  /** Forgets the copy, for a kit opened again. */
  reset() {
    this.copy = null
  }
}

/** One change naming `comment` of thread `threadId`: its author and its mentions. */
function said(kind: EmbedCommentChange['kind'], threadId: string, comment: EmbedComment): EmbedCommentChange {
  return {
    kind,
    threadId,
    commentId: comment.id,
    ...(comment.author ? { by: comment.author } : {}),
    ...(comment.mentions?.length ? { mentions: comment.mentions.map((mention) => ({ ...mention })) } : {}),
  }
}

/** Whether a comment's text or mentions differ (who the page says wrote it is no change). */
const changed = (a: EmbedComment, b: EmbedComment) => a.body !== b.body || JSON.stringify(a.mentions ?? []) !== JSON.stringify(b.mentions ?? [])

/**
 * The changes from the threads `before` to the threads `after` (`KitEmbed 1.10`, EM34), in the
 * order of `after`: for a new thread, `created` with its first comment and `replied` with any
 * other; for a thread both have, its comments `edited` and `deleted` in the order they had, then
 * those `replied` since, then `resolved` or `reopened`; last, the threads `deleted` whole.
 */
export function commentChanges(before: readonly EmbedCommentThread[], after: readonly EmbedCommentThread[]): EmbedCommentChange[] {
  const out: EmbedCommentChange[] = []
  const was = new Map(before.map((thread) => [thread.id, thread]))
  const still = new Set(after.map((thread) => thread.id))
  for (const thread of after) {
    const old = was.get(thread.id)
    if (!old) {
      thread.comments.forEach((comment, index) => out.push(said(index === 0 ? 'created' : 'replied', thread.id, comment)))
      if (thread.resolved) out.push({ kind: 'resolved', threadId: thread.id })
      continue
    }
    const now = new Map(thread.comments.map((comment) => [comment.id, comment]))
    for (const comment of old.comments) {
      const kept = now.get(comment.id)
      if (!kept) out.push({ kind: 'deleted', threadId: thread.id, commentId: comment.id })
      else if (changed(comment, kept)) out.push(said('edited', thread.id, kept))
    }
    const had = new Set(old.comments.map((comment) => comment.id))
    for (const comment of thread.comments) if (!had.has(comment.id)) out.push(said('replied', thread.id, comment))
    if (thread.resolved !== old.resolved) out.push({ kind: thread.resolved ? 'resolved' : 'reopened', threadId: thread.id })
  }
  for (const thread of before) if (!still.has(thread.id)) out.push({ kind: 'deleted', threadId: thread.id })
  return out
}
