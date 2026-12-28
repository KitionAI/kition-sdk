---
layer: architecture
summary: The hosts of a kit: who runs the engine, who stores the file and its document data, which services each offers a kit, and which guide covers it.
read-when: You choose a host for an integration, change one of the SDK's hosts, or need to know which host services a kit can count on where.
deeper: ../platform/kits/host.md, ../sdk/architecture.md, ../sdk/hosts.md, ../sdk/document-data.md, ../platform/reference/ui-protocol.md, ../platform/reference/kit-process-protocol.md
---

# The hosts and what each provides

A host is what shows a kit's editor or starts its executable, and owns the file, the document's
data and the person. A kit asks its host for everything outside its engine, over the Kit UI
protocol (an editor in a frame) or the Kit Process Protocol (a headless executable). A kit checks
what the host offers and, as its contract allows, hides the feature, falls back, or keeps the data
for the session only and says so (a commenter's comments without document data, D8). This page lists the hosts
this repository builds or names, and what each of them offers; the rules every host follows are
the [host contract](../platform/kits/host.md).

## The hosts at a glance

| Host | Engine | The file | Document data | Services offered to a kit | People | Guide |
| --- | --- | --- | --- | --- | --- | --- |
| A page with `@kition/sdk/embed` | WebAssembly in the kit's iframe | the page's `storage`, by file id | `storage.documentData`, `viewState`, `blob` when given | what the page passes and the document's permissions allow: links, `people.*`, `asset.*` and other host services; identity when given | one person per editor | [embed.md](../sdk/embed.md) |
| URL embed server | WebAssembly in the kit's iframe | the integrator's server, by signed callbacks | the integrator's server, `/files/{file}/data` | the file and document data through the page's providers; identity from the open token; no other host services | one person per URL | [url.md](../sdk/url.md) |
| `kition gateway` and its page | WebAssembly in the page's iframe; native executables for files no editor has open | the workspace folder | `.kition/data/<fileId>/`; view state in the Kition home | files and grants, lent files, KDM state, view state | one person per editor, and agents | [gateway-page.md](../sdk/gateway-page.md), [cli.md](../sdk/cli.md#the-gateway) |
| `kition serve` | native executables | the workspace folder | `.kition/data/<fileId>/` (comments part on save) | on the host connection: files by handle (`storage`), history blobs | one program | [hosts.md](../sdk/hosts.md) |
| `kition mcp` | native executables, or the gateway's when it relays | the workspace folder | `.kition/data/<fileId>/` (comments part on save, drafts) | as `kition serve`; none on the agent connection | one agent per connection | [agent.md](../sdk/agent.md) |
| A script with `@kition/sdk/script/node` | WebAssembly in Node (`openKitPackage`), or `kition serve` (`openHeadless`) | the script's own bytes, or the workspace folder | none in process | none in process | one script | [script.md](../sdk/script.md) |
| The development host | WebAssembly in the kit's iframe | an in-memory workspace in the page | in memory, for the page load, when asked | files, links, assets, host actions, identity; some always on, others when a test or query asks | one person; others played by tests | [levels.md](../platform/kits/levels.md), [kit editors](../platform/kits/ui.md) |
| Kition Desktop | WebAssembly in a Web Worker | the workspace folder | `.kition/data/<fileId>/`, in the SDK's store (`kition-document-store`) | printing and other host actions; no sharing, no version history (as this repository's pages state) | one person | [host-actions.md](../platform/sets/host-actions.md) |

"Services" are the Kit UI protocol capabilities the host's code offers in `ui/initialize`, or the
`hostServices` it lists in the Kit Process Protocol's `kit.initialize`. Every browser host builds
that list in one place, `mountKit` in `packages/kit-host/src/index.ts`, from the handlers the host
passed, its options, the mode and the document's permissions: `kdm-state` needs both KDM state
handlers, `checkpoints` needs them too, `live-editing` needs them and the option;
`history-authors` is added for every read-only document; a host service is offered only when the
permissions allow it (`serviceAllowed` in `packages/kit-ui-protocol/src/index.ts`: `people.*`
need comment rights, `asset.put` edit rights, `asset.get` and `file.history` nothing), and `print`
only with export rights.

## A page with `@kition/sdk/embed`

`KitionEmbed.mount` (`packages/embed/src/mount.ts`) frames the kit package's editor from its own
origin, sandboxed (`FRAME_SANDBOX`), and calls `mountKit` with handlers built from what the page
gave (`packages/embed/src/handlers.ts`).

- **The file.** `storage.read`, `storage.write`, and `storage.stamp` or `storage.info` for the
  version, by the page's `file.id`. A write over a newer version is refused with
  `EmbedConflictError`. Exports and new files go to `storage.create`; without it, `host/write` in
  `export` mode is refused `not-allowed`.
- **Document data.** With `storage.documentData`, the kit gets `host/kdmStateRead` and
  `host/kdmStateWrite` (capability `kdm-state`), and each commit names the data version read
  (before any read, only over data `read` confirms absent; after a read that failed, none);
  with `storage.blob` as well, the KDM state's blobs are kept by hash; with `storage.viewState`,
  the capability `view-state`. Each is absent when the page leaves it out
  ([document data](../sdk/document-data.md)).
- **Links.** `open-file` when the page gives `storage.resolveLink` and `storage.open`, `open-url`
  when it gives `storage.openUrl`; both only from a person's gesture
  ([links](../sdk/embed.md#links-web-addresses-and-your-shortcuts)).
- **Host services.** Each id of `HOST_SERVICES` (`packages/kit-ui-protocol/src/index.ts`) the
  page passes in `services` and the document's permissions allow, offered as `service:<id>`:
  `people.mention`, `people.notify`, `asset.put`, `asset.get`, `file.rename` and the rest.
  `templates` adds the template services.
- **Identity.** The page's `identity`, when it gives one: the person, their permissions, and the
  names of other authors.
- **Printing.** Not offered as a host service: the embed passes no `files` option and no host
  actions, so neither `print` nor `action:print.*` is in the list.
- **Agents.** `editor.agentPort()` serves the open editor to the page's own agent.

The editor is single-user: one person per mounted editor, and a save over a newer version fails.

## The URL embed server

`packages/embed-server` (`@kition/sdk/embed/server`) is for an integrator that cannot run the embed
in its own page. Its server (`src/server.ts`) verifies the open token (`ko1.`, through
`@kition/sync/openToken`), and serves a page (`src/page.ts`) that runs `@kition/sdk/embed` with a
fixed set of providers.

- **The file.** The page's `storage` calls the embed server's `/v1/file` (`GET` to read, `PUT` to
  write) and `/v1/file/stamp`; the server forwards each as an HMAC-signed callback to the
  integrator's `callbackUrl` (`/files/{file}`: `GET`, `PUT` with the version read in `If-Match`,
  and `HEAD` for the stamp).
- **Document data.** The page always passes `documentData`; its `read` and `commit` go through
  `/v1/document-data` to `GET` and `PUT /files/{file}/data`, the `PUT` with `If-Match: <data
  version>`, or `If-None-Match: *` when nothing is kept yet. An integrator that answers `501`
  keeps none: a read is taken as nothing kept, and a commit fails, which the editor tells the
  person as data not kept.
- **Identity.** The person is the token's `sub` and `name`; the mode is the token's.
- **Not offered.** No host services (`people.*`, `asset.*`), no links, no view state, no printing:
  the page's `mount` passes none of them.

The page tells its parent `ready` and `saved` by `postMessage`. One URL is one person on one file
([url.md](../sdk/url.md)); two people with two URLs on one file meet only as version conflicts.

## `kition gateway` and its page

`kition gateway --workspace <folder>` (`crates/kition-cli/src/commands/gateway.rs`) serves one
workspace on loopback, behind `kition-http-guard`. Its routes are `kition-kits-http`
(`src/lib.rs`, `src/gateway.rs`); its editor page is `packages/gateway-page`, built into the
binary. The gateway is the one process that holds the workspace's kits: editors attach to its Kit
AI bridge, and a `kition mcp` started for the same workspace relays to it
([agent.md](../sdk/agent.md#editors-attached-to-a-gateway)).

- **The engine.** The page frames the kit's editor package (WebAssembly) for an open file; a call
  on a file no editor has open runs in the gateway's headless kit (the native executable).
- **The file.** The page's `hostHandlers` (`packages/gateway-page/src/page/host.ts`) read, stamp
  and write the workspace file through the gateway; a stale save fails `file_conflict`. Linked
  files are lent from `kit-files/`. When the kit's `kit.json` declares `files`, the page serves
  file grants (`files`, `files-pick`) through `/api/v1/kits/grants`.
- **Document data.** `GET`/`PUT /api/v1/kits/kdm-state` keeps the KDM state and the comments part
  in `.kition/data/<fileId>/`, while the gateway holds the store's writer lock. A `GET` answers
  the data version (`Kition-Data-Version`, the store's commit generation); a `PUT` names the
  version its snapshot holds, the file's stamp and the data version the editor last read or wrote
  (`Kition-Expected-Data-Version`), and answers the new one. When another writer (an editor, a
  headless save, a draft's merge) committed since, the `PUT` is refused (`409`, `conflict`) and
  the page turns it into the editor's data conflict, with a notice and Reload of its own for a kit
  that does not list `data-conflict`
  ([one commit, one version](../sdk/document-data.md#one-commit-one-version)). While another
  process holds the lock, states are read, a write answers `409` (`read-only`), and the editor
  warns the person that the data was not kept. No checkpoints are kept.
- **View state.** `/api/v1/kits/view-state` keeps the person's view state in the gateway's own folder for
  the workspace, under the Kition home's `data/` (`crates/kition-cli/src/gateway.rs`
  `data_dir`), never in the workspace.
- **Drafts.** The page shows a banner while the agent has a headless draft of the file, and the
  review that merges or discards it (`/api/v1/kits/drafts`).
- **Not offered.** No host services (`people.*`, `asset.*`), no identity (the page passes no
  person), no links (`open-file`, `open-url`), no printing.
- **System writes.** A host that started the gateway with a host token
  (`KITION_GATEWAY_HOST_TOKEN`) may run commands on a file as itself: `POST /api/v1/mcp/kits` with
  the launch token, its own token in `Kition-Host-Token`, and `origin: "system"` in
  `Kition-Mcp-Options`. A system write cannot be a draft, a `<prefix>_batch`, or an undo or redo
  ([a desktop app on the gateway](../sdk/hosts.md#a-desktop-app-on-the-gateway)).

## `kition serve`

`kition serve` is `kition-kits serve` (`crates/kition-kits/src/serve.rs`): the Kits Service API,
JSON-RPC lines on standard input and output, for a host in any language. It runs `KitManager`,
which launches each kit's executable through `kition-kit-host` and serves it the Kit Process
Protocol's host side.

- **The file.** A workspace path becomes a handle; the kit reads and writes only through
  `storage.*` on that handle (`crates/kition-kit-host/src/kit_files.rs`). A save is staged and
  renamed into place, and fails `file_conflict` when the file moved on.
- **Document data.** A save keeps the comments part in `.kition/data/<fileId>/`, and the kit's own
  KDM state when none is stored, over the generation its document read when it opened; a part not
  kept comes back in the save's `warnings` (another writer committed since, or another application
  holds the writer lock) and the stored data stays, and a kit without `comment.list` keeps no part
  ([on a workspace folder](../sdk/document-data.md#on-a-workspace-folder)). Idle reclaim and
  shutdown keep it the same way.
  A fresh open builds the KDM state from the file and reconciles the stored part; reopening a file
  the kit holds unchanged, or with unsaved edits, answers the document it has without reconciling
  again.
- **Services.** On the host connection, `KitManager` lists `storage` (files by handle) and
  `history.readBlob` (blobs of the document's history, `crates/kition-kits/src/tools/history.rs`)
  in `hostServices`, and `fonts` only for a program that lends them (`KitManager::with_fonts`): the
  command line lends the fonts installed on the machine, unless it was started with
  `--no-system-fonts`, and `kition gateway` lends its editor pages the same ones
  (`/api/v1/kits/fonts`). The agent connection lists none. `storage.print` and `kdm-state` are not
  listed. There is no `storage.pick`: a headless kit has no person to ask.
- **Who.** One program; each change carries the origin it names (`user`, `agent`, `system`).

## `kition mcp`

`kition mcp` (`crates/kition-cli`, serving `crates/kition-kits/src/mcp.rs`) gives an agent the
kits' tools over MCP on standard input and output. It is the same `KitManager` as `kition serve`,
with the agent's own connection to each kit. With the kit store's supply, an offered `kit_*` call
can install the kit of the file it names (`crates/kition-cli/src/supply.rs`). When a live
`kition gateway` of the same kition version, gateway protocol and `--unified` setting serves the
same workspace, and `--no-relay` is not given, it relays every message there instead
(`crates/kition-cli/src/relay.rs`); the gateway's kits, store, limits and sandbox then serve the
call ([the agent path](agent-path.md#where-the-call-is-served)).

- **The file and its data.** As `kition serve`. An agent's drafts are kept beside the file's data,
  in `.kition/data/<fileId>/drafts/`.
- **Services.** As `kition serve` on the host connection: files by handle, history blobs. A call
  relayed to an open editor uses that editor's host instead.
- **Who.** One agent per connection; the walk from a call to its receipt is
  [the agent path](agent-path.md).

## A script with `@kition/sdk/script/node`

`packages/script/src/node.ts` gives a Node script two ways to open a document:

- **`openKitPackage(dir)`** loads a kit package's WebAssembly engine into the Node process. The
  script hands it bytes (`open(name, bytes)`) and gets bytes back (`save()`); it stores them
  itself. There is no host: no file service, no document data, no host services.
- **`openHeadless(...)`** (`src/headless.ts`) starts `kition serve` (or `kition-kits serve`) for a
  workspace folder and drives it by path; the kit then has what `kition serve` offers.

## The development host

`packages/kit-dev-host` (`@kition/base/dev-host`) mounts a kit's editor from its `dev.html` over
the Kit UI protocol, with an in-memory workspace, so a kit runs and is tested without any product.
It is what a kit's L2 flow test uses ([levels](../platform/kits/levels.md)). Some services are
always on; others wait for a test option or a query parameter (`packages/kit-dev-host/src/index.ts`):

- **The file.** The in-memory workspace; a sample from the kit's package, or a chosen file.
- **Document data.** `kdm-state` with `kdmState` (or `?kdm-state=1`), and also whenever
  `checkpoints` or live editing is asked for; `checkpoints` and `view-state` with their options;
  kept in memory for the page load (`history.ts`).
- **Links.** `links-pick` always (not for a viewer or commenter) and `links` (the document's
  links reported to the host); `open-file`, `open-url` with `open`; `describe-file` with `describe`.
- **Assets.** `asset.put` and `asset.get` in memory; `?assets=0` is a host that keeps none.
- **Files and printing.** File grants (`KitFiles 1.2`) with a scripted picker with `kitFiles`, and
  also whenever the kit's manifest lists edit formats; a printer that records what it printed,
  offered as `mountKit` allows it (export rights). The host action `policy.preferences` always;
  with `hostActions`, the other host actions, printing included, answered by a development printer.
- **Identity.** The person is `user:local`, "Local User" (`?me=`, `?name=`); `?role=viewer` and
  `?role=commenter` open read-only, as the development identities `dev-viewer` and `dev-commenter`.
- **Others.** Leases and presence are served when asked, and tests play the other people.
- **Not offered.** `people.mention` and `people.notify`.

## Kition Desktop

Kition Desktop is not in this repository. The points below are what this repository's pages
state; the engine's worker, the store's writer lock, the host actions and the endpoint's path were
also read in Desktop's own code.

- It implements the [host contract](../platform/kits/host.md), so each engine runs in its own Web
  Worker (H1).
- Files are a workspace folder; the file id is the workspace index's
  ([document-data standard](../standards/document-data.md) D17). Document data is the same
  `.kition/data/<fileId>/` layout, written by the SDK's `kition-document-store`, and attachments are in
  `.kition/objects/` ([KDM](../sdk/kdm.md)). While it holds the store's writer lock, `kition mcp`
  and `kition serve` do not write the comments part, and their saves say so in `warnings`
  ([on a workspace folder](../sdk/document-data.md#on-a-workspace-folder)).
- It serves the host actions: printing to a chosen printer, signing, mail, scanning, conversion
  ([`KitHostActions 1.0`](../platform/sets/host-actions.md)). Its File menu has no sharing and no
  version history ([`KitCommon`](../platform/sets/common.md)).
- It is for one person ([data model](../platform/data-model.md)); several people on one document
  is [co-editing](../platform/sets/collab.md), not a host on this page.
- Its loopback endpoint `POST /api/v1/mcp/kits` edits files open in its editors live
  ([agent.md](../sdk/agent.md)).

## Why it is built this way

**One place decides every capability.** `mountKit` derives the list from the host's handlers, its
options, the mode and the document's permissions, so a host cannot claim a service it does not
serve, and a kit that checks the list knows what the host has. Adding a service to a host is adding
a handler.

**The file and its data stay with the host.** No host here sends a file or its document data to
a store of Kition's: the embed asks the page, the URL embed server calls the integrator back, and
the command-line hosts write the workspace folder. Moving a document between hosts on one
workspace needs no conversion, because they keep the same parts
([document data](../sdk/document-data.md)).

**Headless hosts offer less, on purpose.** A headless kit has no person to pick a file, mention
someone or choose a printer, so `kition serve` and `kition mcp` serve files by handle and little
else. What needs a person is the editor's host's job, and a kit hides, substitutes or limits a
feature to the session when a service is missing.

**One process per workspace when editors and agents meet.** The gateway holds the workspace's kits
so an agent's ordinary edit of a file open in a matching editor happens in that editor, one undo
step per changed command, instead of two processes writing one file and meeting as conflicts. A
headless draft, and Motion's native media steps, still run in the gateway's headless kit.

**A test host with switches.** The development host keeps a few services always on and turns the
others on from a query or an option, so a kit's tests prove both that it uses a service and that
it falls back when the host has none.
