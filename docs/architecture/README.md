---
layer: map
summary: The map of Kition's architecture: the layers, what each one owns, the rules that hold everywhere, and which page to read next.
read-when: You are about to change a Kition repository for the first time, or you do not know which layer a change belongs to.
deeper: layers.md, ../standards/README.md, ../platform/index.md, ../sdk/architecture.md, ../platform/data-architecture.md
---

# Kition architecture: the map

This page is the one to read first. It names the layers, says what each one owns and what it must
never do, and points to the page that explains each. It holds no field tables and no message
shapes: follow a link only when your task needs that layer.

To find a page or one section without reading whole files, run `node tools/docs.mjs --map`,
`--find <word>`, `--for <path you are changing>` or `--section <page>#<heading>`.

## What Kition is

Kition is 16 editors, called kits, one per kind of file. A kit is one engine with three users: a
person (the kit's editor), an AI agent (the kit's tools) and a program (a script or a host). All
three change a document through the same engine, with the same commands (and, for programs and
agents, the same object model), and the result is the same file.

## Three questions, three layers

| Layer | The question it answers | Owns | Read |
| --- | --- | --- | --- |
| **KHP**, Kit Harness Protocol | How does an agent talk to a kit? | The tools (`inspect`, `run`, `query`, `batch`, `check`, ...), their results, error codes, drafts and the safety rules | [KHP](../sdk/khp.md) |
| **KCA**, Kit Control API | What can be read and changed? | Each kit's commands and object types, and one vocabulary for the names, shapes and units of their values | [KCA](../sdk/kca.md) |
| **KDM**, Kit Data Model | How is a document stored? | Objects, transactions, changes, undo, drafts, the file | [KDM](../sdk/kdm.md), then [the data architecture](../platform/data-architecture.md) |

KHP is only the agent's way in. A person's editor and a host program reach a kit through Kition's
host protocols (below). Every way in ends at the kit's engine: a KCA command, or a batch of the
object model (`model/batch` for scripts and extensions, `<prefix>_batch` for agents). A command
that changes the document is one KDM transaction, recorded by the session or by the kit's bridge
after it changed its view ([engine contract](../platform/kits/engine.md#engine-contract-2) E12);
the model operations of a batch are one transaction too
([`KitObjectModel`](../platform/sets/object-model.md) OM4). A command that only reads makes none.

## The runtime stack

From the outside in. Each layer calls the one below it, with one exception: a script with
`openKitPackage` loads a kit's engine into its own process, hands it bytes and stores the bytes it
returns ([the hosts](hosts.md#a-script-with-kitionsdkscriptnode)).

| # | Layer | What it is | It never | Read |
| --- | --- | --- | --- | --- |
| 1 | **Consumers** | A person in an editor, an agent over MCP, a script, a host application | changes a document except through a kit's engine | [the ways in](../sdk/README.md#ways-in) |
| 2 | **Hosts** | What shows editors and owns files, storage and identity: a page with `@kition/sdk/embed`, `kition gateway`, `kition serve`, `kition mcp`, Kition Desktop | keeps a kit's logic; a host passes calls and stores what it is given | [integration architecture](../sdk/architecture.md), [host contract](../platform/kits/host.md) |
| 3 | **Host protocols** | The Kit UI protocol (an editor in an iframe) and the Kit Process Protocol (a kit's executable started by `kition`) | carries anything but declared messages | [Kit UI protocol](../platform/reference/ui-protocol.md), [Kit Process Protocol](../platform/reference/kit-process-protocol.md) |
| 4 | **The kit** | An engine (WebAssembly in the browser, a native executable headless), its editor, its manifest `kit.json`, its command catalogue and its schema | touches a path, a store or another kit | [engine contract](../platform/kits/engine.md), [kit editors](../platform/kits/ui.md), [manifest](../platform/kits/manifest.md) |
| 5 | **The Kit Data Model** | One table of objects per document, changed by transactions, written in one encoding | knows a kit's object types beyond its schema | [data model](../platform/data-model.md), [`KitModel`](../platform/sets/model.md) |
| 6 | **The file and the host's store** | The document's file, and what the file cannot hold, kept by the host under the file's id | is written by a kit directly: a kit hands bytes to its host, which writes them | [where a document's data lives](../platform/data-architecture.md#10-what-is-stored-outside-the-file) |

The data itself has five layers of its own (container, content encoding, value rules, shared
types, the kit's schema): [the data architecture](../platform/data-architecture.md#2-five-layers).

## What holds everywhere

These are the invariants a change must not break. Each links to the page that states it in full.

1. **A document changes only through its engine, as transactions of the Kit Data Model:** a
   command, or a batch of the object model. Nobody edits a file's bytes, an agent included; a file's
   bytes are what an engine saved from its object table
   ([how people and agents change a document](../platform/data-architecture.md#11-how-people-and-agents-change-a-document)).
2. **One set of commands for people, programs and agents.** A menu, a key, a script and an agent's
   tool call run the same command id with the same parameters; a command a kit keeps for a person
   (`agent.editorOnly`) names the call an agent makes instead
   ([why](../sdk/architecture.md#one-set-of-commands-for-people-programs-and-agents)).
3. **One engine, in the browser and headless.** The editor's WebAssembly engine and the native
   executable are the same code, so a file edited either way is the same file
   ([why](../sdk/architecture.md#one-engine-in-the-browser-and-headless)).
4. **One name per concept.** The rule: what a read returns is what the command parameter takes and
   what the file stores, with the same name, shape and unit in all 16 kits ([KCA](../sdk/kca.md);
   the check is `tools/vocabulary.mjs`, described in
   [development](../development.md#the-vocabulary-gate)). The kits that still differ are listed
   under the [vocabulary's departures](../standards/vocabulary.md#departures-today) and the
   [agent interface's](../standards/agent-interface.md#departures-today); an agent's times are
   seconds, which `kition-kits` converts to the ticks a kit stores.
5. **The file is the document.** What the file's format can hold goes in the file; the rest is
   kept by the host under the file's id, and a kit never touches a path
   ([why](../sdk/architecture.md#the-file-is-the-document)).
6. **The host owns files, storage and identity.** Kition keeps no files and no accounts
   ([why](../sdk/architecture.md#you-implement-the-host-services-kition-keeps-no-files-and-no-accounts)).
7. **One writer at a time.** No host merges two writers
   ([why](../sdk/architecture.md#one-writer-at-a-time-versions-and-conflicts-not-merges)). A file's
   save names the version it read, and a save over a newer one is refused (`EmbedConflictError`
   from an embedding page's storage, `file_conflict` in `kition`'s hosts). A document-data
   commit names the data version it read, in an embedding page, the URL embed and every
   workspace writer (`kition gateway`'s editors, headless saves, draft merges), and one over newer
   data is refused; a workspace store gives every commit a new generation and compares and writes
   in one critical section, and `store.lock` gives the data one writing process
   ([one commit, one version](../sdk/document-data.md#one-commit-one-version)). Co-editing is a
   separate capability ([`KitCollab`](../platform/sets/collab.md)).
8. **Dependencies go one way.** A kit depends on kition-sdk's crates and packages; kition-sdk
   depends on no kit, and no kit depends on another
   ([where the code is](../platform/data-architecture.md#9-where-the-code-is-and-which-way-dependencies-go)).
   A shared type is defined in kition-sdk first, never copied into a kit. Inside kition-sdk, what a
   kit is built on uses nothing of what a product uses ([the base and the SDK](layers.md#the-base-and-the-sdk)).

## Where the code is

Every crate and package of this repository is in one layer; [the layers and where the code
is](layers.md) lists each with its job and the dependencies between them.

| Layer | Crates (`crates/`) | Packages (`packages/`) |
| --- | --- | --- |
| Consumers | `kition-env` | `script`, `extensions` |
| Hosts | `kition-cli`, `kition-kits`, `kition-kits-http`, `kition-kit-host`, `kition-http-guard`, `kition-open-token`, `kition-license` | `kition` (`@kition/cli`), `embed`, `embed-server`, `gateway-page`, `kit-host`, `kit-dev-host`, `sdk` |
| Host protocols | `kition-kit-process-protocol`, `kition-kit-server`, `kition-headless`, `kition-sync-protocol` | `kit-ui-protocol`, `sync` |
| The kit | `kition-kit`, `kition-fontbook`, `kition-office-core`, `kition-hyphenation`, `kition-word-count`, `kition-affinity`, `media`, `kition-kit-mock`, `kition-convergence` | `kit-editor` |
| The Kit Data Model | `kition-kdm` | `kdm` |
| The file and the host's store | `kition-container`, `kition-package`, `kition-resources`, `kition-document-store` | none |

A kit's repository holds the kit layer's own code, in the top level every kit shares (rule
[KR1](../standards/kit-repository.md#rules), `templates/kit/layout.json`, which also records each
kit's exceptions): `crates/` (engine, formats, render, the bridge to the Kit Data Model and its
schema), `bindings/` (the WebAssembly binding and the headless executable; HTML and Table still
keep the executable under `apps/`), `web/` (the editor) and `kit.json`. [What a kit is made of](kit-anatomy.md)
says what each part is and which check covers it; the kit's own `docs/architecture.md` describes its
crates and data flow.

## Which page next

The rules a change must follow are the [standards](../standards/README.md): each rule has an id and
names the check that enforces it. The pages under them explain and specify.

| You are changing | Read |
| --- | --- |
| Which layer a crate or package belongs to, or a dependency between them | [the layers and where the code is](layers.md) |
| A kit's engine, bridge, catalogue, editor, manifest or cases | [what a kit is made of](kit-anatomy.md); then [engine contract](../platform/kits/engine.md), [manifest](../platform/kits/manifest.md) |
| How a document opens, saves, drafts or closes, and what a failure tells whom | [a document from open to save](document-lifecycle.md); then [document data](../sdk/document-data.md) |
| How an agent's tool call is checked, run, rolled back or saved | [one agent call, end to end](agent-path.md); then [agent tools](../sdk/agent.md) |
| A host, or which services a kit can count on in each | [the hosts](hosts.md); then [host contract](../platform/kits/host.md) |
| A command, its parameters or what a read returns | [commands](../standards/commands.md) and [agent interface](../standards/agent-interface.md); then [KCA](../sdk/kca.md), [`KitCommon`](../platform/sets/common.md), [agent tools](../platform/sets/agent.md) |
| A stored field, an enum value or a unit | [vocabulary](../standards/vocabulary.md); then [the data architecture](../platform/data-architecture.md), [shared types](../platform/shared-types.md) |
| Anything kept outside the document's file | [document data](../standards/document-data.md) and [attachments](../standards/kit-assets.md); then [what is stored outside the file](../platform/data-architecture.md#10-what-is-stored-outside-the-file), [KDM](../sdk/kdm.md) |
| A font, a recording or another data file a kit brings | [kit resources](../standards/kit-resources.md); then [engine contract](../platform/kits/engine.md) E9c |
| The editor and what it asks of its host | [kit editors](../platform/kits/ui.md), [Kit UI protocol](../platform/reference/ui-protocol.md) |
| The headless executable or `kition` | [Kit Process Protocol](../platform/reference/kit-process-protocol.md), [the command line](../sdk/cli.md) |
| An embedding page's API | [embed](../sdk/embed.md), [`KitEmbed`](../platform/sets/embed.md) |
| Links, attachments, pointer tools, drawing objects | the capability set of that name in [the platform index](../platform/index.md#3-capability-sets) |
| Repository files every kit shares, or a check | [kit repository](../standards/kit-repository.md); then [development](../development.md), [quality](../quality.md) |
