---
layer: reference
summary: The embed package in full: quick start, every option, storage provider member, editor member and event, hosting kit packages, security model, limits.
read-when: You embed a kit editor in a web page with the embed package, or change that package's API.
---

# Embedding kit editors (`@kition/sdk/embed`)

| | |
| --- | --- |
| Package | `@kition/sdk/embed` 0.2.2027010117, in the Kition SDK 0.2.2027010117 ([getting the SDK](../getting-the-sdk.md)) |
| Capability set | [`KitEmbed 1.3`](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/embed.md), with EM25's opening (1.5), EM28 (1.6), EM29 and EM30 (1.7), EM31 (1.8), EM32 (1.9), and EM34 (1.10); every member a minor version added is optional, so an older page works unchanged |
| Protocols | [Kit UI protocol](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/ui-protocol.md) `kition-kit-ui/1` to the kit |
| License | Apache-2.0 |

`@kition/sdk/embed` puts a kit's editor (Slide, Sheet, and every other kit with
an embedded UI) into any web page. The page keeps its documents in its own
storage and names its own users; the embed shows the kit's editor in an
iframe served from the kit package's origin, feeds it the document, and saves
it back through the page's `StorageProvider`. One editor edits a document;
the embed does not co-edit.

It is framework-free (no React) and bundles `@kition/sdk/host` and
`@kition/sdk/protocol`.

The package comes with the Kition SDK ([getting the SDK](../getting-the-sdk.md)) as
ESM with `.d.ts` typings.

## 1. Quick start

Mount Slide for one of the page's files, single-user:

```ts
import { EmbedConflictError, KitionEmbed, type StorageProvider } from '@kition/sdk/embed'

const storage: StorageProvider = {
  read: async (fileId) => {
    const response = await fetch(`/api/files/${fileId}`)
    return { bytes: await response.arrayBuffer(), version: response.headers.get('etag')! }
  },
  stamp: async (fileId) => {
    const response = await fetch(`/api/files/${fileId}`, { method: 'HEAD' })
    return response.ok ? response.headers.get('etag') : null
  },
  write: async (fileId, bytes, { expectedVersion }) => {
    const response = await fetch(`/api/files/${fileId}`, {
      method: 'PUT',
      body: bytes,
      headers: expectedVersion ? { 'if-match': expectedVersion } : {},
    })
    if (response.status === 412) throw new EmbedConflictError(fileId)
    return { version: response.headers.get('etag')! }
  },
}

const editor = await KitionEmbed.mount(document.querySelector('#editor')!, {
  kit: { id: 'kit.note', url: 'https://kits.example.com/note-ui/' },
  file: { id: 'f_123', name: 'Launch.md' },
  storage,
  locale: 'en-US',
  theme: { colorScheme: 'light', tokens: { '--kit-primary': '#5645d4' } },
})
editor.on('changed', ({ dirty, title }) => (document.title = `${dirty ? '* ' : ''}${title}`))
editor.on('saved', ({ version }) => console.log('saved as', version))
await editor.ready()
```

The element is filled by the editor's frame; give it a size. The person
saves with the kit's own Save, or the page calls `editor.save()`.

`KitEmbed 1.1` lets the page name its people, decide what each may do, shape
the editor, and script the document in one call:

```ts
import { noteKit, type Note } from '@kition/sdk/script/kits/note'

const editor = await KitionEmbed.mount(element, {
  kit: { id: 'kit.note', url: 'https://kits.example.com/note-ui/' },
  file: { id: 'f_123' }, // named by storage.info
  storage: { ...storage, info: (fileId) => fetchFileInfo(fileId) },
  identity: {
    user: () => ({ id: 'u_42', name: 'Alice' }),
    users: (ids) => directory.lookup(ids), // names and avatars for comment authors
    permissions: (fileId) => acl.modeFor(fileId), // { mode: 'edit' | 'comment' | 'view' }
  },
  ui: {
    disable: ['command:file.export.*'],
    add: [{ id: 'submit', place: 'action', label: { 'en-US': 'Submit' }, icon: 'send' }],
    panels: ['comments'],
  },
})
editor.on('action', ({ id }) => id === 'submit' && submitForReview())
editor.on('comments', (threads) => renderSidebar(threads))
editor.on('commentChanged', (change) => logActivity(change)) // { kind: 'replied', threadId, commentId, by, mentions? }
await editor.ready()
const doc = await editor.document<Note>(noteKit)
```

## 2. API reference

Every name below is exported from `@kition/sdk/embed`. Types are exported with
`export type *`.

### `KitionEmbed.mount(element, options): Promise<EmbedEditor>`

Creates the kit's frame in `element` and starts opening the document. The
promise resolves as soon as the editor exists; `editor.ready()` tells when
the kit shows the document. `mount` itself rejects when the kit URL is not
`http:` or `https:`.

### `EmbedOptions`

| Member | Type | Meaning |
| --- | --- | --- |
| `kit` | `EmbedKit` | The kit package to show; give it or `kits` |
| `kits` | `EmbedKitRoute[]` (1.9) | Instead of `kit`: the page's kit packages, of which the first that lists the file name's extension shows the file (EM32). A file none of them opens rejects `mount` with `EmbedError` `unsupported-file` |
| `file` | `EmbedFile` | The document; give it or `template` |
| `template` | `{ id: string }`, optional (1.11) | Instead of `file`: a new, unsaved document made from this template of the page's (EM35). Needs `templates` and a `storage` with `create` |
| `templates` | `TemplateProvider`, optional (1.11) | The page's templates: what `template` is read from, and what the editor's File > New… lists |
| `storage` | `StorageProvider` | Where the page keeps documents |
| `identity` | `IdentityProvider`, optional | Who the person is, who others are, and what the person may do |
| `locale` | `string`, optional | A BCP 47 tag; the browser's language by default |
| `theme` | `EmbedTheme`, optional | Light with the default tokens by default |
| `permissions` | `EmbedPermissions`, optional | `{ mode: 'edit' }` by default. The stricter of it and `identity.permissions` applies |
| `display` | `EmbedDisplay`, optional | The document watermark and its download, export (including print), share and copy permissions (EM33). Copy defaults to allowed. |
| `ui` | `EmbedUi`, optional (1.1) | What the kit's editor shows and allows; everything by default |
| `timeoutMs` | `number`, optional | How long the kit may take to open the document; two minutes by default |
| `shortcuts` | `string[]`, optional (1.6) | The page's own shortcuts, as `Cmd+S`: the kit forwards them instead of handling them, heard as the `shortcut` event (EM28). Listing `Cmd+S` leaves saving to the page (`editor.save()`). None by default |
| `services` | `EmbedServices`, optional (1.7) | The page's host services by id (Kit UI protocol section 7k, `KitEmbed 1.7` EM29): `{ 'people.mention': ({ query, limit }) => ({ people }), 'comment.create': ({ anchor, text }) => ({ thread }), … }`. Each is offered to the kit only when the document's permissions allow it (UI-V4); params arrive checked. Refuse by throwing an error with a `reason` of `SERVICE_ERROR_REASONS`; any other error answers `failed` |
| `comments` | `{ activated(threadId: string): void }`, optional (1.7) | The page keeps comment threads itself and the kit anchors them (capability `comment-anchors`, EM30): a new thread arrives as `comment.create` (`services`), `editor.comments.show` marks them, and `activated` hears the person click a marker |

- **`EmbedKit`** `{ id, url, entry?, resources?, schema? }`: `id` is the kit's id (`kit.json`
  `id`, for example `kit.note`); `url` the kit package's base URL
  (`https://kits.example.com/note-ui/`), whose origin becomes the editor's
  (a relative URL resolves against the page); `entry` the UI entry inside the
  package, `index.html` by default; `resources` the base URL of the fonts and
  other files the kits bring (a relative one resolves against the page too), by
  default the folder `resources/` beside the package's own: host it on the
  kit's origin, the only one the policy of section 3 lets the kit read; `schema`
  the kit's KDM schema, for reviewing drafts and the agent's object-model calls
  when the kit's engine does not describe its own (by default the package's
  `model/schema.json`, else the one `@kition/sdk/script` has for the kit). A
  frame that turns out to hold another kit fails `ready()`.
- **`EmbedKitRoute`** (1.9) `{ id, url, entry?, resources?, schema?, extensions }`: an
  `EmbedKit` with the file extensions it opens, written with their dot
  (`['.docx']`), as the embed server's `kits` are. `kitForFile(name, kits)`
  answers the one that opens `name`, or `null`; `fileExtension(name)` the
  extension it compares (`Plan.MD` gives `.md`, `README` gives `''`).
- **`EmbedFile`** `{ id, name? }`: the page's id for the document, and the
  file name the kit sees. The kit picks the format from the name's extension.
  Without `name` (1.1), `storage.info(id)` names the file before the kit
  opens; `mount` rejects when there is neither.
- **`EmbedTheme`** `{ colorScheme: 'light' | 'dark', tokens?, brand? }`:
  `tokens` are the `--kit-*` custom properties to change ([UI protocol
  section 4](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/ui-protocol.md)); every other token keeps its default for the
  scheme. `brand` is the protocol's `'kit' | 'host'`.
- **`EmbedPermissions`** `{ mode: 'edit' | 'comment' | 'view' }`: `view`
  opens the document read-only: the kit refuses edits on screen and offers no
  Save, and the embed refuses any write. `comment` (1.1) opens it read-only
  for its content too, while the person still writes comment threads (UI
  protocol `document.comments.canComment`, [`KitModel 1.0`](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/model.md) rule M23); the kit
  runs only its comment commands, and nothing is saved.
- **`EmbedUi`** (1.1) is the UI protocol's configuration ([sections 9 and
  9a](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/ui-protocol.md)) and
  two shorthands, sent with `ui/initialize` and, after
  `editor.configure(ui)`, with `ui/configure`:
  - `hide`, `disable`, `add`, `menuLabels`, `modes`, `layout`, `personal`: as the
    protocol defines them. `hide` and `disable` refuse a command on every path;
    `add` places the page's own buttons (pressed: the `action` event, or the
    kit's command that the button names); `modes` presets the menus or the
    ribbon; `layout` orders what a menu, a pop-up menu or the quick access bar
    holds, in a kit that lists `ui-layout`.
  - `toolbar: 'none'` hides the ribbon tabs (`tab:*`), and the menu tabs
    (File, View) a kit draws in their place; their commands still run (keys,
    the agent). `'full'`, the default, hides nothing.
  - `panels: string[]`: the only panels to show, by `panel:` id or name
    (`comments`); once the kit has opened, the embed lists its elements
    (`ui/elements`) and hides its other panels.
  - `customize(personal)`: with it, the kit offers "Customize interface…"
    (capability `customize`) and what the person chose reaches the page whole,
    as `{ hide?, layout?, mode? }` (also the `customize` event). The page stores
    it per person and kit as it came, without reading it, and passes it back as
    `personal` on later mounts; the editor passes the latest to a kit it opens
    again.

### `StorageProvider`

Versions are opaque, non-empty strings that change on every write. The editor
passes back the version it last saw, so a write over someone else's is
refused rather than lost.

| Member | Signature | Meaning |
| --- | --- | --- |
| `read` | `(fileId) => Promise<{ bytes: ArrayBuffer \| Uint8Array; version: string }>` | The file and its version |
| `stamp` | `(fileId) => Promise<string \| null>` | The file's current version without its bytes (a cheap change check); `null` when it is gone. Optional (1.1) when `info` is given, whose `version` answers it |
| `info` | optional (1.1), `(fileId) => Promise<{ name; version; size?; mime? } \| null>` | The file without its bytes: names a file given without `name`, and answers stamps without `stamp`. `null` when it is gone |
| `write` | `(fileId, bytes: Uint8Array, { expectedVersion: string \| null }) => Promise<{ version: string }>` | Replaces the file. MUST throw `EmbedConflictError` when the file's version is no longer `expectedVersion` |
| `create` | optional, `(name, bytes: Uint8Array) => Promise<{ fileId; name?; version? }>` | Makes a new file: a kit's export or saved copy. Without it, the kit's exports are refused |
| `documentData` | optional, `DocumentDataStore` | Keeps the document's data next to its file, by file id: its KDM state and its comments part, committed together. Replaces `replica`, which `mount` refuses |
| `blob` | optional (1.1), `BlobStore` | Keeps the KDM state's blobs by hash, instead of inside the stored KDM state |
| `lend` | optional (1.1), `(fileId) => string \| URL \| null \| Promise<…>` | The URL the files the document links (media, linked pictures, fonts) are read from in ranges |
| `resolveLink` | optional (1.5), `(fromFileId, link: { path?; name?; fileId? }) => Promise<{ fileId; name; kitId; version; path } \| null>` | The file a link in the document names, as the page resolves it: by `path` (relative to the linking file) or `name` first, and by `fileId` (an id this page gave when the link was written) only to follow a file renamed or moved since (LR4); `null` when it names none. With `open`, the kit offers opening linked files (capability `open-file`) |
| `open` | optional (1.5), `(fileId, view?) => Promise<{ opened: boolean }>` | Opens the file in the page's own UI, at `view` when given (OP2, OP3); `opened: false` when the person cancelled. A link `resolveLink` answers `null` for is refused as `not-found`; `create` (OP4) is not served |
| `openUrl` | optional (1.5), `(url) => Promise<{ opened: boolean }>` | Opens a web address in the system's browser or mail client after the page showed the person the full address and they confirmed (OP8); `opened: false` when they declined. Offered as capability `open-url` |

- **Opening (1.5, EM25).** The embed calls `resolveLink` and `open`, or
  `openUrl`, only for a request the kit sent from a person's gesture (the
  page's transient user activation; OP1, OP6), refusing it otherwise as
  `no-gesture`, and passes `openUrl` only `https:`, `http:`, and `mailto:`
  addresses, refusing others as `not-allowed` (OP7). Both work in a
  read-only document (OP5). The page shows the confirmation of OP8 and tells
  the kit nothing but `opened` (OP9).
- **Conflicts.** When `write` throws `EmbedConflictError`, the embed answers
  the kit's save with the protocol's `conflict` reason, and the kit shows its
  "changed elsewhere" flow. Any other error fails the save as is.
- **One save at a time.** The editor's saves reach `write` one after another:
  a save made while another is still being written (the page's
  `editor.save()` while the kit's own Save is written) waits for it, then goes over the version it wrote, never the one both started
  from. A save of the very bytes the last save wrote, over the version it
  wrote, is not written again: the editor checks `stamp` (or `info`) and
  answers that version while the file is still at it, and writes (so the
  storage refuses it as a conflict) when the file changed elsewhere since.
  The storage never needs to accept a stale write of identical bytes.
- **Paths.** The kit sees one file, its document, under `file.name`. It
  reads, stamps, and saves only that; reads of any other path are refused and
  stamps of other paths answer `null`. What the kit writes under another name
  (an export, a new file) becomes `storage.create(name, bytes)`, with the last
  segment of the kit's path as `name`.
- **`DocumentDataStore`** (document-data standard section 6) `{ read(fileId,
  parts): Promise<{ kdmState?, comments?, version }>, commit(fileId, parts,
  { fileVersion, expected }): Promise<{ version }> }`, `parts` of
  `'kdmState' | 'comments'`:
  - `kdmState` is the UI protocol's `{ snapshot, blobs, fileStamp }` (its
    section 7): opaque, kept whole.
  - `comments` is the comments part, `KitionComments` (`kition-comments/1`,
    UI protocol UI-R8): `{ format, role: 'home' | 'mirror', file: { sha256 },
    threads }`, `threads` as `comment.list` reads them, each comment with its
    `mentions`. Their ids are the kit's own: `thread:…` and `comment:…` in the
    kits on the shared comment commands; other kits name threads their own
    way (Sheet by the thread's cell, PDF by the annotation's name). It is
    public JSON: the page may read it for an inbox, unread counts or search
    without starting the kit. For a file whose format has no place for
    comments (`.md`, `.html`, `.dxf`, `.svg`; `role: 'home'`) it is the record
    of the threads: when the editor opens, the part's threads replace the
    document's. The KDM state holds the same threads; keep both.
  - `read` answers the parts asked that are kept and the data's `version`
    (`null` when nothing is kept). The embed checks the answer as the kit
    does (`checkStoredDocumentData`): nothing kept, a comments part alone that
    checks, or a complete `kdmState` with no part or one that checks. Any
    other answer (a `kdmState` that is not complete, `false` or `{}`
    included, a part that does not check) is stored data that cannot be read,
    never "none": the kit's `host/kdmStateRead` fails (`-32000`, `reason`
    `unreadable`, with the comments part as `data.comments` when it checks on
    its own), the editor opens the file, brings that part in and commits
    nothing over the data in that session (standard D5, D19). The data's
    version moves only for an answer that checks.
  - Before any read (a new file's first save) the embed commits only when a
    `read` confirms nothing is kept, over that version; after a read that
    failed it commits nothing.
  - `commit` writes every part it is given in
    one step, all or nothing (`null` deletes a part, a part left out stays),
    with `fileVersion` the version of the file the data belongs to and
    `expected` the data's version the editor last read or committed (`null`:
    none was kept). When the kept version is not `expected`, it MUST throw
    `EmbedConflictError` and write nothing: two people commenting on one file
    must not silently overwrite each other. The embed then refuses the kit's
    write (`conflict`), the page hears `conflict`, and the kit tells the
    person the document's data changed elsewhere and asks them to keep their
    edits (the data is read again and committed) or reload; on an `edit`-mode
    save the file's save stands and the notice stays after it.

  An editor needs none; with one, the kit keeps the document's KDM state
  (its identity and object ids) and its comments part across saves. The
  embed records no history and no checkpoints. Without it, a kit's
  comments on a file that cannot hold them are not kept past the session, and
  the kit says so (standard D8). `storage.replica` (1.0 to 1.10) is gone with
  no alias: `mount` throws a `TypeError` naming `storage.documentData` when a
  page still gives it, so a page on the old store does not lose its documents'
  data unseen.
- **`BlobStore`** (1.1) `{ read(hash): Promise<ArrayBuffer | Uint8Array |
  null>, write(hash, bytes: Uint8Array): Promise<void> }`, by lowercase hex
  SHA-256. A KDM state's blobs (pictures, media) are then written there, each
  once per editor, and the stored KDM state (in `storage.documentData`) keeps only
  their hashes; reading it fills them in
  again (the embed checks the hash). A KDM state
  whose blob section does not decode, or with a blob the store lacks, answers
  with other bytes or fails to give (`read` throws), is stored data that
  cannot be read: the editor opens the file, commits nothing over it in that
  session, and tells the person (standard D5). A KDM state stored
  before the page had a blob store reads as it was.
- **`lend`** (1.1) answers an http(s) URL; the kit gets it as the UI
  protocol's `document.lend` (`{ root: <url>/, folder: '' }`) and its engine
  reads `<url>/<path>` (paths the document names, relative to its folder,
  never above the root) with synchronous `HEAD` and ranged `GET` requests
  from its worker, on the kit's origin. The server answers CORS for the kit
  origin and serves `Range`; the kit origin's `connect-src` lists the URL's
  origin. Without `lend`, the kit is lent no files.
### `IdentityProvider`

Every member is optional.

| Member | Signature | Meaning |
| --- | --- | --- |
| `user` | `() => EmbedUser \| Promise<EmbedUser>` | The person, `{ id, name, avatar? }` (the architecture's `currentUser`): the author of their comments (`document.comments.me`, `name`) |
| `users` | optional (1.1), `(ids: string[]) => EmbedUser[] \| Promise<EmbedUser[]>` | Other people by id, for names and avatars of comment authors. Answers the ones it knows; each id is asked for once per editor |
| `permissions` | optional (1.1), `(fileId) => { mode } \| Promise<{ mode }>` | What the person may do with the file (`edit`, `comment`, or `view`), asked for each time the editor opens it; the stricter of it and the `permissions` option applies |

With an identity (or in `comment` mode) the kit is told who comments
(`document.comments`): `me` is `user().id`, `name` its name, `canComment`
false only in `view` mode. What they may do with others' comments follows
from the mode by one rule ([`KitCommon`](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/common.md) CM-C12): in
`edit` mode they delete any comment, in `comment` mode only their own.

### `EmbedEditor`

| Member | Meaning |
| --- | --- |
| `ready(): Promise<void>` | Resolves when the kit has rendered the document; rejects when it could not open it |
| `save(): Promise<{ saved: boolean; version: string \| null }>` | Saves as the kit's own Save does; `saved` is false when there was nothing to write |
| `on(event, listener): () => void` | Listens to an event (below); returns a function that stops listening |
| `setTheme(theme: EmbedTheme): void` | Changes the theme; a change made while the kit opens is sent once it has |
| `setLocale(locale: string): void` | Changes the language, likewise |
| `modelPort(): EmbedModelPort` | The document for the object model: `openDocument(editor)` of `@kition/sdk/script` calls it ([object-model.md](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/object-model.md)). Needs a kit that answers the object model (capability `model`), as the Kition kits do; no option turns it on |
| `document<Root>(kit, { origin? }?): Promise<ModelDocument<Root>>` | (1.1) `@kition/sdk/script`'s `openDocument` over `modelPort()` in one call, the object model bundled in this package (loaded on the first call). `kit` is the kit's typings (`noteKit` from `@kition/sdk/script/kits/note`, whose types give `Root`); typings of another kit are refused. Needs a kit that answers the object model, as `modelPort` does |
| `configure(ui: EmbedUi): void` | (1.1) Replaces the `ui` option; without `personal`, what the person chose stays |
| `places(): Promise<{ modes, places }>` | The places `ui.add` and `ui.layout` name, each `{ id, label, arrangeable, defaults, shown }`, and the display modes the kit draws (UI protocol `ui/places`). Rejects from a kit that does not list `ui-layout` |
| `mode: 'edit' \| 'comment' \| 'view'` | (1.1) What the person may do now: the stricter of the `permissions` option and `identity.permissions` |
| `commands.list(query?): Promise<EmbedCommand[]>` | The kit's commands, through its Kit AI bridge (`ai/commands`): `{ id, title, description?, enabled, schema? }` |
| `commands.run(id, params?, { save?, origin?, originLabel? }?)` | Runs one command (`ai/run`); resolves to `{ command, changed, result }`. With `save: true` the kit saves afterwards, and the answer has `saved`: `false` when the command ran but the save was refused (the editor's Save is denied, or the document is read-only) or did not keep all of the document (`storage.documentData` refused its data). The change is then in the open document: save again, never run the command again. Without `origin` the command is the agent's step. (1.8, EM31) With `origin: 'system'` it is the page's own change on the person's behalf (a sync feature writing into the open document), as Kit Process Protocol's `command.execute` with origin `system` on a closed one: no undo step in any history (neither the person's Undo nor the agent's takes it back), recorded under the KDM `system` origin with `originLabel`, the page's feature (`emailsync`: 1 to 64 letters, digits, `.`, `_`, `-`; `host` when absent). The page has no history of its own, so an `edit.undo` or `edit.redo` it runs so says whose step it takes: `{ scope: 'person' }` or `{ scope: 'agent' }`. The editor's status line says the app edited the document, and `changed` says `by: 'system'`. Rejects with the kit's error: `-32602` for a malformed `originLabel`, reason `unsupported` from a kit whose engine cannot keep a change out of its undo history (nothing changes), and reason `invalid-params` with `data.errors` (`[{ path, message, expected? }]`) when the kit's engine refused the parameters, the message its text alone |
| `kdmStateVersion(): Promise<Uint8Array \| null>` | The document's KDM state version (its KDM version's bytes), or `null` when the kit keeps no KDM state (an editor without `storage.documentData`). Equal versions are equal bytes and name one state |
| `check({ draft? }?): Promise<KitDiagnostic[]>` | The kit's diagnostics on the open document, or on the agent's draft with `draft: true` (`KitEmbed 1.2`, EM13; 1.3, EM16; A21), errors first; none from a kit that does not check |
| `draft` | (1.3) Reviewing the agent's draft: `state`, `compare`, `merge`, `discard` ([below](#drafts-and-agents-kitembed-13)) |
| `agentPort(options?): AgentPort` | (1.3) An MCP server over this editor for the page's agent ([below](#drafts-and-agents-kitembed-13)) |
| `comments.show(threads): void` | (1.7) With the `comments` option: the threads the kit marks, the whole list each time, `[{ id, anchor, resolved, count }]` (EM30); sent again to a kit opened again. Ignored by a kit without `comment-anchors` |
| `comments.locate(anchors): Promise<boolean[]>` | (1.7) Whether the kit finds each anchor now; all `false` from a kit without `comment-anchors` |
| `destroy(): void` | Closes the editor and its frame. Unsaved edits are dropped |

`commands` is the quick automation surface; the object model (`document`,
`modelPort`) and the agent port (`agentPort`, below) are the full ones.

### Events

| Event | Value | When |
| --- | --- | --- |
| `saved` | `{ version }` | The document was written to the storage |
| `changed` | `{ dirty, revision, title, by: 'person' \| 'agent' \| 'system', originLabel? }` | The document changed: an edit, an undo, a save. (1.8) `by: 'system'` is the page's own change (`commands.run` with `origin: 'system'`), with the `originLabel` it ran under. (1.9) Not emitted in view mode, where the document cannot change, nor when it would repeat the last one |
| `error` | `Error` | Something failed after the editor opened: the kit reopening |
| `conflict` | `EmbedConflictError` | A save was refused: the file changed elsewhere since the editor read it (the storage's `write` threw `EmbedConflictError`); nothing was overwritten |
| `notify` | `{ level: 'info' \| 'success' \| 'warning' \| 'error'; message; description? }` | A message the kit asks the page to show (UI protocol `host/notify`) |
| `newerKit` | `{ reads, newestAuthor }` | A newer version of the kit edited the document (UI protocol `document/schema`, `KitModel 1.0` M5a): the editor keeps working; tell the person and offer the newer kit |
| `comments` | `EmbedCommentThread[]` (1.1) | The document's comment threads, oldest first, whenever they change, and first when a listener is added: `{ id, anchor, resolved, comments: [{ id, author, name?, body, created?, mentions?, user? }] }` (`created` left out when the time is not known), `user` as `identity.users` names the author. (1.10) `mentions`, `[{ person, name, start, length }]`, are the people the comment's text mentions and where, in UTF-16 code units of `body` (`kdm.CommentMentions`), left out when it mentions nobody or the kit keeps none. Read from the kit's KDM state (the reserved `CommentThread` and `Comment` objects, `KitModel 1.0` M23), so heard only from an editor that keeps one (`storage.documentData`) of a kit that lists the `kdm-state` capability. Ids are in the command form: a thread is `thread:<id>` and a comment `comment:<id>`, the same strings as `comment.list`, the comments part and the comment commands' parameters, so the page replies with the ids it heard (PDF and Design, whose comment commands are their own, name their comments their own way in their commands) |
| `commentChanged` | `EmbedCommentChange` (1.10) | One change to the comment threads (EM34), `{ kind, threadId, commentId?, by?, mentions? }` (ids as `comments` gives them, `thread:…` and `comment:…`): `kind` is `created` (a new thread, with its first comment), `replied`, `edited` (a comment's text or mentions), `deleted` (a comment; without `commentId`, the whole thread), `resolved` or `reopened`; `by` is the comment's author for `created`, `replied` and `edited`; `mentions` the comment's, when it has any. Found by comparing the threads `comments` reads before and after, so heard from the same editors; a listener alone makes the embed read them. None for the threads as they are when a listener is added, nor for changes made while nobody listened |
| `draft` | `{ state: 'none' \| 'open' \| 'ready'; revision; version }` (1.1) | The agent's draft opened, changed, became ready, or closed (UI protocol `draft/changed`) |
| `action` | `{ id, place?, document: { path, dirty, revision } }` (1.1) | One of the page's own buttons (`ui.add`) was pressed, at `place` (UI protocol `ui/action`); not one that runs a command of the kit |
| `customize` | `{ hide?, layout?, mode? }` (1.1) | The person changed what they chose for themselves (with `ui.customize`) |
| `shortcut` | `{ key, code, meta, ctrl, shift, alt }` (1.6) | One of the page's `shortcuts` was pressed in the kit (UI protocol `host/shortcut`) |

A listener that throws is logged and does not stop the others.

### `KitionViewer.mount(element, options): Promise<EmbedViewer>` (1.9)

The short form of `mount` for pages that preview files (EM32): the file opens
read-only (`permissions: { mode: 'view' }`) without the kit's ribbon tabs
(`ui: { toolbar: 'none' }`), in the first of `kits` that opens its
extension. It rejects with `EmbedError` `unsupported-file` when none does.

| `EmbedViewerOptions` member | Type | Meaning |
| --- | --- | --- |
| `file` | `{ id, name }` | The document; `name` picks the kit |
| `kits` | `EmbedKitRoute[]` | The page's kit packages |
| `storage` | `EmbedViewerStorage`: `{ read, stamp }` | `read` and `stamp` as in `StorageProvider`; nothing is written |
| `identity` | `IdentityProvider`, optional | Who the person is (the principal of the agent's reads) |
| `locale`, `theme`, `timeoutMs` | optional | As in `EmbedOptions` |
| `display` | `EmbedDisplay`, optional | What the person may take out of the document (`permissions: { download, export, share, copy? }`, `export` covering Print and `copy` defaulting to allowed) and the watermark the shell draws (`watermark: { text }`) |

| `EmbedViewer` member | Meaning |
| --- | --- |
| `kit` | The `EmbedKitRoute` that opened the file |
| `mode` | Always `view` |
| `ready()`, `setTheme(theme)`, `setLocale(locale)`, `destroy()` | As the editor's |
| `on(event, listener)` | `error`, `notify`, `newerKit` |
| `check()` | The kit's diagnostics on the document |
| `agentPort({ principal?, label? })` | Serves the open document over MCP (EM18, EM32). The agent reads with `<prefix>_inspect`, `_query`, `_check` and the reading commands listed by `_commands`. It runs those with `_run` or a single-command `_batch`. Writes and undeclared commands answer `read-only`. |

There is no `save`, `draft`, `commands`, `document`, `modelPort` or
`configure`. To let a person edit, mount the file again with
`KitionEmbed.mount`.

### Errors

- **`EmbedError`** extends `Error`, with `code`:
  - `conflict`: see `EmbedConflictError`.
  - `unsupported-file` (1.9): no listed kit opens the file (`kits`,
    `KitionViewer.mount`).
- **`EmbedConflictError`** extends `EmbedError` (`code` `conflict`), with
  `fileId` and optional `currentVersion`. The page's `StorageProvider.write`
  throws it: `new EmbedConflictError(fileId, currentVersion?)`.

Other failures are plain `Error`s: from `ready()` before the document shows,
as `error` events after.

### Constants

| Name | Value |
| --- | --- |
| `FRAME_SANDBOX` | `allow-scripts allow-same-origin allow-forms allow-downloads allow-popups` |
| `FRAME_ALLOW` | `clipboard-read; clipboard-write; fullscreen; microphone` |
| `EMBED_VERSION` | `0.2.2027010117`, as hosts are told it |
| `EMBED_CAPABILITY_SETS` | `['KitModel 1.0', 'KitObjectModel 1.0', 'KitEmbed 1.3']`, sent to the kit as `capabilitySets` (what the kit relies on from its host) |

### Drafts and agents (`KitEmbed 1.3`)

Types used below: `KitDiagnostic` is a diagnostic of [A21](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/agent.md#5-verify)
(`{ code, severity, target, message, fix? }`); a draft comparison's `summary`
counts the objects of [A13](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/agent.md#6-recover) (`created`, `changed`, `deleted`,
`texts`); `JsonRpcMessage` is one JSON-RPC 2.0 message of MCP; `AgentTool` is
an MCP tool definition (`name`, `description`, `inputSchema`).

```ts
type EmbedKit = { id: string; url: string; entry?: string; schema?: object }   // schema: EM15

editor.check(options?: { draft?: boolean }): Promise<KitDiagnostic[]>         // EM16

editor.draft: {                                                                // EM17
  state(): Promise<DraftInfo>            // { state: 'none' | 'open' | 'ready', revision: number | null, version: string | null }
  compare(options?: { maxSize?: number }): Promise<{
    summary: { created; changed; moved; deleted; texts }, before: string | null, after: string | null }>
  merge(options?: { label?: string }): Promise<{ merged: boolean; summary }>
  discard(): Promise<DraftInfo>
}
// EmbedError codes: 'unsupported' (no drafts in this kit), 'read-only', 'no-draft'

editor.agentPort(options?: { draft?: boolean | 'only'; principal?: string; label?: string }): AgentPort  // EM18
// path: the open file's name (file.name); principal: defaults to identity.user().id (A11)
type AgentPort = {
  handle(message: JsonRpcMessage): Promise<JsonRpcMessage | null>   // initialize, ping, tools/list, tools/call
  tools(): Promise<AgentTool[]>
  close(): void
}

// EM19
relayAgentPort(port: AgentPort,
  transport: { next(): Promise<JsonRpcMessage | null>; reply(message: JsonRpcMessage): Promise<void> },
  signal?: AbortSignal): Promise<void>                              // @kition/sdk/embed, in the page
createAgentRelay(): {                                               // @kition/sdk/script/node, on the server
  request(message, options?: { timeoutMs?: number }): Promise<JsonRpcMessage>
  next(options?: { waitMs?: number; signal?: AbortSignal }): Promise<JsonRpcMessage | null>
  reply(message): Promise<void>
  connected(staleMs?: number): boolean
  close(): void
}
```

An agent port's tools are those of `kition-kits-mcp`, for the open document only, with the same
arguments, results (`content`, `structuredContent`, `isError`, image previews), and error codes
([`KitAgent 1.4`](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/agent.md) section 1); the prefix is the kit id without `kit.`.

## 3. Hosting kit packages

A kit package is the kit's editor and its engine (WebAssembly and its
JavaScript), the folder `<kit>-ui/`. The fonts and other files the kits bring
lie beside it in `resources/`, once for every kit hosted there; a package
without a `resources.lock.json` brings none, and needs no such folder.
`npx -y @kition/cli kit export note --out kition`
([command line](../../sdk/cli.md#kits-for-a-web-server-of-your-own)) writes
the package, and `resources/` when the kit brings files for it:

```text
kition/
  note-ui/
    index.html        the UI entry
    kit-ui.json       { kitId, version, commit, entry, protocol, brand? }
    kit.json          the kit's manifest (KHP K20), as in its repository but for
                      `model.schema`, which names model/schema.json here
    resources.lock.json  the files the kit may need from resources/: the path the
                      engine names each by, its SHA-256 and its size
    assets/           the editor's scripts, styles, and engine worker
    engine/           the engine: <module>.js and <module>_bg.wasm
    model/schema.json the KDM schema, for a kit that lists `model.schema` (K12)
    agent/            the kit's files for agents (K17):
      checks.json       the check catalogue; required at Agent-ready
      guide.md          the guide for models; required at Agent-ready complete
    LICENSE
    NOTICE
  resources/          the files the engines read when a document needs them (E9c),
    fonts/            a folder for each kind, each file named by its content:
                      <sha256>.ttf, ...
```

The npm package `@kition/<kit>` holds `<kit>-ui/` alone. Served without
`resources/`, the editor has no fonts but the few in its engine, and a file
whose text it must measure to open it is not opened.

The two files of `agent/` are the kit repository's own, unchanged; a kit
without them ships none, and a kit at Agent-ready or above MUST ship
`agent/checks.json` ([manifest](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/manifest.md) K17, which describes them).

Serve the exported folder as it is under one base URL on **an origin of its
own**, not the page's, and pass the URL of the kit's folder (for example
`https://kits.example.com/note-ui/`) as `kit.url`. The editor then reads
`https://kits.example.com/resources/`; `kit.resources` names another folder,
which belongs on that origin too, since the policy below lets the kit read no
other. `kit-ui.json` names the entry and the kit id to pass as `kit.id`. From
another origin a kit reads only what the page lends it (`storage.lend`).

A file in `resources/` is named by its content, so it never changes: serve the
folder with `Cache-Control: public, max-age=31536000, immutable`.

Compress what you serve, or have the CDN do it: an engine is 14 to 34 MB, a third
to two fifths of that with gzip, and it is most of what the first opening waits for. Many
servers compress HTML alone unless told otherwise, and leave out `.wasm` and `.ttf`.
For nginx, which knows no type for `.ttf`:

```nginx
types { font/ttf ttf; font/otf otf; }   # beside the types of mime.types
gzip on;
gzip_vary on;
gzip_types application/wasm text/javascript application/javascript text/css
           application/json image/svg+xml font/ttf font/otf;
```

Check it with `curl -sI -H 'Accept-Encoding: gzip' <url of the .wasm>`: the answer
has `Content-Encoding: gzip`.

Serve `.wasm` as `application/wasm`, and every file of the kit origin with a
content security policy that allows the kit's own scripts, workers, and
WebAssembly and nothing from other origins (UI-H3), and that lets only the
page frame it. The example's kit origin sends:

```text
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval';
  worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;
  font-src 'self' data: blob:; connect-src 'self' data: blob:; media-src 'self' data: blob:;
  object-src 'none'; base-uri 'self'; frame-ancestors https://app.example.com
X-Content-Type-Options: nosniff
Cross-Origin-Resource-Policy: cross-origin
```

`frame-ancestors` names the page's origin (or origins). Do not send
`X-Frame-Options: DENY` or `SAMEORIGIN` from the kit origin. A kit fetches
only from its own origin, so its frame needs no CORS; the example also sends
`Access-Control-Allow-Origin: *` only because its packages are public.

The page's own policy lets the kit origin into frames:

```text
Content-Security-Policy: default-src 'self'; script-src 'self';
  frame-src https://kits.example.com; object-src 'none'; base-uri 'self'
```

- `frame-src`: the kit origin.

## 4. Security model

- **The frame.** The kit runs in an `<iframe>` from the kit package's origin
  with `sandbox="allow-scripts allow-same-origin allow-forms allow-downloads
  allow-popups"` and `allow="clipboard-read; clipboard-write; fullscreen;
  microphone"`. `microphone` lets a kit that records ask for it: the browser
  asks the person before the first recording, naming the page, and shows that
  the microphone is on. A page that is itself in a frame needs it in that
  frame's `allow` too, and a page that sends `Permissions-Policy` has to
  leave it to the kit origin there.
  `allow-same-origin` gives the kit its own origin (its worker, its storage);
  that is safe only because that origin is not the page's. Never serve kit
  packages from the page's origin. `allow-forms` (1.1) lets the kit's forms
  submit (kit-editor's comment composer is one); without
  `allow-top-navigation` they can only reach the frame itself.
  With `download: false`, the embed removes `allow-downloads`. With `copy: false`,
  the frame policy sets `clipboard-write 'none'` (EM33).
  `KitEmbed 1.5` (EM4) drops `allow-downloads` and `allow-popups`, because
  kits never open windows or start downloads (UI-K8); this release still
  grants them, and the next one removes them.
- **The origin is pinned.** The Kit UI protocol's handshake answers only the
  frame's window and is posted to exactly the kit URL's origin, never `*`;
  after it, everything travels over a private `MessagePort`.
- **The storage stays in the page.** The storage provider and the
  identity stay in the page. The kit sees its document's
  bytes, its KDM state, and KDM state changes, and nothing else.
- **One document.** The kit cannot read, stamp, or overwrite any file but its
  document; its other writes only make new files, and only through
  `storage.create`.
- **No lost writes.** Every save carries the version the editor last saw;
  `EmbedConflictError` turns a write over a newer file into the kit's
  conflict flow.

## 5. Limits

- **The object model is the kit's.** `editor.document(kit)` and `modelPort()`
  work on an editor whose kit answers it (capability `model`); `commands` works
  on every editor.
- **Lent files cross origins.** The kit reads lent files from its own
  origin, so their server must answer CORS and the kit origin's CSP must list
  it (section 3).
