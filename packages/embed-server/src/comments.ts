/**
 * The comments a person who may only comment writes (docs/platform/url-embedding.md D-U4). In a file
 * whose comments are in the document's comments part alone (`home`), the service writes that part and
 * nothing else of the document data, and takes from the page only what is this person's: their own
 * comments, whether a thread is resolved, and where a thread of theirs is. Everything else is as the
 * integrator keeps it, whatever the page sent.
 */
import { COMMENTS_PART_LIMIT, fitComments, KITION_COMMENTS_FORMAT, parseKitionComments, type KitionComment, type KitionComments, type KitionCommentThread } from '@kition/kit-ui-protocol'

/** Who comments: the session's person, by the id and the name the integrator gave them. A comment is theirs by the id. */
export type Commenter = { id: string; name: string }

/** A part the service does not write: `status` is what it answers. */
export class CommentsRefusal extends Error {
  constructor(readonly status: 400 | 403 | 413, message: string) {
    super(message)
  }
}

/** Whether `principal` is an agent's: `agent`, or `agent:<id>`, as comments name one. */
const isAgent = (principal: string) => /^agent(:|$)/.test(principal)

/**
 * Whether `comment` says no account, only a name that is the name or the account of `who`: an editor lets that
 * person write it anew (`isOwnComment`), and by the account it is nobody's.
 */
const byNameOnly = (comment: KitionComment, who: Commenter) => {
  const shown = comment.name || comment.author
  return (shown === who.name || shown === who.id) && (comment.author === '' || comment.author === shown)
}

/** What a comment says: its text and the people it mentions. */
const saying = ({ body, mentions }: KitionComment) => JSON.stringify([body, (mentions ?? []).map(({ person, name, start, length }) => [person, name, start, length])])

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/

/** When a new comment says it was written, where that is a time that has been; else `now`. */
function writtenAt(created: string | undefined, now: number) {
  const said = created !== undefined && TIME.test(created) ? Date.parse(created) : Number.NaN
  return said <= now * 1000 ? created! : new Date(now * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
}

/** `id`, of an object that is not kept yet, when an editor opens a part with it (`thread:<identity>`, `comment:<identity>`). */
function named(id: string, prefix: 'thread:' | 'comment:') {
  if (!id.startsWith(prefix) || id.length === prefix.length) throw new CommentsRefusal(400, `${JSON.stringify(id)} is not an id that starts with \`${prefix}\``)
  return id
}

/** `comments` as sent, checked: a part of comments that are in no file. */
function sentPart(comments: Uint8Array | null): KitionComments | null {
  if (comments === null) return null
  if (comments.length > COMMENTS_PART_LIMIT) throw new CommentsRefusal(413, `the comments are more than ${COMMENTS_PART_LIMIT} bytes`)
  const part = parseKitionComments(JSON.parse(new TextDecoder().decode(comments)))
  if (!part) throw new CommentsRefusal(400, `the comments are not a ${KITION_COMMENTS_FORMAT} part`)
  if (part.role !== 'home') throw new CommentsRefusal(400, "the comments part of this file is the comments' home, and says `home`")
  return part
}

/** `stays`, a thread's kept comments, with the `added` ones where `sent` has them; behind them, when it has the kept ones in another order. */
function inPlace(stays: KitionComment[], added: KitionComment[], sent: KitionComment[]) {
  const all = new Map([...stays, ...added].map((comment) => [comment.id, comment]))
  const order = sent.filter(({ id }) => all.has(id)).map(({ id }) => id)
  const known = new Set(stays.map(({ id }) => id))
  const kept = order.filter((id) => known.has(id))
  return kept.length === stays.length && kept.every((id, at) => id === stays[at]!.id) ? order.map((id) => all.get(id)!) : [...all.values()]
}

/**
 * The part to keep: `kept`, what the integrator keeps now, with what `who` wrote as `comments` (the
 * body's comments section, JSON) says it. Their own comments have the text sent, one they left out is
 * deleted, and a new one is written in their name; any other comment stays as kept, in its place.
 * A new one is where it was sent (one whose deletion was undone is in its old place), as long as the
 * kept ones are in their order. A part without threads: no comment is left. Throws `CommentsRefusal` for a part that does not check, for a new comment by another
 * author, for a change or a deletion of one that has this person's name and no account, and for an agent,
 * which comments through an editor only.
 */
export function commentsBy(who: Commenter, comments: Uint8Array | null, kept: KitionComments, now: number): KitionComments {
  if (isAgent(who.id)) throw new CommentsRefusal(403, "comments are written here by a person, and this session is an agent's")
  const sent = sentPart(comments)
  const had = new Set(kept.threads.flatMap((thread) => thread.comments.map(({ id }) => id)))
  /** The comments of a sent thread that are not kept yet. */
  const added = (thread: KitionCommentThread | undefined) =>
    (thread?.comments ?? []).filter(({ id }) => !had.has(id)).map((comment): KitionComment => {
      if (comment.author !== who.id) throw new CommentsRefusal(403, 'a comment is written in the name of the person who writes it')
      return { ...comment, id: named(comment.id, 'comment:'), name: who.name, created: writtenAt(comment.created, now) }
    })
  const mine = new Map(sent?.threads.map((thread) => [thread.id, thread]))
  const threads: KitionCommentThread[] = []
  for (const thread of kept.threads) {
    const theirs = mine.get(thread.id)
    mine.delete(thread.id)
    const texts = new Map(theirs?.comments.map((comment) => [comment.id, comment]))
    const stays = thread.comments.flatMap((comment) => {
      const text = texts.get(comment.id)
      if (comment.author !== who.id) {
        if (byNameOnly(comment, who) && (!text || saying(text) !== saying(comment))) throw new CommentsRefusal(403, 'this comment has a name and no account, so it is not known whose it is: a person who may edit changes it')
        return [comment]
      }
      if (!text) return []
      const { mentions: _was, ...rest } = comment
      return [{ ...rest, body: text.body, ...(text.mentions ? { mentions: text.mentions } : {}) }]
    })
    const all = inPlace(stays, added(theirs), theirs?.comments ?? [])
    if (!all.length) continue
    // A thread is moved by the person whose every comment it is, as an editor lets them.
    const placed = theirs && thread.comments.every((comment) => comment.author === who.id || byNameOnly(comment, who)) ? theirs : thread
    threads.push({ id: thread.id, anchor: placed.anchor, resolved: theirs ? theirs.resolved : thread.resolved, ...(placed.orphaned ? { orphaned: true } : {}), comments: all })
  }
  for (const thread of mine.values()) {
    const all = added(thread)
    if (all.length) threads.push({ ...thread, id: named(thread.id, 'thread:'), comments: all })
  }
  const part = parseKitionComments({ format: KITION_COMMENTS_FORMAT, role: 'home', file: sent?.file ?? kept.file, threads: fitComments(threads) })
  if (!part) throw new CommentsRefusal(400, 'the comments do not fit beside those that are kept')
  return part
}
