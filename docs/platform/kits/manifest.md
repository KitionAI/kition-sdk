---
layer: contract
summary: The full kit.json of Kition's kits: product names, and rules K1 to K26 for engine, editor, headless, files, links and data model fields.
read-when: You add or change a field of a kit's kit.json, or change tools/check-manifest.mjs.
deeper: levels.md, engine.md
---

# Kit package and manifest

> **Kition kit platform, not KHP.** Platform requirements and implementation contracts.
> KHP's minimal manifest (`khp`, `id`, `name`, `version`, `formats`,
> `creates`, `exports`, `agent`, and `level`) is in KHP's `spec/manifest.md`;
> this page is the full `kit.json` of Kition's kits, which adds the engine,
> editor, headless, files, links, and data model fields. Where K1, K2, K4,
> K5, K16, and K17 differ, KHP 202612 has the protocol's form and this page
> Kition's. `khp` names only the KHP version (`202612`); the platform rules
> below key off the platform fields themselves (`engine.contract`, `model`,
> `ui`), never off `khp`. `tools/check-manifest.mjs` labels each failure
> `(KHP Kn)` or `(platform Kn)`.

How a kit is packaged and described. Integrators read a manifest to learn what a kit opens, creates, exports, and offers to agents; they never write one.

### Kition product names

Kition's maintained kits use one singular lowercase identity across their manifest,
repository, SDK, tools and editor package. All 16 Kition kits are published; the
publication allowlist is `published-kits.json`. Product naming rules live in
`tools/kit-naming.mjs` and do not constrain third-party KHP products.

The identity `name` derives `kit.name`, `kition-name`, `kition-name-kit`,
`kition_name_kit`, `kit-name`, the Agent prefix `name`, and the editor directory
`name-ui`. Display names are capitalized (PDF, CAD and HTML remain uppercase).
The create type is `name` and its base name is `Untitled name`, preserving uppercase
acronyms. A native extension is `.kname`; its MIME is
`application/vnd.kition.name+zip`, `+json` or `+sqlite3`, matching the actual container
(a zip package, a JSON document, or a SQLite 3 database).
Standard formats and MIME types retain their standard names. Note uses Markdown.

`KitDocument`, `file.check`, DOM `document`, word boundaries, and Office XML
names retain their technical meanings. Only product identities follow these rules. A
manifest carries no upstream fields: a kit derived from another project credits it
only in its repository's `NOTICE`. `tools/check-kit-naming.mjs` checks manifests, schemas, package metadata
and lock entries; `check-manifest.mjs` also checks the product fields. Kit packages
ship `kit.json` with a package-relative model schema path, and generated SDK modules
must come from the same package revision the host pins.

> Tool and schema paths (`tools/...`, `schemas/kit.schema.json`) are in the
> Kition SDK repository, which implements the conformance checks.

A kit is distributed as a **kit package**: a directory or archive with a
manifest named `kit.json` at its root, the engine's WebAssembly module, and
optional native executables. The manifest is validated by
`schemas/kit.schema.json`.

```json
{
  "khp": "202612",
  "level": "basic",
  "id": "example.video",
  "name": "Example Video",
  "version": "0.1.0",
  "license": "Apache-2.0",
  "engine": {
    "module": "example_video",
    "class": "VideoDocument",
    "contract": 1,
    "editorState": ["/playhead", "/selection", "/view"]
  },
  "formats": [
    { "id": "video", "extensions": ["examplevideo"], "mime": "application/vnd.example.video+json", "role": "edit" }
  ],
  "creates": [
    { "id": "video", "extension": "examplevideo", "baseName": "Untitled video", "size": { "width": 1920, "height": 1080 } }
  ],
  "exports": [
    { "extension": "mp4", "mime": "video/mp4" }
  ],
  "imports": [
    { "extensions": ["mp4", "mov", "webm", "wav", "mp3"], "action": "project-from-clip" }
  ],
  "capabilities": ["lent-files", "audio", "stepped-export"],
  "outline": { "command": "file.outline" },
  "extras": {
    "audio": { "params": ["startSeconds: f64", "frames: u32"], "returns": "Float32Array" },
    "exportStep": { "params": ["job: f64", "budgetMs: u32"], "returns": "string" }
  },
  "ui": {
    "mode": "embedded",
    "entry": "ui/index.html",
    "menus": ["File", "Edit", "Clip", "Sequence", "Markers", "Graphics and Titles", "View"],
    "layout": "timeline",
    "display": "menus"
  },
  "agent": {
    "tools": "commands",
    "prefix": "video",
    "drafts": true,
    "objectModel": false,
    "layout": false,
    "include": ["edit.*", "timeline.*", "sequence.*", "file.import", "file.exportMedia"],
    "exclude": ["file.open", "file.save*"]
  },
  "headless": { "executable": "example-video", "protocol": "kition-kit/1", "features": ["model.describe", "model.batch"] }
}
```

Requirements:

- **K1** `id` MUST be a reverse-domain-style identifier unique to the kit
  (`kit.<name>` is reserved for kits published by the protocol's maintainer).
- **K2** `khp` MUST name the KHP version the kit conforms to as a six-digit year and month (`YYYYMM`), currently `202612`
  (KHP K2). It says nothing about the platform: a kit on the Kit Data Model
  says so with engine contract 2 (K10). A manifest with a `standard` field is invalid. `level` is the KHP tier the kit claims (KHP K19), and
  `agent.drafts`, `agent.objectModel`, and `agent.layout` are KHP's (KHP
  K16); on the platform `agent.objectModel` is `true` exactly when
  `headless.features` has `model.describe` and `model.batch`. So is
  `agent.links` (KHP K21, at every tier): `true` when the kit's documents
  can link or embed other files by reference (wikilinks, embeds, cards,
  linked media and images, external references); such a kit reports their
  links in `<prefix>_inspect` (KHP A42) and ships
  `conformance/links-outside.<ext>`, named after the first extension of the
  format it edits. A kit whose documents link nothing omits it or says
  `false`. `tools/check-manifest.mjs` refuses a value that is not a boolean,
  and fails a kit that says `true` without the fixture beside `kit.json`.
  KHP's K21 is not this page's K21 (below); the labels `(KHP K21)` and
  `(platform K21)` tell them apart. A format's `role` is `edit` or `view`
  (read-only).
- **K3** `engine.contract` MUST be the engine contract version the module
  exports (`contractVersion()`, [engine contract](engine.md)).
- **K3a** A contract 2 module MUST have the session members beyond the change
  exchange that `export_kit_session!` writes: `mergeChanges`,
  `compareChanges`, `restoreState`, `changesSince`, `modelReply`, `modelBatch`
  and `modelDescribe` ([engine contract](engine.md)). Without them the module
  loads and its editor loses drafts, restore, receipts or the object model
  without an error. `mergeChanges` records a merged draft as one step of the
  person, also under the agent origin the editor passes, and answers that
  scope (`scope`, data model 6.6 D9): an engine with an undo history of its
  own records it there. `tools/check-manifest.mjs kit.json --module <engine dir>`
  checks them on the built engine; a kit runs it as a test script of `web/`,
  which kit CI runs after the engine build:
  `"test:contract": "node ../../kition-sdk/tools/check-manifest.mjs ../kit.json --module public/engine"`
  (`--module` names the folder the kit's `engine` script writes).
- **K4** Every extension in `formats` with role `edit` is a file the kit owns:
  the host routes it to the kit and the kit saves it in place.
- **K5** Every extension in `exports` is a file the kit writes as a new file
  only. An extension that is also an edit format (K4) may be listed: its
  export writes a new file in that format that is not the open document; it
  may leave out the editing data and need not reopen as the same document.
  Writing the document itself in its edit format stays with Save and Save As.
  An entry is `{ extension, mime? }`; the command that writes every
  format is `agent.export.command` (K21). `exports[].command` is not read by
  any host, tool, or the self-test, and should be omitted. A host MUST NOT let an export replace an existing file ([host contract](host.md)).
  Exports go through `files/create` ([`KitFiles 1.2`](../sets/files.md)), so
  `files.create` (K15) covers them.
- **K6** `extras` MUST list every method the module exports beyond the
  contract, with its parameters, so hosts and harnesses can reach them
  through `invoke` without guessing.
- **K7** `capabilities` declares optional behavior. Hosts MUST refuse a kit
  that requires a capability they do not provide.
- **K8** `ui.mode` is `embedded`: the kit draws its editor
  ([kit editors](ui.md)) and MUST name its UI entry in `ui.entry`, a path
  inside the package. There is no `host` mode: no
  host draws kit editors. The optional `ui.display` is the editor's
  default display mode (U5c).
- **K9** `headless.features` lists the optional [Kit Process Protocol](../reference/kit-process-protocol.md) features the
  headless executable serves, exactly as its `kit.initialize` answers them in
  `capabilities.features`, so a host knows them before it starts the
  executable. An executable that serves the object model (an engine contract 2 kit,
  [`KitObjectModel 1.0`](../sets/object-model.md), `model.describe` and `model.batch`) lists both.
- **K15** *(KitFiles 1.0; not yet implemented)* A kit that reads, creates,
  or replaces files other than its document ([`KitFiles 1.2`](../sets/files.md))
  lists the capability `files` and declares what it may ask for:

  ```json
  "files": { "read": ["pdf", "png", "jpg"], "create": ["pdf", "png", "jpg", "txt"], "folders": true, "print": true }
  ```

  `read` and `create` are extensions without the dot; `folders` (default
  `false`) allows folder grants; `print` (default `false`) allows
  `files/print`. `create` MUST cover every extension in `exports`, and every
  `file` parameter's `accept` (A28) MUST stay within `read` (access `read`)
  or `create` (access `create` and `write`). A host MUST refuse a grant
  outside these lists and SHOULD show them before it installs a plugin kit.
- **K16** *(proposed; Agent-ready)* The manifest of a kit that claims the
  Agent-ready profile ([`KitAgent 1.4`](../sets/agent.md) section 10) MUST
  have `agent.prefix` and `headless.executable`, and its
  `headless.features` MUST include `file.check`, `view.layout` for a
  layout kit (A40), and `model.describe` and `model.batch` for a kit that
  lists `kdm` (K9 still requires them to match `kit.initialize`).
- **K17** *(proposed; Agent-ready)* The package of an Agent-ready kit MUST
  contain `agent/checks.json`, its check catalogue (A38), and SHOULD contain
  `agent/guide.md`: a short guide for models, saying what the kit's
  commands are for and how to write its content, with two worked examples,
  and which of its ids survive a reopen (none, its tool ids, or every
  `ObjectId`: [the data model](../data-model.md), "Ids within an opening and
  across a reopen").
  The guide is required at stage Agent-ready complete.

  The package ships the kit's `agent/` folder beside `kit.json` (KHP K20: the
  manifest is at the package root), copied from the kit repository's `agent/`
  unchanged, so a host or `khp check --package` reads them without the
  repository. `kition mcp` serves the guide and the check catalogue as
  `khp://kits/<id>/agent/guide.md` and `khp://kits/<id>/agent/checks.json`,
  and puts the guide's start section, the text between the lines
  `<!-- agent-start -->` and `<!-- /agent-start -->` (at most 8,000
  characters), into its instructions ([agent](../../sdk/agent.md#instructions-and-kit-resources)):

  | File | Required | What it holds |
  | --- | --- | --- |
  | `agent/checks.json` | At Agent-ready (A38, K17) | The check catalogue: `[{ code, severity, summary, fixture }]`, every code the kit's check reports |
  | `agent/commands.json` | SHOULD, at every tier | The agent-facing command catalogue, below |
  | `agent/guide.md` | SHOULD; at Agent-ready complete (K17) | The guide for models |

  `agent/commands.json` is `{ "khp": "202612", "kit": "<kit id>", "commands":
  [{ command, tool, title, mutates, inputSchema, outputSchema }] }`: one entry
  per command the engine's `commands()` lists with a `schema` (A6), in that
  order. `tool` is the A2 name (`<prefix>_<command>`); `inputSchema` is the
  command's `schema` as JSON Schema (A5's conversion, `file` parameters as
  A29 strings); `outputSchema` is the JSON Schema of the tool's structured
  result, which accepts the A18 error result `{ error: { code, message,
  index?, retryable? } }` too. It MUST agree with the engine's `commands()`
  (`schema` and `outputSchema`, engine contract 1): a kit tests that the file
  equals what it generates, and regenerates it when a command changes. A host that builds per-command tools reads it from the package
  when it cannot ask the engine; when it can, the engine's `commands()` wins.
- **K17a** *(Agent-ready)* *An example runs.* Every command a fenced example
  of the kit's `agent/guide.md`, or of its repository's `README.md`, shows
  (`"command": "<id>"`) MUST be one an agent may run in that kit: a command
  the engine lists and `agent.editorOnly` does not keep for a person. People
  and models copy these examples, and one with an editor's command is refused
  at its first step. A placeholder (`"<command>"`) names no command.
  `kition_headless::agent_ready::check` reads both files, where they are
  there, and names the file, the line and the id.
- **K18** *(KitLinks 1.0; not yet implemented)* A kit whose documents link
  other files ([`KitLinks 1.0`](../sets/links.md)) lists the capability
  `links` and declares:

  ```json
  "links": { "kinds": ["link", "embed", "media"], "read": ["md", "png", "kboard"], "retarget": true, "names": true }
  ```

  `kinds` are the link kinds its documents store (`link`, `embed`, `card`,
  `media`); `read` are the extensions, without the dot, of targets it may
  read through link handles (LR3); `retarget: true` promises the command
  `link.retarget` (LK2, E18); `names: true` says it stores name links and
  needs name resolution (LR4). Its engine exports `linksOf` (E17), named in
  `extras` (K6), and its `headless.features` include `file.links`. A
  kit that asks for previews, opens files, or opens web addresses lists
  `preview-files`, `open-file`, or `open-url` in `capabilities`. A host
  MUST refuse a link grant outside `read` and SHOULD show these before it
  installs a plugin kit. Such a kit's documents link files, so its manifest
  also says `agent.links: true` (KHP K21, see K2).

- **K21** *(Kition platform)* A kit whose agent tools a host generates says
  how they read to a model in `agent.describe` (`noun`, `fileTypes`,
  `reports`, `covers`, `queries`, and an `example` command id): a host builds
  the tools' descriptions and its model instructions from it and from the
  manifest's `name`, `formats`, `creates`, and `exports`, never from a table
  of its own. `agent.render` names the engine command that renders one part
  of a document or a diagnostic's target (KHP A39); `agent.export` (`command`,
  `data`, `params`) is how `<prefix>_export` writes each extension in
  `exports` as a new file (KHP A41) through a command that answers the file's
  bytes in `data`, or its files under `outputs` (E16) for the host to take. A
  manifest without `agent.describe` still works: the host words the
  tools from the kit's name and formats.

  `agent.describe.use` says what an agent makes one of the kit's files for
  (`structured, spreadsheet-like results`): a host's model instructions then
  say, for every kit of the build that names one and creates files, ``Use a
  `.<extension>` file through the <name> kit for <use>.`` with the first
  extension the kit creates (`KitDefinition::guidance` in `kition-kits`), so a
  host's instructions name no kit of their own. A kit an agent has no reason
  to pick over plain files omits it.

  `agent.parts` lists the kit's part nouns: the members a `<prefix>_run`'s
  `target` and a step's `at.part` take (`["sequence"]` for a video kit,
  `["comp"]` for motion graphics, `["sheet"]` for a spreadsheet). Each names
  one part by the id the kit's inspect lists (a whole number or a string),
  even when the noun is `page` or `slide` (then it is no number counted from
  1), in a run's `target`, a step's `at.part` and an inspect's `target`,
  and the host passes the part to the kit's `context.set` unchanged (Kit Process
  Protocol section 7a); a call gives exactly one of them, and any other
  member is `invalid-params` naming the ones the kit takes. Only
  `context.set` reaches a declared part, so a kit that declares parts
  implements the editor-state hooks. The run tool's published `target` and
  `at.part` list exactly these nouns. A kit that declares none takes
  `slide` and `page` (counted from 1) and `slideId` and `pageId`. The view a
  preview draws is the render command's own (below): a part noun is a view
  member only if the render command's `target` declares it too.

  `agent.partIds: "<type>"` (`"slide"`, `"page"`, `"sheet"`) names a part by its
  id alone, as the kit's inspect lists it, `<type>:<identity>` (`slide:257`,
  `page:p12`); a kit without `context.set` keeps no current part, and a part
  named in a call is refused, the kit naming it in each command. A run's
  `target`, a step's `at.part` and an inspect's `target` are `{"id": "slide:257"}`,
  passed to `context.set` as the step's `part` unchanged, and `slide`, `page`,
  `sheet`, `slideId` and `pageId` are `invalid-params` for an agent, saying the
  one form. A kit that declares it declares no `agent.parts`; its diagnostics
  name the part in `target.part` (the id), not `page`, `slide` or `sheet`, and an
  inspect given such a `target` goes to that part. The
  paragraphs `<prefix>_inspect` lists carry each one's `id` from the kit's
  `file.inspect` blocks.

  `agent.on` says what a run step's `on` names: `"ids"` (the default) whole
  objects, or `"ranges"` ranges inside them as the kit declares them (a
  document's `{para, start, end}`), which the host selects through
  `context.set`'s `on` for a command that acts on the selection; a command
  with an `id`/`ids` parameter then takes its objects there, and `on` naming
  whole objects for it is `invalid-params`. `"none"`: the kit takes no run
  context, every command naming what it acts on in its own parameters; a
  step's `on`, and a run's `target` and a step's `at.part` unless
  the kit declares parts (`parts`, `partIds`), are `invalid-params` in one
  sentence naming the command's own parameter (``step 0: `on` is not taken: the
  kit takes no run context, and `shape.set` takes what it acts on in
  `params.ids`: [<id>, ...].``), and the run tool's schema leaves them out.

  `agent.editorOnly` maps each command that is a person's (the editor's) to
  what an agent uses instead (`{"shape.insert": "drawing.insert {kind:
  \"shape\", frame}"}`); a key `<command>#<parameter>` keeps one parameter for
  a person, and a key `<command>#*` gives the one written form an agent is told
  when it gives a member the command does not take (the refusal names only the
  members an agent is offered). A key `<namespace>.*` closes a whole family
  with one text (`"effect.*": "effect.apply {ids, effect}"` closes
  `effect.blur` and `effect.color.curves`, not `effects.list`); an exact key
  wins over its family (an exact `false` too: `"file.*": "…", "file.render":
  false` keeps `file.render` open) and the longest family over a shorter one.
  `check-manifest --commands <file>` checks that a family names at least one of
  the kit's commands and closes none that `agent/commands.json` offers. Kition's tools never list them to an agent and refuse a step that
  names one with that text; the kit and the tools themselves still run them.
  A text that begins with `nothing` says that there is no such call and why
  (`"nothing: an agent has no selection"`): the refusal then says so instead of
  "use ...". A search of `<prefix>_commands` that finds only these commands names
  them in `editorOnly`, each with its text.
  Three reads the tools already do are closed to agents in every kit without a
  declaration: `file.inspect` (use `<prefix>_inspect`), `file.render` (`<prefix>_inspect` with `preview: true`) and `file.export`
  (`<prefix>_export`, for a kit with `agent.export`). `file.properties` is not
  among them: it also writes a document's title and metadata. A comment's author,
  name and time are closed the same way: `comment.add#author`, `comment.add#name`,
  `comment.add#created`, `comment.reply#author`, `comment.reply#name`,
  `comment.reply#created`, `comment.edit#author`, `comment.move#author`,
  `comment.delete#author`, and `#author` and `#name` of `comment.resolve`,
  `comment.mark` and `comment.setReviewState`. The
  kit writes, moves, deletes and marks an agent's comment as its caller (the agent's origin) at the kit's
  clock, as it does a person's comment written without them, so a kit needs no
  change for it. So is the undo scope, `edit.undo#scope` and `edit.redo#scope`:
  an agent's undo undoes the agent's own steps, because Kition's tools run every
  `edit.undo` and `edit.redo` of an agent in the agent's undo scope
  (`{"scope": "agent"}`), and an agent's step that gives `scope` is refused. A
  kit's own entry for one of these words its refusal instead; `false`
  (`{"file.render": false}`) opens one for the kit's agents, for a kit whose
  agents need it, and is refused for any other command or parameter, and for
  who a comment is by: no kit opens the `author` or the `name` of a comment
  command to an agent.

  `agent.batch: true` offers `<prefix>_batch` beside `<prefix>_query` to an
  agent (with `agent.objectModel`), and only then do the host's instructions
  and the query tool's description name it. Default false: an agent writes
  through the kit's commands (`<prefix>_run`), which keep what a raw
  object-model write may lose (a text `set` through the model drops its
  formatting).

  `agent.createSize: false` says the kit's new documents have no size of their
  own (a web page): `<prefix>_create` lists no `size` and refuses one. Default
  true: the tool takes `size`, the new document's size in the kit's own unit;
  without it a new document has its `creates[].size`.

  The render command's contract, for `<prefix>_inspect` with `preview: true`
  and `<prefix>_run` with `preview: true` (after the steps). A preview is a
  function of the document and the view the call gives, never of the
  editor's current part, time, or selection: the host does not send the kit
  to a part (`slide.go`, `page.go`) to draw it.

  | Parameter | Meaning |
  | --- | --- |
  | `scale` | Device pixels per document unit, up to 2; always sent, `1` unless the call gives one |
  | `maxSize` | At most this many pixels on the longer side, up to 4096; sent when the call gives it |
  | `target` | The view: inspect's whole `target` (a run's `view`), passed on unchanged: what to look at by its typed id, `{ id, time }` (seconds) for one frame or `{ id, range: { start, duration }, frames }` for a contact sheet, `id` a part, a composition or sequence, a layer or clip as the inspect tool lists it (`comp:3`, `sequence:2`, `layer:12`); a spreadsheet's `{ sheet, range }` |
  | `slide` | One slide or page, counted from 0, when the call names a part (`slide`, `page`, `slideId`, `pageId`) that the command's `target` does not declare |

  The view members a kit takes are those its render command declares in
  `target.properties` of its parameter schema (`command.list`), so a kit
  adds one without a change in the host. A member it does not declare is
  refused with `invalid-params`, naming the members it takes; a `target`
  declared without `properties` takes any member. A command whose schema
  the host cannot read (its open editor does not list it) gets the target as
  given and refuses what it cannot draw.

  It answers `{ "png": "<base64 PNG>" }` at the top of its result, framed to
  what it draws, and it is never an edit: nothing is saved. Every other member
  of its answer (`width`, `height`, `scale`, and for a timeline `sequence`,
  `frames: [{ time, frame, label }]`, `columns`, `rows`) is what the picture
  shows: the tool answers it as `preview`, so a model knows which times the
  picture shows. A kit with `agent.render` never falls
  back to the screenshot: when the render command fails, is not offered, or
  answers anything but a top-level base64 `png` (for example
  `{ change, result: { png } }`), the preview fails with the error `failed`
  (KHP A18), whose message names the command, says what it answered, and
  repeats the shape above (A48). A run's preview that fails leaves the run
  as it went and answers `previewError`.

  A kit without `agent.render` previews with its `view.screenshot` (Kit Process Protocol
  section 7), which gets the call's `maxSize` (1024 when the call gives
  none), its `scale` (when the call gives one), and its `target` less the
  slide or page the host already went to with `slide.go` or `page.go`. The
  screenshot draws what it is asked or refuses it: a kit on
  `kition-headless` draws the whole document, smaller to fit `maxSize`, at a
  `scale` up to its engine's `max_render_scale` (1 by default), and refuses
  a larger scale and any `target`. A document open in its editor previews
  through `ai/preview`, which draws the whole document at scale 1 within
  `maxSize`. A refused preview fails the call with the error `unsupported`
  (KHP A18), whose message gives the kit's reason (the scale it draws at
  most) and the call to make instead (inspect without `scale`, or without
  `target`, A48); it is never the whole document at scale 1 instead (A24,
  A39). A kit whose engine draws real detail at scale 2 says so with
  `max_render_scale`; a kit that previews targets declares `agent.render`.

  `agent.details` is a JSON Schema object of what the kit's `view.describe`
  `state` holds (the inspect tool's `details`): a member it marks
  `"unit": "tick"` (or `"x-khp-type": "kdm.Tick"`, or a shared type holding
  times) reaches the agent in seconds, as every time does; the kit answers
  ticks. One marked `"unit": "beat"` (or `kdm.Beat`), a position in music,
  reaches it in quarter notes; the kit answers beats.

  The export command `agent.export.command` runs for every extension in
  `exports`, with `format` set to the extension and the fixed `params`, and
  answers the file as base64 in the field `data` names; it names no file.
  The kit's self-test (`kition_headless::agent_ready`) exports the same way,
  so it tests the path agents take. `exports[].command` is optional in
  `kit.schema.json` and nothing reads it: omit it (K5). A kit whose formats
  need different commands gives them one command that switches on
  `format`. The export command is run by Kition's tools themselves, so it may
  be one the kit keeps for a person (`agent.editorOnly`); `agent/commands.json`
  lists it. `tools/check-manifest.mjs` warns about an `exports[].command`
  that names another command and about an export command the agent may not
  run, since only the engine's own command list settles which is right.
- **K22** *(Kition platform, [`KitText 1.0`](../sets/text.md))*
  `headless.capabilities` lists the platform capabilities the headless
  executable serves, exactly as its `kit.initialize` answers them in
  `capabilities.capabilities`. The one capability is `document-text`: the
  executable answers `file.text` with the document's words (T1). A kit
  lists it when its words live outside its object model; it is never a
  `headless.features` entry.
- **K23** *(Kition platform)* `engine.editorState` lists the editor state
  the engine's `inspect()` reports: the places that are the person's editing
  session, not the document (the selection, the current part or page, the
  view, the playhead, the tool), each a JSON Pointer (`/selection`,
  `/view/zoom`) for that place only or a name (`selected`) for a key that is
  editor state wherever it is. It is exactly the kit's editor-state list
  ([call context](call-context.md), step 2), in its order: the list the kit
  gives kition-headless as its volatile keys and
  `kition_kit::testing::check_context`; `[]` for an engine that reports
  none. It publishes that list to hosts that do not run the kit's Rust code:
  a host reads `inspect()` (and `ai/inspect`'s `details`) without these
  places and without the session's bookkeeping as the document's content
  (`kition_kit::document_content`), which is what it hands an agent and
  what it compares to tell whether the document changed
  ([Kit UI protocol](../reference/ui-protocol.md) `ai/inspect` and section
  7d). The two lists cannot drift: `kition_headless::KitInfo::from_manifest`
  refuses a manifest whose list is not the engine's, and a kit tests the same
  against its `EDITOR_STATE`. `tools/check-manifest.mjs` checks the
  shape and warns when an engine declares none, which leaves a host reading
  every key as the document. It is a platform field: KHP's manifest has no
  `engine`.
- **K24** *(Kition platform)* A kit whose documents have parts a host can
  list under the file and open the file at (a table file's tables and
  dashboards, a deck's slides, a workbook's sheets) names the engine command
  that answers them in `outline.command`. The command takes no parameters,
  changes nothing (it is never an edit and never saved), and answers
  `{ "items": [{ "id", "title", "kind"?, "view" }] }`, in the document's
  order: `id` is the part's id in the document (a string, or a number),
  `title` what people call it, `kind` what it is in the kit's own words
  (`table`, `dashboard`), and `view` the place as the Kit UI protocol's
  `document.view` and `document/reveal` take it
  ([Kit UI protocol](../reference/ui-protocol.md); [KitLinks OP3](../sets/links.md)),
  so a host opens the file at a part without knowing what the part is. A
  host asks the file's open editor when it has one (the Kit AI bridge's
  `ai/run`, not saved), so the outline shows edits not saved yet, and the
  headless executable otherwise; an answer of another shape is an error, not
  a shorter outline. `kition-kits` reads it in `outline.rs`, and
  `kition-kits-http` serves it as `GET /kits/outline?path=`. A kit without
  parts omits `outline`. It is a platform field: KHP's manifest has none.
- **K25** *(Kition platform)* `imports` lists the files of other kinds a kit
  starts a document from: `extensions` (without the dot) and the `action` a
  host offers on such a file. A host reads it to offer the action on any file
  with one of the extensions, for every kit that declares it, without knowing
  the kit. `project-from-clip`: the kit starts a project from a media file.
  The host makes a new, empty document of the kit (its first `creates` entry)
  beside the file, named after it, and runs two commands in it: `file.import`
  with `{ "paths": [<the file's name>] }`, which answers `{ "items": [...] }`,
  then `sequence.newFromClip` with `{ "items" }`, which puts the clip on a
  sequence of the clip's own size and frame rate; a kit that declares the
  action has both commands. The file itself is never changed. No `items` is a
  failure the host reports, and it makes no sequence. `open-as-document` and
  `place` are reserved: no host procedure is defined for them yet.
- **K26** *(Kition platform)* `common` declares that the kit conforms to
  [`KitCommon 1.0`](../sets/common.md) (CM1): its only value is `"1.0"`.
  `commonExempt` lists the rules of the set that cannot apply to the kit,
  each `{ "rule", "reason" }`: a rule (`CM-S7`), a group (`CM-F`, `CM-C`,
  `CM-S`, `CM-T`), or `CM3` (a component of the kit's own in place of a
  shared one), with the reason in one sentence (CM2). A rule inside a group
  that is exempt already is not listed again, and exemptions without
  `common` are refused. The one form of the comment commands (CM-C2a) has no
  exemption. `tools/check-manifest.mjs` checks the shape;
  `tools/check-common.mjs --repo <kit repository>` checks the rules
  (`KitCommon` section 9): it reports and exits 0 for a kit that does not
  declare `common`, and exits 1 on any rule a declaring kit neither meets
  nor lists.

  ```json
  "common": "1.0",
  "commonExempt": [{ "rule": "CM-S7", "reason": "No text content to search" }],
  "commonOwn": [{ "command": "file.exportFrame", "reason": "Puts the current frame into the project as a still" }]
  ```

  `commonOwn` lists commands that make a product of the kit's own rather than
  copy a common command (CM-F1), each with its reason; `ui.keys` lists the keys
  the kit's editor code handles itself, as kits write keys (`"Cmd+L"`) or
  `{ "key", "platform": "mac" | "other", "reason" }`, which the editor frame
  cedes (CM-T4) when the kit passes them as `ownKeys`.

## Manifest for engine contract 2


A kit on the Kit Data Model (engine contract 2) adds these fields to the fields above; `schemas/kit.schema.json` describes them and
`tools/check-manifest.mjs` checks K10 to K14.

```json
{
  "khp": "202612",
  "id": "example.database",
  "distribution": "default",
  "engine": { "runtime": "rust-wasm", "module": "example_database", "class": "DatabaseDocument", "contract": 2 },
  "capabilities": ["kdm"],
  "model": { "schema": "model/schema.json", "schemaVersion": 1 },
  "collaboration": { "leases": [] },
  "objectModel": { "namespace": "Database" }
}
```

- **K10** `engine.contract` 2 and the capability `kdm` go together, and a
  contract 2 kit has the fields of K11 to K14. A contract 1 kit MAY name a
  KDM schema (`model`, K12) before it moves to contract 2.
- **K11** `distribution` is `default` (ships with a host) or `plugin`
  (installed on demand); `engine.runtime` is `rust-wasm` (a Rust engine
  compiled to WebAssembly) or `ts-worker` (a TypeScript engine in a worker).
  A `ts-worker` engine is the ES module `<module>.js` in the package's engine
  folder: it exports the document class `engine.class` and, when it needs
  preparing (the WebAssembly of a dependency), a default export
  that a host awaits with `{ base, read }` (`KitEngineInit`: the folder's URL,
  and in Node a reader of the folder's files) before the first document;
  there is no `<module>_bg.wasm` for the host to load. `@kition/base/editor` loads
  it when its `KitModuleManifest` says `runtime: 'ts-worker'`, and
  `tools/check-manifest.mjs --module` checks it like a WebAssembly module.
- **K12** `model.schema` is the KDM schema's path relative to `kit.json`
  (`model/schema.json` in a package); the file is a valid schema ([`KitModel 1.0`](../sets/model.md))
  of this kit (`kit` equals `id`), and `model.schemaVersion` equals its
  `schemaVersion`.
- **K13** `collaboration.leases` lists the scopes the kit leases (M21).
  `comments.commands` lists the engine commands that write only comment
  threads (M23), never the history or a `file` command: what a commenter's
  read-only session runs, with Undo and Redo of what they ran.
  `comments.objects` lists, by type, the objects a comment command changes
  besides `CommentThread` and `Comment`, with the fields of theirs it
  changes, for a kit whose comment is also an object of its content (a PDF
  comment is an `Annotation` in its `Page`'s `annotations`, written into the
  root's `overlay`): `{ "Pdf": ["overlay", "comments"], "Page":
  ["annotations"], "Annotation": ["body"] }`. A commenter's comment command
  may make and delete objects of these types and change only these fields of
  the others; anything else it changes is taken back and the command
  refused. The editor passes it on as `KitModuleManifest.commentObjects`;
  `tools/check-manifest.mjs` checks that it names types and fields of the
  KDM schema. `comments.home` lists the file extensions (lowercase, with
  their dot: `[".md", ".html"]`) whose files have no place for comments, so
  the document's comments part (`comments.json`, Kit UI protocol UI-R8) is
  their home: the editor writes the part with `role: "home"` and, on
  opening, brings the KDM state's threads in line with it. A file of any
  other extension holds its own comments (`.docx`, `.pdf`, a `.k*` file): its
  part is a `mirror`, and only gives back the user ids the file cannot hold.
  Absent: every file is a mirror (a kit that has not declared it keeps
  today's behaviour, with its file authoritative). The editor passes it on as
  `KitModuleManifest.commentsHome`. Only these are read. `collaboration.merge` (merge classes, from when documents
  merged concurrently) is optional and not read: a document's changes form
  one line and a draft merges by the data model's rules (section 6.6); a
  manifest that still lists it checks as before.
- **K14** `objectModel.namespace` is the namespace of the kit's generated
  object model typings (`@kition/sdk/script`'s `kits/`).
