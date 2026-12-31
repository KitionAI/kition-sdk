---
layer: architecture
summary: How a Kition integration fits together: the pieces, the open-edit-save path, and the reason for each design decision, from the iframe to roles.
read-when: You plan an integration and need what you build on your side, what the kit and Kition provide, and why, before you read a guide.
deeper: embed.md, hosts.md, document-data.md
---

# Architecture: how an integration fits together, and why

This page is the map. It names the pieces of an integration, shows how they talk when a document
is opened, edited and saved, and gives the reason for each main design decision, so you can tell
what to build on your side and what to expect from ours. The guides it links to have the details.

There are two ways in: the **embedded editor**, a kit's single-user editor with its WebAssembly
engine in an iframe of your page, and **headless**, the `kition` command line and the kits'
executables on your machine or server. Nothing runs on a Kition server: there is no Kition account,
and no Kition service is in the path of your files or your users. The only downloads are the
packages themselves, from the npm registry: the kit packages you serve from your own CDN, and the
kits `kition` installs (`kition kit install`, or `kition mcp` on first use).

![The pieces of a Kition integration: your page with the embed and the kit editor in an iframe, your servers, your kit CDN, and the headless path through the kition command line](images/architecture.svg)

Inside every kit are three layers, each with a page of its own: [KHP](khp.md), how an agent talks
to a kit; [KCA](kca.md), what an agent can read and change; and [KDM](kdm.md), how a document is
stored. The ideas that run through all of them are in [one way for each thing](one-way.md).

## The pieces

| Piece                                    | Where it runs                                    | Who provides it                                             | What it does                                                                                                                                                                                  |
| ---------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Your app**                             | your page and your servers                       | you                                                         | Your UI, your users, your files, your permissions                                                                                                                                             |
| **The embed**, `@kition/sdk/embed`       | your page                                        | the SDK (npm)                                               | `KitionEmbed.mount` puts a kit's editor in an element. It calls the providers you implement and gives you methods and events ([embed.md](embed.md))                                           |
| **A kit's editor**                       | an iframe from the kit's own origin              | the kit's npm package `@kition/<kit>`, served from your CDN | The editor's UI and the kit's engine, compiled to WebAssembly. It holds the open document                                                                                                     |
| **The Kit UI protocol**                  | between the embed and the iframe (`postMessage`) | the SDK                                                     | Every request the editor makes of its host, and every request the host makes of the editor ([reference](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/ui-protocol.md))                                                |
| **Your providers and services**          | your page                                        | you                                                         | `storage` (the file and its version), `identity` (who the person is, who others are, what the person may do) and host services such as `people.mention` and `people.notify`                   |
| **`kition`**, the command line           | your machine or your server                      | the SDK (`@kition/cli`)                                     | Installs kits and runs them without a page: `kition serve` for programs (JSON lines), `kition mcp` for agents (MCP), `kition gateway` for your own app that shows editors ([cli.md](cli.md))   |
| **A kit's executable**, `kition-<kit>`   | started by `kition`                              | the kit's npm package `@kition/<kit>-<platform>`            | The same engine, built natively. It speaks the [Kit Process Protocol](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/kit-process-protocol.md) and reads and writes files only through its host                         |
| **The Script API**, `@kition/sdk/script` | your page or Node                                | the SDK                                                     | The document as typed objects, on an open editor or on a headless kit ([script.md](script.md))                                                                                                |

## Opening, editing and saving a document

![Sequence of calls between the person, the kit editor, the embed, your page and your server while a document is opened, edited, commented on and saved](images/open-edit-save.svg)

1. **Open.** `KitionEmbed.mount` asks your `identity` what the person may do with the file and
   who they are, reads the file through your `storage` (its bytes and a version), starts the kit's
   iframe and hands it the bytes, the mode and the person. If you keep document data
   (`storage.documentData`, by your `file.id`), the kit asks for the stored KDM state and comments
   part (`host/kdmStateRead`) and opens the file with them
   ([what the KDM state is](#the-file-is-the-document)). `editor.ready()` resolves when the
   document is shown.
2. **Edit and comment.** The kit tells the embed each change (`changed` event). While the person
   types `@` in a comment, the kit asks your `people.mention` service; when they post a comment
   that mentions people, it calls your `people.notify` once. The embed reads the comment threads
   from the kit's KDM state, asks `identity.users` for the names of authors it has not seen, and
   emits `comments` and `commentChanged`.
3. **Save.** The person's Save (or your `editor.save()`) reaches your `storage.write` with the
   version the editor read. If the file changed elsewhere since, you refuse with
   `EmbedConflictError`: nothing is overwritten, the save fails, and your page hears `conflict`.
   After the file is written, the kit commits the KDM state it saved with and the comments part
   (`host/kdmStateWrite`, your `documentData.commit`). A commit that fails does not undo the save,
   and your page has already heard `saved`: the kit warns the person that the document's data was
   not kept. A commit you refuse as a conflict (`EmbedConflictError`) leaves the file saved; the
   kit tells the person and keeps its notice after the save, commits no data until they keep their
   edits or reload, and your page hears `conflict` ([document data](document-data.md#one-commit-one-version)).
4. **While open.** The kit asks `storage.stamp` for the file's current version. When it moved on
   (an agent saved the file, another tab did), the kit offers to reload.

## Why it is built this way

Each decision below is something you can check against the behaviour of the SDK as it is.

### An editor is a kit in an iframe that speaks a protocol

**What.** The editor runs in an iframe served from the kit package's own origin, sandboxed
(`FRAME_SANDBOX`), and talks to your page only through the Kit UI protocol. The protocol's
handshake is bound to exactly that origin.

**Why.**

- *Isolation.* Served from an origin that is not your page's, code in the iframe cannot reach your
  page's cookies, storage or session, and your page's code cannot reach into the editor. The kit sees one file: its document's bytes, under the
  document's name. A request for any other path is refused (`not-allowed`), and what the kit
  writes under another name (an export) becomes a new file only through your `storage.create`.
- *Any host.* The protocol is the whole contract, so the same kit package runs unchanged in your
  page and in the editor page of `kition gateway`. A host is whatever answers the protocol.
- *Same kit everywhere.* There is no "embed edition" of a kit. A fix to a kit reaches every host
  when the host serves the new package.

**For you.** Serve the kit packages from an origin that is not your page's, and answer only what
the protocol asks. The [embed reference](../platform/reference/embed.md) section 3 lists the
headers the kit origin needs.

### You implement the host services; Kition keeps no files and no accounts

**What.** The editor asks its host for everything that belongs to your product: the file and its
version (`storage`), the person and their mode (`identity`), the people they may mention and how to
notify them (`people.mention`, `people.notify`), and the rest of the host services (renaming,
attachments, the clipboard, ...).

**Why.**

- *Your storage.* Files stay where your product keeps them, under your access control, backups and
  retention. The SDK has no file store of its own to sync with yours.
- *Your users.* People are your users. The id `identity.user()` gives is written as the author of
  that person's comments, and the ids `people.mention` gives are the ids a comment's mentions
  carry, unchanged, so you look them up in your own user table. There is no Kition account and no
  mapping table.
- *Features follow what you serve.* A service you do not implement is a feature the editor does
  not offer: without `people.mention`, typing `@` suggests none of your people; without
  `storage.create`, exports are refused. Nothing falls back to a store of Kition's.

**For you.** Implement `storage.read`, `storage.write` and `storage.stamp` (or `storage.info`) to
open and save a file. Everything else is optional and adds a feature.

### The file is the document

**What.** The document is the file in its own format: `.docx`, `.xlsx`, `.pptx`, `.pdf`, `.psd`,
`.md`, `.html`, `.dxf`, or one of Kition's own formats (`.kboard`, `.ktable`, ...). What the format
can hold is written into the file, in the format's own way: the comments of a `.docx` file are
the format's own comments. What it cannot hold is kept beside the file, by the host, one part per kind of data:
the KDM state and the comments part (`comments.json`), committed together
(`storage.documentData`), the person's view state (`storage.viewState`), the KDM state's pictures
and media (`storage.blob`).

**The KDM state** is the kit's working model of the document: the [KDM](kdm.md)'s table of
objects with its version, as the open editor holds it and as the host stores it beside the file
(an opaque snapshot, `{ snapshot, blobs, fileStamp }`). It holds the ids of the document's objects,
its comment threads and its current version. It is not a cache: a format with no
place for object ids (`.md`, the paragraphs of a `.docx`) opened without it gets new ids, so what
refers to the document's objects (links to an object, the checkpoints' objects) no longer matches
them. Together with the comments part, it is the only place of the threads of a file whose format
has no comments and of a person in `comment` mode, who saves no file. The kit reads and
writes it through the Kit UI protocol (`host/kdmStateRead`, `host/kdmStateWrite`, capability
`kdm-state`); `editor.kdmStateVersion()` gives its version, `null` when the kit keeps none. When
reading the stored data fails (`documentData.read` throws) or its snapshot does not open, the file
opens all the same, and for the rest of that session the kit writes no document data over what is
kept (the file still saves), so a retry or a newer kit can read it; the kit tells the person that
the document's comments and history are not shown and will not be overwritten. An answer the kit
cannot use is treated the same way
([document data](document-data.md#when-the-data-does-not-read)).

**Why.**

- *No lock-in.* The file opens in any other program that reads its format, and nothing in it
  depends on Kition.
- *Standard formats stay standard.* Kition writes no document id, comment or hidden block into a
  format that has no place for them: a `.md`, `.html` or `.dxf` file keeps only what its format
  says. The comment threads of such a file live in its comments part, which is their home: the
  kit brings its KDM state in line with it each time it opens the file.
- *The file wins.* A file in Kition's container format holds no history, view state, preview,
  save time or writer name, so a document saved again unchanged is the same bytes. When the file
  changed outside the editor, the kit takes the file in.

**For you.** Keep the file as the record. Keep the document data if people comment on files whose
format has no comments (`.md`, `.html`, `.dxf`), or comment in `comment` mode: without
`storage.documentData` those comments do not survive closing the editor. Its comments part is
public JSON (`kition-comments/1`), which your server can read for an inbox or search. [Data architecture](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/data-architecture.md)
has the layers of a Kition file.

### One set of commands for people, programs and agents

**What.** Each kit has one catalogue of named commands with parameter schemas (`text.insert`,
`comment.add`, `file.export`). The editor's menus and shortcuts run them; `editor.commands.run`
runs them in your page; `kition serve` runs them as `command.execute`; agents run them with
`<kit>_run` over MCP; scripts call them through the object model. Command ids follow one naming
rule across the 16 kits, and a value has one name and one unit wherever it is read or written.

**Why.**

- *One behaviour.* A command does the same thing whoever calls it, so what an agent did is what a
  person could have done, and it is one undo step (an agent's step is undone in the agent's own
  undo scope, [KDM](kdm.md#undo-per-author)).
- *Testable.* A command takes a document and parameters and gives a changed document and an
  answer, so each one can be tested headless, without a browser.
- *Learnable.* A shared action has one id in every kit (`edit.delete`, `comment.add`), so what you
  wrote for one kit works in the next. The comment commands have one form in every kit too; the
  kits whose packages do not have it yet are listed with them ([Comments](comments.md#commands)).

**For you.** Read commands from the kit's catalogue (`editor.commands.list`, `command.list`, the
[generated reference](integration-reference.md)) rather than from the menus.

### One engine, in the browser and headless

**What.** Each kit's engine is one Rust code base, built twice: to WebAssembly for the editor (and
for `@kition/sdk/script` in Node) and natively as `kition-<kit>` for `kition`.

**Why.** A document opens, lays out and saves the same way in the person's editor and on your
server, so an agent working headless sees what the person sees, and a file a script wrote opens in
the editor as written. Headless needs no browser on your servers.

**For you.** Choose the way in by where the work happens, not by features: what a kit does in the
editor it does headless, apart from what needs a screen (selection, scrolling, the comments panel).

### One writer at a time: versions and conflicts, not merges

**What.** The SDK's editors are single-user. A document's changes apply in one order. Every save
carries the version it read, and a save over a newer version is refused, never merged
(`EmbedConflictError` in the page, `file_conflict` headless). A document-data commit names the
data version it read too: in your page, and on a workspace for every writer (an editor, a headless
save, a draft's merge), by the store's commit generation. An agent's edits can go to a draft,
which a person merges as one step; the merge refuses fields both sides changed since the draft
began. Several people editing one document at the same time is not something the SDK does: one
editor writes a file at a time.

**Why.**

- *Plain files.* Without merging, a document needs no merge metadata: the model is a plain table of
  objects, and the files are plain files.
- *No silent loss.* A conflict is shown to the person or the program; the other change is kept.
- *Predictable for agents.* An agent's write after a change made outside it is refused once, so it
  reads again before it edits by ids it read earlier ([agent.md](agent.md#what-others-changed)).

**For you.** Make `storage.write` compare `expectedVersion` with the file's current version and
throw `EmbedConflictError` when they differ. Do not open the same file in two editors for one
person and expect them to merge.

### A comment's anchor is an opaque token

**What.** Where a comment thread is attached, its anchor, is one structure in every kit: object ids
of the document, a field, a range in that field, a point, a page, a quoted text and a label (and,
from 0.2.6, an area, a time and a node).

**Why.** The ids and ranges point into the document's own model, which your page does not hold:
a range counts characters of a field you never see, and the kit moves the anchor as the text
around it changes. Only the kit can resolve it, so the anchor is a token: you store it and pass it
back unchanged. `label` ("B4", "Slide 3") and `quote` are for showing to people.

**For you.** Never build or edit an anchor's members yourself. To show where a thread is, show its
`label` or `quote`. [Comments](comments.md) has the rest of the comments integration.

### Roles are enforced in the frame and at the host boundary

**What.** A person's mode is `edit`, `comment` or `view`: the stricter of the `permissions` option
and `identity.permissions(fileId)`. The kit gets the mode when it opens: in `comment` and `view` it
refuses every edit of the content, and in `comment` it runs only its comment commands. The embed
checks again at the boundary: in `comment` and `view` it refuses the kit's saves (`not-allowed`),
it offers each host service only when the mode allows it (comments, mentions and notices need
comment rights; inserting a picture or renaming needs edit rights), and the agent port refuses
writes (`read-only`), comment writes included. Which comments a person may change, delete or move
follows one rule by mode, KitCommon CM-C12, which the shared comment commands and the editor's
comments panel apply ([Comments](comments.md#permissions)).

**Why.** The kit knows which of its commands change the content, so it hides and refuses them in
its own UI. The boundary is the part your page controls: even a kit that failed to refuse an edit
cannot write your file or reach a service the mode does not allow.

**For you.** Both checks run in the person's browser. Check the person's rights again on your
server for every write and every notification.

## Where a document's data lives

| Data | In your page (embed) | Headless (`kition`) |
| --- | --- | --- |
| The document | your `storage`, by file id | a file in the workspace folder |
| The KDM state, the kit's working model of the document | `storage.documentData`'s `kdmState`, by file id (its pictures and media inside it, or in `storage.blob` by hash), committed with the comments part; none without it | the workspace's document data, `.kition/data/<fileId>/state.bin` (kept by `kition gateway` for its editors; a headless kit rebuilds it from the file each time it opens it) |
| The comments part: the threads as `comment.list` reads them, the home of the threads of a file whose format has no comments | `storage.documentData`'s `comments`, by file id, committed with the KDM state | `.kition/data/<fileId>/comments.json`, written with `state.bin` in one commit (by `kition gateway` for its editors, and by `kition mcp` and `kition serve` when they save) |
| The person's view state (where they were, zoom, open panels) | `storage.viewState`; for the session only without it | kept by `kition gateway` for its editors, in its own data folder for the workspace, never in the workspace; none for a headless kit |
| An agent's draft | in the open editor | the file's document data, `.kition/data/<fileId>/drafts/` |

## Without a page: headless and agents

`kition serve --workspace <folder>` runs the installed kits for one folder: your program sends
JSON lines on its standard input (`documents.open`, `command.execute`, `documents.save`) from any
language ([hosts.md](hosts.md)). `kition mcp` gives an agent the same commands as MCP tools
([agent.md](agent.md)). `kition gateway` serves one workspace to your own app when it also shows the
editors, so an agent's edit of an open file appears in the editor at once
([gateway-page.md](gateway-page.md)). In each, the kit never sees a path: it reads and writes the
file through `kition` by handle, inside the workspace, and a save commits only while the file is
the version the kit read.

An agent can also work in the editor open in your page, through `editor.agentPort()`: it gets the
same tools on the open document, edits no more than the person may, and its edits go to a draft
the person reviews ([embed.md](embed.md)).
