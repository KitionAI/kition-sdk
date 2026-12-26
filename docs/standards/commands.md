---
layer: standard
summary: How kits name commands and parameters: namespace.action ids, shared namespaces and verbs, catalogue entries, run steps, and the steps for a new kit.
read-when: You add, rename or review a kit command, its parameters or its catalogue entry, write run steps, or start the command set of a new kit.
rules: I1-I8, N1-N4, A1-A4, G1-G3, P1, P2, P6, P7, P8, F1-F6, S1-S6, V1, V3, V4, V5, V7, R1-R3
checked-by: tools/vocabulary.mjs; tools/check-common.mjs; tools/kit-vocabulary.mjs; crates/kition-kit/src/testing.rs; crates/kition-kit/src/schema.rs; crates/kition-kits/src/tools/context.rs
deeper: vocabulary.md, ../sdk/kca.md, ../platform/sets/common.md#3-common-commands, agent-interface.md, ../platform/kits/engine.md, ../platform/sets/agent.md#11-arguments
---

# Command naming

This standard covers what a kit's commands are called, what their parameters are called, what each
entry of a kit's command catalogue carries, and how one call of the run tool is written as steps.
It binds every kit's engine and anyone who adds a command. The principle: one meaning has one name,
so a command learned in one kit has the same id and parameters in every other kit. What an agent is
offered of these commands, and how, is in [the agent interface](agent-interface.md); names, shapes
and units of values are [the vocabulary](vocabulary.md)'s.

## Rules

### Ids

| # | Rule | Checked by |
| --- | --- | --- |
| I1 | **`namespace.action`, two or three segments.** `clip.rename`, `layer.mask.add`; not `fillet` or `layer.fill.solidColor.set`. | review |
| I2 | **Each segment is lower camel case, letters and digits.** `page.insertBlank`, `view.threeD.front`; not `page_insert_blank` or `view.3d.front`. | review |
| I3 | **The namespace is a singular noun, not abbreviated.** `effect`, `animation`, `preset`; not `effects`, `anim`. The only exceptions are the words this page lists: `prefs` and `graphics` (no singular) and `comp` (N2). | review |
| I4 | **The namespace is the object.** Not the kit's name as a prefix for its commands, a menu, a toolbar tab or a verb: `format.bold`, `mesh.addCube`; not `home.bold`, `add.cube`, `table.fields.create`. Where the object has the kit's name (a slide, a sheet, a table), the namespace is that object. | review |
| I5 | **The last segment starts with a verb** of the verb rules (A1-A4). The shared ids of G1-G3 and [CM3](../platform/sets/common.md#3-common-commands) keep their spelling (`format.bold`, `file.properties`). | review (`tools/kit-vocabulary.mjs` measures selected creation, deletion and change verbs per kit) |
| I6 | **A middle segment is a part of the first.** `layer.mask.add`; not `image.adjustments.levels`, where the middle is a menu. | review |
| I7 | **American spelling.** `color`, `center`; not `colour`, `centre`. | review for command ids; `tools/vocabulary.mjs` (banned aliases of parameter and stored names) |
| I8 | **One id per command, no aliases.** A renamed id is gone; no second id runs the same function. | `tools/check-common.mjs` (replaced ids of the shared commands); review for others |

### Namespaces

| # | Rule | Checked by |
| --- | --- | --- |
| N1 | **A shared object uses the shared namespace.** A kit that has the object uses the name in the table below, with the meaning given there. | review |
| N2 | **A kit's own object uses the word of its field.** `clip`, `sequence` (film), `comp` (motion), `mesh`, `modifier` (scene), `pivot`, `formula` (sheet), `dimension`, `block` (cad). An object two kits have takes one word in both, and that word joins the table. | review |
| N3 | **`file` is the file as a whole; `document` is no namespace.** Reading the whole file's structure is `file.inspect` in every kit. A kit may keep a domain container as its own namespace (`project` in film and motion). | `tools/check-common.mjs` (`file.inspect`); review |
| N4 | **The word `template` is no kit's.** Document templates belong to the host and the SDK. No kit command id or parameter name contains the word, alone or in a longer name (`template.insert`, `saveTemplate`); a kit offers presets as `preset`. | review (the word is reserved in `tools/vocabulary-concepts.json`; no tool checks it yet) |

| Namespace | What it is | Not |
| --- | --- | --- |
| `file` | The open file as a whole: structure, settings, save, export, import, print, render | `document` |
| `edit` | Undo, redo, clipboard, delete, duplicate, select all, find | |
| `select` | The selection: select by condition, invert, grow | `selection` |
| `view` | How the document is shown: zoom, guides shown, preview mode; changes no content | `zoom`, `pan` |
| `arrange` | Groups, stacking order, align, distribute | `object`, `element`, `draworder` |
| `format` | Character and paragraph formatting of text | `home`, `type` |
| `text` | Text content: insert, delete, replace | `type` |
| `table`, `image`, `shape`, `layer`, `path`, `mask`, `effect`, `animation`, `style`, `swatch`, `link` | These objects, in any kit that has them | `picture`, `layers`, `effects`, `masks`, `anim`, `styles`, `swatches`, `paths`, `hyperlink` |
| `drawing` | A drawing object of an office document (shape, picture, chart, text box) in doc, sheet and slide | |
| `project` | A project's items in film and motion | |
| `page` | A page; a presentation's is `slide`, a workbook's `sheet`, a canvas's `artboard` | |
| `comment` | Comment threads | `review`, `note`, `annotation` |
| `tool` | The current tool | `tools` |
| `prefs` | Preferences | `pref` |
| `command` | The command catalogue itself | `commands`, `commandLine` |

### Verbs

| # | Rule | Checked by |
| --- | --- | --- |
| A1 | **A verb has one meaning.** `add` puts a new thing into an existing container; `new` makes a free-standing thing (a file, a composition, a sequence); `insert` puts something at a place in an ordered whole (text, rows, pages); `delete` makes an object cease to exist; `remove` takes a thing off another (an effect, a link); `clear` empties content and keeps the object; `set` sets properties; `update` refreshes from a source; `change` swaps for another; `get` reads one object or value; `list` reads several; `inspect` reads a whole structure; `toggle` flips a state when its state parameter is left out. `show`/`hide`, `lock`/`unlock`, `enable`/`disable` are opposites: a kit has both of a pair, or one command that takes the state. Not `make`, `info`, `read`, `erase` (as delete). | review (`tools/kit-vocabulary.mjs` measures selected verbs per kit) |
| A2 | **`create` and `modify` are not verbs.** Use `add`, `new` or `insert`, and `set`. | review |
| A3 | **Standard actions have standard ids.** When an object has the action as a command of its own, the id is `<namespace>.<action>` for `add`, `delete`, `rename`, `duplicate`, `move`, `list`, `get`, `set`, `lock`, `unlock`, `show`, `hide`: a command that renames a layer is `layer.rename`, one that sets a layer's properties `layer.set`. | review |
| A4 | **A domain's own verb stays.** `trim`, `fillet`, `razor`, `ripple`, `kern`, and `erase` for an eraser, are kept although the table lacks them. | review |

### Shared commands

| # | Rule | Checked by |
| --- | --- | --- |
| G1 | **A shared function has one id and one set of parameter names.** A kit that exports, comments, finds, zooms, undoes or uses the clipboard answers the ids and parameters of [`KitCommon`](../platform/sets/common.md#3-common-commands) section 3 (CM3), plus the parameters its own formats need, and no other id for that function; a rule that cannot apply is listed in `commonExempt` (CM2). | `tools/check-common.mjs` (the listed ids, recognised replacements and export rules); review for other duplicates |
| G2 | **One export command.** A kit with `exports` has `file.export` and no command that only fixes its format, scope or destination; a command that makes a different product is listed under `commonOwn` with its reason (CM-F1, [file output](../platform/sets/common.md#4-file-output-cm-f)). | `tools/check-common.mjs` |
| G3 | **Grouping, stacking, character formatting, preferences and the catalogue use one id each.** `arrange.group`, `arrange.ungroup`, `arrange.bringToFront`, `arrange.bringForward`, `arrange.sendBackward`, `arrange.sendToBack`, `arrange.align`, `arrange.distribute`; `format.bold`, `format.italic`, `format.underline`, `format.strikethrough`, `format.fontName`, `format.fontSize`, `format.color`, `format.alignLeft`, `format.alignCenter`, `format.alignRight`, `format.justify`; `prefs.get`, `prefs.set`, `prefs.reset`; `command.list`, `command.describe`. | review |

A command joins the shared commands when three or more kits have the same function.

### Parameters

| # | Rule | Checked by |
| --- | --- | --- |
| P1 | **Parameter names are lower camel case.** `fontSize`, `toPage`; not `font_size`. | `tools/vocabulary.mjs` (W3) |
| P2 | **A command's own object is `id` or `ids`.** It holds the identifier the kit's reads give ([agent interface](agent-interface.md) R1): `layer.rename {id, name}`; an object of another type is named by its type's word. Not `{layer}`, `{target}`, `{handle}` for the command's own object. | `tools/vocabulary.mjs` (the aliases `object`, `target`, `handle`, `item`); review for others |
| P6 | **Common words.** A file path is `path`, a format `format`, a name `name`, a text `text`; not `file`, `filename`, `title` (as a name), `content`. An `index` counts from 0. | `crates/kition-kit/src/schema.rs` (an `index` is described as counted from 0); review |
| P7 | **A boolean has no `is`.** `locked`, `visible`; not `isLocked`. A command that flips a state takes the state as `value` and flips without it (`format.bold {value?}`). | review |
| P8 | **A required parameter is marked required in the schema** (`required: true`, [`KitAgent`](../platform/sets/agent.md#13-parameter-schemas) A5). | `crates/kition-kit/src/testing.rs` (`check_required`, for the commands a kit opts in); review elsewhere |

The shape, unit and enum words of a value (a frame, a colour, a time) are the vocabulary's, not
this page's: see [the vocabulary](vocabulary.md).

### The catalogue entry

| # | Rule | Checked by |
| --- | --- | --- |
| F1 | **Every command has an id, a title, a menu path or none, a shortcut or none, `mutates` and `enabled`** (engine contract E6). | `crates/kition-kit/src/lib.rs` (`KitCommand` fields); `crates/kition-kit/src/testing.rs` (`check_contract`: undo, redo, enabled state); review for titles, menus and shortcuts |
| F2 | **Every command has a description** of at least four words that says what it does and what it answers: not its title again and not parameter notation. | `crates/kition-kit/src/testing.rs` (`check_commands`: length, title, notation); review for the meaning |
| F3 | **A command offered to agents has a parameter schema** (E7, A6); a command without one is not offered. A closed schema refuses a top-level key it does not name; a top level that takes the document's own names is declared open (E7a). | `crates/kition-headless/src/agent_ready.rs` (schema coverage); `crates/kition-kit/src/schema.rs` (`refuse_unknown`); `crates/kition-kit/src/testing.rs` (`check_unknown_params`) |
| F4 | **An offered command that only reads declares `outputSchema`**, or the kit lists it with the reason it answers nothing. | `crates/kition-kit/src/testing.rs` (`check_commands`, for the read commands with a schema in the catalogue it is given) |
| F5 | **A command declares the editor state it reads** (`reads`: selection, part, time, mode, active object) and the parameter that names what it acts on (`targets`). | `crates/kition-kit/src/testing.rs` (`check_context`: the state is kept; `check_commands`: declared targets); review (each kit's dependency tests) for missing declarations |
| F6 | **The catalogue is the one source.** The SDK's typings and the per-kit command reference are generated from it, never written by hand. | review (`packages/script/scripts/generate-kit.mjs`, `tools/kit-reference.mjs` generate them) |

### Steps

S1-S6, V1-V7 and R1-R3 describe one call of a kit's run tool, `<prefix>_run`, and of `kit_run`,
which goes to the kit of the file's extension. A kit's showcase scripts run through each kit's own
example runner, with step fields of their own; these rules do not describe them.
[`KitAgent`](../platform/sets/agent.md#11-arguments) section 1.1 has the run's other arguments.

| # | Rule | Checked by |
| --- | --- | --- |
| S1 | **A step has five fields only:** `command`, `params`, `on`, `at`, `as`. Any other field is an error, not ignored. | `crates/kition-kits/src/tools/context.rs` |
| S2 | **`command` is a catalogue id**, not a title, a menu path, a shortcut or a command-line name. An unknown id is `unknown-command`. | `crates/kition-kits/src/tools.rs` |
| S3 | **`params` is an object keyed by the schema's names.** No positional parameters, no one-line strings such as `"layer.rename Sky"`; a key a closed schema does not name is refused (F3). Only an omitted `params` is taken as `{}`; `params: null` or any other value that is not an object is refused at its step, before anything runs, on every path (headless, an open editor, a draft). | `crates/kition-kits/src/tools/context.rs` (`params` is an object, `refuse_params`); `crates/kition-kits/src/tools.rs` (test `an_undo_whose_params_are_not_an_object_is_refused`); `crates/kition-kit/src/schema.rs` (`refuse_unknown`) |
| S4 | **`on` names what the step acts on, in the form the manifest's `agent.on` gives:** the ids the inspect tool lists (`ids`, the default), ranges inside objects (`ranges`), or nothing (`none`: the run tool has no `on`). An id fills the command's declared target parameter (`targets`), whatever its name; for a command that reads the selection, `on` sets the selection, which is put back after the call. A step names its target in `on` or in that parameter, never both. | `crates/kition-kits/src/tools/context.rs` |
| S5 | **`at` has one key, `part`** (a page, slide, sheet or sequence, as the kit's parts are named), for its own step; it overrides the run's `target`. A time is the command's own parameter, in seconds (a position in music, in quarter notes); `at.time` is refused. A kit with `agent.on: "none"` and no declared parts takes no `at`. | `crates/kition-kits/src/tools/context.rs`; `crates/kition-kits/tests/place_guard.rs` (`at.time` refused) |
| S6 | **`as` names the object a step creates.** ASCII letters, digits, `_` and `-`, starting with a letter or `_`, at most 64 characters, once per call. A file open in an editor that lacks the `step-names` capability, or a Motion call with a native media step there, refuses `as` before anything runs. | `crates/kition-kits/src/tools/context.rs` (`step_names`); `crates/kition-kits/src/tools.rs` (`refuse_names_in_editor`) |

### Values and order

| # | Rule | Checked by |
| --- | --- | --- |
| V1 | **Values are JSON.** Strings, numbers, booleans, lists, objects; a number is not quoted and carries no unit: `fontSize: 24`, not `"24pt"`. | `crates/kition-kit/src/schema.rs` (declared types) |
| V3 | **An enum value is a lower camel case word the schema lists** (`edge: "center"`), spelled as the vocabulary spells it; another value is refused. | `crates/kition-kit/src/schema.rs` (`enum`); `tools/vocabulary.mjs` (enum spellings) |
| V4 | **`"$name"` stands for the object of the step named `name`.** In a call where some step has `as`, a string that is exactly `$` and a name, in `on` or anywhere in `params` (also as an object key), is replaced by that step's id. In a call without `as`, such a string is plain text. | `crates/kition-kits/src/tools/context.rs` |
| V5 | **The reference becomes the id itself**, not text spliced into a string; a `$` that is not the whole string is plain text. | `crates/kition-kits/src/tools/context.rs` |
| V7 | **Only earlier steps can be named.** A name that is unknown, the step's own, or a later step's is `invalid-params` at that step, before anything runs. | `crates/kition-kits/src/tools/context.rs` (`step_names`) |
| R1 | **Steps run in order.** No conditions, loops or variables: a call is a list, not a program. | `crates/kition-kits/src/tools.rs` |
| R2 | **The first failing step stops the call, and the call is rolled back.** The error names the step (`index`) and the cause, and nothing is saved. A headless run also lists the later steps that are wrong in themselves (`alsoWrong`, at most 8), tried on a copy; a step on an object a failing step was to make or change is not judged. A headless run undoes the steps in the agent's undo scope, stopping as soon as the document is as it was before the call (a kit that groups edits takes back more than one step in an undo), or reopens the unchanged file. It lists them as `rolledBack`, with `completed` empty, only when that is verified: a document that was clean is clean again over its unchanged file; one with unsaved edits answers `model.changes` since its version before the call with a valid, empty change set; or the document was closed without saving and could not be opened again (`closed: true`). When nothing could be undone on the document the call began on, the error lists every step as `completed`, unsaved. When the document was put back only in part, is not as it was before the call, cannot be verified, or is no longer the document the call began on (its kit stopped), the error lists neither and says which steps stay is not known; nothing is listed as `completed` for a document that was lost. A save whose file was written but whose following read of the document failed is not rolled back: `saved` is `true`, the steps are `completed`, and the error keeps the read's own code and is not retryable. A save that failed while the file is not the one it was before the save (for a document that was clean when the call began, the file as the call began on it), or does not read, may have written: nothing is rolled back, `saved` is `null` with `savedUnknown: true`, and the error is not retryable. Motion's native media steps, which run on the file before the editor's steps, are never rolled back and are listed as `completed`. In a file open in its editor, the editor's error gives `completed`, `rolledBack` and `editedMeanwhile`, and `savedUnknown` when its save failed after the steps ran; a step refused for another session's lease keeps the steps before it, and an editor that reports nothing leaves them unknown, while the native steps that ran are listed all the same; the error's message says which. | `crates/kition-kits/src/tools.rs` (`rolled_back`, `rollback_report`, `undo_steps`, `live_run_failure`; tests `a_rollback_reports_only_what_it_verified`, `native_steps_that_ran_are_reported_where_they_stand`); `crates/kition-kits/tests/headless_runs.rs` (`rollback_*`, `a_save_that_may_have_written_is_not_rolled_back_nor_retried`, `a_run_saved_then_not_read_says_saved_is_not_retried_and_is_journaled`); `crates/kition-kits/tests/live_editor.rs` |
| R3 | **A named step stands for one object:** the `id` it answered, the one id of its `ids`, or else the one top-level object it created. A step that gives none of these, or several, cannot be used by name: the step that uses the name fails, and R2 applies. | `crates/kition-kits/src/tools/context.rs` (`Bound`); `crates/kition-kits/src/tools.rs` (`named_created`) |

## A new kit

1. List the kit's objects. Take each name from the namespace table (N1); name the rest by I3, I4 and N2.
2. Give each object its standard actions (A3): that yields most ids.
3. For every shared function, use the ids and parameters of G1-G3 and nothing else.
4. Name the remaining domain commands: namespace from step 1, verb from A1, a domain verb where A4 allows.
5. Name the parameters by P1-P8 and the vocabulary: `node tools/vocabulary.mjs --find <word>`.
6. Fill each catalogue entry (F1-F5) and run `kition_kit::testing::check_commands` from the kit's tests.
7. From kition-sdk, run `node tools/vocabulary.mjs --check --kits <kit>` and
   `node tools/check-common.mjs --repo ../kition-<kit>`. A new kit has no entry in
   `tools/vocabulary-known.json`, so `--check` fails on every finding; `check-common.mjs` fails on
   every common rule the kit neither meets nor lists in `commonExempt`.

## Why

**Ids.** An agent that has learned `layer.rename` in one kit guesses it right in the next; menus and
tabs move between versions and differ between kits, while the objects a person edits do not.
An alias is a second form to read, test and get wrong, and models copy whatever form they have seen.

**Verbs.** When `add` and `create` both exist, an agent has to know which kit uses which; one verb
per meaning removes the guess, and a fixed meaning (`delete` against `remove`) says what is left after.

**Shared commands.** A script that exports or comments in one kit runs unchanged in another only if
the id and the parameter names are the same.

**Catalogue.** The catalogue is what an agent, the typings and the reference read; a description,
a schema and a declared `reads` are what let a host check a call before it runs and set the state
the command needs, so a call leaves nothing behind.

**Steps.** A field that is ignored instead of refused turns a typo into a silent wrong edit; a name
for a created object lets one call create an object and format it without reading its id first; a
call that stops and rolls back at its first failure leaves no half-made edit to find.

## Examples

A Slide run that creates a chart and labels it in one call (S6, V4), on the slide whose id the
inspect tool listed:

```json
{ "path": "Review.pptx", "target": { "id": "slide:257" }, "steps": [
  { "command": "drawing.insert", "as": "chart", "params": { "kind": "chart", "frame": { "x": 372, "y": 150, "width": 540, "height": 330 },
    "chart": { "kind": "column", "categories": ["Q1", "Q2"], "series": [{ "name": "Revenue", "values": [0.82, 0.95] }] } } },
  { "command": "drawing.chart", "params": { "ids": ["$chart"], "labels": { "value": true } } }
] }
```

Wrong: `{ "on": ["$chart"], "params": { "ids": ["$chart"] } }` names the object twice (S4);
`"$chart.frame"` is not a reference (V4); `{ "command": "Insert Chart" }` is a title, not an id (S2);
`"at": { "time": 2 }` is refused: a time goes in the command's own parameters (S5).

## Departures today

| Rule | Where | What it does instead |
| --- | --- | --- |
| I6, G3 (Photo) | kition-photo engine (`prefs.rs`) | 17 ids `edit.preferences.*` (`edit.preferences.general`, ...) open preference pages under `edit`. |
| A1 (`make`, `info`, `read`) | ids in the kits' sources | Last segments `make…`, `info` or `read`: CAD 1, Design 2, Film 4, Layout 2, Motion 5, Note 6, PDF 1, Photo 7, Scene 1, Sheet 1, Slide 1, Table 1, Vector 29 (for example `comp.info`, `text.read`, `object.blend.make`). |
| A3 (Photo) | kition-photo engine and `kit.json` | Renames a layer with `layer.renameLayer {layer, name}`. |
| A3 (Vector) | kition-vector engine (`cmd/layer.rs`) | Sets a layer's properties with `layer.setProps`. |
| N1 `view` (Vector) | kition-vector engine (`cmd/docmenu.rs`) | `view.guides.make` turns the selected paths into guides. |
| P2 (kits) | `tools/vocabulary-known.json` | Its C2 `alias` entries: Design `arrange.reorder` and `widget.click` take `target`, Film `mixer.addSend` takes `target`, Scene `object.order` and `object.rename` take `object`. |
| P2 (Board) | kition-board `agent/guide.md` | `page.rename`, `page.duplicate`, `page.move` and `page.delete` take `page`. |
| P6 (Board, Motion) | kition-board `files.rs`; kition-motion engine (`commands/media.rs`) | `card.add` and `card.setTarget` (Board), `media.probe` and `media.contactSheet` (Motion) take a path as `file`. |
| P6 (Table) | kition-table `commands.json` | `file.importCsv`, `file.previewImport` and `file.runImport` take the text as `content`. |
| P7 (Slide, CAD) | kition-slide engine (`cmd/format.rs`); kition-cad engine (`cmd/settings.rs`) | Slide's `format.bold` and `format.italic` and CAD's `drafting.ortho` take `on` instead of `value`. |
| P8 (kits) | kits whose schemas are converted from notation | A converted schema marks no parameter required unless the command opts in ([A6a](../platform/kits/engine.md#command-schemas-from-kit-command-notation)). |
| F6 (kition-sdk) | `packages/script/kits/scene.ts`, `packages/script/kits/motion.ts` | Written by the generator before it kept alternatives and nested members, so some of their parameters are typed `Json`. Written again, they show names and units inside parameters that the vocabulary check has no ruling on yet; Scene's are also those of an older package. |

## Changes

| Date | Change |
| --- | --- |
| 2026-11-25 | The 16 kits' ids renamed to this standard; `document` replaced by `file`. |
| 2026-12-18 | `template` is no longer a kit namespace or a word in kit ids and parameters. |
| 2026-12-20 | First version of this page. |
| 2026-12-20 | R2 says what a failed run reports when the document is put back, not undone at all, or put back in part; a save that wrote the file reports `saved: true`; Motion's native media steps stay `completed`. |
| 2026-12-20 | R2: `rolledBack` only as verified (a valid empty change set since the version before the call, a clean document back, or closed without saving), nothing `completed` for a lost document, `saved: null` with `savedUnknown` for a save that may have written, an undo that stops once the document is back. S3: `params: null` is refused; only an omitted `params` is `{}`. |
| 2026-12-20 | R2: a save that failed is compared with the file as the call began on it when the document was clean then, so a file changed during the run is reported as `savedUnknown`. |
| 2026-12-21 | R2: a failed save in the open editor is reported as `savedUnknown`, as a headless one is, and names no step. A document whose comments its last save could not keep is put back as one with unsaved edits is, never by reopening its file. |
| 2026-12-25 | R2: a failed headless run also lists the later steps that are wrong (`alsoWrong`). |
