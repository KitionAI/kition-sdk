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
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { MessageSquareIcon } from '@kition/tessera/icons/react'
import { Button, CommentThread, ICON_STROKE, toast, type CommentAnchor as PanelAnchor, type CommentData, type CommentMarkerProps, type CommentThreadData, type CommentThreadProps, type CommentsPanelProps } from '@kition/tessera/ui'
import type { KitCommentAnchor, KitShownThread } from '@kition/kit-ui-protocol'
import { useKitEditor } from './editor'
import { useUi } from './uiContext'
import { mentionsFor } from './mentions'

/** A comment anchor (CM-C3): the same structure as the protocol's and KDM's. */
export type CommentAnchor = KitCommentAnchor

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
   * thread goes on the selection the engine knows (`comment.add` without `anchor`).
   */
  selectionAnchor?: () => CommentAnchor | null | Promise<CommentAnchor | null>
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
  /** Who may edit or delete a comment (the person's own by default), as Tessera's comment components take them. */
  canEdit?: CommentsPanelProps['canEdit']
  canDelete?: CommentsPanelProps['canDelete']
  /** The kit's buttons and menu rows on a thread (a review state, a jump to the page). */
  threadActions?: CommentsPanelProps['threadActions']
  threadMenu?: CommentsPanelProps['threadMenu']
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
  /** Reveal a panel selection when comment.goto returns its id and anchor or the editor owns navigation. */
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
  threads: readonly CommentThreadData[]
  /** The host's own threads to mark (`comments/show`), when it keeps them (`comment-anchors`). */
  hostThreads: readonly KitShownThread[]
  /** Open threads: the number on the comments button (CM-C10). */
  openCount: number
  me: string | null
  canComment: boolean
  /** The comments panel shows (`view.comments`). */
  shown: boolean
  setShown: (shown: boolean) => void
  toggle: () => void
  selected: string | null
  /** Selects a thread and shows its anchor (`comment.goto`). */
  select: (thread: string | null) => void
  /** Starts a thread on the selection (CM-C7) through onNew or the panel's new-thread field. */
  startNew: () => void
  /**
   * Why New Comment cannot start a thread here, or null: the engine's `comment.add` requires an
   * `anchor` and the kit gives no `selectionAnchor` to find one. The frame shows it instead of
   * sending a call that fails.
   */
  newDisabledReason: string | null
  add: (body: string, anchor?: CommentAnchor) => Promise<void>
  reply: (thread: string, body: string) => Promise<void>
  edit: (thread: string, comment: string, body: string) => Promise<void>
  resolve: (thread: string, resolved: boolean) => Promise<void>
  remove: (thread: string, comment?: string) => Promise<void>
  move: (thread: string, anchor: CommentAnchor) => Promise<void>
  /** Reads the threads again. */
  refresh: () => void
  /** `<CommentsPanel {...panelProps} />` (CM-C10). */
  panelProps: CommentsPanelProps
  /** `<CommentThread {...threadProps(id)} />` beside its marker (CM-C9); null for a thread not listed. */
  threadProps: (thread: string) => CommentThreadProps | null
  /**
   * `<CommentMarker {...markerProps(id)} />` at the thread's anchor (CM-C8), for the kit's threads
   * and the host's; `extra` adds the kit's own props (`rects`, `style`).
   */
  markerProps: (thread: string, extra?: Partial<CommentMarkerProps>) => CommentMarkerProps | null
  /** A host thread may have the same id as a file thread. */
  hostMarkerProps?: CommentsController['markerProps']
}

function cancelled(error: unknown) {
  const refusal = error as { data?: { reason?: string }; reason?: string } | null
  return (refusal?.data?.reason ?? refusal?.reason) === 'cancelled'
}

const NO_THREADS: readonly CommentThreadData[] = []
/** How long the document's changes pause before the threads are read again, ms. */
const COMMENTS_PAUSE_MS = 120
const NO_HOST_THREADS: readonly KitShownThread[] = []

const listOf = (answer: unknown): unknown[] => (Array.isArray(answer) ? answer : Array.isArray((answer as { threads?: unknown } | null)?.threads) ? (answer as { threads: unknown[] }).threads : [])

/** The ids of the threads a `comment.list` answer says lost their place (`orphaned: true`, CM-C4). */
export function orphansOf(answer: unknown): ReadonlySet<string> {
  return new Set(listOf(answer).flatMap((item) => ((item as { orphaned?: unknown; id?: unknown })?.orphaned === true ? [String((item as { id: unknown }).id)] : [])))
}

/** The threads of a `comment.list` answer, in Tessera's shape; malformed entries are left out. */
export function threadsOf(answer: unknown): CommentThreadData[] {
  const list = listOf(answer)
  const threads: CommentThreadData[] = []
  for (const item of list) {
    const thread = item as { id?: unknown; anchor?: unknown; resolved?: unknown; comments?: unknown }
    if (typeof thread?.id !== 'string' && typeof thread?.id !== 'number') continue
    const comments: CommentData[] = []
    for (const entry of Array.isArray(thread.comments) ? thread.comments : []) {
      const comment = entry as Record<string, unknown>
      if (typeof comment?.id !== 'string' && typeof comment?.id !== 'number') continue
      comments.push({
        id: String(comment.id),
        author: typeof comment.author === 'string' ? comment.author : '',
        ...(typeof comment.name === 'string' && comment.name ? { name: comment.name } : {}),
        body: typeof comment.body === 'string' ? comment.body : '',
        created: typeof comment.created === 'string' ? comment.created : '',
        ...(typeof comment.edited === 'string' ? { edited: comment.edited } : {}),
      })
    }
    const anchor = thread.anchor && typeof thread.anchor === 'object' && !Array.isArray(thread.anchor) ? (thread.anchor as PanelAnchor) : {}
    threads.push({ id: String(thread.id), anchor, resolved: thread.resolved === true, comments })
  }
  return threads
}

/**
 * The kit's comments (KitCommon CM-C) for an editor inside `KitEditorProvider`. The editor frame
 * makes one (its comments button, the panel on the right, Mod+Alt+M) and gives it to the kit with
 * `useFrameComments()`; a kit calls it itself only without the frame.
 */
export function useComments(options: CommentsOptions = {}): CommentsController {
  const editor = useKitEditor()
  const ui = useUi()
  const { host, session, t } = editor
  const latest = useRef(options)
  latest.current = options
  const state = ui.state('command:comment.list')
  const listed = editor.byId.has('comment.list')
  const access = host.init?.document?.comments
  const me = access?.me ?? null
  const canWriteFile = !host.hostComments && (access ? access.canComment : host.readOnly !== true) && editor.byId.has('comment.add')
  const newState = ui.state('command:comment.add')
  const canComment = host.hostComments ? host.hasService('comment.create') && !newState.hidden && !newState.denied : canWriteFile
  useEffect(() => {
    if (host.hostComments) return host.onCaptureComment?.(async () => (await latest.current.selectionAnchor?.()) ?? null)
  }, [host])
  // `comment.add` that needs a place it cannot take from the selection (CM-C7).
  const addSchema = (editor.byId.get('comment.add')?.schema ?? {}) as Record<string, { required?: boolean }>
  const newDisabledReason = canComment && (host.hostComments || options.onNew || addSchema.anchor?.required === true) && !options.selectionAnchor ? t('commentNeedsPlace') : null
  const canStart = canComment && !newState.hidden && !newState.denied

  const [threads, setThreads] = useState<readonly CommentThreadData[]>(NO_THREADS)
  const [orphans, setOrphans] = useState<ReadonlySet<string>>(new Set())
  const [tick, setTick] = useState(0)
  // The replica version travels with inspect and stays put when only the view changes.
  const doc = session.doc
  const revision = options.revisionKey ?? session.info?.replica?.join(',') ?? session.info?.revision ?? session.change?.revision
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

  // A host that keeps threads itself: its threads to mark, the whole list each time.
  const [hostThreads, setHostThreads] = useState<readonly KitShownThread[]>(NO_HOST_THREADS)
  const acceptsHostThreads = host.commentAnchors === true
  useEffect(() => (acceptsHostThreads ? host.onComments((shown) => setHostThreads(shown)) : undefined), [host, acceptsHostThreads])

  const [shown, setShown] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [newThread, setNewThread] = useState<PanelAnchor | null>(null)

  /** Runs a comment command with the host's identity where its schema takes it (CM-C5); a failure is reported. */
  const run = useCallback(
    async (id: string, params: Record<string, unknown>) => {
      if (host.hostComments) return
      const schema = (editor.byId.get(id)?.schema ?? {}) as Record<string, unknown>
      const who = { ...('author' in schema && me ? { author: me } : {}), ...('name' in schema && access?.name ? { name: access.name } : {}) }
      try {
        await session.run(id, { ...params, ...who })
      } catch (error) {
        if (!cancelled(error)) editor.report(t('commandFailed'), error)
        return
      }
      setTick((value) => value + 1)
    },
    [access?.name, editor, host, me, session, t],
  )

  // A slow engine reply must not pull the canvas back to an earlier selection.
  const visit = useRef(0)
  useEffect(() => () => { visit.current++ }, [doc])
  const select = useCallback(
    (thread: string | null, reveal?: CommentThreadData) => {
      const token = ++visit.current
      setSelected(thread)
      if (thread === null) return
      if (!threads.some((item) => item.id === thread) && hostThreads.some((item) => item.id === thread)) {
        host.activateComment(thread)
      } else if (editor.byId.has('comment.goto')) {
        void session.run('comment.goto', { id: thread }).then((answer) => {
          if (!reveal || !answer || token !== visit.current || !latest.current.onActivate) return
          // An engine that moves the view itself has a different answer (e.g. a text selection).
          const place = JSON.parse(answer) as { id?: string; anchor?: PanelAnchor } | null
          if (place?.id === thread && place.anchor && typeof place.anchor === 'object' && !Array.isArray(place.anchor)) {
            latest.current.onActivate({ ...reveal, anchor: place.anchor })
          }
        }).catch(() => undefined)
      } else if (reveal) latest.current.onActivate?.(reveal)
    },
    [editor.byId, host, hostThreads, session, threads],
  )

  const add = useCallback(
    async (body: string, anchor?: CommentAnchor) => {
      setNewThread(null)
      if (host.hostComments && !canStart) return
      // A host that keeps threads takes new ones as its `comment.create` service, at an anchor.
      if (acceptsHostThreads && host.hasService('comment.create')) {
        const at = anchor ?? (await latest.current.selectionAnchor?.()) ?? null
        if (!at) return
        try {
          await host.service('comment.create', { anchor: at, text: body })
        } catch (error) {
          if (!cancelled(error)) editor.report(t('commandFailed'), error)
        }
        return
      }
      await run('comment.add', { body, ...(anchor && (anchor.ids?.length || anchor.page !== undefined) ? { anchor } : {}) })
    },
    [acceptsHostThreads, canStart, editor, host, run, t],
  )

  const creating = useRef(false)
  const startNew = useCallback(async () => {
    if (!canStart || creating.current) return
    if (newDisabledReason) {
      toast.info(newDisabledReason)
      return
    }
    const { onNew, selectionAnchor } = latest.current
    try {
      if (onNew || host.hostComments) {
        creating.current = true
        try {
          const anchor = await selectionAnchor?.()
          if (anchor) await (onNew ? onNew(anchor) : host.service('comment.create', { anchor }))
        } finally {
          creating.current = false
        }
        return
      }
      setShown(true)
      // The field shows at once; the selection's label follows when the kit answers it.
      setNewThread({})
      const anchor = await selectionAnchor?.()
      if (anchor) setNewThread((current) => (current ? (anchor as PanelAnchor) : current))
    } catch (error) {
      if (!cancelled(error)) editor.report(t('commandFailed'), error)
    }
  }, [canStart, editor, host, newDisabledReason, t])

  // The shared comment commands (`KitModuleManifest.sharedComments`) take one id per object: the
  // comment's for an edit, the comment's or the thread's for a delete. A kit that has not moved to
  // them yet takes the thread's `id` and the comment's `comment`.
  const shared = session.sharedComments === true
  const reply = useCallback((thread: string, body: string) => run('comment.reply', { id: thread, body }), [run])
  const edit = useCallback(
    (thread: string, comment: string, body: string) => run('comment.edit', shared ? { id: comment, body } : { id: thread, comment, body }),
    [run, shared],
  )
  const resolve = useCallback((thread: string, resolved: boolean) => run('comment.resolve', { id: thread, resolved }), [run])
  const remove = useCallback(
    (thread: string, comment?: string) => run('comment.delete', shared ? { id: comment ?? thread } : { id: thread, ...(comment ? { comment } : {}) }),
    [run, shared],
  )
  const move = useCallback((thread: string, anchor: CommentAnchor) => run('comment.move', { id: thread, anchor }), [run])

  const formatTime = options.formatTime
  // A thread whose place is gone (CM-C4): the engine says so, or its anchor names no place any more.
  const orphaned = useCallback((thread: CommentThreadData) => orphans.has(thread.id) || !(thread.anchor.ids?.length || thread.anchor.page !== undefined), [orphans])
  // The frame's mention suggestions, unless the kit draws its own (CM-C11).
  const renderMentions = useMemo(() => options.renderMentions ?? (options.people?.length ? mentionsFor(options.people) : undefined), [options.people, options.renderMentions])
  const quoteText = options.quoteText
  const shownThreads = useMemo(() => (quoteText ? threads.map((thread) => (thread.anchor.quote ? { ...thread, anchor: { ...thread.anchor, quote: quoteText(thread.anchor.quote) } } : thread)) : threads), [quoteText, threads])
  const shownNewThread = useMemo(() => (quoteText && newThread?.quote ? { ...newThread, quote: quoteText(newThread.quote) } : newThread), [newThread, quoteText])
  const panelProps = useMemo<CommentsPanelProps>(
    () => ({
      threads: shownThreads,
      me,
      canComment: canWriteFile,
      selected,
      onSelect: (id) => {
        // Pin presses already start at the anchor. Only a change from the panel needs to reveal it.
        const thread = selected !== id && options.onActivate ? threads.find((item) => item.id === id) : undefined
        select(id, thread && !orphaned(thread) ? thread : undefined)
      },
      ...(canStart && !newDisabledReason ? { onNew: startNew } : {}),
      ...(options.canEdit ? { canEdit: options.canEdit } : {}),
      ...(options.canDelete ? { canDelete: options.canDelete } : {}),
      ...(options.threadActions ? { threadActions: options.threadActions } : {}),
      ...(options.threadMenu ? { threadMenu: options.threadMenu } : {}),
      ...(options.defaultFilter ? { defaultFilter: options.defaultFilter } : {}),
      ...(options.filters ? { filters: options.filters } : {}),
      ...(options.unreadIds ? { unreadIds: options.unreadIds } : {}),
      ...(options.sort ? { sort: options.sort } : {}),
      ...(options.searchable ? { searchable: options.searchable } : {}),
      ...(options.people ? { people: options.people } : {}),
      ...(options.renderReactions ? { renderReactions: options.renderReactions } : {}),
      ...(renderMentions ? { renderMentions } : {}),
      ...(options.onActivate ? { onActivate: options.onActivate } : {}),
      newThread: shownNewThread,
      // The anchor as the kit made it, not as the panel shows it (`quoteText`).
      onAdd: (shown, body) => {
        const anchor = newThread ?? shown
        const { ids, ...rest } = anchor
        void add(body, { ...rest, ...(ids ? { ids: [...ids] } : {}) })
      },
      onCancelNew: () => setNewThread(null),
      onReply: (thread, body) => void reply(thread, body),
      ...(editor.byId.has('comment.edit') ? { onEdit: (thread: string, comment: string, body: string) => void edit(thread, comment, body) } : {}),
      onDelete: (thread, comment) => void remove(thread, comment),
      onResolve: (thread, resolved) => void resolve(thread, resolved),
      isOrphaned: orphaned,
      ...(formatTime ? { formatTime } : {}),
      testId: `${editor.testId}-comments-panel`,
    }),
    [add, canWriteFile, canStart, edit, editor.testId, formatTime, me, newDisabledReason, newThread, shownNewThread, shownThreads, options.canDelete, options.canEdit, options.defaultFilter, options.threadActions, options.threadMenu, options.filters, options.unreadIds, options.sort, options.searchable, options.people, options.renderReactions, renderMentions, options.onActivate, orphaned, remove, reply, resolve, select, selected, startNew, threads],
  )

  const threadProps = useCallback(
    (id: string): CommentThreadProps | null => {
      const thread = threads.find((item) => item.id === id)
      if (!thread) return null
      return {
        thread,
        me,
        canComment: canWriteFile,
        selected: selected === id,
        autoFocus: true,
        onReply: (body) => void reply(id, body),
        ...(editor.byId.has('comment.edit') ? { onEdit: (comment: string, body: string) => void edit(id, comment, body) } : {}),
        onDelete: (comment) => void remove(id, comment),
        onResolve: (resolved) => void resolve(id, resolved),
        onClose: () => select(null),
        orphaned: orphaned(thread),
        ...(options.canEdit ? { canEdit: options.canEdit } : {}),
        ...(options.canDelete ? { canDelete: options.canDelete } : {}),
        ...(options.threadActions ? { threadActions: options.threadActions } : {}),
        ...(options.threadMenu ? { threadMenu: options.threadMenu } : {}),
        ...(options.people ? { people: options.people } : {}),
        ...(options.renderReactions ? { renderReactions: (comment: CommentData) => options.renderReactions!(thread, comment) } : {}),
        ...(renderMentions ? { renderMentions } : {}),
        ...(options.onActivate ? { onActivate: options.onActivate } : {}),
        ...(formatTime ? { formatTime } : {}),
        testId: `${editor.testId}-comment-thread`,
      }
    },
    [canWriteFile, edit, editor.byId, editor.testId, formatTime, me, options.canDelete, options.canEdit, options.threadActions, options.threadMenu, options.people, options.renderReactions, renderMentions, options.onActivate, orphaned, remove, reply, resolve, selected, threads],
  )

  const hostMarkerProps = useCallback(
    (id: string, extra: Partial<CommentMarkerProps> = {}): CommentMarkerProps | null => {
      const thread = hostThreads.find((item) => item.id === id)
      if (!thread) return null
      return {
        variant: latest.current.markerVariant?.(thread.anchor) ?? 'pin',
        ...(thread.count > 1 ? { count: thread.count } : {}),
        resolved: thread.resolved,
        onPress: () => host.activateComment(id),
        testId: `${editor.testId}-host-comment-marker-${id}`,
        ...extra,
      }
    },
    [editor.testId, host, hostThreads],
  )

  const markerProps = useCallback(
    (id: string, extra: Partial<CommentMarkerProps> = {}): CommentMarkerProps | null => {
      const own = threads.find((item) => item.id === id)
      if (!own && host.hostComments) return hostMarkerProps(id, { testId: `${editor.testId}-comment-marker-${id}`, ...extra })
      const hostThread = own ? undefined : hostThreads.find((thread) => thread.id === id)
      const thread = own ?? hostThread
      if (!thread) return null
      const anchor = (thread.anchor ?? {}) as CommentAnchor
      const first = own?.comments[0]
      return {
        variant: latest.current.markerVariant?.(anchor) ?? 'pin',
        ...(first ? { name: first.name ?? first.author } : {}),
        ...(hostThread && hostThread.count > 1 ? { count: hostThread.count } : {}),
        resolved: thread.resolved,
        selected: selected === id,
        onPress: () => {
          // With `markers: 'kit'` the marker shows the thread itself; the panel stays as it is.
          if (latest.current.panel !== false && latest.current.markers !== 'kit') setShown(true)
          select(id)
        },
        ...(latest.current.markers === 'kit' && own
          ? {
              renderThread: (close: () => void) => {
                const props = threadProps(id)
                return props ? <CommentThread {...props} onClose={close} /> : null
              },
            }
          : {}),
        testId: `${editor.testId}-comment-marker-${id}`,
        ...extra,
      }
    },
    [editor.testId, host.hostComments, hostMarkerProps, hostThreads, select, selected, threadProps, threads],
  )

  const openCount = threads.filter((thread) => !thread.resolved).length
  const toggle = useCallback(() => setShown((value) => !value), [])
  const available = options.panel !== false && !ui.state('panel:comments').hidden && listed && !state.hidden && (threads.length > 0 || (!host.hostComments && (canComment || hostThreads.length > 0)))
  return { available, threads, hostThreads, openCount, me, canComment, shown, setShown, toggle, selected, select, startNew, newDisabledReason, add, reply, edit, resolve, remove, move, refresh, panelProps, threadProps, markerProps, hostMarkerProps }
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
