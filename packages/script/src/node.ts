/**
 * `@kition/script/node`: kit engines in Node, with no page. A kit package (`<kit>-ui/`, as Kition
 * ships it) carries its engine as WebAssembly; `openKitPackage` loads it in-process and opens
 * documents with it, so scripts run headless against the same engine the editor runs.
 * `openHeadless` instead opens the file in a kit's native executable, through `kition-kits serve`.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
// Every generated kit's schema, so a document of any of them opens without `registerKit`.
import '../kits/index'
import { openDocument, type ModelDocument, type OpenOptions } from './document'
import type { CommandMap, ModelObject } from './proxy'
import type { DocumentEventSource, SavedEvent } from './port'
import { NodeResources, type ResourceClass, type ResourceEngine } from './nodeResources'
import { portFromEngine, type EngineLike } from './sources'

type EngineClass = ResourceClass & {
  open: (name: string, bytes: Uint8Array) => KitEngine
  create: (name: string, width: number, height: number) => KitEngine
  prototype: object
}

/** A kit engine's document, as its class exposes it. */
export type KitEngine = EngineLike & ResourceEngine & {
  save: (name?: string) => Uint8Array
  markSaved: () => void
  /** The bytes of the last `save` did not reach the document's file; an engine that keeps nothing until then has none. */
  saveDropped?: () => void
  /** Whether the document differs from what the engine was last told is saved; `NodeKitDocument.dirty` also knows of the writes. */
  readonly dirty: boolean
  /** Moves with every change of the document; `saveTo` is refused for an engine that has none when it opens a document. */
  readonly revision: number | bigint
  free?: () => void
}

/** One open document of a kit engine in Node. */
export type NodeKitDocument = {
  readonly kitId: string
  readonly engine: KitEngine
  /** The object model over this document. */
  model: <Root extends ModelObject = ModelObject, C extends CommandMap = CommandMap>(options?: OpenOptions) => Promise<ModelDocument<Root, C>>
  /**
   * Whether the document has changes its file does not hold. After a write that ended when the document had moved
   * on it has, also when it was changed back to what was saved before: the file holds what was written.
   */
  readonly dirty: boolean
  /** A copy: the document as file bytes, in `name`'s format or its own. The document stays as unsaved as it was. */
  save: (name?: string) => Uint8Array
  /**
   * Saves the document: `write` puts its bytes (in `name`'s format or its own) where it is kept. Once `write` is
   * done the object model hears `saved`, which says that the write is complete, and the document counts as saved,
   * unless it changed meanwhile: `dirty` tells. When `write` throws or rejects, so does this, and the document is
   * as unsaved as before. Saves of one document run one after another. Rejects, and writes nothing, when the engine
   * tells no revision: nobody could say whether the file holds the document.
   */
  saveTo: (write: (bytes: Uint8Array) => unknown, name?: string) => Promise<void>
  close: () => void
}

export type KitPackage = {
  readonly kitId: string
  readonly version: string
  /** The package's KDM schema (`model/schema.json`) when it ships one; documents use it over the bundled kit's. */
  readonly schema?: object
  open: (name: string, bytes: Uint8Array) => NodeKitDocument
  create: (name: string, size?: { width: number; height: number }) => NodeKitDocument
}

/**
 * Loads the engine of the kit package in `dir` (the folder holding `kit-ui.json` and `engine/`).
 * A package that ships its KDM schema (`model/schema.json`) opens its documents with it, since it is
 * the schema its engine was built with; otherwise the bundled kit's (`@kition/script/kits`) is used.
 *
 * The fonts a document needs are read from `resources/` beside `dir`, as `kition kit export` writes
 * them (`options.resources` names another folder), else from this machine's (`kition resources
 * fetch <kit>`). A file or a command that measures text with one that is in neither is refused.
 */
export async function openKitPackage(dir: string, options: { resources?: string } = {}): Promise<KitPackage> {
  const manifest = JSON.parse(readFileSync(join(dir, 'kit-ui.json'), 'utf8')) as { kitId: string; version: string }
  const schemaFile = join(dir, 'model', 'schema.json')
  const schema = existsSync(schemaFile) ? (JSON.parse(readFileSync(schemaFile, 'utf8')) as { kit?: unknown }) : undefined
  if (schema && schema.kit !== manifest.kitId) throw new Error(`${schemaFile} is the schema of ${String(schema.kit)}, not of ${manifest.kitId}`)
  const engineDir = join(dir, 'engine')
  const files = readdirSync(engineDir)
  const wasm = files.find((name) => name.endsWith('_bg.wasm'))
  // The module named as its WebAssembly: scripts of a page may stand beside it (`early.js`, which reads an engine in packs ahead).
  const script = files.find((name) => name === wasm?.replace(/_bg\.wasm$/, '.js'))
  if (!script || !wasm) throw new Error(`${engineDir} holds no engine (a wasm-bindgen module and its .wasm)`)
  const module = (await import(pathToFileURL(join(engineDir, script)).href)) as Record<string, unknown> & { initSync: (options: { module: Uint8Array }) => unknown }
  module.initSync({ module: readFileSync(join(engineDir, wasm)) })
  const engineClass = Object.values(module).find(
    (value): value is EngineClass => typeof value === 'function' && typeof (value as { open?: unknown }).open === 'function' && 'exportChanges' in ((value as { prototype?: object }).prototype ?? {}),
  )
  if (!engineClass) throw new Error(`${script} exports no contract 2 engine class`)
  const resources = NodeResources.of(dir, manifest.kitId, engineClass, options.resources)
  const wrap = (engine: KitEngine): NodeKitDocument => {
    resources?.attach(engine)
    // `saved` for the object model's documents: this handle's `saveTo()` wrote the file.
    const saved = new Set<(event: SavedEvent) => void>()
    const on: DocumentEventSource['on'] = (event, listener) => {
      if (event !== 'saved') return () => undefined
      const heard = listener as (event: SavedEvent) => void
      saved.add(heard)
      return () => {
        saved.delete(heard)
      }
    }
    let last: Promise<unknown> = Promise.resolve()
    /** Whether the engine tells its document's changes: only then can a document count as saved after its write. */
    const tellsRevision = typeof engine.revision === 'bigint' || typeof engine.revision === 'number'
    /** The file's bytes while `write` has them: a copy of them, and the name and the revision they were made for. */
    let writing: { bytes: Uint8Array; name: string | undefined; revision: number | bigint } | null = null
    /** The file holds another state than the one the engine calls saved: a write ended after the document had moved on. */
    let fileMovedOn = false
    /** The document is still the one of `revision`; one an engine does not tell is no one's. */
    const isStill = (revision: unknown) => (typeof revision === 'bigint' || typeof revision === 'number') && engine.revision === revision
    return {
      kitId: manifest.kitId,
      engine,
      model: (options) => openDocument(portFromEngine(engine, manifest.kitId, { events: ['saved'], on }), { kit: manifest.kitId, ...(schema ? { schema } : {}), ...options }),
      get dirty() {
        return engine.dirty || fileMovedOn || (writing !== null && !isStill(writing.revision))
      },
      save: (name) => {
        // The engine keeps what each `save` gave until it hears of it, so the bytes that are being written are not
        // made a second time: when the write failed, it could not tell any more what the file holds.
        if (writing && writing.name === name && isStill(writing.revision)) return writing.bytes.slice()
        const bytes = engine.save(name)
        // While the file's bytes are out, it is told nothing of a copy: it would take it for them (engine contract E4).
        if (!writing) engine.saveDropped?.()
        return bytes
      },
      saveTo: (write, name) => {
        if (!tellsRevision) return Promise.reject(new Error(`the engine of ${manifest.kitId} tells no revision, so nothing was written: a change made meanwhile could be lost. Write the bytes of engine.save(), then call engine.markSaved()`))
        const written = last.then(async () => {
          const bytes = engine.save(name)
          const { revision } = engine
          // `write` may change or transfer the bytes it is given. Not `slice`: that of a `Buffer` is no copy.
          writing = { bytes: Uint8Array.from(bytes), name, revision }
          try {
            await write(bytes)
          } catch (error) {
            engine.saveDropped?.()
            throw error
          } finally {
            writing = null
          }
          // What changed since the bytes were taken is not in the file, and what the engine calls saved is not either.
          fileMovedOn = !isStill(revision)
          if (!fileMovedOn) engine.markSaved()
          for (const listener of [...saved]) listener({ version: null })
        })
        last = written.catch(() => undefined)
        return written
      },
      close: () => engine.free?.(),
    }
  }
  return {
    kitId: manifest.kitId,
    version: manifest.version,
    ...(schema ? { schema } : {}),
    open: (name, bytes) => {
      resources?.beforeOpen(name, bytes)
      return wrap(engineClass.open(name, bytes))
    },
    create: (name, size = { width: 960, height: 540 }) => wrap(engineClass.create(name, size.width, size.height)),
  }
}

export {
  HeadlessDocument,
  KITS_SERVICE_TEMPLATE_CODES,
  KITS_SERVICE_VERSION,
  KitProtocolConnection,
  KitProtocolError,
  KitsService,
  openHeadless,
  type HeadlessDocumentState,
  type HeadlessOpenOptions,
  type KitStatus,
  type LaunchOptions,
  type OpenedHeadless,
  type OpenHeadlessOptions,
  type RequestOptions,
  type TemplateAsset,
  type TemplateNewOptions,
  type TemplateNewResult,
} from './headless'
export { createAgentRelay, type AgentRelay, type RelayMessage } from './agentRelay'
export {
  DraftCommandError,
  workspaceDrafts,
  type DraftComparison,
  type DraftDiff,
  type DraftObjectChange,
  type DraftObjectId,
  type DraftPosition,
  type DraftValue,
  type WorkspaceDraft,
  type WorkspaceDrafts,
  type WorkspaceDraftsOptions,
  type DraftDiscard,
  type DraftMerge,
  type DraftVersions,
} from './drafts'
export * from './index'
