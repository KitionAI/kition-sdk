---
layer: standard
summary: The files a kit brings for its engine (fonts, recordings): listed in its package, in one folder for all kits, and read when a document needs them.
read-when: You add a font, a recording or any other data file to a kit, or a kit's engine or package grew.
rules: RS1-RS11
checked-by: tools/check-manifest.mjs; tools/resources.test.mjs; packages/kit-editor/src/engine/packageResources.test.ts; crates/kition-headless/src/resource_tests.rs; crates/kition-resources/src/lock.rs; crates/kition-fontbook/tests/package.rs
deeper: ../platform/kits/engine.md, ../platform/reference/contract.md, kit-assets.md, kit-repository.md
---

# Kit resources

A resource is a data file a kit brings with it that its engine works with and that not every
document needs: a font, the recording of an instrument, a large table. This standard binds every
kit. The principle: the kit's package lists it, the engine names it when a document needs it, and
whoever runs the engine reads it. How the engine and the page do that is the
[engine contract](../platform/kits/engine.md) (E9c); this page says what is a resource, where it
sits and how to add one.

```text
kition/                     what `kition kit export` writes for a web server
  note-ui/                  the kit's package
    engine/                 the engine: <module>.js and <module>_bg.wasm
    kit.json                "resources": the groups of files the kit brings, such as fonts/inter
    resources.lock.json     each file of them: its path fonts/inter/Inter-Variable.ttf, its SHA-256, ...
  resources/                beside the kits' packages, once for all of them
    fonts/                  29160a80….ttf (fonts/inter/Inter-Variable.ttf), ...
    instruments/            ...
```

On a person's machine the same folder is `~/.kition/resources/`.

## Rules

### Where it sits

| # | Rule | Checked by |
| --- | --- | --- |
| RS1 | **A resource is `resources/<kind>/<sha256>.<extension>`**, in the folder the kits share: one folder for each kind of file, and no other folder for such files. The engine and people name it by its path, `<kind>/<group>/<file>` (`fonts/inter/Inter-Variable.ttf`), and the `resources.lock.json` beside the kit's `kit.json` says which content that is. A font the page draws its own text with is there too. | `tools/check-manifest.mjs --module` (in the folder the kit's own build writes: every file of the lock with its content and no other, and no font file elsewhere; the folder several kits share holds the files of them all) |
| RS2 | **Its source is in [kition-resources](https://github.com/KitionAI/kition-resources)**: a group of files that belong together, `<kind>/<group>/`, published as the npm package `@kition/resource-<kind>-<group>`. The kit's `kit.json` names its groups in `resources`: under `kit` those installed with the kit, under `use` those got once a document uses one. `tools/resources.mjs lock` writes the lock from them, and `web/scripts/build-engine.sh` writes the lock and the files into `web/public/` (`tools/resources.mjs folder`), which git ignores. | `tools/check-manifest.mjs --module` (the lock lists the groups of `kit.json` and no others); `tools/sync-kit.mjs` (the shared `.gitignore` block) |
| RS3 | **Its licence is beside it**: each group holds the text of its files' licence, a file whose name says so (`OFL.txt`, `LICENSE.txt`), which the lock lists with them, and the kit's `NOTICE` names them. | `tools/check-manifest.mjs --module` (the text of each licence the lock names is in the lock; a file whose lock entry names none is not reported); `tools/resources.test.mjs`; review of `NOTICE` |
| RS4 | **Names are plain.** A kind is a lower-case English plural (`fonts`, `instruments`; `tools/resource-kinds.json` has them all), a group lower-case words with hyphens (`jetbrains-mono`). A font keeps the name its makers gave the file; another file is named by the word the document stores for it (`piano.opus` for the instrument `piano`). | `crates/kition-resources/src/lock.rs` (a path stays in the folder); `tools/resources.test.mjs`; review of names |

### What is one

| # | Rule | Checked by |
| --- | --- | --- |
| RS5 | **A data file of more than 256 KB that some documents do without is a resource**, never compiled into the page's engine. A smaller one, and one every document needs, is compiled in: a request and a wait cost more than it does. | `tools/check-manifest.mjs --module` (no resource is in the engine too); review of what the engine compiles in |
| RS6 | **Of its fonts an engine has compiled in only the faces it draws with until the first file is there**, 1.5 MB together at most, each once (a `static`, not a `const`, which Rust may copy). | `tools/check-manifest.mjs --module` (the fonts found in the engine's WebAssembly) |
| RS7 | **What a person puts into a document is no resource** but an [attachment](kit-assets.md); a font of the machine is lent by the host (E9b); a sample or a starting document that only the page opens is a file of the page. | review |
| RS8 | **The kit reads it from its host, never from elsewhere on the network** ([Kit UI protocol](../platform/reference/ui-protocol.md) UI-K1). The page reads the folder its host names, by default for a page that embeds it the `resources/` beside the kit's package. The headless executable reads the machine's folder, or a `resources/` beside itself, and asks its host for a file that is in neither. `kition` gets the files from their npm packages and checks the content of each against the lock before it is in the folder; after that a file is there by its name and size, and whoever reads it checks its content. Both have the same files, so a page and an agent see one document. | `packages/kit-editor/src/engine/packageResources.test.ts`; `crates/kition-headless/src/resource_tests.rs`; review of the kit's headless binding |

### How it is read

| # | Rule | Checked by |
| --- | --- | --- |
| RS9 | **The engine names it and never opens it**, and names only what the open documents need. What it draws needs goes in `package_resources`, which is waited for; what nothing it draws depends on goes in `background_resources`, which is not. | `packages/kit-editor/src/engine/packageResources.test.ts`; review of the kit's binding |
| RS10 | **The result does not depend on what is in memory.** The engine knows without the files what it needs to choose among them (the names, styles and characters of the fonts), chooses as if it had them all, and does again in `resources_came` what it had to do without. | `crates/kition-fontbook/tests/package.rs`; each kit's tests of its fonts |
| RS11 | **A file that cannot be read costs only what it is for.** The engine goes on with the next best, the document opens, is edited and saves, and the page says it where the person would miss something (a silent instrument). Only what would stay wrong without the file is refused, with the document as it was: an import whose text is placed by its width, an export or a print, an agent's command that measures text; and a file whose text the engine measures to open it is not opened. While a document is open the file is asked for again, and is there once it can be had. | `packages/kit-editor/src/engine/packageResources.test.ts`; `crates/kition-headless/src/resource_tests.rs`; review of the page |

## Adding one

1. Decide whether it is one (RS5 to RS7) and take its kind, an existing one where it fits.
2. Take its group in kition-resources, or add one there with its licence and its `resource.json`.
   Name the group in `resources` of `kit.json`, run
   `node tools/resources.mjs lock --kit <repo>` in kition-sdk, and name it in `NOTICE`.
3. Have the engine know what it needs to choose the file without reading it: for a font its
   description (`kition_fontbook::PackagedFont`), for anything else a small table in the code.
4. Name the files a document needs in `KitDocument::package_resources` or
   `background_resources`, with `kition_kit::resources::paths`, and take them in
   `add_package_resource`.
5. Give the headless executable the lock (`KitInfo::with_resources`), so it has the same files (RS8).
6. Test the binding: a document that needs the file names it, one that does not names nothing, and
   with the file taken nothing is named any more.

The page needs no code of its own: `@kition/base/editor` reads the files and has the document drawn
again. A page that shows more than the engine draws, or that is about to export the sound, uses
`KitEngine.onResources`, `KitEngine.background` and `KitEngine.backgroundSettled`.

## Why

**RS1-RS4.** One folder means one place to look, one line in `.gitignore`, and one path the page
derives by itself. Most kits use the same fonts: named by its content, a file is kept and downloaded
once for all of them and for every version, and whoever reads it can tell that its bytes are right.

**RS5-RS8.** What is compiled into the engine is loaded with it by everyone: a page pays for a
Chinese font of several megabytes in time and in memory though the document is in English. A file
beside the engine costs nothing until it is needed. Below a quarter of a megabyte the request costs
more than the file.

**RS9-RS11.** An engine that opened files itself would need a different way in a page, in a worker
and in a process, and could stall a page while it waited. With names only, one way works in all
three. If a document looked different while a file is on its way, it would be saved with positions
that are wrong on the next machine.

## Examples

A kit whose document plays instruments. Wrong: the page asks a command of its own which it needs
and fetches them by itself from a folder of its own; or the engine compiles them in:

```rust
const PIANO: &[u8] = include_bytes!("../assets/piano.opus");
```

Right: the engine names them, and the SDK reads them:

```rust
fn background_resources(&self) -> Vec<String> {
    kition_kit::resources::paths("instruments", self.instruments_missing())
}

fn add_package_resource(path: &str, bytes: Vec<u8>) -> bool {
    kition_kit::resources::file_of("instruments", path).is_some_and(|file| instruments::take(file, bytes))
}
```

## Departures today

- **Kition Music** (not released) departs from RS1, RS2, RS5 and RS9: its page fetches the recordings of
  its eight instruments from a folder of its own (`web/public/instruments`) after a command of its own
  says which are missing, and its headless executable has them compiled in. They are in
  kition-resources (`instruments/`) already; its `resources.lock.json` names none yet.

## Changes

| Date | Change |
| --- | --- |
| 2026-12-24 | First version. |
| 2026-12-26 | The files are in one folder for all kits, named by their content, and a kit's package lists them (RS1 to RS4, RS8, RS11): kits carried them until then. |
