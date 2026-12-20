/**
 * A development host for an embedded kit UI (a kit's `dev.html`): mounts the editor in an iframe
 * over the Kit UI protocol, with an in-memory workspace, so the kit can be run and tested without
 * Kition. It opens a sample file from the kit's package, or one chosen in the page.
 *
 * The page needs `<iframe id="kit">`, `<span id="status">`, and `<input id="file" type="file">`.
 * Tests drive it through `window.devHost`. `?role=viewer` or `?role=commenter` opens the document
 * read-only as that person would (Kit UI protocol `document.readOnly` and `document.comments`).
 * `?presence=1` (or `presence: true`) serves presence (capability `presence`, protocol section
 * 7e): the host keeps what the kit shares and tests play other people with `setPeers`. Schema
 * reports (`document/schema`, section 7f) are always kept. It keeps assets (`asset.put`,
 * `asset.get`) in memory (`assets`); `?assets=0` is a host that keeps none.
 *
 * With `kitFiles` (the kit manifest's `files` lists, K15) it serves KitFiles 1.2 (protocol section
 * 7g) from the same in-memory folder: a scripted picker (`scriptPick`), a printer that records
 * what it printed, the grant log, and every `files/*` request the kit sent, for `checkNoPaths`.
 * For a person at the page, a pick to save asks for a name (and a folder pick for a new folder's)
 * beside the document, every file the kit writes is downloaded to the computer too (`download`,
 * `downloads`), and `files/openDocument` opens the bytes in a new tab of this page
 * (`openedDocuments`).
 *
 * With `generate` (or `?generate=1`) it serves host generation (capability `generate`, protocol
 * section 7j): every `host/generate` is kept in `generated` and answered from `scriptGenerate`'s
 * queue (with nothing queued, it is refused as `unavailable`, no model configured). A purpose
 * that is neither defined nor the kit's own is refused as `not-allowed`, as every host does.
 *
 * It offers Kition Desktop's host actions as a browser can (`KitHostActions 1.0`, devActions.ts):
 * `policy.preferences` only, empty or the page's `policy`, so the kit falls back for the rest (its
 * print dialog to `files/print`, no mail, scanning, conversion or signing). With `hostActions`
 * (or `?host-actions=1`, or a comma list of ids) it offers those too, answered from
 * `scriptHostAction`'s queue, else by a development printer that records each job (`printJobs`),
 * mail that records each message (`mails`), no identities and no scanners; `beforeClose` keeps the
 * command `document.beforeClose` named, and `hostActionRequests` every request.
 *
 * With `open` (or `?open=1`) it serves opening (capabilities `open-file` and `open-url`, protocol
 * section 7i): every `host/open` and `host/openUrl` is kept in `opens` and answered with
 * `openAnswer`, without leaving the open document. A link resolves against the document's folder
 * (a leading `/` from the workspace root), a bare name to a file of that name; a missing one is
 * refused as `not-found` unless the request asks to create it, which adds an empty file.
 *
 * With `describe` (or `?describe=1`) it serves describing files (capability `describe-file`,
 * protocol section 7i): `host/describe` answers whether the workspace has the path and, from
 * `describeKits`, the kit of its extension; `describes` keeps the paths asked about.
 *
 * It always serves picking a file to link (`links/pick`, capability `links-pick`, protocol section
 * 7i, except for `?role=viewer` and `?role=commenter`): the next answer `scriptLinkPick` queued (workspace paths), or else the
 * workspace files `pickable` names that the request accepts, never the open document. Nothing is
 * copied: the kit gets each by its path from the document's folder and reads it with `host/read`.
 * `linkPicks` keeps every request.
 *
 * Picks (`host/pick`, `links/pick`, and KitFiles' `files/pick` to open) are answered the same way
 * for every request: a queued answer first (`scriptHostPick`, `scriptLinkPick`, `scriptPick`);
 * else, in an automated browser (`navigator.webdriver`, as Playwright's are) or with `?pick=first`,
 * at once: `host/pick` the first fitting workspace file, `links/pick` all of them, `files/pick`
 * nothing (cancelled); else (a person at the page, or `?pick=chooser`) a chooser lists the
 * fitting workspace files and "Choose from computer…", which copies the chosen files into the
 * workspace beside the document.
 *
 * With `lend: true` the workspace is lent to the engine (`document.lend`): every file is mirrored
 * to `devHostWorkspace()`, the Vite plugin from `./vite` (workspaceServer.mjs), under a path of
 * this page load, which answers the engine's ranged reads. The Workspace panel in the top bar
 * lists the files with their sizes and saves each to disk (exports included), and adds files.
 *
 * With `kdmState` (or `?kdm-state=1`) it keeps each document's KDM state (capability `kdm-state`, protocol
 * section 7); with `checkpoints` (or `?checkpoints=1`) also its checkpoints (capability
 * `checkpoints`, section 7m, with the KDM state); with `viewState` (or `?view-state=1`) the
 * person's view state of each document (capability `view-state`, section 7n). All three live in
 * `history` (history.ts), in memory for the page load and per workspace path, apart from the
 * files: `reload` reopens the document as the workspace holds it, keeping them, while `open`
 * opens a file alone (its KDM state is dropped; its checkpoints keep their states).
 * `reopenChanged` changes the open document's file outside the editor (a new version, as another
 * program's save) and reopens it with its KDM state kept, which the kit opens with, recording the
 * file's difference as one `import` change (UI-R1). `recordCheckpoint` plays the host recording its
 * own (origin `save`, `agent`, ...); `restoreCheckpoint` restores one as the host's "restore this
 * version" does (`kdmState/restore`).
 */
import { fileError, KitRpcError, mountKit, type KitOpenedDocument, type KitCheckpoint, type KitConnection, type KitLink, type KitLinkRef, type KitLinksPickParams, type KitOpenParams, type KitGenerateErrorReason, type KitGenerateParams, type KitGenerateResult, type KitFileGrant, type KitFilesManifest, type KitFilesPickParams, type KitPeerPresenceInput, type KitPresence, type KitSchemaReport, type RestoreOrigin, type KitUiConfig, type KitView } from '@kition/kit-host'
import type { LiveExport } from '@kition/kit-ui-protocol'
import { DevCollaboration, type DevPeerLease } from './devCollaboration'
import { checkNoPaths, type PathLeak } from './checkNoPaths'
import { base64, DevHistory, type DevCheckpointRecord } from './history'
import { memoryFilesStorage, type MemoryFile } from './memoryFiles'
import { askName, DocumentHandoff, downloadBytes, OPEN_DOCUMENT_PARAM } from './devFiles'
import { DevTemplates, type DevTemplate } from './devTemplates'
import { DevHostActions, hostActionsParam, type ScriptedHostAction } from './devActions'
import type { KitionHostActionId } from '@kition/kit-host'
import { chooseFiles, devHostStrings, folderOf, freePath, WORKSPACE_PATH, WorkspaceFiles, workspacePanel } from './workspace'

export { checkNoPaths, isMimeType, isPathShaped, type PathLeak } from './checkNoPaths'
export { memoryFilesStorage, type MemoryFile } from './memoryFiles'
export { askName, DocumentHandoff, downloadBytes, OPEN_DOCUMENT_PARAM } from './devFiles'
export { DevTemplates, type DevSavedTemplate, type DevTemplate } from './devTemplates'
export { DEV_PRINTER, DevHostActions, hostActionsParam, type ScriptedHostAction } from './devActions'
export { WORKSPACE_PATH, WorkspaceFiles, formatSize } from './workspace'
export { DEV_LABELLED_CHECKPOINTS, DEV_UNLABELLED_CHECKPOINTS, DevHistory, type DevCheckpointRecord } from './history'

type File = MemoryFile

/** What the scripted picker answers next: workspace paths (none: the person cancelled), or a function of the request. */
export type ScriptedPick = string[] | ((params: KitFilesPickParams) => string[])

/** What `host/pick` answers next: a workspace path (`null`: the person cancelled), or a function of the request. */
export type ScriptedHostPick = string | null | ((params: { purpose: string; accept: string[] }) => string | null)

/** What the link chooser answers next (`links/pick`): workspace paths (none: the person cancelled), or a function of the request. */
export type ScriptedLinkPick = string[] | ((params: KitLinksPickParams) => string[])

/** What a scripted `host/generate` answers: a result, a refusal with its reason, or a function of the request. */
export type ScriptedGenerate = KitGenerateResult | { refuse: KitGenerateErrorReason } | ((params: KitGenerateParams) => KitGenerateResult | { refuse: KitGenerateErrorReason } | Promise<KitGenerateResult | { refuse: KitGenerateErrorReason }>)

/** A display mode (Kit UI protocol section 9), as the UI configuration's `modes` names it. */
type KitDisplayMode = NonNullable<NonNullable<KitUiConfig['modes']>['default']>

export type DevHostOptions = {
  /** The sample opened at start, relative to the page (`./sample/Sample.kslide`). */
  sample?: string
  /** The editor's page, relative to this one. */
  entry?: string
  /** Workspace files `host/pick` and `links/pick` may answer with. */
  pickable?: RegExp
  /** Extra files put in the workspace before the sample opens (workspace path → URL). */
  files?: Record<string, string>
  /** The workspace folder the sample opens in (none: the workspace root), so its links resolve against it. */
  folder?: string
  /**
   * Lends the workspace to the engine (`document.lend`), as Kition lends a project's folder: the
   * kit's Vite config adds `devHostWorkspace()` from `@kition/sdk/dev-host/vite`, which serves the
   * engine's ranged reads of every workspace file.
   */
  lend?: boolean
  /**
   * How picks are answered when no answer is queued: `chooser` opens the chooser, `first` answers
   * at once as tests expect. Default: `first` in an automated browser (`navigator.webdriver`),
   * else `chooser`; `?pick=` overrides it.
   */
  pick?: 'chooser' | 'first'
  /** Serves presence (capability `presence`, protocol section 7e), as `?presence=1` does. */
  presence?: boolean
  /** Serve leases from the simulated collaborators (also ?leases=1). */
  leases?: boolean
  /** Offer an ordered in-memory log and grid leases on the mounted document (?live=1). */
  liveEditing?: boolean
  /**
   * The kit manifest's `files` lists (K15): serves KitFiles 1.2 (`files/*`) under them, opening a
   * document the kit made in a new tab of this page (`files/openDocument`, capability `files-open`).
   */
  kitFiles?: KitFilesManifest
  /**
   * Downloads every file the kit writes through `files/*` to the computer as well (an export, a
   * saved copy, files saved into a folder). Default: on for a person at the page (picks answered by
   * the chooser), off in an automated browser; `?download=1` or `?download=0` overrides it.
   * `downloads` lists them either way.
   */
  download?: boolean
  /** Serves host generation (capability `generate`, protocol section 7j), as `?generate=1` does. */
  generate?: boolean
  /** Serves opening (capabilities `open-file` and `open-url`, protocol section 7i), as `?open=1` does. */
  open?: boolean
  /**
   * Serves describing workspace files (capability `describe-file`, protocol section 7i), as
   * `?describe=1` does: `exists` from the workspace, `kit` from the file's extension in
   * `describeKits` (none when it is not there). An object is the first `describeKits`, by
   * extension without the dot (`{ kmotion: { name: 'motion', title: 'Motion' } }`).
   */
  describe?: boolean | Record<string, { name: string; title: string }>
  /**
   * Offers Kition Desktop's host actions beyond `policy.preferences` (KitHostActions 1.0), for flow
   * tests: `true` every one, or the ids listed; `?host-actions=1` or `?host-actions=<id>,<id>` too.
   */
  hostActions?: boolean | KitionHostActionId[]
  /** What `policy.preferences` answers: the administrator's defaults and locked names. Default: none. */
  policy?: { preferences: Record<string, unknown>; locked?: string[] }
  /** Keeps each document's KDM state (capability `kdm-state`, protocol section 7), as `?kdm-state=1` does. */
  kdmState?: boolean
  /** Keeps each document's KDM state and its checkpoints (capabilities `kdm-state` and `checkpoints`, section 7m), as `?checkpoints=1` does. */
  checkpoints?: boolean
  /** Keeps the person's view state of each document (capability `view-state`, section 7n), as `?view-state=1` does. */
  viewState?: boolean
  /**
   * The host's templates (`KitTemplates 1.0` section 5): serves `template.list`, `template.read`
   * and `template.save` (capability set `KitTemplates 1.0`), each a file of the kit's package
   * (`url`, relative to the page) or bytes, with an optional `data:` thumbnail and a category. What
   * the kit saves as a template is listed after them. `?templates=0` serves none. With
   * `?file-services=1` the host lists `file.new` too, which wins over the gallery (UI-V8).
   */
  templates?: DevTemplate[]
  /**
   * The kit manifest's `formats` (`kit.json`): `files/openDocument` opens bytes in one of its
   * `role: edit` formats as a new document without `kitFiles` (FA19 as amended, TH6), which is how
   * a document made from a template opens (in a new tab of this page).
   */
  formats?: ReadonlyArray<{ id: string; extensions: readonly string[]; role?: string }>
}

/** A `host/open` or `host/openUrl` the editor sent, as `mountKit` checked it. */
export type DevOpen = { method: 'host/open'; params: KitOpenParams } | { method: 'host/openUrl'; params: { url: string } }

export type DevHost = {
  /** The workspace (path → bytes and version); with `lend`, every change is mirrored to the served workspace. */
  files: WorkspaceFiles
  /** Where the workspace is lent to the engine (`document.lend.root`), or `null` without `lend`. */
  lendRoot: string | null
  connection: () => KitConnection | null
  /** The hashes of the assets the page's store keeps (`asset.put`); none with `?assets=0`. */
  assets: () => string[]
  /** The links the open document reported last (`links/changed`, KitLinks LK4), checked. */
  links: () => KitLink[]
  /**
   * Opens a file in the editor, alone: its stored KDM state is dropped (its checkpoints and view
   * state stay); `view` is where in it to show first (`document.view`).
   */
  open: (path: string, bytes: ArrayBuffer, options?: { view?: KitView }) => Promise<void>
  /**
   * Reloads the editor on the open document as the workspace holds it (its last save), keeping
   * its KDM state, checkpoints and view state, as reopening a file in Kition does.
   */
  reload: (options?: { view?: KitView }) => Promise<void>
  /**
   * Changes the open document's file outside the editor, as another program saving it would: the
   * editor closes, the workspace takes `bytes` at a new version, and the editor reopens it with its
   * KDM state, checkpoints and view state kept. The host hands the stored KDM state over although its
   * `fileStamp` names the earlier version (UI-R1): the kit opens with it and records the file's
   * difference as one `import` change.
   */
  reopenChanged: (bytes: ArrayBuffer, options?: { view?: KitView }) => Promise<void>
  /** The KDM states, checkpoints and view states kept (with `kdmState`, `checkpoints`, `viewState`): `kdmState(path)`, `checkpoints(path)` (newest first), `viewState(path)`. */
  history: DevHistory
  /**
   * Records a checkpoint as the host does (origin `save`, `agent`, ...) at the open document's
   * KDM state version (asked of the kit) and stored KDM state; `null` without them or without `checkpoints`.
   */
  recordCheckpoint: (record: DevCheckpointRecord) => Promise<KitCheckpoint | null>
  /**
   * Restores the open document to the state checkpoint `id` keeps, as a host's "restore this
   * version" does: `kdmState/restore` with its snapshot and blobs, one step of the person's undo.
   * Answers the kit's damage.
   */
  restoreCheckpoint: (id: string, origin?: RestoreOrigin) => Promise<{ damage: unknown }>
  /** Every `document/changed` the editor sent. */
  changes: unknown[]
  /** Sends a UI configuration (`ui/configure`) and keeps it for the next open. */
  configure: (ui: KitUiConfig) => void
  /** Every `ui/action` the editor sent. */
  actions: unknown[]
  /** Switches the color scheme (`ui/theme`). */
  setScheme: (scheme: 'light' | 'dark') => void
  /** Every `presence/set` the editor sent, checked (with presence served). */
  presences: KitPresence[]
  /**
   * Plays the other people in the document: sends them as `presence/peers` (the whole list) and
   * again to each editor opened after (with presence served).
   */
  setPeers: (peers: KitPeerPresenceInput[], leases?: DevPeerLease[]) => void
  /** Submit against the given head. null identifies the mounted editor, another id a simulated peer. */
  submitLive: (after: number, author: string | null, batch: LiveExport) => Promise<number>
  /** Every `document/schema` the editor sent: a newer kit edited the document. */
  schemas: KitSchemaReport[]
  /** Empty folders in the workspace (KitFiles), beside the folders the files' paths make. */
  folders: Set<string>
  /** Queues `host/pick`'s next answers, one per pick; with none queued it answers as the `pick` option says. */
  scriptHostPick: (...answers: ScriptedHostPick[]) => void
  /** Every `host/pick` the editor sent. */
  hostPicks: Array<{ purpose: string; accept: string[] }>
  /** Queues the picker's next answers (`files/pick`), one per pick; with none queued it answers as the `pick` option says (`first` cancels). */
  scriptPick: (...answers: ScriptedPick[]) => void
  /** Every grant (KitFiles section 7's grant log). */
  grants: KitFileGrant[]
  /** Every `files/*` request the editor sent, as it sent it. */
  fileRequests: Array<{ method: string; params: unknown }>
  /** File names requested by host/write (export mode) and files/create, before the host chooses a destination. */
  exportNames: string[]
  /** Every print: its title and the PDF's size. `printAnswer` is what the print dialog answers. */
  prints: Array<{ title: string; size: number }>
  printAnswer: boolean
  /** The path-shaped strings in the editor's `files/*` requests (KitFiles section 13); none is a pass. */
  checkNoPaths: () => PathLeak[]
  /** Every `host/generate` the editor sent whose purpose a host accepts (with generation served). */
  generated: KitGenerateParams[]
  /** Queues the next `host/generate` answers, one per request; with none queued it is refused as `unavailable`. */
  scriptGenerate: (...answers: ScriptedGenerate[]) => void
  /** Every `host/open` and `host/openUrl` the editor sent (with opening served), in order. */
  opens: DevOpen[]
  /** What an open answers (`opened`); `false` plays a person who cancelled. */
  openAnswer: boolean
  /** The kits `host/describe` names, by extension without the dot, lowercase (with describing served); change it to describe others. */
  describeKits: Record<string, { name: string; title: string }>
  /** Every path the editor asked `host/describe` about (with describing served), in order. */
  describes: string[]
  /** Every file the kit committed through `files/*` (path and size), downloaded to the computer too when `download` is on. */
  downloads: Array<{ path: string; size: number }>
  /**
   * Every `files/openDocument` the editor sent: the name, size and placement of what it opened. A
   * person's opens in a new tab of this page (its address carries `?open-document=<token>`, and the
   * new tab takes the bytes from this one); when the browser blocks the tab, the top bar offers a
   * button that opens it.
   */
  openedDocuments: Array<{ name: string; size: number; mime?: string; placement: 'tab' | 'window'; file: boolean }>
  /** The host actions offered (`action:<id>`): `policy.preferences`, and with `hostActions` those named. */
  hostActionsServed: readonly KitionHostActionId[]
  /** Every `host/action` the editor sent to an action offered here (Kition's host actions), in order. */
  hostActionRequests: Array<{ id: KitionHostActionId; params: Record<string, unknown> }>
  /** Queues the next answers of a host action, one per request; with none queued it answers as the development desktop does. */
  scriptHostAction: (id: KitionHostActionId, ...answers: ScriptedHostAction[]) => void
  /** Every unscripted `print.submit` to the development printer. */
  printJobs: DevHostActions['printJobs']
  /** Every unscripted `mail.send`. */
  mails: DevHostActions['mails']
  /** The command `document.beforeClose` named last; null when withdrawn or never named. */
  readonly beforeClose: DevHostActions['beforeClose']
  /**
   * The templates served (with `templates`): `entries` listed, `saved` by the kit, `requests` the
   * kit sent, and `saveAnswer`, what an unattended Save as Template confirmation answers (`false`:
   * the person declined). `null` when no templates are served.
   */
  templates: DevTemplates | null
  /** Queues the link chooser's next answers (`links/pick`), one per pick; with none queued it answers as the `pick` option says (`first`: the `pickable` files). */
  scriptLinkPick: (...answers: ScriptedLinkPick[]) => void
  /** Every `links/pick` the editor sent, as `mountKit` checked it. */
  linkPicks: KitLinksPickParams[]
}

declare global {
  interface Window {
    devHost: DevHost
  }
}

const THEMES = {
  light: { colorScheme: 'light' as const, tokens: { '--kit-primary': '#5645d4', '--kit-surface': '#ffffff', '--kit-surface-muted': '#fafaf9', '--kit-canvas': '#f6f5f4', '--kit-text': '#1a1a1a', '--kit-text-muted': '#5d5b54', '--kit-border': '#e5e3df' } },
  dark: { colorScheme: 'dark' as const, tokens: { '--kit-primary': '#8b7ff0', '--kit-surface': '#1b1e23', '--kit-surface-muted': '#22262c', '--kit-canvas': '#15171b', '--kit-text': '#eceff1', '--kit-text-muted': '#a9b0ba', '--kit-border': '#33373e' } },
}

/** Whether `name` has one of the extensions in `accept` (with or without their dot); an empty list accepts any. */
export function accepts(accept: readonly string[] | undefined, name: string) {
  const extension = name.split('.').pop()?.toLowerCase() ?? ''
  return !accept?.length || accept.some((item) => item.replace(/^\./, '').toLowerCase() === extension)
}

/** The person of the development host by default: `?me=<id>` and `?name=<name>` give another. */
export const DEV_PERSON = { id: 'user:local', name: 'Local User' }

/** The document's `readOnly` and `comments` for a `?role=` of `viewer` or `commenter`, and the person's identity for another. */
export function roleInit(role: string | null, me: { id: string; name: string } = DEV_PERSON) {
  // The person writing: their own comments are theirs (KitCommon CM-C5), a viewer and a commenter read only.
  if (role !== 'viewer' && role !== 'commenter') return { comments: { me: me.id, name: me.name, canComment: true } }
  return { readOnly: true, comments: { me: `dev-${role}`, name: role === 'viewer' ? 'Viewer' : 'Commenter', canComment: role === 'commenter' } }
}

/** `path` with `.` and `..` segments resolved; `null` when it climbs above the workspace. */
function normalPath(path: string) {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(part)
  }
  return parts.join('/')
}

/**
 * The workspace path a link names from the document at `from` (KitLinks 1.0 LR4): a path relative
 * to its folder (a leading `/` from the workspace root), or, for a bare name, the file with that
 * name, one of `from`'s extension first. A name with no file answers the path to create, beside
 * the document with its extension. `exists` says whether it is there; `null` is no workspace path.
 */
export function resolveLink(link: KitLinkRef, from: string, files: ReadonlySet<string> | ReadonlyMap<string, unknown>): { path: string; exists: boolean } | null {
  const folder = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : ''
  if (link.path) {
    const path = normalPath(link.path.startsWith('/') ? link.path : `${folder}/${link.path}`)
    return path ? { path, exists: files.has(path) } : null
  }
  if (!link.name || link.name.includes('/')) return null
  const extension = from.includes('.') ? from.slice(from.lastIndexOf('.')) : ''
  const stem = (path: string) => (path.split('/').pop() ?? '').replace(/\.[^.]*$/, '').toLowerCase()
  const named = [...files.keys()].filter((path) => stem(path) === link.name!.toLowerCase())
  const found = named.find((path) => path.endsWith(extension)) ?? named[0]
  if (found) return { path: found, exists: true }
  const created = normalPath(`${folder}/${link.name}${extension}`)
  return created ? { path: created, exists: false } : null
}

const DISPLAY_MODES: readonly KitDisplayMode[] = ['menus', 'classic']

/**
 * The `ui.modes` for a `?modes=` list (`classic`, `menus,classic`): only those allowed, the first the
 * default; nothing without one. A name that is not a display mode is dropped, with a warning.
 */
export function modesInit(param: string | null): KitUiConfig['modes'] {
  const modes: KitDisplayMode[] = []
  for (const name of (param ?? '').split(',').map((mode) => mode.trim()).filter(Boolean)) {
    if ((DISPLAY_MODES as readonly string[]).includes(name)) modes.push(name as KitDisplayMode)
    else console.warn(`kit-dev-host: ?modes= names an unknown display mode "${name}" (one of ${DISPLAY_MODES.join(', ')})`)
  }
  return modes.length ? { allowed: modes, default: modes[0] } : undefined
}

export function startDevHost(options: DevHostOptions = {}) {
  const search = new URLSearchParams(location.search)
  const files = new WorkspaceFiles()
  const strings = devHostStrings(search.get('locale') ?? navigator.language)
  const lendRoot = options.lend ? `${location.origin}${WORKSPACE_PATH}/${typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Math.random().toString(36).slice(2)}/` : null
  files.lendRoot = lendRoot
  files.onLendFailed = () => {
    console.warn(strings.lendFailed)
    status.textContent = strings.lendFailed
  }
  const pickParam = search.get('pick')
  const pickMode: 'chooser' | 'first' = pickParam === 'chooser' || pickParam === 'first' ? pickParam : (options.pick ?? (navigator.webdriver ? 'first' : 'chooser'))
  const hostPickAnswers: ScriptedHostPick[] = []
  const exportNames: string[] = []
  const hostPicks: Array<{ purpose: string; accept: string[] }> = []
  const frame = document.getElementById('kit') as HTMLIFrameElement
  const status = document.getElementById('status') as HTMLElement
  const picker = document.getElementById('file') as HTMLInputElement | null
  const changes: unknown[] = []
  const entry = options.entry ?? './index.html'
  const pickable = options.pickable ?? /\.(png|jpe?g|gif|svg|webp)$/i
  let connection: KitConnection | null = null
  const servesPresence = options.presence === true || new URLSearchParams(location.search).get('presence') === '1'
  const presences: KitPresence[] = []
  const schemas: KitSchemaReport[] = []
  const servesLive = options.liveEditing === true || search.get('live') === '1'
  const servesLeases = servesLive || options.leases === true || search.get('leases') === '1'
  const collaboration = new DevCollaboration()
  let leaseSession: ReturnType<DevCollaboration['session']> | undefined
  const folders = new Set<string>()
  const picks: ScriptedPick[] = []
  const grants: KitFileGrant[] = []
  const fileRequests: Array<{ method: string; params: unknown }> = []
  const prints: Array<{ title: string; size: number }> = []
  const servesGenerate = options.generate === true || new URLSearchParams(location.search).get('generate') === '1'
  const generated: KitGenerateParams[] = []
  const generations: ScriptedGenerate[] = []
  const extraActions = options.hostActions === true ? hostActionsParam('1') : Array.isArray(options.hostActions) ? options.hostActions : hostActionsParam(search.get('host-actions'))
  const hostActions = new DevHostActions([...new Set<KitionHostActionId>(['policy.preferences', ...extraActions])], { preferences: options.policy?.preferences ?? {}, locked: options.policy?.locked ?? [] })
  const servesOpen = options.open === true || new URLSearchParams(location.search).get('open') === '1'
  const opens: DevOpen[] = []
  const servesDescribe = Boolean(options.describe) || search.get('describe') === '1'
  const describes: string[] = []
  const linkPickAnswers: ScriptedLinkPick[] = []
  const linkPicks: KitLinksPickParams[] = []
  let reportedLinks: KitLink[] = []
  const servesCheckpoints = options.checkpoints === true || search.get('checkpoints') === '1'
  const servesKdmState = servesLive || servesCheckpoints || options.kdmState === true || search.get('kdm-state') === '1'
  const servesViewState = options.viewState === true || search.get('view-state') === '1'
  const history = new DevHistory()
  let documentPath = ''
  const downloadParam = search.get('download')
  const downloading = downloadParam === '1' ? true : downloadParam === '0' ? false : (options.download ?? pickMode === 'chooser')
  const downloads: Array<{ path: string; size: number }> = []
  const openedDocuments: DevHost['openedDocuments'] = []
  // A kit's own edit formats open as new documents without `kitFiles` (FA19 as amended).
  const editExtensions = (options.formats ?? []).filter((format) => format.role === 'edit').flatMap((format) => format.extensions.map((extension) => extension.replace(/^\./, '').toLowerCase()))
  const servesFiles = Boolean(options.kitFiles) || editExtensions.length > 0
  const handoff = servesFiles ? new DocumentHandoff() : null
  // The host's templates, confirmed as a host confirms a save (UI-V5): by the person, or unattended by `saveAnswer`.
  const devTemplates =
    options.templates && search.get('templates') !== '0'
      ? new DevTemplates(options.templates, {
          ...(pickMode === 'chooser' ? { confirm: (name: string) => askName({ title: strings.saveAsTemplate, value: name, purpose: 'template.save' }, strings) } : {}),
        })
      : null
  /** The workspace as KitFiles storage: every commit is listed, and downloaded for a person. */
  const kitStorage = (() => {
    const storage = memoryFilesStorage(files, () => folderOf(documentPath), folders)
    const commit = storage.commit
    storage.commit = async (path, bytes, mode) => {
      const committed = await commit(path, bytes, mode)
      downloads.push({ path, size: bytes.byteLength })
      if (downloading) downloadBytes(path.split('/').pop() ?? path, bytes)
      return committed
    }
    return storage
  })()

  const personalKey = `kit-dev-host:personal:${location.pathname}`
  const actions: unknown[] = []
  let scheme: 'light' | 'dark' = new URLSearchParams(location.search).get('scheme') === 'dark' ? 'dark' : 'light'
  // `?modes=classic` pins the editor's display mode (flow tests that click the Classic ribbon).
  const queryModes = modesInit(new URLSearchParams(location.search).get('modes'))
  let hostConfig: KitUiConfig = queryModes ? { modes: queryModes } : {}
  const personal = (): string[] => {
    try {
      return JSON.parse(localStorage.getItem(personalKey) ?? '[]') as string[]
    } catch {
      return []
    }
  }
  const current = (): KitUiConfig => ({ ...hostConfig, personal: { hide: personal() } })

  // A small panel in the header: paste a configuration, apply it, switch the scheme.
  const panel = document.createElement('details')
  panel.innerHTML = '<summary>UI configuration</summary><textarea rows="6" cols="60" spellcheck="false">{}</textarea><button type="button">Apply</button><select><option value="light">Light</option><option value="dark">Dark</option></select>'
  const workspace = workspacePanel(files, () => folderOf(documentPath), strings)
  status.parentElement?.append(panel, workspace.panel)
  files.changed = workspace.render
  const field = panel.querySelector('textarea')!
  const select = panel.querySelector('select')!
  select.value = scheme
  panel.querySelector('button')!.addEventListener('click', () => {
    try {
      configure(JSON.parse(field.value) as KitUiConfig)
    } catch (error) {
      status.textContent = `configuration: ${error instanceof Error ? error.message : String(error)}`
    }
  })
  select.addEventListener('change', () => setScheme(select.value === 'dark' ? 'dark' : 'light'))

  function configure(ui: KitUiConfig) {
    hostConfig = { hide: ui.hide, disable: ui.disable, add: ui.add, modes: ui.modes ?? queryModes }
    field.value = JSON.stringify(hostConfig, null, 2)
    connection?.configure(current())
  }

  function setScheme(next: 'light' | 'dark') {
    scheme = next
    select.value = next
    connection?.setTheme(THEMES[next])
  }

  /**
   * A new document no file holds yet (`files/openDocument` with bytes, FA19; KitTemplates 1.0 TH8):
   * the editor opens it with `document.unsaved`, the host keeps no document data for it (no KDM
   * state, checkpoints or view state), and its first save (`host/write` of mode `save`) makes the
   * workspace file.
   */
  let unsavedDocument: { path: string; bytes: ArrayBuffer } | null = null

  async function openUnsaved(path: string, bytes: ArrayBuffer) {
    unsavedDocument = { path, bytes }
    await mount(path, {})
  }

  async function open(path: string, bytes: ArrayBuffer, openOptions: { view?: KitView } = {}) {
    unsavedDocument = null
    files.set(path, { bytes, version: 1 })
    // A file opened alone starts without a KDM state (UI-R3).
    history.forget(path)
    await mount(path, openOptions)
  }

  async function reload(openOptions: { view?: KitView } = {}) {
    if (!documentPath || !files.has(documentPath)) throw new Error('no document is open')
    await mount(documentPath, openOptions)
  }

  async function reopenChanged(bytes: ArrayBuffer, openOptions: { view?: KitView } = {}) {
    const file = documentPath ? files.get(documentPath) : undefined
    if (!file) throw new Error('no document is open')
    // Closed first, so the editor does not follow the change itself while it is still open.
    connection?.close()
    connection = null
    files.set(documentPath, { bytes: bytes.slice(0), version: file.version + 1 })
    await mount(documentPath, openOptions)
  }

  async function recordCheckpoint(record: DevCheckpointRecord) {
    if (!servesCheckpoints || !connection) return null
    const version = await connection.kdmState.version().catch(() => null)
    return version ? history.record(documentPath, base64(version), record) : null
  }

  async function restoreCheckpoint(id: string, origin: RestoreOrigin = { kind: 'person', principal: 'person:dev', label: 'Restore' }) {
    if (!servesCheckpoints || !connection) throw new Error('no document with checkpoints is open')
    const { snapshot, blobs } = await history.handlers().checkpoints.read({ path: documentPath, id })
    return connection.kdmState.restore(snapshot, blobs, origin)
  }

  // The page's asset store (`asset.put`, `asset.get`): bytes by SHA-256, for every document it opens.
  const devAssets = new Map<string, { bytes: ArrayBuffer; mime: string }>()
  async function mount(path: string, openOptions: { view?: KitView }) {
    connection?.close()
    connection = null
    documentPath = path
    status.textContent = `opening ${path}…`
    // The kit announces itself when it loads (protocol section 1); mountKit waits for that.
    frame.src = `${entry}?${Date.now()}`
    const unsaved = unsavedDocument?.path === path
    const file = unsaved ? { bytes: unsavedDocument!.bytes, version: 0 } : files.get(path)!
    const search = new URLSearchParams(location.search)
    const access = roleInit(search.get('role'), { id: search.get('me') || DEV_PERSON.id, name: search.get('name') || DEV_PERSON.name })
    leaseSession = servesLeases ? collaboration.session(access, list => connection?.leasesChanged(list)) : undefined
    const kept = history.handlers()
    // Where a new document's first save put it, when its name was taken (`Letter 2.kdoc`): later
    // saves and its document data go there, not to the file of that name.
    let savedAs: string | null = null
    const savedPath = (wanted: string) => (unsaved && savedAs && wanted === path ? savedAs : wanted)
    try {
      connection = await mountKit(frame, {
        origin: location.origin,
        host: { name: 'Development host', version: '1' },
        document: {
          path,
          name: path.split('/').pop() ?? path,
          bytes: file.bytes.slice(0),
          version: unsaved ? null : String(file.version),
          ...(unsaved ? { unsaved: true as const } : {}),
          lend: lendRoot ? { root: lendRoot, folder: folderOf(path) } : undefined,
          ...access,
          ...(openOptions.view ? { view: openOptions.view } : {}),
        },
        theme: THEMES[scheme],
        locale: new URLSearchParams(location.search).get('locale') ?? navigator.language,
        shortcuts: ['Cmd+W', 'Cmd+N', 'Cmd+O', 'Cmd+,'],
        ui: current(),
        liveEditing: servesLive,
        handlers: {
          // The asset store (`asset.put`, `asset.get`), in the page's memory: what Kition keeps in
          // the workspace's `.kition/objects/` (`?assets=0`: a host that keeps none, which a kit
          // says when it is asked to add a picture). `?file-services=1` adds the host's File rows.
          // `?file-services=1`: Kition Desktop's File rows (CM-S1; no version history or sharing, which Kition One serves). Each only says in the status what a host would do.
          services: {
            ...(devTemplates ? devTemplates.services() : {}),
            ...(new URLSearchParams(location.search).get('assets') === '0'
              ? {}
              : {
                'asset.put': async ({ bytes, mime }: { bytes: ArrayBuffer; mime: string }) => {
                  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
                  if (!devAssets.has(hash)) devAssets.set(hash, { bytes: bytes.slice(0), mime })
                  return { hash }
                },
                'asset.get': ({ hash }: { hash: string }) => {
                  const found = devAssets.get(hash)
                  return { asset: found ? { bytes: found.bytes.slice(0), mime: found.mime } : null }
                },
              }),
            ...(new URLSearchParams(location.search).get('file-services') === '1'
              ? Object.fromEntries(
                  (['file.new', 'file.open', 'file.move', 'file.reveal', 'file.delete', 'file.rename'] as const).map((id) => [
                    id,
                    () => {
                      status.textContent = `host service ${id}`
                      return id === 'file.rename' ? { name: null } : { done: true }
                    },
                  ]),
                )
              : {}),
          },
          read: ({ path: wanted, offset, length }) => {
            const found = files.get(savedPath(wanted))
            if (!found) throw new Error(`${wanted} is not in the workspace`)
            const start = offset ?? 0
            const bytes = offset != null || length != null ? found.bytes.slice(start, length != null ? start + length : undefined) : found.bytes.slice(0)
            return { bytes, version: String(found.version), size: found.bytes.byteLength }
          },
          stamp: ({ path: wanted }) => {
            if (unsavedDocument?.path === wanted) return { version: null }
            const found = files.get(savedPath(wanted))
            return { version: found ? String(found.version) : null }
          },
          write: ({ path: wanted, bytes, mode }) => {
            if (mode === 'export') exportNames.push(wanted.split('/').pop() ?? wanted)
            // The first save of a new, unsaved document makes its file, under a free name.
            if (mode === 'save' && unsavedDocument?.path === wanted) {
              const target = files.has(wanted) ? freePath(files, folderOf(wanted), wanted.split('/').pop() ?? wanted) : wanted
              unsavedDocument = null
              savedAs = target
              documentPath = target
              files.set(target, { bytes, version: 1 })
              return { path: target, version: '1' }
            }
            let target = mode === 'save' ? savedPath(wanted) : wanted
            if (mode !== 'save') for (let number = 2; files.has(target); number += 1) target = wanted.replace(/(\.[^./]+)?$/, ` ${number}$1`)
            const version = (files.get(target)?.version ?? 0) + 1
            files.set(target, { bytes, version })
            return { path: target, version: String(version) }
          },
          // A workspace file the host may answer with and the kit accepts (`accept` lists extensions).
          pick: async (params) => {
            hostPicks.push(params)
            const next = hostPickAnswers.shift()
            if (next !== undefined) return { path: typeof next === 'function' ? next(params) : next }
            const fitting = pickableFiles(params.accept)
            if (pickMode === 'first') return { path: fitting[0] ?? null }
            const [chosen] = await chooseFiles(files, { candidates: fitting, accept: params.accept, multiple: false, folder: folderOf(documentPath), purpose: params.purpose }, strings)
            return { path: chosen ?? null }
          },
          // The document's links (`links/changed`, LK4): the dev host keeps the last report.
          linksChanged: (links) => {
            reportedLinks = links
          },
          // Files to link, in place (UI-N2): mountKit makes them document-relative links.
          pickLinks: async (params) => {
            linkPicks.push(params)
            const next = linkPickAnswers.shift()
            const fitting = pickableFiles(params.accept)
            const chosen = next
              ? typeof next === 'function'
                ? next(params)
                : next
              : pickMode === 'first'
                ? fitting
                : await chooseFiles(files, { candidates: fitting, accept: params.accept, multiple: params.multiple === true, folder: folderOf(documentPath), purpose: params.purpose }, strings)
            return chosen.filter((name) => files.has(name)).map((name) => ({ path: name, version: String(files.get(name)!.version) }))
          },
          openAgent: () => {
            status.textContent = 'the editor asked for the agent'
          },
          changed: (state) => {
            changes.push(state)
            status.textContent = `${path}: revision ${state.revision}${state.dirty ? ', unsaved' : ''}`
          },
          notify: (notice) => {
            status.textContent = `${notice.level}: ${notice.title}`
            if (notice.color) {
              const swatch = document.createElement('span')
              swatch.setAttribute('aria-hidden', 'true')
              swatch.textContent = '● '
              swatch.style.color = notice.color
              status.prepend(swatch)
            }
          },
          shortcut: (key) => {
            status.textContent = `host shortcut ${key.key}`
          },
          customize: ({ personal: kept }) => {
            localStorage.setItem(personalKey, JSON.stringify(kept.hide))
          },
          action: (params) => {
            actions.push(params)
            status.textContent = `host button ${params.id}`
          },
          schema: (report) => {
            schemas.push(report)
          },
          actions: hostActions.handlers(),
          ...(leaseSession && { leases: leaseSession }),
          ...(servesPresence ? { presence: (presence: KitPresence) => void presences.push(presence) } : {}),
          ...(servesGenerate ? { generate: (params: KitGenerateParams) => generate(params) } : {}),
          ...(servesOpen ? { open: (params: KitOpenParams) => openLink(params), openUrl: (params: { url: string }) => openUrl(params) } : {}),
          ...(servesDescribe ? { describe: ({ path: wanted }: { path: string }) => describeFile(wanted) } : {}),
          // TH8: no document data for a new document before its first save. The save's own KDM
          // state write, right after the write that made the file, keeps the comments written
          // meanwhile (and the KDM state) for the new file.
          ...(servesKdmState && !unsaved ? { kdmStateRead: kept.kdmStateRead, kdmStateWrite: kept.kdmStateWrite } : {}),
          ...(servesKdmState && unsaved
            ? {
                kdmStateRead: () => null,
                kdmStateWrite: (params: Parameters<typeof kept.kdmStateWrite>[0]) => {
                  if (unsavedDocument?.path === path) throw new KitRpcError(-32000, `${path} is not saved yet: its comments and history are kept once it is`, { reason: 'not-allowed' })
                  return kept.kdmStateWrite({ ...params, path: savedPath(params.path) })
                },
              }
            : {}),
          ...(servesCheckpoints && !unsaved ? { checkpoints: kept.checkpoints } : {}),
          ...(servesViewState && !unsaved ? { viewState: kept.viewState } : {}),
        },
        ...(devTemplates ? { capabilitySets: ['KitTemplates 1.0'] } : {}),
        ...(servesFiles
          ? {
              files: {
                storage: kitStorage,
                kit: 'dev-kit',
                principal: 'dev-person',
                manifest: editExtensions.length ? { ...options.kitFiles, edit: editExtensions } : options.kitFiles!,
                pick: async (params: KitFilesPickParams) => {
                  const next = picks.shift()
                  if (next) return typeof next === 'function' ? next(params) : next
                  if (pickMode === 'first') return []
                  // A person names the file (or the new folder) to save into, beside the document.
                  if (params.mode === 'save' || params.mode === 'folder') {
                    const name = await askName({ title: params.mode === 'save' ? strings.saveAs : strings.saveFolder, value: params.mode === 'save' ? (params.suggestedName ?? 'Untitled') : 'Exported', purpose: params.purpose }, strings)
                    if (!name) return []
                    const folder = folderOf(documentPath)
                    const path = folder ? `${folder}/${name}` : name
                    if (params.mode === 'folder' && !files.has(path)) folders.add(path)
                    return [path]
                  }
                  const fitting = [...files.keys()].filter((name) => name !== documentPath && !name.split('/').some((part) => part.startsWith('.')) && accepts(params.accept, name))
                  return chooseFiles(files, { candidates: fitting, accept: params.accept, multiple: params.multiple === true, folder: folderOf(documentPath), purpose: params.purpose }, strings)
                },
                print: async ({ bytes: pdf, title }: { bytes: Uint8Array; title: string }) => {
                  prints.push({ title, size: pdf.byteLength })
                  return window.devHost.printAnswer
                },
                openDocument: (opened: KitOpenedDocument) => openDocument(opened),
                log: (grant: KitFileGrant) => void grants.push(grant),
                trace: (method: string, params: unknown) => {
                  fileRequests.push({ method, params })
                  if (method === 'files/create') exportNames.push((params as { suggestedName: string }).suggestedName)
                },
              },
            }
          : {}),
      })
      if (connection.live) await connection.live.start(0)
      if (servesPresence && collaboration.peers.length) connection.peersChanged(collaboration.peers)
      status.textContent = `${path} open in ${connection.kit.id} ${connection.kit.version}`
    } catch (error) {
      status.textContent = `could not open ${path}: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  /** The workspace files `pickable` names that `accept` takes, never the open document. */
  function pickableFiles(accept: readonly string[]) {
    return [...files.keys()].filter((name) => name !== documentPath && pickable.test(name) && accepts(accept, name))
  }

  async function generate(params: KitGenerateParams): Promise<KitGenerateResult> {
    generated.push(params)
    status.textContent = `the editor asked to generate for ${params.purpose}`
    const next = generations.shift() ?? { refuse: 'unavailable' as const }
    const answer = typeof next === 'function' ? await next(params) : next
    if ('refuse' in answer) throw new KitRpcError(-32000, `the development host refused: ${answer.refuse}`, { reason: answer.refuse })
    return answer
  }

  async function openLink(params: KitOpenParams) {
    opens.push({ method: 'host/open', params })
    status.textContent = `the editor asked to open ${JSON.stringify(params.link)}`
    const target = resolveLink(params.link, documentPath, files)
    if (!target) throw new KitRpcError(-32000, 'the link is not in the workspace', { reason: 'not-found' })
    if (!target.exists) {
      if (!params.create) throw new KitRpcError(-32000, `${target.path} is not in the workspace`, { reason: 'not-found' })
      files.set(target.path, { bytes: new ArrayBuffer(0), version: 1 })
    }
    return { opened: window.devHost.openAnswer }
  }

  /**
   * `files/openDocument`: a new tab of this page opens the bytes (it claims them from `handoff`);
   * a tab the browser blocks (no gesture left) waits for the person to press the button the top
   * bar offers, or to dismiss it.
   */
  async function openDocument(opened: KitOpenedDocument) {
    const bytes = 'ref' in opened ? files.get(opened.ref)?.bytes.slice(0) : (opened.bytes.buffer.slice(opened.bytes.byteOffset, opened.bytes.byteOffset + opened.bytes.byteLength) as ArrayBuffer)
    if (!bytes || !handoff) throw fileError('file-not-granted', 'the file is gone')
    const mime = 'mime' in opened ? opened.mime : undefined
    openedDocuments.push({ name: opened.name, size: bytes.byteLength, ...(mime ? { mime } : {}), placement: opened.placement, file: 'ref' in opened })
    status.textContent = `the editor opened ${opened.name}`
    // Bytes the kit made are a new document no file holds yet (FA19): the tab opens it unsaved.
    const address = DocumentHandoff.address(handoff.offer({ name: opened.name, bytes, ...(mime ? { mime } : {}), ...('ref' in opened ? {} : { unsaved: true }) }))
    const show = () => window.open(address, '_blank', opened.placement === 'window' ? 'popup' : undefined) !== null
    if (show()) return true
    return new Promise<boolean>((resolve) => {
      const offer = document.createElement('span')
      offer.dataset.devHostOpen = ''
      const open = document.createElement('button')
      open.type = 'button'
      open.textContent = strings.openTab.replace('{name}', opened.name)
      const dismiss = document.createElement('button')
      dismiss.type = 'button'
      dismiss.textContent = '×'
      dismiss.setAttribute('aria-label', strings.cancel)
      const done = (answer: boolean) => {
        offer.remove()
        resolve(answer)
      }
      open.addEventListener('click', () => done(show()))
      dismiss.addEventListener('click', () => done(false))
      offer.append(open, dismiss)
      status.parentElement?.append(offer)
    })
  }

  /** `host/describe`: whether the workspace has `path`, and the kit `describeKits` names for its extension. */
  function describeFile(path: string) {
    describes.push(path)
    const name = path.split('/').pop() ?? path
    const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
    const kit = extension ? window.devHost.describeKits[extension] : undefined
    return { exists: files.has(path), ...(kit ? { kit: { name: kit.name, title: kit.title } } : {}) }
  }

  async function openUrl(params: { url: string }) {
    opens.push({ method: 'host/openUrl', params })
    status.textContent = `the editor asked to open ${params.url}`
    return { opened: window.devHost.openAnswer }
  }

  function setPeers(next: KitPeerPresenceInput[], leases = collaboration.leases) {
    collaboration.replace(next, leases)
    if (servesPresence) connection?.peersChanged(collaboration.peers)
    if (leaseSession) connection?.leasesChanged(leaseSession.list())
  }

  window.devHost = {
    files,
    lendRoot,
    connection: () => connection,
    assets: () => [...devAssets.keys()],
    links: () => reportedLinks,
    open,
    reload,
    reopenChanged,
    restoreCheckpoint,
    history,
    recordCheckpoint,
    changes,
    configure,
    actions,
    setScheme,
    presences,
    setPeers,
    submitLive: async (after, author, batch) => {
      if (!leaseSession || !connection?.live) throw new Error('no live document is open')
      return leaseSession.submitLive(connection.live, after, author, batch)
    },
    schemas,
    folders,
    scriptHostPick: (...answers) => void hostPickAnswers.push(...answers),
    hostPicks,
    exportNames,
    scriptPick: (...answers) => void picks.push(...answers),
    grants,
    fileRequests,
    prints,
    printAnswer: true,
    checkNoPaths: () => checkNoPaths(fileRequests),
    generated,
    scriptGenerate: (...answers) => void generations.push(...answers),
    opens,
    openAnswer: true,
    describeKits: typeof options.describe === 'object' ? Object.fromEntries(Object.entries(options.describe).map(([extension, kit]) => [extension.replace(/^\./, '').toLowerCase(), kit])) : {},
    describes,
    scriptLinkPick: (...answers) => void linkPickAnswers.push(...answers),
    linkPicks,
    templates: devTemplates,
    downloads,
    openedDocuments,
    hostActionsServed: hostActions.served,
    hostActionRequests: hostActions.requests,
    scriptHostAction: (id, ...answers) => hostActions.script(id, ...answers),
    printJobs: hostActions.printJobs,
    mails: hostActions.mails,
    get beforeClose() {
      return hostActions.beforeClose
    },
  }

  picker?.addEventListener('change', async () => {
    const chosen = picker.files?.[0]
    if (chosen) await open(chosen.name, await chosen.arrayBuffer())
  })

  void (async () => {
    for (const [name, url] of Object.entries(options.files ?? {})) {
      const response = await fetch(url).catch(() => null)
      if (response?.ok) files.set(name, { bytes: await response.arrayBuffer(), version: 1 })
    }
    // A tab opened for `files/openDocument` opens what the tab that made it hands over.
    const token = search.get(OPEN_DOCUMENT_PARAM)
    if (token) {
      const claimer = new DocumentHandoff()
      const handed = await claimer.claim(token)
      claimer.close()
      if (handed) await (handed.unsaved ? openUnsaved(freePath(files, '', handed.name), handed.bytes) : open(freePath(files, '', handed.name), handed.bytes))
      else status.textContent = strings.openGone
      return
    }
    if (!options.sample) {
      status.textContent = 'choose a file'
      return
    }
    const response = await fetch(options.sample).catch(() => null)
    if (!response?.ok) {
      status.textContent = 'choose a file'
      return
    }
    // A lent document keeps its folder in its path, so its links resolve against it.
    const name = decodeURIComponent(options.sample.split('/').pop() ?? 'Sample')
    await open(options.folder ? `${options.folder}/${name}` : name, await response.arrayBuffer())
  })()
}
