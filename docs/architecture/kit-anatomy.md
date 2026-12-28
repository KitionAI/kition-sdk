---
layer: architecture
summary: The parts of one kit (engine, KDM bridge and schema, command catalogue, agent settings, editor, manifest, cases) and what builds, binds and checks each.
read-when: You start work in a kit repository and need to know which part a change belongs to, which contract that part meets, and which check proves it.
deeper: layers.md, ../platform/kits/engine.md, ../platform/kits/ui.md, ../platform/kits/manifest.md, ../platform/kits/levels.md, ../standards/kit-repository.md
---

# What a kit is made of

A kit is one editor for one kind of file. It is built from one Rust engine, compiled twice, plus a
web editor around it, a manifest that tells every host what the kit is, and the cases that say
what it must do. This page names each part, where it lives in a kit repository, the contract it
meets and the check that proves it. Everything here was read on `kition-slide` and `kition-note`,
which have the detailed layout shown; rule [KR1](../standards/kit-repository.md#rules)
(`templates/kit/layout.json`) fixes only the top level every kit shares and records each kit's
exceptions (HTML and Table keep their executable under `apps/`, HTML has no `bindings/`).

## The parts at a glance

```text
crates/engine, formats, render|view, ...  ──► the engine (Rust)
crates/kdm/kdm-model + model/schema.json  ──► the bridge to the Kit Data Model
bindings/wasm   (kition-<kit>-kit)        ──► the engine as WebAssembly  ─┐
                                                                          ├─► web/ editor ─► @kition/<kit>
bindings/headless (kition-<kit>)          ──► the native executable ─────┼─► @kition/<kit>-<platform>
kit.json, agent/                          ──► manifest, agent settings ───┘
features.yaml, cases/, conformance/       ──► what the kit must do, and its fixtures
```

| Part | Where | Contract | Checked by |
| --- | --- | --- | --- |
| Engine | `crates/`, `bindings/wasm` | [engine contract](../platform/kits/engine.md) (E rules) | `kition_kit::testing::check_contract`, `tools/check-sdk.mjs` |
| KDM bridge and schema | `crates/kdm/kdm-model`, its `model/schema.json` | [engine contract 2](../platform/kits/engine.md#engine-contract-2), [data model](../platform/data-model.md) | `tools/check-manifest.mjs` (K10 to K14), the kit's round-trip tests |
| Command catalogue | the engine's `commands()` | [commands](../standards/commands.md) (I, N, A, G, P, F rules) | `kition_kit::testing::check_commands`, `tools/vocabulary.mjs`, `tools/check-common.mjs` |
| Agent settings | `kit.json` `agent`, `agent/guide.md`, `agent/checks.json` | [agent interface](../standards/agent-interface.md), [`KitAgent`](../platform/sets/agent.md) | `crates/kition-kits/src/definitions.rs` when loaded; the agent tests rules T1 to T8 require (gaps such as Slide's T5 are [departures](../standards/agent-interface.md#departures-today)) |
| Editor | `web/` | [kit editors](../platform/kits/ui.md) (U rules), [Kit UI protocol](../platform/reference/ui-protocol.md) | the flow test through `@kition/base/dev-host` |
| Manifest | `kit.json` | [manifest](../platform/kits/manifest.md) (K rules), `schemas/kit.schema.json` | `tools/check-manifest.mjs` |
| Cases and fixtures | `features.yaml`, `cases/`, `conformance/` | [kit repository](../standards/kit-repository.md) KR10, KR11; [quality terms](../standards/quality-terms.md) | `tools/check-steps.mjs`, `tools/check-expected.mjs` |

## The engine

The engine is the kit's own model of the document, its commands, undo and drawing, written in Rust
under `crates/` in groups: `engine/`, `formats/` (readers and writers of the kit's files), and
drawing (`render/` in Slide, `view/` in Note), with groups a kit's content needs (Slide's `support/`
and `media/`). The kit's engine facade is reached through one session: Slide's engine crate says
that the editor and the executable both go through its `Session::execute`.

`bindings/wasm` (the crate `kition-<kit>-kit`) implements `kition_kit::KitDocument` for one open
document and exports it with `export_kit_document!` (and `export_kit_tools!` for the engine's own
pointer tools). The trait's members are what every host may call: `open`, `create`, `render`,
`execute`, `inspect`, `commands`, `save`, `export`, `check`, and the agent face (`agent_inspect`,
`agent_commands`, `agent_check`). The web editor's `engine` script builds this crate with
`wasm-pack` into `web/public/engine`.

`bindings/headless` (the crate `kition-<kit>`) is the native executable. It links the same
`kition-<kit>-kit` crate and serves it through `kition_headless::Headless`, configured from
`include_str!` of `kit.json`, over the [Kit Process Protocol](../platform/reference/kit-process-protocol.md).
So the editor's engine and the headless engine are one body of code
([map invariant 3](README.md#what-holds-everywhere)). The kit touches no file itself: it reads and
writes through its host's `storage.*` by handle.

Checks: `check_contract` (E1 to E4) from the kit's Rust tests (Note's `bindings/wasm/tests/contract.rs`),
`tools/check-sdk.mjs` against the built module, and the levels of
[conformance levels](../platform/kits/levels.md#conformance-levels-and-testing): L1 Engine is these
two plus a valid manifest.

## The bridge to the Kit Data Model

Under engine contract 2 (`kit.json` `engine.contract: 2` with the capability `kdm`, rule K10) the
document is a KDM state and the engine holds a view of it. `kition-kit`'s feature `session`
supplies the machinery: the kit implements `KitModel` (`schema`, `load`, `apply`, `validate`,
`import`, `export`), and `KitSession` owns the KDM state, the undo of the person's and the agents'
scopes, the change exchange and the blobs. A command that changes the document becomes one
transaction (`KitSession::execute`), and the view is patched from the objects it changed. Engine
rule E12 also lets a bridge change its view first and record the difference as the transaction;
Slide's bridge works that way (`SlideSession::record` in its `kdm-model` crate).

`crates/kdm/kdm-model` is that bridge (Slide's crate is `kdm-model`, Note's `kition-note-kdm`): it
maps the engine's model to objects of the kit's schema and back. The schema is
`crates/kdm/kdm-model/model/schema.json`, named by `kit.json` `model.schema` with its
`model.schemaVersion` (K12). It declares the kit's object types, fields and marks; shared types and
names come from kition-sdk, never from a copy in the kit
([vocabulary](../standards/vocabulary.md)). How the table, transactions and undo work is
[KDM](../sdk/kdm.md).

Checks: `tools/check-manifest.mjs` (K10 to K14), the kit's save-and-reopen tests (Note's case
`note.editing/save-reopen` runs `round_trip_tests::editing_commands_survive_save_and_reopen`), and
the vocabulary check on stored names (`node tools/vocabulary.mjs --kits <kit>`).

## The command catalogue

The catalogue is the list the engine's `commands()` answers: one `KitCommand` per command with its
id, title, description, `schema` (the parameters) and, for a read command, `outputSchema`. Both
kits build it in `bindings/wasm` (Slide describes each command in `described.rs`). The headless
executable lists the entries through `command.list`, filtered by the caller's role, and `kition mcp`
reads them there; an agent is offered the commands that have a parameter schema and are not
`agent.editorOnly` (F3). The catalogue is the one source for agents, the SDK's generated typings
and the command reference (rule F6); the checked-in typings that lag it are a
[departure](../standards/commands.md#departures-today). The manifest
contract also describes an `agent/commands.json` file generated from it (a SHOULD of K17); neither
Slide nor Note ships one, so hosts ask the engine.

Ids, namespaces, verbs and parameter names follow [commands](../standards/commands.md); the names,
shapes and units of values follow [vocabulary](../standards/vocabulary.md); what an agent is
offered follows [agent interface](../standards/agent-interface.md).

Checks: `kition_kit::testing::check_commands` from each kit's `bindings/wasm/tests/commands.rs`
(F rules: a description for every command, an output schema for each offered read command or the
reason it answers nothing), `tools/check-common.mjs` (the
shared commands of [`KitCommon`](../platform/sets/common.md)), `tools/vocabulary.mjs`, and in a kit
with comments `kition_headless::comments_ready::check`, which runs the comment commands as an agent
does.

## The agent settings

`kit.json` `agent` says how the catalogue is offered to an agent: `prefix` (the tool names,
`slide_run`, `note_inspect`), `tools`, `drafts`, `objectModel`, `layout`, and `editorOnly`, the
commands closed to agents with the call an agent makes instead. `crates/kition-kits/src/definitions.rs`
reads these when `kition mcp` or `kition gateway` loads the kit. The `agent/` folder holds
`guide.md` (the guide for models, whose start section `kition mcp` puts into its instructions, rules
R12 and C8) and `checks.json` (the check catalogue: every code the kit's check reports, each with a
fixture in `conformance/`).

Checks: the kit's own agent tests named by the T rules of
[agent interface](../standards/agent-interface.md#rules) (written forms, read and write back, the
start example, closed commands, the write guard). `kition_headless::agent_ready::check` runs the
package's phases (schemas, act, undo, verify, preview, files) in process, on a backend the kit's test
makes, over a copy of `conformance/`, and checks that the commands the fenced examples of `README.md`
and `agent/guide.md` show are ones an agent may run (K17a); the Agent-ready suite of
[conformance](../platform/conformance.md#agent-ready-profile) also launches the executable and calls
the MCP tools. How a call is served is [one agent call](agent-path.md).

## The editor

`web/` is a Vite and React application (`web/package.json`, named `kition-<kit>-ui`) that depends on
`@kition/base` and `@kition/tessera`. It imports `@kition/base/editor` for the host connection, the
document session (`useKitDocument`), the engine worker and canvas, and the shared components;
`@kition/base/protocol` for the Kit UI protocol types. Its tests use `@kition/base/host` (`mountKit`)
and `@kition/base/dev-host` to play the host. The engine runs in a Web Worker (`kitEngine.worker.ts` in `packages/kit-editor`), so a
failing engine cannot take the page down. The editor reaches its host only through the Kit UI
protocol: it reads and writes the file with `host/read` and `host/write`, and keeps the KDM state
with `host/kdmStateRead` and `host/kdmStateWrite`.

Contract: [kit editors](../platform/kits/ui.md) (U rules, the `KitCommon` actions) and `kit.json`
`ui` (mode, display, menus, keys).

Checks: `test:flow` mounts the editor in `@kition/base/dev-host` and drives it in a browser (L2
Editor); both kits' tests use `@kition/base/dev-host`'s `/common-smoke` and `/mode-smoke` for the
common actions and the display modes, and Note's flow also runs `/check-ui-ids` on its UI ids;
`test:contract` runs `tools/check-manifest.mjs` on `kit.json` with the built module.

## The manifest

`kit.json` at the repository root is what every host reads first: `id` (`kit.slide`), `name`,
`version`, `khp`, `level`, `engine` (`runtime: "rust-wasm"`, `module`, `class`, `contract`,
`crate`), `formats`, `creates`, `exports`, `capabilities`, `ui`, `agent`, `headless` (`executable`,
`protocol: "kition-kit/1"`, `features`), `model`, `collaboration` (leases and the comment commands)
and `objectModel`. The headless executable compiles it in, so its `kit.initialize` answer and the
manifest agree (K9).

Contract: [manifest](../platform/kits/manifest.md), `schemas/kit.schema.json`. Check:
`tools/check-manifest.mjs`, which also reports which platform levels (L1 to L5) the manifest's
fields allow; what a level needs beyond the manifest (the L1 engine checks, L4 publication) it
does not check.

## Cases and conformance fixtures

`features.yaml` lists the kit's features, each with its status, the code `paths` it lives in and its
`cases`; `protected` names the expected results only a maintainer changes. Each case is
`cases/<feature>/<case>/case.yaml` (or `cases/regressions/<issue>/`): an `intent`, a `layer`
(`gate` and the others of [quality terms](../standards/quality-terms.md)), `steps` that name a real
test (`cargo-test` with a package and a filter, a script, a scenario) and `expected` results.
`conformance/` holds the fixtures the Agent-ready suite opens: `basic.<ext>`, the fixture
`agent/checks.json` names for each check code (`check-missing-media.kslide` for
`slide.missing-media`), `overflow.<ext>` where the conformance profile asks for the layout phase
(Slide has one, Note none), `edit.json` and `expected/`.

Checks: `tools/check-steps.mjs` (every step reaches a test, KR11), `tools/check-expected.mjs`
(changes to protected paths and weakened tests, KR10), `tools/sync-kit.mjs` (the layout, KR1 to
KR4). The kit's own `docs/quality.md` says how to run them.

## What gets published

A kit version (`kit.json` `version`) is published as npm packages, written and checked by
`tools/kit-npm-package.mjs` ([distribution](../sdk/distribution.md#kit-packages-and-the-kit-index)):

| Package | Holds | Used by |
| --- | --- | --- |
| `@kition/<kit>-<platform>` | `kit.json` and the executable `kition-<kit>`, with `agent/guide.md` and `agent/checks.json` beside them when the kit has them (`checks.json` is required at the Agent-ready tiers) | `kition`, which installs it into its kit store (`kition kit install`, or `kition mcp` on first use) |
| `@kition/<kit>` | the folder `<kit>-ui/`: `index.html`, the engine, the kit's `kit.json` and the list of its [resources](../standards/kit-resources.md) (fonts), which are packages of their own | an embedding page serving it from its own origin, and `kition gateway` for its editor page |

The kit index `@kition/kits` lists the published kits and versions `kition` installs from.

## Why it is built this way

**One engine crate, two builds.** The WebAssembly binding and the executable link the same crate,
so a document edited in a page and one edited headless give the same file, and a bug is fixed once.

**The schema in the kit, the types in the SDK.** A kit owns which objects it has; the names and
shapes of shared values come from kition-sdk, so an agent that learned one kit's colour or frame
writes it the same way in every kit, apart from the
[vocabulary's departures](../standards/vocabulary.md#departures-today).

**The catalogue comes from the engine.** Hosts and agents read `commands()` through the engine, so
what an agent is told is the engine's own list, filtered by what is offered to agents; no host
keeps a second list that could drift from it.

**Cases name real tests.** `tools/check-steps.mjs` checks that a case's steps resolve to a test that
exists, so a feature marked as working names the test that guards it; what that test catches is in
its assertions.

**The manifest is compiled into the executable.** The executable answers `kit.initialize` from the
`kit.json` it was built with, and `KitManager` refuses an executable whose kit id or version differs
from the installed manifest's, so a stale build does not serve under a newer manifest.
