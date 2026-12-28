---
layer: guide
summary: How to develop the SDK's packages: packing and the Tessera link, repository templates, the vocabulary gate, checked values and calls, guarded plans in Slide.
read-when: You build or pack the SDK's npm packages, change a shared repository template or the vocabulary gate, or move a kit to a pin with new value checks.
deeper: quality.md
---

# Package Development

The package manifests keep TypeScript checkout exports for kit development. `pnpm pack`
replaces them with `publishConfig.exports`, which points at built JavaScript and declarations.
Run `pnpm -r build` before packing; the `prepack` hook also builds
each package. Only `dist` and npm's mandatory metadata and README files are included.

The workspace root's `pnpm.overrides` links the sibling Tessera checkout for development.
Run `pnpm install` here with `../kition-tessera` present. Root overrides keep the lockfile and
live Tessera source in agreement while package dependencies retain public semver ranges.
The private workspace root is never packed, so registry consumers receive those ranges and
need no sibling checkout. Tessera must be published before packages that depend on it.
CI checks out Tessera the same way, beside the SDK: the Tessera branch with the SDK branch's name
(for a pull request, its head branch; a leading `ci/` is dropped as a second try) when Tessera has
one, else `main`. A change made in both repositories is tested together on branches of one name,
before Tessera is released.

The pnpm version used by this checkout does not implement `pack --dry-run`. To inspect the
actual archive without publishing, run `pnpm pack --json --pack-destination <temporary-folder>`
in a package directory and inspect its file list and packed `package.json`.

## Repository templates

`templates/quality/`, `templates/community/` and `templates/kit/` hold the files that Kition
repositories share. Each tool below writes its files into one repository; a repository runs it
from its root with no flags (`node ../kition-sdk/tools/<tool>.mjs .`), and running it again
changes nothing. The generated files and blocks are not edited in the target repository: change
the template or the data here and run the tool again. In check mode (`--verify` for
sync-quality, `--check` for the others) a tool writes nothing and exits 1 on a difference.

- `node tools/sync-quality.mjs <repo>` writes the quality reference (`docs/quality.md`), the
  `CODEOWNERS` block for expected results and the Claude Code Stop hook
  (`.claude/hooks/quality-gate.sh` and its entry in `.claude/settings.json`). Its values come from
  `templates/quality/repositories.json`, by the repository's directory name: the owner, the local
  pre-finish check (`check`, what the Stop hook runs), and where the full checks run
  (`fullChecks`: `kit-ci`, the kit's CI run on GitHub; `ci`, the repository's own CI run; `check`,
  the check itself, locally), so that no sentence about the full checks names the pre-finish check,
  and what its cases are (`cases`: `kit`, the kit case format; `tests`, cases that name existing
  tests; `none`, no `features.yaml` and no `cases/`) with the layers it uses (`layers`), so that
  `docs/quality.md` describes no folder, field or layer the repository does not have.
  The title of `docs/quality.md` is the product name from `templates/community/repositories.json`
  (the entry's title, or the family product whose `repo` it is), or the table's `name` for a
  repository that file does not name. `--name` and `--owner` override them; `--command` gives the
  check of a repository not in the table. On every run it prints a `warning: <file>:<line>` for
  each line of the repository's own `docs/development.md` and `.github/CONTRIBUTING.md` that
  contradicts the quality rules (a kit's text that still asks for `cargo xtask ci` before a commit,
  or forbids CI), without failing. No repository keeps an `AGENTS.md`, `.claude/CLAUDE.md` or root
  `CLAUDE.md`: the rules are in `docs/quality.md`, the repository's `docs/development.md` and
  `.github/CONTRIBUTING.md`, which apply to people and to coding agents alike. The tool names each
  such file left behind, and writes nothing until it is removed.
- `node tools/sync-community.mjs <repo>` writes the community files (in `.github/` the
  contributing guide, the code of conduct, the security and support policies, the issue forms,
  and the pull request template) from the repository's entry in
  `templates/community/repositories.json` (an entry's `keep` lists the files the repository writes
  itself), and lists where its `README.md` departs from the README rules. A kit's README is a
  product page: the H2 sections What it does, Quick start, Maturity, Build and contribute, The
  Kition family and License, a hero picture (`assets/readme/hero.png`) and at least two more from
  `assets/readme/` (each with a full-sentence alt, at most 400 KB), and the version, KHP version and
  level of its `kit.json`; the repository layout and the build commands go in the kit's
  `docs/development.md`, which also describes the `KITION_LINK=1` opt-in of `web/`. A kit takes
  its pictures with `tools/readme-shots/shots.mjs` (see its README).
  `node tools/check-readme-formats.mjs --repo <repo>` checks the formats table alone, and every
  kit's CI runs it. `sync-community.mjs <repo> --print-readme` prints the README skeleton filled from the
  repository's data and `kit.json`.
- `node tools/sync-kit.mjs <repo>` writes a kit's `.rustfmt.toml` and `.nvmrc` whole, and the
  shared blocks of `.clippy.toml`, `.gitignore` and `web/.gitignore` (between `kition-kit` markers;
  the kit's own lines stay below the block), and the "Platform rules" section of the kit's
  `docs/development.md` from `templates/kit/development-rules.md` (between
  `<!-- kition-kit:begin ... -->` and `<!-- kition-kit:end -->` lines, put before the page's first
  `## ` heading the first time, `<kit>` replaced with the kit's id), which links the standards a
  change in the kit follows. It checks the kit's tracked top-level entries, the
  names under `docs/` (`docs/architecture.md`, not `docs/design.md`) and the `cargo xtask` alias
  against `templates/kit/layout.json`, where a kit's extra entries are listed with their reason. It
  warns, without failing, where `rust-version` or the web tools' versions differ from `toolchain`
  in `templates/community/repositories.json`.
- `node tools/check-steps.mjs [--repo <dir>]` checks that every case step names something that
  exists (a package, a test target, a filter that matches a test, a script, a segment, a flow
  scenario) and that every `features.yaml` path and case resolves, without running anything. It
  prints each finding and "resolved N, not resolved M", and exits 1 when anything does not
  resolve. A repository without a catalogue (no `features.yaml` and no `cases/`, or `cases: none`
  in `templates/quality/repositories.json`) passes with "no catalogue".

A `QUALITY.md`, `CONTRIBUTING.md` or `kit-waivers.yaml` left at a repository's root is a finding
of sync-quality or sync-community, which name the `git mv` to run and write nothing until it is
moved.

The Kition family (every public product, and the kits by product line) has one source, `family` in
`templates/community/repositories.json`, and `tools/kition-family.mjs` renders it. Each
repository's README carries it as the "## The Kition family" section between `kition-family`
markers right before "## License", which `sync-community.mjs` writes and checks like the community
files (an entry with `"family": false` has none). `node tools/kition-family.mjs` writes the
organization profile (`templates/community/org-profile.md`: the page of `org-profile.template.md`
beside it, where its text and pictures are edited, with the tables and the number of kits filled in
from the data; `--org-profile <checkout>` also writes it to a checkout of `KitionAI/.github` as
`profile/README.md`) and the generated end of each `packages/*/README.md` ("Part of the Kition SDK",
the family, the license) after the package's own text; `--check` compares without writing, and
`tools/public-packages.test.mjs` fails when they are out of date. npm shows these READMEs away from
GitHub, so their links are absolute. The kit packages' READMEs are written by
`tools/kit-npm-package.mjs` from the same data ([distribution](sdk/distribution.md#kit-packages-and-the-kit-index)).

## The vocabulary gate

`tools/vocabulary.mjs` reads the 16 kits' stored model (`model/schema.json`) and command catalogues
beside this checkout (`../kition-<kit>`) and the catalogues in `packages/script/kits/`, and checks
them against the vocabulary in `tools/vocabulary-concepts.json` (one name per concept, one unit per
quantity, plain-word enum values). `tools/vocabulary-known.json` lists every finding the kits had
when it was written; `pnpm vocabulary:check` exits 1 on any finding not in it, prints each one with
the name or unit to use (`--findings <file>` also writes every finding as JSON). Over all 16 kits it
also exits 1 on a known id that no longer occurs (`stale known finding: <id>`: delete it from the
list); a run over some kits (`--kits <kit>`) only notes such an id of its own kits. `--lock
schemas/vocabulary.lock.json` also compares the committed lock with what the code generates (X2);
no automatic run passes it, so run it by hand when you change the lock's inputs. Without `--check`
the tool only measures; `node tools/vocabulary.mjs --find <word>` tells what a concept is called and
which kits use it.

The workflow `.github/workflows/vocabulary.yml` runs the check every night against each kit's `main`
(a sparse clone of only the files the tool reads), and on a push or pull request that changes the
tool, its concepts, the known list, the shared types or the generated catalogues. A kit's commit
does not start it. Each kit checks itself alone against this repository's known list, with
`--kits <kit> --check`: its Stop hook does (`templates/quality/claude/quality-gate.sh`, synced by
`tools/sync-quality.mjs`), and so does the `Vocabulary` job of Kition's kit CI (`kit-ci.yml`),
with kition-sdk at `main`. A kit alone has every finding the 16-kit run gives it except the rules
that compare kits (S1, C1), so the known list serves both; a new finding of those two rules shows
here, the next night.

The known list only gets shorter: when a kit clears a finding, delete its id. Writing the list again
(`--write-known`) accepts every current finding, so it is done only with the owner's approval, like
a change to `schemas/vocabulary.lock.json`. A film or motion time is declared in ticks (`unit: tick`)
in the kit's command schema; Kition converts it to the agent's one JSON number of seconds, so a
`{seconds}` form or a member named `seconds` is a finding.

## The kit dependency check

`node tools/check-kit-deps.mjs --repo ../kition-<kit>` fails when a kit depends on another kit;
without `--repo` it checks that kition-sdk depends on none (map invariant 8 in
[architecture](architecture/README.md)). It reads the repository's tracked `Cargo.toml` files (every
dependency table, a renamed `package`, a `git` or `path` source, `[patch]`), its `Cargo.lock` files
(so a crate that only comes in transitively counts), its `package.json` files (npm aliases,
overrides and linked checkouts included) and its `pnpm-lock.yaml` files; the kits are those of
`published-kits.json`. It prints each file, dependency and kit, and exits 1; a folder without a
`Cargo.toml` or a manifest it cannot read exits 2.

This repository's CI run (`.github/workflows/ci.yml`) checks kition-sdk, and Kition's kit CI
(`kit-ci.yml`, in the `Vocabulary` job) checks each kit with kition-sdk's `main`. A finding is fixed
by moving what the two kits share into kition-sdk, not by copying it.

## The base and SDK check

`node tools/check-halves.mjs` checks the [two halves](architecture/layers.md#the-base-and-the-sdk)
of this repository: the base uses nothing of the SDK, and the SDK uses the base as a dependency only.
It reads the tracked `Cargo.toml` and `package.json` files, and the strings and imports of the Rust,
TypeScript and JavaScript sources; `tools/`, `docs/` and `cases/` belong to neither half and are not
read. `pnpm test` runs it too.

Every finding fails: take the file from the crate or package that owns it, or keep a copy that
belongs to the half that reads it. `tools/base-and-sdk.json` holds the parts of each half; a new crate,
package or example is added to `base` or `sdk` in the commit that creates it.

What the published kits open is in `published-kit-formats.json`, which the command line and the
DeepSeek Harness plugin are built with. `node tools/sync-kit-fixtures.mjs` writes it with the manifests.

## Checked values and calls

Three checks refuse a value or a call in the wrong shape, where a kit used to store or run it
without an error. All three are in crates a kit compiles in, so a kit gets them only when it moves
its kition-sdk pin; nothing changes for a kit on an older pin.

**Value shapes on model writes** (`kition_kdm::batch`, since the pin that has
`batch::SHAPE_CHECKED_ORIGINS`). A model batch whose origin is `agent` or `system` writes only
values whose shape the kit's `model/schema.json` declares: a `create`'s fields, the value a `set`
leaves in a register or a map entry, a `map.set` entry, and a mark's value. An array where an
object is declared, a member a closed object does not list, a value of another kind and a word not
in the list are refused (`invalid-value`, with the operation's index) before anything is written,
for example ``"`set`: `Page.size` expects an object, not an array; received [500,700]; the schema
declares a `Size`, an object {height, width} there"``. A member left out, a `null` member and a
number outside its limits are not this check's (the KDM's value check keeps its limits as
before). What the schema leaves open (a `json` field
without `type`, `members` or a description of its value) is not checked, and a `set` is refused
only for what it breaks, not for a value the file already held in another shape. A person's, an
extension's and a script's batch are not checked yet: `SHAPE_CHECKED_ORIGINS` is the one switch.
When you move the pin, run the kit's tests that send agent batches (`origin: {kind: "agent"}`, and
Kition's `<prefix>_batch` tool, which is always the agent's) and fix the schema or the caller
where one is refused; `cargo run -p kition-kdm --example check-schema -- <schema.json> --content
<content.json>` lists every value of a document the schema contradicts.

**The typed call check** (`kition_kit::schema::refuse_call`). The headless gate checks every call's
parameters against the command's schema: unknown top-level keys, then each value's type, words,
items and closed members (`schema::call_refusal`, which the gate and `refuse_call` share). A kit's
WebAssembly binding checks only unknown keys today, with `schema::refuse_unknown`. To check calls
on the editor path as the gate does, replace that call with
`schema::refuse_call(command, schema, params, origin.kind.as_str())` where the binding knows the
origin (`execute_as`); it applies the typed check to the origins in `schema::CALL_CHECKED_ORIGINS`
(`agent`, `system`) and checks every other origin exactly as `refuse_unknown` does. A refusal of
values is a `schema::refusal` message, which the binding answers as `invalid_params` with
`data.errors`. Before you adopt it, check that the schemas your editor's own agent calls meet are
not narrower than what the engine takes (a parameter declared `boolean` that the editor sends as an
object, a tuple the engine takes where the schema declares an object): run the kit's agent tests
and recipes through the editor path. Only then consider adding `person` to the switch.

**Stored structs read by name** (`kition_kdm::named`). serde's derived `Deserialize` takes a JSON
array for a struct and fills its fields by position. Put
`#[serde(deserialize_with = "kition_kdm::named::deserialize")]` (or `named::option` on an
`Option`, or the `Named<T>` wrapper) on a field whose type is a struct, so an array is refused
there. It applies to the value it reads; a struct nested inside takes its own attribute. Before you
add it to a stored type, make sure no file holds that value as an array: migrate such files first.
The SDK's own stored types do not use it yet, since released files may hold arrays there.

## Verifying guarded plans in a linked Slide editor

The linked SDK exports compiled files from `packages/sdk/dist`. Build that package
from the intended checkout before building the Slide editor. With the existing
Slide WASM in place, the web bundle can be rebuilt on its own.

```sh
# From the SDK checkout, with Kition and Slide in sibling directories.
pnpm --filter @kition/sdk build
KITION_LINK=1 KITION_SDK="$PWD" KITION_SDK_REPO="$PWD" ../kition/scripts/build-kit-ui.sh slide --ui-only
pnpm test:editor:plan ../kition/public/kits/slide-ui
```

Run the last command on the installed editor directory to check the assets that
will serve agent calls. It launches Chromium and exercises the worker with that
package’s Slide WASM. With no directory argument it checks the built SDK worker
against the engine from `@kition/slide@0.2.7`.
