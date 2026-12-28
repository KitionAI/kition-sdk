---
layer: contract
summary: The U rules for a kit's own editor in a host iframe: the UI contract, co-editing on the canvas, engine tools, editor tools and the KitCommon actions.
read-when: You build or change a kit's web editor, its engine tools or editor tools, or how the editor talks to its host.
deeper: ../reference/ui-protocol.md, ../sets/common.md, ../sets/pointer.md
---

# Kit editors

How a kit draws its own editor, shown by a host in an iframe over [the Kit UI protocol](../reference/ui-protocol.md).

## UI contract

A kit draws its own editor. The kit ships a web UI (`ui.entry`); the host
shows it in an `<iframe>` and talks to it over the **UI protocol**.

- **U1** An embedded kit MUST conform to the kit obligations of the UI
  protocol (UI-K1 to UI-K8), and a host to its host obligations (UI-H1 to
  UI-H7); both also follow the rules of the capabilities they declare (such
  as UI-S1 to UI-S4 for `selection`, UI-N1 for `links`).
- **U2** An embedded kit MUST draw with the host's theme tokens ([Kit UI protocol](../reference/ui-protocol.md)
  section 4), so every kit looks like the host it runs in. Kits SHOULD build
  on the shared `@kition/base/editor` components, which use only those tokens.
- **U3** An embedded kit MUST ship its strings for `en-US` and SHOULD for the
  host's locales.
- **U4** An embedded kit's engine still conforms to the [engine contract](engine.md), and its
  headless executable ([`KitAgent 1.4`](../sets/agent.md)) runs the same engine, so a person and an
  agent edit the same document the same way.
- **U5** Hosts SHOULD keep timing behavior identical across browser engines:
  audio contexts are resumed and playback clocks started inside the gesture
  (WebKit starts audio contexts suspended). This applies to kit UIs as well.
- **U5a** An embedded kit SHOULD honor UI configuration (UI protocol section 9) and, when it
  does, MUST follow rules UI-C1 to UI-C6 and give every element a person can press an id.
  `@kition/base/editor` implements it for kits that declare their elements with `defineKitUi`.
- **U5b** A kit MAY declare a brand color, `ui.brand: { "light": "#rrggbb", "dark": "#rrggbb" }`
  in its manifest. `light` MUST give at least 4.5:1 with white text; `dark` at least 4.5:1
  with black text and 3:1 on `#1b1e23` and `#323232`. The kit uses it for its primary color
  unless the host's theme says `brand: "host"`.
- **U5c** A kit MAY declare its editor's default display mode, `ui.display`: `menus` (the
  tabs open as drop-down menus; no command area) or `classic` (the full ribbon). The person
  changes it and the editor keeps their choice; a host restricts or presets it with the UI
  configuration's `modes` ([UI protocol](../reference/ui-protocol.md) section 9, display modes).
  Each kit declares the mode its documents are best worked in: drawing, whiteboard, photo,
  video, motion, CAD, 3D, and code or page editors default to `menus` (the canvas or source needs
  the room; their commands are used less often than their tools); document, sheet, slide, PDF,
  and layout editors to `classic`. An editor without tabs (a records table with its own bars)
  declares none: it shows Menus. Without it, `@kition/base/editor` opens in `classic`; a read-only
  document opens in `menus`. `useFrameMode()` returns the mode the frame shows, for anything a
  kit draws differently by mode.

## Co-editing on the canvas

Mount `<CollaborationOverlay locate={locate} />` beside the canvas in its
positioned container under `KitEditorProvider`. Supply one geometry function.
For an object ID or lease scope, return its visible bounds. For
`{ object, field, offset }`, return the caret rectangle at that Unicode
scalar offset. For `{ anchor, focus }`, return the visible text rectangles
in the range, including each wrapped line. Use local CSS pixels in the
canvas's current view, and return `null` for a deleted or off-screen target.

To offer version previews, include `history-authors` in the capabilities passed
to `connectHost`. The overlay uses the same `locate(objectId)` for author outlines.
The SDK handles replace and clear requests for the lifetime of the read-only preview.
For a custom people list, use `colourOf(peer.principal, peer.color)` for the swatch.

## Engine tools

- **U8b** *Engine tools.* A kit whose engine owns its tools' state machines
  SHOULD declare the `engine-tools` capability and export these members:
  `tools()`, `tool()`, `selectTool(id, zoom)`, `pointer(event)`,
  `toolKey(key, mods, zoom)`, `toolText(text, zoom)`, and
  `toolState(x, y, mods, zoom)` (and, optionally, `pointerLeft(zoom)` for the
  pointer leaving the canvas), with the shapes of
  [`KitPointer 1.0`](../sets/pointer.md) section 6. Every tool declares its
  role, whether it mutates, and a hint (PT1). Pointer events are in document
  pixels with the view's zoom and carry the button, the pointer type, the
  click count, and a pen's pressure and tilt (PT14). Each answer carries the
  requests only the editor around the canvas can fulfil (dialog, switch
  tool, status, context menu, copy, paste, reveal, undo group), the overlays
  to draw (marquee, path, marching ants, line, anchor, handle with its
  semantic role, label, measure, highlight, swatch, caret, focus ring,
  guide), the cursor,
  whether the tool is busy or wants typed text, and, when they changed, the
  selection (PT7) and the caret rectangle (PT5). The kit's editor runs such
  tools through one generic bridge that gives every role the default keys
  of `KitPointer 1.0` section 4, runs clipboard requests in the frame, puts
  its text input at the caret, groups undo per gesture (PT4), runs
  non-mutating tools in read-only documents (PT2), relays the selection
  (`selection/changed`), and draws the overlays in the kit's own style
  (`@kition/base/editor` does).

## Editor tools

- **U10** *Editor tools.* Tools a kit writes in its editor instead of its
  engine (`@kition/base/editor`'s `KitTool`, or a DOM editor's own handling)
  declare the same role, `mutates`, and hint as U8b, follow the behaviour of
  `KitPointer 1.0` section 4 (using the shared key handling `@kition/base/editor`
  exports), report their selection (PT7, PT8), and meet PT2 to PT6. DOM
  editors (a `contenteditable` region, a code editor, SVG or HTML elements
  over the document) conform the same way as canvas editors (PT13).

- **U10a** *Page KDM states.* A kit editor that edits a KDM state of its document in the page,
  so typing never waits for the engine worker, keeps it in step with the worker's KDM state
  in one order: its edits go to the worker after each local transaction, and the
  worker's changes (engine commands, agents, a file changed outside) come back when
  the session reports a change, one exchange at a time, in order. An exchange reads the page's
  version only after the worker answered, so an edit made while it waits is still sent.
  `@kition/base/editor`'s `WorkerRelay` does this; kits SHOULD use it rather than their own.

- **U10b** *Kit-owned undo.* The frame's Undo and Redo (Edit menu, shortcuts,
  the first group of Classic's ribbon) show and run the engine's history unless the kit gives its own: a kit whose
  steps live in more than its engine (a page KDM state next to the engine's, U10a) passes
  `useKitEditorState`'s `history` option (`KitHistory`: `canUndo`, `canRedo`, `undo`,
  `redo`, `subscribe`), and the frame runs that history under the host's configuration
  for `action:undo`, `action:redo`, `command:edit.undo`, and `command:edit.redo`. Its
  history is the person's: it does not take back the agent's steps (U10a's engine steps
  are the person's scope, [`KitModel 1.1`](../sets/model.md) M12a).

- **U10c** *Input in order.* The person's input takes effect in the order it arrived: every key,
  typed text, click and the command each runs reaches the engine after what was pressed before it
  and before what was pressed after it, and none is dropped while the engine is busy. A key whose
  effect needs an engine answer first is decided in that order and holds the input after it until
  it is decided: a shortcut the list of what can run (read after the last change) calls disabled
  asks the engine and runs there (`@kition/base/editor`'s `runWhenEnabled`, through the session's
  `inOrder`, which also orders a kit's own multi-step decisions: a command run inside its work
  passes `inOrder: true`), and an editing key the engine tool's last answer does not take, pressed
  while an event that can change what the tool takes is still on its way (a press, a release, a
  click, a tool choice, a key or text sent to the tool, or a key held before it: Enter right after
  the click that starts a text frame, an arrow right after the document opened), waits for their
  answers; behind a hover, a drag's move, a state query (Focus resizing the canvas, a zoom) or a
  command alone it is decided at once. A key that waited and that the tool, on the fresh answer,
  does not take is given back to where it would have gone had it not waited: the frame's own
  handling in its usual order (the kit's key handler, the shortcuts, Escape leaving Focus), exactly
  once and before the input after it, on the focused element (the text sink a click's answer
  focused), or where it was pressed (its frame when that place is gone) when the focus fell to the
  page meanwhile or went to a text field other than the sink, a command line the person types in
  already: such a field never gets a key pressed elsewhere, so a kit's field needs no guard of its
  own. The key is never lost and never also given to the tool.
  `useEngineTools`'s `escapable` only says whether a tool that takes text or is busy has something
  for Escape to cancel; a kit whose tool takes text only while it edits needs none. A character
  typed into the text sink stays text: a shortcut takes it only when the list read last says it
  can run, never through a decision made later. A kit's own key handler runs its commands through the session
  (`editor.run`, `session.run`), which keeps that order; one that returns false leaves the key
  to the frame, as above.

## Common actions (`KitCommon 1.0`)

The actions every kit shares ([`KitCommon 1.0`](../sets/common.md)) are drawn by Tessera's
components and connected by `@kition/base/editor`; a kit gives data, not a dialog of its own.

- **U11** *File output.* `EditorFrame` offers File ▸ Export (one row per format of the manifest's
  `exports` then More Export Options…, or "Export…" for one; KitCommon CM-S1, CM-F9; no button in the top bar), opens the
  export dialog on Mod+Shift+E and when `file.export` runs without parameters, and prints on Mod+P when the
  engine has `file.print` and the host prints. The kit passes its manifest's `exports` (and
  `agent.export.data`) to `connectHost`, and its scopes, preview and field overrides to the frame:

  ```tsx
  import manifest from '../../kit.json'
  import { connectHost, EditorFrame, fileMenu, type ExportOptions } from '@kition/base/editor'

  const host = await connectHost({ id: manifest.id, version: manifest.version, exports: manifest.exports, exportData: manifest.agent.export.data })

  const exportOptions: ExportOptions = {
    scopes: [
      { id: 'all', label: t('allPages') },
      { id: 'current', label: t('thisPage'), params: () => ({ pages: String(page + 1) }) },
      { id: 'range', label: t('pages'), range: true },
    ],
    ppi: 72,
  }
  const tabs = [{ id: 'File', label: t('file'), menu: { rows: fileMenu(editor, { own: [{ label: t('package'), command: 'file.package' }] }) } }, ...kitTabs]
  return <EditorFrame tabs={tabs} exportOptions={exportOptions}>{canvas}</EditorFrame>
  ```

  The dialog's formats are `exports`; its fields are `file.export`'s parameters, drawn by their
  schema (`scale` the 1×, 2×, 3× row, with the resolution when `ppi` is given; `quality` a
  slider; `background` a colour; a boolean a check box; an `enum` a choice; a number a number
  field), each shown for the formats its description names (`Formats: png, jpg.`, CM-F3).
  `format`, `path`, `pages` and `ids` come from the dialog's own rows: a scope adds its
  `params()`, a `range` scope adds `pages`. A command that takes `dpi` and not `scale` gets
  `dpi = scale × ppi`. Export calls `file.export` without `path` and reads the answer: the
  engine's outputs (E16, several files), or one file in base64 under `agent.export.data` (or
  `data`, `base64`, `dataBase64`), named by `name` or the document's name and `extension`. The
  destination row suggests the document stem or the kit's `exportOptions.baseName(value, scope)`.
  A typed stem follows the selected format's extension and goes to the host. For example, typing
  `Proof` changes `Plan-1.png` and `Plan-2.png` to `Proof-1.png` and `Proof-2.png`. An output
  with its own name, such as `Notes.txt`, becomes `Proof-Notes.txt`.
  The files go beside the document through KitFiles create and write when the host serves files,
  using the output MIME type or the manifest's MIME type for its extension. Other hosts use
  `host.exportFile`. It resolves to the path the host actually wrote. A reply with
  an empty or missing path leaves the dialog open with “The host did not write {path}.”
  On a host with `files-pick`, Choose… asks for a file for a single output. It asks for a
  folder when `perObject` is on or the kit's optional `exportOptions.multipleFiles(value, scope)`
  returns true. Use the same output count as the export, including the selected format, range
  or time span. For example, a table kit that writes one file per table can supply
  `multipleFiles: (_, scope) => scope === 'all' && tables.length > 1`. A sequence exporter
  can check the picture format and the number of frames in the span. Folder picking uses
  the kit's `files.folders` permission. Each output goes to `files/create` with that folder's
  handle and its own name. Changing between a file and a folder clears the old destination.
  If a kit returns several files after a single file was picked, the frame keeps the dialog
  open and asks for a folder before writing any output.
  The notice uses the name returned by the host for one file or the count for several.
  When the person picked a folder, the notice also names it and Show reveals it on a host
  with `files-reveal`. A failure stays in the dialog. The last values are kept per kit. A kit without
  the frame uses `useExport(options)` (it answers `open` and the `dialog` to render) and
  `ExportButton`.
- **U11a** *Long exports.* An export that takes longer than a second answers `{ "job": <id> }`
  from `file.export` instead of the file, and the engine module exports two methods, listed in
  `extras` (K6): `exportStep(job, ms)` works for at most `ms` milliseconds and answers
  `{ "finished": bool, "progress"?: 0..1, "phrase"?: string, "result"?: <the answer a short export
  gives>, "error"?: string }`; `exportCancel(job)` stops the job and forgets it. The editor asks
  `exportStep` until `finished`, shows `progress` and `phrase` in the dialog with Stop, and calls
  `exportCancel` on Stop. A kit whose export runs elsewhere passes `exportOptions.run(params, {
  signal, progress })`: it reports `progress({ fraction, phrase })`, stops when `signal` aborts, and
  answers the files (`{ name, bytes, mime? }`); the editor writes them and shows the notice. A
  headless caller passes `path`, and the engine finishes the job before it answers.
- **U11b** *File menu.* `fileMenu(editor, { own })` answers the File menu's rows in the order of
  CM-S1 with the shared labels (CM-T1, in the host's locale): only the rows whose command the
  engine has; Export… needs `exports`, Print… a host that prints.
  Save a Copy… opens the host's save picker when available, then writes the bytes or outputs
  of `file.saveCopy` and shows a notice with the chosen name. Without a picker it writes beside
  the document. The suggested name combines the document name with the first extension accepted
  by the command's `path`, falling back to the document extension. A kit can supply its working
  extension with `saveCopy={{ extension: 'xlsx' }}`, pass a callback for its own flow, or pass
  `saveCopy={false}` when it registers its own opener.

- **U12** *Comments.* `EditorFrame` shows the comments button (`message-square`, the number of
  open threads) in the top bar when the engine answers `comment.list`, and Tessera's
  `CommentsPanel` on the right while it is on; `view.comments` run without parameters toggles it.
  Mod+Alt+M, the panel's New Comment and `comment.add` run without parameters (a context menu's
  New Comment) normally open the panel with a new thread's field; sending it runs `comment.add` with
  `body` and no `anchor`, which is the selection. The threads are `comment.list`'s answer (`[{ id,
  anchor, resolved, orphaned?, comments: [{ id, author, name?, body, created, edited? }] }]` or
  `{ threads }`), read again when the threads or anchors may have changed; a thread with `orphaned: true`, or whose anchor
  names no place, is listed with its quote and label (CM-C4); reply, edit, resolve, reopen and delete run `comment.reply`,
  `comment.edit`, `comment.resolve` and `comment.delete`, and choosing a thread runs
  `comment.goto`. The author is the host's (`document.comments.me` and `name`): a command whose
  schema takes `author` and `name` is given them. The kit draws the markers where its anchors are,
  with the frame's comments:

  ```tsx
  const comments = useFrameComments()
  {comments?.threads.map((thread) => {
    const at = placeOf(thread.anchor) // where the kit shows the anchor, or null
    return at ? <CommentMarker key={thread.id} {...comments.markerProps(thread.id)!} style={{ left: at.x, top: at.y }} /> : null
  })}
  {comments?.selected ? <CommentThread {...comments.threadProps(comments.selected)!} /> : null}
  ```

  ```tsx
  // The selection's anchor: needed when the engine's comment.add requires `anchor` (else New
  // Comment is disabled with a reason), and by a host that keeps threads itself.
  <EditorFrame tabs={tabs} commentOptions={{
    selectionAnchor: () => (selection.length ? { ids: selection, page: String(page), label: `Page ${page + 1}` } : null),
    markerVariant: (anchor) => (anchor.range ? 'range' : 'pin'),
    canDelete: (comment) => comment.author === me,          // the kit's policy, also canEdit
    threadActions: (thread) => <ReviewState thread={thread} />, // also threadMenu
    defaultFilter: 'open',
  }}>
  ```

  `commentOptions` on the frame gives the selection's anchor (for the new thread's label and for
  a host that keeps threads itself) and the markers' variant by anchor (`pin`, `range`, `cell`). A
  host that keeps threads (`comment-anchors`) has its threads in `hostThreads`, marked the same
  way; a new thread goes to it as `comment.create`, and a press on its marker sends
  `comments/activated`. A kit without the frame calls `useComments(options)` and renders
  `<CommentsPanel {...comments.panelProps} />` and `CommentsButton` itself.

  The same in every kit when a person comments by hand (KitCommon H3, H4, H5, H10):

  - The threads keep each comment's suggested change: `threads` and the kit's callbacks get
    `KitCommentThreadData`, whose comments are `KitCommentData` with `suggest?: { text, quote,
    outcome?: 'accepted' | 'rejected' }` as `comment.list` gives it.
  - `threadDetail: (thread) => ReactNode` draws the kit's content of a thread under its first
    comment's text, always shown (in the panel's compact rows and beside the marker), such as a
    suggested change; `threadActions` (shown only while the thread is selected, hovered or has
    the keyboard) and `threadMenu` take the same `KitCommentThreadData`.
  - `hovered` is the thread whose row in the panel has the pointer (or `null`); `markerProps`
    draws that thread's marker hovered, and a kit marks the thread's place (a range's box) while
    it is set. Tessera's `CommentMarker` takes `hovered` and `pending` (the place of a comment
    being written).
  - `threadAt: (anchor) => thread | null` (or a promise of it) names the thread a place already
    has: New Comment there opens that thread for a reply (the panel shows, the thread is selected,
    its reply field takes the keyboard) instead of a new thread's field. `anchor` is
    `selectionAnchor`'s answer, asked first.
  - Once a comment is sent (a new thread or a reply), and after Escape in the new thread's field or
    a reply field, the keyboard goes back to the document: the frame's `keyboardHome`, else the
    frame. This holds in the panel and in a thread beside its marker; a kit does nothing for it.
  - `CommentSelectionButton` (`rect`, the selection's rectangle in the coordinates of the kit's
    overlay) is a New Comment button below the selection's end; a press starts a comment on the
    selection (`startNew`) and keeps the selection. It draws nothing for a person who may not
    comment.

  ```tsx
  <EditorFrame tabs={tabs} commentOptions={{
    selectionAnchor,
    threadAt: (anchor) => (anchor?.ids?.length === 1 ? threadOfCell(anchor.ids[0]) : null),
    threadDetail: (thread) => {
      const change = thread.comments[0]?.suggest
      return change ? <SuggestedChange quote={change.quote} text={change.text} /> : null
    },
  }}>
    {selectionRect ? <CommentSelectionButton rect={selectionRect} /> : null}
  </EditorFrame>
  ```

  And for every kit, without kit code unless an option is named:

  - New Comment holds the place it was pressed at. The field shows at once; a comment sent before
    `selectionAnchor` answers waits for that answer and goes to that place, never to a later
    selection and never without one. `selectionAnchor` may answer `{ refused: string }`
    (`CommentPlaceRefused`): nothing where the person is can take a comment, and why; the frame
    says so (a notice) instead of opening the field, or closes the field that showed meanwhile.
  - `onNewThread: (anchor | null) => void` hears the new thread's field open (with `{}` until the
    place is known, then the place) and close (`null`: sent, cancelled, or replaced by a reply to a
    place's thread), so a kit marks the pending place without watching `panelProps.newThread`.
  - `select(thread, { goto: false })` selects a thread in the panel and on its marker without
    `comment.goto`: the document and the person's selection stay (a press on commented text keeps
    the caret where it was pressed). `markerProps`' press does this for a press on a range's tint;
    the flag, a pin and a cell still go to the place.
  - `onActivate(thread)` runs for a thread chosen in the panel (pressed, pressed again while
    selected, Previous, Next) once `comment.goto` has answered or failed, whatever it answered: the
    thread's anchor is the one `comment.goto` answered as `{ id, anchor }`, else the listed one.
  - `anchors: Record<threadId, CommentAnchor | null>` gives the frame where threads are now when
    the kit knows it first: while typing (`change.gesture`) the frame does not read `comment.list`
    again (it reads it once the gesture ends), so a kit that follows its threads' places (a
    `comment.locate` after each change) passes them here and the panel's quotes, labels and
    orphaned flags, `threads` and `markerProps` are current at no extra message. `null`: the place
    is gone.
  - Open threads whose places start at one place (the same objects, field and range start, or
    point, or page) have one marker: `markerProps` of the first gives `count` and opens them one
    after another beside it; for the others it answers `null`, or for a range its tint with
    `flag: false`. A pin stands selected or hovered for any of its threads.
  - `markerProps(id, { keepFocus: true })`: the thread beside the marker opens without taking the
    keyboard, and the document taking it back does not close it (Tessera's `keepFocus`); with
    `passThrough: true` a range's tint lets presses through to the text under it. The thread
    opens below a range (above when there is no room) and beside a pin or a cell, clear of
    `clear` rectangles the kit adds; it has `data-shown` once placed and faded in, which a test
    waits for.
  - `suggestions: true`, for a kit whose `comment.add` takes `suggest`: the new thread's field has
    a second field holding the selection's quote; changed, it goes as `suggest: { text }` (empty:
    delete the text). The reply fields have it when `comment.reply` takes `suggest`.
  - `placeAt: (point, target) => anchor | null | { refused }` (or a promise): New Comment with
    nothing selected waits for one press in the document (the frame shows a hint, Escape cancels;
    `placing`, `place` and `stopPlacing` on the controller) and makes the press's place (`point` in
    the page's coordinates, the element pressed) the new thread's place.
  - A read-only session offers New Comment only when the kit runs `comment.add` for a commenter
    (`commentCommands`); a refusal passes the engine worker's reason on (`… is not allowed: it
    changed more than comments, and the document is read-only`), not only that the document is
    read-only.
  - A commenter's comments are kept without a save: once a comment command changed the KDM state,
    the frame writes the KDM state alone (`host/kdmStateWrite`, under the stamp of the file as it was
    read; the file is not written), so the next opening shows them. A host needs the `kdm-state`
    capability and must store a read-only document's KDM state write (the SDK's hosts do:
    `@kition/sdk`'s embed storage, the dev host). Without it the comments last as long as the
    document is open, and the person is told so with their first comment. A host that keeps the
    KDM state live (`live-editing`) has the comments and gets no such write.

- **U13** *Shell habits.* The frame draws the rest of `KitCommon`'s shell (CM-S) from the kit's
  commands:
  - Zoom (CM-S2): with a `canvas`, Tessera's `ZoomControl` at the right of the status bar (zoom
    out, the slider, zoom in, and the percentage, which takes a typed value and opens Fit, Fit
    Width with `onFitWidth`, Actual Size and presets); Mod+0 fits, Mod+= and Mod+- zoom (a
    command of the kit on one of these keys keeps it unless the kit passes `zoomKeys: 'frame'`); `view.zoomIn`, `view.zoomOut`, `view.zoomToFit` and `view.zoomToActual` run
    without parameters drive the same canvas. The status bar is always drawn (CM-S3); a person
    may hide it, a kit does not.
  - Context menus (CM-S4): `clipboardItems(rows?)` answers Cut, Copy, Paste and Delete
    (`edit.cut`, `edit.copy`, `edit.paste`, `edit.delete`, those the engine has) and a separator,
    for the start of a `ContextMenu`; `{ cut: false, copy: false }` gives none.
  - Find (CM-S7): when the engine has `edit.find`, Mod+F opens Tessera's `FindBar` at the top
    right of the content, Mod+Alt+F (and Ctrl+H off a Mac) with its Replace row (`edit.replace`);
    `edit.find` and `edit.replace` run without parameters open it too. Typing runs `edit.find`
    with `text`, `matchCase` and `wholeWord`; Enter runs it again for the next match, Shift+Enter
    with `backward: true` (for a command whose schema takes it); Replace runs `edit.replace` with
    `replacement`, Replace All with `all: true`. Both answer `{ count, current }` (the matches, and
    the one shown, from 1).
  - Properties (CM-S10): `file.properties` run without parameters (File ▸ Properties…) answers
    `{ facts, metadata }` (`facts` a list of `{ label, value }` or an object; `metadata` an object
    of strings) and opens Tessera's `PropertiesDialog`; Save runs `file.properties` with `set`, the
    metadata that changed.
  - The command palette (CM-S8): Mod+Shift+P lists the commands of the kit's menus, found by any word of
    their name or id; Enter runs the chosen one. The frame's More menu has Keyboard Shortcuts…
    once the kit's commands have keys: the commands with keys by menu, then the frame's own keys.
  - A kit's browser test runs the shared editor test on its sample document
    (`@kition/base/dev-host/common-smoke`: `checkCommonEditor(frame, { exports, comments, find,
    zoom })` in its own Playwright test, or `runCommonSmoke` through its development host).
    For a kit with exports, the smoke types a name, exports the sample and checks the development
    host's `exportNames` for the names requested through `host/write` or `files/create`.

- **U14** *Keys the kit keeps* (CM-T4). The shared keys (Mod+Shift+P the palette, Mod+Shift+E
  Export…, Mod+P Print…, Mod+Alt+M New Comment, Mod+F Find…, Mod+Alt+F and Ctrl+H off a Mac
  Replace…, Mod+0 Fit, Mod+= and Mod+- zoom) are defaults: the frame takes one only when no command
  of the kit binds it on this platform (`cededKeys(commands, { mac })` answers which it gives up,
  and to which command). A kit author sees them in three places: the editor's More ▸ Keyboard
  Shortcuts… lists such an action with "No key: {command} has it"; the frame's root (`.kui-app`)
  names them in `data-ceded-keys`; and `tools/check-common.mjs` reports them under CM-T4 as
  information. `fileMenu` leaves the key off a row whose key is ceded.

- **U15** *Find, zoom, print and strings in detail.*
  - `findOptions={{ selectionText, reopen, onMatch, onOpenChange }}` on the frame: Mod+F puts the
    selected text in the field; with nothing selected the field shows the last query (`reopen:
    'keep'`, the default) or is empty (`'empty'`). `onMatch(match, { count, current })` hears every
    answer. When the query becomes empty or the bar closes, the frame calls
    `onMatch(null, { count: null, current: null })` so the kit can clear its highlight. `useFrameFind()` gives any part of the kit inside the
    frame the same find: `match`, `count`, `current`, `show`, `close`, `next`, `previous`,
    `setQuery` (`''` clears it).
  - `findOptions.options` accepts a node or a render function for a row below the search fields.
    `params()` supplies the current extra parameters to every find and replace. For example, a
    sheet can pass `params: () => ({ within, lookIn, wholeCell })`. The optional
    `onFindAll(query, params)` adds Find All and receives those options with `matchCase` and
    `wholeWord`. Pressing Enter consumes a pending find-as-you-type.
  - **Replace and stay.** `findOptions.replace: 'stay'` makes Replace change the current match
    and keep it selected for review; Enter goes on. The frame runs `edit.replace` with
    `stay: true`, so the engine's `edit.replace` schema takes `stay` (the frame does not send it
    to an engine whose schema lacks it, which then goes on as before). Replace All is unchanged.
  - **Names in find.** `findOptions.names: { list, reveal, rename?, label? }` makes the kit's
    named objects searchable in the same bar. `list()` answers `[{ id, name }]` in the
    document's order (read at every find); `reveal(object)` shows and selects the current match;
    `rename(object, name)` gives Replace and Replace All in names (every occurrence of the query
    in a name is replaced); `label` names the choice ("Frame names"). With `edit.find` the bar
    shows a Text / Names choice (`${testId}-find-within`), and the kit's `options` and Find All
    apply to Text; without `edit.find` the bar (and Mod+F) finds names only. The frame matches
    names with Match Case and Whole Word itself; `onMatch` and `useFrameFind().match` then hear
    `{ count, current, object, name }`, and `useFrameFind().within` and `setWithin` say and
    change what the bar finds. `findInNames` and `renameMatch` are the matching it uses.
    ```tsx
    findOptions={{
      names: { list: () => frames.map((f) => ({ id: f.id, name: f.name })), reveal: (f) => select([f.id]), rename: (f, name) => run('layer.rename', { id: f.id, name }), label: t('Frame names') },
      replace: 'stay',
    }}
    ```
  - **A match in a native text box** (`<textarea>`, `<input>`): while the find field has the
    keyboard the browser does not draw the selection of another text box, so a kit whose content
    is one draws the match itself from `onMatch`. Recommended: a mirror overlay, a `<div>` behind
    or over the box with the same font, padding, wrapping and scroll position, holding the text up
    to the match, the match in a `<mark>`, and the rest (`color: transparent`, pointer events
    off); set the box's own selection too (`setSelectionRange`), for when the keyboard returns.
    For content in DOM text nodes, the CSS Custom Highlight API (`CSS.highlights.set('kit-find',
    new Highlight(range))` and a `::highlight(kit-find)` rule) draws it without changing the DOM,
    where the browser has it. No editor of its own is needed.
  - `frameKeys={[{ key: 'Cmd+L', run, inFields: true }]}` on the frame: the kit's own keys at the
    frame, before the shared ones; `inFields` lets one fire while a text field has the keyboard.
    The shared keys fire from the frame's own fields (the find field, the zoom percentage).
  - `propertiesOptions={{ factLabels: (key) => label }}`: the kit's labels of its facts. `useFind()` (inside the frame) answers `{ available, replaces, open, show(replace?,
    seed?), close(), next(), previous(), query, setQuery, count, current, match, bar }`; `match` is
    `edit.find`'s last answer whole (the kit's own keys, such as a page, too). Typing finds once it
    pauses (250 ms), not while an input method composes.
  - `zoomControl={{ presets, min, max, step, onActualSize, testIds, commands }}` on the frame (with
    `onFit`, `onFitWidth`): the status bar's control; a typed zoom gives the keyboard back to the
    document. A kit with no page to fit sets `zoomControl.fit` to `false` to omit the Fit menu
    entry and release Mod+0. **Which zoom calls the frame answers:** a command run without parameters (a menu
    row, the palette, a key) whose id is `view.zoomIn`, `view.zoomOut`, `view.zoomToFit` or
    `view.zoomToActual` drives the frame's canvas only when the engine does not have that command,
    or the kit passes `zoomControl.commands: 'frame'`. A call with parameters (even `{}`, from the
    kit's own code or `session.run`) always reaches the engine. The same holds for every command
    the frame opens a dialog for (`file.export`, `file.print`, `file.properties`, `comment.add`,
    `view.comments`, `edit.find`, `edit.replace`): `editor.run(id)` opens it, `editor.run(id,
    params)` runs the engine.
  - Print (CM-F15): a `file.print` with parameters besides `path` asks for them first (`pages` and
    `copies` first), then prints.
  - A kit whose tabs are all menus (a File menu alone, Table's) and that declares no
    `ui.display` opens in Menus with no command area and no display mode rows in More: pass
    `tabs={[fileTab(editor)]}`. The mode smoke checks this layout even when the host requests Classic.
  - `fileTab(editor, { own })` is the File menu tab: id `File` (Kit UI id `menu:File` in every
    locale), the shared label; `own` rows may be submenus (`{ label, rows }`).
  - `shortcuts` on the frame adds the kit's tool letters and gestures to the list of shortcuts
    (`[{ group, label, keys }]`); the palette and the list name shared actions with the shared
    strings. The list has a search field (`${testId}-shortcuts-search`) that keeps the rows whose
    name, group or keys hold every word typed (`shortcutsFound(groups, typed)`), and says
    “No shortcut matches.” (`${testId}-shortcuts-empty`) when none does. A kit that kept its own
    searchable list for this can open the frame's with `useFrameShortcuts().show()` instead.
  - The shared strings (CM-T1) are `SHARED_STRING_KEYS` of `@kition/base/editor`: every key that
    starts with `common` (including `commonFindIn`, `commonFindText`, `commonFindNames`,
    `commonShortcutsSearch`, `commonShortcutsNone`, `commonMention`, `commonExportStopped`), and `exported`, `exportedMany`, `exportShow`, `exportDocumentFolder`,
    `commandPalette`, `commandPaletteHint`, `commandPaletteNone`, `commandUnavailable`,
    `keyboardShortcuts`, `keyboardShortcutsTitle`, `keyboardShortcutsFrame`, `keyCeded`,
    `findNext`, `findPrevious`, `printRun`, `printFailed`, `propertiesFailed`,
    `commentNeedsPlace`. A kit's catalog does not define them: `createKitStrings` leaves them out
    and says so on the console, and `check-common` fails the kit (CM-T1).
  - The frame provides Tessera's `ConfirmProvider` (`useConfirm` works inside it), and marks its
    root `data-ready` once the document is open and the engine's commands have arrived; the shared
    editor test waits for it.
  - The development host gives the person an identity (`user:local`, "Local User"; `?me=` and
    `?name=` give another) so a kit's tests can edit and delete their own comments.

- **U16** *More of the frame's options* (stage.14).
  - Keys: `ownKeys` (from kit.json `ui.keys`) are the keys the kit's own editor code handles;
    the frame cedes the shared ones among them, for the running platform, as it does for the
    kit's commands and its `kit:` menu rows' keys. `useFrameShortcuts().show()` opens the list of
    shortcuts from the kit's own Help row. A kit that keeps Mod+Shift+P opens the palette from
    its own menu or key with `useFramePalette()?.show()`. Both hooks return null outside the frame.
    For a menu row inside the frame, read `const palette = useFramePalette()` in the
    component and use `onSelect: () => palette?.show()`. CM-T4 recognizes this use
    in editor source, including a ref that forwards it to the File menu. A Help row
    that renders the SDK's `CommandPalette` also counts.
    The shortcut list shows the bindings that hold now (no command in
    `hiddenCommands`, none the host hides or denies). Print… and Properties… follow
    `hiddenCommands` too; `fileMenu({ hidden })` leaves their rows out.
  - The frame reads threads when the document opens and when its KDM state version changes. For
    engines without a KDM state it follows the engine revision. When that revision also tracks view
    changes, pass a string or number such as `commentOptions={{ revisionKey: state.commentsKey }}`
    that changes for thread edits and changes to their anchors, including remote edits and undo.
    The frame coalesces reads during typing and waits for a drag to settle. A host that owns the
    comment UI can set `commentOptions.panel` to `false` to keep Mod+Alt+M for the kit.
    To give New Comment to the host composer, supply `selectionAnchor` and
    `onNew: (anchor) => host.service('comment.create', { anchor })` when the host
    offers that service and owns the composer. Mod+Alt+M and a parameterless
    `comment.add` then open it directly, even with `panel: false`. The panel's
    New Comment button uses the same callback. A null selection does nothing.
    Cancellation is quiet and other failures go through the editor's error reporter.
    The frame panel has the Kit UI id `panel:comments`. Put co-editing marks in
    `commentOptions.overlay` to draw them over the panel while open. `commentOptions` passes `filters`, `unreadIds`, `sort`, `searchable`, `people`,
    `renderReactions`, `renderMentions` and `onActivate` to Tessera's components. With `people`
    and no `renderMentions`, the frame suggests people as the person types in a comment field:
    `@` at the start or after a space lists those whose name holds what follows, Up and Down
    choose, Enter, Tab or a click writes `@Name `, Escape closes the list and keeps the text, and
    an `@` button (`${testId}-mention`) starts a mention. A Tessera whose comment field lists the
    people itself keeps its own list, and the frame's stays away. A kit that passes
    `renderMentions` keeps its own control; `MentionPicker` (with `mentionAt` and
    `mentionSuggestions`) is the frame's, for a kit's own comment field. When the host offers
    `people.mention`, the frame gives Tessera's components `searchPeople` instead, which asks the
    host (`{ query, limit: 20 }`) as the person types after `@`, and draws no list of its own
    (UI-V2). The mentions the comment field records (`{ person, name, start, length }`, UTF-16
    units of the text, KDM `CommentMention`) go to `comment.add`, `comment.reply` and
    `comment.edit` as `mentions` only when the command's schema takes `mentions` (an edit that
    takes the last one out sends `[]`), and `comment.list`'s `mentions` come back to the panel.
    Once a comment that mentions people is posted, a host that offers `people.notify` is told
    once: the people (at most 256), the text (at most 2,000 characters) and the thread's anchor;
    an edit tells only the people it adds, and a refused notice leaves the comment as it is. And `markers:
    'kit'` keeps the panel as it is when a marker is pressed: `markerProps(id, { rects })` then
    carries `renderThread`, the thread beside the marker. The comment box sends on Mod+Enter.
  - Export: `exportOptions.defaultScope` may be a function (of the selection),
    `extraActions` draws buttons beside Export, `formatDefaults` gives each format's own values, for what the
    person's last values do not say (a valid choice survives a format change, and an invalid one uses
    a valid format default or clears); `useExport().open({ format,
    scope, values })` starts the dialog there. A schema's `width` and `height` are one `size`
    field; a numeric `enum` is a choice whose value goes back as a number; a number with no default
    may be cleared. A running export stops, and writes nothing, when the host hides or denies
    `file.export`. When the person stops it (Stop, or Escape while it runs), the dialog stays with
    its values and the notice “Export stopped. No file was written.” shows; a kit draws no
    stopped notice of its own. Pass named sizes with `exportOptions.sizePresets`, for example
    `[{ id: 'wide', label: 'Wide', width: 1280, height: 720 }]`. Selecting Wide sends numeric
    `width` and `height`. Editing either dimension selects Custom. The frame passes
    `formatDefaults` to Tessera and submits the fields for the selected format (CM-F3).
  - Zoom: the frame draws the status bar's zoom control only when it is given `zoom` (with
    `canvas`); `zoomControl` passes `sliderMin`, `sliderMax` and `sliderWidth`.

## Upgrading from 0.5.2-stage.41

What changed for a kit editor between `@kitionstage/sdk@0.5.2-stage.41` and the 0.1.1 stage
builds, as the first kits met it. Move the JavaScript (`@kition/sdk`) and Rust (`kition-kit`,
`kition-kdm`) pins to the same SDK commit together: the editor's worker and the kit's session
speak one version of the KDM state and draft exchange.

- **File parameters are KitFiles handles.** `editor.run` lends a `file`-typed parameter to the
  engine through the host's file handles (`host.kitFiles`, [`KitFiles`](../sets/files.md)). In a
  host that serves KitFiles, a workspace path from `host.pick` is no handle: choose files with
  `host.kitFiles.pick` (or run the command without the parameter, and the editor asks); the
  failure says so. In a host without KitFiles the value goes to the engine as it is, read from
  the document's folder as before.
- **Two display modes.** Single line and Focus are gone (`FrameChrome`, the Focus bar, Cmd+\,
  `focusTool`, `LINE_MIN_WIDTH`, now `CLASSIC_MIN_WIDTH`); `ui.display` is `menus` or `classic`. A
  kit that used Focus for full screen shows its full-screen view itself (a command of its own and
  the browser's `requestFullscreen` on its own element, Escape to leave).
- **The zoom percentage is a field** with a menu (KitCommon CM-S2): tests that read the
  percentage read the input's value; its test ids are Tessera's (`kit-zoom` for the value,
  `kit-zoom-menu` for its arrow, `zoomControl.testIds` to name them); Mod+1 no longer zooms, and
  the zoom keys go to a command of the kit that binds them (CM-T4).
- **Command ids** follow the naming standard of 2026-11-25, and KitCommon replaces the export,
  comment and print ids it lists (`tools/check-common.mjs` names those a kit still has).
- **Keys.** The shared keys are defaults that a command of the kit keeps (CM-T4); the palette is
  Mod+Shift+P. A kit that listened for a key itself while a field of the frame had the keyboard
  binds it as a `frameKeys` entry with `inFields`. A kit that read the find match by wrapping
  `session.run` uses `useFrameFind()` or `findOptions.onMatch`.
- **A File menu alone.** A kit whose only tab was its own File drop-down passes `fileTab(editor)`
  and declares no `ui.display`.
- **Comments.** kit-editor's own `CommentsPanel` is gone: the frame draws Tessera's from
  `comment.list`, and the anchor is one structure (`{ ids?, field?, range?, point?, area?, page?,
  quote?, label?, time?, node? }`, `page` a string; no `object`).

## Unused requirement IDs

U6 to U9 and U8a are not used: no host draws kit editors, and engine tools
are U8b (`KitPointer 1.0`).
