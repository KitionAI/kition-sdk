---
layer: standard
summary: Where a document's data lives: its file, its document data kept by the host's fileId, and the workspace's attachment store. Rules D1-D19.
read-when: You store anything for a document that its file does not hold, add a kind of document data, or write a host's store for it.
rules: D1-D19
checked-by: crates/kition-document-store/src/tests.rs; crates/kition-document-store/src/entry.rs; crates/kition-kdm/src/comments_part.rs; crates/kition-kit/src/comments.rs; crates/kition-package/src/tests.rs; packages/kit-editor/src/engine/unreadableKdmState.test.tsx; packages/embed/test/embed111.test.ts; crates/kition-kit-host/tests/template_instantiate.rs; crates/kition-headless/src/template_ready.rs
deeper: ../sdk/document-data.md, ../sdk/comments.md, kit-assets.md, ../platform/reference/ui-protocol.md#7-kdm-state-capability-kdm-state
---

# Document data: where a document's data lives

A document is three things: its file, its document data (one folder per file id, given by the
host), and the attachment store its workspace shares. This standard binds every kit and every
host. The principle: what the file's format can hold goes into the file, in the format's own way;
what it cannot hold is one named part of the document data, never a store of its own. The
explanation, the embedding API and examples are in the guides [Document data](../sdk/document-data.md)
and [Comments](../sdk/comments.md).

## Three places

| Place | What it holds | What wins |
| --- | --- | --- |
| **The file** | the document, and everything its format can hold | the file |
| **The document data** `.kition/data/<fileId>/` | what belongs to this one document and the file cannot hold: the KDM state, comments, checkpoints, drafts | each part says (below) |
| **The attachment store** `.kition/objects/sha256/` | attachment bytes, shared by the workspace, by SHA-256 ([kit-assets.md](kit-assets.md)) | the hash |

A person's view state (scroll position, zoom, open panels) is in none of them: the host keeps it
per person and per device.

## The workspace layout

```text
<workspace>/.kition/
  data/
    .gitignore               keeps the store out of the workspace's Git history
    index.json               workspace path -> fileId
    store.lock               the one writer of the parts below
    <fileId>/
      meta.json              the manifest: the kit, the state's hash and version, the bound file's path, SHA-256 and size
      state.bin              the KDM state, opaque bytes
      comments.json          the comments part (kition-comments/1), committed with state.bin
      blobs/<sha256>         the KDM state's blobs
      history.json           the checkpoints
      states/<sha256>        each checkpoint's snapshot, stored once
      drafts/                an agent's drafts not merged yet
  objects/
    sha256/<first two hex>/<hash>        attachment bytes
    sha256/<first two hex>/<hash>.json   { "mime", "size" }
```

`kition gateway`, `kition mcp` and `kition serve` write this layout with the SDK's
`kition-document-store` crate; Kition Desktop writes the same layout with its own implementation.
An embedding page keeps the KDM state and the comments part through `storage.documentData`
([embed](../platform/reference/embed.md)); checkpoints and drafts are kept by workspace hosts.

## The parts

| Part | What it is | Kind | When it is lost |
| --- | --- | --- | --- |
| `meta.json` | the file id's manifest and the bound file's content hash | identity | a file still at its indexed path keeps its `fileId`; a file moved outside Kition is no longer recognised by its content |
| `state.bin` | the KDM state: the model with its version, the kit's opaque bytes | working state, not a cache | the content is rebuilt from the file and `comments.json`; the change history starts again, and in a format that does not keep object ids in the file the ids change, so links to them and old checkpoints may no longer match |
| `comments.json` | the comments part: `comment.list`'s threads in the `kition-comments/1` envelope | `mirror` when the file holds comments; user data (`home`) when it cannot | `mirror`: written again at the next save. `home`: the comments are lost |
| `history.json`, `states/` | checkpoints: time, origin, label, version, snapshot | user data | the version history; the document itself is whole |
| `drafts/` | an agent's drafts not merged yet | user data | the drafts |

A comments part's `role` follows the file's format: `home` for the extensions a kit lists in
`kit.json` `collaboration.comments.home` (`.md`, `.html`, `.dxf`, `.svg`, ...), `mirror` for every
other file (`.docx`, `.xlsx`, `.pptx`, `.pdf`, `.psd`, a `.k*` file). A file exported as a finished
product (`.png`, `.mp4`, `.glb`) carries no comments.

## Rules

| # | Rule | Checked by |
| --- | --- | --- |
| D1 | **What the file can hold goes into the file, in the format's own standard.** The comments of `.docx`, `.xlsx`, `.pptx`, `.pdf` and `.psd` are that format's comment elements; a Kition format (`.k*`) writes the whole model into its `content.json` (`KitModel` M25). Anything extra goes only where the format allows extensions. | review: each kit's format round-trip tests (Slide's `office_comments`, Photo's and CAD's comments tests) |
| D2 | **No concept is forced into a format that has no place for it.** A `.md`, `.html` or `.dxf` file opened and saved without a change stays byte for byte; a save after a change writes only what the format holds: no document id, no comments, no hidden block or metadata. | review: each kit's round-trip tests (Note's Markdown file tests, HTML's KDM state tests) |
| D3 | **Data outside the file that belongs to one document is one part in that document's folder.** No folder by feature under `.kition/` (no `.kition/comments/`, no `.kition/history/`), no file beside the person's file, no store of a kit's own. | `crates/kition-document-store/src/tests.rs` (the replaced stores are removed); review of a kit's file commands for stores of its own |
| D4 | **Attachment bytes are only in the attachment store.** A workspace document and every part hold `kition-asset:<sha256>` ([kit-assets.md](kit-assets.md) R1-R5, `KitModel` M30). The one exception is a self-contained Kition container, which may carry a verified copy as top-level `assets/<hash>` entries ([kit-assets.md](kit-assets.md) K3). | `crates/kition-kdm/src/asset.rs` (reference shape); `crates/kition-kdm/src/schema.rs` and `crates/kition-kdm/src/conformance.rs` (blob values); `crates/kition-document-store/src/objects.rs`; review: each kit's saved-file tests |
| D5 | **The KDM state is working state, not the home of what a person wrote.** The comments part reads without `state.bin`. A stored state that does not read opens as none, is not overwritten for the rest of that session, and the person is told (D18; Kit UI protocol UI-R1). So does stored data the host answers in a form that does not check: a comments part that is not `kition-comments/1`, a KDM state whose bytes or stamp have the wrong type, or one that lacks a blob the blob store does not return. | `packages/kit-editor/src/engine/unreadableKdmState.test.tsx`; `packages/kit-editor/src/host.test.ts`; `packages/embed/test/embed11.test.ts` (a missing blob); `crates/kition-document-store/src/tests.rs`; `crates/kition-document-store/src/entry.rs` (comments kept without the state); review of `packages/kit-editor/src/editor.tsx` for the notice |
| D6 | **A part has the shape of the command that reads it.** `comments.json` is the `kition-comments/1` envelope `{ format, role, file: { sha256 }, threads }`, and its `threads` are `comment.list`'s threads. A package carries the same envelope; a list answer and a comment event wrap the same thread shape in envelopes of their own. | `crates/kition-kdm/src/comments_part.rs` |
| D7 | **A kit never touches these paths.** It reads and writes the parts through its host (`host/kdmStateRead`, `host/kdmStateWrite`, the comments part in the same commit, UI-R8) and attachments through `asset.put` and `asset.get`; the SDK writes the parts' content. The KDM state and the comments part are committed together, all or nothing, against the data version last read (an embedding page's `expected`, `kition gateway`'s `Kition-Expected-Data-Version`); on a conflict nothing is written and the person is told. | `crates/kition-document-store/src/entry.rs` (one commit); `packages/embed/test/handlers.test.ts` (the version check); `crates/kition-kits-http/tests/page_routes.rs` and `packages/gateway-page/test/page.test.ts` (the gateway's version check); `packages/kit-editor/src/engine/documentDataCommit.test.tsx` (a conflict on an edit-mode save); review of the Kit UI protocol (UI-R3, UI-R8) for the paths |
| D8 | **Every host keeps the same parts it offers.** A host that cannot keep a part turns off what depends on it, or, where the Kit UI protocol allows session-only use (a commenter's comments, UI-R7; an editor's comments on a file whose format holds none), tells the person the data lasts only this session; it never keeps the data somewhere else. An embedding page's `storage.documentData` carries the KDM state and the comments part. | `packages/embed/test/embed111.test.ts`; `packages/embed/test/handlers.test.ts`; `packages/kit-editor/src/useComments.test.tsx` (the session-only notice, for a commenter and for an editor of a format that holds no comments) |
| D9 | **Unpacked at home, packed when shared.** "Send a copy" packs the same parts: the file, the `home` comments part and the attachments, never the KDM state ([kit-assets.md](kit-assets.md) P1-P5). | `crates/kition-package/src/tests.rs` (the package codec); `crates/kition-kits/src/template_store.rs` (a package settled in a workspace); review of the host's Send a copy for what it packs, its name and the receiver's `fileId` |
| D10 | **A new kind of data outside the file is first added to this page as a part** (content, kind, what wins, what is lost without it), then built. | review: a pull request that adds a part changes this page's parts table in the same change |
| D11 | **This store holds user data.** For a file that holds no comments, the comments are only here; version history and drafts are only here. Clean-up, backup and sync never treat it as a cache. An ordinary save never overwrites or deletes a part it cannot read, and an editor never deletes a comments part it did not read; only deleting the document's data (its file was deleted, or the person chose to drop a damaged state) removes the whole folder, drafts included. | `crates/kition-document-store/src/tests.rs`; `crates/kition-document-store/src/entry.rs`; `packages/kit-editor/src/engine/documentDataCommit.test.tsx` (a part not read is not deleted) |
| D12 | **A template is a document, or a package of one.** A document in a format the kit instantiates (declared in its `kit.json`), or a package holding one, can be a template; Kition's own formats have no template extension. There is no template folder under `.kition/` and no template library in a kit: where templates are and who may use them is the host's. | `crates/kition-headless/src/template_ready.rs` (run by each kit's template tests); `packages/kit-editor/src/templates.test.ts`; review of the host for where templates are kept |
| D13 | **An instance is a new document; the template does not change.** A format that holds a KDM internal id gets a new one; the new document's `fileId` is given by its host (D17); a format that holds none (D2) gains nothing. The new document's data starts empty: no `state.bin`, `history.json` or `states/` of the template, and a package's `history/` is never read. | `crates/kition-kit-host/tests/template_instantiate.rs`; `crates/kition-headless/src/template_ready.rs` (run by each kit's template tests) |
| D14 | **Comments are dropped unless kept.** `template.instantiate`'s `comments` is `drop` (the default) or `keep`. `drop`: the file's comments are taken out and a package's `comments.json` is not read. `keep`: the file's comments stay, and a package's `home` comments part becomes the new document's comments part. | `crates/kition-package/src/tests.rs`; `crates/kition-kit/tests/template.rs`; `crates/kition-headless/src/template_ready.rs` |
| D15 | **Attachments are copied to the new document's store.** Each `kition-asset:` hash the new document refers to (found by scanning it after instantiation) is put into the store the new document lives in, unless that store holds it already. Media the file carries inside itself (the media parts of `.docx`, `.xlsx`, `.pptx`, `.pdf`, `.psd`; a Kition container's top-level `assets/<hash>`) travels with the file's bytes. | `crates/kition-package/src/tests.rs`; `crates/kition-cli/tests/template.rs`; `packages/kit-editor/src/templates.test.ts`; `crates/kition-headless/src/template_ready.rs` |
| D16 | **A missing attachment does not fail an instance.** A hash neither side holds, or one the store did not keep under that hash, is reported as an asset reference in the result's `assets.missing`, and the document is made; the editor tells the person how many are missing. | `crates/kition-package/src/tests.rs`; `packages/kit-editor/src/templates.test.ts`; review of `packages/kit-editor/src/useTemplates.tsx` for the notice |
| D17 | **The file's identity is the host's `fileId`.** Embedding: the integrator's file id; Kition Desktop, `kition gateway` and headless: the workspace index's id, kept on rename and move, new for a copy; Kition One: its server's. The document data is kept by `fileId`. The `docId` in a KDM state is an internal id only: never a file identity, never in a link, and written only into a `.k*` file (`KitModel` M7). | `crates/kition-document-store/src/tests.rs` (workspace ids, recognition, copies); `crates/kition-kdm/src/link.rs` (links); `packages/embed/test/embed111.test.ts` (embedding file ids); review of other hosts |
| D18 | **What is not kept is said.** When a host cannot read or store a document's data, the kit tells the person; a save never lets them believe comments or history were kept (Kit UI protocol UI-R2). | `packages/kit-editor/src/engine/kdmState.test.ts`; `packages/kit-editor/src/engine/unreadableKdmState.test.tsx`; `crates/kition-kits/src/document_data.rs` (a headless save's `warnings`, a held store included); review of `packages/kit-editor/src/editor.tsx` for the visible warning |
| D19 | **The comments part is reconciled on every open.** Its `file.sha256` is the SHA-256 of the file it was written with. On open the kit reconciles the part into the KDM state, also when the stored state did not read: a `home` part decides which threads and comments exist and what they say; for a `mirror` part the file decides, and the part only gives back what the file has no place for (the author's and the mentioned people's user ids, matched by comment id). A thread whose place is not found is kept and marked `orphaned`. | `crates/kition-kit/src/comments.rs`; `crates/kition-kdm/src/comments_part.rs` |

## Why

**D1-D3.** The file stays a standard file that other programs read without Kition. That holds only
if what the format cannot hold has one other place with clear rules; a folder per feature or a file
beside the person's file is a second place that a copy, a rename or a backup misses.

**D4-D6, D19.** The KDM state is a kit's opaque bytes and may stop reading after a kit update. A
comment that existed only inside it would be lost with it, so what a person wrote is kept as public
JSON in the shape `comment.list` reads, which a host can index without starting a kit. Treating an
unreadable state as "none" and saving over it is how comments disappear without notice. The file's
hash tells a part written for other bytes; reconciling on every open makes the part, not the
state, decide.

**D7-D9, D17.** A kit runs in a desktop app, a server, a browser page and headless. If it wrote
paths, each host would need its own copy of the logic; with parts read and written through the
host, every host keeps the same data and a document moves between them without conversion. One
commit against the version last read keeps two people commenting at once from overwriting each
other. The host owns identity because it already owns files, renames and permissions; an id
written into the file would be a second identity that copies duplicate and other programs drop.

**D10, D11, D18.** Data that is not registered as a part is not backed up, packed or moved with the
file. A store treated as a cache gets deleted to save space, taking the only copy of a `.md` file's
comments with it.

**D12-D16.** A template is not a new kind of data, so it reuses the file and the package. An
instance that kept the template's history, internal ids or reviewer notes would leak them into
every document made from it; one that pointed at the template's attachments would break when the
template changed.

## Examples

A `.md` file with comments. Wrong: the comments in the file, or in a folder by feature.

```text
notes.md                          <!-- kition:comments [...] -->   (D2: the bytes changed)
.kition/comments/notes.json                                         (D3: a store by feature)
```

Right: the file is unchanged, the comments are its document data's part.

```text
notes.md                                        the person's Markdown, byte for byte
.kition/data/index.json                         {"format":1,"entries":{"notes.md":"6f1c0000-0000-4000-8000-000000000000"}}
.kition/data/6f1c0000-.../comments.json         {"format":"kition-comments/1","role":"home","file":{"sha256":"..."},"threads":[...]}
```

A state that does not read (D5, D18). Wrong: open as new and save, replacing `state.bin` and the
comments in it. Right: open the file, reconcile the comments part (D19), write no KDM state for
the rest of the session, and tell the person their history is not shown and will not be
overwritten.

## Departures today

| Rule | Where | What it does instead |
| --- | --- | --- |
| D2 (CAD) | kition-cad `bindings/wasm/src/lib.rs` | Saving a `.dxf` writes it again with the DXF writer, which leaves out comment threads; only an agent's save of an unchanged drawing with no unsaved comments gives back the bytes as read. |
| D3 (Layout) | kition-layout `crates/engine/engine/src/cmd/file.rs`, `src/recovery.rs` | Outside a host, `file.recovery.save` writes unsaved documents to a recovery folder of the engine's own; a hosted session refuses it. |
| D6 (Vector) | kition-vector `kit.json`, `bindings/wasm/src/lib.rs` | Declares `.svg` comments `home`, and the SVG it saves for a drawing made as SVG also carries the drawing's `.kvector` package, threads and attachments included, in `<metadata>`. |
| D17 (Photo) | kition-photo `crates/engine/engine/src/kdm_bridge.rs` | Writes the KDM `docId` into PSD and PSB files in a private `kDId` block and reads it on open; a fork writes a new one. |

## Changes

| Date | Change |
| --- | --- |
| 2026-12-15 | The three places, the layout, the parts, D1-D11, the comments part, the hosts, the package. |
| 2026-12-18 | Document data by `fileId` under `.kition/data/` (D17); `state.bin` is working state; `drafts/`; D5 not overwritten when it does not read; D18; templates and instances (D12-D16). |
| 2026-12-20 | First version of this page. D19 (reconciling the comments part) is a new id for a rule the source stated without one; D7 states the version-checked commit, D8 session-only use, D11 deleting a document's data. |
| 2026-12-20 | D5 covers stored data that does not check; D7 names the gateway's version check; D11 says an editor never deletes a part it did not read; D8 covers an editor's comments on a file whose format holds none; D8 and D18 name their tests. |
