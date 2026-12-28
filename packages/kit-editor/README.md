# @kition/kit-editor

The SDK for a kit's editor: the web app a kit ships (`ui.entry`), which a host shows in an iframe
over [the Kit UI protocol](https://github.com/KitionAI/kition-sdk/blob/main/docs/platform/reference/ui-protocol.md). It holds the kit's side
of the protocol (host connection, document session, leases, conflicts), the editor frame
(`EditorFrame`: top bar, display modes, ribbon, tool rail, panels), the engine canvas and its
tools, and comments and presence. `@kition/base/host` is the host's side; `@kition/base/protocol`
holds the messages both send.

The components are Kition Tessera's (`@kition/tessera`: `@kition/tessera/ui`, with
`@kition/tessera/icons` and `@kition/tessera/tokens`); see Tessera's docs for each component.

## Import from kit-editor

A kit editor depends on `@kition/base/editor` only. It re-exports every Tessera component under
its usual name, wires them to the Kit UI protocol (the host's theme, locale, hidden and disabled
elements, host buttons), and loads Tessera's stylesheet from its own.

Icons come from `@kition/tessera/icons/react` when the kit lists it in package.json, or from
kit-editor's `TesseraIcons` namespace otherwise. Bundlers keep only the icons a kit uses.

```ts
import '@kition/base/editor/styles.css'
import { Button, RibbonGroup, RibbonButton, NumberField, TesseraIcons } from '@kition/base/editor'
import { LayersIcon } from '@kition/tessera/icons/react' // or TesseraIcons.LayersIcon
```

## Icons for engine commands

Ribbons and menus built from engine commands get their icons from kit-editor's rules: a
command's verb first (`edit.undo`, `layer.mergeDown`), then what it acts on, then the neutral
command mark. A kit names icons for the commands the rules cannot read in
`web/src/commandIcons.ts`, imported once from `main.tsx`.

```ts
import { registerCommandIcons } from '@kition/base/editor'
import { DimensionAlignedIcon, FilletIcon } from '@kition/tessera/icons/react'

registerCommandIcons({
  dimaligned: DimensionAlignedIcon,
  fillet: FilletIcon,
})
```

## Engine overlays in the kit's style

`useEngineTools` draws the overlays an engine tool answers with (marquee, path, marching ants,
line, anchor, handle, label, measure, highlight, swatch) over the canvas, in Kition's style by default. A kit
that needs its own look passes either or both of these options (keep them stable: module
constants or memoized values, since a new object redraws):

- `overlayStyle` (`OverlayStylePatch`): changes to `DEFAULT_OVERLAY_STYLE` per overlay kind:
  the accent, surface and ink colours, the font, the marquee's fill, opacity, stroke, width,
  dash and whether the stroke lies inside, line and path widths and dashes, anchors' shape
  (`square` with a corner radius, or `circle`), default size, fill and ring width, handles'
  radius, fill and ring, marching ants' dash, speed and gap colour, labels' font, offset, text
  colour and box (fill, border, padding, radius; none by default), the measurement pill's fill, text colour,
  font, padding, height, radius, offset and alignment, and swatches' size, radius and rings.
- `drawOverlay` (`OverlayDrawer`): called for each overlay with an `OverlayDrawContext` (the
  2D context on its own saved state, `toScreen` for document points, the `view` with its zoom,
  the resolved `style`, every overlay of the frame with this one's `index`, a `frame` scratch
  object shared by the frame's calls, and `drawDefault`). It returns `true` when it drew the
  overlay; kit-editor draws the others in the style.

```ts
const STYLE: OverlayStylePatch = { accent: '#00875f', marquee: { fillOpacity: 0.1, dash: [], inside: true } }
const draw: OverlayDrawer = (overlay, { context, toScreen }) => {
  if (overlay.kind !== 'handle') return false
  const p = toScreen(overlay.x, overlay.y)
  context.fillStyle = '#ffffff'
  context.strokeStyle = overlayCss(overlay.color)
  context.beginPath()
  context.arc(p.x, p.y, 3.5, 0, Math.PI * 2)
  context.fill()
  context.stroke()
  return true
}
const tools = useEngineTools(session.tool, ready, session.change, { initial: 'move', overlayStyle: STYLE, drawOverlay: draw })
```

`drawEngineOverlays(overlays, style, draw)` and `drawOverlayInStyle` are the same drawing as a
plain `RasterDecoration`, for a kit that draws overlays from elsewhere.

## Gestures and the canvas

- The canvas gives a tool's pointers `ctrl` (Control itself; `meta` is Command or Control) and a
  press its `clicks` (1 to 3); engine tools get them as `mods.control` and the press's `clicks`.
  The pointer leaving the canvas with no gesture held reaches the engine as `pointerLeft(zoom)`
  when it has one.
- While the engine answers, a waiting drag sample gives way to the next one; `useEngineTools`'s
  `keepsDragSamples(toolId)` keeps every sample of a tool (a pencil's stroke).
- During a gesture (the tool's answers `busy`, before the settled release) the changes it makes
  say so (`KitChange.gesture`): the tool's state and the disabled commands are not asked again
  after each step, only after the release. `useKitDocument`'s `quietGestures` also stops the
  engine reading `inspect()` at each step (`info.inspected` stays as it was until the release),
  for a kit whose panels take live numbers from the tool's answers.
- `useEngineTools` gives the same object until one of its parts changes.
- A pan past the painted frame shows at once, the part it uncovered blank until the strip renders;
  only a jump past every painted pixel keeps the old frame in place until the new one lands. A whole
  render with a frame on screen (an edit, an undo, a zoom) renders the view alone, and the margin
  past it once the canvas has been still for 120 ms, a quarter of the view at a time. Frames lie
  on whole device pixels at every zoom, and the view on screen is placed on one; `onView` and
  `view()` report that placed view, so a kit's own overlays land on the pixels drawn.
- A tool's `hover` may answer a CSS cursor (`text` over text, `move` over a comment): the canvas
  shows it until the next hover, the pointer leaving or another tool, with no new tool object.
  `KitGesture`, `KitToolContext` and `KitOverlay` are exported for writing tools.
- A wheel over the HTML a kit lays over the canvas (`KitDocumentCanvas`'s `children`) scrolls and
  zooms the document as over the canvas; one a child takes (default-prevented) or a scrolling
  element in it can still scroll by stays the child's.
- Marching ants (the engine's `ToolOverlay::Ants`, overlay kind `ants`) move along their path at
  `overlayStyle.ants.speed` CSS pixels a second: while one is shown the canvas redraws the overlays
  on a timer (`useEngineTools`'s `animated`), and an idle canvas without them does not redraw.
- `wheelPan` (on `KitDocumentCanvas` and `KitCanvas`) says where a wheel's scroll takes the view
  (`KitWheelPan`: the deltas, the view, and the top-left the canvas would pan to); it answers the
  top-left to pan to (a sheet's whole rows), or null to pan as usual. Cmd or Ctrl with the wheel
  still zooms.
- `edgeScroll` (`KitEdgeScroll`) scrolls the view while a held gesture's pointer is past the edge
  of the canvas's scrolling part (the canvas without the document's pinned bands): every frame,
  the pointer still or not, at `speed(over, axis)` CSS pixels a second, sending the gesture's move
  again from the pointer's last place; `ways(view)` limits the directions (a column resize does
  not scroll back), `hold` holds the pointer the gesture is given just inside the edge, and
  `onEdge(past)` tells the kit how far past the edges the pointer is, then null once when it is
  back. Past the left or top edge counts only while the view can go back that way. Off by default.
- A mouse wheel's notch with Cmd or Ctrl zooms `WHEEL_NOTCH_ZOOM` (1.2) times, at most five
  notches an event, and a trackpad pinch continuously. `wheelZoom(zoom, { notches, direction,
  deltaY })` (on `KitDocumentCanvas` and `KitCanvas`) answers a kit's own steps (the next multiple
  of 10% a notch); `wheelNotches(event)` and `defaultWheelZoom` are exported.
- A right-click on the canvas calls the tool's `contextMenu(pointer)` in document pixels; on a Mac
  a click with Ctrl held is one too, and no press, for a tool that has one. The browser's menu
  never opens there. `useEngineTools`' `onContextMenu(at, answer)` gives the engine the right-click
  as a press and a release with `button: "secondary"` (`ToolPointer::button`), in the order of the
  input, then calls it with the release's answer, where the kit opens its menu (the engine chose
  what the menu is for, selecting what was under the pointer). A press's `clicks` reach the engine
  as `ToolPointer::clicks` (3: a triple click).
- An answer with `takesKeys` (`KitTools::takes_keys`) gives the tool the editing keys (arrows,
  Home, End, Enter, Tab, Delete, Backspace) though it is neither busy nor taking text; Escape stays
  the frame's. Keys to the tool carry `mods.control` apart from `mods.command`, so a Mac's
  Ctrl+Arrow is not its Cmd+Arrow.
- An input method's composition in the text sink reaches the tool as `toolPreedit(text, cursor,
  zoom)` (`KitTools::preedit`; `TextSink`'s `onCompose`, `useEngineTools`' `compose`), ended with
  the empty text before its finished text comes as `toolText`. An answer's `caret` (`{ x, y,
  height }` in document pixels, `KitTools::caret`) is `useEngineTools`' `caret` while the tool
  takes text, and the canvas keeps the text sink on it (one line as tall as the caret) as the view
  moves, so the candidate window opens under the caret's line.
- `tools.select(id, { locked: true })` chooses a tool locked (Lock Drawing Mode: it stays for one
  object after another until Escape or another tool, `KitTools::lock_tool`); `tools.locked` says
  whether the engine keeps it (`toolLocked`).
- A damage of the empty area at the origin (`ToolDamage::NONE`) repaints nothing: the answer moved
  the document's state, not its pixels. `useKitSession` takes `quietGestures` too.
- `useEngineTools`' `quietAnswers` keeps the tool's answers out of the caller's state: `decorate`
  stays one function drawing the latest answer's overlays, which the canvas redraws as each answer
  comes (`answers`: `get()` and `subscribe(listener)`), and the result changes only with the
  cursor, whether the tool takes text, its caret, its lock or the marching ants.

## Keys, reads and the frame

- A Cmd or Ctrl shortcut the list of what can run calls disabled is asked of the engine while that
  list may be behind it (`editor.listBehind()`: not read for the last change yet, or commands and
  tool events on their way): Cmd+Z right after an edit undoes it. Copy, cut and paste keep their
  clipboard event. With the list current, the key keeps its default.
- An agent's `ai/run` step whose command only reads (the catalog's `mutates: false`; Undo and Redo
  always count as edits) runs with `reads: true` (`KitRunOptions`): when it moved nothing `info`
  holds, the change counter stays, so the person's text selection and find matches kept per change
  stay too, and nothing repaints or reaches the host.
- A key pressed while the page's body holds the keyboard goes to the shell's `keyboardHome()` (the
  frame by default) with the key, once; copy, cut and paste only move the keyboard there. It is
  heard as the key bubbles to the document, after a kit's own listeners.
- `onFit` says what the status bar's Fit and Cmd+0 fit (a pager's current page).
- `editor.query` asked before the document opened (a ribbon drawn before the engine answers)
  waits for it and answers once it is open; null only if it fails to open or the editor closes.
- A bare Home and End are command shortcuts as Page Up and Page Down are (a tool that takes keys
  has them first), and a command runs from each of its keys: its `shortcut`, which menus show, and
  its `moreShortcuts` (`KitCommand::more_shortcuts`; `commandShortcuts(command)` lists them).
- `zoomKeys` says who has Cmd+0, Cmd+= and Cmd+-: `frame` (the default) fits and zooms before any
  command; `commands` lets a command whose shortcut is one of them run first (a sheet's Hide
  Columns on Cmd+0) and zooms only for a key no command has; `none` never zooms by key.
- `ctrlShortcuts: 'primary'` presses a command's `Ctrl+…` shortcut with Ctrl off a Mac, the main
  modifier there (by default it is the Control key, which no key off a Mac matches); a `Cmd+…`
  shortcut of the same key wins. On a Mac `Ctrl` is the Control key either way.
- `commandDialog` (`CommandDialogOptions`) shapes the parameters dialog: `label(param, command,
  schema)` and `choice(param, value, command)` name fields and enum choices in the person's
  language, and `structured` gives a list one field an item (Add, Remove), a list of named
  numbers (`[x, y]`) a field each, a list of choices a check box each and an object a field per
  property, instead of one JSON text box. A list of objects stays a JSON text box.

`KitDocumentCanvas` draws a kit's `decorateUnder` under the overlays and its `decorate` over
them, so canvas chrome can sit on either side (grids and frame labels under the selection, a
size pill and rulers over it). When the view zooms, the active engine tool is asked for its
state again, so overlays the engine sizes in screen pixels follow the zoom.

An engine that paints the area around its document itself (the pasteboard around pages, slides
or spreads) cannot be reached by CSS. `useEngineBackdrop(doc, canvas)` gives it the theme's
`--kit-canvas` as `#rrggbb` through its `setBackdrop` engine extra when the document opens and
again on every theme change (`applyTheme` writes the tokens on the root's style and marks its
`data-color-scheme`), then repaints `canvas`; `{ method, token, root }` name another engine extra,
token or element. `canvasColor(root?, token?)` is the resolution it uses: any CSS colour the host
sends (Kition sends `hsl(...)`) as `#rrggbb` through a 2D canvas, `null` when it is unset, not a
colour, or not opaque. Only the on-screen editor sets a backdrop; previews, export and print keep
the engine's own.

## Long paged documents

- **Saved again after undo** is the engine's: the editor's Save, its unsaved mark and the host's
  tab follow the engine's `dirty`, so an engine that compares with its saved point (undone back to
  it, not dirty) shows saved.
- **Click counts to five.** A press's `clicks` goes 1 to 5 (`MAX_CLICKS`: word, line, paragraph or
  page, everything), then 1 again, and takes the system's count where the press carries one
  (WebKit), so a double click then a triple click count 1, 2 and 1, 2, 3.
- **Scroll into pages not drawn yet.** `scrollAtOnce` on `KitDocumentCanvas` (and `KitCanvas`)
  moves a scroll past every painted pixel at once; `placeholder` (a `RasterDecoration`) is drawn
  under the document's pixels in every frame, so the pages' outlines show where the render has not
  landed yet.
- **Damage after the command.** `KitRunOptions.damageAfter` names what a command changed once it
  ran: `'answer'` reads the answer's `damage` (`{ x0, y0, x1, y1 }`, the empty area at the origin
  for none), or a function of the answer gives the area; an answer naming none repaints the
  `damage` given before the run.
- **A value under the hand is one step.** A dialog's preview or a drag shows each value by running
  its command in place of the last one: `run(command, params, null, { replaces: live })`, with one
  `live: KitLiveStep = { step: null }` for the whole gesture. Wait for each value's `run` before you
  send the next: it is the answer that sets `live.step`. The engine takes back the step the
  last value made and runs the command in one turn, so no scroll or panel draws the document
  without either. Only that step is taken back, by the number the engine gave it, and only while it
  is the person's last: a step the person made since stays, and so does the value before it, under
  the next one. A view change, a co-editor's change or an agent's step neither goes nor
  stands in the way. `takeBack(live)` gives the value up (Cancel, Escape). Neither leaves anything
  to Redo. The kit's engine answers `undoStep()` and `takeBackStep(step)` for it (engine contract
  E14b); without them `replaces` is refused.
- **Submenus of other controls.** A `SubMenu` in a `ContextMenu` may hold a `ColorGrid` (a
  Colour submenu): a swatch's click picks it and closes the menu, and the keyboard opening the
  submenu (Right, Enter, Space) moves to the first swatch.

## Files through the host

A kit never names a path: files beyond its document come through the host (Kition platform
KitFiles 1.2; Kit UI protocol section 7g), and the development host (`@kition/base/dev-host`, a
kit's `dev.html`) serves the same requests in a plain browser. `connectHost().kitFiles`:

- `pickBytes({ purpose, accept, multiple?, keep? })`: the host's picker, each chosen file read
  whole: `[{ name, mime?, bytes, handle, version }]`, empty when the person cancelled. The handles
  are released once read unless `keep`.
- `saveBytes({ purpose, suggestedName, mime?, bytes })`: saved where the person says (the host's
  save dialog), or beside the document without a picker; the written file's stat, or null.
- `saveFiles(files, { purpose })`: several files into a folder the person chooses (the manifest's
  `files.folders`), each under an unused name; the stats, or null.
- `openDocument({ bytes, name, mime? } | { handle }, { placement? })`: opens bytes as a new,
  unsaved document of the host in a new tab (a first save asks where), or the file a handle names;
  whether it opened. `canOpen` says whether the host can (`files-open`).
- `canPick`, `canPrint`, `served` say what the host serves; hide what needs a missing one.

A command whose parameters are typed `file` (`kition_kit::files::FileParam`, KHP A28) runs
through the host by itself: the editor asks the picker for each file the call does not give (at
once when files are all it needs, else from a Choose… or Save as… button in the parameters
dialog), lends the files it reads to the engine under their handles for the run (E15, so
`kition_kit::host::read_range(handle, …)` answers them), writes the outputs it answers (E16) to the
handles it was given, its folder, or beside the document, and releases the handles it asked for.

## Paste from a menu, and dropped files

Cmd+V reaches a kit as the browser's `paste` event, carrying the copied files. A Paste command of
the kit's own (menu, ribbon, context menu) gets no such event: a page cannot start one, and
`navigator.clipboard.read()` answers a file copied in a file manager as the file's icon. Run that
command through `pasteFromMenu`, and the kit's `paste` handler takes it exactly as it takes Cmd+V:

```ts
import { pasteFromMenu } from '@kition/kit-editor'

async function paste() {
  // The clipboard as a `paste` event on the focused element (or where the person last was, or the
  // text sink); `false` when it is empty or no handler took it: paste the kit's own copy.
  if (!(await pasteFromMenu(host))) await engine.run('edit.paste')
}
```

- `pasteFromMenu(host, target?)` reads the clipboard (`readClipboard`) and dispatches a `paste`
  event (it bubbles; a handler cancels it) whose `clipboardData` holds the files, `text/plain`
  and `text/html`. It answers `true` when a handler cancelled the event or a text field got the
  text. Call it from the command's click or key handler.
- `readClipboard(host)` answers `{ files, text?, html? }` or `null`: through the host's optional
  `clipboard.read` service (Kit UI protocol section 7k; the copied files themselves) when the
  host offers it, else `navigator.clipboard.read()` (pictures, text, HTML) and `readText()`.
- `connectHost` installs `guardFileDrops`: a file dragged over or dropped on the frame where no
  handler of the kit called `preventDefault` is refused (the cursor shows no drop), so the
  browser never opens it in place of the editor. It runs after the kit's own handlers (an
  element's, the document's, the window's, added before or after it), so a drop target keeps
  working: cancel `dragover` and `drop` where you take files. A handler that only stops
  propagation leaves the drop to the browser; dragged text and file inputs are left alone.

## Kition Desktop's host actions

What a web editor cannot do itself and Kition Desktop can (Kition platform KitHostActions 1.0; Kit
UI protocol section 7j, `host/action`, each listed as `action:<id>`). `connectHost().hostActions`
checks the capability before it asks: for an action the host does not list, a helper throws
`KitHostActionUnavailable` (`isHostActionUnavailable(error)`), so the kit falls back; a host's
refusal is a `KitRpcError` (`hostRequestErrorReason`: `not-allowed`, `no-gesture`, `not-found`,
`failed`). Send each from a click or key handler, except `beforeClose` and `policy`.

- `canPrint`, `printers()`, `printerOptions(printer)`, `submitPrint({ bytes, printer, copies?,
  pages?, paper?, tray?, duplex?, grayscale?, orientation?, … })`: the kit's own print dialog.
  Without `canPrint`, print the same PDF with `kitFiles.print` (the system's dialog).
- `canBeforeClose`, `beforeClose(command, params?)`, `beforeClose(null)`: a command of the kit the
  host runs before the document closes, then saves.
- `canSign`, `signIdentities()`, `signDigest({ identity, digest, hash, purpose? })`: the system's
  identities sign a digest the kit computed, after the host's own confirmation; null when the
  person declined. Without it, sign with a `.p12` file.
- `canMail`, `mail({ bytes, name, subject?, to? })`: a new message in the person's mail app.
- `canScan`, `scanners()`, `scan({ scanner?, source?, color?, resolution? })`: scanned pages as images.
- `canConvertToPdf`, `convertToPdf({ multiple? })`: PDFs of files other kits make.
- `policy()`: the administrator's defaults and locked names; empty without them.
`fileParams(command)`, `pickFileParam` and `runWithFiles` are the same steps for a kit's own
controls.

## Rules for kits

- Draw every colour, radius, and shadow from the theme tokens (`var(--kit-*)`), never literal
  values, so the host's theme and skins reach your editor. An engine's own pasteboard follows
  `--kit-canvas` through `useEngineBackdrop`.
- Pass icon sizes and `strokeWidth={ICON_STROKE}` from kit-editor; never a number of your own.
- New icons go into Tessera (`packages/icons/svg/`, its `docs/icon-style.md`), not into the kit.
- Give elements a Kit UI id (`uiId`, `RibbonGroup id`) so hosts can hide or disable them.

## A new kit

`tools/new-kit-ui.mjs` scaffolds a kit editor on `@kition/base/editor` and `@kition/tessera`.

```sh
node tools/new-kit-ui.mjs --repo ../kition-mykit --id kit.mykit --name MyKit --crate mykit \
  --module kition_mykit_kit --class MyKitDocument --sample sample.mykit --accept .mykit --port 5300
```

<!-- kition-family:begin (generated by kition-sdk from templates/community/repositories.json, its family; edit the data there, not this text) -->
## Part of the Kition SDK

`@kition/sdk/editor` is a package of the [Kition SDK](https://github.com/KitionAI/kition-sdk) ([its source](https://github.com/KitionAI/kition-sdk/tree/main/packages/kit-editor)), which lets you put Kition's editors in your product, and give the same files to your AI agent. Guides and reference: [developer.kition.ai](https://developer.kition.ai).

## The Kition family

Kition is the open pro suite for AI: 16 kits, editors that people and AI agents use on the same files, and the products around them ([all repositories](https://github.com/KitionAI)).

| Product | What it is | Links |
| --- | --- | --- |
| Kition Desktop | The open pro suite for AI: 16 editors and an agent in one desktop app | [GitHub](https://github.com/KitionAI/kition) · [kition.ai](https://kition.ai) |
| **Kition SDK** | Put Kition's editors in your product, and give the same files to your AI agent | [GitHub](https://github.com/KitionAI/kition-sdk) · [developer.kition.ai](https://developer.kition.ai) |
| `kition` command line | Install kits on demand and run them for your agent: `npx @kition/cli` | [developer.kition.ai](https://developer.kition.ai) · [Guide](https://github.com/KitionAI/kition-sdk/blob/main/docs/sdk/cli.md) |
| Kition One | A self-hosted team workspace built on Kition's kits, with real-time co-editing | [one.kition.ai](https://one.kition.ai) |
| Kit Harness Protocol (KHP) | The open protocol between a kit and its host | [GitHub](https://github.com/kitharness/kitharness) · [kitharness.org](https://kitharness.org) |
| Kition Tessera | The design system for kits | [GitHub](https://github.com/KitionAI/kition-tessera) · [tessera.kition.ai](https://tessera.kition.ai) |
| Kition Showcase | Sample files for every kit | [GitHub](https://github.com/KitionAI/kition-showcase) |
| Kition Universe | A 3D map of the kits and what they make | [GitHub](https://github.com/KitionAI/kition-universe) · [universe.kition.ai](https://universe.kition.ai) |
| Kition Resources | The open fonts and the recordings of instruments the editors use | [GitHub](https://github.com/KitionAI/kition-resources) |

| Product line | Kits |
| --- | --- |
| Office | [Note](https://github.com/KitionAI/kition-note) · [Table](https://github.com/KitionAI/kition-table) · [Board](https://github.com/KitionAI/kition-board) · [Doc](https://github.com/KitionAI/kition-doc) · [Sheet](https://github.com/KitionAI/kition-sheet) · [Slide](https://github.com/KitionAI/kition-slide) · [PDF](https://github.com/KitionAI/kition-pdf) · [HTML](https://github.com/KitionAI/kition-html) |
| Design | [Photo](https://github.com/KitionAI/kition-photo) · [Vector](https://github.com/KitionAI/kition-vector) · [Layout](https://github.com/KitionAI/kition-layout) · [Design](https://github.com/KitionAI/kition-design) |
| Media | [Film](https://github.com/KitionAI/kition-film) · [Motion](https://github.com/KitionAI/kition-motion) |
| Engineering | [CAD](https://github.com/KitionAI/kition-cad) · [Scene](https://github.com/KitionAI/kition-scene) |

## License

Apache-2.0 ([LICENSE](https://github.com/KitionAI/kition-sdk/blob/main/LICENSE)).
<!-- kition-family:end -->

## Sound

`@kition/base/editor/sound` plays what an engine renders and records from the microphone. It needs
neither React nor a document, so a kit's unit tests load it as it is.

`SoundPlayer` plays a `SoundSource`, which is read half a second at a time a little ahead of what is
heard. The sound's clock is the clock of the play: `elapsed()` is what has come out of the speakers, and
`position()` says where in the source that is, so pictures follow the sound; without an output that
runs, or on a page that can have none, wall time goes on in its place and `onFailure` says so. A source
with a `loop` goes round it without a gap, as long as it is read in time. `changed()` says that the
source sounds different now, after an edit, or has another end or loop: it is read again from where the
play is, and the old sound is heard until the new one is there. `onChunk` hears every stretch with the time it is heard at, for a meter.
`wholeSound(samples, channels, rate)` is the source of a sound that is all there. A sound of any rate
plays as one; the engine need not know the output's.

```ts
import { SoundPlayer } from '@kition/base/editor/sound'

// In the press that starts it: a browser lets a page be heard only then.
const player = new SoundPlayer({ onFailure: (why) => report(why) })
player.start({ rate: 48_000, end: duration, read: (at, frames) => doc.invoke('mixAudio', at, frames) }, from)
```

`Microphone` records on the context that something plays on, so that a take says when it was sung:
its `at` is on that context's clock, with the way out to the loudspeaker and in from the microphone
taken off. `take.wav(from, to)` is the recording as a WAV file of 24 bits, cut where the kit needs it.
The microphone is on from `open` to `close`, and the browser shows that it is.

```ts
import { Microphone, microphoneFailure } from '@kition/base/editor/sound'
import worklet from '@kition/base/editor/sound/microphone.js?url&no-inline'

player.awake = true
const microphone = await Microphone.open(player.context, { worklet, onLost: finish, signal })
microphone.record()
const take = await microphone.stop()
microphone.close()
player.awake = false
```

Aborting `signal` calls the opening off, also while the person is asked. How exact `at` is depends on the
latency the browser gives for the output and the microphone; one that gives none counts as no latency.

A take is not in the document before it ends, so the kit tells the session of it:
`const release = session.hold(finish)`. Until `release()`, the host hears of unsaved work, a file that
changed on disk does not replace the document unasked, and a save that the person or the host asks for
first awaits `finish()`, which ends the take and puts it into the document. Autosave leaves it alone.

The worklet is a file of the kit's package (`no-inline`), as the Content-Security-Policy of the pages
kits run in allows no other script. A `SoundPlayer` whose context a microphone uses is kept `awake`.
`microphoneFailure(error, t)` says in the person's language why there is no microphone; the words, and
`microphoneLost` and `microphoneHeadphones`, are the shell's. A host lets a kit record with
`microphone` in the frame's `allow` (`FRAME_ALLOW` has it), on a page that is secure.
