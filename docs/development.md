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
  `sync-community.mjs <repo> --print-readme` prints the README skeleton filled from the
  repository's data and `kit.json`.
- `node tools/sync-kit.mjs <repo>` writes a kit's `.rustfmt.toml` and `.nvmrc` whole, and the
  shared blocks of `.clippy.toml`, `.gitignore` and `web/.gitignore` (between `kition-kit` markers;
  the kit's own lines stay below the block). It checks the kit's tracked top-level entries, the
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
organization profile (`templates/community/org-profile.md`, for a `KitionAI/.github` repository's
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
the name or unit to use (`--findings <file>` also writes every finding as JSON). Without `--check`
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
against the engine from `@kition/slide@0.2.0`.
