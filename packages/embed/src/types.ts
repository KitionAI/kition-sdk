/**
 * The public shapes of `@kition/embed` (`KitEmbed 1.3`, with EM25's opening and EM28): what an
 * integrator passes to `KitionEmbed.mount`, the providers it implements, and the editor it gets
 * back. Every member a later version added is optional, so a `KitEmbed 1.0` page works unchanged.
 */
import type { CommentAnchor, CommentMention, Origin } from '@kition/kdm'
import type { AgentPort, AgentPortOptions } from './agent'
import type { AiRunResult, DraftComparison, DraftInfo, DraftSummary, KitCommentAnchor, KitDiagnostic, KitDocumentPermissions, KitHostService, KitHostServices, KitLinkRef, KitNotifications, KitSchemaReport, KitShownThread, KitTheme, KitUiConfig, KitUiHostButton, KitUiPersonal, KitUiPlaces, KitView, KitViewState, KitionComments, StoredKdmState } from '@kition/kit-ui-protocol'
// The object model, bundled with the editor and loaded only by `editor.document()`.
import type { ModelDocument } from '../../script/src/document'
import type { CommandMap, ModelObject } from '../../script/src/proxy'
import type { EmbedConflictError } from './errors'

export type { AgentPort, AgentPortOptions, AgentRelayTransport, AgentTool, AgentErrorCode, JsonRpcMessage } from './agent'
export type { CommandMap, CommentAnchor, CommentMention, DraftComparison, DraftInfo, DraftSummary, KitLinkRef, KitUiHostButton, KitUiPersonal, KitUiPlaces, KitView, KitionComments, ModelDocument, ModelObject, Origin, StoredKdmState }
export type { KitionComment, KitionCommentThread } from '@kition/kit-ui-protocol'

/** The kit package to show: its id (`kit.json` `id`) and the base URL it is served from. */
export type EmbedKit = {
  id: string
  /** The kit package's base URL (`https://kits.example.com/slide-ui/`); its origin is the editor's. */
  url: string
  /** The UI entry inside the package; `index.html` by default. */
  entry?: string
  /**
   * The base URL of the fonts and other files kits bring, once for all of them, on the package's
   * origin; by default the `resources/` folder beside the package's own
   * (`https://kits.example.com/resources/`), where `kition kit export` writes them.
   */
  resources?: string
  /**
   * The kit's KDM schema (`@kition/script/kits/<kit>`'s descriptor `schema`), for reviewing drafts
   * and the agent's object-model calls when the kit's engine does not describe its own. When not
   * given, the package's own `model/schema.json` is read, else `@kition/script`'s generated kit's
   * (`KitEmbed 1.3`).
   */
  schema?: object
}

/**
 * A kit package the page hosts, with the file extensions it opens (`KitEmbed 1.9`, EM32), for
 * `mount`'s and `KitionViewer.mount`'s `kits`: written with their dot (`['.docx']`), as the embed
 * server's `kits` are. The first package that lists a file's extension opens it.
 */
export type EmbedKitRoute = EmbedKit & { extensions: string[] }

/**
 * The document: the integrator's id for it, and the file name the kit sees (its format comes from
 * it). `name` may be left out when the storage answers `info`, which then names the file.
 */
export type EmbedFile = { id: string; name?: string }

/** A file as the storage reads it: its bytes and a version that changes with every write. */
export type StoredFile = { bytes: ArrayBuffer | Uint8Array; version: string }

/** What `StorageProvider.info` tells of a file without reading it (`KitEmbed 1.1`). */
export type FileInfo = { name: string; version: string; size?: number; mime?: string }

/**
 * Blobs by their content hash (lowercase hex SHA-256), as a kit's KDM state references them
 * (`KitEmbed 1.1`). With one, the KDM state's blobs (pictures, media) are kept here instead of
 * inside the stored KDM state (`storage.documentData`'s `kdmState`).
 */
export type BlobStore = {
  /** The blob's bytes, or `null` when the store does not hold it. */
  read: (hash: string) => Promise<ArrayBuffer | Uint8Array | null>
  /** Keeps the blob; a store that already holds the hash may skip it. */
  write: (hash: string, bytes: Uint8Array) => Promise<void>
}

/**
 * Where the integrator keeps documents. Versions are opaque, non-empty strings that change on
 * every write; the editor passes back the one it last saw, so a write over someone else's is
 * refused (`EmbedConflictError`) rather than lost.
 */
export type StorageProvider = {
  read: (fileId: string) => Promise<StoredFile>
  /**
   * The file's current version without its bytes (a cheap change check); `null` if it is gone.
   * Optional when `info` is given, whose `version` then answers it.
   */
  stamp?: (fileId: string) => Promise<string | null>
  /** The file's name, version, and optionally size and type, without its bytes; `null` if it is gone (`KitEmbed 1.1`). */
  info?: (fileId: string) => Promise<FileInfo | null>
  /** Replaces the file; throws `EmbedConflictError` when its version is no longer `expectedVersion`. */
  write: (fileId: string, bytes: Uint8Array, options: { expectedVersion: string | null }) => Promise<{ version: string }>
  /** Makes a new file (an export, a saved copy); without it, the kit's exports are refused. */
  create?: (name: string, bytes: Uint8Array) => Promise<{ fileId: string; name?: string; version?: string }>
  /**
   * Keeps the document's data beside its file, by file id (document-data standard section 6): the
   * KDM state and the comments part, committed together (Kit UI protocol capability `kdm-state`,
   * UI-R8). Without it the kit keeps neither: a format whose files hold no comments (`.md`) keeps
   * none past the session, and the kit says so. With it the page hears the document's comment
   * threads (`comments`). `storage.replica` is gone: `mount` refuses it.
   */
  documentData?: DocumentDataStore
  /**
   * Keeps the person's view state of a document (Kit UI protocol capability `view-state`, section
   * 7n): where they were, the zoom, open panels. Per file and per person or device, in the
   * integrator's own data, never in the file or the KDM state. Without it the kit keeps it for the
   * session only. The embed offers no checkpoints (capability `checkpoints`).
   */
  viewState?: ViewStateStore
  /** Keeps the KDM state's blobs by hash (`KitEmbed 1.1`); without it they stay inside the stored KDM state. */
  blob?: BlobStore
  /**
   * The URL the files the document links (media, linked pictures, fonts) are read from in ranges
   * (`KitEmbed 1.1`, Kit UI protocol `document.lend`): the kit reads `<url>/<path>` with `Range`
   * requests from its own origin, so the server answers CORS for it and the kit origin's
   * `connect-src` lists it. `null` or absent: the kit is lent no files.
   */
  lend?: (fileId: string) => string | URL | null | Promise<string | URL | null>
  /**
   * The file a link in `fromFileId`'s document names, as the page resolves it (`KitEmbed 1.5`,
   * EM25), or `null` when it names none. Resolve by `link.path` (relative to the linking file) or
   * `link.name` first; `link.fileId` is a file id this page gave when the link was written, a hint
   * to follow a file renamed or moved since (LR4): a stored link may carry one this page never
   * gave, which matches nothing. With `open`, the kit offers opening linked files
   * (capability `open-file`); the embed asks only from a person's gesture in the kit (OP1).
   */
  resolveLink?: (fromFileId: string, link: KitLinkRef) => Promise<ResolvedLink | null>
  /** Opens the file in the page's own UI, at `view` when given (EM25, OP2, OP3); `opened: false` when the person cancelled. */
  open?: (fileId: string, view?: KitView) => Promise<{ opened: boolean }>
  /**
   * Opens a web address in the system's browser or mail client once the person confirmed it with
   * the full address shown (EM25, OP8); `opened: false` when they declined. The kit offers it
   * (capability `open-url`); the embed passes only `https:`, `http:`, and `mailto:` addresses from
   * a person's gesture (OP6, OP7).
   */
  openUrl?: (url: string) => Promise<{ opened: boolean }>
}

/** `StorageProvider.resolveLink`: the linked file; `path` is relative to the linking file, as the page names it. */
export type ResolvedLink = { fileId: string; name: string; kitId: string | null; version: string | null; path: string }

/** The person's view state by file id: `state: null` when none is kept (or it is damaged); writing `state: null` deletes it. */
export type ViewStateStore = {
  read: (fileId: string) => Promise<KitViewState>
  write: (fileId: string, value: KitViewState) => Promise<void>
}

/** The parts of a document's data an integrator keeps (`storage.documentData`). */
export type DocumentDataPart = 'kdmState' | 'comments'

/**
 * A document's data, by part. `kdmState` is opaque to the integrator (`{ snapshot, blobs,
 * fileStamp }`, kept whole); `comments` is the public comments part (`kition-comments/1`: the
 * threads as `comment.list` reads them, with mentions), which the page may read itself for an
 * inbox, unread counts or search, without starting the kit. `null`: the part is not kept.
 */
export type StoredDocumentData = { kdmState: StoredKdmState | null; comments: KitionComments | null }

/**
 * Where the integrator keeps each document's data (`storage.documentData`), beside the file and
 * by its id. `version` is an opaque, non-empty string the integrator changes on every commit
 * (`null` when nothing is kept yet).
 *
 * - `read` answers the parts asked that are kept (a part not kept is left out or `null`) and the
 *   data's version.
 * - `commit` writes every part given in one step: all or nothing. `null` deletes a part; a part
 *   left out stays as it is. `fileVersion` is the version of the file the data belongs to (the one
 *   the save wrote, or the one a commenter read); `expected` is the data's version the editor last
 *   read or committed (`null`: none was kept). When the kept version is not `expected`, throw
 *   `EmbedConflictError` and write nothing: two people commenting at once must not silently
 *   overwrite each other (the kit tells the person the data was not kept).
 */
export type DocumentDataStore = {
  read: (fileId: string, parts: DocumentDataPart[]) => Promise<Partial<StoredDocumentData> & { version: string | null }>
  commit: (fileId: string, parts: Partial<StoredDocumentData>, options: { fileVersion: string; expected: string | null }) => Promise<{ version: string }>
}

export type EmbedUser = { id: string; name: string; avatar?: string }

/** What a person may do with a document: edit it, only comment on it, or only view it. */
export type PermissionMode = 'edit' | 'comment' | 'view'

/** Who the person is, and (`KitEmbed 1.1`) who others are and what the person may do. */
export type IdentityProvider = {
  /** The person, as the author of their comments. */
  user?: () => EmbedUser | Promise<EmbedUser>
  /**
   * Other people by id, for their names and avatars in `comments` (`KitEmbed 1.1`). Answers the
   * ones it knows; each id is asked for once per editor.
   */
  users?: (ids: string[]) => EmbedUser[] | Promise<EmbedUser[]>
  /**
   * What the person may do with the file, asked for each time the editor opens it (`KitEmbed
   * 1.1`). The stricter of it and the `permissions` option applies.
   */
  permissions?: (fileId: string) => { mode: PermissionMode } | Promise<{ mode: PermissionMode }>
}

/** `colorScheme` and the `--kit-*` tokens to change; the rest keep their defaults for the scheme. */
export type EmbedTheme = { colorScheme: 'light' | 'dark'; tokens?: Record<string, string>; brand?: KitTheme['brand'] }

/**
 * `view` opens the document read-only; `comment` (`KitEmbed 1.1`) also read-only for its content,
 * while the person still writes comment threads (Kit UI protocol `document.comments`).
 */
export type EmbedPermissions = { mode: PermissionMode }

/**
 * The editor's interface as the page wants it (`KitEmbed 1.1`): the Kit UI protocol's UI
 * configuration (`hide`, `disable`, `add`, `menuLabels`, `modes`, `layout`, `personal`, sections 9
 * and 9a), and two shorthands over it.
 */
export type EmbedUi = KitUiConfig & {
  /** `none` hides the kit's ribbon tabs (`tab:*`); `full`, the default, hides nothing. */
  toolbar?: 'full' | 'none'
  /**
   * The only panels to show, by `panel:` id or by name (`comments` is `panel:comments`); the kit's
   * other panels are hidden once it has opened. Absent: every panel.
   */
  panels?: string[]
  /**
   * Keeps what the person chose for themselves (Kit UI protocol `host/customize`): with it, the kit
   * offers "Customize interface…" and its right-click menu. The page stores `personal` whole, per
   * person and kit, without reading it (UI-C17), and passes it back as `personal` on later mounts.
   */
  customize?: (personal: KitUiPersonal) => void | Promise<void>
}

export type EmbedOptions = {
  /** The kit that shows the file. Give it or `kits`, not both. */
  kit?: EmbedKit
  /**
   * The page's kit packages (`KitEmbed 1.9`, EM32): the first that lists the file name's extension
   * shows it (`kitForFile`); a file none of them opens is refused with `EmbedError`
   * `unsupported-file`. Give it or `kit`, not both.
   */
  kits?: EmbedKitRoute[]
  /** The document. Give it or `template`, not both. */
  file?: EmbedFile
  /**
   * Instead of `file` (`KitEmbed 1.11`, EM35; `KitTemplates 1.0`): a new, unsaved document made from
   * this template of the page's. Needs `templates` and a `storage` with `create`. Until the first
   * save there is no file id: the mode is `edit`, `identity.permissions` and `storage.documentData`
   * are not called, and the first save calls `storage.create`; then the editor asks
   * `identity.permissions` with the new file id and opens again on the saved file, its document data
   * kept from then on. A person who may not edit the new file writes nothing more from that answer
   * on: the editor stays open while it holds something unsaved, for them to copy.
   */
  template?: { id: string }
  /**
   * The page's templates (`KitEmbed 1.11`, EM35): what `template` is read from, and, with a `file`
   * too, the kit's `template.list`, `template.read`, and (with `save`, for a person who may download
   * or export) `template.save` (Kit UI protocol section 7k, UI-V8, UI-V9). The editor's shared
   * gallery (File ▸ New…, `KitTemplates 1.0` TH4, TH5) then opens the document the kit made from the
   * chosen template in this editor (`files/openDocument`, capability `files-open`), as a new, unsaved
   * document whose first save calls `storage.create`, as with `template`; never over edits not saved
   * yet. After a first save the mode is the stricter of `permissions` and `identity.permissions` for
   * the new file (read-only when that cannot be asked), and the comments written before it are kept
   * for the new file through `storage.documentData` (without it, commenting is off until then).
   */
  templates?: TemplateProvider
  storage: StorageProvider
  /** Who the person is: the author of their comments, and what they may do. */
  identity?: IdentityProvider
  /** A BCP 47 tag; the browser's language by default. */
  locale?: string
  theme?: EmbedTheme
  permissions?: EmbedPermissions
  /** What the kit's editor shows and allows (`KitEmbed 1.1`); everything by default. */
  ui?: EmbedUi
  /** How long the kit may take to open the document; two minutes by default. */
  timeoutMs?: number
  /**
   * What the kit lets the person take out of the document and the watermark the shell draws (Kit UI
   * `document.permissions`, `document.watermark`), for a page that decided them
   * itself (the embed server, from its open token).
   */
  display?: EmbedDisplay
  /**
   * The page's own shortcuts (`KitEmbed 1.6`, EM28), as `Cmd+S`: the kit forwards them instead of
   * handling them, heard as the `shortcut` event. Listing `Cmd+S` leaves saving to the page
   * (`editor.save()`). None by default.
   */
  shortcuts?: string[]
  /**
   * The page's host services by id (`KitEmbed 1.7`, EM29; Kit UI protocol section 7k), offered to
   * the kit when the document's permissions allow each (UI-V4). Params arrive checked. A handler
   * refuses by throwing an error whose `reason` is one of `SERVICE_ERROR_REASONS`; any other error
   * answers `failed`.
   */
  services?: EmbedServices
  /**
   * The page keeps the document's comment threads itself and the kit anchors them (`KitEmbed 1.7`,
   * EM30, capability `comment-anchors`): new threads arrive as the `comment.create` service,
   * `editor.comments.show` marks them, and `activated` hears the person click a marker.
   */
  comments?: { activated: (threadId: string) => void }
}

/**
 * One template the page lists (`TemplateProvider.list`, Kit UI protocol UI-V9): `id` 1 to 256
 * characters, `name` 1 to 255 and `category` at most 100, plain text; `thumbnail` a base64 `data:`
 * URL of a PNG, JPEG or WebP picture of at most 262 144 characters, else it is not shown.
 */
export type TemplateEntry = { id: string; name: string; thumbnail?: string; category?: string }

/**
 * The page's templates (`KitEmbed 1.11`, EM35). `read` answers the template's document, or a
 * package of it with its attachments (`KitTemplates 1.0` TA6), under its file name, or `null` for an
 * id it does not know or this person may not use. `save` keeps a document as a template once the
 * page confirmed it with the person (UI-V5; `name` is a suggestion); throwing an error whose `reason`
 * is `cancelled` answers the kit that the person declined.
 */
export type TemplateProvider = {
  list: () => Promise<TemplateEntry[]>
  read: (id: string) => Promise<{ name: string; bytes: ArrayBuffer | Uint8Array } | null>
  save?: (name: string, bytes: Uint8Array) => Promise<{ id: string }>
}

/** `EmbedOptions.services`: one handler per host service the page serves. */
export type EmbedServices = { [S in KitHostService]?: (params: KitHostServices[S][0]) => KitHostServices[S][1] | Promise<KitHostServices[S][1]> }

/** A thread the page keeps, as the kit marks it (`editor.comments.show`). */
export type EmbedShownThread = KitShownThread

/** Where a comment thread is in the document, as the kit reports it (Kit UI protocol section 7k). */
export type EmbedCommentAnchor = KitCommentAnchor

/** The `shortcut` event: a key of `EmbedOptions.shortcuts` pressed in the kit (Kit UI protocol `host/shortcut`). */
export type EmbedShortcut = KitNotifications['host/shortcut']

/** `EmbedOptions.display`: absent members leave the kit's defaults (everything allowed, no watermark). */
export type EmbedDisplay = { permissions?: KitDocumentPermissions; watermark?: { text: string } | null }

/**
 * A change of the document, and who made it: the person, the agent, or (`KitEmbed 1.8`, EM31) the
 * page itself through `commands.run` with `origin: 'system'`, with the `originLabel` it gave
 * (`host` when it gave none).
 */
export type DocumentChange = { dirty: boolean; revision: number; title: string } & ({ by: 'person' | 'agent' } | { by: 'system'; originLabel: string })

/**
 * `commands.run`'s options. `save: true` saves afterwards; the answer's `saved` says whether it did
 * (`EmbedRunResult`). `origin: 'system'` (`KitEmbed 1.8`,
 * EM31) runs the command as the page's own change on the person's behalf (a sync feature writing
 * into the open document), as Kit Process Protocol's `command.execute` with origin `system` does on
 * a closed one: no undo step in any history, and the editor says the app made it. `originLabel`
 * names the page's feature (`emailsync`: 1 to 64 letters, digits, `.`, `_`, `-`; `host` when
 * absent). Without `origin` the command runs as the agent's step. With or without it, the parameters
 * are those `commands.list` gives.
 */
export type EmbedRunOptions = { save?: boolean; origin?: 'system'; originLabel?: string }

/**
 * What `commands.run` answers: the command as it ran, and, when `save: true` asked for a save, whether the
 * document is saved now. `saved: false`: the command ran and its change is in the open document, and the
 * save was refused (the editor's Save is denied or the document is read-only) or did not keep all of the
 * document (`storage.documentData` refused its data). Do not run the command again: save when it can be.
 */
export type EmbedRunResult = AiRunResult['completed'][number] & { saved?: boolean }

/**
 * One comment of a thread; `user` is its author as `identity.users` names them. `created` (ISO 8601
 * UTC) is left out when the time is not known, as for a comment a file gives without a date.
 * `mentions` (`KitEmbed 1.10`) are the people its text mentions and where (`{ person, name, start,
 * length }`, UTF-16 code units of `body`), left out when it mentions nobody or the kit keeps none.
 */
export type EmbedComment = { id: string; author: string; name?: string; body: string; created?: string; mentions?: CommentMention[]; user?: EmbedUser }

/**
 * A comment thread of the document (KitModel rule M23). Ids are in the command form, the same
 * strings `comment.list`, the comments part and the comment commands' parameters use: a thread is
 * `thread:<id>` and a comment `comment:<id>` (PDF and Design, whose comment commands are their
 * own, name theirs their own way).
 */
export type EmbedCommentThread = { id: string; anchor: CommentAnchor | null; resolved: boolean; comments: EmbedComment[] }

/**
 * One change to the document's comment threads (`KitEmbed 1.10`, EM34): a thread `created` (with
 * its first comment), a comment `replied`, `edited` (its text or its mentions) or `deleted` (with
 * `commentId`; without it, the whole thread), a thread `resolved` or `reopened`. `by` is the
 * comment's author for `created`, `replied` and `edited` (who resolved or deleted is not kept);
 * `mentions` are the comment's, when it has any.
 */
export type EmbedCommentChange = {
  kind: 'created' | 'replied' | 'edited' | 'resolved' | 'reopened' | 'deleted'
  threadId: string
  commentId?: string
  by?: string
  mentions?: CommentMention[]
}

/** One of the page's own buttons (`ui.add`) was pressed in the kit (Kit UI protocol `ui/action`). */
export type EmbedAction = { id: string; document: { path: string; dirty: boolean; revision: number } }

export type EmbedEvents = {
  /** The document was written to the storage. */
  saved: { version: string }
  /**
   * The document changed (an edit, an undo, a save). Not emitted in view mode, where it cannot
   * change, nor for a report that repeats the last one (`KitEmbed 1.9`, EM32).
   */
  changed: DocumentChange
  /** Something failed after the editor opened. */
  error: Error
  /** A save was refused because the file changed elsewhere since it was read (nothing was overwritten). */
  conflict: EmbedConflictError
  /** A message the kit asks the page to show (Kit UI protocol `host/notify`). */
  notify: EmbedNotice
  /**
   * A newer version of the kit edited the document (Kit UI protocol `document/schema`, KitModel
   * rule M5a): `reads` is the schema version this kit reads, `newestAuthor` the newer
   * one. The editor keeps working; tell the person and offer the newer kit.
   */
  newerKit: KitSchemaReport
  /**
   * The document's comment threads, oldest first, whenever they change (`KitEmbed 1.1`), first
   * when a listener is added. Heard only from an editor that keeps a KDM state (`storage.documentData`)
   * of a kit that keeps comments.
   */
  comments: EmbedCommentThread[]
  /**
   * One change to the comment threads (`KitEmbed 1.10`, EM34), found by comparing the threads the
   * `comments` event reads before and after: one event for each thread made, reply, edit, resolve,
   * reopen and delete, in the order of the threads, deletions of whole threads last. None for the
   * threads as they are when a listener is added, nor for changes made while nobody listened.
   * Heard from the same editors as `comments`.
   */
  commentChanged: EmbedCommentChange
  /** The agent's draft opened, changed, became ready, or closed (`KitEmbed 1.1`, Kit UI protocol `draft/changed`); review it with `editor.draft` (`KitEmbed 1.3`). */
  draft: DraftInfo
  /** One of the page's own buttons (`ui.add`) was pressed (`KitEmbed 1.1`). */
  action: EmbedAction
  /** The person changed what they chose for themselves (`KitEmbed 1.1`, with `ui.customize`). */
  customize: KitUiPersonal
  /** One of the page's shortcuts (`EmbedOptions.shortcuts`) was pressed in the kit (`KitEmbed 1.6`). */
  shortcut: EmbedShortcut
}

/** The agent's draft as the page reviews it (`editor.draft`, `KitEmbed 1.3`). */
export type EmbedDraft = {
  /** `none`, `open` (the agent works on it), or `ready` (the agent asked for review). */
  state: () => Promise<DraftInfo>
  /** What merging would change (`summary`), and both sides rendered (`before`, `after`: base64 PNGs or `null`). */
  compare: (options?: { maxSize?: number }) => Promise<DraftComparison>
  /** Takes the draft into the document as one undo step of the agent's (`origin`), then closes it. */
  merge: (options?: { label?: string }) => Promise<{ merged: boolean; summary: DraftSummary }>
  /** Closes the draft and leaves the document as it is. */
  discard: () => Promise<DraftInfo>
}

export type EmbedNotice = { level: 'info' | 'success' | 'warning' | 'error'; message: string; description?: string; color?: string }

/** The `ModelPort` of `@kition/script`, given by an editor without depending on it. */
export type EmbedModelPort = {
  readonly kitId: string
  commands: () => Promise<EmbedCommand[]>
  onChanged: (listener: (version: Uint8Array | null) => void) => () => void
  /** The editor's events `@kition/script` reports on its documents: `saved` and `conflict`. */
  events: ReadonlyArray<'saved' | 'conflict'>
  on: (event: 'saved' | 'conflict' | 'selection', listener: (value: never) => void) => () => void
  /**
   * The object model answered by the kit itself (its editor lists the `model` capability): each
   * batch is one undo step of the person's history. A refused batch rejects with an error whose
   * `data` is `{ code, index, message }`; a kit that does not answer the object model refuses
   * every call.
   */
  model: {
    describe: (schema: object) => Promise<Record<string, unknown>>
    batch: (
      request: { origin?: unknown; ops?: Array<Record<string, unknown>>; load?: Array<Record<string, unknown>> },
      schema: object,
    ) => Promise<{ refs: Record<string, string>; results: unknown[]; loaded: Array<{ id: string; type: string; fields: Record<string, unknown> }>; version: Uint8Array | null }>
  }
}

export type EmbedCommand = { id: string; title: string; description?: string; enabled: boolean; schema?: unknown }

/** A kit's object-model typings as `@kition/script/kits/<kit>` exports them (`noteKit`): its id and schema. */
export type EmbedKitTypings = { id: string; schema: object }

export type EmbedEditor = {
  /** Resolves when the kit has rendered the document; rejects when it could not open it. */
  ready: () => Promise<void>
  /** Saves as the kit's own Save does; `saved` is false when there was nothing to write. */
  save: () => Promise<{ saved: boolean; version: string | null }>
  on: <E extends keyof EmbedEvents>(event: E, listener: (value: EmbedEvents[E]) => void) => () => void
  setTheme: (theme: EmbedTheme) => void
  setLocale: (locale: string) => void
  /** The kit's commands (its Kit AI bridge), until the document object model arrives. */
  commands: {
    list: (query?: string) => Promise<EmbedCommand[]>
    run: (id: string, params?: Record<string, unknown>, options?: EmbedRunOptions) => Promise<EmbedRunResult>
  }
  /**
   * The document's KDM state version (its KDM version's bytes), or `null` when the kit keeps no
   * KDM state (an editor without `storage.documentData`).
   */
  kdmStateVersion: () => Promise<Uint8Array | null>
  /**
   * The document as the object model reaches it (`@kition/script`: `openDocument(editor)` calls
   * this): the kit's own object model and its commands. Needs a kit that answers the object model
   * (capability `model`). It belongs to the document open now: once the person made another in this
   * editor (a template from the gallery), it refuses every call and hears nothing more.
   */
  modelPort: () => EmbedModelPort
  /**
   * The document as `@kition/script`'s object model (`KitEmbed 1.1`): `openDocument` over
   * `modelPort()` in one call, with the object model bundled in this package. `kit` is the kit's
   * typings (`noteKit` of `@kition/script/kits/note`, whose root type is `Note`); they must be this
   * editor's kit's. Needs a kit that answers the object model, as `modelPort` does.
   */
  document: <Root extends ModelObject = ModelObject, C extends CommandMap = CommandMap>(kit: EmbedKitTypings, options?: { origin?: Origin }) => Promise<ModelDocument<Root, C>>
  /** Replaces the `ui` option: what the kit's editor shows and allows (`KitEmbed 1.1`). */
  configure: (ui: EmbedUi) => void
  /**
   * The places `ui.add` and `ui.layout` name (menus, pop-up menus, the quick access bar), with the
   * kit's own list and what is drawn now, and the display modes the kit draws. Rejects from a kit
   * that does not list `ui-layout`.
   */
  places: () => Promise<KitUiPlaces>
  /** What the person may do now: the stricter of the options and the identity (`KitEmbed 1.1`). */
  readonly mode: PermissionMode
  /**
   * The kit's diagnostics on the open document (`KitEmbed 1.2`, KHP A21 and A22, KitAgent A23, `document/check`), errors
   * first; none from a kit that does not check.
   */
  check: (options?: { draft?: boolean }) => Promise<KitDiagnostic[]>
  /**
   * The agent's draft of the document (`KitEmbed 1.3`, Kit UI protocol section 7d), for the
   * person to review: the page shows `compare()` and calls `merge()` or `discard()` only on the
   * person's explicit action (a Merge or Discard button), never from an agent's or a model's
   * output (UI-D1). A kit without drafts answers `state: 'none'` and refuses the rest
   * (`EmbedError` `unsupported`); a person who may not edit cannot merge or discard (`read-only`).
   */
  draft: EmbedDraft
  /**
   * The open document as an MCP server for the integrator's agent (`KitEmbed 1.3`): the kit tools
   * of `kition-kits-mcp` (`<prefix>_inspect`, `_run`, `_check`, …) on this editor. The page
   * relays its messages to its server (`relayAgentPort`). The agent's edits go to a draft unless
   * `options.draft` is `false`; it can ask for review but never merge.
   */
  agentPort: (options?: AgentPortOptions) => AgentPort
  /**
   * Comment threads the page keeps (`KitEmbed 1.7`, EM30), with the `comments` option: `show` gives
   * the kit the whole list to mark (sent again to a kit opened again); `locate` answers whether the
   * kit finds each anchor now (all `false` from a kit without `comment-anchors`).
   */
  comments: {
    show: (threads: EmbedShownThread[]) => void
    locate: (anchors: EmbedCommentAnchor[]) => Promise<boolean[]>
  }
  /** Closes the editor and removes its frame; unsaved edits are dropped. */
  destroy: () => void
}


/** What a viewer reads of the integrator's storage: the file and its version, nothing written. */
export type EmbedViewerStorage = {
  read: (fileId: string) => Promise<StoredFile>
  /** The file's current version without its bytes; `null` if it is gone. */
  stamp: (fileId: string) => Promise<string | null>
}

/** `KitionViewer.mount`'s options (EM32). Read-only and without the kit's ribbon tabs, always. */
export type EmbedViewerOptions = {
  /** The document: its name picks the kit, by its extension. */
  file: { id: string; name: string }
  /** The kit packages the page hosts; the first that lists the file's extension opens it. */
  kits: EmbedKitRoute[]
  storage: EmbedViewerStorage
  /** Who the person is (the principal of the agent's reads). */
  identity?: IdentityProvider
  /** A BCP 47 tag; the browser's language by default. */
  locale?: string
  theme?: EmbedTheme
  /** What the person may take out of the document, and the watermark the shell draws. */
  display?: EmbedDisplay
  /** How long the kit may take to open the document; two minutes by default. */
  timeoutMs?: number
}

/** The events a viewer emits: the ones of `EmbedEvents` that a read-only document has. */
export type EmbedViewerEvents = Pick<EmbedEvents, 'error' | 'notify' | 'newerKit'>

/** `viewer.agentPort`'s options: who the agent reads for, and its label. There is no draft. */
export type EmbedViewerAgentPortOptions = Pick<AgentPortOptions, 'principal' | 'label'>

/** A document open read-only (`KitionViewer.mount`, EM32): no save, no draft, no commands. */
export type EmbedViewer = {
  /** The kit that opened the file. */
  readonly kit: EmbedKitRoute
  readonly mode: 'view'
  /** Resolves when the kit has rendered the document; rejects when it could not open it. */
  ready: () => Promise<void>
  on: <E extends keyof EmbedViewerEvents>(event: E, listener: (value: EmbedViewerEvents[E]) => void) => () => void
  setTheme: (theme: EmbedTheme) => void
  setLocale: (locale: string) => void
  /** The kit's diagnostics on the document, errors first; none from a kit that does not check. */
  check: () => Promise<KitDiagnostic[]>
  /**
   * The open document as an MCP server for the page's agent (EM18): it reads with
   * `<prefix>_inspect`, `_query`, `_check` and the reading commands listed by `_commands`.
   * Run those with `_run` or a single-command `_batch`. Writes and undeclared commands answer `read-only`.
   */
  agentPort: (options?: EmbedViewerAgentPortOptions) => AgentPort
  /** Closes the viewer and removes its frame. */
  destroy: () => void
}
