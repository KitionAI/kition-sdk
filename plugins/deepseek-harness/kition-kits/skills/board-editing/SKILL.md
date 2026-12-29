---
name: board-editing
description: "Create, inspect, edit and check a board (.kboard) with the Kition Board kit's tools: shapes, sticky notes, text, connectors, frames, mind maps, whole diagrams laid out without coordinates, presets, layout, pages, and comments; `element.add` adds elements with their `frame`, `connector.add` joins two, `diagram.add` draws a flow chart from nodes and edges, `diagram.import` a Markdown outline or a Mermaid flowchart. Use when the user asks to make, read, change, review or fix .kboard files in this project."
---

<!-- Generated from kition-board agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

This plugin serves one tool set for every kit by default (KITION_KITS_UNIFIED): the
`board_<action>` tools this guide names are `mcp__kition__kit_<action>`, routed by the file's
extension (`board_run` is `mcp__kition__kit_run`, `board_check` is `mcp__kition__kit_check`).
With KITION_KITS_UNIFIED=false they are `mcp__kition__board_<action>`. Paths are relative to the
workspace folder.

The kit's file is the result: it is written in its own format, so it needs no conversion, Python
script or `office_render` / `office_convert` step. Look at it with
`mcp__kition__kit_inspect` (`preview: true` returns pictures) and check it with
`mcp__kition__kit_check`. Do not call `present` for it: the card at the end of the turn shows the
person the file, its pictures and its state.

# Board kit

The Board kit opens, edits and checks whiteboards (`.kboard`): pages of shapes, sticky notes, text,
connectors, frames, mind maps, pictures and cards that point at other files. An agent can add and
connect elements, draw a whole flow chart from nodes and edges without coordinates, group elements
in frames, build mind maps, manage pages, comment, and check the board for disconnected flow nodes,
elements outside their frame, overlaps, overflowing labels and broken cards and pictures.

<!-- agent-start -->
## Start here

One rule: name everything by the id you read, in the command's own parameter. An element is
`shape:…` and a page `page:…`; a command that works on a page takes `page`, one on elements takes
`id` or `ids`. A box is one `frame` `{x, y, width, height, rotation?}` in board units (px), read
and written the same: what `board_query` reads as `frame` `{x: 40, y: 60, width: 200, height: 100,
rotation: 15}`, a command takes as written. A point is `[x, y]`.

1. `board_create {"path"}` makes a board; `board_inspect {"path"}` lists its pages (`page:…`)
   and its `revision`. A step can make the page it writes on: `page.add {name}` with `as`.
   `board_query` reads elements: `frame`, `text`, style fields.
2. Write in one `board_run`: steps of `{command, params, as?}`. A step's `as` names the object it
   makes; a later step writes `"$name"` where it gives that id. Give your last `revision` as
   `basis`. A step that fails undoes the whole run.
3. `board_check {"path"}` and fix what it reports.

Make with `element.add {page, elements: [{kind, frame, text?, ...}]}` (`kind`: shape, text,
frame or stroke; a sticky note is a shape with `shapeStyle: "sticky"`), `connector.add {page,
start, end}`, `mindmap.addChild {id, text}`, `page.add {name}`, `comment.add {anchor, body}`.
Change with `element.transform` (where), `element.style` (look), `element.setText` (text),
`connector.setLabel`, `element.reparent` (into a frame), `edit.delete`.

```json
board_create {"path": "Plan.kboard"}
board_run {"path": "Plan.kboard", "steps": [
  {"command": "page.add", "params": {"name": "Plan"}, "as": "page"},
  {"command": "element.add", "params": {"page": "$page", "elements": [{"kind": "shape", "shapeStyle": "sticky", "frame": {"x": 0, "y": 0, "width": 200, "height": 200}, "text": "Idea"}]}, "as": "idea"},
  {"command": "element.add", "params": {"page": "$page", "elements": [{"kind": "shape", "frame": {"x": 400, "y": 50, "width": 160, "height": 100}, "text": "Ship"}]}, "as": "ship"},
  {"command": "connector.add", "params": {"page": "$page", "start": {"element": "$idea"}, "end": {"element": "$ship"}, "text": "build"}}
]}
board_check {"path": "Plan.kboard"}
→ {"diagnostics": []}
```

### When something is wrong

| The answer says | Do |
|---|---|
| it takes an element's `shape:…` id | give the id whole, as a read answered it |
| `page` is required | add `"page": "page:…"` to that step |
| a frame is `{ x, y, width, height, rotation? }` | write the box as one `frame` |
| element.set takes no `set.…`: it is changed with … | use the command it names |
| a command or parameter is a person's | use what the refusal names |
| makes one change per call | split the transform into steps |
| `basis` is out of date | `board_inspect` again and use its `revision` |
<!-- /agent-start -->

## Tools

| Tool | Does |
|---|---|
| `board_inspect` | The board's pages, with their ids and element counts, and its `revision`; `preview: true` adds a picture of the first page, `target: {"id": "page:…"}` with it a picture of that page |
| `board_query` | Reads elements: `follow: "pages.0.elements"` reads the first page's elements, with `fields` such as `kind`, `frame`, `text`, `parent`, `shapeStyle`, `start`, `end` |
| `board_commands` | The commands, each with its parameters |
| `board_run` | Runs command steps `{command, params, as?}` in order, as one change |
| `board_check` | What is wrong with the board, as diagnostics |
| `board_create` | Makes a new board with one page |
| `board_export` | Writes a page to a new PNG, SVG or PDF file |
| `board_draft_ready`, `board_draft_reopen` | Asks the person to review your draft, or takes it back |

Every tool takes `path`, the board's path in the workspace. With `draft: true` your edits go to
your draft of the board; only the person merges or discards a draft.

## Values

- **Ids**: `shape:…` for every element (shapes, texts, frames, strokes, connectors, pictures,
  cards, groups), `page:…` for a page, `thread:…` and `comment:…` for comments. Every create
  answers the new object's `{id}`, or `{ids}` in the order given when it makes several.
- **frame** `{x, y, width, height, rotation?}`: the top-left corner of the unturned box, its size,
  and its turn in degrees clockwise about its centre (absent: 0). Board units are pixels at 100 %,
  y grows down; the box is in the board's coordinates also inside a frame or a group. A text may
  leave out `width` and `height` to size itself to its letters. Frames and cards do not turn.
  `board_query` reads the same `frame` (`rotation` null when unturned; no `width` and `height` on a
  text that sizes itself), and it is written back as read.
  Strokes, connectors and groups have no frame: their points are theirs.
- **Points** are `[x, y]`: a stroke's `points`, a connector's `waypoints`, a free end's
  `{point: [x, y]}`, `offset`. An end on an element is `{element: "shape:…", anchor?: [ax, ay]}`,
  the anchor on its box from `[0, 0]` (top left) to `[1, 1]`; without it, the nearest side.
- **Colours** are `{preset}` with one of the board's nine colours, which follow the theme (`ink`,
  `gray`, `purple`, `green`, `orange`, `red`, `yellow`, `blue`, `white`), or `{rgb: "#RRGGBB"}`.
- **Style fields** (`element.style {ids, style}`, and in `element.add`): `strokeColor`,
  `fillColor`, `fillStyle` (none, solid, semi, pattern), `dashStyle` (solid, dashed, dotted),
  `strokeSize` (small, medium, large, extraLarge), `opacity` (0 to 1), `roundness` (px),
  `fontSize` (px), `fontFamily` (sans, serif, mono), `align` (left, center, right),
  `connectorKind` (straight, elbow, curved), `startArrowhead`, `endArrowhead` (none, arrow, dot,
  triangle, triangleOpen, diamond, diamondOpen, circleOpen, bar). Each element takes the fields
  its kind uses.
- **Text ranges** are `{start, end}` in characters from 0, the end not included (`text.mark`).

## Commands by task

| Task | Command |
|---|---|
| Add shapes, sticky notes, texts, frames, strokes | `element.add {page, elements}` |
| Join two elements | `connector.add {page, start, end, text?, waypoints?, style?}` |
| Move, size, turn, scale | `element.transform {ids, frame}` (one element) or `{ids, dx?, dy?}`, `{ids, rotateBy}`, `{ids, scaleX?, scaleY?}`: one change per call |
| Put into a frame or a group, or take out | `element.reparent {ids, parent, before?}`: `parent` a frame or group, or the page (`page:…`) for none |
| Stacking order | `arrange.bringToFront`, `arrange.bringForward`, `arrange.sendBackward`, `arrange.sendToBack` `{ids}` |
| Look | `element.style {ids, style}` |
| Text | `element.setText {id, text}`; marks `text.mark {id, range, mark, value?}` |
| A connector's label, ends, bends | `connector.setLabel {id, text, labelPosition?}`, `connector.bind {id, end, to}`, `connector.setWaypoints {id, waypoints}` |
| What an element is | `element.set {id, set}`: `key`, a stroke's `points`, `shapeKind`, `shapeStyle`, `textFormat`, `sourceRefIds` |
| Group | `arrange.group {ids}` → `{id}`; `arrange.ungroup {ids}` → `{ids}` |
| Align, distribute, stack | `arrange.align {ids, horizontal?, vertical?}` (horizontal: left, center, right; vertical: top, center, bottom; one or both), `arrange.distribute {ids, axis}`, `layout.stack {ids, axis, gap?}` |
| Delete, copy | `edit.delete {ids}`; `edit.duplicate {ids, page?, offset?}` → `{ids}` (onto another page with `page`) |
| Lock | `element.lock {ids, locked}` |
| A frame around its content | `frame.fit {id, padding?}` |
| Whole diagrams | `diagram.add {page, nodes, edges}`, `diagram.import {page, format, text}`, `diagram.addPreset {page, preset}`, `layout.apply {ids}` |
| Mind maps | `mindmap.addChild {id, text?, side?}`, `mindmap.addSibling {id, text?}` → `{id}`; `mindmap.collapse {id, collapsed}`; `mindmap.setDirection {id, direction}`; `mindmap.move {id, parent, before?}`; `layout.mindmap {id}` |
| Pages | `page.add {name?, before?}` → `{id}`; `page.rename {page, name}`; `page.duplicate {page}` → `{id}`; `page.move {page, before?}`; `page.delete {page}` |
| Pictures, cards | `image.insert {page, image, frame?}`, `card.add {page, file \| url, frame?}` |
| The board's title | `file.properties {set: {title}}` |
| Comments | `comment.list`, `comment.add {anchor, body}` → `{id}`, `comment.reply {id, body}`, `comment.edit {id, body}`, `comment.resolve {id, resolved?}`, `comment.move {id, anchor}`, `comment.delete {id}` (a comment, or a thread with all of its comments) |
| Undo your own step | `edit.undo`, `edit.redo` |

A mind map is shapes with `shapeStyle: "mindNode"` joined by branches: make its root with
`element.add`, then grow it with `mindmap.*`, which keep it laid out. A comment's `anchor` is
`{ids: ["shape:…"], point?: {x, y}, quote?}` on elements (the pin follows the first one; `quote`
is words of the first element's text the comment is about, as they read now) or
`{page: "page:…", point: {x, y}}` on a page. `comment.list` gives each thread's `anchor.page` as
the page it shows on now, and `orphaned: true` when its elements or page are gone.

## Examples

A frame holding two notes:

```json
board_create {"path": "Sprint.kboard"}
board_run {"path": "Sprint.kboard", "steps": [
  {"command": "page.add", "params": {"name": "Sprint"}, "as": "page"},
  {"command": "element.add", "params": {"page": "$page", "elements": [{"kind": "frame", "frame": {"x": 0, "y": 0, "width": 640, "height": 320}, "text": "Sprint 12"}]}, "as": "sprint"},
  {"command": "element.add", "params": {"page": "$page", "elements": [{"kind": "shape", "shapeStyle": "sticky", "frame": {"x": 40, "y": 60, "width": 200, "height": 200}, "text": "Login page"}]}, "as": "login"},
  {"command": "element.add", "params": {"page": "$page", "elements": [{"kind": "shape", "shapeStyle": "sticky", "frame": {"x": 300, "y": 60, "width": 200, "height": 200}, "text": "Search"}]}, "as": "search"},
  {"command": "element.reparent", "params": {"ids": ["$login", "$search"], "parent": "$sprint"}}
]}
board_check {"path": "Sprint.kboard"}
→ {"diagnostics": []}
```

A mind map, and a second page with a comment:

```json
board_create {"path": "Trip.kboard"}
board_run {"path": "Trip.kboard", "steps": [
  {"command": "page.add", "params": {"name": "Trip"}, "as": "page"},
  {"command": "element.add", "params": {"page": "$page", "elements": [{"kind": "shape", "shapeStyle": "mindNode", "frame": {"x": 0, "y": 0, "width": 160, "height": 60}, "text": "Trip"}]}, "as": "trip"},
  {"command": "mindmap.addChild", "params": {"id": "$trip", "text": "Tickets"}},
  {"command": "mindmap.addChild", "params": {"id": "$trip", "text": "Hotel"}, "as": "hotel"},
  {"command": "mindmap.addChild", "params": {"id": "$hotel", "text": "Near the station"}},
  {"command": "page.add", "params": {"name": "Budget"}, "as": "budget"},
  {"command": "element.add", "params": {"page": "$budget", "elements": [{"kind": "text", "frame": {"x": 0, "y": 0}, "text": "Budget: 900 euros"}]}, "as": "total"},
  {"command": "comment.add", "params": {"anchor": {"ids": ["$total"]}, "body": "Does this include the train?"}}
]}
board_check {"path": "Trip.kboard"}
→ {"diagnostics": []}
```

Changing what is there: read the elements, then write by their ids.

```json
board_create {"path": "Steps.kboard"}
board_run {"path": "Steps.kboard", "steps": [
  {"command": "page.add", "params": {"name": "Steps"}, "as": "page"},
  {"command": "element.add", "params": {"page": "$page", "elements": [{"kind": "shape", "frame": {"x": 0, "y": 0, "width": 160, "height": 100}, "text": "Draft"}]}, "as": "draft"},
  {"command": "element.transform", "params": {"ids": ["$draft"], "dx": 200, "dy": 0}},
  {"command": "element.style", "params": {"ids": ["$draft"], "style": {"fillColor": {"preset": "green"}, "fillStyle": "solid"}}},
  {"command": "element.setText", "params": {"id": "$draft", "text": "Final"}},
  {"command": "file.properties", "params": {"set": {"title": "Release steps"}}}
]}
board_check {"path": "Steps.kboard"}
→ {"diagnostics": []}
```

## Checks

`board_check` lists what is wrong with the board. Each diagnostic has a stable `code`, a
`severity`, a `message`, a `target` and, for some, a `fix`: a command step to run as it is. Act on
the code, not on the message, and run a `fix` only when it is what the person asked for. There is none
where what it would change is locked; the message says so. A diagnostic's `target`
(`{objectId, part}`) is also a view: `board_inspect {"preview": true, "target": …}` with
the target as it is draws that element on its page.

- `board.outside-frame`: an element reaches outside the frame that holds it. `frame.fit {id}` on
  the frame, or move the element.
- `board.disconnected-node`: a flow node has no connector. Connect it with
  `connector.add {page, start: {element}, end: {element}}`.
- `board.overlap`, `board.overlapping-label`: two flow nodes or two texts overlap. The `fix` puts
  one after the other (`layout.stack`); for a whole diagram, `layout.apply {ids}` on its elements.
- `board.connector-crosses-node`: a connector crosses a node. `layout.apply {ids}` on the diagram's
  elements, or move the node with `element.transform`.
- `board.label-overflow`: a label does not fit its box. Shorten it, or give the shape a larger
  `frame`.
- `board.missing-glyphs`: a text has characters no font of the kit has (an emoji, Arabic, Hindi), each an
  empty box in a preview or an export. The message names them: write the text without them.
- `board.dangling-binding`: a connector end names an element that is gone.
  `connector.bind {id, end, to}`, with `to` what the end should reach (`{element}`).
- `board.missing-label`: a node has no label. `element.setText {id, text}`.
- `board.card-target-missing`: a card's file is gone. `card.setTarget {id, file}`, or `edit.delete`.
- `board.image-no-asset`: a picture is not there. `image.insert` it again, or `edit.delete`.
- `board.empty-frame`: a frame holds nothing. Put elements in it, or `edit.delete`.
- `board.invalid-value`: a stored value the schema does not allow; `target.path` names the field. Set
  the field to a value its command takes.
