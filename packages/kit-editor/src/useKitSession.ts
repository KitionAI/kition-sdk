/**
 * An embedded kit editor's document session: the document opened through the host
 * (`useKitDocument` over `host/read` and `host/write`), the host told of every change
 * (`document/changed`) and of the open (`ui/initialize`), and the Kit AI bridge (`ai/*`) served
 * from the live engine, so an agent's edits repaint here and join the undo history.
 */
import { withheldCommand } from './display'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { markEncrypted } from './assets'
import { DATA_CONFLICT_CAPABILITY, isArrayBuffer, HOST_ORIGIN_LABEL, INVALID_PARAMS_REASON, KitRpcError, LEASE_HELD_REASON, ORIGIN_LABEL, OUTPUT_CHUNK_BYTES, PASSWORD_REQUIRED_REASON, type AiRunParams, type DocumentChangeBy, type KitLease, type ModelBatchResult } from '@kition/kit-ui-protocol'
import type { Origin } from '@kition/kdm'
import type { HostConnection } from './host'
import { type KitAgentState, type KitCallContext, KitEngine, type KitEngineInfo, type KitModelChanges } from './engine/kitEngine'
import type { KitCommand, KitModuleManifest } from './engine/kitModule'
import { isFileChangedError, useKitDocument, type KitDocumentOptions, type KitRunOptions } from './engine/useKitDocument'
import type { RasterRect } from './engine/rasterViewport'
import { agentCommands, notAllowed, refusedStep, uiState } from './uiConfig'
import { READ_ONLY_REASON, commentCommands, commenterHistory, editsDocument, isReadOnlyError, refusedReadOnly } from './engine/readOnly'
import { KitModelError, type ModelErrorData } from './engine/kitModel'
import { KitCommandFailure, KitEngineRefusal, KitParamsError, KitPlanStepError, REVISION_REASON, UNSUPPORTED_REASON } from './engine/refusal'
import { KitDraft, previewPng } from './engine/kitDraft'
import type { DraftOrigin, DraftSummary } from '@kition/kit-ui-protocol'
import { useResourceNotices } from './resourceNotices'
import { useEngineStopped } from './engine/useEngineStopped'
import { kitLeases, notifyLeaseRefusal, type KitLeases, type LeaseOptions, type LeaseOutcome } from './lease'
import { KIT_UI_CATALOGS } from './editor'
import { createStrings } from './strings'
import { refusedParam } from './editorOnly'
import { withKeptAttachments, type ReadAgentAttachments } from './agentAttachments'
import { asSeconds, diagnosticsOut, holdsTime, objectsOut, opInTicks, paramsInTicks, secondsOut, timedFields, typesSet, type TimedFields } from './agentTimes'
import { answersId, BoundNames, StepNameError, STEP_NAMES_CAPABILITY, stepNames, topCreated } from './stepNames'

/** Each command's menu path, by command id. */
type MenuMap = ReadonlyMap<string, readonly string[]>
/** The catalog's commands, by id. */
type CommandMap = ReadonlyMap<string, KitCommand>

/**
 * The error a command refused because the document is read-only answers with. `step` names the
 * `ai/run` step; `because`, the refusal it passes on (the engine worker's, as "… is not allowed:
 * <why>"), gives the reason, else the reason is that the document is read-only.
 */
export function readOnlyRefusal(command: string, step?: number, because?: string) {
  const what = step == null ? `\`${command}\`` : `step ${step} (\`${command}\`)`
  const why = (because && /is not allowed: (.+)$/s.exec(because)?.[1]) || 'the document is read-only'
  return new KitRpcError(-32000, `${what} is not allowed: ${why}`, step == null ? { reason: READ_ONLY_REASON, command } : { reason: READ_ONLY_REASON, command, step })
}

/** A refused object-model batch, as the protocol answers it (`data` is `{ code, index, message }`). */
function modelRefusal(data: ModelErrorData) {
  return new KitRpcError(-32000, data.message, data)
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

/** Who made the document's last change, when it was not the person: the editor's status line says so. */
export type KitEditedBy = Exclude<DocumentChangeBy, { by: 'person' }>

/**
 * Whether an `ai/inspect` (or `ai/commands`) is the host's own read (`origin: "system"`), which answers
 * the person's editor state, rather than an agent's, which answers the kit's agent face. A malformed origin,
 * and the host's read of the agent's draft, are refused (`-32602`).
 */
function readAs(params: { origin?: unknown; draft?: boolean }): boolean {
  const { origin, draft } = params
  if (origin === undefined) return false
  if (origin !== 'system') throw new KitRpcError(-32602, `\`origin\` is "system" or absent, not ${JSON.stringify(origin)}`)
  if (draft === true) throw new KitRpcError(-32602, "the host's read (`origin: \"system\"`) reads the person's document, not the agent's draft")
  return true
}

/** The commands of `open` whose parameters or answer hold times, as an agent is offered them (its face). */
const timedCatalogues = new WeakMap<KitEngine, Promise<Map<string, KitCommand>>>()
function timedCommands(open: KitEngine, catalogue: () => Promise<KitCommand[]>): Promise<Map<string, KitCommand>> {
  let known = timedCatalogues.get(open)
  if (!known) {
    const list = open.info.agentFace === true && typeof open.agentCommands === 'function' ? () => open.agentCommands() : catalogue
    known = Promise.resolve()
      .then(list)
      .then((commands) => new Map((commands ?? []).filter((command) => holdsTime(command.paramsSchema) || holdsTime(command.outputSchema)).map((command) => [command.id, command])))
      // An engine that cannot list its commands has no times to convert.
      .catch(() => new Map<string, KitCommand>())
    timedCatalogues.set(open, known)
  }
  return known
}

/** The fields of `open`'s object model that hold times (`model/describe`), read once. */
const timedModels = new WeakMap<KitEngine, Promise<TimedFields>>()
function timedModel(open: KitEngine, describe: () => Promise<Record<string, unknown>>): Promise<TimedFields> {
  let known = timedModels.get(open)
  if (!known) {
    known = describe().then(timedFields)
    // One that could not be read is read again by the next call.
    known.catch(() => timedModels.delete(open))
    timedModels.set(open, known)
  }
  return known
}

/**
 * A run's answer, or a failed run's `data`, with each step's result in seconds, by its command's
 * output schema: the steps that ran or stay (`completed`) and those taken back (`rolledBack`).
 */
function resultsInSeconds<T>(answer: T, timed: Map<string, KitCommand>): T {
  const told = answer as Record<string, unknown>
  const lists = ['completed', 'rolledBack'].filter((list) => Array.isArray(told[list]))
  if (!lists.length) return answer
  const inSeconds = (step: { command?: string; result?: unknown }) => {
    const schema = step?.command ? timed.get(step.command)?.outputSchema : null
    return schema && step.result !== undefined ? { ...step, result: secondsOut(schema, step.result) } : step
  }
  return { ...answer, ...Object.fromEntries(lists.map((list) => [list, (told[list] as Array<{ command?: string }>).map(inSeconds)])) }
}

/**
 * Who an `ai/run` runs as: the agent, or the host's own change with `origin:
 * "system"` and its `originLabel`. A malformed origin, and a `form` that is not a host's
 * `published`, are refused (`-32602`) before any step runs.
 */
function runAs(params: Pick<AiRunParams, 'origin' | 'originLabel' | 'form' | 'draft'>): KitEditedBy {
  const { origin, originLabel, form, draft } = params
  if (form !== undefined && (form !== 'published' || origin !== 'system')) {
    throw new KitRpcError(-32602, `\`form\` is "published", for a host's steps (\`origin: "system"\`), or absent, not ${JSON.stringify(form)}`)
  }
  if (origin === undefined) {
    if (originLabel !== undefined) throw new KitRpcError(-32602, '`originLabel` names a host feature: it needs `origin: "system"`')
    return { by: 'agent' }
  }
  if (origin !== 'system') throw new KitRpcError(-32602, `\`origin\` is "system" or absent, not ${JSON.stringify(origin)}`)
  if (draft === true) throw new KitRpcError(-32602, "a host's change (`origin: \"system\"`) is made on the document, not on the agent's draft")
  if (originLabel !== undefined && (typeof originLabel !== 'string' || !ORIGIN_LABEL.test(originLabel))) {
    throw new KitRpcError(-32602, `\`originLabel\` is 1 to 64 letters, digits, \`.\`, \`_\` or \`-\`, not ${JSON.stringify(originLabel)}`)
  }
  return { by: 'system', originLabel: originLabel ?? HOST_ORIGIN_LABEL }
}

/** An `ai/run` step's failure as the protocol answers it: a refusal keeps its reason, and the engine's refusal of the parameters its errors. */
function stepFailure(error: unknown, command: string, step: number) {
  const what = `step ${step} (\`${command}\`) failed`
  if (error instanceof KitParamsError) return new KitRpcError(-32000, `${what}: ${error.message}`, { reason: INVALID_PARAMS_REASON, command, step, errors: error.errors })
  if (error instanceof KitEngineRefusal) return new KitRpcError(-32000, `${what}: ${error.message}`, { reason: error.reason, command, step })
  if (error instanceof KitRpcError) return new KitRpcError(error.code, `${what}: ${error.message}`, error.data)
  return new Error(`${what}: ${errorText(error)}`)
}

/**
 * A premise plan's step that failed on its own, as the protocol answers it: the step's own text,
 * `step` (its index in the plan's request), its command, and what names its failure: a refusal's
 * reason with the engine's errors, a failed command's reason, or an object-model refusal's `code`
 * and `index`. A host tells it from a failure of the plan itself by `step`.
 */
export function planStepFailure(error: KitPlanStepError): KitRpcError {
  const { step, command, failure } = error
  const named = { step, ...(command === undefined ? {} : { command }) }
  if (failure instanceof KitModelError) return new KitRpcError(-32000, failure.message, { ...failure.data, ...named })
  if (failure instanceof KitParamsError) return new KitRpcError(-32000, failure.message, { reason: INVALID_PARAMS_REASON, ...named, errors: failure.errors })
  if (failure instanceof KitEngineRefusal || failure instanceof KitCommandFailure || isReadOnlyError(failure)) {
    return new KitRpcError(-32000, failure.message, { reason: failure.reason, ...named })
  }
  if (failure instanceof KitRpcError) return new KitRpcError(failure.code, failure.message, { ...(typeof failure.data === 'object' ? failure.data : {}), ...named })
  return new KitRpcError(-32000, errorText(failure), named)
}

/** One step an `ai/run` ran: its command, whether it changed the document, and its result; a named step's `as` and the `id` it stands for. */
type RunStep = { command: string; changed: boolean; result: unknown; as?: string; id?: unknown }

/** A run's step names refused, or a name that stands for no object, as the protocol answers it (`invalid-params` at the step). */
function nameRefusal(error: StepNameError, command: string) {
  return new KitRpcError(-32000, error.message, { reason: INVALID_PARAMS_REASON, command, step: error.step })
}

/** A step's entry with the name it was given (`as`), when it has one, and the id that name stands for, when it stands for one object. */
function namedEntry(entry: RunStep, name: string | null, bound: BoundNames): RunStep {
  if (name === null) return entry
  const id = bound.id(name)
  return { ...entry, as: name, ...(id !== undefined ? { id } : {}) }
}

/**
 * The objects a named step created (what changed since `since`, read only when its result names
 * no id), on an engine that says what changed; null when it cannot say.
 */
async function namedCreated(engine: KitEngine, since: string | null, result: unknown): Promise<unknown[] | null> {
  if (since === null || answersId(result)) return null
  try {
    const answer = await engine.modelChanges(since)
    return answer.changes ? topCreated(answer.changes) : null
  } catch {
    return null
  }
}

/** The KDM state version before a named step, to read what it created; null for a step without a name or an engine that does not say what changed. */
async function namedSince(engine: KitEngine, name: string | null): Promise<string | null> {
  if (name === null || engine.info.changes !== true) return null
  try {
    return await engine.modelVersion()
  } catch {
    return null
  }
}

/** How long an agent's run under way holds the document's own saves (autosave): one that hangs keeps none from the file for good. */
export const AUTOSAVE_HOLD_MS = 120_000

/** The commands that take back or bring back edits: a run that ran one is not undone by counting steps. */
const UNDO_OR_REDO = new Set(['edit.undo', 'edit.redo'])

/** The agent's undo (KitModel M12a): takes back the agents' last step, never the person's. */
const AGENT_UNDO = { scope: 'agent' }

/** Whether a change set holds no change; null for an answer that is no change set this reads (its members are lists and maps). */
function holdsNothing({ changes }: KitModelChanges): boolean | null {
  const members = Object.values(changes ?? {}) as unknown[]
  if (!members.length || members.some((member) => !member || typeof member !== 'object')) return null
  return members.every((member) => Object.keys(member as object).length === 0)
}

/** The error a step with a `context` answers on an engine that keeps no editor state of the agent's own. */
function noAgentState(command: string, step: number) {
  return new KitRpcError(
    -32000,
    `step ${step} (\`${command}\`) cannot run in a call context: this kit's engine keeps no editor state of the agent's own, so its \`on\`, \`part\` and \`time\` cannot be set without moving the person's`,
    { reason: UNSUPPORTED_REASON, command, step },
  )
}

/** Commands whose id, title, or parameter notes hold every keyword, as Kition's runtime matches them; with their `keys`, when asked. */
function matching(commands: readonly KitCommand[], query: string, keys = false) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  return commands
    .filter((command) => {
      const haystack = `${command.id} ${command.title} ${command.description ?? ''} ${command.params ?? ''}`.toLowerCase()
      return terms.every((term) => haystack.includes(term))
    })
    .map((command) => ({
      id: command.id,
      title: command.title,
      description: command.description,
      enabled: command.enabled,
      mutates: command.mutates,
      schema: command.paramsSchema ?? command.schema ?? null,
      // The keys that run it, which only the person has (the host's own list).
      ...(keys ? { shortcut: command.shortcut, ...(command.moreShortcuts?.length ? { moreShortcuts: command.moreShortcuts } : {}) } : {}),
    }))
}


/**
 * Opens the host's document in `manifest`'s engine. `describe` turns `inspect()` into what the
 * editor shows. Answers the host's `ui/initialize` once open, and serves `ai/*`.
 */
/** A kit's own choices for its session. */
export type KitSessionOptions = {
  /** Reposition page-owned held ranges and in-place edit overlays after remote structural edits. */
  remoteAxisMoves?: KitDocumentOptions['remoteAxisMoves']
  /**
   * An `ai/run` step that moves neither the engine's revision nor its `inspect()` (an agent
   * selecting) refreshes the editor without repainting the canvas (`KitRunOptions.skipUnchangedPaint`).
   * Off by default: a kit opts in when its engine paints nothing that neither of them shows.
   */
  agentSkipsUnchangedPaint?: boolean
  /**
   * The lease (Kit UI protocol section 7b) an `ai/run` step on the live document must hold, for a
   * kit some of whose commands need one (a PDF's full rewrite takes the whole document, `*`):
   * asked before each step with its command and params, answering the scope, or `null` or `''`
   * for none (a kit with an engine extra such as `leaseScope` asks its engine). The session takes
   * the lease through the host before the step and releases it when the step ends. A step whose
   * lease another session holds is not run: `ai/run` fails at it with reason `held` and the
   * person sees a notice; with a kit that asks, a step that edits without a lease of its own is
   * refused the same way while another session holds the whole document (`*`). Not asked when
   * the host serves no leases (nobody to coordinate with) or for the agent's draft, which is
   * never shared until the person merges it. An error asking counts as the whole document (`*`)
   * for a step that edits, and as none for one that does not.
   */
  agentLeaseScope?: (command: string, params: Record<string, unknown>, engine: KitEngine) => string | null | Promise<string | null>
  /**
   * The leases an agent's object operation in a batch (`create`, `set`, `delete`, `raw` and every
   * other `op` but `command`) must hold on the live document, for a kit that can name them: the
   * scopes, as the kit names them for a person's edit, of every object the operation changes,
   * creates in, moves or deletes with what is under it. `op` is the operation as the agent sent it,
   * so its `target` may name an object an earlier operation creates (`$name`). Without this option,
   * and whenever it answers `null` or no scope or throws, the batch takes the whole document (`*`):
   * more than it needs, never less. Not asked when the host serves no leases or for the draft.
   */
  agentObjectScopes?: (op: Record<string, unknown>, engine: KitEngine) => readonly string[] | null | Promise<readonly string[] | null>
  /**
   * Reads the attachments an agent's command brings (its bytes, decoded), for a kit with such a
   * command. The session has the host keep them (`asset.put`) and runs the command with the params
   * the kit makes from their references; through a host that offers not both `asset.put` and
   * `asset.get` the command is refused (`unsupported`) and nothing is added (kit-assets K4). Asked
   * for each agent command, in a run, a batch and a premise plan, on the document and the draft
   * alike; never for the person's commands or the host's own changes.
   */
  agentAttachments?: ReadAgentAttachments
  /** One renewal's length for an agent step's lease (milliseconds, `host/leaseAcquire`'s `ttl`); the host's own by default. */
  agentLeaseTtl?: number
  /**
   * Takes a change of the file on disk into the open document while it has no unsaved edits
   * (`KitDocumentOptions.followFile`); without it, or when it answers `false`, the document reopens.
   */
  followFile?: KitDocumentOptions['followFile']
  /** The person's view state kept with the host after each unencrypted save (`KitDocumentOptions.viewState`, capability `view-state`). */
  viewState?: KitDocumentOptions['viewState']
  /**
   * While an engine tool's gesture runs (a drag's moves), the engine's `inspect()` is not read
   * again for each step, only once at the release (`KitDocumentOptions.quietGestures`): for a kit
   * whose panels do not follow a drag through the editor's state. Off by default.
   */
  quietGestures?: boolean
  /**
   * The person merged the agent's draft (`draft/merge`, section 7d): it is in the document as
   * one step of the person's Undo (KitModel 1.1 M12a). A kit that keeps its own undo history
   * records the step here. Called once the merge took changes in, before the host's answer.
   */
  draftMerged?: (merged: { summary: DraftSummary }) => void
}

/** The error an `ai/run` step answers when another session holds the lease it needs (`data.reason` `held`). */
export function leaseHeldRefusal(command: string, step: number, scope: string, holder: KitLease['holder'] | null) {
  const who = holder?.name || 'another session'
  return new KitRpcError(-32000, `step ${step} (\`${command}\`) is not allowed: ${who} holds the lease on \`${scope}\``, { reason: LEASE_HELD_REASON, command, step, scope, ...(holder ? { holder } : {}) })
}

/**
 * Runs one agent step under the lease `scope` needs (none when empty): a lease another session
 * holds refuses it before anything runs (`refuse` answers the error to throw), and the step's own
 * lease is released when it ends, however it ends. Without a scope, a step that edits is refused
 * while another session holds the whole document.
 */
export async function withAgentLease<T>(leases: KitLeases, scope: string, mutates: boolean, options: LeaseOptions | number | undefined, step: () => Promise<T>, refuse: (scope: string, holder: KitLease['holder'] | null) => Error): Promise<T> {
  if (!scope) {
    const whole = mutates ? leases.list().find((lease) => !lease.holder.self && lease.scope === '*') : undefined
    if (whole) throw refuse('*', whole.holder)
    return step()
  }
  const outcome = await leases.acquire(scope, options)
  if (!outcome.granted) {
    // Narrowed by hand: kits may build this source with strict mode off, where `granted` does not narrow.
    const refused = outcome as Extract<LeaseOutcome, { granted: false }>
    if (refused.reason === 'read-only') throw new KitRpcError(-32000, 'The host refused the lease as read-only', { reason: READ_ONLY_REASON })
    throw refuse(scope, refused.holder)
  }
  try {
    return await step()
  } finally {
    // `lease` is null when nobody was there to coordinate with: nothing to let go.
    if (outcome.lease) await leases.release(scope)
  }
}

export function useKitSession<T>(host: HostConnection, manifest: KitModuleManifest, describe: (info: KitEngineInfo) => T, options: KitSessionOptions = {}) {
  const path = host.init.document.path
  const readOnly = host.readOnly === true
  // A commenter (`document.comments.canComment` on a read-only document) runs the kit's comment commands.
  const canComment = readOnly && host.init.document.comments?.canComment === true
  const commentList = manifest.commentCommands
  const declaredComments = useMemo(() => commentCommands(commentList, true), [commentList])
  const session = useKitDocument(host.files, manifest, path, true, describe, { readOnly, canComment, commentName: host.init.document.comments?.name, followFile: options.followFile, viewState: options.viewState, quietGestures: options.quietGestures, remoteAxisMoves: options.remoteAxisMoves })
  const { doc, failure, passwordAsked } = session
  // A commenter's comments are kept beside the file, and nothing is beside an encrypted one (document data D21).
  const commenting = canComment && doc?.info.encrypted !== true
  const comments = useMemo(() => commenting ? declaredComments : new Set<string>(), [commenting, declaredComments])
  // The host hears of the engine's changes, keyed on its revision and saved state, not on the
  // editor's own refreshes (a view-only command refreshes the editor without changing the document).
  const revision = doc?.info.revision ?? null
  const latest = useRef(session)
  latest.current = session
  /** Whether the document has edits its file does not, the write under way included (`overtaken`). */
  const unsavedIn = useCallback((open: KitEngine) => open.info.dirty || latest.current.overtaken?.() === true, [])
  const dirty = (doc ? unsavedIn(doc) : false) || session.held === true || session.dataUnkept === true

  /**
   * Each command's menu path, for configuration by menu (`menu:Filter`): loaded once per open
   * document. Every caller waits on the same `commands()` call, so runs waiting for it continue in
   * the order they were made.
   */
  const menus = useRef<{ doc: KitEngine | null; map: MenuMap | null; commands: CommandMap | null; loading: Promise<MenuMap> | null }>({ doc: null, map: null, commands: null, loading: null })
  const menusFor = useCallback((open: KitEngine) => {
    const held = menus.current
    if (held.doc === open && held.loading) return held.loading
    const loading = open.commands().then((list) => {
      const map: MenuMap = new Map(list.map((command) => [command.id, command.menu]))
      if (menus.current.loading === loading) menus.current = { doc: open, map, commands: new Map(list.map((command) => [command.id, command])), loading }
      return map
    })
    // A failed load is not kept: the next caller tries again.
    loading.catch(() => {
      if (menus.current.loading === loading) menus.current = { doc: null, map: null, commands: null, loading: null }
    })
    menus.current = { doc: open, map: null, commands: null, loading }
    return loading
  }, [])
  useEffect(() => {
    if (doc) menusFor(doc).catch(() => undefined)
  }, [doc, menusFor])

  /**
   * Whether the read-only rules refuse `command` (only asked once the catalog is loaded): an edit
   * that is not one of a commenter's comment commands.
   */
  const edits = useCallback(
    (command: string, params?: Record<string, unknown>) => {
      const known = menus.current.commands?.get(command)
      return refusedReadOnly(known ?? { id: command }, comments, params ?? {})
    },
    [comments],
  )

  /**
   * Runs a command unless the host's configuration refuses it (UI-C2), or the document is
   * read-only and the command edits (reason `read-only`; the engine worker refuses it too, and
   * whatever edit gets past these rules). Every command a kit runs through the session comes here
   * (menus, buttons, shortcuts, canvas tools, and `ai/run`), so the host's configuration is
   * enforced here; engine tool calls (`session.tool`) and read-only queries do not run commands
   * and are not gated here.
   */
  const run = useCallback(
    async (command: string, params: Record<string, unknown> = {}, damage: RasterRect | null = null, options: KitRunOptions = {}) => {
      const open = latest.current.doc
      // Before the editor sees the document, nothing runs (fail closed).
      if (!open) return null
      const held = menus.current
      // Once the menu map is loaded the check is synchronous, so the engine gets the command in
      // the same tick. Before that the run waits for the map; if loading it fails, the run
      // rejects: a command whose menus are unknown is not run (fail closed).
      const map = held.doc === open && held.map ? held.map : await menusFor(open)
      if (uiState(host.ui.get(), `command:${command}`, map.get(command) ?? []).denied) throw notAllowed(command)
      if (readOnly && edits(command, params)) throw readOnlyRefusal(command)
      try {
        return await session.run(command, params, damage, options)
      } catch (error) {
        // The worker's reason goes with it (a comment command that changed more than comments).
        if (isReadOnlyError(error)) throw readOnlyRefusal(command, undefined, error.message)
        throw error
      }
    },
    [edits, host, menusFor, readOnly, session.run],
  )
  const skipUnchanged = options.agentSkipsUnchangedPaint === true
  const latestOptions = useRef(options)
  latestOptions.current = options
  const strings = useMemo(() => createStrings(KIT_UI_CATALOGS, host.init.locale), [host])
  useResourceNotices(doc instanceof KitEngine ? doc : null, strings)
  const stopped = useEngineStopped(doc instanceof KitEngine ? doc : null)
  // A kit that leases agent steps hears the document's leases from the start, so a step knows
  // who holds what before its first acquire.
  const leasesAgent = options.agentLeaseScope != null
  useEffect(() => {
    if (leasesAgent) kitLeases(host)
  }, [host, leasesAgent])
  /** The agent runs on the live document and its own saves, one at a time: the last one queued. */
  const agentRuns = useRef<Promise<void>>(Promise.resolve())
  /** When the one under way began; `null` when none is. */
  const runBegan = useRef<number | null>(null)
  /** Runs one agent run on the live document at a time, so a run's rollback never meets another's steps. */
  const oneAgentRun = useCallback(<R,>(call: () => Promise<R>): Promise<R> => {
    const next = agentRuns.current.then(() => {
      runBegan.current = Date.now()
      return call()
    })
    const ended = () => void (runBegan.current = null)
    agentRuns.current = next.then(ended, ended)
    return next
  }, [])
  /** The saves nobody asked for, one write at a time: the last one queued. */
  const autosaves = useRef<Promise<unknown>>(Promise.resolve())
  /** Saves what is still unsaved once such a save under way is done; `began` hears that it looks now. */
  const saveUnsaved = useCallback((began?: () => void): Promise<boolean> => {
    const next = autosaves.current.then(async () => {
      began?.()
      const open = latest.current.doc
      return open && unsavedIn(open) ? latest.current.save({ auto: true }) : latest.current.dataUnkept !== true
    })
    autosaves.current = next.catch(() => undefined)
    return next
  }, [unsavedIn])
  /** The one that waits to begin, for all who ask until it does. */
  const waitingSave = useRef<Promise<boolean> | null>(null)
  /**
   * The document's save. One nobody asked for (`auto`) takes its turn among the agent's runs, so the
   * file never holds part of a run that is taken back after: it saves what is there once the run
   * ended, when an edit is still unsaved. A run under way for `AUTOSAVE_HOLD_MS` holds it no more:
   * it saves what is there, and again in its turn when that left an edit unsaved. One of them waits
   * and one writes, however often they are asked for. A save the person asked for waits for no run.
   */
  const save = useCallback<typeof session.save>(async (options) => {
    if (!options?.auto) return latest.current.save(options)
    if (waitingSave.current) return waitingSave.current
    const waiting: Promise<boolean> = new Promise((resolve, reject) => {
      const unsaved = () => saveUnsaved(() => void (waitingSave.current === waiting && (waitingSave.current = null)))
      let timer: ReturnType<typeof setTimeout> | undefined
      const wait = () => {
        const left = (runBegan.current ?? Date.now()) + AUTOSAVE_HOLD_MS - Date.now()
        if (left > 0) timer = setTimeout(wait, left)
        else unsaved().then(resolve, reject)
      }
      oneAgentRun(() => {
        clearTimeout(timer)
        return unsaved()
      }).then(resolve, reject)
      wait()
    })
    waitingSave.current = waiting
    return waiting
  }, [oneAgentRun, saveUnsaved])
  /** Who the command of an `ai/run`, or the draft merge, under way runs as; null while a run only prepares, waits or saves. */
  const running = useRef<KitEditedBy | null>(null)
  /** Who made the change that left the document at `revision`, until the person edits again. */
  const lastEdit = useRef<{ edit: KitEditedBy; revision: number } | null>(null)
  const [editedBy, setEditedBy] = useState<KitEditedBy | null>(null)
  /** The agent or the host made the change that left the document at the engine's revision now. */
  const edited = useCallback((edit: KitEditedBy, revision: number) => {
    lastEdit.current = { edit, revision }
    setEditedBy(edit)
  }, [])
  /**
   * Runs one command of a run as `by` (null: it only reads): what changes while it runs is `by`'s,
   * told later by the revision it leaves, and nothing before it or after it.
   */
  const runningAs = useCallback(async <R,>(by: KitEditedBy | null, open: KitEngine, command: () => Promise<R>): Promise<R> => {
    const before = open.info.revision
    running.current = by
    try {
      return await command()
    } finally {
      if (by && open.info.revision !== before) lastEdit.current = { edit: by, revision: open.info.revision }
      running.current = null
    }
  }, [])
  const answered = useRef(false)
  /** The KDM state version the host last heard of, per open document. */
  const heardVersion = useRef<{ doc: KitEngine | null; version: string | null }>({ doc: null, version: null })

  /**
   * The agent's draft (protocol section 7d): a second engine on a fork of this document, made on
   * the first `ai/run` with `draft: true`, gone with the document.
   */
  const draftRef = useRef<KitDraft | null>(null)
  draftRef.current ??= new KitDraft({
    open: () => latest.current.draft.open(),
    merge: (changes, blobs, origin) => latest.current.draft.merge(changes, blobs, origin),
    compare: (changes) => latest.current.draft.compare(changes),
    mergedPreview: (changes, blobs, maxSize) => latest.current.draft.mergedPreview(changes, blobs, maxSize),
    preview: async (maxSize) => {
      const open = latest.current.doc
      return open ? previewPng(open, maxSize).catch(() => null) : null
    },
    changed: (info) => host.peer.notify('draft/changed', info),
  })
  useEffect(() => {
    const draft = draftRef.current!
    draft.attach()
    return () => draft.dispose()
  }, [])

  // The host waits for the person as the kit does: it shows the frame, which asks for the password.
  useEffect(() => {
    if (passwordAsked && !answered.current) host.peer.notify('document/passwordRequired', {})
  }, [host, passwordAsked])
  const encrypted = doc?.info.encrypted === true
  useLayoutEffect(() => markEncrypted(host, encrypted), [encrypted, host])
  /** The person gives no password: a document that is not open yet closes, where the host can close it. */
  const cancelPassword = useCallback((why: string) => {
    if (!latest.current.doc) {
      if (host.hasService('editor.close')) void host.service('editor.close', {}).catch(() => undefined)
      if (!answered.current) {
        answered.current = true
        host.failed(new KitRpcError(-32000, why, { reason: PASSWORD_REQUIRED_REASON }))
      }
    }
    latest.current.cancelPassword(why)
  }, [host])

  // The host's `ui/initialize` is answered when the document is open, or fails with why not.
  useEffect(() => {
    if (answered.current) return
    if (doc) {
      answered.current = true
      // Of an encrypted document nothing leaves for the host to keep: no draft, no live editing (document data D21).
      const kept = host.kdmState && !doc.info.encrypted
      // The kit answers the object model when its engine can (`engine/kitModel.ts`).
      // `draft-model`: object-model batches also run on the agent's draft (section 7d).
      // `check`: `document/check` answers the engine's diagnostics (none from an engine without them).
      // `context`: agent steps run in an editor state of the agent's own, with their call context.
      // `changes`: the KDM state's version and what changed since one (`ai/version`, `ai/changes`).
      host.opened([
        ...(kept && doc.info.touchedObjects ? ['touched-objects'] : []),
        // `data-conflict`: a refused document-data commit is told and resolved here
        // (`useKitDocument`'s `dataChanged`, the editor's conflict notice), so the host adds none.
        ...(host.kdmState ? [DATA_CONFLICT_CAPABILITY] : []),
        ...(kept && host.init.capabilities.includes('live-editing') && doc.info.liveEditing ? ['live-editing'] : []),
        ...(doc.info.model ? ['model', ...(doc.info.encrypted ? [] : ['draft', 'draft-model']), 'check'] : ['check']),
        ...(doc.info.context ? ['context'] : []),
        ...(doc.info.changes ? ['changes'] : []),
        ...(doc.info.premises ? ['premises'] : []),
        // `outputs`: `ai/takeOutput` hands over the files a step answered under `outputs`.
        ...(doc.info.outputs ? ['outputs'] : []),
        // `step-names`: an agent's `ai/run` honours a step's `as` and a later step's `$name`.
        STEP_NAMES_CAPABILITY,
      ])
    } else if (failure) {
      answered.current = true
      host.failed(new Error(failure))
    }
  }, [doc, failure, host])

  // Every change goes to the host: the tab's unsaved mark, and the agent's `kit.changed`.
  useEffect(() => {
    if (!doc) return
    const by: DocumentChangeBy = running.current ?? (lastEdit.current?.revision === doc.info.revision ? lastEdit.current.edit : { by: 'person' })
    if (by.by === 'person' && lastEdit.current) {
      lastEdit.current = null
      setEditedBy(null)
    }
    host.changed({ dirty, revision: doc.info.revision, title: host.init.document.name, ...by })
  }, [doc, host, revision, dirty])

  // A newer kit edited the document (protocol section 7f, KitModel rule M5a): the engine
  // reads its schema versions when the document opens and after imports, and the host hears once
  // of each newer one, to tell the person and offer the update (it never blocks editing).
  const schemaReads = doc?.info.schema?.reads ?? null
  const newestAuthor = doc?.info.schema?.newestAuthor ?? null
  const toldSchema = useRef<string | null>(null)
  useEffect(() => {
    if (schemaReads === null || newestAuthor === null || newestAuthor <= schemaReads) return
    const key = `${schemaReads}:${newestAuthor}`
    if (toldSchema.current === key) return
    toldSchema.current = key
    host.peer.notify('document/schema', { reads: schemaReads, newestAuthor })
  }, [host, newestAuthor, schemaReads])

  const screenVersion = doc?.info.kdmState?.join(',')

  // The KDM state's version after every edit that moved it (capability `kdm-state`); a document just
  // opened starts from the version it opened with.
  useEffect(() => {
    if (!host.kdmState || !doc || doc.info.encrypted) return
    const bytes = doc.info.kdmState ?? null
    const version = bytes ? bytes.join(',') : null
    const heard = heardVersion.current
    heardVersion.current = { doc, version }
    if (heard.doc !== doc || !bytes || version === heard.version) return
    host.peer.notify('kdmState/changed', { version: bytes.slice().buffer })
  }, [doc, host, revision, screenVersion])

  useEffect(() => {
    const { peer } = host
    peer.handle('document/state', () => {
      const open = latest.current.doc
      return { dirty: (open ? unsavedIn(open) : false) || latest.current.held === true || latest.current.dataUnkept === true, revision: open?.info.revision ?? 0, title: host.init.document.name }
    })
    peer.handle('document/save', async () => {
      // Of a commenter's document, the comments a write did not keep are all there is to save.
      if (readOnly && latest.current.dataUnkept !== true) throw new KitRpcError(-32000, 'the document is read-only', { reason: READ_ONLY_REASON })
      // It writes in any case: the host's Save As asks for a save too, and gives the bytes another place.
      const kept = (await latest.current.save({ always: true })) !== false
      if (readOnly) return { saved: kept, version: null }
      const open = latest.current.doc
      return { saved: kept && open !== null && !unsavedIn(open) && latest.current.held !== true, version: null }
    })
    const opened = () => {
      const open = latest.current.doc
      if (!open) throw new Error('the document is still opening')
      return open
    }
    const draft = draftRef.current!
    /** An agent's writes on the draft's engine for a call with `draft: true`, whole before the next call on it (`KitDraft.work`); a read-only document has none. */
    const onDraftEngine = <R,>(create: boolean, call: (engine: KitEngine) => Promise<R>) => {
      if (readOnly) throw new KitRpcError(-32000, 'a draft is not allowed: the document is read-only', { reason: READ_ONLY_REASON })
      return draft.work(create, call)
    }
    /** The draft's engine for an `ai/*` read with `draft: true`. */
    const draftEngine = (create: boolean) => onDraftEngine(create, async (engine) => engine)
    /** The person's catalogue as the menus hold it (loaded once per engine). */
    const personCatalogue = async () => {
      await menusFor(opened())
      return [...(menus.current.commands?.values() ?? [])]
    }
    /**
     * An agent's step: the agent's origin, so the kit runs it in its agent face (`executeAs`), on the document or the draft alike.
     * Its principal is the person the agent acts for (KHP A11), never the author of what it writes: a comment's is
     * `agent:<id>` (`kition_kit::comments::author_of`, KitCommon CM-C5).
     */
    const agentOrigin = (): Origin => ({ kind: 'agent', principal: host.init.document.comments?.me ?? 'agent', label: 'ai/run' })
    peer.handle('ai/inspect', async (params) => {
      const isDraft = params?.draft === true
      // The host's own read (`origin: "system"`, a host feature or a test setting a scene up)
      // reads the person's editor state; an agent's reads the kit's agent face.
      const hostRead = readAs(params)
      const open = isDraft ? await draftEngine(false) : opened()
      const { width, height, dirty, canUndo, canRedo, inspected } = open.info
      // The engine's own line, as its headless executable gives it for the closed file.
      const said = open.info.summary === true ? await open.summary() : null
      const summary = `${said ?? `${width} × ${height}`}${isDraft ? ', draft' : dirty ? ', unsaved' : ''}`
      // The kit's agent face (`agentInspect`) when it has one: what its headless executable serves.
      const at = params.context
        ? await open.inspectAt(params.context, params.part, !hostRead)
        : { details: !hostRead && open.info.agentFace === true ? await open.agentInspect() : inspected }
      // An agent that speaks seconds (`times: "seconds"`) reads the details' times in seconds (kit.json `agent.details`).
      if (!hostRead && params.times === 'seconds' && host.agentDetails && at.details != null) at.details = secondsOut(host.agentDetails, at.details) as Record<string, unknown>
      // What the document stores and its schema does not allow (A21a): the details show such a value as the kit read it.
      const diagnostics = !hostRead && open.info.invalidValues === true ? await open.invalidValues() : []
      return open.agentReply({
        path, kit: manifest.kitId, revision: open.info.revision, summary, dirty: isDraft ? false : dirty, canUndo, canRedo, ...at,
        ...(diagnostics.length ? { diagnostics } : {}),
        ...(isDraft ? { draft: draft.info() } : {}),
      })
    })
    peer.handle('document/check', async (params) => {
      // The host's own check (`origin: "system"`) is the person's; an agent's is in its face (`agentCheck`).
      const hostRead = readAs(params ?? {})
      const open = params?.draft === true ? await draftEngine(false) : opened()
      const diagnostics = await open.check(!hostRead)
      // An agent that speaks seconds (`times: "seconds"`) reads a diagnostic's time in seconds.
      if (hostRead || params?.times !== 'seconds') return open.agentReply({ diagnostics })
      const timed = await timedCommands(opened(), personCatalogue)
      return open.agentReply({ diagnostics: diagnosticsOut(diagnostics, (command) => timed.get(command)?.paramsSchema) })
    })
    peer.handle('ai/commands', async (params) => {
      // The host's own list (`origin: "system"`) is the person's, with the keys that run each
      // command; an agent's has the commands in its forms (`agentCommands`) when the kit has an agent face.
      const hostRead = readAs(params)
      const open = opened()
      const listed = agentCommands(host.ui.get(), !hostRead && open.info.agentFace === true ? await open.agentCommands() : await open.commands())
      // A read-only document lists its editing commands as not enabled.
      const found = matching(readOnly ? listed.map((command) => (refusedReadOnly(command, comments) ? { ...command, enabled: false } : command)) : listed, params.query, hostRead)
      // An agent that speaks seconds (`times: "seconds"`) is shown each time as it writes and reads it.
      return !hostRead && params.times === 'seconds' ? found.map((command) => ({ ...command, schema: asSeconds(command.schema) })) : found
    })
    /** The outputs (E16) the agent's last run on an engine answered: the next run drops them. */
    const untaken = new WeakMap<KitEngine, string[]>()
    const dropOutputs = async (engine: KitEngine) => {
      const ids = untaken.get(engine) ?? []
      untaken.delete(engine)
      for (const id of ids) await engine.takeOutput(id).catch(() => undefined)
    }
    const noteOutputs = (engine: KitEngine, result: unknown) => {
      const outputs = (result as { outputs?: unknown } | null)?.outputs
      if (!Array.isArray(outputs)) return
      untaken.set(engine, [...(untaken.get(engine) ?? []), ...outputs.flatMap((output: { id?: unknown } | null) => (typeof output?.id === 'string' ? [output.id] : []))])
    }
    peer.handle('ai/takeOutput', async ({ output, max, draft: onDraft }) => {
      const engine = onDraft === true ? await draftEngine(false) : opened()
      // Only what an agent's run made: a file the person is exporting is not the agent's to take.
      if (!untaken.get(engine)?.includes(output)) throw new KitRpcError(-32000, `there is no output ${output}`, { reason: INVALID_PARAMS_REASON })
      const chunk = await engine.takeOutput(output, Math.min(OUTPUT_CHUNK_BYTES, Math.max(1, max ?? OUTPUT_CHUNK_BYTES)))
      return { bytes: chunk.buffer as ArrayBuffer }
    })
    peer.handle('ai/run', async (params) => {
      const { steps, save, draft: onDraft } = params
      const by = runAs(params)
      const open = opened()
      const map = await menusFor(open)
      // A parameter the kit keeps for a person (`agent.editorOnly` `<command>#<parameter>`): an
      // agent's step that gives one is refused before anything runs, as Kition's agent tools refuse it.
      // A host's steps in the form the tools list have it no more than an agent's.
      const published = params.form === 'published'
      const kept = by.by === 'agent' || published ? refusedParam(host.editorOnly, steps) : null
      if (kept) throw new KitRpcError(-32000, kept.message, { reason: INVALID_PARAMS_REASON, command: kept.command, step: kept.step })
      const refused = refusedStep(host.ui.get(), steps, (id) => map.get(id) ?? [])
      if (refused >= 0) throw notAllowed(steps[refused].command, refused)
      const editing = readOnly ? steps.findIndex((step) => edits(step.command, step.params)) : -1
      if (editing >= 0) throw readOnlyRefusal(steps[editing].command, editing)
      // The steps' names (`as`, and `$name` in a later step), checked before anything runs.
      let names: Array<string | null>
      try {
        names = stepNames(steps)
      } catch (error) {
        if (error instanceof StepNameError) throw nameRefusal(error, steps[error.step].command)
        throw error
      }
      // An agent that speaks seconds (`times: "seconds"`, as Kition's tools take them) has them
      // converted to the kit's ticks here, by the kit's schemas; Kition's tools convert before.
      const timed = by.by === 'agent' && params.times === 'seconds' ? await timedCommands(open, personCatalogue) : null
      let given = steps
      if (timed?.size) {
        given = steps.map((step, index) => {
          const schema = timed.get(step.command)?.paramsSchema
          if (!schema || !step.params) return step
          try {
            return { ...step, params: paramsInTicks(schema, step.params) }
          } catch (error) {
            throw new KitRpcError(-32000, `step ${index}: ${errorText(error)}. Nothing was run.`, { reason: INVALID_PARAMS_REASON, command: step.command, step: index })
          }
        })
      }
      const inSeconds = async <T,>(answer: Promise<T>): Promise<T> => {
        if (!timed?.size) return answer
        try {
          return resultsInSeconds(await answer, timed)
        } catch (error) {
          if (!(error instanceof KitRpcError) || !error.data || typeof error.data !== 'object') throw error
          throw new KitRpcError(error.code, error.message, resultsInSeconds(error.data, timed))
        }
      }
      // A context the engine cannot set apart from the person's state is refused, never ignored.
      const refuseContext = (engine: KitEngine) => {
        const contextless = engine.info.context === true ? -1 : given.findIndex((step) => step.context != null)
        if (contextless >= 0) throw noAgentState(given[contextless].command, contextless)
      }
      // On the draft: the live document, its undo history, and its file are left alone.
      if (onDraft === true) {
        return inSeconds(onDraftEngine(true, async (engine) => {
          refuseContext(engine)
          return runOnDraft(engine, given, agentOrigin(), names)
        }))
      }
      refuseContext(open)
      return inSeconds(oneAgentRun(() => runLive(open, given, save, by, names, published)))
    })
    /**
     * Runs `steps` on the live document as `by`. A failed run is atomic (KHP A53): the steps before
     * the failing one are undone in the agent's undo scope (`rolledBackRun`). A step another
     * session's lease refuses is the exception (section 7b): the steps before it stay.
     */
    const runLive = async (open: KitEngine, steps: AiRunParams['steps'], save: boolean, by: KitEditedBy, names: Array<string | null>, published: boolean) => {
      const completed: RunStep[] = []
      /** What each step's name (`as`) stands for once its step ran. */
      const bound = new BoundNames()
      // The steps are the agent's, for the person who started it (KitModel M12a): the person's
      // Undo keeps them, and the agent's own `edit.undo` takes back only the agent's steps. A
      // host's change is KDM's `system(label)`: a step of no history.
      const origin: Origin = by.by === 'system' ? { kind: 'system', principal: 'kdm', label: by.originLabel } : agentOrigin()
      /** The revision the agent's last step left, to tell another's edit between steps. */
      const track = { last: null as number | null, meanwhile: false }
      // The agent's own editor state through the run (C3b), on an engine that can hold one: each
      // step runs in it with its context, and the person's selection, part and time stay put.
      const own: KitAgentState | null = open.info.context === true ? { state: null } : null
      const options = (set: KitCallContext | null): KitRunOptions => ({ ...(skipUnchanged ? { skipUnchangedPaint: true } : {}), origin, ...(published ? { published: true } : {}), ...(own ? { agent: { state: own, set } } : {}) })
      /** The agent's undo or redo; of an engine without its own undo scope, only while nobody edited after `revision`. */
      const taking = (command: string) => (step: number, revision: number) =>
        leasedStep(open, command, AGENT_UNDO, step, async () => {
          await runningAs(by, open, () => run(command, AGENT_UNDO, null, { ...options(null), ...(open.info.origins === true ? {} : { revision }) }))
          return open.info.revision
        }, by)
      /** Whether the kit's catalog says the command edits nothing. */
      const reading = (command: string) => !UNDO_OR_REDO.has(command) && menus.current.commands?.get(command)?.mutates === false
      const place: RolledBackIn = {
        what: 'document',
        undo: taking('edit.undo'),
        redo: taking('edit.redo'),
        before: null,
        version: () => latest.current.model.version(),
        changes: (since) => latest.current.model.changes(since),
      }
      await dropOutputs(open)
      const begun = open.info.revision
      // Of a document that keeps its KDM state already: making one for this alone is dear.
      if (by.by === 'agent' && open.info.changes === true && open.info.kdmState) place.before = await place.version().catch(() => null)
      for (const [index, given] of steps.entries()) {
        let before = open.info.revision
        let left = before
        let reads = false
        let result: string | null
        // `$name` becomes the id an earlier step's name stands for; one that stands for none fails the step.
        let step = given
        try {
          step = bound.resolve(index, given)
        } catch (error) {
          if (!(error instanceof StepNameError)) throw error
          const failure = nameRefusal(error, given.command)
          if (by.by === 'system') throw failure
          throw await rolledBackRun(open, completed, failure, { command: given.command, step: index }, track, place)
        }
        const name = names[index] ?? null
        // A read makes no object: its name is what its own result names, never what another made meanwhile.
        const since = reading(step.command) ? null : await namedSince(open, name)
        try {
          // With the kit's consent, a step that changes neither the revision nor inspect() (the agent selecting) does not repaint.
          const runStep = async () => {
            // Read once the step's lease is held: what changed while it was asked for is not the step's.
            before = open.info.revision
            if (track.last !== null && before !== track.last) track.meanwhile = true
            // Edited since the version was asked for: it may not be the one the run began at.
            if (track.last === null && before !== begun) place.before = null
            // A read (the catalog's `mutates: false`; Undo and Redo always count as edits) that
            // changed nothing refreshes nothing: the person's selection and find matches, kept
            // per change, stay as they are.
            reads = reading(step.command)
            // What changes while it reads is somebody else's: the person's, a co-editor's.
            const answered = await runningAs(reads ? null : by, open, () => run(step.command, step.params ?? {}, null, { ...options(step.context ?? null), ...(reads ? { reads: true } : {}) }))
            // Before the step's lease is given back: what changes meanwhile is not the step's either.
            left = open.info.revision
            return answered
          }
          if (by.by === 'agent') step = { ...step, params: await keptParams(step.command, step.params, open) }
          result = await leasedStep(open, step.command, step.params ?? {}, index, runStep, by)
        } catch (error) {
          if (error instanceof KitRpcError && (error.data as { reason?: unknown } | undefined)?.reason === LEASE_HELD_REASON) throw error
          // A refusal (the configuration changed mid-run) answers as one; other RPC errors keep their code and data.
          const failure =
            error instanceof KitRpcError && (error.data as { reason?: unknown } | undefined)?.reason === 'not-allowed'
              ? notAllowed(step.command, index)
              : error instanceof KitRpcError && (error.data as { reason?: unknown } | undefined)?.reason === READ_ONLY_REASON
                ? readOnlyRefusal(step.command, index, error.message)
                : stepFailure(error, step.command, index)
          // A host's change is no undo step of anyone's: there is nothing to take it back with.
          if (by.by === 'system') throw failure
          throw await rolledBackRun(open, completed, failure, { command: step.command, step: index }, track, place)
        }
        let parsed: unknown = result
        try {
          parsed = result == null ? null : JSON.parse(result)
        } catch {
          // A plain string result stays a string.
        }
        noteOutputs(open, parsed)
        track.last = left
        const changed = left !== before && !reads
        if (!changed && left !== before) track.meanwhile = true
        bound.bind(index, step.command, name, parsed, await namedCreated(open, since, parsed))
        completed.push(namedEntry({ command: step.command, changed, result: parsed }, name, bound))
        if (parsed !== null && typeof parsed === 'object' && 'closed' in parsed && parsed.closed === true) {
          return {completed,closed:true,saved:false,notRun:steps.length-completed.length}
        }
      }
      // The run's own, unless the person edited after its last change.
      if (lastEdit.current?.edit === by && lastEdit.current.revision === open.info.revision) setEditedBy(by)
      const saveAllowed = !readOnly && !uiState(host.ui.get(), 'action:save').denied
      let kept = latest.current.dataUnkept !== true
      if (save && saveAllowed && unsavedIn(open)) {
        try {
          kept = (await saveUnsaved()) !== false
        } catch (error) {
          throw await unsavedRun(open, completed, error, track, place, by)
        }
      }
      return open.agentReply({ completed, saved: save && saveAllowed && !unsavedIn(open) && kept })
    }
    /**
     * The failure of a run whose steps all ran and whose save failed (KHP A53). When the file changed
     * elsewhere nothing was written, so the steps are rolled back as after a failing step. After any
     * other failure the file may hold them already: they stay, and the answer says so (`savedUnknown`).
     * No step failed, so none is named.
     */
    const unsavedRun = async (open: KitEngine, completed: RunStep[], error: unknown, track: { last: number | null; meanwhile: boolean }, place: RolledBackIn, by: KitEditedBy) => {
      const failure = new KitRpcError(error instanceof KitRpcError ? error.code : -32000, `the steps ran, but the document could not be saved: ${errorText(error)}`, error instanceof KitRpcError ? error.data : undefined)
      // A host's change is no undo step of anyone's: there is nothing to take it back with.
      if (isFileChangedError(error) && by.by !== 'system') return rolledBackRun(open, completed, failure, null, track, place)
      const fields = failure.data && typeof failure.data === 'object' ? failure.data : {}
      return new KitRpcError(failure.code, `${failure.message} The ${completed.length} step(s) stay in the open document, and the file may hold them or not: inspect it before going on.`, { ...fields, completed, savedUnknown: true })
    }
    /**
     * What a failed run is taken back in: the document or the agent's draft, the agent's undo and
     * redo there (for the step at `step`, over the document at `revision`; each answers the revision it left), and what tells whether it is back: the KDM state's version
     * `before` the run (null: the engine cannot say), its version now, and its changes since one.
     */
    type RolledBackIn = {
      what: 'document' | 'draft'
      undo: (step: number, revision: number) => Promise<number>
      redo: (step: number, revision: number) => Promise<number>
      before: string | null
      version: () => Promise<string>
      changes: (since: string) => Promise<KitModelChanges>
    }
    /**
     * Puts the document or the draft back after the agent's step `failed` failed (KHP A53; `null`: the steps ran and
     * the save failed): each earlier
     * step that changed it is undone in the agent's undo scope, newest first, so the person's own
     * edits stay. A kit may keep several steps as one undo step, or join a step to an earlier
     * run's: the undos stop where the document is as it was before the run, and those that did not
     * bring it there are redone. Answers the failure to throw, its `data` saying what happened: `completed` empty
     * and the steps in `rolledBack`; `editedMeanwhile` when someone else edited the document while
     * the run was under way, so it is not simply as it was; when the steps cannot all be
     * taken back, the steps that stay in `completed` and why in the message; and neither list when
     * which of them stay is not known.
     */
    const rolledBackRun = async (open: KitEngine, done: RunStep[], failure: Error, failed: { command: string; step: number } | null, track: { last: number | null; meanwhile: boolean }, { what, undo, redo, before: began, version, changes }: RolledBackIn) => {
      const fields = failure instanceof KitRpcError && failure.data && typeof failure.data === 'object' ? (failure.data as Record<string, unknown>) : {}
      const code = failure instanceof KitRpcError ? failure.code : -32000
      const answer = (sentence: string, stay: RunStep[], undone: RunStep[] | null) => {
        const data: Record<string, unknown> = { ...fields, ...failed, completed: stay, ...(undone ? { rolledBack: undone } : {}) }
        if (track.meanwhile) data.editedMeanwhile = true
        return new KitRpcError(code, `${failure.message}${sentence}`, data)
      }
      const changed = done.filter((step) => step.changed).length
      const cannot = (why: string) => answer(` The ${done.length} step(s) before it could not be rolled back (${why}): they stay in the ${what}; undo them (\`edit.undo\`) or keep them.`, done, null)
      const taken = () => answer(` The ${done.length} step(s) before it were rolled back: the ${what} is as it was before the run.`, [], done)
      const unknown = (why: string) =>
        new KitRpcError(code, `${failure.message} Whether the ${done.length} step(s) before it stay in the ${what} is not known (${why}), and an edit made before the run may be gone. Inspect the ${what} before going on.`, { ...fields, ...failed })
      /** Whether the document is as it was at the version `then`; null when that cannot be told. */
      const isAt = async (then: string | null) => (then === null ? null : changes(then).then(holdsNothing, () => null))
      if (track.last !== null && open.info.revision !== track.last) track.meanwhile = true
      if (changed === 0) return answer(done.length ? ` The ${done.length} step(s) before it were rolled back: the ${what} is as it was before the run.` : '', [], done)
      if (done.some((step) => UNDO_OR_REDO.has(step.command))) return cannot('the steps undid or redid edits themselves')
      // Without its own undo scope, the engine's undo takes back the last edit whoever made it: not once another edited.
      const mixed = () => track.meanwhile && open.info.origins !== true
      const theirs = "someone else edited the document while the run was under way, and this kit's engine cannot take back the agent's steps alone: it does not run commands as an origin"
      if (mixed()) return cannot(theirs)
      const at = failed?.step ?? done.length - 1
      /** The version the steps left: what the undos are redone to when they do not bring the document back. */
      const ran = began === null ? null : await version().catch(() => null)
      // A step may move the revision and leave no undo step behind: what is back already is not undone.
      let back = await isAt(began)
      let undone = 0
      let why = ''
      while (back !== true && undone < changed) {
        const before = open.info.revision
        if (track.last !== null && before !== track.last) track.meanwhile = true
        let left = before
        try {
          if (!mixed()) left = await undo(at, before)
        } catch (error) {
          if (error instanceof KitEngineRefusal && error.reason === REVISION_REASON) track.meanwhile = true
          else why = errorText(error)
        }
        if (mixed()) why = theirs
        if (why) break
        if (left === before) {
          why = 'the kit had nothing more to undo'
          break
        }
        undone += 1
        track.last = left
        back = await isAt(began)
      }
      if (back === true) {
        track.meanwhile = false
        return taken()
      }
      if (undone === 0) return cannot(why)
      if (back === null && what === 'draft') return unknown("this kit's engine cannot say what changed")
      if (back === false && !(track.meanwhile && what === 'document')) {
        for (let left = undone; left > 0; left -= 1) {
          const before = open.info.revision
          if ((await redo(at, before).catch(() => before)) === before) break
        }
        why ||= 'the kit undoes them together with an earlier edit'
        return (await isAt(ran)) === true ? cannot(why) : unknown(why)
      }
      if (undone < changed) {
        // The newest steps were undone: the earlier ones up to the last step still standing stay.
        let left = changed - undone
        let cut = 0
        while (left > 0) if (done[cut++].changed) left -= 1
        return answer(` Only ${undone} of the ${changed} step(s) that changed the document could be rolled back (${why}): the first ${cut} step(s) stay in the ${what}.`, done.slice(0, cut), done.slice(cut))
      }
      if (track.meanwhile) {
        return answer(
          ` The ${done.length} step(s) before it were rolled back in the agent's undo scope, but someone else edited the document while the run was under way: their edits stay, and where they changed what those steps made or changed, their change was kept (an object a step created went, with what they did to it). Inspect the document before going on.`,
          [],
          done,
        )
      }
      return taken()
    }
    /** What the engine runs for an agent's `command`: its params, their attachments kept by the host (`agentAttachments`). */
    const keptParams = (command: string, params: Record<string, unknown> | undefined, engine: KitEngine) =>
      withKeptAttachments(host, latestOptions.current.agentAttachments, command, params ?? {}, engine)
    /** A batch's operations with their commands' attachments kept by the host; one it cannot keep fails the batch at its operation. */
    const keptOps = async (ops: readonly unknown[], engine: KitEngine): Promise<unknown[]> => {
      if (!latestOptions.current.agentAttachments) return [...ops]
      const kept: unknown[] = []
      for (const [index, given] of ops.entries()) {
        const op = given as { op?: unknown; id?: unknown; params?: unknown } | null
        if (op?.op !== 'command' || typeof op.id !== 'string') {
          kept.push(given)
          continue
        }
        try {
          kept.push({ ...op, params: await keptParams(op.id, op.params as Record<string, unknown> | undefined, engine) })
        } catch (error) {
          throw new KitModelError({ code: 'command-failed', index, message: errorText(error) })
        }
      }
      return kept
    }
    /** A premise plan's request (`ops`, then `steps`) as `keptOps` and `keptParams` make it; one that fails is that step's own error. */
    const keptPlan = async (params: Record<string, unknown>, engine: KitEngine): Promise<Record<string, unknown>> => {
      const ops = Array.isArray(params?.ops) ? params.ops : null
      const steps = Array.isArray(params?.steps) ? (params.steps as Array<{ command: string; params?: Record<string, unknown> }>) : null
      const planned = { ...params }
      if (ops) {
        planned.ops = await keptOps(ops, engine).catch((error: unknown) => {
          throw error instanceof KitModelError ? new KitPlanStepError(error.data.index ?? 0, undefined, error) : error
        })
      }
      if (steps) {
        const kept: unknown[] = []
        for (const [index, step] of steps.entries()) {
          try {
            kept.push({ ...step, params: await keptParams(step.command, step.params, engine) })
          } catch (error) {
            throw new KitPlanStepError((ops?.length ?? 0) + index, step.command, error)
          }
        }
        planned.steps = kept
      }
      return planned
    }
    /** Whether the command edits, as far as the engine tells. */
    const mayEdit = (command: string) => menus.current.commands?.get(command)?.mutates ?? true
    /**
     * The lease the kit says an agent's command needs (`agentLeaseScope`); empty when none. When the kit
     * fails to say, an edit needs the whole document: more than it changes, never less. What a read-only
     * document runs (a zoom, a read of the file's properties) needs none, whatever the command's flag.
     */
    const agentScope = async (open: KitEngine, command: string, params: Record<string, unknown>): Promise<string> => {
      try {
        return (await latestOptions.current.agentLeaseScope?.(command, params, open)) || ''
      } catch {
        return editsDocument({ id: command, mutates: mayEdit(command) }, params) ? '*' : ''
      }
    }
    /** The leases an object operation of a batch needs (`agentObjectScopes`): the whole document unless the kit names them. */
    const objectScopes = async (open: KitEngine, op: Record<string, unknown>): Promise<readonly string[]> => {
      try {
        const scopes = (await latestOptions.current.agentObjectScopes?.(op, open)) ?? []
        return scopes.length && scopes.every((scope) => typeof scope === 'string' && scope !== '') ? scopes : ['*']
      } catch {
        return ['*']
      }
    }
    /**
     * Runs an agent's batch on the live document, one change, under every lease its commands and
     * its operations on objects need: all are held before it runs, and it does not run when
     * another session has one. One that needs the whole document asks for that alone.
     */
    const leasedBatch = async <R,>(open: KitEngine, ops: ReadonlyArray<Record<string, unknown>>, batch: () => Promise<R>, byAgent: boolean): Promise<R> => {
      // A kit that names no scopes for commands still takes them for the objects it writes.
      const leasing = latestOptions.current.agentLeaseScope != null || ops.some((op) => op?.op !== 'command')
      const leases = leasing ? kitLeases(host) : null
      if (!leases?.available) return batch()
      const ttl = latestOptions.current.agentLeaseTtl
      const wanted = new Map<string, number>()
      for (const [index, op] of ops.entries()) {
        const command = op?.op === 'command'
        const scopes = !command ? await objectScopes(open, op) : typeof op.id === 'string' ? [await agentScope(open, op.id, (op.params ?? {}) as Record<string, unknown>)] : ['']
        for (const scope of scopes) if (!wanted.has(scope)) wanted.set(scope, index)
      }
      const whole = wanted.get('*')
      const needed: Array<[string, number]> = whole === undefined ? [...wanted] : [['*', whole]]
      const refuse = (index: number) => (held: string, holder: KitLease['holder'] | null) => {
        if (byAgent) notifyLeaseRefusal(host, holder, 'warning', strings('agentLeaseHeld', { name: holder?.name || strings('someone') }))
        return new KitModelError({ code: 'command-failed', index, message: `operation ${index} is not allowed: ${holder?.name || 'another session'} holds the lease on \`${held}\`; nothing was run` })
      }
      // Known to be held already: refused before anything is asked for.
      for (const [scope, index] of needed) {
        const other = scope ? leases.heldByOther(scope) : null
        if (other) throw refuse(index)(other.scope, other.holder)
      }
      // From the last scope inward, so the first operation's lease is asked for first.
      const run = needed.reduceRight<() => Promise<R>>((inner, [scope, index]) => () => withAgentLease(leases, scope, true, ttl, inner, refuse(index)), batch)
      return run()
    }
    /**
     * Runs an agent step on the live document under the lease the kit says it needs
     * (`agentLeaseScope`); a step another session's lease refuses tells the person and fails.
     */
    const leasedStep = async <R,>(open: KitEngine, command: string, params: Record<string, unknown>, index: number, step: () => Promise<R>, by: KitEditedBy): Promise<R> => {
      const leases = latestOptions.current.agentLeaseScope ? kitLeases(host) : null
      if (!leases?.available) return step()
      const scope = await agentScope(open, command, params)
      // What a read-only document runs is no edit here either, whatever the command's flag.
      const mutates = mayEdit(command) && editsDocument({ id: command, mutates: true }, params)
      const ttl = latestOptions.current.agentLeaseTtl
      const comment = declaredComments.has(command) || commenterHistory(command, comments) !== null
      return withAgentLease(leases, scope, mutates, comment ? { permission: 'comment', ttl } : ttl, step, (held, holder) => {
        // The person hears of the agent's edit not made; a host's own change is the host's to report.
        if (by.by === 'agent') notifyLeaseRefusal(host, holder, 'warning', strings('agentLeaseHeld', { name: holder?.name || strings('someone') }))
        return leaseHeldRefusal(command, index, held, holder)
      })
    }
    peer.handle('ai/preview', async ({ maxSize, draft: onDraft }) => ({ png: await previewPng(onDraft === true ? await draftEngine(false) : opened(), maxSize) }))
    /** Runs the agent's steps on the draft's engine, as `ai/run` runs them on the document: whole, or taken back when one fails. */
    const runOnDraft = async (engine: KitEngine, steps: Array<{ command: string; params?: Record<string, unknown>; as?: string; context?: KitCallContext | null }>, origin: Origin, names: Array<string | null>) => {
      // The call's own editor state, as on the document: what a step selected or copied is gone after it.
      const own: KitAgentState | null = engine.info.context === true ? { state: null } : null
      const agent = (set: KitCallContext | null) => (own ? [{ state: own, set }] : [])
      const completed: RunStep[] = []
      const bound = new BoundNames()
      const track = { last: null as number | null, meanwhile: false }
      const taking = (command: string) => async () => {
        await engine.execute(command, AGENT_UNDO, origin, ...agent(null))
        return engine.info.revision
      }
      const place: RolledBackIn = { what: 'draft', undo: taking('edit.undo'), redo: taking('edit.redo'), before: null, version: () => engine.modelVersion(), changes: (since) => engine.modelChanges(since) }
      /** The failure of the step at `index`, once the steps before it are taken back; what stays of them, or may, is the draft's new content. */
      const failed = async (failure: Error, command: string, index: number) => {
        const answer = await rolledBackRun(engine, completed, failure, { command, step: index }, track, place)
        const stay = (answer.data as { completed?: RunStep[] }).completed
        if (!stay || stay.some((step) => step.changed)) draft.edited()
        return answer
      }
      await dropOutputs(engine)
      if (engine.info.changes === true) place.before = await place.version().catch(() => null)
      for (const [index, given] of steps.entries()) {
        const before = engine.info.revision
        let result: string | null
        let step = given
        try {
          step = bound.resolve(index, given)
        } catch (error) {
          if (error instanceof StepNameError) throw await failed(nameRefusal(error, given.command), given.command, index)
          throw error
        }
        const name = names[index] ?? null
        const since = await namedSince(engine, name)
        try {
          result = await engine.execute(step.command, await keptParams(step.command, step.params, engine), origin, ...agent(step.context ?? null))
        } catch (error) {
          const data = error instanceof KitParamsError ? { reason: INVALID_PARAMS_REASON, errors: error.errors } : error instanceof KitEngineRefusal ? { reason: error.reason } : undefined
          throw await failed(new KitRpcError(-32000, `step ${index} (\`${step.command}\`) failed on the draft: ${errorText(error)}`, data), step.command, index)
        }
        let parsed: unknown = result
        try {
          parsed = result == null || result === '' ? null : JSON.parse(result)
        } catch {
          // A plain string result stays a string.
        }
        noteOutputs(engine, parsed)
        track.last = engine.info.revision
        const changed = engine.info.revision !== before
        bound.bind(index, step.command, name, parsed, await namedCreated(engine, since, parsed))
        completed.push(namedEntry({ command: step.command, changed, result: parsed }, name, bound))
        if (parsed !== null && typeof parsed === 'object' && 'closed' in parsed && parsed.closed === true) {
          return {completed,closed:true,saved:false,notRun:steps.length-completed.length}
        }
      }
      if (completed.some((step) => step.changed)) draft.edited()
      return { completed, saved: false }
    }
    // The draft (capability `draft`, section 7d). Merge and discard are the person's, through the
    // host; a host never forwards them from a model.
    peer.handle('draft/state', () => draft.info())
    peer.handle('draft/ready', () => draft.ready())
    peer.handle('draft/reopen', () => draft.reopen())
    peer.handle('draft/compare', (params) => draft.compare(Math.max(1, Number(params?.maxSize) || 1024)))
    peer.handle('draft/merge', async ({ origin }) => {
      if (readOnly) throw new KitRpcError(-32000, 'the document is read-only', { reason: READ_ONLY_REASON })
      const recorded: DraftOrigin = { kind: 'agent', principal: String(origin?.principal ?? ''), ...(origin?.label ? { label: String(origin.label) } : {}) }
      running.current = { by: 'agent' }
      try {
        const merged = await draft.merge(recorded)
        const open = latest.current.doc
        if (open) edited({ by: 'agent' }, open.info.revision)
        if (merged.merged) latestOptions.current.draftMerged?.({ summary: merged.summary })
        return merged
      } catch (error) {
        if (error instanceof KitModelError) throw modelRefusal(error.data)
        throw error
      } finally {
        running.current = null
      }
    })
    peer.handle('draft/discard', () => draft.discard())
    // The object model (capability `model`, protocol section 7a): a batch is one step of this
    // editor's undo history. A command the host's configuration refuses fails the batch at it.
    const modelCall = async <R,>(call: () => Promise<R>) => {
      if (!opened().info.model) throw new KitRpcError(-32601, "the kit's engine does not answer the object model")
      try {
        return await call()
      } catch (error) {
        if (error instanceof KitModelError) throw modelRefusal(error.data)
        throw error
      }
    }
    peer.handle('model/describe', () => modelCall(() => latest.current.model.describe()))
    // What an agent's write changed (capability `changes`, C3b): the KDM state's version before it,
    // and the change set since that version after it, as Kit Process Protocol's `model.version` and
    // `model.changes` answer them on the headless path.
    const kdmStateCall = <R,>(call: () => Promise<R>) => {
      if (opened().info.changes !== true) throw new KitRpcError(-32601, "the kit's engine keeps no KDM state, so it cannot say what changed")
      return call()
    }
    peer.handle('ai/version', () => kdmStateCall(async () => ({ version: await latest.current.model.version() })))
    peer.handle('ai/changes', (params) => kdmStateCall(() => latest.current.model.changes(String(params?.since ?? ''))))
    peer.handle('ai/premise', async ({ method, params }) => {
      try {
        const open = opened()
        // A plan runs the agent's operations and steps on a copy, so it runs what the engine will run.
        const planned = method === 'plan' && latestOptions.current.agentAttachments ? await keptPlan(params, open) : params
        return await open.premiseRead(method, planned)
      } catch (error) {
        throw error instanceof KitPlanStepError ? planStepFailure(error) : error
      }
    })
    peer.handle('model/batch', (params) =>
      modelCall(async () => {
        // The engine describes its own schema: a host's `schema` is not passed on.
        const { schema: _schema, draft: onDraft, times, ...request } = params ?? {}
        const given = Array.isArray(request.ops) ? request.ops : []
        // A batch is the agent's unless a host sends it as its own change.
        const byAgent = (request.origin as Origin | undefined)?.kind !== 'system'
        // An agent that speaks seconds (`times: "seconds"`) has them converted here, as for `ai/run`.
        const inTime = byAgent && times === 'seconds' ? { fields: await timedModel(opened(), () => latest.current.model.describe()), commands: await timedCommands(opened(), personCatalogue) } : null
        // The type of an object the document has, or the draft for a write on it.
        const typeOf = async (target: string) => {
          const read = { ops: [], load: [{ target, fields: [] }] }
          const engine = onDraft === true ? await draftEngine(false).catch(() => null) : null
          return (await (engine ? engine.modelBatch(read) : latest.current.model.batch(read)).catch(() => null))?.loaded[0]?.type
        }
        const types = inTime ? await typesSet(given, inTime.fields, typeOf) : []
        const ops = !inTime ? given : given.map((op, index) => {
          try {
            return opInTicks(op, inTime.fields, (command) => inTime.commands.get(command)?.paramsSchema, types[index])
          } catch (error) {
            throw new KitModelError({ code: 'invalid-value', index, message: `operation ${index}: ${errorText(error)}. Nothing was run.` })
          }
        })
        if (inTime && ops.length) request.ops = ops
        const inSeconds = async (answer: Promise<ModelBatchResult>): Promise<ModelBatchResult> => {
          const said = await answer
          if (!inTime) return said
          return {
            ...said,
            results: said.results.map((result, index) => {
              const command = ops[index]?.op === 'command' ? inTime.commands.get(String(ops[index].id)) : undefined
              return command?.outputSchema ? secondsOut(command.outputSchema, result) : result
            }),
            loaded: objectsOut(said.loaded, inTime.fields),
          }
        }
        if (readOnly && ops.length) throw new KitModelError({ code: READ_ONLY_REASON, index: null, message: 'the document is read-only' })
        const map = await menusFor(opened())
        ops.forEach((op, index) => {
          if (op?.op === 'command' && typeof op.id === 'string' && uiState(host.ui.get(), `command:${op.id}`, map.get(op.id) ?? []).denied) {
            throw new KitModelError({ code: 'command-failed', index, message: notAllowed(op.id).message })
          }
        })
        if (byAgent) {
          // A parameter the kit keeps for a person, as an `ai/run` step is refused for one.
          for (const [index, op] of ops.entries()) {
            const kept = op?.op === 'command' && typeof op.id === 'string' ? refusedParam(host.editorOnly, [{ command: op.id, params: op.params as Record<string, unknown> | undefined }]) : null
            if (kept) throw new KitModelError({ code: 'command-failed', index, message: kept.message.replace(/^step 0: /, `operation ${index}: `) })
          }
        }
        if (onDraft !== true) {
          if (!ops.length) return inSeconds(latest.current.model.batch(request))
          // One agent write at a time: a failed run's rollback never meets a batch.
          return oneAgentRun(async () => {
            const kept = byAgent ? { ...request, ops: await keptOps(ops, opened()) } : request
            return inSeconds(leasedBatch(opened(), kept.ops as Array<Record<string, unknown>>, () => latest.current.model.batch(kept), byAgent))
          })
        }
        // On the agent's draft (capability `draft-model`): the document, its undo history, and its
        // file are left alone. Only writes open a draft; a read answers from the one there is.
        return onDraftEngine(ops.length > 0, async (engine) => {
          const answer = await inSeconds(engine.modelBatch(ops.length && byAgent ? { ...request, ops: await keptOps(ops, engine) } : request))
          if (ops.length) draft.edited()
          return answer
        })
      }),
    )
    // The host saw the file change (`document/fileChanged`): check it now rather than at the next poll.
    const stopFileChanged = peer.on('document/fileChanged', () => void latest.current.checkFile())
    // A co-editor saved a state this document holds (`document/held`): no conflict for it.
    const stopHeld = peer.on('document/held', (params) => {
      if (typeof params?.version === 'string') void latest.current.holdFile(params.version)
    })
    if (host.kdmState) {
      if (host.init.capabilities.includes('live-editing')) {
        peer.handle('kdmState/liveStart', async ({ seq }) => {
          await latest.current.kdmState.liveUpdate({ method: 'liveStart', seq })
          return {}
        })
        peer.handle('kdmState/liveExport', () => latest.current.kdmState.liveExport())
        peer.handle('kdmState/liveReceive', async (params) => ({ damage: await latest.current.kdmState.liveUpdate({ ...params, method: 'liveReceive' }) }))
        peer.handle('kdmState/liveAccept', async ({ seq, changes }) => {
          await latest.current.kdmState.liveUpdate({ method: 'liveAccept', seq, changes })
          return {}
        })
      }
      peer.handle('kdmState/touchedObjects', async ({ batches }) => {
        if (!Array.isArray(batches) || !batches.every(isArrayBuffer)) throw new KitRpcError(-32602, 'Expected an array of change buffers')
        return { objects: await latest.current.kdmState.touchedObjects(batches) }
      })
      peer.handle('kdmState/version', async () => ({ version: await latest.current.kdmState.version() }))
      peer.handle('kdmState/export', ({ since }) => latest.current.kdmState.exportChanges(since))
      peer.handle('kdmState/import', async ({ changes, blobs }) => ({ damage: await latest.current.kdmState.importChanges(changes, blobs) }))
      peer.handle('kdmState/restore', async ({ snapshot, blobs, origin }) => ({ damage: await latest.current.kdmState.restore(snapshot, blobs, origin) }))
      peer.handle('kdmState/info', async () => ({ docId: await latest.current.kdmState.docId() }))
    }
    return () => {
      stopFileChanged()
      stopHeld()
    }
  }, [comments, declaredComments, edited, edits, host, manifest.kitId, menusFor, oneAgentRun, path, readOnly, run, saveUnsaved, skipUnchanged, strings, unsavedIn])

  const personRun = useCallback<typeof run>((command, ...args) => {
    if (withheldCommand(command, host.permissions)) return Promise.reject(notAllowed(command))
    return run(command, ...args)
  }, [host, run])

  /** The comment commands this session runs (a commenter's; empty otherwise), for the editor's menus. */
  // The comment commands' form (`useComments`): the shared one, one id per object, when the kit declares it.
  return { ...session, cancelPassword, run: personRun, save, stopped, editedBy, comments, sharedComments: manifest.sharedComments === true }
}
