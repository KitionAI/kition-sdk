/**
 * The engine contract from JavaScript (Kition platform docs/platform/reference/contract.md): how a kit's engine, compiled to
 * WebAssembly or written in TypeScript (`ts-worker`), is loaded and opened. Every kit exposes the same document class shape, so one
 * worker, one client, and one document hook serve every kit.
 */

import type { AxisMove, KitionComments } from '@kition/kit-ui-protocol'
import { PackageResources, nameOf, parseLock, parseResources, type AddPackageResource, type LockedFile } from './packageResources'
import type { KitFontHooks } from './lentFonts'

/** One engine command, as the editor's menus and shortcuts show it. */
export type KitCommand = {
  id: string
  title: string
  /** What the command does, when to choose it, and what it changes or answers (KitCommand::description); null when the kit has not said. */
  description: string | null
  /** The command's family, the id's first segment. */
  group: string
  mutates: boolean
  enabled: boolean
  /** The menu path, for example ["Layer", "New"]; empty when it is not in a menu. */
  menu: string[]
  /** As `Cmd+Shift+N`; `Cmd` is Control off macOS. */
  shortcut: string | null
  /** More keys that run it besides `shortcut`, the one menus show (KitCommand::more_shortcuts). */
  moreShortcuts?: string[]
  /** The parameters as a DeepSeek Harness `ParameterSchemaSpec`; commands with one can be agent tools. */
  schema?: Record<string, unknown> | null
  /** Annotated JSON Schema for the Kit UI ai/commands response. */
  paramsSchema?: Record<string, unknown> | null
  /** What the command answers, as one `ValueSchemaSpec` (KHP A1 `output.schema`); hosts send it as the tool's MCP `outputSchema`. */
  outputSchema?: Record<string, unknown> | null
  /** The engine's own parameter notes, as the agent reads them. */
  params?: string | null
  /** Words an agent's command search finds it by that its title and params do not say (the effect names `effect.apply` takes); searched, never shown. */
  keywords?: string[] | null
}

/** The contract version this host implements (`contractVersion()` in the Rust crate). */
const KIT_CONTRACT_VERSION = 1

/**
 * How the engine is built (`engine.runtime` in kit.json, rule K11): `rust-wasm`, a wasm-pack
 * module (`<module>.js` and `<module>_bg.wasm`), or `ts-worker`, an ES module `<module>.js` whose
 * default export prepares it given `{ base }`.
 */
export type KitModuleRuntime = 'rust-wasm' | 'ts-worker'

/** Where a kit's engine module lives: `<base>/<module>.js`, and `<module>_bg.wasm` for a Rust engine. */
export type KitModuleManifest = {
  /** The kit id, for example `kit.photo`. */
  kitId: string
  /** The folder holding the module, as a URL (absolute, or relative to the page). */
  base?: string
  /** Without `base`: the folder under the host's `/kits/` (host-drawn editors). */
  dir?: string
  /** The wasm-pack module name, for example `kition_photo_kit`. */
  module: string
  /** The exported document class, for example `PhotoDocument`. */
  documentClass: string
  /** `rust-wasm` when absent. */
  runtime?: KitModuleRuntime
  /**
   * Extra methods (declared `extras`) the worker calls on every document it opens or makes,
   * before the first render: an embedded editor's view options, such as one slide at a time.
   */
  setup?: Array<{ method: string; args: unknown[] }>
  /**
   * The commands that write only comment threads (KitModel rule M23): the kit's
   * `kit.json` `collaboration.comments.commands`. A commenter's read-only session runs them (the
   * Kit UI protocol's `document.comments.canComment`); see `readOnly.ts`.
   */
  commentCommands?: readonly string[]
  /**
   * The objects a comment command changes besides `CommentThread` and `Comment`, by type, with
   * the fields of theirs it changes: the kit's `kit.json` `collaboration.comments.objects`, for a
   * kit whose comment is also an object of its content (a PDF comment is an `Annotation` in its
   * `Page`'s `annotations`, written into the root's `overlay`). A commenter's comment command may
   * make and delete objects of these types and change only these fields of the others; anything
   * else it changes is taken back and the command refused (see `readOnly.ts`).
   */
  commentObjects?: Readonly<Record<string, readonly string[]>>
  /**
   * The kit's comment commands are the shared ones (`kition_kit::comments`; `kit.json`
   * `collaboration.comments.shared`): one `id` names the object, `comment.edit {id, body}` the
   * comment and `comment.delete {id}` a comment or a whole thread. `useComments` then writes that
   * form; without it, the kit's own commands' (`{id: thread, comment}`) until the kit moves.
   */
  sharedComments?: boolean
  /**
   * The kit's `kit.json` `collaboration` section, passed as it is (`collaboration:
   * kit.collaboration`): the editor reads what it needs from it, so the kit does not copy it by
   * hand. `comments.home` lists the file extensions (with their dot, any letter case) whose files
   * hold no comments, so the comments part is their home; a document of another extension writes
   * its comments part as a `mirror` of its file. See `docs/platform/kits/manifest.md` K13.
   */
  collaboration?: { readonly comments?: { readonly home?: readonly string[] } }
}

/**
 * The file extensions whose comments part is their home (`role: "home"`), lowercase, from the
 * manifest's `kit.json` `collaboration.comments.home`: the extensions a kit saves whose format has
 * no place for comments and that are not Kition's own `.k*` formats. Empty: every file is a mirror.
 */
export function commentsHomeOf(manifest: KitModuleManifest): string[] {
  const home = manifest.collaboration?.comments?.home
  return Array.isArray(home) ? home.filter((extension): extension is string => typeof extension === 'string').map((extension) => extension.toLowerCase()) : []
}

/** One open document, as every kit module exposes it to JavaScript. */
export interface KitModuleDocument {
  readonly width: number
  readonly height: number
  /** Bands that stay in view while the rest scrolls, in document pixels (Standard E10); optional. */
  readonly pinnedLeft?: number
  readonly pinnedTop?: number
  /** Moves with every change. */
  readonly revision: bigint
  readonly dirty: boolean
  /** The file the next save writes opens only with a password (engine contract E25); engines before it: no file does. */
  readonly encrypted?: boolean
  /** RGBA8 of the area at (`x`, `y`) document pixels shown at `scale` screen pixels per pixel. */
  render(x: number, y: number, scale: number, width: number, height: number): Uint8Array
  /** RGBA8 of the document area (`x0`, `y0`)–(`x1`, `y1`), averaged down to exactly `width` × `height`. */
  renderArea(x0: number, y0: number, x1: number, y1: number, width: number, height: number): Uint8Array
  /** The font families the document uses, as JSON `[{ fontFamily, weight?, italic? }]` (engine contract E9b); optional. */
  fontFamilies?(): string
  /**
   * The fonts a command with JSON parameters needs while it runs and the engine has not got, as
   * `fontFamilies()` answers them (engine contract E9b); optional.
   */
  commandFonts?(command: string, params: string): string
  /**
   * The files of the package's `resources/` folder that what the engine draws needs and it has not got,
   * as a JSON array of their paths there (`fonts/Inter-Variable.ttf`, engine contract E9c); optional.
   */
  packageResources?(): string
  /** Those nothing it draws depends on, such as a song's recorded instruments: read in the background; optional. */
  backgroundResources?(): string
  /**
   * Files the document asked for came, or could not be read: it makes again what it keeps of a text it
   * drew or measured without them (engine contract E9b, E9c); optional.
   */
  resourcesCame?(): void
  /** Runs an engine command with JSON parameters; returns its JSON result. */
  execute(command: string, params: string): string
  /** The document as JSON; it includes `canUndo` and `canRedo`. */
  inspect(): string
  /** One line on what the document is (`KitDocument::summary`); optional: absent, its size stands for it. */
  summary?(): string
  /** Every command as JSON: id, title, menu path, shortcut, mutates, enabled. */
  commands(): string
  /**
   * The document as an agent reads it (`ai/inspect`), as JSON with `canUndo` and `canRedo`: the
   * kit's agent face, which its headless executable serves (one way per thing). Optional: absent,
   * an agent reads `inspect()`, the person's.
   */
  agentInspect?(): string
  /**
   * The commands an agent is offered (`ai/commands`), as `commands()` answers them, in the agent's
   * forms. Optional: absent, an agent is offered `commands()`, the person's.
   */
  agentCommands?(): string
  /**
   * The document's diagnostics as an agent reads them (`document/check` for an agent), as `check()`
   * answers them, naming objects in the agent's face. Optional: absent, an agent reads `check()`.
   */
  agentCheck?(): string
  /**
   * The stored values the document's schema does not allow, as JSON `{ diagnostics: [...] }`
   * (KitAgent A21a): `export_kit_document!` answers it for every kit with a KDM state. The editor adds them to
   * `check()` and to an agent's inspection.
   */
  invalidValues?(): string
  /**
   * The number of the person's last undo step (engine contract E14b): `undefined` for a kit that
   * cannot tell, `0n` with nothing to undo. A later step has a higher one, none is given twice, and
   * nothing but the person's own steps moves it.
   */
  undoStep?(): bigint | undefined
  /** Takes back the person's last step when its number is `step`, and leaves nothing of it to redo; answers whether it did (E14b). */
  takeBackStep?(step: bigint): boolean
  /** The ids of the commands that cannot run now, as JSON; optional in contract 1. */
  disabledCommands?(): string
  /** The document's diagnostics as JSON `{ diagnostics: [...] }` (KHP A21); optional, engines before it have none. */
  check?(): string
  /** The next chunk of a file a command produced (engine contract E16), at most `max` bytes; optional, engines before it make none. */
  takeOutput?(id: string, max?: number): Uint8Array
  /** The document as file bytes; it stays unsaved until `markSaved`. */
  save(name?: string): Uint8Array
  /** Records that the bytes from the last `save` reached the file. */
  markSaved(): void
  /** Told once when the bytes from the last `save` did not reach the file (a write that failed, a copy); optional, engines before it are told nothing. */
  saveDropped?(): void
  free(): void
  // Engine contract 2's KDM state members (optional): the document as a KDM state.
  /** Whether the document has made its KDM state yet (it makes one lazily); absent: it always has one. */
  readonly hasKdmState?: boolean
  /** The KDM state's version; makes the KDM state if there is none yet. */
  version?(): Uint8Array
  exportChanges?(since: Uint8Array): Uint8Array
  /** Answers the damage as JSON. Add the changes' blobs first. */
  importChanges?(changes: Uint8Array): string
  snapshot?(): Uint8Array
  /** Every blob the KDM state references, for `addBlobs`. */
  blobs?(): Uint8Array
  /** Only the blobs new changes since `since` may need, when the engine can tell; narrower than
   * `blobs()` for a client that already has most of them. */
  blobsSince?(since: Uint8Array): Uint8Array
  addBlobs?(blobs: Uint8Array): void
  /** The KDM state's own id (a sync room's `docId`), when the engine's document is tied to one.
   * Absent (not merely empty) means the engine has none. */
  readonly docId?: string
  /** Undo and redo of the engine's own history (contract 2); `undo()` answers `{"done", "damage"}`. */
  canUndo?(): boolean
  canRedo?(): boolean
  /**
   * Runs a command as `origin`, the KDM's commit form `[kind, principal, label]` (contract 2).
   * `published`: the parameters are in the form the kit's tools list, as its headless executable
   * takes them; a class whose commands have one form may leave the argument out.
   */
  executeAs?(command: string, params: string, origin: string, published?: boolean): string
  /** The schema version the KDM state reads (its kit's `model.schemaVersion`). */
  schemaVersion?(): number
  /**
   * The newest schema version any of the KDM state's changes was written under (KitModel
   * rule M5a); `null` or `undefined` when none records one. Above `schemaVersion()`, a newer kit
   * edited the document: the editor tells its host (`document/schema`).
   */
  authorSchemaVersion?(): number | null | undefined
  /**
   * The object model answered by the engine itself (`export_kit_session!`): JSON text in and out.
   * A batch is one undo step; a refused one throws an error whose message is `{code, index, message}`.
   */
  modelDescribe?(): string
  modelBatch?(request: string): string
  /** Ordered edits on the active KDM state. An empty export has zero bytes. */
  startLive?(seq: bigint): void
  touchedObjects?(batches: Uint8Array[]): string
  exportLive?(): Uint8Array
  exportLiveBatch?(): { changes: Uint8Array; axisMoves?: AxisMove[] }
  remoteAxisMoves?(movesJson: string): void
  receiveLive?(seq: bigint, changes: Uint8Array): string
  acceptLive?(seq: bigint, changes: Uint8Array): void
  /**
   * A draft's changes taken in as one undo step of the person, recorded with `origin`
   * (`[kind, principal, label]`; the editor passes the draft's agent origin, kind `agent`):
   * answers `{"damage", "summary", "scope"}`, `summary` what changed, `scope` the undo history the
   * step went to (`"person"` also for an agent's origin, KitModel M12a; `null` when no step was
   * recorded). A refusal throws with the KDM's message.
   */
  mergeChanges?(changes: Uint8Array, origin: string): string
  /** What merging a draft's changes would change now, as `StateDiff` JSON; changes nothing. */
  compareChanges?(changes: Uint8Array): string
  /** Writes the state a snapshot holds over the document as one change of `origin`; answers the damage JSON. */
  restoreState?(snapshot: Uint8Array, origin: string): string
  /**
   * An agent's reply (JSON text) with its object ids named as the tool interface names them (tool
   * ids, KitObjectModel OM9); the document keeps its own ids.
   */
  modelReply?(value: string): string
  /** What changed since the version `since`: `{"changes": StateDiff}`, or `{"changes": null, "unavailable"}` when the KDM state's log does not hold it. */
  changesSince?(since: Uint8Array): string
  /**
   * Brings the comment threads in line with the comments part the host stored (`comments.json`'s
   * JSON text): `home`, the part wins; `mirror`, it only gives back user ids the file cannot hold.
   * One `system` change labelled `comments`; answers the damage JSON (`export_kit_session!`).
   */
  reconcileComments?(part: string): string
  /**
   * What the person may do with comments, for the shared comment commands' one permission rule
   * (`KitSession::comment_caller`): `edit` (the default), `comment` (a commenter: their own comments
   * only, to edit, delete or move) or `view` (no comment write). The editor sets it once the
   * document opened, from `document.readOnly` and `document.comments.canComment`
   * (`export_kit_session!`).
   */
  setCommentRole?(role: 'edit' | 'comment' | 'view'): void
  /**
   * The display name of the person the editor serves (`document.comments.name`; empty for none): a
   * comment whose author is only a name (read from a file that keeps names, not user ids) is
   * theirs to edit, delete or move when it is this name (KitCommon CM-C12). The editor sets it with
   * the role (`export_kit_session!`, `export_comment_members!`).
   */
  setCommentName?(name: string): void
  /**
   * The editor state that is not the document (selection, current part, current time), as JSON
   * (`KitDocument::editor_state`); `"null"` for a kit that keeps none. Optional: engines before
   * the call context have none.
   */
  editorState?(): string
  /** Puts back what `editorState()` answered (`KitDocument::restore_editor_state`). */
  restoreEditorState?(state: string): void
  /** Sets the editor state one command reads from a call context `{on?, part?, time?}` as JSON (`KitDocument::set_context`). */
  setContext?(context: string): void
  /** Read-only guard callback (`under`, `covered`, `content`, `derived`, `identity`, `inputs`), JSON in and out. */
  premiseRead?(method: string, params: string): string
  forkForPremises?(): KitModuleDocument
}

/** A stored KDM state to open a file with: a snapshot and its blobs. */
export type KitModuleKdmState = {
  snapshot: ArrayBuffer
  blobs: ArrayBuffer
  /**
   * The file is as it was when this KDM state was stored (its stamp is the stored `fileStamp`): the
   * KDM state's comment threads are the document's, also where the file lacks them (a commenter's,
   * Kit UI protocol UI-R7). Passed to `openWithKdmState` as its fifth argument.
   */
  fileUnchanged?: boolean
  /**
   * The comments part stored with the KDM state (`comments.json`, Kit UI protocol UI-R8): reconciled
   * into the document once it opened (`reconcileComments`), also when the snapshot does not open.
   * In a save's KDM state (`KitSavedKdmState`), the part the save took with it: `null` when the
   * document has none (the stored one is deleted); absent when the save made none (the engine lists
   * no comments), so the write leaves the part out and the host keeps the stored one.
   */
  comments?: KitionComments | null
}

/** A KDM state a save took with the file's bytes: its snapshot, its blobs, and the version the snapshot holds (UI-R6). */
export type KitSavedKdmState = KitModuleKdmState & { version: ArrayBuffer }

type KitModuleExports = {
  default: (input?: { module_or_path?: string | URL }) => Promise<unknown>
  /**
   * Optional: the document a person's New makes, beside the document class's `create` and with its
   * arguments (Table: the starter table with empty records to type into).
   */
  createBlankDocument?: (name: string, width: number, height: number) => KitModuleDocument
} & Record<string, { open(name: string, bytes: Uint8Array): KitModuleDocument } | unknown>

function sdkURL(manifest: KitModuleManifest, file: string) {
  const base = manifest.base ?? `/kits/${manifest.dir}/`
  return new URL(file, new URL(base.endsWith('/') ? base : `${base}/`, globalThis.location.href))
}

const loading = new Map<string, Promise<KitModuleExports>>()
/** The files each kit's lock lists, by their paths. */
const locks = new Map<string, Promise<ReadonlyMap<string, LockedFile>>>()
/** What was read of them, by the kit and the folder they come from. */
const packaged = new Map<string, PackageResources>()

/** The `resources.lock.json` beside the kit's `kit.json`, read once. */
async function kitModuleLock(manifest: KitModuleManifest): Promise<ReadonlyMap<string, LockedFile>> {
  let lock = locks.get(manifest.kitId)
  if (!lock) {
    lock = (async () => {
      const response = await fetch(sdkURL(manifest, '../resources.lock.json'))
      if (!response.ok) throw new Error(`the kit's resources.lock.json could not be read: HTTP ${response.status}`)
      return parseLock(await response.text())
    })()
    locks.set(manifest.kitId, lock)
    lock.catch(() => locks.delete(manifest.kitId))
  }
  return lock
}

/** Loads and starts a kit's SDK once per page or worker. */
export function loadKitModule(manifest: KitModuleManifest): Promise<KitModuleExports> {
  let module = loading.get(manifest.kitId)
  if (!module) {
    module = (async () => {
      // A full URL, so the dev server serves the file as it is instead of as an app module.
      const loaded = (await import(/* @vite-ignore */ sdkURL(manifest, `${manifest.module}.js`).href)) as KitModuleExports
      if (manifest.runtime === 'ts-worker') {
        // A TypeScript engine: its module prepares itself from its own folder (no `_bg.wasm` of ours).
        const init = (loaded as Record<string, unknown>).default
        if (typeof init === 'function') await (init as (init: { base: string }) => Promise<unknown>)({ base: sdkURL(manifest, './').href })
      } else {
        await loaded.default({ module_or_path: sdkURL(manifest, `${manifest.module}_bg.wasm`) })
      }
      return loaded
    })()
    loading.set(manifest.kitId, module)
    module.catch(() => loading.delete(manifest.kitId))
  }
  return module
}

type KitModuleClass = {
  open?: (name: string, bytes: Uint8Array) => KitModuleDocument
  /** `open` for a file that may be encrypted; throws `password-required` or `password-incorrect` (engine contract E25). */
  openWithPassword?: (name: string, bytes: Uint8Array, password?: string) => KitModuleDocument
  /** Whether a file opens only with a password, without opening it (engine contract E25). */
  fileEncrypted?: (name: string, bytes: Uint8Array) => boolean
  /**
   * Opens a file with the KDM state stored for it (a file format that cannot hold one, like PSD).
   * `fileUnchanged`: the file has not changed since the KDM state was stored, so the engine keeps
   * the KDM state's comment threads (`kition_kit::session::take_file_keeping_comments`); an engine
   * that takes four arguments ignores it.
   */
  openWithKdmState?: (name: string, bytes: Uint8Array, snapshot: Uint8Array, blobs: Uint8Array, fileUnchanged?: boolean) => KitModuleDocument
  create?: (name: string, width: number, height: number) => KitModuleDocument
  contractVersion?: () => number
  /** Adds lent font files all at once (engine contract E9b): the files one after another, each one's length, and each file's face indices in turn, each list ended by -1 (`[-1]`: every face). */
  addFonts?: (bytes: Uint8Array, lengths: Uint32Array, faces: Int32Array) => number
  /** The families the host can lend, as JSON `[{ fontFamily, localNames? }]` (engine contract E9b). */
  setFontFamilies?: (families: string) => void
  /** The files of the package's `resources/` folder that opening a file needs, as JSON, for an engine that measures text while it reads one (engine contract E9c). */
  packageResourcesToOpen?: (name: string, bytes: Uint8Array) => string
  /** Takes a file of the package's `resources/` folder, empty when it could not be read (engine contract E9c). */
  addPackageResource?: AddPackageResource
}

function documentClassOf(module: KitModuleExports, manifest: KitModuleManifest) {
  const documentClass = module[manifest.documentClass] as KitModuleClass | undefined
  if (typeof documentClass?.open !== 'function') throw new Error(`${manifest.module} has no ${manifest.documentClass}.open`)
  const version = documentClass.contractVersion?.() ?? 1
  if (version > KIT_CONTRACT_VERSION) throw new Error(`${manifest.module} needs kit engine contract ${version}; this app supports ${KIT_CONTRACT_VERSION}`)
  return documentClass
}

/** The engine's hooks for lent fonts (engine contract E9b), or null for an engine that takes none. */
export function kitModuleFontHooks(module: KitModuleExports, manifest: KitModuleManifest): KitFontHooks | null {
  const documentClass = module[manifest.documentClass] as KitModuleClass | undefined
  if (typeof documentClass?.addFonts !== 'function') return null
  return {
    addFonts: documentClass.addFonts.bind(documentClass),
    setFontFamilies: typeof documentClass.setFontFamilies === 'function' ? documentClass.setFontFamilies.bind(documentClass) : null,
  }
}

/**
 * The files this kit brings (engine contract E9c): those its `resources.lock.json` lists, read by their
 * content from `shared`, the folder the host keeps for every kit, or from the package's own
 * `resources/`. Null for an engine that asks for none.
 */
export async function kitModuleResources(module: KitModuleExports, manifest: KitModuleManifest, shared: string | null = null): Promise<PackageResources | null> {
  const documentClass = module[manifest.documentClass] as KitModuleClass | undefined
  if (typeof documentClass?.addPackageResource !== 'function') return null
  const lock = await kitModuleLock(manifest)
  const folder = shared ? new URL(shared, globalThis.location.href) : sdkURL(manifest, '../resources/')
  const key = `${manifest.kitId} ${folder.href}`
  let resources = packaged.get(key)
  if (!resources) packaged.set(key, (resources = new PackageResources(lock, folder, documentClass.addPackageResource.bind(documentClass))))
  return resources
}

/** The address of a file the kit brings, for the page's own use; null when the package's lock does not list it. */
export async function kitResourceAddress(manifest: KitModuleManifest, path: string, shared: string | null): Promise<string | null> {
  const file = (await kitModuleLock(manifest)).get(path)
  return file ? new URL(nameOf(file), shared ? new URL(shared, globalThis.location.href) : sdkURL(manifest, '../resources/')).href : null
}

/** The files of its package an engine measures text with while it opens `bytes` (engine contract E9c). */
export function kitModuleResourcesToOpen(module: KitModuleExports, manifest: KitModuleManifest, name: string, bytes: Uint8Array): string[] {
  const documentClass = module[manifest.documentClass] as KitModuleClass | undefined
  if (typeof documentClass?.packageResourcesToOpen !== 'function') return []
  try {
    return parseResources(documentClass.packageResourcesToOpen(name, bytes))
  } catch {
    // A file it cannot read: opening it says why.
    return []
  }
}

/**
 * Opens file bytes with a loaded SDK's document class, with their stored KDM state when given. An
 * SDK without `openWithKdmState` cannot take a stored KDM state in: given one, it throws, so the
 * caller opens the file plainly and holds the stored state as data it could not read (it may hold
 * the document's only comments and history), never as data that is absent. `password` is what the
 * person gave for an encrypted file, which opens without a stored KDM state (document data D21).
 */
export function openKitModuleDocument(module: KitModuleExports, manifest: KitModuleManifest, name: string, bytes: Uint8Array, kdmState: KitModuleKdmState | null = null, password: string | null = null) {
  const documentClass = documentClassOf(module, manifest)
  if (kdmState) {
    if (typeof documentClass.openWithKdmState !== 'function') throw new Error(`${manifest.module} has no ${manifest.documentClass}.openWithKdmState to open the stored KDM state with`)
    return documentClass.openWithKdmState(name, bytes, new Uint8Array(kdmState.snapshot), new Uint8Array(kdmState.blobs), kdmState.fileUnchanged === true)
  }
  if (typeof documentClass.openWithPassword === 'function') return documentClass.openWithPassword(name, bytes, password ?? undefined)
  return documentClass.open!(name, bytes)
}

/** Whether `bytes` open only with a password, as the engine tells without opening them (engine contract E25). */
export function kitModuleFileEncrypted(module: KitModuleExports, manifest: KitModuleManifest, name: string, bytes: Uint8Array): boolean {
  return (module?.[manifest.documentClass] as KitModuleClass | undefined)?.fileEncrypted?.(name, bytes) === true
}

/** Reopen the current KDM state for a premise plan when the live session cannot fork with its undo history; `copied` hears that the document gave its bytes for it. */
export function forkKitModuleKdmState(module: KitModuleExports, manifest: KitModuleManifest, name: string, source: KitModuleDocument, copied: () => void = () => source.saveDropped?.()) {
  const documentClass = documentClassOf(module, manifest)
  if (!documentClass.openWithKdmState || !source.snapshot || !source.version) throw new Error('the kit cannot reopen its KDM state for premise planning')
  const before = source.version()
  const snapshot = source.snapshot()
  const blobs = source.blobsSince?.(new Uint8Array()) ?? source.blobs?.() ?? new Uint8Array()
  // A premise fork starts at the exact snapshot. Passing file bytes also asks the kit
  // to import any differences introduced by saving to the interchange format.
  const openWithKdmState = documentClass.openWithKdmState.bind(documentClass)
  const reopen = (bytes: Uint8Array) => {
    const copy = openWithKdmState(name, bytes, snapshot, blobs)
    try {
      const version = copy.version?.()
      if (copy.docId !== source.docId || version?.length !== before.length || !before.every((byte, index) => byte === version[index])) {
        throw new Error('premise plan did not reopen the current KDM state')
      }
      return copy
    } catch (error) {
      copy.free()
      throw error
    }
  }
  let scratch: KitModuleDocument
  try {
    scratch = reopen(new Uint8Array())
  } catch {
    // Some engines require the original file as well. Verify that path identically.
    const bytes = source.save(name)
    copied()
    scratch = reopen(bytes)
  }
  try {
    const state = source.editorState?.()
    if (state !== undefined && state !== 'null') {
      if (!scratch.restoreEditorState) throw new Error('the kit cannot restore the premise plan editor state')
      scratch.restoreEditorState(state)
    }
    return scratch
  } catch (error) {
    scratch.free()
    throw error
  }
}

/**
 * Who a new document is for: `blank` is a person's New (the create menu), made with the module's
 * `createBlankDocument` when it exports one; `plain` (everything else: agents, links, documents
 * made from a file) always uses the document class's `create`.
 */
export type KitModuleCreation = 'plain' | 'blank'

/** A new, empty document of the SDK's own making (New image, New video project). */
export function createKitModuleDocument(module: KitModuleExports, manifest: KitModuleManifest, name: string, width: number, height: number, creation: KitModuleCreation = 'plain') {
  const documentClass = documentClassOf(module, manifest)
  if (creation === 'blank' && typeof module.createBlankDocument === 'function') return module.createBlankDocument(name, width, height)
  if (typeof documentClass.create !== 'function') throw new Error(`${manifest.module} cannot create documents`)
  return documentClass.create(name, width, height)
}

/** Whether a kit's SDK is built into this app (a missing file falls back to the app page). */
export async function kitModuleAvailable(manifest: KitModuleManifest) {
  try {
    const response = await fetch(sdkURL(manifest, `${manifest.module}.js`), { method: 'HEAD' })
    return response.ok && /javascript/i.test(response.headers.get('content-type') ?? '')
  } catch {
    return false
  }
}

/** A kit's commands from its SDK's `commands()` JSON. */
export function kitModuleCommands(json: string): KitCommand[] {
  const commands = JSON.parse(json) as Array<{ id: string; title: string; menu: string[] | null; shortcut: string | null; moreShortcuts?: string[]; mutates: boolean; enabled: boolean; description?: string | null; schema?: Record<string, unknown> | null; paramsSchema?: Record<string, unknown> | null; outputSchema?: Record<string, unknown> | null; params?: string | null }>
  return commands.map((command) => ({
    id: command.id,
    title: command.title,
    description: command.description ?? null,
    group: command.id.split('.')[0] ?? '',
    mutates: command.mutates,
    enabled: command.enabled,
    menu: command.menu ?? [],
    shortcut: command.shortcut ?? null,
    ...(command.moreShortcuts?.length ? { moreShortcuts: command.moreShortcuts } : {}),
    schema: command.schema ?? null,
    paramsSchema: command.paramsSchema ?? null,
    outputSchema: command.outputSchema ?? null,
    params: command.params ?? null,
  }))
}
