---
name: note-editing
description: "Create, inspect, edit and check a note (Markdown (.md)) with the Kition Note kit's tools: text, sections, tasks, tables, properties, links, comments and variables, each object named by the id note_inspect lists; `text.replace` writes text. Use when the user asks to make, read, change, review or fix Markdown (.md) files in this project."
---

<!-- Generated from kition-note agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

This plugin serves one tool set for every kit by default (KITION_KITS_UNIFIED): the
`note_<action>` tools this guide names are `mcp__kition__kit_<action>`, routed by the file's
extension (`note_run` is `mcp__kition__kit_run`, `note_check` is `mcp__kition__kit_check`).
With KITION_KITS_UNIFIED=false they are `mcp__kition__note_<action>`. Paths are relative to the
workspace folder.

The kit's file is the result: it is written in its own format, so it needs no conversion, Python
script or `office_render` / `office_convert` step. Look at it with
`mcp__kition__kit_inspect` (`preview: true` returns pictures) and check it with
`mcp__kition__kit_check`. Do not call `present` for it: the card at the end of the turn shows the
person the file, its pictures and its state.

# Note kit

The Note kit opens, edits and checks Markdown notes (`.md`): headings, lists, tasks, tables,
callouts, front-matter properties, links, embeds and comment threads. The file is plain Markdown:
what you edit is its text, and every command keeps the rest of the file byte for byte. An agent can
find and replace text, edit sections, tasks, tables and properties, and check the note for
broken links and anchors, unclosed fences, bad front matter, skipped heading levels and tables with
uneven columns.

<!-- agent-start -->
## Start here

One rule: name every object by the id `note_inspect` lists, and write text by position. Its
`details` list the sections (`outline`, `section:3`), tasks (`tasks.list`, `task:2`), tables
(`tables`, `table:1`) and links (`links.list`, `link:4`); a command takes one as `id`
(`section.move` also `to`). A property is named by its `key`, a block id by `blockId`. Ids last
while the server holds the note: after you open a note, or after a restart, read them again.

1. `note_create {"path"}` for a new note, then `note.write {"markdown"}`; or `note_inspect
   {"path"}` for one that exists: the ids and the `revision`.
2. `note_run` the steps, with the last `revision` you were given as `basis`. A call that
   succeeds saves the note. Text by position: `text.find {"find"}` answers each match's `start`
   and `end` (Unicode characters from 0); `text.replace {"start", "end", "text"}` writes there
   (`start` = `end` inserts, `"text": ""` deletes).
3. `note_check {"path"}`, and fix what it reports.

```json
note_create {"path": "Trip.md"}
note_run {"path": "Trip.md", "steps": [
  {"command": "note.write", "params": {"markdown": "# Trip\n\n## Packing\n\n- [ ] Tent\n- [ ] Stove\n\n| Day | Camp |\n| --- | --- |\n| 1 | Lake |\n"}}
]}
note_inspect {"path": "Trip.md"}
note_run {"path": "Trip.md", "steps": [
  {"command": "task.set", "params": {"id": "task:1", "checked": true}},
  {"command": "section.insert", "params": {"id": "section:2", "position": "end", "markdown": "- [ ] Map"}},
  {"command": "table.setCell", "params": {"id": "table:1", "row": 1, "column": 1, "text": "Lakeside"}},
  {"command": "comment.add", "params": {"anchor": {"range": {"start": 2, "end": 6}}, "body": "Which trip?"}}
]}
```

A table's `cells` (`table.read {"id"}`) have the header as row 0, as `table.setCell` and the
other table commands count rows. A comment's `anchor` is `{"range": {"start", "end"}}`, or
`{"ids": ["note"]}` for the whole note; `comment.add` answers the thread's `id`, which
`comment.reply`, `comment.resolve` and `comment.move` take; `comment.edit` takes a comment's
(`comment:…`), `comment.delete` either's.

### When something is wrong

| You see | Do |
|---|---|
| `is the editor's, not an agent's` | use what the message names |
| `the note has no section:7 now` | it was deleted, or the id is from before a reopen: `note_inspect` again |
| `conflict` | others changed the note: `note_inspect` again and write with the new `revision` |
| `stale: the range holds …` | the text moved: `text.find` again |
| `takes no` … `; it takes` | write the parameter the message names |
| a diagnostic with `fix` | run its step if it is what the person asked for |
<!-- /agent-start -->

## Tools

The kit's prefix is `note`. Its tools are:

| Tool | Does |
|---|---|
| `note_inspect` | The note as JSON: its sections, tasks, tables, properties and links with their ids, counts of words, links and comment threads, and its line endings; with a preview on request, of the note or of one part (`target`: an object's `id`, or a diagnostic's `target` as it is) |
| `note_query` | Reads objects of the object model by id, or by following fields from the root: sections (with their subsections, tasks, tables and links), tasks, tables, links, properties and comment threads |
| `note_commands` | Finds commands by keywords (`task`, `table cell`, `section`, `property`, `text`), each with its parameter schema |
| `note_run` | Runs 1 to 50 command steps `{command, params}` in order; it stops at the first failure, rolls the run back, and saves after the last step |
| `note_check` | What is wrong with the note, as diagnostics |
| `note_create` | Makes a new, empty `.md` note |
| `note_export` | Writes the note to a new HTML or PDF file |
| `note_draft_ready`, `note_draft_reopen` | Asks the person to review your draft, or takes it back to edit |

Every tool takes `path`, the note's path in the workspace. With `draft: true` your edits go to your
draft of the note and leave the file as it is; only the person merges or discards a draft. Without
it, edits are live. `note_export {path, to, format}` writes the note to a new file and leaves it as
it is: `html` (a standalone page of the reading view, with its stylesheet) or `pdf` (Letter pages
with one-inch margins); it never replaces a file.

## Naming what a write acts on

- **Sections, tasks, tables and links by id.** `note_inspect` lists them with their ids
  (`details.outline`, `details.tasks.list`, `details.tables`, `details.links.list`), at most 200 of
  each; a note with more headings is read further with `note_query`: the root's `sections` and each
  section's `sections`, `tasks`, `tables` and `links` (`note_query {"follow": "sections.0.sections"}`).
  The section commands, [`heading.setLevel`](/kits/note/commands/heading.setLevel/),
  [`task.set`](/kits/note/commands/task.set/), the table commands and
  [`link.update`](/kits/note/commands/link.update/) take the id as `id`; `section.move` takes the
  section it goes next to as `to`.
  [`section.read`](/kits/note/commands/section.read/) and
  [`section.replace`](/kits/note/commands/section.replace/) both work on what is under the heading
  line and leave the heading line as it is; give `withHeading: true` to read or replace the heading
  line too (the Markdown then starts with it).
- **Text by position**, in Unicode characters from 0. Get positions from
  [`text.find`](/kits/note/commands/text.find/) `{find}`, which answers `start`, `end` and `line` for
  each match; do not count characters yourself. [`text.replace`](/kits/note/commands/text.replace/)
  `{start, end, text}` is the one text write; [`link.insert`](/kits/note/commands/link.insert/)
  `{at}` puts a link at one position.
- **Properties by key**: [`property.set`](/kits/note/commands/property.set/) `{key, value}`, where
  a value is a string, a number, a boolean, a list of strings or null, as
  [`property.list`](/kits/note/commands/property.list/) reads it.
- **Blocks by block id** (`^id`, without the caret): [`block.read`](/kits/note/commands/block.read/),
  [`block.replace`](/kits/note/commands/block.replace/) and
  [`block.setId`](/kits/note/commands/block.setId/) take it as `blockId`; `link.list` reads it so.
- **Tables** count like a table of cells: `row` 0 is the header and the body rows count from 1,
  `column` counts from 0, as [`table.read`](/kits/note/commands/table.read/)'s `cells` hold them;
  [`table.add`](/kits/note/commands/table.add/)'s `rows` counts the header row too.
- **New content** goes relative to a section: [`section.insert`](/kits/note/commands/section.insert/)
  `{id, position, markdown}`, or `{markdown}` alone for the end of the note; `table.add` the same way.
- **Comment threads** are `thread:…` and comments `comment:…`, as
  [`comment.list`](/kits/note/commands/comment.list/) reads them; a thread's `anchor` reads back as
  it is written, and then follows its text: text written before it moves it, text written inside it
  widens it, a part of it deleted narrows it, and its `quote` is the text it covers now. When all of
  its text is gone the thread stays, `orphaned`, with the quote it had.

### What an id promises

An id is the server's name for one object, never text of the file:

- Opening the note gives ids in document order (`section:1` is the first heading).
- Every change the server sees is followed: an object keeps its id while the place it starts at
  survives the change (a section renamed, edited, or with lines added above it), or when its text,
  or else its name, is found again alone elsewhere (a section moved). A new object gets a number
  never used before; an object not found again is gone, and its id names nothing (`not-found`).
- When another program changes the file, the server reads it again and finds each object again
  the same way; an object it can tell from look-alikes only by a guess (two sections with the same
  heading path, one deleted; one found only where it started, with another name and other text)
  is *unproven*, and a write naming it with an earlier `basis` is refused `unknown`.
- Ids are not saved (the file is plain Markdown, and the kit adds nothing to it): after the note is
  closed or the server restarts, they are given again in document order. Read them again with
  `note_inspect` after such a gap.

## Writes with `basis`: what each one rests on

Pass the `revision` of your last answer as `basis` on every `note_run`. Another writer (the person,
another agent, a program saving the file) may change the note in between; the server then checks
your write against what it rests on, and refuses it with `conflicts` (`relocated`, `changed`,
`deleted`, `unknown`) instead of writing over their change. A refused write changed nothing:
`note_inspect` (or read what `others` says), then decide again with the new `revision`.

The note's object model is the root `note`, whose `body` is the whole file, the comment threads,
and the projection's objects computed from the body. A run's later step is checked on the note as
the run's earlier steps leave it.

| A write names its place by | Examples | Refused when another writer | Applies when they |
|---|---|---|---|
| an id | `section.* {id}`, `section.move {to}`, `heading.setLevel {id}`, `task.set {id}`, `table.* {id}`, `link.update {id}` | edited what it replaces (`changed`; a task's whole line, a heading's level marker, a table's cells it reads), deleted it (`deleted`), or made it unproven (`unknown`) | renamed or moved it (a section's heading line is its name), or changed anything else |
| position | `text.replace {start, end}`, `link.insert {at}`, `comment.add {anchor: {range: {start, end}}}` | inserted or deleted text before it (`relocated`), or edited the range itself (`changed`) | changed only text after it, or text before it without changing its length |
| a key or a block id | `property.* {key}`, `block.replace {blockId}`, `block.setId {blockId}` | renamed it away, gave the name to other text, or deleted it (`relocated`), or edited what the write replaces (`changed`) | moved it (the name finds the same text), or changed anything else |
| every match | `text.findReplace {find}`, `comment.add {anchor: {quote}}` | added or removed a match (`relocated`), or edited a match (`changed`) | changed text elsewhere |
| nothing (the note's end) | `section.insert {markdown}`, `table.add` without `id` | wrote at the end too (`changed`) | changed text before the end |
| the whole note | `note.write`, `file.setLineEndings` | changed anything in the note | changed only comments |
| a comment thread's id | `comment.reply {id}`, `comment.resolve {id}`, `comment.delete {id}`, `comment.edit {id: "comment:…"}` | deleted the thread (`deleted`); `comment.resolve` also when they resolved or reopened it, `comment.delete` when they wrote in it (`changed`) | changed the note's text |
| the step it takes back | `edit.undo`, `edit.redo` | changed what that step wrote: the note's text anywhere, or a comment thread's field it wrote (`changed`) | changed nothing the step wrote |

A write that names a section also rests on where it lands among the headings: the level of the
heading that ends the section, and of the headings between its heading and where it writes. When
another writer demotes the heading that ended it (the section now takes in the next one), promotes
one inside it, or adds a subsection where the write lands, it is refused `changed`; a heading
renamed, or text edited inside the section, does not move it. `section.move` applies after an edit
inside the moved section: the section moves with that edit.

Limits of these checks:

- Comment threads are not in the `.md`. When a program saves the file while you work, the server
  reads it again and keeps the threads, each found again by the text it quotes (or, that text edited,
  on what is left of it); a thread whose text is gone stays (`comment.list` says `orphaned`), and `others` says so on the note's change
  (`comment thread thread:… orphaned`). When the server has restarted, the threads are gone: a
  write naming one is refused `unknown`.
- A write by no place after others changed the note is compared on the note's text at your
  `basis`.
- `edit.undo` and `edit.redo` hold the note's text whole: while the person edits the open note,
  any change of the text refuses your undo. Headless, another agent's step refuses your undo. A
  file changed by another program is read again into the same session: your steps stay, and after
  you observe again `edit.undo` takes back only your own steps and keeps the program's change.
- Every write that changes the body holds the note's line-ending style, even one that inserts no
  line break.
- While the person has the note open in the editor, the server does not ask the note what a write
  rests on: a write by place is checked there only against others' deletions and moves of stored
  objects, not against their changes of the text. Pass `expected` where a command takes it.
- A line over 64K characters, or a note rewritten almost whole, is compared line by line: an
  edit anywhere in such a line counts as touching a write in it.
- `others` and receipts tell a change of the note as a change of the root's `body` (an
  80-character excerpt and the length) and of the projection's objects it changed, by their ids
  (`section:6` `body`, `task:1` `checked`; created and deleted ones too).
  [`text.read`](/kits/note/commands/text.read/) to see the text.

## Workflow

1. `note_inspect` to see the structure and the ids.
2. `note_commands` with a few keywords to find the command and its parameters. Use the exact id it
   returns and follow its parameter schema; never guess a command id. An unknown id fails with the
   nearest commands listed.
3. `note_run` a few steps with `basis`. Pass `expected` to
   [`table.setCell`](/kits/note/commands/table.setCell/) or
   [`text.replace`](/kits/note/commands/text.replace/) when you know the current text, so a stale
   position fails instead of changing the wrong text.
4. `note_check`, then fix what it reports. A diagnostic with `fix` names the command and params
   that repair it.
5. `note_inspect` again to confirm the result.

## Example: add a task and check one off

The note `plan.md` has `## Tasks` with `- [x] Draft the announcement` and
`- [ ] Book the review meeting`; `note_inspect` lists the second as `task:2`.

```json
note_run {"path": "plan.md", "steps": [
  {"command": "text.find", "params": {"find": "- [ ] Book the review meeting"}}
]}
```

It answers `{"count": 1, "matches": [{"start": 292, "end": 321, "line": 20, ...}]}`. Insert after the item, then check it off:

```json
note_run {"path": "plan.md", "steps": [
  {"command": "text.replace", "params": {"start": 321, "end": 321, "text": "\n- [ ] Send the invite to the ten teams"}},
  {"command": "task.set", "params": {"id": "task:2", "checked": true}}
]}
note_check {"path": "plan.md"}
```

The list now reads `- [x] Draft the announcement`, `- [x] Book the review meeting`,
`- [ ] Send the invite to the ten teams`, and the check finds nothing wrong.

## Example: change a table and a property

```json
note_run {"path": "plan.md", "steps": [
  {"command": "table.read", "params": {"id": "table:1"}}
]}
```

It answers `{"cells": [["Week", "Milestone"], ["1", "Beta build"], ["2", "Feedback round"]], ...}`:
the body rows are rows 1 and 2 (row 0 is the header).

```json
note_run {"path": "plan.md", "steps": [
  {"command": "table.insertRow", "params": {"id": "table:1", "at": 3, "cells": ["3", "General availability"]}},
  {"command": "table.setCell", "params": {"id": "table:1", "row": 2, "column": 1, "text": "Feedback round (two weeks)", "expected": "Feedback round"}},
  {"command": "property.set", "params": {"key": "status", "value": "review"}}
]}
note_check {"path": "plan.md"}
```

The table gains `| 3 | General availability |`, its second body row reads
`Feedback round (two weeks)`, the front matter says `status: review`, and the check finds nothing
wrong.

## Local recordings

Put a local attachment on a line by itself, for example `![[clip.mp4]]` or
`![Interview](audio/interview.wav)`. The editor can show the first video frame or an
audio waveform for files up to 32 MiB. Waveforms need a known duration of up to two minutes
and mono or stereo audio. Open a local embed to play, pause or seek without changing the note.
Playback takes up to two minutes at up to four megapixels and 8–96 kHz mono or stereo.
HTML export adds playback controls with relative links. Keep the
media beside the exported page at the same paths. The Markdown stores only the links.

## Pitfalls

- **Positions move** when you write text before them: `text.find` again after an edit instead of
  adding up. Ids do not move.
- **Extending a list:** [`section.insert`](/kits/note/commands/section.insert/)
  `{position: "end"}` adds a new block, separated by a blank line, so a list item added that way
  starts a new list. To extend a list, `text.find` its last item and `text.replace` at its `end`
  (`start` = `end`) with `"\n- item"`.
- **Front matter:** `text.replace` at 0 puts text above the front matter, which then stops being
  front matter. Insert after the properties block (find the first heading or paragraph), or use
  `property.set`.
- **Replacing one match:** [`text.findReplace`](/kits/note/commands/text.findReplace/) replaces
  every match; for one, `text.find` it and `text.replace` its range.
- **Selection commands:** the editor's commands that act on a selection (`format.bold`,
  `list.task`, `edit.indent`, …) are not offered to agents; write the Markdown with `text.replace`.
- **A failed step** names its index and the reason, for example
  `not-found: the note has no section:9 now`. The kit undoes the steps before it, so the note is as
  it was before the call and nothing is saved: fix the failing step and send the whole run again.

## Checks

`note_check` lists what is wrong with the note. Each diagnostic has a stable `code`, a
`severity` (`error`, `warning` or `info`), a `message`, a `target` and, for some, a `fix`: a
command step to run as it is. Act on the code, not on the message. A `fix` is a suggestion: run it
only when it is what the person asked for. Every code the kit reports is on the
[checks page](/kits/note/checks/).

The check reports broken links, embeds and anchors, unclosed code fences, front matter that does
not parse or repeats a key, skipped heading levels, and tables whose rows have more or fewer cells
than the header.
