---
layer: contract
summary: The CM rules every kit shares: common commands, file output, comments, shell habits, words, icons and keys, document properties.
read-when: You add or change a command, export, comment action, shortcut or shell habit that every kit must have the same way.
deeper: ../kits/ui.md
---

# `KitCommon 1.0`: what is the same in every kit

For kit authors, and for anyone who writes one program or learns one habit
for all kits. A kit has commands and an editor of its own; this set is the
part that is not its own: the commands every kit answers with the same id
and parameters, and the places, names, order, controls and messages of the
actions every editor has. A person who knows how to export or comment in one
kit knows it in all of them; a script that exports or reads comments from one
kit runs unchanged on another.

The key words MUST, MUST NOT, SHOULD, SHOULD NOT, and MAY are to be read as
described in RFC 2119.

| | |
| --- | --- |
| Status | **Draft.** The rules are set, and the shared components (`@kition/tessera/ui`), their wiring (`@kition/sdk/editor`), the checker (`tools/check-common.mjs`) and the shared editor test (`@kition/sdk/dev-host/common-smoke`) exist; the kits are being brought to it. A kit conforms once it declares the set (CM1) and passes the checks of section 9 |
| Kit side | The commands of section 3; the editor rules CM-F, CM-C, CM-S, CM-T; stored document properties CM-P1, CM-P2 (section 10) |
| Host side | CM-H1 to CM-H4 |
| Components | `ExportDialog`, `CommentsPanel`, `CommentThread`, `CommentMarker`, `ZoomControl`, `FindBar`, `PropertiesDialog` in `@kition/tessera/ui`; `useExport`, `useComments`, `fileMenu`, `clipboardItems`, `useFind`, `useProperties` and the editor frame in `@kition/sdk/editor` |
| Related | [`KitFiles`](files.md) (how bytes reach a file), [`KitModel`](model.md) M23 (where comment threads are stored), [`KitPointer`](pointer.md) (pointer tools), [kit editors](../kits/ui.md) |

## 1. Why

Each kit is an editor for one kind of file, and each could choose its own
menu for "export", its own dialog, its own command id and its own message.
Then a person relearns the same action per kit, an integrator writes one
adapter per kit, and an agent reads sixteen command lists to do one thing.

`KitCommon` fixes five things for every action two or more kits share: where
it is, what it is called, in what order it appears, which control shows it,
and how its result is reported. What differs between kits is data only: which
formats a kit exports, which options a format has, what a comment can be
anchored to.

Two principles follow.

- **One component per action.** An action of this set is drawn by one
  component of `@kition/tessera/ui`. The component knows no host and no
  engine: it takes data and callbacks, so it is usable without the SDK.
  `@kition/sdk/editor` connects it to the kit's commands, the host and the
  notices. A kit supplies data.
- **The editor is a form over the command.** Every content option a person can set in
  one of these dialogs is a parameter of the command, with the same name.
  What the editor does on "Export" is one call of `file.export`; a headless
  call with the same parameters produces the same bytes.

## 2. Declaring the set

- **CM1** A kit that conforms declares `"common": "1.0"` in its manifest
  (`kit.json`).
- **CM2** A rule that cannot apply to a kit is listed under
  `"commonExempt"` with its reason, one entry per rule or rule group:

```json
"common": "1.0",
"commonExempt": [
  { "rule": "CM-F", "reason": "The kit has no export format" },
  { "rule": "CM-S7", "reason": "No text content to search" }
]
```

  A rule is not skipped silently: a rule that is neither met nor listed fails
  the check. CM-T5 to CM-T8 are warnings for now (section 7). CM-C2a cannot
  be listed, and `CM-C` does not cover it: what an agent may do with other
  people's comments is the same in every kit.
- **CM3** A kit MUST NOT provide an action of this set through another
  command id, another component, or a second entry that behaves differently.
  No aliases of the ids replaced by this set are kept.

## 3. Common commands

A kit that has the function MUST answer the id with these parameter names and
MUST NOT answer another id for the same function. "Who" says which kits have
the function.

| Id | Does | Parameters | Who |
| --- | --- | --- | --- |
| `file.inspect` | Reads the structure of the whole file | | All |
| `file.render` | Renders a picture for an agent | `target`, `scale`, `maxSize` | All |
| `file.export` | Writes the file's content in another format (section 4) | `format`, `path`, `pages`, `ids`, `perObject`, `scale` or `dpi`, `quality`, `background`, format parameters | Kits with `exports` |
| `file.saveCopy` | Writes a copy in the kit's own format; the open document stays where it is | `path` | Kits that offer it |
| `file.print` | Prints | `pages`, `copies` | Kits with pages |
| `file.properties` | Reads the file's facts (size, pages, counts) and reads or sets its metadata | `set` | All |
| `file.import` | Brings another file's content into this one | `path`; MAY take the format's own parameters (`format`, `base64` for bytes given inline) | Kits that offer it |
| `comment.list` | Lists threads with their comments and anchors; the editor shows its comments button when the engine has it | `resolved`, `author`, one filter by the kit's own kind of place (CM-C2a) | Kits with comments |
| `comment.add` | Starts a thread at `anchor` | `anchor` and `body` (both required), `mentions`; the host's own person also `name`, `author` and `created` (CM-C5) | Kits with comments |
| `comment.reply` | Adds a comment to a thread | `id` (the thread), `body`, `mentions`; the host's own person also `name`, `author` and `created` | Kits with comments |
| `comment.edit` | Changes a comment's text and mentions | `id` (the comment), `body`, `mentions`; the host's own person also `author`, who acts | Kits with comments |
| `comment.resolve` | Resolves or reopens a thread | `id` (the thread), `resolved` (default `true`) | Kits with comments |
| `comment.move` | Gives a thread another anchor | `id` (the thread), `anchor`; the host's own person also `author`, who acts | Kits with comments |
| `comment.delete` | Deletes one comment (`id` a comment), or a whole thread (`id` a thread) | `id`; the host's own person also `author`, who acts | Kits with comments |
| `comment.goto`, `comment.next`, `comment.previous` | Shows a thread's anchor and selects the thread | `id` | Kits with comments |
| `view.comments` | Shows or hides the comments panel. The editor frame holds the panel and toggles it; an engine MAY have the command, and then answers it for agents | `value` | Kits with comments (MAY) |
| `view.zoomIn`, `view.zoomOut`, `view.zoomToFit`, `view.zoomToActual`, `view.zoom` | Zoom | `view.zoom`: `zoom`, a ratio (1 = 100%; the zoom control shows a person the percentage) | Kits with a zoomable view |
| `edit.find`, `edit.replace` | Find and replace in text | `text`, `replacement`, `matchCase`, `wholeWord`, `all`; `edit.find` also `backward` (the previous match); `edit.replace` also `stay` (keep the changed match selected, CM-S7) | Kits with text |
| `edit.undo`, `edit.redo`, `edit.cut`, `edit.copy`, `edit.paste`, `edit.delete`, `edit.duplicate`, `edit.selectAll`, `edit.deselectAll` | Editing | | All that edit |

### 3.1 Results and conventions

What the common commands answer and how they say what applies, so a kit's engine works with the
shared editor without reading its source:

- **A parameter's formats** (CM-F3): a sentence `Formats: png, jpg.` in the parameter's
  description, at its start or after another sentence; without one the parameter applies to every
  format.
- **`format` decided by the path** (CM-F2): a `format` that is not required says in its
  description "Without it the path's extension decides."
- **`file.export` without `path`** answers the file: its bytes in base64 under the field
  `agent.export.data` of the manifest names (or `data`), with `name` or `extension`; several files
  as the engine's outputs (`outputs`, taken with `takeOutput`, [`KitFiles`](files.md) E16).
- **A long export** (CM-F5, CM-F13) answers `{ "job": <id> }` instead; the engine module then has
  `exportStep(job, ms)`, which works for at most `ms` milliseconds and answers `{ finished,
  progress?, phrase?, result?, error? }` (`progress` from 0 to 1; `result` what a short export
  answers), and `exportCancel(job)`, which stops it; both are listed in the manifest's `extras`. A
  call with `path` finishes before it answers.
- **`file.print` without `path`** answers the pages as PDF bytes, as `file.export` answers a file;
  the editor hands them to the host's print (CM-F15).
- **`file.properties` without parameters** answers `{ facts, metadata }`: `facts` a list of
  `{ key?, label, value }` (or an object of them by key). The editor labels a fact it knows by
  its `key`, else by its English `label` (`name`, `title`, `pages`, `words`, `characters`,
  `lines`, `paragraphs`, `size` or `bytes`, `created`, `modified`, `objects` or `elements`,
  `layers`, `slides`, `sheets`, `author`, `units`) with the shared strings, in the person's
  language; another fact shows the kit's label, else the engine's; `metadata` an object of strings a person may change;
  with `set` (an object of the changed metadata) it changes them. It is a read unless a call
  gives `set`: whether a call edits is decided per call from its parameters (the read-only rules'
  `editingParameters`, in the editor and its engine worker), so it runs in a read-only document
  without `set`, and the command's `mutates` flag says only that it can edit. A headless host
  decides the same way.
- **`comment.list`** answers `{ threads: [{ id, anchor, resolved, orphaned?, comments: [{ id,
  author, name?, body, created?, mentions? }] }] }`; `orphaned: true` marks a thread whose place is
  gone (CM-C4). A kit may add to a thread where it is now (its page's number, a cell's address).
  What the other comment commands answer is in CM-C2a.
- **`edit.find` and `edit.replace`** answer `{ count, current }`: how many matches, and the one
  shown now, from 1.

## 4. File output (CM-F)

### 4.1 The command

- **CM-F1** A kit that declares `exports` in its manifest MUST have exactly
  one export command, `file.export`. It MUST NOT have `file.exportPdf`,
  `file.exportImage`, `file.exportBytes`, or any other command whose function
  is `file.export` with a fixed format, scope or destination. What such a
  command did becomes a parameter. A command that makes a different product
  of the kit, with its own meaning and settings, is not such a copy: a render
  queue, a frame exported into the project, a slice or assets export with
  settings of its own, a package with links and fonts. It keeps its own id
  and dialog, and the manifest lists it under `commonOwn` with its reason
  (`{ "command": "file.exportFrame", "reason": "..." }`); an id that only
  fixes a format or a scope of `file.export` is a copy even when listed.
- **CM-F2** `file.export` takes these parameters. A kit adds the parameters
  its formats need; a parameter shared by two kits has one name in both.

| Parameter | Type | Meaning |
| --- | --- | --- |
| `format` | string, required unless `path` decides | An extension listed in the manifest's `exports`. When `path` is given and its extension names one of the kit's formats, `format` MAY be left out and the extension decides; the parameter's description then says "Without it the path's extension decides." |
| `path` | string | Where to write. Absent: the bytes are returned to the caller (the editor passes them to the host; a headless caller receives them) |
| `pages` | string | A range such as `1-3,5` over the kit's pages, slides, sheets or artboards. Absent: all, for a format that holds several pages; a single-picture format writes the current page |
| `ids` | string[] | Only these objects |
| `perObject` | boolean | One file per object of `ids` |
| `scale` | number | Raster scale; `1` is the document's own size |
| `dpi` | number | Raster resolution, for kits whose documents have a physical size; a kit takes `scale` or `dpi`, and the two describe the same value |
| `quality` | integer 1–100 | Lossy formats; the same range in every kit |
| `background` | color, or `"transparent"` | Raster and vector pictures |

- **CM-F3** Each parameter's description names the formats it applies to,
  in a sentence of its own: `Formats: png, jpg.` (the word `Formats:` at the
  start of the description or of a sentence in it, then extensions of
  `exports`, separated by commas). A parameter without one applies to every
  format. The editor shows a field only for the formats it names. On a format change the dialog keeps valid choices, applies the kit's
  valid format defaults and clears the rest. The editor sends only the parameters the chosen
  format takes, including those supplied by the scope. A
  parameter that does not apply to the chosen `format` is refused, not
  ignored.
- **CM-F4** The manifest's `exports` is the one list of formats: the formats
  the editor offers, the values `format` accepts, and `exports` are equal. An
  entry names no command (the manifest's K5): every format is written by
  `file.export`, and `agent.export.command`, when present, is `file.export`.
  `exports` may list an edit format of the kit (K5): the dialog offers it like
  any other, and the export writes a new file that is not the open document
  (it may leave out the editing data); Save and Save As write the document.
- **CM-F5** An export that can take longer than a second reports progress
  (a fraction and a phrase for the current step) and stops when cancelled,
  through the same notification and the same cancel in every kit.
- **CM-F6** `file.saveCopy` and `file.print` are the only ids for those
  functions (not `file.saveACopy`; no kit-prefixed id).

### 4.2 The editor

- **CM-F7** The editor's export interface is `ExportDialog`, opened by
  `file.export` without parameters. Every content option it shows is a parameter of
  `file.export`; pressing Export calls `file.export` once per file with the
  shown values. The kit MUST NOT export from another dialog, panel, menu of
  formats, or one-press button with fixed values.
- **CM-F8** The dialog's rows are, from the top: format; scope (the whole
  file, the current page, the selection, a range: those the kit has, named
  with the kit's own nouns; a scope MAY apply to some formats only, such as
  the whole file only for a format that holds several pages); the chosen format's options; destination with an editable file name. A
  preview with the result's pixel size and byte size is on the left when the
  kit supplies one. The buttons are Cancel, then Export.
- **CM-F9** The dialog has one entry, File ▸ Export (CM-S1): with several
  formats, a row per format opens the dialog on that format and More Export
  Options… opens it on the last values; with one format, the row "Export…".
  The shortcut is Mod+Shift+E. The top bar has no export button, and a kit
  does not place export buttons of its own.
- **CM-F10** The dialog keeps the person's last values per kit and offers
  them next time. A number over the limit its option has now comes to that
  limit, also while the dialog is open: what the dialog shows is what it exports.
- **CM-F11** The destination is the document's folder unless the person
  chooses another through the host picker (CM-H1). Choose… asks for a file for a single
  output and a folder for several. The kit declares multi-file scopes and sequences from the
  current export options. The frame also recognizes `perObject`. Every output goes in the
  picked folder. The dialog suggests the document
  stem or the kit's suggested stem. The extension follows the format. The edited name goes
  to the host as the requested destination. Several outputs retain their individual suffixes
  and extensions after the edited stem. A name picked for a single file takes precedence.
- **CM-F12** A finished export shows one notice, "Exported {name}" (or
  "Exported {count} files"), with the action "Show" when the host can reveal
  the file. A failed export shows "Export failed: {reason}" and leaves the
  dialog open with its values. Export results are not reported in a status
  bar or inline.
  For one file, the notice uses the name the host actually wrote.
  What the kit's answer says the file does not hold (`warnings`, [agent set](agent.md) A30) is in
  the notice too.
  When the person chose a folder, the notice names the folder and Show reveals it.
  For a fallback `host/write`, success requires the host to return the path it wrote.
  An empty or missing path gives the shared reason “The host did not write {path}.”
  Here `{path}` is the requested destination.
- **CM-F13** While an export runs, the dialog shows its progress and, for a
  command that can be cancelled, a Stop button. After the person stops it, the
  dialog stays with its values and a notice says the export stopped and wrote
  no file; it is neither silent nor an error.
- **CM-F14** Raster scale is shown as `1×`, `2×`, `3×` and a custom value;
  a kit whose documents have a physical size also shows the resolution in
  ppi, linked to the same value.
- **CM-F15** A kit with pages has "Print…" in the File menu, Mod+P, which
  runs `file.print` through the host ([`KitFiles`](files.md)). The row is
  absent when the host cannot print.

## 5. Comments (CM-C)

A comment thread is a discussion attached to a place in the content: an
author, a time, a text, replies, and whether it is resolved.

### 5.1 Model and commands

- **CM-C1** Threads are the `CommentThread` and `Comment` of
  [`KitModel`](model.md) M23, kept beside the content, never in it. A kit
  whose file format has comments of its own converts between that format and
  M23 when it opens and saves; its commands and its editor know M23 only.
- **CM-C2** The commands are those of section 3, in the namespace `comment`.
  A kit MUST NOT use `note`, `annotation` or `review` for comment threads,
  and MUST NOT have a second set of comment commands. Commands that create a
  kind of markup only one kit has (a page archive's highlight, ink and stamp
  tools) keep ids of their own in `comment`; the threads they create answer
  the common commands.
- **CM-C2a** `comment.list`, `add`, `reply`, `edit`, `resolve`, `move` and `delete` have one form for
  an agent in every kit, parameters and answers: [section 11](#11-one-form-of-the-comment-commands-cm-c2a).
- **CM-C2b** The kit locates the anchor. A kit whose editor positions the canvas can list
  `navigation_commands()` and pass its full `comment.list` answer to `navigate`. The editor
  reveals the returned `{ id, anchor }`. Next and Previous cycle through open threads with
  live anchors, starting at either end without an id. They answer `{}` when none remain.
  Go to accepts a resolved thread too. Agents use `comment.list` to read the same anchors.
- **CM-C3** An anchor is one structure in every kit and in the host:

| Field | Type | Meaning |
| --- | --- | --- |
| `ids` | string[] | The objects the thread is on |
| `field` | string | The field of the object, when the anchor is inside one |
| `range` | `{ start, end }` | A range of text or cells in that field |
| `point` | `{ x, y }` | A point, in document units, relative to the object or the page |
| `page` | string | The page, slide, sheet or artboard |
| `quote` | string | The anchored text (the comments part holds its first 500 UTF-16 code units), for showing the thread when the anchor is gone |
| `label` | string | A short name of the place ("B4", "Slide 3") |
| `area` | `{ x, y, width, height }` | A rectangle the thread is about (a selection's bounds), in the units of `point`, relative to the same object or page |
| `time` | integer (`kdm.Tick`) | A time the thread is about, on the composition's or sequence's time |
| `node` | integer | A node of the kit's own tree, by its number, when no object of the KDM state stands for it |

`area`, `time` and `node` are for the kits that have such a place (an image's selection, a
frame of a timeline, a design's layer); every kit reads them back as it wrote them. An agent writes
and reads `time` in seconds, as every time.

- **CM-C4** A thread whose anchor no longer exists is kept and listed with
  its `quote` and `label`, and `orphaned: true`; it is not deleted with the content.
- **CM-C5** The author of a comment is the identity the host gives (CM-H3): the caller's
  principal, and the time is when it is written (`SOURCE_DATE_EPOCH` when the host sets it). Only
  the host's own person gives `author`, `name` and `created`; an agent's and a host step's are
  refused whatever the value, their own name and `null` too (Kition's agent tools close the three
  for every kit), and an agent's comment carries its own name.
  An agent and the person it acts for are two authors. The origin of an agent's change names the
  person (A11); a comment it writes has the author `agent:<id>`, `<id>` the person's id without a
  `person:` before it: `agent:u_42` for the agent of `u_42`, `agent:local` for that of
  `person:local`. An agent named itself (`agent:helper`) writes as that, one whose host names
  nobody as `agent`. `kition_kit::comments::author_of` says so for every kit; no kit writes, edits or
  deletes an agent's comment under the bare principal of its origin.
  A kit has no author name of its own and no preference for one: a comment
  written by a call that names no author (an agent's, a script's) takes the
  host's identity when the call carries one, and otherwise an empty name,
  never a default of the kit's ("<Kit> User").
- **CM-C6** A kit that writes a file format with threaded comments writes
  replies as replies.
- **CM-C12** One permission rule, by the person's role (the host's
  permission: `edit`; `comment`, a commenter, `document.readOnly` with
  `document.comments.canComment`; `view`), in every kit and every host:

  | Action | `edit` | `comment` | `view` |
  | --- | --- | --- | --- |
  | Write a comment, reply | yes | yes | no |
  | Change a comment's text (`comment.edit`) | their own | their own | no |
  | Delete a comment | any | their own | no |
  | Delete a thread | any | only when every comment in it is theirs | no |
  | Move a thread (`comment.move`) | any | only when every comment in it is theirs | no |
  | Resolve, reopen | yes | yes | no |

  The shared commands (`kition_kit::comments::write`) apply it with the
  caller's `Role` (`Caller::with_role`; a kit session's
  `KitSession::comment_caller`, whose role the editor sets with
  `setCommentRole` when the document opens; `edit` by default, as for a
  headless session, which the host opens only for one who may edit). A
  refusal for someone else's comment is `invalid-params: … only its author …`,
  and every write of one who may only view is `read-only`. The editor's
  panel shows only what the rule allows (Edit on their own comments, Delete
  on any for `edit`, on their own for `comment`). An agent's role is bounded
  by the role of the person it acts for: it never may do more. A host may
  allow it less: the embed's agent port writes only in `edit` mode, and in
  `comment` and `view` it reads and every write is `read-only`
  ([`KitEmbed`](embed.md) EM32). There is no per-kit or per-host switch; a host
  that wants a stricter rule (only authors delete) gives the person a
  narrower role.

  "Their own" is by the comment's author. An author that is a principal id
  (not empty, and not the comment's display name) is matched by id. An author
  that is only a name, as a file that keeps names and no user ids gives it
  (Office comments by others, a file opened without its KDM state: the author
  is empty, equals the comment's `name`, or the comment has no `name`), is
  matched by that name (`name`, else `author`): the person's own when it is
  their display name, `document.comments.name` (or their id itself). Two
  people with the same display name both own such a comment; a person whose
  host gives no name owns none. That is for a person: an agent is matched by
  id alone, whatever it is called, its person's name too. The panel (`@kition/kit-editor`
  `commentRights`) and the shared commands (`kition_kit::comments::is_own`,
  the caller's `name`: `Caller::with_person_name`, set by the editor with the
  kit module member `setCommentName(name)`, `KitSession::set_comment_name`,
  `CommentMembers::set_comment_name`) apply the same test.
- **CM-C13** `comment.add`, `comment.reply` and `comment.edit` take the
  people the text mentions, `mentions` (`kdm.CommentMentions`:
  `{ person, name, start, length }`, `start` and `length` in UTF-16 code
  units of `body`), and refuse (`invalid-params`) mentions outside the body,
  inside a character, overlapping, or not covering `@` followed by `name`
  (letter case aside). An edit replaces the comment's mentions (none when it
  gives none). Every kit keeps them: its `Comment` type declares the field
  `mentions` (`kition_kdm::comment::COMMENT_MENTIONS_FIELD_JSON`), and
  `comment.list` and the comments part give them back. `person` is the
  host's user id: a kit writes only the name into a file format (`@Name`,
  the format's own mention markup without ids); the comments part keeps the
  ids, and a mirror part gives them back on opening.

#### Experimental: an anchor named by its quoted text

Experimental: the member names and the rules below may change, without an
alias, until this form graduates. It is not part of CM-C3's structure: its
extra members are never stored, and the contract tests do not require it.

A kit with text (it gives its text in document order to
`kition_kit::comments::quote`, or through `Anchors::segments`) lets
`comment.add` and `comment.move` take an anchor that names its place by the
text alone: `{ quote, prefix?, suffix?, occurrence?, ids?, field?, page? }`
with no `range`. The SDK resolves it to the anchor a person's selection makes
(`ids`, `field`, `range`, `quote`, `page`) before the kit checks and stores
it; `prefix`, `suffix` and `occurrence` are read only to find the place.

- `ids`, `field` and `page` keep the search to the text they name; without
  them the whole document is searched. A match lies inside one run of text
  (a paragraph, a cell, a shape's text).
- `quote` matches exactly, character for character (Unicode scalar values,
  as `range` counts them). `prefix` is the text right before the match and
  `suffix` the text right after it; white space at their ends does not
  count, a run of white space compares as one space, and they may reach into
  the neighbouring text, whose boundary counts as white space.
- One match: that place. Several: `occurrence` (from 1, in document order,
  counted among the matches that also fit `prefix` and `suffix`) picks one;
  one beyond the count is refused with the count (`invalid-value`). Without
  `occurrence` the call is refused (`invalid-value`) with the candidates,
  never a guess: at most 10, each with its `occurrence`, the object's `id`,
  its `page` and about 30 characters `before` and `after` it, and the
  total.
- No match: refused (`not-found`). Where the quote occurs once white space,
  full-width forms of ASCII and curly quote marks are set aside, the refusal
  gives the document's own text there, to quote instead; it is not used by
  itself.
- An empty `quote`, one longer than 1,000 characters, a `prefix` or `suffix`
  longer than 200, an `occurrence` that is not a whole number from 1, and
  `prefix`, `suffix` or `occurrence` without `quote` or beside `range` are
  `invalid-params`. A kit without text refuses the form with the forms it
  takes; an anchor that names its place by `ids` and has none of `prefix`,
  `suffix` and `occurrence` is that kit's own anchor, whose `quote` is the
  stored words of its place (CM-C3, a table's cell), and the kit checks it.
- The parameter descriptions of `prefix`, `suffix` and `occurrence` begin
  with "Experimental:".

### 5.2 The editor

- **CM-C7** A person starts a thread on the selection from three places: the
  context menu's "New Comment", the Insert menu (and, in a ribbon, Insert and
  Review), and Mod+Alt+M. A canvas editor also has a comment tool (key C)
  that starts a thread where the person clicks.
  A kit whose host owns the composer can pass `commentOptions.onNew`. The frame
  reads `selectionAnchor()` on each New Comment action and passes the anchor to
  the callback. Dismissing the host composer is quiet.
- **CM-C8** Anchors are marked by `CommentMarker`, in the variant of the
  anchor's kind, not of the kit: a round pin with the author's initial (a
  count when several share a place) for points and objects; a tint with a
  flag at its start for text ranges; a corner triangle for cells. Resolved
  threads are not marked unless the person shows them. Markup that the file
  format draws itself keeps its own appearance.
- **CM-C9** Pressing a marker opens the thread (`CommentThread`) beside it
  and scrolls the panel to it. A thread shows each comment's author and time,
  its text, the replies and an input; its actions are reply, edit and delete
  (the person's own comments), resolve and reopen. In the comment box Enter
  breaks the line and Mod+Enter sends, as does its Send button; Escape
  closes.
- **CM-C10** The list of threads is `CommentsPanel`, on the right, with the
  title "Comments" and the count; a filter (open, resolved, all); previous
  and next; and, when empty, one sentence and a "New Comment" button. The
  editor frame's comments button in the top bar toggles it (`view.comments`)
  and shows the number of open threads.
- **CM-C11** Mentions, reactions, unread marks and other people's threads
  appear only when the host supplies the people of the document. Without
  them the components show none of these. With them, `@` typed at the start
  of a comment field or after a space lists the people whose name holds what
  follows it, narrowing as the person types; Up and Down choose, Enter, Tab
  or a click writes `@Name ` in its place, and Escape closes the list and
  keeps the text.

## 6. Shell habits (CM-S)

- **CM-S1** Every editor has a File menu (in Classic too it opens as a menu,
  not a ribbon), ordered as in the table. A row the kit or the
  host does not have is absent; rows of the kit's own go only in their group.

| Group | Rows | From |
| --- | --- | --- |
| Status | Where the document is kept and whether it is saved ("Saved to {folder}", or "All changes saved" for a document at the top of its workspace; "Unsaved changes"; "Saving…") | the frame |
| New | New (a submenu of New Document and New from Template… when there are both), Open… | host services `file.new`, `file.open`; `file.newFromTemplate` |
| Out | Save a Copy…, Import…, Place…, Export ▸ (one row per format, then More Export Options…; a single format is one row "Export…"), Print… | `file.saveCopy`, `file.import`, `file.place`, `file.export`, `file.print` |
| The file | Share…, Rename…, Move to…, Show in Finder (Show in File Explorer off a Mac), Version History, Delete | host services `share.open`, `file.rename`, `file.move`, `file.reveal`, `file.history`, `file.delete` |
| The kit's own | For example a render queue, a package command, line endings | the kit's ids |
| About the file | Properties… | `file.properties` |

  Every row has an icon; Delete is drawn in the danger color. A host shows a
  row of the file group only for what it really has: Kition Desktop has no
  sharing and no version history, Kition One has both. Save and Save As
  belong to the host and are never rows; the top bar shows the save state
  (CM-S11).

- **CM-S2** Zoom is `ZoomControl` at the right end of the status bar: zoom
  out, a slider, zoom in, and the percentage, which opens a menu (Fit, Fit
  Width where it applies, Actual Size, presets) and accepts a typed value.
  A kit with no page to fit can omit Fit and its key with `zoomControl.fit: false`.
  Mod+0 fits, Mod+= and Mod+- zoom; Actual Size has no key (the menu, and
  `view.zoomToActual`). A view inside the
  editor that zooms on its own (a monitor, a preview) MAY have a control of
  its own.
- **CM-S3** Every editor has the status bar of the editor frame.
- **CM-S4** A context menu starts with Cut, Copy, Paste and Delete, in this
  order, before any other row, when the clicked thing can be cut or copied.
  A row runs the common command (`edit.cut`, ...) or the editor's own
  clipboard (a canvas that copies by itself, a page's selected text); either
  way it is the same row in the same place. `clipboardItems()` of
  `@kition/sdk/editor` draws the rows.
- **CM-S5** Dialogs are the `Dialog` of `@kition/tessera/ui`. Buttons are
  right-aligned, Cancel before the primary button, which is last. A row that
  opens a dialog ends in "…".
- **CM-S6** An action that undo restores is not confirmed. An action that
  undo cannot restore is confirmed with `useConfirm`; the confirming button
  names the action ("Apply Redactions"), not "OK".
- **CM-S7** Find is `FindBar`: a bar at the top right of the content, with a
  row for Replace that opens on demand. The Replace row is present when the
  kit has `edit.replace`; a kit that only finds conforms without it. Mod+F
  finds, also from a text field of the editor, with the selected text as the
  query when there is one, and the query selected; Mod+Alt+F replaces
  (Ctrl+H also, off macOS); Enter, Mod+G and F3 go to the next match,
  Shift+Enter, Shift+Mod+G and Shift+F3 to the previous (the last two also
  while the bar is closed and a query is kept); ArrowUp and ArrowDown in the
  field go through the past queries, kept per kit; Escape closes the bar,
  from the bar and from the content. Opening it again with no selected text
  shows, by the kit's choice, the last query selected (the default) or an
  empty field (the last query then first in the history). Clearing the query
  or closing the bar clears the match highlight, including one the kit draws
  through `findOptions.onMatch`. Replace changes the current match and goes
  on to the next; a kit that wants each change reviewed asks for "replace and
  stay": Replace changes the current match and keeps it selected, and Enter
  goes on (`edit.replace` takes `stay: true` for it). A kit may make its named
  objects (frames, layers, pages, clips) searchable in the same bar: with
  `edit.find` the bar offers Text and Names; without it, it finds names only.
  Names are matched with Match Case and Whole Word, counted, shown one at a
  time, and renamed by Replace when the kit can rename them. The keys follow
  CM-T4.
- **CM-S8** Mod+Shift+P opens the command palette of the editor frame. Mod+comma
  is the host's (its own preferences); a kit's preferences have no shared
  key. The list of keyboard shortcuts is in the frame's More menu (a kit's
  own Help row may open it too). When the kit keeps the palette key, its menu can open the
  palette with `useFramePalette()?.show()`. The list of shortcuts is generated from the bindings that hold
  in the kit now: no command the kit or the host hides or denies. It has a
  search field: every word typed is found in a row's name, its group or its
  keys (`cmd+b`), and a search that finds nothing says so.
- **CM-S9** Panels a person navigates with (pages, outline, layers, project)
  are on the left; properties and comments are on the right. A kit whose
  field keeps such a panel on the right (the outliner of a 3D scene, the
  layer list of a drawing) MAY keep it there, and lists CM-S9 in
  `commonExempt` with that reason.
- **CM-S10** "Properties…" opens `PropertiesDialog`: the facts of the file
  and the metadata a person may change, from `file.properties`.
- **CM-S11** The top bar is one quiet tool surface on the document's own
  surface (white), so a host's active tab above it runs into it. After the
  menus or tabs, its right end holds, in order: the kit's actions (Comments),
  the host's buttons, the save state, Ask Agent (when the host has an agent),
  and More. Every control there is 28 px. The save state is "Saved" or
  "Saving…" in quiet text; while there are unsaved changes, Save shows in its
  place. Undo and Redo are not in the top bar: they are in the Edit menu, on
  their keys, and the first group of Classic's ribbon; a frame of menus alone (no
  ribbon, such as a File menu only) keeps them first in the bar's right end. The display mode is
  chosen in More, above Keyboard Shortcuts and Customize.

## 7. Words, icons and keys (CM-T)

- **CM-T1** These actions have one label, one icon of `@kition/tessera/icons`
  and one shortcut in every kit. Kits translate the labels with the shared
  strings of `@kition/sdk/editor`, not their own.

| Action | Label | Icon | Shortcut |
| --- | --- | --- | --- |
| `file.export` | Export… | `file-output` | Mod+Shift+E |
| `file.saveCopy` | Save a Copy… | `copy` | |
| `file.print` | Print… | `printer` | Mod+P |
| `file.properties` | Properties… | `info` | |
| `comment.add` | New Comment | `message-square-plus` | Mod+Alt+M |
| `view.comments` | Comments | `message-square` | |
| `edit.find` | Find… | `search` | Mod+F |
| `edit.replace` | Replace… | `replace` | Mod+Alt+F |

- **CM-T4** The keys of CM-T1, CM-S2, CM-S7 and CM-S8 are defaults. When the
  kit binds the same key on the platform the editor runs on (Mod is Cmd on a
  Mac and Ctrl elsewhere), through a command, a menu row of its own, or its
  editor's own code (declared in the manifest's `ui.keys`, with `platform`
  for a key of one platform only), the kit keeps the key and the shared
  action has no key in that kit; its menu row, its button and
  the list of shortcuts still reach it, and the list shows it without a key.
  The editor decides this from the kit's command list at run time; no
  `commonExempt` entry is needed. A command whose id is the shared action
  itself (`edit.find` on Mod+F) is no clash. `check-common` reports such keys
  as information, and the shared editor test does not press them.
  For the command palette, the engine shortcut or `ui.keys` declares who owns
  Mod+Shift+P. The kit declares its other entry in editor code. CM-T4 looks in
  production `web/src` for the use of `show` on `useFramePalette()` or its
  returned controller, including a callback forwarded by ref, or for a rendered
  `CommandPalette` imported from `@kition/sdk/editor`. A menu label or an
  unused import alone leaves the palette reported as unreachable. A kit's editor
  test can exercise the row itself.
- **CM-T2** "Export" means writing another format. "Save As" means the same
  format in another place and belongs to the host. "Save a Copy" writes the
  kit's own format and leaves the document where it is. An editor does not
  use "Download", "Output" or "Save" for an export, in any language.
- **CM-T3** A thread is a "comment" in every kit. "Note" and "annotation"
  are not used for comment threads.
- **CM-T5** The title of a command that a menu shows is in Title Case: every
  word starts with a capital, except an article, a conjunction or a preposition
  inside the title, which may stay small ("Bring to Front", "Paste without
  Formatting"), and it does not end in a period. A command that no menu shows is not held to this.
- **CM-T6** An ellipsis is the one character "…", never three periods. CM-S5
  says which rows have one.
- **CM-T7** These actions have one name in every kit, whatever the kit's field
  calls them (not "Clear" for Delete, nor "Select None" for Deselect All). As
  CM-T5, it holds for a command that a menu shows; one that no menu shows may
  say what it acts on ("Duplicate Layers").

| Action | Name |
| --- | --- |
| `edit.undo` | Undo |
| `edit.redo` | Redo |
| `edit.cut` | Cut |
| `edit.copy` | Copy |
| `edit.paste` | Paste |
| `edit.delete` | Delete |
| `edit.duplicate` | Duplicate |
| `edit.selectAll` | Select All |
| `edit.deselectAll` | Deselect All |
| `arrange.bringToFront` | Bring to Front |
| `arrange.bringForward` | Bring Forward |
| `arrange.sendBackward` | Send Backward |
| `arrange.sendToBack` | Send to Back |
| `arrange.group` | Group |
| `arrange.ungroup` | Ungroup |

- **CM-T8** These terms have one Chinese (`zh-CN`) translation in every kit. A
  word that means something else in a kit (a cut between two slides, a group in
  a hierarchy) is not the term.

| Term | `zh-CN` |
| --- | --- |
| Undo | 撤销 |
| Redo | 重做 |
| Duplicate | 创建副本 |
| Select All | 全选 |
| Deselect All | 取消选择 |
| Bring to Front | 置于顶层 |
| Bring Forward | 上移一层 |
| Send Backward | 下移一层 |
| Send to Back | 置于底层 |
| Flip Horizontal | 水平翻转 |
| Flip Vertical | 垂直翻转 |
| Bold | 加粗 |
| Italic | 倾斜 |
| Underline | 下划线 |
| Strikethrough | 删除线 |
| Font Size | 字号 |
| Align Left | 左对齐 |
| Align Right | 右对齐 |
| Link | 链接 |
| Quality | 质量 |
| Actual Size | 实际大小 |
| No matches | 没有匹配项 |
| Horizontal scroll | 横向滚动 |
| Vertical scroll | 纵向滚动 |

  `tools/check-common.mjs` reports CM-T5 to CM-T8 as warnings while the kits are
  brought to them; they will fail a kit that declares the set after that.

## 8. The host

- **CM-H1** The export dialog offers "Choose…" when the host serves the
  KitFiles picker. It uses save mode for one file and folder mode for several.
- **CM-H2** A host that can show a written file advertises `files-reveal`.
  The “Show” action of CM-F12 sends `files/reveal` with the committed file
  handle, the folder handle used to create the committed output, or the path a successful
  `host/write` export returned to that frame. The host selects the target and answers
  `{ revealed: true }`, or `{ revealed: false }` if it is gone.
- **CM-H3** A host gives the person's identity and display name for comments.
  A single-user host gives the name the person set, not a placeholder.
- **CM-H4** A host that prints serves `KitFiles` printing; without it the
  editors show no Print row.

## 9. Conformance

A kit conforms to `KitCommon 1.0` when:

1. Its manifest declares the set (CM1, CM2).
2. `tools/check-common.mjs` of the Kition SDK passes on it: the ids and
   parameter names of section 3 for the functions the kit has; the comment
   commands of an agent's catalogue in the one form of CM-C2a; none of the
   replaced ids; `exports`, the accepted formats and the offered formats
   equal (CM-F4); no export dialog, comments panel, zoom control or find bar
   of the kit's own in its editor source (CM3). Its warnings name the titles,
   names and translations that are not yet those of CM-T5 to CM-T8, and the
   context menus of a kit that has clipboard commands and draws none with
   `clipboardItems()` (CM-S4). CM-S9 is not checked.
3. The shared editor test of `@kition/sdk/editor` passes on the kit's sample
   document: the entries, rows, order, buttons, notices and keys of CM-F,
   CM-C and CM-S. For a kit with exports, it types a file name and checks the host's request.
4. For each format, `file.export` called headless with the dialog's values
   writes the bytes the editor wrote.
5. For a kit with comments, `kition_headless::comments_ready::check` passes in
   the kit's own tests (CM-C2a). `check-common.mjs` looks for the call in the
   kit's Rust sources: whose words a command changes, and what a save keeps,
   no catalogue says.

## 10. Document properties (CM-P)

- **CM-P1** A kit whose documents have properties (a title, an author)
  stores them in one `json` register of its root object named `properties`,
  with these members, all optional, all strings unless noted, in this order:
  `title`, `subject`, `author`, `keywords`, `description`, `category`,
  `company`, `lastModifiedBy`, `created` and `modified` (ISO 8601 UTC),
  `revision` (a whole number), and `custom` (an object of name to value,
  where a value is a string, a number, a boolean, or `{"date": "<ISO 8601
  UTC>"}`). An empty string, a `revision` of 0 and an empty `custom` are left
  out (`KitModel` M28(d)). A kit maps its file format's properties onto these
  and back. What a format types more finely than these values (OOXML's
  `filetime` beside `lpwstr`, a custom property that is a vector or a blob)
  and a property the format has and this list lacks are the kit's own
  members, kept beside `properties` and named in its format page.

  ```json
  {"title":"Q3 review","author":"Ada","description":"Draft","lastModifiedBy":"Grace","created":"2026-12-01T09:00:00Z","modified":"2026-12-05T10:30:00Z","revision":3,"custom":{"Approved":true,"Budget":1250.5,"Client":"Acme","Due":{"date":"2026-12-15T00:00:00Z"}}}
  ```

  `kition_office_core::stored::DocProps` (with `PropValue`) is this type for
  the Office kits; a schema names it `office.DocProps` (`KitModel` M31).
- **CM-P2** `file.inspect` answers the same object under `properties`. The
  `metadata` of `file.properties` (section 3) uses the same member names for
  the text members a person may change.

## 11. One form of the comment commands (CM-C2a)

The seven commands have one form for an agent (Kition's tools, a script, a page that runs commands
for a person) in every kit:

| Command | Parameters | Answers |
| --- | --- | --- |
| `comment.list` | `resolved`, `author`, at most one filter by place | `{ threads: [...] }` |
| `comment.add` | `anchor`, `body`, `mentions` | `{ id }`, the thread's |
| `comment.reply` | `id` (a thread), `body`, `mentions` | `{ id }`, the new comment's |
| `comment.edit` | `id` (a comment), `body`, `mentions` | `{}` |
| `comment.resolve` | `id` (a thread), `resolved` | `{}` |
| `comment.move` | `id` (a thread), `anchor` | `{}` |
| `comment.delete` | `id` (a thread or a comment) | `{}` |

- `anchor`, `body` and `id` are required; the others may be left out. A thread's id is
  `thread:<identity>` and a comment's `comment:<identity>` (the object's id in the KDM state), in
  `comment.list`, in every parameter and in every answer.
- `comment.add` and `comment.move` name their place in `anchor`. Without one (left out, `null` or
  `{}`) they are refused, and the refusal says the forms the kit takes. The selection is never used:
  it is the person's, who may change it while the agent works.
- Where a place holds one thread only (a cell of a format that keeps one), a second `comment.add`
  there is refused (`invalid-params`), and the refusal gives the thread's id and `comment.reply`.
  The words do not go into the thread that is there: its author has not been asked.
- `comment.delete` with a comment's id deletes that comment alone, the thread's first one too: the
  other comments stay. A thread goes with its last comment, or whole by its own id.
- `comment.list`'s `resolved` keeps the threads that are resolved (`true`) or open (`false`), and
  `author` those with a comment by that principal. The filter by place is of the kit's own kind of
  place: `page`, `sequence`, `comp`, `space`.
- Every command says what it answers (its `outputSchema`), and answers nothing else: `{}` is an
  empty object, not `null` and not `{ ok: true }`.
- A parameter the table does not have is refused (`invalid-params`), and the refusal names the ones
  the command takes. There is no second way to write a call: no comment beside its thread's id, no
  cell or number for an `id`, no list of ids. `author`, `name` and `created` of a write are the host's
  own person's to give (section 3, CM-C5): from any other caller they are refused as a parameter the
  table does not have, whatever their value.
- A kit has a parameter more only for what no other kit has, and `COMMENT_OWN` in the SDK's
  `tools/comment-commands.mjs` lists it with the reason: the tracked change a Doc thread proposes
  (`suggest`), and, until markup has a command of its own, the look of a PDF's markup (its colours,
  opacity, line and icon). Where a markup is, or that it has no words, is no such parameter.

This is what an agent sees. A kit's editor may call its own engine in another form (its selection
for an `anchor`, a time in ticks): that is between the two, and no agent's call takes that way.

`kition_kit::comments` is the one implementation of the seven: a kit gives its anchor (`Anchors`:
the anchor parameter's schema, its notation, and the check of an anchor against the document) and
lists `commands(&anchors)` in its catalogue. `kition_kit::testing::check_comments` is their
contract as a test: each answer, the refusals, the rights of CM-C12, a save and an open, an undo, a
thread whose place is gone; and after every refusal that the document is as it was. A kit runs it as
its agent (`kition_headless::comments_ready::check`), whether it has the one implementation or not,
and gives it what only the kit knows: two places as an agent writes and reads them, how a person
selects them, and the commands that delete one of them. A page, a row or a cell that is deleted takes
no thread with it (CM-C4).

### 11.1 Departures today

What the packages of these kits do instead. `COMMENT_TODO` in the SDK's `tools/comment-commands.mjs`
lists the same kits: a kit leaves both when its package has the one form.

| Rule | Where | What it does instead |
| --- | --- | --- |
| CM-C2a | Board, CAD, HTML, Note, Scene | `comment.move` and `comment.delete` are kept for a person. |
| CM-C2a | Table, Vector | All seven commands are kept for a person. |
| CM-C2a | Photo | `comment.move` and `comment.delete` are kept for a person. `comment.add`, `comment.reply` and `comment.edit` take no `mentions` (CM-C13). The writes do not say what they answer. |
| CM-C2a | Design | `comment.move` and `comment.delete` are kept for a person, and deleting a thread's first comment deletes the thread. `comment.list` has four filters more (`frame`, `filter`, `sort`, `query`), lists the current page alone without `page`, and takes `author` as who asks. `comment.edit` takes a `name`. The writes do not say what they answer, and the empty answer is `{ "ok": true }`. |
| CM-C2a | Layout | `comment.move` and `comment.delete` are kept for a person. `comment.list` has no filter. `comment.edit` takes the thread as `id` beside `comment`. The writes answer `{ thread, comment }` and `{ thread, resolved }`, and do not say so. |
| CM-C2a | Film | `comment.move` and `comment.delete` are kept for a person. `comment.edit` takes the thread as `id` beside `comment`. The writes answer in forms of their own, and do not say so. A time is an anchor's `point.x`, not `time`. |
| CM-C2a | Motion | `comment.edit` and `comment.delete` take the thread as `id` beside `comment`. No parameter is marked required. The writes answer in forms of their own, and do not say so. |
| CM-C2a | Doc | `comment.list` answers a bare list. Without `anchor` or `id` a command takes the selection. `comment.edit` and `comment.delete` take the thread as `id` beside `comment`, and `comment.delete` an `all`; deleting a thread's first comment deletes the thread. The writes answer in forms of their own, and do not say so. |
| CM-C2a | Sheet | `comment.list` answers a bare list. A thread is named by its `cell` too, and `comment.delete` takes a `range`; without either a command takes the selection. Deleting a thread's first comment deletes the thread, and `comment.add` on a cell that has a thread answers in that thread. The writes do not say what they answer. |
| CM-C2a | Slide | `comment.list` answers a bare list. `comment.add` without `anchor` takes the selected shape, else the current slide. `comment.edit` and `comment.delete` take the thread as `id` beside `comment`, and `comment.delete` an `all`. The writes answer in forms of their own, and do not say so. |
| CM-C2a | PDF | `comment.add` and `comment.edit` make and restyle markup too, so `anchor` and `body` are not required. `comment.edit` and `comment.reply` take a `comment` beside the thread's `id`, and `comment.delete` a list of `ids`; deleting a thread's first comment deletes the thread. `comment.list` answers a `count` too, `comment.edit` and `comment.move` what they changed, `comment.delete` its steps. `comment.resolve` takes an `author` and a `name`. PDF stays here until markup has a command of its own. |
| CM-C5 | Every kit | An agent's comment has the bare id of its person as author when that id has no `person:` before it; Film, Layout and Motion write every id so, and Sheet the agent's name alone. |
| CM-C12 | Doc, Sheet, Slide | An agent may change the text of another author's comment. |
| CM-C12 | PDF | A step the page runs for a person (`editor.commands.run`) changes the comments of a file whose author has the person's name. |
| CM-C4 | Design, PDF, Sheet, Slide | A thread whose place is gone is not listed with `orphaned: true`. |
