---
layer: standard
summary: The words of Kition's quality system (case, layer, gating test, eval, dimension, expected result, maintainer) and the words not to use.
read-when: You write a test, a case, a quality document, a tool or a commit message about tests and need the exact word for a thing.
rules: T1-T6
checked-by: tools/quality-repositories.mjs; tools/eval/cases.mjs; tools/sync-community.mjs
deeper: ../quality.md, ../../templates/quality/quality.md
---

# Quality terms

One word, one meaning, in every repository with a `features.yaml` and `cases/`: kition-sdk, the
16 kits and the other repositories whose `docs/quality.md` is written from
`templates/quality/quality.md`. The rules bind names of files, folders, commands, identifiers and
prose alike. Each thing is named for what it is.

The terms are defined where they are used: kition-sdk's own [quality reference](../quality.md)
(its [layers](../quality.md#layers), [dimensions](../quality.md#five-dimensions) and
[expected results](../quality.md#expected-results-are-protected)), and, for the terms of the kit
case format (corpus, eval, reference, bless, waiver), the template every kit's `docs/quality.md` is
written from ([`templates/quality/quality.md`](../../templates/quality/quality.md)). This page keeps the
list and the words not to use.

## Rules

| # | Rule | Checked by |
| --- | --- | --- |
| T1 | **Say "expected result", never "golden".** The stored result a test compares with is an expected result (`expected/`, `conformance/expected/`, "expected preview"); a case or test is named for what it tests (`gate-...`, `corpus-...`). A format's own term (a video codec's golden frame) is not part of the quality system, and the input names of corpus folders that are never renamed, and the text of past changelog entries, keep the word. | review of names of new files, tests and cases, and of quality documents |
| T2 | **The one who approves is a maintainer.** Changes to expected results, waivers and eval runs are approved by "a maintainer" or "the maintainers", never "the owner". | review of `docs/quality.md`, its template and case texts for the word |
| T3 | **The gating layer is `gate`.** The layer of the gating tests is `layer: gate` (`gate_budget_s`, `target/gate/`); in prose a case of it is a "gating test", not a "gate case", "golden case" or "golden test". | `tools/quality-repositories.mjs` (the layers a repository declares); review of prose |
| T4 | **A real-model run is an eval.** The layer is `eval` (`cargo xtask eval`; `tools/eval-cases.mjs` of kition-sdk in a kit without `tools/xtask`), never `ai`; `ai` is only the dimension of the agent abilities. | `tools/eval/cases.mjs` (an eval case's feature has the `ai` dimension); review of names |
| T5 | **"Dimension", not "direction".** What a case tests is its `dimension`. | review of `features.yaml`, case files and quality documents for the word |
| T6 | **Keys are spelled the American way.** Keys, identifiers, command names and parameters use American spelling (`source.license`, `color`). Prose may stay British; a README writes "License". | `tools/sync-community.mjs` (a README's `License` spelling and section); review of keys |

## Terms

| Term | Meaning | Not |
| --- | --- | --- |
| case | One test with an `intent`, its input and its expected result: `cases/<feature-id>/<slug>/case.yaml` | "test case", "scenario" |
| layer | When a case runs: `unit`, `gate`, `corpus`, `eval`; a repository uses those `templates/quality/repositories.json` gives it | "tier", "suite" |
| gating test | A case of the `gate` layer: small, fast, run on every commit and passing before a merge (unit checks also block a merge) | "gate case", "golden test" |
| corpus case | A case over large or real-world files, run weekly | |
| eval case | A case that calls a real model; only a maintainer starts it | "ai case" |
| dimension | What a case tests: `function`, `conversion`, `ai`, `collab`, `fidelity`, plus `compat`, `performance`, `robustness`, `data-safety`, `platform`, `security` | "direction" |
| expected result | A file under an `expected/` folder (in a case, and a kit's `conformance/expected/`) and the `expected` of a `case.yaml`; protected, with the other paths, case fields and catalogue changes the repository's quality rules list (snapshots, a case's `input` and `steps`, ...) | "golden", "golden file", "snapshot" |
| reference | Where an expected result comes from: `external` (a target application or an independent reader) or `self` (made by Kition) | |
| bless | Regenerate a `self` reference, with a maintainer's approval | "update snapshots" |
| waiver | A dated exception to a requirement row that a maintainer approved, in `cases/waivers.yaml` | |
| feature catalogue | `features.yaml` | |
| conformance | The KHP checks a kit passes at its level | |
| maintainer | A person who may approve changes to expected results, waivers and eval runs | "the owner" |

Not renamed: `status: has | partial | missing` in `features.yaml`, and file suffixes such as
`.ktable` and `.kslide`.

## Why

**T1.** "Golden" says nothing about what a file is, and it named three different things (a stored
result, a blocking layer, a corpus measurement); a name that says what the thing is can be found and
understood without a glossary.

**T2 to T5.** One word per thing lets a rule, a tool and a reader agree: `ai` as both a layer and a
dimension made "the ai cases" mean two sets.

**T6.** A key is matched exactly by tools; two spellings of one key are two keys.

## Examples

```yaml
source:
  kind: reference-sample   # not golden-sample
  license: owned           # not licence
layer: gate                # not golden
```

## Departures today

| Rule | Where | What it does instead |
| --- | --- | --- |
| T1 (Photo) | kition-photo `crates/engine/engine/src/poster_layout/tests.rs`, `cases/photo.poster.layout/editable-poster/case.yaml` | A test module is named `goldens`, and the case names its file. |

## Changes

| Date | Change |
| --- | --- |
| 2026-11-17 | `gate`, `eval`, `dimension`, `source.license` and "maintainer" replace the old names. |
| 2026-11-22 | "Golden" is not used for anything in the quality system. |
| 2026-12-20 | First version of this page. |
