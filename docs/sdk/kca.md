---
layer: architecture
summary: The Kit Control API explained: commands, objects and one vocabulary across the 16 kits, the checks that keep names stable, and the reason for each naming rule.
read-when: You add or rename a kit command, object field, enum value or unit, or need why commands are named by object and why a name carries no unit.
deeper: khp.md, kdm.md
---

# KCA: what an agent can read and change

This page explains the Kit Control API (KCA), the middle of Kition's three layers: the API that
agents, scripts and the editors use to read and change a document. It covers what the API is made
of (each kit's commands, its object types and fields, and one vocabulary for their values), the
rules that keep its names stable across the 16 kits, the checks that enforce them, how it sits
between [KHP](khp.md) and [KDM](kdm.md), and why each rule is what it is.

![Kition's three layers: agents reach a kit through KHP, people and programs through Kition's host protocols; all of them use the kit's commands and objects (KCA), which the engine writes as transactions of the Kit Data Model (KDM), saved to the file and the host's store](images/three-layers.svg)

## Where it sits

[KHP](khp.md) says how an agent calls a kit: `<prefix>_run` runs steps, `<prefix>_query` reads
objects. It does not say which commands a slide kit has or what a shape's fields are called. The
KCA is that content: the words an agent writes inside those calls. [KDM](kdm.md) is below it: the
engine turns each command into one transaction of the document's data model.

The KCA is the same for everyone who changes a document. The editor's menus and keys run the same
commands ([architecture.md](architecture.md#one-set-of-commands-for-people-programs-and-agents)),
your page runs them with `editor.commands.run`, `kition serve` with `command.execute`, an agent with
`<prefix>_run`, and a script through `@kition/sdk/script` ([script.md](script.md)).

## What it is made of

| Part | What it is | How an agent reaches it |
| --- | --- | --- |
| **Commands** | The kit's verbs, each with an id and a parameter schema: `text.insert`, `comment.add`, `file.export`. A command can do what one field write cannot: lay out, recalculate, apply a template | `<prefix>_commands` to find one, `<prefix>_run` to run it |
| **Objects** | The document as typed objects with ids and fields, declared by the kit's schema: a slide, a shape, a paragraph, a comment thread | `<prefix>_query` to read, `describe` for the types, `<prefix>_batch` to create, set, move and delete |
| **The vocabulary** | One name, one shape and one unit per concept, in commands, reads and stored fields, the same in all 16 kits | Every parameter and every value read |

## Commands

A command id is `namespace.action`: two or three segments, each in lower camel case
(`page.insertBlank`, `layer.mask.add`). Every command id in the 16 kits' catalogues has this form.

- **The namespace is the object**, not a menu, a toolbar tab or the kit's name: `layer`, `page`,
  `clip`, `comment`. `file` is the file as a whole, in every kit.
- **A shared action has one id in every kit.** A kit that can export answers `file.export`; a kit
  with comments answers `comment.add`, `comment.reply`, `comment.resolve`, ... with the same
  parameters (`body`, `anchor`, `id`) and the same answers
  ([departures today](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/common.md#111-departures-today)). The [`KitCommon`](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/common.md#3-common-commands)
  set lists them; a kit that conforms to it offers none of these actions under another id.
- **No aliases.** A command has one id. When an id is renamed, the old one is gone.
- **Every command an agent may run has a schema.** A command without one is not offered to agents
  (KHP A6), and `<prefix>_run` checks every step against its schema before anything runs.

A run, from [hosts.md](hosts.md) (the Table kit):

```json
{ "name": "table_run",
  "arguments": { "path": "contacts.ktable",
                 "steps": [{ "command": "record.add", "params": { "tableId": 1, "values": { "name": "Ada Lovelace" } } }] } }
```

`<prefix>_commands` lists a command in one line by default, its parameters with `?` after an
optional one and an enum's values joined by `|` (`{text: string, align?: left|center|right}`), and
in full with `detail: true`.

Some commands are for a person only. A kit lists them in its manifest's `agent.editorOnly`, each with
what an agent uses instead; `<prefix>_commands` does not list them and a step that names one is
refused with that text. In every kit an agent reads a document with `<prefix>_inspect`, not
`file.inspect`, and cannot set the author, name or date of a comment: a comment an agent writes is its
caller's.

## Objects

A kit with an object model declares its object types and fields in its schema
([kdm.md](kdm.md#the-schema)). `<prefix>_query` with `describe` answers them, one line per type or
as JSON Schema: a field's kind, an enum's values, `ref to <type>` for a field holding another
object's id, `read-only` where a field cannot be written. `<prefix>_query` reads objects by id or by
following fields from the root (`follow: "slides.0.shapes"`), and `<prefix>_batch` changes them:
`create`, `set`, `delete`, `text.insert`, `list.move`, `map.set` and the others, plus `command` to
run a command inside the same batch ([`KitObjectModel`](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/object-model.md)).

**What is read is what is written.** A value comes back in the form a write takes. A text a receipt
reports before or after an edit is the string `set` takes, so the agent can write it back. The
Doc, Sheet and Slide kits store a shape's fill, line, frame and text in the form `drawing.describe` reads them, so
the same value reads the same in the description and in the file. Every accepted write answers what
it changed, in the ids `<prefix>_query` uses and the field names a write takes. A changed object in
the answer's `changes` is `{ id, type, fields, edits: [{ field, before, after }] }`, and one key of
a map field changes as `{ field: "attrs.stretch", before: 100, after: 200 }`
([agent.md](agent.md#what-a-write-changed)).

## One vocabulary in 16 kits

A concept has one name, one shape and one unit wherever it appears: in a command's parameter, in
what `<prefix>_inspect`, `describe` or `<prefix>_query` reads, in a receipt, and in the stored field.

| Rule | Example |
| --- | --- |
| One name per concept; the vocabulary lists the names not to use | position and size is `frame`, never `xfrm`, `rect` or `box`; `opacity`, never `transparency` |
| A value with several parts is an object with named members | `frame` is `{x, y, width, height, rotation?, flipH?, flipV?}`, not `[x, y, w, h]` |
| Member names are whole words in lower camel case | `width`, not `w`; `rotation`, not `rot` |
| Enum values are plain words | `shortDot`, not `sysDot`; `center`, not `ctr` |
| A name carries no unit; the unit is declared | `rotation` in degrees, `opacity` as a ratio from 0 to 1, lengths in the unit of the kit's standard format (points in the Doc, Sheet, Slide, PDF and Layout kits) |
| One colour type in every kit | `{"rgb":"#2E6FD8"}`, `{"theme":"accent1","mods":[["lumMod",0.75]]}`, never a bare `"#RRGGBB"` |
| A member left unset is left out | `{"width":1.5}`, never `"width": null` |

**Time is seconds for an agent.** Film and motion store a time as an integer number of ticks,
254,016,000,000 a second, so every common frame rate and sample rate lands on a whole tick. A kit
declares such a parameter or field with `"unit": "tick"`, and the MCP server converts it at the
boundary: the agent writes and reads one JSON number of seconds (a preview of one frame is
`{ "id": "comp:3", "time": 1.5 }`). There is no second form: a time in any other form is refused,
naming the step, and a kit that declares a `{seconds}` form is a finding of the vocabulary check.

To find the name of a concept: `node base/tools/vocabulary.mjs --find frame` in kition-sdk answers the
name to use, the names not to use, and which kits use it where.

## What keeps the names stable

The rules are kept by checks, not by memory.

- **The vocabulary check.** `base/tools/vocabulary.mjs` reads every kit's stored model and command
  catalogue and checks them against the vocabulary: one name per concept, one unit per quantity,
  plain-word enum values, the same name for a concept read and written. The differences that
  existed when the check began are listed in `base/tools/vocabulary-known.json`; that list only gets
  shorter, and a new finding fails the kit's CI (the `Vocabulary` job) and the SDK's nightly run
  ([development.md](https://github.com/KitionPkg/kition-base/blob/main/docs/development.md#the-vocabulary-gate)).
- **The shared commands.** `base/tools/check-common.mjs` checks that a kit answers each shared action by
  its one id and parameter names, and keeps no replaced id. It compares the seven comment commands
  as each kit offers them to an agent with their one form, parameter by parameter and answer by
  answer.
- **The schemas.** `<prefix>_run` refuses a step whose parameters do not match the command's
  schema; a model write by an agent stores only values whose shape the kit's schema declares; a
  kit's conformance test asserts that its schema describes every value it stores.
- **Errors that teach the form.** A parameter a command does not take is refused with the one form
  that works: `` `task.set` has no parameter `done` (it takes `id`, `checked`); write it as
  task.set {id, checked} `` ([agent.md](agent.md#the-server)).

## Why it is built this way

### One API for people, programs and agents

**Why.** A command does the same thing whoever calls it, so what an agent did is what a person
could have done, it is one undo step in the same history, and each command can be tested headless.
A second API for agents would drift from what the editor does.

### Commands beside objects

**Why.** Some changes are one field (a shape's name); others need the kit's rules (insert a page and
lay out the text after it, recalculate a sheet). Objects make small edits exact and cheap; commands
carry the rules. Both are written as transactions of the same document, so they mix in one call.

### The namespace is the object, not the menu

**Why.** Menus and toolbars move between versions and differ between kits; the objects a person
edits do not. A name taken from the object is the one an agent can guess and the one that lasts.

### One name for one concept, and no aliases

**Why.** A usage learned once works in every kit and in every later version. An alias would be a
second form to read, to test and to get wrong, and models copy whatever form they have seen. One
form also lets the error message state the right call exactly.

### Named members, whole words, plain enum values

**Why.** `{x, y, width, height}` says what each number is; `[x, y, w, h]` depends on an order a
reader has to know. File formats' abbreviations (`sysDot`, `ctr`) are their own internal words, and
an agent should not need to know the file format to change a document.

### No unit in a name, one unit per quantity

**Why.** `width` in points in Doc, Sheet and Slide is one fact to learn. A unit in the name
(`widthPt`) multiplies names, and a unit chosen per command makes the same value mean different
sizes in two calls.

### Ticks stored, seconds shown

**Why.** Storage needs exact, integer times on which every common frame rate lands; a model reasons in
seconds. Converting at the agent boundary gives each side the form that suits it, and one rule
(seconds, as a number) leaves the agent nothing to choose.

### Stability enforced by checks

**Why.** Sixteen kits change every day. A rule nobody checks drifts; a check that fails the kit's
CI on a new finding keeps the vocabulary from growing back, while the list of old findings shows
exactly what is left to fix.
