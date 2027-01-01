---
layer: guide
summary: Mounting a kit editor in your page with @kition/sdk/embed: storage and identity providers, editor or viewer mode, links and shortcuts, agent drafts, agentPort.
read-when: You embed a kit editor in your web page and need what to pass to mount, which mode to choose, or how your agent works in the open editor.
deeper: ../platform/reference/embed.md, viewer.md, url.md, comments.md, document-data.md
---

# Embed: kit editors in your page (`@kition/sdk/embed`)

The full reference is [the embed reference](../platform/reference/embed.md). This page is the SDK view: what a customer
wires up, and where it sits in the Kition kit platform.

```ts
import { KitionEmbed } from '@kition/sdk/embed'

const editor = await KitionEmbed.mount(element, {
  kit: { id: 'kit.note', url: 'https://kits.example.com/note-ui/' }, // the kit package you host
  file: { id: 'plan-2026', name: 'Plan.md' },
  storage,             // your StorageProvider: read, stamp, write (versioned), create, documentData
  identity,            // your IdentityProvider: user, users, permissions
})
```

- **Kit packages** are static folders. `npx -y @kition/cli kit export note --out kition`
  ([cli.md](cli.md#kits-for-a-web-server-of-your-own)) writes `kition/note-ui/`, the kit's editor,
  and `kition/resources/`, the fonts and other files the kits bring, once for every kit you export
  (none is written for a kit that brings no such files).
  Host that folder as it is on an origin of its own with the policy in
  [the embed reference](../platform/reference/embed.md) section 3. The npm package `@kition/<kit>`
  ([distribution.md](distribution.md#kit-packages-and-the-kit-index)) holds the editor alone, without
  `resources/`.
- **Storage** is yours. A write carries the version it read; refuse a stale one with
  `EmbedConflictError`, and answer `stamp` with the current version, so an edit made elsewhere (an
  agent's save) is never written over. The editor writes one save at a time, each over the
  version the one before it wrote, and does not write the same bytes twice in a row, so a stale
  version always means the file changed elsewhere.
- **Document data** is yours too, beside the file: `storage.documentData` keeps each document's KDM
  state ([what it is](architecture.md#the-file-is-the-document)) and comments part, committed together (`read(fileId, parts)` answers the parts and a
  version; `commit(fileId, parts, { fileVersion, expected })` writes them all or none, and throws
  `EmbedConflictError` when the version moved on). The comments part (`kition-comments/1`) is public
  JSON you can read for an inbox or search without starting the kit; for a file that cannot hold
  comments (`.md`) it is the record of the threads, which the KDM state also holds. Without
  `documentData` such comments last only the session: the kit tells the person so once, at their
  first comment, in `comment` and `edit` mode alike, and opens a new, unsaved document of such a
  format with commenting off. It replaces `storage.replica`, which `mount` now refuses.
  Leave the parts out of `read` only when nothing is kept; throw when what you keep cannot be read:
  the file opens all the same, the kit writes no data over yours for the rest of that session, and
  tells the person. An answer the kit cannot use (a comments part that does not check, a KDM state
  that is not complete, a blob your blob store lacks or fails to give) is treated the same way; a
  comments part that checks is still brought in when only the KDM state cannot be read. Before any
  read (a new file's first save) the editor commits only when your `read` says nothing is kept,
  and after a read that failed it commits nothing. A `commit` that throws does not
  fail the save (`saved` has fired); the kit warns the person that the data was not kept. A conflict
  refused during a save (`EmbedConflictError`) is heard by your page (`conflict`), and the kit's
  conflict notice stays after the save: keeping the edits reads the data again and commits, and
  reloading reads the current data.
- **Comment ids** in the `comments` and `commentChanged` events are `thread:…` and `comment:…`. The
  six kits on the shared comment commands (Board, CAD, HTML, Note, Scene, Table) take the
  same strings, so you reply with the ids you heard; the other nine name threads and comments their
  own way in their commands ([Comments](comments.md#commands)).
- **Identity and permissions** are yours: `edit`, `comment`, or `view` per person and file.
  [Comments](comments.md) shows how your people, mentions and notices reach the kits' comments.
- **One editor per document**: the embed does not co-edit.

- **Checks**: `editor.check()` lists what the kit finds wrong with the document (`{ code,
  severity, target, message, fix? }`, errors first); `editor.check({ draft: true })` checks the
  agent's draft.

## Two modes: an editor, or a read-only viewer with your assistant

One integration shows a file in two ways, and your permissions decide which one a person gets.

| | **Editor** | **Viewer** |
| --- | --- | --- |
| The person | edits the document | reads it, and asks your assistant about it |
| Mode | `edit`, the default | `view`: the stricter of `permissions` and `identity.permissions(fileId)` |
| Interface | the kit's full toolbar, the default | `ui: { toolbar: 'none' }`: the document without the kit's ribbon tabs |
| Your agent (`agentPort`) | reads and edits: a draft the person reviews, or live | reads only: every write is refused with `read-only`, and there is no draft |
| Your storage | `read`, `stamp`, `write`, `create` | `read` and `stamp`: saves are refused |

Give `kits`, the kit packages you host with the extensions each opens, instead of one `kit`: the
file's name picks the package, and your permission check picks the mode per person and file. The
same file then opens as an editor for people who may edit it and as a viewer for everyone else.
How much interface to show is a separate setting (`ui`).

```ts
import { KitionEmbed, type EmbedKitRoute } from '@kition/sdk/embed'

const kits: EmbedKitRoute[] = [
  { id: 'kit.doc', url: 'https://kits.example.com/doc-ui/', extensions: ['.docx'] },
  { id: 'kit.sheet', url: 'https://kits.example.com/sheet-ui/', extensions: ['.xlsx', '.xls', '.csv'] },
  { id: 'kit.note', url: 'https://kits.example.com/note-ui/', extensions: ['.md'] },
]

const file = { id: 'offer-17', name: 'Offer.docx' }
const mode = (await mayEdit(me, file.id)) ? 'edit' : 'view' // your permissions
const editor = await KitionEmbed.mount(element, {
  kits,
  file,
  storage,
  identity: { user: () => me },
  permissions: { mode },
  ui: { toolbar: mode === 'view' ? 'none' : 'full' }, // a viewer without the ribbon tabs
})
```

- `identity.permissions(fileId)` may decide the mode instead; the stricter of it and
  `permissions` applies, and `editor.mode` tells which one the person got. There is no switch from viewing to editing in
  place: to let a person edit, destroy the viewer and mount the file again with their new mode.
- A file no listed kit opens rejects `mount` with `EmbedError` `unsupported-file`; offer a
  download instead. `kitForFile(name, kits)` answers the same question before you mount.
- For pages that only preview files, `KitionViewer.mount` is the short form: view mode and no
  toolbar are fixed, its storage needs only `read` and `stamp`, and its handle has no `save`,
  draft or commands ([viewer.md](viewer.md)).
- An allowed export in `KitionEmbed.mount` can create a file through `storage.create`; in `view` and
  `comment`, only once the person has done something in the page.
  `KitionViewer` supplies read-only storage.
- The chat is your page's: a panel next to the viewer, your model on your server. The agent port
  gives that model the document: `<prefix>_inspect` (the document as JSON and a picture of it),
  and, where the kit offers them, `<prefix>_query` (its objects) and `<prefix>_check` (what the
  kit finds wrong with it). Relay it to your server with `relayAgentPort(editor.agentPort(),
  transport)`.
- In `view` and `comment`, `<prefix>_commands` lists available reading commands. A command needs
  an explicit `mutates: false` in the kit's catalogue. Undo and Redo always count as edits.
  `<prefix>_run` checks every step before running any. Where the kit offers `<prefix>_batch`,
  it can load objects or run one reading command followed by loads. Reads use the open document
  without saving or opening a draft. Writes and commands without a read declaration answer
  `read-only`, including when the agent asks for a draft.

### Display permissions

Pass `display: { permissions: { download: false, export: false, share: false, copy: false },
watermark: { text: 'Reader · Confidential' } }` to either mount. Export includes print. Copy
defaults to allowed. With it off, the connected frame blocks clipboard writes, copy, cut and
drag-out of document content. Users can still edit the shell’s search text, take screenshots,
and ask the host’s assistant to read the attachment. The repeated watermark is a deterrent
drawn on the page and included in the shell’s print job. Protect the original file at the host’s storage endpoint.

Use `ui: { panels: [] }` on an embed to reclaim the space of both panel columns.

Example: [examples/viewer-chat](../../examples/viewer-chat) is a page with attachments, a viewer
and a chat panel; its server relays the assistant to the open viewer.

## Your own menus

`ui` decides what the editor shows and in which order. A person needs no configuration: with
`customize` they right-click a button to add it to the quick access bar or hide it.

```ts
const editor = await KitionEmbed.mount(element, {
  kit, file, storage, identity,
  ui: {
    modes: { default: 'menus' }, // one row of menus; 'classic' is the ribbon
    hide: ['command:file.export'], // refused on every path
    add: [
      { id: 'ticket', place: 'menu:Tickets', label: { 'en-US': 'Link a ticket…' } },
      { id: 'warning', place: 'popup:slash', label: { 'en-US': 'Warning box' }, command: 'callout.insert', params: { kind: 'warning' } },
    ],
    layout: {
      'menu:Insert': ['command:table.insert', '---', '*'], // the table first, then the rest
      quick: ['command:format.bold'],
    },
    personal: await loadChoices(person.id, 'kit.note'),
    customize: (personal) => saveChoices(person.id, 'kit.note', personal),
  },
})
editor.on('action', ({ id }) => id === 'ticket' && openTicketPicker())
```

- To forbid a command, use `hide` or `disable`. `layout` only tidies: the command still runs from its
  key, and a person may put it back.
- Store `personal` as it comes and give it back unread. Without `customize` a person can change nothing.
- `await editor.places()` lists the ids of the menus, pop-up menus and commands to name in `layout`.
- `layout`, `personal.layout` and buttons in pop-up menus need a kit whose menus follow lists (it lists
  `ui-layout`; `places()` rejects from one that does not).

The entries of a list, and the rules, are in the
[UI protocol, section 9a](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/ui-protocol.md).

## Links, web addresses, and your shortcuts

A kit opens no window itself. Give the storage provider the callbacks and the kit offers what they
serve; leave them out and it shows links as plain text:

```ts
const storage = {
  ...files,
  resolveLink: (fromFileId, link) => workspace.resolve(fromFileId, link), // { fileId, name, kitId, version, path } | null
  open: (fileId, view) => app.openTab(fileId, view),                       // { opened }
  openUrl: async (url) => ({ opened: await app.confirmAndOpen(url) }),     // show the full address first
}
const editor = await KitionEmbed.mount(element, { kit, file, storage, shortcuts: ['Cmd+S', 'Cmd+J'] })
editor.on('shortcut', (key) => app.runShortcut(key))
```

- `link` is `{ path?, name?, fileId? }`. The path decides: resolve `path` (or `name`) first, and
  use `fileId` only when the path no longer resolves and the id is one you gave, to follow a file
  you renamed or moved (ignore a `fileId` you did not give). Answer the target with its `fileId`
  and current `path`: the embed opens that `fileId` with your `open` and tells the kit only whether
  it opened. The link in the document is not rewritten. A link never names the target's `docId`.
- The embed calls them only from a person's gesture in the kit and passes `openUrl` only
  `https:`, `http:`, and `mailto:` addresses; asking the person before opening an address is the
  page's job.
- `shortcuts` are keys the kit forwards instead of handling (`shortcut` event). List `Cmd+S` only
  if the page saves itself with `editor.save()`.

## The agent's draft, reviewed in your page

An agent edits a **draft** of the document; the person sees what it changes and merges or discards
it. The `draft` event says when the draft opens, changes, is ready for review, or closes:

```ts
editor.on('draft', async ({ state }) => {
  if (state !== 'ready') return hideReview()
  const { summary, before, after } = await editor.draft.compare({ maxSize: 640 })
  showReview(summary, before, after) // created / changed / deleted objects, and PNGs of both sides
})
mergeButton.onclick = () => editor.draft.merge()     // one undo step of the person's, its changes the agent's
discardButton.onclick = () => editor.draft.discard() // the document stays as it is
```

- Call `merge()` and `discard()` only from the person's click, never from an agent's or a model's
  output (the Kit UI protocol requires it). A person who may not edit cannot (`EmbedError` `read-only`).
- `state()` answers `none`, `open`, or `ready`; a kit without drafts answers `none` and refuses
  `compare`, `merge`, `discard` (`unsupported`); there is nothing to merge without a draft
  (`no-draft`).
- The draft's comparison needs the kit's schema; the embed reads the one the kit package ships
  (`model/schema.json`; serve it with the package, readable by the page), else loads it from
  `@kition/sdk/script`'s generated kits, or pass `kit.schema` yourself.

## Your agent in the open editor (`editor.agentPort`)

Your agent (on your server) can work in the document the person has open, with the same MCP tools
`kition mcp` offers on files (`<prefix>_inspect`, `_commands`, `_run`, `_query`, `_batch`,
`_check`, `_draft_ready`, `_draft_reopen`). `editor.agentPort()` is an MCP server for one editor;
your page relays its messages to your server, and your server hands them to the agent:

```ts
// In the page:
import { relayAgentPort } from '@kition/sdk/embed'
const port = editor.agentPort({ principal: 'agent:assistant', label: 'Assistant' })
void relayAgentPort(port, {
  next: async () => { const r = await fetch('/agent/next'); return r.status === 204 ? null : r.json() },
  reply: async (message) => { await fetch('/agent/reply', { method: 'POST', body: JSON.stringify(message) }) },
})

// On the server (Node): one relay per open document.
import { createAgentRelay } from '@kition/sdk/script/node'
const relay = createAgentRelay()
// GET /agent/next  -> relay.next({ signal })   (abort when the page's request closes)
// POST /agent/reply -> relay.reply(body)
// the agent's MCP messages -> relay.request(message)
```

- The agent's edits go to a draft by default, and a call that says `draft: false` edits live.
  `agentPort({ draft: 'only' })` refuses that call, so the person reviews every edit;
  `agentPort({ draft: false })` makes live the default.
  It can ask for review (`<prefix>_draft_ready`) but has no tool that merges or discards: the
  person does, in the page.
- It edits no more than the person may (`view` and `comment` refuse writes with `read-only`), and
  only the open document (`path` must be its name, else `not-open`).
- Authenticate both sides yourself: relay only to the page of the person who asked for the agent.
- Without a relay, an agent works **headless** on the file (`kition mcp`, [agent.md](agent.md))
  and the page sees its save as a new version (`storage.stamp` changes; the editor offers to
  reload), never as a draft.

Example: [examples/embed-app](../../examples/embed-app). With `EMBED_WORKSPACE=<folder>` its
server keeps the files in a folder (`workspace.mjs`, `src/workspace-storage.ts`), which is how the
agent example shares them; its server also relays an agent to the open editors
(`agent-relay.mjs`, `/api/agent/<name>/mcp`), and the page shows a review bar for the agent's
draft. [examples/agent-mcp/live.mjs](../../examples/agent-mcp/live.mjs) is such an agent.

Kition kit platform: [embed](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/embed.md), the Kit UI protocol
([reference](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/ui-protocol.md)), [kit editors](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/ui.md).
