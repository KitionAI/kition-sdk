---
layer: map
summary: The map of Kition's architecture: the layers, what each one owns, the rules that hold everywhere, and which page to read next.
read-when: You are about to change a Kition repository for the first time, or you do not know which layer a change belongs to.
deeper: ../standards/README.md, ../platform/index.md, ../sdk/architecture.md, ../platform/data-architecture.md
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
three change a document through the same commands, on the same engine, and the result is the same
file.

## Three questions, three layers

| Layer | The question it answers | Owns | Read |
| --- | --- | --- | --- |
| **KHP**, Kit Harness Protocol | How does an agent talk to a kit? | The tools (`inspect`, `run`, `query`, `batch`, `check`, ...), their results, error codes, drafts and the safety rules | [KHP](../sdk/khp.md) |
| **KCA**, Kit Control API | What can be read and changed? | Each kit's commands and object types, and one vocabulary for the names, shapes and units of their values | [KCA](../sdk/kca.md) |
| **KDM**, Kit Data Model | How is a document stored? | Objects, transactions, changes, undo, drafts, the file | [KDM](../sdk/kdm.md), then [the data architecture](../platform/data-architecture.md) |

KHP is only the agent's way in. A person's editor and a host program reach a kit through Kition's
host protocols (below). Every way in ends at the same KCA commands, and every command is one KDM
transaction.

## The runtime stack

From the outside in. A layer talks only to the one below it.

| # | Layer | What it is | It never | Read |
| --- | --- | --- | --- | --- |
| 1 | **Consumers** | A person in an editor, an agent over MCP, a script, a host application | writes a document's bytes itself | [the ways in](../sdk/README.md#ways-in) |
| 2 | **Hosts** | What shows editors and owns files, storage and identity: a page with `@kition/sdk/embed`, `kition gateway`, `kition serve`, `kition mcp`, Kition Desktop | keeps a kit's logic; a host passes calls and stores what it is given | [integration architecture](../sdk/architecture.md), [host contract](../platform/kits/host.md) |
| 3 | **Host protocols** | The Kit UI protocol (an editor in an iframe) and the Kit Process Protocol (a kit's executable started by `kition`) | carries anything but declared messages | [Kit UI protocol](../platform/reference/ui-protocol.md), [Kit Process Protocol](../platform/reference/kit-process-protocol.md) |
| 4 | **The kit** | An engine (WebAssembly in the browser, a native executable headless), its editor, its manifest `kit.json`, its command catalogue and its schema | touches a path, a store or another kit | [engine contract](../platform/kits/engine.md), [kit editors](../platform/kits/ui.md), [manifest](../platform/kits/manifest.md) |
| 5 | **The Kit Data Model** | One table of objects per document, changed by transactions, written in one encoding | knows a kit's object types beyond its schema | [data model](../platform/data-model.md), [`KitModel`](../platform/sets/model.md) |
| 6 | **The file and the host's store** | The document's file, and what the file cannot hold, kept by the host under the file's id | is written by anything but the layer above | [where a document's data lives](../platform/data-architecture.md#10-what-is-stored-outside-the-file) |

The data itself has five layers of its own (container, content encoding, value rules, shared
types, the kit's schema): [the data architecture](../platform/data-architecture.md#2-five-layers).

## What holds everywhere

These are the invariants a change must not break. Each links to the page that states it in full.

1. **A document changes only through the kit's commands.** Nobody writes a file's bytes directly,
   an agent included; the file is written from the object table
   ([how people and agents change a document](../platform/data-architecture.md#11-how-people-and-agents-change-a-document)).
2. **One set of commands for people, programs and agents.** A menu, a key, a script and an agent's
   tool call run the same command id with the same parameters
   ([why](../sdk/architecture.md#one-set-of-commands-for-people-programs-and-agents)).
3. **One engine, in the browser and headless.** The editor's WebAssembly engine and the native
   executable are the same code, so a file edited either way is the same file
   ([why](../sdk/architecture.md#one-engine-in-the-browser-and-headless)).
4. **One name per concept.** What a read returns is what the command parameter takes and what the
   file stores: the same name, shape and unit in all 16 kits ([KCA](../sdk/kca.md); the check is
   `tools/vocabulary.mjs`, described in [development](../development.md#the-vocabulary-gate)).
5. **The file is the document.** What the file's format can hold goes in the file; the rest is
   kept by the host under the file's id, and a kit never touches a path
   ([why](../sdk/architecture.md#the-file-is-the-document)).
6. **The host owns files, storage and identity.** Kition keeps no files and no accounts
   ([why](../sdk/architecture.md#you-implement-the-host-services-kition-keeps-no-files-and-no-accounts)).
7. **One writer at a time.** The SDK's ways in use versions and conflicts, not merges
   ([why](../sdk/architecture.md#one-writer-at-a-time-versions-and-conflicts-not-merges));
   co-editing is a separate capability ([`KitCollab`](../platform/sets/collab.md)).
8. **Dependencies go one way.** A kit depends on kition-sdk's crates and packages; kition-sdk
   depends on no kit, and no kit depends on another
   ([where the code is](../platform/data-architecture.md#9-where-the-code-is-and-which-way-dependencies-go)).
   A shared type is defined in kition-sdk first, never copied into a kit.

## Where the code is

| Layer | In kition-sdk | In a kit's repository |
| --- | --- | --- |
| Hosts | `crates/kition-cli`, `kition-kits`, `kition-kits-http`, `kition-kit-host`, `kition-document-store`; `packages/embed`, `embed-server`, `gateway-page`, `kit-host` | none |
| Host protocols | `crates/kition-kit-process-protocol`, `kition-kit-server`, `kition-headless`; `packages/kit-ui-protocol` | `bindings/` (the WebAssembly binding and the headless executable) |
| The kit | `crates/kition-kit` (the engine contract); `packages/kit-editor`, `kit-dev-host`, `script`, `extensions` | `crates/` (engine, formats, render), `web/` (the editor), `agent/`, `kit.json` |
| The Kit Data Model | `crates/kition-kdm`, `kition-container`, `kition-office-core`, `kition-package`; `packages/kdm`; `schemas/` | the kit's `model/schema.json` and its bridge crate |

A kit's own structure is in its repository: `docs/architecture.md` (its crates and data flow),
`docs/development.md` (layout and build) and `docs/quality.md` (tests and expected results).

## Which page next

The rules a change must follow are the [standards](../standards/README.md): each rule has an id and
names the check that enforces it. The pages under them explain and specify.

| You are changing | Read |
| --- | --- |
| A command, its parameters or what a read returns | [commands](../standards/commands.md) and [agent interface](../standards/agent-interface.md); then [KCA](../sdk/kca.md), [`KitCommon`](../platform/sets/common.md), [agent tools](../platform/sets/agent.md) |
| A stored field, an enum value or a unit | [vocabulary](../standards/vocabulary.md); then [the data architecture](../platform/data-architecture.md), [shared types](../platform/shared-types.md) |
| Anything kept outside the document's file | [document data](../standards/document-data.md) and [attachments](../standards/kit-assets.md); then [what is stored outside the file](../platform/data-architecture.md#10-what-is-stored-outside-the-file), [KDM](../sdk/kdm.md) |
| The editor and what it asks of its host | [kit editors](../platform/kits/ui.md), [Kit UI protocol](../platform/reference/ui-protocol.md) |
| The headless executable or `kition` | [Kit Process Protocol](../platform/reference/kit-process-protocol.md), [the command line](../sdk/cli.md) |
| An embedding page's API | [embed](../sdk/embed.md), [`KitEmbed`](../platform/sets/embed.md) |
| Links, attachments, pointer tools, drawing objects | the capability set of that name in [the platform index](../platform/index.md#3-capability-sets) |
| Repository files every kit shares, or a check | [kit repository](../standards/kit-repository.md); then [development](../development.md), [quality](../quality.md) |
