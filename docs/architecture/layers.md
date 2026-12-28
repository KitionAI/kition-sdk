---
layer: architecture
summary: The six runtime layers one by one: what each owns, what crosses its boundary in which protocol, every crate and package placed in one, and their dependencies.
read-when: You need to know which layer a crate or package of kition-sdk belongs to, what it may depend on, or where a kit's own crates fit.
deeper: README.md, ../platform/data-architecture.md#9-where-the-code-is-and-which-way-dependencies-go, ../platform/reference/ui-protocol.md, ../platform/reference/kit-process-protocol.md
---

# The layers and where the code is

The [map](README.md#the-runtime-stack) names six runtime layers. This page takes them one at a
time: what each owns, what crosses its lower boundary and in which protocol, and which of
kition-sdk's 21 crate folders and 13 packages live in it. Then it shows the dependencies between
them, read from the `Cargo.toml` and `package.json` files, and how a kit repository's crates fall
into the same layers.

## 1. Consumers

A person in an editor, an agent over MCP, a script or a program. A consumer changes a document
only through a kit's engine: it asks a host, and the host asks the kit. The one consumer without a
host is a script that loads a kit's engine into its own process (`openKitPackage` in
`packages/script/src/node.ts`): it hands the engine bytes and stores the bytes the engine saves.

What crosses into layer 2: MCP tool calls (`kition mcp` on standard input and output, `kition
gateway` at `POST /api/v1/mcp/kits` over Streamable HTTP), JSON lines on `kition serve`'s standard input
(the Kits Service API, `crates/kition-kits/src/serve.rs`), and the embed's JavaScript API
(`KitionEmbed.mount`, `editor.save()`, `editor.agentPort()`).

| Code | Its job |
| --- | --- |
| `crates/kition-env` | A kit as a training and evaluation environment: generated editing tasks with ground truth, rewards and traces, driven through the agent tools of `kition-kits` |
| `packages/script` (`@kition/script`) | The object model for scripts and extensions: typed proxies, `load` and `sync()` batching, commands and change events over any contract 2 kit, in a page or in Node |
| `packages/extensions` (`@kition/extensions`) | The extension host: `extension.json` manifests, one sandboxed worker per extension on an opaque origin, and the object model gated by declared permissions |

## 2. Hosts

A host shows editors, owns the file, its store and the person's identity, and starts kits. It
keeps no kit logic: it passes calls through and stores what a kit hands it
([host contract](../platform/kits/host.md)).

What crosses into the kit: the Kit UI protocol to an editor in an iframe, the Kit Process Protocol
to a kit's executable (layer 3). A file reaches a hosted kit only through those protocols, by handle
or by the path the host gave the editor, never by a path the kit picks. A host writes the document
data itself: `kition-kits` and the gateway write the workspace's `.kition/data/`, an embedding page
its own store.

| Code | Its job |
| --- | --- |
| `crates/kition-cli` | `kition`: the kit store under the Kition home filled from the kit index, `kition mcp`, `kition serve`, `kition gateway`, `kition doctor`. Without its feature `program` it is the store alone, a library for a host that lists, downloads and removes the kits' programs on its own page (`shelf.rs`) |
| `crates/kition-kits` | Kits found from their KHP manifests and run headless for one workspace: the manager, the KHP agent tools (`tools.rs`), headless drafts, the MCP server (`mcp.rs`) and the Kits Service (`serve.rs`) |
| `crates/kition-kits-http` | The kits' HTTP API for one workspace (files, grants, the Kit AI bridge, drafts, editors, `/kits/kdm-state`, `POST /mcp/kits`, mounted under `/api/v1`) and the loopback gateway app |
| `crates/kition-kit-host` | The host side of the Kit Process Protocol: launches kit executables, the request client, the host's file services (`KitFiles`), `HeadlessKit` |
| `crates/kition-http-guard` | The transport guard of the loopback HTTP servers: the `{code, message, data}` envelope, the per-launch token, signed GET URLs, the `Host` and `Origin` fence |
| `crates/kition-open-token` | Open tokens (`ko1.`): one person's permissions on one file version, signed by a host and verified offline |
| `crates/kition-license` | `KITION1` licences of Kition One, verified offline against compiled-in public keys |
| `packages/kition` (`@kition/cli`) | The npm launcher of `kition`: starts the platform package `@kition/cli-<platform>` with the same arguments |
| `packages/embed` (`@kition/embed`) | `KitionEmbed.mount`: a kit editor in any page, with the page's own `storage` and `identity` |
| `packages/embed-server` (`@kition/embed-server`) | The URL embed: opens an editor for a URL with a signed open token, reading and writing through the integrator's signed HTTP callbacks |
| `packages/gateway-page` (`@kition/gateway-page`) | The editor page `kition gateway` serves: one workspace file in its kit's editor, the Kit AI bridge window, the draft review |
| `packages/kit-host` (`@kition/kit-host`) | The host side of the Kit UI protocol: mounts an editor in an iframe and serves its file calls |
| `packages/kit-dev-host` (`@kition/kit-dev-host`) | A development host with an in-memory workspace, to run and test a kit's editor without another host |
| `packages/sdk` (`@kition/sdk`) | The published bundle: ten of the packages above and below as subpaths (`/embed`, `/script`, `/kdm`, `/sync`, `/editor`, `/host`, `/dev-host`, `/protocol`, ...), built by `tools/build-sdk.mjs` from their sources |
| `packages/base` (`@kition/base`) | What a kit's editor is built on, as one package: `/editor`, `/protocol`, `/host`, `/dev-host` and `/kdm`, built by `tools/build-sdk.mjs base` from the same sources and [released on its own](../sdk/distribution.md#the-bases-own-release) |

`@kition/sdk` is what a host installs, and `@kition/base` what a kit's editor installs. The mapping of
subpaths to packages, for both, is `PARTS` in `tools/sdk-package.mjs`; which of them `@kition/base`
holds comes from `tools/base-and-sdk.json`.

## 3. Host protocols

The two protocols between a host and a kit, defined once for both sides, plus the sync protocol a
co-edited document uses.

- **Kit UI protocol** (`kition-kit-ui/1`): JSON-RPC 2.0 over a `MessagePort` between a host page
  and an editor iframe. The method tables are `HostToKit`, `KitToHost`, `HostNotifications` and
  `KitNotifications` in `packages/kit-ui-protocol/src/index.ts`
  ([reference](../platform/reference/ui-protocol.md)).
- **Kit Process Protocol** (version 1): newline-delimited JSON-RPC 2.0 over a local socket, or a
  named pipe where the platform has no such socket, after the host starts the executable with `--kition-kit` and the kit prints one
  ready line. The method lists are `REQUESTS`, `HOST_SERVICES` and `NOTIFICATIONS` in
  `crates/kition-kit-process-protocol/src/methods.rs`
  ([reference](../platform/reference/kit-process-protocol.md)).
- **`kition-sync/1`**: JSON-RPC 2.0 over a WebSocket with binary frames for KDM changes, between a
  co-edited document and a sync server ([reference](../platform/reference/sync-protocol.md)).

| Code | Its job |
| --- | --- |
| `packages/kit-ui-protocol` (`@kition/kit-ui-protocol`) | The Kit UI protocol's message types and the JSON-RPC peer over a `MessagePort` |
| `crates/kition-kit-process-protocol` | The Kit Process Protocol's message types, error codes, launch constants and line framing, shared by hosts and kits |
| `crates/kition-kit-server` | The kit side of the Kit Process Protocol: transport, the `host` and `agent` roles, requests to the host's `storage.*`, dispatch to a `KitBackend` |
| `crates/kition-headless` | Serves any `KitDocument` as a headless kit over `kition-kit-server`, from the kit's own `kit.json`: a kit's executable is a few lines on it |
| `crates/kition-sync-protocol` | `kition-sync/1`'s message types, framing with limits, and the save state machine of a co-edited room |
| `packages/sync` (`@kition/sync`) | The TypeScript client of `kition-sync/1`: reconnect with backoff and an offline push queue |

## 4. The kit

One engine per kind of file, with its editor and its manifest. The engine is Rust compiled twice:
to WebAssembly for the editor's worker and to a native executable for headless hosts
([engine contract](../platform/kits/engine.md), [kit editors](../platform/kits/ui.md),
[manifest](../platform/kits/manifest.md)). What a kit is made of is
[kit anatomy](kit-anatomy.md).

What crosses into layer 5: in-process calls. A command that changes the document runs as one
transaction on its KDM state (`KitSession::execute` in `crates/kition-kit/src/session/mod.rs`,
which calls `KdmState::transact`), and the engine's view is patched from the objects that changed
(`KitModel::apply`). Engine rule E12 lets a kit's bridge change its own view first and record the
difference as the command's transaction (`KitSession::record`); Slide's bridge does so with its
own `SlideSession::record`. An
object-model batch (`model/batch`) is one transaction of its model operations
([`KitObjectModel`](../platform/sets/object-model.md) OM4).

| Code | Its job |
| --- | --- |
| `crates/kition-kit` | The engine contract: `KitDocument`, `export_kit_document!` (the JavaScript class an editor loads), `testing::check_contract`; with the feature `session`, engine contract 2 (`KitModel`, `KitSession`) |
| `crates/kition-fontbook` | The fonts an engine draws with: the faces a kit ships and those a host lends (E9b), found by any of their names, with the nearest style and what it lacks; a kit's own are files of its package (E9c), read when a text needs one |
| `crates/kition-office-core` | What the doc, sheet and slide engines share: drawing objects (`KitDrawing`), charts, ink, text warps, equations, smart graphics |
| `crates/kition-hyphenation` | Where a word may break: the English dictionary (also a word list for spelling) with patterns for unknown words, and other languages by cargo feature |
| `crates/kition-word-count` | How many words a text has, counted one way by every kit that shows or stores the number: an East Asian character is one, and so is each piece of other text between spaces |
| `crates/kition-affinity` | What every Affinity document is made of, for the kits that import one: the archive, the tagged object stream, the embedded preview; each kit maps the objects to its own document |
| `crates/media` (40 crates `kition-media-*`) | Containers, video and audio codecs, playback and shot assembly, edit timelines and their interchange formats, for engines that hold media; [its README](../../crates/media/README.md) groups them |
| `crates/kition-kit-mock` | A minimal headless kit for `.mocktext`, independent of `kition-kit-server`, to test hosts and the conformance suite |
| `crates/kition-convergence` | The per-kit performance budgets (open, remote changes, keystroke, memory), measured through a small adapter; a kit's dev-dependency |
| `packages/kit-editor` (`@kition/kit-editor`, published as `@kition/base/editor`) | A kit editor's building blocks: the host connection, the document session (`useKitDocument`), the engine worker and canvas, tools, drafts, shared components |

## 5. The Kit Data Model

One table of objects per document, changed only by transactions; each applied transaction is one
change with an origin. Undo applies inverses in two scopes: the person's (with the scripts and
extensions they run) and the agents'. A host's change (`system`) and an import are no undo step of
either: after one the person's Undo takes back their own last step, what they can redo is still there,
and the host's change stays. A kit with a history of its own keeps them out of it too
(`UndoScope` in `crates/kition-kdm/src/origin.rs`; `kition_headless::agent_ready::check` runs it for
every kit). Which agent may undo an agent step is checked
by the agent server's journal, not by the KDM ([KDM](../sdk/kdm.md), [data model](../platform/data-model.md)).

What crosses into layer 6: the document's content as one canonical encoding
(`KdmState::content_snapshot`, read back by `KdmState::load_content`), the KDM state's snapshot
handed to the host as opaque bytes, and changes exported to other KDM states of the same session
(`export_changes`, `import_changes`).

| Code | Its job |
| --- | --- |
| `crates/kition-kdm` | `Schema`, `KdmState`, transactions, changes and versions, undo scopes, merges of drafts, the comments part, how a kit writes the lists its view holds (`kition_kdm::list`), shared types such as `kition_kdm::color` |
| `packages/kdm` (`@kition/kdm`) | The KDM reader for TypeScript: loads a content or a snapshot, follows the changes `kition-kdm` exports, reads objects |

## 6. The file and the host's store

The file is the document. What its format cannot hold is kept by the host under the file's id
([document data](../standards/document-data.md)). A kit never writes here itself: it hands bytes to
its host through `host/write` and `host/kdmStateWrite` (Kit UI protocol) or `storage.write`
(Kit Process Protocol).

| Code | Its job |
| --- | --- |
| `crates/kition-container` | The Kition document file: a ZIP of `mimetype`, `meta.json` and `content.json`, bytes only |
| `crates/kition-package` | The package (`kition-package/2`): a document, the attachments it refers to and its comments part when it has one, for templates and copies |
| `crates/kition-resources` | The files the kits bring that not every document needs (fonts): the lock that lists a kit's, the folder that keeps each once by its content, and, with the feature `npm`, the registries they are downloaded from ([kit resources](../standards/kit-resources.md)) |
| `crates/kition-document-store` | The workspace's document data under `.kition/data/`: the path-to-`fileId` index, each document's KDM state, comments part, blobs, checkpoints and drafts, one writer at a time |

## Which way the dependencies go

Normal dependencies of the crates, from the `[dependencies]` tables. An arrow points from the crate
that depends to the crate it uses.

```text
kition-cli ──► kition-kits-http ──► kition-kits ──► kition-kit ──► kition-kit-process-protocol ──► kition-kdm
    │               │                   │  │  │                └─(feature session)──────────────────► kition-kdm
    │               │                   │  │  └──► kition-office-core ──► kition-kdm
    │               │                   │  └─────► kition-package ──► kition-kdm
    │               ├──► kition-document-store ──► kition-kdm, kition-resources
    │               └──► kition-http-guard
    ├──► kition-kit-host ──► kition-kit-process-protocol
    ├──► kition-resources
    └──► kition-media-assembly

kition-headless ──► kition-kit, kition-kit-server, kition-kit-host, kition-package, kition-resources
kition-kit-server ──► kition-kit-process-protocol, kition-package, kition-kdm
kition-kit-mock ──► kition-kit, kition-kit-process-protocol, kition-package, kition-kdm
kition-env ──► kition-kits, kition-kdm
kition-media-color, kition-media-time ──► kition-kdm
```

The full lists, beyond the drawing: `kition-cli` also uses `kition-kits`, `kition-kit-process-protocol`
and `kition-http-guard` directly; `kition-kits` and `kition-kit-host` also use `kition-resources`; `kition-kits-http` uses `kition-kit-host` and
`kition-kit-process-protocol`; `kition-kits` uses `kition-kit-host`, `kition-kit-process-protocol`,
`kition-document-store` and `kition-kdm`. `kition-kdm`, `kition-affinity`, `kition-container`, `kition-fontbook`,
`kition-http-guard`, `kition-hyphenation`, `kition-license`, `kition-open-token`, `kition-resources`, `kition-sync-protocol`, `kition-word-count` and `kition-convergence` depend on no other crate of
this repository (`kition-convergence` takes `kition-kit` only as a dev-dependency). The media
crates depend on each other inside `crates/media` and on nothing else here but `kition-kdm`.

Three edges reach across layers on purpose:

- `kition-kits` (a host) uses `kition-office-core` for the descriptions of the shared Office types
  it gives agents (`tools/shared.rs`) and the parameter limits it adds to command descriptions as
  `x-khp-limit` (`tools.rs`); its tests check the chart descriptions against the members the
  operation takes.
- `kition-headless` (layer 3) uses `kition-kit-host` (a host crate) for the workspace-only part of
  its Agent-ready check (`agent_ready::workspace_only`), which launches and drives a kit.
- `kition-cli` uses `kition-media-assembly` for its file-only media operations
  (`commands/media_native.rs`), which need no installed kit.

The packages, from `dependencies` (and `devDependencies` where noted):

```text
embed-server ──► embed, sync
embed        ··► kdm, kit-host, kit-ui-protocol, sync      (devDependencies)
gateway-page ──► kit-host, kit-ui-protocol
kit-dev-host ──► kit-host                                   (kit-ui-protocol as a devDependency)
kit-host     ──► kit-ui-protocol
kit-editor   ──► kdm, kit-ui-protocol, @kition/tessera
extensions   ──► kdm, script
script       ──► kdm, sync
```

`kdm`, `kit-ui-protocol`, `sync` and `kition` depend on no other package. `sdk` has no package
dependency: it is built from the ten packages' sources, with `@kition/tessera`, React and React DOM
as optional peers.

No crate or package here depends on a kit. A kit depends on kition-sdk through Git (Cargo) and
npm (`@kition/base`), never the other way, and no kit depends on another (map invariant 8).
[`tools/check-kit-deps.mjs`](../development.md#the-kit-dependency-check) checks both.

## The base and the SDK

The layers say what code does; the two halves say who it is for. Every crate, package and example
is in one of them:

- **The base** is what a kit is built on and tested with: the engine contract, the Kit Data Model,
  the protocols, the headless executable, the kit manager and the agent tools (`kition-kits`), the
  shared types, fonts and media, `packages/kit-editor` with its host packages, the host examples and
  `schemas/`.
- **The SDK** is what a product shows and drives kits with: the `kition` command line and its
  gateway, the kit index (`schemas/kits-index.schema.json`), the embeds, scripts and extensions, the
  sync client, the licence and open tokens, the published bundle and `plugins/`.

The base uses nothing of the SDK: no dependency (dev and build ones included), no import, no file.
The SDK uses the base as a dependency only: it does not read the base's files by their place in the
repository or run its programs from the shared `target` folder. Its tests take the mock kit from the
crate `kition-kit-mock`, which builds the program (`kition_kit_mock::program`), and the kits' manifests
from `kition-kits` with the feature `test-kits`. So the crates a kit compiles take
nothing from the SDK, and a change of the base reaches the SDK through its crates' and packages'
interfaces alone.

The base's TypeScript libraries are one npm package of their own, `packages/base` (`@kition/base`),
with the subpaths `@kition/sdk` has them under. It has a version and a
[release of its own](../sdk/distribution.md#the-bases-own-release), so a change of the base alone
releases no SDK. A kit's editor installs it, and nothing of the SDK (Table's viewer test alone opens
Table in a page with the SDK's embed, as a product does, so `@kition/sdk` is a `devDependency`
there). Two editors do not yet: Layout's and Vector's still install a published `@kition/sdk`. The
crates a kit compiles come from this repository by git revision, the base's half only.

[`tools/base-and-sdk.json`](../../tools/base-and-sdk.json) lists the parts of both halves;
[`tools/check-halves.mjs`](../development.md#the-base-and-sdk-check) checks the rule.

## A kit repository on the same layers

Checked on `kition-slide` and `kition-note`. Both pin every kition-sdk crate to one commit in their
workspace `Cargo.toml`, and their `web/package.json` depends on `@kition/base` and
`@kition/tessera`.

| Kit folder | Layer | What it holds | kition-sdk code it uses |
| --- | --- | --- | --- |
| `bindings/headless` (`kition-<kit>`) | 3 | The native executable: `main` builds a `kition_headless::Headless` from `include_str!` of `kit.json` | `kition-headless`; tests use `kition-kits`, `kition-kit-host`, `kition-env` |
| `bindings/wasm` (`kition-<kit>-kit`) | 3 | The WebAssembly binding: `export_kit_document!` and `export_kit_tools!` on the kit's document | `kition-kit`; Slide's tests use `kition-convergence` |
| `crates/engine/*` | 4 | The engine's model, commands, undo and session | Slide: `kition-office-core`, `kition-kdm`, media crates |
| `crates/formats/*` | 4, writing layer 6 | Readers and writers of the kit's files | Slide's `kslide` crate: `kition-container` |
| `crates/render/*` (Slide), `crates/view/*` (Note) | 4 | Drawing | Slide: `kition-office-core` |
| `crates/support/*` (Slide), `crates/media/*` (Slide) | 4 | Colour, fonts, geometry, text; media playback | `kition-office-core`, `kition-kdm`, `kition-media-playback` |
| `crates/kdm/kdm-model` | 5 | The bridge between the engine's model and the object table, and `model/schema.json` | `kition-kit` with the feature `session` |
| `web/` | 4 | The editor | `@kition/base/editor`, `/protocol`; tests use `/host` and `/dev-host` |
| `kit.json`, `agent/` | 4 | The manifest, the guide and the check catalogue | read by `kition-kits` and `kition-headless` |

The two kits differ only where their content does: Note's engine is split into `markdown`, `edit`
and `check`, its drawing is `crates/view`, and it uses no `kition-container` because its file is
Markdown text. Slide has `support` and `media` crate groups and a `.kslide` container crate.

## Why it is built this way

**One protocol crate, two sides.** `kition-kit-process-protocol` is the only definition of the wire,
used by `kition-kit-host` and `kition-kit-server` alike, so a host and a kit cannot drift apart on
a message's shape; `kition-kit-mock` is a second, independent kit side that catches a host relying
on one implementation's quirks.

**The model at the bottom.** `kition-kdm` depends on no other crate here, so every layer above can
use it, in WebAssembly and natively, and a change to the model is one crate's change.

**Hosts in their own crates.** `kition-kits`, `kition-kits-http` and `kition-cli` hold everything a
host does, so a kit's executable depends on none of them (only through `kition-headless` on
`kition-kit-host`, for the Agent-ready check), and the same host crates serve `kition mcp`,
`kition serve` and `kition gateway`.

**One published package.** `@kition/sdk` gathers ten packages into subpaths with shared chunks, so a
page that imports `/kdm`, `/sync`, `/script` and `/extensions` holds one copy of the KDM reader.
