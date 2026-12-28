---
layer: guide
summary: How to develop the SDK's packages: the checkout of Kition Base in base/, packing and the Tessera link, the shared files, guarded plans in Slide.
read-when: You build or pack the SDK's npm packages, move the SDK to a newer Kition Base, or change a file every Kition repository has.
deeper: quality.md
---

# Package Development

## Kition Base

What the kits and the SDK share is [Kition Base](https://github.com/KitionPkg/kition-base), a repository of its own: the
engine contract, the Kit Data Model, the protocols, the media crates, the servers behind `kition mcp`
and `kition serve`, the editor library, the platform documents and the tools that check a kit. This
repository has it as the Git submodule `base/`, at one commit:

```sh
git clone --recurse-submodules https://github.com/KitionAI/kition-sdk
git submodule update --init      # in a checkout that has no base/ yet, or after a pull that moved it
```

- The crates here name the base's by path (`base/crates/<crate>`), and the packages are one pnpm
  workspace with `base/packages/*`. `@kition/sdk` is built of the libraries of both: `merged-package.json`
  maps this repository's, and the base's own maps the rest.
- The base's crates are dependencies, not members of this Cargo workspace: `cargo build -p kition-kits`
  works here, and their tests run in their own repository. So do the tests of its packages and tools.
- A change of the base is made and tested in [KitionPkg/kition-base](https://github.com/KitionPkg/kition-base), never in
  `base/`. To take it, move the submodule and commit that here:
  `git -C base fetch origin && git -C base checkout <commit>`, then `pnpm install`,
  `cargo update --workspace` and the checks of [quality](quality.md).
- A program that takes the SDK's crates as Git dependencies names them all, the base's too, from
  `https://github.com/KitionAI/kition-sdk` at one revision. A kit names the base's from
  `https://github.com/KitionPkg/kition-base` and depends on nothing here.

What the base's release and version are, and why they do not move the SDK's, is in
[its development page](https://github.com/KitionPkg/kition-base/blob/main/docs/development.md#the-release).

## Packing

The package manifests keep TypeScript checkout exports for development. `pnpm pack`
replaces them with `publishConfig.exports`, which points at built JavaScript and declarations.
Run `pnpm -r build` before packing; the `prepack` hook also builds
each package. Only `dist` and npm's mandatory metadata and README files are included.

`node base/tools/build-sdk.mjs` builds `@kition/sdk`, `node base/tools/pack-public-packages.mjs sdk` packs
it into `target/npm-pack/`, and `node base/tools/smoke-sdk-package.mjs` and
`node base/tools/smoke-sdk-worker.mjs` use the archive from a project outside the workspace. The tools
work on the repository they are run in: run them from this one's root.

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

## The shared files

The community files, `docs/quality.md`, the Stop hook, the "Kition family" section of the README and the
end of each `packages/*/README.md` are generated from the
[templates of Kition Base](https://github.com/KitionPkg/kition-base/blob/main/docs/development.md#repository-templates).
Change the template there, move `base/`, and write them here:

```sh
node base/tools/sync-community.mjs .
node base/tools/sync-quality.mjs .
node base/tools/kition-family.mjs --repo .
```

What the published kits open is in `published-kit-formats.json`, which the command line and the
DeepSeek Harness plugin are built with:
`node base/tools/sync-kit-fixtures.mjs --formats published-kit-formats.json` writes it from the kits'
manifests in the base.

## The checks

- `node base/tools/check-steps.mjs` checks that every case step names something that exists and that every
  `features.yaml` path and case resolves, without running anything.
- `node base/tools/check-kit-deps.mjs --repo .` fails when this repository depends on a kit.
- `node base/tools/sdk-package.mjs --check` fails when the exports of `packages/sdk/package.json` are not
  what the libraries of both repositories export.
- `pnpm docs:check` checks these pages. `node base/tools/docs.mjs --root . --for <path>` names the pages to
  read before changing a path.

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
