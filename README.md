<div align="center">

<img src="assets/readme/hero.svg" alt="Embed a kit's editor in your app over your storage and users; agents edit the same file over MCP; build your own kit on the same engine." width="100%" />

# Kition SDK

**Real document editors in your app, and the same documents for your AI agents.**

Embed a kit's editor in your page with `@kition/sdk/embed`, or by signed iframe URL with `@kition/sdk/embed/server`.<br />
Your storage, your users; agents edit the same files with the same engine.

[Kition](https://kition.ai) · [Developer docs](https://developer.kition.ai) · [Embed guide](docs/sdk/embed.md) · [SDK guide](docs/sdk/README.md) · [Platform contracts](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/index.md) · [Kition Note](https://github.com/KitionAI/kition-note) · [Kition Tessera](https://github.com/KitionAI/kition-tessera) · [KHP](https://github.com/kitharness/kitharness)

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-5645d4)](LICENSE)
[![npm: @kition/sdk](https://img.shields.io/npm/v/@kition/sdk?label=%40kition%2Fsdk&color=5645d4)](https://www.npmjs.com/package/@kition/sdk)
[![npm: @kition/cli](https://img.shields.io/npm/v/@kition/cli?label=%40kition%2Fcli&color=5645d4)](https://www.npmjs.com/package/@kition/cli)
[![KHP draft](https://img.shields.io/badge/KHP-draft-5645d4)](https://github.com/kitharness/kitharness)

</div>

Kition is 16 professional editors, called kits. The same kit and the same engine serve a person
(the editor), an AI agent (commands) and a program (code). A **kit** is everything one kind of
document needs: an engine that opens, edits, renders and saves it, the editor people work in, and
the commands agents and programs call. The Kition SDK puts kits in your product: embed a kit's
editor in your app, let your agents work on the same files, run kits on your servers, or build a
kit of your own. The [SDK guide](docs/sdk/README.md) lays out the ways in.
[Kition](https://kition.ai) is built on it. The
[Kit Harness Protocol (KHP)](https://github.com/kitharness/kitharness) defines how agents
inspect, edit and check files through a kit's MCP tools.

## Embed a kit's editor in your app

<table>
<tr>
<td width="50%"><img src="assets/readme/embed.png" alt="The embed example: a file list on the left, and the Note editor in a pane of the page, on a launch plan." /></td>
<td width="50%"><img src="assets/readme/embed-script.png" alt="The same page after Run script: the note gained a Q3 Quarterly review section with its task checked off." /></td>
</tr>
</table>

Both embedding options are free and need no license key. Each serves one person per document.
[Kition One](https://one.kition.ai) provides [real-time co-editing](docs/sdk/collab.md) for teams.

- **In your page: `@kition/sdk/embed`.** Mount a kit's editor in an element of your page. It runs
  from its own origin in a sandboxed frame; files stay in your storage, people come from your
  identity system, and you decide who may edit, comment or view. Each save includes the version
  the editor read. Your storage provider checks it and rejects stale saves.
- **By URL: `@kition/sdk/embed/server`.** For pages that cannot run a module: your server signs a
  URL for one person and one file, your page frames it, and the embed server shows the editor and
  reads and writes the file through HTTP callbacks to your server
  ([guide](docs/sdk/url.md), [`examples/url-embed`](examples/url-embed)).

```ts
import { KitionEmbed } from '@kition/sdk/embed'

const editor = await KitionEmbed.mount(element, {
  kit: { id: 'kit.note', url: 'https://kits.example.com/note-ui/' }, // the kit package you host
  file: { id: 'plan-2026', name: 'Plan.md' },
  storage,  // yours: read, stamp, write (versioned), create
  identity, // yours: user, users, permissions
})
```

[`examples/embed-app`](examples/embed-app) is a page with its own file list that embeds the Note
editor (above); its **Run script** button edits the open note through the object model (right).
The full guide is
[docs/sdk/embed.md](docs/sdk/embed.md).

## Kits

Every kit embeds the same way. Each picture below is the kit's editor running embedded, with
`@kition/sdk/embed`, in a plain page of "your app".

### Motion: available now

<img src="assets/readme/kit-motion.jpg" alt="The Motion editor embedded in a page: a 1920 by 1080 title composition, Launch Day over a purple gradient with a glow, a timeline with three layers, and the title layer selected with its text settings." width="100%" />

Motion graphics and video: compositions, layers, keyframes, effects, text animation presets and
MP4 rendering, with checks that point out what makes a frame look flat.
Published: [Kition Motion](https://github.com/KitionAI/kition-motion); its editor
package is `@kition/motion` on npm (the folder `motion-ui/`).

### Note: available now

<img src="assets/readme/kit-note.png" alt="The Note editor embedded in a page: a launch plan with properties, a callout and a task list." width="100%" />

Markdown notes, Obsidian-flavoured, that keep the file byte for byte. Published:
[Kition Note](https://github.com/KitionAI/kition-note); its editor package is
`@kition/note` on npm (the folder `note-ui/`).

Each kit's headless engine is on npm too, for macOS, Linux and Windows
(`@kition/<kit>-<platform>`); `kition kit install <kit>` installs it, checked against the size
and integrity the kit index gives ([cli](docs/sdk/cli.md), [distribution](docs/sdk/distribution.md)).

### Table: available now

<img src="assets/readme/kit-table.png" alt="The Table editor embedded in a page: a launch tracker with tasks, status labels, owners, due dates and a shipped checkbox." width="100%" />

Tables with typed fields, views (grid, kanban, gallery, calendar), filters, sorts, groups and
dashboards. Published: [Kition Table](https://github.com/KitionAI/kition-table); its
editor package is `@kition/table` on npm (the folder `table-ui/`).

### HTML: available now

HTML pages (`.html`, `.htm`) with their CSS rendered and bounded JavaScript run, edited as source
with undo and redo. Published: [Kition HTML](https://github.com/KitionAI/kition-html); its
editor package is `@kition/html` on npm (the folder `html-ui/`).

### Every other kit: available now

All 16 Kition kits are published, each from its own repository, which publishes its
editor package on npm as `@kition/<kit>` (the folder `<kit>-ui/`) and its
headless engine as `@kition/<kit>-<platform>`:
[Board](https://github.com/KitionAI/kition-board) (whiteboards),
[Doc](https://github.com/KitionAI/kition-doc) (word-processing documents, `.docx`),
[Sheet](https://github.com/KitionAI/kition-sheet) (spreadsheets),
[Slide](https://github.com/KitionAI/kition-slide) (presentations),
[PDF](https://github.com/KitionAI/kition-pdf),
[Photo](https://github.com/KitionAI/kition-photo) (layered images),
[Design](https://github.com/KitionAI/kition-design) (posters, covers and social posts),
[Mockup](https://github.com/KitionAI/kition-mockup) (interface designs),
[Film](https://github.com/KitionAI/kition-film) (video projects),
[Music](https://github.com/KitionAI/kition-music) (songs and scores),
[CAD](https://github.com/KitionAI/kition-cad) (`.dxf` drawings) and
[Scene](https://github.com/KitionAI/kition-scene) (3D scenes).

## Build your own kit

<img src="assets/readme/grid-kit.png" alt="An agent session on the grid example kit: inspect with a preview, twelve grid.set steps, inspect again, and a check that finds nothing wrong; beside it, the kit's own previews before and after." width="100%" />

Implement `KitDocument` for your engine and export it with `kition_kit::export_kit_document!`. The
SDK gives the rest: the WebAssembly exports for the page, the headless executable, the agent
tools, and a contract check your tests run. All of it is in
[Kition Base](https://github.com/KitionPkg/kition-base), a repository of its own that a kit depends on
instead of the SDK. Its [`examples/grid-kit`](https://github.com/KitionPkg/kition-base/tree/main/examples/grid-kit) is the
smallest complete kit, a few hundred lines: above, an agent draws a cross on its 8 × 6 grid
through the MCP tools the SDK made from its `kit.json`, and the previews are the kit's own
rendering.

## Agents over MCP

<img src="assets/readme/agent-mcp.png" alt="The agent example's output: it edits Notes.md over MCP, adding a section with a task, and note_check finds nothing wrong; then the file as saved." width="70%" />

`kition mcp` gives any MCP client tools to work on files in a workspace folder. For example,
an agent can read a note with `note_inspect`, find commands and their parameters with
`note_commands`, apply edits with `note_run` and verify the result with `note_check`.
The agent uses the same engine as the editor. Edits can go to a draft that the person reviews and
merges. [`examples/agent-mcp`](examples/agent-mcp) is the agent's side, in a few dozen lines.
Connecting Claude Code, Claude Desktop, Cursor or Codex: [docs/sdk/agent.md](docs/sdk/agent.md#connect-your-agent).

`kition mcp` is a command of `kition`, the command line, which comes without the kits and downloads
each kit the first time an agent opens a file of it. It works like a container tool: a kit is an
image, `kition kit install` is `docker pull`, and `kition mcp`, `kition serve` and
`kition gateway` run the kits on a workspace folder. With Node.js 20 or later, from npm:

```sh
npm install -g @kition/cli
kition agent add claude          # in your project folder; or codex, cursor
# or, without installing: claude mcp add kition -- npx -y @kition/cli mcp --workspace "$PWD"
```

Without Node.js, the same `kition` from npm (registry.npmjs.org, else its mirror registry.npmmirror.com):

```sh
curl -fsSL https://unpkg.com/@kition/cli/dist/install.sh | sh
~/.kition/bin/kition agent add claude
```

On Windows, `irm https://unpkg.com/@kition/cli/dist/install.ps1 | iex`.
See [docs/sdk/cli.md](docs/sdk/cli.md).

## Scripts and extensions

<img src="assets/readme/scripts.png" alt="The script example's output: a review section added, its heading renamed and its task checked, then saved and reopened; and the title-case extension changing two headings." width="70%" />

`@kition/sdk/script` reads and edits documents through a typed object model, in a page or in Node,
on the engine in the page, in a kit package, or on a headless kit. One script runs unchanged in
all three: [`examples/sdk-scripts`](examples/sdk-scripts). Extensions (`@kition/sdk/extensions`) add
commands and panels to a kit, each in a sandbox with only the permissions it declares;
[`examples/extensions/title-case`](examples/extensions/title-case) title-cases a note's headings.

## How agents handle conflicting edits

<img src="assets/readme/concurrent.png" alt="An agent reads a note, the person changes a table date, the agent's write to that cell is refused as a conflict, and its write to a property goes through." width="100%" />

An agent can pass the revision it read as `basis` when it writes. With the default
[conflict checks](docs/sdk/agent.md#what-others-changed), the kit rejects edits that depend on
a value someone else has changed. In the example above, a person changes a date after the
agent reads it. The kit rejects the agent's change to that date and accepts its independent
change to the note's status.

## Packages

Install [`@kition/sdk`](https://www.npmjs.com/package/@kition/sdk) to import the libraries
below. The [`@kition/cli`](https://www.npmjs.com/package/@kition/cli) command line and the
[`@kition/dsh-kits`](plugins/deepseek-harness/kition-kits) plugin share its release version.

| Package or import path | What |
| --- | --- |
| [`@kition/sdk/embed`](packages/embed) | Embed kit editors in any web page, over your storage and identity |
| [`@kition/sdk/embed/server`](packages/embed-server) | Serve single-user kit editor pages for embedding by URL |
| [`@kition/cli`](packages/kition) | The `kition` command line from npm: `npm install -g @kition/cli`, or `npx -y @kition/cli mcp --workspace <folder>` for agents; it installs each kit on first use |
| [`@kition/dsh-kits`](plugins/deepseek-harness/kition-kits) | Open kit editors in DeepSeek Harness and give its agents the kit tools |
| [`@kition/sdk/script`](packages/script) | The object model for scripts and extensions, in browsers and Node |
| [`@kition/sdk/extensions`](packages/extensions) | The extension host: manifests, sandboxed workers, declared permissions |
| [`@kition/sdk/sync`](packages/sync) | Client for the open sync protocol `kition-sync/1` |
| [`@kition/sdk/kdm`](https://github.com/KitionPkg/kition-base/tree/main/packages/kdm) | The Kit Data Model, read-only: a kit document's typed objects as its engine writes them |
| [`@kition/base/editor`](https://github.com/KitionPkg/kition-base/tree/main/packages/kit-editor) | Build a kit's own editor: host connection, session, engine canvas, shared components |
| [`@kition/sdk/host`](https://github.com/KitionPkg/kition-base/tree/main/packages/kit-host) | The host's side of the Kit UI protocol |
| [`@kition/sdk/protocol`](https://github.com/KitionPkg/kition-base/tree/main/packages/kit-ui-protocol) | Kit UI protocol message types |
| [`@kition/base/dev-host`](https://github.com/KitionPkg/kition-base/tree/main/packages/kit-dev-host) | A development host to run a kit's editor without Kition |

The Rust crates are used as git dependencies, pinned by commit. A kit names those of Kition Base
(`kition-kit = { git = "https://github.com/KitionPkg/kition-base", rev = "<commit>" }`). A program that
also uses the SDK's own crates names all of them from this repository, which has the base in `base/`
(`git = "https://github.com/KitionAI/kition-sdk"`):

| Crate | What |
| --- | --- |
| [`kition-kits-http`](crates/kition-kits-http) | The HTTP routes of `kition gateway`: kit editors, their files and the agent tools over one workspace |
| [`kition-open-token`](crates/kition-open-token) | The signed tokens with which a server opens a document for one person |
| [`kition-sync-protocol`](crates/kition-sync-protocol) | The messages of the open sync protocol `kition-sync/1` |
| [`kition-kit`](https://github.com/KitionPkg/kition-base/tree/main/crates/kition-kit) | The `KitDocument` contract, WebAssembly exports, and contract checks |
| [`kition-kdm`](https://github.com/KitionPkg/kition-base/tree/main/crates/kition-kdm) | The Kit Data Model |
| [`kition-media-codecs`](https://github.com/KitionPkg/kition-base/tree/main/crates/media/codecs) | Open media, inspect streams, seek and decode video frames and audio samples |
| [`kition-media-time`](https://github.com/KitionPkg/kition-base/tree/main/crates/media/time), [`kition-media-frame`](https://github.com/KitionPkg/kition-base/tree/main/crates/media/frame), [`kition-media-source`](https://github.com/KitionPkg/kition-base/tree/main/crates/media/source) | Frame rates, timecodes, colour, frame buffers and shared media sources |
| [`kition-media-audio-dsp`](https://github.com/KitionPkg/kition-base/tree/main/crates/media/audio-dsp) | Audio effects, channel routing and loudness measurement |
| [Other `kition-media-*` crates](https://github.com/KitionPkg/kition-base/tree/main/crates/media) | Rust codecs, encoders, container readers and writers usable individually |
| [`kition-headless`](https://github.com/KitionPkg/kition-base/tree/main/crates/kition-headless), [`kition-kit-server`](https://github.com/KitionPkg/kition-base/tree/main/crates/kition-kit-server) | Serve a `KitDocument` headless over the Kit Process Protocol |
| [`kition-kits`](https://github.com/KitionPkg/kition-base/tree/main/crates/kition-kits) | The servers behind `kition mcp` and `kition serve`: kits as agent tools, drafts, guarded writes |
| [`kition-kit-host`](https://github.com/KitionPkg/kition-base/tree/main/crates/kition-kit-host), [`kition-kit-process-protocol`](https://github.com/KitionPkg/kition-base/tree/main/crates/kition-kit-process-protocol) | Launch kit processes and speak their protocol |
| [`kition-convergence`](https://github.com/KitionPkg/kition-base/tree/main/crates/kition-convergence), [`kition-env`](https://github.com/KitionPkg/kition-base/tree/main/crates/kition-env) | Performance suite; kits as training and evaluation environments |

## Quick start

Embed a kit in your app, from npm:

```sh
npm install @kition/sdk
# @kition/sdk/embed          the editor in your page
# @kition/sdk/embed/server   or: the editor by signed iframe URL, served by your server
# @kition/sdk/script         read and edit documents from code
```

The Note kit's editor and its engine are the npm package `@kition/note`; the fonts the kits use
are packages of their own. `kition kit export` writes the folders your kit origin serves:

```sh
npx -y @kition/cli kit export note --out public/kits
# public/kits/note-ui/     the editor and its engine
# public/kits/resources/   the fonts, once for every kit you export
```

Upload what it wrote as it is: the editor reads its fonts from `resources/` beside its own folder. A
kit that brings no fonts or other files of the kind has no `resources/`.

Run kits on a server, from any language (JSON lines on stdin and stdout,
[hosts](docs/sdk/hosts.md)):

```sh
npm install -g @kition/cli
kition kit install note
kition serve --workspace "$PWD"
```

To run the examples, start in the folder where you exported Note above. The workspace
links Kition Tessera, so clone it beside this repository.

```sh
export KITION_KITS_DIR="$PWD/public/kits"
git clone https://github.com/KitionAI/kition-tessera
git clone --recurse-submodules https://github.com/KitionAI/kition-sdk && cd kition-sdk
pnpm install

# A kit of your own: the grid example's contract tests, and its headless executable, in Kition Base
(cd base && cargo test -p grid-kit --test contract && cargo build -p grid-kit-headless)

# The embed example serves Note at http://127.0.0.1:5310. Stop it before continuing.
pnpm example:embed

# Scripts on the Note kit package, in Node
pnpm test:sdk:example

# The agent example starts the standalone MCP server built from this checkout.
cargo build -p kition-kits --bin kition-kits-mcp
kition kit install note
export KITION_KIT_NOTE_BINARY=$(kition kit info note --json | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).executable')
node examples/agent-mcp/run.mjs
```

The pictures in this README are made by [`tools/readme-shots.mjs`](tools/readme-shots.mjs) from
these examples, running; it is a tool, not a test.

## Documentation

- The **[SDK guide](docs/sdk/README.md)** covers the Command and Script APIs, embedding,
  server use, the `kition` command line, agents, environments and distribution.
- **[Platform contracts](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/index.md)**: the engine contract, the Kit UI and Kit
  Process protocols, the Kit Data Model, capability sets, and conformance levels. Start with the
  [engine contract](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/engine.md) to write a kit.
- **[Call context](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/call-context.md)**: how writes name what they rest on, and
  the refusals when it has changed.

## Build and test

The workspace links Kition Tessera, so clone
[kition-tessera](https://github.com/KitionAI/kition-tessera) beside this repository first. What it shares
with the kits, [Kition Base](https://github.com/KitionPkg/kition-base), is the submodule `base/`.

```sh
git submodule update --init
pnpm install --frozen-lockfile
cargo build --manifest-path base/Cargo.toml -p kition-kit-mock   # the tests of kition-cli launch the mock kit's executable
cargo test
pnpm typecheck
pnpm test
```

[CONTRIBUTING.md](.github/CONTRIBUTING.md) names the toolchain and the check every change passes;
[docs/development.md](docs/development.md) covers the npm packages, and
[docs/quality.md](docs/quality.md) and [features.yaml](features.yaml) the tests. Changes are in [CHANGELOG.md](CHANGELOG.md).

<!-- kition-family:begin (generated by kition-base from templates/community/repositories.json, its family; edit the data there, not this text) -->
## The Kition family

Kition is the open pro suite for AI: 16 kits, editors that people and AI agents use on the same files, and the products around them ([all repositories](https://github.com/KitionAI)).

| Product | What it is | Links |
| --- | --- | --- |
| Kition Desktop | The open pro suite for AI: 16 editors and an agent in one desktop app | [GitHub](https://github.com/KitionAI/kition) · [kition.ai](https://kition.ai) |
| Kition Showcase | Sample files for every kit | [GitHub](https://github.com/KitionAI/kition-showcase) · [kition.ai/showcase](https://kition.ai/showcase) |
| **Kition SDK** | Put Kition's editors in your product, and give the same files to your AI agent | [GitHub](https://github.com/KitionAI/kition-sdk) · [developer.kition.ai](https://developer.kition.ai) |
| `kition` command line | Install kits on demand and run them for your agent: `npx @kition/cli` | [developer.kition.ai](https://developer.kition.ai) · [Guide](https://github.com/KitionAI/kition-sdk/blob/main/docs/sdk/cli.md) |
| Kition One | A self-hosted team workspace built on Kition's kits, with real-time co-editing; in development | [one.kition.ai](https://one.kition.ai) |
| Kit Harness Protocol (KHP) | The open protocol by which an AI agent uses a kit | [GitHub](https://github.com/kitharness/kitharness) · [kitharness.org](https://kitharness.org) |
| Kition Base | What Kition's kits are built on: the engine contract, the data model, the protocols and the editor | [GitHub](https://github.com/KitionPkg/kition-base) |
| Kition Tessera | The design system for kits | [GitHub](https://github.com/KitionAI/kition-tessera) · [tessera.kition.ai](https://tessera.kition.ai) |
| Kition Universe | A 3D map of the kits and what they make | [GitHub](https://github.com/KitionAI/kition-universe) · [universe.kition.ai](https://universe.kition.ai) |
| Kition Resources | The open fonts and the recordings of instruments the editors use | [GitHub](https://github.com/KitionAI/kition-resources) |

| Product line | Kits |
| --- | --- |
| Office | [Note](https://github.com/KitionAI/kition-note) · [Table](https://github.com/KitionAI/kition-table) · [Board](https://github.com/KitionAI/kition-board) · [Doc](https://github.com/KitionAI/kition-doc) · [Sheet](https://github.com/KitionAI/kition-sheet) · [Slide](https://github.com/KitionAI/kition-slide) · [PDF](https://github.com/KitionAI/kition-pdf) · [HTML](https://github.com/KitionAI/kition-html) |
| Design | [Photo](https://github.com/KitionAI/kition-photo) · [Design](https://github.com/KitionAI/kition-design) · [Mockup](https://github.com/KitionAI/kition-mockup) |
| Media | [Film](https://github.com/KitionAI/kition-film) · [Motion](https://github.com/KitionAI/kition-motion) · [Music](https://github.com/KitionAI/kition-music) |
| Engineering | [CAD](https://github.com/KitionAI/kition-cad) · [Scene](https://github.com/KitionAI/kition-scene) |
<!-- kition-family:end -->

## License

Apache-2.0; see [LICENSE](LICENSE). Every part of the SDK is free to use, in development and in
production, with no license key.

Portions of the media crates of Kition Base, which the SDK is built with, are derived from projects
dual-licensed under MIT or Apache-2.0, used under the MIT License and credited in [NOTICE](NOTICE).
