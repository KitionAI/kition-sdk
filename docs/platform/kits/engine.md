---
layer: contract
summary: The E rules a kit engine guarantees its host: the exported KitDocument, errors instead of panics, engine contract 2, performance rules, command schemas.
read-when: You write or change a kit engine's exported KitDocument, its commands and their schemas, or its engine contract 2 members.
deeper: ../reference/contract.md, host.md, manifest.md
---

# Engine contract

What a kit's engine guarantees to the host that runs it. Member-by-member detail is in [the contract reference](../reference/contract.md).

## Engine contract

The engine contract is specified member by member in
[contract.md](../reference/contract.md); this section states its obligations.

- **E1** A kit engine MUST implement `kition_kit::KitDocument` and export it
  with `export_kit_document!`. The exported JavaScript class MUST have
  exactly the members in contract.md plus the declared `extras`.
- **E2** Bad input MUST be an error, never a panic or abort: a panic kills
  the worker and loses the person's work.
  Damaged files count: a file cut short, flipped bytes, an absurd declared length, a broken zip,
  SQLite or JSON container, nesting far deeper than any real file. Opening one MUST answer an
  error (or open what it can) promptly, without panicking or looping.
  `kition_kit::testing::check_malformed` opens such variants of a kit's conformance samples, each
  on its own thread with a time budget, and inspects and renders whatever opens.
  A command that does not run says why with a typed reason:
  `Err(kition_kit::failure::failure(CommandFailure::Disabled, "nothing is selected"))`
  (`NotFound`, `Disabled`, `InvalidParams`). The host answers that reason's error code
  (`command_disabled`) and shows the message alone; only a message without a reason is read by
  its wording, which is a guess.
- **E3** When the area is a whole multiple k of the output size, `renderArea`
  MUST agree with a whole render at that reduction, anti-aliasing aside: the
  pixels of a part MUST be those of the same part of a larger area on the same
  k grid. Hosts patch cached frames and fill the strip a pan uncovers with it,
  so a part must not show a seam. Averaging the 1:1 pixels (the k × k box
  mean) agrees, and so does drawing at 1/k directly. Engines that render whole
  frames SHOULD use `kition_kit::raster`. Above 1:1, a raster engine (pixels)
  repeats pixels exactly, while a resolution-independent engine (vectors,
  text, pages) renders at the requested scale so zoomed views stay sharp;
  below 1:1 a raster engine averages its pixels exactly, and a
  resolution-independent one may draw at the reduced scale.
- **E4** `save` MUST NOT mark the document saved; `markSaved` does, after
  the host wrote the bytes. When they did not reach the document's file (a
  write that failed, a copy for a template or a draft), the host calls
  `saveDropped` once instead, for an engine that has it, and the document is
  as unsaved as before. A copy made while a save of the file has no answer
  yet is told nothing of: the engine would take it for that save. Neither is
  called for bytes that were written while the document changed. `save`
  changes nothing in the document. The document has unsaved changes while it
  is not what was last marked saved: an undo back to that leaves none,
  although it moves the revision, and the next change leaves some again.
  Kition takes a failed agent call back by undo and sees by this that
  nothing of it stays (KHP A53); otherwise it reads the file again, and the
  undo steps of the agent's earlier calls are lost. A kit with a KDM state
  keeps this in `kition_kit::session::SavedState`.
  `kition_headless::agent_ready::check` runs this for every kit. A kit whose
  file holds its KDM document writes `content_snapshot()` there (data model
  7.3), which depends on the state alone: a document saved again unchanged
  is the same bytes.
- **E5** Files a document refers to (media, linked images, fonts) MUST be
  read only through `kition_kit::host` (lent files), in ranges for large
  files. An engine MUST NOT read the filesystem or network directly.
- **E6** Every command MUST have a stable id, a title, a menu path or none,
  a shortcut or none, `mutates`, and `enabled`. Commands MUST include
  `edit.undo` and `edit.redo`. An engine SHOULD answer `disabledCommands()`
  (the ids that cannot run now) without building the full command list,
  because hosts ask after every change.
  `edit.undo` and `edit.redo` are enabled while either undo scope has a step
  (E14a); an editor offers them to the person by `canUndo` and `canRedo`, so
  those are true whenever Undo takes back something of the person's: a pen's
  last anchor, too, while its path is being drawn.
- **E7** Every command that is agent-facing ([`KitAgent 1.4`](../sets/agent.md)) MUST carry a
  machine-readable parameter schema in the DeepSeek Harness
  `ParameterSchemaSpec` form ([`KitAgent 1.4`](../sets/agent.md) A5). Free-text parameter descriptions
  MAY remain for people.
- **E7b** A parameter that names a file, a folder, or a URL the engine reads or
  writes MUST be typed `file` ([`KitAgent 1.4`](../sets/agent.md) A28), never a
  plain string, or the command is not offered to agents. A plain string whose
  name or description reads like one (`destination`, `outputDir`, `image: "the
  file path"`) but carries none (a property path inside the document, HTML
  source, a cell reference) says so with `"notFile": true` in its schema, the
  record that someone reviewed it; hosts leave the keyword out of the JSON
  Schema they publish. `kition_kit::testing::check_file_parameters` fails on
  every unreviewed one among the commands an agent is offered. It reads names
  and descriptions, not values: a generic setter that stores a folder under a
  key (`prefs.set { key, value }`) is the kit's own to refuse.
- **E7a** A command with a parameter schema MUST refuse a top-level key its schema does not
  name, before it changes anything, instead of running without it: a misspelled key (`objects`
  for `object`) would otherwise do something else without a word. The error is `invalid-params`
  (A18) and names the key, the declared key it most resembles when one is close, and the keys
  the command takes. The schema therefore names every key the command reads. A command whose
  top level takes keys a schema cannot name (a map keyed by the document's own names) says so
  (`KitCommand::open_params`, published as `additionalProperties: true` in its JSON Schema; the
  reason in its description), or is listed in its kit's tests with the reason.
  `kition-headless` refuses such a key itself for every command with a schema whose top level
  is not open, with `kition_kit::schema::refuse_unknown`'s words, before the kit sees the call;
  a kit that also calls `refuse_unknown` at dispatch answers the same. Nested objects follow
  their own `additionalProperties`. `kition_kit::testing::check_unknown_params` checks every
  command with a schema; kit requirement AX15.
- **E8** Engines with long work (exports, analysis) MUST offer a stepped form
  that advances within a time budget and reports progress, because
  WebAssembly in a worker has no threads.
- **E9** An engine never has every font a document may name when it opens it:
  fonts come while it runs, lent by the host (E9b) or read from the kit's
  package (E9c). It MUST lay out with each new face from its next call on (no
  layout it cached with the faces it had before may answer again), so text it
  drew without its font draws with it once the page asks again. The editor
  tells the page when fonts came (`KitEngine.onResources`), which draws again:
  kit-editor's `KitCanvas` renders the whole view, and an editor that draws the
  engine's output itself asks for it again.
- **E9b** *Lent fonts.* The fonts installed where the host runs reach an
  engine only as the host lends them; an engine never looks for a font
  itself (E22). An engine that lays out text with the families a document
  names MAY implement four hooks of `KitDocument`, which
  `export_kit_document!` exports as `fontFamilies()` and
  `commandFonts(command, params)` on the document and the statics
  `addFonts(bytes, lengths, faces)` and `setFontFamilies(json)` on its class:
  - `font_families()`: the families the document uses, as it stores their
    names, each with the `weight` and `italic` it asks for when it asks for
    one (`kition_kit::fonts::FontUse`). It is asked again once the host
    answered, until it names nothing new: an engine that then knows the host
    has no Calibri names the next family that stands in for it, not every one
    that could.
  - `command_fonts(command, params)`: the fonts a command needs while it runs
    and the engine has not got. The host lends them before the command runs.
    A command that draws, measures or writes text in a family the document
    does not use yet answers it here (`page.addText` with a `fontFamily`),
    since it could only refuse the family or draw another one otherwise. It
    reads the document and changes nothing, and answers nothing for
    parameters it cannot read. A command that only stores a family's name
    needs none: `font_families()` is asked after it.
  - `add_fonts(files)`: the font files the host lent, each file once with the
    indices of its faces to add, for every document of the process, **all at
    once**: a lookup sees the whole batch or none of it,
    never a family with only some of its styles (which would resolve, and be
    cached as, a synthesized bold or italic). A face the host lent comes
    before a face the kit ships under the same name, and draws only text that
    names its family: a character another family lacks is drawn with a face
    the kit ships, so a document looks the same whatever was open before it.
    A face lent before may come again and is skipped. From its next call on
    the engine lays out with the new faces, as E9 requires.
  - `set_font_families(families)`: the families the host can lend, each with
    its name in the person's language when the font has one; the kit's font
    pickers offer them beside its own. Choosing one is a command like any
    other, and its files are lent after the command ran.

  An engine whose documents name no family implements none of them: Kition
  Board, Music, Note and Table have no choice of font. Neither does Kition
  Scene: its text becomes geometry that modifiers, physics and exports use, so
  it has to have the same shape on every computer.

  `kition-fontbook` keeps the faces and follows these rules for a kit: names in
  any language, the nearest style and what it lacks, the batch, the faces of a
  collection, the licence to embed. A kit uses it rather than a list of its own.

  The page's editor (Kit UI protocol section 7o) and `kition-headless` (Kit
  Process Protocol section 5.1a) drive these hooks the same way: once a
  document opened and after each request that may change what it uses, they
  ask the host for the families not asked for before and give the engine what
  it lends, before the next request runs. Before a command, the commands of a
  batch or the steps of a plan run, they do the same with `command_fonts`; a
  batch with operations that are no command is asked about as `model.batch`,
  its request being the parameters. A host that does not answer in its time
  counts as one that lends nothing, so what waits runs.
  kition-headless passes the list before it asks for the first family, the
  page with it: an engine that picks its stand-ins among the families the host
  has MAY answer nothing until it got the list, and is asked again then. What a
  host failed to answer is asked for again the next time it is used, three
  times in all; until then the text is drawn with the fonts the engine has. So
  a page and an agent's headless kit served by the same host lay a document out
  with the same faces (KHP A26). A host that lends no fonts (a
  server, the conformance checks, CI) leaves the engine with its own, and
  the engine reports a family it replaced as `<kit>.font-substituted` (KHP
  A39).
- **E9c** *Package resources.* The files a kit brings for its engine (its fonts,
  the recordings of its instruments) are not compiled into the engine, but for
  the few faces it draws with until the first file is there; it is given those
  something needs: its package's `resources.lock.json` lists them, and
  the folder `resources/`, one for every kit, holds them by their content (what
  belongs there is a standard of its own, kition-sdk's
  `docs/standards/kit-resources.md`).
  The engine never opens one. It names the files it needs and has not got by
  their paths in the lock (`fonts/inter/Inter-Variable.ttf`), and whoever runs it
  reads them:
  - `package_resources()`: those that what it draws needs (`packageResources()`
    on the document). It is asked after every request and MUST be cheap when
    nothing changed. It and `font_families()`, asked once a document opened and
    after each change, MUST name what the document needs before it is drawn; an
    engine that lays it out to find that out keeps the layout for the drawing.
    An engine that stores what it measured (the box of a text that sizes
    itself) also names what a command's text needs, the file here and its
    family in `command_fonts` (E9b): the page has the command wait for it.
  - `background_resources()`: those the document needs that nothing it draws
    depends on, such as the recordings of the instruments its song plays
    (`backgroundResources()`). Nothing waits for them, except what cannot do
    without: an export of the sound.
  - `package_resources_to_open(name, bytes)`: the same for a file it is about to
    open, when it measures text while it reads one, such as an import whose
    text is placed by its width (the static `packageResourcesToOpen` on the
    class).
  - `add_package_resource(path, bytes)`: one of them, for every document of the
    process (the static `addPackageResource` on the class). `bytes` is empty when
    the file could not be read: the engine does without it and asks for the
    next that would do. It answers whether it has something new.
  - `resources_came()`: files the document asked for came, lent fonts (E9b) too,
    or could not be read (`resourcesCame()` on the document). A document that
    keeps what it drew or measured of a text (a layer's pixels, the box of a text
    that sizes itself) and did so while the font was on its way MUST do it
    again there, without a step in the undo history.
  - `read_package_resources(reader)`: how the process reads the files while the
    engine runs. An engine told so reads each file itself when it is first
    needed, and names none. kition-headless reads them from the machine's folder
    (`~/.kition/resources/`, or the one its host names) or a `resources/` beside
    the kit's executable.

  An engine lists its fonts with what it must know to choose among them: each
  one's names, style, weights and the characters it has
  (`kition_fontbook::PackagedFont`; `kition_fontbook::kition_fonts` describes
  the fonts of kition-fonts). It picks a face as if it had every one of them,
  so a document is laid out the same whichever files are in memory. When the
  face it picked is in a file it has not got, it draws with the nearest it has
  for the moment and names the file.

  The page's editor reads them from the folder its host names (`resources` of
  `ui/initialize`), or without one from the `resources/` beside the engine's own
  folder (`engine/`). It asks for what the host lends first (E9b): with a family
  the host has, no stand-in is read. It settles both before the document is
  first shown, and waits three seconds at most, as it does before a save, an
  export and an agent's call; any other request holds back the next one a fifth
  of a second at most. What comes later is drawn with then. A command that waits
  and changes the document keeps its place: the commands and tool calls after it
  wait behind it, while the page goes on drawing, reading and saving; only a
  person's work does not wait for an agent's. The files of
  `background_resources()` it reads without holding anything back, and tells the
  page which are on their way and which could not be read
  (`KitEngine.background`). Those it reads again after a while, for as long as
  the document needs them, and the engine is not told that they failed. An export
  that needs them waits for `KitEngine.backgroundSettled()`.
- **E10** A document MAY pin bands that stay in view while the rest
  scrolls: the getters `pinnedLeft` and `pinnedTop` (document pixels, 0 when
  absent) name the columns left of and the rows above which stay put, as a
  sheet's headings and frozen panes do. A host shows the pinned bands at the
  view's top-left and the rest scrolled under them, and maps pointer
  positions the same way.
- **E15** *(KitFiles 1.0; not yet implemented)* *Granted inputs.* An engine
  reads a file the host granted ([`KitFiles 1.2`](../sets/files.md)) exactly
  as it reads a lent file (E5): `kition_kit::host::read_range(handle,
  offset, len)` and `size(handle)`, with the handle string (`fh_…`) in place
  of a path. The binding serves those reads from the same synchronous ranged
  path as lent files: in a page, a handle-scoped URL the host serves (or
  bytes the binding read ahead with `files/read`); headless, `storage.read`
  on the host connection. A command names such a file by a `file`-typed
  parameter ([`KitAgent 1.4`](../sets/agent.md) A28), whose value the engine
  passes back to `host` unchanged; it never sees a path. In a page,
  `@kition/base/editor` asks the host's picker for the file, reads it with
  `files/read`, and lends its bytes to the engine under the handle for the
  command's run ([`KitFiles 1.2`](../sets/files.md) section 6.1), so a web
  engine keeps such commands instead of leaving them out.
- **E16** *(KitFiles 1.0)* *Outputs.* An engine never writes files. A command
  that produces files answers `{ outputs: [{ id, suggestedName, mime, size }] }`
  and keeps their bytes; the binding takes each with the engine member
  `takeOutput(id, max?) -> bytes`, the next chunk of at most `max` bytes, until
  it has `size` bytes. In a page, `@kition/base/editor` writes a person's outputs
  to the handle the command's params named, or to a handle it creates with
  `files/create` ([`KitFiles 1.2`](../sets/files.md) FA7, FA9, section 6.1). An
  agent's export is written by its host, which takes the chunks with
  `file.takeOutput` from a headless kit
  ([Kit Process Protocol](../reference/kit-process-protocol.md) section 5.7)
  and with `ai/takeOutput` from an open editor
  ([Kit UI protocol](../reference/ui-protocol.md)). An engine MUST NOT keep an
  output after it was taken, and drops outputs nobody took when the document
  closes; both bindings also drop what is left of an agent's outputs when its
  next command runs. In Rust, `kition_kit::outputs::Outputs` keeps them.
- **E17** *(KitLinks 1.0; not yet implemented)* *Links.* An engine whose
  documents link other files exports the extra `linksOf() -> JSON`: every
  outgoing link of the current state, in document order, in the shape of
  [`KitLinks 1.0`](../sets/links.md) section 2, links inside comments
  excluded (LK1). It is cheap enough to call after every change and never
  reads a target.
- **E18** *(KitLinks 1.0; not yet implemented)* *Retarget.* Such an engine
  offers the command `link.retarget { from, to }` with a parameter schema
  (E7): it rewrites only the target text of the links that resolve to
  `from`, keeps their syntax, is idempotent, and is one transaction (LK2,
  LK3). `kition_kit::testing::check_contract` runs it twice and checks the
  second run changes nothing.
- **E19** *(KitLinks 1.0; not yet implemented)* *Areas.* An engine MAY
  export the extra `areaOf(viewJson) -> [x0, y0, x1, y1] | null`: the area
  of its document that a link's `view` (or an agent's `target`, A24) names,
  in document units, or `null` when it cannot find it. Hosts use it to draw
  previews of part of a document (PV2); without it, a preview of a `view`
  is refused as `unsupported-view`.
- **E20** *(proposed)* *No prompts.* A command called by a program
  (`command.execute` headless, an agent's `<prefix>_run`, `call` from a
  host or script) MUST run to an answer without waiting for a person: it
  never opens a dialog, picker, confirmation, or alert, in the engine or
  through its binding. Input it lacks or must not guess is an error with a
  structured reason (`invalid-params`, A18), and a choice it needs is a
  parameter. Only the kit's editor asks a person, in its own UI, before it
  runs the command.
- **E21** *Commands that run commands.* A command that runs other commands
  (a list of steps, a macro, a script, a command line, a repeat of the last
  command) MUST ask `kition_kit::dispatch::may_run(command, params)` before
  each step it dispatches and fail the call, before the step runs, when it
  answers an error. A host that serves the kit (`kition-headless`) checks
  every command a caller runs, from `command.execute` and from each
  `command` operation of `model.batch` alike: it exists, the caller may run it
  (no parameter naming a file the kit did not declare safe, nothing the
  manifest keeps for a person with `agent.editorOnly`), and
  its parameters fit its schema ([`KitAgent 1.4`](../sets/agent.md) A28, A29,
  section 10.6). While the engine runs, `may_run` answers that same check for
  the caller (`kition_kit::dispatch::role()` says whom: the person, the agent,
  or the host's `system`), so a step the agent may not run fails the agent's
  macro as it fails the agent's own call. Without a host (the page, a kit's
  own tests) it allows everything. `kition_kit::testing::check_nested_dispatch_is_gated`
  finds a kit's dispatchers by their schema and checks each asks; a kit gives
  the step form of one it cannot find and says why a command it took for one
  runs no commands.
- **E22** *Hosted: the host owns every file.* A host that serves a kit
  outside the page (`kition-headless`, for every kit) says so before the
  engine opens anything: `kition_kit::host::hosting().files_only` is true,
  and `KitDocument::hosted(&Hosting { files_only: true })` is called once on
  every document right after it is opened or created (a provided method that
  does nothing by default). While it is set an engine MUST:
  - read and write no file by path, list, stat or delete none, and make no
    folder: a file the document refers to is read through `kition_kit::host`
    (E5, E15), a file a command makes is an output (E16), and a setting that
    names a folder (a cache, an auto-save, a template or recovery folder, a
    plug-in or script folder) is refused or kept in memory;
  - write no auto-save, recovery, log or cache file anywhere, the current
    folder, `HOME` and the temporary folder included;
  - start no process (a printer list, speech, a system report) and open no
    network connection (KHP A37);
  - scan no system font folder: it uses the fonts it ships or the host gives;
  - resolve no path a document carries (a linked image, an SVG `href`, a
    linked smart object) except through `kition_kit::host`.

  The same holds for every way a command runs, its own macros and scripts
  included (E21). `kition_headless::agent_ready::workspace_only` launches the
  kit as a host does and fails on any file it leaves in its private folder
  ([host contract](host.md) H14a). In the page's worker it is not set.
- **E24** *One clock.* An engine that reads the time (a date it writes,
  `TODAY()`, a stamp, the date of a header) MUST read it from
  `kition_kit::clock`: `now` (UTC), `local_now` and `local_offset` (local
  time), `Civil` (their parts). WebAssembly has no clock of its own
  (`SystemTime::now` traps), and a browser's offset may hold a fraction of a
  minute, which `local_offset` drops.
  - In the page, local time is the browser's time zone, with its daylight
    saving time at that moment.
  - In the headless kit, local time is UTC, which its host fixes (KHP A26),
    and `SOURCE_DATE_EPOCH`, when set, is now
    ([kit process protocol](../reference/kit-process-protocol.md)).
  - An engine MUST NOT answer a made-up date where it finds no clock.
- **E25** *Encrypted files.* A host opens every file through `openWithPassword`
  (`KitDocument::open_with_password`), without a password first. A kit whose
  formats can be encrypted MUST tell four answers apart: the document, "needs
  a password" (`OpenError::PasswordRequired`), "wrong password"
  (`OpenError::PasswordIncorrect`) and "does not read"
  (`OpenError::Unreadable`: damaged, or encrypted in a way it does not know).
  In the page the second and third are thrown with the messages
  `password-required` and `password-incorrect`.
  - A file whose password only restricts printing or copying opens without one.
  - `encrypted` says whether the next save writes a file that opens only with
    a password; the engine keeps the password in memory for that save, and
    never saves the file open to anybody unless a command took the password
    away. A host asks at the moment it keeps or gives out anything that holds
    the document's content, so it is true as soon as a command set the password.
  - `fileEncrypted(name, bytes)` (`KitDocument::file_encrypted`) says whether a
    file needs a password. A host that has stored data of the file asks it
    before it uses them, so it does not open the document.
  - A draft takes no password: it is kept where anybody could read it.
  - No message, `inspect` answer, command result or log line holds a password.
  - A kit without encrypted formats implements none of the three: every file is `open`'s.


## Engine contract 2


A kit declares `"engine": { "contract": 2 }` and the capability `kdm`. Its
engine keeps a materialised view of its KDM document and

- **E11** loads the view from a KDM state and patches it from the changed
  objects an import reports, rather than rebuilding it;
- **E12** turns commands into transactions and never mutates its view
  directly; a bridge MAY change its own view first and record the
  difference as the command's transaction (`KitSession::record`), as long as
  undo, redo, and imports still patch the view from the KDM state;
- **E13** imports files into a new document with `create_with` and exports
  files from the KDM state;
- **E14** keeps the document within the kit's rules with `KitModel::validate`:
  after an import, an undo or a redo, the session runs it over the objects that
  changed, in a `system` transaction labelled `repair` that is no undo step;
  after a draft's merge or a restore, inside that change (data model 6.6, D9).
  It gives the same writes for the same state (dropping a list entry of a
  deleted object, say) and reads through its `Tx` what a `KdmState` reads,
  the transaction's own writes included: registers, `text` and `text_delta`
  (marks), `list_items`, `map_get`, `map_entries`, `tree`, `objects_of_type`,
  `exists`, `object_type`. A file changed outside reaches the KDM state as one
  `write_state` change;
- **E14a** runs `edit.undo` and `edit.redo` in an undo scope ([`KitModel 1.1`](../sets/model.md)
  M12a): the one their optional `scope` parameter names (`"person"` or `"agent"`), else
  the scope of the origin they run as (`executeAs` as `agent`: the agent's). `undo()`,
  `redo()`, `canUndo()`, `canRedo()`, and `inspect()`'s `canUndo` and `canRedo` are the
  person's. `kition_kit::session::history_scope(params, origin)` reads the scope and
  `KitSessionDocument::undo_in` and `redo_in` run it (a kit that keeps its own state
  current in `undo` and `redo` overrides them too);
- **E14b** tells the person's undo steps apart, for a value under the hand (a dialog's preview, a
  drag) whose next value takes its place or that is given up. `undoStep()` answers the number of
  the person's last undo step, `0n` with none: every step has a higher one than those before it, no
  number is given twice, and nothing but the person's own steps moves it (`revision` moves for a
  view change, a font that came, a co-editor's change and an agent's step too, so it proves no
  step). `takeBackStep(step)` takes back that step alone, keeping what others changed since, leaves
  nothing of it to redo, and answers `false`, with nothing changed, when the person's last step is
  another one. In live editing it keeps a value another editor wrote over the step's, where Undo
  puts back what the person saw ([data model](../data-model.md) L8, L11); a kit with a history of
  its own that cannot tell answers `false` and keeps the step. Both are optional: a kit whose editor shows no such value leaves them out, and an
  editor refuses to replace a value in it (`KitRunOptions.replaces`). A kit whose undo history is its KDM
  state's answers with `KitSession::undo_step` and `KitSession::take_back_step` of
  `UndoScope::Person`; one with a history of its own numbers its steps.
  `kition_kit::testing::check_take_back` checks both in the kit's tests.

Contract 1 members stay available, so 1.1 hosts keep working. The engine's
class adds the session members: `version()`, `exportChanges(since)`,
`importChanges(bytes)`, `snapshot()`, `undo()`, `redo()`, `canUndo()`,
`canRedo()`, `executeAs(command, params, origin, published?)`, and the static
`openWithKdmState(name, bytes, snapshot, blobs, fileUnchanged?)` (`fileUnchanged`: the
file has not changed since the KDM state was stored, so the KDM state's comment threads are kept,
[data model](../data-model.md) section 7.3). `published` is `true` when the parameters are in the
form the kit's tools list (a host's step from the tools, Kit UI protocol `ai/run` `form`): while
the command runs `kition_kit::dispatch::role()` then names the caller, as it does in the headless
kit, so a kit whose editor has a form of its own reads both by one test, `role().is_some()` or an
`agent` origin; a class of a kit's own with one form may leave the argument out. Kits whose documents carry
media add `blobs()`, `addBlobs(bytes)`, and `blobsSince(since)`. The object
model is `modelDescribe()` and `modelBatch(request)` (JSON text in and out).
A draft's changes are compared with the document by `compareChanges(changes)`
(the `StateDiff` merging them would make, the kit's repair included as the merge
runs it, `KitSession::compare_changes`: the preview is what accepting gives;
nothing changes) and taken in by
`mergeChanges(changes, origin)` (one person undo step; answers
`{ damage, summary, scope }`; refuses, with the KDM's message, a draft that
collides with the document's changes since it was made). A merged draft is a
step of the person who accepts it even when an agent made it: `@kition/base/editor`
passes the draft's agent origin (`["agent", principal, label]`, Kit UI protocol
`draft/merge`), and the merge still goes to the person's history (M12a). `scope`
says where it went (`"person"`, or `null` when nothing was recorded: also when the kit's repair
takes back everything the draft did, a merge that changes nothing, logs no change and leaves the
version; its `damage` is none and its summary empty), as
`KdmState::merge_changes` (`DraftMerge::scope`) and `KitSession::merge_changes`
answer it: an engine that keeps an undo history of its own records the step in
that scope, never in the scope of the origin's kind, and only when `scope` is not `null`. Writes the
engine computes from its own view after the merge join the merge's step through
`KitSession::execute_in_step` / `record_in_step` / `merge_changes_with` (`KdmState::transact_in_step`),
so the step's one Undo takes back both (data model 6.6, D9). The kit's repair of a merged
or restored state is part of that one change and undo step (data model 6.6,
D9): one Undo gives back the exact state before, one Redo the exact repaired
state. An engine that keeps an undo label of its own per step keeps as many as
`KitSession::undo_depth(scope)` (`KdmState::undo_depth`) answers after each
command, batch, merge, undo and redo: a `model/batch` is one step, the commands
in it included (`in_undo_group()` is true while it runs). `restoreState(snapshot, origin)` writes
a checkpoint's state over the document as one change (Kit UI protocol
`kdmState/restore`), and `changesSince(since)` answers a write's receipt,
`{ changes }`, or `{ changes: null, unavailable }` when the KDM state's log does
not hold `since`; `modelReply(value)` names the objects of an agent's reply by
their tool ids where it refers to them (a minted id anywhere, an id the kit
chose only under a member that holds references; [call context](call-context.md),
"Exact known references"). `origin` is the KDM commit form `[kind, principal, label]`.
A module without any of these fails manifest rule K3a
([manifest](manifest.md)).
An engine SHOULD add `schemaVersion()` (the schema version its KDM state reads) and
`authorSchemaVersion()` (the newest one its changes were written under, or
`null`; rule M5a). `export_kit_session!` provides every one of these:
an editor reads them when a document opens and after imports, and tells its
host of a newer one (Kit UI protocol `document/schema`, section 7f).
`contractVersion()` answers 1 or 2: an engine built for contract 1 hosts
answers 1 and is recognised as contract 2 by its manifest and its session
members.

The reference implementation is `kition_kit::session` (`KitModel`,
`KitSession`, `export_kit_session!`; feature `session`); a kit whose engine
keeps its own session type exports the same members by hand, except the two
comment members: `setCommentRole(role)` (`edit`, `comment` or `view`, KitCommon
CM-C12), `setCommentName(name)` (the person's display name, by which a comment
whose author is only a name is theirs, CM-C12) and `reconcileComments(part)` (the stored comments part, Kit UI protocol
UI-R8; damage JSON). Such a kit implements `kition_kit::comments::CommentMembers`
on its document (`reconcile_comments(&KitionComments) -> damage`, with
`comments::reconciled` over a KDM state with the shared comment types or
`comments::reconcile_own` for its own comment ids; `set_comment_role(Role)`;
`set_comment_name(&str)`) and exports them with `kition_kit::export_comment_members!(<wasm class type> as
"<JS class>")`, for example
`export_comment_members!(__kition_kit_export::WebDocument as "CadDocument")`
after `export_kit_document!`. The macro reads and checks the part and the role
word before the kit sees them. A TypeScript
engine (`engine.runtime` `ts-worker`) implements contract 1. The KDM writes only in
Rust: `@kition/sdk/kdm` reads KDM states. Word, Slide,
Sheet, Photo, Vector, Motion, CAD, PDF, and Film implement contract 2, and
Kition and `@kition/sdk/embed` host them through the Kit UI protocol's `kdm-state`
capability. Table, a default kit Kition hosts itself, exchanges changes
through `version`, `exportChanges`, `importChanges`, and `blobs`, and runs
the rest through its `call` method.


### Live KDM state members

The document export macro adds `startLive(seq: bigint)`, `exportLive(): Uint8Array`,
`receiveLive(seq: bigint, changes: Uint8Array): string` (damage JSON) and
`acceptLive(seq: bigint, changes: Uint8Array)`. They use the active document's existing
KDM state port so a kit's import hooks still update its materialised view and selection.
Kits using `export_kit_document!` and `export_kit_session!` get all four members and
`touchedObjects` by re-pinning and rebuilding. A kit with a hand-written mutable
`export_changes` can keep forwarding through that method.
The native `KitSession` methods use snake case and `u64` server sequences. Headless serves
`model.liveStart`, `model.liveExport`, `model.liveReceive` and `model.liveAccept` with
`documentId` and base64 bytes as for `model.import` and `model.export`. A port export with
nothing pending returns zero bytes. The Rust KDM state's direct export returns an empty KDM
change list. See Kit UI protocol section 7 and data model rules L1–L9.

#### Row and column edits

A grid kit implements `KitDocument::live_axis_moves(changes: &[u8]) -> Result<Vec<AxisMove>, String>`.
The SDK calls this associated function with the exact nonempty KDM bytes it just exported.
Make it deterministic from those bytes. Walk the transactions and their operations in order,
including operations produced by undo, redo or repair. Emit the durable sheet id, axis, position,
count and kind for each structural edit. In a grid that represents rows as a list on each sheet,
a list insertion's owner is the sheet id and its index is the row position. Ordinary cell writes
yield an empty list. Kits with the default implementation omit the field.

The live KDM state rewrites pending transactions on receive and drops an accepted prefix on
acknowledgement. Deriving the list at export therefore sees the new positions, drops cancelled
edits and describes only the remaining suffix. A host retains the entire export for an uncertain
retry, even if the person has typed more. The version-1 KDM bytes carry the same transaction format.

`KitSession::export_live_batch::<D>()` returns the changes and moves. Native session documents can
apply them with `KitSessionDocument::receive_live_batch(seq, &batch)`. The document macro adds
`exportLiveBatch()` to its Wasm class and headless adds the optional JSON array `axisMoves` to
`model.liveExport` and `model.liveReceive`. The editor worker calls the batch export once.

For engine-owned edit state, implement `KitDocument::remote_axis_moves(&mut self, moves: &[AxisMove])`.
For page-owned state, supply `remoteAxisMoves(moves)` to `useKitSession`. The editor calls the engine
hook after applying the batch and restoring editor state, then calls the page hook before refresh.
Move each anchor in the layer that owns it. Apply moves to coordinates at the batch's agreed base.
A kit that displays speculative structure can also resolve the edited cell by its durable row and
column identities in the rebased view. Keep the input buffer, caret and composition attached to
the surviving cell. When releasing a moved lease, send its current scope.

The grid fixture uses `KITION_KIT_MOCK_SCHEMA=grid`. Create a `Line` in `root.rows` or
`root.columns` with `model.batch`, then delete it by id. Enable `liveEditing` or `?live=1`
on the development host to submit an export with `devHost.submitLive(after, sessionId, batch)`.
Use `null` for the mounted editor. Simulated leases can carry a `sessionId` to distinguish tabs
of the same principal. The fixture's range lease scope encodes
`{type:"range",sheet,rows:[start,end],cols:[start,end]}` as JSON.

### Object ids touched by ordered batches

`KdmState::touched_objects(&self, batches: &[Vec<u8>])` and the same method on
`KitSession` return `Result<Vec<BTreeSet<ObjectId>>>` in batch order. Begin at
the version immediately before the first batch. The engine imports each change
list on a private fork and compares its effects on objects and placements. Field
edits include text and marks. Moving an item includes the container and the item.
An object created and removed within one batch contributes no ID.

Re-pinning a KDM state kit adds `touchedObjects(batches: Uint8Array[]): string` to
its exported engine class. The string encodes the sets as JSON arrays of durable
IDs. Headless serves `model.touchedObjects({ documentId, batches: string[] })`,
where each string is one base64 change list, and returns `{ objects: string[][] }`.
Neither call needs blob payloads.

## Performance rules

These rules bound the work performed by kit engines.

- **P1** A collection that can grow past about 10,000 entries MUST be stored
  as objects (one object per record, row, or entity), not as plain values in
  one `map` field. Import cost into a map of plain values grows with the
  map's size.
- **P2** Bulk content (file import, generated documents) MUST be written when
  the document is created (`KdmState::create_with`), outside undo history.
  Undo bookkeeping grows faster than linearly with a transaction's size.
- **P3** An interactive transaction SHOULD touch at most about 10,000
  objects. Larger edits split into several transactions or run as an import.
  A larger transaction that only writes register fields and keys of map
  fields of existing objects (a table's column cleared, pasted, or filled)
  is the exception: it costs no more to undo than it wrote. Undo and redo
  take back a step's inverse operations, carried over the changes in the log
  since the step that wrote the same text or list field, and cost about what
  the step wrote plus those changes, never the document's whole history ([undo across remote edits](../undo-across-remote-edits.md)).
  The undo of a group also reads what the group wrote, before and after, to
  pass over a group whose changes came to nothing ([`KitModel`](../sets/model.md) M12).
- **P4** Bulk work MUST run inside the engine's WebAssembly module. Driving
  the KDM object by object across the JavaScript boundary is several times
  slower than the same work inside the module. Every Rust kit runs the KDM
  inside its WebAssembly engine (`kition-kit`'s `session`, over `kition-kdm`
  built for `wasm32-unknown-unknown`).
- **P5** A save writes the document's content; the host stores one snapshot
  per KDM state write, replaced atomically (Kit UI protocol section 7).
  Loading and saving cost about the content: `KdmState::load_content` (a
  file's) and `KdmState::load` (a stored state's) read the bytes straight
  into the store, and `content_snapshot` and `snapshot` write the store into one buffer. A map entry holding a short string, a number or an
  id costs 48 bytes, a small object about 200, and a fork shares every object
  until one side writes it. Kition Table's 100,000 records of 50 cells load
  in about a second into about the content's size (330 MB for 330 MB of
  content; `crates/kition-kdm/tests/large_documents.rs`).

## Command schemas from kit command notation

- **A6a** Schemas MAY be written by hand or converted from kit command notation
  with `kition_kit::schema::from_kit_params` (`KitCommand::with_kit_schema`).
  By default converted schemas mark no property required, because many
  notations do not say reliably what an engine requires (a key without `?`
  that the engine fills from the selection or a default), and a wrongly
  required property makes a harness reject valid calls. What the converter
  cannot type becomes `json` with the original notation as its description.

  What the notation can say: a key is optional with `?` after the key
  (`name?: str`, `"name"?: str`) or after its type (`"name":str?`); it has a
  default with `=value` (`"opacity":0..100=100`) or a literal written as its
  type (`convert?: true`, `steps: 1`); a range `low..high` is of numbers when
  an end has a decimal point or both ends are within -1 and 1 (`0..1`,
  `-1..1`, `0.5..2`) and of whole numbers otherwise (`0..100`, `1..64`);
  `(notes)` after it are for people and
  often state a condition (`"rect":[x,y,w,h] (rect only)`); keys joined by `|`
  (`"time":ticks|"frame":i64`) are alternatives, and objects joined by `|`
  (`{…}|{…}`) are alternative forms. It cannot say that one of several keys
  is needed, that a key is needed only with another, or that a default comes
  from the editor (the selection, the current layer).

  The converter lists, as `Conversion::required`, the top-level keys it types
  precisely that have no `?`, no default and no notes and are neither
  alternatives nor part of one of several forms. A kit publishes them as
  required only when it opts in: `KitCommand::notation_required` (default
  off) on each command it has proved, or on every command it lists. Prove a
  command with `kition_kit::testing::check_required(fresh, calls, checked)`:
  with a call that gives exactly its required parameters on a fixture, the
  call must run (else a parameter the notation marks optional is needed:
  too loose), and the call without each required parameter must fail in the
  engine (else that parameter is not needed: too strict). For an opted-in
  command a host's gate (kition-headless) refuses a call that leaves out a
  required parameter with `invalid-params` before the engine runs, one error
  per parameter, each naming it, what it takes and where a value comes from
  (an id the kit's inspect lists, or that the command has no default; A48).
  `cargo run -p kition-kit --example schema-report -- commands.json` reports a
  kit's coverage.

  An entry with no key the notation reads (`id?/ids?` where `id?, ids?` was
  meant; `deviceFrame? bool` for `deviceFrame?: bool`; `"frame"? | "dx"?`)
  gives the converted schema no parameter, so a host refuses a call that
  passes it as unknown. The converter lists such entries, as written, in
  `Conversion::unreadable`; `kition_kit::testing::check_commands` names each
  as a problem of its command (for a command whose schema is the notation's),
  and `schema-report` lists them and exits non-zero.
