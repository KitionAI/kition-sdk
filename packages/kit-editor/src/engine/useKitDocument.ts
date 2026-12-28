import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { KitEngine, type KitAgentStep, type KitEngineInfo, type KitLiveStep, type KitToolMethod } from './kitEngine'
import { previewPng } from './kitDraft'
import type { KitModuleManifest } from './kitModule'
import type { KitCheckpoint, KitCheckpointRequest, KitHost, KitViewState } from './kitHost'
import { NOTHING, owedDamage } from './owedDamage'
import type { RasterRect } from './rasterViewport'
import { isDataConflict, kdmStateToOpen, writeWithKdmState } from './kdmState'
import { ReadOnlyError } from './readOnly'
import { KitPasswordError, encryptedRefusal } from './refusal'
import type { Origin } from '@kition/kdm'
import type { AxisMove, RestoreOrigin } from '@kition/kit-ui-protocol'

/**
 * One or more edits the canvas has not been handed yet: `revision` moves by one with each refresh,
 * and `damage` is what they owe together (`owedDamage`): the canvas repaints that area, everything
 * when it is null, nothing when it is the empty area. React may take several refreshes in one
 * render; their areas are merged, never replaced by the last one's.
 */
export type KitChange = {
  revision: number
  damage: RasterRect | null
  /**
   * Set when every refresh it holds is an engine tool's mid-gesture (its answer busy, not settled:
   * a drag's moves): what follows a change but not each step of a drag (the commands' enabled
   * state, the tool's state) waits for the change the release makes, which never has it.
   */
  gesture?: true
}

/**
 * What a command refreshes once it ran:
 * - `all` (the default): the editor's state (`describe`), the engine info, and the change counter,
 *   which repaints the canvas and re-asks the editor's queries;
 * - `repaint`: only the canvas repaints (`repaints`), for a command that changes what the document
 *   shows but nothing the editor reads (a player's playhead): no describe, no queries, no host
 *   notification, and no render of the editor;
 * - `none`: nothing, for a command whose effect the editor follows itself.
 */
export type KitRefresh = 'all' | 'repaint' | 'none'
export type KitRunOptions = {
  refresh?: KitRefresh
  /**
   * With `refresh: 'all'`, a command that moved neither the engine's revision nor its `inspect()`
   * (a selection the picture does not show) refreshes the editor without repainting the canvas,
   * as an engine tool call that changed nothing does. A command that changed what `inspect()`
   * says (a playhead) still repaints.
   */
  skipUnchangedPaint?: boolean
  /**
   * The command only reads (its catalog says it changes nothing: `mutates: false`). When it moved
   * nothing `info` holds (the engine's revision, size, saved state and `inspect()` are as they
   * were), nothing refreshes, whatever `refresh` says: the change counter stays (so what the
   * editor keeps per change, a text selection or a find match, stays too), and there is no
   * describe, no repaint and no host notification. One that did move them refreshes as `refresh`
   * says. An agent's read (`ai/run`) runs so.
   */
  reads?: boolean
  /**
   * The origin the command runs as (KitModel M11): `ai/run` runs its
   * steps as the agent, so they are the agent's undo steps and the person's Undo keeps them
   * (M12a). An engine that does not run commands as an origin (no `executeAs`) runs them as the
   * host's person. Unset: the host's person.
   */
  origin?: Origin
  /**
   * With `origin`: the parameters are in the form the kit's tools list, not in the editor's own
   * (`ai/run`'s `form: "published"`). An engine whose commands have one form ignores it.
   */
  published?: boolean
  /** The command runs only while the engine's document is at this revision; else it is refused (`REVISION_REASON`). */
  revision?: number
  /**
   * An agent step in the agent's own editor state (`KitAgentStep`, C3b): the person's selection,
   * part and time stay as they are, and `agent.state` follows the agent's.
   */
  agent?: KitAgentStep
  /**
   * What the command changed, known only once it ran (the engine says which page an edit
   * touched): a function of the command's answer (its JSON text) giving the area to repaint, or
   * `'answer'` to read the answer's own `damage` (`{ x0, y0, x1, y1 }` in document pixels, as an
   * engine tool's answer names it; the empty area at the origin repaints nothing). An answer with
   * none (`undefined`) repaints the `damage` given before the run, everything by default.
   */
  damageAfter?: 'answer' | ((result: string | null) => RasterRect | null | undefined)
  /**
   * The next value of an edit under way (a dialog's preview, a slider): the run takes the place of
   * the step this one made (`KitLiveStep`), which it updates, and nobody sees the document without
   * either. For the person's own runs: refused with `origin` or `agent`, and by a kit that does not
   * tell its undo steps apart (engine contract E14b). `takeBack` gives the value up. `damage` covers what the step taken back
   * changed too, everything by default; `damageAfter` knows only the command's own and is not read.
   */
  replaces?: KitLiveStep
  /**
   * The command runs inside the work given to `inOrder`, which holds its place among the person's
   * input: it runs at once instead of waiting behind that work (which it would wait for forever).
   */
  inOrder?: boolean
}

/**
 * The area an engine tool's answer says its event changed (`damage`), or null: repaint everything.
 * The empty area at the origin (`ToolDamage::NONE`) says no pixel changed though the document's
 * state moved: `NOTHING`, nothing repaints. Any other empty or broken area repaints everything.
 */
export function toolDamage(answer: unknown): RasterRect | null {
  const damage = answer !== null && typeof answer === 'object' ? (answer as { damage?: unknown }).damage : null
  if (damage === null || typeof damage !== 'object') return null
  const { x0, y0, x1, y1 } = damage as Record<string, unknown>
  const finite = [x0, y0, x1, y1].every((v) => typeof v === 'number' && Number.isFinite(v))
  if (finite && x0 === 0 && y0 === 0 && x1 === 0 && y1 === 0) return NOTHING
  return finite && (x1 as number) > (x0 as number) && (y1 as number) > (y0 as number) ? { x0: x0 as number, y0: y0 as number, x1: x1 as number, y1: y1 as number } : null
}

/** The area a command's answer names (`KitRunOptions.damageAfter`); `undefined` when it names none. */
function damageAfterRun(how: NonNullable<KitRunOptions['damageAfter']>, result: string | null): RasterRect | null | undefined {
  if (typeof how === 'function') return how(result)
  if (!result) return undefined
  try {
    const answer = JSON.parse(result) as unknown
    if (answer === null || typeof answer !== 'object' || !('damage' in answer)) return undefined
    return toolDamage(answer)
  } catch {
    return undefined
  }
}

/** Whether an engine tool's answer says a gesture is under way (`busy`). */
function toolBusy(answer: unknown) {
  return answer !== null && typeof answer === 'object' && (answer as { busy?: unknown }).busy === true
}

/**
 * One or more canvas repaints asked for without a document change, that the canvas has not
 * committed yet: `tick` moves by one with each, and `damage` is what they owe together
 * (`owedDamage`, as `KitChange`'s): the canvas repaints that area, everything when it is null,
 * nothing when it is the empty area.
 */
export type KitRepaint = { tick: number; damage: RasterRect | null }

/** A store of `KitRepaint`s the canvas subscribes to, so a repaint renders nothing else. */
export type KitRepaints = { get: () => KitRepaint; subscribe: (listener: () => void) => () => void }

/** Each session's `repaints`, to the store behind it: `repaintTaken` reaches it. */
const REPAINT_STORES = new WeakMap<KitRepaints, ReturnType<typeof repaintStore>>()

function repaintStore() {
  const owed = owedDamage()
  let current: KitRepaint = { tick: 0, damage: null }
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    bump(damage: RasterRect | null) {
      const tick = owed.add(damage)
      current = { tick, damage: owed.total() }
      for (const listener of listeners) listener()
    },
    taken(tick: number) {
      owed.paid(tick)
    },
  }
}

/**
 * The canvas committed `repaints`' repaint numbered `tick` (`KitDocumentCanvas`, a layout effect):
 * the areas it holds are no longer owed. A store that is not a session's is left alone.
 */
export function repaintTaken(repaints: KitRepaints, tick: number) {
  REPAINT_STORES.get(repaints)?.taken(tick)
}

/**
 * Runs `work` (a command) after the engine tool events still waiting on the page: see
 * `orderCommands`. With `hold`, everything sent after it (tool events, keys, commands) waits until
 * `work` is done: a decision that needs more than one engine answer (`inOrder`).
 */
export type CommandOrder = <T>(work: () => Promise<T>, hold?: boolean) => Promise<T>

/** Each document's slot for its tools' `CommandOrder`, by the document's `tool` call. */
const COMMAND_ORDER = new WeakMap<object, { current: CommandOrder | null }>()

/**
 * Lets the engine tools driven by `tool` (a document's `tool` call) order that document's
 * commands: a shortcut pressed right after fast keys (Shift+Arrow) must run after them, but the
 * tools send their events one at a time and the others wait on the page. Answers how to stop.
 */
export function orderCommands(tool: object, order: CommandOrder): () => void {
  const slot = COMMAND_ORDER.get(tool)
  if (!slot) return () => undefined
  slot.current = order
  return () => {
    if (slot.current === order) slot.current = null
  }
}

/** How a document follows its file and its stored KDM state (`useKitDocument`). */
export type KitDocumentOptions = {
  /** Move anchors owned by the page after a successful remote batch and before repaint. */
  remoteAxisMoves?: (moves: readonly AxisMove[]) => void
  readOnly?: boolean
  canComment?: boolean
  /** The person's display name (`document.comments.name`), by which a comment whose author is only a name is theirs (CM-C12). */
  commentName?: string
  /**
   * The file changed on disk while the document has no unsaved edits. Answers `true` when the kit
   * took the change in itself (the open engine merged the file, keeping its undo history and the
   * editor's scroll position; the engine's `info` is read again after); `false`, or a failure, reopens the document from the file as
   * without it. Not asked while there are unsaved edits, which raise `conflict`.
   */
  followFile?: (engine: KitEngine, stamp: string) => boolean | Promise<boolean>
  /**
   * The person's view state to keep with the host after each unencrypted save (Kit UI protocol section 7n,
   * capability `view-state`): never in the file or the KDM state. A failed write never fails the
   * save; without the capability nothing is written. Read it back with `readViewState`.
   */
  viewState?: () => KitViewState | null | undefined
  /**
   * While an engine tool's gesture runs (its answers busy, not settled: a drag's moves), the
   * engine's `inspect()` is not read again for each step: `info` follows the revision, size and
   * saved state and keeps its last `inspected` until the release, which reads it once. For a kit
   * whose panels do not follow a drag through `info` (live numbers come with the tool's answers);
   * off by default.
   */
  quietGestures?: boolean
}

/**
 * A save refused because the file changed on disk since the document read or wrote it: writing
 * would replace that change. The document raises `conflict`; the person merges the change or keeps
 * theirs (`keepMine`), and saves again. With `gone` the file is not there any more (`fileGone`).
 */
export class FileChangedError extends Error {
  constructor(path: string, gone = false) {
    super(gone ? `${path} was moved or deleted since it was opened; keep your edits to write it again, or save it elsewhere` : `${path} changed on disk since it was opened; merge the change or keep yours before saving`)
    this.name = 'FileChangedError'
  }
}

export function isFileChangedError(error: unknown): error is FileChangedError {
  return error instanceof Error && error.name === 'FileChangedError'
}

/**
 * A problem with the document's data the host keeps beside its file (its KDM state), which the
 * person must be told of once per document session (`useKitDocument`'s `dataProblem`):
 * - `unreadable`: a KDM state is stored but the host could not read it, or the engine could not take
 *   it in (its snapshot does not open, its comments part could not be reconciled). The document
 *   opened from its file without what it lacks, and no KDM state is written over the stored one for the
 *   rest of the session (the file still saves), so a retry or a newer kit can read it;
 * - `unkept`: the host could not store the KDM state (or the engine could not take it), so comments
 *   of a format without comments, or a commenter's (UI-R7), may not be kept.
 */
export type KitDataProblem = 'unreadable' | 'unkept'

/**
 * A document session's permission to commit document data over what the host stores (document-data
 * D5, D7, D18), one state for every path that commits (a save, a commenter's write):
 * - `none`: no permission. The stored data was not read and taken in: it did not read, the engine
 *   could not take it, or a step on the way failed. The file still saves; nothing is committed
 *   until a fresh opening completes.
 * - `reading`: the stored data is being read and taken in (an opening, or a read again after a
 *   conflict): nothing is committed until that settles.
 * - `consumed`: read and taken in; a commit goes over the version the host holds from that read.
 * - `conflict`: the host refused a commit because the data changed elsewhere. Nothing is committed
 *   and the document is not replaced automatically until the person keeps their edits (the data is
 *   read again, then committed) or reloads and the reload completes; a file save does not clear it.
 */
type DataPermission = 'none' | 'reading' | 'consumed' | 'conflict'

/**
 * The file is encrypted and the person is asked for its password (engine contract E25): `required`,
 * or `incorrect` when the one they gave does not open it.
 */
export type KitPasswordQuestion = 'required' | 'incorrect'

/** How many saves in a row the engine may fail to give the document data before it counts as unsaved work no more. */
export const READ_OUT_TRIES = 3

/** What a save did: the checkpoint it recorded, and the document and revision whose bytes the file now holds. */
type Saved = { recorded: KitCheckpoint | null; written: { doc: KitEngine; revision: number } | null }

/** How often an active tab checks whether something else (the agent) replaced the file. */
const FILE_CHECK_MS = 2000

/**
 * `kdmState` without its comments part: a part this session did not read and take in may hold
 * comments the document lacks, so the commit neither replaces it nor deletes it (`comments: null`):
 * the part is left out and the host keeps the stored one.
 */
function withoutUnreadPart<S extends { comments?: unknown }>(kdmState: S): S {
  if (!('comments' in kdmState)) return kdmState
  const { comments: _left, ...rest } = kdmState
  return rest as S
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * One workspace file opened in a kit's in-page engine: starts the engine
 * worker with the file's bytes, runs commands, and saves the file back in
 * place. `change` moves with every edit so the canvas knows what to repaint.
 * While the tab is active it follows the file: when the agent saves a new
 * version the document reloads, unless there are unsaved edits, which raise
 * `conflict`. `describe` turns the engine's `inspect()` JSON into what the
 * kit's editor shows; `host` reads and writes the file, and keeps its KDM state when it can
 * (`kdmStateRead`, `kdmStateWrite`): the document then opens with the stored KDM state (UI-R1).
 * `options.readOnly` opens it for viewing: the engine refuses edits and `save` refuses to write;
 * `options.canComment` (a commenter) lets the manifest's `commentCommands` through all the same.
 * `dataProblem` says the host's KDM state could not be read or kept (`KitDataProblem`): the editor
 * tells the person; it moves only to a problem not told yet in the session (the path).
 * `passwordAsked` is the question for the password of an encrypted file (`KitPasswordQuestion`),
 * answered with `givePassword` or `cancelPassword`; such a document reads and writes no document
 * data (D21), and its password stays in this hook's and the engine's memory.
 * `dataUnkept` says the document holds document data a commit did not keep and a save can: unsaved work, though
 * the file is saved and `dirty` (the engine's) is false; Save tries again.
 * See `KitDocumentOptions` for the rest.
 */
export function useKitDocument<T>(host: KitHost, manifest: KitModuleManifest, path: string, active: boolean, describe: (info: KitEngineInfo) => T, options: KitDocumentOptions = {}) {
  const readOnly = options.readOnly === true
  const canComment = readOnly && options.canComment === true
  const commentName = options.commentName ?? ''
  const followRef = useRef(options.followFile)
  followRef.current = options.followFile
  const docRef = useRef<KitEngine | null>(null)
  const describeRef = useRef(describe)
  describeRef.current = describe
  const stampRef = useRef<string | null>(null)
  /** The version of the file that is known to open only with a password: a save over another one may give the file its password. */
  const lockedAt = useRef<string | null>(null)
  const busyRef = useRef(false)
  const [doc, setDoc] = useState<KitEngine | null>(null)
  const [info, setInfo] = useState<KitEngineInfo | null>(null)
  const [state, setState] = useState<T | null>(null)
  const [change, setChange] = useState<KitChange>({ revision: 0, damage: null })
  const [dirty, setDirty] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  /** The password the person gave for the file, in memory only: a file opened again after it changed is not asked for twice. */
  const password = useRef<{ value: string; tried: boolean } | null>(null)
  const [passwordAsked, setPasswordAsked] = useState<KitPasswordQuestion | null>(null)
  /** The version of the file on disk that opens with no password the person gave yet (`checkFile`): not tried again by itself. */
  const locked = useRef<string | null>(null)
  const [openMs, setOpenMs] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  /** `gone`: a save was refused because the file is not where it was (moved or deleted). */
  const [conflict, setConflict] = useState<boolean | 'gone'>(false)
  /** The person kept the edits of a document whose file is gone (`keepMine`): the next save makes it anew. */
  const anew = useRef(false)
  const [attempt, setAttempt] = useState(0)
  const [dataProblem, setDataProblem] = useState<KitDataProblem | null>(null)
  /**
   * Whether this session may commit document data over what the host stores (`DataPermission`).
   * Only a read whose data the engine took in gives it, with the version the host holds from that
   * read; a commit goes only while it is `consumed`.
   */
  const permission = useRef<DataPermission>('none')
  /**
   * The document holds work a commit did not keep (the host refused it as a conflict, or failed to
   * store it, or it was not tried while the conflict stood): until a commit succeeds or a reload
   * the person chose completes, a changed file never replaces the document unseen (`checkFile`).
   */
  const dataPending = useRef(false)
  /**
   * Of that work, what a save can still keep: it counts as unsaved (`dataUnkept`) though the file is
   * saved (`dirty` is the engine's). Not what the engine failed to give `READ_OUT_TRIES` times, nor any
   * once nothing may be committed in this session (`forbid`): no save would ever end it.
   */
  const unkeptNow = useRef(false)
  const [dataUnkept, setDataUnkept] = useState(false)
  /** The saves in a row whose document data the engine could not give. */
  const unread = useRef(0)
  const pendData = useCallback((pends: boolean, keepable = true) => {
    if (!pends) unread.current = 0
    dataPending.current = pends
    unkeptNow.current = pends && keepable && permission.current !== 'none'
    setDataUnkept(unkeptNow.current)
  }, [])
  /** Nothing is committed over the stored data in this session any more; what protects the document stays. */
  const forbid = useCallback(() => {
    permission.current = 'none'
    unkeptNow.current = false
    setDataUnkept(false)
  }, [])
  /** Work of the person's that is not in the document yet (`hold`): what brings each in. */
  const holds = useRef(new Set<() => Promise<void>>())
  const [held, setHeld] = useState(false)
  /**
   * The person makes something that is not in the document yet, as a recording is until it ends:
   * until the answer is called, the host hears of unsaved work, a changed file never replaces the
   * document unseen, and a save the person or the host asks for first runs `finish`, which brings it
   * in. One that cannot be brought in rejects, or stays held: the save goes on, and the document
   * stays unsaved.
   */
  const hold = useCallback((finish: () => Promise<void>) => {
    // Its own entry each time, also for one function held twice.
    const one = () => finish()
    holds.current.add(one)
    setHeld(true)
    return () => {
      holds.current.delete(one)
      setHeld(holds.current.size > 0)
    }
  }, [])
  /**
   * The stored comments part was read in this session (the host answered `kdmStateRead` with data
   * that checks) and the engine took it in: only then may a commit replace or delete it
   * (`comments: null`). Otherwise a commit leaves the part out (`withoutUnreadPart`).
   */
  const partRead = useRef(false)
  const unkept = useCallback(() => setDataProblem((problem) => problem ?? 'unkept'), [])
  /**
   * The stored document data changed elsewhere since it was read (the host refused a KDM state
   * write, `conflict`): the editor asks, as for a file changed on disk (`conflict`); keeping the
   * edits reads the data again and saves once more (`keepMine`), loading reopens the document.
   */
  const [dataChanged, setDataChanged] = useState(false)
  const dataConflict = useCallback(() => {
    permission.current = 'conflict'
    pendData(true)
    setDataChanged(true)
    setConflict(true)
  }, [pendData])
  /** The person answered the data question (`dataChanged`); what protects the document stays (`dataPending`). */
  const dataResolved = useCallback(() => setDataChanged(false), [])
  /** The host could not keep the document data a commit gave it: the work stays protected. */
  const notKept = useCallback(() => {
    pendData(true)
    unkept()
  }, [pendData, unkept])
  /** The engine could not give a save the document data: the next save may get it, until `READ_OUT_TRIES` did not. */
  const notRead = useCallback(() => {
    unread.current += 1
    pendData(true, unread.current < READ_OUT_TRIES)
    unkept()
  }, [pendData, unkept])
  const repaintsRef = useRef<ReturnType<typeof repaintStore> | null>(null)
  repaintsRef.current ??= repaintStore()
  const repaints = repaintsRef.current

  // The repaints owed (`owedDamage`): each refresh's area, until a change that holds it is committed.
  // A change holds every area owed when React computed it (`covered`, by the last one's number), so
  // two refreshes taken in one render repaint what both owe: a press that changed the document
  // (everything) then a release that changed nothing (the empty area) still repaints everything.
  const owedRef = useRef<ReturnType<typeof owedDamage> | null>(null)
  owedRef.current ??= owedDamage()
  const owed = owedRef.current
  const coveredRef = useRef(new WeakMap<KitChange, number>())

  // Whether a refresh that is not a gesture's waits to be committed (see `KitChange.gesture`).
  const plainOwed = useRef(false)
  const refresh = useCallback((damage: RasterRect | null = null, gesture = false) => {
    const current = docRef.current
    if (!current) return
    setInfo(current.info)
    setState(describeRef.current(current.info))
    setDirty(current.info.dirty)
    owed.add(damage)
    if (!gesture) plainOwed.current = true
    const quiet = gesture && !plainOwed.current
    setChange((previous) => {
      // An area a change committed earlier already took: nothing is left to repaint for it.
      const next: KitChange = { revision: previous.revision + 1, damage: owed.total(), ...(quiet ? { gesture: true as const } : {}) }
      coveredRef.current.set(next, owed.last())
      return next
    })
  }, [owed])

  // A committed change was handed to the canvas: the areas it holds are no longer owed.
  useLayoutEffect(() => {
    const covered = coveredRef.current.get(change)
    if (covered) owed.paid(covered)
    plainOwed.current = false
  }, [change, owed])

  /**
   * The openings of the document, numbered: each `load` takes the next number, and only the latest
   * one (and a read again in it, `keepMine`) changes the permission. One superseded meanwhile that
   * finishes late, whether it succeeded or failed, changes nothing.
   */
  const openings = useRef(0)
  /**
   * The host's reads of the stored data, one at a time and in the order asked: the host holds the
   * data version of the read it answered last, which is then always the latest opening's. A read
   * whose opening was superseded before its turn is not made (`current`), so it cannot move that
   * version past what the latest opening took in.
   */
  const hostReads = useRef<Promise<unknown>>(Promise.resolve())
  const readInTurn = useCallback(
    (wanted: string, current: () => boolean) => {
      const turn = hostReads.current.then(() => {
        if (!current()) throw new Error('the opening that asked for the stored document data was superseded')
        return host.kdmStateRead!(wanted)
      })
      hostReads.current = turn.catch(() => undefined)
      return turn
    },
    [host],
  )

  /**
   * Reads the stored document data and opens the file's `bytes` (as read at `stamp`) with it: the
   * one way this session decides whether the stored data came in (the host's check of it,
   * `checkStoredDocumentData`, then the engine taking it in). `settle` applies the verdict: stored
   * data the host could not read, or the engine could not take in (a snapshot that does not open, a
   * comments part it could not reconcile, #1), is held: no KDM state is written over it in this
   * session, and the person is told. A comments part the engine could not take in (no
   * `reconcileComments`) is not read: the commits leave it out (`partRead`). `scratch` only checks:
   * nothing stored needs no engine, and the engine it opens is the caller's to dispose of.
   * `current` says the opening that reads is still the latest: the host is read only then
   * (`readInTurn`).
   */
  const openStored = useCallback(async (bytes: () => Promise<ArrayBuffer>, stamp: string | null, current: () => boolean, scratch = false) => {
    let unreadable = false
    const reader = host.kdmStateRead ? { ...host, kdmStateRead: (wanted: string) => readInTurn(wanted, current) } : host
    const found = await kdmStateToOpen(reader, path, stamp, () => void (unreadable = true))
    // A stored KDM state, or the comments part alone (no KDM state of this kit is kept, #7; or the
    // state did not read and the part checks on its own, D19).
    const stored = found && 'snapshot' in found ? found : null
    const comments = found && !('snapshot' in found) ? found.comments : null
    const name = path.split('/').filter(Boolean).pop() || path
    const next = scratch && (!found || unreadable)
      ? null
      : await KitEngine.open(manifest, name, await bytes(), host.lend?.(path) ?? null, host.kdmStateWrite ? { stored, follow: true, ...(comments ? { comments } : {}) } : null, scratch || readOnly, !scratch && canComment, host.fonts ?? null, commentName, password.current?.value ?? null)
    if (next?.info.encrypted) {
      // Nothing is kept beside an encrypted file (D21). What was kept before it was encrypted did
      // not come in, so it is not written over either, should its password be taken off here.
      const nothing = !found && !unreadable
      const settle = () => {
        if (nothing) permission.current = 'consumed'
        else forbid()
        partRead.current = Boolean(host.kdmStateRead) && nothing
        return true
      }
      return { next, settle, readable: true }
    }
    /** Whether the stored data came in, or nothing is stored. */
    const readable = !unreadable && !next?.storedUnread
    /** Answers `readable`, and gives or withholds the permission to commit. */
    const settle = () => {
      if (!readable) {
        if (next?.storedUnread) console.warn('[kit] the stored document data did not come in; it is not overwritten in this session:', next.storedUnread)
        forbid()
        setDataProblem('unreadable')
      } else if (next?.partUnread) {
        console.warn("[kit] the stored comments part did not come in (the kit's engine cannot reconcile it); it is not overwritten in this session")
        setDataProblem('unreadable')
      }
      partRead.current = Boolean(host.kdmStateRead) && !unreadable && !next?.partUnread
      if (readable) permission.current = 'consumed'
      return readable
    }
    return { next, settle, readable }
  }, [canComment, commentName, forbid, host, manifest, path, readInTurn, readOnly])

  /**
   * A read of the latest opening did not end in a verdict (a step on the way threw after the host
   * may have answered it): the host may hold a newer version from that read
   * than the document took in, so nothing is committed in this session until a fresh opening
   * completes, and the person is told.
   */
  const readFailed = useCallback((error?: unknown) => {
    // The person is asked for the password; nothing failed.
    if (error instanceof KitPasswordError) return forbid()
    if (error !== undefined) console.warn('[kit] reading the stored document data failed; it is not overwritten in this session', error)
    forbid()
    setDataProblem('unreadable')
  }, [forbid])

  /** Commands, tool calls and an agent's changes sent and not answered yet: a changed file waits for them before it reads `dirty`. */
  const inflight = useRef(new Set<Promise<unknown>>())
  const track = useCallback(<R,>(work: Promise<R>): Promise<R> => {
    inflight.current.add(work)
    const done = () => inflight.current.delete(work)
    work.then(done, done)
    return work
  }, [])
  const settled = useCallback(async () => {
    while (inflight.current.size) await Promise.allSettled([...inflight.current])
  }, [])

  // A read-only session's comments (`keepComments` writes them): what the host keeps of them.
  const keepsComments = canComment && Boolean(host.kdmStateWrite)
  /** The host keeps the KDM state live (`kdmState/liveStart`): it has a commenter's comments. */
  const live = useRef(false)
  /** The KDM state version the host holds for this document: the one opened with, then each written. */
  const kept = useRef<{ doc: KitEngine | null; version: string | null }>({ doc: null, version: null })
  /**
   * What keeps `open` from being replaced unseen by its changed file: `ask` the person, for unsaved
   * edits, document data a commit did not keep (`dataPending`) or work that is held (`hold`); `wait`, for a commenter's comment
   * that is about to be written (a read-only document is never `dirty`: its KDM state's version
   * tells), after which the next check follows the file; null when there is nothing.
   */
  const unkeptWork = useCallback((open: KitEngine): 'ask' | 'wait' | null => {
    if (open.info.dirty || dataPending.current || holds.current.size) return 'ask'
    const version = open.info.kdmState ? Array.from(open.info.kdmState).join(',') : null
    if (!keepsComments || live.current || version === null || kept.current.doc !== open || kept.current.version === version) return null
    return permission.current === 'consumed' ? 'wait' : 'ask'
  }, [keepsComments])

  /**
   * Reads the file into a new document and swaps it in; the old one stays on screen until then.
   * `follows` says nobody asked for it (`checkFile`): the person goes on working on the old document
   * meanwhile, so what they did is looked at again before the stored data is read and before the
   * swap. With work nothing keeps yet, the new document is let go of and the old one stays, with
   * `conflict` raised for the person to decide.
   */
  const load = useCallback(async (isCurrent: () => boolean, follows = false) => {
    // Only the latest opening decides the permission (`openings`).
    const mine = ++openings.current
    const latest = () => isCurrent() && openings.current === mine
    busyRef.current = true
    try {
      const { bytes, stamp } = await host.read(path)
      if (follows) await settled()
      if (!latest()) return
      const work = follows && docRef.current ? unkeptWork(docRef.current) : null
      if (work) {
        // `holdFile` may have said meanwhile that the document holds this version of the file.
        if (work === 'ask' && stampRef.current !== stamp) setConflict(true)
        return
      }
      const started = performance.now()
      const before = permission.current
      // Nothing is committed while the stored data is read and taken in again.
      permission.current = 'reading'
      let opening: Awaited<ReturnType<typeof openStored>>
      try {
        opening = await openStored(async () => bytes, stamp, latest)
      } catch (error) {
        if (latest() || (follows && openings.current === mine)) readFailed(error)
        if (follows && error instanceof KitPasswordError) {
          // The file on disk now opens with a password the person did not give: they decide, and
          // are asked for it when they load the file.
          if (openings.current !== mine) return
          locked.current = stamp
          if (docRef.current && !docRef.current.info.encrypted) setDataProblem('unreadable')
          setConflict(true)
          return
        }
        throw error
      }
      const { next: opened, settle, readable } = opening
      const next = opened!
      /**
       * The old document stays, and so does its permission. Two things this opening's read of the
       * stored data changed, as the host now commits over the version it answered: data that does
       * not read is held, as on any opening; and a commenter's comments, which are written without
       * asking, wait for the person's choice, or they would go over data the document never saw.
       */
      const giveBack = (): DataPermission => {
        if (permission.current === 'reading') {
          if (!readable) settle()
          else permission.current = keepsComments && !live.current && host.kdmStateRead ? 'conflict' : before
        }
        return permission.current
      }
      if (follows) await settled()
      if (!latest()) {
        // Superseded meanwhile: the latest opening decides the permission, and the host read for
        // this one came before that opening's (`readInTurn`). With no later one (the tab went to
        // the back), the document stays as it was.
        next.dispose()
        if (follows && openings.current === mine) giveBack()
        return
      }
      if (follows && docRef.current && unkeptWork(docRef.current)) {
        next.dispose()
        if (giveBack() === 'conflict') dataConflict()
        else if (stampRef.current !== stamp) setConflict(true)
        return
      }
      setOpenMs(Math.round(performance.now() - started))
      settle()
      const previous = docRef.current
      docRef.current = next
      stampRef.current = stamp
      lockedAt.current = next.info.encrypted ? stamp : null
      anew.current = false
      locked.current = null
      password.current = next.info.encrypted && password.current ? { ...password.current, tried: true } : null
      setPasswordAsked(null)
      setDoc(next)
      setConflict(false)
      // A fresh opening completed: what the document held before is gone by the person's choice
      // (a reload) or held nothing unkept (an automatic follow, `checkFile`).
      pendData(false)
      dataResolved()
      setFailure(null)
      refresh()
      previous?.dispose()
    } finally {
      busyRef.current = false
    }
  }, [dataConflict, dataResolved, host, keepsComments, openStored, path, pendData, readFailed, refresh, settled, unkeptWork])

  useEffect(() => {
    let current = true
    load(() => current).catch((error) => {
      if (!current) return
      if (!(error instanceof KitPasswordError)) return setFailure(errorText(error))
      // One that opened the file before and does not now is no mistake of the person's.
      const wrong = password.current !== null && !password.current.tried
      password.current = null
      setPasswordAsked(wrong ? 'incorrect' : 'required')
    })
    return () => {
      current = false
    }
  }, [attempt, load])

  useEffect(() => () => {
    docRef.current?.dispose()
    docRef.current = null
    permission.current = 'none'
    password.current = null
    locked.current = null
    setPasswordAsked(null)
    pendData(false)
    setDataProblem(null)
  }, [path, pendData])

  // A change that waits for its fonts or files is unsaved work before the engine has it, and none once it is refused.
  useEffect(() => doc?.onUnsaved?.(() => refresh(NOTHING)), [doc, refresh])

  /** The person's answer to `passwordAsked`: the file is opened with it, or the question comes back (`incorrect`). */
  const givePassword = useCallback((value: string) => {
    password.current = { value, tried: false }
    setPasswordAsked(null)
    setAttempt((count) => count + 1)
  }, [])
  /** The person gives none: the file does not open, and `why` says so. A document that was open stays. */
  const cancelPassword = useCallback((why: string) => {
    setPasswordAsked(null)
    const open = docRef.current
    if (!open) setFailure(why)
    else if (!open.info.encrypted) setDataProblem('unreadable')
  }, [])

  /**
   * Whether the file changed on disk since the document read or wrote it: a document without
   * unsaved edits follows it (the kit's `followFile`, or a reopen), one with them raises `conflict`.
   * `isCurrent` says the caller still wants the answer.
   */
  const checkFile = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      const open = docRef.current
      if (!open || busyRef.current || !stampRef.current) return
      try {
        const stamp = await host.stamp(path)
        if (!isCurrent() || !stamp || busyRef.current || docRef.current !== open) return
        if (stamp === stampRef.current) {
          // Back in its place as it was: nothing to ask any more.
          setConflict((now) => now !== 'gone' && now)
          return
        }
        // Asked for already, with the conflict it raised.
        if (stamp === locked.current) return
        // An edit already sent may not have marked the document dirty yet: wait for it, or the
        // reload below would throw it away.
        await settled()
        if (!isCurrent() || busyRef.current || docRef.current !== open) return
        // Unsaved edits, or document data a commit could not keep yet (`dataPending`): the
        // person decides; the changed file never replaces them unseen.
        const work = unkeptWork(open)
        if (work) {
          if (work === 'ask') setConflict(true)
          return
        }
        const follow = followRef.current
        if (follow) {
          busyRef.current = true
          let followed = false
          try {
            followed = (await follow(open, stamp)) === true
          } catch (error) {
            console.warn('[kit] could not follow the changed file; reopening it', error)
          } finally {
            busyRef.current = false
          }
          if (followed) {
            if (docRef.current === open) {
              stampRef.current = stamp
              // The kit took the change in around the engine's commands (an `invoke`): read its state again.
              await open.refreshInfo().catch(() => undefined)
              if (docRef.current === open) refresh()
            }
            return
          }
        }
        if (isCurrent()) await load(isCurrent, true)
      } catch {
        // The next check tries again.
      }
    },
    [host, load, path, refresh, settled, unkeptWork],
  )

  useEffect(() => {
    if (!active) return undefined
    let current = true
    const timer = window.setInterval(() => void checkFile(() => current), FILE_CHECK_MS)
    return () => {
      current = false
      window.clearInterval(timer)
    }
  }, [active, checkFile])

  /** The engine tools' order for this document's commands (`orderCommands`). */
  const order = useRef<CommandOrder | null>(null)
  /** Without engine tools: what is sent while an `inOrder` work is out waits behind it, in order. */
  const holding = useRef<Promise<unknown> | null>(null)
  const ordered = useCallback(<R,>(work: () => Promise<R>, hold = false): Promise<R> => {
    if (order.current) return order.current(work, hold)
    const before = holding.current
    if (!before && !hold) return work()
    const done = before ? before.then(() => work()) : work()
    const tail: Promise<unknown> = done.catch(() => undefined)
    holding.current = tail
    void tail.then(() => {
      if (holding.current === tail) holding.current = null
    })
    return done
  }, [])
  /**
   * Runs `work` in the order of the person's input: after the tool events and commands sent before
   * it, and before everything sent after it, which waits until `work` is done. A key whose effect
   * needs an engine answer first (whether its shortcut can run now) is decided here, so it never
   * acts after keys pressed later. A command `work` runs passes `inOrder: true` (`KitRunOptions`).
   */
  const inOrder = useCallback(<R,>(work: () => Promise<R>) => ordered(work, true), [ordered])

  /** Runs an engine command now (see `run`). */
  const runNow = useCallback(
    async (command: string, params: Record<string, unknown>, damage: RasterRect | null, options: KitRunOptions) => {
      const open = docRef.current
      if (!open) return null
      const before = options.skipUnchangedPaint ? { revision: open.info.revision, inspected: JSON.stringify(open.info.inspected) } : null
      const infoBefore = open.info
      const mode = options.refresh ?? 'all'
      const show = (area: RasterRect | null) => {
        if (mode === 'all') refresh(area)
        else if (mode === 'repaint') repaints.bump(area)
      }
      const result = await (options.replaces ? open.execute(command, params, options.origin, options.agent, options.published, options.revision, options.replaces) : open.execute(command, params, options.origin, options.agent, options.published, options.revision)).catch((error: unknown) => {
        // The refused value's own step is not there, and the one it was to replace is gone.
        if (options.replaces && docRef.current === open && open.info.revision !== infoBefore.revision) show(damage)
        throw error
      })
      if (docRef.current === open) {
        if (open.closed) {
          open.dispose()
          docRef.current = null
          setDoc(null)
          setInfo(null)
          setState(null)
          setDirty(false)
          setConflict(false)
          return result
        }
        // A read that changed nothing `info` holds (the engine sent no new info) refreshes nothing.
        if (options.reads && open.info === infoBefore) return result
        const unchanged = before != null && open.info.revision === before.revision && JSON.stringify(open.info.inspected) === before.inspected
        const after = options.damageAfter && !options.replaces ? damageAfterRun(options.damageAfter, result) : undefined
        const area = after === undefined ? damage : after
        show(unchanged && mode === 'all' ? NOTHING : area)
      }
      return result
    },
    [refresh, repaints],
  )

  /**
   * Runs an engine command, after the tool events still waiting (`orderCommands`); throws when
   * the engine refuses it. `damage` limits the repaint, and `refresh` what the editor refreshes
   * afterwards (see `KitRefresh`).
   */
  const run = useCallback(
    async (command: string, params: Record<string, unknown> = {}, damage: RasterRect | null = null, options: KitRunOptions = {}) => {
      if (!docRef.current) return null
      if (options.inOrder) return track(runNow(command, params, damage, options))
      return track(ordered(() => runNow(command, params, damage, options)))
    },
    [ordered, runNow, track],
  )

  /**
   * Gives up the value an edit under way shows (`KitLiveStep`: a dialog's Cancel, Escape in a
   * drag), after what was sent before it: the document is as before the first value, and Redo does
   * not bring the value back. Answers whether it was taken back; a step the person made since
   * keeps it. `damage` limits the repaint, as for `run`.
   */
  const takeBack = useCallback(
    (live: KitLiveStep, damage: RasterRect | null = null) =>
      track(ordered(async () => {
        const open = docRef.current
        const taken = open ? await open.takeBack(live) : false
        if (taken && docRef.current === open) refresh(damage)
        return taken
      })),
    [ordered, refresh, track],
  )

  /**
   * Calls an engine tool method (the engine-tools capability). A call that changed the document
   * repaints it; a settled one that changed nothing (a click that only selects) refreshes the
   * editor's state without repainting.
   */
  const quietGestures = options.quietGestures === true
  const tool = useCallback(async <R,>(name: KitToolMethod, args: unknown[] = [], settled = false) => {
    const open = docRef.current
    if (!open) return null
    const before = open.info.revision
    const { value, changed } = await track(open.tool<R>(name, args, settled, quietGestures))
    // An answer that names the area it changed (`damage`: a caret moved) repaints only that area.
    if (docRef.current === open && changed) refresh(open.info.revision === before ? NOTHING : toolDamage(value), !settled && toolBusy(value))
    return value
  }, [quietGestures, refresh, track])
  if (!COMMAND_ORDER.has(tool)) COMMAND_ORDER.set(tool, order)

  const commands = useCallback(async () => (docRef.current ? docRef.current.commands() : []), [])
  /** The commands the engine refuses now, asked after the tool events still waiting (`ordered`), as `run` is. */
  const disabledCommands = useCallback(async () => ordered(async () => (docRef.current ? docRef.current.disabledCommands() : [])), [ordered])

  const remoteMoves = useRef(options.remoteAxisMoves)
  remoteMoves.current = options.remoteAxisMoves

  /**
   * Writes the document back to its workspace file. The bytes are taken after the commands and
   * tool events still on their way (`ordered`), so they hold everything done before Save.
   */
  const viewStateRef = useRef(options.viewState)
  viewStateRef.current = options.viewState
  /** The write under way: the document, and the revision whose bytes its file gets. */
  const outgoing = useRef<{ doc: KitEngine; revision: number } | null>(null)
  /**
   * Whether the write under way gives the file another state than the document has now. Until it
   * ended the document counts as unsaved, whatever the engine says: the engine compares with the
   * save before, so an edit undone meanwhile reads as saved while the file gets the edit.
   */
  const overtaken = useCallback(() => outgoing.current !== null && outgoing.current.doc === docRef.current && outgoing.current.doc.info.revision !== outgoing.current.revision, [])
  /** One save (`saveWith` runs them one after another): the checkpoint recorded, and what the file now holds. */
  const saveNow = useCallback(async (checkpoint?: KitCheckpointRequest): Promise<Saved> => {
    const open = docRef.current
    if (!open) return { recorded: null, written: null }
    if (readOnly) throw new ReadOnlyError('Save')
    /** Whether the document written is still the open one: what this save learns of the file is not for one opened meanwhile, which keeps the version it was read at. */
    const stays = () => docRef.current === open
    setSaving(true)
    busyRef.current = true
    /** Whether the engine gave bytes for the file which did not reach it yet: it is told when they never do. */
    let prepared = false
    try {
      // A file changed on disk since it was read or written is never replaced unseen (an autosave
      // could otherwise run before the check that follows the file): the person decides first.
      const known = stampRef.current
      const now = known ? await host.stamp(path).catch(() => undefined) : undefined
      if (known && now && now !== known) {
        if (stays()) setConflict(true)
        throw new FileChangedError(path)
      }
      // Document data is committed only with the permission a completed read gave (`permission`):
      // stored data that could not be read, a read under way, or a conflict the person has not
      // resolved is not written over; the file alone saves. Work a conflict left unkept stays so.
      const keepsKdmState = Boolean(host.kdmStateWrite) && permission.current === 'consumed'
      if (host.kdmStateWrite && permission.current === 'conflict') pendData(true)
      // Nor with an encrypted file, whose content it would hold in the clear (D21).
      const saved = await ordered(async () => (keepsKdmState && !open.info.encrypted ? open.saveWithKdmState() : { ...(await open.serialize()), kdmState: null }))
      const { bytes, kdmState, revision } = saved
      outgoing.current = { doc: open, revision }
      prepared = true
      if ('kdmStateError' in saved && saved.kdmStateError !== undefined) {
        console.warn('[kit] the engine could not take the document KDM state to store', saved.kdmStateError)
        notRead()
      }
      let recorded: KitCheckpoint | null = null
      // The document data refused because it changed elsewhere: the conflict this raises stays
      // after the file is written, so the person chooses (reload, or keep theirs and commit again).
      let dataRefused = false
      const view = saved.encrypted ? undefined : viewStateRef.current?.()
      const left = await writeWithKdmState(host, path, bytes, kdmState && !partRead.current ? withoutUnreadPart(kdmState) : kdmState, anew.current && now === null ? null : known, {
        ...(checkpoint ? { checkpoint, recorded: (answer: KitCheckpoint | null) => void (recorded = answer) } : {}),
        protects: saved.encrypted && (!known || lockedAt.current !== known),
        ...(view !== undefined ? { viewState: view } : {}),
        unkept: () => {
          if (stays()) notKept()
        },
        kept: () => {
          if (stays()) pendData(false)
        },
        dataConflict: () => {
          dataRefused = true
          if (stays()) dataConflict()
        },
      }).catch(async (error: unknown) => {
        // Refused over the version the document holds: when no file is there, it was moved or deleted.
        if (!known || !isDataConflict(error)) throw error
        const there = await host.stamp(path).catch(() => known)
        if (there === known) throw error
        if (stays()) setConflict(there ? true : 'gone')
        throw new FileChangedError(path, !there)
      })
      prepared = false
      if (!stays()) return { recorded, written: null }
      stampRef.current = left
      lockedAt.current = saved.encrypted ? left : null
      anew.current = false
      // An encrypted document has no document data left to keep (D21).
      if (saved.encrypted) pendData(false)
      // Only a file that reached the disk counts as saved, and only if nothing changed since the
      // bytes were taken: the engine compares `revision` in order with the edits sent before.
      await open.markSaved(revision)
      if (!stays()) return { recorded, written: null }
      // A file save never clears a data conflict the person has not resolved.
      if (!dataRefused && permission.current !== 'conflict') setConflict(false)
      refresh()
      return { recorded, written: { doc: open, revision } }
    } catch (error) {
      // One opened meanwhile took this document's place, and its engine is gone.
      if (prepared && stays()) {
        await open.saveDropped().catch((why: unknown) => console.warn('[kit] the engine was not told that a save was not written', why))
        if (stays()) refresh(NOTHING)
      }
      throw error
    } finally {
      outgoing.current = null
      busyRef.current = false
      setSaving(false)
    }
  }, [dataConflict, host, notKept, notRead, ordered, path, pendData, readOnly, refresh])
  /** The save under way, with those that wait behind it: what the file holds after them, `null` when the last one failed. */
  const saves = useRef<Promise<Saved['written']> | null>(null)
  /**
   * Saves; with `checkpoint`, records one with the KDM state write and answers it (`null` when none
   * was). One save at a time: one asked for while another writes (Save during an autosave, the
   * host's `document/save`) starts after it, from the stamp that one left, or it would take that
   * one's file for a change of somebody else's. It has nothing to write only when that one put the
   * document on the disk as it still is, and the file is still that one's: after one that failed it
   * saves, or fails itself. A save
   * that records a checkpoint, or that the person's choice asked for (`always`), writes in any case.
   */
  const saveWith = useCallback(async (checkpoint?: KitCheckpointRequest, always = false): Promise<KitCheckpoint | null> => {
    const before = saves.current
    const open = docRef.current
    const next = async (): Promise<Saved> => {
      const written = await before
      /** Whether the document is what that one wrote, and all of it is kept. */
      const same = async () => {
        // What this save was asked to write is gone: that is no success.
        if (open && docRef.current !== open) throw new Error(`${path} was not saved: the document was opened again or closed while the save waited for another one`)
        return !checkpoint && !always && written?.doc === open && open?.info.revision === written?.revision && !open?.info.dirty && !unkeptNow.current && !inflight.current.size
      }
      /** Whether the file is still the one that write left: one replaced or gone since is for `saveNow` to find, as at any save. */
      const there = async () => !stampRef.current || (await host.stamp(path).catch(() => null)) === stampRef.current
      const kept = (await ordered(same)) && (await there()) && (await same())
      return kept ? { recorded: null, written: written! } : saveNow(checkpoint)
    }
    const work = before ? next() : saveNow(checkpoint)
    const tail = work.then((saved) => saved.written, () => null)
    saves.current = tail
    void tail.then(() => {
      if (saves.current === tail) saves.current = null
    })
    return (await work).recorded
  }, [host, ordered, path, saveNow])
  /**
   * Writes the document back to its workspace file, with what is held (`hold`). A save nobody asked
   * for (`auto`) leaves that as it is. Answers whether the document data is kept too: false while a
   * commit did not keep it (`dataUnkept`), which the next save tries again. Of a commenter's
   * document, which is not saved, it writes the comments a write did not keep. `always` writes also
   * when a save under way leaves nothing to write: the host's `document/save`, which may have
   * another place for the bytes (its Save As).
   */
  const save = useCallback(async ({ auto = false, always = false }: { auto?: boolean; always?: boolean } = {}): Promise<boolean> => {
    if (keepsComments && unkeptNow.current) {
      await commentsWritten.current()
      return !unkeptNow.current
    }
    if (!auto) await Promise.all([...holds.current].map((finish) => finish().catch((error: unknown) => console.warn('[kit] what was held is not in the document', error))))
    await saveWith(undefined, always)
    return !unkeptNow.current
  }, [keepsComments, saveWith])
  /**
   * Saves and records a checkpoint of the version saved (a "saved version" the person named), in
   * the same KDM state write (Kit UI protocol section 7m), at the version taken with the saved bytes
   * (UI-R6): an edit made while the writes are pending is not in it. Answers it; `null` when the
   * host keeps no checkpoints (the file is saved all the same).
   */
  const saveCheckpoint = useCallback((checkpoint: KitCheckpointRequest = {}) => saveWith(checkpoint), [saveWith])

  // A commenter's comments (a read-only session's comment commands, `canComment`) are in the
  // KDM state, and a read-only document is never saved, so no save writes them. Once one of their
  // commands changed the KDM state, the KDM state alone is written (`host/kdmStateWrite`) under the stamp
  // of the file as it was read, and the file is not: the host gives it back on the next opening
  // (UI-R1), which shows the comments. Written as soon as the change is in (one write at a time, the
  // last change written after the one in flight), so it is kept before the document closes. Not
  // when the host keeps the KDM state live (`kdmState/liveStart`, it has the comments), nor for a
  // session that may edit, whose KDM state goes with each save as before. Only with the permission a
  // completed read gave (`permission`): not over stored data that could not be read, not while it is
  // read again, not while a conflict stands (the person's choice writes them then). A failure is
  // told to the person (`dataProblem`).
  const kdmStateNow = info?.kdmState ? Array.from(info.kdmState).join(',') : null
  if (kept.current.doc !== doc) kept.current = { doc, version: kdmStateNow }
  const writing = useRef<{ running: Promise<void> | null; again: boolean }>({ running: null, again: false })
  const keepComments = useCallback(() => {
    const open = docRef.current
    if (!open || !host.kdmStateWrite || live.current || permission.current !== 'consumed' || open.info.encrypted) return
    const held = writing.current
    if (held.running) {
      held.again = true
      return
    }
    held.running = (async () => {
      try {
        const kdmState = await ordered(() => open.kdmStateSnapshot()).catch((error: unknown) => {
          console.warn("[kit] the engine could not take the commenter's comments to store", error)
          if (docRef.current === open) notRead()
          return null
        })
        const stamp = stampRef.current ?? (await host.stamp(path).catch(() => null))
        if (!kdmState || !stamp || docRef.current !== open) return
        // The permission may have gone while the snapshot was taken (a conflict, a read again).
        if (permission.current !== 'consumed') {
          pendData(true)
          return
        }
        // Read before the write: the frame transfers the KDM state's buffers to the host, which
        // detaches them here.
        const version = Array.from(new Uint8Array(kdmState.version)).join(',')
        await host.kdmStateWrite!(path, { ...(partRead.current ? kdmState : withoutUnreadPart(kdmState)), fileStamp: stamp })
        if (kept.current.doc === open) kept.current = { doc: open, version }
        if (docRef.current === open) pendData(false)
      } catch (error) {
        console.warn("[kit] could not keep the commenter's comments with the document", error)
        if (docRef.current === open) {
          if (isDataConflict(error)) dataConflict()
          else notKept()
        }
      } finally {
        held.running = null
        if (held.again) {
          held.again = false
          keepComments()
        }
      }
    })()
  }, [dataConflict, host, notKept, notRead, ordered, path, pendData])
  /** Writes the commenter's comments now, after a write under way. */
  const commentsWritten = useRef<() => Promise<void>>(async () => undefined)
  commentsWritten.current = async () => {
    keepComments()
    while (writing.current.running) await writing.current.running
  }
  // The page goes away: comments a write did not keep are tried once more, as far as there is time.
  useEffect(() => {
    if (!keepsComments) return undefined
    const flush = () => {
      if (unkeptNow.current) keepComments()
    }
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  }, [keepComments, keepsComments])
  useEffect(() => {
    if (!keepsComments || kdmStateNow === null || kdmStateNow === kept.current.version) return
    keepComments()
  }, [keepComments, keepsComments, kdmStateNow])

  /** The document's KDM state, for the host's `kdmState/*` (only when the host keeps KDM states). */
  const kdmState = useMemo(() => {
    const opened = () => {
      if (!docRef.current) throw new Error('the document is still opening')
      return docRef.current
    }
    /** The document, for what hands its content to the host to keep or to pass on (D21). */
    const shared = (what: string) => {
      const open = opened()
      if (open.info.encrypted) throw encryptedRefusal(what)
      return open
    }
    return {
      touchedObjects: (batches: ArrayBuffer[]) => ordered(() => opened().touchedObjects(batches), true),
      liveExport: () => ordered(async () => shared('it is not edited with others live').liveExport(), true),
      liveUpdate: (request: Parameters<KitEngine['liveUpdate']>[0]) => ordered(async () => {
        const open = shared('it is not edited with others live')
        // The host keeps this KDM state live: it has a commenter's comments, which are not written here.
        live.current = true
        const damage = await open.liveUpdate(request)
        if (docRef.current === open) {
          if (request.method === 'liveReceive' && request.axisMoves?.length) {
            try { remoteMoves.current?.(request.axisMoves) }
            catch (error) { console.warn('[kit] could not move the page’s remote edit anchors', error) }
          }
          refresh()
        }
        return damage
      }, true),
      version: () => opened().kdmStateVersion(),
      exportChanges: async (since: ArrayBuffer) => shared('its state is not given out').kdmStateExport(since),
      importChanges: async (changes: ArrayBuffer, blobs: ArrayBuffer) => {
        const open = opened()
        const damage = await track(open.kdmStateImport(changes, blobs))
        if (docRef.current === open) refresh()
        return damage
      },
      /** Writes a stored state (a checkpoint's) over the document, one step of the person's undo (`kdmState/restore`). */
      restore: (snapshot: ArrayBuffer, blobs: ArrayBuffer, origin: RestoreOrigin) =>
        track(ordered(async () => {
          const open = opened()
          if (readOnly) throw new ReadOnlyError('the restore')
          try {
            return await open.kdmStateRestore(snapshot, blobs, origin)
          } finally {
            if (docRef.current === open) refresh()
          }
        })),
      docId: () => opened().kdmStateDocId(),
    }
  }, [ordered, readOnly, refresh, track])

  /**
   * The object model answered by the kit (`kitModel.ts`), for the host's `model/*`: a batch runs
   * after the tool events still waiting, and repaints what it changed.
   */
  const model = useMemo(() => {
    const opened = () => {
      if (!docRef.current) throw new Error('the document is still opening')
      return docRef.current
    }
    return {
      describe: () => opened().modelDescribe(),
      /** The KDM state's version (C3b), after the commands still on their way. */
      version: () => ordered(() => opened().modelVersion()),
      /** What changed since the version `since`, after the commands still on their way (C3b). */
      changes: (since: string) => ordered(() => opened().modelChanges(since)),
      batch: (request: Record<string, unknown>) =>
        track(ordered(async () => {
          const open = opened()
          try {
            return await open.modelBatch(request)
          } finally {
            if (docRef.current === open) refresh()
          }
        })),
    }
  }, [ordered, refresh, track])

  /**
   * An agent's draft of the document (Kit UI protocol section 7d): `open` starts a second engine
   * on a fork of the document's KDM state, `merge` takes the draft's changes into the document as one
   * undo step, and `compare` says what merging them would change. The draft engine is the caller's
   * to dispose of.
   */
  const draft = useMemo(() => {
    const opened = () => {
      if (!docRef.current) throw new Error('the document is still opening')
      return docRef.current
    }
    /** A second engine on the document as it is now, from its file and KDM state. */
    const fork = async (open: KitEngine) => {
      if (open.info.encrypted) throw encryptedRefusal('no draft is made of it')
      const { bytes, kdmState } = await open.saveWithKdmState(true)
      if (!kdmState) throw new Error("the kit's engine keeps no KDM state to draft on")
      const name = path.split('/').filter(Boolean).pop() || path
      const owned = bytes.slice().buffer as ArrayBuffer
      return KitEngine.open(manifest, name, owned, host.lend?.(path) ?? null, { stored: kdmState, follow: true }, false, false, host.fonts ?? null)
    }
    return {
      open: () =>
        ordered(async () => {
          const open = opened()
          if (readOnly) throw new ReadOnlyError('a draft')
          // The version first: it makes the KDM state of an engine that makes it lazily. An edit that
          // lands between the two is in both the draft and the document, and merges as a no-op.
          const base = await open.kdmStateVersion()
          const engine = await fork(open)
          return { engine, base }
        }),
      /**
       * The draft's changes merged on a scratch engine forked from the document now, as `merge`
       * takes them in (the engine's `mergeChanges`, the kit's repair included), rendered, and the
       * scratch engine gone: the picture of what accepting the draft gives (data model 6.6).
       * Null when the engine cannot render.
       */
      mergedPreview: async (changes: ArrayBuffer, blobs: ArrayBuffer, maxSize: number) => {
        const scratch = await ordered(() => fork(opened()))
        try {
          await scratch.kdmStateMerge(changes, blobs, { kind: 'agent', principal: '' })
          return await previewPng(scratch, maxSize).catch(() => null)
        } finally {
          scratch.dispose()
        }
      },
      merge: (changes: ArrayBuffer, blobs: ArrayBuffer, origin: Origin) =>
        track(ordered(async () => {
          const open = opened()
          try {
            return await open.kdmStateMerge(changes, blobs, origin)
          } finally {
            if (docRef.current === open) refresh()
          }
        })),
      compare: (changes: ArrayBuffer) => opened().kdmStateCompare(changes),
    }
  }, [host, manifest, ordered, path, readOnly, refresh, track])

  /**
   * Opens the document again from its file and stored data, the person's reload: what protects
   * work not kept (`dataPending`, a data conflict) clears only once the opening completes.
   */
  const reopen = useCallback(() => {
    setAttempt((value) => value + 1)
  }, [])

  /**
   * The file is now `stamp`, and the document already holds it (the host's `document/held`: a
   * co-editor saved a state this KDM state has): it becomes the stamp the document last saw, so no
   * conflict is raised for it, and one raised for it already clears. Unsaved edits stay unsaved.
   */
  const holdFile = useCallback(
    async (stamp: string) => {
      if (!stamp) return
      stampRef.current = stamp
      const now = await host.stamp(path).catch(() => null)
      if (now === stamp && permission.current !== 'conflict') setConflict(false)
    },
    [host, path],
  )

  /**
   * Keeps the unsaved edits. For a file changed on disk, the next save (once this settles) replaces
   * the newer file; for one moved or deleted (`fileGone`), it makes the file anew and replaces none.
   * For stored data that changed elsewhere (`dataChanged`), the data is read again
   * first and checked as on opening (`openStored`, on a scratch engine): data that does not read is
   * held and the person told, and nothing is committed; otherwise the host commits over the version
   * read, never over data unseen, and the document saves once more (a commenter's session writes
   * its KDM state again). Resolving the data never accepts the file: a file that changed on disk
   * meanwhile stays a conflict the person resolves on its own.
   */
  const keepMine = useCallback(async () => {
    const now = await host.stamp(path).catch(() => null)
    if (permission.current !== 'conflict') {
      if (now) stampRef.current = now
      else if (conflict === 'gone') anew.current = true
      setConflict(false)
      // A commenter's comments that waited for this choice are written now.
      if (readOnly && dataPending.current) keepComments()
      return
    }
    const fileChanged = Boolean(stampRef.current && now && now !== stampRef.current)
    const open = docRef.current
    if (!open) return
    // A reload started meanwhile supersedes this read again: that opening decides the permission.
    const opening = openings.current
    const latest = () => docRef.current === open && openings.current === opening
    // Nothing is committed (a commenter's pending write neither) until the read again settles.
    permission.current = 'reading'
    let readable = false
    try {
      // The document's own bytes for the scratch engine: reading the file again would make it the
      // version the host saves over, and accept a file changed on disk unseen.
      const { next, settle } = await openStored(async () => (await ordered(() => open.serialize(true))).bytes.slice().buffer as ArrayBuffer, stampRef.current, latest, true)
      next?.dispose()
      if (!latest()) return
      readable = settle()
    } catch (error) {
      if (!latest()) return
      // The host may hold the newer version from this read, which the document never took in.
      readFailed(error)
    }
    dataResolved()
    setConflict(fileChanged)
    if (!readable || fileChanged) return
    if (readOnly) keepComments()
    else await saveWith(undefined, true)
  }, [conflict, dataResolved, host, keepComments, openStored, ordered, path, readFailed, readOnly, saveWith])

  const repaintView: KitRepaints = useMemo(() => {
    const view = { get: repaints.get, subscribe: repaints.subscribe }
    REPAINT_STORES.set(view, repaints)
    return view
  }, [repaints])

  /** Whether commands or tool calls sent to the engine are still waiting for its answer. */
  const pending = useCallback(() => inflight.current.size > 0, [])

  return { path, manifest, doc, info, state, change, repaints: repaintView, dirty: dirty || overtaken(), overtaken, failure, passwordAsked, givePassword, cancelPassword, openMs, saving, conflict: conflict !== false, fileGone: conflict === 'gone', dataChanged, dataProblem, dataUnkept, run, takeBack, tool, commands, disabledCommands, inOrder, pending, held, hold, save, saveCheckpoint, kdmState, model, draft, reopen, keepMine, checkFile, holdFile }
}
