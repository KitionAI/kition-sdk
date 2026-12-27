/**
 * Comments for every kit (KitCommon 1.0, CM-C): Tessera's `CommentsPanel`, `CommentThread` and
 * `CommentMarker` connected to the kit's `comment.*` commands and the host.
 *
 * - The threads are what `comment.list` answers (KitModel M23): `[{ id, anchor, resolved,
 *   orphaned?, comments: [{ id, author, name?, body, created, edited? }] }]`, or `{ threads: [...] }`,
 *   read again when their contents or anchors may have changed.
 * - The actions run the common commands: `comment.add` (`body`, `anchor`; without `anchor` the
 *   selection), `comment.reply`, `comment.edit`, `comment.resolve`, `comment.delete` (one `id`, the
 *   comment's or the thread's, for a kit with the shared commands, `KitModuleManifest.sharedComments`),
 *   `comment.move`, `comment.goto`. The person's identity is the host's (`document.comments`'s `me`
 *   and `name`, CM-C5): a command whose schema takes `author` and `name` gets them.
 * - A host that keeps threads itself (`comment-anchors`) has them marked too (`hostThreads`), new
 *   threads go to it as the `comment.create` service, and a press on one of its markers tells it
 *   (`comments/activated`).
 * - Mentions (CM-C11): the people come from the host's `people.mention` service when it offers it
 *   (Tessera's `searchPeople`, asked as the person types after `@`), else from the kit's `people`.
 *   The mentions the panel records (`{ person, name, start, length }`, KDM `CommentMention`) go to
 *   `comment.add`, `comment.reply` and `comment.edit` as `mentions` when the command's schema
 *   takes it, and come back from `comment.list`. Once a comment that mentions people is posted, a
 *   host that offers `people.notify` is told once (UI-V3, UI-V5): the people (at most 256), the
 *   text (at most 2,000 characters) and the thread's anchor; an edit tells only the people it adds.
 * - A comment's suggested change (`suggest`: the text it would replace, the new text, how it ended)
 *   comes with the thread (`KitCommentThreadData`), for the kit's `threadDetail` and `threadActions`.
 * - The keyboard goes back to the document (the frame's keyboard home) once a comment is sent, and
 *   after Escape in the new thread's field or a reply field (KitCommon H10), so a kit does nothing.
 * - New Comment holds the place it was pressed at: the field shows at once, and a comment sent
 *   before the kit's `selectionAnchor` answers waits for that answer and goes there.
 * - Open threads whose places start at one place have one marker (`markerProps`): the first one's,
 *   with their count, which opens them all one after another; the others draw no marker (a range's
 *   draws its tint without the flag).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { MessageSquareIcon, MessageSquarePlusIcon } from '@kition/tessera/icons/react'
import { Button, CommentThread, ICON_STROKE, IconButton, toast, type CommentAnchor as PanelAnchor, type CommentData, type CommentMarkerProps, type CommentPerson, type CommentThreadData, type CommentThreadProps, type CommentsPanelProps } from '@kition/tessera/ui'
import { commentMentions, type CommentMention } from '@kition/kdm'
import { fitCommentAnchor, parseCommentAnchor, SERVICE_MESSAGE_LIMIT, SERVICE_PEOPLE_LIMIT, type KitCommentAnchor, type KitShownThread } from '@kition/kit-ui-protocol'
import { useKitEditor } from './editor'
import { commentsHomeOf } from './engine/kitModule'
import { useUi } from './uiContext'
import { mentionsFor } from './mentions'

/** A comment anchor (CM-C3): the same structure as the protocol's and KDM's. */
export type CommentAnchor = KitCommentAnchor

/**
 * A comment's suggested change, as a kit's `comment.list` gives it (`suggest`): the text it would
 * replace (`quote`), the new text (`text`, empty for a deletion), and how it ended once accepted
 * or rejected.
 */
export type CommentSuggest = { text: string; quote: string; outcome?: 'accepted' | 'rejected' }

/** A comment as the frame reads it from `comment.list`: Tessera's comment, with its suggested change. */
export type KitCommentData = CommentData & { suggest?: CommentSuggest }

/** A thread as the frame reads it from `comment.list`: Tessera's thread, its comments with their suggested changes. */
export type KitCommentThreadData = Omit<CommentThreadData, 'comments'> & { comments: readonly KitCommentData[] }

export type { CommentMention }

/**
 * `selectionAnchor`'s answer when nothing where the person is can take a comment: why, in the
 * person's language. The frame shows it in place of the new thread's field.
 */
export type CommentPlaceRefused = { refused: string }

/** Whether `answer` is a `CommentPlaceRefused`. */
function refusedPlace(answer: unknown): answer is CommentPlaceRefused {
  return typeof answer === 'object' && answer !== null && typeof (answer as { refused?: unknown }).refused === 'string'
}

/** Finds people to mention as the person types after `@` (Tessera's `searchPeople`, CM-C11). */
export type SearchPeople = (query: string) => Promise<CommentPerson[]>

/**
 * What the panel and a thread take for mentions, as Tessera's comment components call them: the
 * text with the mentions recorded in it, and a search for people.
 */
export type CommentsPanelMentionProps = {
  onAdd: (anchor: PanelAnchor, body: string, mentions?: readonly CommentMention[], suggestion?: string) => void
  onReply: (thread: string, body: string, mentions?: readonly CommentMention[], suggestion?: string) => void
  onEdit?: (thread: string, comment: string, body: string, mentions?: readonly CommentMention[]) => void
  searchPeople?: SearchPeople
}
export type CommentThreadMentionProps = {
  onReply: (body: string, mentions?: readonly CommentMention[], suggestion?: string) => void
  onEdit?: (comment: string, body: string, mentions?: readonly CommentMention[]) => void
  searchPeople?: SearchPeople
}
/** `<CommentsPanel {...props} />`'s props with mentions. */
export type MentioningPanelProps = Omit<CommentsPanelProps, keyof CommentsPanelMentionProps> & CommentsPanelMentionProps
/** `<CommentThread {...props} />`'s props with mentions. */
export type MentioningThreadProps = Omit<CommentThreadProps, keyof CommentThreadMentionProps> & CommentThreadMentionProps

export type CommentsOptions = {
  /** A value from the kit's inspected state that changes when threads or anchors can change. */
  revisionKey?: string | number
  /** Hide the frame's button and panel. With onNew the frame still binds New Comment. */
  panel?: boolean
  /** Drawn over the panel, for example for co-editors' selections in comment text. */
  overlay?: ReactNode
  /**
   * The anchor of the selection, for the label of a new thread's field and for a host that keeps
   * threads (its `comment.create` needs one); `null` when nothing is selected. Without it a new
   * thread goes on the selection the engine knows (`comment.add` without `anchor`). Asked when New
   * Comment is pressed: a comment sent before it answers goes to the place it answers.
   * `{ refused }`: nothing here can take a comment, and why; the frame says so instead of opening
   * the field (or closes the field that showed while it was asked).
   */
  selectionAnchor?: () => CommentAnchor | CommentPlaceRefused | null | Promise<CommentAnchor | CommentPlaceRefused | null>
  /**
   * How a press in the document becomes a place for New Comment when nothing is selected
   * (`selectionAnchor` answered null): the frame then waits for one press in the document (a hint
   * says so, Escape cancels) and asks this with its point, in the page's coordinates
   * (`clientX`, `clientY`), and the element pressed. Its answer is taken as `selectionAnchor`'s
   * (`null`: nothing there, the frame waits for another press; `{ refused }`: said, and the
   * waiting ends). Without it New Comment with nothing selected opens the field without a place.
   */
  placeAt?: (point: { x: number; y: number }, target: Element | null) => CommentAnchor | CommentPlaceRefused | null | Promise<CommentAnchor | CommentPlaceRefused | null>
  /**
   * The new thread's field opened, at the place it starts (`{}` until `selectionAnchor` answers,
   * then the place), or closed (`null`: sent, cancelled, or replaced by a reply to a place's thread).
   */
  onNewThread?: (anchor: CommentAnchor | null) => void
  /**
   * Where threads are now, by thread id, when the kit knows it before the frame reads
   * `comment.list` again (which it does once a change's gesture ends, not while typing goes on):
   * over the listed anchors in the panel, in `threads` and in `markerProps`. `null`: the thread's
   * place is gone (orphaned). Threads it does not name keep their listed anchors.
   */
  anchors?: Readonly<Record<string, CommentAnchor | null>>
  /** Open the host's new-comment composer directly with the current selectionAnchor. */
  onNew?: (anchor: CommentAnchor) => void | Promise<unknown>
  /** The marker variant of an anchor (CM-C8): `pin` for points and objects (the default), `range` for text, `cell` for cells. */
  markerVariant?: (anchor: CommentAnchor) => CommentMarkerProps['variant']
  /** When a comment was written, for people; Tessera's `formatCommentTime` by default. */
  formatTime?: (created: string) => string
  /**
   * A quote as people read it in the panel (a note's Markdown without its marks); the anchor the
   * kit and the host keep is left as it is.
   */
  quoteText?: (quote: string) => string
  /**
   * Who may edit or delete a comment, as Tessera's comment components take them. By default the one
   * rule the shared comment commands apply (KitCommon CM-C12, `commentRights`): the text of the
   * person's own comments only; any comment deleted by one who may edit the document, only their own
   * by a commenter. A kit overrides them only for comment commands of its own.
   */
  canEdit?: CommentsPanelProps['canEdit']
  canDelete?: CommentsPanelProps['canDelete']
  /**
   * The kit's buttons and menu rows on a thread (a review state, a jump to the page). The buttons
   * show only while the thread is selected, hovered or has the keyboard; what must always show goes
   * in `threadDetail`.
   */
  threadActions?: (thread: KitCommentThreadData) => ReactNode
  threadMenu?: (thread: KitCommentThreadData) => ReactNode
  /**
   * The kit's content of a thread under its first comment's text, always shown, in the panel and
   * beside the marker (a suggested change: `thread.comments[0].suggest`'s quote and new text).
   */
  threadDetail?: (thread: KitCommentThreadData) => ReactNode
  /**
   * The thread that is already at the place New Comment would start one (`anchor`, the
   * selection's, from `selectionAnchor`): New Comment then opens that thread for a reply in place
   * of the new thread's field (the panel shows, the thread is selected and its reply field takes
   * the keyboard). `null` or a thread not listed: a new thread, as without it.
   */
  threadAt?: (anchor: CommentAnchor | null) => string | null | undefined | Promise<string | null | undefined>
  /**
   * The new thread's field has a second field for a suggested change (Tessera's `suggestions`):
   * the text the commented text should become, holding the selection's `quote` at first. When the
   * person changed it, it goes to `comment.add` as `suggest: { text }` (empty: delete the text).
   * The reply fields have it too when `comment.reply` takes `suggest`. Only for a kit whose
   * `comment.add` takes `suggest`; off by default.
   */
  suggestions?: boolean
  /** The panel's first filter: `all` by default. */
  defaultFilter?: CommentsPanelProps['defaultFilter']
  /** The panel's filters (open, resolved, all, mine, unread), the unread threads, its sort and its search. */
  filters?: CommentsPanelProps['filters']
  unreadIds?: CommentsPanelProps['unreadIds']
  sort?: CommentsPanelProps['sort']
  searchable?: CommentsPanelProps['searchable']
  /**
   * The document's people, with the reactions and mentions they make possible (CM-C11). With
   * people and no `renderMentions`, the frame suggests them as the person types `@` in a comment.
   */
  people?: CommentsPanelProps['people']
  renderReactions?: CommentsPanelProps['renderReactions']
  /** The kit's own mention control beside a comment field, in place of the frame's suggestions. */
  renderMentions?: CommentsPanelProps['renderMentions']
  /**
   * A thread chosen in the panel (pressed, pressed again, Previous, Next), once `comment.goto` has
   * answered (or failed), or at once without it: the kit shows its place. The thread's anchor is
   * the one `comment.goto` answered when it answers `{ id, anchor }`, else the listed one. Also a
   * double-click or Enter on a thread.
   */
  onActivate?: CommentsPanelProps['onActivate']
  /**
   * Who shows a thread when its marker is pressed: `panel` (the default) selects it and opens the
   * panel; `kit` keeps the panel as it is, and the marker shows the thread beside itself
   * (`markerProps` gives it `renderThread`).
   */
  markers?: 'panel' | 'kit'
}

/** What `useComments` answers: the threads, the person, the actions, and the props of Tessera's comment components. */
export type CommentsController = {
  /**
   * The engine lists threads (`comment.list`) and there is something to show: the person may
   * comment, or the document (or the host) has threads. The frame shows its comments button and
   * panel then; a viewer of a document without comments gets neither.
   */
  available: boolean
  threads: readonly KitCommentThreadData[]
  /** The host's own threads to mark (`comments/show`), when it keeps them (`comment-anchors`). */
  hostThreads: readonly KitShownThread[]
  /**
   * New Comment waits for a press in the document (the kit's `placeAt`): the frame shows the hint
   * and takes the next press there; `place` gives it a press, `stopPlacing` ends the waiting.
   */
  placing: boolean
  place: (point: { x: number; y: number }, target: Element | null) => void
  stopPlacing: () => void
  /** Open threads: the number on the comments button (CM-C10). */
  openCount: number
  me: string | null
  canComment: boolean
  /** The comments panel shows (`view.comments`). */
  shown: boolean
  setShown: (shown: boolean) => void
  toggle: () => void
  selected: string | null
  /**
   * The thread whose row in the panel has the pointer, or null: the frame draws its marker hovered
   * (`markerProps`), and a kit marks the thread's place (a range's box) while it is set.
   */
  hovered: string | null
  /**
   * Selects a thread and shows its anchor (`comment.goto`); with `{ goto: false }` it only selects
   * it (in the panel and on its marker), leaving the document and the person's selection as they
   * are (a press on commented text, which keeps the caret where the person pressed).
   */
  select: (thread: string | null, how?: { goto?: boolean }) => void
  /**
   * Starts a thread on the selection (CM-C7) through onNew or the panel's new-thread field; on a
   * place that has a thread (`threadAt`), opens that thread for a reply.
   */
  startNew: () => void
  /**
   * Why New Comment cannot start a thread here, or null: the engine's `comment.add` requires an
   * `anchor` and the kit gives no `selectionAnchor` to find one. The frame shows it instead of
   * sending a call that fails.
   */
  newDisabledReason: string | null
  /** The `mentions` the text records (CM-C11) go with it, and the people they name are told. */
  /** `suggestion`: the text the commented text should become (`comment.add`'s `suggest`). */
  add: (body: string, anchor?: CommentAnchor, mentions?: readonly CommentMention[], suggestion?: string) => Promise<void>
  reply: (thread: string, body: string, mentions?: readonly CommentMention[], suggestion?: string) => Promise<boolean>
  edit: (thread: string, comment: string, body: string, mentions?: readonly CommentMention[]) => Promise<boolean>
  resolve: (thread: string, resolved: boolean) => Promise<void>
  remove: (thread: string, comment?: string) => Promise<void>
  move: (thread: string, anchor: CommentAnchor) => Promise<void>
  /** Reads the threads again. */
  refresh: () => void
  /** `<CommentsPanel {...panelProps} />` (CM-C10). */
  panelProps: MentioningPanelProps
  /** `<CommentThread {...threadProps(id)} />` beside its marker (CM-C9); null for a thread not listed. */
  threadProps: (thread: string) => MentioningThreadProps | null
  /**
   * `<CommentMarker {...markerProps(id)} />` at the thread's anchor (CM-C8), for the kit's threads
   * and the host's; `extra` adds the kit's own props (`rects`, `style`, `keepFocus`). Open threads
   * whose places start at one place (the same objects, field and range start, or point, or page)
   * share one marker: the first one's, with their `count`, opening them one after another; for the
   * others it answers null, or for a range a tint without the flag (`flag: false`). A press on a
   * range's tint selects its thread without `comment.goto` (the caret stays where it was pressed);
   * with `keepFocus` the thread beside the marker leaves the keyboard in the document.
   */
  markerProps: (thread: string, extra?: Partial<CommentMarkerProps>) => CommentMarkerProps | null
}

function cancelled(error: unknown) {
  const refusal = error as { data?: { reason?: string }; reason?: string } | null
  return (refusal?.data?.reason ?? refusal?.reason) === 'cancelled'
}

const NO_THREADS: readonly KitCommentThreadData[] = []
/** How long the document's changes pause before the threads are read again, ms. */
const COMMENTS_PAUSE_MS = 120
const NO_HOST_THREADS: readonly KitShownThread[] = []

/** How many people `people.mention` is asked for at a time. */
const PEOPLE_FOUND = 20

/** The ids of the people `mentions` name, once each, at most `SERVICE_PEOPLE_LIMIT` (UI-V3). */
function mentionedPeople(mentions: readonly CommentMention[]): string[] {
  return [...new Set(mentions.map((mention) => mention.person).filter((person) => typeof person === 'string' && person.length > 0))].slice(0, SERVICE_PEOPLE_LIMIT)
}

// eslint-disable-next-line no-control-regex
const NOT_IN_A_MESSAGE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g

/** A comment's text as a notice's `message` (UI-V3, UI-V6): no control or direction characters, at most 2,000 units, no pair split. */
function noticeText(body: string): string {
  const text = body.replace(NOT_IN_A_MESSAGE, '')
  if (text.length <= SERVICE_MESSAGE_LIMIT) return text
  const end = /[\ud800-\udbff]/.test(text[SERVICE_MESSAGE_LIMIT - 1]) ? SERVICE_MESSAGE_LIMIT - 1 : SERVICE_MESSAGE_LIMIT
  return text.slice(0, end)
}

/** `comment.goto`'s answer read as `{ id, anchor }`; null for anything else. */
function placeOf(answer: string | null | undefined): { id?: unknown; anchor?: unknown } | null {
  try {
    const value = answer ? (JSON.parse(answer) as unknown) : null
    return value && typeof value === 'object' ? (value as { id?: unknown; anchor?: unknown }) : null
  } catch {
    return null
  }
}

/**
 * Where an anchor's place starts, as a key: every member of `KitCommentAnchor` that names a place
 * (its objects, field, range start (a range's end is not part of it), point, area, page, time and
 * node). `quote` and `label` name no place. Null for an anchor that names no place within its
 * page (no objects, field, range, point, area, time or node: a sheet's thread names its cell only in
 * its id and `label`), so its thread keeps a marker of its own.
 */
function placeKey(panelAnchor: PanelAnchor): string | null {
  const anchor = panelAnchor as KitCommentAnchor
  const within = anchor.field !== undefined || anchor.range !== undefined || anchor.point !== undefined || anchor.area !== undefined || anchor.time !== undefined || anchor.node !== undefined
  if (!anchor.ids?.length && !within) return null
  const area = anchor.area ? [anchor.area.x, anchor.area.y, anchor.area.width, anchor.area.height] : null
  return JSON.stringify([anchor.ids ?? [], anchor.field ?? null, anchor.range?.start ?? null, anchor.point ? [anchor.point.x, anchor.point.y] : null, area, anchor.page ?? null, anchor.time ?? null, anchor.node ?? null])
}

/** An anchor to send, its `ids` a list of its own. */
function copyAnchor(anchor: PanelAnchor): CommentAnchor {
  const { ids, ...rest } = anchor
  return { ...rest, ...(ids ? { ids: [...ids] } : {}) } as CommentAnchor
}

const listOf = (answer: unknown): unknown[] => (Array.isArray(answer) ? answer : Array.isArray((answer as { threads?: unknown } | null)?.threads) ? (answer as { threads: unknown[] }).threads : [])

/** The ids of the threads a `comment.list` answer says lost their place (`orphaned: true`, CM-C4). */
export function orphansOf(answer: unknown): ReadonlySet<string> {
  return new Set(listOf(answer).flatMap((item) => ((item as { orphaned?: unknown; id?: unknown })?.orphaned === true ? [String((item as { id: unknown }).id)] : [])))
}

/** A comment's `suggest` as `comment.list` gives it; a malformed one is left out. */
function suggestOf(value: unknown): CommentSuggest | undefined {
  const suggest = value as { text?: unknown; quote?: unknown; outcome?: unknown } | null | undefined
  if (!suggest || typeof suggest !== 'object' || typeof suggest.text !== 'string' || typeof suggest.quote !== 'string') return undefined
  const outcome = suggest.outcome === 'accepted' || suggest.outcome === 'rejected' ? suggest.outcome : undefined
  return { text: suggest.text, quote: suggest.quote, ...(outcome ? { outcome } : {}) }
}

/** The threads of a `comment.list` answer, in Tessera's shape with each comment's `suggest`; malformed entries are left out. */
export function threadsOf(answer: unknown): KitCommentThreadData[] {
  const list = listOf(answer)
  const threads: KitCommentThreadData[] = []
  for (const item of list) {
    const thread = item as { id?: unknown; anchor?: unknown; resolved?: unknown; comments?: unknown }
    if (typeof thread?.id !== 'string' && typeof thread?.id !== 'number') continue
    const comments: KitCommentData[] = []
    for (const entry of Array.isArray(thread.comments) ? thread.comments : []) {
      const comment = entry as Record<string, unknown>
      if (typeof comment?.id !== 'string' && typeof comment?.id !== 'number') continue
      const mentions = commentMentions(comment.mentions)
      const suggest = suggestOf(comment.suggest)
      const data: KitCommentData & { mentions?: CommentMention[] } = {
        id: String(comment.id),
        author: typeof comment.author === 'string' ? comment.author : '',
        ...(typeof comment.name === 'string' && comment.name ? { name: comment.name } : {}),
        body: typeof comment.body === 'string' ? comment.body : '',
        created: typeof comment.created === 'string' ? comment.created : '',
        ...(typeof comment.edited === 'string' ? { edited: comment.edited } : {}),
        ...(mentions.length ? { mentions } : {}),
        ...(suggest ? { suggest } : {}),
      }
      comments.push(data)
    }
    const anchor = thread.anchor && typeof thread.anchor === 'object' && !Array.isArray(thread.anchor) ? (thread.anchor as PanelAnchor) : {}
    threads.push({ id: String(thread.id), anchor, resolved: thread.resolved === true, comments })
  }
  return threads
}

/**
 * What the editor frame gives its comments: `returnKeyboard` gives the keyboard back to the
 * document (the frame's keyboard home) once the focus has settled.
 * @internal
 */
export type CommentsFrame = { returnKeyboard: () => void }

const NO_FRAME: CommentsFrame = { returnKeyboard: () => undefined }

/**
 * Whether `comment` (as `comment.list` gives it) is the own comment of the person `me` named `name`
 * (the host's `document.comments.me` and `name`), as the shared comment commands decide it
 * (`kition_kit::comments::is_own`, KitCommon CM-C12). An author that is a principal id (not empty,
 * and not the comment's name) is matched by id. An author that is only a name, as a file that keeps
 * names and no user ids gives it (empty, the same as `name`, or a comment without `name`), is
 * matched by that name (`name`, else `author`): theirs when it is `name`, or `me` itself.
 */
export function isOwnComment(comment: Pick<CommentData, 'author' | 'name'>, me: string | null, name: string | null = null): boolean {
  if (me !== null && comment.author === me) return true
  const shown = comment.name || comment.author
  const principal = comment.author !== '' && comment.author !== shown
  return !principal && shown !== '' && (shown === me || (name !== null && name !== '' && shown === name))
}

/**
 * The one comment permission rule (KitCommon CM-C12) as the panel offers it, for the person `me`
 * named `name`: they edit the text of their own comments only (`isOwnComment`: by principal id, or
 * by name for a comment whose author is only a name); one who may edit the document
 * (`editsDocument`, not read-only) deletes any comment, a commenter only their own. The shared
 * comment commands refuse the rest.
 */
export function commentRights(me: string | null, editsDocument: boolean, name: string | null = null): { canEdit: (comment: CommentData) => boolean; canDelete: (comment: CommentData) => boolean } {
  const own = (comment: CommentData) => isOwnComment(comment, me, name)
  return { canEdit: own, canDelete: (comment) => editsDocument || own(comment) }
}

/**
 * The kit's comments (KitCommon CM-C) for an editor inside `KitEditorProvider`. The editor frame
 * makes one (its comments button, the panel on the right, Mod+Alt+M) and gives it to the kit with
 * `useFrameComments()`; a kit calls it itself only without the frame.
 */
export function useComments(options: CommentsOptions = {}, frame: CommentsFrame = NO_FRAME): CommentsController {
  const editor = useKitEditor()
  const ui = useUi()
  const { host, session, t } = editor
  const latest = useRef(options)
  latest.current = options
  const state = ui.state('command:comment.list')
  const listed = editor.byId.has('comment.list')
  const access = host.init?.document?.comments
  const me = access?.me ?? null
  // A read-only session comments only through the kit's comment commands (`commentCommands`): a
  // kit that declares none for it offers no New Comment, whatever the host allows.
  const commenting = host.readOnly !== true || (editor.comments?.has('comment.add') ?? false)
  const canComment = (access ? access.canComment : host.readOnly !== true) && editor.byId.has('comment.add') && commenting
  // The one permission rule (CM-C12) unless the kit gives its own: what the engine refuses is not offered.
  const name = access?.name ?? null
  const rights = useMemo(() => commentRights(me, host.readOnly !== true, name), [host.readOnly, me, name])
  const canEdit = options.canEdit ?? rights.canEdit
  const canDelete = options.canDelete ?? rights.canDelete
  // `comment.add` that needs a place it cannot take from the selection (CM-C7).
  const addSchema = (editor.byId.get('comment.add')?.schema ?? {}) as Record<string, { required?: boolean }>
  const newDisabledReason = canComment && (options.onNew || addSchema.anchor?.required === true) && !options.selectionAnchor ? t('commentNeedsPlace') : null
  const newState = ui.state('command:comment.add')
  const canStart = canComment && !newState.hidden && !newState.denied

  const [listedThreads, setThreads] = useState<readonly KitCommentThreadData[]>(NO_THREADS)
  const [orphans, setOrphans] = useState<ReadonlySet<string>>(new Set())
  const [tick, setTick] = useState(0)
  // The KDM state version travels with inspect and stays put when only the view changes.
  const doc = session.doc
  const revision = options.revisionKey ?? session.info?.kdmState?.join(',') ?? session.info?.revision ?? session.change?.revision
  const read = useRef<{ doc: typeof doc; revision: typeof revision; tick: number } | null>(null)
  // A drag's steps (`change.gesture`) never re-read the threads; its release does, once.
  const gesture = session.change?.gesture === true
  const query = useRef(editor.query)
  query.current = editor.query
  useEffect(() => {
    if (!listed || !doc || gesture) return
    const previous = read.current
    if (previous?.doc === doc && previous.revision === revision && previous.tick === tick) return
    let stale = false
    // Changes in a quick row (typing) read the threads once they pause.
    const timer = setTimeout(() => {
      void query.current<unknown>('comment.list', {}).then((answer) => {
        if (stale) return
        read.current = { doc, revision, tick }
        setThreads(answer === null ? NO_THREADS : threadsOf(answer))
        setOrphans(orphansOf(answer))
      })
    }, previous?.doc === doc && tick === previous.tick ? COMMENTS_PAUSE_MS : 0)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [doc, gesture, listed, revision, tick])
  const refresh = useCallback(() => setTick((value) => value + 1), [])

  // The kit's current anchors over the listed ones (`anchors`): while typing moves threads, the
  // frame does not read `comment.list` again (see above), and the kit that knows where they are
  // keeps the panel and the markers current.
  const given = options.anchors
  const threads = useMemo(() => (given ? listedThreads.map((thread) => (given[thread.id] ? { ...thread, anchor: given[thread.id] as PanelAnchor } : thread)) : listedThreads), [given, listedThreads])

  // A host that keeps threads itself: its threads to mark, the whole list each time.
  const [hostThreads, setHostThreads] = useState<readonly KitShownThread[]>(NO_HOST_THREADS)
  const keeps = host.commentAnchors === true
  useEffect(() => (keeps ? host.onComments((shown) => setHostThreads(shown)) : undefined), [host, keeps])

  const [shown, setShown] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [newThread, setNewThread] = useState<PanelAnchor | null>(null)
  // New Comment with nothing selected, waiting for a press in the document (`placeAt`).
  const [placing, setPlacing] = useState(false)
  // The thread New Comment opened for a reply (`threadAt`): its reply field takes the keyboard.
  const [replying, setReplying] = useState<string | null>(null)
  const returnKeyboard = useRef(frame.returnKeyboard)
  returnKeyboard.current = frame.returnKeyboard
  /** Gives the keyboard back to the document (KitCommon H10): a comment sent, a field left with Escape. */
  const keyboardBack = useCallback(() => returnKeyboard.current(), [])

  // A read-only session's comments live in the document's KDM state, which the frame writes for a
  // commenter (`useKitDocument`); so do an editor's on a file whose format holds no comments (the
  // kit's `collaboration.comments.home` formats: `.md`, `.html`, ...), which a save keeps only in the
  // document data. A host that keeps no KDM state loses them when the document closes, and the
  // person hears it once, with their first comment (D8).
  const warned = useRef(false)
  const extension = /\.[^./]+$/.exec(session.path ?? '')?.[0].toLowerCase() ?? ''
  const sessionOnly = host.kdmState !== true && (host.readOnly === true || (session.manifest ? commentsHomeOf(session.manifest).includes(extension) : false))
  /**
   * Runs a comment command with the host's identity where its schema takes it (CM-C5), and the
   * mentions where it takes `mentions` (an empty list only with `empty`, for an edit that takes the
   * last one out); a failure is reported. Answers whether it ran.
   */
  const run = useCallback(
    async (id: string, params: Record<string, unknown>, mentions?: readonly CommentMention[], empty = false) => {
      const schema = (editor.byId.get(id)?.schema ?? {}) as Record<string, unknown>
      const who = { ...('author' in schema && me ? { author: me } : {}), ...('name' in schema && access?.name ? { name: access.name } : {}) }
      const named = mentions && (mentions.length || empty) && 'mentions' in schema ? { mentions: mentions.map(({ person, name, start, length }) => ({ person, name, start, length })) } : {}
      try {
        await session.run(id, { ...params, ...named, ...who })
      } catch (error) {
        if (!cancelled(error)) editor.report(t('commandFailed'), error)
        return false
      }
      setTick((value) => value + 1)
      if (sessionOnly && !warned.current) {
        warned.current = true
        toast.info(t('commentsNotKept'))
      }
      return true
    },
    [access?.name, editor, me, session, sessionOnly, t],
  )

  /** Whether the command `id`'s schema takes a suggested change (`suggest`). */
  const takesSuggest = useCallback((id: string) => 'suggest' in ((editor.byId.get(id)?.schema ?? {}) as Record<string, unknown>), [editor.byId])
  /** The parameter of a suggested change for the command `id`, when it takes one and there is one. */
  const suggested = useCallback((id: string, suggestion: string | undefined) => (suggestion !== undefined && takesSuggest(id) ? { suggest: { text: suggestion } } : {}), [takesSuggest])

  // Whether the host offers a service; a stand-in host without services (a kit's test) offers none.
  const offers = useCallback((service: 'people.mention' | 'people.notify') => typeof host.hasService === 'function' && host.hasService(service), [host])

  /**
   * Tells the people a posted comment mentions (`people.notify`, UI-V5: only with a comment the
   * person posted), once; a host that does not offer it is not asked, and a refusal changes nothing.
   */
  const notify = useCallback(
    async (mentions: readonly CommentMention[] | undefined, body: string, anchor: unknown) => {
      const people = mentionedPeople(mentions ?? [])
      if (!people.length || !offers('people.notify')) return
      const at = anchor && typeof anchor === 'object' ? parseCommentAnchor(fitCommentAnchor(anchor)) : null
      try {
        await host.service('people.notify', { people, message: noticeText(body), ...(at ? { anchor: at } : {}) })
      } catch {
        // The comment is posted; a notice the host refuses is the host's to report.
      }
    },
    [host, offers],
  )

  // The host's people, as the person types after `@` (CM-C11, UI-V1), when it offers them.
  const searching = offers('people.mention')
  const searchPeople = useMemo<SearchPeople | undefined>(
    () =>
      searching
        ? async (query) => {
            try {
              const { people } = await host.service('people.mention', { query: query.slice(0, 256), limit: PEOPLE_FOUND })
              return (Array.isArray(people) ? people : []).filter((person) => typeof person?.id === 'string' && typeof person.name === 'string').map(({ id, name }) => ({ id, name }))
            } catch {
              return []
            }
          }
        : undefined,
    [host, searching],
  )
  const threadsNow = useRef(threads)
  threadsNow.current = threads

  // A slow engine reply must not pull the canvas back to an earlier selection.
  const visit = useRef(0)
  useEffect(() => () => { visit.current++ }, [doc])
  /**
   * Selects a thread; unless `goto` is false, shows its place (`comment.goto`, or the host's for a
   * thread it keeps), then tells the kit (`onActivate`) about `reveal`, the thread chosen in the
   * panel: with the anchor `comment.goto` answered as `{ id, anchor }`, else the listed one.
   */
  const choose = useCallback(
    (thread: string | null, goto: boolean, reveal?: CommentThreadData) => {
      const token = ++visit.current
      setSelected(thread)
      setReplying(null)
      if (thread === null || !goto) return
      const activate = (anchor?: PanelAnchor) => {
        if (reveal && token === visit.current) latest.current.onActivate?.(anchor ? { ...reveal, anchor } : reveal)
      }
      if (hostThreads.some((item) => item.id === thread)) {
        host.activateComment(thread)
      } else if (editor.byId.has('comment.goto')) {
        void session.run('comment.goto', { id: thread }).then((answer) => {
          // An engine that moves the view itself may answer something else (a text selection).
          const place = placeOf(answer)
          activate(place?.id === thread && place.anchor && typeof place.anchor === 'object' && !Array.isArray(place.anchor) ? (place.anchor as PanelAnchor) : undefined)
        }, () => activate())
      } else activate()
    },
    [editor.byId, host, hostThreads, session],
  )
  const select = useCallback((thread: string | null, how?: { goto?: boolean }) => choose(thread, how?.goto !== false), [choose])

  const add = useCallback(
    async (body: string, anchor?: CommentAnchor, mentions?: readonly CommentMention[], suggestion?: string) => {
      setNewThread(null)
      // A host that keeps threads takes new ones as its `comment.create` service, at an anchor.
      if (keeps && host.hasService('comment.create')) {
        const asked = anchor ?? (await latest.current.selectionAnchor?.()) ?? null
        if (refusedPlace(asked)) {
          toast.info(asked.refused)
          return
        }
        if (!asked) return
        const at = fitCommentAnchor(asked)
        try {
          const made = await host.service('comment.create', { anchor: at, text: body })
          if (made?.thread) await notify(mentions, body, at)
        } catch (error) {
          if (!cancelled(error)) editor.report(t('commandFailed'), error)
        }
        return
      }
      const placed = anchor && (anchor.ids?.length || anchor.page !== undefined) ? anchor : undefined
      if (await run('comment.add', { body, ...(placed ? { anchor: placed } : {}), ...suggested('comment.add', suggestion) }, mentions)) await notify(mentions, body, placed)
    },
    [editor, host, keeps, notify, run, suggested, t],
  )

  // The place New Comment was pressed at, while the kit's `selectionAnchor` answers it: a comment
  // sent meanwhile waits for it and goes there (never to a later selection, never without one).
  const pendingPlace = useRef<Promise<CommentAnchor | CommentPlaceRefused | null> | null>(null)
  // Counts New Comment's asks: an answer to an earlier one changes nothing.
  const asks = useRef(0)
  const startNew = useCallback(async () => {
    if (!canStart) return
    if (newDisabledReason) {
      toast.info(newDisabledReason)
      return
    }
    const { onNew, selectionAnchor, threadAt } = latest.current
    const ask = ++asks.current
    /** Says why the place takes no comment, and closes a field opened for it. */
    const refuse = (answer: CommentPlaceRefused) => {
      setNewThread(null)
      toast.info(answer.refused)
    }
    setPlacing(false)
    /** Nothing selected and the kit makes a place of a press: the frame waits for one. */
    const pressFirst = (anchor: unknown) => {
      if (anchor || !latest.current.placeAt) return false
      setNewThread(null)
      setPlacing(true)
      return true
    }
    try {
      if (threadAt) {
        // The place first: a place that has a thread opens it for a reply.
        const asked = (await selectionAnchor?.()) ?? null
        if (refusedPlace(asked)) return refuse(asked)
        if (pressFirst(asked)) return
        const anchor = asked
        const existing = await threadAt(anchor)
        if (existing && threadsNow.current.some((thread) => thread.id === existing)) {
          setNewThread(null)
          setShown(true)
          select(existing)
          setReplying(existing)
          return
        }
        if (onNew) {
          if (anchor) await onNew(anchor)
          return
        }
        setShown(true)
        setNewThread(anchor ? (anchor as PanelAnchor) : {})
        return
      }
      if (onNew) {
        const anchor = await selectionAnchor?.()
        if (refusedPlace(anchor)) return refuse(anchor)
        if (pressFirst(anchor)) return
        if (anchor) await onNew(anchor)
        return
      }
      const answer = selectionAnchor ? selectionAnchor() : null
      if (!(answer instanceof Promise)) {
        // Known at once: the field opens at the place, or the person hears why not.
        pendingPlace.current = null
        if (refusedPlace(answer)) return refuse(answer)
        if (pressFirst(answer)) return
        setShown(true)
        setNewThread(answer ? (answer as PanelAnchor) : {})
        return
      }
      setShown(true)
      // The field shows at once; the place is the one asked now, its label follows when the kit
      // answers, and a comment sent before that waits for it (`onAdd`).
      setNewThread({})
      pendingPlace.current = answer
      let anchor: CommentAnchor | CommentPlaceRefused | null
      try {
        anchor = await answer
      } finally {
        if (pendingPlace.current === answer) pendingPlace.current = null
      }
      // A later New Comment has its own place; a field closed meanwhile stays closed.
      if (ask !== asks.current) return
      if (refusedPlace(anchor)) {
        setNewThread(null)
        toast.info(anchor.refused)
        return
      }
      if (pressFirst(anchor)) return
      if (anchor) setNewThread((current) => (current ? (anchor as PanelAnchor) : current))
    } catch (error) {
      if (!cancelled(error)) editor.report(t('commandFailed'), error)
    }
  }, [canStart, editor, newDisabledReason, select, t])

  /** A press in the document while New Comment waits for one (`placeAt`): its place opens the field. */
  const place = useCallback(
    async (point: { x: number; y: number }, target: Element | null) => {
      const { placeAt, onNew } = latest.current
      if (!placeAt) return setPlacing(false)
      try {
        const answer = await placeAt(point, target)
        if (!answer) return
        setPlacing(false)
        if (refusedPlace(answer)) return void toast.info(answer.refused)
        if (onNew) return void (await onNew(answer))
        setShown(true)
        setNewThread(answer as PanelAnchor)
      } catch (error) {
        setPlacing(false)
        if (!cancelled(error)) editor.report(t('commandFailed'), error)
      }
    },
    [editor, t],
  )
  const stopPlacing = useCallback(() => setPlacing(false), [])
  const pressed = useCallback((point: { x: number; y: number }, target: Element | null) => void place(point, target), [place])

  // The kit hears the new thread's field open (at its place, as it is known) and close.
  const told = useRef<PanelAnchor | null>(null)
  useEffect(() => {
    if (told.current === newThread) return
    told.current = newThread
    latest.current.onNewThread?.(newThread as CommentAnchor | null)
  }, [newThread])

  // The shared comment commands (`KitModuleManifest.sharedComments`) take one id per object: the
  // comment's for an edit, the comment's or the thread's for a delete. A kit that has not moved to
  // them yet takes the thread's `id` and the comment's `comment`.
  const shared = session.sharedComments === true
  // A reply and an edit answer whether they were written: the field gives the text back when not.
  const reply = useCallback(
    async (thread: string, body: string, mentions?: readonly CommentMention[], suggestion?: string) => {
      setReplying(null)
      const written = await run('comment.reply', { id: thread, body, ...suggested('comment.reply', suggestion) }, mentions)
      if (written) await notify(mentions, body, threadsNow.current.find((item) => item.id === thread)?.anchor)
      return written
    },
    [notify, run, suggested],
  )
  const edit = useCallback(
    async (thread: string, comment: string, body: string, mentions?: readonly CommentMention[]) => {
      // Only the people the edit adds are told; the comment's earlier mentions were told when it was posted.
      const before = threadsNow.current.find((item) => item.id === thread)?.comments.find((item) => item.id === comment) as { mentions?: readonly CommentMention[] } | undefined
      const known = new Set((before?.mentions ?? []).map((mention) => mention.person))
      const written = await run('comment.edit', shared ? { id: comment, body } : { id: thread, comment, body }, mentions, true)
      if (written) await notify(mentions?.filter((mention) => !known.has(mention.person)), body, threadsNow.current.find((item) => item.id === thread)?.anchor)
      return written
    },
    [notify, run, shared],
  )
  const resolve = useCallback(async (thread: string, resolved: boolean) => void (await run('comment.resolve', { id: thread, resolved })), [run])
  const remove = useCallback(
    async (thread: string, comment?: string) => void (await run('comment.delete', shared ? { id: comment ?? thread } : { id: thread, ...(comment ? { comment } : {}) })),
    [run, shared],
  )
  const move = useCallback(async (thread: string, anchor: CommentAnchor) => void (await run('comment.move', { id: thread, anchor })), [run])

  const formatTime = options.formatTime
  // The fields' suggested change (`suggestions`): the new thread's when `comment.add` takes it, the replies' too when `comment.reply` does.
  const suggesting: boolean | 'new' = options.suggestions === true && takesSuggest('comment.add') ? (takesSuggest('comment.reply') ? true : 'new') : false
  // A thread whose place is gone (CM-C4): the engine says so, or its anchor names no place any more.
  // The kit's current anchor (`anchors`) says it before the engine's list does.
  const orphaned = useCallback(
    (thread: CommentThreadData) => (given && thread.id in given ? given[thread.id] === null : orphans.has(thread.id)) || !(thread.anchor.ids?.length || thread.anchor.page !== undefined),
    [given, orphans],
  )
  // The frame's mention suggestions, unless the kit draws its own (CM-C11) or the host finds the
  // people (`people.mention`): then the host's are the only list (UI-V2).
  const renderMentions = useMemo(
    () => options.renderMentions ?? (!searchPeople && options.people?.length ? mentionsFor(options.people) : undefined),
    [options.people, options.renderMentions, searchPeople],
  )
  const quoteText = options.quoteText
  const shownThreads = useMemo(() => (quoteText ? threads.map((thread) => (thread.anchor.quote ? { ...thread, anchor: { ...thread.anchor, quote: quoteText(thread.anchor.quote) } } : thread)) : threads), [quoteText, threads])
  const shownNewThread = useMemo(() => (quoteText && newThread?.quote ? { ...newThread, quote: quoteText(newThread.quote) } : newThread), [newThread, quoteText])
  // The kit's parts of a thread, given the thread as the frame read it (with `suggest`): the panel
  // and a thread draw exactly the threads listed here.
  const { threadActions, threadMenu, threadDetail } = options
  const kitThreadParts = useMemo(
    () => ({
      ...(threadActions ? { threadActions: (thread: CommentThreadData) => threadActions(thread as KitCommentThreadData) } : {}),
      ...(threadMenu ? { threadMenu: (thread: CommentThreadData) => threadMenu(thread as KitCommentThreadData) } : {}),
      ...(threadDetail ? { threadDetail: (thread: CommentThreadData) => threadDetail(thread as KitCommentThreadData) } : {}),
    }),
    [threadActions, threadDetail, threadMenu],
  )
  const panelProps = useMemo<MentioningPanelProps>(
    () => ({
      threads: shownThreads,
      me,
      canComment,
      selected,
      onSelect: (id) => {
        // A thread chosen in the panel, also the selected one pressed again: back to its place.
        const thread = id !== null && options.onActivate ? threads.find((item) => item.id === id) : undefined
        choose(id, true, thread && !orphaned(thread) ? thread : undefined)
      },
      onHover: setHovered,
      ...(replying !== null && replying === selected ? { focusReply: true } : {}),
      ...(canStart && !newDisabledReason ? { onNew: startNew } : {}),
      canEdit,
      canDelete,
      ...kitThreadParts,
      ...(options.defaultFilter ? { defaultFilter: options.defaultFilter } : {}),
      ...(options.filters ? { filters: options.filters } : {}),
      ...(options.unreadIds ? { unreadIds: options.unreadIds } : {}),
      ...(options.sort ? { sort: options.sort } : {}),
      ...(options.searchable ? { searchable: options.searchable } : {}),
      ...(suggesting ? { suggestions: suggesting } : {}),
      ...(options.people ? { people: options.people } : {}),
      ...(searchPeople ? { searchPeople } : {}),
      ...(options.renderReactions ? { renderReactions: options.renderReactions } : {}),
      ...(renderMentions ? { renderMentions } : {}),
      ...(options.onActivate ? { onActivate: options.onActivate } : {}),
      newThread: shownNewThread,
      // The anchor as the kit made it, not as the panel shows it (`quoteText`); while the kit's
      // `selectionAnchor` has not answered, the comment waits for the place New Comment was
      // pressed at.
      onAdd: (shown, body, mentions, suggestion) => {
        const pending = pendingPlace.current
        const known = newThread ?? shown
        keyboardBack()
        if (!pending) return void add(body, copyAnchor(known), mentions, suggestion)
        // Sent: the answer goes to this comment, not to the field.
        asks.current += 1
        setNewThread(null)
        void pending.then(
          (answer) => {
            if (refusedPlace(answer)) toast.info(answer.refused)
            else void add(body, answer ? copyAnchor(answer as PanelAnchor) : copyAnchor(known), mentions, suggestion)
          },
          (error: unknown) => {
            if (!cancelled(error)) editor.report(t('commandFailed'), error)
          },
        )
      },
      onCancelNew: () => {
        pendingPlace.current = null
        asks.current += 1
        setNewThread(null)
        keyboardBack()
      },
      onReply: (thread, body, mentions, suggestion) => {
        const written = reply(thread, body, mentions, suggestion)
        keyboardBack()
        return written
      },
      ...(editor.byId.has('comment.edit') ? { onEdit: (thread: string, comment: string, body: string, mentions?: readonly CommentMention[]) => edit(thread, comment, body, mentions) } : {}),
      onDelete: (thread, comment) => void remove(thread, comment),
      onResolve: (thread, resolved) => void resolve(thread, resolved),
      isOrphaned: orphaned,
      ...(formatTime ? { formatTime } : {}),
      testId: `${editor.testId}-comments-panel`,
    }),
    [add, canComment, canStart, edit, editor.testId, formatTime, keyboardBack, kitThreadParts, me, newDisabledReason, newThread, replying, shownNewThread, shownThreads, canDelete, canEdit, options.defaultFilter, options.filters, options.unreadIds, options.sort, options.searchable, options.people, searchPeople, options.renderReactions, renderMentions, options.onActivate, orphaned, remove, reply, resolve, choose, select, selected, startNew, threads],
  )

  const threadProps = useCallback(
    (id: string): MentioningThreadProps | null => {
      const thread = threads.find((item) => item.id === id)
      if (!thread) return null
      return {
        thread,
        me,
        canComment,
        selected: selected === id,
        autoFocus: true,
        onReply: (body, mentions, suggestion) => {
          const written = reply(id, body, mentions, suggestion)
          keyboardBack()
          return written
        },
        ...(editor.byId.has('comment.edit') ? { onEdit: (comment: string, body: string, mentions?: readonly CommentMention[]) => edit(id, comment, body, mentions) } : {}),
        onDelete: (comment) => void remove(id, comment),
        onResolve: (resolved) => void resolve(id, resolved),
        onClose: () => {
          select(null)
          keyboardBack()
        },
        orphaned: orphaned(thread),
        ...(suggesting === true ? { suggestions: true } : {}),
        canEdit,
        canDelete,
        ...kitThreadParts,
        ...(options.people ? { people: options.people } : {}),
        ...(searchPeople ? { searchPeople } : {}),
        ...(options.renderReactions ? { renderReactions: (comment: CommentData) => options.renderReactions!(thread, comment) } : {}),
        ...(renderMentions ? { renderMentions } : {}),
        ...(options.onActivate ? { onActivate: options.onActivate } : {}),
        ...(formatTime ? { formatTime } : {}),
        testId: `${editor.testId}-comment-thread`,
      }
    },
    [canComment, edit, editor.byId, editor.testId, formatTime, keyboardBack, kitThreadParts, me, canDelete, canEdit, options.people, searchPeople, options.renderReactions, renderMentions, options.onActivate, orphaned, remove, reply, resolve, selected, threads],
  )

  // Open threads whose places start at one place, by thread: the threads there, in list order.
  const together = useMemo(() => {
    const places = new Map<string, string[]>()
    for (const thread of threads) {
      const key = thread.resolved ? null : placeKey(thread.anchor)
      if (key === null) continue
      const ids = places.get(key)
      if (ids) ids.push(thread.id)
      else places.set(key, [thread.id])
    }
    const of = new Map<string, readonly string[]>()
    for (const ids of places.values()) if (ids.length > 1) for (const id of ids) of.set(id, ids)
    return of
  }, [threads])

  const markerProps = useCallback(
    (id: string, extra: Partial<CommentMarkerProps> = {}): CommentMarkerProps | null => {
      const own = threads.find((item) => item.id === id)
      const kept = own ? null : hostThreads.find((item) => item.id === id)
      if (!own && !kept) return null
      const anchor = (own?.anchor ?? kept?.anchor ?? {}) as CommentAnchor
      const first = own?.comments[0]
      const group = own ? together.get(id) : undefined
      const shared = group !== undefined && group.length > 1
      const leads = !shared || group[0] === id
      const inGroup = (thread: string | null) => thread !== null && (shared ? group.includes(thread) : thread === id)
      /** The thread (or the threads at this place) beside the marker, with `close`. */
      const beside = (close: () => void) => {
        const shownIds = shared ? group : [id]
        const drawn = shownIds.map((thread, index) => {
          const props = threadProps(thread)
          if (!props) return null
          return (
            <CommentThread
              key={thread}
              {...props}
              // With `keepFocus` the keyboard stays in the document; else the first reply field takes it.
              autoFocus={!marker.keepFocus && index === 0}
              onClose={() => {
                close()
                keyboardBack()
              }}
            />
          )
        })
        return shared ? <div className="kui-comment-together" data-testid={`${editor.testId}-comment-together`}>{drawn}</div> : drawn[0]
      }
      const marker: CommentMarkerProps = {
        variant: latest.current.markerVariant?.(anchor) ?? 'pin',
        ...(first ? { name: first.name ?? first.author } : {}),
        ...(kept && kept.count > 1 ? { count: kept.count } : {}),
        ...(shared && leads ? { count: group.length } : {}),
        resolved: own ? own.resolved : kept!.resolved,
        selected: selected === id,
        ...(hovered === id ? { hovered: true } : {}),
        onPress: (event) => {
          // With `markers: 'kit'` the marker shows the thread itself; the panel stays as it is.
          if (latest.current.panel !== false && latest.current.markers !== 'kit') setShown(true)
          // A press on a range's tint is a press in the text: the caret stays where it was pressed.
          const onTint = event?.target instanceof Element && event.target.closest('.kui-comment-tint') !== null
          select(id, { goto: !onTint })
        },
        ...(latest.current.markers === 'kit' && own ? { renderThread: beside } : {}),
        testId: `${editor.testId}-comment-marker-${id}`,
        ...extra,
      }
      if (leads) {
        // One marker for the place: drawn selected and hovered for any of its threads (a range's
        // tint is its own thread's).
        if (shared && marker.variant !== 'range') {
          marker.selected = extra.selected ?? inGroup(selected)
          if (extra.hovered === undefined && inGroup(hovered)) marker.hovered = true
        }
        return marker
      }
      // Another thread at a place whose first thread has the marker: a range's tint without the flag.
      return marker.variant === 'range' ? { ...marker, flag: false } : null
    },
    [editor.testId, hostThreads, hovered, keyboardBack, select, selected, threadProps, threads, together],
  )

  const openCount = threads.filter((thread) => !thread.resolved).length
  const toggle = useCallback(() => setShown((value) => !value), [])
  const available = options.panel !== false && !ui.state('panel:comments').hidden && listed && !state.hidden && (canComment || threads.length > 0 || hostThreads.length > 0)
  return { available, threads, hostThreads, placing, place: pressed, stopPlacing, openCount, me, canComment, shown, setShown, toggle, selected, hovered, select, startNew, newDisabledReason, add, reply, edit, resolve, remove, move, refresh, panelProps, threadProps, markerProps }
}

export const FrameCommentsContext = createContext<CommentsController | null>(null)

/** The editor frame's comments (its `useComments`), for the kit's markers and threads beside them; `null` outside an `EditorFrame`. */
export function useFrameComments(): CommentsController | null {
  return useContext(FrameCommentsContext)
}

/** The comments button of the top bar (CM-C10): the icon `message-square`, "Comments" and the number of open threads; it toggles the panel. */
export function CommentsButton({ comments, testId }: { comments: Pick<CommentsController, 'shown' | 'toggle' | 'openCount'>; testId?: string }) {
  const editor = useKitEditor()
  const state = useUi().state('command:view.comments')
  if (state.hidden) return null
  const label = editor.t('commonComments')
  return (
    <Button variant="ghost" aria-label={label} title={label} aria-pressed={comments.shown} disabled={state.disabled} onClick={comments.toggle} data-testid={testId ?? `${editor.testId}-comments`} data-kit-ui-id="command:view.comments">
      <MessageSquareIcon size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
      {comments.openCount > 0 ? <span className="kui-comments-count">{comments.openCount}</span> : null}
    </Button>
  )
}

/** The room between a selection and the comment button below it, px. */
const SELECTION_GAP = 6

/**
 * The comment button beside a selection (KitCommon H3): a kit places it by giving the selection's
 * rectangle, in the coordinates of the nearest positioned box (its overlay over the content), and
 * it shows below the rectangle's end. A press starts a comment on the selection (the frame's
 * `startNew`, as New Comment does) and keeps the selection and the keyboard where they are. It
 * draws nothing outside an `EditorFrame`, for a person who may not comment, or where New Comment
 * cannot start a thread.
 */
export function CommentSelectionButton({ rect, testId }: { rect: { x: number; y: number; width: number; height: number }; testId?: string }) {
  const editor = useKitEditor()
  const comments = useFrameComments()
  if (!comments?.canComment || !comments.panelProps.onNew) return null
  const label = editor.t('commonNewComment')
  return (
    <span className="kui-comment-selection-button" style={{ left: rect.x + rect.width, top: rect.y + rect.height + SELECTION_GAP }} onPointerDown={(event) => event.stopPropagation()}>
      <IconButton icon={MessageSquarePlusIcon} label={label} variant="secondary" onMouseDown={(event) => event.preventDefault()} onClick={comments.startNew} data-testid={testId ?? `${editor.testId}-comment-selection`} />
    </span>
  )
}
