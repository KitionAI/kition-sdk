/**
 * `KitionEmbed.mount`: a kit's editor in a cross-origin iframe inside the integrator's element,
 * over the Kit UI protocol (`mountKit`), with the integrator's storage behind the kit's file calls
 * (`handlers.ts`).
 *
 * The frame comes from the kit package's own origin (`kit.url`), and the protocol's handshake is
 * bound to exactly that origin. The storage stays in this page; the kit sees only its document's
 * bytes and its KDM state (E5).
 */
import { fileError, KitRpcError, mountKit, type KitConnection, type KitDocumentInit, type KitUiElement, type KitUiPersonal, type MountOptions } from '@kition/kit-host'
import { isTemplateName, KDM_STATE_CAPABILITY, SERVICE_ERROR_REASONS, TEMPLATE_ERROR_REASONS } from '@kition/kit-ui-protocol'
import { createAgentPort, type AgentPort } from './agent'
import { blobBackedDocumentData } from './blobs'
import type { CommentReader } from './comments'
import { createHandlers, toArrayBuffer, type DocumentVersion, type NamedFile } from './handlers'
import { EmbedError } from './errors'
import { routeKit } from './kitRoutes'
import { fetchPackageSchema, kitSchemaLoader } from './schemas'
import { kitTheme } from './theme'
import type { EmbedCommand, EmbedKit, EmbedCommentThread, EmbedEditor, EmbedEvents, EmbedModelPort, EmbedOptions, EmbedServices, EmbedShownThread, EmbedUi, EmbedUser, PermissionMode, TemplateProvider } from './types'
import { People, kitUiConfig, strictestMode } from './ui'
import { EMBED_VERSION } from './version'

/** The capability sets this embed serves (Kition platform `docs/platform/index.md` section 3). */
export const EMBED_CAPABILITY_SETS = ['KitModel 1.1', 'KitObjectModel 1.0', 'KitEmbed 1.3'] as const

/** The kit frame's sandbox: its own origin (workers, storage), its forms (a comment composer), downloads, and popups, nothing more. */
export const FRAME_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-downloads allow-popups'
/** What the kit frame may ask the person for. The browser asks before a kit records from the microphone. */
export const FRAME_ALLOW = 'clipboard-read; clipboard-write; fullscreen; microphone'

/** What `mount` uses, replaceable in tests. */
export type EmbedDependencies = {
  mountKit: (frame: HTMLIFrameElement, options: MountOptions) => Promise<KitConnection>
  /**
   * Reads the KDM schema a kit package ships (`model/schema.json` at the URL given); without it, a
   * draft's review and the agent's object-model calls use the page's or the bundled kit's schema.
   */
  packageSchema?: (url: string) => Promise<object | undefined>
  /**
   * Reads the kit package's manifest (`kit.json` at the URL given), for which formats keep their
   * comments only in the comments part (`collaboration.comments.home`). Without it, or when it
   * cannot be read, every format is taken to be such a format.
   */
  packageManifest?: (url: string) => Promise<object | undefined>
}

const DEFAULT_DEPENDENCIES: EmbedDependencies = { mountKit, packageSchema: fetchPackageSchema, packageManifest: fetchPackageSchema }

/**
 * Whether a file named `name` keeps its comments only in the document's comments part (`home`),
 * by the kit's `kit.json` `collaboration.comments.home`, or in the file itself (`mirror`: `.docx`,
 * `.xlsx`, `.pptx`, `.pdf`, `.psd`, a `.k*` file). `null`: the manifest is not this kit's, or none.
 */
export function readCommentRole(name: string, kitId: string, manifest: object | undefined): 'home' | 'mirror' | null {
  const read = manifest as { id?: unknown; collaboration?: { comments?: { home?: unknown } } } | undefined
  if (!read || read.id !== kitId) return null
  const home = read.collaboration?.comments?.home
  const extension = extensionOf(name)
  return Array.isArray(home) && home.some((entry) => typeof entry === 'string' && entry.replace(/^\./, '').toLowerCase() === extension) ? 'home' : 'mirror'
}

/** The same, and `home` where the manifest does not say: the role whose comments a page without document data would lose. */
export const commentRoleOf = (name: string, kitId: string, manifest: object | undefined): 'home' | 'mirror' => readCommentRole(name, kitId, manifest) ?? 'home'

/**
 * How long, after a new document's first save, the editor waits for the kit to hand its document
 * data over to the new file (`host/kdmStateWrite`) before it goes by what the kit says is unsaved.
 */
export const HANDOVER_TIMEOUT_MS = 10_000
/** How long the kit has to save by itself the edits made during a new document's first save, before the editor asks it to. */
export const HANDOVER_RESAVE_MS = 2000
/** How long the editor of a new document takes no input before it closes for the saved file: what was typed last is heard of by then. */
export const HANDOVER_SETTLE_MS = 100
/** How long the kit has then to say whether anything is unsaved, before the editor takes input again. */
export const HANDOVER_ANSWER_MS = 1000

/**
 * How long an agent's call under way keeps the editor of a new document from saving by itself and from
 * closing for the saved file: one that hangs keeps nothing from the file for good.
 */
export const HANDOVER_HOLD_MS = 120_000

/** `promise`'s value; null when it has none after `ms`. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const over = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)))
  try {
    return await Promise.race([promise, over])
  } finally {
    clearTimeout(timer)
  }
}

/** A promise and the function that settles it, once. */
function deferred() {
  let settle!: () => void
  const promise = new Promise<void>((resolve) => (settle = resolve))
  return { promise, settle }
}

const extensionOf = (name: string) => (name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '')

function toError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error))
}

function folderUrl(address: string, base: string | undefined) {
  const url = new URL(address, base)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`the kit URL ${address} is not http(s)`)
  url.search = ''
  url.hash = ''
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url
}

/** The kit package's origin, its base URL (with its trailing `/`), and the UI entry in it. */
export function kitLocation(kit: EmbedKit, base = globalThis.location?.href) {
  const url = folderUrl(kit.url, base)
  return { origin: url.origin, base: url.href, entry: new URL(kit.entry ?? 'index.html', url).href }
}

/** The folder of the files kits share: the one named, else `resources/` beside the package's folder. */
export function resourcesLocation(kit: EmbedKit, base = globalThis.location?.href) {
  return (kit.resources === undefined ? new URL('../resources/', folderUrl(kit.url, base)) : folderUrl(kit.resources, base)).href
}

/** `storage.lend`'s answer as the Kit UI protocol's `document.lend`: an http(s) URL ending in `/`, the document's folder at its root. */
export function lendLocation(url: string | URL | null | undefined, base = globalThis.location?.href): KitDocumentInit['lend'] | undefined {
  if (url == null || url === '') return undefined
  const root = new URL(String(url), base)
  if (root.protocol !== 'https:' && root.protocol !== 'http:') throw new Error(`the lend URL ${String(url)} is not http(s)`)
  root.search = ''
  root.hash = ''
  if (!root.pathname.endsWith('/')) root.pathname += '/'
  return { root: root.href, folder: '' }
}

function createFrame(src: string, title: string, permissions?: KitDocumentInit['permissions']) {
  const frame = document.createElement('iframe')
  frame.title = title
  frame.setAttribute('sandbox', permissions?.download === false ? FRAME_SANDBOX.replace(' allow-downloads', '') : FRAME_SANDBOX)
  frame.setAttribute('allow', permissions?.copy === false ? FRAME_ALLOW.replace('clipboard-write', "clipboard-write 'none'") : FRAME_ALLOW)
  frame.style.cssText = 'display:block;width:100%;height:100%;border:0'
  frame.src = src
  return frame
}

/** The page's own display permissions and watermark (`EmbedOptions.display`), as the kit's document takes them. */
function displayOf(display: EmbedOptions['display']) {
  if (!display) return {}
  return { ...(display.permissions ? { permissions: { ...display.permissions } } : {}), ...(display.watermark !== undefined ? { watermark: display.watermark ? { text: display.watermark.text } : null } : {}) }
}

export async function mountEmbed(element: HTMLElement, options: EmbedOptions, dependencies: EmbedDependencies = DEFAULT_DEPENDENCIES): Promise<EmbedEditor> {
  if (options.kit && options.kits) throw new TypeError('give the kit or the kits, not both')
  if (!options.kit && !options.kits) throw new TypeError('give the kit, or the kits to pick it from by the file name')
  if (!options.storage.stamp && !options.storage.info) throw new Error('the storage needs stamp or info')
  // No alias: a page still giving the old store would lose its documents' data unseen.
  if ('replica' in options.storage) throw new TypeError('storage.replica was replaced by storage.documentData ({ read(fileId, parts), commit(fileId, parts, { fileVersion, expected }) }, parts kdmState and comments): give storage.documentData')
  // EM35: a new document from a template instead of a file.
  if (options.file && options.template) throw new TypeError('give the file or the template, not both')
  if (!options.file && !options.template) throw new TypeError('give the file, or the template to make a new document from')
  if (options.template && !options.templates) throw new TypeError('a template needs templates, the page\'s template provider')
  if (options.template && !options.storage.create) throw new TypeError('a template needs a storage with create: the first save makes a new file')
  if (options.file && !options.file.name && !options.storage.info) throw new Error('the file needs a name, or the storage info to name it')
  const storage = options.storage
  // The template the new document is made from (EM35): read before anything opens, so an unknown id rejects `mount`.
  let handed: { name: string; bytes: ArrayBuffer } | null = null
  if (options.template) {
    const read = await options.templates!.read(options.template.id)
    if (!read) throw new EmbedError('not-found', `the page's templates have no template ${options.template.id}`)
    if (!isTemplateName(read.name) || !(Object.prototype.toString.call(read.bytes) === '[object ArrayBuffer]' || ArrayBuffer.isView(read.bytes))) throw new EmbedError('template-invalid', `the template ${options.template.id} has no file name and bytes`)
    handed = { name: read.name, bytes: toArrayBuffer(read.bytes) }
  }
  // The document's name comes from the page, or from `storage.info` before the kit opens. A new
  // document has no id until its first save (`''`), and the template's name until the kit names it.
  let file: NamedFile = handed ? { id: '', name: handed.name } : { id: options.file!.id, name: options.file!.name ?? '' }
  // What a new, unsaved document opens with: the template handed to the kit to instantiate (EM35,
  // TH9), or the bytes the kit made from a template in its gallery (`files/openDocument`, TH5).
  let fresh: { name: string; bytes: ArrayBuffer; template: boolean } | null = handed ? { ...handed, template: true } : null
  // With `kits` (EM32), the file's name picks the kit, so a name `storage.info` gives is read first.
  let named: string | null = null
  if (options.kits && !file.name) {
    const info = await storage.info!(file.id)
    if (!info?.name) throw new Error(`the storage has no file ${file.id}`)
    named = info.name
  }
  const kit = options.kit ?? routeKit(file.name || named!, options.kits!)
  const { origin, base, entry } = kitLocation(kit)
  const people = new People(options.identity)

  const listeners = new Map<keyof EmbedEvents, Set<(value: never) => void>>()
  const emit = <E extends keyof EmbedEvents>(event: E, value: EmbedEvents[E]) => {
    for (const listener of [...(listeners.get(event) ?? [])] as Array<(value: EmbedEvents[E]) => void>) {
      try {
        listener(value)
      } catch (error) {
        console.error('[kition-embed] a listener failed', error)
      }
    }
  }

  let theme = kitTheme(options.theme)
  let locale = options.locale ?? globalThis.navigator?.language ?? 'en-US'
  // Until a new document's first save there is no file to ask about: the person edits it (EM35).
  let mode: PermissionMode = handed ? 'edit' : strictestMode(options.permissions?.mode)
  let ui: EmbedUi | undefined = options.ui
  // What the person last chose for themselves (`host/customize`).
  let personal: KitUiPersonal | null = null
  // The kit's elements, when `ui.panels` needs them to tell which panels to hide.
  let elements: KitUiElement[] | null = null
  let lend: KitDocumentInit['lend'] | undefined
  let user: EmbedUser | null = null
  let connection: KitConnection | null = null
  let frame: HTMLIFrameElement | null = null
  let opening: AbortController | null = null
  // Who drafts are merged as (`origin.principal`): the principal the page last gave an agent
  // port; before any, the person (an agent acts for the person who started it, KHP A11, A14), or
  // `agent` without an identity.
  let agentPrincipal: string | null = null
  const mergePrincipal = () => agentPrincipal ?? user?.id ?? 'agent'
  let agentLabel: string | undefined
  const ports = new Set<AgentPort>()
  let destroyed = false
  const version: DocumentVersion = { current: null }
  // The kit keeps a KDM state and its comments part when the integrator stores document data; with
  // a blob store, the KDM state's blobs go there instead of inside the stored KDM state.
  const kept = storage.documentData ?? null
  const documentData = kept && storage.blob ? blobBackedDocumentData(kept, storage.blob) : kept
  // A document made from a template that is not saved yet: no file id, so no document data (EM35, TH8).
  const unsaved = () => file.id === ''
  // `kdmState/changed` of whichever frame is current, for the object model.
  const kdmStateListeners = new Set<(version: Uint8Array | null) => void>()
  // How many other documents the editor opened (`files/openDocument`); a first save makes none. An
  // object-model port belongs to the document it was made for.
  let others = 0
  // Whether the open document has edits not saved yet, as the kit last reported, and how often it reported.
  let dirty = false
  let reports = 0
  // Whether the kit's document data went to the file a new document's first save made: null until
  // its commit settled, false while one was refused.
  let dataKept: boolean | null = null
  // The kit reported something, or the editor closed: what `until` waits on looks again.
  let stir = deferred()
  let stirs = 0
  const stirred = () => {
    stirs += 1
    stir.settle()
    stir = deferred()
  }
  /** Waits until `holds`, at most `ms`. */
  async function until(holds: () => boolean, ms?: number) {
    let late = false
    const timer = ms === undefined ? undefined : setTimeout(() => ((late = true), stirred()), ms)
    while (!late && !holds()) await stir.promise
    clearTimeout(timer)
  }
  // What the open editor may still have written: `document` is false once the person's right to
  // change it went (a new document's first save asks for it), while the editor stays open.
  let writes = { document: true }
  // The agent's calls and the page's commands under way in the open editor, and the save the
  // editor made by itself that they wait for: such a save holds no part of a run.
  let calls = 0
  let saving: Promise<unknown> = Promise.resolve()
  /** Counts `call` as under way until it settles, for `HANDOVER_HOLD_MS` at most. */
  const underWay = <T>(call: Promise<T>): Promise<T> => {
    calls += 1
    void within(call.catch(() => undefined), HANDOVER_HOLD_MS).then(() => {
      calls -= 1
      stirred()
    })
    return call
  }
  let manifest: Promise<object | undefined> | null = null
  /** The kit package's `kit.json`, read once. */
  function kitManifest() {
    const read = dependencies.packageManifest
    return (manifest ??= read ? read(new URL('kit.json', base).href).catch(() => undefined) : Promise.resolve(undefined))
  }

  function dropFrame() {
    frame?.remove()
    frame = null
  }

  /** Opens the kit in a new frame. */
  async function open(openMode: PermissionMode): Promise<KitConnection> {
    const readOnly = openMode !== 'edit'
    const abandon = new AbortController()
    opening = abandon
    // The kit starts loading while the document is read; it announces itself when ready.
    const next = createFrame(entry, file.name, options.display?.permissions)
    frame = next
    element.append(next)
    const template = unsaved() ? fresh : null
    const read = template ? { bytes: template.bytes.slice(0), version: null } : await storage.read(file.id)
    dirty = false
    if (template) dataKept = null
    const own = { document: true }
    writes = own
    if (destroyed || abandon.signal.aborted) throw new Error('the editor was closed')
    version.current = read.version
    const sentTheme = theme
    const sentLocale = locale
    const sentUi = ui
    // Who comments, for a kit that keeps comment threads, once the page names the person. A new
    // document in a format whose comments live only in the comments part (`home`) hands them to its
    // file at the first save through `storage.documentData`; a page without it would lose them when
    // the saved file opens again, so commenting is off until then, and the person is told why
    // (document data D8, D18). A format that holds its comments (`mirror`) keeps them in the bytes
    // the first save writes, so commenting stays on.
    const commentsOff = template !== null && !documentData && commentRoleOf(template.name, kit.id, await kitManifest()) === 'home'
    const comments = options.identity || openMode === 'comment' || commentsOff ? { me: user?.id ?? null, ...(user?.name ? { name: user.name } : {}), canComment: openMode !== 'view' && !commentsOff } : undefined
    if (commentsOff) setTimeout(() => !destroyed && emit('notify', { level: 'info', message: 'Comments are off for this new document: this page keeps no comments for it.' }))
    const mounted = await dependencies.mountKit(next, {
      signal: abandon.signal,
      origin,
      host: { name: 'Kition Embed', version: EMBED_VERSION },
      document: {
        path: file.name,
        name: file.name,
        bytes: toArrayBuffer(read.bytes),
        version: read.version,
        // The kit instantiates a handed template and opens the result as a new, unsaved document
        // (TH9); bytes the kit made from a template open as they are, unsaved (TH5, TH8).
        ...(template ? { ...(template.template ? { template: true as const } : {}), unsaved: true as const } : {}),
        ...(readOnly ? { readOnly: true } : {}),
        ...(lend ? { lend } : {}),
        ...(comments ? { comments } : {}),
        // What the page lets the person take out, and the watermark.
        ...displayOf(options.display),
      },
      theme: sentTheme,
      locale: sentLocale,
      shortcuts: [...(options.shortcuts ?? [])],
      ui: kitUiConfig(sentUi, elements, personal),
      capabilitySets: [...EMBED_CAPABILITY_SETS, ...(options.templates ? ['KitTemplates 1.0'] : [])],
      timeoutMs: options.timeoutMs,
      resources: resourcesLocation(kit),
      handlers: {
        ...createHandlers({
          file,
          storage,
          // Before the first save no document data is read or written (TH8); the save's own
          // `host/kdmStateWrite` commits it for the new file (`onHandedOver`).
          documentData,
          readOnly,
          // Where the manifest does not say, the KDM state goes with the comments: a file that has them itself
          // gives them back from there.
          ...(openMode === 'comment' ? { commentsAlone: async () => readCommentRole(file.name, kit.id, await kitManifest()) === 'home' } : {}),
          withdrawn: () => !own.document,
          version,
          onCreated: () => void firstSaved(),
          onHandedOver: (kept) => {
            dataKept = kept
            stirred()
          },
          onSaved: (saved) => emit('saved', { version: saved }),
          // A viewer's document cannot change: what a kit reports while it is shown (a selection,
          // a scroll moving its revision) is no change of the document.
          onChanged: (change) => {
            dirty = change.dirty
            reports += 1
            stirred()
            if (openMode !== 'view') emit('changed', change)
          },
          onNotify: (notice) => emit('notify', notice),
          onConflict: (error) => emit('conflict', error),
        }),
        // The page's services and the comment threads it keeps (KitEmbed 1.7, EM29 and EM30).
        ...(options.services || options.templates ? { services: pageServices({ ...(options.templates ? templateServices(options.templates) : {}), ...options.services }) } : {}),
        ...(options.comments ? { comments: { activated: (id: string) => options.comments?.activated(id) } } : {}),
        // The shared gallery (TH4, TH5): a document the kit made from one of the page's templates
        // opens in this editor as a new, unsaved document.
        ...(options.templates ? { openDocument: openMade } : {}),
        schema: (report) => emit('newerKit', report),
        draftChanged: (info) => emit('draft', info),
        action: (action) => emit('action', action),
        shortcut: (key) => emit('shortcut', key),
        // What the person chose goes to the page whole (`ui.customize`), which passes it back later.
        ...(sentUi?.customize
          ? {
              customize: async ({ personal: chosen }) => {
                personal = chosen
                emit('customize', chosen)
                await ui?.customize?.(chosen)
              },
            }
          : {}),
      },
    })
    if (destroyed || abandon.signal.aborted) {
      mounted.close()
      throw new Error('the editor was closed')
    }
    if (mounted.kit.id !== kit.id) {
      mounted.close()
      throw new Error(`the kit at ${kit.url} is ${mounted.kit.id}, not ${kit.id}`)
    }
    // A kit that opened the template itself instead of instantiating it must not be saved from.
    if (template?.template && !mounted.capabilities.includes('template')) {
      mounted.close()
      throw new EmbedError('template-unsupported', `the ${kit.id} editor does not make documents from templates`)
    }
    if (mounted.capabilities.includes(KDM_STATE_CAPABILITY)) {
      mounted.kdmState.onChanged((changed) => {
        for (const listener of [...kdmStateListeners]) listener(new Uint8Array(changed))
        refreshComments()
      })
    }
    // A theme or locale set while the kit was opening.
    if (theme !== sentTheme) mounted.setTheme(theme)
    if (locale !== sentLocale) mounted.setLocale(locale)
    connection = mounted
    // The page's threads, shown before the kit opened (EM30).
    if (shownThreads) mounted.showComments(shownThreads)
    commentReader?.reset()
    if (ui !== sentUi || ui?.panels) void applyUi(mounted)
    refreshComments()
    return mounted
  }

  /** Sends the kit the page's UI configuration, after listing its panels when `ui.panels` names the ones to keep. */
  async function applyUi(target: KitConnection) {
    if (ui?.panels?.length) elements = await target.elements().catch(() => [])
    if (connection !== target) return
    const config = kitUiConfig(ui, elements, personal) ?? {}
    target.configure(writes.document ? config : { ...config, disable: [...(config.disable ?? []), 'action:save'] })
  }

  // The document's comment threads, read from the kit's KDM state while the page listens (`comments`,
  // `commentChanged`).
  let commentReader: CommentReader | null = null
  let commentTimer: ReturnType<typeof setTimeout> | null = null
  let commentRun: Promise<void> = Promise.resolve()
  let lastComments: { text: string; threads: EmbedCommentThread[] } | null = null
  let commentsFailed = false
  // Nobody listened since `lastComments` was read: the next list is where changes start (EM34).
  let commentsStale = true
  const hearingComments = () => Boolean(listeners.get('comments')?.size || listeners.get('commentChanged')?.size)

  function refreshComments() {
    if (destroyed || !hearingComments() || commentTimer) return
    commentTimer = setTimeout(() => {
      commentTimer = null
      commentRun = commentRun.then(readComments)
    }, 100)
  }

  async function readComments() {
    const current = connection
    if (destroyed || !current || !documentData || !current.capabilities.includes(KDM_STATE_CAPABILITY) || !hearingComments()) return
    try {
      const { CommentReader, commentChanges } = await import('./comments')
      commentReader ??= new CommentReader(kit.id)
      const threads = await people.threads(await commentReader.threads(current.kdmState))
      const text = JSON.stringify(threads)
      if (destroyed) return
      const previous = commentsStale ? null : lastComments
      commentsStale = false
      if (text === lastComments?.text) return
      lastComments = { text, threads }
      emit('comments', threads)
      // Each change since the list before, none for the first (EM34).
      if (previous) for (const change of commentChanges(previous.threads, threads)) emit('commentChanged', change)
    } catch (error) {
      if (!commentsFailed) console.warn('[kition-embed] could not read the comment threads', error)
      commentsFailed = true
    }
  }

  /** The threads the page keeps, as last shown (EM30). */
  let shownThreads: EmbedShownThread[] | null = null
  /**
   * After a new document's first save (EM35): it is a file now. The person's mode is asked with its
   * id, and the editor opens again on the saved file, so its document data is kept from here on.
   * The editor that made the document closes only once nothing is in it alone: edits made since the
   * save are saved too, and with document data that was not kept it stays, for as long as it takes.
   * What the person may no longer change holds from the answer on: nothing more of that editor is
   * written, and what it holds unsaved stays there to be copied.
   */
  async function firstSaved() {
    const from = connection
    const shown = frame
    const saved = file
    if (destroyed || !from || !shown) return
    /** Whether that editor closed meanwhile, or gave way to another new document. */
    const gone = () => destroyed || connection !== from || file !== saved
    const refused = () => dataKept === false
    // The comments written before the save (and the KDM state) go to the new file with the save's
    // own `host/kdmStateWrite`.
    if (documentData && from.capabilities.includes(KDM_STATE_CAPABILITY)) {
      await until(() => gone() || dataKept !== null, HANDOVER_TIMEOUT_MS)
      await version.committing
    }
    if (gone()) return
    // The stricter of the page's own mode and the one it answers for the new file. When that
    // cannot be asked, the person writes nothing more: the file opens read-only, and they hear why.
    let next: PermissionMode = 'view'
    let unknown = false
    try {
      next = strictestMode(options.permissions?.mode, options.identity?.permissions ? (await options.identity.permissions(saved.id))?.mode : undefined)
    } catch (error) {
      console.error('[kition-embed] could not ask what the person may do with the saved document', error)
      unknown = true
    }
    if (gone()) return
    if (next !== 'edit') {
      mode = next
      writes.document = false
      void applyUi(from)
    }
    if (storage.lend) lend = lendLocation(await Promise.resolve().then(() => storage.lend!(saved.id)).catch(() => null))
    if (gone()) return
    // Nothing to open again for: it goes on as the file's editor.
    if (!documentData && next === 'edit') {
      fresh = null
      mode = next
      return
    }
    /** The kit's answer that did not come in time: until it does, nothing more is asked. */
    let late = null as Promise<unknown> | null
    /** What that answer was: it holds, for a kit that is late again, as long as the kit reported no change since it was asked. */
    let known = null as { dirty: boolean; at: number } | null
    // A kit that refuses to answer is taken at its last report, and one that says nothing in time as having edits.
    const unsavedEdits = async () => {
      const at = reports
      const asked = from.state().catch(() => ({ dirty }))
      const state = await within(asked, HANDOVER_ANSWER_MS)
      if (state) return state.dirty
      if (known?.at === reports) return known.dirty
      late = asked.then((answer) => void (known = { dirty: answer.dirty, at }))
      return true
    }
    /** Closes that editor and opens the saved file, unless an edit still on its way arrived: then it goes on. */
    const handOver = async () => {
      if (calls) return
      const focused = document.activeElement === shown
      shown.inert = true
      await new Promise((resolve) => setTimeout(resolve, HANDOVER_SETTLE_MS))
      if (gone()) return
      if (refused() || (await unsavedEdits())) {
        shown.inert = false
        if (focused) {
          shown.focus()
          from.focus()
        }
        return
      }
      if (gone()) return
      fresh = null
      mode = next
      if (unknown) emit('notify', { level: 'error', message: 'The document is saved, but what you may do with it could not be checked: it is open read-only.' })
      from.close()
      connection = null
      dropFrame()
      await open(mode).catch((error) => console.error('[kition-embed] could not open the saved document again', error))
    }
    let told = false
    // A kit whose engine did not give the comments and history the first time may get them with one more save.
    let again = true
    while (!gone()) {
      const heard = stirs
      if (late) {
        await late
        late = null
        continue
      }
      if (calls) {
        await until(() => gone() || !calls)
        continue
      }
      if (!refused() && !(await unsavedEdits())) {
        await reopen(handOver)
        continue
      }
      if (gone() || late) continue
      if (!writes.document) {
        if (!told) emit('notify', { level: 'warning', message: `The document is saved, but ${unknown ? 'what you may do with it could not be checked' : 'you may no longer change it'}. What is not saved stays in this editor and is not saved any more: copy what you need before closing it.` })
        told = true
        await until(() => gone() || stirs !== heard)
      } else if (refused()) {
        if (!told) emit('notify', { level: 'warning', message: 'The document is saved, but its comments and history were not kept. They are in this editor until a save keeps them: save again before closing it.' })
        told = true
        await until(() => gone() || !refused())
      } else {
        // The kit reports its document saved a moment after the commit, or saves the newer edits by itself.
        await until(() => gone() || !dirty, HANDOVER_RESAVE_MS)
        await version.committing
        if (gone() || refused() || !(await unsavedEdits()) || late || calls) continue
        const before = stirs
        const saved = from.save().catch(() => null)
        saving = within(saved, HANDOVER_HOLD_MS)
        const answer = await saved
        known = null
        // Edits made meanwhile, or a save the storage refused: the kit's next report says when to look again.
        if (!answer?.saved) await until(() => gone() || stirs !== before, answer && again ? HANDOVER_RESAVE_MS : undefined)
        again = false
      }
    }
  }

  // The editor opening again (after a first save, or on a new document from the gallery): calls
  // made meanwhile wait for it rather than finding no editor.
  let reopening: Promise<unknown> | null = null
  function reopen(run: () => Promise<unknown>) {
    const current = run().finally(() => {
      if (reopening === current) reopening = null
    })
    reopening = current
    return current
  }

  /**
   * `files/openDocument` from the shared gallery (TH5): the bytes the kit made from one of the
   * page's templates replace the open document in this editor, as a new, unsaved document whose
   * first save makes a file (`storage.create`), as a template the page hands does (EM35). Only a
   * name in a format of this kit (the extensions its `kits` entry lists, or the open document's),
   * and never over edits not saved yet (`unsaved-edits`). Answered before the editor opens it.
   */
  async function openMade(made: { bytes: Uint8Array; name: string }) {
    const extension = extensionOf(made.name)
    const own = new Set([extensionOf(file.name), ...(options.kits ?? []).filter((route) => route.id === kit.id).flatMap((route) => route.extensions.map((entry) => entry.replace(/^\./, '').toLowerCase()))])
    if (!extension || !own.has(extension)) throw fileError('not-allowed', `${made.name} is not a document this editor opens`)
    if (dirty) throw fileError('unsaved-edits', `${file.name} has edits that are not saved: save it before making a new document`)
    if (destroyed) return false
    fresh = { name: made.name, bytes: made.bytes.slice().buffer as ArrayBuffer, template: false }
    file = { id: '', name: made.name }
    others += 1
    stirred()
    // Until its first save the person edits the new document (EM35); its file has no version yet.
    mode = 'edit'
    lend = undefined
    Object.assign(version, { current: null, saving: undefined, written: null, known: null, data: undefined, unread: undefined })
    // After the kit heard its answer: then its frame gives way to the new document's.
    void reopen(async () => {
      await new Promise((resolve) => setTimeout(resolve))
      if (destroyed) return
      connection?.close()
      connection = null
      dropFrame()
      await open(mode).catch((error: unknown) => {
        console.error('[kition-embed] could not open the new document', error)
        emit('notify', { level: 'error', message: `${made.name} could not be opened.` })
      })
    })
    return true
  }

  /** A refusal of the kit's opening, as the page hears it: a template the kit cannot make a document of names why (EM35). */
  const openingError = (error: unknown) => {
    const reason = (error as { data?: { reason?: unknown } } | null)?.data?.reason
    return handed && (TEMPLATE_ERROR_REASONS as readonly unknown[]).includes(reason) ? new EmbedError(reason as 'template-unsupported' | 'template-invalid', error instanceof Error ? error.message : String(reason)) : error
  }

  const ready = (async () => {
    if (handed) {
      if (options.identity?.user) user = await options.identity.user()
      await open(mode).catch((error: unknown) => {
        throw openingError(error)
      })
      return
    }
    if (named) file = { id: file.id, name: named }
    else if (!options.file!.name) {
      const info = await storage.info!(file.id)
      if (!info?.name) throw new Error(`the storage has no file ${file.id}`)
      file = { id: file.id, name: info.name }
    }
    if (options.identity?.permissions) mode = strictestMode(mode, (await options.identity.permissions(file.id))?.mode)
    if (options.identity?.user) user = await options.identity.user()
    if (storage.lend) lend = lendLocation(await storage.lend(file.id))
    await open(mode)
  })()
  // `ready()` reports a failure; nothing else needs to hear it.
  ready.catch(() => undefined)

  const opened = async () => {
    await ready
    while (reopening) await reopening
    if (!connection) throw new Error('the editor was closed')
    return connection
  }

  const packageSchema = dependencies.packageSchema
  const kitSchema = kitSchemaLoader(kit.id, kit.schema, packageSchema && (() => packageSchema(new URL('model/schema.json', base).href)))
  /** The open editor, when its kit keeps drafts. */
  const reviewing = async () => {
    const current = await opened()
    if (!current.capabilities.includes('draft')) throw new EmbedError('unsupported', `the ${kit.id} editor keeps no drafts`)
    return current
  }
  /** The open editor, when the person may merge or discard its open draft (UI-D1: the page calls this only on their action). */
  const deciding = async () => {
    const current = await reviewing()
    if (mode !== 'edit') throw new EmbedError('read-only', 'the person may not change this document, so they cannot merge or discard a draft')
    if ((await current.draft.state()).state === 'none') throw new EmbedError('no-draft', 'there is no draft to merge or discard')
    return current
  }

  const on: EmbedEditor['on'] = (event, listener) => {
    let set = listeners.get(event)
    if (!set) listeners.set(event, (set = new Set()))
    set.add(listener)
    if (event === 'comments') {
      // A new listener hears the threads as they are, then every change.
      const known = lastComments
      if (known) queueMicrotask(() => set.has(listener) && (listener as (value: EmbedCommentThread[]) => void)(known.threads))
      refreshComments()
    }
    // The threads as they are now are where a new listener's changes start.
    if (event === 'commentChanged') refreshComments()
    return () => {
      set.delete(listener)
      if (!hearingComments()) commentsStale = true
    }
  }

  const editor: EmbedEditor = {
    ready: () => ready,
    save: async () => (await opened()).save(),
    on,
    setTheme: (next) => {
      theme = kitTheme(next)
      connection?.setTheme(theme)
    },
    setLocale: (next) => {
      locale = next
      connection?.setLocale(next)
    },
    comments: {
      show: (threads) => {
        shownThreads = [...threads]
        connection?.showComments(shownThreads)
      },
      locate: async (anchors) => (await opened()).locateComments(anchors),
    },
    commands: {
      list: async (query = '') => (await (await opened()).ai.commands(query)) as EmbedCommand[],
      run: async (id, params, runOptions) => {
        const steps = [{ command: id, ...(params ? { params } : {}) }]
        const save = runOptions?.save ?? false
        // The page's own change (EM31): the kit records it under the system origin, no undo step, and
        // takes the parameters its tools list, as from the agent and on a closed file.
        const origin = runOptions?.origin ? { origin: runOptions.origin, form: 'published' as const, ...(runOptions.originLabel != null ? { originLabel: runOptions.originLabel } : {}) } : null
        const connection = await opened()
        const result = await underWay(origin ? connection.ai.run(steps, save, origin) : connection.ai.run(steps, save))
        const ran = result.completed[0] ?? { command: id, changed: false, result: null }
        // The command ran whether or not the save it asked for was made: the page hears both.
        return save ? { ...ran, saved: result.saved } : ran
      },
    },
    places: async () => (await opened()).places(),
    check: async (checkOptions) => (await opened()).check(checkOptions?.draft ? { draft: true } : undefined),
    draft: {
      state: async () => {
        const current = await opened()
        return current.capabilities.includes('draft') ? current.draft.state() : { state: 'none', revision: null, version: null }
      },
      compare: async (compareOptions) => {
        const current = await reviewing()
        const schema = await kitSchema()
        return current.draft.compare({ ...(compareOptions?.maxSize ? { maxSize: compareOptions.maxSize } : {}), ...(schema ? { schema } : {}) })
      },
      merge: async (mergeOptions) => {
        const current = await deciding()
        const label = mergeOptions?.label ?? agentLabel
        return current.draft.merge({ kind: 'agent', principal: mergePrincipal(), ...(label ? { label } : {}) }, await kitSchema())
      },
      discard: async () => (await deciding()).draft.discard(),
    },
    agentPort: (portOptions) => {
      // An agent acts for the person who started it (KHP A11, A14): its edits and a merged
      // draft carry the person's id unless the page names another principal.
      agentPrincipal = portOptions?.principal ?? user?.id ?? agentPrincipal
      agentLabel = portOptions?.label ?? agentLabel
      const port = createAgentPort({ kitId: kit.id, path: () => file.name, opened, editable: () => mode === 'edit', version: EMBED_VERSION, schema: kitSchema }, { ...portOptions, principal: mergePrincipal() })
      ports.add(port)
      const handle = port.handle
      port.handle = async (message) => {
        await saving
        return underWay(handle(message))
      }
      const close = port.close
      port.close = () => {
        close()
        ports.delete(port)
      }
      return port
    },
    kdmStateVersion: async () => {
      const current = await opened()
      if (!documentData || !current.capabilities.includes(KDM_STATE_CAPABILITY)) return null
      return new Uint8Array(await current.kdmState.version())
    },
    modelPort: (): EmbedModelPort => {
      const madeFor = others
      /** The open editor, while it holds the document this port was made for: a script's edits never go into another. */
      const holding = async () => {
        const current = await opened()
        if (others !== madeFor) throw new Error(`the document this was opened for is no longer open in this editor: ${file.name} is. Nothing was run; open that one with document()`)
        return current
      }
      // The kit answers the object model itself when the editor open now lists `model`.
      const answering = async () => {
        const current = await holding()
        if (!current.capabilities.includes('model')) throw new Error(`the ${kit.id} editor does not answer the object model (capability model)`)
        return current
      }
      return {
        kitId: kit.id,
        commands: async () => (await (await holding()).ai.commands('')) as EmbedCommand[],
        // What the object model's documents hear from this editor (`@kition/script` `doc.on`).
        events: ['saved', 'conflict'],
        on: (event, listener) => {
          const heard = (value: unknown) => {
            if (others === madeFor) (listener as (value: unknown) => void)(value)
          }
          if (event === 'saved') return on('saved', ({ version }) => heard({ version }))
          if (event === 'conflict') return on('conflict', (error) => heard({ message: error.message }))
          return () => undefined
        },
        onChanged: (listener) => {
          const heard = (version: Uint8Array | null) => {
            if (others === madeFor) listener(version)
          }
          kdmStateListeners.add(heard)
          return () => {
            kdmStateListeners.delete(heard)
          }
        },
        model: {
          describe: async (schema) => (await answering()).model.describe(schema),
          batch: async (request, schema) => {
            const { version, ...result } = await (await answering()).model.batch({ ...request, schema })
            return { ...result, version: version ? new Uint8Array(version) : null }
          },
        },
      }
    },
    document: async (typings, documentOptions) => {
      if (!typings?.schema || typings.id !== kit.id) throw new Error(`document() takes ${kit.id}'s typings, not ${typings?.id ?? 'none'}`)
      const port = editor.modelPort()
      await opened()
      // `@kition/script`'s object model, loaded (and bundled) only for this call.
      const { openDocument } = await import('../../script/src/document')
      return openDocument(port, { schema: typings.schema, ...(documentOptions?.origin ? { origin: documentOptions.origin } : {}) })
    },
    configure: (next) => {
      ui = next
      if (connection) void applyUi(connection)
    },
    get mode() {
      return mode
    },
    destroy: () => {
      if (destroyed) return
      destroyed = true
      if (commentTimer) clearTimeout(commentTimer)
      opening?.abort()
      for (const port of ports) port.close()
      ports.clear()
      connection?.close()
      connection = null
      stirred()
      dropFrame()
      listeners.clear()
      kdmStateListeners.clear()
    },
  }
  // `mount` with a template rejects when the kit cannot make a document of it (EM35).
  if (handed) {
    try {
      await ready
    } catch (error) {
      editor.destroy()
      throw error
    }
  }
  return editor
}

/** The kit's template services from the page's provider (EM35; Kit UI protocol section 7k): an unknown id is `not-found`. */
function templateServices(templates: TemplateProvider): EmbedServices {
  return {
    'template.list': async () => ({ templates: await templates.list() }),
    'template.read': async ({ id }) => {
      const read = await templates.read(id)
      if (!read) throw Object.assign(new Error(`no template ${id}`), { reason: 'not-found' })
      return { name: read.name, bytes: toArrayBuffer(read.bytes) }
    },
    ...(templates.save ? { 'template.save': ({ name, bytes }) => templates.save!(name, new Uint8Array(bytes)) } : {}),
  }
}

/**
 * The page's service handlers as the kit's host answers them (EM29): a refusal keeps its reason
 * when it is one of the protocol's, and any other failure answers `failed`.
 */
function pageServices(services: EmbedServices): NonNullable<MountOptions['handlers']['services']> {
  const served: Record<string, (params: never) => Promise<unknown>> = {}
  for (const [id, run] of Object.entries(services) as [string, ((params: never) => unknown) | undefined][]) {
    if (typeof run !== 'function') continue
    served[id] = async (params) => {
      try {
        return await run(params)
      } catch (error) {
        const reason = (error as { reason?: unknown } | null)?.reason
        const known = (SERVICE_ERROR_REASONS as readonly unknown[]).includes(reason) ? (reason as string) : 'failed'
        throw new KitRpcError(-32000, error instanceof Error ? error.message : `the page could not serve ${id}`, { reason: known })
      }
    }
  }
  return served as NonNullable<MountOptions['handlers']['services']>
}
