/**
 * Comments (KitModel rule M23), as the `kition-kdm` crate's `comment` module.
 *
 * People discuss a document in comment threads anchored to its objects. A thread is an object of
 * the reserved type `CommentThread`: its `anchor` (`CommentAnchor`: objects, a page, and optionally
 * a field, a range, a point), whether it is `resolved`, and its `comments` in order. A comment is an object of the
 * reserved type `Comment`: its `author` (a principal id; a file's own author name for comments
 * imported from a file), their display `name` when it was written, its `body` text, and when it was
 * `created` (ISO 8601 UTC; left out when the time is not known, as for a comment a file gives
 * without a date, never `''`).
 *
 * Comments live beside the content, never inside it, so a principal that may only comment (the
 * sync protocol's `commenter` role, 1.6) changes only these two types, which a server checks
 * without knowing the kit. A kit that keeps comments declares both types in its schema as
 * `COMMENT_THREAD_TYPE_DEF` (or `COMMENT_THREAD_TYPE_DESCRIBED_DEF`, whose `anchor` is typed
 * `kdm.CommentAnchor`) and `COMMENT_TYPE_DEF` (it may add optional register fields of its own).
 * Both types declare direct raw batches: field replacements hold the written field, list edits
 * hold their insertion/removal place, and deletion holds the object's identity. A missing thread
 * refuses a reply as `deleted`; the contract needs no kit command name.
 */
import { KdmError } from './errors'
import type { ObjectId } from './ids'
import type { Replica } from './replica'

export const COMMENT_THREAD_TYPE = 'CommentThread'
export const COMMENT_TYPE = 'Comment'

/** The `CommentThread` type's definition, as a kit adds it to its schema's `types`. */
export const COMMENT_THREAD_TYPE_DEF = {
  fields: { anchor: { kind: 'json' }, resolved: { kind: 'boolean', optional: true }, comments: { kind: 'list', of: COMMENT_TYPE } },
  batchOps: { '*': { direct: true } },
} as const

/**
 * `COMMENT_THREAD_TYPE_DEF` with its `anchor` described as the shared type `kdm.CommentAnchor`
 * (M31), as the Rust `COMMENT_THREAD_TYPE_DESCRIBED_JSON`: the anchor is stored as before, and a
 * kit's own anchor members go beside the `type` as the field's `members`.
 */
export const COMMENT_THREAD_TYPE_DESCRIBED_DEF = {
  fields: { anchor: { kind: 'json', type: 'kdm.CommentAnchor' }, resolved: { kind: 'boolean', optional: true }, comments: { kind: 'list', of: COMMENT_TYPE } },
  batchOps: { '*': { direct: true } },
} as const

/** The `Comment` type's definition, as a kit adds it to its schema's `types`. */
export const COMMENT_TYPE_DEF = {
  fields: { author: { kind: 'string' }, name: { kind: 'string', optional: true }, body: { kind: 'text' }, created: { kind: 'string', optional: true } },
  batchOps: { '*': { direct: true } },
} as const

/** Whether `ty` is one of the comment types: the only types a commenter's change may touch. */
export function isCommentType(ty: string): boolean {
  return ty === COMMENT_THREAD_TYPE || ty === COMMENT_TYPE
}

/**
 * Where a thread is anchored (`KitCommon 1.0` CM-C3): the same structure in every kit and in the
 * host's comment anchors (Kit UI protocol `KitCommentAnchor`). `ids` are the objects the thread is
 * on, `field` the field of the object when the anchor is inside one, `range` a range of text or
 * cells in that field (character offsets in a `text` field when the thread was made), `point` a
 * point in document units relative to the object or the page, `page` the page, slide, sheet or
 * artboard, `quote` the text the range held then (so an editor finds it again after edits around
 * it, and shows the thread when the anchor is gone), and `label` a short name of the place.
 * An anchor names `ids`, a `page`, or both.
 */
export type CommentAnchor = {
  ids?: string[]
  field?: string
  range?: { start: number; end: number }
  point?: { x: number; y: number }
  page?: string
  quote?: string
  label?: string
}

/** A comment as read back; `created` (ISO 8601 UTC) is left out when the time is not known. */
export type Comment = { id: ObjectId; author: string; name?: string; body: string; created?: string }

export type CommentThread = { id: ObjectId; anchor: CommentAnchor | null; resolved: boolean; comments: Comment[] }

/** A stored anchor read back: one that names string `ids` or a `page`, else none. */
function asAnchor(value: unknown): CommentAnchor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { ids, page } = value as { ids?: unknown; page?: unknown }
  const named = (Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === 'string')) || typeof page === 'string'
  return named ? (value as CommentAnchor) : null
}

const optionalString = (value: unknown) => (typeof value === 'string' ? value : undefined)

/**
 * The document's comment threads, oldest first (by their first comment's `created`, a thread whose
 * first comment has no time first, then id), with their live comments in order. Empty for a schema without the comment types.
 */
export function commentThreads(replica: Replica): CommentThread[] {
  const types = replica.schema.types
  if (!Object.hasOwn(types, COMMENT_THREAD_TYPE) || !Object.hasOwn(types, COMMENT_TYPE)) return []
  const threads: CommentThread[] = []
  for (const id of replica.objectsOfType(COMMENT_THREAD_TYPE)) {
    const comments: Comment[] = []
    for (const item of replica.list(id, 'comments')) {
      // A deleted comment a list still names is not shown.
      if (!replica.exists(item) || replica.objectType(item) !== COMMENT_TYPE) continue
      const name = optionalString(replica.get(item, 'name'))
      const created = optionalString(replica.get(item, 'created'))
      comments.push({
        id: item,
        author: optionalString(replica.get(item, 'author')) ?? '',
        ...(name === undefined ? {} : { name }),
        body: replica.text(item, 'body'),
        ...(created === undefined ? {} : { created }),
      })
    }
    threads.push({ id, anchor: asAnchor(replica.get(id, 'anchor')), resolved: replica.get(id, 'resolved') === true, comments })
  }
  const opened = (thread: CommentThread) => thread.comments[0]?.created ?? ''
  return threads.sort((a, b) => (opened(a) < opened(b) ? -1 : opened(a) > opened(b) ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
