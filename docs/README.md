---
layer: map
summary: Where to start in the Kition SDK's documentation: the layers of pages, and how to find the one page or section a task needs.
read-when: You open this repository's docs for the first time, or you are an agent deciding what to read before a change.
deeper: sdk/README.md
---

# Kition SDK documentation

The pages are in layers. Read down only as far as your task needs; a higher page links to the
lower ones and does not repeat them. The map, the standards and most contracts are of
[Kition Base](https://github.com/KitionPkg/kition-base), which the kits are built on too; this repository has it in `base/`.

| Layer | Folder | What it answers | Start at |
| --- | --- | --- | --- |
| Map | `base/docs/architecture/` | Which layers Kition has, what each owns, what holds everywhere | [the map](https://github.com/KitionPkg/kition-base/blob/main/docs/architecture/README.md) |
| Standards | `base/docs/standards/` | The rules every kit follows, each with an id and its check | [the index](https://github.com/KitionPkg/kition-base/blob/main/docs/standards/README.md) |
| Architecture | `base/docs/architecture/`, `sdk/khp.md`, `sdk/kca.md`, `sdk/kdm.md`, `sdk/architecture.md` | Why a layer is built the way it is | [integration architecture](sdk/architecture.md) |
| Contracts and reference | `base/docs/platform/`, `platform/` | The exact rules, messages and shapes two implementations must agree on | [the platform index](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/index.md) |
| Guides | `sdk/` | How to embed, script, run headless and connect an agent | [the SDK guide](sdk/README.md) |

This repository's own rules are [development](development.md) (packages, Kition Base in `base/`, the
shared files) and [quality](quality.md) (tests and expected results).

## Find a page without reading the folder

Every page starts with a header: its layer, one sentence on what it holds, and when to read it.
The tools read those headers.

```sh
node base/tools/docs.mjs --root . --map                       # every page here: layer, summary, when to read it
node base/tools/docs.mjs --root . --for crates/kition-cli/src/relay.rs   # the pages for a path you are changing
node base/tools/docs.mjs --root . --find anchor               # pages and headings that mention a word
node base/tools/docs.mjs --root . --section sdk/kdm.md        # a page's headings, with line numbers
node base/tools/docs.mjs --root . --section sdk/kdm.md#drafts # one section only
node base/tools/docs.mjs --rule standards/document-data:D5    # one rule of the base's pages and what checks it
```

Read one section, not the page, when a page is long. A rule is stated in one page only; other
pages cite its id.

## Keep the layers

`node base/tools/check-docs.mjs --root . --check` (`pnpm docs:check`) fails on a page without a header, a page
or section over its layer's length, a rule without a check, a link or anchor that does not
resolve, and a route in `routes.json` that names no page. Findings that existed when the check was
added are listed in `tools/docs-known.json`; that list only gets shorter.

When you add a page: give it a header, link it from the page one layer up, and add a line to
`routes.json` if a code path should lead to it.
