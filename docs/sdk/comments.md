---
layer: guide
summary: Comment threads in every kit wired to your product's people at three levels, with permissions, anchors, stored data, commands, errors and a reference.
read-when: You add comments to an embedded editor: who writes and may be mentioned, notifying the people mentioned, permissions, or keeping threads in your own store.
deeper: embed.md
---

# Comments: threads in the document, people from your product

People discuss a document in comment threads: a thread sits at a place in the document (a range of
text, a cell, a shape, a point on a page), holds comments in order, and can be resolved. Every one
of the 16 kits has a comments panel, and its threads belong to the document: they are saved with
it and they move with the text they are on. The editor and its panel read them, your page hears
them, an agent reads them where the kit's catalogue offers it the comment commands, and `kition`
headless reads them from the file and the stored comments part. Your product supplies the people:
who is writing, who the others are, whom a person may mention, and how the people mentioned hear
about it.

This page shows how much of that you wire up, at three levels, then the rules for people,
permissions, anchors and stored data, the commands, the errors, and a reference of every member
involved. [Architecture](architecture.md) has the pieces this page builds on;
[Embed](embed.md) has the embed itself. In the document, a thread and a comment are objects of two
types every kit shares, `CommentThread` and `Comment` ([KDM](kdm.md#one-table-of-objects)); the
comment commands have one id, one set of parameters and one answer in every kit
([Commands](#commands); the kits that do not have it yet are named there).

**Versions.** The examples need SDK 0.2.9 or later: `storage.documentData`, the comments part and
the `thread:…` and `comment:…` ids of the events came in 0.2.9. From 0.2.0 to 0.2.8 the store was
`storage.replica` and the events gave bare object ids. The reference gives, for each member, the
first SDK version that has it. The quoted anchor ([Anchors](#anchors)) is experimental: its names
and rules may change without an alias.

## Three levels

| Level | You do | You get |
| --- | --- | --- |
| **L0, embed the editor** | Mount the editor with your `storage`. Keep the document's data (`storage.documentData`) for files whose format has no comments, and for people who may only comment | The kit's comments panel. Threads are saved with the document |
| **L1, your people and your notices** | Also name the person and others (`identity`), say what each may do (`identity.permissions`), find people to mention (`people.mention`), deliver notices (`people.notify`), and listen to `comments` and `commentChanged` | `@` suggests your people; the people mentioned are notified by your product; your inbox, unread counts and search mirror the threads |
| **L2, your own comments UI** | Keep the threads yourself: the kit anchors them (`comments` option, `comment.create`, `editor.comments.show` and `locate`) | Your sidebar and your store; the kit draws a marker at each thread's place. Only Note does this today (see [L2](#l2-threads-your-page-keeps)) |

![A comment that mentions someone: the kit asks your page for people to mention, writes the thread into the document, asks your page to notify the people mentioned, and your page hears the change as comments and commentChanged events](images/comment-mention-notify.svg)

## L0: embed the editor

An editor with no more than a storage has comments: the person opens the comments panel, selects
something, writes a comment, replies, resolves and reopens. Nothing else is needed for a format that
holds comments itself (`.docx`, `.xlsx`, `.pptx`, `.pdf`, `.psd` and Kition's own formats): the kit
writes the threads into the file when it saves ([where the data lives](#where-the-data-lives)).

```ts
import { EmbedConflictError, KitionEmbed, type StorageProvider, type StoredKdmState } from '@kition/sdk/embed'

// The KDM state is two byte buffers and a stamp, opaque to you; this keeps it as JSON.
type KdmStateJson = { snapshot: string; blobs: string; fileStamp: string }
const base64 = (buffer: ArrayBuffer) => {
  let text = ''
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte)
  return btoa(text)
}
const bytesOf = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer as ArrayBuffer
const toJson = (k: StoredKdmState): KdmStateJson => ({ snapshot: base64(k.snapshot), blobs: base64(k.blobs), fileStamp: k.fileStamp })
const fromJson = (j: KdmStateJson): StoredKdmState => ({ snapshot: bytesOf(j.snapshot), blobs: bytesOf(j.blobs), fileStamp: j.fileStamp })

// Your API: files by id, each with a version that changes on every write.
// A version your server must answer; a response without one is a failure, never a saved file.
const versionOf = (response: Response, what: string) => {
  const version = response.headers.get('ETag')
  if (!version) throw new Error(`${what}: the server answered no version`)
  return version
}

const storage: StorageProvider = {
  read: async (fileId) => {
    const response = await fetch(`/api/files/${fileId}`)
    if (!response.ok) throw new Error(`file ${fileId}: ${response.status}`)
    return { bytes: new Uint8Array(await response.arrayBuffer()), version: versionOf(response, fileId) }
  },
  stamp: async (fileId) => {
    const response = await fetch(`/api/files/${fileId}`, { method: 'HEAD' })
    if (response.status === 404) return null // the file is gone
    if (!response.ok) throw new Error(`file ${fileId}: ${response.status}`)
    return versionOf(response, fileId)
  },
  write: async (fileId, bytes, { expectedVersion }) => {
    const response = await fetch(`/api/files/${fileId}`, {
      method: 'PUT',
      headers: expectedVersion ? { 'If-Match': expectedVersion } : {},
      body: bytes.slice(), // a copy whose buffer is an ArrayBuffer, as fetch takes it
    })
    if (response.status === 412) throw new EmbedConflictError(fileId, response.headers.get('ETag'))
    // Any other failure must throw: a write that resolves is a saved file (the `saved` event).
    if (!response.ok) throw new Error(`file ${fileId}: ${response.status}`)
    return { version: versionOf(response, fileId) }
  },
  // The document's data: its KDM state and its comments part, kept together with a version of
  // their own. The comments part is where the threads of a .md, .html or .dxf file live, and a
  // commenter's threads.
  documentData: {
    read: async (fileId, parts) => {
      const response = await fetch(`/api/files/${fileId}/data`)
      if (response.status === 404) return { version: null } // nothing kept yet
      // Kept but not readable: throw, so the kit does not write over it.
      if (!response.ok) throw new Error(`document data of ${fileId}: ${response.status}`)
      const { kdmState, comments } = await response.json()
      return {
        version: versionOf(response, fileId),
        ...(parts.includes('kdmState') ? { kdmState: kdmState ? fromJson(kdmState) : null } : {}),
        ...(parts.includes('comments') ? { comments } : {}),
      }
    },
    // Every part given, in one write on your server, or none: null deletes a part, one left out stays.
    commit: async (fileId, parts, { fileVersion, expected }) => {
      const body: Record<string, unknown> = { fileVersion }
      if (parts.kdmState !== undefined) body.kdmState = parts.kdmState ? toJson(parts.kdmState) : null
      if (parts.comments !== undefined) body.comments = parts.comments
      const response = await fetch(`/api/files/${fileId}/data`, {
        method: 'PATCH',
        headers: expected ? { 'If-Match': expected } : { 'If-None-Match': '*' },
        body: JSON.stringify(body),
      })
      // Someone else's comments were committed since: write nothing, say so.
      if (response.status === 412) throw new EmbedConflictError(fileId, response.headers.get('ETag'))
      if (!response.ok) throw new Error(`document data of ${fileId}: ${response.status}`)
      return { version: versionOf(response, fileId) }
    },
  },
}

const editor = await KitionEmbed.mount(document.querySelector('#editor')!, {
  kit: { id: 'kit.note', url: 'https://kits.example.com/note-ui/' },
  file: { id: 'plan-2026', name: 'Plan.md' },
  storage,
})
await editor.ready()
```

**The document's data** is what the kit keeps beside the file, by your `file.id`, in two parts
committed together:

- **The KDM state** (`StoredKdmState`, `{ snapshot, blobs, fileStamp }`), the kit's working model
  of the document with the ids of its objects ([what it is](architecture.md#the-file-is-the-document)).
  Opaque to you: store it whole. It is not a cache: opened from the file alone, a document whose
  format holds no object ids gets new ones.
- **The comments part** (`KitionComments`, `kition-comments/1`): `{ format, role, file: { sha256 },
  threads }`, the threads as `comment.list` reads them, with their mentions. It is plain JSON your
  server may read for an inbox, unread counts or search without starting the kit. For a file whose
  format has no place for comments (`role: 'home'`: `.md`, `.html`, `.dxf`, `.svg`, [all of
  them](#where-the-data-lives)) it is the record of the threads: when the editor opens, the part's
  threads replace the document's. The KDM state holds the same threads, and a kit that opens a
  KDM state with threads and no part writes the part with its next commit; keep both. For a
  format with comments (`role: 'mirror'`) the file's comments win, and the part gives back the
  user ids of authors and mentioned people that the file cannot hold, on the comments the file
  still has.

`commit` carries `expected`, the data's version the editor last read or committed (`null`: none
was kept). Before any read (a new file's first save) the editor reads your data first and commits
only when you keep nothing; after a read that failed it commits nothing. When yours moved on (two people commenting on one file at once), throw
`EmbedConflictError` and write nothing: your page hears `conflict`. A person in `comment` mode is
then asked, as for a file changed elsewhere, to keep their comments (the editor reads the data
again and writes once more) or to reload. When the refused commit came with a save in `edit` mode,
the file is saved and your page has heard `saved`, and the editor's notice of the conflict stays
after the save. Keeping the edits reads the data again and commits over it; reloading reads the
current data, so the next save commits. Either way the next commit succeeds.

What L0 does not have:

- **Without `storage.documentData`, the comment threads of a file whose format has no place for
  them (`.md`, `.html`, `.dxf`, `.svg`) are lost when the editor closes**: Kition writes nothing
  into such a file that the format does not define. A person in `comment` mode saves no file, so
  their threads, in any format, live in the document's data alone; without it the panel tells them
  once, at their first comment, that their comments stay only while the document is open. A person
  in `edit` mode on a file of such a format is told the same, once, at their first comment. A new, unsaved document in such a format opens with
  commenting off, and your page hears a `notify` that says why. (`storage.replica`, the store
  before it, is refused: `mount` throws a `TypeError`.)
- **When your stored data cannot be read** (`read` throws), the document opens from its file
  without those threads and its history, and for the rest of that session the kit writes no data
  over what you keep (the file still saves), so a later open can still read it. The kit tells the
  person that the document's comments and history are not shown and will not be overwritten. The
  same holds when the stored snapshot does not open in the kit, or the stored comments part cannot
  be brought into the document (the kit's engine cannot reconcile a part, or reconciling failed).
- **When `read` answers something the kit cannot use**, it is treated as a `read` that throws. The
  kit uses nothing kept, a comments part alone that checks as `kition-comments/1`, or a complete
  `kdmState` (`snapshot` and `blobs` as `ArrayBuffer`s, a string `fileStamp`) with no part or one
  that checks. Anything else is data that cannot be read: a part that does not check, a `kdmState`
  that is not complete, and with `storage.blob` a blob section that does not decode or a blob your
  blob store lacks, answers with other bytes or fails to give. The file opens, nothing is written
  over what you keep in that session, and the person is told; when only the KDM state cannot be
  read, a comments part that checks is still brought into the document. The editor never commits
  `comments: null` for a part it did not read and take in. Still throw from `read` for anything you
  cannot give back exactly as it was committed: a wrong "nothing kept" lets the next save replace
  the threads.
- **When a commit fails** (`commit` throws), the save of the file still stands and your page has
  already heard `saved`. The kit warns the person that the document's data could not be kept, so
  comments the file cannot hold may be lost.
- **Without `identity`**, the kit is not told who the person is: the comments it writes do not carry
  your user's id, and the panel cannot tell which comments are the person's own. Give
  `identity.user` at least ([L1](#l1-your-people-and-your-notices)).
- **Without `people.mention`**, typing `@` suggests none of your people.

## L1: your people and your notices

Name the person and the people they work with, and serve the two people services. The editor then
writes each comment as your user, suggests your people after `@`, and asks you to notify the people
a posted comment mentions. Listen to the two events to keep your own copy of the threads.

```ts
import { KitionEmbed, type EmbedCommentChange, type EmbedCommentThread, type EmbedServices, type IdentityProvider } from '@kition/sdk/embed'

const file = { id: 'contract-17', name: 'Contract.docx' }
const me = await (await fetch('/api/me')).json() // { id: 'u_42', name: 'Ada Park', avatar?: 'https://…' }
const post = (path: string, body: unknown) =>
  fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json())

const identity: IdentityProvider = {
  // The person: their id becomes the author of what they write, their name the name shown with it.
  user: () => me,
  // Other people, by the ids comments carry: answer each with the id it was asked for.
  users: (ids) => post('/api/users/lookup', { ids }), // [{ id, name, avatar? }]
  // What this person may do with this file: 'edit', 'comment' or 'view'.
  permissions: (fileId) => post('/api/files/mode', { fileId }), // { mode }
}

const services: EmbedServices = {
  // While the person types after @: people they may see, best matches first.
  'people.mention': ({ query, limit }) => post('/api/people/search', { fileId: file.id, query, limit: limit ?? 20 }), // { people: [{ id, name, avatar? }] }
  // Once, after the person posts a comment that mentions people.
  'people.notify': ({ people, message, anchor }) => post('/api/notices', { fileId: file.id, people, message, anchor }), // { notified: [id] }
}

const editor = await KitionEmbed.mount(document.querySelector('#editor')!, {
  kit: { id: 'kit.doc', url: 'https://kits.example.com/doc-ui/' },
  file,
  storage, // as in L0, with storage.documentData: the events below need it
  identity,
  services,
})

// Every thread, whenever one changes: your sidebar, your unread counts.
editor.on('comments', (threads: EmbedCommentThread[]) => {
  renderSidebar(
    threads.map((thread) => ({
      id: thread.id,
      resolved: thread.resolved,
      place: thread.anchor?.label ?? thread.anchor?.quote ?? '',
      comments: thread.comments.map((c) => ({ who: c.user?.name ?? c.name ?? c.author, text: c.body, at: c.created })),
    })),
  )
})

// One change at a time: your activity feed and your inbox.
editor.on('commentChanged', (change: EmbedCommentChange) => {
  void post('/api/comments/activity', { fileId: file.id, ...change }) // { kind, threadId, commentId?, by?, mentions? }
})
await editor.ready()
```

What each part does, and what happens without it:

| You give | The editor uses it to | Without it |
| --- | --- | --- |
| `identity.user` | write the person's comments with your user id as `author` and their name as `name`; tell which comments are theirs | the comments carry no id of yours, and no comment counts as the person's own |
| `identity.users` | put `user` (your current name and avatar) on each comment of the `comments` event | comments in the events have no `user`: show `name` (the name when it was written) or `author` |
| `identity.permissions` | open the editor in `edit`, `comment` or `view` ([permissions](#permissions)) | the `permissions` option alone decides (`edit` by default) |
| `people.mention` | suggest people after `@` | `@` suggests none of your people |
| `people.notify` | hand you the people a posted comment mentions | nobody is notified; the mentions stay in the text |
| a `comments` or `commentChanged` listener | read the threads from the kit's KDM state, only while someone listens | your page hears nothing of the threads |

On your server, check every notice and every search again: the browser is not where you enforce
rights. Send a notice only to people the author may reach and only for a file they may comment on,
and limit how often one person can search and notify. Treat `message`, names and quotes as plain
text, never as markup.

### The events

- `comments` gives every thread of the document, oldest first, each time the threads change, and
  once when a listener is added. A change of the content alone does not emit it.
- `commentChanged` gives one entry per change since the previous list: `created` (a new thread, with
  its first comment), `replied`, `edited` (a comment's text or its mentions), `deleted` (a comment,
  or with no `commentId` the whole thread), `resolved`, `reopened`. Entries come in the order of the
  threads, whole-thread deletions last. The threads as they are when you start listening are not
  changes, and nothing is reported for changes made while nobody listened, so load the full list
  from `comments` when you start.
- `by` is the comment's `author` for `created`, `replied` and `edited`, left out when the comment
  has no author. Who resolved, reopened or deleted is not kept, so those entries have no `by`.
- `mentions` are the comment's, `[{ person, name, start, length }]`: the person's id as
  `people.mention` gave it, the name shown, and where `@Name` is in `body` (UTF-16 code units). A
  kit keeps mentions when its `Comment` type declares the field `mentions` (KitCommon CM-C13);
  a kit that does not declare it refuses a comment with mentions by name, and its events have no
  `mentions`.
- The events are heard only from an editor with `storage.documentData`: the embed reads the threads
  from the kit's KDM state. Every kit keeps one.
- Ids are `thread:<id>` and `comment:<id>`, made from the ids of the objects in the KDM state. The
  kits on the shared comment commands (Board, CAD, HTML, Note, Scene, Table) take these
  strings as they are and give the same ones in `comment.list` and the comments part, so you reply
  with the ids you heard. The other kits name threads and comments their own way in their commands
  and their comments part (Sheet by the thread's cell, `Sheet1!B4`; PDF by the annotation's name):
  take the ids for their commands from their `comment.list` ([Commands](#commands)).
- The events and `people.notify` are independent. Do not wait for one to act on the other. A
  comment written through `editor.commands.run` or by an agent emits the events once it is in the
  document (an agent's draft: when the person merges it), and sends no notice: only the comments
  panel asks for `people.notify`.

## L2: threads your page keeps

Your page can keep the threads in its own store and show them in its own UI, while the kit marks
where each one is. Give the `comments` option (the person clicked a marker) and serve
`comment.create` (the person started a thread at their selection); tell the kit your threads with
`editor.comments.show`, the whole list each time.

```ts
import { KitionEmbed, type EmbedCommentAnchor, type EmbedShownThread } from '@kition/sdk/embed'

type MyThread = { id: string; anchor: EmbedCommentAnchor; resolved: boolean; comments: Array<{ who: string; text: string }> }
const threads = new Map<string, MyThread>()
const shown = (): EmbedShownThread[] => [...threads.values()].map((t) => ({ id: t.id, anchor: t.anchor, resolved: t.resolved, count: t.comments.length }))

const editor = await KitionEmbed.mount(document.querySelector('#editor')!, {
  kit: { id: 'kit.note', url: 'https://kits.example.com/note-ui/' },
  file: { id: 'plan-2026', name: 'Plan.md' },
  storage, // as in L0
  identity, // and post, as in L1
  services: {
    // The person started a thread at their selection: keep it, anchor as given.
    'comment.create': async ({ anchor, text }) => {
      const thread: MyThread = await post('/api/threads', { fileId: 'plan-2026', anchor, text })
      threads.set(thread.id, thread)
      editor.comments.show(shown())
      return { thread: thread.id }
    },
  },
  // The person clicked a thread's marker in the document.
  comments: { activated: (threadId) => openInSidebar(threadId) },
})

for (const thread of await (await fetch('/api/threads?fileId=plan-2026')).json()) threads.set(thread.id, thread)
editor.comments.show(shown())
await editor.ready()

// Which of your anchors the kit still finds in the document now.
const found = await editor.comments.locate([...threads.values()].map((t) => t.anchor))
```

- The kit must anchor page-kept threads (it lists the capability `comment-anchors`). Of the 16 kits,
  Note does. With any other kit, `show` changes nothing, `locate` answers `false` for every anchor,
  and the kit keeps threads in its document as at L0 and L1.
- `comment.create` is offered only to a person with comment rights, and `text` is the comment the
  person wrote with it (at most 2,000 UTF-16 code units). Answer `{ thread: null }` when you made
  none. Without `comment.create`, Note writes new threads into its document instead.
- `show` marks the open threads; send the whole list after every change. It is sent again to a kit
  that opens again.

## People and identity

Kition has no accounts and keeps no table of users. The people in comments are your users, named by
your ids.

- **Ids go in and come out unchanged.** The id `identity.user()` gives is the `author` of what the
  person writes, and the ids `people.mention` gives are the `person` of each mention. The same
  strings come back in `comment.list`, in the events and in the comments part, so you look them up in
  your own user table. An agent and the person it acts for are two authors: `editor.commands.run`
  runs as the person's agent, and a comment it writes has the person's name and the `author`
  `agent:u_42` for the person `u_42` (`agent:<p>` for an id `person:<p>`). So neither changes the
  text of the other's comments, and one who may only comment does not delete what their agent wrote.
  An agent working headless writes as an agent too (`agent:local` for the person `kition mcp`
  serves).
- **A name is a snapshot.** Each comment keeps `name`, the person's name when they wrote it. The
  kit's panel shows that name (or the `author` id when there is none). The `comments` event adds
  `user`, your current name and avatar from `identity.users`; prefer it, so a renamed person shows
  their new name in your UI. Whose comment it is goes by the id. Only a comment whose author is a
  name and no id (read from a file that keeps names, below) goes by the name: it is the person's
  own when that name is their `identity.user()` name, so two people with the same name both own it.
  An agent owns none by its name.
- **Office files keep names, not ids.** A `.docx`, `.xlsx` or `.pptx` keeps each comment's author as
  the format does, by name: your user id is not written into the file. The kit keeps the id in the
  document's data (its KDM state, and the comments part, which gives it back when the file is read
  again). A thread read from a file that was changed outside Kition, or from a file someone sent,
  has the file's author name as its `author`, so `author` can be a name rather than one of your
  ids, and `identity.users` is asked for it. Answer what you know and leave the rest out.
- **Mentions keep your ids in the document's data.** `comment.add`, `comment.reply` and
  `comment.edit` take a comment's `mentions` (an edit replaces them). A file format gets only the
  name (`@Name`, or the format's own mention markup without ids); the comments part keeps each
  mention's `person`, the id `people.mention` gave, and gives it back when a file with comments is
  opened again and the comment's text is still the same.

### `identity.users` must answer by the id it was asked

The embed asks `identity.users(ids)` once for each author id it has not seen in this editor, and
matches your answer to the comments by `id`. Answer each person with exactly the id you were asked
for:

| What you answer | What happens |
| --- | --- |
| `[{ id: 'u_42', name: 'Ada Park' }]` for `['u_42']` | the comments by `u_42` get `user: { id: 'u_42', name: 'Ada Park' }` |
| another key for the same person (an email, a numeric id as a number, a fixed list) | no comment gets a `user`; your UI shows the snapshot `name` or the bare id, and a renamed person keeps their old name |
| nothing for an id you do not know (a name read from a file, an agent) | that author has no `user`, which is right |
| an error | the embed logs `identity.users failed` for that request and does not ask for those ids again in this editor |

Each id is asked for once per editor: a person renamed while the editor is open shows their new name
the next time the document is opened.

## Permissions

A person's mode is the stricter of the `permissions` option and `identity.permissions(fileId)`,
decided when the editor opens:

| Mode | The document | Comments |
| --- | --- | --- |
| `edit` | edited and saved | written, replied to, resolved; the people services are offered |
| `comment` | read-only; nothing is saved to the file | written, replied to, resolved; kept in the document's data (`storage.documentData`); the people services are offered |
| `view` | read-only | read only; `people.mention`, `people.notify` and `comment.create` are not offered |

Who may change which comment is one rule, by the person's mode, set for every kit by KitCommon
CM-C12 (in the [kit standard](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/common.md)). The shared comment commands and the
editor's comments panel apply it; the kits with comment commands of their own apply it in those
commands. No option of the embed changes it; to be stricter, give the person a narrower mode.

| Action | `edit` | `comment` | `view` |
| --- | --- | --- | --- |
| Write a comment, reply | yes | yes | no |
| Change a comment's text (`comment.edit`) | their own | their own | no |
| Delete a comment | any | their own | no |
| Delete a thread | any | only when every comment in it is theirs | no |
| Move a thread (`comment.move`) | any | only when every comment in it is theirs | no |
| Resolve, reopen | yes | yes | no |

- The comment commands apply it to every caller: the panel, your page's `editor.commands.run`, and
  `kition` headless, whose sessions have the `edit` role. Someone else's comment is refused as
  `invalid-params` (`… only its author …`), and every write in `view` mode as `read-only`.
- Your agent in the open editor (`editor.agentPort()`) is stricter: in `comment` and `view` mode it
  only reads, and every write it tries is refused as `read-only`, comments included.
- The panel shows only what the rule allows: Edit on the person's own comments, Delete on any
  comment in `edit` mode and on their own in `comment` mode.
- Without `identity.user`, no comment is the person's own, so only what the mode allows on any
  comment remains (in `edit` mode, deleting and moving).

These run in the person's browser. Check rights again on your server for every write and notice you
receive.

## Anchors

An anchor is where a thread is: one structure in every kit, `{ ids?, field?, range?, point?, area?,
page?, quote?, label?, time?, node? }`. It names `ids` (objects of the document), a `page`, or both.

- **Treat it as a token.** Store the anchor you are given and pass it back unchanged. Its ids and
  ranges point into the kit's own model: a range counts characters of a field your page never sees,
  and the kit moves the anchor as the text around it changes. Do not build an anchor yourself, and
  do not change its members.
- **Show `label` and `quote` to people.** `label` names the place ("B4", "Slide 3"); `quote` is the
  text the thread is on, or its beginning when the thread is on more. They are plain text, at most 500
  UTF-16 code units each.
- `area`, `time` and `node` are `since 0.2.6`: a rectangle in the units of `point` (a selection in an
  image), a time on a composition or sequence, and a node of a kit's own tree by its number (a layer
  in a design). A kit uses the members its documents have. A time is stored in ticks (254,016,000,000
  a second), and your page reads it so, in `comment.list`, in the events and in the comments part. An
  agent's tools write and read it in seconds (`1.5`); they convert it.
- An anchor's place can disappear (the text it was on was deleted). The thread stays; `comment.list`
  of some kits marks it `orphaned: true`, and `comment.goto` refuses it (`not-found`). In the events
  an anchor that names nothing is `null`.
- A member given as `null` (`"range": null`) is a member not given: the editor and the workspace
  store read it as absent.
- Experimental, since 0.2.5: `comment.add` and `comment.move` also take an anchor named by the text
  it quotes (`quote` with `prefix`, `suffix` or `occurrence`, and no `range`), in kits with text.
  The kit resolves it to the anchor a selection makes. It refuses a quote found nowhere, and a quote
  found in several places unless `prefix`, `suffix` or `occurrence` (counted from 1) picks one.

## Where the data lives

A thread is part of the document, not of your page. Where it is stored depends on the file:

| The file | Where the threads are | What you keep |
| --- | --- | --- |
| a format with comments: `.docx`, `.xlsx`, `.pptx`, `.pdf`, `.psd` | in the file, as the format's own comments (a PSD's notes); written when the document is saved | the file, and `storage.documentData`: the comments part mirrors the threads (`role: 'mirror'`), with your user ids and what the format has no place for (a PSD's note holds one text at a point: the thread's layers, resolved state and separate replies are in the part) |
| Kition's own formats (`.kboard`, `.ktable`, ...) | in the file | the file |
| a format without comments, as the kit's manifest names it (`collaboration.comments.home`): Note's `.md` and `.markdown`, HTML's `.html` and `.htm` and CAD's `.dxf` | in the document's data only: the comments part is their home (`role: 'home'`), and the KDM state holds them too. Kition writes no comment, id or hidden block into these files | the file and `storage.documentData`; without it, the threads last only while the editor is open |

- When the editor opens, the kit reads the file and the stored KDM state, and the file wins: if it
  was changed outside the editor, the document is the file's, its comments included.
- `since 0.2.6`, comments are the exception: the stored KDM state's threads stay when the file's
  format has no place for comments, or when the file has not changed since the KDM state was stored
  (so a commenter's threads survive reopening).
- Then the kit brings the stored comments part into the document once, whether or not the KDM state
  opened: a `home` part's threads win (threads missing from the document are made again under
  their ids, threads not in the part deleted); for a `mirror`, the file's threads stay and the part gives back only
  the user ids of authors and mentioned people, on the comments the file has. A `mirror` part makes
  no thread: a commenter's threads on a file with comments live in the KDM state (the part holds a
  copy). When that KDM state is not kept, or the file was changed outside the editor, those threads
  are not in the document, and the next commit writes a comments part without them.
- Store the document's data by file id, keep it with the file when the file is renamed or moved,
  and start a copy of the file without one. The KDM state is opaque bytes: do not read threads out
  of it. The comments part is yours to read; to change threads, run the comment commands.

## Commands

Every kit runs its comments through named commands with the same ids, for the comments panel, your
page, an agent and `kition` headless. Your page and an agent run them in one form, the same in every
kit ([KitCommon, CM-C2a](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/common.md#11-one-form-of-the-comment-commands-cm-c2a)):

| Command | Does | Parameters | Answers |
| --- | --- | --- | --- |
| `comment.list` | the threads | `resolved`, `author` (threads with a comment by this principal) and one filter of the kit's own by place | `{ threads: [{ id, anchor, resolved, orphaned?, comments: [{ id, author, name?, body, created?, mentions? }] }] }` |
| `comment.add` | starts a thread at `anchor` | `anchor`, `body`, `mentions?` | `{ id }`, the new thread's |
| `comment.reply` | adds a comment to thread `id` | `id`, `body`, `mentions?` | `{ id }`, the new comment's |
| `comment.edit` | replaces the text and mentions of comment `id` (its author only) | `id`, `body`, `mentions?` | `{}` |
| `comment.resolve` | resolves thread `id`; `resolved: false` reopens it | `id`, `resolved?` | `{}` |
| `comment.move` | moves thread `id` to `anchor` | `id`, `anchor` | `{}` |
| `comment.delete` | deletes comment `id`, or thread `id` with its comments | `id` | `{}` |
| `comment.goto`, `comment.next`, `comment.previous` | shows a thread in the editor (all kits but Table) | `id` (`comment.goto`) | `{ id, anchor }`; `{}` when Next or Previous finds no open thread |

- Ids are tokens too: use them exactly as the kit's `comment.list` gives them. They are `thread:…`
  and `comment:…`, the same strings as the `comments` and `commentChanged` events and the comments
  part.
- `comment.add` always takes its `anchor`: a call without one is refused, and what the person has
  selected is never used in its place.
- `comment.delete` with the id of a comment deletes that comment and leaves the others, the thread's
  first comment included; the thread goes with its last comment. With the id of a thread it deletes
  the thread and every comment in it.
- `comment.edit`, `comment.move` and `comment.delete` follow the [permission rule](#permissions).
- A comment is written as its caller, with the caller's own name, and dated when it is written.
  `author`, `name` and `created` of a write are for the editor's own person; an agent cannot give
  them.
- The kits' packages are being brought to this form. Until a kit's package has it, the kit's own
  page has what it takes and answers, and the
  [list of departures](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/common.md#111-departures-today) says how each one differs:
  Doc, Sheet and Slide answer `comment.list` with the bare list of threads, some kits name a comment
  as `comment` beside the thread's `id`, some answer a write with the ids it touched, and Table
  offers an agent no comment commands. Design and Music have no comments yet. Check the kit's catalogue (`editor.commands.list`)
  before you edit or delete.
- `comment.goto`, `comment.next` and `comment.previous` move the person's view, and every kit keeps
  them for the person: an agent's tools do not offer them.
- Some kits add their own: Doc's `comment.accept` and `comment.reject` (suggested changes), Sheet's
  notes (`comment.addNote`, `comment.showNote`, `comment.convertNotes`), PDF's markup kinds and review
  states. Each kit's page lists its commands and their parameters:
  [Note](https://developer.kition.ai/docs/kits/note), [Doc](https://developer.kition.ai/docs/kits/doc),
  [Sheet](https://developer.kition.ai/docs/kits/sheet), [Slide](https://developer.kition.ai/docs/kits/slide),
  [PDF](https://developer.kition.ai/docs/kits/pdf), and the [other kits](https://developer.kition.ai/docs/kits);
  for example [Note's `comment.list`](https://developer.kition.ai/docs/kits/note/commands/comment.list)
  and [`comment.add`](https://developer.kition.ai/docs/kits/note/commands/comment.add).

Run them in the open editor with `editor.commands.run`, as a step of the person's agent: it is an
undo step of the agent's, which the person's Undo does not take back ([KDM](kdm.md#undo-per-author)).
With `origin: 'system'` it is no undo step at all.

```ts
const { result } = await editor.commands.run('comment.list', { resolved: false })
// The one form is { threads }; the packages of Doc, Sheet and Slide still answer the bare list.
const threads = (Array.isArray(result) ? result : (result as { threads?: unknown } | null)?.threads) as Array<{ id: string }> | undefined
if (!Array.isArray(threads)) throw new Error(`comment.list answered no threads: ${JSON.stringify(result)}`)
if (threads.length) await editor.commands.run('comment.reply', { id: threads[0].id, body: 'Approved by legal.' })
```

Headless, the same commands run on the file with `kition serve` (`command.execute`,
[hosts.md](hosts.md)) and for agents with `kition mcp` (`<prefix>_run`, [agent.md](agent.md)).

## Errors

Six kits run the shared comment commands of Kition Base: Board, CAD, HTML, Note, Scene and Table.
A shared command that refuses says why: its message starts with a code
(`invalid-params: …`). Through `editor.commands.run` the message names the step first
(``step 0 (`comment.edit`) failed: invalid-params: …``); the agent tools give the code as `code`. The table
is the shared commands': the kits with comment commands of their own word their refusals their own
way.

| Code | When |
| --- | --- |
| `invalid-params` | `id` missing, or not a thread's (`thread:…`) or comment's (`comment:…`) id where one is expected; `anchor` missing; a parameter the command does not take (the message names the ones it takes); `body` empty or longer than 10,000 characters; `name` longer than 200; an `author`, a `name` or a `created` given by an agent, by a host's step or by `editor.commands.run`, whatever its value, the caller's own name included (only the editor's own person gives one), or a `created` that is not ISO 8601 UTC; an anchor not in the kit's form (the message gives the form); a change of someone else's comment that the [permission rule](#permissions) does not allow (`… only its author …`); `mentions` outside the body, inside a character, overlapping, or not covering `@` and the name, or given to a kit whose `Comment` does not declare them |
| `not-found` | no thread or comment with that id ("`comment.list` gives the ids"); an anchor naming an object or page the document does not have; `comment.goto` of a thread whose place is gone; (experimental) a quoted text the document does not have, with nearby text of the document when there is some |
| `invalid-value` | (experimental) a quoted text found in several places and not told apart, with up to ten of the places; an `occurrence` past the last |
| `read-only` | a person in `comment` mode ran a command that changes more than comments; a person in `view` mode changed anything; your agent in the open editor wrote anything in `comment` or `view` mode |
| `conflict` | (agent tools, with `basis`) another writer changed what the command depends on since the agent read it (a thread's resolution or anchor, a comment's text; for the delete of a whole thread every comment in it), such as a reply to a thread someone resolved, or the delete of a thread someone replied in; nothing ran |

Your services refuse by throwing an error with a `reason`, in your `services`:

```ts
'people.notify': async ({ people, message, anchor }) => {
  const answer = await fetch('/api/notices', { method: 'POST', body: JSON.stringify({ people, message, anchor }) })
  if (answer.status === 429) throw Object.assign(new Error('too many notices'), { reason: 'not-allowed' })
  return answer.json()
},
```

| `reason` | Use it when |
| --- | --- |
| `not-allowed` | the person may not do this (your rights check, your rate limit) |
| `no-gesture` | the request did not come from the person's action |
| `cancelled` | the person cancelled in your own dialog |
| `not-found` | a person or a thread you were asked about does not exist |
| `failed` | anything else; any error without one of these reasons is sent as `failed` |

A request whose parameters are malformed never reaches your service: the embed refuses it first.
A refused `people.mention` shows no suggestions; a refused `people.notify` leaves the comment
posted and tells the person nothing, so report it in your own UI if it matters; a refused
`comment.create` is reported to the person, unless its reason is `cancelled`. When the embed cannot read the threads for the events, it logs `could not read the comment
threads` once and emits nothing.

## Reference

### Events (`editor.on`)

`Since` is the first SDK version that has the member. Versions before 0.2.0 are not compatible
with 0.2.

| Name | Type | Description | Since | Example |
| --- | --- | --- | --- | --- |
| `comments` | `EmbedCommentThread[]` | Every thread, oldest first: `{ id, anchor, resolved, comments }`, each comment `{ id, author, name?, body, created?, mentions?, user? }`. Ids are `thread:<id>` and `comment:<id>` (since 0.2.9; before, the bare object ids). Emitted when the threads change and when a listener is added. Needs `storage.documentData` (since 0.2.9; before, `storage.replica`) | 0.2.0 | `editor.on('comments', (threads) => render(threads))` |
| `commentChanged` | `EmbedCommentChange` | `{ kind, threadId, commentId?, by?, mentions? }`, one per change since the last list; `kind` is `created`, `replied`, `edited`, `deleted`, `resolved` or `reopened`. Ids as in `comments`. Needs `storage.documentData` | 0.2.4 | `{ kind: 'replied', threadId: 'thread:02yS…', commentId: 'comment:02yT…', by: 'u_42' }` |

`EmbedCommentThread` and its parts:

| Member | Type | Description | Since |
| --- | --- | --- | --- |
| `id` | `string` | The thread's id, `thread:<id>`, as the shared comment commands take it (other kits: see [Commands](#commands)) | 0.2.0 |
| `anchor` | `CommentAnchor \| null` | Where it is; `null` when its stored anchor names no place | 0.2.0 |
| `resolved` | `boolean` | Resolved or open | 0.2.0 |
| `comments[].id` | `string` | The comment's id, `comment:<id>`, as the shared comment commands take it | 0.2.0 |
| `comments[].author` | `string` | Your user id as `identity.user` gave it; `agent:<id>` for an agent; a name for a comment read from a file | 0.2.0 |
| `comments[].name` | `string`, optional | The author's name when they wrote it | 0.2.0 |
| `comments[].body` | `string` | The comment's text, plain | 0.2.0 |
| `comments[].created` | `string`, optional | ISO 8601 UTC; left out when not known (a comment a file gives without a date) | 0.2.0 |
| `comments[].mentions` | `CommentMention[]`, optional | `{ person, name, start, length }`, `start` and `length` in UTF-16 code units of `body`; from a kit whose `Comment` declares `mentions` | 0.2.4 |
| `comments[].user` | `EmbedUser`, optional | `{ id, name, avatar? }` as `identity.users` answered for `author` | 0.2.0 |

`CommentAnchor` (pass it back unchanged):

| Member | Type | Description | Since |
| --- | --- | --- | --- |
| `ids` | `string[]` | 1 to 256 objects the thread is on | 0.2.0 |
| `field` | `string` | The object's field it is in | 0.2.0 |
| `range` | `{ start, end }` | A range of text or cells in `field` | 0.2.0 |
| `point` | `{ x, y }` | A point in document units, on the object or the page | 0.2.0 |
| `page` | `string` | The page, slide, sheet or artboard, by id | 0.2.0 |
| `quote` | `string` | The text it is on, or the beginning of it: at most 500 UTF-16 code units | 0.2.0 |
| `label` | `string` | A short name of the place, at most 500 UTF-16 code units | 0.2.0 |
| `area` | `{ x, y, width, height }` | A rectangle in the units of `point` | 0.2.6 |
| `time` | integer | A time in ticks (an agent's tools give seconds) | 0.2.6 |
| `node` | integer | A node of the kit's own tree | 0.2.6 |

### What you implement (`identity`, `services`)

Each of them may answer at once or with a promise.

| Name | Type | Description, and without it | Since | Example |
| --- | --- | --- | --- | --- |
| `identity.user` | `() => EmbedUser \| Promise<EmbedUser>` | The person, `{ id, name, avatar? }`: the author of what they write. Without it, comments carry no id of yours | 0.2.0 | `user: () => ({ id: 'u_42', name: 'Ada Park' })` |
| `identity.users` | `(ids: string[]) => EmbedUser[] \| Promise<EmbedUser[]>` | Other people by id, for `user` in the events; answer each with the id asked; each id asked once per editor. Without it, the events have no `user` | 0.2.0 | `users: (ids) => directory.lookup(ids)` |
| `identity.permissions` | `(fileId: string) => { mode } \| Promise<{ mode }>` | `edit`, `comment` or `view`, asked each time the editor opens; the stricter of it and the `permissions` option applies. Without it, the option alone decides | 0.2.0 | `permissions: async () => ({ mode: 'comment' })` |
| `services['people.mention']` | `({ query, limit? }) => { people: KitPerson[] } \| Promise<…>` | People the person may see, matching `query` (what follows `@`, one line, at most 256 UTF-16 code units); at most `limit` (1 to 100; the panel asks for 20). Offered with comment rights only. Without it, `@` suggests none of your people | 0.2.0 | `({ query }) => ({ people: [{ id: 'u_7', name: 'Bo Chen' }] })` |
| `services['people.notify']` | `({ people, message, anchor? }) => { notified: string[] } \| Promise<…>` | The people a posted comment mentions (1 to 256 ids), `message` its text (at most 2,000 UTF-16 code units; the panel shortens a longer comment), `anchor` the thread's place. Asked once per posted comment, reply or edit that mentions people (an edit: only the people it adds, in kits that keep mentions). Offered with comment rights only. Without it, nobody is notified | 0.2.0 | `({ people, message }) => ({ notified: people })` |
| `services['comment.create']` | `({ anchor, text? }) => { thread: string \| null } \| Promise<…>` | L2: the person started a thread at `anchor`; keep it and answer its id. Kits with `comment-anchors` only (Note) | 0.2.0 | see [L2](#l2-threads-your-page-keeps) |
| `comments.activated` | `(threadId: string) => void` | L2: the person clicked the marker of a thread you showed | 0.2.0 | `activated: (id) => openInSidebar(id)` |

`KitPerson` is `{ id, name, avatar? }`; the panel uses `id` and `name`.

### What you call (`editor`)

| Name | Type | Description | Since | Example |
| --- | --- | --- | --- | --- |
| `editor.mode` | `'edit' \| 'comment' \| 'view'` | The person's mode, as decided when the editor opened | 0.2.0 | `if (editor.mode === 'view') hideCommentButton()` |
| `editor.commands.run` | `(id, params?, options?) => Promise<{ command, changed, result, saved? }>` | Runs a command, `comment.*` included, as a step of the person's agent | 0.2.0 | `editor.commands.run('comment.list', {})` |
| `editor.comments.show` | `(threads: EmbedShownThread[]) => void` | L2: your threads for the kit to mark, `[{ id, anchor, resolved, count }]`, the whole list each time | 0.2.0 | `editor.comments.show(shown())` |
| `editor.comments.locate` | `(anchors: EmbedCommentAnchor[]) => Promise<boolean[]>` | L2: whether the kit finds each anchor now; all `false` from a kit without `comment-anchors` | 0.2.0 | `await editor.comments.locate([thread.anchor])` |

The full embed reference, with every other option and member, is the
[embed reference](../platform/reference/embed.md); the services' wire format is section 7k of the
[Kit UI protocol](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/ui-protocol.md).
