---
name: vector-editing
description: "Create, inspect, edit and check a vector drawing (SVG or .kvector) with the Kition Vector kit's tools: shapes, paths from SVG path data, fills and strokes, gradients, text, groups, combining shapes, alignment, artboards, layers, swatches, graphic styles and symbols. Use when the user asks to make, read, change, review or fix SVG or .kvector files in this project."
---

<!-- Generated from kition-vector agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

This plugin serves one tool set for every kit by default (KITION_KITS_UNIFIED): the
`vector_<action>` tools this guide names are `mcp__kition__kit_<action>`, routed by the file's
extension (`vector_run` is `mcp__kition__kit_run`, `vector_check` is `mcp__kition__kit_check`).
With KITION_KITS_UNIFIED=false they are `mcp__kition__vector_<action>`. Paths are relative to the
workspace folder.

The kit's file is the result: it is written in its own format, so it needs no conversion, Python
script or `office_render` / `office_convert` step. Look at it with
`mcp__kition__kit_inspect` (`preview: true` returns pictures) and check it with
`mcp__kition__kit_check`. Do not call `present` for it: the card at the end of the turn shows the
person the file, its pictures and its state.

# Vector kit

The Vector kit opens, edits and checks vector drawings: an SVG carrying the drawing's editing data
(what Kition creates, saved as itself) or a `.kvector`. An SVG another program made is read, checked
and exported, and no step changes it: the person saves it as a `.kvector` in their editor first. The
tools open no other file: an `.ai` or `.eps` opens only in the person's editor, which saves it as a
`.kvector` for the tools to open. An agent draws shapes and paths, places
pictures, sets text and aligns and indents its paragraphs, paints fills and strokes with colours,
gradients and swatches, groups, stacks, aligns and combines objects, works with layers, artboards,
graphic styles and symbols, checks the drawing and exports it to SVG, PDF or PNG.

<!-- agent-start -->
## Start here

One rule: everything has one id and one way to write each value. An object is `shape:<n>`, a layer
`layer:<n>`, an artboard `artboard:<n>`, a swatch `swatch:…`; a command names what it acts on in
its own `ids` (or `id`), never by a name, a number or a selection. What `vector_inspect` reads is
what the commands take: a box is `frame` `{x, y, width, height, rotation?}`, a point `[x, y]`, a
path its SVG `d`, paints are the lists `fills` and `strokes` (bottom first), each item one paint
`{color}`, `{gradient}`, `{swatch}` or `{none: true}`. Lengths are px, `y` grows down, angles are
degrees clockwise, ratios 0 to 1.

1. `vector_create {"path"}` for a new drawing (one 1920 × 1080 artboard, `layer:1`), or
   `vector_inspect {"path"}` for one that exists: its `artboards`, `layers` and objects.
2. `vector_commands {"path", "query"}` for a command's parameters; then `vector_run` with steps.
   A step's `as` names the object it makes; a later step of the same run writes `"$name"`.
   A run that succeeds is saved; one that fails changes nothing.
3. `vector_check {"path"}`, then `vector_inspect {"path", "preview": true}` to look.

```json
vector_create {"path": "Badge.svg"}
vector_run {"path": "Badge.svg", "steps": [
  {"command": "shape.rectangle", "as": "card", "params": {"frame": {"x": 40, "y": 40, "width": 400, "height": 240}, "corners": 24, "fills": [{"color": {"rgb": "#1E3A5F"}}], "strokes": []}},
  {"command": "shape.ellipse", "as": "sun", "params": {"frame": {"x": 300, "y": 70, "width": 100, "height": 100}, "fills": [{"gradient": {"kind": "radial", "stops": [{"position": 0, "color": {"rgb": "#FFE08A"}}, {"position": 1, "color": {"rgb": "#F59E0B"}}]}}], "strokes": [{"color": {"rgb": "#FFFFFF"}, "width": 4}]}},
  {"command": "text.add", "as": "title", "params": {"at": [80, 230], "text": "Harbour Days", "style": {"fontSize": 40, "fill": {"color": {"rgb": "#FFFFFF"}}}}},
  {"command": "arrange.group", "params": {"ids": ["$card", "$sun", "$title"]}}
]}
vector_check {"path": "Badge.svg"}
→ {"diagnostics": []}
```

To change an object, read it and write the members you change: `object.setProps {"ids", "fills",
"strokes", "opacity", "name", …}`; to move or size it, `object.transform {"ids", "dx", "dy"}` or
`{"ids": [one id], "frame"}`.

### When something is wrong

| You see | Do |
|---|---|
| `is the editor's, not an agent's` / `unknown-command` | use the command the message names |
| `` `ids` is … it takes … `shape:…` `` | write the typed id as `vector_inspect` reads it, in a list |
| `is not a member` | write only the members the message lists |
| `one change per call` | split `object.transform` into one step per change |
| `the target layer is locked or hidden` | give `parent`, or `layer.setProps {ids, locked: false, hidden: false}` |
| `conflict` | others changed the drawing: `vector_inspect` again and write from what you read |
<!-- /agent-start -->

## Tools

| Tool | Does |
|---|---|
| `vector_inspect` | The drawing as JSON: `artboards`, `layers` (top first) with their objects, `swatches`, `styles`, `symbols`, `patterns`, and `warnings` when the file holds editing data that was not used; with `preview: true`, a picture |
| `vector_commands` | The commands an agent runs, each with its parameters |
| `vector_query` | Objects as the file stores them (its own names, numbered as stored); read and write with `vector_inspect` and the commands, whose names are the ones above |
| `vector_run` | Runs a list of command steps as one call |
| `vector_check` | What is wrong with the drawing, as diagnostics |
| `vector_create` | Makes a new drawing: an `.svg` carrying its editing data, or a `.kvector` |
| `vector_export` | Writes the drawing to a new SVG, PDF or PNG file |
| `vector_draft_ready`, `vector_draft_reopen` | Asks the person to review your draft, or takes it back to edit |

Every tool takes `path`, the drawing's path in the workspace. With `draft: true` your edits go to
your draft of the drawing and leave the file as it is; only the person merges or discards a draft.

## The values

| Value | Form |
|---|---|
| Object id | `shape:<n>` for every object (path, text, group, compound path, image, symbol instance); `layer:<n>` for a layer or sublayer; `artboard:<n>`; `swatch:…`, `style:…`, `symbol:…`, `pattern:…` for the drawing's swatches, graphic styles, symbols and patterns |
| `frame` | `{x, y, width, height, rotation?}` in px: the unturned box's top-left corner and size, turned `rotation` degrees clockwise about its centre (left out: 0); an artboard's and an area text's box takes no `rotation`. A vector object has no flip: `object.transform {flipH}` mirrors its geometry |
| Point | `[x, y]` in px |
| `d` | SVG path data in the drawing's px (`"M 10 10 C 20 0 40 0 50 10 Z"`); an anchor is smooth when its handles line up |
| `fills` | a list, bottom first, of fill items: one paint, `{color: kdm.Color}`, `{gradient}`, `{swatch: "swatch:…", tint?: 0..1}`, `{pattern: "pattern:…"}` or `{none: true}`, with `opacity?: 0..1`, `blend?`, `hidden?`. `[]`: no fill |
| `strokes` | a list, bottom first, of stroke items: one paint as above, with `width` (px), `align?: center\|inside\|outside`, `cap?: flat\|round\|square`, `join?: miter\|round\|bevel`, `miterLimit?`, `dash?: [px, …]`, `dashOffset?`, `start?`, `end?` (arrowheads: `arrow`, `triangle`, `triangleOpen`, `dot`, `circleOpen`, `diamond`, `diamondOpen`, `bar`, `square`, … as `vector_commands` lists), `opacity?`, `blend?`, `hidden?` |
| `gradient` | `{kind?: linear\|radial, stops: [{position: 0..1, color, opacity?, midpoint?: 0.13..0.87}], angle?}` fitted to the object, or with `from: [x, y], to: [x, y]` (and for radial `aspect?`, `focal?: [x, y]`) placed in the drawing |
| `corners` | a rectangle's corner radii: one number, or `{topLeft, topRight, bottomRight, bottomLeft}` |
| `blend` | `normal`, `multiply`, `screen`, `overlay`, `darken`, `lighten`, `colorDodge`, `colorBurn`, `hardLight`, `softLight`, `difference`, `exclusion`, `hue`, `saturation`, `color`, `luminosity` |
| Text | `text` (its characters), `at` (point text: where the first baseline starts) or `frame` (area text), `runs: [{range: {start, end}, style}]`; a range counts Unicode characters from 0, end excluded; `style` is `{fontFamily?, fontStyle?, fontSize?, leading?, tracking?, fill?, stroke?, strokeWidth?, underline?, strikethrough?}` with `fill` and `stroke` one paint each; `paragraphs: [{range, style}]`, one between line breaks, `style` `{align: auto\|left\|center\|right\|justify, alignLast?: left\|center\|right\|justify (justified only), indentLeft?, indentRight?, indentFirstLine?}` in px (`indentFirstLine` from `indentLeft`, negative: hanging) |

A colour is a `kdm.Color` object: `{"rgb": "#RRGGBB"}`, `{"cmyk": [c, m, y, k]}` (0 to 1),
`{"gray": level}` or `{"lab": [l, a, b]}`. A new object without `fills` has none and without
`strokes` has one black 1 px stroke; the person's current paint, current layer and preferences play
no part in what you write.

## Commands

| To | Command |
|---|---|
| Draw | `shape.rectangle`, `shape.ellipse`, `shape.polygon`, `shape.star` `{parent?, frame, …, fills?, strokes?, name?}`; `shape.line {from, to}`; `path.add {d}`; `text.add {text, at \| frame, style?}`; `symbol.place {symbol, frame?}` → `{id}` |
| Place a picture | `image.place {path, parent?, frame?, name?}` → `{id}`: a PNG, JPEG, GIF, WebP, TIFF or BMP file of the workspace, relative to the drawing's folder, carried in the drawing; left out, `frame` is its own size at the first artboard's centre |
| Change | `object.setProps {ids, name?, hidden?, locked?, opacity?, blend?, fills?, strokes?, corners?, d?}` |
| Move, size, turn, mirror | `object.transform {ids, frame}` (one id) or `{ids, dx?, dy?}` or `{ids, rotateBy}` or `{ids, scaleX?, scaleY?}` or `{ids, flipH?, flipV?}` |
| Stack and move between layers | `arrange.bringToFront`, `arrange.bringForward`, `arrange.sendBackward`, `arrange.sendToBack {ids}`; `object.reparent {ids, parent, before?}` |
| Group | `arrange.group {ids}` → `{id}`; `arrange.ungroup {ids}` → `{ids}` |
| Align | `arrange.align {ids, edge, artboard?}`; `arrange.distribute {ids, axis}` |
| Combine | `object.combine {ids, operation}` → `{ids}` |
| Clip, holes | `object.clippingMask.make {ids}` → `{id}` (the topmost clips the others), `object.clippingMask.release {ids}`; `object.compoundPath.make {ids}` → `{id}`, `object.compoundPath.release {ids}` → `{ids}` |
| Delete, copy | `edit.delete {ids}`; `edit.duplicate {ids, offset?}` → `{ids}` |
| Text | `text.setText {id, text, range?}`; `text.style {id, range?, style}` (characters); `text.paragraph {id, range?, style}` (the paragraphs `range` touches: alignment and indents) |
| Artboards | `artboard.new {frame, name?}` → `{id}`; `artboard.setProps {id, name?, frame?}`; `artboard.delete {id}` |
| Layers | `layer.new {name?, parent?, color?}` → `{id}`; `layer.setProps {ids, …}`; `layer.move {ids, parent?, before?}`; `layer.delete {ids}` |
| Swatches, styles, symbols | `swatch.new {color \| gradient}` → `{id}`, `swatch.edit`, `swatch.delete`; `graphicStyle.new {id}` → `{id}`, `graphicStyle.apply {ids, style}`, `graphicStyle.delete`; `symbol.new {ids}` → `{id, instance}`, `symbol.breakLink`, `symbol.delete` |
| Title and metadata | `file.properties {}` reads them; `file.properties {set: {title?, author?, …}}` writes them |
| Undo | `edit.undo {}`, `edit.redo {}`: your own steps only |

Every other command of the editor is the person's: running one is refused, naming the command above
to use instead.

## Example: change a drawing that exists

```json
vector_create {"path": "Shapes.svg"}
vector_run {"path": "Shapes.svg", "steps": [
  {"command": "shape.rectangle", "as": "box", "params": {"frame": {"x": 20, "y": 20, "width": 80, "height": 50}}},
  {"command": "path.add", "as": "tri", "params": {"d": "M 140 20 L 190 70 L 140 70 Z", "fills": [{"color": {"rgb": "#2E6FD8"}}]}},
  {"command": "object.setProps", "params": {"ids": ["$box"], "fills": [{"color": {"rgb": "#FF0000"}}], "strokes": [{"color": {"rgb": "#000000"}, "width": 2, "dash": [6, 3]}]}},
  {"command": "object.transform", "params": {"ids": ["$tri"], "dx": 10, "dy": 30}},
  {"command": "object.combine", "params": {"ids": ["$box", "$tri"], "operation": "union"}}
]}
vector_check {"path": "Shapes.svg"}
→ {"diagnostics": []}
```

A diagnostic with a `fix` is a step you can run as it is, for example
`{"command": "edit.delete", "params": {"ids": ["shape:12"]}}`.

## Checks

`vector_check` lists what is wrong with the drawing. Each diagnostic has a stable `code`, a
`severity` (`error`, `warning` or `info`), a `message`, a `target` and, for some, a `fix`: a
command step to run as it is. Act on the code, not on the message. A `fix` is a suggestion: run it
only when it is what the person asked for, and never delete the person's art without saying so.
Every code the kit reports is on the [checks page](/kits/vector/checks/).

| Code | Severity | What to do |
|---|---|---|
| `vector.missing-image` | error | The image's pixels are gone: place the picture again with `image.place {path}` or delete the object. When the message says that the person's editor keeps them, leave the object as it is: it shows there, and no image can be placed beside it here |
| `vector.missing-symbol` | error | The instance names a symbol the drawing lacks: delete the instance |
| `vector.no-artboard` | warning | Add an artboard around the art: `artboard.new {frame}` |
| `vector.missing-graphic-style` | warning | Apply an existing graphic style: `graphicStyle.apply {ids, style}` |
| `vector.off-artboard` | warning | Move it onto an artboard with `object.transform {ids, dx, dy}`, or delete it |
| `vector.font-substituted` | info | The font is not installed here: give the text another `fontFamily` with `text.style` |
| `vector.empty-group`, `vector.empty-text`, `vector.stray-point` | info | `fix`: [`edit.delete`](/kits/vector/commands/edit.delete/) `{ids}` |
| `vector.truncated` | info | More of one code than listed: fix the listed ones and check again |
