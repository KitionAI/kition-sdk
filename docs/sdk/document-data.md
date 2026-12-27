---
layer: guide
summary: What a document keeps beside its file: the file id you give, its parts (KDM state, comments), one commit per version, unreadable data, workspaces.
read-when: You implement storage.documentData for an embedded editor, or need where a document's KDM state, comments and drafts are kept and why.
deeper: kdm.md#what-the-host-keeps-beside-the-file, comments.md#where-the-data-lives, ../platform/data-architecture.md
---

# Document data: what a document keeps beside its file

This page is about the storage under every Kition editor: what is written into the person's file,
what is kept beside it, who gives a file its identity, and how the two are written so that nothing
a person wrote is lost. It gives the reason for each decision, and says what you implement when
you embed an editor and what `kition` does for you on a workspace folder.

Everything here is `since 0.2.9`. It replaces `storage.replica` (0.2.0 to 0.2.8), which `mount`
now refuses with a message that names `storage.documentData`.

![A document is three things: its file in your storage, its document data kept by file id (the KDM state and the comments part, committed together, and on a workspace checkpoints and drafts), and the attachment bytes shared by the workspace](images/document-data.svg)

## Three places, and what goes where

| Place | What it holds | Who keeps it |
| --- | --- | --- |
| **The file** | The document, in its own format. Everything the format can hold is written into it, in the format's own way: the comments of a `.docx`, `.xlsx`, `.pptx`, `.pdf` or `.psd` file are that format's comments, and a Kition format (`.kboard`, `.ktable`, ...) holds all of its document | you (`storage`), or the workspace folder |
| **The document data** | What belongs to this one document and its file cannot hold, one part per kind of data: the KDM state and the comments part; on a workspace also checkpoints and an agent's drafts | you (`storage.documentData`, which keeps the KDM state and the comments part), or the workspace's `.kition/data/<fileId>/` |
| **Attachment bytes** | Pictures, media and fonts, stored once by SHA-256 and referenced from documents as `kition-asset:<sha256>` | you (the host services `asset.put` and `asset.get`), or the workspace's `.kition/objects/` |

`storage.blob` is another store: it keeps the blobs of the KDM state by hash, so that each stored
KDM state does not carry their bytes.

The rule that decides between the first two is the file's format, not Kition: what the format has
a place for goes into the file; what it has no place for is kept beside it. Kition writes no
document id, comment or hidden block into a format that has no place for them. A `.md`, `.html`
or `.dxf` file saved by Kition holds only what its format says, byte for byte.

## The file's identity is yours: `fileId`

A document's data is kept by the id of its file, and **the host gives that id**. A kit never
makes one and never writes its own document's id into the file. (A link to another file may
carry that file's `fileId` as a hint, below.)

| Host | Where the `fileId` comes from |
| --- | --- |
| Your page (embed) | the `file.id` you pass to `KitionEmbed.mount`: your own file id |
| URL embed | the file id your server signs into the iframe URL |
| `kition gateway`, `kition mcp`, `kition serve` | the workspace's index, `.kition/data/index.json` (workspace path to id): a random UUID given the first time a file needs one |

What you owe the id:

- **It stays with the file.** When the file is renamed or moved, its id does not change, so its
  comments, history and drafts follow it.
- **A copy gets a new one.** A copied file is another document: it starts without the original's
  data. A host that makes the copy, or an instance of a template, gives it the id then
  (`DocumentStore::assign_new_file_id`), so it is not taken for a deleted document with the same
  content.
- **It is opaque.** Kits compare it exactly and never parse it.

On a workspace folder `kition` keeps the index for you. `kition` does not rename or move files
itself; a file renamed or moved by another program gets its id back by its content. The data's
manifest records the bound file's SHA-256 and size, and a file at a path the index does not know,
with the content of a document whose every indexed path is gone, takes that document's entry back
(the most recently written one, when several match). `kition mcp` and `kition serve` look for it
when they open the file; `kition gateway` when it first writes the file's data. A file whose
content changed as well as its path starts without its data.

A KDM state also carries a `docId`. It is an internal id of the model: it tells which document a
change belongs to, so a change made in another document's state is refused. It is not the file's
identity and it is never in a link. A headless host reads it (`file.identity`) only to tell
whether two files hold one KDM state. Links between documents name their target by path, and carry
the target's `fileId` only as a hint to follow a file renamed since
([embed.md](embed.md), `storage.resolveLink`).

## The parts

| Part | What it is | Who reads it |
| --- | --- | --- |
| **KDM state** | The kit's working model of the document: the [KDM](kdm.md)'s table of objects with its current version, stored as an opaque snapshot (`{ snapshot, blobs, fileStamp }`). It keeps object ids and comment threads across a reopen | the kit only. Keep it whole; do not read inside it |
| **Comments part** | The document's comment threads as `comment.list` reads them, with authors and mentions: public JSON, format `kition-comments/1` | the kit, and you: an inbox, unread counts or search read it without starting a kit |
| **Checkpoints** | The document's history: states with a time, an origin and an optional label, each with its own stored snapshot | the workspace store, for a host that records them (`history.json`, `states/`). `kition gateway`, `kition mcp`, `kition serve` and the embed record none |
| **Drafts** | An agent's edits not merged yet, until a person merges or discards them | `kition` on a workspace; in your page, the open editor holds them |
| **View state** | Where the person was, the zoom, open panels. Per person, never in the file or the KDM state | you (`storage.viewState`) |

The KDM state is **working state, not a cache**. A format with no place for object ids (`.md`, the
paragraphs of a `.docx`) opened without it gets new ids, so what refers to the document's objects
no longer matches them. Do not delete it to save space, and do not rebuild it by converting the
file again.

### The comments part

```json
{
  "format": "kition-comments/1",
  "role": "home",
  "file": { "sha256": "c3964bb3b70a957ec9b233c7dd3653f6ba17701ab00facf88ae1393dc6155577" },
  "threads": [
    {
      "id": "thread:02ySyoOnP98hlh7rXjzBar",
      "anchor": { "ids": ["02ySyoOnP98hlh7rXjzBb8"] },
      "resolved": false,
      "comments": [
        {
          "id": "comment:02ySyoOnP98hlh7rXjzBc1",
          "author": "u_42",
          "name": "Ada",
          "body": "@Lin can you check this figure?",
          "created": "2026-12-19T09:30:00Z",
          "mentions": [{ "person": "u_7", "name": "Lin", "start": 0, "length": 4 }]
        }
      ]
    }
  ]
}
```

`role` says which copy of the comments is the record:

| `role` | For which files | Which copy wins |
| --- | --- | --- |
| `home` | a format with no place for comments, which the kit names in its manifest (`collaboration.comments.home`): Note's `.md` and `.markdown`, HTML's `.html` and `.htm`, CAD's `.dxf`, Vector's `.svg` | the part: when the document opens, its threads replace the document's. The KDM state holds the same threads, and a kit that opens a KDM state with threads and no part writes the part with its next commit |
| `mirror` | every other file: the threads are in the file | the file. The part gives back only what the file cannot hold, on the comments the file has: the user ids of authors and of mentioned people, and for a `.psd`, whose note holds one text at a point, also the thread's layers, resolved state and separate replies while the note says what the part says. It makes no thread |

`file.sha256` is the hash of the file's content when the part was written, so you can tell that
the file changed since: 64 lowercase hexadecimal digits. Limits: 8 MiB of JSON (UTF-8), 10,000
threads, 1,000 comments in a thread, 10,000 characters in a body. The workspace store refuses a
part that breaks a rule whole; it is never half read. The editor checks the structure, the counts
and the lengths but not the 8 MiB, and leaves out a stored part that does not check
([when the data does not read](#when-the-data-does-not-read)): check the size on your server
before you store a part.

To change threads, run the comment commands ([comments.md](comments.md)). Do not edit the part:
the KDM state is committed with it and would no longer match.

## One commit, one version

The KDM state and the comments part are written **together, all or nothing**. A crash between the
two must not leave new comments beside an old state. In your page the data has one version, which
changes on every commit, and a commit names the version it was read at. On a workspace every
commit of a file's data, by any writer, has a new commit generation, and every writer commits over
the generation it read: `kition gateway`'s editors, a headless save in `kition mcp` or `kition
serve`, an agent's draft being merged. When another writer committed since, the commit is refused
as a conflict, as in your page. A headless save that is refused leaves the stored data as it is and
says so in its `warnings`.

In your page this is `storage.documentData`:

```ts
import { KitionEmbed, EmbedConflictError, type DocumentDataStore, type StoredDocumentData } from '@kition/sdk/embed'

// Your encoding of the parts in one body. The KDM state's snapshot and blobs are ArrayBuffers:
// send them as bytes (or base64, as in the L0 example of comments.md), not as plain JSON.
declare function encode(parts: Partial<StoredDocumentData>): BodyInit
declare function decode(body: ArrayBuffer): Partial<StoredDocumentData>

const documentData: DocumentDataStore = {
  // The parts asked for that you keep, and the data's version (null when you keep nothing yet).
  async read(fileId, parts) {
    const response = await fetch(`/api/files/${fileId}/data?parts=${parts.join(',')}`)
    if (response.status === 404) return { version: null } // nothing kept yet
    if (!response.ok) throw new Error(`document data of ${fileId}: ${response.status}`) // kept, not readable
    return { ...decode(await response.arrayBuffer()), version: response.headers.get('ETag') }
  },
  // Every part given, in one step. A part left out stays as it is; null deletes it.
  async commit(fileId, parts, { fileVersion, expected }) {
    const response = await fetch(`/api/files/${fileId}/data`, {
      method: 'PUT',
      headers: { ...(expected ? { 'If-Match': expected } : { 'If-None-Match': '*' }), 'X-File-Version': fileVersion },
      body: encode(parts),
    })
    if (response.status === 412) throw new EmbedConflictError(fileId, response.headers.get('ETag'))
    if (!response.ok) throw new Error(`document data of ${fileId}: ${response.status}`)
    const version = response.headers.get('ETag')
    if (!version) throw new Error(`document data of ${fileId}: the server answered no version`)
    return { version }
  },
}

// read, write and stamp as in embed.md; kit, file and identity as you mount any editor.
const editor = await KitionEmbed.mount(element, { kit, file, storage: { read, write, stamp, documentData }, identity })
```

The [URL embed](url.md) has the same store as two HTTP callbacks on your server, `GET` and
`PUT /files/{file}/data`. A `PUT` carries `X-Kition-File-Stamp` (the file's version) and
`If-Match: <data version>`, or `If-None-Match: *` when nothing is kept yet; answer a conflict with
`409` and the kept version in `X-Kition-Data-Version`.

The rules your store follows:

| Rule | Why |
| --- | --- |
| `version` is an opaque, non-empty string that changes on every commit; `null` means nothing is kept yet | the editor names the version it last read, and you compare |
| A commit whose `expected` is not the kept version throws `EmbedConflictError` and writes nothing | two people commenting at once must not overwrite each other without knowing |
| A commit writes every part given, or none | the state and the comments are one version |
| A part left out of a commit stays as it is; a part given as `null` is deleted | the editor leaves out the comments part when its kit lists no comments, so a part another kit wrote stays; it gives `comments: null` when the open document has no threads |
| Keep `kdmState` whole, as given | it is the kit's bytes, opaque to you |
| Keep the data with the file: rename and move it together, start a copy without it | see `fileId` above |

`fileVersion` is the version of the file the data belongs to: the one the save just wrote, or the
one a person in `comment` mode read. A commenter saves no file, so the document data is the only
thing their comments are written to.

**A conflict is refused, never merged.** When another editor committed first, your `commit`
throws and the editor's `conflict` event fires in your page. A person in `comment` mode is then
asked, as for a file changed elsewhere: keep their comments, which reads the data again and writes
once more over the version just read, or reload. When the refused commit came with a save in
`edit` mode, the file is saved and your page has heard `saved`, and the editor's notice of the
conflict stays after the save. The person chooses there: keeping their edits reads the data again
and commits over it; reloading reads the current data, so the next save commits. Either way the
next commit succeeds. Nothing merges two comment lists behind the person's
back, because a merge cannot tell a deleted thread from one the other side never had.

Without `storage.documentData` the kit keeps neither part. Files whose format holds comments still
keep them in the file. Files whose format holds none keep their threads only while the editor is
open. The kit tells the person so once, at their first comment, in `comment` mode and in `edit`
mode alike, and opens a new, unsaved document of such a format with commenting off.

## Opening a document

The kit always opens the file first. The file is the record of the document's content.

1. **The file.** The kit reads the bytes from `storage.read`.
2. **The KDM state**, when one is kept. If the file did not change since the state was stored, the
   kit opens the state. If it changed outside the editor, the kit takes the file in as one `import`
   change keyed by object id, so objects keep their ids and threads keep their anchors.
3. **The comments part**, when one is kept, whether or not a state opened. A `home` part's threads
   replace the document's (threads missing from the document are made again under their ids). For
   a `mirror`, the file's threads stay and the part fills in user ids on the comments the file has.
4. **A `home` part alone is enough.** When you keep a comments part and no KDM state (the first
   open after a migration, or the state was another kit's), the kit opens the file and makes the
   part's threads, so its next commit keeps them. A `mirror` part alone is not: threads that are
   only in it (a commenter's, on a file with comments) are not made again, and the next commit
   writes a part without them.

**An encrypted file** (one that opens only with a password, which the editor asks the person for)
opens from its bytes alone. The kit reads none of its document data into it and commits none, as
what you keep would hold its content in the clear. The person has the comments the file's format
holds, and no version history, live editing or agent's draft. What you kept before the file had a
password is not read, replaced or deleted; delete it when the person asks for that. A `host/write` whose
`protects` is `true` gives the file its password: keep no copy of the file as it was.

## When the data does not read

The document data holds things a person wrote and that exist nowhere else. So a failure to read it
is not treated as "there is none".

- When `documentData.read` throws, when the stored snapshot does not open in the kit, or when the
  stored comments part cannot be brought into the document (the kit's engine has no way to
  reconcile it, or reconciling failed), the file opens all the same. For the rest of that session
  the kit writes no document data over what is kept (the file still saves), and tells the person
  that the document's comments and history are not shown and will not be overwritten.
- An answer the editor cannot use is treated the same way as a `read` that throws. Usable answers
  are: nothing kept (`version: null`, no part), a comments part alone that checks as
  `kition-comments/1`, or a complete `kdmState` (`snapshot` and `blobs` as `ArrayBuffer`s, a string
  `fileStamp`) with no comments part or one that checks. Anything else cannot be read: a part that
  does not check, a `kdmState` that is not complete (`false` or `{}` included); with
  `storage.blob`, a blob section that does not decode, or a blob your blob store lacks, answers with
  other bytes or fails to give. The file opens, nothing is written over what you keep in that
  session, and the person is told. When the KDM state cannot be read but the comments part checks
  on its own, the kit still brings the part into the document. The editor never commits
  `comments: null` for a part it did not read and take in, so such a part is never deleted, and
  the data version it commits over moves only for an answer that checks.
- An editor commits before any read only over data your store confirms absent: a new file's first
  save reads the version first and commits nothing when anything is kept.
- When a commit fails, the file's save stands: `storage.write` has returned and your page has heard
  `saved`. The kit warns the person that the document's data was not kept. A refused commit
  (`EmbedConflictError`) is the [conflict](#one-commit-one-version) above.
- On a workspace the comments part reads without the KDM state. When an entry does not read,
  `kition mcp` and `kition serve` still read its `comments.json` and bring it into the document, and
  write nothing over the entry in that session. `kition gateway` answers its editor the comments
  part alone, marked `Kition-Kdm-State: unreadable`, when it still reads: the editor brings it in
  and writes nothing over the stored data. When nothing reads, it answers `500 unreadable`: the
  editor opens the file without the stored comments and writes nothing over them.
- On a workspace, an entry that does not read (a manifest that does not parse, a state the
  manifest does not name, a missing blob) is reported as damaged, for reads and writes alike. The
  store never deletes it. An entry written by another format version is moved aside, all but its
  drafts (`<fileId>.format-<n>/`), before a new entry is written. A state and comments that no
  manifest names are moved aside (`<fileId>.unlisted/`); the blobs and history stay.

**For you.** Make `documentData.read` throw when your storage fails or when what you keep does not
read back exactly as it was committed, and answer `version: null` only when you truly keep nothing.
An error is shown to the person; a wrong "nothing kept" lets the next save replace their comments.

## On a workspace folder

`kition gateway`, `kition mcp` and `kition serve` keep the same parts in the workspace, so a
document moves between them and an embedded editor without conversion:

```text
<workspace>/.kition/
  data/
    index.json             workspace path -> fileId
    store.lock             the one writer of the parts below
    commit.lock            held by the system lock while one process commits
    <fileId>.generation    the last commit generation given to the file id
    <fileId>/
      meta.json            the manifest: the kit, the state's hash and version, the commit's
                           generation, the bound file's path, SHA-256 and size
      state.bin            the KDM state, opaque bytes
      comments.json        the comments part (kition-comments/1), written with state.bin
      blobs/<sha256>       the KDM state's blobs
      history.json         the checkpoints
      states/<sha256>      each checkpoint's snapshot, stored once
      drafts/              an agent's draft of the document
  objects/sha256/<ab>/<hash>       attachment bytes, shared by the workspace's documents (<ab>:
                                   the hash's first two hex digits)
  objects/sha256/<ab>/<hash>.json  the attachment's type and size
```

- **One writer.** The process that holds `store.lock` writes the state, the comments and the
  history. Any process may add to the index and keep a document's drafts, under short locks of
  their own, so an agent without an editor works beside an open editor. Within that process every
  store of the workspace shares one critical section per document: a write compares the generation
  it names with the stored one and commits in the same section. Across the processes of
  one computer a commit also holds the system's lock on `commit.lock` and reads `store.lock` again
  under it, so a process that slept and was taken over writes nothing. Two computers sharing the
  folder by file sync have `store.lock` alone. The short locks are never taken from a process of
  this computer that still runs, however long it was suspended.
- **Generations.** Each commit's generation is greater than every one the file id had before; the
  last one given is kept beside the entry (`<fileId>.generation`), so it is never given again, also
  after the entry is deleted.
- **A write is a commit.** The new comments are staged, the manifest names the new state and
  comments as pending, the state is renamed into place, then the comments, then the manifest names
  them current. A crash at any point of a write over an existing entry leaves a state and comments
  that read as one of the written versions. The first write of an entry has no manifest yet to name
  it pending: a crash there leaves files no manifest names, the entry reads as none, and the next
  write moves them aside (`<fileId>.unlisted/`).
- **What a headless document read belongs to its session.** A fresh open in `kition mcp` or
  `kition serve` reads the stored data and brings the comments part in; a save then commits only
  over that generation. An open that reuses a document with unsaved work does not bring the part
  in again; a document whose kit process was replaced, or that the kit read again from a changed
  file, reads the data again before it writes; a clean reused document follows stored data that
  moved on. Every path that saves a document keeps its data: a save, idle reclaim, shutdown. A kit
  process holding data a save did not keep is not reclaimed while it cannot be kept; a kit that
  confirms it has no `comment.list` has nothing to keep, and its process can be reclaimed. Before a
  kit may read the file of such a document again (an open, a reload, a change on disk), its comments
  are listed and held by the host, and then brought into the document the kit has; when they cannot
  be listed, the document is not read again. A document that does not take them has them stored
  beside the file at once. When that cannot be done either, the open or reload fails and says so,
  the host holds them, and the next open, reload or save of the file tries again; a host that stops
  stores them or names the files whose comments are lost.
- **Headless saves say what was not kept.** When `kition mcp` or `kition serve` saves a document
  and cannot keep its comments part (the stored part did not read or could not be brought in,
  another writer committed since the document read, the comments could not be listed, the store
  failed, or another application such as Kition Desktop holds the store's writer lock), the save's
  answer carries `warnings`, and the stored data is left as it was. Save As onto a file that
  already has stored data writes the target once, and the conflict on the target's data is a
  warning of the save. Merging an agent's draft of the
  KDM state keeps the part as a save does, over the data the draft read when it forked; when that
  data changed since, the merge is refused as `stale`, and when the comments are not kept the file
  is merged, the draft is kept, and the answer says so (`draftKept`, `warnings`). A draft that did
  not read the data, and one made as a copy of the file, leave the stored part as it is. A kit with
  no `comment.list` keeps no part.
- **Out of Git.** `.kition/data/` writes its own `.gitignore`: the data holds a person's comments
  and drafts, which a repository's history should not publish by accident.

A kit never sees these paths. An editor asks its host for the parts (`host/kdmStateRead`,
`host/kdmStateWrite` in the [Kit UI protocol](../platform/reference/ui-protocol.md)). Headless,
`kition` reads and writes them itself, around the kit's `model.reconcileComments`, its
`comment.list` and `model.state`.

## Sending a document to someone else

A file whose comments live beside it would lose them when it is sent alone. The Kition package
keeps them together: one ZIP with the document's own extension.

```text
<name>.<the document's extension>
  kition.json                { "format": "kition-package/2", "kit": "<kit id>", "document": "document/<file name>" }
  document/<file name>       the document itself
  comments.json              the comments part, when it is the threads' home
  objects/sha256/<hash>      each attachment the document refers to
```

The package carries no KDM state: the receiver rebuilds it from the document and the comments
part, and gives the document a `fileId` of its own. A package whose `comments.json` does not read
is refused whole, since it may be the only copy of those comments.

## Why it is built this way

- **The file stays a file.** Kition writes no id, comment or hidden block of its own into a
  person's file, and a standard format stays standard. (A picture added in Kition is referenced as
  `kition-asset:<sha256>`, which a host resolves from its attachment store.) That is only possible
  if what the format cannot hold has another place, with clear rules; that place is the document
  data.
- **Identity belongs to whoever owns the files.** You already have file ids, permissions and a
  rename. An id written into the file would be a second identity that copies duplicate and other
  programs drop. So the host gives the id, and the file carries no id of its own document.
- **One part per kind of data, not one store per feature.** Comments, history and drafts each have
  one named part under one id. A new kind of data becomes a new part; it never becomes a folder of
  its own or a file beside the person's file.
- **What a person wrote is readable without us.** The KDM state is opaque and a kit's own. The
  comments part is public JSON in one documented format, so your server can read, index and back
  up comments, and they outlive any one version of a kit.
- **One commit, one version, conflicts refused** (in your page). The state and the comments are one thing in two
  encodings. Writing them apart, or merging two versions without the person, is how comments
  disappear.
- **Unreadable is not empty.** A read that fails, an answer the editor cannot use, a snapshot that
  does not open and a comments part that cannot be brought in each hold the stored data for the
  session, and the person is told
  ([when the data does not read](#when-the-data-does-not-read)). The cost is an error message; the
  alternative is a save that silently replaces someone's comments.

## For you

| If you | Do this |
| --- | --- |
| embed an editor and people only edit Office, PDF or Kition-format files | nothing more: the comments are in the file. Add `storage.documentData` to keep your user ids on authors and mentions, and comments made in `comment` mode |
| embed an editor for `.md`, `.markdown`, `.html`, `.htm`, `.dxf` or `.svg`, or let people open files in `comment` mode | implement `storage.documentData`. Without it those comments do not survive closing the editor |
| want an inbox, unread counts or search over comments | read the `comments` part you store; do not start a kit for it |
| rename, move or copy files | move the data with the file; start a copy without it |
| run agents on a folder | nothing: `kition` keeps `.kition/data/`. Do not delete it, and back it up with the folder |
| send a document to another storage | send the package, not the bare file, when its comments live beside it |

Related: [Architecture](architecture.md) for where this sits in an integration, [KDM](kdm.md) for
what the KDM state holds, [Comments](comments.md) for threads, people and permissions, and
[Embed](embed.md) for the `storage` provider.
