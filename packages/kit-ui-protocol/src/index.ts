/**
 * The Kit UI protocol, `kition-kit-ui/1` (Kition platform docs/platform/reference/ui-protocol.md): its messages, and JSON-RPC 2.0
 * over a MessagePort for both sides. A host and an embedded kit UI each make one `KitPeer` on
 * their end of the channel. Framework-free; no dependencies.
 */

import type { LiveExport } from './axisMoves'
export { checkAxisMoves, isAxisMove, isCellRect, moveRectangle, type AxisMove, type CellRect, type LiveExport } from './axisMoves'
export { colourOf, opaqueColor, PERSON_COLORS, personColor } from './personColor'
export { sha256Hex } from './sha256'

export const KIT_UI_PROTOCOL = 'kition-kit-ui/1'

/**
 * The window messages that connect a host and a kit (`kitionKitUi: 1`, protocol section 2): the
 * kit announces each document it loads (`ready`, with an id of its own), the host asks a kit that
 * may have announced before it listened (`hello`), and answers a `ready` with the handshake that
 * hands the kit its port.
 */
export type KitUiHandshake = { kitionKitUi: 1; protocol: string; id?: string }
export type KitUiReady = { kitionKitUi: 1; ready: string; id: string }
export type KitUiHello = { kitionKitUi: 1; hello: string }

const kitUiMessage = (data: unknown): data is Record<string, unknown> => typeof data === 'object' && data !== null && (data as { kitionKitUi?: unknown }).kitionKitUi === 1

export function isHandshake(data: unknown): data is KitUiHandshake {
  return kitUiMessage(data) && typeof data.protocol === 'string'
}

export function isReady(data: unknown): data is KitUiReady {
  return kitUiMessage(data) && typeof data.ready === 'string' && typeof data.id === 'string'
}

export function isHello(data: unknown): data is KitUiHello {
  return kitUiMessage(data) && typeof data.hello === 'string'
}

/**
 * CSS custom properties the kit applies to its root (protocol section 4). `brand` (section 9):
 * `kit` (the default) lets a kit with a brand color use it for its primary tokens; `host` keeps
 * the host's.
 */
export type KitTheme = { colorScheme: 'light' | 'dark'; tokens: Record<string, string>; brand?: 'kit' | 'host' }

/** A button the host adds to the kit's editor (protocol section 9). */
export type KitUiHostButton = {
  /** The host's own name for it; `ui/action` reports it. */
  id: string
  /** `menu:<path>` (end of that menu), `group:<tab>/<group>` (end of that ribbon group), or `action`. */
  place: string
  /** The label per locale; `en-US` is the fallback. */
  label: Record<string, string>
  /** A `@kition/kit-editor` icon name, or a `data:image/…` URL. */
  icon?: string
  /** As `Cmd+Enter`. */
  shortcut?: string
  disabled?: boolean
  pressed?: boolean
}

/**
 * The editor's display modes (section 9): `menus` (tabs open as drop-down menus, no command
 * area) and `classic` (the selected tab's full ribbon).
 */
export type KitDisplayMode = 'menus' | 'classic'

/** What the host hides, disables, and adds, and what the person hid (protocol section 9). */
export type KitUiConfig = {
  hide?: string[]
  disable?: string[]
  add?: KitUiHostButton[]
  personal?: { hide?: string[] }
  /** The display modes the person may choose (absent or empty: all) and the one the editor opens in. */
  modes?: { allowed?: KitDisplayMode[]; default?: KitDisplayMode }
}

/** One element of a kit's editor, as `ui/elements` lists it. */
export type KitUiElement = { id: string; kind: string; label: string; parent: string | null; hidden: boolean; disabled: boolean }

/**
 * `KitDocumentInit.comments`: who comments in this session, and whether they may. What they may do
 * with others' comments follows from their role (KitCommon CM-C12): `edit` without `readOnly`,
 * `comment` with `readOnly` and `canComment`, `view` otherwise.
 */
export type KitCommentAccess = { me: string | null; name?: string; canComment: boolean }

/**
 * Where in a document (`KitLinks 1.0` section 2): a diagnostic target's shape
 * (`objectId`, `path`, `page`, `slide`, `sheet`, `cell`) plus `time`, `heading`, and `blockId`, as
 * the document's kit understands them. A kit that cannot show it ignores it.
 */
export type KitView = {
  objectId?: string
  path?: string
  page?: number
  slide?: number
  sheet?: string
  cell?: string
  time?: number
  heading?: string[]
  blockId?: string
}

/** A `view` checked: an object with only the known members, each of its type; `null` otherwise or when empty. */
export function parseKitView(value: unknown): KitView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const view: KitView = {}
  for (const key of ['objectId', 'path', 'sheet', 'cell', 'blockId'] as const) {
    if (typeof raw[key] === 'string' && raw[key]) view[key] = raw[key] as string
  }
  for (const key of ['page', 'slide'] as const) {
    if (Number.isInteger(raw[key]) && (raw[key] as number) >= 1) view[key] = raw[key] as number
  }
  if (typeof raw.time === 'number' && Number.isFinite(raw.time) && raw.time >= 0) view.time = raw.time
  if (Array.isArray(raw.heading) && raw.heading.length && raw.heading.every((part) => typeof part === 'string')) view.heading = [...raw.heading]
  return Object.keys(view).length ? view : null
}

export type KitDocumentInit = {
  path: string
  name: string
  /** The file as it is now; absent when `create` asks for a new document. */
  bytes?: ArrayBuffer
  version?: string | null
  /**
   * The document is read-only for this session (a viewer): the kit refuses edits on every path
   * with `error.data.reason` `read-only` and offers no Save. It is fixed for the session; a host
   * that changes it opens the kit again (a new page).
   */
  readOnly?: boolean
  /**
   * Who comments and how (KitModel rule M23): the person's principal
   * id (`null` when unknown) and display name, whether they may write comments (a commenter's
   * document is `readOnly` for its content yet takes comments), and whether threads others opened
   * are read-only history (the document is not co-edited now).
   */
  comments?: KitCommentAccess
  create?: { width: number; height: number }
  /**
   * `bytes` are a template named `name` (a document or a package of it, `KitTemplates 1.0`), not a
   * file of the host's (the embed's `mount({ template })`, EM35): the kit instantiates them in the
   * page (section 3, the template's comments dropped, attachments put with `asset.put`) and opens
   * the result as a new, unsaved document, named after the template with the document format's
   * extension; its first save is a `host/write` of `mode` `save` under that name, which the host
   * stores as a new file. A kit that does so lists the capability `template` in its answer; a host
   * that finds it missing closes the kit. A template the kit cannot instantiate fails
   * `ui/initialize` with `error.data.reason` `template-unsupported` or `template-invalid`.
   */
  template?: true
  /**
   * The document is new and not saved yet (`KitTemplates 1.0` TH8; `KitFiles 1.2` FA19): bytes a
   * kit opened with `files/openDocument` (such as a document made from a template), or a template
   * handed with `template`. No file holds it: the host keeps no document data for it (no KDM
   * state, comments part or history) until its first save, a `host/write` of `mode` `save` that
   * the host stores as a new file. The kit tells the person once that comments and history are
   * kept once it is saved. Absent for a host's file.
   */
  unsaved?: true
  /**
   * Lent files (standard E5): a same-origin URL of the workspace root that serves ranged reads,
   * and the document's folder in it, for the engine's synchronous reads of linked files.
   */
  lend?: { root: string; folder: string }
  /**
   * Where in the document to show first (section 2): the host opened it from a
   * link or its own navigation (`host/open`, OP3). A kit that can show it scrolls to it and
   * selects it; otherwise it ignores it.
   */
  view?: KitView
  /**
   * What the person may take out of the document (managed co-editing OT5): a
   * kit hides Download, Export, Print, and Share controls the host withholds. Absent: all allowed.
   * Display permissions, not a security boundary: the host enforces them for bytes it serves.
   */
  permissions?: KitDocumentPermissions
  /** Text the shell draws over the document, faint and repeated; absent: none. */
  watermark?: KitWatermark | null
}

/** `document.permissions`: `export` covers Print too. */
export type KitDocumentPermissions = { download: boolean; export: boolean; share: boolean; copy?: boolean }
/** `document.watermark`: at most `WATERMARK_TEXT_LIMIT` characters, no control characters. */
export type KitWatermark = { text: string }
export const WATERMARK_TEXT_LIMIT = 256

/** `document.permissions` as a kit reads it: absent, everything is allowed; present, download/export/share require `true` and copy defaults to allowed. */
export function parseDocumentPermissions(value: unknown): KitDocumentPermissions {
  if (value === undefined || value === null) return { download: true, export: true, share: true }
  const record = typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  return { download: record.download === true, export: record.export === true, share: record.share === true, ...(typeof record.copy === 'boolean' ? { copy: record.copy } : {}) }
}

// eslint-disable-next-line no-control-regex
const WATERMARK_CONTROL = /[\u0000-\u001f\u007f-\u009f]/

/** `document.watermark` as the shell draws it: its text trimmed, or `null` for none or a malformed one. */
export function parseWatermark(value: unknown): KitWatermark | null {
  const text = value && typeof value === 'object' ? (value as { text?: unknown }).text : undefined
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > WATERMARK_TEXT_LIMIT || WATERMARK_CONTROL.test(trimmed)) return null
  return { text: trimmed }
}

export type InitializeParams = {
  protocol: string
  host: { name: string; version: string }
  document: KitDocumentInit
  theme: KitTheme
  locale: string
  /** The host's own shortcuts, as `Cmd+N`; the kit forwards them (`host/shortcut`). */
  shortcuts: string[]
  /** Optional host methods this host serves: `agent`, `pick-file`, `kdm-state`, `checkpoints`, `view-state`, `customize`, `lease`, `presence`, `files`, `files-pick`, `files-open`, `print`, `generate`, `action:<id>`, `open-file`, `open-url`, `describe-file`, `links-pick`, `fetch-image`, `lend-fonts`. */
  capabilities: string[]
  /**
   * The capability sets this host serves (Kition platform `docs/platform/index.md` section 3), such as
   * `KitModel 1.0` or `KitCollab 1.0`; absent from older hosts.
   */
  capabilitySets?: string[]
  /** The UI configuration (section 9); absent means none. */
  ui?: KitUiConfig
  /**
   * Where the host keeps the files kits bring (their fonts), once for every kit: the URL of a folder,
   * ending in `/`, of files by their kind and content, `<kind>/<sha256>.<extension>`. The host answers
   * `503` with why as text while a file cannot be had, and the kit asks again later. Absent: the kit
   * reads those of its own package.
   */
  resources?: string
}

export type InitializeResult = { kit: { id: string; version: string }; capabilities: string[] }

export type DocumentState = { dirty: boolean; revision: number; title: string }

export type WriteMode = 'save' | 'export' | 'create'

/**
 * A document's KDM state as the host stores it (capability `kdm-state`, protocol section 7): the KDM
 * snapshot (the document's content and its version, opaque bytes to the host), the blobs it
 * references, and the stamp of the file it was saved with.
 */
export type StoredKdmState = { snapshot: ArrayBuffer; blobs: ArrayBuffer; fileStamp: string }

/**
 * The stored KDM state with the comments part written with it (`host/kdmStateRead`'s answer, and
 * what `host/kdmStateWrite` stores): `comments` absent or `null` when the document has none.
 */
export type KdmStateAndComments = StoredKdmState & { comments?: KitionComments | null }

/**
 * `host/kdmStateRead`'s answer when the host keeps a comments part and no KDM state of the asking
 * kit (none was stored, or another kit's is): the part alone. The kit opens the document from its
 * file and brings the part into it, so its next save keeps those comments rather than deleting them.
 */
export type StoredCommentsOnly = { comments: KitionComments }

/**
 * A KDM state as the kit writes it (`host/kdmStateWrite`): the stored KDM state and `version`, the
 * version `snapshot` holds (UI-R6), as `kdmState/version` encodes it. A host fills a checkpoint's
 * `version` with it.
 */
export type WrittenKdmState = StoredKdmState & { version: ArrayBuffer }

/**
 * A checkpoint of a document's history as the host keeps it (capability `checkpoints`, protocol
 * section 7m): one state of the document, kept as the snapshot of the KDM state write that recorded
 * it (`host/checkpointRead` answers it). `time` is in milliseconds since the Unix epoch; `origin`
 * is who made it (`kit` for the kit's own, the host's `save`, `agent`, ...); `version` is the
 * version that snapshot holds, base64, as `ai/version` answers it.
 */
export type KitCheckpoint = {
  id: string
  time: number
  origin: string
  author?: string
  label?: string
  description?: string
  version: string
}

/**
 * The capability a host offers when it serves `host/kdmStateRead`/`host/kdmStateWrite` (and a kit
 * names when it keeps its KDM state there). Host and editor both use this constant, never a literal.
 */
export const KDM_STATE_CAPABILITY = 'kdm-state'

/**
 * The capability a kit names in its `ui/initialize` answer when its editor tells the person itself
 * that a `host/kdmStateWrite` was refused as `conflict` (the stored data changed elsewhere since it
 * was read) and offers to read the data again. A host that sees it shows no notice of its own for
 * that refusal; for a kit without it, the host tells the person and offers a reload, so the
 * refusal is never silent and the two notices never show together.
 */
export const DATA_CONFLICT_CAPABILITY = 'data-conflict'

/** What a kit asks to record with `host/kdmStateWrite` (capability `checkpoints`): the write and the checkpoint are one step. */
export type KitCheckpointRequest = { label?: string; description?: string; author?: string; origin?: typeof KIT_CHECKPOINT_ORIGIN }

/** The origin of the checkpoints a kit makes: the only ones it may update or delete. */
export const KIT_CHECKPOINT_ORIGIN = 'kit'
/** The longest checkpoint label and description, in characters. */
export const CHECKPOINT_LABEL_LIMIT = 200
export const CHECKPOINT_DESCRIPTION_LIMIT = 2000
/** The most checkpoints one `host/checkpointList` answers. */
export const CHECKPOINT_LIST_LIMIT = 200

/** `error.data.reason` of a refused checkpoint request (code -32000). */
export const CHECKPOINT_ERROR_REASONS = ['not-found', 'too-long', 'read-only', 'conflict'] as const
export type KitCheckpointErrorReason = (typeof CHECKPOINT_ERROR_REASONS)[number]

/**
 * A kit's per-document, per-person view state as the host keeps it (capability `view-state`,
 * protocol section 7n): where the person was, zoom, panels. Kept in the host's own data, never in
 * the workspace, the KDM state, or the file. `state` is the kit's JSON (versioned by the kit),
 * `bytes` an optional binary part.
 */
export type KitViewState = { state: Record<string, unknown> | null; bytes?: ArrayBuffer }

/** The largest view state: its JSON (UTF-8 bytes) and its binary part. */
export const VIEW_STATE_JSON_LIMIT = 256 * 1024
export const VIEW_STATE_BYTES_LIMIT = 16 * 1024 * 1024
/** `error.data.reason` of a refused view-state write (code -32000). */
export const VIEW_STATE_ERROR_REASONS = ['too-large'] as const
export type KitViewStateErrorReason = (typeof VIEW_STATE_ERROR_REASONS)[number]

/** The reason of a refused checkpoint or view-state request, or null for another error. */
export function historyErrorReason(error: unknown): KitCheckpointErrorReason | KitViewStateErrorReason | null {
  if (!(error instanceof KitRpcError) || error.code !== -32000 || typeof error.data !== 'object' || error.data === null) return null
  const reason = (error.data as { reason?: unknown }).reason
  return (CHECKPOINT_ERROR_REASONS as readonly string[]).includes(reason as string) || (VIEW_STATE_ERROR_REASONS as readonly string[]).includes(reason as string) ? (reason as KitCheckpointErrorReason | KitViewStateErrorReason) : null
}

/** The UTF-8 length of `state`'s JSON. */
export function viewStateJsonBytes(state: Record<string, unknown> | null) {
  return state === null ? 4 : new TextEncoder().encode(JSON.stringify(state)).byteLength
}

/** Whether `value` is an `ArrayBuffer`, from this realm or another (a buffer a port delivered). */
export const isArrayBuffer = (value: unknown): value is ArrayBuffer => Object.prototype.toString.call(value) === '[object ArrayBuffer]'

/** `value` when it is a view state's JSON (a plain object, not an array) or null; `undefined` otherwise. */
export function parseViewStateValue(value: unknown): Record<string, unknown> | null | undefined {
  if (value === null) return null
  return value && typeof value === 'object' && !Array.isArray(value) && !isArrayBuffer(value) ? (value as Record<string, unknown>) : undefined
}

/** Kit AI bridge records (standard A7 to A10), as Kition's runtime defines them. */
/**
 * `context` (capability `context`) is what the step acts on and in, as Kit Process
 * Protocol's `context.set` takes it: the ids it acts on (`on`), its part, its time. The kit runs
 * the step in an editor state of the agent's own, so the person's selection, part and time do not
 * move (section 2).
 */
/**
 * `as` (capability `step-names`) names the object the step creates: a later step of the run writes
 * `"$<name>"` wherever it gives an object id (in `params` or `context`), and the kit puts in the id
 * the step answered (its result's `id`, else the one id of its `ids`, else the one object it
 * created), as the headless run does. The step's entry in `completed` then gives `as` and that `id`.
 */
export type AiStep = { command: string; params?: Record<string, unknown>; context?: { on?: Array<string | number>; part?: Record<string, unknown>; time?: number }; as?: string }
export type AiRunResult = { completed: Array<{ command: string; changed: boolean; result: unknown; as?: string; id?: unknown }>; saved: boolean; closed?: boolean; notRun?: number }

/**
 * `times: "seconds"`: the agent's times are the agent's seconds, and the editor converts them at its
 * agent boundary by the kit's declarations (`unit: tick`, `kdm.Tick`, `agent.details`), as Kition's
 * agent tools convert them for a headless kit. Absent, the times are the kit's own ticks: Kition's
 * tools convert before they reach the editor (ui-protocol section 2).
 */
export type AiTimes = 'seconds'

/**
 * `ai/run`'s params. Without `origin` the steps are the agent's (section 2). (2.7) With `origin:
 * "system"` they are the host's own change on the person's behalf (a host feature such as mail
 * sync writing into the open document): no undo step in any history, recorded under the KDM
 * `system` origin with `originLabel` (`ORIGIN_LABEL`; `host` when absent), as Kit Process Protocol's
 * `command.execute` runs them. Only the host sends it, never for a model's call, and never with
 * `draft`.
 *
 * `form: "published"`, only with `origin: "system"`: the steps are in the form the kit's tools list
 * (`ai/commands`, `kition commands`), as an agent's always are, so a parameter the kit keeps for a
 * person is refused in them too. Kition's tools send it with a host's run. Absent, a host's steps are
 * in the form of the editor's own calls, where a kit has two.
 */
export type AiRunParams = { steps: AiStep[]; save: boolean; draft?: boolean; origin?: 'system'; originLabel?: string; form?: 'published'; times?: AiTimes }

/** A host feature's name for a change it makes (`originLabel`): 1 to 64 letters, digits, `.`, `_`, `-`. */
export const ORIGIN_LABEL = /^[A-Za-z0-9._-]{1,64}$/
/** The label of a host's change that names no feature. */
export const HOST_ORIGIN_LABEL = 'host'

/**
 * `error.data.reason` of an `ai/run` step whose parameters the kit's engine refused (minor
 * version 2.7): `data` is `{ reason, command, step, errors }`, `errors` one `{ path, message,
 * expected? }` for each wrong parameter, as Kit Process Protocol's `invalid_params` lists them.
 */
export const INVALID_PARAMS_REASON = 'invalid-params'

/**
 * `error.data.reason` of a `ui/initialize` that failed because the file is encrypted and the person
 * gave no password for it (section 5, UI-K12).
 */
export const PASSWORD_REQUIRED_REASON = 'password-required'

/** Who made a change `document/changed` reports: the person, the agent, or (2.7) the host, with its `originLabel`. */
export type DocumentChangeBy = { by: 'person' | 'agent' } | { by: 'system'; originLabel: string }

/**
 * The object model's requests (capability `model`, section 7a; `KitObjectModel 1.0`). `schema` is
 * the kit's KDM schema as the host knows it (`model/schema.json`): a kit whose engine does not
 * describe its own schema runs the batch with it. A refused batch answers an error whose `data`
 * is `ModelErrorData`.
 */
/**
 * `draft: true` runs the batch on the agent's draft (capability `draft-model`, section 7d). `times`:
 * the operations and the objects read tell times in the agent's seconds, by the model's description
 * (`AiTimes`).
 */
export type ModelBatchParams = { origin?: unknown; ops?: Array<Record<string, unknown>>; load?: Array<Record<string, unknown>>; schema?: object; draft?: boolean; times?: AiTimes }
/** `version` is the kit's KDM state version after the batch, when it has one. */
export type ModelBatchResult = { refs: Record<string, string>; results: unknown[]; loaded: Array<{ id: string; type: string; fields: Record<string, unknown> }>; version?: ArrayBuffer | null }
export type ModelErrorData = { code: 'invalid-op' | 'not-found' | 'invalid-value' | 'read-only' | 'command-failed'; index: number | null; message: string }

/**
 * A lease on one scope of a co-edited document (capability `lease`, section 7b): who holds it,
 * and whether that is this session (`self`).
 */
export type KitLease = { scope: string; holder: { principalId: string; name: string; self: boolean; color?: string } }

/** The permission required by the command taking the lease. Omission means an ordinary edit. */
export type LeasePermission = 'edit' | 'comment'
export type LeaseOptions = { permission?: LeasePermission; ttl?: number }

export function leaseAllowed(document: { readOnly?: boolean; comments?: { canComment?: boolean } | null }, permission: LeasePermission = 'edit') {
  return document.readOnly !== true || (permission === 'comment' && document.comments?.canComment === true)
}

/** `error.data.reason` of a refused `host/leaseAcquire`: another session holds the scope (its lease in `data.lease`). */
export const LEASE_HELD_REASON = 'held'

/**
 * Where a person's caret is (capability `presence`, section 7e): a text field of a KDM object, and
 * the offset in it, counted in Unicode scalar values as the object model counts text positions.
 */
export type KitPresenceCaret = { object: string; field: string; offset: number }
export type KitPresenceRange = { anchor: KitPresenceCaret; focus: KitPresenceCaret }

/**
 * What this session shares with the other people in its document (`presence/set`, section 7e):
 * the KDM ids of the objects it has selected, its caret, and what it looks at (`viewport`, the
 * kit's own shape: a page, a slide, a rectangle). A viewer shares it too: where they look, never
 * an edit.
 */
export type KitPresence = { selection: string[]; caret?: KitPresenceCaret | null; textRange?: KitPresenceRange | null; viewport?: Record<string, unknown> | null }

/** One author's object ids in the version the host opened read-only. */
export type KitHistoryAuthor = { author: { principal: string; name: string; color?: string }; objects: string[] }

/** Another person in the document (`presence/peers`, section 7e): who, in which color, and what they share. */
export type KitPeerPresence = { principal: string; name: string; color: string } & KitPresence
export type KitPeerPresenceInput = Omit<KitPeerPresence, 'color'> & { color?: string }

/** At most this many selected ids travel in one presence (section 7e); the rest are left out. */
export const PRESENCE_SELECTION_LIMIT = 256

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Checks list entries, grants and held refusals alike, including leases from older hosts. */
export function parseLease(value: unknown): KitLease | null {
  if (!isRecord(value) || typeof value.scope !== 'string' || !isRecord(value.holder)) return null
  const { principalId, name, self, color } = value.holder
  if (typeof principalId !== 'string' || typeof name !== 'string' || typeof self !== 'boolean') return null
  return { scope: value.scope, holder: { principalId, name, self, ...(typeof color === 'string' && { color }) } }
}

function parseCaret(value: unknown): KitPresenceCaret | null {
  if (!isRecord(value)) return null
  const { object, field, offset } = value
  return typeof object === 'string' && typeof field === 'string' && typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0 ? { object, field, offset } : null
}

/**
 * A presence as the other side sent it, checked (neither side trusts the other's shapes): the
 * selection's string ids (at most `PRESENCE_SELECTION_LIMIT`), a well-formed caret, and an object
 * viewport. Anything else is left out; a value that is no object is no presence (`null`).
 */
export function parsePresence(value: unknown): KitPresence | null {
  if (!isRecord(value)) return null
  const selection = Array.isArray(value.selection) ? value.selection.filter((id): id is string => typeof id === 'string').slice(0, PRESENCE_SELECTION_LIMIT) : []
  const caret = parseCaret(value.caret)
  const range = isRecord(value.textRange) ? value.textRange : null
  const anchor = parseCaret(range?.anchor)
  const focus = parseCaret(range?.focus)
  const viewport = isRecord(value.viewport) ? value.viewport : null
  return { selection, ...(caret ? { caret } : {}), ...(anchor && focus ? { textRange: { anchor, focus } } : {}), ...(viewport ? { viewport } : {}) }
}

/** `presence/peers`' list, checked as `parsePresence` does; peers with no principal or name are left out. */
export function parsePeers(value: unknown): KitPeerPresence[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((peer) => {
    const presence = parsePresence(peer)
    if (!presence || !isRecord(peer) || typeof peer.principal !== 'string' || typeof peer.name !== 'string') return []
    return [{ principal: peer.principal, name: peer.name, color: typeof peer.color === 'string' ? peer.color : '', ...presence }]
  })
}

/**
 * The schema versions of the kit's document (section 7f; standard 2.0 rule
 * M5a): `reads` is the schema version the kit's KDM state reads, `newestAuthor` the newest one its
 * changes were written under, which is above `reads` when a newer kit edited the document.
 */
export type KitSchemaReport = { reads: number; newestAuthor: number }

/** A `document/schema` report, checked: both are whole numbers and a newer kit edited the document; else `null`. */
export function parseSchemaReport(value: unknown): KitSchemaReport | null {
  if (!value || typeof value !== 'object') return null
  const { reads, newestAuthor } = value as { reads?: unknown; newestAuthor?: unknown }
  if (!Number.isSafeInteger(reads) || !Number.isSafeInteger(newestAuthor)) return null
  if ((newestAuthor as number) <= (reads as number) || (reads as number) < 0) return null
  return { reads: reads as number, newestAuthor: newestAuthor as number }
}

/**
 * An agent's draft of the document (capability `draft`, section 7d; standard 2.0 A12 to A15): a
 * fork of the document's KDM state the agent edits instead of the live document. `open` while the
 * agent works on it, `ready` once it asks for review; `none` when there is no draft. `version` is
 * the version of its content: an opaque string, another one after every change of the content and
 * the same one while it stays, ready or open; two drafts never share one. The agent's tools answer
 * `{ state, version }` (KHP A12). `revision` is the draft engine's.
 */
export type DraftState = 'none' | 'open' | 'ready'
export type DraftInfo = { state: DraftState; revision: number | null; version: string | null }
/** One object a draft created, changed (`fields`: the differing ones), or deleted. */
export type DraftObjectChange = { id: string; type: string; fields: string[] }
/** The object-level comparison of a draft with the live document (standard 2.0 A13). */
export type DraftSummary = {
  created: DraftObjectChange[]
  changed: DraftObjectChange[]
  deleted: DraftObjectChange[]
  texts: Array<{ id: string; field: string; before: string; after: string }>
}
/** `draft/compare`: the summary, and both sides rendered by the kit's engine (base64 PNGs; null when the engine cannot render); `after` is the merge with the kit's repair, as accepting gives it. */
export type DraftComparison = { summary: DraftSummary; before: string | null; after: string | null }
/** Who a merge is recorded as: the agent, on behalf of the person who started it. */
export type DraftOrigin = { kind: 'agent'; principal: string; label?: string }

/** Who restores an earlier state (`kdmState/restore`): the person, one step of their undo. */
export type RestoreOrigin = { kind: 'person'; principal: string; label?: string }

/** What a diagnostic is about (KHP A21); none set means the whole document. Pages and slides count from 1. */
export type KitDiagnosticTarget = { objectId?: string; path?: string; page?: number; slide?: number; sheet?: string; cell?: string }
/** One thing a kit found wrong with a document (KHP A21). `code` is stable (`sheet.formula-error`); `fix` is a command hint, never run on its own. */
export type KitDiagnostic = {
  code: string
  severity: 'error' | 'warning' | 'info'
  target: KitDiagnosticTarget
  message: string
  fix?: { command: string; params?: Record<string, unknown> }
}

/**
 * KitFiles 1.2 (Kition platform `docs/platform/sets/files.md`; Kit UI protocol section 7g, minor
 * version 1.10): files beyond the open document, reached only through file handles the host
 * grants, and bytes the kit made opened as a new document (`files/openDocument`). A handle is an
 * opaque `fh_…` string bound to one session, one kit, and one principal (FA1, FA5); no path of
 * the host's file system ever reaches the kit (FA-P2, UI-F1).
 */
export const FILE_HANDLE_PREFIX = 'fh_'

/** What a handle allows (FA2): `read` (and list a folder), `create` (a new file, or files in a folder), `write` (replace an existing file). */
export type KitFileRight = 'read' | 'create' | 'write'

/**
 * A handle's stat (FA3). `name` is a display name, the last segment only, untrusted text for the
 * kit; `version` is the host's opaque version stamp, `null` for a created file not committed yet.
 */
export type KitFileStat = {
  handle: string
  name: string
  kind: 'file' | 'folder'
  size?: number
  mime?: string
  version: string | null
  rights: KitFileRight[]
}

/** `files/pick` (FA6): `accept` lists extensions without the dot; `multiple` applies to `open`, `suggestedName` to `save`. */
export type KitFilesPickParams = { purpose: string; mode: 'open' | 'folder' | 'save'; accept: string[]; multiple?: boolean; suggestedName?: string | null }

/** `files/create` (FA7): `folder` is a folder handle with right `create`; without it, the host creates beside the document. */
export type KitFilesCreateParams = { suggestedName: string; mime?: string; folder?: string }

/** `files/write` (FA9): one staged chunk; `offset` is the number of bytes staged so far; `final` commits; `expected` is required on a `write` handle's final chunk. */
export type KitFilesWriteParams = { handle: string; bytes: ArrayBuffer; offset: number; final?: boolean; expected?: string | null }

/** `files/print` (FA11): a PDF the kit rendered, or a handle with right `read` on a PDF. */
export type KitFilesPrintParams = { bytes: ArrayBuffer; mime: 'application/pdf'; title: string } | { handle: string; title: string }

/**
 * `files/openDocument` (FA19, KitFiles 1.2): opens bytes the kit made as a new, unsaved document of
 * the host (a page range extracted, a picture exported, a merged file), or a file a handle names,
 * in a new tab (`tab`, the default) or window. `name` is the title it opens under, untrusted text;
 * its extension picks the kit that opens it.
 */
/** `files/reveal`: the path returned by an export write, a committed file handle, or the folder handle used to create it. */
export type KitFilesRevealParams = { path: string } | { handle: string }
export type KitFilesOpenDocumentParams = ({ bytes: ArrayBuffer; name: string; mime?: string } | { handle: string }) & { placement?: 'tab' | 'window' }

/** The reasons a `files/*` request is refused (`error.data.reason` of a `-32000`; KitFiles 1.2 section 10). */
export const FILE_ERROR_REASONS = ['file-not-granted', 'not-allowed', 'no-gesture', 'already-committed', 'conflict', 'unsaved-edits', 'quota', 'unsupported', 'io-error'] as const
export type KitFileErrorReason = (typeof FILE_ERROR_REASONS)[number]

/** The reason a `files/*` request was refused, from the error the host answered; `null` for any other failure. */
export function fileErrorReason(error: unknown): KitFileErrorReason | null {
  if (!(error instanceof KitRpcError) || error.code !== -32000 || typeof error.data !== 'object' || error.data === null) return null
  const reason = (error.data as { reason?: unknown }).reason
  return (FILE_ERROR_REASONS as readonly string[]).includes(reason as string) ? (reason as KitFileErrorReason) : null
}

/**
 * Host generation (capability `generate`, protocol section 7j; a Kition platform
 * request, not KHP): the kit builds the prompt from what its document holds and asks the host for
 * the model call; the host runs the person's model settings and never hands the kit a key (UI-G2).
 */
export type KitGeneratePart = { type: 'text'; text: string } | { type: 'image'; mime: string; bytes: ArrayBuffer } | { type: 'image'; url: string }
export type KitGenerateMessage = { role: 'system' | 'user'; parts: KitGeneratePart[] }
export type KitGenerateParams = {
  /** What the kit generates for (section 7j): a defined purpose or the kit's own (`isGeneratePurpose`). */
  purpose: KitGeneratePurpose
  output: 'text' | 'image'
  /** The document's preference, a hint only: the host answers the model it used. */
  model?: string
  messages: KitGenerateMessage[]
  /** `size` is `WIDTHxHEIGHT`, for images; the host may ignore any of them. */
  options?: { maxTokens?: number; temperature?: number; size?: string }
}
export type KitGenerateResult = { text?: string; image?: { mime: string; bytes: ArrayBuffer }; model?: string; usage?: { inputTokens?: number; outputTokens?: number } }

/**
 * The purposes section 7j defines, which every host that lists `generate`
 * serves: `ai-field`, an AI field's cell; `rewrite`, text the person selected rewritten as they
 * asked (improve, shorten, expand, change the tone, translate), a suggestion the person accepts
 * or discards before the kit writes it.
 */
export const GENERATE_PURPOSES = ['ai-field', 'rewrite'] as const
export type KitDefinedGeneratePurpose = (typeof GENERATE_PURPOSES)[number]
/** A defined purpose, or a kit's own: `<kit>.<name>` (`note.outline` for `kit.note`), which a host MAY refuse. */
export type KitGeneratePurpose = KitDefinedGeneratePurpose | `${string}.${string}`

const NAME = /^[a-z][a-z0-9-]{0,62}$/

/**
 * Whether a kit may send `purpose` (section 7j): a defined purpose, or one of its own,
 * `<kit>.<name>`, where `<kit>` is its id without `kit.` (`kitId`; unknown: only defined
 * purposes) and `<name>` lowercase letters, digits, and hyphens.
 */
export function isGeneratePurpose(purpose: unknown, kitId?: string | null): purpose is KitGeneratePurpose {
  if (typeof purpose !== 'string') return false
  if ((GENERATE_PURPOSES as readonly string[]).includes(purpose)) return true
  if (!kitId) return false
  const kit = kitId.startsWith('kit.') ? kitId.slice('kit.'.length) : kitId
  return purpose.startsWith(`${kit}.`) && NAME.test(purpose.slice(kit.length + 1))
}

/** The reasons a `host/generate` is refused (`error.data.reason` of a `-32000`). */
export const GENERATE_ERROR_REASONS = ['unavailable', 'not-allowed', 'quota', 'refused', 'too-large', 'timeout', 'failed'] as const
export type KitGenerateErrorReason = (typeof GENERATE_ERROR_REASONS)[number]

/**
 * Host actions (capability `action:<id>`, section 7j): a host feature the kit offers a control
 * for, from a person's gesture only. Defined ids: `workflow.run` (`{ workflowId, tableId, recordId }`)
 * and `design.fromRecord` (`{ title, fields, record? }`); other ids are the host's.
 */
export const HOST_ACTION_CAPABILITY_PREFIX = 'action:'
export type KitActionParams = { id: string; params: Record<string, unknown> }
/** `done` says whether the host ran it; `message` is a short text the kit MAY show; an action's own fields sit beside them. */
export type KitActionResult = { done: boolean; message?: string; [field: string]: unknown }

/** The reasons a `host/action` is refused (`error.data.reason` of a `-32000`). */
export const ACTION_ERROR_REASONS = ['not-allowed', 'no-gesture', 'not-found', 'failed'] as const
export type KitActionErrorReason = (typeof ACTION_ERROR_REASONS)[number]

/**
 * Kition Desktop's host actions (`KitHostActions 1.0`, Kition platform `docs/platform/sets/host-actions.md`):
 * printing to a chosen printer, a command before the document closes, signing a digest with the
 * system's identities, mail, scanning, PDFs made by other kits, and an administrator's defaults.
 * Each is a `host/action` id the host lists as `action:<id>`.
 */
export const KITION_HOST_ACTIONS = ['print.printers', 'print.options', 'print.submit', 'document.beforeClose', 'sign.identities', 'sign.digest', 'mail.send', 'scan.scanners', 'scan.acquire', 'convert.toPdf', 'policy.preferences'] as const
export type KitionHostActionId = (typeof KITION_HOST_ACTIONS)[number]

/** A printer the system knows (`print.printers`, HA4): `id` names it in later requests, `name` is for the person. */
export type KitPrinter = { id: string; name: string; default: boolean }
/** Two-sided printing: none, flipped on the long edge, or on the short edge. */
export type KitDuplex = 'none' | 'long-edge' | 'short-edge'
/** What a printer offers (`print.options`, HA5). `color`: it prints in colour, so grayscale is a choice. */
export type KitPrinterOptions = {
  papers: Array<{ id: string; name: string }>
  trays: Array<{ id: string; name: string }>
  duplex: KitDuplex[]
  color: boolean
  defaults: { paper: string | null; tray: string | null; duplex: KitDuplex; grayscale: boolean }
}
/** A print job of a PDF the kit made (`print.submit`, HA6); `pages` are 1-based ranges such as `1-3,5`. */
export type KitPrintSubmitParams = {
  bytes: ArrayBuffer
  printer: string
  title?: string
  copies?: number
  collate?: boolean
  pages?: string
  paper?: string
  tray?: string
  duplex?: KitDuplex
  grayscale?: boolean
  orientation?: 'portrait' | 'landscape'
}
/** A signing identity (`sign.identities`, HA9): its certificate and chain as DER bytes. */
export type KitSigningIdentity = { id: string; name: string; certificate: ArrayBuffer; chain: ArrayBuffer[] }
export type KitDigestHash = 'sha256' | 'sha384' | 'sha512'
/** A digest's signature (`sign.digest`, HA10): RSA PKCS#1 v1.5, or ECDSA as DER or IEEE P1363 (`r || s`). */
export type KitDigestSignature = { signature: ArrayBuffer; scheme: 'rsa-pkcs1v15' | 'ecdsa'; encoding: 'der' | 'p1363' }
/** A scanner and the paper sources it has (`flatbed`, `feeder`). */
export type KitScanner = { id: string; name: string; sources: string[] }
export type KitScanParams = { scanner?: string; source?: 'flatbed' | 'feeder'; color?: 'color' | 'gray' | 'bw'; resolution?: number }

/** Each Kition host action's params and answer (`done` and the action's own fields). */
export type KitionHostActions = {
  'print.printers': [Record<string, never>, { done: boolean; printers: KitPrinter[] }]
  'print.options': [{ printer: string }, { done: boolean; options: KitPrinterOptions }]
  'print.submit': [KitPrintSubmitParams, { done: boolean; job: string | null }]
  'document.beforeClose': [{ command: string; params?: Record<string, unknown> } | { command: null }, { done: boolean }]
  'sign.identities': [Record<string, never>, { done: boolean; identities: KitSigningIdentity[] }]
  'sign.digest': [{ identity: string; digest: ArrayBuffer; hash: KitDigestHash; purpose?: string }, ({ done: true } & KitDigestSignature) | { done: false; message?: string }]
  'mail.send': [{ bytes: ArrayBuffer; name: string; subject?: string; to?: string[] }, { done: boolean }]
  'scan.scanners': [Record<string, never>, { done: boolean; scanners: KitScanner[] }]
  'scan.acquire': [KitScanParams, { done: boolean; images: Array<{ name: string; mime: string; bytes: ArrayBuffer }> }]
  'convert.toPdf': [{ multiple?: boolean }, { done: boolean; files: Array<{ name: string; bytes: ArrayBuffer }> }]
  'policy.preferences': [Record<string, never>, { done: boolean; preferences: Record<string, unknown>; locked: string[] }]
}

/**
 * Host services (section 7k; managed co-editing D4): what a kit asks its host
 * for instead of doing it itself, so every kit behaves as a native part of the host. A host lists
 * each service it serves as the capability `service:<id>`.
 */
export const HOST_SERVICE_CAPABILITY_PREFIX = 'service:'
export const HOST_SERVICES = ['file.pick', 'image.insert', 'people.mention', 'people.notify', 'share.open', 'file.rename', 'file.saveAs', 'access.request', 'editor.close', 'comment.create', 'file.new', 'file.open', 'file.move', 'file.reveal', 'file.history', 'file.delete', 'asset.put', 'asset.get', 'file.sendCopy', 'clipboard.read', 'template.list', 'template.read', 'template.save'] as const
export type KitHostService = (typeof HOST_SERVICES)[number]

/** A file on the system clipboard (`clipboard.read`): its name, type and bytes. */
export type KitClipboardFile = { name: string; mime: string; bytes: ArrayBuffer }
/**
 * What the system clipboard holds (`clipboard.read`): the files a file manager copied (the files
 * themselves, not their icons) or a copied picture, and the plain text and HTML of a text copy.
 */
export type KitClipboardContent = { files: KitClipboardFile[]; text?: string; html?: string }

/** A person the host lets this person see (`people.mention`). */
export type KitPerson = { id: string; name: string; avatar?: string }

/** Each service's params and result (section 7k). */
export type KitHostServices = {
  'file.pick': [KitFilesPickParams, { files: KitFileStat[] }]
  'image.insert': [{ accept?: string[] }, { image: { name: string; mime: string; bytes: ArrayBuffer } | null }]
  'people.mention': [{ query: string; limit?: number }, { people: KitPerson[] }]
  'people.notify': [{ people: string[]; message: string; anchor?: KitCommentAnchor }, { notified: string[] }]
  'share.open': [Record<string, never>, { done: boolean }]
  'file.rename': [{ name?: string }, { name: string | null }]
  'file.saveAs': [{ name?: string; format?: string; bytes: ArrayBuffer }, { path: string | null }]
  'access.request': [{ perm: 'edit' | 'comment' }, { requested: boolean }]
  'editor.close': [Record<string, never>, { closed: boolean }]
  'comment.create': [{ anchor: KitCommentAnchor; text?: string }, { thread: string | null }]
  /** File ▸ New: the host's new-document flow (CM-S1); `done` is false when the person cancelled. */
  'file.new': [Record<string, never>, { done: boolean }]
  /** File ▸ Open…: the host's open dialog or quick open (CM-S1). */
  'file.open': [Record<string, never>, { done: boolean }]
  /** File ▸ Move to…: the host asks where and moves the document (CM-S1). */
  'file.move': [Record<string, never>, { done: boolean }]
  /** File ▸ Show in Finder / Explorer: the host shows the document in the system's file manager (CM-S1). */
  'file.reveal': [Record<string, never>, { done: boolean }]
  /** File ▸ Version history: the host opens the document's history (CM-S1). */
  'file.history': [Record<string, never>, { done: boolean }]
  /** File ▸ Delete: the host confirms, deletes the document and closes the editor (CM-S1). */
  'file.delete': [Record<string, never>, { done: boolean }]
  /**
   * Keeps an attachment (a picture, a file) in the host's asset store, addressed by the SHA-256 of
   * its bytes; the document refers to it as `kition-asset:<hash>` and never holds the bytes.
   * Storing bytes the store already has stores nothing new.
   */
  'asset.put': [{ bytes: ArrayBuffer; mime: string; name?: string }, { hash: string }]
  /**
   * File ▸ Send a Copy…: the host packs the document with every asset it refers to into one file
   * (the document's own extension; a ZIP inside) and hands it on (save, mail, share sheet).
   */
  'file.sendCopy': [Record<string, never>, { done: boolean }]
  /** The bytes of an asset by its hash; `null` when the store does not have it. */
  'asset.get': [{ hash: string }, { asset: { bytes: ArrayBuffer; mime: string } | null }]
  /**
   * Edit ▸ Paste from a kit's menu, ribbon or context menu: what the system clipboard holds, read
   * by the host natively. A page script cannot start a trusted paste, and the web clipboard API
   * answers a copied file as its icon; the host reads the files themselves. Empty `files` and no
   * `text` or `html` when the clipboard holds nothing the host can give.
   */
  'clipboard.read': [Record<string, never>, KitClipboardContent]
  /**
   * The templates the host lets this person start a document of this kit from (`KitTemplates 1.0`
   * TH1), in the host's order. Sent from the gesture that opens the New dialog, and again while it
   * shows (UI-V1). Both sides check the answer (`parseTemplateList`, UI-V9).
   */
  'template.list': [Record<string, never>, KitTemplateList]
  /** One template: its document, or a package of it with its attachments (TA6). An unknown or forbidden `id` is `not-found`. */
  'template.read': [{ id: string }, KitTemplate]
  /**
   * File ▸ Save as Template…: the host keeps `bytes` as a template once the person confirms it in
   * the host's own dialog (UI-V5; `name` is a suggestion); a package when the document refers to
   * attachments (TA9). Needs `download` or `export` (UI-V4); declined is `cancelled`.
   */
  'template.save': [{ name: string; bytes: ArrayBuffer }, { id: string }]
}

/** One template the host lists (`template.list`, UI-V9): `name` and `category` are plain text; `thumbnail` a `data:` picture. */
export type KitTemplateEntry = { id: string; name: string; thumbnail?: string; category?: string }
export type KitTemplateList = { templates: KitTemplateEntry[] }
/** A template as `template.read` answers it: its display name (a last segment) and its bytes. */
export type KitTemplate = { name: string; bytes: ArrayBuffer }

/** The limits of a template list (UI-V9). */
export const TEMPLATE_LIST_LIMIT = 1000
export const TEMPLATE_ID_LIMIT = 256
export const TEMPLATE_NAME_LIMIT = 255
export const TEMPLATE_CATEGORY_LIMIT = 100
export const TEMPLATE_THUMBNAIL_LIMIT = 262144

const TEMPLATE_THUMBNAIL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/

/**
 * Whether `url` is a template thumbnail a kit shows (UI-V9, TH3): a base64 `data:` URL of a PNG,
 * JPEG or WebP picture, at most 262 144 characters. Anything else (a web address, a `blob:` URL,
 * another type, a longer one) is shown without a picture, and never fetched.
 */
export function isTemplateThumbnail(url: unknown): url is string {
  return typeof url === 'string' && url.length <= TEMPLATE_THUMBNAIL_LIMIT && TEMPLATE_THUMBNAIL.test(url)
}

/** A template's display name (UI-V9): 1 to 255 characters of one line, a last segment (no `/` or `\\`, not `.` or `..`). */
export function isTemplateName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= TEMPLATE_NAME_LIMIT && isLineText(name) && !/[/\\]/.test(name) && name !== '.' && name !== '..'
}

const isTemplateId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= TEMPLATE_ID_LIMIT && isLineText(id)

/**
 * `value` as a template list both sides trust (`template.list`, UI-V9): `null` for anything not a
 * `{ templates: [...] }` of at most 1 000 entries. An entry without a valid `id` (1 to 256
 * characters) or `name` (1 to 255), or with a `category` over 100 characters, is left out; a
 * thumbnail that is not a `data:` PNG, JPEG or WebP picture within its limit is dropped and the
 * entry kept without a picture. `name` and `category` are plain text, shown as text only.
 */
export function parseTemplateList(value: unknown): KitTemplateList | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const list = (value as { templates?: unknown }).templates
  if (!Array.isArray(list) || list.length > TEMPLATE_LIST_LIMIT) return null
  const templates: KitTemplateEntry[] = []
  const seen = new Set<string>()
  for (const item of list as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const { id, name, thumbnail, category } = item as Record<string, unknown>
    if (!isTemplateId(id) || seen.has(id) || typeof name !== 'string' || name.length === 0 || name.length > TEMPLATE_NAME_LIMIT || !isLineText(name)) continue
    if (category !== undefined && (typeof category !== 'string' || category.length > TEMPLATE_CATEGORY_LIMIT || !isLineText(category))) continue
    seen.add(id)
    templates.push({ id, name, ...(isTemplateThumbnail(thumbnail) ? { thumbnail } : {}), ...(typeof category === 'string' && category ? { category } : {}) })
  }
  return { templates }
}

/** `value` as a template a kit trusts (`template.read`, UI-V9): a display name and `ArrayBuffer` bytes; `null` otherwise. */
export function parseTemplate(value: unknown): KitTemplate | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { name, bytes } = value as Record<string, unknown>
  if (!isTemplateName(name) || Object.prototype.toString.call(bytes) !== '[object ArrayBuffer]') return null
  return { name, bytes: bytes as ArrayBuffer }
}

/** The reasons a template is refused besides a host service's (`KitTemplates 1.0` section 10): no format the kit instantiates, or bytes that do not read. */
export const TEMPLATE_ERROR_REASONS = ['template-unsupported', 'template-invalid'] as const
export type KitTemplateErrorReason = (typeof TEMPLATE_ERROR_REASONS)[number]
export type KitServiceParams<S extends KitHostService = KitHostService> = { [K in S]: { service: K; params: KitHostServices[K][0] } }[S]
export type KitServiceResult<S extends KitHostService = KitHostService> = KitHostServices[S][1]

/** An asset's address in a document: `kition-asset:` and the lowercase hex SHA-256 of its bytes. */
export const ASSET_REF_PREFIX = 'kition-asset:'
export const ASSET_HASH = /^[0-9a-f]{64}$/

/** `kition-asset:<hash>` for `hash`. */
export function assetRef(hash: string) {
  return `${ASSET_REF_PREFIX}${hash}`
}

/** The hash an asset reference names, or `null` for anything else. */
export function assetHashOf(ref: string): string | null {
  if (!ref.startsWith(ASSET_REF_PREFIX)) return null
  const hash = ref.slice(ASSET_REF_PREFIX.length).toLowerCase()
  return ASSET_HASH.test(hash) ? hash : null
}

/**
 * `value` as clipboard content a kit trusts (`clipboard.read`, UI-V3): each file with a name and a
 * type of one line and `ArrayBuffer` bytes, text and HTML as strings. A malformed file is left out;
 * anything else malformed answers `null`.
 */
export function parseClipboardContent(value: unknown): KitClipboardContent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (record.files !== undefined && !Array.isArray(record.files)) return null
  const files: KitClipboardFile[] = []
  for (const item of (record.files ?? []) as unknown[]) {
    const file = item as Record<string, unknown> | null
    if (!file || typeof file !== 'object') continue
    const { name, mime, bytes } = file
    if (typeof name !== 'string' || name.length > 256 || !isLineText(name)) continue
    if (typeof mime !== 'string' || mime.length > 128 || !isLineText(mime)) continue
    if (!(bytes instanceof ArrayBuffer)) continue
    files.push({ name, mime, bytes })
  }
  const content: KitClipboardContent = { files }
  for (const key of ['text', 'html'] as const) {
    if (record[key] === undefined) continue
    if (typeof record[key] !== 'string') return null
    if (record[key]) content[key] = record[key] as string
  }
  return content
}

/** The reasons a `host/service` is refused (`error.data.reason` of a `-32000`, UI-V1). */
export const SERVICE_ERROR_REASONS = ['not-allowed', 'no-gesture', 'cancelled', 'not-found', 'failed'] as const
export type KitServiceErrorReason = (typeof SERVICE_ERROR_REASONS)[number]

/**
 * Which services a document's permissions allow (UI-V4): comments, mentions and notices need
 * comment rights, inserting and renaming need edit rights, save-as needs download or export,
 * sharing needs share; moving and deleting the file and reading the clipboard need edit rights; requesting access,
 * closing, and the host's new, open, reveal and history need nothing. Listing and reading templates
 * need nothing; saving one as a template needs download or export, as save-as does (`KitTemplates 1.0` TH7).
 */
export function serviceAllowed(service: KitHostService, document: { readOnly?: boolean; comments?: { canComment?: boolean } | null; permissions?: unknown }) {
  const edit = document.readOnly !== true
  const comment = edit || document.comments?.canComment === true
  const take = parseDocumentPermissions(document.permissions)
  switch (service) {
    case 'comment.create':
    case 'people.mention':
    case 'people.notify':
      return comment
    case 'file.pick':
    case 'image.insert':
    case 'file.rename':
    case 'file.move':
    case 'file.delete':
    case 'asset.put':
    case 'clipboard.read':
      return edit
    case 'file.saveAs':
    case 'template.save':
      return take.download || take.export
    case 'share.open':
      return take.share
    case 'access.request':
    case 'editor.close':
    case 'file.new':
    case 'file.open':
    case 'file.reveal':
    case 'file.history':
    case 'asset.get':
    case 'file.sendCopy':
    case 'template.list':
    case 'template.read':
      return true
  }
}

/** Limits a host checks a service's params against (UI-V3). */
export const SERVICE_MESSAGE_LIMIT = 2000
export const SERVICE_PEOPLE_LIMIT = 256

/**
 * A comment anchor (section 7k; `KitCommon 1.0` CM-C3; `KitModel` M23): where a thread is, the same
 * structure in every kit, in the host and in a document's `CommentThread.anchor`. `ids` are the
 * objects the thread is on (`KitPointer 1.0` PT7), `field` the field of the object when the anchor is
 * inside one, `range` a range of text or cells in that field, `point` a point in document units
 * relative to the object or the page, `page` the page, slide, sheet or artboard, `quote` the
 * anchored text (shown when the anchor is gone), `label` a short name of the place ("B4", "Slide 3").
 * Where a kit has them: `area` a rectangle in the units of `point` (a selection's bounds in an
 * image), `time` a time on the composition's or sequence's time in ticks, and `node` a node of the
 * kit's own tree by its number, when no object of the KDM state stands for it (a design's layer).
 * An anchor names `ids`, a `page`, or both.
 */
export type KitCommentAnchor = {
  ids?: string[]
  field?: string
  range?: { start: number; end: number }
  point?: { x: number; y: number }
  area?: { x: number; y: number; width: number; height: number }
  page?: string
  quote?: string
  label?: string
  time?: number
  node?: number
}
export type KitShownThread = { id: string; anchor: KitCommentAnchor; resolved: boolean; count: number }

export const ANCHOR_IDS_LIMIT = 256
export const ANCHOR_TEXT_LIMIT = 500

// eslint-disable-next-line no-control-regex
const LINE_CONTROL = /[\u0000-\u001f\u007f-\u009f]/
// eslint-disable-next-line no-control-regex
const TEXT_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/
/** Bidirectional overrides and isolates, which make text read other than it is (UI-V3). */
const BIDI_CONTROL = /[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/
/** One line of text a host shows: no control or bidirectional formatting characters. */
const isLineText = (text: string) => !LINE_CONTROL.test(text) && !BIDI_CONTROL.test(text)
/** Text that may hold lines and tabs, but no other control or bidirectional formatting characters. */
const isBodyText = (text: string) => !TEXT_CONTROL.test(text) && !BIDI_CONTROL.test(text)

/**
 * `value` as a comment anchor both sides trust (UI-V3): 1 to 256 string ids and a page of one line
 * (at least one of the two), a field of one line, a well-formed range, a point of finite numbers, an
 * area of finite numbers with a size not below zero, a time and a node that are safe integers (a node
 * not below zero), a quote and label of at most 500 characters; anything malformed is `null`, and
 * keys it does not know are left out. A member given as `null` is one not given (left out), as the
 * Rust `comments_part::check_anchor` reads it.
 */
export function parseCommentAnchor(value: unknown): KitCommentAnchor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, member]) => member !== null))
  const anchor: KitCommentAnchor = {}
  const line = (text: unknown, limit: number) => typeof text === 'string' && text.length > 0 && text.length <= limit && isLineText(text)
  if (record.ids !== undefined) {
    const ids = Array.isArray(record.ids) ? record.ids : []
    if (!ids.length || ids.length > ANCHOR_IDS_LIMIT || !ids.every((id) => line(id, 256))) return null
    anchor.ids = ids as string[]
  }
  if (record.field !== undefined) {
    if (!line(record.field, 256)) return null
    anchor.field = record.field as string
  }
  const range = record.range as { start?: unknown; end?: unknown } | undefined
  if (range !== undefined) {
    const { start, end } = range ?? {}
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || (start as number) < 0 || (end as number) < (start as number)) return null
    anchor.range = { start: start as number, end: end as number }
  }
  const point = record.point as { x?: unknown; y?: unknown } | undefined
  if (point !== undefined) {
    const { x, y } = point ?? {}
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null
    anchor.point = { x, y }
  }
  const area = record.area as { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | undefined
  if (area !== undefined) {
    const { x, y, width, height } = area ?? {}
    const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
    if (!finite(x) || !finite(y) || !finite(width) || !finite(height) || width < 0 || height < 0) return null
    anchor.area = { x, y, width, height }
  }
  if (record.time !== undefined) {
    if (!Number.isSafeInteger(record.time)) return null
    anchor.time = record.time as number
  }
  if (record.node !== undefined) {
    if (!Number.isSafeInteger(record.node) || (record.node as number) < 0) return null
    anchor.node = record.node as number
  }
  if (record.page !== undefined) {
    if (!line(record.page, 256)) return null
    anchor.page = record.page as string
  }
  for (const key of ['quote', 'label'] as const) {
    const text = record[key]
    if (text === undefined) continue
    if (typeof text !== 'string' || text.length > ANCHOR_TEXT_LIMIT || !(key === 'label' ? isLineText(text) : isBodyText(text))) return null
    anchor[key] = text
  }
  return anchor.ids || anchor.page !== undefined ? anchor : null
}

/**
 * The comments part of a document's data, `comments.json` (document-data standard section 5;
 * section 7, UI-R8): the threads as `comment.list` reads them, with each comment's mentions.
 * `role` says which copy is authoritative: `home` for a file whose format has no place for comments
 * (`.md`, `.html`, `.dxf`; the part is their home), `mirror` for one that holds them (the file
 * wins). `file.sha256` is the SHA-256 of the file's content when the part was written (lowercase
 * hex). A host reads it without the kit (an inbox, unread counts, search). The Rust
 * `kition_kdm::comments_part` is the same format with the same checks.
 */
export type KitionComments = { format: typeof KITION_COMMENTS_FORMAT; role: 'home' | 'mirror'; file: { sha256: string }; threads: KitionCommentThread[] }
/** One thread of the comments part: `id` is `thread:…` for a kit on the shared comment commands; `anchor` is kept as the kit stores it. */
export type KitionCommentThread = { id: string; anchor: KitCommentAnchor & Record<string, unknown>; resolved: boolean; orphaned?: boolean; comments: KitionComment[] }
/** One comment of the comments part: `id` is `comment:…` for a kit on the shared comment commands; `mentions` as `kdm.CommentMentions`. */
export type KitionComment = { id: string; author: string; name?: string; body: string; created?: string; mentions?: Array<{ person: string; name: string; start: number; length: number }> }

export const KITION_COMMENTS_FORMAT = 'kition-comments/1'
/** The largest comments part, in bytes of JSON (UTF-8). */
export const COMMENTS_PART_LIMIT = 8 * 1024 * 1024
/** The most threads a comments part holds, and the most comments of one thread. */
export const COMMENTS_PART_THREADS_LIMIT = 10_000
export const COMMENTS_PART_COMMENTS_LIMIT = 1_000
/** The longest id, author and `created`, in UTF-16 code units; the longest body and name, in characters. */
export const COMMENTS_PART_ID_LIMIT = 256
export const COMMENTS_PART_BODY_LIMIT = 10_000
export const COMMENTS_PART_NAME_LIMIT = 200

/** Whether `mentions` fit `body`: each names a person, covers 1+ units inside it, between characters, `@` and its name (letter case aside), and none overlaps another. */
function mentionsFit(body: string, mentions: Array<{ person: string; name: string; start: number; length: number }>) {
  const bounds = new Set<number>([0])
  let at = 0
  for (const char of body) {
    at += char.length
    bounds.add(at)
  }
  let end = 0
  for (const mention of [...mentions].sort((a, b) => a.start - b.start)) {
    const stop = mention.start + mention.length
    if (!mention.person.trim() || mention.length < 1 || stop > at || !bounds.has(mention.start) || !bounds.has(stop) || mention.start < end) return false
    // It covers `@` followed by its name, letter case aside (KitCommon CM-C13, as the Rust reader checks).
    if (!mention.name.trim() || body.slice(mention.start, stop).toLowerCase() !== `@${mention.name}`.toLowerCase()) return false
    end = stop
  }
  return true
}

/** `text` up to the last character within `limit`, each as long as `length` says. */
function shorten(text: string, limit: number, length: (char: string) => number) {
  let used = 0
  let end = 0
  for (const char of text) {
    used += length(char)
    if (used > limit) return text.slice(0, end)
    end += char.length
  }
  return text
}
const units = (char: string) => char.length
const one = () => 1

const inBody = (char: string) => char === '\r' || isBodyText(char)

/**
 * `anchor` with a `quote` and a `label` up to where `parseCommentAnchor` takes them: over 500 units, or at
 * a character it refuses. What it is on may be a whole chapter, and is told by the rest of it.
 */
export function fitCommentAnchor<A extends object>(anchor: A): A {
  const fitted = { ...anchor } as Record<string, unknown>
  for (const [key, allowed] of [['quote', inBody], ['label', isLineText]] as const) {
    const text = fitted[key]
    if (typeof text !== 'string') continue
    const chars = [...text]
    const refused = chars.findIndex((char) => !allowed(char))
    const kept = shorten(refused < 0 ? text : chars.slice(0, refused).join(''), ANCHOR_TEXT_LIMIT, units)
    if (kept) fitted[key] = kept
    else delete fitted[key]
  }
  return fitted as A
}

/**
 * `threads` (a `comment.list` answer) with their text as a comments part holds it, for
 * `parseKitionComments` refuses the whole part for one thread: its anchor as `fitCommentAnchor` gives
 * it, a comment's text, name and author up to their limit; a control or bidirectional formatting
 * character of a comment becomes a space of no width, and one of a name is left out. The Rust
 * `KitionComments::from_list` does the same. What is not text stays as it is, for
 * `parseKitionComments` to judge.
 */
export function fitComments(threads: unknown[]): unknown[] {
  const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  const named = (text: string) => [...text].filter(isLineText).join('')
  const fitComment = (comment: unknown) => {
    if (!isObject(comment)) return comment
    const fitted = { ...comment }
    if (typeof comment.author === 'string') fitted.author = shorten(named(comment.author), COMMENTS_PART_ID_LIMIT, units)
    if (typeof comment.name === 'string') fitted.name = shorten(named(comment.name), COMMENTS_PART_NAME_LIMIT, one)
    if (typeof comment.body !== 'string') return fitted
    // Each is one unit long, as the space is: the mentions stay where they are.
    const body = [...shorten(comment.body, COMMENTS_PART_BODY_LIMIT, one)].map((char) => (inBody(char) ? char : '\u200b')).join('')
    if (body === comment.body) return fitted
    fitted.body = body
    if (Array.isArray(comment.mentions)) fitted.mentions = comment.mentions.filter((mention) => !isMention(mention) || mentionsFit(body, [mention]))
    return fitted
  }
  return threads.map((thread) => {
    if (!isObject(thread)) return thread
    const fitted = { ...thread }
    if (isObject(thread.anchor)) fitted.anchor = fitCommentAnchor(thread.anchor)
    if (Array.isArray(thread.comments)) fitted.comments = thread.comments.map(fitComment)
    return fitted
  })
}

type Mention = NonNullable<KitionComment['mentions']>[number]
function isMention(value: unknown): value is Mention {
  const { person, name, start, length } = (value ?? {}) as Record<string, unknown>
  return typeof person === 'string' && typeof name === 'string' && Number.isSafeInteger(start) && Number.isSafeInteger(length) && (start as number) >= 0
}

/** The members of an anchor `parseCommentAnchor` checks. */
const ANCHOR_MEMBERS = new Set(['ids', 'field', 'range', 'point', 'area', 'page', 'quote', 'label', 'time', 'node'])

/**
 * A stored anchor as written, a kit's own members too, without the members `parseCommentAnchor`
 * checks that are given as `null` (members not given): what reads the part never sees a `null`
 * where its type says a value or nothing.
 */
function storedAnchor(anchor: Record<string, unknown>): KitionCommentThread['anchor'] {
  return Object.fromEntries(Object.entries(anchor).filter(([key, member]) => member !== null || !ANCHOR_MEMBERS.has(key))) as KitionCommentThread['anchor']
}

/**
 * `value` as a comments part both sides trust, or `null`: the format, a 64-digit lowercase hex
 * `file.sha256`, at most 10,000 threads of 1 to 1,000 comments, ids of one line (each once), each
 * anchor as `parseCommentAnchor` checks it (kept as written, a kit's own members too, less the
 * checked members given as `null`, `storedAnchor`), bodies,
 * names and authors within their limits, mentions that fit their body; members it does not know
 * are left out. The whole part is refused for one problem, as the Rust `comments_part::parse` does.
 */
export function parseKitionComments(value: unknown): KitionComments | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const file = record.file as { sha256?: unknown } | null | undefined
  if (record.format !== KITION_COMMENTS_FORMAT || (record.role !== 'home' && record.role !== 'mirror')) return null
  if (!file || typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(file.sha256)) return null
  if (!Array.isArray(record.threads) || record.threads.length > COMMENTS_PART_THREADS_LIMIT) return null
  const line = (text: unknown, limit: number): text is string => typeof text === 'string' && text.length > 0 && text.length <= limit && isLineText(text)
  const ids = new Set<string>()
  const once = (id: unknown): id is string => line(id, COMMENTS_PART_ID_LIMIT) && !ids.has(id) && Boolean(ids.add(id))
  const threads: KitionCommentThread[] = []
  for (const item of record.threads as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const thread = item as Record<string, unknown>
    if (!once(thread.id) || !parseCommentAnchor(thread.anchor)) return null
    if (thread.resolved !== undefined && typeof thread.resolved !== 'boolean') return null
    if (!Array.isArray(thread.comments) || !thread.comments.length || thread.comments.length > COMMENTS_PART_COMMENTS_LIMIT) return null
    const comments: KitionComment[] = []
    for (const entry of thread.comments as unknown[]) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
      const comment = entry as Record<string, unknown>
      if (!once(comment.id) || typeof comment.author !== 'string' || comment.author.length > COMMENTS_PART_ID_LIMIT || !isLineText(comment.author)) return null
      if (typeof comment.body !== 'string' || [...comment.body].length > COMMENTS_PART_BODY_LIMIT || !isBodyText(comment.body.replace(/\r/g, ''))) return null
      if (comment.name !== undefined && comment.name !== null && (typeof comment.name !== 'string' || [...comment.name].length > COMMENTS_PART_NAME_LIMIT || !isLineText(comment.name))) return null
      if (comment.created !== undefined && comment.created !== null && !line(comment.created, COMMENTS_PART_ID_LIMIT)) return null
      const mentions = comment.mentions ?? []
      if (!Array.isArray(mentions)) return null
      const read: NonNullable<KitionComment['mentions']> = []
      for (const mention of mentions as unknown[]) {
        if (!isMention(mention)) return null
        read.push({ person: mention.person, name: mention.name, start: mention.start, length: mention.length })
      }
      if (!mentionsFit(comment.body, read)) return null
      comments.push({
        id: comment.id,
        author: comment.author,
        ...(typeof comment.name === 'string' ? { name: comment.name } : {}),
        body: comment.body,
        ...(typeof comment.created === 'string' ? { created: comment.created } : {}),
        ...(read.length ? { mentions: read.sort((a, b) => a.start - b.start) } : {}),
      })
    }
    threads.push({ id: thread.id, anchor: storedAnchor(thread.anchor as Record<string, unknown>), resolved: thread.resolved === true, ...(thread.orphaned === true ? { orphaned: true } : {}), comments })
  }
  return { format: KITION_COMMENTS_FORMAT, role: record.role, file: { sha256: file.sha256 }, threads }
}

/**
 * What a read of a document's stored data (`host/kdmStateRead`'s answer) gives, decided once for
 * every path that reads it (the editor opening its document, its read again after a data conflict,
 * an embedding page and the gateway page answering for their store):
 * - `readable`: nothing is stored (`null`), the comments part alone (`{ comments }`, a part that
 *   checks), or a complete KDM state (`snapshot` and `blobs` bytes, a string `fileStamp`) with no
 *   part, `comments: null`, or a part that checks. `answer` is it, as checked.
 * - not readable: anything else, a KDM state without `snapshot`, a part that does not check, a
 *   falsy value that is not `null`. It is stored data that cannot be read, never "none": the
 *   session writes nothing over it (document-data D5). `comments` is the comments part when it
 *   checks on its own while the KDM state does not, so the kit still reconciles it (D19).
 */
export type StoredDocumentDataCheck =
  | { readable: true; answer: KdmStateAndComments | StoredCommentsOnly | null }
  | { readable: false; problem: string; comments: KitionComments | null }

export function checkStoredDocumentData(value: unknown): StoredDocumentDataCheck {
  if (value === null) return { readable: true, answer: null }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { readable: false, problem: 'the stored document data is not an object', comments: null }
  const record = value as Record<string, unknown>
  const comments = record.comments == null ? null : parseKitionComments(record.comments)
  if (record.comments != null && !comments) return { readable: false, problem: 'the stored comments part is not a kition-comments/1 part', comments: null }
  if (!('snapshot' in record) && !('blobs' in record) && !('fileStamp' in record)) {
    return comments ? { readable: true, answer: { comments } } : { readable: false, problem: 'the stored document data holds neither a KDM state nor a comments part', comments: null }
  }
  if (!(isArrayBuffer(record.snapshot) && isArrayBuffer(record.blobs) && typeof record.fileStamp === 'string')) {
    return { readable: false, problem: 'the stored KDM state lacks its snapshot or blobs bytes, or its fileStamp string', comments }
  }
  return { readable: true, answer: { snapshot: record.snapshot, blobs: record.blobs, fileStamp: record.fileStamp, comments } }
}

/** `error.data.reason` of a `host/kdmStateRead` that failed because the stored data cannot be read (code -32000). */
export const DOCUMENT_DATA_UNREADABLE = 'unreadable'

/**
 * The failure a host answers `host/kdmStateRead` with when the stored data cannot be read
 * (`checkStoredDocumentData`, or a store that cannot give the KDM state whole): the kit opens the
 * file and writes nothing over the data. `comments`, the part when it checks on its own, goes with
 * it so the kit still reconciles it (D19).
 */
export function unreadableDocumentData(problem: string, comments: KitionComments | null = null) {
  return new KitRpcError(-32000, problem, { reason: DOCUMENT_DATA_UNREADABLE, ...(comments ? { comments } : {}) })
}

/** The comments part a failed `host/kdmStateRead` (`unreadableDocumentData`) still gives, checked; `null` when it gives none. */
export function unreadableDocumentDataComments(error: unknown): KitionComments | null {
  if (!(error instanceof KitRpcError) || typeof error.data !== 'object' || error.data === null) return null
  const data = error.data as { reason?: unknown; comments?: unknown }
  return data.reason === DOCUMENT_DATA_UNREADABLE && data.comments != null ? parseKitionComments(data.comments) : null
}

/**
 * Checks a `host/service` request against UI-V3: a defined service and its params' shapes and
 * limits. Answers the params as checked, or `null`.
 */
export function parseServiceParams(value: unknown): KitServiceParams | null {
  const record = value as { service?: unknown; params?: unknown } | null
  if (!record || typeof record !== 'object' || !(HOST_SERVICES as readonly unknown[]).includes(record.service)) return null
  const service = record.service as KitHostService
  const params = (record.params ?? {}) as Record<string, unknown>
  if (typeof params !== 'object' || Array.isArray(params)) return null
  const optionalString = (key: string, max = 256, body = false) => params[key] === undefined || (typeof params[key] === 'string' && (params[key] as string).length <= max && (body ? isBodyText : isLineText)(params[key] as string))
  switch (service) {
    case 'file.pick':
      return typeof params.purpose === 'string' && Array.isArray(params.accept) && params.accept.every((item) => typeof item === 'string') ? ({ service, params } as KitServiceParams) : null
    case 'image.insert':
      return params.accept === undefined || (Array.isArray(params.accept) && params.accept.every((item) => typeof item === 'string')) ? ({ service, params } as KitServiceParams) : null
    case 'people.mention':
      return typeof params.query === 'string' && params.query.length <= 256 && isLineText(params.query) && (params.limit === undefined || (Number.isSafeInteger(params.limit) && (params.limit as number) > 0 && (params.limit as number) <= 100)) ? ({ service, params } as KitServiceParams) : null
    case 'people.notify': {
      const people = params.people
      const ok = Array.isArray(people) && people.length > 0 && people.length <= SERVICE_PEOPLE_LIMIT && people.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 256 && isLineText(id)) && typeof params.message === 'string' && params.message.length <= SERVICE_MESSAGE_LIMIT && isBodyText(params.message)
      if (!ok) return null
      if (params.anchor === undefined) return { service, params } as KitServiceParams
      const anchor = parseCommentAnchor(params.anchor)
      return anchor ? ({ service, params: { ...params, anchor } } as KitServiceParams) : null
    }
    case 'share.open':
    case 'editor.close':
    case 'file.new':
    case 'file.open':
    case 'file.move':
    case 'file.reveal':
    case 'file.history':
    case 'file.delete':
    case 'file.sendCopy':
    case 'clipboard.read':
    case 'template.list':
      return { service, params: {} } as KitServiceParams
    case 'template.read':
      return isTemplateId(params.id) ? ({ service, params: { id: params.id } } as KitServiceParams) : null
    case 'template.save':
      return Object.prototype.toString.call(params.bytes) === '[object ArrayBuffer]' && isTemplateName(params.name) ? ({ service, params: { name: params.name, bytes: params.bytes } } as KitServiceParams) : null
    case 'file.rename':
      return optionalString('name') ? ({ service, params } as KitServiceParams) : null
    case 'file.saveAs':
      return params.bytes instanceof ArrayBuffer && optionalString('name') && optionalString('format', 32) ? ({ service, params } as KitServiceParams) : null
    case 'access.request':
      return params.perm === 'edit' || params.perm === 'comment' ? ({ service, params } as KitServiceParams) : null
    case 'asset.put':
      return params.bytes instanceof ArrayBuffer && typeof params.mime === 'string' && params.mime.length <= 128 && isLineText(params.mime) && optionalString('name') ? ({ service, params } as KitServiceParams) : null
    case 'asset.get':
      return typeof params.hash === 'string' && ASSET_HASH.test(params.hash) ? ({ service, params: { hash: params.hash } } as KitServiceParams) : null
    case 'comment.create': {
      const anchor = parseCommentAnchor(params.anchor)
      return anchor && optionalString('text', SERVICE_MESSAGE_LIMIT, true) ? ({ service, params: { ...params, anchor } } as KitServiceParams) : null
    }
  }
}

/**
 * Opening (capabilities `open-file` and `open-url`, section 7i; KitLinks 1.0
 * section 5): the kit asks the host to open a workspace file or a web address, only from a
 * person's gesture (OP1, OP6). `linkRef` names the target as the document stores it: a path
 * relative to the document's folder or a bare name, which the host resolves first (LR4), and
 * `fileId`, the file id the host that wrote the link gives the target (document-data D17): only a
 * hint, valid within that host, to follow a rename when the path no longer resolves.
 */
export type KitLinkRef = { path?: string; name?: string; fileId?: string }
/** `host/open`: `view` is where to show the target (OP3); `create` makes a missing target first (OP4), with `kit` picking the kit when several create its extension. */
export type KitOpenParams = { link: KitLinkRef; view?: KitView; placement?: 'tab' | 'beside'; create?: { kit?: string } }
/** `opened` is `false` when the person cancelled a confirmation (OP8). */
export type KitOpenResult = { opened: boolean }

/** The reasons a `host/open` or `host/openUrl` is refused (`error.data.reason` of a `-32000`; KitLinks 1.0 section 5). */
export const OPEN_ERROR_REASONS = ['not-found', 'no-gesture', 'no-kit', 'not-allowed'] as const
export type KitOpenErrorReason = (typeof OPEN_ERROR_REASONS)[number]

/** The only schemes a host opens (OP7); every other is refused as `not-allowed`. */
export const OPEN_URL_SCHEMES = ['https:', 'http:', 'mailto:'] as const

/** Whether `url` is an absolute address with a scheme a host may open (OP7). */
export function isOpenableUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !url) return false
  try {
    return (OPEN_URL_SCHEMES as readonly string[]).includes(new URL(url).protocol)
  } catch {
    return false
  }
}

/** A `linkRef` checked: only non-empty string members, at least one of them; `null` otherwise. */
export function parseLinkRef(value: unknown): KitLinkRef | null {
  if (!isRecord(value)) return null
  const link: KitLinkRef = {}
  for (const key of ['path', 'name', 'fileId'] as const) {
    if (typeof value[key] === 'string' && value[key]) link[key] = value[key] as string
  }
  return Object.keys(link).length ? link : null
}

/** The kinds of link a document stores (`KitLinks 1.0` section 2). */
export const LINK_KINDS = ['link', 'embed', 'card', 'media'] as const
export type KitLinkKind = (typeof LINK_KINDS)[number]
/**
 * One outgoing link of a document (`KitLinks 1.0` section 2): its id in the document, its kind, its
 * target (a document-relative path or a bare name, with the host's `fileId` hint; HC-P2) and its text.
 */
export type KitLink = { id: string; kind: KitLinkKind; target: KitLinkRef; text?: string }
/** The most links one `links/changed` carries (UI-N1). */
export const LINKS_CHANGED_LIMIT = 10_000
/** The longest `text` of a link (UI-N1). */
export const LINK_TEXT_LIMIT = 200

/**
 * Whether `path` is a document-relative workspace path (HC-P2, UI-N1): not absolute, no drive, no
 * scheme, no backslash, no empty or `.` segment; `..` segments are allowed (a sibling folder).
 */
export function isDocumentRelativePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('\0') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)) return false
  return path.split('/').every((segment) => segment !== '' && segment !== '.')
}

/**
 * `links/changed`'s links checked (UI-N1): at most 10,000; each with an id, a known kind and a
 * well-formed target (a `path` must be document-relative); `text` cut to 200 characters. A link
 * that is not well formed is left out; params that hold no list are `null`.
 */
export function parseLinksChanged(value: unknown): KitLink[] | null {
  if (!isRecord(value) || !Array.isArray(value.links)) return null
  const links: KitLink[] = []
  for (const item of value.links.slice(0, LINKS_CHANGED_LIMIT)) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id || !(LINK_KINDS as readonly unknown[]).includes(item.kind)) continue
    const target = parseLinkRef(item.target)
    if (!target || (target.path !== undefined && !isDocumentRelativePath(target.path))) continue
    const text = typeof item.text === 'string' ? item.text.slice(0, LINK_TEXT_LIMIT) : undefined
    links.push({ id: item.id, kind: item.kind as KitLinkKind, target, ...(text !== undefined ? { text } : {}) })
  }
  return links
}

/** `host/open`'s params checked: a well-formed link, and only the known members of each optional one; `null` without a link. */
export function parseOpenParams(value: unknown): KitOpenParams | null {
  if (!isRecord(value)) return null
  const link = parseLinkRef(value.link)
  if (!link) return null
  const view = parseKitView(value.view)
  const create = isRecord(value.create) ? (typeof value.create.kit === 'string' && value.create.kit ? { kit: value.create.kit } : {}) : null
  return { link, ...(view ? { view } : {}), placement: value.placement === 'beside' ? 'beside' : 'tab', ...(create ? { create } : {}) }
}

/**
 * Picking a file to link (capability `links-pick`, section 7i; rules UI-N2 to
 * UI-N4): the person chooses existing workspace files, which stay where they are. `accept` lists
 * extensions without the dot (at least one); `multiple` lets the person choose several.
 */
export type KitLinksPickParams = { purpose: string; accept: string[]; multiple?: boolean }
/** A file the person chose to link: `path` relative to the document's folder (HC-P2), `name` its last segment, `version` its stamp. */
export type KitPickedLink = { path: string; name: string; version: string | null }

/** `links/pick`'s params checked: a purpose, extensions without the dot (lowercased, at least one), and `multiple`; `null` otherwise. */
export function parseLinksPickParams(value: unknown): KitLinksPickParams | null {
  if (!isRecord(value) || typeof value.purpose !== 'string' || !Array.isArray(value.accept)) return null
  const accept: string[] = []
  for (const item of value.accept) {
    if (typeof item !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/.test(item)) return null
    if (!accept.includes(item.toLowerCase())) accept.push(item.toLowerCase())
  }
  if (!accept.length || accept.length > 64) return null
  return { purpose: value.purpose.slice(0, 200), accept, multiple: value.multiple === true }
}

/**
 * Workspace path `to` as the document at `documentPath` links it (HC-P2): relative to the
 * document's folder, with `../` where `to` is elsewhere (`../libraries/Icons.kdesign`).
 */
export function linkPathFrom(documentPath: string, to: string) {
  const parts = (path: string) => path.replace(/\\/g, '/').split('/').filter((part) => part && part !== '.')
  const from = parts(documentPath).slice(0, -1)
  const target = parts(to)
  let shared = 0
  while (shared < from.length && shared < target.length - 1 && from[shared] === target[shared]) shared += 1
  return [...from.slice(shared).map(() => '..'), ...target.slice(shared)].join('/')
}

/**
 * Describing a workspace file (capability `describe-file`, section 7i): whether the file at a
 * workspace path exists and which of the host's kits opens it, so a kit can show a file it links
 * (a card for `![[Title.kmotion]]`) without reading it. `kit.name` is the kit's short name
 * (`motion`), `kit.title` its title in the host (`Motion`); no `kit` when none opens the file.
 */
export type KitDescribedFile = { exists: boolean; kit?: { name: string; title: string } }

/** The longest `kit.name` and `kit.title` of a `host/describe` answer. */
export const DESCRIBE_TEXT_LIMIT = 100

/** A `host/describe` answer checked: `exists` a boolean, `kit` kept only with a non-empty one-line `name` and `title` (cut to 100 characters); `null` otherwise. */
export function parseDescribedFile(value: unknown): KitDescribedFile | null {
  if (!isRecord(value) || typeof value.exists !== 'boolean') return null
  const kit = value.kit
  const text = (item: unknown) => (typeof item === 'string' && item.trim() && isLineText(item) ? item.trim().slice(0, DESCRIBE_TEXT_LIMIT) : null)
  const name = isRecord(kit) ? text(kit.name) : null
  const title = isRecord(kit) ? text(kit.title) : null
  return { exists: value.exists, ...(name && title ? { kit: { name, title } } : {}) }
}

/** The reason a `host/open` or `host/openUrl` was refused, from the error the host answered; `null` for any other failure. */
export function openErrorReason(error: unknown): KitOpenErrorReason | null {
  if (!(error instanceof KitRpcError) || error.code !== -32000 || typeof error.data !== 'object' || error.data === null) return null
  const reason = (error.data as { reason?: unknown }).reason
  return (OPEN_ERROR_REASONS as readonly string[]).includes(reason as string) ? (reason as KitOpenErrorReason) : null
}

/**
 * Fetching a picture (capability `fetch-image`, section 7l): a picture the
 * person pasted or dropped by its web address (an `<img>` in pasted HTML). The kit loads nothing
 * from the network (UI-K1), so the host downloads it, from public addresses only, and answers its
 * bytes; the kit keeps them as it keeps a pasted file. `mime` is one of `FETCH_IMAGE_TYPES`.
 */
export type KitFetchImageResult = { bytes: ArrayBuffer; mime: KitFetchImageType }

/** The pictures a host answers `host/fetchImage` with; any other response is refused as `unsupported`. */
export const FETCH_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/avif'] as const
export type KitFetchImageType = (typeof FETCH_IMAGE_TYPES)[number]

/**
 * The reasons a `host/fetchImage` is refused (`error.data.reason` of a `-32000`): `not-allowed`
 * (not an `https:` or `http:` address, or one on the person's computer or local network),
 * `unsupported` (not a picture), `quota` (larger than the host keeps), `io-error` (the download
 * failed), `read-only` (the document is read-only).
 */
export const FETCH_IMAGE_ERROR_REASONS = ['not-allowed', 'unsupported', 'quota', 'io-error', 'read-only'] as const
export type KitFetchImageErrorReason = (typeof FETCH_IMAGE_ERROR_REASONS)[number]

/** Whether `url` is an absolute `https:` or `http:` address, the only ones a host fetches. */
export function isFetchableUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !url) return false
  try {
    return ['https:', 'http:'].includes(new URL(url).protocol)
  } catch {
    return false
  }
}

/** The reason a `host/fetchImage` was refused, from the error the host answered; `null` for any other failure. */
export function fetchImageErrorReason(error: unknown): KitFetchImageErrorReason | null {
  if (!(error instanceof KitRpcError) || error.code !== -32000 || typeof error.data !== 'object' || error.data === null) return null
  const reason = (error.data as { reason?: unknown }).reason
  return (FETCH_IMAGE_ERROR_REASONS as readonly string[]).includes(reason as string) ? (reason as KitFetchImageErrorReason) : null
}

/** The reason a `host/generate` or `host/action` was refused, from the error the host answered; `null` for any other failure. */
export function hostRequestErrorReason(error: unknown): KitGenerateErrorReason | KitActionErrorReason | null {
  if (!(error instanceof KitRpcError) || error.code !== -32000 || typeof error.data !== 'object' || error.data === null) return null
  const reason = (error.data as { reason?: unknown }).reason
  if ((GENERATE_ERROR_REASONS as readonly string[]).includes(reason as string)) return reason as KitGenerateErrorReason
  if ((ACTION_ERROR_REASONS as readonly string[]).includes(reason as string)) return reason as KitActionErrorReason
  return null
}

/** The most bytes one `ai/takeOutput` answers. */
export const OUTPUT_CHUNK_BYTES = 8 * 1024 * 1024

/** Requests the host sends, with their params and results. */
export type HostToKit = {
  'ui/initialize': [InitializeParams, InitializeResult]
  'document/state': [Record<string, never>, DocumentState]
  'document/save': [Record<string, never>, { saved: boolean; version: string | null }]
  /**
   * The engine's diagnostics on the document (capability `check`), errors first; `draft: true` checks the agent's draft.
   * An agent's check is the kit's agent face (`agentCheck()`), naming objects as `ai/inspect` does for it; `origin: 'system'` is the host's own check, the person's (`check()`).
   */
  'document/check': [{ draft?: boolean; origin?: 'system'; times?: AiTimes }, { diagnostics: KitDiagnostic[] }]
  /**
   * `draft: true` (capability `draft`) inspects, runs on, and previews the agent's draft instead of the live document; `ai/run` opens one if there is none.
   * `ai/inspect` with `origin: 'system'` is the host's own read: `details` is the person's editor state (the engine's `inspect()`), not the kit's agent face (`agentInspect()`).
   */
  'ai/inspect': [{ draft?: boolean; context?: AiStep['context']; part?: number; origin?: 'system'; times?: AiTimes }, Record<string, unknown>]
  /** `origin: 'system'` is the host's own read: the person's commands, each with the keys that run it (`shortcut`, `moreShortcuts`), rather than those the kit offers an agent. */
  'ai/commands': [{ query: string; origin?: 'system'; times?: AiTimes }, Array<Record<string, unknown>>]
  'ai/run': [AiRunParams, AiRunResult]
  /** (2.9, capability `changes`) The KDM state's version, base64, as Kit Process Protocol's `model.version`. */
  'ai/version': [Record<string, never>, { version: string }]
  /** Read-only kit callbacks, in the agent's call context (capability `premises`). */
  'ai/premise': [{ method: string; params: Record<string, unknown> }, unknown]
  /**
   * (2.9, capability `changes`) What changed since the version `since`, as Kit Process Protocol's
   * `model.changes`: the change set and the version now, or `changes: null` and why. `schema` is
   * the kit's, as for `model/describe`.
   */
  'ai/changes': [{ since: string; schema?: object }, { changes: Record<string, unknown> | null; unavailable?: string; version: string }]
  'ai/preview': [{ maxSize: number; draft?: boolean }, { png: string }]
  /**
   * (capability `outputs`) The next chunk of a file the last `ai/run` answered under a step's
   * `outputs` (engine contract E16), by the output's `id`: at most `max` bytes, 8 MiB when absent
   * and never more. Take chunks until the output's `size`; the kit then forgets it. The next
   * `ai/run` drops what nobody took. `draft: true` takes from the agent's draft.
   */
  'ai/takeOutput': [{ output: string; max?: number; draft?: boolean }, { bytes: ArrayBuffer }]
  /** The draft (capability `draft`, section 7d). */
  'draft/state': [Record<string, never>, DraftInfo]
  /** The agent asks for review; the agent may call it (through its host). */
  'draft/ready': [Record<string, never>, DraftInfo]
  /** Sends a draft back to the agent; the agent may call it. */
  'draft/reopen': [Record<string, never>, DraftInfo]
  'draft/compare': [{ maxSize?: number; schema?: object }, DraftComparison]
  /** The person's explicit approval only, never a model's: takes the draft into the document as one undo step, and closes it. */
  'draft/merge': [{ origin: DraftOrigin; schema?: object }, { merged: boolean; summary: DraftSummary }]
  /** The person's explicit approval only: drops the draft; the document is untouched. */
  'draft/discard': [Record<string, never>, DraftInfo]
  /** The editor's elements and their state (section 9). */
  'ui/elements': [Record<string, never>, KitUiElement[]]
  'history/showAuthors': [KitHistoryAuthor[], Record<string, never>]
  'history/clearAuthors': [Record<string, never>, Record<string, never>]
  'kdmState/touchedObjects': [{ batches: ArrayBuffer[] }, { objects: string[][] }]
  'kdmState/liveStart': [{ seq: number }, Record<string, never>]
  /** Ordered structural edits accompany exactly these bytes, including on retry. */
  'kdmState/liveExport': [Record<string, never>, LiveExport]
  /** Deliver the accepted move list once with its batch. */
  'kdmState/liveReceive': [{ seq: number } & LiveExport, { damage: unknown }]
  'kdmState/liveAccept': [{ seq: number; changes: ArrayBuffer }, Record<string, never>]
  'kdmState/version': [Record<string, never>, { version: ArrayBuffer }]
  'kdmState/export': [{ since: ArrayBuffer }, { changes: ArrayBuffer; blobs: ArrayBuffer }]
  /** `damage` is what went stale on screen, as the kit's engine reports it. */
  'kdmState/import': [{ changes: ArrayBuffer; blobs: ArrayBuffer }, { damage: unknown }]
  /** The KDM state's own id, when the kit's engine has one; `null` otherwise. */
  'kdmState/info': [Record<string, never>, { docId: string | null }]
  /**
   * Writes the state `snapshot` holds (a checkpoint's, as `host/checkpointRead` answers it) over
   * the document as one change of `origin`, one step of the person's undo; `blobs` are the blobs
   * it needs. `damage` is what went stale on screen.
   */
  'kdmState/restore': [{ snapshot: ArrayBuffer; blobs: ArrayBuffer; origin: RestoreOrigin }, { damage: unknown }]
  'model/describe': [{ schema?: object }, Record<string, unknown>]
  'model/batch': [ModelBatchParams, ModelBatchResult]
  /** Whether the kit finds each anchor in the document now (capability `comment-anchors`, section 7k). */
  'comments/locate': [{ anchors: KitCommentAnchor[] }, { found: boolean[] }]
}

/** Notifications the host sends. */
export type HostNotifications = {
  'document/fileChanged': { version: string }
  /**
   * The file is now `version`, and this session's document already holds what it holds (minor
   * version 2.6): another session of a co-edited room saved a state this KDM state has. The kit takes
   * `version` as the one it last read or wrote, keeps its unsaved mark, and raises no conflict.
   */
  'document/held': { version: string }
  'ui/theme': { theme: KitTheme }
  'ui/locale': { locale: string }
  'ui/focus': Record<string, never>
  /** Replaces the UI configuration (section 9). */
  'ui/configure': { ui: KitUiConfig }
  /** The document's leases changed (capability `lease`, section 7b): the whole list. */
  'lease/changed': { leases: KitLease[] }
  /** The other people in the document and what they share changed (capability `presence`, section 7e): the whole list. */
  'presence/peers': { peers: KitPeerPresenceInput[] }
  /** The host revoked these handles, or they expired (KitFiles FA4); later calls with them fail `file-not-granted`. */
  'files/revoked': { handles: string[] }
  /** Shows `view` in the open document (section 7i; OP3), as `document.view` does for a new editor. */
  'document/reveal': { view: KitView }
  /** The host's comment threads the kit marks (capability `comment-anchors`, section 7k): the whole list. */
  'comments/show': { threads: KitShownThread[] }
}

/** Requests the kit sends. */
export type KitToHost = {
  'host/read': [{ path: string; offset?: number; length?: number }, { bytes: ArrayBuffer; version: string; size: number }]
  'host/stamp': [{ path: string }, { version: string | null }]
  /** `protects`: the bytes open only with a password and the file they replace may not, so the host keeps no copy of that file. */
  'host/write': [{ path: string; bytes: ArrayBuffer; mode: WriteMode; expected?: string | null; protects?: boolean }, { path: string; version: string }]
  'host/pick': [{ purpose: string; accept: string[] }, { path: string | null }]
  'host/openAgent': [{ prompt?: string }, Record<string, never>]
  'host/kdmStateRead': [{ path: string }, KdmStateAndComments | StoredCommentsOnly | null]
  /**
   * Stores the KDM state, `version` the version its snapshot holds (UI-R6), and the comments part
   * `comments` in the same commit (UI-R8; `null`: the document has none, and a stored one is
   * deleted; absent: the kit made no part, and the stored one stays as it is); with `checkpoint` (capability `checkpoints`, section 7m) it also records a
   * checkpoint at that `version`, in the same step, and answers it.
   */
  'host/kdmStateWrite': [{ path: string; checkpoint?: KitCheckpointRequest; comments?: KitionComments | null } & WrittenKdmState, { checkpoint?: KitCheckpoint }]
  /** The document's checkpoints, newest first: only labelled ones with `labelled`, older than the checkpoint `before`, at most `limit` (capability `checkpoints`). */
  'host/checkpointList': [{ path: string; labelled?: boolean; before?: string; limit?: number }, { checkpoints: KitCheckpoint[]; more: boolean }]
  /** Renames or redescribes one of the kit's own checkpoints (`origin: "kit"`); an empty string removes the field. */
  'host/checkpointUpdate': [{ path: string; id: string; label?: string; description?: string }, { checkpoint: KitCheckpoint }]
  /** Deletes one of the kit's own checkpoints (`origin: "kit"`). */
  'host/checkpointDelete': [{ path: string; id: string }, Record<string, never>]
  /** One checkpoint, the snapshot it keeps, and the blobs that snapshot needs. */
  'host/checkpointRead': [{ path: string; id: string }, { checkpoint: KitCheckpoint; blobs: ArrayBuffer; snapshot: ArrayBuffer }]
  /** The person's view state of the document (capability `view-state`, section 7n); `state: null` when none is kept or it is damaged. */
  'host/viewStateRead': [{ path: string }, KitViewState]
  /** Replaces the view state whole (last write wins); `state: null` deletes it. */
  'host/viewStateWrite': [{ path: string } & KitViewState, Record<string, never>]
  /** Keeps what the person hid (capability `customize`, section 9). */
  'host/customize': [{ personal: { hide: string[] } }, Record<string, never>]
  /**
   * Takes (or renews) the lease on `scope` and keeps it until `host/leaseRelease` or the kit
   * closes (capability `lease`, section 7b). `lease` is `null` when there is nobody to coordinate
   * with (the document is not co-edited, or the host is offline): the kit goes ahead.
   */
  'host/leaseAcquire': [{ scope: string } & LeaseOptions, { lease: KitLease | null }]
  'host/leaseRelease': [{ scope: string }, Record<string, never>]
  /** The document's leases now (capability `lease`). */
  'host/leases': [Record<string, never>, { leases: KitLease[] }]
  /** Shows the host's picker (capability `files-pick`, section 7g); only from a person's gesture. Empty when the person cancels. */
  'files/pick': [KitFilesPickParams, { files: KitFileStat[] }]
  /** A new file handle with right `create` (capability `files`): an unused name, never an existing file (FA7). */
  'files/create': [KitFilesCreateParams, KitFileStat]
  'files/stat': [{ handle: string }, KitFileStat]
  /** At most `length` bytes from `offset`; possibly fewer. `size` is the whole file's size. */
  'files/read': [{ handle: string; offset?: number; length?: number }, { bytes: ArrayBuffer; version: string; size: number }]
  /** A folder handle's entries that match the grant's `accept`, not recursively, each with right `read`. */
  'files/list': [{ handle: string }, { files: KitFileStat[] }]
  /** One staged chunk; `{ version }` once `final` commits it (FA9). */
  'files/write': [KitFilesWriteParams, { version?: string }]
  /** Drops handles; never an error, even for unknown or expired ones. */
  'files/release': [{ handles: string[] }, Record<string, never>]
  /** Shows the system's print dialog (capability `print`); only from a person's gesture. */
  'files/print': [KitFilesPrintParams, { printed: boolean }]
  /**
   * Opens bytes as a new, unsaved document of the host, or the file a handle names (capability
   * `files-open`, FA19); sent from a person's gesture. `opened` is false when the person declined.
   */
  'files/openDocument': [KitFilesOpenDocumentParams, { opened: boolean }]
  /**
   * Shows a file the kit wrote where the person keeps their files (a file tree, the system's file
   * manager), selected (capability `files-reveal`): the path `host/write` answered for an export, or
   * a handle. Sent from a person's gesture. `revealed` is false when the file is gone.
   */
  'files/reveal': [KitFilesRevealParams, { revealed: boolean }]
  /** A model call the host runs for the kit (capability `generate`, section 7j). Image bytes are transferred. */
  'host/generate': [KitGenerateParams, KitGenerateResult]
  /** Runs one of the host's actions (capability `action:<id>`, section 7j); only from a person's gesture. */
  'host/action': [KitActionParams, KitActionResult]
  /** Opens a workspace file in the host (capability `open-file`, section 7i); only from a person's gesture. */
  'host/open': [KitOpenParams, KitOpenResult]
  /** Whether the file at a workspace path exists and which kit opens it (capability `describe-file`, section 7i). */
  'host/describe': [{ path: string }, KitDescribedFile]
  /** Opens a web address in the system's browser or mail client (capability `open-url`, section 7i); only from a person's gesture. */
  'host/openUrl': [{ url: string }, KitOpenResult]
  /** Asks the person for existing workspace files to link, never copied (capability `links-pick`, section 7i); only from a person's gesture. Empty when the person cancels. */
  'links/pick': [KitLinksPickParams, { links: KitPickedLink[] }]
  /** Asks the host for one of its services (capability `service:<id>`, section 7k); only from a person's gesture. */
  'host/service': [KitServiceParams, KitServiceResult]
  /** Downloads a picture the person pasted or dropped by its web address (capability `fetch-image`, section 7l). */
  'host/fetchImage': [{ url: string }, KitFetchImageResult]
  /** The font families the host can lend, each once (capability `lend-fonts`, section 7o): what the kit's font pickers offer besides its own fonts. */
  'host/listFonts': [Record<string, never>, { fontFamilies: KitFontFamilyEntry[] }]
  /** The faces the host lends for the families a document uses (capability `lend-fonts`, section 7o): every face of a family that asks for no weight and no slant, else the nearest one. Font bytes are transferred; faces of one collection share one `ArrayBuffer`. */
  'host/matchFonts': [{ fontFamilies: KitFontUse[] }, { faces: KitLentFace[] }]
}

/**
 * Lent fonts (capability `lend-fonts`, section 7o; engine contract E9b): the fonts installed where
 * the host runs, which a kit never reads itself. The editor asks once a document opened and after
 * each command for the families the document uses and has not been lent, and gives the engine
 * what the host answers, all at once, before it runs the next request; a headless kit asks its
 * host the same over the Kit Process Protocol (`fonts.list`, `fonts.match`), so the page and the
 * headless kit lay out with the same faces (KHP A26). The names are the Kit Process Protocol's.
 */
export type KitFontUse = {
  fontFamily: string
  /** 100 to 900 (400 regular, 700 bold); any weight when absent. */
  weight?: number
  /** Upright or italic; both when absent. */
  italic?: boolean
}

/** One family the host can lend; `localNames` are its names in other languages, every one the font gives it ("宋體-簡" and "宋体-简" for Songti SC). */
export type KitFontFamilyEntry = { fontFamily: string; localNames?: string[] }

/** One face the host lends: the whole font file (`index` is the face's in a collection, 0 in a single font file). */
export type KitLentFace = { bytes: ArrayBuffer; fontFamily: string; weight: number; italic: boolean; index: number }

/** Notifications the kit sends. */
export type KitNotifications = {
  'document/changed': DocumentState & DocumentChangeBy
  'host/notify': { level: 'info' | 'success' | 'warning' | 'error'; title: string; description?: string; color?: string }
  'host/shortcut': { key: string; code: string; meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }
  'kdmState/changed': { version: ArrayBuffer }
  /** A host button was pressed (section 9). */
  'ui/action': { id: string; document: { path: string; dirty: boolean; revision: number } }
  /** A newer kit edited the document (section 7f): the host shows a notice that never blocks. */
  'document/schema': KitSchemaReport
  /** The file is encrypted, and the kit asks the person for its password before `ui/initialize` is answered (UI-K12). */
  'document/passwordRequired': Record<string, never>
  /** The agent's draft opened, changed, became ready or open again, or closed (capability `draft`). */
  'draft/changed': DraftInfo
  /** What this session shares with the other people in the document changed (capability `presence`, section 7e). */
  'presence/set': KitPresence
  /** The person clicked a host thread's marker (capability `comment-anchors`, section 7k): the host opens the thread. */
  'comments/activated': { id: string }
  /** The document's outgoing links, after it opens and after a change altered them (capability `links`, section 7i; KitLinks LK4). */
  'links/changed': { links: KitLink[] }
}

type Message = { jsonrpc: '2.0'; id?: string; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } }

/** A failed request: the JSON-RPC error the other side answered. */
export class KitRpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message)
  }
}

type Handler = (params: never) => unknown
type Pending = { resolve: (value: unknown) => void; reject: (error: unknown) => void }

/** ArrayBuffers in a value, to transfer instead of copying. */
function transferables(value: unknown, out: Transferable[] = [], depth = 0): Transferable[] {
  if (value instanceof ArrayBuffer) out.push(value)
  else if (ArrayBuffer.isView(value) && value.buffer instanceof ArrayBuffer) out.push(value.buffer)
  else if (value && typeof value === 'object' && depth < 4) for (const item of Object.values(value)) transferables(item, out, depth + 1)
  return out
}

/**
 * One side of the protocol on a MessagePort. `Out` and `In` are the request maps this side sends
 * and answers; `OutN` and `InN` the notifications.
 */
export class KitPeer<
  Out extends Record<string, [unknown, unknown]>,
  In extends Record<string, [unknown, unknown]>,
  OutN extends Record<string, unknown>,
  InN extends Record<string, unknown>,
> {
  private next = 1
  private pending = new Map<string, Pending>()
  private handlers = new Map<string, Handler>()
  private listeners = new Map<string, Set<(params: never) => void>>()
  private closed = false

  constructor(private readonly port: MessagePort, private readonly prefix: 'h' | 'k') {
    port.onmessage = (event: MessageEvent<Message>) => void this.receive(event.data)
    port.start()
  }

  /** Answers requests for `method`; a thrown error becomes a JSON-RPC error. */
  handle<M extends keyof In & string>(method: M, handler: (params: In[M][0]) => In[M][1] | Promise<In[M][1]>) {
    this.handlers.set(method, handler as Handler)
  }

  on<M extends keyof InN & string>(method: M, listener: (params: InN[M]) => void) {
    let set = this.listeners.get(method)
    if (!set) this.listeners.set(method, (set = new Set()))
    set.add(listener as (params: never) => void)
    return () => set.delete(listener as (params: never) => void)
  }

  /** `transfer` hands the params' ArrayBuffers over instead of copying them (the sender loses them). */
  request<M extends keyof Out & string>(method: M, params: Out[M][0], options: { transfer?: boolean } = {}): Promise<Out[M][1]> {
    if (this.closed) return Promise.reject(new KitRpcError(-32000, 'the connection is closed'))
    const id = `${this.prefix}${this.next++}`
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      this.post({ jsonrpc: '2.0', id, method, params }, options.transfer)
    })
  }

  notify<M extends keyof OutN & string>(method: M, params: OutN[M]) {
    if (!this.closed) this.post({ jsonrpc: '2.0', method, params })
  }

  close() {
    this.closed = true
    for (const pending of this.pending.values()) pending.reject(new KitRpcError(-32000, 'the connection is closed'))
    this.pending.clear()
    this.port.close()
  }

  private post(message: Message, transfer = false) {
    this.port.postMessage(message, transfer ? transferables(message.params ?? message.result) : [])
  }

  private async receive(message: Message) {
    if (!message || message.jsonrpc !== '2.0') return
    if (message.method && message.id !== undefined) {
      const handler = this.handlers.get(message.method)
      if (!handler) return this.post({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `${message.method} is not supported` } })
      try {
        const result = await handler(message.params as never)
        // Answers are copied: the answering side may still hold what it answered (a cached file).
        // `null` is an answer (`host/kdmStateRead` with nothing stored); only no value becomes `{}`.
        this.post({ jsonrpc: '2.0', id: message.id, result: result === undefined ? {} : result })
      } catch (error) {
        const failure = error instanceof KitRpcError ? error : new KitRpcError(-32000, error instanceof Error ? error.message : String(error))
        this.post({ jsonrpc: '2.0', id: message.id, error: { code: failure.code, message: failure.message, data: failure.data } })
      }
      return
    }
    if (message.method) {
      for (const listener of this.listeners.get(message.method) ?? []) listener(message.params as never)
      return
    }
    if (message.id === undefined) return
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    if (message.error) pending.reject(new KitRpcError(message.error.code, message.error.message, message.error.data))
    else pending.resolve(message.result)
  }
}

/** The host's end: sends host-to-kit requests, answers the kit's. */
export type HostPeer = KitPeer<HostToKit, KitToHost, HostNotifications, KitNotifications>
/** The kit's end. */
export type KitSidePeer = KitPeer<KitToHost, HostToKit, KitNotifications, HostNotifications>

/** `Cmd+N` and the like, against a key event: `Cmd` is Meta on macOS and Control elsewhere. */
export function matchesShortcut(shortcut: string, event: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }, mac: boolean) {
  const parts = shortcut.split('+')
  const key = parts.pop() ?? ''
  const mods = new Set(parts)
  const command = mac ? event.metaKey : event.ctrlKey
  return command === mods.has('Cmd') && event.shiftKey === mods.has('Shift') && event.altKey === mods.has('Alt') && event.key.toLowerCase() === key.toLowerCase()
}
