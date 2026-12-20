/**
 * The kit's side of the Kit UI protocol (Kition platform docs/platform/reference/ui-protocol.md): wait for the host's port, take
 * `ui/initialize`, and offer the host's file calls as a `KitHost` the engine hooks use.
 */
import { guardFrameOutput } from './display'
import { historyAuthors } from './historyAuthors'
import {
  KIT_UI_PROTOCOL,
  KitPeer,
  isArrayBuffer,
  isHandshake,
  isHello,
  matchesShortcut,
  HOST_SERVICE_CAPABILITY_PREFIX,
  KitRpcError,
  parseCommentAnchor,
  parseKitionComments,
  parseDescribedFile,
  parseDocumentPermissions,
  parseKitView,
  parseWatermark,
  parseTemplate,
  parseTemplateList,
  type InitializeParams,
  type KitCommentAnchor,
  type KitDescribedFile,
  type KitDocumentPermissions,
  type KitHostService,
  type KitHostServices,
  type KitShownThread,
  type KitLinksPickParams,
  type KitNotifications,
  type KitPickedLink,
  type KitSidePeer,
  type KitTheme,
  type KitView,
  type KitWatermark,
  KDM_STATE_CAPABILITY,
} from '@kition/kit-ui-protocol'
import { brandTokens, validBrand, type KitBrand } from './brand'
import { validDisplay, type DisplayMode } from './frame/modes'
import type { KitHost } from './engine/kitHost'
import { createFilesClient, type KitFilesClient } from './files'
import { createHostActionsClient, type KitHostActionsClient } from './hostActions'
import { parseUiConfig } from './uiConfig'
import { createUiStore, type UiStore } from './uiStore'
import { kitPresence } from './presence'
import { createStrings, HOST_WRITE_CATALOGS } from './strings'
import type { KitUiDeclaration } from './uiCatalog'
import type { KitEditorOnly } from './editorOnly'
import { guardFileDrops, rememberPastePlace } from './paste'
import { loadKitModule, type KitModuleManifest } from './engine/kitModule'
import { instantiateTemplate, isTemplateService, KitTemplateError, templateAssetStore, templateGestureAllowed, type KitInstantiatedTemplate, type KitManifestFormat, type KitTemplateEngine } from './templates'

export type { InitializeParams, KitTheme }

/** A format the kit writes as a new file: an entry of its manifest's `exports` (KitCommon CM-F4). */
export type KitManifestExport = { extension: string; mime?: string; command?: string }

/** The kit's connection to its host. */
export type HostConnection = {
  historyAuthors?: ReturnType<typeof historyAuthors>
  peer: KitSidePeer
  init: InitializeParams
  /** The document's file, through the host; with its stored KDM state when `kdm-state`. */
  files: KitHost
  /**
   * Files beyond the document, through handles the host grants (KitFiles 1.2, protocol section
   * 7g): pick, create, read, write in chunks, list, print, and an engine's outputs (E16).
   */
  kitFiles: KitFilesClient
  /**
   * Kition Desktop's host actions (KitHostActions 1.0, protocol section 7j): printing to a chosen
   * printer, a command before the document closes, signing, mail, scanning, PDFs made by other
   * kits, the administrator's defaults. Each helper throws `KitHostActionUnavailable` when the host
   * does not list the action, so the kit falls back (`policy` answers empty).
   */
  hostActions: KitHostActionsClient
  /** The host keeps KDM states and the kit declared `kdm-state`: it serves `kdmState/*` too. */
  kdmState: boolean
  /**
   * The document is read-only for this session (`document.readOnly`): the kit refuses edits
   * with the reason `read-only`. It never changes; a host reopens the kit to change it. Absent: false.
   */
  readOnly?: boolean
  /**
   * Where in the document to show first (`document.view`, protocol section 2),
   * checked; null when the host named none. The kit shows it once its document is open, or ignores it.
   */
  view: KitView | null
  /**
   * What the person may take out of the document (`document.permissions`): the kit
   * hides Download, Export and Print, and Share controls whose flag is false. All true when the
   * host sent none.
   */
  permissions: KitDocumentPermissions
  /** The text to draw over the canvas (`document.watermark`), checked; null for none. */
  watermark: KitWatermark | null
  /**
   * Hears the host's `document/reveal` (section 7i, OP3): show `view` in the open document. The
   * view is checked; malformed ones are dropped. Answers an unsubscribe.
   */
  onReveal: (listener: (view: KitView) => void) => () => void
  /** The UI configuration (protocol section 9). */
  ui: UiStore
  /** The kit's brand color, from its kit.json (standard U5b). */
  brand: KitBrand | null
  /** The kit, as it named itself to `connectHost`: its id keys the person's display mode. */
  kit: { id: string; version: string }
  /** The kit's default display mode, from its kit.json `ui.display` (platform U5c); null when it names none. */
  display: DisplayMode | null
  /**
   * The formats the kit exports, from its kit.json `exports` (KitCommon CM-F4): the export dialog
   * offers them, and the frame shows the export button when there are any. Empty when it names none.
   */
  exports: readonly KitManifestExport[]
  /** The field of `file.export`'s answer that holds the file's bytes, base64 (kit.json `agent.export.data`); null when it names none. */
  exportData: string | null
  /** The kit's declared elements; null when it does not honor UI configuration. */
  declaration: KitUiDeclaration | null
  /**
   * What the kit keeps for a person, from its kit.json `agent.editorOnly`: an agent's `ai/run`
   * step that gives a parameter it keeps (`<command>#<parameter>`) is refused, as Kition's agent
   * tools refuse it. Absent: only the parameters Kition closes in every kit.
   */
  editorOnly?: KitEditorOnly
  /**
   * What the kit's details hold (kit.json `agent.details`, a JSON Schema object): the members it
   * marks as times are shown to an agent in seconds (`ai/inspect`), as Kition's tools show them.
   */
  agentDetails?: Record<string, unknown>
  /**
   * Tells the host the kit opened the document; answers `ui/initialize`. `extra` are capabilities
   * known only once the document's engine runs (`model`).
   */
  opened: (extra?: string[]) => void
  /** Tells the host the document could not be opened. */
  failed: (error: unknown) => void
  changed: (state: KitNotifications['document/changed']) => void
  notify: (notice: KitNotifications['host/notify']) => void
  openAgent: (prompt?: string) => Promise<void>
  pick: (purpose: string, accept: string[]) => Promise<string | null>
  /**
   * Asks the person for existing workspace files to link (`links/pick`, capability `links-pick`,
   * section 7i; UI-N2): the host copies nothing and answers each by its path relative to the
   * document's folder, which the kit then reads with `files.read` and `files.stamp` (UI-N3).
   * Send it only from a person's gesture; none when the person cancels.
   */
  pickLinks: (params: KitLinksPickParams) => Promise<KitPickedLink[]>
  /**
   * Whether the file at a workspace path exists and which of the host's kits opens it
   * (`host/describe`, capability `describe-file`, section 7i), checked; `null` when the host does
   * not list `describe-file`, so the kit shows the file without a kit (a generic icon). The path is
   * read's scope: workspace-relative, as `files.read` takes it.
   */
  describeFile: (path: string) => Promise<KitDescribedFile | null>
  /**
   * Writes a new file next to the document (an export, a rendered movie): the host keeps
   * existing files and may change the name to an unused one; answers the path it wrote.
   */
  exportFile: (path: string, bytes: Uint8Array) => Promise<string>
  /** Whether the host serves `service` (capability `service:<id>`, protocol section 7k). */
  hasService: (service: KitHostService) => boolean
  /**
   * Asks the host for one of its services (`host/service`, section 7k; managed co-editing D4):
   * only from a person's gesture (UI-V1), and only for a service it serves; one it does not is
   * refused here (`-32000`, reason `not-allowed`) without asking. A kit with a host service shows
   * no version of its own (UI-V2).
   */
  service: <S extends KitHostService>(service: S, params: KitHostServices[S][0]) => Promise<KitHostServices[S][1]>
  /** The kit's manifest `formats`, as passed to `connectHost` (`KitTemplates 1.0` TF1); empty when it passed none. */
  formats: readonly KitManifestFormat[]
  /**
   * The engine's static `forkFile` and `instantiateFormat` (TI1, E23), its module loaded in the
   * page once on first use; `null` when the kit passed no `engine` to `connectHost` or its module
   * has not both. Whether the module has them without loading it here: the engine worker's
   * `info.templates`.
   */
  templateEngine: () => Promise<KitTemplateEngine | null>
  /**
   * The template the host handed in place of a document (`document.template`, EM35), as it was
   * instantiated: the document open now is its result, new and unsaved. `null` for a host's file.
   */
  template: KitInstantiatedTemplate | null
  /** The host keeps comment threads itself and marks them through the kit: both the host and the kit list the capability `comment-anchors`. */
  commentAnchors: boolean
  /** Hears the host's threads to mark (`comments/show`), checked: the whole list each time. Answers an unsubscribe. */
  onComments: (listener: (threads: KitShownThread[]) => void) => () => void
  /** Tells the host the person clicked a thread's marker (`comments/activated`). */
  activateComment: (id: string) => void
  /** Answers the host's `comments/locate` with `locate`: whether each anchor is found in the document now. */
  locateComments: (locate: (anchors: KitCommentAnchor[]) => boolean[] | Promise<boolean[]>) => void
  /** Removes the window listeners. */
  close: () => void
}

const BRAND_TOKENS = ['--kit-primary', '--kit-primary-text', '--kit-primary-soft']

/**
 * Applies the host's theme tokens to the document root (protocol section 4), then the kit's
 * brand over the primary tokens unless the host keeps its own (`theme.brand: "host"`, section 9).
 * Clears a previous brand's tokens first, so a later `theme.brand: "host"` does not leave them
 * stale under the host's own primary tokens.
 */
export function applyTheme(theme: KitTheme, brand: KitBrand | null = null, root: HTMLElement = document.documentElement) {
  if (root.dataset.brand === 'kit') for (const name of BRAND_TOKENS) root.style.removeProperty(name)
  for (const [name, value] of Object.entries(theme.tokens)) {
    if (name.startsWith('--')) root.style.setProperty(name, value)
  }
  const branded = brand !== null && theme.brand !== 'host'
  if (branded) for (const [name, value] of Object.entries(brandTokens(brand, theme.colorScheme))) root.style.setProperty(name, value)
  root.dataset.brand = branded ? 'kit' : 'host'
  root.style.colorScheme = theme.colorScheme
  root.dataset.colorScheme = theme.colorScheme
}

export const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform)

/**
 * A key pressed while an input method composes (Chinese, Japanese, Korean): the input method's,
 * never a command's or a shortcut's. Browsers mark it `isComposing`, or, for the key that starts
 * or ends a composition, keyCode 229 (key "Process").
 */
export const composingKey = (event: Pick<KeyboardEvent, 'isComposing' | 'keyCode' | 'key'>) => event.isComposing || event.keyCode === 229 || event.key === 'Process'

/**
 * Waits for the host's handshake and its `ui/initialize`. The kit then opens the document and
 * calls `opened()` (or `failed()`), which answers the host. Options name the kit; `brand` is its
 * kit.json `ui.brand`, `display` its `ui.display`, `exports` its `exports` and `exportData` its
 * `agent.export.data` (KitCommon: the export dialog and button), `agent` its `agent` (whose
 * `editorOnly` the agent's `ai/run` honours), and `ui` its declared elements (with it, the kit
 * honors UI configuration).
 * Passing `ui` requires the editor to mount `KitEditorProvider`, which answers `ui/elements`.
 */
export function connectHost(kit: { id: string; version: string; capabilities?: string[]; brand?: KitBrand; ui?: KitUiDeclaration; display?: string; exports?: readonly KitManifestExport[]; exportData?: string; agent?: { editorOnly?: KitEditorOnly; details?: Record<string, unknown> }; formats?: readonly KitManifestFormat[]; engine?: KitModuleManifest }): Promise<HostConnection> {
  // Templates (`KitTemplates 1.0`): the kit's formats and its engine's static `forkFile` and `instantiateFormat`.
  let engineLoad: Promise<KitTemplateEngine | null> | null = null
  const templateEngine = () =>
    (engineLoad ??= kit.engine
      ? loadKitModule(kit.engine).then((module) => {
          const documentClass = module[kit.engine!.documentClass] as Partial<KitTemplateEngine> | undefined
          // Both static members or neither: instantiating without the fork would keep the template's internal id (TI1).
          return typeof documentClass?.instantiateFormat === 'function' && typeof documentClass.forkFile === 'function'
            ? { forkFile: documentClass.forkFile.bind(documentClass), instantiateFormat: documentClass.instantiateFormat.bind(documentClass) }
            : null
        })
      : Promise.resolve(null))
  // From the start, a file dropped where the kit takes none never opens in place of the editor,
  // and a Paste from a menu reaches where the person was (paste.ts).
  const stopGuards = [guardFileDrops(window), rememberPastePlace(window)]
  return new Promise((resolve) => {
    // This document's id: the host answers our `ready` with a handshake naming it.
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    const announce = () => window.parent.postMessage({ kitionKitUi: 1, ready: KIT_UI_PROTOCOL, id }, '*')
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return
      // A host that started listening after we announced asks again.
      if (isHello(event.data) && event.data.hello === KIT_UI_PROTOCOL) {
        announce()
        return
      }
      if (!isHandshake(event.data) || event.data.protocol !== KIT_UI_PROTOCOL || !event.ports[0]) return
      if (event.data.id != null && event.data.id !== id) return
      window.removeEventListener('message', onMessage)
      const peer: KitSidePeer = new KitPeer(event.ports[0], 'k')
      peer.handle('ui/initialize', async (request) => {
        // A template handed in place of a document (EM35) is instantiated first, and the kit opens its result.
        const handed = request.document.template === true ? await instantiateHanded(request) : null
        const init = handed ? handed.init : request
        return new Promise((answer, refuse) => {
          // The document's own bytes come with the request; the first read of its path uses them.
          let initial: ArrayBuffer | null = init.document.bytes ?? null
          const kdmState = init.capabilities.includes(KDM_STATE_CAPABILITY) && (kit.capabilities ?? []).includes(KDM_STATE_CAPABILITY)
          // Checkpoints name versions of the stored KDM state: only for a kit that keeps one there.
          const checkpoints = kdmState && init.capabilities.includes('checkpoints')
          const files: KitHost = {
            read: async (path) => {
              if (initial && path === init.document.path) {
                const bytes = initial
                initial = null
                return { bytes, stamp: init.document.version ?? null }
              }
              const read = await peer.request('host/read', { path })
              return { bytes: read.bytes, stamp: read.version }
            },
            stamp: async (path) => (await peer.request('host/stamp', { path })).version,
            write: async (path, bytes, expected) => {
              const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
              return (await peer.request('host/write', { path, bytes: copy, mode: 'save', ...(expected === undefined ? {} : { expected }) }, { transfer: true })).version || null
            },
            lend: () => init.document.lend ?? null,
          }
          if (init.capabilities.includes('lend-fonts')) {
            files.fonts = {
              list: async () => (await peer.request('host/listFonts', {})).fontFamilies ?? [],
              match: async (fontFamilies) => (await peer.request('host/matchFonts', { fontFamilies })).faces ?? [],
            }
          }
          if (kdmState) {
            files.kdmStateRead = async (path) => {
              const stored = await peer.request('host/kdmStateRead', { path })
              if (!stored) return null
              // Stored data that does not check is data that cannot be read, not data that is absent:
              // the read fails, so the file opens plainly, the session writes no document data over
              // what is stored (D5, D11) and the person is told (`kdmStateToOpen`'s `unreadable`).
              const comments = stored.comments == null ? null : parseKitionComments(stored.comments)
              if (stored.comments != null && !comments) throw new Error('the host answered a comments part that is not a kition-comments/1 part')
              // No KDM state of this kit is kept, only the comments part: the file opens and the part is reconciled.
              if (!('snapshot' in stored)) return comments ? { comments } : null
              if (!(isArrayBuffer(stored.snapshot) && isArrayBuffer(stored.blobs) && typeof stored.fileStamp === 'string')) {
                throw new Error('the host answered a KDM state whose snapshot or blobs are not bytes, or whose fileStamp is not a string')
              }
              return { snapshot: stored.snapshot, blobs: stored.blobs, fileStamp: stored.fileStamp, comments }
            }
            files.kdmStateWrite = async (path, stored, checkpoint) => {
              const answer = await peer.request('host/kdmStateWrite', { path, ...stored, ...(checkpoint && checkpoints ? { checkpoint } : {}) }, { transfer: true })
              return answer?.checkpoint ?? null
            }
            if (checkpoints) {
              files.checkpoints = {
                list: async (path, options = {}) => {
                  const answer = await peer.request('host/checkpointList', { path, ...options })
                  return { checkpoints: Array.isArray(answer?.checkpoints) ? answer.checkpoints : [], more: answer?.more === true }
                },
                update: async (path, id, fields) => (await peer.request('host/checkpointUpdate', { path, id, ...fields })).checkpoint,
                delete: async (path, id) => {
                  await peer.request('host/checkpointDelete', { path, id })
                },
                read: (path, id) => peer.request('host/checkpointRead', { path, id }),
              }
            }
          }
          if (init.capabilities.includes('view-state')) {
            files.viewState = {
              read: async (path) => {
                const answer = await peer.request('host/viewStateRead', { path })
                const state = answer && typeof answer.state === 'object' && !Array.isArray(answer.state) ? answer.state : null
                return state && isArrayBuffer(answer.bytes) ? { state, bytes: answer.bytes } : { state }
              },
              write: async (path, value) => {
                const bytes = value.bytes ? value.bytes.slice(0) : undefined
                await peer.request('host/viewStateWrite', { path, state: value.state, ...(bytes ? { bytes } : {}) }, { transfer: true })
              },
            }
          }
          // The brand comes from kit.json, so it is checked at runtime.
          const brand = validBrand(kit.brand)
          applyTheme(init.theme, brand)
          const ui = createUiStore(
            parseUiConfig(init.ui),
            init.capabilities.includes('customize') ? async (hide) => void (await peer.request('host/customize', { personal: { hide } })) : null,
            (params) => peer.notify('ui/action', params),
          )
          // Malformed params (no object) configure nothing rather than throw.
          peer.on('ui/configure', (params) => ui.replace(parseUiConfig(params?.ui)))
          document.documentElement.lang = init.locale
          const permissions = parseDocumentPermissions(init.document.permissions)
          const restoreOutput = guardFrameOutput(permissions)
          const shortcuts = init.shortcuts
          const onKey = (key: KeyboardEvent) => {
            if (composingKey(key) || !shortcuts.some((shortcut) => matchesShortcut(shortcut, key, isMac()))) return
            key.preventDefault()
            key.stopPropagation()
            peer.notify('host/shortcut', { key: key.key, code: key.code, meta: key.metaKey, ctrl: key.ctrlKey, shift: key.shiftKey, alt: key.altKey })
          }
          window.addEventListener('keydown', onKey, true)
          peer.on('ui/theme', ({ theme }) => applyTheme(theme, brand))
          peer.on('ui/locale', ({ locale }) => {
            document.documentElement.lang = locale
          })
          const connection: HostConnection = {
            peer,
            init,
            files,
            kitFiles: createFilesClient(peer, init.capabilities, permissions.export),
            hostActions: createHostActionsClient(peer, permissions.export ? init.capabilities : init.capabilities.filter((cap) => !cap.startsWith('action:print.'))),
            kdmState,
            ...(init.document.readOnly && init.capabilities.includes('history-authors') && kit.capabilities?.includes('history-authors')
              ? { historyAuthors: historyAuthors(peer) } : {}),
            readOnly: init.document.readOnly === true,
            view: parseKitView(init.document.view),
            permissions,
            watermark: parseWatermark(init.document.watermark),
            onReveal: (listener) =>
              peer.on('document/reveal', (params) => {
                const view = parseKitView(params?.view)
                if (view) listener(view)
              }),
            ui,
            brand,
            kit: { id: kit.id, version: kit.version },
            display: validDisplay(kit.display),
            exports: (kit.exports ?? []).filter((entry) => typeof entry?.extension === 'string' && entry.extension.length > 0),
            exportData: kit.exportData ?? null,
            declaration: kit.ui ?? null,
            ...(kit.agent?.editorOnly ? { editorOnly: kit.agent.editorOnly } : {}),
            ...(kit.agent?.details && typeof kit.agent.details === 'object' ? { agentDetails: kit.agent.details } : {}),
            opened: (extra = []) => {
              const declared = [...(kit.capabilities ?? ['ai']).filter(name => name !== 'history-authors' || connection.historyAuthors), ...(kit.ui ? ['ui-config'] : []), ...(handed ? ['template'] : [])]
              answer({ kit: { id: kit.id, version: kit.version }, capabilities: [...declared, ...extra.filter((name) => !declared.includes(name))] })
            },
            failed: (error) => refuse(error),
            changed: (state) => peer.notify('document/changed', state),
            notify: (notice) => peer.notify('host/notify', notice),
            exportFile: async (path, bytes) => {
              if (!permissions.export) throw new KitRpcError(-32000, 'Export is disabled for this document', { reason: 'not-allowed' })
              const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
              const result = await peer.request('host/write', { path, bytes: copy, mode: 'export' }, { transfer: true })
              if (typeof result?.path !== 'string' || !result.path.trim()) {
                const t = createStrings(HOST_WRITE_CATALOGS, document.documentElement.lang)
                throw new Error(t('commonWriteMissingPath', { path }))
              }
              return result.path
            },
            openAgent: async (prompt) => {
              await peer.request('host/openAgent', prompt ? { prompt } : {})
            },
            pick: async (purpose, accept) => (await peer.request('host/pick', { purpose, accept })).path,
            pickLinks: async (params) => (await peer.request('links/pick', params)).links,
            describeFile: async (path) => {
              if (!init.capabilities.includes('describe-file')) return null
              const answer = parseDescribedFile(await peer.request('host/describe', { path }))
              if (!answer) throw new KitRpcError(-32603, `the host answered no description of ${path}`)
              return answer
            },
            hasService: (service) => init.capabilities.includes(`${HOST_SERVICE_CAPABILITY_PREFIX}${service}`),
            service: async (service, params) => {
              if (!init.capabilities.includes(`${HOST_SERVICE_CAPABILITY_PREFIX}${service}`)) throw new KitRpcError(-32000, `the host does not serve ${service}`, { reason: 'not-allowed' })
              // TH2 on the kit's side: the template services only from a gesture (template.list also while the New dialog shows).
              if (isTemplateService(service) && !templateGestureAllowed(service)) throw new KitRpcError(-32000, `${service} needs a person's gesture in the kit`, { reason: 'no-gesture' })
              const transfer = service === 'file.saveAs' || service === 'template.save'
              const answer = await peer.request('host/service', { service, params } as never, transfer ? { transfer: true } : undefined)
              // Both sides check what a host hands out (UI-V9): a template list or template that does not check is the host's failure.
              if (service === 'template.list' || service === 'template.read') {
                const parsed = service === 'template.list' ? parseTemplateList(answer) : parseTemplate(answer)
                if (!parsed) throw new KitRpcError(-32000, `the host's ${service} answer does not check`, { reason: 'failed' })
                return parsed as never
              }
              return answer as never
            },
            formats: kit.formats ?? [],
            templateEngine,
            template: handed?.result ?? null,
            // Both sides: the host keeps threads itself and the kit declares it anchors them; a kit
            // that keeps threads in its document (M23) keeps doing so with such a host.
            commentAnchors: init.capabilities.includes('comment-anchors') && (kit.capabilities ?? []).includes('comment-anchors'),
            onComments: (listener) =>
              peer.on('comments/show', (params) => {
                const threads = Array.isArray(params?.threads) ? params.threads : []
                listener(
                  threads.flatMap((thread) => {
                    const anchor = parseCommentAnchor(thread?.anchor)
                    return anchor && typeof thread?.id === 'string' ? [{ id: thread.id, anchor, resolved: thread.resolved === true, count: Number.isSafeInteger(thread.count) ? thread.count : 0 }] : []
                  }),
                )
              }),
            activateComment: (id) => peer.notify('comments/activated', { id }),
            locateComments: (locate) =>
              peer.handle('comments/locate', async (params) => {
                const anchors = Array.isArray(params?.anchors) ? params.anchors : []
                const checked = anchors.map((anchor) => parseCommentAnchor(anchor))
                const found = await locate(checked.filter((anchor): anchor is KitCommentAnchor => anchor !== null))
                let next = 0
                return { found: checked.map((anchor) => (anchor ? found[next++] === true : false)) }
              }),
            close: () => {
              restoreOutput()
              for (const stop of stopGuards) stop()
              window.removeEventListener('keydown', onKey, true)
              peer.close()
            },
          }
          if (init.capabilities.includes('presence')) kitPresence(connection)
          resolve(connection)
        })
      })

      /** The template `document.bytes` hold, instantiated (EM35): the init the kit opens, a new and unsaved document. */
      const instantiateHanded = async (init: InitializeParams) => {
        const engine = await templateEngine().catch(() => null)
        const formats = kit.formats ?? []
        if (!engine || !formats.length || !init.document.bytes) throw new KitRpcError(-32000, 'this kit does not instantiate templates in the page', { reason: 'template-unsupported' })
        const store = templateAssetStore({ hasService: (service) => init.capabilities.includes(`${HOST_SERVICE_CAPABILITY_PREFIX}${service}`), service: (service, params) => peer.request('host/service', { service, params } as never) as never })
        let result: KitInstantiatedTemplate
        try {
          result = await instantiateTemplate({ kit: kit.id, formats, engine, name: init.document.name, bytes: new Uint8Array(init.document.bytes), comments: 'drop', ...store })
        } catch (error) {
          if (error instanceof KitTemplateError) throw new KitRpcError(-32000, error.message, { reason: error.reason })
          throw error
        }
        const { template: _template, ...document } = init.document
        const bytes = result.bytes.slice().buffer as ArrayBuffer
        return { result, init: { ...init, document: { ...document, path: result.name, name: result.name, bytes, version: null, unsaved: true as const } } }
      }
    }
    window.addEventListener('message', onMessage)
    announce()
  })
}
