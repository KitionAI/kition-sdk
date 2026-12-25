---
layer: standard
summary: The files a kit brings for its engine (fonts, recordings): one folder in its package, a folder for each kind, read when a document needs them.
read-when: You add a font, a recording or any other data file to a kit, or a kit's engine or package grew.
rules: RS1-RS11
checked-by: tools/check-manifest.mjs; packages/kit-editor/src/engine/packageResources.test.ts; crates/kition-headless/src/font_tests.rs; crates/kition-kit/src/resources.rs; crates/kition-fontbook/tests/package.rs
deeper: ../platform/kits/engine.md, ../platform/reference/contract.md, kit-assets.md, kit-repository.md
---

# Kit resources

A resource is a data file a kit brings with it that its engine works with and that not every
document needs: a font, the recording of an instrument, a large table. This standard binds every
kit. The principle: the package carries it, the engine names it when a document needs it, and
whoever runs the engine reads it. How the engine and the page do that is the
[engine contract](../platform/kits/engine.md) (E9c); this page says what is a resource, where it
sits and how to add one.

```text
note-ui/                    the kit's package, as built
  engine/                   the engine: <module>.js and <module>_bg.wasm
  resources/
    fonts/                  Inter-Variable.ttf, Inter-OFL.txt, ...
    instruments/            piano.opus, piano.json, NOTICE.txt, ...
```

## Rules

### Where it sits

| # | Rule | Checked by |
| --- | --- | --- |
| RS1 | **A resource is `resources/<kind>/<file>` in the kit's package**, beside `engine/`: one folder for each kind of file, and no other folder for such files. Files that belong together may have a folder of their own in it (`resources/fonts/<family>/`). A font the page draws its own text with is there too. | `tools/check-manifest.mjs --module` (no file loose in the folder, no font file elsewhere) |
| RS2 | **In the repository its source is in `assets/<kind>/`**, or, for an open font, in kition-fonts. `web/scripts/build-engine.sh` copies it to `web/public/resources/<kind>/`, which git ignores. | `tools/sync-kit.mjs` (the shared `.gitignore` block); review of the kit's engine build script |
| RS3 | **Its licence is beside it**: each `resources/<kind>/` holds the licence or notice of its files, a text whose name says so (`Inter-OFL.txt`, `NOTICE.txt`), and the kit's `NOTICE` names them. | `tools/check-manifest.mjs --module` (a licence in each folder); review of `NOTICE` |
| RS4 | **Names are plain.** A kind is a lower-case English plural (`fonts`, `instruments`). A font keeps the name its makers gave the file; another file is named by the word the document stores for it (`piano.opus` for the instrument `piano`). | `crates/kition-kit/src/resources.rs` (a path stays in the folder); review of names |

### What is one

| # | Rule | Checked by |
| --- | --- | --- |
| RS5 | **A data file of more than 256 KB that some documents do without is a resource**, never compiled into the page's engine. A smaller one, and one every document needs, is compiled in: a request and a wait cost more than it does. | `tools/check-manifest.mjs --module` (no resource is in the engine too); review of what the engine compiles in |
| RS6 | **Of its fonts an engine has compiled in only the faces it draws with until the first file is there**, 1.5 MB together at most, each once (a `static`, not a `const`, which Rust may copy). | `tools/check-manifest.mjs --module` (the fonts found in the engine's WebAssembly) |
| RS7 | **What a person puts into a document is no resource** but an [attachment](kit-assets.md); a font of the machine is lent by the host (E9b); a sample or a starting document that only the page opens is a file of the page. | review |
| RS8 | **It comes with the kit.** Nothing is read from the network ([Kit UI protocol](../platform/reference/ui-protocol.md) UI-K1). The headless executable has the same files, compiled in or in a `resources/` folder beside it, so a page and an agent see one document. | `crates/kition-headless/src/font_tests.rs` (the folder beside the executable); review of the kit's headless binding |

### How it is read

| # | Rule | Checked by |
| --- | --- | --- |
| RS9 | **The engine names it and never opens it**, and names only what the open documents need. What it draws needs goes in `package_resources`, which is waited for; what nothing it draws depends on goes in `background_resources`, which is not. | `packages/kit-editor/src/engine/packageResources.test.ts`; review of the kit's binding |
| RS10 | **The result does not depend on what is in memory.** The engine knows without the files what it needs to choose among them (the names, styles and characters of the fonts), chooses as if it had them all, and does again in `resources_came` what it had to do without. | `crates/kition-fontbook/tests/package.rs`; each kit's tests of its fonts |
| RS11 | **A file that cannot be read costs only what it is for.** The engine goes on with the next best, the document opens and saves, and the page says it where the person would miss something (a silent instrument). | `packages/kit-editor/src/engine/packageResources.test.ts`; review of the page |

## Adding one

1. Decide whether it is one (RS5 to RS7) and take its kind, an existing one where it fits.
2. Put the source and its licence in `assets/<kind>/`, copy both in `web/scripts/build-engine.sh`,
   and name it in `NOTICE`.
3. Have the engine know what it needs to choose the file without reading it: for a font its
   description (`kition_fontbook::PackagedFont`), for anything else a small table in the code.
4. Name the files a document needs in `KitDocument::package_resources` or
   `background_resources`, with `kition_kit::resources::paths`, and take them in
   `add_package_resource`.
5. Give the headless executable the same files (RS8).
6. Test the binding: a document that needs the file names it, one that does not names nothing, and
   with the file taken nothing is named any more.

The page needs no code of its own: `@kition/sdk/editor` reads the files and has the document drawn
again. A page that shows more than the engine draws, or that is about to export the sound, uses
`KitEngine.onResources`, `KitEngine.background` and `KitEngine.backgroundSettled`.

## Why

**RS1-RS4.** One folder means one place to look, one line in `.gitignore`, and one path the page
derives by itself. A host or a package tool can treat all of it alike, for example keep files that
two versions of a kit have in common.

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

- **Photo's Type tool** (RS9): the page itself reads the families it offers beside the engine's own
  (`web/src/fonts`, twelve families in `resources/fonts/<family>/`) and gives them to the engine
  with a call of its own, so a document that uses one is drawn in it only where the page has read
  it. The engine should know these families and name their files.

## Changes

| Date | Change |
| --- | --- |
| 2026-12-24 | First version. |
