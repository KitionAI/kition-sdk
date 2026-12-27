import type { KitCommand, KitModuleCreation, KitModuleManifest, KitModuleKdmState, KitSavedKdmState } from './kitModule'
import type { KitFontFamilyEntry, KitFontUse, KitionComments, KitLentFace, LiveExport } from '@kition/kit-ui-protocol'
import type { LentFiles } from './lentFiles'
import type { RasterPins } from './rasterViewport'
import { INVALID_PARAMS_REASON, PASSWORD_REQUIRED_REASON, type DraftSummary, type KitDiagnostic, type ModelBatchResult, type RestoreOrigin } from '@kition/kit-ui-protocol'
import type { Origin, StateDiff } from '@kition/kdm'
import { KitModelError, type KitModelSupport, type ModelErrorData } from './kitModel'
import { READ_ONLY_REASON, ReadOnlyError } from './readOnly'
import { COMMAND_FAILURES, KitCommandFailure, KitEngineRefusal, KitParamsError, KitPasswordError, KitPlanStepError, PASSWORD_INCORRECT_REASON, RESOURCES_REASON, REVISION_REASON, UNSUPPORTED_REASON, type KitParamError } from './refusal'
import { sharedResources } from './sharedResources'
import { KitEngineStopped } from './engineStopped'

/** What the page keeps in sync about the open document after every request that can change it. */
export type KitEngineInfo = {
  width: number
  height: number
  pinned: RasterPins
  revision: number
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
  /** The SDK's `inspect()` JSON; each kit's editor reads its own fields from it. */
  inspected: Record<string, unknown>
  /** The KDM state's version, when the engine follows its KDM state and has made one. */
  kdmState?: Uint8Array | null
  /** How the engine answers the object model (`kitModel.ts`); absent or null: it does not. */
  model?: KitModelSupport
  /**
   * Whether the engine runs commands as an origin (engine contract 2, `executeAs`), so the agent's
   * steps are its own undo scope (KitModel M12a) and the agent's undo never takes back the
   * person's edit; absent: it does not.
   */
  origins?: boolean
  /**
   * Whether the engine has an agent face of its own (`agentInspect`, `agentCommands`): what an
   * agent reads and is offered through the editor is what the kit's headless executable serves.
   * Its agent's steps run through `executeAs` with an `agent` origin. Absent: an agent reads the
   * person's `inspect()` and `commands()`.
   */
  agentFace?: boolean
  /**
   * Whether the engine keeps editor state and takes a call context (`editorState`,
   * `restoreEditorState`, `setContext`), so an agent's step can run in an editor state of the
   * agent's own (`KitAgentStep`) without moving the person's; absent: it does not.
   */
  context?: boolean
  /**
   * Whether the engine says what changed since a version of its KDM state (`version`,
   * `changesSince`), so the agent's write is answered with what it changed (`modelChanges`);
   * absent: it does not.
   */
  changes?: boolean
  /** The engine answers kit-defined premise reads for the live editor. */
  premises?: boolean
  /** The engine tells the stored values the document's schema does not allow (KitAgent A21a, `invalidValues`). */
  invalidValues?: boolean
  /** The engine sums the document up in one line of its own (`summary`), as its headless executable does. */
  summary?: boolean
  /** The engine hands over the files its commands answer under `outputs` (E16, `takeOutput`). */
  outputs?: boolean
  /**
   * Whether the engine's module has both static members a template needs in the page, `forkFile`
   * and `instantiateFormat` (`KitTemplates 1.0` TI1, E23): the shared gallery is offered only then.
   * Read in the worker, which has the module loaded already; absent: it has not both.
   */
  templates?: boolean
  touchedObjects?: boolean
  liveEditing?: boolean
  /** The file opens only with a password (engine contract E25): nothing of the document is kept beside it (document data D21); absent: anybody opens it. */
  encrypted?: boolean
  /**
   * The schema version the engine's KDM state reads and the newest one its changes were written
   * under (KitModel rule M5a), read when the document opens and after imports; absent or
   * null for an engine that does not answer them.
   */
  schema?: KitEngineSchema | null
}

/** What one agent step acts on and in (Kit Process Protocol section 7a's `context.set`): the ids, the part, the time. */
export type KitCallContext = { on?: Array<string | number>; part?: Record<string, unknown>; time?: number }

/**
 * An agent's own editor state over one `ai/run` (C3b): what the kit's `editorState()` answered
 * after the agent's last step, `null` before its first (the step then starts from the person's).
 * Each step updates it.
 */
export type KitAgentState = { state: string | null }

/**
 * An agent step on the live document in the agent's own editor state: in one turn of the engine
 * the person's state is put aside, `state` is put in place and `set` (the step's call context)
 * set, the command runs, the agent's state is kept in `state`, and the person's is put back.
 */
export type KitAgentStep = { state: KitAgentState; set: KitCallContext | null }

/**
 * The step an edit under way has in the person's history: a dialog's preview, a box under the hand,
 * a slider. Its next value is a run with `KitRunOptions.replaces`, which takes the step back and
 * runs the command in one turn of the engine: nobody (a scroll, a panel) reads the document as it
 * is between the two. `takeBack` gives the value up. What is taken back is not left to Redo.
 *
 * `step` is the number the engine gave the step (engine contract E14b), `null` while there is none:
 * each run sets it, `null` when the command made no step (it changed nothing, or only the view), so
 * start with `null` and run one value at a time. Only that step is taken back, and only while it is
 * the person's last: a step the person made since stays, and so does this one, under the next value.
 * A co-editor's change, an agent's step, a view change or a font that came is no step of the
 * person's: it stays, and does not keep the step from being taken back.
 */
export type KitLiveStep = { step: number | null }

/** The document each live step was made in (`KitEngine.liveStep`). */
const LIVE_STEPS = new WeakMap<KitLiveStep, KitEngine>()

/** What `modelChanges` answers: the change set and the version now, or no change set and why. */
export type KitModelChanges = { changes: StateDiff; version: string } | { changes: null; unavailable: string; version: string }

/** A KDM state's schema versions: what it reads, and the newest its changes name (`null`: none). */
export type KitEngineSchema = { reads: number; newestAuthor: number | null }

/**
 * How a document opens with a KDM state: a stored one to open with, and whether `info` follows it.
 * `comments`: the comments part stored without a KDM state of this kit (`host/kdmStateRead`
 * answered `{ comments }`), which the engine reconciles into the document opened from its file.
 */
export type KitEngineKdmState = { stored: KitModuleKdmState | null; follow: boolean; comments?: KitionComments | null }

export type KitEngineRequest =
  | { method: 'open'; manifest: KitModuleManifest; name: string; bytes: ArrayBuffer; lent: LentFiles | null; kdmState?: KitEngineKdmState | null; readOnly?: boolean; canComment?: boolean; commentName?: string; lendsFonts?: boolean; resources?: string | null; password?: string | null }
  | { method: 'create'; manifest: KitModuleManifest; name: string; width: number; height: number; lent: LentFiles | null; readOnly?: boolean; lendsFonts?: boolean; resources?: string | null; creation?: KitModuleCreation }
  | { method: 'execute'; command: string; params: Record<string, unknown>; origin?: Origin; agent?: { state: string | null; set: KitCallContext | null }; published?: boolean; revision?: number; replaces?: { step: number | null } }
  | { method: 'takeBack'; step: number }
  | { method: 'render'; x: number; y: number; scale: number; width: number; height: number }
  | { method: 'renderArea'; x0: number; y0: number; x1: number; y1: number; width: number; height: number }
  | { method: 'commands' }
  | { method: 'summary' }
  | { method: 'agentInspect' }
  | { method: 'agentCommands' }
  | { method: 'disabledCommands' }
  | { method: 'check'; agent?: boolean }
  | { method: 'invalidValues' }
  | { method: 'lendHandle'; handle: string; bytes: ArrayBuffer | null }
  | { method: 'takeOutput'; id: string; max?: number }
  | { method: 'save'; copy?: true }
  | { method: 'markSaved'; revision?: number }
  | { method: 'saveDropped' }
  | { method: 'info' }
  | { method: 'invoke'; name: string; args: unknown[] }
  | { method: 'tool'; name: KitToolMethod; args: unknown[]; settled: boolean; quiet?: boolean }
  | { method: 'saveWithKdmState'; copy?: true }
  | { method: 'kdmStateSnapshot' }
  | { method: 'kdmStateVersion' }
  | { method: 'kdmStateExport'; since: ArrayBuffer }
  | { method: 'kdmStateImport'; changes: ArrayBuffer; blobs: ArrayBuffer }
  | { method: 'touchedObjects'; batches: ArrayBuffer[] }
  | { method: 'liveExport' }
  | { method: 'liveStart'; seq: number }
  | ({ method: 'liveReceive'; seq: number } & LiveExport)
  | { method: 'liveAccept'; seq: number; changes: ArrayBuffer }
  | { method: 'kdmStateDocId' }
  | { method: 'kdmStateMerge'; changes: ArrayBuffer; blobs: ArrayBuffer; origin: Origin }
  | { method: 'kdmStateCompare'; changes: ArrayBuffer }
  | { method: 'kdmStateRestore'; snapshot: ArrayBuffer; blobs: ArrayBuffer; origin: RestoreOrigin }
  | { method: 'modelVersion' }
  | { method: 'modelChanges'; since: string }
  | { method: 'modelDescribe' }
  | { method: 'modelBatch'; request: Record<string, unknown> }
  | { method: 'modelReply'; value: unknown }
  | { method: 'premiseRead'; name: string; params: Record<string, unknown> }
  | { method: 'inspectAt'; context: KitCallContext; part?: number; agent?: boolean }

/** The engine-tools capability's methods (kit editors U8b), each answering JSON. */
/**
 * The engine tools' members (contract "Engine tools"). `pointerLeft` is optional: a kit without it
 * answers nothing, and the call changes nothing.
 */
export type KitToolMethod = 'tools' | 'tool' | 'selectTool' | 'pointer' | 'pointerLeft' | 'toolKey' | 'toolText' | 'toolPreedit' | 'toolState'

/**
 * A refusal names its reason (`read-only`; `invalid-params` with the engine's `errors`;
 * `unsupported`), so the page can tell it from a failure; a refused object-model batch carries
 * the protocol's error `data`.
 */
export type KitEngineResponse =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string; reason?: string; data?: ModelErrorData; errors?: KitParamError[]; step?: number; command?: string }

/**
 * What the worker tells the page unasked: `lendFonts`,
 * the fonts it asks the host for (the page answers with a `KitFontsAnswer`); `resourcesCame`,
 * that the engine has something new to draw or play with, fonts the host lent (engine contract E9b) or
 * files of its package (E9c); `background`, the files of its package being read in the background;
 * `missing`, those what it shows needs and that cannot be had for now, each with why; `held`, how
 * many requests wait for such files; `unsaved`, that a change waits for fonts or files (the document is
 * unsaved as long), or that none does any more, with whether anything is left to save; and `stopped`, that the engine trapped, with why: it answers no
 * request any more (`engineStopped.ts`).
 */
export type KitEngineEvent =
  | { lendFonts: { id: number; list: boolean; fontFamilies: KitFontUse[] } }
  | { resourcesCame: true }
  | { background: KitBackgroundResources }
  | { missing: KitMissingResource[] }
  | { held: number }
  | { unsaved: boolean }
  | { stopped: string }

/**
 * The files of the kit's package read while the document is in use, by their paths in its `resources/`
 * folder (engine contract E9c): those on their way, and those that could not be read, which are read again
 * after a while.
 */
export type KitBackgroundResources = { readonly waiting: readonly string[]; readonly failed: readonly string[] }

/** A file of the kit's package that what the document shows needs and that cannot be had for now, and why. It is read again later. */
export type KitMissingResource = { readonly path: string; readonly why: string }

/** The page's answer to a `lendFonts` event: what the host lent (nothing when it lends no fonts), and whether it `failed` to answer. */
export type KitFontsAnswer = { lentFonts: { id: number; fontFamilies?: KitFontFamilyEntry[]; faces?: KitLentFace[]; failed?: boolean } }

/** Where the page gets the fonts the host lends (the Kit UI protocol's `lend-fonts`, section 7o). */
export type KitFonts = {
  list: () => Promise<KitFontFamilyEntry[]>
  match: (fontFamilies: KitFontUse[]) => Promise<KitLentFace[]>
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

const CLOSED_INFO: KitEngineInfo = { width: 0, height: 0, pinned: { left: 0, top: 0 }, revision: 0, dirty: false, canUndo: false, canRedo: false, inspected: {} }

/**
 * The page's handle on one document open in a kit engine worker. Every call
 * is asynchronous and answered in order; `info` is current after each change.
 */
/** A worker's failure as the error it was: an object-model refusal, a refusal by its reason, else a plain error. */
function engineFailure(response: Extract<KitEngineResponse, { ok: false }>): Error {
  if (response.data) return new KitModelError(response.data)
  if (response.reason === READ_ONLY_REASON) return new ReadOnlyError('', response.error)
  if (response.reason === INVALID_PARAMS_REASON) return new KitParamsError(response.error, response.errors ?? [])
  if (response.reason === UNSUPPORTED_REASON || response.reason === RESOURCES_REASON || response.reason === REVISION_REASON) return new KitEngineRefusal(response.reason, response.error)
  if (response.reason === PASSWORD_REQUIRED_REASON || response.reason === PASSWORD_INCORRECT_REASON) return new KitPasswordError(response.reason)
  const failed = COMMAND_FAILURES.find((reason) => reason === response.reason)
  if (failed) return new KitCommandFailure(failed, response.error)
  return new Error(response.error)
}

export class KitEngine {
  closed = false
  private readonly pending = new Map<number, Pending>()
  private nextId = 1
  private failure: Error | null = null
  private readonly resourceListeners = new Set<() => void>()
  private readonly stopListeners = new Set<() => void>()
  private readonly unsavedListeners = new Set<() => void>()
  /** The engine trapped: it answers nothing more, and the document is opened again from its file; `onStop` tells. */
  stopped = false
  /** The files of the kit's package being read in the background; `onResources` tells when it changes. */
  background: KitBackgroundResources = { waiting: [], failed: [] }
  /** The files of the kit's package that what the document shows needs and that cannot be had for now; `onResources` tells when it changes. */
  missing: readonly KitMissingResource[] = []
  /**
   * What may not be done without files of the kit's package (`file.import`, which stores what it
   * measures): how many requests wait for them now, and how many were refused because they did not come;
   * `onResources` tells when it changes.
   */
  held: { readonly waiting: number; readonly refused: number } = { waiting: 0, refused: 0 }
  /**
   * Why the stored document data given to `open` did not come in (its snapshot does not open in
   * this engine, or its comments part could not be reconciled), or `null`: the stored data may be
   * the only copy of the document's comments, so the editor writes no KDM state over it (#1).
   */
  storedUnread: string | null = null
  /** A comments part was given to `open` and the engine could not take it in (no `reconcileComments`): it counts as not read. */
  partUnread = false
  /** The person's commands as the document opened: they came with it, so an editor's menus and shortcuts are never without them. */
  commandList: KitCommand[] = []

  private fonts: KitFonts | null = null

  private constructor(private readonly worker: Worker, public info: KitEngineInfo) {}

  /**
   * Starts a worker and opens the file's bytes in it with the kit's SDK; the bytes move to the
   * worker. `lent` is where the document's other files (media) are read from, if anywhere;
   * `kdmState` the stored KDM state to open them with, and whether `info` follows the KDM state.
   * `readOnly` opens it for viewing: the worker refuses edits (`ReadOnlyError`, see `readOnly.ts`);
   * with `canComment` (a commenter), it still runs the manifest's `commentCommands`, as long as
   * they change only comment objects. `commentName` is the person's display name
   * (`document.comments.name`), by which a comment whose author is only a name is theirs (CM-C12).
   * An encrypted file opens with its `password` (else `KitPasswordError`), which the engine alone
   * keeps, and without what `kdmState` holds (document data D21).
   */
  static async open(manifest: KitModuleManifest, name: string, bytes: ArrayBuffer, lent: LentFiles | null = null, kdmState: KitEngineKdmState | null = null, readOnly = false, canComment = false, fonts: KitFonts | null = null, commentName = '', password: string | null = null) {
    const worker = new Worker(new URL('./kitEngine.worker.ts', import.meta.url), { type: 'module' })
    const engine = new KitEngine(worker, CLOSED_INFO)
    engine.fonts = fonts
    worker.onmessage = (event: MessageEvent<KitEngineResponse | KitEngineEvent>) => engine.settle(event.data)
    worker.onerror = (event) => engine.stop(event.message || 'the worker failed')
    try {
      const stored = kdmState?.stored
      const answer = (await engine.call({ method: 'open', manifest, name, bytes, lent, kdmState, readOnly, canComment, commentName, lendsFonts: fonts !== null, resources: sharedResources(), ...(password === null ? {} : { password }) }, stored ? [bytes, stored.snapshot, stored.blobs] : [bytes])) as KitEngineInfo & { commandList: KitCommand[]; storedUnread?: string; partUnread?: boolean }
      const { commandList, storedUnread, partUnread, ...info } = answer
      engine.info = info
      engine.commandList = commandList
      engine.storedUnread = storedUnread ?? null
      engine.partUnread = partUnread === true
      return engine
    } catch (error) {
      engine.dispose()
      throw error
    }
  }

  /**
   * Starts a worker with a new, empty document made by the kit's SDK; nothing is written yet.
   * `lent` lets it read other files, for example the clip a video project is made from; `creation`
   * `blank` makes a person's New (`createKitModuleDocument`).
   */
  static async create(manifest: KitModuleManifest, name: string, width: number, height: number, lent: LentFiles | null = null, readOnly = false, fonts: KitFonts | null = null, creation: KitModuleCreation = 'plain') {
    const worker = new Worker(new URL('./kitEngine.worker.ts', import.meta.url), { type: 'module' })
    const engine = new KitEngine(worker, CLOSED_INFO)
    engine.fonts = fonts
    worker.onmessage = (event: MessageEvent<KitEngineResponse | KitEngineEvent>) => engine.settle(event.data)
    worker.onerror = (event) => engine.stop(event.message || 'the worker failed')
    try {
      const { commandList, ...info } = (await engine.call({ method: 'create', manifest, name, width, height, lent, readOnly, lendsFonts: fonts !== null, resources: sharedResources(), creation })) as KitEngineInfo & { commandList: KitCommand[] }
      engine.info = info
      engine.commandList = commandList
      return engine
    } catch (error) {
      engine.dispose()
      throw error
    }
  }

  get width() {
    return this.info.width
  }

  get height() {
    return this.info.height
  }

  get pinned() {
    return this.info.pinned
  }

  private tellResources() {
    for (const listener of [...this.resourceListeners]) listener()
  }

  private settle(response: KitEngineResponse | KitEngineEvent) {
    if ('stopped' in response) return this.stop(response.stopped)
    if ('lendFonts' in response) return void this.lendFonts(response.lendFonts)
    if ('background' in response) {
      this.background = response.background
      return this.tellResources()
    }
    if ('missing' in response) {
      this.missing = response.missing
      return this.tellResources()
    }
    if ('held' in response) {
      this.held = { ...this.held, waiting: response.held }
      return this.tellResources()
    }
    if ('unsaved' in response) {
      this.info = { ...this.info, dirty: response.unsaved }
      for (const listener of [...this.unsavedListeners]) listener()
      return
    }
    if ('resourcesCame' in response) {
      // The engine lays out with the new faces: what it measures and draws may have changed.
      void this.refreshInfo()
        .catch(() => undefined)
        .then(() => this.tellResources())
      return
    }
    const waiting = this.pending.get(response.id)
    if (!waiting) return
    this.pending.delete(response.id)
    if (response.ok === true) return waiting.resolve(response.value)
    const failure = engineFailure(response)
    if (failure instanceof KitEngineRefusal && failure.reason === RESOURCES_REASON) {
      this.held = { ...this.held, refused: this.held.refused + 1 }
      this.tellResources()
    }
    // A premise plan's step that failed on its own stays that step's error.
    waiting.reject(response.step === undefined ? failure : new KitPlanStepError(response.step, response.command, failure))
  }

  /** Answers the worker's `lendFonts`: what the host lends; nothing when it lends no fonts or fails (the kit's own fonts stay). */
  private async lendFonts(request: { id: number; list: boolean; fontFamilies: KitFontUse[] }) {
    const answer: KitFontsAnswer['lentFonts'] = { id: request.id, faces: [] }
    const transfer: Transferable[] = []
    if (this.fonts) {
      const failed = () => {
        answer.failed = true
        return undefined
      }
      if (request.list) answer.fontFamilies = await this.fonts.list().catch(failed)
      if (request.fontFamilies.length) answer.faces = (await this.fonts.match(request.fontFamilies).catch(failed)) ?? []
      for (const face of answer.faces ?? []) if (!transfer.includes(face.bytes)) transfer.push(face.bytes)
    }
    this.worker.postMessage({ lentFonts: answer } satisfies KitFontsAnswer, transfer)
  }

  private stop(why: string) {
    this.stopped = true
    this.worker.terminate()
    this.fail(new KitEngineStopped(why))
    for (const listener of [...this.stopListeners]) listener()
  }

  private fail(error: Error) {
    this.failure = error
    for (const waiting of this.pending.values()) waiting.reject(error)
    this.pending.clear()
    this.tellResources()
  }

  private call(request: KitEngineRequest, transfer: Transferable[] = []) {
    if (this.failure) return Promise.reject(this.failure)
    const id = this.nextId++
    return new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.worker.postMessage({ id, request }, transfer)
    })
  }

  /**
   * Runs an engine command, as `origin` when given and the engine runs commands as an origin
   * (`executeAs`); with `agent`, in the agent's own editor state (`KitAgentStep`), which it
   * updates. `published`: the parameters are in the form the kit's tools list; `revision`: the one
   * the document must be at (`KitRunOptions`).
   * `replaces`: the live step the run takes the place of, which it updates (`KitLiveStep`); not
   * with `origin` or `agent`, whose steps are not the person's.
   */
  async execute(command: string, params: Record<string, unknown> = {}, origin?: Origin, agent?: KitAgentStep, published?: boolean, revision?: number, replaces?: KitLiveStep) {
    const request: KitEngineRequest = { method: 'execute', command, params, ...(origin ? { origin } : {}), ...(agent ? { agent: { state: agent.state.state, set: agent.set } } : {}), ...(published ? { published: true } : {}), ...(revision !== undefined ? { revision } : {}), ...(replaces ? { replaces: { step: this.liveStep(replaces) } } : {}) }
    // `null` when nothing `info` holds changed (a read): the info the page has stays.
    const { result, info, state, closed, step } = (await this.call(request).catch(async (error: unknown) => {
      // The value it was to replace may be gone all the same: `step` stays, and is taken back only if it is still there.
      if (replaces) await this.refreshInfo().catch(() => undefined)
      throw error
    })) as { result: string; info: KitEngineInfo | null; state?: string | null; closed?: boolean; step?: number | null }
    if (replaces) {
      replaces.step = step ?? null
      LIVE_STEPS.set(replaces, this)
    }
    if (closed) {
      this.closed = true
      this.info = CLOSED_INFO
    }
    if (info) this.info = info
    if (agent && state !== undefined) agent.state.state = state
    return result
  }

  /** Gives up the value an edit under way shows, when its step is still the person's last (`KitLiveStep`); answers whether it was taken back. */
  async takeBack(live: KitLiveStep): Promise<boolean> {
    const step = this.liveStep(live)
    if (step === null) return false
    const { taken, info } = (await this.call({ method: 'takeBack', step })) as { taken: boolean; info: KitEngineInfo | null }
    live.step = null
    if (info) this.info = info
    return taken
  }

  /** The step of `live` in this document: a step's number says nothing in another one (the file opened again meanwhile). */
  private liveStep(live: KitLiveStep) {
    return LIVE_STEPS.get(live) === this ? live.step : null
  }

  /** RGBA8 of the area at (`x`, `y`) document pixels shown at `scale` screen pixels per pixel. */
  async render(x: number, y: number, scale: number, width: number, height: number) {
    return new Uint8Array((await this.call({ method: 'render', x, y, scale, width, height })) as ArrayBuffer)
  }

  /** RGBA8 of the document area (`x0`, `y0`)–(`x1`, `y1`), averaged down to exactly `width` × `height`. */
  async renderArea(x0: number, y0: number, x1: number, y1: number, width: number, height: number) {
    return new Uint8Array((await this.call({ method: 'renderArea', x0, y0, x1, y1, width, height })) as ArrayBuffer)
  }

  /** The person's commands as they are now; `commandList` has the list, which does not change, and whether each could run when the document opened. */
  async commands() {
    return (await this.call({ method: 'commands' })) as KitCommand[]
  }

  /** One line on what the document is, in the engine's own words (`info.summary`); `null` when it has none. */
  async summary() {
    return (await this.call({ method: 'summary' })) as string | null
  }

  /**
   * The document as an agent reads it (`ai/inspect`): the engine's `agentInspect()`, its agent
   * face, or `inspect()` when it has none (`info.agentFace`).
   */
  async agentInspect() {
    return (await this.call({ method: 'agentInspect' })) as Record<string, unknown>
  }

  /** The commands an agent is offered (`ai/commands`): the engine's `agentCommands()`, or `commands()` when it has none. */
  async agentCommands() {
    return (await this.call({ method: 'agentCommands' })) as KitCommand[]
  }

  /** The ids of the commands that cannot run now: the cheap call for menu and shortcut states. */
  async disabledCommands() {
    return (await this.call({ method: 'disabledCommands' })) as string[]
  }

  /**
   * The engine's diagnostics on the document (KHP A21), errors first, with the stored values its
   * schema does not allow (A21a); none from an engine without `check`. `agent`: as an agent reads
   * them, the engine's `agentCheck()` (else `check()`).
   */
  async check(agent = false) {
    return (await this.call({ method: 'check', ...(agent ? { agent: true } : {}) })) as KitDiagnostic[]
  }

  /**
   * The stored values the document's schema does not allow (KitAgent A21a), without the kit's own check:
   * what an inspection adds. Only an engine whose `info.invalidValues` says so finds any.
   */
  async invalidValues() {
    return (await this.call({ method: 'invalidValues' })) as KitDiagnostic[]
  }

  /**
   * Lends a granted file's bytes to the engine under its handle (engine contract E15), before a command that
   * names the handle runs; `null` takes them back. The bytes move to the worker.
   */
  async lendHandle(handle: string, bytes: ArrayBuffer | null) {
    await this.call({ method: 'lendHandle', handle, bytes }, bytes ? [bytes] : [])
  }

  /**
   * The next chunk of a file a command produced (engine contract E16), at most `max` bytes: take chunks until
   * the output's `size`; the engine then forgets it. An engine without outputs refuses every id.
   */
  async takeOutput(id: string, max?: number) {
    return new Uint8Array((await this.call({ method: 'takeOutput', id, ...(max === undefined ? {} : { max }) })) as ArrayBuffer)
  }

  /** The document as file bytes for something other than its file (a template, another file): a copy, which leaves it as unsaved as it is. */
  async save() {
    return (await this.serialize(true)).bytes
  }

  /**
   * The document as file bytes to write to its file, and the revision they hold, which may be later
   * than `info`'s when commands were still on their way to the engine: give it to `markSaved` once
   * they are written, or call `saveDropped` when they are not. With `copy` they are not for the
   * file (`save`), and neither is called.
   */
  async serialize(copy = false) {
    const saved = (await this.call({ method: 'save', ...(copy ? { copy } : {}) })) as { bytes: ArrayBuffer; revision: number; encrypted: boolean }
    return { bytes: new Uint8Array(saved.bytes), revision: saved.revision, encrypted: saved.encrypted }
  }

  /**
   * The document as file bytes with its KDM state and the KDM state's version taken at the same
   * moment (null when the engine has none to give), so the stored KDM state holds exactly what the
   * file does and a checkpoint names exactly that version (UI-R6), and the revision they hold (see
   * `serialize`). `kdmStateError` when the engine keeps a KDM state but failed to take it: the bytes
   * still save, and no KDM state is kept with them. With `copy` as for `serialize`.
   */
  async saveWithKdmState(copy = false) {
    const saved = (await this.call({ method: 'saveWithKdmState', ...(copy ? { copy } : {}) })) as { bytes: ArrayBuffer; kdmState: KitSavedKdmState | null; revision: number; encrypted: boolean; kdmStateError?: string }
    return { bytes: new Uint8Array(saved.bytes), kdmState: saved.kdmState, revision: saved.revision, encrypted: saved.encrypted, ...(saved.kdmStateError !== undefined ? { kdmStateError: saved.kdmStateError } : {}) }
  }

  /**
   * The KDM state alone (its snapshot, blobs and the version the snapshot holds), without the file's
   * bytes: what a commenter's comments are kept in, since a read-only document is not saved. Null
   * when the engine keeps no KDM state; rejects when it keeps one and failed to take it.
   */
  async kdmStateSnapshot() {
    return (await this.call({ method: 'kdmStateSnapshot' })) as KitSavedKdmState | null
  }

  /** The KDM state's version; the engine makes its KDM state now if it has none yet. */
  async kdmStateVersion() {
    return (await this.call({ method: 'kdmStateVersion' })) as ArrayBuffer
  }

  /** The KDM state's changes since `since` (empty: all of them) and every blob they may need. */
  async kdmStateExport(since: ArrayBuffer) {
    return (await this.call({ method: 'kdmStateExport', since })) as { changes: ArrayBuffer; blobs: ArrayBuffer }
  }

  /** Imports another KDM state's changes (and their blobs) into the document; answers the damage. */
  async kdmStateImport(changes: ArrayBuffer, blobs: ArrayBuffer) {
    const { damage, info } = (await this.call({ method: 'kdmStateImport', changes, blobs })) as { damage: unknown; info: KitEngineInfo }
    this.info = info
    return damage
  }

  async touchedObjects(batches: ArrayBuffer[]) {
    return await this.call({ method: 'touchedObjects', batches }) as string[][]
  }

  async liveExport() {
    return await this.call({ method: 'liveExport' }) as LiveExport
  }

  async liveUpdate(request: Extract<KitEngineRequest, { method: 'liveStart' | 'liveReceive' | 'liveAccept' }>) {
    const { damage, info } = (await this.call(request)) as { damage: unknown; info: KitEngineInfo }
    this.info = info
    return damage
  }

  /** The KDM state's own id (the kit module's `docId`), or `null` when the engine has none. */
  async kdmStateDocId() {
    return (await this.call({ method: 'kdmStateDocId' })) as string | null
  }

  /**
   * Takes a draft's changes (and their blobs) into the document as one step of the person's undo
   * history, recorded as `origin` (Kit UI protocol section 7d), through the engine's
   * `mergeChanges`. Answers what changed. A refusal rejects with a `KitModelError`; an engine
   * without `mergeChanges` refuses (`unsupported`).
   */
  async kdmStateMerge(changes: ArrayBuffer, blobs: ArrayBuffer, origin: Origin) {
    const { summary, info } = (await this.call({ method: 'kdmStateMerge', changes, blobs, origin })) as { summary: DraftSummary; info: KitEngineInfo }
    this.info = info
    return summary
  }

  /** What merging a draft's changes would change in the document now (the engine's `compareChanges`). */
  async kdmStateCompare(changes: ArrayBuffer) {
    return (await this.call({ method: 'kdmStateCompare', changes })) as DraftSummary
  }

  /**
   * Writes the state `snapshot` holds (a checkpoint's) over the document as one change of
   * `origin`, one step of the person's undo (`kdmState/restore`, the engine's `restoreState`), after
   * adding `blobs`. Answers the damage.
   */
  async kdmStateRestore(snapshot: ArrayBuffer, blobs: ArrayBuffer, origin: RestoreOrigin) {
    const { damage, info } = (await this.call({ method: 'kdmStateRestore', snapshot, blobs, origin })) as { damage: unknown; info: KitEngineInfo }
    this.info = info
    return damage
  }

  /** The KDM state's version, base64 (C3b): what `modelChanges` takes back. */
  async modelVersion() {
    return (await this.call({ method: 'modelVersion' })) as string
  }

  async premiseRead(name: string, params: Record<string, unknown>) {
    return this.call({ method: 'premiseRead', name, params })
  }

  /**
   * The document in the call context `context` (and at `part`); `agent`: as an agent reads it, the
   * engine's `agentInspect()` (else `inspect()`), never the person's face for an agent.
   */
  async inspectAt(context: KitCallContext, part?: number, agent = false) {
    return (await this.call({ method: 'inspectAt', context, part, ...(agent ? { agent: true } : {}) })) as { details: Record<string, unknown>; part?: unknown }
  }

  /**
   * What changed since the KDM state version `since` (base64), with the version now: a change set,
   * or `null` and why when the KDM state's history does not hold `since` (C3b, as Kit Process
   * Protocol's `model.changes`), through the engine's `changesSince`.
   */
  async modelChanges(since: string) {
    return (await this.call({ method: 'modelChanges', since })) as KitModelChanges
  }

  /** `model/describe` (`kitModel.ts`): the engine's own description. */
  async modelDescribe() {
    return (await this.call({ method: 'modelDescribe' })) as Record<string, unknown>
  }

  /**
   * An agent's reply (`ai/inspect`, `document/check`, `ai/run`) with its object ids as tool ids,
   * through the engine's `modelReply`; as it is when the engine has none or cannot translate it.
   */
  async agentReply<T>(value: T): Promise<T> {
    return (await this.call({ method: 'modelReply', value })) as T
  }

  /**
   * `model/batch`: answers `{ refs, results, loaded, version }`, `version` the KDM state's after it
   * (null when there is none). A refused batch rejects with a `KitModelError`.
   */
  async modelBatch(request: Record<string, unknown>) {
    const { answer, info } = (await this.call({ method: 'modelBatch', request })) as { answer: ModelBatchResult; info: KitEngineInfo }
    this.info = info
    return answer
  }

  /**
   * Marks the document saved; with `revision` (what `serialize` answered) only if it has not
   * changed since, so an edit that reached the engine after the bytes were taken stays unsaved.
   */
  async markSaved(revision?: number) {
    this.info = (await this.call({ method: 'markSaved', revision })) as KitEngineInfo
  }

  /** Tells the engine that the bytes `serialize` or `saveWithKdmState` gave did not reach the file. */
  async saveDropped() {
    this.info = (await this.call({ method: 'saveDropped' })) as KitEngineInfo
  }

  /**
   * Calls `listener` each time the engine was given fonts of the host (engine contract E9b) or files of
   * its package (E9c): what it draws may have changed, so the page draws again; and when `background`
   * changed. Answers how to stop.
   */
  onResources(listener: () => void): () => void {
    this.resourceListeners.add(listener)
    return () => this.resourceListeners.delete(listener)
  }

  /** Calls `listener` when a change began to wait for fonts or files, or none does any more: `info.dirty` says what that leaves to save. Answers how to stop hearing it. */
  onUnsaved(listener: () => void): () => void {
    this.unsavedListeners.add(listener)
    return () => this.unsavedListeners.delete(listener)
  }

  /** Calls `listener` when the engine stopped (`stopped`). Answers how to stop hearing it. */
  onStop(listener: () => void): () => void {
    this.stopListeners.add(listener)
    return () => this.stopListeners.delete(listener)
  }

  /**
   * Waits for the files of the kit's package that are read in the background, those the document needs
   * since the calls made so far too: before something that cannot do without them, such as an export of a
   * song. Answers the paths of those that could not be read.
   */
  async backgroundSettled(): Promise<readonly string[]> {
    // The worker says what it reads before it takes the next request, so before it answers this one.
    await this.refreshInfo()
    while (this.background.waiting.length && !this.failure) {
      await new Promise<void>((resolve) => {
        const stop = this.onResources(() => {
          stop()
          resolve()
        })
      })
    }
    return this.background.failed
  }

  /** Brings `info` up to date after changes it does not follow (an `invoke` that edits, such as a merge of the file). */
  async refreshInfo() {
    this.info = (await this.call({ method: 'info' })) as KitEngineInfo
    return this.info
  }

  /**
   * Calls one of the kit module's own document methods beyond the shared contract, for example
   * Photo's `selectionOutline`. Typed-array results arrive as that array. Changes made this way
   * are not reflected in `info`; use `execute` for edits.
   */
  async invoke<T = unknown>(name: string, ...args: unknown[]) {
    return (await this.call({ method: 'invoke', name, args })) as T
  }

  /**
   * Calls one of the engine's tool methods and returns its parsed answer. `info` is brought up
   * to date when the call changed the document, or always when `settled` (the end of a gesture,
   * which may change only the selection); mid-drag calls skip that, since `inspect()` costs.
   * `quiet`: while the answer is a gesture's (busy, not settled), `inspect()` is not read again at
   * all: `info` follows the revision, size and saved state, and keeps its last `inspected` until
   * the settled call that ends the gesture reads it once.
   */
  async tool<T = unknown>(name: KitToolMethod, args: unknown[] = [], settled = false, quiet = false) {
    const { value, info } = (await this.call({ method: 'tool', name, args, settled, ...(quiet ? { quiet } : {}) })) as { value: T; info: KitEngineInfo | null }
    if (info) this.info = info
    return { value, changed: info != null }
  }

  dispose() {
    this.worker.terminate()
    this.fail(new Error('the document was closed'))
  }
}
