---
layer: standard
summary: The index of Kition's standards: the rules every kit follows, each stated once with the check that enforces it.
read-when: You need to know which standard governs a change, or you are about to change a standard.
---

# Standards

A standard here is a rule every kit (and every host or contributor it names) follows, stated once
with an id and the check that enforces it. Look one up with `node tools/docs.mjs --rule <page>:<id>`
(for example `--rule standards/document-data:D17`), or find the page for a word with `--find <word>`.

| Page | What it governs | Rule families | Read it before |
| --- | --- | --- | --- |
| [commands.md](commands.md) | Command ids (`namespace.action`), namespaces, verbs, shared commands, parameter names, catalogue fields, and the steps of one call | I, N, A, G, P, F, S, V, R | you add or rename a command or a parameter, or start a new kit |
| [agent-interface.md](agent-interface.md) | What an agent sees of a kit: one way to do each thing, what is closed to agents, refusals, the start section, the tests each kit has | R (R1-R16), C, T | you change a kit's commands, parameters, reads or guide as an agent sees them |
| [vocabulary.md](vocabulary.md) | One name, shape and unit per concept in stored fields, command parameters, read outputs and enum values | W (W1-W9), V | you add or rename a stored field, a parameter, an enum value or a unit |
| [vocabulary-lock.md](vocabulary-lock.md) | The rules the vocabulary check applies, and how its lists change | S, C, X (X1-X2), L | you answer a finding of `tools/vocabulary.mjs` or change the tool |
| [document-data.md](document-data.md) | Where a document's data lives: its file, its document data by `fileId`, the attachment store; templates and instances | D (D1-D19) | you store anything for a document that its file does not hold, or write a host's store |
| [kit-assets.md](kit-assets.md) | Attachments: `kition-asset:` references, the host's store and services, the package, what each kit does | R, H, P, K, I | you add a way to insert, show or export a picture or file, or write package code |
| [kit-resources.md](kit-resources.md) | The files a kit brings for its engine (fonts, recordings): where they sit, what is one, how they are read | RS (RS1-RS11) | you add a font, a recording or another data file to a kit, or a kit's engine or package grew |
| [kit-repository.md](kit-repository.md) | The files, layout and settings every kit repository shares, and where they come from | KR (KR1-KR11) | you add or change a top-level entry, a `docs/` file or a shared file of a kit repository |
| [quality-terms.md](quality-terms.md) | The words of the quality system: expected result, gate, eval, dimension, maintainer | T (T1-T6) | you write a case, a quality document or a tool that names these things |

## How a standard changes

1. The rule is changed in its page first, with a dated line in the page's Changes table.
2. Then the kits follow it.

Every rule names its check in its Checked by cell: the tools and tests of this repository that check
it, and, for what no tool checks, the word `review` with what a person looks at and where. Where a
kit, a host or the SDK does not follow a rule yet, the page lists it under "Departures today"; the
rule stands.
