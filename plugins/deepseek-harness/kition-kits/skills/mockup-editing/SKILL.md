---
name: mockup-editing
description: "Create, inspect, edit and check a interface design (.kmockup) with the Kition Mockup kit's tools: frames, shapes, text, auto layout, components, styles, variables, prototyping, and more. Use when the user asks to make, read, change, review or fix .kmockup files in this project. Export a finished MP4 with kit_export."
---

<!-- Generated from kition-mockup agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

This plugin serves one tool set for every kit by default (KITION_KITS_UNIFIED): the
`mockup_<action>` tools this guide names are `mcp__kition__kit_<action>`, routed by the file's
extension (`mockup_run` is `mcp__kition__kit_run`, `mockup_check` is `mcp__kition__kit_check`).
With KITION_KITS_UNIFIED=false they are `mcp__kition__mockup_<action>`. Paths are relative to the
workspace folder.

The kit's file is the result: it is written in its own format, so it needs no conversion, Python
script or `office_render` / `office_convert` step. Look at it with
`mcp__kition__kit_inspect` (`preview: true` returns pictures) and check it with
`mcp__kition__kit_check`. Do not call `present` for it: the card at the end of the turn shows the
person the file, its pictures and its state.

# Mockup kit

The Mockup kit makes and changes interface designs (`.kmockup`): pages of layers (frames,
rectangles, ellipses, text, vectors, components and their instances), with auto layout, styles
and comments. It checks a design for text that does not fit, off-pixel layers, low contrast and
broken references, and exports PNG, JPEG, WebP, SVG, PDF, Android Vector Drawable (XML), .fig or an MP4 of a prototype.

<!-- agent-start -->
## Start here

One way for each thing. Name a page or a layer by the `id` an answer gave (`"page:…"`,
`"shape:…"`); a number, a name or the selection names nothing. Write each value as
`mockup_query` reads it in the layer's stored fields; a layer's box is `frame`
`{x, y, width, height, rotation?}` in px in its parent, as `mockup_inspect` lists it.
A command's members: `mockup_commands {"path": …, "query": "<command id>"}`.

### Make a design

1. `mockup_create {"path": "Card.kmockup"}`, then `mockup_inspect {"path": …}`: each page's `id`
   (below, `"page:…"` is the one it lists).
2. One `mockup_run`: `node.add {kind, parent, frame, props}` makes a layer with its look;
   `"as": "card"` names it and a later step writes `"$card"`. Then `text.style`, `node.set`.
3. Look: `mockup_inspect {"path": …, "target": {"id": "page:…"}, "preview": true}` lists the
   page's layers and draws it; then `mockup_check`.

```json
mockup_run {"path": "Card.kmockup", "steps": [
  {"command": "node.add", "as": "card", "params": {"kind": "frame", "parent": "page:…",
    "frame": {"x": 0, "y": 0, "width": 360, "height": 200},
    "props": {"name": "Card", "fills": [{"kind": "solid", "color": {"rgb": "#FFFFFF"}}], "corners": 16,
      "layout": {"mode": "vertical", "gap": 12, "padding": {"top": 24, "right": 24, "bottom": 24, "left": 24}}}}},
  {"command": "node.add", "as": "title", "params": {"kind": "text", "parent": "$card", "frame": {"x": 0, "y": 0},
    "props": {"text": "Weekly report"}}},
  {"command": "text.style", "params": {"id": "$title", "fontSize": 24, "fontStyle": "Bold"}},
  {"command": "node.add", "params": {"kind": "rectangle", "parent": "$card", "frame": {"x": 0, "y": 0, "width": 312, "height": 8},
    "props": {"fills": [{"kind": "gradient", "shape": "linear", "stops": [
      {"position": 0, "color": {"rgb": "#1F6F54"}}, {"position": 1, "color": {"rgb": "#9AD1B9"}}]}]}}}
]}
```

### Change a design

`mockup_inspect` with `"target": {"id": "page:…"}` lists a page's layers with their `frame`;
`mockup_query` reads a layer's other values. Send them back changed in
`node.set {"ids": ["shape:…"], "props": {…}}`; a member left out stays.

### When something is wrong

| You see | Do |
|---|---|
| `holds the number` | name it by its id from an answer, `"shape:12"` |
| `is not a member of node.set: use …` | write the member it names |
| `is the editor's, not an agent's command` | use the command it names |
| a paint refused | `{"kind": "solid", "color": {"rgb": "#1F6F54"}}` |
| `conflict` | read `others`; run again with the new `revision` as `basis` |
<!-- /agent-start -->

## Tools

| Tool | Does |
|---|---|
| `mockup_inspect` | The design: its pages, each with its `id`, `name` and layer count. `target: {"id": "page:…"}` lists that page's layers (`part.layers`: `id`, `name`, `kind`, `frame`, children, topmost first); with `preview: true` it draws the page, or a layer given as `{"id": "shape:…"}` |
| `mockup_query` | Reads a layer's stored fields by its id: `fills`, `strokes`, `stroke`, `effects`, `corners`, `layout`, `childLayout`, `constraints`, `kind`, `props`, `text` |
| `mockup_commands` | The commands, each with its members |
| `mockup_run` | Runs 1 to 50 steps in order; one failing step rolls the whole run back |
| `mockup_check` | What is wrong with the design: each diagnostic names its layer (`target.objectId`, `shape:…`) and page (`target.part`); its `fix` is a step for `mockup_run` as it is, and one without a `fix` needs your own step or is the person's to change; `mockup_inspect` with that `target` as it is and `preview: true` draws the layer |
| `mockup_create`, `mockup_export` | Create a design or export a new file |
| A prototype movie | `mockup_export {"path":"Flow.kmockup","to":"Preview.mp4","options":{"duration":3000,"fps":24}}`. Starts at the first flow or first frame. Set `options.ids` to one frame id in an array to choose the start. Video fills, timers and transitions run automatically. Visible video fills loop with sound. Set `options.sourceAudio` to false to mute them. Add music with `options.audio` such as `[{"path":"music.wav","gain":0.25,"loop":true}]`. Cue times (`at`, `offset`, `duration`, `fadeIn`, `fadeOut`) are seconds. No clicks are simulated. |
| `mockup_draft_ready`, `mockup_draft_reopen` | Asks the person to review your draft, or takes it back |

## Commands

| Thing | Command |
|---|---|
| Make a layer | `node.add {kind, parent, frame, props?}` → `{id}`; kinds rectangle, ellipse, polygon, star, line, arrow, vector, text, frame, section, slice |
| Change a layer | `node.set {ids, props}`; `frame` for one layer only |
| Style text | `text.style {id, start?, end?, fontFamily?, fontStyle?, fontSize?, lineHeight?, letterSpacing?, decoration?, decorationLook?, case?, fills?, link?, variations?}`; `start`, `end` count Unicode characters from 0 |
| Move, turn, scale, mirror by an amount | `node.transform {ids, dx?, dy?, rotate?, scale?, flip?}` |
| Move into another parent or page | `node.reparent {ids, parent, before?}` |
| Restack | `arrange.bringToFront`, `arrange.bringForward`, `arrange.sendBackward`, `arrange.sendToBack` `{ids}` |
| Group, frame | `arrange.group {ids}` → `{id}`, `arrange.ungroup {ids}` → `{ids}`, `arrange.frame {ids}` → `{id}` |
| Align, distribute | `arrange.align {ids, edge}`, `arrange.distribute {ids, axis, spacing?}` |
| Combine shapes | `bool.combine {ids, operation: union|subtract|intersect|exclude}` → `{id}` |
| Delete, duplicate | `edit.delete {ids}`, `edit.duplicate {ids, dx?, dy?}` → `{ids}` |
| Pages | `page.add {name?, before?}` → `{id}`, `page.rename {id, name}`, `page.move {id, before?}`, `page.duplicate {id}` → `{id}`, `page.delete {id}` |
| Components | `component.add {ids}` → `{id}`, `component.combineVariants {ids}` → `{id}`, `component.addProperty {id, name, kind, default?, layer?}`, `instance.add {component, parent, frame}` → `{id}`, `instance.swap {ids, component}`, `component.detach {ids}` |
| Styles | `style.add {kind, name, from}` → `{id}`, `style.apply {ids, style, target?}` |
| A picture or a video fill | `image.place {path, parent, frame, mode?}` → `{id}`; `path` is the picture's path in the workspace. MP4, MOV and WebM clips up to 64 MiB keep their original bytes. The design's file carries what you placed. The canvas shows the first frame and the prototype loops the picture without sound. |
| Replace words | `edit.replace {ids, text, replacement, matchCase?, wholeWord?}` → `{count}` |
| Comments | `comment.list {page?, resolved?, author?}`, `comment.add {anchor, body}` → `{id}`, `comment.reply {id, body}` → `{id}`, `comment.edit {id, body}`, `comment.resolve {id, resolved?}`, `comment.move {id, anchor}`, `comment.delete {id}`, `comment.react {id, emoji}`, `comment.markRead {id}`, `comment.link {id}`, `comment.people` |
| Undo | `edit.undo`, `edit.redo`: your own steps |
| The file's name | `file.properties {set: {name}}` |

## Values

| Value | Form |
|---|---|
| `frame` | `{x, y, width, height, rotation?, flipH?, flipV?}`: px in the parent's space (the frame it is in; a group has none of its own), the unturned box turned clockwise about its centre; a read gives `flipV` for a mirror and `shear` (read only) for a skewed layer |
| A paint (`fills`, `strokes`, `text.style` `fills`) | `{kind: "solid", color, opacity?, blend?, hidden?}`, `{kind: "gradient", shape: linear|radial|angular|diamond, stops: [{position (0-1), color}], from?, to?, width?}` (handles as `{x, y}` in the layer's box, 0-1), `{kind: "image", image, scaleMode?: fill|fit|crop|tile}`, `{kind: "pattern", source: "shape:…", tile?: grid|horizontalHex|verticalHex, scale?, spacing?: {x, y}, align?: start|center|end}` (the layer drawn as the tile); a list bottom first, `[]` for none |
| A colour | `{"rgb": "#RRGGBB", "alpha"?: 0-1}` |
| `stroke` | `{weight, align: inside|center|outside, sides?: {top, right, bottom, left}, capStart, capEnd: none|round|square|lineArrow|triangleArrow|reversedTriangle|circleFilled|diamondFilled, join: miter|bevel|round, miterLimit, dashes: [px], widthProfile?, brush?}` |
| `effects` | `[{kind: dropShadow|innerShadow, color, offset: {x, y}, radius, spread, blend?, showBehind?}, {kind: layerBlur|backgroundBlur, radius}, …]` |
| `corners` | `{radii: {topLeft, topRight, bottomRight, bottomLeft}, smoothing?}` in px, or one number for all four |
| `layout` | `{mode: horizontal|vertical|grid, gap, crossGap, padding: {top, right, bottom, left}, mainAlign: min|center|max|spaceBetween|spaceAround|spaceEvenly, crossAlign: min|center|max|baseline, contentAlign: auto|spaceBetween, wrap, gridColumns, gridRows, columnTracks, rowTracks, strokesIncluded, reverseZ}`; `null` for none |
| `childLayout` | `{sizingH, sizingV: fixed|hug|fill, absolute, minWidth, maxWidth, minHeight, maxHeight, gridColumn, gridRow, gridColumnSpan, gridRowSpan, gridAlignH, gridAlignV}` |
| `constraints` | `{horizontal: left|right|leftRight|center|scale, vertical: top|bottom|topBottom|center|scale}` |
| `kind` | the kind's own members: polygon `{count}`, star `{count, innerRatio}`, ellipse `{start, sweep, inner}` (degrees, ratio), text `{align, verticalAlign, autoResize, paragraphSpacing, paragraphIndent, listSpacing, hangingPunctuation, hangingList, leadingTrim, maxLines, features}`, section `{contentsHidden}`, component `{description}`, instance `{props}` |
| `props` | `{blend, clip, isMask, maskType, grids, exports, boolOp, constrainProportions, pluginData}` |
| `text`, `d` | a text layer's characters; a vector's SVG path data |
| `opacity` | 0 to 1 |
| A comment's `anchor` | `{page: "page:…", point: {x, y}}`, or `{ids: ["shape:…"], point: {x, y}}` on a layer; a thread on words of a text layer is on the layer with the words as `quote` (`{ids: ["shape:…"], quote: "…"}`), and `comment.list` gives them back |
| A comment's `id` | a thread is `thread:…` (`comment.reply`, `comment.resolve`, `comment.move`), one comment of it `comment:…` (`comment.edit`, only your own); `comment.delete` takes either: the comment alone, or the thread whole. A thread whose layer or page was deleted is `orphaned` and stays where it was |

## What an agent does not do here

The person's editor keeps the selection, the current page, the view, the tools, the clipboard,
the per-property menu commands, vector point editing, prototyping, variables, libraries and the
whiteboard commands. Each one a step names is refused, naming the command an agent uses instead.
