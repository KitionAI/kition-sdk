---
layer: standard
summary: What every kit repository has in common: the same top level and docs, shared files from kition-sdk templates, its rules in its docs, tests as the spec.
read-when: You add, move or rename a top-level entry or a docs/ file in a kit, change a file the templates write, or add a case or a test to a kit.
rules: KR1-KR11
checked-by: tools/sync-kit.mjs; tools/sync-quality.mjs; tools/sync-community.mjs; tools/check-steps.mjs; tools/check-expected.mjs; templates/kit/layout.json
deeper: ../development.md#repository-templates, ../quality.md, quality-terms.md
---

# Kit repository

The 16 kit repositories (`kition-<kit>`) share one layout and one set of shared files, so a person
or an agent who knows one kit finds their way in every other. This standard binds every kit
repository and the templates in kition-sdk that write into them. The principle: a kit differs from
another only where its content needs it, and the difference is written down with its reason.

The templates are in `templates/kit/`, `templates/quality/` and `templates/community/`; how each
tool that writes them runs is in [repository templates](../development.md#repository-templates).

## Rules

| # | Rule | Checked by |
| --- | --- | --- |
| KR1 | **The same top level in every kit.** A kit's tracked top-level entries are the `top` entries of `templates/kit/layout.json` (`.cargo`, `.claude`, `.github`, the shared config files, `CHANGELOG.md`, `Cargo.toml`, `Cargo.lock`, `LICENSE`, `NOTICE`, `README.md`, `agent`, `assets`, `bindings`, `cases`, `conformance`, `crates`, `docs`, `features.yaml`, `kit.json`, `tools`, `web`), less those its `absent` lists, plus the `optional` ones (`examples`, `vendor`, `.gitattributes`) and those its `extra` lists (KR3), and no other. | `tools/sync-kit.mjs` (`layout`) |
| KR2 | **The same names under `docs/`.** Every kit has `architecture.md`, `attribution.md`, `development.md`, `gaps.md`, `parity/`, `quality.md`, `roadmap.md` and `writing-format.md` under `docs/`; no kit has `docs/design.md` (the design is in `docs/architecture.md`). A kit may add pages its content needs (`format.md`, `features/`). | `tools/sync-kit.mjs` (`docs`) |
| KR3 | **A difference is listed with its reason.** A top-level entry beyond KR1 is in the kit's `extra`, and a standard entry the kit lacks is in its `absent`, each with the reason, under `kits` in `templates/kit/layout.json`. An unlisted difference is a finding; a difference with no reason of content is removed, not listed. | `tools/sync-kit.mjs`; review of each listed reason in `templates/kit/layout.json` |
| KR4 | **Shared files come from the templates.** `.rustfmt.toml` and `.nvmrc` are written whole, and `.clippy.toml`, `.gitignore` and `web/.gitignore` hold a shared block between `kition-kit` markers with the kit's own lines below it, and `docs/development.md` holds the "Platform rules" section (`templates/kit/development-rules.md`, the links to the standards a change follows) between `<!-- kition-kit:begin -->` and `<!-- kition-kit:end -->` lines, before the page's first `## ` heading. A shared file or block is changed in kition-sdk's template and synced, never in one kit's copy. | `tools/sync-kit.mjs` (`--check`: the whole files and the blocks); review for the kit's own lines below the block |
| KR5 | **The quality reference and the community files are written.** From `templates/quality/`: the marked block of `docs/quality.md`, the expected-results block of `.github/CODEOWNERS`, the Stop hook `.claude/hooks/quality-gate.sh` and its entry in `.claude/settings.json`. From `templates/community/`: `.github/CONTRIBUTING.md`, `.github/CODE_OF_CONDUCT.md`, `.github/SECURITY.md`, `.github/SUPPORT.md`, the issue forms and the pull request template, unless the kit's entry in `templates/community/repositories.json` lists the file in `keep`. They are changed in the template, not in the kit. | `tools/sync-quality.mjs` (`--verify`); `tools/sync-community.mjs` (`--check`) |
| KR6 | **The README is a product page.** A kit's `README.md` has the sections the README rules list (What it does, Quick start, Maturity, Build and contribute, The Kition family, License) and its pictures from `assets/readme/`; the repository layout and the build commands go in `docs/development.md`. | `tools/sync-community.mjs` (`--check`: the README's sections and pictures); review for where the layout and build commands are explained |
| KR7 | **One toolchain.** `rust-version` in `Cargo.toml` and `web/package.json`'s package manager and web tool versions (Vite, TypeScript, React) are those of `toolchain` in `templates/community/repositories.json`. | `tools/sync-kit.mjs` (warns on a recognised Rust version, does not fail); review of the web tool versions |
| KR8 | **`cargo xtask` is one alias.** A kit with `tools/xtask` has `xtask = "run --package xtask --"` in `.cargo/config.toml`. | `tools/sync-kit.mjs` (`xtask`: the literal alias line) |
| KR9 | **No agent-only rule files.** A kit has no `AGENTS.md`, `CLAUDE.md` or `.claude/CLAUDE.md`, and no `QUALITY.md`, `CONTRIBUTING.md` or `kit-waivers.yaml` at its root. Its rules are in `docs/quality.md`, `docs/development.md` and `.github/CONTRIBUTING.md`, which apply to people and coding agents alike. | `tools/sync-quality.mjs`; `tools/sync-community.mjs` |
| KR10 | **Tests are the specification.** The sections "Rules" and "Expected results are protected" of the kit's own `docs/quality.md` apply as written there (kition-sdk's own: [Rules](../quality.md#rules), [Expected results are protected](../quality.md#expected-results-are-protected)): an expected result is not changed to make a test pass, a test is not weakened, and a maintainer approves every change to an expected result. | `tools/check-expected.mjs` (flags changes to protected paths and detectable weakening); review for the maintainer's approval |
| KR11 | **Every case step reaches a real test.** Each `cases` entry of `features.yaml` is a case, each `paths` glob matches a file, and each step of a case names a package, test target, filter, script or scenario that exists. | `tools/check-steps.mjs` (resolves the supported step forms and requires a runnable step in gate and unit cases); review for whether the test tests the case's `intent` |

## Why

**KR1 to KR3.** A reader who opens any kit sees the same dozen entries in the same places and knows
where the engine, the editor, the cases and the docs are; a difference with a written reason tells
them it is on purpose.

**KR4, KR5, KR7, KR8.** A shared file edited in one kit's copy drifts, and the next sync either
overwrites the change or the kits split. One source in kition-sdk keeps 16 copies equal.

**KR9.** Rules kept in a file only one tool reads are not seen by people, and the same rule then
exists twice; rules in the repository's own docs apply to every contributor.

**KR10, KR11.** A case whose step names a test that does not exist passes without testing what its
`intent` says; an expected result edited to fit the code hides the failure the test exists to show.

## Examples

A kit with an extra top-level entry lists it in `templates/kit/layout.json`:

```json
"kition-pdf": { "extra": { "deny.toml": "cargo-deny's license and advisory policy" } }
```

A kit's own `.gitignore` lines go below the shared block:

```text
# kition-kit:begin (generated by kition-sdk tools/sync-kit.mjs; edit the template there)
...
# kition-kit:end

/kition-fonts
```

Check one kit from the kition-sdk root, writing nothing:

```sh
node tools/sync-kit.mjs ../kition-slide --check
node tools/check-steps.mjs --repo ../kition-slide
```

## Departures today

| Rule | Where | What it does instead |
| --- | --- | --- |
| KR11 (Doc) | kition-doc `cases/regressions/issue-comment-by-caret/case.yaml` | Names the filter `resolving_a_reply_resolves_its_thread`, which matches no test. |
| KR11 (Doc) | kition-doc `cases/regressions/issue-smart-graphic-prompt-outline/case.yaml` | Names `graphic_prompts_are_drawn_as_outlines_not_text`; the test is now `graphic_prompts_are_drawn_as_outlines_on_screen_and_left_out_of_print`. |
| KR11 (Slide) | kition-slide `cases/regressions/issue-comment-ordinal-identity/case.yaml` | Names a filter that matches no test in `independent_comments`. |
| KR11 (Table) | kition-table `cases/table.editor.display-modes/tables-in-top-bar/case.yaml` | Names the flow scenario "the tables sit in the top bar", which `web/tests/flow.mjs` no longer has (the tables are in the sidebar). |
| KR11 (Vector) | kition-vector `cases/regressions/issue-changed-kvector-brings-its-comments/case.yaml` | Names a filter ending in `_states`; the test's name ends in `_state`. |

## Changes

| Date | Change |
| --- | --- |
| 2026-11-16 | One top level and one `docs/` layout for every kit. |
| 2026-11-29 | The shared files of the kits come from kition-sdk's templates. |
| 2026-11-30 | No `AGENTS.md` in a repository; its rules are in its docs. |
| 2026-12-20 | First version of this page. |
| 2026-12-20 | KR4: `docs/development.md` holds the generated "Platform rules" section. |
