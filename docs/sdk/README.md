---
layer: guide
summary: The Kition SDK front page: the Command and Script APIs, the ways in (embed, viewer, URL, headless, command line), getting kits, versions, licence.
read-when: You are new to the Kition SDK and must choose how to use the kits: in your web page, on a server, from the command line or for an agent.
deeper: architecture.md, embed.md, headless.md, cli.md, agent.md
---

# Kition SDK

Version **0.2.2027010100** (`sdk.json`; changes in [CHANGELOG.md](../../CHANGELOG.md)).

Kition is 16 professional editors, called kits. The same kit and the same engine serve a person
(the editor), an AI agent (commands) and a program (code), so a person in your web app, your
agent and your server work on the same file with the same engine.

All 16 Kition kits are published: Note, for Markdown notes; Table, for `.ktable` tables; Board,
for whiteboards; Doc, for word-processing documents (`.docx`); Sheet, for spreadsheets; Slide, for
presentations; PDF; HTML, for `.html` pages; Photo, for layered images; Design, for posters,
covers and social posts; Mockup, for interface designs; Film, for video projects; Motion, for
motion graphics; Music, for songs and scores; CAD, for `.dxf` drawings; and Scene, for 3D scenes
(`published-kits.json`). The [platform documentation](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/index.md) describes the
contracts behind this guide.

## Two programmable interfaces

- **Command API**: each kit's catalogue of named commands, each with a parameter schema. Agents
  call it over MCP (`kition mcp`: `<kit>_run`, `<kit>_commands`, ...; [agent.md](agent.md)), the
  `kition` command line serves it, and programs in any language call it as JSON lines
  (`kition serve`: `command.list`, `command.execute`; [hosts.md](hosts.md)). An editor embedded
  in your page serves the same tools to your agent (`editor.agentPort`, [embed.md](embed.md)).
- **Script API**: the typed object model for TypeScript, `@kition/sdk/script` ([script.md](script.md)):
  the same script runs on an embedded editor in a web page or in Node with either the kit's
  WebAssembly engine or its native executable. When the kit provides them, agents can use
  `<kit>_query` and `<kit>_batch` to work with the same objects.

## Ways in

The ways in differ by where the kit runs. An agent is not a way in but a kind of user: it works
next to people in the ways in below (see [People and agents together](#people-and-agents-together)).

| Way in | Where it runs | What you use | Guide |
| --- | --- | --- | --- |
| **Embed** (client side) | the editor in your web page, its engine as WebAssembly in the browser; files in your storage, people from your identity system | `@kition/sdk/embed` | [embed.md](embed.md) |
| **Viewer** (client side, read-only) | one call in your web page previews many kinds of file (`.docx`, `.xlsx`, `.pptx`, `.pdf`, `.md`, …): the kit is picked by the file's name, read-only, without a toolbar; your assistant can read the document and cannot change it | `KitionViewer` of `@kition/sdk/embed` | [viewer.md](viewer.md) |
| **URL** (server-rendered page) | your server mints a signed iframe URL for one person and one file; the embed server shows the editor and reads and writes the file through HTTP callbacks to your server | `@kition/sdk/embed/server` | [url.md](url.md) |
| **Server / headless** | no page: open, edit, render and save on your servers, from any language as JSON lines or from Node with the Script API | `kition serve`, `@kition/sdk/script/node` | [headless.md](headless.md), [hosts.md](hosts.md), [script.md](script.md) |
| **Command line** (local runtime) | `kition`, a small program that installs kits on demand and runs them for agents and host applications | `kition kit install`, `kition mcp`, `kition serve`, `kition gateway`, `kition agent add` | [cli.md](cli.md), [agent.md](agent.md), [gateway-page.md](gateway-page.md) |

The SDK's editors, URL embeds and scripts are single-user. Kition One provides
[real-time co-editing](collab.md) for teams.

**Host integration.** A host application (an agent tool, a desktop app) integrates through the
command line: it starts `kition gateway --workspace <folder>` and shows the gateway's editor page
in a frame or a window ([gateway-page.md](gateway-page.md)). The agents it runs connect with
`kition mcp`, which relays to the gateway, so their edits of a file open in the page appear there
live. The DeepSeek Harness plugin in kition-sdk (`plugins/deepseek-harness/kition-kits`) is such a
host.

`kition` works like a container tool: a kit is an image, the kit index is the registry,
`kition kit install` is `docker pull`, and `kition mcp|serve|gateway` is `docker run` on a
workspace folder ([cli.md](cli.md)).

Platform documents, by capability: [embed](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/embed.md),
[Kit UI protocol](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/ui-protocol.md) and [kit editors](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/ui.md);
[object model](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/object-model.md) and [Kit Data Model](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/model.md);
[engine contract](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/engine.md), [host contract](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/host.md) and
[Kit Process Protocol](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/kit-process-protocol.md);
[agent tools](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/agent.md); [co-editing](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/collab.md) and the
[sync protocol](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/sync-protocol.md).

Why Kition is built as it is: [one-way.md](one-way.md) (one engine, one set of commands, one name per
concept, one list of errors). What to do when a call fails: [errors.md](errors.md).

Also: [env.md](env.md) (any kit as a training and evaluation environment: generated editing
tasks, rewards, verified traces; `kit-env`); [process-control.md](process-control.md) (time and
memory limits for kit processes); [distribution.md](distribution.md) (what a release and the kit
packages on npm hold). Licence: every way in is free and needs no key (see [licence](#licence)).

## Getting the kits

The kits come from npm: each kit's engine as `@kition/<kit>-<platform>`, its editor as
`@kition/<kit>`, and the kit index as `@kition/kits` ([distribution.md](distribution.md)).
`kition` installs them for you:

```sh
npm install -g @kition/cli          # or, without Node.js: curl -fsSL https://unpkg.com/@kition/cli/dist/install.sh | sh
kition kit install note table       # into the kit store, ~/.kition/kits; --all for every kit
# From your workspace folder, choose the server your client uses.
kition serve --workspace "$PWD"    # the installed kits for a host in any language
kition mcp --workspace "$PWD"      # tools for an MCP client, with kit downloads on first use
```

## Connecting an agent

Every way to connect an agent uses the Command API:

- `kition agent add <claude|codex|cursor>` registers `kition mcp` with Claude Code, Codex or
  Cursor ([cli.md](cli.md#your-agent));
- `kition mcp --workspace <folder>` in any MCP client's configuration ([agent.md](agent.md#by-hand));
- a host plugin: in kition-sdk, the Claude Code plugin (`plugins/claude-code/kition-kits`)
  starts the same server, and the DeepSeek Harness plugin (`plugins/deepseek-harness/kition-kits`)
  starts `kition gateway` for each workspace and gives its agents the same tools through it;
- `editor.agentPort()`, for an agent working in the editor open in your page
  ([embed.md](embed.md), [agent.md](agent.md#open-embed-agentport)).

The tools are each kit's own: `<kit>_inspect`, `<kit>_run`, `<kit>_query`, `<kit>_batch`,
`<kit>_check` and the rest ([agent.md](agent.md#the-server)). `--unified` gives one set of
`kit_<action>` tools for every kit instead, routed by the file's extension, for clients that limit
the number of tools.

## People and agents together

A person and an agent work on one document in three ways:

1. **Taking turns on the file.** The agent edits the file with `kition mcp`; the person's editor
   sees the save as a new version. The Kits Service and your embed storage provider check the
   version on save and reject stale writes (`file_conflict` in
   [hosts.md](hosts.md#errors), `EmbedConflictError` in [embed.md](embed.md), `basis` and `others`
   in [agent.md](agent.md#what-others-changed)).
2. **Drafts the person reviews.** For kits that support drafts, `draft: true` sends edits to a
   draft. The `--drafts` option makes this the default, and a call can still request a direct edit
   with `draft: false`. A person reviews and merges the draft with `kition mcp drafts`
   ([agent.md](agent.md#drafts)), on the gateway's review page
   ([gateway-page.md](gateway-page.md)), or in your page (`editor.draft`, [embed.md](embed.md)).
3. **Live in the open editor.** The agent's edits happen in the editor the person has open, as
   steps of its history: through `kition gateway`, to which `kition mcp` relays
   ([agent.md](agent.md#editors-attached-to-a-gateway)), or through `editor.agentPort()` in your
   page when the page allows live edits (`agentPort({ draft: false })`; by default its edits are
   a draft, [embed.md](embed.md)).

## The path a customer takes

1. **Embed** Note in the web app with its own `StorageProvider` (files on its server).
2. **An agent** edits the same files with `kition mcp --workspace <folder>`
   (`note_run`, `note_query`, `note_batch`) and calls `note_check`.
3. The person sees the agent's edits as new versions of the files; the agent reads the person's.

The two examples do exactly this, and one end-to-end test runs them together:

```sh
pnpm example:embed                                   # the page (examples/embed-app)
EMBED_WORKSPACE=<folder> node examples/embed-app/serve.mjs   # the page keeping files in <folder>
pnpm example:agent <folder>                          # the agent (examples/agent-mcp)
pnpm test:sdk:exit                                   # both, end to end
```

## Versions

- The SDK (`@kition/sdk`), the command line (`@kition/cli` and its platform packages) and the
  DeepSeek Harness plugin (`@kition/dsh-kits`) share the release version in `sdk.json`.
- Each kit has its own version (its `kit.json`), published on npm by the kit's repository;
  `kition` installs the newest version it can run, or the one you name
  ([cli.md](cli.md#the-kit-index)).
- The protocols are at version 1: the Kit Process Protocol (`kition-kit/1`), the Kits Service API,
  the sync protocol (`kition-sync/1`) and the gateway's (`kition-gateway/1`).

## Licence

Every way in is free, open source (Apache-2.0), and needs no licence key, in development and in
production: editors embedded in a web page (`@kition/sdk/embed`) and single-user URL embedding,
`@kition/sdk/script` scripts, and `kition` with the kits it runs (`kition serve`, `kition mcp`,
`kition gateway`) on any machine, your servers included. Nothing shows a mark or prints a
warning.
