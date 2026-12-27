---
layer: standard
summary: One way to do each thing in what an agent sees of a kit: ids, closed commands, value forms, reads, refusals, the start guide and the tests a kit needs.
read-when: You change what a kit offers an agent (its agent manifest fields, refusals, guide or written forms), or add the one-way tests to a kit.
rules: R1-R16, C7, C8, T1-T8
checked-by: crates/kition-kits/src/tools.rs; crates/kition-kits/src/tools/context.rs; crates/kition-kits/src/tools/guard.rs; crates/kition-kits/src/mcp.rs; crates/kition-kit/src/schema.rs; tools/vocabulary.mjs; tools/check-manifest.mjs
deeper: commands.md, vocabulary.md, ../sdk/kca.md, ../platform/kits/manifest.md, ../platform/sets/agent.md, ../sdk/agent.md
---

# Agent interface: one way per thing

This standard covers what an agent sees of a kit: the commands it is offered, the parameters and
values they take, what reads return, the refusals and the start guide. It binds every kit's
manifest, engine and `agent/` folder; the editor a person uses is not restricted by it. The
principle: one thing has one way to do it and one value has one way to write it, so an agent never
chooses between forms and a refusal can name the one form that works. Command ids and parameter
names are [the command standard](commands.md); names, shapes and units are
[the vocabulary](vocabulary.md)'s.

Three tests follow from the principle and apply to every change: the name read is the name written
back (a read member, a stored member and a command parameter are one word); what the description
lists is exactly what is accepted; a refusal names the one right form, written so it can be copied.

## Rules

| # | Rule | Checked by |
| --- | --- | --- |
| R1 | **An object is named the way the reads name it.** The identifier a read gives an object is the one form commands take: its `id`, `<type>:<identity>` (`shape:…`, `slide:…`, `page:…`, `layer:…`) in a kit whose ids are typed, or the address or name the reads give (a cell range, a sheet's name); unique in the file and independent of the current part. A command that creates objects answers their `id`, or `ids` for several. | `crates/kition-kits/src/tools/context.rs` (an `on` id in the kit's typed form); review (each kit's guarded-write tests) |
| R2 | **An object that has an id is not named by its position.** A position names only a place: where something is inserted or moved (a page's or slide's place counts from 1), or a range inside an object (a text offset). | `crates/kition-kits/src/tools/context.rs` (a place in `on` is refused); review |
| R3 | **A step names its objects in one place.** In `on`, or in the command's target parameter (`id` for one object, `ids` for several), never both; what `on` takes in a kit is its manifest's `agent.on` ([commands](commands.md) S4). | `crates/kition-kits/src/tools/context.rs` |
| R4 | **One canonical command per operation.** An object may have separate commands for distinct operations (its content, its properties, its position). A second command for the same operation (one per menu, one per property) is closed to agents in the manifest's `agent.editorOnly`, with the call an agent uses instead or the reason there is none; the tools refuse it with that text, and the editor still runs it. Family keys, `<command>#<parameter>`, `<command>#*` and `false` work as [the manifest](../platform/kits/manifest.md) states. | `crates/kition-kit/src/schema.rs` (`editor_only_text`); `crates/kition-kits/src/tools.rs` (the refusal); `tools/check-manifest.mjs` (declarations, overlap with the kit's offered commands); review for duplicate operations |
| R5 | **A command that needs editor state a call cannot set is closed to agents.** The selection and part a command declares in `reads` are set from the step's `on` and `at.part`; a mode, an active object or an area is set by the kit's own command in an earlier step of the same call. Both are put back after the call. A command whose state no step can set (the person's clipboard or cursor) goes in `agent.editorOnly`. | `crates/kition-kits/src/tools/context.rs` (`depends_on`, `plan`); review (each kit's state-dependency tests) |
| R6 | **A value has one form: the one its parameter declares.** A colour is the colour object (`kdm.Color`) only; four sides are `{left, top, right, bottom}`; "automatic" is the member left out. A text is the form its parameter declares, plain text (a string) or the text object (`office.TextBody`); a kit that takes only the object lists `"office.TextBody": ["object"]` and is offered no string there. A kit lists the variants of shared types it takes in `agent.values` (`{"kdm.Color": ["rgb", "theme"]}`), and `<prefix>_commands` shows only those. | `crates/kition-kits/src/definitions.rs` (`agent.values`); `crates/kition-kits/src/tools/shared.rs` (the variants shown); review (each kit's written-forms test) |
| R7 | **File-format tokens stay in the codecs.** `+mn-ea`, `lumMod`, `&L&P` never appear in a parameter, a read or a stored enum word; the interface uses plain words, except the exceptions the vocabulary registers with a reason ([vocabulary](vocabulary.md) V4). | `tools/vocabulary.mjs` (declared enum words); review for other values and readouts |
| R8 | **Writes go through commands.** `<prefix>_run` writes; the object model's `<prefix>_batch` is offered to an agent only with `agent.batch: true`, which no kit sets. | `crates/kition-kits/src/definitions.rs` (the manifest switches); `crates/kition-kits/src/tools.rs` (the tools offered) |
| R9 | **The document is read through the read tools.** `<prefix>_inspect` reads the document and draws its preview; `<prefix>_query` reads the object model where the kit offers it (`agent.objectModel`). `file.inspect`, `file.render` and `file.export` are closed to agents by default, and a kit opens one only with `false` in `agent.editorOnly`. A kit's own read commands (a range's values, a comment list) run through `<prefix>_run`. | `crates/kition-kit/src/schema.rs` (`AGENT_CLOSED`); `crates/kition-kits/src/tools.rs` |
| R10 | **A written type lists every member it takes.** The answer of `<prefix>_commands` for one command states each type it names in one line with all its members and values; a search over several commands may shorten them and names the others in `typesMore`. A value with several forms (a line spacing as a number, `{points}` or `{atLeast}`) is written out in full where it is used. | `crates/kition-kits/src/tools.rs` (type lines, `typesMore`); review (each kit's written-forms test) |
| R11 | **A refusal names the member, the value received and the one form.** A refusal of a step's `at` names the time it was given. A call that fails is rolled back as [commands](commands.md) R2 states, and its error says which steps were rolled back and which stay, or that which stay is not known. | `crates/kition-kit/src/schema.rs` (`refuse_unknown`, `unoffered_member`); `crates/kition-kits/src/tools.rs` (test `earlier_steps_come_before_export_name_and_editor_context_refusals`, the time received) |
| R12 | **The guide has a start section.** In `agent/guide.md`, between the lines `<!-- agent-start -->` and `<!-- /agent-start -->`, at most 3,500 characters (of the trimmed section): one rule, the workflow, one example that runs as written, and a table of symptoms and fixes. A test runs the example, putting in only the ids, paths and revision a new or prepared document gives for its placeholders. | `crates/kition-kits/src/definitions.rs` (`guide_start`); `crates/kition-kits/src/mcp.rs` (leaves out a section over 8,000 characters); review (each kit's start-section and guide-example tests) |
| R13 | **A limit between parameters is stated in the command's one-sentence description**, not only in a parameter's: `drawing.transform` takes `frame` for one object, `{ids: [one id], frame}`. | `crates/kition-kits/src/tools.rs` (shows a listed limit beside its parameter); review (kition-slide's written-forms test checks the description) |
| R14 | **One call can create and use an object.** A later step refers to a created object by name ([commands](commands.md) S6, V4), and a call of several steps with `basis` runs on the kit's real files. | `crates/kition-kits/src/tools/context.rs`; review (each kit's one-way test) |
| R15 | **A page is no longer than an agent is given.** The tools shorten the longest list of a step's result that is over 8,000 bytes. A command that answers a list a page at a time (`limit`, with a `cursor` or an `offset`) ends its page where the next item would go over that, keeps one item however long it is, and says where that page ends, so that reading on from there skips nothing. When the tools do shorten a page, they take out where it says to read on (`next`, `nextOffset`), and the hint then names `limit`. | `crates/kition-kit/src/paging.rs` (`STEP_RESULT_LIMIT`, `fitting`); `crates/kition-kits/src/tools.rs` (`forget_page_end`); `cases/regressions/issue-cut-page-skips-items`; review (a kit's paged commands, read to the end with long items) |
| R16 | **The listed form is every tool caller's.** The parameters and ids `<prefix>_commands` lists are what a kit takes from every call through its tools, an agent's or a host's (`origin: "system"`), on a closed file and on an open one, and the answer names objects by the same ids. A kit asks `kition_kit::dispatch::takes_listed_form` which form a call is in, not what its process serves; the origin still says whose change it is. | `crates/kition-kit/src/dispatch.rs` (`takes_listed_form`, `in_published_form`); `cases/regressions/issue-host-run-in-open-editor`; `cases/regressions/issue-listed-form-callers`; review (each kit's own test) |
| C7 | **A step's own error is reported as that step's error.** When the premises of a guarded call are planned step by step and an earlier step fails on its own (invalid parameters, an unknown command, an invalid value or operation) and the kit names that step (`data.step`), the call answers that step's error at its index, with its field and accepted values, never a premise conflict. Only a failure to plan (a limit, an expired plan) or one caused by the document's state is a conflict. Of the refusals found before any step runs (a step's `params` that are not an object, an export step's path or command, a step's name, its `on` or `at`, a closed command or parameter), the earliest step's is answered (for one step, its own fields first), so a later step's refusal, a closed command's included, never hides an earlier step's error. A refusal that needs the kit's command declarations (a parameter its closed schema does not name, a value of the wrong type, whole objects in `on` where it names ranges) is found after these, so a later step's closed command may be answered before it; nothing has run in either case, and the next call answers the other. | `crates/kition-kits/src/tools/guard.rs` (`earlier_step_failed`); `crates/kition-kits/src/tools/context.rs` (`earliest`, `refusal_before`); `crates/kition-kits/src/tools.rs` (tests `the_earliest_steps_refusal_is_answered`, `earlier_steps_come_before_export_name_and_editor_context_refusals`); `crates/kition-kits/tests/headless_runs.rs` (`names_and_params_are_refused_at_the_earliest_step_before_the_editor_sees_them`, `with_basis_the_earliest_steps_refusal_is_answered`); `crates/kition-kits/tests/premise_guard.rs`; `cases/regressions/issue-premise-plan-invalid-step` |
| C8 | **The start section reaches the agent first.** `kition mcp` puts each kit's start section in the instructions it gives when the session starts, within its 8,000-character limit. The section introduces the kit's basic operations and principles, shows them combined in one example, and says how to inspect the result and correct it. The whole guide is the resource `khp://kits/<id>/agent/guide.md`; commands are found through `<prefix>_commands`. | `crates/kition-kits/src/mcp.rs`; review for the section's content |

### Tests each kit has

| # | Test | Checked by |
| --- | --- | --- |
| T1 | **Written forms.** For every type an agent writes, each member the description lists is accepted and a member it does not list is refused. | review (each kit's written-forms test, such as kition-slide's `written_forms.rs`) |
| T2 | **Read and write use one name.** An object read and written back unchanged gives the same object. | review (each kit's read-and-write-back test) |
| T3 | **The start example runs.** The guide's start example runs through the real tools as R12 states. | review (each kit's `guide_example.rs`, or the guide test of its `one_way.rs`) |
| T4 | **Closed commands are refused.** Every command and parameter that `agent.editorOnly` closes is refused, and the refusal names the kept call or says there is none. | review (each kit's `closed_to_agents.rs`, or its `one_way.rs`) |
| T5 | **Several steps with `basis`.** A two-step call with `basis` is not refused on any file of the kit's corpus that the kit can edit. | review (each kit's one-way test) |
| T6 | **Saving unchanged changes nothing.** A corpus file, including files other programs made where the kit reads their format, opened and saved with no edit, gains no parts and loses no ids. | review (each kit's one-way test) |
| T7 | **The write guard holds.** For each kept write command, through the real tools with `basis`: a change by others to a member the write read refuses it as a conflict, leaves the file as it was, and names the object by its typed id; a change by others to an unrelated object lets the write through with both changes kept. An earlier write of the same connection after `basis` refuses in the same way (its answer has no `others`). Commands that share one handler and the same premises may share one test. | review (each kit's guarded-write tests) |
| T8 | **The kit's allow-list.** Each engine command is in exactly one class: offered to agents, a listed shared command, or `agent.editorOnly`. Any other is refused, so a new engine command is closed to agents until it is offered. | review (each kit's allow-list test) |

Shared parts (value types, parsing, the refusal gate, type descriptions) live in kition-sdk; when a
second kit needs what one kit has, it moves to the SDK.

## Why

**One identifier, no positions (R1-R3).** A position changes when anything is added before it; an
id that depends on the current page sends a write to the wrong object. One place per step for the
object leaves no two places to disagree.

**One command, one form (R4, R6, R10).** When several forms are accepted, an agent chooses between
them on every call, the description grows, and each refusal points somewhere else; with one form
the description is short and the refusal is exact. Stability matters more than a better word: a
name changes only when agents keep writing the same other word after the form is fully described,
and then without an alias.

**Editor state (R5, R9).** A headless run has no clipboard, cursor or current page of a person; a
command that reads them changes the wrong object or fails. The read tools already return what
`file.inspect` does, so a second way to read the document is closed.

**Writes through commands (R8).** A command keeps what a raw object-model write may lose: a text
written through the model drops its formatting.

**Refusals and the start (R11, R12, C7, C8).** An agent recovers from a refusal that names the field
and the form in one more call; one that reports a conflict for a bad value sends it to split calls
instead. The start section is what the agent reads before its first call, so its example must work.

**Tests (T1-T8).** A kit's test turns a rule into a failure in its CI. T7 exists because a kit whose
declared premises used ids without the type prefix let writes by id overwrite others' changes
without a word, and its older tests did not notice.

## Examples

A colour (R6):

```json
{ "fill": { "color": { "rgb": "#1F6F54" } } }
```

Wrong: `{ "fill": "#1F6F54" }` or `{ "fill": { "color": "#1F6F54" } }`.

A refused closed command (R4): the manifest entry

```json
"editorOnly": { "shape.insert": "drawing.insert {kind: \"shape\", frame}" }
```

makes a step `{ "command": "shape.insert" }` fail with `unknown-command`, saying the command is the
editor's and naming `drawing.insert {kind: "shape", frame}`; nothing runs. A closed parameter
(`comment.add#author`) is refused the same way with `invalid-params`.

## Departures today

| Rule | Where | What it does instead |
| --- | --- | --- |
| First test (CAD, Vector, Layout) | kition-cad, kition-vector, kition-layout `agent/guide.md` | `<prefix>_query` reads stored names that differ from the commands' and the inspect tool's (CAD stores a text's `at` as `kind.insert` and `middle` as `center`); the guides list the differences. |
| R2 (Film) | kition-film `agent/guide.md` | An effect is named by its place in the clip's `effects`, from 0. |
| R2 (Slide) | kition-slide `agent/guide.md` | A comment anchor's `page` is a slide's place from 0, as a string; an animation is named by its `index`. |
| R2 (PDF) | kition-pdf `bindings/wasm/src/agent.rs` | Page content without an id in the file is `paragraph:<page>/<n>` and the like, `<n>` its place, which changes when the page does. |
| R1, R3, R5 (comments) | the kits [KitCommon lists](../platform/sets/common.md#111-departures-today) | Design, Doc, Film, Layout, Motion, PDF, Photo, Sheet and Slide take or answer the comment commands in forms of their own, some with a `comment` beside the thread's `id`; Doc, Sheet and Slide take the selection for an `anchor` left out, Doc and Sheet for an `id` left out. |
| R12 (Photo) | kition-photo `agent/guide.md` | The table of symptoms and fixes follows the start section's end marker. |
| R13 (Doc) | kition-doc `bindings/wasm/src/commands.json` | `drawing.transform`'s description does not say that `frame` takes one object. |
| R15 (PDF) | kition-pdf `crates/engine/automation/src/lib.rs` (`bookmark_listing`) | A page of `bookmark.list` is as many bookmarks as `limit` says (100 when left out, at most 1,000), however long. |
| R15 (Music) | kition-music `crates/engine/model/src/read.rs` (`pattern`) | A page of `pattern.get` is as many notes as `limit` says (at most 2,000, also when left out), however long. |
| R16 (Design, Film, Motion, Board, Doc, Scene) | each kit's `execute_as` (`bindings/wasm/src/`) | A host's call is read in the editor's form, on closed and open files: a parameter, command or id that only the listed form has is refused. A few commands of Design, and parameters Scene recognises, are taken from every caller. |
| R16 (CAD, Layout, Vector, PDF) | each kit's `execute_as` (`bindings/wasm/src/`) | The form follows whether the process serves agents: on a closed file a host's call is read in the listed form, on an open one in the editor's, which refuses what only the listed form has. |
| R16 (Sheet) | kition-sheet `bindings/wasm/src/lib.rs` | A host's call is taken, and its answer names a drawing `1`, not `drawing:1`. |
| T5 (Slide) | kition-slide `real_decks.rs` | No test found runs a two-step call with `basis` on each corpus file; this one runs one-step writes, on the corpus only when it is named. |

## Changes

| Date | Change |
| --- | --- |
| 2026-12-10 | R1-R14 and the tests T1-T6. |
| 2026-12-11 | T7 (the write guard) and T8 (the allow-list). |
| 2026-12-20 | First version of this page, with C7 (a step's own error) and C8 (the start section first). |
| 2026-12-20 | C7 also says the earliest step's refusal is answered; its departure (a closed command in a later step answered first) is gone. |
| 2026-12-20 | C7 lists the refusals ranked by step; R11 says a refusal of `at` names the time given and a failed call may say which steps stay is not known. Departure: an earlier step's refusal that needs the command declarations against a later closed command. |
| 2026-12-21 | Departures: Doc has the start example test (R12, T3) and the written-forms test (T1). |
| 2026-12-21 | C7 says that a refusal needing the command declarations is found after the others. That was a departure. |
| 2026-12-22 | Departures: PDF's start section is within the limit, and a test checks it (R12). |
| 2026-12-24 | R16 names the function a kit asks, `kition_kit::dispatch::takes_listed_form`. |
| 2026-12-23 | R15 (a page fits what an agent is given) and R16 (one form for every caller of the tools), with their departures. |
| 2026-12-26 | T7: an earlier write of the same connection refuses as others' do. |
