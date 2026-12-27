---
layer: architecture
summary: One document through the layers: open, a person's edit, save, an agent's draft, close; the message of each step and what a failure tells whom.
read-when: You change how a kit or a host opens, edits, saves, drafts or closes a document, or you trace a failure to the step and the layer it came from.
deeper: layers.md, ../sdk/architecture.md#opening-editing-and-saving-a-document, ../sdk/kdm.md, ../sdk/document-data.md, ../platform/reference/ui-protocol.md, ../platform/reference/kit-process-protocol.md
---

# A document from open to save

This page follows one document through the [layers](layers.md): opened, edited by a person,
saved, changed by an agent in a draft, and closed. Each step names the layer that does it, the
message that carries it, and what happens when it fails. Two paths run side by side: an editor in a
page (the Kit UI protocol, `packages/kit-ui-protocol/src/index.ts`) and a kit's executable started
by `kition` (the Kit Process Protocol, `crates/kition-kit-process-protocol/src/methods.rs`). The
integrator's view of the same path is [integration architecture](../sdk/architecture.md#opening-editing-and-saving-a-document);
the data rules are [document data](../standards/document-data.md).

```text
person ─ editor iframe ──Kit UI protocol──► host page ─► storage / documentData (by fileId)
                │ worker: engine (WebAssembly) ─ KitSession ─ KdmState
program/agent ─ kition ──Kit Process Protocol──► kition-<kit> executable ─ KitSession ─ KdmState
                │ storage.* by handle ─► workspace file;  .kition/data/<fileId>/ by kition-kits
```

## Open

**In a page.** The host page starts the editor's iframe and sends `ui/initialize` with the
document's path, bytes and version; the editor's first `host/read` of that path uses those bytes
(`packages/kit-editor/src/host.ts`). `useKitDocument` (`packages/kit-editor/src/engine/useKitDocument.ts`)
then asks for the stored data with `host/kdmStateRead`, but only when both the host and the kit
list the capability `kdm-state`. The answer is a KDM state with its comments part, the comments
part alone, or `null`; `checkStoredDocumentData` (`packages/kit-ui-protocol`) decides on every path
whether it is one of these, and anything else is data that cannot be read. `useKitDocument` gives
the session its one permission to commit document data (`none`, `reading`, `consumed`,
`conflict`): only a read whose data the engine took in makes it `consumed`, and the session
commits only then. Only the latest opening of the document (an open, a reload, a read again after a
conflict) changes that permission, and the host is read in the order asked: a reload superseded
meanwhile that finishes late changes neither the permission nor the data version a commit goes
over. `KitEngine.open` starts the engine in a Web Worker and opens the file with
what was stored:

1. **The file first.** The file is the record of the content.
2. **The stored KDM state.** If its `fileStamp` is the file's version, the engine opens the state.
   If the file changed outside the editor, the engine takes the file in as one `import` change
   keyed by object id (`kition_kit::session::state::take_file`), so objects keep their ids.
3. **The comments part**, once per open, whether or not a state opened: a `home` part's threads
   win, for a `mirror` the file's do ([KDM](../sdk/kdm.md#what-the-host-keeps-beside-the-file)).

In an embedding page the host is `@kition/sdk/embed`: `ui/initialize` carries what `storage.read`
answered, and `host/kdmStateRead` is answered from `storage.documentData` by the page's `file.id`.
In `kition gateway` it is `GET /api/v1/kits/kdm-state` on the workspace's `.kition/data/<fileId>/`,
which answers the store's commit generation as `Kition-Data-Version`.

**Headless.** `kition-kits`' manager (`crates/kition-kits/src/manager.rs`) starts the kit's
executable on first use, mints a file handle and sends `file.open`. The kit reads the bytes with
`storage.read` on that handle and builds a fresh document's KDM state from the file; a `file.open`
of a file the kit already holds answers that document when it has unsaved edits or the file did
not change (`kition-headless`, `open`). After a fresh open (or one whose document the kit
replaced) `document_data::bring_in` (`crates/kition-kits/src/document_data.rs`) reads what is stored
with its generation and brings the comments part into the document with `model.reconcileComments`,
so a `.md` file's threads are there for the agent to read; the record of what it read belongs to
the document's session (`Held`). A part it cannot bring in is held, and not written over, for the
session. An open that reuses a document with unsaved work does not reconcile again; a clean reused
document follows stored data that moved on.

**What can go wrong.**

| Failure | Where | What happens, who is told |
| --- | --- | --- |
| `host/kdmStateRead` throws, the snapshot does not open, or the comments part cannot be brought in (no `reconcileComments`, or it failed) | editor | The file opens all the same. The editor sets `dataProblem` to `unreadable`, tells the person that the document's comments and history are not shown, and writes no KDM state over the stored one for the rest of the session ([when the data does not read](../sdk/document-data.md#when-the-data-does-not-read)) |
| An answer the editor cannot use (a comments part that is not `kition-comments/1`, a KDM state that is not complete, a frame or length that does not fit, a KDM state with a blob the embed's blob store lacks) | editor | `host/kdmStateRead` fails (`-32000`, `unreadable`, with `data.comments` when the part checks on its own), so the same as above, and that part is still reconciled; the editor never commits `comments: null` for a part it did not read and take in ([when the data does not read](../sdk/document-data.md#when-the-data-does-not-read)) |
| `kition gateway`'s store entry does not read | gateway | When its comments part reads: `200`, the part alone, `Kition-Kdm-State: unreadable`; the editor reconciles it and writes nothing. When nothing reads: `500 unreadable`; the editor opens the file without the stored comments and writes nothing over them |
| The stored entry does not read on a workspace | `kition mcp`, `kition serve` | The comments part is still read and brought in; nothing is written over the entry in that session |
| The file does not open in the engine | kit | `file.open` answers a Kit Process Protocol error ([errors](../platform/reference/kit-process-protocol.md#10-errors)); in a page `useKitDocument` reports it as its `failure` and opens no document |

## An edit by a person

1. **A key, a menu or a pointer tool** in the editor becomes a command id with parameters, the
   same id an agent or a script would run ([map invariant 2](README.md#what-holds-everywhere)).
2. **The command** goes to the worker (`KitEngine.execute`, `packages/kit-editor/src/engine/kitEngine.ts`)
   with the person's origin, and the engine runs `KitDocument::execute`.
3. **The transaction.** Under engine contract 2, `KitSession::execute`
   (`crates/kition-kit/src/session/mod.rs`) runs one `KdmState::transact` with that origin; a kit
   whose bridge changes its view first records the difference as that transaction instead (E12,
   Slide). Every operation is checked first; if one fails, nothing changes and the command answers
   an error.
4. **The change.** The applied transaction is one change on the document's line, with its origin
   and the inverse data undo needs. It is one undo step in the person's scope: the person's Undo
   (`KitSession::undo_in` with the person's `UndoScope`) takes back their own last step, never an
   agent's ([undo per author](../sdk/kdm.md#undo-per-author)).
5. **The repaint.** `KitModel::apply` patches the engine's view from the objects that changed and
   answers the damaged area. `useKitDocument` moves its change `revision` and the canvas repaints
   that area. The editor tells the host with the notification `document/changed` (dirty, revision,
   undo state); an embedding page hears its `changed` event.

**What can go wrong.** A command whose parameters are wrong, or that the engine refuses, answers an
error and leaves the document as it was. A read-only session refuses edits in the engine, except
the comment commands a commenter may run. While the tab is active the editor checks the file's
version every two seconds (`host/stamp`) and on the host's `document/fileChanged`: a document with
no unsaved edits follows the new file; one with edits raises `conflict`, and the person chooses.

## Save

**In a page.** The person's Save, the editor's autosave, or the host's `document/save` request, runs
`useKitDocument`'s `saveWith`. One save runs at a time: one asked for while another writes starts
after it. It has nothing to write when that one put the document on the disk as it still is and the
file is still that one's (its stamp is asked for again); after a write that failed, for an edit made
or undone meanwhile, for document data that one did not keep, for a checkpoint, for the person's
choice after a conflict, and for the host's `document/save`, which may be its Save As, it writes. An
autosave first waits for an agent's run under way, two minutes at most; the person's Save does not.
A document that is no longer what the write under way gives the file is unsaved from then on, also
when the engine is back at the state it last called saved.

When the document is opened again, a save that still waits for another one fails: what it was to
write is gone. One that already writes ends as it would have, and tells the new document nothing:
that one keeps the version it was read at, so a file written after that is a change on the disk like
any other.

1. **Stamp check.** When the editor knows the version it read, it asks `host/stamp`. If the host
   answers another version, the save stops with `FileChangedError` and the editor shows the
   conflict; nothing is written. A lookup that fails does not stop the save: the host's own check
   of `expected` in step 3 still applies.
2. **Bytes from the object table.** The engine writes the file in its format from the model
   (`KitDocument::save`, or `KitModel::export` under contract 2), with the KDM state's snapshot and
   comments part taken at the same version (`saveWithKdmState`).
3. **The file.** `host/write` with `mode: "save"` and the version read as `expected`
   (`writeWithKdmState`, `packages/kit-editor/src/engine/kdmState.ts`). The embed passes it to
   `storage.write`; `kition gateway` to `PUT /api/v1/kits/files`, which answers `409`
   (`file_conflict`) when the file is not the version named.
4. **The document-data commit.** After the file is written, when the engine gave a snapshot, a
   stamp is known and the host offers `host/kdmStateWrite`: the snapshot, its version, `fileStamp`
   (the version just written) and `comments`, in one commit (`null` deletes a stored part; left
   out, the stored part stays). The embed passes it to `storage.documentData.commit` with the data
   version it read as `expected`. The gateway page sends it to `PUT /api/v1/kits/kdm-state` with
   the data version it last read or wrote (`Kition-Expected-Data-Version`; before any read, only
   when the gateway confirms nothing is stored, and never after a read that failed); the store
   compares that generation and writes in one critical section, answers `409 conflict` when it is
   not the stored one, and otherwise writes `state.bin` and `comments.json` as one commit with a new
   generation, which the answer's `version` gives. An interrupted write over an existing
   entry reads as one of the two versions and an interrupted first write leaves files no manifest
   names (moved aside by the next write); it answers `409 read-only` while another process holds
   `store.lock`.
5. **Saved.** `markSaved` with the revision taken with the bytes, so an edit made meanwhile stays
   unsaved. When step 3 failed, `saveDropped` instead: the engine forgets the bytes it gave.

**Headless.** `file.save` makes the kit write the file with staged `storage.write` on its handle,
with the version it read as `expected`. Then `document_data::keep` writes the comments part
(`comment.list`) for the file just saved, over the generation the document read: `home` for an
extension the kit's `kit.json` names in `collaboration.comments.home`, `mirror` otherwise. Idle
reclaim and shutdown save and keep the same way; a process whose data is not kept is not
reclaimed. A kit that confirms it has no `comment.list` has nothing pending, so its process can be
reclaimed. When the file of a clean document whose comments are still to be kept changes on disk,
the comments are listed first and brought into the document read again (`before_reread`,
`carry_across`); when they cannot be listed, the document is not read again, so it keeps them. Save
As onto a file that already has stored data writes the target once; the conflict on the target's
data is a warning of the save, and that keep is not tried again when the document moves to the
target.

**What can go wrong.**

| Failure | What happens, who is told |
| --- | --- |
| The host refuses `host/write` because the file changed elsewhere | The save fails and nothing is overwritten; an embedding page hears `conflict` ([architecture](../sdk/architecture.md#opening-editing-and-saving-a-document)) |
| `host/kdmStateWrite` fails | The file's save stands. The editor sets `dataProblem` to `unkept` and warns the person that the document's data was not kept |
| `host/kdmStateWrite` is refused as a conflict (an embedding page's store or `kition gateway`; another writer committed first) | Never merged; an embedding page hears `conflict`. On a save in `edit` mode the file is saved, the page has heard `saved`, and the editor's conflict notice stays (the gateway page shows its own, with Reload, for a kit that does not list `data-conflict`). Until a commit succeeds or a reload completes, a changed file does not replace the document. Keeping the edits reads the data again with the same check and commits over it, never accepting a file changed meanwhile; reloading reads the current data ([one commit, one version](../sdk/document-data.md#one-commit-one-version)) |
| A stored state was unreadable at open | Only the file is written; no KDM state goes over the stored one |
| Headless `storage.write` fails with `-32015 file_conflict` | `file.save` answers that error and the document's `conflict` flag is set, which `file.list` shows; the failed save sends no notification. The host resolves it with `file.reload`, `file.saveAs` or `file.close` with `discardChanges` |
| Headless comments part not kept | The file is saved and the stored data is left as it is. The reason comes back in the save's `warnings`: another writer committed since the document read, the store failed, or another application (Kition Desktop) holds `store.lock`; a kit without `comment.list` keeps no part. A save with no stored KDM state also stores the kit's own (`model.state`) beside the part |

A commenter saves no file. When the host offers `host/kdmStateWrite` and the stored state did read,
the editor writes the KDM state alone, under the stamp of the file as read, as soon as a comment
command changed it (one write at a time, in the background). Closing the editor does not wait for
a write in flight.

## A draft

A draft is a fork of the document's KDM state with its own changes; the person reviews it and
merges or discards it ([drafts](../sdk/kdm.md#drafts)).

**In a page.** `packages/kit-editor/src/engine/kitDraft.ts` opens a second engine in its own worker
on a fork of the document's KDM state. The agent's `ai/run`, `ai/inspect` and `document/check` with
`draft: true` run there (`ai/run` opens the draft if there is none), and the live document stays as
it is. The agent asks for review with `draft/ready`; the kit tells the host with `draft/changed`.
The host's review uses `draft/compare` (the created, changed and deleted objects, and previews of
the document and, when the engine can draw it, of the merged result), then `draft/merge` or
`draft/discard`, only from the person's click. `draft/merge` carries the agent's origin
(`DraftOrigin`, `kind: "agent"`); the editor takes the draft's changes in as one change recorded
with that origin, as one undo step in the person's scope, since the person approved it, and keeps
what the person changed meanwhile. A merge that changes nothing makes no undo step. The draft
lives in that page only.

**Headless.** With `draft: true`, `kition mcp` keeps one draft per file in the file's document data,
`.kition/data/<fileId>/drafts/` (`crates/kition-kits/src/drafts.rs`): a fork of the KDM state
(`model.export`, reopened with `model.open`), or a copy of the file for a kit that has no such call.
A kit that has it and refuses the file refuses the draft. The person reviews it through `kition
gateway`'s `/api/v1/kits/drafts`, `/api/v1/kits/drafts/compare`, `/merge` and `/discard`, or `kition
mcp drafts`, never through an agent's tool. A merge writes the draft's saved bytes (`model.save`, or
the copy) over the file. Each state of a draft opens with a handle on the file as it is then, so a
kit that does not write over what another program made refuses the agent's edits in the draft and
the merge, as in the file; a copy goes over a file that changed since only when the kit opens that
file and would save it (`model.save`). A merge of a KDM-state fork then keeps the draft's comments
part beside the file as a save does, over the generation the fork read (`draft.json` `dataRead`,
`dataGeneration`). When it could not, the file is merged, the draft is kept, and the answer carries
`warnings` and `draftKept: true`; a fork that did not read the data, and a copy of the file, leave
the stored part as it is. Every merge answers `sha256` and the versions it left, `versions: { file,
data }` (the merged file's SHA-256, and the data's version after its own commit, or as found): a
comparison of a kept draft with those versions holds only the merge's own changes. Merging a kept
draft again is a plain merge, which is refused as `stale`; the person then chooses to merge with
overwrite, naming the versions compared. A comparison whose original does not read (`versions.file:
null`) offers only Discard, and no merge is offered without a comparison that read.

**What can go wrong.** In a page, a merge where both sides changed the same thing is refused,
naming each collision, and changes nothing; a person who may not edit cannot merge (`read-only`),
a kit without drafts answers `unsupported`, and there is nothing to merge without a draft
(`no-draft`). A headless merge compares nothing object by object: if the file's hash, or the
data's generation, is not the one the draft forked from, the merge is refused as `stale` with
`changed` and `versions`. With overwrite the draft replaces the file and the newer edits are lost;
changed comments are replaced only when the overwrite names the `versions` compared, and it is
refused as `stale` again when either moved since. A merge is refused as `unsaved` while the file's
headless document holds unsaved edits or data not kept.

## Close

**In a page.** `destroy()` on the embed's editor closes the editor and its frame without waiting;
unsaved edits are dropped, and so is a document-data write still in flight. A draft in the page
goes with it. The stored KDM state and comments part stay as last committed.

**Headless.** `file.close` closes a document; it fails with `-32011 document_dirty` when the
document has unsaved edits, unless `discardChanges` is given. The manager's kit processes stop when
the manager is dropped. Headless drafts stay in `drafts/` until the person merges or discards them.

## Why it is built this way

**The file is read first.** The file is the record; the stored KDM state only keeps ids and comment
threads across a reopen. A stored state that disagrees with the file is corrected by the file, as
one `import` change, so an edit made in another program is never lost.

**The file is written before the document data.** A save that reached the file is a save, even when
the commit after it fails: an ordinary failure warns the person, and a refused commit is told to
the embedding page as `conflict`, which tells the person.

**A store that fails to read is not overwritten.** What a person wrote in a comment may exist
nowhere else, so a read that throws, or data the engine cannot take in, blocks writes over it for
the session rather than being taken as empty. A host's answer the editor cannot use (a comments
part that does not check, a KDM state that is not complete, a blob the blob
store lacks) is treated the same way. A host's `read` still throws rather than answering "nothing
kept" for data that does not read.

**A save names the version it read.** A file save over a newer version is refused, and a
document-data commit over newer data too, from an embedding page, `kition gateway`, a headless save
or a draft's merge: the second writer gets a conflict and a person decides ([map invariant 7](README.md#what-holds-everywhere)).

**A draft is a fork, not a lock.** The person keeps editing while an agent works. In a page the
merge keeps both sides' changes unless they touched the same thing; a headless merge keeps the file
only when it did not change since the fork, and otherwise asks the person to discard or overwrite.
