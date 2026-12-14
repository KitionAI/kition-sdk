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
  parseDocumentPermissions,
  parseKitView,
  parseWatermark,
  type InitializeParams,
  type KitCommentAnchor,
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

export type { InitializeParams, KitTheme }

/** A format the kit writes as a new file: an entry of its manifest's `exports` (KitCommon CM-F4). */
export type KitManifestExport = { extension: string; mime?: string; command?: string }

type CommentPicker = (active: boolean) => boolean | void | Promise<boolean | void>

/** The kit's connection to its host. */
export type HostConnection = {
  historyAuthors?: ReturnType<typeof historyAuthors>
  peer: KitSidePeer
  init: InitializeParams
  /** The document's file, through the host; with its stored replica when `replica`. */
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
  /** The host keeps replicas and the kit declared `replica`: it serves `replica/*` too. */
  replica: boolean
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
  /** The host keeps comment threads itself and marks them through the kit: both the host and the kit list the capability `comment-anchors`. */
  commentAnchors: boolean
  /** Both sides explicitly selected host-managed threads. Existing document threads are read-only. */
  hostComments?: boolean
  onCaptureComment?: (listener: () => Promise<KitCommentAnchor | null>) => () => void
  onRevealComment?: (listener: (anchor: KitCommentAnchor, id?: string) => boolean | Promise<boolean>) => () => void
  onCommentPicking?: (listener: CommentPicker) => () => void
  endCommentPicking?: () => void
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
 *
 * Pass `hostComments` only if the kit can keep file comments readable and read-only when
 * the returned connection's `hostComments` is true. The SDK filters `comment.*` commands.
 * The engine must enforce the same restriction on all local writes, including paste, clear,
 * deletion of anchored content, object model edits, draft merges, version restores and
 * undo or redo of earlier comment edits.
 */
export function connectHost(kit: { id: string; version: string; capabilities?: string[]; hostComments?: { reveal?: boolean; pick?: boolean }; brand?: KitBrand; ui?: KitUiDeclaration; display?: string; exports?: readonly KitManifestExport[]; exportData?: string; agent?: { editorOnly?: KitEditorOnly; details?: Record<string, unknown> } }): Promise<HostConnection> {
  // Keep negotiated operations out of the static capability list on older editors.
  const capabilities = new Set(kit.capabilities ?? ['ai'])
  if (kit.hostComments) {
    capabilities.add('host-comments')
    if (kit.hostComments.reveal) capabilities.add('comment-reveal')
    if (kit.hostComments.pick) capabilities.add('comment-pick')
  }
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
      peer.handle('ui/initialize', (init) =>
        new Promise((answer, refuse) => {
          // The document's own bytes come with the request; the first read of its path uses them.
          let initial: ArrayBuffer | null = init.document.bytes ?? null
          const replica = init.capabilities.includes('replica') && (kit.capabilities ?? []).includes('replica')
          // Checkpoints name versions of the stored replica: only for a kit that keeps one there.
          const checkpoints = replica && init.capabilities.includes('checkpoints')
          const supports = (name: string) => capabilities.has(name)
          const hostComments = supports('host-comments') && init.capabilities.includes('host-comments') && init.capabilities.includes('comment-anchors')
          const picking = hostComments && supports('comment-pick') && init.capabilities.includes('service:comment.create')
          let capture: (() => Promise<KitCommentAnchor | null>) | undefined
          let reveal: ((anchor: KitCommentAnchor, id?: string) => boolean | Promise<boolean>) | undefined
          if (hostComments) peer.handle('comments/capture', async () => ({ anchor: parseCommentAnchor(await capture?.()) }))
          let pick: CommentPicker | undefined
          if (hostComments && supports('comment-reveal')) {
            peer.handle('comments/reveal', async (params) => {
              const anchor = parseCommentAnchor(params?.anchor)
              const id = params?.id
              if (!anchor || !reveal || (id !== undefined && typeof id !== 'string')) return { found: false }
              return { found: await reveal(anchor, id) === true }
            })
          }
          if (picking) {
            peer.handle('comments/setPicking', async (params) => {
              const active = params?.active
              if (typeof active !== 'boolean' || !pick) return { accepted: false }
              const accepted = (await pick(active)) !== false
              peer.notify('comments/pickingChanged', { active: accepted && active })
              return { accepted }
            })
          }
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
          if (replica) {
            files.replicaRead = async (path) => {
              const stored = await peer.request('host/replicaRead', { path })
              return stored && stored.snapshot instanceof ArrayBuffer && stored.blobs instanceof ArrayBuffer && typeof stored.fileStamp === 'string' ? stored : null
            }
            files.replicaWrite = async (path, stored, checkpoint) => {
              const answer = await peer.request('host/replicaWrite', { path, ...stored, ...(checkpoint && checkpoints ? { checkpoint } : {}) }, { transfer: true })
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
            replica,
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
              const declared = [...capabilities].filter((name) => {
                if (name === 'history-authors') return connection.historyAuthors
                if (name === 'host-comments' || name === 'comment-reveal') return hostComments
                if (name === 'comment-pick') return picking
                return true
              })
              if (hostComments && !supports('comment-anchors')) declared.push('comment-anchors')
              if (kit.ui) declared.push('ui-config')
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
            hasService: (service) => init.capabilities.includes(`${HOST_SERVICE_CAPABILITY_PREFIX}${service}`),
            service: async (service, params) => {
              if (!init.capabilities.includes(`${HOST_SERVICE_CAPABILITY_PREFIX}${service}`)) throw new KitRpcError(-32000, `the host does not serve ${service}`, { reason: 'not-allowed' })
              const transfer = service === 'file.saveAs'
              return (await peer.request('host/service', { service, params } as never, transfer ? { transfer: true } : undefined)) as never
            },
            hostComments,
            commentAnchors: hostComments || (init.capabilities.includes('comment-anchors') && supports('comment-anchors')),
            onCaptureComment: (listener) => {
              capture = listener
              return () => { if (capture === listener) capture = undefined }
            },
            onRevealComment: (listener) => {
              reveal = listener
              return () => { if (reveal === listener) reveal = undefined }
            },
            onCommentPicking: (listener) => {
              pick = listener
              return () => { if (pick === listener) pick = undefined }
            },
            endCommentPicking: () => {
              if (picking) peer.notify('comments/pickingChanged', { active: false })
            },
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
              window.removeEventListener('keydown', onKey, true)
              peer.close()
            },
          }
          if (init.capabilities.includes('presence')) kitPresence(connection)
          resolve(connection)
        }),
      )
    }
    window.addEventListener('message', onMessage)
    announce()
  })
}
