---
layer: standard
summary: Where a document's data lives: its file, its document data kept by the host's fileId, and the workspace's attachment store. Rules D1-D21.
read-when: You store anything for a document that its file does not hold, add a kind of document data, or write a host's store for it.
rules: D1-D21
checked-by: crates/kition-document-store/src/tests.rs; crates/kition-document-store/src/entry.rs; crates/kition-document-store/src/originals.rs; crates/kition-kits-http/tests/files.rs; crates/kition-kits-http/tests/page_routes.rs; crates/kition-kits/tests/document_data.rs; crates/kition-kits/tests/drafts.rs; crates/kition-kits/tests/password.rs; crates/kition-headless/src/password_tests.rs; packages/kit-editor/src/filePassword.test.tsx; packages/kit-ui-protocol/src/index.test.ts; packages/kit-editor/src/engine/documentDataCommit.test.tsx; crates/kition-kdm/src/comments_part.rs; crates/kition-kit/src/comments.rs; crates/kition-package/src/tests.rs; packages/kit-editor/src/engine/unreadableKdmState.test.tsx; packages/embed/test/embed111.test.ts; crates/kition-kit-host/tests/template_instantiate.rs; crates/kition-headless/src/template_ready.rs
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
| **The document data** `.kition/data/<fileId>/` | what belongs to this one document and the file cannot hold: the KDM state, comments, checkpoints, drafts, the file as it was before Kition | each part says (below) |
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
    commit.lock              held by the system lock while one process commits
    <fileId>.generation      the last commit generation given to this file id (kept when the entry is deleted)
    <fileId>/
      meta.json              the manifest: the kit, the state's hash and version, the commit's generation, the bound file's path, SHA-256 and size
      state.bin              the KDM state, opaque bytes
      comments.json          the comments part (kition-comments/1), committed with state.bin
      blobs/<sha256>         the KDM state's blobs
      history.json           the checkpoints
      states/<sha256>        each checkpoint's snapshot, stored once
      drafts/                an agent's drafts not merged yet
      originals.json         the file as Kition last wrote it, and the files kept from before it wrote over them
      originals/<sha256>     their bytes
  objects/
    sha256/<first two hex>/<hash>        attachment bytes
    sha256/<first two hex>/<hash>.json   { "mime", "size" }
```

`kition gateway`, `kition mcp`, `kition serve` and Kition Desktop write this layout with the SDK's
`kition-document-store` crate. Opening a workspace's writer lock moves the data an older Kition kept
in `.kition/docs/` here first; while it cannot be moved nothing is written, and the host says why.
One process moves at a time (`.kition/move.lock`). Where both folders had a document, the older copy
stays in `.kition/docs/` and is not taken again unless an older Kition changes it.
An embedding page keeps the KDM state and the comments part through `storage.documentData`
([embed](../platform/reference/embed.md)); checkpoints and drafts are kept by workspace hosts.

## The parts

| Part | What it is | Kind | When it is lost |
| --- | --- | --- | --- |
| `meta.json` | the file id's manifest and the bound file's content hash | identity | a file still at its indexed path keeps its `fileId`; a file moved outside Kition is no longer recognised by its content |
| `state.bin` | the KDM state: the model with its version, the kit's opaque bytes | working state, not a cache | the content is rebuilt from the file and `comments.json`; the change history starts again, and in a format that does not keep object ids in the file the ids change, so links to them and old checkpoints may no longer match |
| `comments.json` | the comments part: `comment.list`'s threads in the `kition-comments/1` envelope | `mirror` when the file holds comments; user data (`home`) when it cannot | `mirror`: written again at the next save. `home`: the comments are lost |
| `history.json`, `states/` | checkpoints: time, origin, label, version, snapshot | user data | the version history; the document itself is whole |
| `drafts/` | an agent's drafts not merged yet; a draft that is a copy of a file that cannot hold comments keeps them beside the copy | user data | the drafts |
| `originals.json`, `originals/` | the person's file as it was before Kition first wrote over it, and before it wrote over another program's later change: SHA-256, size, name, time, bytes; and the hash, size and stamp of the file Kition last wrote (D20) | user data | what a kit could not read of the file and did not write back; the document itself is whole |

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
| D5 | **The KDM state is working state, not the home of what a person wrote.** The comments part reads without `state.bin`. A stored state that does not read opens as none, is not overwritten for the rest of that session, and the person is told (D18; Kit UI protocol UI-R1); a comments part that checks on its own is still reconciled (D19). One check decides what was read, on every path that reads the data (`checkStoredDocumentData`: the editor's open, its read again after a data conflict, the embed, the gateway page): nothing stored, a comments part that checks, or a complete KDM state with no part or one that checks. Anything else is stored data that cannot be read: a comments part that is not `kition-comments/1`, a KDM state without its bytes or stamp, one whose blob section does not decode or that lacks a blob the blob store does not give, a frame or length that does not fit. A snapshot the engine cannot open and a part it cannot reconcile count as not read. A host writes before any read only where it confirms nothing is stored, and after a read that failed it writes nothing. | `packages/kit-ui-protocol/src/index.test.ts` (`checkStoredDocumentData`); `packages/kit-editor/src/engine/unreadableKdmState.test.tsx`; `packages/kit-editor/src/engine/documentDataCommit.test.tsx`; `packages/kit-editor/src/host.test.ts`; `packages/embed/test/embed11.test.ts` (a missing blob); `packages/embed/test/handlers.test.ts`; `packages/gateway-page/test/page.test.ts`; `crates/kition-kits-http/tests/page_routes.rs` (`an_unreadable_state_still_answers_its_comments_part`); `crates/kition-kits/tests/document_data.rs` (`a_failure_to_read_holds_writes_for_its_session_only`); `crates/kition-document-store/src/tests.rs`; `crates/kition-document-store/src/entry.rs` (comments kept without the state); review of `packages/kit-editor/src/editor.tsx` for the notice |
| D6 | **A part has the shape of the command that reads it.** `comments.json` is the `kition-comments/1` envelope `{ format, role, file: { sha256 }, threads }`, and its `threads` are `comment.list`'s threads. A package carries the same envelope; a list answer and a comment event wrap the same thread shape in envelopes of their own. | `crates/kition-kdm/src/comments_part.rs` |
| D7 | **A kit never touches these paths.** It reads and writes the parts through its host (`host/kdmStateRead`, `host/kdmStateWrite`, the comments part in the same commit, UI-R8) and attachments through `asset.put` and `asset.get`; the SDK writes the parts' content. The KDM state and the comments part are committed together, all or nothing, against the data version last read (an embedding page's `expected`, `kition gateway`'s `Kition-Expected-Data-Version`); on a conflict nothing is written and the person is told. In a workspace store every commit of a file id's data (its state, its comments part, by any writer) has a new commit generation, which a read answers with the data; a writer (an editor through `kition gateway`, a headless save, a draft's merge) names the generation it read, and the store compares and writes in one critical section. What a read answers is of one commit: the content, the comments and the generation of the same one, also while another process commits. A generation is never given again, also after the entry is deleted. An editor session commits only after it read the data and took it in, and not while a data conflict stands. | `crates/kition-document-store/src/entry.rs` (one commit); `crates/kition-document-store/src/tests.rs` (`every_commit_has_a_new_generation`, `concurrent_writers_never_both_commit_over_one_generation`, `a_deleted_entry_never_gives_a_generation_again`, `independent_stores_of_one_workspace_share_the_critical_section`, `a_read_never_mixes_two_commits_of_another_process`); `packages/embed/test/handlers.test.ts` (the version check); `crates/kition-kits-http/tests/page_routes.rs` (`concurrent_writers_over_one_data_version_commit_once`) and `packages/gateway-page/test/page.test.ts` (the gateway's version check); `crates/kition-kits/tests/document_data.rs` (headless saves); `crates/kition-kits/tests/drafts.rs` (`a_merge_does_not_replace_comments_committed_since_the_draft_forked`); `packages/kit-editor/src/engine/documentDataCommit.test.tsx` (a conflict on an edit-mode save; one permission to commit; only the latest opening changes it: `a superseded reload that finishes late changes nothing: the reload that completed commits`, `a superseded reload whose host read answers late does not move the version a commit goes over`); review of the Kit UI protocol (UI-R3, UI-R8) for the paths |
| D8 | **Every host keeps the same parts it offers.** A host that cannot keep a part turns off what depends on it, or, where the Kit UI protocol allows session-only use (a commenter's comments, UI-R7; an editor's comments on a file whose format holds none), tells the person the data lasts only this session; it never keeps the data somewhere else. An embedding page's `storage.documentData` carries the KDM state and the comments part. An attachment is inserted only through a host that both keeps its bytes and gives them back (`asset.put` and `asset.get`); reading one needs `asset.get`. | `packages/embed/test/embed111.test.ts`; `packages/embed/test/handlers.test.ts`; `packages/kit-editor/src/useComments.test.tsx` (the session-only notice, for a commenter and for an editor of a format that holds no comments); `packages/kit-editor/src/assets.test.ts` (no insert through `asset.put` alone) |
| D9 | **Unpacked at home, packed when shared.** "Send a copy" packs the same parts: the file, the `home` comments part and the attachments, never the KDM state ([kit-assets.md](kit-assets.md) P1-P5). | `crates/kition-package/src/tests.rs` (the package codec); `crates/kition-kits/src/template_store.rs` (a package settled in a workspace); review of the host's Send a copy for what it packs, its name and the receiver's `fileId` |
| D10 | **A new kind of data outside the file is first added to this page as a part** (content, kind, what wins, what is lost without it), then built. | review: a pull request that adds a part changes this page's parts table in the same change |
| D11 | **This store holds user data.** For a file that holds no comments, the comments are only here; version history and drafts are only here. Clean-up, backup and sync never treat it as a cache. An ordinary save never overwrites or deletes a part it cannot read, and an editor never replaces or deletes a comments part it did not read and take in; a headless save writes only over the data its document read, and a draft whose fork did not read the data writes no comments over it. Only deleting the document's data (its file was deleted, or the person chose to drop a damaged state) removes the whole folder, drafts included. | `crates/kition-document-store/src/tests.rs`; `crates/kition-document-store/src/entry.rs`; `packages/kit-editor/src/engine/documentDataCommit.test.tsx` (a part not read, or not taken in, is not replaced or deleted); `crates/kition-kits/tests/document_data.rs`; `crates/kition-kits/tests/drafts.rs` (`a_draft_that_did_not_read_the_data_never_writes_over_it`) |
| D12 | **A template is a document, or a package of one.** A document in a format the kit instantiates (declared in its `kit.json`), or a package holding one, can be a template; Kition's own formats have no template extension. There is no template folder under `.kition/` and no template library in a kit: where templates are and who may use them is the host's. | `crates/kition-headless/src/template_ready.rs` (run by each kit's template tests); `packages/kit-editor/src/templates.test.ts`; review of the host for where templates are kept |
| D13 | **An instance is a new document; the template does not change.** A format that holds a KDM internal id gets a new one; the new document's `fileId` is given by its host (D17); a format that holds none (D2) gains nothing. The new document's data starts empty: no `state.bin`, `history.json` or `states/` of the template, and a package's `history/` is never read. | `crates/kition-kit-host/tests/template_instantiate.rs`; `crates/kition-headless/src/template_ready.rs` (run by each kit's template tests) |
| D14 | **Comments are dropped unless kept.** `template.instantiate`'s `comments` is `drop` (the default) or `keep`. `drop`: the file's comments are taken out and a package's `comments.json` is not read. `keep`: the file's comments stay, and a package's `home` comments part becomes the new document's comments part. | `crates/kition-package/src/tests.rs`; `crates/kition-kit/tests/template.rs`; `crates/kition-headless/src/template_ready.rs` |
| D15 | **Attachments are copied to the new document's store.** Each `kition-asset:` hash the new document refers to (found by scanning it after instantiation) is put into the store the new document lives in, unless that store holds it already. Media the file carries inside itself (the media parts of `.docx`, `.xlsx`, `.pptx`, `.pdf`, `.psd`; a Kition container's top-level `assets/<hash>`) travels with the file's bytes. | `crates/kition-package/src/tests.rs`; `crates/kition-cli/tests/template.rs`; `packages/kit-editor/src/templates.test.ts`; `crates/kition-headless/src/template_ready.rs` |
| D16 | **A missing attachment does not fail an instance.** A hash neither side holds, or one the store did not keep under that hash, is reported as an asset reference in the result's `assets.missing`, and the document is made; the editor tells the person how many are missing. | `crates/kition-package/src/tests.rs`; `packages/kit-editor/src/templates.test.ts`; review of `packages/kit-editor/src/useTemplates.tsx` for the notice |
| D17 | **The file's identity is the host's `fileId`.** Embedding: the integrator's file id; Kition Desktop, `kition gateway` and headless: the workspace index's id, kept on rename and move, new for a copy; Kition One: its server's. The document data is kept by `fileId`. The `docId` in a KDM state is an internal id only: never a file identity, never in a link, and written only into a `.k*` file (`KitModel` M7). | `crates/kition-document-store/src/tests.rs` (workspace ids, recognition, copies); `crates/kition-kdm/src/link.rs` (links); `packages/embed/test/embed111.test.ts` (embedding file ids); review of other hosts |
| D18 | **What is not kept is said.** When a host cannot read or store a document's data, the kit tells the person; a save never lets them believe comments or history were kept (Kit UI protocol UI-R2). A headless save that kept nothing (another writer committed since its document read, the store failed or is held) says why in `warnings`. A draft merge whose comments were not kept merges the file, keeps the draft and says so (`draftKept`, `warnings`); a draft that could not be removed is reported. A step after a commit that failed (a checkpoint not recorded, an unused blob not removed) does not undo the commit: the write is answered as done, and the document and its comments are kept. A checkpoint that was not recorded is answered as none; its name and note are not kept, so the person can save the version again. The host logs the rest. A data conflict is told once: by the kit's editor when it lists the `data-conflict` capability, otherwise by the host. | `packages/kit-editor/src/engine/kdmState.test.ts`; `packages/kit-editor/src/engine/unreadableKdmState.test.tsx`; `crates/kition-kits/src/document_data.rs` (a headless save's `warnings`, a held store included); `crates/kition-kits/tests/drafts.rs` (`a_merge_whose_comments_were_not_kept_keeps_the_draft`, `a_removal_that_failed_is_reported`); `packages/gateway-page/test/review.test.ts`; `packages/gateway-page/test/editor.test.ts` (the page's conflict notice); review of `packages/kit-editor/src/editor.tsx` for the visible warning |
| D19 | **The comments part is reconciled on every open.** Its `file.sha256` is the SHA-256 of the file it was written with. On open the kit reconciles the part into the KDM state, also when the stored state did not read (a host's read that fails as `unreadable` still gives a part that checks on its own); a headless document reused open with unsaved work is not reconciled again. A `home` part decides which threads and comments exist and what they say; for a `mirror` part the file decides, and the part only gives back what the file has no place for (the author's and the mentioned people's user ids, matched by comment id; for a `.psd`, whose note holds one text at a point, also the layers, area, quote and label of the anchor, `resolved` and the replies apart, of each thread whose note still says what the part says). A thread whose place is not found is kept and marked `orphaned`. | `crates/kition-kit/src/comments.rs`; `crates/kition-kdm/src/comments_part.rs`; `packages/kit-editor/src/engine/documentDataCommit.test.tsx` (the part a failed read gives); `crates/kition-kits-http/tests/page_routes.rs` (`an_io_error_reading_the_state_still_answers_its_comments_part`); `crates/kition-kits/tests/document_data.rs` (`an_open_that_reuses_a_document_with_unsaved_comments_does_not_reconcile_over_them`) |
| D20 | **A person's file is kept as it was before Kition writes over it.** A kit writes a file again as its model holds it, and an editor saves by itself. So a workspace host that replaces a file (an editor's save, a headless save, a draft's merge) first keeps the one that is there, unless Kition wrote it: the first one of a document and the two newest. A file made here has none until another program changes it. A save goes on when the file cannot be kept, and the host's log says so: a save that is refused loses the newer work. The save that gives a file its password keeps none (D21). No kit reads an original and no package carries one; the host offers it to the person as a copy, never over the document. | `crates/kition-document-store/src/originals.rs`; `crates/kition-kits-http/tests/files.rs` (an editor's save); `crates/kition-kits/tests/headless_runs.rs` (`the_file_an_agent_first_saves_over_is_kept`); review of a host that saves a file of no workspace |
| D21 | **Nothing that holds an encrypted document's content is kept beside it.** A document whose file opens only with a password ([engine contract](../platform/kits/engine.md) E25) has no document data and no new attachments: they are not encrypted, and anybody who has the folder reads them. The host and the editor read none into it and write none, whoever edits it: no KDM state, comments part, checkpoint or draft, and the save that gives the file its password keeps no copy of it as it was (D20); nor is it edited live. The engine is asked as each of them is read or written, and a document whose engine does not answer counts as encrypted. Comments of an encrypted document go into no document that opens without a password, and a draft of one that does takes no password. What the format holds, its comments with it, is in the file, encrypted. The password is in the memory of the kit and of the program that opened the file, and in no part, log or message to another. What was kept while anybody opened the file is left as it is, unread, since only the person's choice deletes it (D11). | `packages/kit-editor/src/filePassword.test.tsx` (the editor); `crates/kition-kits/tests/password.rs` (headless saves, comments, drafts); `crates/kition-headless/src/password_tests.rs`; review of a kit whose format can be encrypted |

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

**D20.** A format holds more than any program that reads it knows. Checkpoints begin with the kit's
own state, after the first save, so what the kit did not read is in none of them.

**D21.** A person who gives a file a password expects that nobody reads it without one. Encrypting
the parts too would need the password wherever they are read: a history that opens without the
document, a merge of two people's comments, a clean-up. So the file alone holds the document, and
what needs the parts is not there: version history, an agent's draft, live editing, comments the
format cannot hold, a commenter's comments, and the ids of objects across openings.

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
| D2 (CAD) | kition-cad `bindings/wasm/src/lib.rs` | Saving a `.dxf` writes it again with the DXF writer, which leaves out comment threads; an agent's save of a drawing of which only the comments changed, or nothing, gives back the bytes as read. |
| D3 (Layout) | kition-layout `crates/engine/engine/src/cmd/file.rs`, `src/recovery.rs` | Outside a host, `file.recovery.save` writes unsaved documents to a recovery folder of the engine's own; a hosted session refuses it. |
| D6 (Vector) | kition-vector `kit.json`, `bindings/wasm/src/lib.rs` | Declares `.svg` comments `home`, and the SVG it saves for a drawing made as SVG also carries the drawing's `.kvector` package, threads and attachments included, in `<metadata>`. |
| D7 (kition-sdk) | `crates/kition-document-store/src/lock.rs` | Two computers sharing a workspace by file sync have `store.lock` alone, which arrives late: `commit.lock` excludes the processes of one computer only, and so does nothing on a file system without locks. |
| D7 (kition-sdk) | `crates/kition-kits/src/drafts.rs` (`merge`) | A draft merge writes the file and commits the draft's comments as two steps. Within one process nothing runs between them, and it looks for newer comments once more just before it writes the file; comments another process commits after that are found only once the file is written, and the merge then keeps the draft and says so in `warnings`. |
| D17 (Photo) | kition-photo `crates/engine/engine/src/kdm_bridge.rs` | Writes the KDM `docId` into PSD and PSB files in a private `kDId` block and reads it on open; a fork writes a new one. |

## Changes

| Date | Change |
| --- | --- |
| 2026-12-15 | The three places, the layout, the parts, D1-D11, the comments part, the hosts, the package. |
| 2026-12-18 | Document data by `fileId` under `.kition/data/` (D17); `state.bin` is working state; `drafts/`; D5 not overwritten when it does not read; D18; templates and instances (D12-D16). |
| 2026-12-20 | First version of this page. D19 (reconciling the comments part) is a new id for a rule the source stated without one; D7 states the version-checked commit, D8 session-only use, D11 deleting a document's data. |
| 2026-12-20 | D5 covers stored data that does not check; D7 names the gateway's version check; D11 says an editor never deletes a part it did not read; D8 covers an editor's comments on a file whose format holds none; D8 and D18 name their tests. |
| 2026-12-20 | D5 names the one check of what was read and the writes allowed before a read; D7 the store's commit generation and the editor's one permission to commit; D8 attachments need `asset.put` and `asset.get`; D11 headless saves and drafts that did not read the data; D18 a merge that keeps its draft and the conflict told once; D19 the part a failed read gives. Departures: no exclusion across processes after a lock takeover, draft merges, deleting an entry, write warnings on the gateway. |
| 2026-12-21 | D7: commits of one computer's processes exclude each other (`commit.lock`), a writer that was taken over writes nothing, and deleting names a generation. Two departures removed. |
| 2026-12-21 | D7: a draft merge or discard is one of the document's calls, and a merge looks for newer comments again before it writes the file; the departure names what is left. |
| 2026-12-21 | D7: a write over data that was read is refused when its file is another document since; a short lock is never taken from a process that still runs. The layout: Kition Desktop writes it with the SDK's crate, and an older `.kition/docs/` is moved when the writer lock is opened. |
| 2026-12-21 | `drafts/`: a draft that is a copy of its file keeps its comments beside the copy, so they outlive the kit that held them. |
| 2026-12-21 | `drafts/`: a draft is stored only over the one its session read. One another session stored since is left as it is, and the edit that would have replaced it is refused as a conflict. |
| 2026-12-21 | D18 says what is answered when a step after the commit fails: the write is done, and the host logs the rest. That was a departure. |
| 2026-12-22 | D18: a checkpoint that was not recorded loses its name and note, which the page did not say. The layout: an older `.kition/docs/` is also moved before a process without the writer lock first reads it. |
| 2026-12-22 | D7: a read's content and generation are of one commit while another process commits. |
| 2026-12-22 | The layout: one process moves an older `.kition/docs/` at a time, and what a move left there is not taken again. D17: a host gives a copy or an instance of a template its id when it makes it. |
| 2026-12-23 | D19: what the comments part gives back to a thread of a `.psd`. The CAD departure of D2 is narrower: a drawing of which only the comments changed keeps its bytes. |
| 2026-12-25 | D20 and the part `originals.json`, `originals/`: the person's file as it was before Kition wrote over it. |
| 2026-12-26 | D21: nothing is kept beside a file that opens only with a password, the file as it was before that save (D20) included. |
