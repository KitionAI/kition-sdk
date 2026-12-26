/**
 * The host's side of the Kit UI protocol (Kition platform docs/platform/reference/ui-protocol.md): mount an embedded kit UI in an
 * iframe, hand it its port, initialize it with the document, theme, and locale, and serve its
 * file calls with the host's own handlers. Framework-free.
 */
import {
  KIT_UI_PROTOCOL,
  KitPeer,
  FETCH_IMAGE_TYPES,
  KitRpcError,
  LEASE_HELD_REASON,
  isFetchableUrl,
  isGeneratePurpose,
  isOpenableUrl,
  isReady,
  linkPathFrom,
  parseDocumentPermissions,
  parseLinksChanged,
  parseLinksPickParams,
  parseOpenParams,
  parseDescribedFile,
  parsePresence,
  parseSchemaReport,
  type AxisMove,
  type LiveExport,
  type AiRunParams,
  type AiTimes,
  type AiRunResult,
  type AiStep,
  type DocumentState,
  type HostPeer,
  type InitializeResult,
  type KitDocumentInit,
  type KitLease,
  type KitHistoryAuthor,
  type KitLink,
  type KitLinksPickParams,
  type KitNotifications,
  type KitPeerPresence,
  type KitPeerPresenceInput,
  type KitPresence,
  type KitPresenceCaret,
  type KitSchemaReport,
  type KitTheme,
  type KitToHost,
  type KitUiConfig,
  type KitUiElement,
  type KitView,
  type DraftComparison,
  type DraftInfo,
  type DraftOrigin,
  type DraftSummary,
  type RestoreOrigin,
  type ModelBatchParams,
  type ModelBatchResult,
  type StoredKdmState,
  type WrittenKdmState,
  type KitDiagnostic,
  type KitCheckpoint,
  type KitCheckpointRequest,
  CHECKPOINT_DESCRIPTION_LIMIT,
  CHECKPOINT_LABEL_LIMIT,
  CHECKPOINT_LIST_LIMIT,
  KIT_CHECKPOINT_ORIGIN,
  VIEW_STATE_BYTES_LIMIT,
  VIEW_STATE_JSON_LIMIT,
  isArrayBuffer,
  parseViewStateValue,
  viewStateJsonBytes,
  HOST_ACTION_CAPABILITY_PREFIX,
  HOST_SERVICE_CAPABILITY_PREFIX,
  HOST_SERVICES,
  parseCommentAnchor,
  parseKitionComments,
  parseServiceParams,
  parseTemplate,
  parseTemplateList,
  serviceAllowed,
  type KdmStateAndComments,
  type KitionComments,
  type KitCommentAnchor,
  type KitFontFamilyEntry,
  type KitFontUse,
  type KitHostService,
  type KitHostServices,
  type KitLentFace,
  type KitShownThread,
  KDM_STATE_CAPABILITY,
} from '@kition/kit-ui-protocol'
import { fileError, FILES_METHODS, filesCapabilities, openFileSession, sanitizeFileName, serveReveal, type KitFileSession, type KitFilesOptions } from './files'

export { KIT_UI_PROTOCOL, KitRpcError, LEASE_HELD_REASON }
export { fileErrorReason, hostRequestErrorReason, isGeneratePurpose, ACTION_ERROR_REASONS, GENERATE_ERROR_REASONS, GENERATE_PURPOSES, KITION_HOST_ACTIONS } from '@kition/kit-ui-protocol'
export { fontsOver } from './hostFonts'
export { extensionOf, fileError, filesCapabilities, openFileSession, sanitizeFileName, unusedName, FILES_METHODS } from './files'
export type { FilesMethod, KitFileCommitMode, KitFileEntry, KitFileGrant, KitFileGrantFlow, KitFileRef, KitFileSession, KitFileStaging, KitFilesManifest, KitFilesOptions, KitFilesStorage, KitOpenedDocument } from './files'
export type { KitFileErrorReason, KitFileRight, KitFileStat, KitFilesOpenDocumentParams, KitFilesPickParams } from '@kition/kit-ui-protocol'
export type { KitActionErrorReason, KitActionParams, KitActionResult, KitionHostActionId, KitionHostActions, KitDigestHash, KitDigestSignature, KitDuplex, KitPrinter, KitPrinterOptions, KitPrintSubmitParams, KitScanner, KitScanParams, KitSigningIdentity, KitDefinedGeneratePurpose, KitGenerateErrorReason, KitGenerateMessage, KitGenerateParams, KitGeneratePart, KitGeneratePurpose, KitGenerateResult } from '@kition/kit-ui-protocol'
export type { KitView, KitHistoryAuthor } from '@kition/kit-ui-protocol'
export { moveRectangle, type AxisMove, type CellRect, type LiveExport } from '@kition/kit-ui-protocol'
export { colourOf, personColor, PERSON_COLORS, type KitPeerPresenceInput, type KitPresenceRange } from '@kition/kit-ui-protocol'
export { parseKitView } from '@kition/kit-ui-protocol'
export { HOST_SERVICES, SERVICE_ERROR_REASONS, parseCommentAnchor, parseServiceParams, serviceAllowed } from '@kition/kit-ui-protocol'
export { TEMPLATE_CATEGORY_LIMIT, TEMPLATE_ERROR_REASONS, TEMPLATE_ID_LIMIT, TEMPLATE_LIST_LIMIT, TEMPLATE_NAME_LIMIT, TEMPLATE_THUMBNAIL_LIMIT, isTemplateName, isTemplateThumbnail, parseTemplate, parseTemplateList } from '@kition/kit-ui-protocol'
export type { KitTemplate, KitTemplateEntry, KitTemplateErrorReason, KitTemplateList } from '@kition/kit-ui-protocol'
export { COMMENTS_PART_LIMIT, KDM_STATE_CAPABILITY, KITION_COMMENTS_FORMAT, parseKitionComments } from '@kition/kit-ui-protocol'
export type { KitionComment, KitionCommentThread } from '@kition/kit-ui-protocol'
export type { KitClipboardContent, KitClipboardFile, KitCommentAnchor, KitHostService, KitHostServices, KitPerson, KitServiceErrorReason, KitServiceParams, KitServiceResult, KitShownThread } from '@kition/kit-ui-protocol'
export type { KitLink, KitLinkKind, KitLinkRef, KitLinksPickParams, KitOpenErrorReason, KitOpenParams, KitOpenResult, KitPickedLink } from '@kition/kit-ui-protocol'
export type { KitDescribedFile, KitFontFamilyEntry, KitFontUse, KitLentFace } from '@kition/kit-ui-protocol'
export { isOpenableUrl, linkPathFrom, openErrorReason, parseDescribedFile, parseLinkRef, parseLinksPickParams, parseOpenParams, OPEN_ERROR_REASONS, OPEN_URL_SCHEMES } from '@kition/kit-ui-protocol'
export type { KitFetchImageErrorReason, KitFetchImageResult, KitFetchImageType } from '@kition/kit-ui-protocol'
export { FETCH_IMAGE_ERROR_REASONS, FETCH_IMAGE_TYPES, fetchImageErrorReason, isFetchableUrl } from '@kition/kit-ui-protocol'
export type { KitCheckpoint, KitCheckpointErrorReason, KitCheckpointRequest, KitViewState, KitViewStateErrorReason } from '@kition/kit-ui-protocol'
export { CHECKPOINT_DESCRIPTION_LIMIT, CHECKPOINT_ERROR_REASONS, CHECKPOINT_LABEL_LIMIT, CHECKPOINT_LIST_LIMIT, KIT_CHECKPOINT_ORIGIN, VIEW_STATE_BYTES_LIMIT, VIEW_STATE_ERROR_REASONS, VIEW_STATE_JSON_LIMIT, historyErrorReason } from '@kition/kit-ui-protocol'
export type { DocumentState, DraftComparison, DraftInfo, DraftOrigin, DraftSummary, InitializeResult, KitDocumentInit, KitLease, KitPeerPresence, KitPresence, KitPresenceCaret, KitSchemaReport, KitTheme, KitUiConfig, KitUiElement, ModelBatchParams, ModelBatchResult, RestoreOrigin, KdmStateAndComments, KitionComments, StoredKdmState, WrittenKdmState }

type Params<M extends keyof KitToHost> = KitToHost[M][0]
type Result<M extends keyof KitToHost> = KitToHost[M][1] | Promise<KitToHost[M][1]>

/** What the host does for the kit. Every path is workspace-relative; the host checks it (UI-H2). */
export type KitHostHandlers = {
  read: (params: Params<'host/read'>) => Result<'host/read'>
  stamp: (params: Params<'host/stamp'>) => Result<'host/stamp'>
  write: (params: Params<'host/write'>) => Result<'host/write'>
  /** Shows a path this frame exported when it has no KitFiles session (CM-H2). */
  revealExport?: (path: string) => Promise<boolean>
  /**
   * Opens bytes the kit made as a new, unsaved document (`files/openDocument` with bytes, FA19;
   * capability `files-open`) when the frame has no KitFiles session (`MountOptions.files`), such as
   * a document a template made in the shared gallery of an embed (`KitTemplates 1.0` TH5). `name`
   * is sanitized (FA15); a handle is refused, as this frame grants none. The handler decides
   * whether it opens the name's extension (a refusal it throws as a `fileError` reaches the kit) and
   * answers whether it opened. With a session, its own `openDocument` serves instead.
   */
  openDocument?: (document: { bytes: Uint8Array; name: string; mime?: string; placement: 'tab' | 'window'; gesture: boolean }) => Promise<boolean>
  pick?: (params: Params<'host/pick'>) => Result<'host/pick'>
  openAgent?: (params: Params<'host/openAgent'>) => void | Promise<void>
  /**
   * The document's stored KDM state and its keeping (capability `kdm-state`, with `kdmStateWrite`):
   * `null` when none is stored. Answer the stored one whatever its `fileStamp` (UI-R1): the kit
   * opens with it and records a file that differs as one `import` change. Answer the comments part
   * stored with it as `comments` (UI-R8).
   */
  kdmStateRead?: (params: Params<'host/kdmStateRead'>) => Result<'host/kdmStateRead'>
  /**
   * `params.version` (checked: an `ArrayBuffer`) is the version `params.snapshot` holds (UI-R6).
   * `params.comments` (checked: `parseKitionComments`) is the comments part: store it with the KDM
   * state in one commit, delete a stored one when it is `null`, and keep the stored one as it is
   * when it is absent (the kit made no part: one it never read is not deleted) (UI-R8).
   * With `checkpoints` served, `params.checkpoint` (checked: lengths, origin `kit`) asks to record
   * a checkpoint keeping this snapshot and its blobs, in the same step; answer it as
   * `{ checkpoint }`, its `version` this one.
   * At the version of the newest checkpoint, answer that one; when the request has a label, that
   * checkpoint takes the label and description and becomes the kit's (`origin: "kit"`), whatever
   * its origin was, so the person can rename or delete it (UI-C1). Without `checkpoints`,
   * `params.checkpoint` never arrives.
   */
  kdmStateWrite?: (params: Params<'host/kdmStateWrite'>) => void | { checkpoint?: KitCheckpoint } | Promise<void | { checkpoint?: KitCheckpoint }>
  /**
   * The document's checkpoints (capability `checkpoints`, section 7m; served only with
   * `kdmStateRead` and `kdmStateWrite`). `find` answers one by id (`null`: unknown); `mountKit` asks
   * it first and refuses an unknown id (`not-found`) and another origin's checkpoint for `update`
   * and `delete` (`read-only`), so the other handlers see only what they may do. `read` answers
   * the snapshot the checkpoint keeps and its blobs. Refuse with `KitRpcError(-32000, …, { reason })`, `reason`
   * one of `CHECKPOINT_ERROR_REASONS` (`conflict` for a checkpoint changed meanwhile).
   */
  checkpoints?: {
    find: (params: { path: string; id: string }) => KitCheckpoint | null | Promise<KitCheckpoint | null>
    list: (params: Params<'host/checkpointList'>) => Result<'host/checkpointList'>
    update: (params: Params<'host/checkpointUpdate'>) => Result<'host/checkpointUpdate'>
    delete: (params: Params<'host/checkpointDelete'>) => void | Promise<void>
    read: (params: Params<'host/checkpointRead'>) => Result<'host/checkpointRead'>
  }
  /**
   * The person's view state of the document (capability `view-state`, section 7n), kept in the
   * host's own data, never in the workspace. `read` answers `{ state: null }` for none or a damaged
   * one; `write` replaces it whole, `state: null` deletes it. Values arrive checked (an object or
   * null, within `VIEW_STATE_JSON_LIMIT` and `VIEW_STATE_BYTES_LIMIT`).
   */
  viewState?: {
    read: (params: Params<'host/viewStateRead'>) => Result<'host/viewStateRead'>
    write: (params: Params<'host/viewStateWrite'>) => void | Promise<void>
  }
  /** `kdmState/changed`: the KDM state's version after an edit, for collaboration. */
  kdmStateChanged?: (params: KitNotifications['kdmState/changed']) => void
  /** `document/changed`: show the unsaved mark, tell the agent. */
  changed: (state: KitNotifications['document/changed']) => void
  notify?: (notice: KitNotifications['host/notify']) => void
  /** A host shortcut pressed inside the kit (UI-K5). */
  shortcut?: (key: KitNotifications['host/shortcut']) => void
  /** `host/customize`: keep the person's hides for this kit (capability `customize`, section 9). */
  customize?: (params: Params<'host/customize'>) => void | Promise<void>
  /** `ui/action`: one of the host's buttons was pressed. */
  action?: (params: KitNotifications['ui/action']) => void
  /**
   * Leases on the document's scopes (capability `lease`, section 7b): `acquire` takes or renews
   * one and keeps it until `release` (or the kit closes, when the host releases what it still
   * holds for it); answers `{ lease: null }` when nobody is there to coordinate with. A refusal
   * throws a `KitRpcError` whose `data` is `{ reason: 'held', lease }` (or `{ reason: 'read-only' }`).
   * `list` is the document's leases now; `KitConnection.leasesChanged` tells the kit of changes.
   */
  leases?: {
    acquire: (params: Params<'host/leaseAcquire'>) => Result<'host/leaseAcquire'>
    release: (params: Params<'host/leaseRelease'>) => void | Promise<void>
    list: () => KitLease[] | Promise<KitLease[]>
  }
  /**
   * `document/schema`: a newer kit edited the document (section 7f; KitModel rule M5a),
   * checked. The host tells the person and offers the update, without blocking editing.
   */
  schema?: (params: KitNotifications['document/schema']) => void
  /**
   * `document/passwordRequired`: the file is encrypted, and the kit asks the person for its password
   * in the frame (UI-K12). A host that covers a frame while it opens uncovers it now; `mountKit`
   * waits for the person, past `timeoutMs`.
   */
  passwordRequired?: () => void
  /** `draft/changed`: the agent's draft opened, changed, became ready, or closed (section 7d). */
  draftChanged?: (params: KitNotifications['draft/changed']) => void
  /**
   * `links/changed`: the document's outgoing links (capability `links`, section 7i; KitLinks LK4),
   * checked (UI-N1). The host keeps the latest as the document's live link set (LR1), for example
   * to pack the files a document links with a copy sent to someone else. With this handler the host
   * lists `links`.
   */
  linksChanged?: (links: KitLink[]) => void
  /**
   * `presence/set`: what the person shares with the other people in the document (capability
   * `presence`, section 7e), checked; the host relays it to them. `KitConnection.peersChanged`
   * tells the kit what they share.
   */
  presence?: (presence: KitPresence) => void
  /**
   * `host/generate`: run a model for the kit with the person's settings (capability `generate`,
   * section 7j). Refuse with a `KitRpcError(-32000, …, { reason })`, `reason` one of
   * `GENERATE_ERROR_REASONS`. Never give the kit a key or an endpoint (UI-G2). A purpose that is
   * neither defined nor the kit's own (`isGeneratePurpose`) is refused as `not-allowed` before
   * it gets here; the host MAY refuse a kit's own purpose too, and serves every defined one.
   */
  generate?: (params: Params<'host/generate'>) => Result<'host/generate'>
  /**
   * `host/action`: the host's actions by id, each listed as capability `action:<id>` (section
   * 7j), such as `workflow.run` and `design.fromRecord`. An id the host does not serve is refused
   * with reason `not-allowed`.
   */
  actions?: Record<string, (params: Record<string, unknown>) => Result<'host/action'>>
  /**
   * `host/service`: the host's services by id (section 7k; managed co-editing
   * D4), each listed as capability `service:<id>`. Params arrive checked (`parseServiceParams`,
   * UI-V3); a service not served is refused `not-allowed`.
   */
  services?: { [S in KitHostService]?: (params: KitHostServices[S][0]) => KitHostServices[S][1] | Promise<KitHostServices[S][1]> }
  /**
   * The host keeps comment threads itself (capability `comment-anchors`, section 7k):
   * `activated` hears the person click a thread's marker in the kit. Show threads with
   * `KitConnection.showComments`.
   */
  comments?: { activated: (id: string) => void }
  /**
   * `host/open`: open a workspace file in the host (capability `open-file`, section 7i; KitLinks
   * 1.0 OP1 to OP5), with its `view` (OP3), creating a missing one when asked (OP4). The params
   * arrive checked (`parseOpenParams`); the host resolves the link against the document's folder,
   * keeps it inside the workspace (UI-H2), and refuses with a `KitRpcError(-32000, …, { reason })`,
   * `reason` one of `OPEN_ERROR_REASONS`.
   */
  open?: (params: Params<'host/open'>) => Result<'host/open'>
  /**
   * `host/describe`: whether the file at a workspace path exists and which of the host's kits
   * opens it (capability `describe-file`, section 7i), under the same scope as `host/read`: a path
   * outside it is refused as `not-allowed`. `kit.name` is the kit's short name (`motion`),
   * `kit.title` its title (`Motion`); no `kit` when none opens the file. The answer is checked
   * (`parseDescribedFile`) before the kit gets it.
   */
  describe?: (params: Params<'host/describe'>) => Result<'host/describe'>
  /**
   * `host/openUrl`: open a web address in the system's browser or mail client after the person
   * confirmed it (capability `open-url`; OP6 to OP9). Only `https:`, `http:`, and `mailto:` reach
   * it: others are refused as `not-allowed` before (OP7).
   */
  openUrl?: (params: Params<'host/openUrl'>) => Result<'host/openUrl'>
  /**
   * `host/fetchImage`: download a picture the person pasted or dropped by its web address
   * (capability `fetch-image`, section 7l), from public addresses only: never the person's
   * computer or local network, at every redirect. Only `https:` and `http:` reach it, and only
   * for a document the kit may edit; an answer whose `mime` is not in `FETCH_IMAGE_TYPES` is
   * refused as `unsupported`. Refuse with `KitRpcError(-32000, …, { reason })`, `reason` one of
   * `FETCH_IMAGE_ERROR_REASONS`.
   */
  fetchImage?: (params: Params<'host/fetchImage'>) => Result<'host/fetchImage'>
  /**
   * `host/listFonts` and `host/matchFonts`: lend the fonts installed where the host runs
   * (capability `lend-fonts`, section 7o; engine contract E9b). Lend the same fonts the host's
   * headless kits are lent (`fonts.*`, Kit Process Protocol section 5.1a), or none to either:
   * otherwise the page and the agent's kit lay the document out differently (KHP A26). Faces of
   * one collection answer one `ArrayBuffer`, so the file crosses once.
   */
  fonts?: {
    list: () => Result<'host/listFonts'>
    match: (params: Params<'host/matchFonts'>) => Result<'host/matchFonts'>
  }
  /**
   * `links/pick`: the host's chooser of existing workspace files to link (capability `links-pick`,
   * section 7i; UI-N2 to UI-N4), never copied. The params arrive checked (`parseLinksPickParams`);
   * the handler answers the chosen files' workspace paths and versions (none when the person
   * cancels), and `mountKit` turns them into document-relative links, leaving out hidden paths,
   * the document itself, and files outside `accept`. Not listed, and refused as `read-only`, for
   * a read-only document. The host serves `host/read` and `host/stamp` of the paths it answers (UI-N3).
   */
  pickLinks?: (params: KitLinksPickParams) => PickedWorkspaceFile[] | Promise<PickedWorkspaceFile[]>
}

/** A file the person chose in the host's `links/pick` chooser: its workspace path and version stamp. */
export type PickedWorkspaceFile = { path: string; version: string | null }

/** The workspace path `path` names with `.` and `..` resolved; `null` for an absolute path or one above the root. */
function cleanWorkspacePath(path: string) {
  if (/^([A-Za-z]:)?[\\/]/.test(path)) return null
  const parts: string[] = []
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(part)
  }
  return parts.length ? parts.join('/') : null
}

/**
 * The links `links/pick` answers for the files a host's chooser returned (UI-N2): each in the
 * document-relative form, once, without hidden paths (LR2), the document itself, or a file whose
 * extension is not in `accept`; only the first unless `multiple`.
 */
export function pickedLinks(documentPath: string, params: KitLinksPickParams, chosen: PickedWorkspaceFile[]) {
  const own = cleanWorkspacePath(documentPath)
  const links: Array<{ path: string; name: string; version: string | null }> = []
  for (const file of chosen) {
    const path = typeof file?.path === 'string' ? cleanWorkspacePath(file.path) : null
    if (!path || path === own || path.split('/').some((part) => part.startsWith('.'))) continue
    const name = path.split('/').pop()!
    const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
    if (!params.accept.includes(extension)) continue
    const link = { path: linkPathFrom(documentPath, path), name, version: typeof file.version === 'string' ? file.version : null }
    if (!links.some((known) => known.path === link.path)) links.push(link)
    if (!params.multiple) break
  }
  return links
}

export type MountOptions = {
  /** The kit UI's origin, for the handshake (`location.origin` for a kit served by the host). */
  origin: string
  host: { name: string; version: string }
  document: KitDocumentInit
  theme: KitTheme
  locale: string
  shortcuts: string[]
  /** The UI configuration (protocol section 9). */
  ui?: KitUiConfig
  /** Where this host keeps the files kits bring, once for every kit (`ui/initialize` `resources`): a folder's URL the kit's page may read, ending in `/`. */
  resources?: string
  /** The capability sets the host serves (`ui/initialize` `capabilitySets`), such as `KitCollab 1.0`. */
  capabilitySets?: string[]
  /** Offer ordered co-editing for a document with a stored KDM state. */
  liveEditing?: boolean
  handlers: KitHostHandlers
  /**
   * Serves KitFiles 1.2 (`files/*`, protocol section 7g): the host's storage, the kit manifest's
   * `files` lists and its optional picker, opener, reveal and print handlers. Each kit document
   * the frame loads gets its own grant table, ended with it.
   */
  files?: KitFilesOptions
  /** How long the kit may take to open the document, not counting the wait for a person to give its password. */
  timeoutMs?: number
  /** Abandons the mount (the frame went away first): stops listening and rejects. */
  signal?: AbortSignal
}

/** A mounted kit UI. */
export type KitConnection = {
  kit: InitializeResult['kit']
  capabilities: string[]
  state: () => Promise<DocumentState>
  save: () => Promise<{ saved: boolean; version: string | null }>
  fileChanged: (version: string) => void
  /** Tells the kit the file is now `version` and its document already holds it (`document/held`): no conflict. */
  fileHeld: (version: string) => void
  setTheme: (theme: KitTheme) => void
  setLocale: (locale: string) => void
  focus: () => void
  /**
   * Replaces the UI configuration (`ui/configure`). A host that mounts the kit again passes its
   * latest configuration as the `ui` option.
   */
  configure: (ui: KitUiConfig) => void
  /** Tells the kit the document's leases changed (`lease/changed`, capability `lease`). */
  leasesChanged: (leases: KitLease[]) => void
  /** Tells the kit who else is in the document and what they share (`presence/peers`, capability `presence`): the whole list. */
  peersChanged: (peers: KitPeerPresenceInput[]) => void
  /**
   * Shows `view` in the open document (`document/reveal`, section 7i, OP3), as the `document.view`
   * a new editor opens at. A kit that cannot show it ignores it.
   */
  reveal: (view: KitView) => void
  /** Tells the kit the host's threads to mark (`comments/show`, capability `comment-anchors`): the whole list; malformed anchors are left out. */
  showComments: (threads: KitShownThread[]) => void
  /** Whether the kit finds each anchor now (`comments/locate`); all `false` from a kit without `comment-anchors`. */
  locateComments: (anchors: KitCommentAnchor[]) => Promise<boolean[]>
  /**
   * Hears every `presence/set` the kit sends (what the person selected, where their caret is),
   * checked; answers an unsubscribe. The object model's `selection` event follows it.
   */
  onPresence: (listener: (presence: KitPresence) => void) => () => void
  /** The editor's elements (`ui/elements`). Rejects with -32601 when the kit did not declare its UI. */
  elements: () => Promise<KitUiElement[]>
  /**
   * The engine's diagnostics on the document (`document/check`, capability `check`), errors first;
   * `draft` checks the agent's draft. A kit without the capability answers no diagnostics here.
   */
  check: (options?: { draft?: boolean; origin?: 'system'; times?: AiTimes }) => Promise<KitDiagnostic[]>
  /**
   * The Kit AI bridge; `draft` (capability `draft`) works on the agent's draft instead of the live
   * document. `run`'s steps are the agent's, or with `origin: 'system'` the host's
   * own change, recorded with `originLabel` (`host` when absent) and no undo step in any history;
   * `form: 'published'` says those steps are in the form the kit's tools list (`AiRunParams`).
   * Only the host's own features send `origin`, never a model's call. `inspect` with
   * `origin: 'system'` is the host's own read: the person's editor state, not the kit's agent face.
   */
  ai: {
    inspect: (options?: { draft?: boolean; context?: AiStep['context']; part?: number; origin?: 'system'; times?: AiTimes }) => Promise<Record<string, unknown>>
    /** With `origin: 'system'`, the person's commands, each with the keys that run it (`shortcut`, `moreShortcuts`); an agent is never given them. */
    commands: (query: string, options?: { origin?: 'system'; times?: AiTimes }) => Promise<Array<Record<string, unknown>>>
    run: (steps: AiStep[], save: boolean, options?: Pick<AiRunParams, 'draft' | 'origin' | 'originLabel' | 'form' | 'times'>) => Promise<AiRunResult>
    preview: (maxSize: number, options?: { draft?: boolean }) => Promise<{ png: string }>
    /**
     * (capability `outputs`) The next chunk, at most 8 MiB, of a file the last `run` answered under
     * a step's `outputs`: take chunks until the output's `size`. The next `run` drops what nobody took.
     */
    takeOutput: (output: string, options?: { max?: number; draft?: boolean }) => Promise<ArrayBuffer>
    /** (2.9, capability `changes`) The KDM state's version, base64: what `changes` takes back. */
    version: () => Promise<string>
    /** Read-only callbacks for the SDK premise guard (capability `premises`). */
    premise: (method: string, params: Record<string, unknown>) => Promise<unknown>
    /**
     * (2.9, capability `changes`) What changed since the version `since`: the change set and the
     * version now, or `changes: null` and why. `schema` is the kit's, as for `model.describe`.
     */
    changes: (since: string, schema?: object) => Promise<{ changes: Record<string, unknown> | null; unavailable?: string; version: string }>
  }
  /**
   * The agent's draft, when the kit lists the `draft` capability (section 7d). `ready` and
   * `reopen` may be the agent's; `merge` and `discard` MUST come from the person's explicit
   * approval, never from a model.
   */
  draft: {
    state: () => Promise<DraftInfo>
    ready: () => Promise<DraftInfo>
    reopen: () => Promise<DraftInfo>
    compare: (options?: { maxSize?: number; schema?: object }) => Promise<DraftComparison>
    merge: (origin: DraftOrigin, schema?: object) => Promise<{ merged: boolean; summary: DraftSummary }>
    discard: () => Promise<DraftInfo>
  }
  /** Object outlines for a read-only version, when the kit negotiated history-authors. */
  historyAuthors?: {
    show(authors: KitHistoryAuthor[]): Promise<void>
    clear(): Promise<void>
  }
  /** Available when both parties negotiated live-editing. */
  live?: {
    start(seq: number): Promise<void>
    export(): Promise<LiveExport>
    receive(seq: number, changes: ArrayBuffer, blobs: ArrayBuffer, axisMoves?: AxisMove[]): Promise<{ damage: unknown }>
    accept(seq: number, changes: ArrayBuffer): Promise<void>
  }
  /** The document's KDM state, when the kit declares the `kdm-state` capability. */
  kdmState: {
    version: () => Promise<ArrayBuffer>
    touchedObjects?: (batches: ArrayBuffer[]) => Promise<string[][]>
    exportChanges: (since: ArrayBuffer) => Promise<{ changes: ArrayBuffer; blobs: ArrayBuffer }>
    importChanges: (changes: ArrayBuffer, blobs: ArrayBuffer) => Promise<{ damage: unknown }>
    /**
     * Writes the state `snapshot` holds (a checkpoint's) over the document as one change of
     * `origin`, one step of the person's undo (`kdmState/restore`).
     */
    restore: (snapshot: ArrayBuffer, blobs: ArrayBuffer, origin: RestoreOrigin) => Promise<{ damage: unknown }>
    /** The KDM state's own id, when the kit's engine has one; `null` otherwise. */
    info: () => Promise<string | null>
    /** Hears every `kdmState/changed` (the KDM state's version after an edit); answers an unsubscribe. */
    onChanged: (listener: (version: ArrayBuffer) => void) => () => void
  }
  /**
   * The object model answered by the kit itself, when it lists the `model` capability (section
   * 7a): a batch is one undo step of the kit's own history. A refused batch rejects with a
   * `KitRpcError` whose `data` is `{ code, index, message }`.
   */
  model: {
    describe: (schema?: object) => Promise<Record<string, unknown>>
    batch: (params: ModelBatchParams) => Promise<ModelBatchResult>
  }
  /**
   * The session's file grants, when the host serves `files` (KitFiles 1.2): grant a handle for an
   * agent's `file` parameter or a drop, revoke handles, list what the kit holds (FA16).
   */
  files: Pick<KitFileSession, 'grant' | 'revoke' | 'grants'> | null
  close: () => void
}

function isFontUse(value: unknown): value is KitFontUse {
  const font = value as KitFontUse | null
  return typeof font?.fontFamily === 'string' && font.fontFamily !== '' && (font.weight === undefined || Number.isInteger(font.weight)) && (font.italic === undefined || typeof font.italic === 'boolean')
}

function isFontFamilyEntry(value: unknown): value is KitFontFamilyEntry {
  const entry = value as KitFontFamilyEntry | null
  return typeof entry?.fontFamily === 'string' && entry.fontFamily !== '' && (entry.localNames === undefined || (Array.isArray(entry.localNames) && entry.localNames.every((name) => typeof name === 'string')))
}

function isLentFace(value: unknown): value is KitLentFace {
  const face = value as KitLentFace | null
  return face?.bytes instanceof ArrayBuffer && typeof face.fontFamily === 'string' && Number.isInteger(face.weight) && typeof face.italic === 'boolean' && Number.isInteger(face.index) && face.index >= 0
}

function unsupported(method: string): never {
  throw new KitRpcError(-32601, `${method} is not supported by this host`)
}

function refuse(reason: string, message: string): never {
  throw new KitRpcError(-32000, message, { reason })
}

/** A checkpoint text field, checked: absent, or a string within `limit` characters (`too-long`). */
function checkpointText(value: unknown, what: string, limit: number): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new KitRpcError(-32602, `a checkpoint's ${what} is a string`)
  if ([...value].length > limit) refuse('too-long', `a checkpoint's ${what} is at most ${limit} characters`)
  return value
}

/** `host/kdmStateWrite`'s `checkpoint`, checked: the kit's own origin, labels and descriptions within their limits. */
function checkpointRequest(value: unknown): KitCheckpointRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new KitRpcError(-32602, 'checkpoint is an object')
  const request = value as Record<string, unknown>
  if (request.origin !== undefined && request.origin !== KIT_CHECKPOINT_ORIGIN) refuse('read-only', `a kit records checkpoints of origin "${KIT_CHECKPOINT_ORIGIN}" only`)
  const label = checkpointText(request.label, 'label', CHECKPOINT_LABEL_LIMIT)
  const description = checkpointText(request.description, 'description', CHECKPOINT_DESCRIPTION_LIMIT)
  const author = checkpointText(request.author, 'author', CHECKPOINT_LABEL_LIMIT)
  return { origin: KIT_CHECKPOINT_ORIGIN, ...(label !== undefined ? { label } : {}), ...(description !== undefined ? { description } : {}), ...(author !== undefined ? { author } : {}) }
}

/**
 * Hands `frame` (already loaded with the kit's UI entry) its port and initializes it. Resolves
 * when the kit has opened the document; rejects with the kit's error otherwise.
 */
export function mountKit(frame: HTMLIFrameElement, given: MountOptions): Promise<KitConnection> {
  // The document's bytes are held only until the kit has opened them: what serves the session keeps
  // `options`, and a large file kept there is in the page's memory for as long as the tab is open.
  const { bytes, ...described } = given.document
  let handed = bytes
  const options: MountOptions = { ...given, document: described }
  const { handlers } = options
  const kdmStates = Boolean(handlers.kdmStateRead && handlers.kdmStateWrite)
  // Checkpoints name versions of the stored KDM state: served only with it.
  const checkpoints = kdmStates ? handlers.checkpoints : undefined
  const served = { agent: handlers.openAgent, 'pick-file': handlers.pick, [KDM_STATE_CAPABILITY]: kdmStates, checkpoints, 'view-state': handlers.viewState, customize: handlers.customize, lease: handlers.leases, presence: handlers.presence }
  const capabilities = Object.entries(served).filter(([, handler]) => handler).map(([name]) => name)
  if (kdmStates && options.liveEditing) capabilities.push('live-editing')
  if (handlers.notify) capabilities.push('notice-color')
  if (handlers.generate) capabilities.push('generate')
  if (handlers.open) capabilities.push('open-file')
  if (handlers.openUrl) capabilities.push('open-url')
  if (handlers.describe) capabilities.push('describe-file')
  if (handlers.fonts) capabilities.push('lend-fonts')
  const readOnly = options.document.readOnly === true
  if (readOnly) capabilities.push('history-authors')
  if (handlers.pickLinks && !readOnly) capabilities.push('links-pick')
  if (handlers.linksChanged) capabilities.push('links')
  if (handlers.fetchImage && !readOnly) capabilities.push('fetch-image')
  const permissions = parseDocumentPermissions(options.document.permissions)
  const actions = Object.entries(handlers.actions ?? {}).filter(([id, run]) => typeof run === 'function' && (permissions.export || !id.startsWith('print.')))
  capabilities.push(...actions.map(([id]) => `${HOST_ACTION_CAPABILITY_PREFIX}${id}`))
  // Only what the document's permissions allow is offered and served (UI-V4).
  const services = Object.entries(handlers.services ?? {}).filter(([id, run]) => typeof run === 'function' && (HOST_SERVICES as readonly string[]).includes(id) && serviceAllowed(id as KitHostService, options.document))
  capabilities.push(...services.map(([id]) => `${HOST_SERVICE_CAPABILITY_PREFIX}${id}`))
  if (handlers.comments) capabilities.push('comment-anchors')
  if (options.files) capabilities.push(...filesCapabilities(options.files).filter((cap) => permissions.export || cap !== 'print'))
  else if (handlers.revealExport) capabilities.push('files-reveal')
  if (!options.files && handlers.openDocument) capabilities.push('files-open')
  const timeout = options.timeoutMs ?? 120_000

  /** One attempt: a channel to the kit document that announced itself as `id`. */
  const attempt = (target: Window, id: string) => {
    const channel = new MessageChannel()
    const peer: HostPeer = new KitPeer(channel.port1, 'h')
    /** The kit's id, once its `ui/initialize` answer named it. */
    let kitId: string | null = null
    peer.handle('host/read', (params) => handlers.read(params))
    peer.handle('host/stamp', (params) => handlers.stamp(params))
    // Only the actual path of a successful export on this port can be revealed.
    const exportedPaths = new Set<string>()
    const exportedPath = (path: string) => {
      if (!exportedPaths.has(path)) refuse('file-not-granted', 'this frame did not export that file')
      return path
    }
    peer.handle('host/write', async (params) => {
      if (!permissions.export && params.mode !== 'save') refuse('not-allowed', 'Export is disabled for this document')
      const written = await handlers.write(params)
      if (params.mode === 'export' && capabilities.includes('files-reveal') && typeof written?.path === 'string' && written.path.trim()) exportedPaths.add(written.path)
      return written
    })
    peer.handle('host/pick', (params) => (handlers.pick ? handlers.pick(params) : unsupported('host/pick')))
    peer.handle('host/openAgent', async (params) => {
      if (!handlers.openAgent) unsupported('host/openAgent')
      await handlers.openAgent(params)
      return {}
    })
    const { kdmStateRead, kdmStateWrite } = handlers
    peer.handle('host/kdmStateRead', (params) => (kdmStateRead && kdmStateWrite ? kdmStateRead(params) : unsupported('host/kdmStateRead')))
    peer.handle('host/kdmStateWrite', async (params) => {
      if (!kdmStateRead || !kdmStateWrite) unsupported('host/kdmStateWrite')
      // The version comes with the snapshot it names (UI-R6): a write without it stores nothing.
      if (!isArrayBuffer(params?.version)) throw new KitRpcError(-32602, "host/kdmStateWrite needs the KDM state's version (the version its snapshot holds)")
      // The comments part is public data the host keeps and shows: checked whole (UI-R8).
      const comments = params.comments == null ? params.comments : parseKitionComments(params.comments)
      if (params.comments != null && !comments) throw new KitRpcError(-32602, 'host/kdmStateWrite: the comments part is not a kition-comments/1 part')
      const { checkpoint: asked, comments: _sent, ...written } = params
      // Absent stays absent: the kit made no part, and the stored one is kept.
      const kdmState = { ...written, ...(comments !== undefined ? { comments } : {}) }
      // A checkpoint asked of a host without them is no checkpoint; the KDM state is still stored.
      if (asked === undefined || !checkpoints) {
        await kdmStateWrite(kdmState)
        return {}
      }
      if (readOnly) refuse('read-only', 'a read-only document records no checkpoints')
      const checkpoint = checkpointRequest(asked)
      const answer = await kdmStateWrite({ ...kdmState, checkpoint })
      return answer && answer.checkpoint ? { checkpoint: answer.checkpoint } : {}
    })
    /** The checkpoint `id` of `path`, known to the host (`not-found` otherwise). */
    const knownCheckpoint = async (method: string, params: { path?: unknown; id?: unknown } | null) => {
      if (!checkpoints) unsupported(method)
      if (typeof params?.path !== 'string' || typeof params.id !== 'string' || !params.id) throw new KitRpcError(-32602, `${method} needs a path and a checkpoint id`)
      const found = await checkpoints.find({ path: params.path, id: params.id })
      if (!found) refuse('not-found', `no checkpoint ${params.id}`)
      return { checkpoints, found, path: params.path, id: params.id }
    }
    /** The kit changes only its own checkpoints, and none of a read-only document. */
    const ownCheckpoint = async (method: string, params: { path?: unknown; id?: unknown } | null) => {
      const known = await knownCheckpoint(method, params)
      if (readOnly) refuse('read-only', 'a read-only document changes no checkpoints')
      if (known.found.origin !== KIT_CHECKPOINT_ORIGIN) refuse('read-only', `checkpoint ${known.id} is the host's (${known.found.origin}): a kit changes only its own`)
      return known
    }
    peer.handle('host/checkpointList', (params) => {
      if (!checkpoints) unsupported('host/checkpointList')
      if (typeof params?.path !== 'string') throw new KitRpcError(-32602, 'host/checkpointList needs a path')
      const limit = Number.isSafeInteger(params.limit) && params.limit! > 0 ? Math.min(params.limit!, CHECKPOINT_LIST_LIMIT) : CHECKPOINT_LIST_LIMIT
      return checkpoints.list({ path: params.path, limit, ...(params.labelled === true ? { labelled: true } : {}), ...(typeof params.before === 'string' && params.before ? { before: params.before } : {}) })
    })
    peer.handle('host/checkpointUpdate', async (params) => {
      const { checkpoints: served, path, id } = await ownCheckpoint('host/checkpointUpdate', params)
      const label = checkpointText(params.label, 'label', CHECKPOINT_LABEL_LIMIT)
      const description = checkpointText(params.description, 'description', CHECKPOINT_DESCRIPTION_LIMIT)
      return served.update({ path, id, ...(label !== undefined ? { label } : {}), ...(description !== undefined ? { description } : {}) })
    })
    peer.handle('host/checkpointDelete', async (params) => {
      const { checkpoints: served, path, id } = await ownCheckpoint('host/checkpointDelete', params)
      await served.delete({ path, id })
      return {}
    })
    peer.handle('host/checkpointRead', async (params) => {
      const { checkpoints: served, path, id } = await knownCheckpoint('host/checkpointRead', params)
      return served.read({ path, id })
    })
    const { viewState } = handlers
    peer.handle('host/viewStateRead', async (params) => {
      if (!viewState) unsupported('host/viewStateRead')
      if (typeof params?.path !== 'string') throw new KitRpcError(-32602, 'host/viewStateRead needs a path')
      const answer = await viewState.read({ path: params.path })
      // A damaged value reads as none.
      const state = parseViewStateValue(answer?.state) ?? null
      return state !== null && isArrayBuffer(answer.bytes) ? { state, bytes: answer.bytes } : { state }
    })
    peer.handle('host/viewStateWrite', async (params) => {
      if (!viewState) unsupported('host/viewStateWrite')
      const state = parseViewStateValue(params?.state)
      if (typeof params?.path !== 'string' || state === undefined) throw new KitRpcError(-32602, 'host/viewStateWrite needs a path and a state (an object, or null)')
      if (params.bytes !== undefined && !isArrayBuffer(params.bytes)) throw new KitRpcError(-32602, 'a view state\'s bytes are an ArrayBuffer')
      let json: number
      try {
        json = viewStateJsonBytes(state)
      } catch {
        throw new KitRpcError(-32602, 'a view state is JSON')
      }
      if (json > VIEW_STATE_JSON_LIMIT) refuse('too-large', `a view state's JSON is at most ${VIEW_STATE_JSON_LIMIT} bytes`)
      if ((params.bytes?.byteLength ?? 0) > VIEW_STATE_BYTES_LIMIT) refuse('too-large', `a view state's bytes are at most ${VIEW_STATE_BYTES_LIMIT}`)
      await viewState.write(state !== null && params.bytes ? { path: params.path, state, bytes: params.bytes } : { path: params.path, state })
      return {}
    })
    peer.handle('host/customize', async (params) => {
      if (!handlers.customize) unsupported('host/customize')
      await handlers.customize(params)
      return {}
    })
    peer.handle('host/leaseAcquire', (params) => (handlers.leases ? handlers.leases.acquire(params) : unsupported('host/leaseAcquire')))
    peer.handle('host/leaseRelease', async (params) => {
      if (!handlers.leases) unsupported('host/leaseRelease')
      await handlers.leases.release(params)
      return {}
    })
    peer.handle('host/leases', async () => {
      if (!handlers.leases) unsupported('host/leases')
      return { leases: await handlers.leases.list() }
    })
    peer.handle('host/generate', (params) => {
      if (!handlers.generate) unsupported('host/generate')
      if (!isGeneratePurpose(params?.purpose, kitId)) throw new KitRpcError(-32000, `a kit may not generate for ${JSON.stringify(params?.purpose)}`, { reason: 'not-allowed' })
      return handlers.generate(params)
    })
    peer.handle('host/action', (params) => {
      const run = typeof params?.id === 'string' ? actions.find(([id]) => id === params.id)?.[1] : undefined
      if (!run) throw new KitRpcError(-32000, `this host does not serve the action ${String(params?.id)}`, { reason: 'not-allowed' })
      return run(params.params && typeof params.params === 'object' ? params.params : {})
    })
    peer.handle('host/open', async (params) => {
      if (!handlers.open) unsupported('host/open')
      const checked = parseOpenParams(params)
      if (!checked) throw new KitRpcError(-32602, 'host/open needs a link with a path, a name, or a fileId')
      const answer = await handlers.open(checked)
      return { opened: answer?.opened !== false }
    })
    peer.handle('host/openUrl', async (params) => {
      if (!handlers.openUrl) unsupported('host/openUrl')
      if (!isOpenableUrl(params?.url)) throw new KitRpcError(-32000, `a host opens only https:, http:, and mailto: addresses`, { reason: 'not-allowed' })
      const answer = await handlers.openUrl({ url: params.url })
      return { opened: answer?.opened !== false }
    })
    peer.handle('host/describe', async (params) => {
      if (!handlers.describe) unsupported('host/describe')
      if (typeof params?.path !== 'string' || !params.path) throw new KitRpcError(-32602, 'host/describe needs a path')
      const answer = parseDescribedFile(await handlers.describe({ path: params.path }))
      if (!answer) throw new KitRpcError(-32603, `the host could not describe ${params.path}`)
      return answer
    })
    peer.handle('host/listFonts', async () => {
      if (!handlers.fonts) unsupported('host/listFonts')
      const answer = await handlers.fonts.list()
      return { fontFamilies: (Array.isArray(answer?.fontFamilies) ? answer.fontFamilies : []).filter(isFontFamilyEntry) }
    })
    peer.handle('host/matchFonts', async (params) => {
      if (!handlers.fonts) unsupported('host/matchFonts')
      const fontFamilies = Array.isArray(params?.fontFamilies) ? params.fontFamilies.filter(isFontUse) : null
      if (!fontFamilies) throw new KitRpcError(-32602, 'host/matchFonts needs fontFamilies: [{ fontFamily, weight?, italic? }]')
      const answer = await handlers.fonts.match({ fontFamilies })
      return { faces: (Array.isArray(answer?.faces) ? answer.faces : []).filter(isLentFace) }
    })
    peer.handle('host/fetchImage', async (params) => {
      if (!handlers.fetchImage) unsupported('host/fetchImage')
      if (readOnly) throw new KitRpcError(-32000, 'a read-only document fetches no pictures', { reason: 'read-only' })
      if (!isFetchableUrl(params?.url)) throw new KitRpcError(-32000, 'a host fetches only https: and http: addresses', { reason: 'not-allowed' })
      const answer = await handlers.fetchImage({ url: params.url })
      if (!(answer?.bytes instanceof ArrayBuffer) || !(FETCH_IMAGE_TYPES as readonly string[]).includes(answer.mime)) throw new KitRpcError(-32000, `${params.url} is not a picture`, { reason: 'unsupported' })
      return { bytes: answer.bytes, mime: answer.mime }
    })
    peer.handle('links/pick', async (params) => {
      if (!handlers.pickLinks) unsupported('links/pick')
      if (readOnly) throw new KitRpcError(-32000, 'a read-only document links no files', { reason: 'read-only' })
      const checked = parseLinksPickParams(params)
      if (!checked) throw new KitRpcError(-32602, 'links/pick needs a purpose and at least one extension without the dot')
      return { links: pickedLinks(options.document.path, checked, (await handlers.pickLinks(checked)) ?? []) }
    })
    const reveal = options.files?.reveal
    const files = options.files ? openFileSession({
      ...options.files,
      readOnly,
      reveal: reveal && ((target) => reveal('path' in target ? { path: exportedPath(target.path) } : target)),
      revoked: (handles) => peer.notify('files/revoked', { handles }),
    }) : null
    if (files) for (const method of FILES_METHODS) peer.handle(method, (params) => {
      if (!permissions.export && (method === 'files/create' || method === 'files/write' || method === 'files/print' || (method === 'files/pick' && (params as { mode?: string } | null)?.mode === 'save'))) {
        refuse('not-allowed', 'Export is disabled for this document')
      }
      return files.serve(method, params as never)
    })
    else if (handlers.revealExport) peer.handle('files/reveal', (params) => serveReveal(params, (path) => handlers.revealExport!(exportedPath(path))))
    if (!files && handlers.openDocument) {
      const openDocument = handlers.openDocument
      peer.handle('files/openDocument', async (params) => {
        if (!params || typeof params !== 'object') throw new KitRpcError(-32602, 'openDocument takes bytes and a name')
        if ('handle' in params) throw fileError('file-not-granted', 'this host grants no file handles')
        const raw = params as { bytes?: unknown; name?: unknown; mime?: unknown; placement?: unknown }
        if (Object.prototype.toString.call(raw.bytes) !== '[object ArrayBuffer]' || typeof raw.name !== 'string') throw new KitRpcError(-32602, 'openDocument takes bytes and a name')
        const bytes = new Uint8Array((raw.bytes as ArrayBuffer).slice(0))
        const mime = typeof raw.mime === 'string' ? raw.mime : undefined
        const gesture = (globalThis.navigator as (Navigator & { userActivation?: { isActive: boolean } }) | undefined)?.userActivation?.isActive ?? true
        return { opened: (await openDocument({ bytes, name: sanitizeFileName(raw.name), ...(mime ? { mime } : {}), placement: raw.placement === 'window' ? 'window' : 'tab', gesture })) === true }
      })
    }
    peer.on('document/schema', (params) => {
      const report = parseSchemaReport(params)
      if (report) handlers.schema?.(report)
    })
    peer.on('draft/changed', (params) => handlers.draftChanged?.(params))
    peer.on('links/changed', (params) => {
      const links = parseLinksChanged(params)
      if (links) handlers.linksChanged?.(links)
    })
    peer.on('presence/set', (params) => {
      const presence = parsePresence(params)
      if (presence) handlers.presence?.(presence)
    })
    peer.on('document/changed', (state) => handlers.changed(state))
    peer.on('kdmState/changed', (params) => handlers.kdmStateChanged?.(params))
    peer.on('host/notify', (notice) => handlers.notify?.(notice))
    peer.on('host/shortcut', (key) => handlers.shortcut?.(key))
    peer.on('ui/action', (params) => handlers.action?.(params))
    peer.handle('host/service', (params) => {
      const service = (params as { service?: unknown } | null)?.service
      const run = services.find(([id]) => id === service)?.[1] as ((params: unknown) => unknown) | undefined
      if (!run) throw new KitRpcError(-32000, `this host does not serve ${String(service)}`, { reason: 'not-allowed' })
      const checked = parseServiceParams(params)
      if (!checked) throw new KitRpcError(-32602, `bad params for ${String(service)}`)
      // The host checks what it hands out as the kit does (UI-V9): a template list over its limits,
      // or a template without a plain name and bytes, is the host's failure, not the kit's.
      if (checked.service === 'template.list' || checked.service === 'template.read') {
        return Promise.resolve(run(checked.params)).then((answer) => {
          const parsed = checked.service === 'template.list' ? parseTemplateList(answer) : parseTemplate(answer)
          if (!parsed) throw new KitRpcError(-32000, `the host's ${checked.service} answer does not check (UI-V9)`, { reason: 'failed' })
          return parsed
        }) as never
      }
      return run(checked.params) as never
    })
    peer.on('comments/activated', (params) => {
      if (typeof params?.id === 'string' && params.id) handlers.comments?.activated(params.id)
    })
    target.postMessage({ kitionKitUi: 1, protocol: KIT_UI_PROTOCOL, id }, options.origin, [channel.port2])
    // Each attempt sends the document's bytes; the transfer leaves this copy intact for the next.
    const document = { ...options.document, bytes: handed?.slice(0) }
    const initialized = peer.request(
      'ui/initialize',
      { protocol: KIT_UI_PROTOCOL, host: options.host, document, theme: options.theme, locale: options.locale, shortcuts: options.shortcuts, capabilities, capabilitySets: options.capabilitySets ?? [], ui: options.ui, ...(options.resources ? { resources: options.resources } : {}) },
      { transfer: true },
    )
    // The kit's own generation purposes are known once it named itself (before that, the defined ones).
    void initialized.then(
      (answer) => {
        kitId = typeof answer?.kit?.id === 'string' ? answer.kit.id : null
      },
      () => undefined,
    )
    return { peer, files, initialized }
  }

  return new Promise((resolve, reject) => {
    let current: { peer: HostPeer; files: KitFileSession | null; id: string } | null = null
    const stop = (attempt: { peer: HostPeer; files: KitFileSession | null } | null) => {
      attempt?.peer.close()
      void attempt?.files?.end()
    }
    const finish = () => {
      handed = undefined
      clearTimeout(timer)
      window.removeEventListener('message', onMessage)
      options.signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      finish()
      stop(current)
      reject(new Error('the kit mount was abandoned'))
    }
    if (options.signal?.aborted) {
      reject(new Error('the kit mount was abandoned'))
      return
    }
    options.signal?.addEventListener('abort', onAbort)
    const timer = setTimeout(() => {
      finish()
      stop(current)
      reject(new Error('the kit did not open the document in time'))
    }, timeout)
    // A kit document announced itself: connect to it. A newer one (the frame navigated, or the
    // first answer came from the page it replaced) starts over with a new channel.
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || !isReady(event.data) || event.data.ready !== KIT_UI_PROTOCOL) return
      if (options.origin !== '*' && event.origin !== options.origin) return
      if (current?.id === event.data.id) return
      stop(current)
      const { peer, files, initialized } = attempt(event.source as Window, event.data.id)
      current = { peer, files, id: event.data.id }
      peer.on('document/passwordRequired', () => {
        if (current?.peer !== peer) return
        clearTimeout(timer)
        handlers.passwordRequired?.()
      })
      initialized.then(
        (info) => {
          if (current?.peer !== peer) return
          finish()
          resolve(connection(peer, info, files, capabilities))
        },
        (error: unknown) => {
          if (current?.peer !== peer) return
          finish()
          void files?.end()
          reject(error instanceof Error ? error : new Error(String(error)))
        },
      )
    }
    window.addEventListener('message', onMessage)
    // A kit that loaded before this listened announced itself to no one; ask it again.
    frame.contentWindow?.postMessage({ kitionKitUi: 1, hello: KIT_UI_PROTOCOL }, options.origin)
  })
}

function connection(peer: HostPeer, info: { kit: KitConnection['kit']; capabilities: string[] }, files: KitFileSession | null, offered: string[]): KitConnection {
  return {
    kit: info.kit,
    capabilities: info.capabilities,
    state: () => peer.request('document/state', {}),
    save: () => peer.request('document/save', {}),
    fileChanged: (version) => peer.notify('document/fileChanged', { version }),
    fileHeld: (version) => peer.notify('document/held', { version }),
    setTheme: (theme) => peer.notify('ui/theme', { theme }),
    setLocale: (locale) => peer.notify('ui/locale', { locale }),
    focus: () => peer.notify('ui/focus', {}),
    configure: (ui) => peer.notify('ui/configure', { ui }),
    leasesChanged: (leases) => peer.notify('lease/changed', { leases }),
    peersChanged: (peers) => peer.notify('presence/peers', { peers }),
    reveal: (view) => peer.notify('document/reveal', { view }),
    showComments: (threads) => {
      const checked = threads.flatMap((thread) => {
        const anchor = parseCommentAnchor(thread.anchor)
        return anchor && typeof thread.id === 'string' ? [{ id: thread.id, anchor, resolved: thread.resolved === true, count: Number.isSafeInteger(thread.count) ? thread.count : 0 }] : []
      })
      peer.notify('comments/show', { threads: checked })
    },
    locateComments: async (anchors) => {
      if (!info.capabilities.includes('comment-anchors')) return anchors.map(() => false)
      const { found } = await peer.request('comments/locate', { anchors })
      return anchors.map((_, index) => found?.[index] === true)
    },
    onPresence: (listener) =>
      peer.on('presence/set', (params) => {
        const presence = parsePresence(params)
        if (presence) listener(presence)
      }),
    elements: () => peer.request('ui/elements', {}),
    check: async (options) => (info.capabilities.includes('check') ? (await peer.request('document/check', { ...(options?.draft ? { draft: true } : {}), ...(options?.origin ? { origin: options.origin } : {}), ...(options?.times ? { times: options.times } : {}) })).diagnostics : []),
    ai: {
      inspect: (options) => peer.request('ai/inspect', options ?? {}),
      commands: (query, options) => peer.request('ai/commands', { query, ...options }),
      run: (steps, save, options) =>
        peer.request('ai/run', {
          steps,
          save,
          ...(options?.draft ? { draft: true } : {}),
          ...(options?.origin ? { origin: options.origin } : {}),
          ...(options?.originLabel != null ? { originLabel: options.originLabel } : {}),
          ...(options?.form ? { form: options.form } : {}),
          ...(options?.times ? { times: options.times } : {}),
        }),
      preview: (maxSize, options) => peer.request('ai/preview', options?.draft ? { maxSize, draft: true } : { maxSize }),
      takeOutput: async (output, options) =>
        (await peer.request('ai/takeOutput', { output, ...(options?.max !== undefined ? { max: options.max } : {}), ...(options?.draft ? { draft: true } : {}) })).bytes,
      version: async () => (await peer.request('ai/version', {})).version,
      premise: (method, params) => peer.request('ai/premise', { method, params }),
      changes: (since, schema) => peer.request('ai/changes', schema ? { since, schema } : { since }),
    },
    draft: {
      state: () => peer.request('draft/state', {}),
      ready: () => peer.request('draft/ready', {}),
      reopen: () => peer.request('draft/reopen', {}),
      compare: (options) => peer.request('draft/compare', options ?? {}),
      merge: (origin, schema) => peer.request('draft/merge', schema ? { origin, schema } : { origin }),
      discard: () => peer.request('draft/discard', {}),
    },
    ...(offered.includes('history-authors') && info.capabilities.includes('history-authors') ? { historyAuthors: {
      show: async (authors: KitHistoryAuthor[]) => { await peer.request('history/showAuthors', authors) },
      clear: async () => { await peer.request('history/clearAuthors', {}) },
    } } : {}),
    ...(offered.includes('live-editing') && info.capabilities.includes('live-editing') ? { live: {
      start: async (seq: number) => { await peer.request('kdmState/liveStart', { seq }) },
      export: () => peer.request('kdmState/liveExport', {}),
      receive: (seq: number, changes: ArrayBuffer, blobs: ArrayBuffer, axisMoves?: AxisMove[]) =>
        peer.request('kdmState/liveReceive', { seq, changes, blobs, ...(axisMoves && { axisMoves }) }),
      accept: async (seq: number, changes: ArrayBuffer) => { await peer.request('kdmState/liveAccept', { seq, changes }) },
    } } : {}),
    kdmState: {
      ...(offered.includes(KDM_STATE_CAPABILITY) && info.capabilities.includes('touched-objects') ? {
        touchedObjects: async (batches: ArrayBuffer[]) => (await peer.request('kdmState/touchedObjects', { batches })).objects,
      } : {}),
      version: async () => (await peer.request('kdmState/version', {})).version,
      exportChanges: (since) => peer.request('kdmState/export', { since }),
      importChanges: (changes, blobs) => peer.request('kdmState/import', { changes, blobs }),
      restore: (snapshot, blobs, origin) => peer.request('kdmState/restore', { snapshot, blobs, origin }),
      info: async () => (await peer.request('kdmState/info', {})).docId,
      onChanged: (listener) => peer.on('kdmState/changed', (params) => listener(params.version)),
    },
    model: {
      describe: (schema) => peer.request('model/describe', schema ? { schema } : {}),
      batch: (params) => peer.request('model/batch', params),
    },
    files: files && { grant: files.grant, revoke: files.revoke, grants: files.grants },
    close: () => {
      peer.close()
      void files?.end()
    },
  }
}
