---
layer: guide
summary: How kition mcp gives an MCP client the kits' tools on a workspace folder: connecting, the tools, what a write or an outside change changed, receipts, drafts.
read-when: You connect an MCP client or your own agent to the kits through kition mcp, or need what its tools report after a write, an outside change or a draft.
deeper: khp.md, agents-why.md, gateway-page.md
---

# Agent: kit tools over MCP

`kition mcp` is a stdio MCP server, a command of `kition`, the Kition command line (`@kition/cli`
on npm). It gives any MCP client (Claude Code, Claude Desktop, Cursor, Codex, DeepSeek Harness,
your own agent) the kits' tools on one workspace folder. The agent creates, inspects, edits and
checks files there through each kit's headless executable; `kition` downloads each kit into
`~/.kition/kits` the first time the agent opens a file of it. No Kition app has to run, and the
server is free on any machine with no licence key. All 16 Kition kits are published: Note, for Markdown notes; Table, for `.ktable` tables; Board, for whiteboards; Doc, for word-processing documents (`.docx`); Sheet, for spreadsheets; Slide, for presentations; PDF; HTML, for `.html` pages; Photo, for layered images; Design, for posters, covers and social posts; Mockup, for interface designs; Film, for video projects; Motion, for motion graphics; Music, for songs and scores; CAD, for `.dxf` drawings; and Scene, for 3D scenes.

## Connect your agent

With Node.js 20 or later, in your project folder:

```sh
npm install -g @kition/cli
kition agent add claude          # or codex, cursor
```

`kition agent add` registers `kition mcp --workspace <folder>` with the agent as the MCP server
named `kition`, and prints what it ran or wrote; `kition agent list` shows where it is registered
([cli.md](cli.md#your-agent): scopes, and where each agent keeps it). Without Node.js, install
`kition` with `install.sh` (macOS, Linux with glibc) or `install.ps1` (Windows) and run the same
`kition agent add` ([cli.md](cli.md#installing-it)). `kition` runs on macOS arm64 and x64, Linux
arm64 and x64 (glibc) and Windows x64.

### By hand

Every client starts the same command: `kition mcp --workspace <folder>`, or, with nothing
installed, `npx -y @kition/cli mcp --workspace <folder>` (npx keeps `kition` in npm's cache).
`--workspace` is the only folder the server reads or writes. A relative path is resolved against
the folder the client starts the server in. Replace `<folder>` with an absolute path where the
client does not start servers in your project (Claude Desktop, Codex). When the client does not
find `kition` on its `PATH`, give its absolute path (`~/.kition/bin/kition` from `install.sh`);
`kition agent add` does that for you.

**Claude Code**: in the project folder,

```sh
claude mcp add kition -- kition mcp --workspace "$PWD"
# with nothing installed:
claude mcp add kition -- npx -y @kition/cli mcp --workspace "$PWD"
```

Add `--scope project` to share it through the project's `.mcp.json`. `/mcp` shows whether the
server started. The Claude Code plugin in kition-sdk (`plugins/claude-code`, marketplace
`kition`, plugin `kition-kits`) adds a skill per kit and draft review commands, and starts the
same server.

**Claude Desktop, and any client with an `mcpServers` file** (`claude_desktop_config.json`,
`.mcp.json`, ...):

```json
{
  "mcpServers": {
    "kition": {
      "command": "kition",
      "args": ["mcp", "--workspace", "/absolute/path/to/folder"]
    }
  }
}
```

**Cursor**: `.cursor/mcp.json` in the project:

```json
{
  "mcpServers": {
    "kition": {
      "command": "kition",
      "args": ["mcp", "--workspace", "${workspaceFolder}"]
    }
  }
}
```

**Codex**: `~/.codex/config.toml`:

```toml
[mcp_servers.kition]
command = "kition"
args = ["mcp", "--workspace", "/absolute/path/to/folder"]
```

With npx instead, the command is `npx` and the arguments start with `-y`, `@kition/cli`:
`["-y", "@kition/cli", "mcp", "--workspace", "<folder>"]`.

Options for every form:

- `--unified` gives all kits a shared set of tools such as `kit_inspect`, `kit_run` and
  `kit_check`. The file extension selects the kit. This keeps the tool list short for clients
  with many kits or a limit on tools or tool-definition tokens.
- `--drafts` sends edits to drafts by default. A call with `draft: false` edits the file directly
  ([Drafts](#drafts)).
- `--sandbox`: run every kit process in the operating system's sandbox.
- `--no-system-fonts`: do not lend the kits the fonts installed on this machine. By default a document
  that names an installed font is drawn and exported with it; a server, whose fonts are not the
  reader's, starts with this option.
- `--no-install`: install no kit on first use; `--index <address or file>`: another kit index
  ([cli.md](cli.md#kits-installed-on-first-use)).
- `kition mcp --list-kits` prints the kits the server found and exits. `kition mcp --schemas`
  prints every tool's argument and result JSON Schema. `kition mcp --help` lists every option.

Other clients:

- **DeepSeek Harness**: the plugin `@kition/dsh-kits` on npm (source in kition-sdk
  `plugins/deepseek-harness/kition-kits`, with its README). Install it with
  `dsh plugin --profile <profile> add @kition/dsh-kits`, or pack it from a kition-sdk checkout
  (`npm pack ./plugins/deepseek-harness/kition-kits`) and add the archive. It runs its own kition
  (`@kition/cli` at its version): each kit file in its kit's editor in the
  right sidebar, the tools, which act on each session's own folder through its `kition gateway`
  (live in an open editor), an editing skill per kit and the person's draft review.
- **Kition Desktop**: an agent it runs in AI Chat gets these tools from the app itself (its loopback
  endpoint `POST /api/v1/mcp/kits`) and edits files open in kit editors live. The endpoint takes a
  token the app makes for each launch, and `kition mcp` does not connect to it: an agent outside the
  app edits the file on disk.
- **A `kition gateway` for the workspace**: `kition mcp` relays to it
  ([below](#editors-attached-to-a-gateway)).
- **Agent skill**: [skill/SKILL.md](skill/SKILL.md) tells a coding agent how to use the tools.

## The server

**Arguments as given.** Some models fill in every optional parameter of a tool's schema, and the
tools' schemas list the members of every kit (`target`'s `slide`, `page`, `slideId`, `pageId`, a
timeline's `time`, a spreadsheet's `sheet`). The server reads such a call as the one it means
(`base/crates/kition-kits/src/tools/given.rs`): an argument, or a member of `target`, `view`, `size` or
a step's `at` and `at.part`, that is `null`, a blank string, an empty list or an empty object is not
given (`basis: ""` is no basis, `fields: []` no field list; a step's `params` and `on` stay as given,
and `on: []` is refused); of a part named several ways, a member
at its schema's least value (`slideId: 0`, `slide: 1`) beside one that is not goes, an id beside a
number names the part when the document has a part with it (asked of the open editor, or of the kit
in its saved editor state) and gives way to the number when it has none, another kit's
part members go beside the kit's own noun, and `slide` and `page` with the same number become the
kit's noun; a preview's view leaves out the view members of other kits once it names a part the
kit's render command takes; and inspect hands an open editor's `context.set` the part alone. What
is wrong and not empty stays refused: a `basis` that is no revision (a write is a `conflict`), a
target that names two parts by two numbers or two ids, a view member no kit has.

```sh
kition mcp --workspace <folder>          # the kits of the kit store, installed on first use
kition mcp                               # the same, on the folder it starts in
```

With neither `--kits-dir` nor `--kit`, its kits are those of the kit store (`~/.kition/kits`, or
`KITION_HOME`'s): the version in use of each installed kit, and each kit of the kit index
installed the first time the agent names a file of it ([cli.md](cli.md#kits-installed-on-first-use)).
`--kit <path>` (repeatable) or `--kits-dir <folder>` names the kits instead, and the store is not
used; `KITION_KIT_<KIT>_BINARY` names a kit executable to use instead of the store's (a
development build). Without `--workspace`, it serves the folder it starts in and names it on
standard error.

Options: `--unified` (one `kit_<action>` set for every kit), `--drafts` (the agent's edits are
drafts unless a call says `draft: false`; a kit whose `kit.json` declares no `agent.drafts`
refuses them, see [Drafts](#drafts)), `--guard premise|epoch|off` and `--require-basis` (see
[What others changed](#what-others-changed)), `--sandbox`, `--no-system-fonts`, `--help`.
The server is free on any machine and takes no licence key.
`kition mcp --schemas` prints every tool's argument and result JSON Schema (`input`,
`output`; the same as Kition's `contracts/kit/mcp-tools.schema.json`). A product that ships its
own kits names them instead of the store's ([Kits outside the store](#kits-outside-the-store)).

Each kit whose executable is set adds its tools (prefix = the kit, such as `note`):

| Tool | Does |
| --- | --- |
| `<prefix>_inspect` | the document as JSON, with a rendered preview with `preview: true`; all an agent needs to write in it, in one answer (**One read, then one run**, below); `target` is the part to list and, for a kit with a render command (`agent.render`), the view drawn (`{ time }`, `{ range, frames }`, `{ sequence }`, …), and `preview` in the answer says what the picture shows |
| `<prefix>_commands` | search the kit's commands by keywords; phrases between commas are each a search of their own, and several command ids are each answered in full, so one call asks for all a task needs |
| `<prefix>_run` | run command steps in order, then save (`{ path, target?, steps: [{ command, params?, on?, at?, as? }] }`: `on` the ids a step acts on, `at` `{ part? }` the part it acts in (a time is the command's own parameter, in seconds; `at.time` is refused), `as` a name a later step of the run writes as `"$name"` for the object this step creates; the kit's selection and current part are put back after the call; `preview: true` with `view` draws the after-picture at that view through the kit's render command) |
| `<prefix>_query`, `<prefix>_batch` | read and edit objects through the object model (`_batch` only for a kit that declares `agent.batch`; an agent's call of it is refused otherwise, `unsupported`) |
| `<prefix>_draft_ready`, `<prefix>_draft_reopen` | drafts a person reviews; `{ path, state, version }` |
| `<prefix>_check` | what the kit finds wrong with the file: `{ diagnostics: [{ code, severity, target, message, fix? }] }`; the first ten of each code (fewer when the answer would pass about 6,000 characters; then one of each, its message shortened to end with `…` and its `fix` left out), with `truncated` counting by code what was left out; when there are more codes than an answer can name, `next` names the page of the others (pass it as `cursor`); `code` lists one code whole, a page at a time (`total`, and `next` as before; a diagnostic longer than an answer comes in pieces of its JSON text, `part`, to be joined); a diagnostic's `target` is an inspect's `target` as it is. A stored value the kit's schema does not allow is reported by the SDK for every kit as the warning `<kit>.invalid-value`: the file keeps the value, but the kit may read it as absent or as its default; `<prefix>_inspect` lists these too, as `diagnostics` |
| `<prefix>_create` | a new file at `path` (optional: `kind`, the `id` of one of the kit's `creates`, which must be the one with the path's extension; `from`, a workspace template file to start from, through the kit's `template.instantiate`; `size`, not together with `from`, and not offered by a kit whose new documents have no size, `agent.createSize: false`) |
| `<prefix>_export` | the file written in another format the kit exports, as a new file `to` (`format`, `options` for the kit's export command) |

Every tool names its file by `path` (workspace-relative); `<prefix>_query` follows objects with
`follow` (`slides.0.shapes`), never `path`. `draft` is an argument of `_inspect`, `_query`, `_run`,
`_batch`, and `_check`. A tool refuses an argument its `inputSchema` does not list (`invalid-params`,
naming the ones it takes) before anything runs. Failed calls answer `isError` with `structuredContent.error.code`
(`not-found`, `read-only`, `unknown-command`, …; [errors.md](errors.md) lists every code with what to do next) and `error.index` for the failing step. Objects are also `kit://`
resources. Tell the model to call `<prefix>_check` after editing and to fix what it reports.

**Where an inspection's document is.** `<prefix>_inspect` answers a file no editor has open with the
document's members at the top: `summary`, `dirty`, `canUndo`, `canRedo`, `details`. When the file's
open editor answered (`live: true`) the same members are under `document` (`document.details`).
`canUndo` and `canRedo`, there and in a write's answer, are the caller's: whether an `edit.undo` or
`edit.redo` step of this agent takes a step back or does one again now. They are false after another
agent's step, and always false for a host's system call, which has no undo. What the person can
undo in the editor is not told.

**One read, then one run.** An inspection without a `target` answers all an agent needs to write in the
document, in the form the commands take, so that filling in a template or changing a file is one
read and one run:

- **Every place words go**, by its id or its address, with the words there now: a document's
  paragraphs, table cells, headers and footers (`content.paragraphs`, …), a workbook's cells and
  formulas (`content.rows`, `content.formulas`, and the other sheets in `content.otherSheets`), a
  presentation's shapes, tables, charts and notes (`details.slides[].shapes`).
- **How it looks**, listed once in `formats` and named from there (`"format": "f3"`): what is in
  effect, in the members the kit's formatting commands take, without those at their default.
- **What limits a write:** the named fields, the cells a protected sheet takes (`unlocked`), what a
  protected document takes (`protection`), and what each layout holds (`placeholders`).

A value reads as it is written: a cell's date is `"2027-04-18"`, a formula begins with `=`. A kit gives
this as `content` of its `file.inspect {"text": true}`, which takes the `sheet` and `range` of a target, or
where its `details` already list the objects, there. What is too long for one answer is cut at a whole
paragraph, row or slide, and the answer says how to read the rest (`more`, `shapeCount`). A document says which
paragraphs each page holds (`content.pages`), so a `target` of `page:3` lists that page's alone. When a page or
paragraph range takes several reads, each `more` hint keeps the original last paragraph. Keep the whole
answer, counted in the bytes of its JSON, at about 42,000: a client puts a longer one in a file, and the
agent then reads it piece by piece. Leave out a value that is the default, and say in the guide what the
default is.

The writes match the read: new words take the look of the words they replace, and a whole table or
range is written in one step (`range.setValues`, `drawing.text {ids, cells}`), new rows of a table with their
words in the look of the row beside them (`table.insertRowBelow {id, row, cells}`).

**Long answers.** A step's `result` over 8,000 characters is cut: the longest list keeps its first
items and the step's entry says so in `truncated` (`path`, `shown`, `total`, `hint`). What a page
says of its end (`next`, `nextOffset`, `to`, `returned`) is left out of a page that was cut, since
to go on from there would skip the items cut off; the hint gives the `limit` that fits.

**When a run fails.** The first failing step stops the run, and the steps before it are taken back
([`KitAgent` Recover](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/agent.md#6-recover)). `alsoWrong` lists the later steps that
are wrong too (`index`, `message`; at most 8), so that one more call corrects them all; a step on an
object a failing step was to make or change is not judged. The error's output says only what was
verified: `rolledBack` lists them when the document is as it was before the call (its changes since
then a valid, empty change set, or a clean document back over its unchanged file) or was closed
without saving (`closed: true`); `completed` lists them when they are known to stay, unsaved; when
which stay is not known, neither list is there (and nothing is `completed` for a document that was
lost): inspect before going on. An undo stops as soon as the document is back, so an undo that took
back two steps at once takes back no edit of an earlier call. `saved: true` means the file was saved
with the `completed` steps and only reading the document afterwards failed: the error keeps that
read's own code and is not retryable. `saved: null` with `savedUnknown: true` means a save failed
after the file changed, so it may hold the steps: nothing is rolled back, and the run must not be
repeated. Refusals found before anything runs are answered for the earliest step: a step's `params`
that are not an object (`null` included; only an omitted `params` is `{}`), an export step, a
name, a closed command; a refused `at.time` names the value given.

**What an agent does not run.** A kit keeps commands for a person in its `kit.json`'s
`agent.editorOnly`, each with what an agent uses instead (a key `<command>#<parameter>` keeps
one parameter): `<prefix>_commands` does not list them, and a `<prefix>_run` step or a
`<prefix>_batch` command operation that names one is refused (`unknown-command`, or
`invalid-params` for a parameter) with that text before anything runs. A search that finds only
such commands (one's id, or words no command of the agent's has all of) says that they are the
editor's and lists them in `editorOnly`, each with its text (`{id, title?, instead}`), so the agent
does not take it that the kit cannot do the thing. A text that begins with `nothing` says that there
is no such call. Three reads the tools
already do are closed to agents in every kit without a declaration: `file.inspect` (use
`<prefix>_inspect`), `file.render` (`<prefix>_inspect` with `preview: true`) and `file.export`
(`<prefix>_export`). The tools still run them for the agent. `file.properties` stays open: it also
writes a document's title and metadata. An agent's
comment is written as its caller, under the caller's own name, when it is written: `author`, `name`
and `created` of `comment.add` and `comment.reply`, and `author` of `comment.edit`, `comment.move`
and `comment.delete`, are closed to agents in every kit too (an agent moves and deletes comments as
its caller). An
agent's undo undoes the agent's own steps: Kition's tools run every `edit.undo` and `edit.redo` of
an agent in the agent's undo scope, and `scope` of both is closed to agents in every kit (a step
that gives it is refused: `edit.undo` without it). A kit's own entry for one of these words the
refusal; `false` (`"file.render": false`) opens it for the
kit's agents ([manifest K21](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/manifest.md)).

**A member a command does not take.** A step that gives one is refused (`invalid-params`) naming
only the members an agent is offered (none of those above), the offered one it resembles, and the
one written form: `` `task.set` has no parameter `done` (it takes `id`, `checked`); write it as
task.set {id, checked} ``. The form is the command with its offered members (`?` after an
optional one) unless the kit declares it in `agent.editorOnly` under `<command>#*`, for a member
whose shape the list does not show: `"comment.add#*": "comment.add {anchor: {range: {start,
end}}, body}"`. The kit's own gate (kition-headless) answers an agent in the same words, so a run
with or without `basis` is told the same; a person is told every member.

### Instructions and kit resources

The server's `initialize` instructions say what the installed kits edit and how the tools work.
After that general text comes, for each kit whose package has a guide for models
(`agent/guide.md` beside its `kit.json`, KHP K17), the guide's start section under a heading that
names the kit and its tools (``## Slide kit (`slide_*` tools)``). The start section is the text
between the lines `<!-- agent-start -->` and `<!-- /agent-start -->` of the guide: what an agent
must know before it plans, such as how a new file is started. With `--unified` the heading names
the kit's formats and says that the guide's `<prefix>_<action>` names are `kit_<action>` here.
A guide without a start section, or with one above 8,000 characters (left out with a warning on
standard error, so that many kits cannot flood the prompt), gets one line that points at the
guide resource instead. Only the kits served count: those installed, or given by `--kit`,
`--kits-dir` or `KITION_KIT_<KIT>_BINARY` (a development build takes the guide beside the
`kit.json` of its kit repository).

`resources/list` lists, for each served kit, `khp://kits/<id>/kit.json` (its manifest),
`khp://kits/<id>/agent/guide.md` (`text/markdown`) and `khp://kits/<id>/agent/checks.json` (its
check catalogue) when the kit has them (KHP K20), then the `kit://` resources of the documents
open now. `kition kit install`, `kition kit add` and `kition kit pack` keep `agent/guide.md` and
`agent/checks.json` beside the kit's `kit.json`.

### What a write changed

Every accepted `<prefix>_run` and `<prefix>_batch` (on the file, or on a headless draft) answers
what the whole call changed, so the model need not inspect again just to see it. The server reads
it from the document's data model through the kit (Kit Process Protocol `model.version` before the
first step, `model.changes` after the last; kits do nothing for it):

| Member | Meaning |
| --- | --- |
| `changes` | `{ created, changed, moved, deleted, truncated? }`, objects named by the ids `_inspect` and `_query` use (tool ids where the kit declares them), each list ordered by id. A created object is `{ id, type, values?, at? }` (`at`: `{ parent, field, index }` where a list or tree holds it; `values` only the values that name it, `name`, `title`, `label`, `text`, `caption`, `kind` when strings or numbers, and its `position` fields; with `changes: "all"` `{ id, type, fields, values, at? }`, every value); a changed one `{ id, type, fields, edits: [{ field, before, after, marks? }] }` (`marks`, for a text whose characters stayed and whose marks changed: `[{ start, end, mark, before, after }]`, character offsets, `null` for a mark not set); a moved one `{ id, type, from, to }` (an object both moved and changed is in both lists); a deleted one `{ id, type, fields: [], at? }` (`at`: where a list or tree held it). Values are given as they are, except texts over 80 characters (`{ excerpt, length }`) and blobs (`{ size }`); a list or tree field's change is told by `moved`, `created`, `deleted`. A `map` field that owns no objects is told per changed key (`{ field: "attrs.stretch", before: 100, after: 200 }`, `null` for a key added or taken out), and a `json` value, or a key's value, down to its changed leaves (object members, items of arrays of one length: `look.kind.start`, `attrs.markers.1.time`) when that is at most 16 edits and fewer bytes than the value whole, else whole; each path stands in `fields` for the field, so a batch's `map.set` of one key conflicts with others' change of that key only. Where the kit's schema says how held objects are named (`pathName`, a layer's property tree), an edit inside them also gives `named`, the place in the words of the kit's commands (`{ field: "props.children.2.children.7.value.v", named: "transform/opacity.value.v" }`). An object without a tool id that an object with one holds (through a list or tree, or a ref the schema marks `owns`: a paragraph in a shape's text body) is told as an edit of the nearest such holder, `field` being the path from it (`body.paragraphs.0.text`): created `{ field: "body.paragraphs.2", before: null, after: { text: "New" } }`, deleted the other way round, moved `{ field: "body.paragraphs", before: "body.paragraphs.1", after: "body.paragraphs.0" }` |
| `revision` | the document's revision after the call (see [What others changed](#what-others-changed)); the same after a call that changed nothing; left out for a kit without an object model |
| `changesUnavailable` | why `changes` is `null`: the kit has no object model, the document was replaced (reloaded) while the call ran, or the file is open in an editor that does not report it (one that lists the Kit UI capability `changes` does, from its KDM state). Never an empty change set in its place |
| `diagnostics` | `{ new, resolved }`: the kit's check before the first step and after the last, matched by `code` and `target` |

A failed call answers none of them, except a run whose save happened and whose read after it
failed (`saved: true`): `changes: null` with `changesUnavailable`. Arguments: `changes`, one of three words
(`"summary"` by default: at most 50 objects across the lists and 8,000 bytes in all, about 2,000 for one
object, `truncated` counting what each list left out and, of the objects listed, the `edits`, `fields` and
long `values` left out; a created object by its naming values; `"all"` lifts both and gives every value;
`"none"` leaves `changes` out) and `check` (`true` by default; `false` skips both checks). On
the mock kit a debug build's run took 1.4 ms bare, 5.4 ms with the change set and 5.8 ms with the
checks too.

A shift of many objects is stated once (`footprint`): when at least 4 objects one after another
in one list had one numeric field changed by the same amount and nothing else changed in them (a
ripple edit moving every later clip), their entries are replaced by `{ parent, field, from, count,
shift: { field, by } }` (`from` and `count` index the list as it is after the call; `by` is a
number, or a string for whole numbers kept as strings, a video kit's ticks). A list's own entry
that says no more than that the list changed (`{ id: "V1", fields: ["clips"], edits: [] }`) is
left out when the footprint or the created, deleted or moved objects of that list say it.
At least 4 objects whose every change is the same shifts and that are in no such run (scattered
through a list, or in none the change set names: 200 nodes of a scene moved by one offset) are one
entry by their ids, `{ ids: [...], edits: [{ field: "location.2", by: 1 }] }`. An object's change
may say what it carries with it that is no stored change, `carries: { count, what }` (a parent's
move: `{ count: 200, what: "world location" }`), as its kit answers it (`model.carried`), and
`gone: true` when its kit says the change left it in the object model but no longer shown on its
own (a paragraph merged into the one before it keeps its record).
Inside one object, at least 4 edits of one leaf of the items of a held list shifted by one amount
(200 keyframes moved half a second: `keys.0.time`, `keys.1.time`, …) are one edit `{ field:
"keys.*.time", named?, count, shift: { by } }`, and `fields` names that pattern. The indexes a
list's created, deleted or moved objects shifted are stated once too, `{ parent, field, from,
count, shift: { index } }` in `footprint` for each run of at least 4 items kept whose index moved
by one amount (the bottom layer of 200 moved to the top: `{ from: 1, count: 199, shift: { index:
1 } }`), unless a footprint of a field already states that list. In `others`, an object others
created is told as in `changes`: by its id, type, `at` and only the values of its naming fields
(`name`, `title`, `label`, `text`, `caption`, `kind`) and `position` fields; `changes: "all"`
tells every value.
`changes: "all"` lists every object and no footprint.
A tool id on an `integer` field without prefix (a clip `9`) is a number in `changes`,
`others`, `conflicts`, `_query`'s objects and a batch's `loaded`, as the kit's commands take it;
`on`, `_query`'s `objects` and a batch's `target` take `9` or `"9"`. A position's parent takes the
form of its type.

### What others changed

Several agents, and people editing the file, may work on one document at once. Every answer of
`<prefix>_inspect`, `_query`, `_run` and `_batch` on a file the headless kit edits (or a headless
draft) carries `revision`, a short token (`qxa7`) naming the document's state it describes. The
server keeps each document's journal: every accepted write, by the agent that made it, and every
change found in the file (by `outside`, compared object by object with what the server had read,
by the ids the tools use). A file open in an editor that lists the Kit UI capability `changes`
has a journal too, of the editor's document: before every call the server reads the editor's
KDM state version, and what changed since the version it was up to that no agent call made (each
write moves it past its own change) is someone else's, an entry by `person` when the editor
reported the change as the person's, else by `other`, with its change set. Its revisions are the
editor's own: a `basis` from the headless kit's answers is unknown there, and the other way
round, with one exception: when the editor opened the file after the headless kit's latest
answer (a host's live window opens it for the agent's first edit), and nothing changed in between
(the headless kit and the editor hold no unsaved edit, the file is as the headless kit left it, and
the editor journal has seen no change), that answer's `revision` stands for the beginning of the
editor's journal. Every tool on a document's contents takes `basis`, the `revision` of
the last answer the agent was given:

| Member | Meaning |
| --- | --- |
| `others` | what others changed since `basis`, merged into one change set as `changes` reads (capped at 50 objects, `truncated` counting what each list left out; when it lists fewer than changed, parts created, deleted or moved come first, then the objects the pending call names, then the rest, so a slide another program duplicated is always named), with `by` (the other agents' names, `outside`, and in the open editor `person` or `other`), `unnamed` (changes made in the file to objects no tool id names, counted by type and list: `{ "Media": { "changed": 1 } }`; the root's own fields and derived values are named by its object id instead when the kit keeps it on every read), `renumbered` (one line naming the ids another program renumbered in the file) and `unknown: true` when part of it cannot be told object by object; left out when nothing |
| `conflicts` | on a refused write: `[{ id?, reason, now? }]`, `reason` `deleted`, `relocated`, `changed` or `unknown`; `now` where the object is now (`{ parent, field, index }` and its `position` fields, one named like those three in `now.fields`; or a part as `{ "slide": n }`) |
| `interface` | (`_inspect`) the protocol, the kit and its version, `khp/1 kit.slide@1.4.0`; `serverInfo.version` is the kit's |

A write with `basis` is checked before anything runs against its premises: its targets (the ids
in each step's `on` and in the parameter a command declares as its `targets`, the objects a batch
operation names, and the declared targets of a batch's `command` operations), every object any
other parameter names, the part a step addresses (`at.part`, the run's `target`), and the fields
a batch replaces (`set`, `text.set`). An object a parameter names: in a step's or a batch
`command` operation's other parameters, a `set` operation's `value` and a `create` operation's
`fields`, each string that is a parameter's whole value, an item of a list, or a member of an
object or of a list's objects (one level deep, nothing deeper), and each whole number there when
the parameter names objects (`"x-khp-role": "object"`, or an index spelling: an integer tool id,
`from: 5`; a count or an element index is no id), counts as a target, on any field,
when the WHOLE string names an object of the document as it was at `basis` (one others' changes
name and did not create, or one the document has now, by tool id or object id). So a shape given
as `id` to a command that declares `ids`, or as a connector's `from` and `to`, is checked as a
declared target is; free text that names no object is nothing, and a part of a string never
counts (a text that is exactly an object's id does). It is refused as a whole with `error.code` `conflict` (`retryable`), `others`, `conflicts` and the
`revision` to pass next, when others since `basis`:

- deleted a target, or a part named by its id, or changed a target so that it is no longer shown
  on its own (its change marked `gone`: a paragraph merged into another) (`deleted`);
- moved a target or an object holding it, created, deleted or moved objects before it in its list
  so that its index changed, or changed which part a part number (`{"slide": 3}`) names
  (`relocated`). Indexes are followed through every entry since `basis`, the agent's own included.
  A part's noun names the type whose tool id carries it (`slide` the type with prefix `slide:`),
  and the parts are the root's list of that type; a kit's declared nouns (`agent.parts`, `page`
  and `slide` included) address parts by id only, and when no type's tool id carries the noun as a
  prefix the part's type is the one named as the noun (`sheet` → `Sheet`), its id as listed. A part
  addressed by number conflicts by its tool id (`slide:271`), `now` giving its number now;
- moved a target in time, order or space: changed a field the kit's schema marks `position` (a
  clip's `start`), or a path inside one (`location.0`, one coordinate of a json position), which is
  a move, not a change of content (`relocated`, `now` with those fields' values now; a position
  field named `parent`, `field` or `index` is in `now.fields`, apart from the list place). A
  command declared position-independent (`x-khp-position: independent`, a clip's opacity) is not
  refused when its target only moved, its index shifted or a holder moved: the write runs, and
  `others` says the target moved;
- changed what a step names by a place (`relocated`): a step that gives a parameter the command
  marks `x-khp-role: place` (a track, a time; also beside its `targets` parameter, where a placed
  clip lands), a value in the command's index spelling in any parameter (`"#3"`, `parent: "#2"`),
  a time parameter (also beside `on` or its `targets` parameter: a source by id written at a
  time; a step's `at.time` is refused), or, with no `on` and no `targets` parameter, the
  current time, names whatever is there (the kit's `context.under` says what: nothing, for a time
  that selects no object). Its premise is that the objects under the place now (Kit
  Process Protocol `context.under`) are those that were there at `basis`. For a place in time the kit
  gives as a span over its items' time fields (`within.time`), the guard replays which items
  covered it after each change since `basis` from the times the change sets carry (a changed
  `start`'s value before, a deleted item's times, kept by the journal and never shown): refused
  exactly when others put an item under the place or took one from it, and a change next to the
  place (a neighbour trimmed, a clip inserted after it) does not refuse. A place in the index
  spelling is followed through every change since `basis`: the object it named must be at that
  index still (when others moved it, the conflict names that object with `now`, where it is,
  besides the one `"#3"` names now). An index among a tree's children (a layer of a group) is followed alike, through inserts, deletes and moves below it and across groups;
  when the guard cannot read the list an index counts in, the write is refused (`unknown`). A
  command that counts its index from the other end (`x-khp-index-order: "reversed"`, a stack
  shown top-first) is followed from that end, and a conflict of a place by index says where the
  object is now in the command's spelling (`now.spelled`, `"#2"`). For a window the kit gives by indexes alone, an object under
  the place now that others created or moved, or one at or next to the window at `basis` that
  others deleted or moved, refuses it. For a place no window can declare (a world point, which
  depends on geometry, the hierarchy and visibility), the kit answers `covers` and the guard asks it
  (`context.covered`) whether each object others moved, reparented, hid, deleted or
  created since `basis` was under the place then, from the values the change sets carry: refused
  when an object under the place now was put there by others, or one that was there is not (the
  conflict names it with `now`, where it went, and `place.under`, what is there now); a move,
  delete or reparent elsewhere does not refuse. The objects under the place are targets too, as if named by
  id: their content and positions are premises, every field and every position unless the kit
  states fewer (below). Each conflict names the object, `now` where it is (index and `position`
  fields), and `place`, the place as the step named it with `under`, what it names now, so a retry
  can name the object by id. A kit that cannot say what a place names (no `context.under`) has such
  a write refused after any create, delete, move or position change by others (`place.unknown`). A
  step with no time of its own that reads `time` after an earlier step of the same run (which may
  have moved it) is refused after any change by others (`place.unknown`), unless the kit says its
  time names nothing. A place parameter is no object a step mentions. A whole number in the
  `targets` parameter of a command that declares `x-khp-index-numbers` is a place counted from 1
  when it names no object at `basis` or now, else an id. `on` takes ids only: an index spelling
  there is `invalid-params` when the command declares one;
- what a call needs, stated by the kit: the guard asks `context.under` for every step of
  a write with `basis`, and the kit may answer `premises`, `{ id, fields?, positions? }` for an
  object the call names (by id, by place, or one it reads that no parameter names, a sequence item
  holding the caption it edits). Where it gives `fields` (paths as receipts give them, positional
  or in the kit's words, `named`), only a change by others at, inside or holding one of them is
  `changed` (a held object with a tool id counts at its path under the object, `sequence.videoTracks.0.items.3`); a path may name a list item by a member instead of its index, `keys[time=2]` or
  `markers[id=7]`, which the guard follows through every save since `basis`: touched when
  an item matching it was changed or removed or an item now matching it did not before, not by
  index shifts of other items; where it gives `positions` (fields the schema marks `position`, and the list holding
  the object by its field, `clips` or `comp.layers`, for its index there), only a change of those
  is `relocated` (`[]`: the call does not depend on where the object is, as
  `x-khp-position: independent` says for every call of a command). An object the kit says nothing
  of keeps every field and every position. `fields` may name a derived value (`~topology`: a value the kit computes and never stores, which change sets tell beside the stored
  fields, `before` and `after` when small): a write by face index holds the mesh's topology, not
  the whole mesh, and applies after a vertex moved. A change set whose derived values the server
  could not read refuses such a premise for any change of the object;
- changed a field a batch replaces, or any field of a command's target but its `position` fields,
  since what a command writes is not known (`changed`). A change inside the target counts: an object without a tool id
  is reported under the nearest object holding it that has one, at a path (editing a shape's text
  is a change of the shape at `body.paragraphs.0.text`, which conflicts with a batch replacing
  `body` but not one replacing `color`), and a change of an object with a tool id the target holds
  (a text body with its own id) is a change of the target. Holding is the schema's ownership: list
  and tree fields, and refs declared `owns`; a shared object a plain ref points to is not held. A
  batch naming a held object by the object id a query answered is checked by following the paths
  others' changes give to it;
- changed the part itself, for a step that acts on its part: a step with no `on`, no `targets`
  parameter given, no place, and no parameter naming an object, that addresses a part (`at.part`,
  the run's `target`; a comp's marker, its settings, a slide's own properties) has that part as its
  target (`changed`, with the part's tool id). Only the part's own fields count, and changes held
  in it without a tool id of their own (a comp's `attrs` under its item); not its position, not
  its lists of objects (a layer added), not the objects with tool ids it holds (a layer's
  opacity). A step that names an object keeps its part as a premise of existence (and, by
  number, of position) only.

A step whose parameters the command's schema does not take (`additionalProperties: false`) is
refused as `invalid-params`, in the kit's words, before the guard: a misspelt parameter whose value
happens to name a changed object is never a `conflict`. A top-level parameter's value of a type its
schema does not allow (`type`, or a `oneOf`/`anyOf` of types; `null` counts as left out) is refused
the same way; nothing deeper is checked there (an array's items, an object's members, `enum`,
bounds), which stays the kit's to refuse when the step runs, after the guard.

Limits of the place premise: a place the kit gives as a window of indexes (no `within.time`) is
told approximately: an object next to the window that others deleted, moved, or moved in time
refuses the write though the place may name the same objects. A place in time is replayed exactly
only from change sets that carry the times. SDK editor receipts retain private
`$was` position values; custom change adapters must preserve them. When the
historical placement cannot be established, the kit must answer cannot-say and
the held comparison refuses `unknown`.
Times are compared as 64-bit floats: exact for tick counts below 2^53 (about ten hours at 254 016
000 000 ticks a second). For a kit that marks no `position` field, a place is followed by indexes
only: a change of an object's time that keeps its order is not seen.

The server reads the document for the guard as the agent (a batch with origin `{ kind: agent }`
and no operations, which makes no edit and no undo step), as a kit process requires.

#### A change made in the file

When the file changed since the agent's last call on it ended (another program saved it), the
next call has the kit read it again, once, and compares the document as the server last served
it with the document as read now. The first is read from the document the kit still holds,
before anything asks the kit to open the file (a kit may read a clean document again when it is
opened and its file changed), and only when the kit holds it at the object-model version the
server last served; otherwise (the kit read the file on its own, or was started again) the change
is `unknown`. The two reads are paired object by object, not compared by object id: a kit that
builds its KDM state from its file mints new object ids on every read, and only tool ids survive
(the pairing: [data model](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/data-model.md), "Two reads of one file compared"). So
`others` tells the colleague's edit as a receipt would (`shape:9/2` at `body.paragraphs.0.text`,
before and after), a picture whose shared media got a new id did not change, and changes of
objects no agent can name (layouts, masters, media) are counted by type in `unnamed`. A file
saved again unchanged (in another form: a package's parts reordered or stored) is no change:
nothing is reported or refused. Parts addressed by number are followed through the change as
through any other (a slide inserted before the one a step numbers is `relocated`, its deletion
`deleted`).

When another program renumbered objects (two shapes swapped their numbers, their content
unchanged), `others` says so in one line (`renumbered`) instead of telling each shape's text as
changed into the other's, and a write naming one of them is refused as `unknown` with its id,
saying to inspect again. The `revision` that refusal gives is the agent's own `basis`, not the
current one: a revision means "you have seen the document up to here", and a retry with a later
one would make the stale id current and write into the other shape. So a retry is refused again
until a read (`_inspect`, `_query`) gives the agent the ids as they are now.

A change of a shared object (media, a layout) never refuses a write to an object that points at
it: the write's target did not change, and a shared object is another object, as for any object
a write does not act on.

On the mock kit (a debug build, ten slides, thirty shapes with text, a table, two connectors,
median of 10, on a shared machine) a write with `basis` took 40 to 80 ms with no change made in
the file, 280 to 650 ms after an unrelated change (the two reads walk the document in a few
batched loads each, and one more load names the ids inside json values), and 190 to 240 ms when
refused; `others` for one text edit is about 230 bytes. On the presentation kit's 20-slide test
deck, 50 writes after 50 file changes took 170 to 260 ms each (median), none refused. The pairing is `O(N log N)` in the
objects of both reads. A document of any size is walked: on the mock kit, a deck of 2,100 slides
and 21,026 objects took 19 s per write after an unrelated change (debug build; each read of the
document about 4.4 s, the kit's read again 1.2 s, the comparison 2 s), the change told object by
object and no write on an untouched shape refused. Only the change set is kept afterwards.

#### What a kit must provide for outside changes to be compared precisely

- Tool ids (`toolId`) on the objects agents address (slides, shapes, notes): they pair the
  two reads by construction. The tool id's field may have any name, `id` included (loads answer
  every declared field in `fields`).
- `owns` on the refs and maps that hold parts of an object (a shape's text body, a table's cells):
  objects without tool ids pair by their place under a paired holder, and their changes are told
  at a path under it.
- Object ids kept in json values and map keys as whole strings or `:`-separated key segments (a
  connector's `look.kind.start`, a cell's `<row id>:<col id>`), never inside longer text.

Nothing else: no stable object ids across reads, no kit-side diff.

Changes by others to anything else never refuse: the write runs and its answer carries `others`.
An earlier write of the same connection after `basis` counts too, where it is known to have changed,
deleted or moved what the write acts on: a connection cannot tell which of the agents that share it
(a main agent and its sub-agents) made a call. The refusal says so, and `others` still lists only what
others changed. An agent that passes the latest `revision` is never refused for its own writes. When
several agents edit one file at a time, give each its own sheet, slide or page, pass `basis`, name
objects by id, and read again after a refusal. A `basis` the journal no longer covers (it keeps
256 entries and 20,000 objects of change sets per document by default,
`KitManager::with_journal_limits`; it drops the oldest entries first and never the newest, so the
revision handed out before the latest change is always covered, however large that change), or an
entry since that cannot be told object by object (a kit without an object model, a file changed
while the document had unsaved edits), is refused with `unknown`: inspect again. An agent's undo
(`edit.undo`, which the tools run in the agents' scope) is refused as `conflict` when the agents' last step is another
agent's, so an agent never takes back another's edit. A step that changed nothing is none to undo: `edit.undo` after it
in one run is refused as it is reached, and the run taken back. For a file in its open editor, which takes the steps of
a run together, the steps before an undo are taken to have changed nothing: give the undo in a call of its own.
`<prefix>_batch` takes no `edit.undo` or `edit.redo`.

Each MCP connection is its own agent: the client's `clientInfo.name` and a suffix drawn for the
connection (`claude-code-x3k9`), the author of its writes in the journal and the label of the
`origin` of its batches; the person stays the principal its edits are attributed to. A
server that does not tell connections apart (`mcp::handle_with`) is one agent, `agent-` and a
suffix drawn per process.

`--guard epoch` refuses any write with `basis` after anyone else's change (not after the connection's own); `--guard off` disables
staleness refusals, the one after a change made outside included, but still answers `others` and
`changedOutside`; raw batch declaration and model validation still apply. `--require-basis` refuses `_run` and `_batch` without `basis`
(`invalid-params`). A call without `basis` still gets the notice of an outside change: after the file changed outside,
the next read says so once (`changedOutside`) and the next `_run` or `_batch` is refused once
(`failed`, retryable, KHP A56; the error's output carries `changedOutside`, which tells this refusal
from any other); reads do not clear the refusal. Both are kept per
file, not per connection: the first agent to write after the change is the one refused. A host's
system call is told for itself, once, is not refused, and leaves both for the agents. Who never
called on the file, an agent or the host, is not told of a change made before its first call. On the mock kit a debug build's run took 5.8 ms without `basis`
and 7.0 ms with it (median of 20, another agent writing between runs); a `revision` is about 4
characters, a typical `others` of one changed object about 175.

### Receipts, replacements and declarations

Receipts and `others` expose public model changes. Private derived premises and
unproven derived comparisons stay in the guard's journal; unchanged derived
facts are omitted. Requests for all changes follow the same visibility rules.
An absent `before` or `after` member is distinct from a known JSON null value.

Commands that replace the document can complete through the `Exchange` and
the isolated planner. The `Exchange` loads the new document and discards its old
scratch KDM state. A receipt whose original version belongs to the replaced
document may report `changesUnavailable`; it never claims nothing changed.
Malformed replacement exports still fail with their reason.

An explicit `region: null` is passed to the kit's content callback as null;
omitting the required region remains invalid. Explicit declared `targets`
replace fallback selection reads. Other object parameters and per-call
premises retain the dependencies the kit declares, including newly created
objects it explicitly holds. Unnecessary selection or sibling holds require
the kit to narrow its declarations. See the
[call-context guide](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/call-context.md#selection-and-list-holds).

A clean outside file reload preserves resolving editor state. Kits reconcile
file differences into the existing session so agent undo still addresses the
agent's own history and retains outside edits. A deleted active target or a
kit unable to reconcile retained history refuses with `file-conflict`; the
previous session stays intact. Reobserve after resolving the conflict. Kits
adopt this through the [reread contract](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/call-context.md#session-continuity-on-reread).

Conditional command recipients can be guarded with the existing coverage
callbacks. Kits declare the chosen parameter branch and reconstruct historical
subset or content matches, including recipients that no longer match now.
See [conditional recipients](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/call-context.md#conditional-recipients).

JSON resource conflicts distinguish `deleted` stable addresses from
`relocated` index occupants and renamed sources. Kits declare an immutable
member with `Premise.identities` for either selector or index paths. Outside
identity-paired tool ID renames report `relocated` and `now.id`. See the
[resource identity contract](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/call-context.md#json-resource-identity).
Literal premise paths can use JSON Pointer syntax, such as
`/data/flag[id=7]`, so map keys containing selector syntax remain literal.
Receipt edits may omit `before` or `after`; absence means the value was not
provided, while a present `null` is a known null value.
Kits may declare `{kind:"map",owns:true,of:"Cell"}` for maps of object IDs.
The SDK enforces the referenced type in both Rust and TypeScript and resolves
public IDs in `map.set`; omit `of` for untyped owning maps.
Successful closing commands return `closed:true` and end the run with
`saved:false` and no `document` view. No post-close state restoration,
receipt capture or preview runs. `notRun` counts any following steps; put close
last. Kits adopt this by returning `{closed:true}` after closing and declaring
only the premises close actually needs.

Command schemas and per-call premises describe the objects, fields, places,
editor state and external inputs a write reads. With a `basis`, the server
compares those dependencies against recorded changes and refuses a stale write
before executing it. Unavailable comparisons refuse `unknown`.

Kit authors should follow the [call-context guide](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/call-context.md)
for declarations, isolated batch planning, projected objects, callbacks and
history limits. [Environment tasks](env.md) use the same guarded calls for replay.

Example: [examples/agent-mcp](../../examples/agent-mcp) appends a section to a note, then has the
Note kit check it.

## Editors attached to a gateway

`kition mcp` runs the kits in its own process, so it cannot reach a kit editor someone has open:
its edits go to the file, and an editor finds out only by watching the file. `kition gateway`
([cli.md](cli.md#the-gateway)) holds a workspace's kits for everyone: editors attach to its Kit
AI bridge, and when `kition mcp` starts for a workspace a live gateway serves, it relays to it:

```text
$ kition mcp --workspace ~/notes --unified
kition mcp: workspace /Users/me/notes: relaying to the Kition gateway (pid 32783, http://127.0.0.1:51512); --no-relay serves in this process
```

Every message then goes to the gateway's `POST /api/v1/mcp/kits` with its token (read from its
lockfile), and the answers come back on stdout. A call on a file open in an editor attached to
the gateway runs in that editor, as a step in the editor's history (the agent's undo scope:
the agent's `edit.undo` takes it back there, the person's own undo leaves it),
and answers `live: true`; a call on any other file runs in the gateway's headless kit. Claude
Code, Codex, Cursor and DeepSeek Harness need nothing else: their `kition mcp` relays on its own.

The gateway's editor page ([gateway-page.md](gateway-page.md)) is such an editor: it answers the
bridge's `kit/documents` with the kit's capabilities (`context`, `changes`, `model`, ...), so the
gateway plans a run's call context, follows the editor's KDM state (`version`, `changes {since}`)
for receipts and the revision chain, and guards premises (`premise`) as on the headless path.

- Each relaying `kition mcp` is its own connection to the gateway (the `Kition-Mcp-Connection`
  header, 16 to 128 letters, digits, `-` or `_`): its request ids and cancellations are its own,
  and it is its own agent, named from the client's `clientInfo.name`, the same one after the
  gateway restarts. Any other client of `POST /api/v1/mcp/kits` may name its connection the same
  way ([cli.md](cli.md#the-gateway) lists the headers).
- The host's own writes (a mail sync, an import) are not an agent's: with the host's token, a
  message may ask for `origin: "system"`, and its runs are the app's changes, in no undo history,
  their steps written as an agent's are
  ([hosts.md](hosts.md#a-desktop-app-on-the-gateway)). A relaying `kition mcp` never can.
- `--drafts`, `--guard` and `--require-basis` go with each message. The kits, the sandbox, the
  limits and the kit store are the gateway's: `--kit`, `--kits-dir` and the others apply only when
  `kition mcp` serves in its own process, as it says on stderr. A gateway with or without
  `--unified` serves only a `kition mcp` with the same tool names, and a gateway of another kition
  version or gateway protocol (its lockfile's `version`, `protocol`) none: such a `kition mcp`
  serves in its own process and says so (a system kition beside a plugin's own, an upgrade half
  done), so its calls are never read by a server whose tools differ from the ones its client got.
- When the gateway stops, the next message it never got runs in `kition mcp`'s own process, which
  tells its kits the client's `initialize` again and serves from then on. A call the gateway may
  have run when its connection broke is not run again: it answers a tool error saying so.
- When a gateway starts for the workspace later, `kition mcp` hands over to it before the next
  request (when none of its own is running): it saves and stops its kits and relays.
- Progress notifications and `notifications/tools/list_changed` do not come through the relay.
- `--no-relay` never relays.

## Drafts

With `draft: true` on a call (or every call, with `--drafts`), the agent's edits go to its
**draft** of the file and the file stays as it is. The draft lives in the file's document data,
`.kition/data/<fileId>/drafts/` (`draft.json`: `path`, `kit`, `mode`, `state`, `baseSha256`,
`dataRead`, `dataGeneration`, `listsComments`, times), so it survives the server; `<prefix>_inspect`, `_query`, and `_check` with `draft: true` read it.
Each answer about the draft says its state under `draft`, `{ state, version }`: `state` is `open`
or `ready`, and `version` names the content, another one after every change of it and the same one
while it stays (ready, reopen, a read, a stopped and restarted kit). `<prefix>_inspect` with
`draft: true` reads it and changes nothing, so a program tells whether a draft is the one it saw.
The agent asks for review with `<prefix>_draft_ready`, which answers the same two members, as
`<prefix>_draft_reopen` does. It never merges: merge and discard are
not tools. On a server that keeps drafts this way (`kition mcp`, `kition gateway`) the draft is
headless even when the file is open in an editor attached to the gateway: the editor keeps the
person's document, shows a banner while a draft exists, and opens the person's review (a draft in
the editor's page would go with its tab). Every bridge window hears `kit/draftsChanged {path}` when
a draft is forked, edited, made ready or taken back, merged or discarded.

Only a kit whose `kit.json` declares `agent.drafts` keeps drafts and offers
`<prefix>_draft_ready` and `<prefix>_draft_reopen`. A call that asks another kit for a
draft (`draft: true`) is refused with `unsupported`. Under `--drafts`, the server's choice not to
edit files directly holds for every kit: an edit (`<prefix>_run`, `<prefix>_batch`) of a kit
without `agent.drafts` is refused with `unsupported` and changes nothing, unless the call says
`draft: false`, which edits the file itself; reads, exports and new files are not edits and run.
The server's instructions name those kits. So no edit is left in a draft that no tool can hand to
the person and `drafts list` does not show, and no file is edited against the server's mode
without the call saying so. `@kition/sdk/embed`'s agent port answers the same in a page whose kit
keeps no drafts.

The person, or your page's server for them, reviews and merges with `kition mcp drafts`
(`kition mcp drafts list --workspace <folder>`, `kition mcp drafts merge <path> --workspace
<folder>`, ...) or `workspaceDrafts` in `@kition/sdk/script/node`:

```ts
import { workspaceDrafts } from '@kition/sdk/script/node'

const drafts = workspaceDrafts({ server: 'kition', serverArgs: ['mcp'], workspace })
// with kits outside the store: { server: 'kition', serverArgs: ['mcp'], workspace, kitsDir: '<folder>' }
const [draft] = await drafts.list() // { path, state: 'ready', version, stale, mode, … }
const comparison = await drafts.compare(draft.path, { previews: true }) // { diff, summary, previews }
await drafts.merge(draft.path) // the person approved: the draft becomes the file
```

| Command | Answers |
| --- | --- |
| `drafts list` | `{ drafts: [{ path, kit, mode, state, version, baseSha256, dataRead, created, updated, stale, changed, versions }] }`; a draft's `path` is the one its file id is bound to now |
| `drafts compare <path> [--previews]` | `{ path, kit, mode, state, version, stale, changed, versions, diff, summary: { base, draft }, previews? }`; `diff` is `{ created, changed, moved, deleted, texts, truncated?, renumbered? }`, using the receipt vocabulary and ids for any declared object model; otherwise `null` with `diffUnavailable` |
| `drafts merge <path> [--overwrite [--file-version <sha256> --data-version <version>]]` | `{ path, merged, sha256, versions, warnings?, draftKept? }`; a draft of the KDM state keeps its comments part beside the file as a save does, over the data the fork read; when it could not (or the fork did not read the data, or the draft could not be removed), the file is merged, the draft is kept (`draftKept: true`) and `warnings` says why. `versions` is `{ file, data }` as the merge left them: a comparison of a kept draft with those versions holds only the merge's own changes. Refused as `stale` when the file or its comments changed since the draft forked, and as `unsaved` while the file's headless document holds unsaved edits or data not kept |
| `drafts discard <path>` | `{ path, discarded }`; `discarded: false` with `warnings` when the draft could not be removed |

Compare keeps at most 50 objects, 50 entries per nested list, and 80 Unicode characters per
value, with `diff.truncated` counting omissions and `{ excerpt, length }` for long values.
File copies export and pair their states. See [the comparison shape and limits](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/implementations.md#manifests-and-headless-drafts).

What changed since the fork is said for the file and its document data apart: `changed` lists
`file`, `data` or both, `stale` is true when it lists any, and `versions` is `{ file, data }`, the
file's SHA-256 (`null` when the file does not read) and the data's version, read from the file id's
manifest alone (`none` for nothing stored, `null` when the manifest does not read).
`dataRead` in `draft.json` says what the fork read of the data: `read` (at `dataGeneration`),
`none` (nothing was stored) or `unknown` (it did not read, the kit could not bring it in, or the
draft is a copy of the file); a fork that did not read the data never writes comments over it, with
or without overwrite. `--overwrite` alone replaces only a changed file; changed comments are
replaced only when the overwrite names the `versions` compare answered (`--file-version`,
`--data-version`, `null` for data that did not read), and the merge is refused as `stale` again when
either moved since. After a merge that kept its draft, merging again is a plain merge, which is
refused as `stale` (the file is the merged one now); the person then merges with overwrite, naming
the versions of a comparison that read.

A refusal prints `{ "error": { code, message, data? } }` and exits with status 1 (`not-found`,
`stale` with `changed` and `versions` in `data`, `unsaved`, `invalid`, `not_installed` when the kit's
program is not there, or a tool's error code). A
file's KDM state is rebuilt each time a kit opens the file, so a draft merges onto the version it
forked from: the merge writes the draft as the file when the file is unchanged since (and only when
it is still the file the check read). Kition's own agent keeps drafts in the person's open editor
instead.

## Encrypted files

A call on a file that opens only with a password answers `password-required`, and
`password-incorrect` when the password the server has does not open it. No call takes a password, so
none is in a conversation, a call's log or a receipt. The person puts it in the environment variable
`KITION_DOCUMENT_PASSWORD` of the server that runs the kits (`kition mcp`, or `kition gateway` when it
serves the workspace) and starts it again, or opens the file in an editor attached to the gateway and
types it there. Do not write it into an `mcpServers` file: that file stays on the disk, and may be shared.
Give it when the server starts: where the app replaces `${NAME}` in that file with a variable of its own
environment, write `"env": { "KITION_DOCUMENT_PASSWORD": "${KITION_DOCUMENT_PASSWORD}" }`; elsewhere let
the server's `command` be a script that reads the password from the system's keychain or a secret store
into the variable and then starts `kition mcp`.

The kits read and save the file as any other, encrypted as it was. Nothing that holds its content is
kept beside it in `.kition/`, so it has no version history and a call with `draft: true` is refused as
`unsupported`: the agent edits the file itself. A draft takes no password either: set it in the file. What
was kept while the file opened without one (its comments and history, the file as it was before the first
save, a draft) stays as it is until the person deletes it.

## Open embed (`agentPort`)

When the person has the file open in your page (`@kition/sdk/embed`), your agent can work in that
editor instead of on the file: `editor.agentPort()` serves the same tools over MCP, and your page
and server relay the messages ([embed.md](embed.md), `relayAgentPort`, `createAgentRelay`). There:

- edits go to the agent's **draft** unless the page allows live edits; finish with
  `<prefix>_draft_ready` and the person merges or discards it in the page;
- `path` is the open document's name; only the tools the kit's editor supports are listed
  (`<prefix>_query`/`_batch` with an object model, `_check` with checks, the draft tools with drafts);
- the answers and error codes are those of `kition mcp`.

Without a relay, the agent works headless on the file as above, and the page reloads when the
file's version changes. [examples/agent-mcp/live.mjs](../../examples/agent-mcp/live.mjs) drafts in
an open note through the example page.

## Kits outside the store

A product that ships its own kits, or pins them, names them instead of the kit store's:

```sh
kition mcp --workspace <folder> --kits-dir <folder>   # one folder per kit, holding its kit.json
kition mcp --workspace <folder> --kit <path>          # one kit executable (repeatable)
```

With `--kits-dir` or `--kit`, the store is not used and no kit is installed
([cli.md](cli.md#your-agent)). `--kits-dir` names a folder with one folder per kit holding its
`kit.json`; the server finds each kit's executable beside it, through
`KITION_KIT_<KIT>_BINARY`, or on the PATH, and says on standard error which kit it found no
executable for (`--list-kits` gives the same reason). The `drafts` commands take the same options
(`kition mcp drafts list --workspace <folder> --kits-dir <folder>`). When a `kition gateway` serves
the workspace, `kition mcp` relays to it and the kits are the gateway's
([above](#editors-attached-to-a-gateway)); `--no-relay` keeps them in its own process. In an
`mcpServers` file, the command is `kition` and the arguments are
`["mcp", "--workspace", "<folder>", "--kits-dir", "<folder>"]`.

Kition kit platform: [agent tools](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/agent.md): tools, object-model tools, error
codes, resources, verification, and DeepSeek Harness.
