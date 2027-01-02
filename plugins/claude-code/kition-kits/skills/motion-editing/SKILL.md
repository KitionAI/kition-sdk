---
name: motion-editing
description: "Create, inspect, edit and check a motion graphics project (.kmotion) with the Kition Motion kit's tools: make short videos from a prompt, cut a movie the person gave (a trailer, a clip) into a beat-synced vertical edit with captions, animate titles, add a beat and export MP4. Use when the user asks to make, read, change, review or fix .kmotion files in this project. Export a finished MP4 with kit_export."
---

<!-- Generated from kition-motion agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

This plugin serves one tool set for every kit by default (its "unified" option): the
`motion_<action>` tools this guide names are `kit_<action>`, routed by the file's extension
(`motion_run` is `kit_run`, `motion_check` is `kit_check`). With "unified" off they are named as
written. Paths are relative to the project folder.

# Motion kit

The Motion kit opens, edits and checks motion graphics projects (`.kmotion`) and exports them as
MP4, WebM, GIF, PNG or JPEG pictures and sequences, WAV, or Lottie. A project holds compositions, a composition holds layers, and
layers have properties you animate with keyframes. An agent can set up compositions, add
solid, text and shape layers, apply effects and text animation presets, animate and ease
properties, move cameras, build transitions, check the project for missing footage, broken parents
and mattes and for type that reads poorly on video, and export a composition to MP4 or the kit's other formats.

## Cutting a video from footage

First call `motion_media {"command":"analyze","file":"source.mp4"}`.
Read the timed visual cues before writing any copy. Choose one hook and one or two short supporting lines in the user's
language. Anchor each in a reported image, palette or contrast between shots, or in story details
supplied by the user. Skip generic pacing and promotional copy. Only quote words or dialogue when
their text is actually supplied.

```json
motion_create {"path":"Cut.kmotion","size":{"width":1080,"height":1920}}
motion_run {"path":"Cut.kmotion","basis":"<returned revision>","steps":[
  {"command":"video.montage","params":{"comp":"comp:1","footage":"source.mp4","duration":15,"title":"<hook>","captions":["<line drawn from the visual cues>"]}}
]}
motion_export {"path":"Cut.kmotion","format":"mp4","to":"Cut.mp4"}
```

Use the returned path and revision immediately for the montage, then export it.
Use the export path to present the returned MP4 in this turn. The answer names the layers it made by id; change a caption's text with
`layer.setText {id, text}`. To change the pace too, run the montage again with the same footage,
title, captions and closing line, changing only what was asked (`pace`: `slow`, `medium` or
`fast`); a caption keeps its timing as `{text, at, duration}` in seconds.

## Choose an MP4 codec

`motion_export` writes H.264 by default. For HEVC use
`motion_export {"path":"Intro.kmotion","to":"Intro.mp4","options":{"codec":"hevc"}}`.
For AV1 use `"codec":"av1"`. All three keep the composition's audio mix in the movie.
A detailed or fast 1080p movie needs more than H.264's 10 Mbit/s: `"options":{"bitrate":20000000}`.
The editor's Render Queue also writes ProRes MOV with optional alpha, AIFF, TIFF and OpenEXR.

## One prompt to a short video

A request such as "make a 15-second vertical video about our product" is a complete brief: do not
ask questions first. In the same turn, create the project, compose the storyboard and check it. For
a vertical short without a requested resolution, create the project at 1080 × 1920 and 30 fps; for
landscape use 1920 × 1080. Write short copy in the user's language: a hook of two to eight
characters, then one `stat` scene with a big number or a before-and-after change
(`1 句话 → 15 秒`), then what the product does (a `list` lands one item per beat), then the brand
wordmark with a call to action.

```json
motion_create {"path":"Intro.kmotion","size":{"width":1080,"height":1920}}
motion_run {"path":"Intro.kmotion","steps":[
  {"command":"comp.settings","params":{"id":"comp:1","frameRate":{"numerator":30,"denominator":1},"duration":15}},
  {"command":"video.storyboard","params":{"comp":"comp:1","duration":15,"theme":"midnight","bpm":128,"scenes":[
    {"component":"hook","text":"One prompt. One video.","accent":"One prompt."},
    {"component":"stat","text":"1 prompt → 15 seconds","subtitle":"From an idea to a finished video"},
    {"component":"list","text":"Create with words","items":["Documents","Slides","Video"]},
    {"component":"outro","text":"Kition","subtitle":"Start with an idea"}
  ]}}
]}
motion_export {"path":"Intro.kmotion","format":"mp4","to":"Intro.mp4"}
```

For a frame review, `motion_inspect` with `preview: true` and
`target: {"id": "comp:1", "range": {"start": 0, "duration": 15}, "frames":8}`.

<!-- extended-guide -->

<!-- agent-start -->
## Start here

Motion edits motion graphics projects (`.kmotion`). Name every object by the `id` motion_inspect
or an answer gives: `comp:1` a composition, `layer:4` a layer, `effect:9`, `mask:12`. Times are
seconds of the composition (`1.5`); opacity and scale are ratios (`1` is 100 %); a colour is
`{"rgb": "#RRGGBB"}`. A command's members: `motion_commands {"path": …, "query": "<command id>"}`.

### Build a scene from layers

1. `motion_create {"path": "Intro.kmotion", "size": {"width": 1920, "height": 1080}}`: its one
   composition is `comp:1`.
2. One `motion_run`: `layer.add {comp, kind, …}` per layer (kind solid, text, shape, null, …;
   `"as": "card"` names it, a later step writes `"$card"`), `prop.set {id, property, keys}` to
   animate (the whole key list: `[{time, value, easing?}]`), `layer.set {ids, parent}` to make a
   label follow its card.
3. Look: `motion_inspect {"path": …, "preview": true, "target": {"id": "comp:1", "time": 2}}`,
   then `motion_check`, then `motion_export {"path": …, "format": "mp4", "to": "Intro.mp4"}`.

```json
motion_run {"path": "Intro.kmotion", "steps": [
  {"command": "comp.settings", "params": {"id": "comp:1", "frameRate": {"numerator": 30, "denominator": 1}, "duration": 6}},
  {"command": "layer.add", "params": {"comp": "comp:1", "kind": "solid", "name": "Background", "color": {"rgb": "#101820"}}},
  {"command": "layer.add", "as": "card", "params": {"comp": "comp:1", "kind": "shape", "shape": "roundedRectangle", "fill": {"rgb": "#F2C14E"}, "frame": {"x": 700, "y": 590, "width": 520, "height": 220}}},
  {"command": "layer.add", "as": "label", "params": {"comp": "comp:1", "kind": "text", "text": "Create", "fontSize": 72, "style": "Bold", "fill": {"rgb": "#101820"}, "position": [960, 725]}},
  {"command": "layer.set", "params": {"ids": ["$label"], "parent": "$card"}},
  {"command": "prop.set", "params": {"id": "$card", "property": "transform/position", "keys": [{"time": 0.5, "value": [960, 1300], "easing": [0.16, 1, 0.3, 1]}, {"time": 1.1, "value": [960, 700]}]}},
  {"command": "layer.add", "as": "title", "params": {"comp": "comp:1", "kind": "text", "text": "Kition Motion", "fontSize": 120, "style": "Bold", "fill": {"rgb": "#FFFFFF"}, "position": [960, 380]}},
  {"command": "prop.set", "params": {"id": "$title", "property": "transform/opacity", "keys": [{"time": 0, "value": 0}, {"time": 0.6, "value": 1}]}}
]}
```

### Change an existing project

1. `motion_inspect {"path": …}` lists `comps`, each with its `layers` top first: `id`, `name`,
   `kind`, `start`, `duration`, `parent`, `effects`, `masks`, and `animated` (properties with keys).
2. Text: `layer.setText {id, text, fontSize, style, fill}`. A property: `prop.get {id, property}`
   reads it; `prop.set` writes back `value` (not animated) or the whole changed `keys` list.
3. Timing: `layer.set {ids, start, duration}`; speed: `layer.set {ids, stretch}`.

### When something is wrong

| You see | Do |
|---|---|
| `` `value` 100 is outside Opacity `` | ratios: `1` is 100 % |
| `… has keys; give its whole list in keys` | `prop.get`, then `prop.set {id, property, keys}` |
| `` `id` takes a layer by its id `` | the `id` motion_inspect lists (`"layer:4"`) |
| `motion.text-offscreen` | shorten the text, make it smaller, or move it inside the frame |
| `motion.text-covered` | move the layer that covers it, or put the text above it (`layer.move`) |
| `conflict` | read `others`; send again with the new `revision` |
<!-- /agent-start -->

## Storyboard components and timing

Components: `hook` (big headline whose letters pop in one by one), `title`, `list` (one to four
items that land on successive beats), `stat` (counts up the largest number in the headline; `from`
sets where it starts), `quote`, `cta`, `outro`, `burst` and `panels`. `accent` names the headline
words drawn in the theme's accent colour. Themes: `midnight` (dark), `paper` (light), `signal`
(bold), `anime` (manga panels, speed lines, impact cuts) and `warm` (cream, terracotta and
charcoal). `tag` keeps a small label in the top corner. A scene's `cue` adds a `riser` into the
next cut or a `stinger` hit as it opens.

Timing is fitted, never refused: leave out scene durations and Motion gives each scene its reading
time and shares out the rest; a scene's `duration` is seconds, as every time a recipe takes or
answers. The answer's `warnings` lists each change. To add one scene, use
`video.scene` with the same scene members, `comp`, `theme`, `start` and `duration` (seconds). To
change copy or pace, run the storyboard again with the revised scenes and `replace: true`; it
rebuilds only the generated scenes.

## Media files

Use Kition for video work. Never run ffmpeg, ffprobe, PyAV, Swift or Python media scripts. Use the
`motion_media` tool on a workspace file without creating a project (probe, a frame, a contact
sheet, an audio report, transcode, trim, concat, remux). Inside a project, `file.import {path}` for one file or `file.import {paths}` for a batch
brings files in and answers their item `ids`; `layer.add {comp, kind: "item", item}` places one.
One picture of a numbered run (`beauty/0001.exr`) brings the whole run as one item.

An EXR render holds light brighter than white. Composite it at 32 bits a channel,
`comp.settings {id, bitDepth: 32}` (the whole project's): at 8, a new project's, that light is cut
to white before any effect sees it. `preserveRgb: true` in `file.import` keeps the file's linear values as they are.

`motion_export` to png or jpg writes the picture at `options.time`, or with `options.timeSpan`
(`"comp"`, or `{start, end}` in seconds) one numbered file for each frame.

## Tools

| Tool | Does |
|---|---|
| `motion_inspect` | The project as JSON (its compositions, their layers top first, the other items); with `preview: true`, a frame or a contact sheet |
| `motion_query` | Reads the project's objects by id (`layer:4`, `comp:1`) |
| `motion_commands` | Finds commands, each with its members |
| `motion_run` | Runs command steps; a later step names what an earlier one made with `as` and `"$name"` |
| `motion_check` | What is wrong with the project; a `fix` is a step to run as it is |
| `motion_create` | Makes a new `.kmotion` project |
| `motion_export` | Renders a composition to a new file: mp4, webm, gif, png, jpg, wav, json (Lottie) or lottie (dotLottie) |
| `motion_media` | Reads or converts a workspace media file |
| `motion_draft_ready`, `motion_draft_reopen` | Asks the person to review your draft, or takes it back to edit |

Every tool takes `path`, the project's path in the workspace. With `draft: true` your edits go to
your draft of the project and leave the file as it is; only the person merges or discards a draft.

## The commands

Each command names what it acts on in its own members: one object in `id`, several in `ids`, the
composition a new layer goes in in `comp`. A step's `on`, `at` and the run's `target` are not
taken. A member the command does not list is refused, saying the ones it takes.

| Need | Command |
|---|---|
| A composition | `comp.new {name?, width?, height?, frameRate?, duration?, background?}` → `{id}`; `comp.settings {id, …the same}` |
| A layer | `layer.add {comp, kind, before?, name?, start?, duration?, blend?, parent?, …kind members}` → `{id}` |
| Change layers | `layer.set {ids, name?, blend?, parent?, trackMatte?, start?, duration?, sourceIn?, stretch?, switches?, markersLocked?, label?}` → `{layers}` |
| Text | `layer.setText {id, text?, start?, end?, fontFamily?, style?, fontSize?, fill?, stroke?, strokeWidth?, tracking?, leading?, justify?}` |
| Order | `layer.move {ids, before?}`; `arrange.bringToFront`, `arrange.bringForward`, `arrange.sendBackward`, `arrange.sendToBack {ids}` |
| Nest | `layer.precompose {ids, name?}` → `{id, layer}` |
| Delete, duplicate | `edit.delete {ids}` (layers, effects, masks, markers, styles, animators, shape items); `edit.duplicate {ids}` → `{ids}` |
| A property | `prop.get {id, property}`; `prop.set {id, property, value}` or `{id, property, keys}`; `prop.setExpression {id, property, expression}` |
| Effects | `effect.list {filter?}`; `effect.apply {id, effect: {kind, …settings}}` → `{id}`; `effect.move {id, before?}` |
| Masks | `mask.add {id, path \| shape, frame?, mode?, inverted?, feather?, opacity?, expansion?}` → `{id}`; `mask.set {id, …}` |
| Layer styles | `layer.style.add {id, style: {kind, …settings}}` → `{id, path, settings}` |
| Text animators | `text.addAnimator {id, properties, selectors?, name?}` → `{id, path}` |
| Shape items | `layer.addShapeItem {id, kind, in?, before?}` → `{id, path}` |
| Markers | `marker.add {id, start, duration?, comment?, label?, chapter?, url?, frameTarget?, protected?, cuePoint?}` → `{id}`; `marker.set {id, …the same}` |
| Files | `file.import {path, preserveRgb?}` or `file.import {paths, preserveRgb?}` → `{ids}`; numbered pictures: `file.import {path: "shot/0001.png", frameRate: {"numerator": 24, "denominator": 1}}` brings the whole run as one item (30 frames a second when left out) and says so in `sequences: [{id, first, last, count}]`, `sequence: false` one picture; numbered pictures of different sizes come one by one unless `sequence: true` or a `frameRate` asks for the run |
| Undo | `edit.undo`, `edit.redo`: your own steps only |
| Comments | `comment.add {anchor, body}`: `anchor` on layers `{ids: ["layer:4"], time?}`, at a point of a composition `{page: "comp:1", point: {x, y}, time?}`, or on a moment of one `{page: "comp:1", time}` (`time` in seconds, as `comment.list` answers it); `comment.add` answers the thread's `{id}`, `comment.reply {id, body}` the comment's; `comment.edit {id: "comment:…", body}`, `comment.resolve {id, resolved?}`, `comment.move {id, anchor}`, `comment.delete {id}` (a comment or a whole thread), `comment.list {resolved?, author?, comp?}` |

## Written forms

Every member below is read with the same name and form: what motion_inspect, prop.get and the
answers give is what you write back.

| Value | Form |
|---|---|
| An object | Its id as read: `"comp:<n>"` (composition), `"item:<n>"` (footage, solid, folder), `"layer:<n>"`, `"effect:<n>"`, `"mask:<n>"`, `"marker:<n>"`, `"style:<n>"`, `"animator:<n>"`, `"shape:<n>"` |
| A time | A number of seconds of the composition, `2.5`; it snaps to the composition's frames, and answers give the time it got |
| A duration | A number of seconds, 0 or more |
| `frameRate` | `{"numerator": 30, "denominator": 1}`; 29.97 is `{"numerator": 30000, "denominator": 1001}`, 23.976 `{"numerator": 24000, "denominator": 1001}` |
| A colour | `{"rgb": "#RRGGBB"}` or `{"rgbFloat": [r, g, b]}`, with `alpha` 0 to 1 where the value has one |
| A ratio | Opacity, scale and percent settings: `1` is 100 %; outside a property's range it is refused |
| A point, a size | `[x, y]` pixels; position and scale of a 3D layer `[x, y, z]` |
| `frame` | `{x, y, width, height}` in pixels, x and y its top left |
| `blend` | One word: normal, dissolve, darken, multiply, colorBurn, linearBurn, darkerColor, add, lighten, screen, colorDodge, linearDodge, lighterColor, overlay, softLight, hardLight, linearLight, vividLight, pinLight, hardMix, difference, exclusion, subtract, divide, hue, saturation, color, luminosity (and the classic, stencil and silhouette modes) |
| `trackMatte` | `{"layer": "layer:<n>", "kind": "alpha"}` (kind alpha, alphaInverted, luma or lumaInverted) or `null` |
| `switches` | `{video?, audio?, solo?, locked?, shy?, collapse?, effects?, motionBlur?, adjustment?, threeD?, guide?}`, each true or false |
| `keys` | `[{time, value, easing?, inTangent?, outTangent?}]`, the property's whole list; `[]` makes it unanimated |
| `easing` | The segment from this key to the next: left out linear, `"hold"`, or a CSS cubic-bezier `[x1, y1, x2, y2]` with x1 and x2 from 0 to 1. On a motion path (position) y1 and y2 stay in 0 to 1 |
| `inTangent`, `outTangent` | A motion path's handles at a position key, `[dx, dy]` relative to the key |
| An effect | `{"kind": "gaussianBlur", "blurriness": 8}`: its kind one word (effect.list), its settings by their ids beside it |
| A path (a mask's `path`, a shape item's) | `{vertices: [[x, y], …], inTangents?, outTangents?, closed}` in layer pixels: tangents relative to their vertex, one for each, or left out for straight lines |
| A layer style | `{"kind": "dropShadow", "distance": 12}`: kind dropShadow, innerShadow, outerGlow, innerGlow, bevelEmboss, satin, colorOverlay, gradientOverlay or stroke; its settings by their ids as motion_inspect reads a layer's `styles` |
| A marker | `start` (seconds of the composition, also for a layer's marker), `duration`, `comment`, `label` (a label word: none, red, yellow, aqua, …, seaFoam), `chapter`, `url`, `frameTarget`, `protected`, `cuePoint` (`{name, navigation?, params?: [{name, value}]}` or null) |

### layer.add's members by kind

| kind | Members |
|---|---|
| `solid` | `color`, `width`, `height` (the composition's when left out) |
| `adjustment`, `null`, `camera` | none beyond the shared ones |
| `text` | `text`, and `position` (point text) or `frame` (a paragraph box); `fontFamily`, `style`, `fontSize` (pixels), `fill`, `stroke`, `strokeWidth`, `tracking`, `leading`, `justify` |
| `shape` | `shape` (rectangle, roundedRectangle, ellipse, polygon, star), `frame`, `fill`, `stroke`, `strokeWidth` |
| `item` | `item`: a project item's id (footage, a composition, a solid) |
| `light` | `light`: parallel, spot, point or ambient |

Every kind takes `name`, `before` (the layer it goes directly above; on top when left out),
`start`, `duration`, `blend` and `parent`.

### A layer's timing

A layer shows from `start` for `duration` seconds. A layer that shows part of its footage or
composition says where with `sourceIn`: the time of its own content shown at `start`. `stretch` is
its speed as a ratio (1 normal, 2 half speed). `layer.set {ids, start}` moves it; `duration` trims
it; `sourceIn` slips its content.

## Properties and keyframes

A property is named by its path, as motion_inspect's `animated` and prop.get read it:
`transform/position`, `transform/scale`, `transform/rotation`, `transform/opacity`,
`transform/origin`, `effects/#1/blurriness` (the layer's first effect), `masks/#1/path`. Keyframes
have no ids: a property's keys are one list, read with prop.get and written whole with prop.set.
To move a key, change its `time` in the list; to delete one, leave it out.

```json
motion_run {"path": "Intro.kmotion", "steps": [
  {"command": "prop.set", "params": {"id": "layer:27", "property": "transform/scale", "keys": [
    {"time": 0, "value": [0.8, 0.8], "easing": [0.22, 1, 0.36, 1]},
    {"time": 0.8, "value": [1, 1]}
  ]}}
]}
```

Scale and opacity are ratios (`[1, 1]` is 100 %). `keyframe.easePresets` lists named
curves (snappy, out, smooth, swift, settle, pop) as the beziers `easing` takes. A spring is no
easing: it is an expression (`prop.setExpression`).

## Effects

`effect.list {filter: "blur"}` lists each effect's `kind` and its settings (`id`, kind, default,
options). `effect.apply {id: "layer:4", effect: {kind: "gradientRamp", startColor: {"rgb": "#3a4566"}}}`
adds one and answers its `id` and its settings' property paths (`effects/#1/startColor`): animate a
setting with prop.set on that path. `effect.move {id, before}` reorders; `edit.delete {ids}` removes.
A setting of kind `layer` (`ccImageWipe`'s `layer`) names a layer of the same composition by its id,
`{kind: "ccImageWipe", completion: 0.5, layer: "layer:7"}`, or `null` for none.
A setting of kind `file` (`applyColorLut`'s `lut`) takes a workspace file as a link, not a path string:
`{kind: "applyColorLut", lut: {"kind": "media", "target": {"path": "look.cube"}}}`.

## Layer styles, text animators, shape items

`layer.style.add {id: "layer:4", style: {kind: "dropShadow", distance: 12, size: 20}}` adds a style (or sets
the one of that kind the layer has) and answers its `id`, its `path` (`layerStyles/dropShadow`) and its
settings' paths; a setting changes and animates with prop.set on `<path>/<setting>`. motion_inspect lists a
layer's `styles`. `text.addAnimator {id: "layer:6", properties: ["opacity", "position"], selectors: ["range"]}`
answers the animator's `id` and `path`; prop.set sets what it animates (`<path>/properties/opacity`) and its
selector (`<path>/selectors/rangeSelector/start`). `layer.addShapeItem {id: "layer:7", kind: "trimPaths", in?: "shape:<n>",
before?: "shape:<n>"}` adds an item to a shape layer (or to one of its groups) and answers its `id` and `path`.
motion_inspect lists a layer's `animators` and `shapes` (each `{id, kind, path, in}`). `edit.delete {ids}` removes them.

## Markers

`marker.add {id: "comp:1", start: 2, comment: "Beat"}` adds a composition marker, `{id: "layer:4", start, …}` a
layer's (it moves with the layer); both answer the marker's `id`. motion_inspect lists `markers` on each composition
and layer, `start` in seconds of the composition. `marker.set {id: "marker:9", start?, comment?, …}` changes one;
`edit.delete {ids: ["marker:9"]}` removes it; `layer.set {ids, markersLocked: true}` locks a layer's markers.

## Masks

`mask.add {id: "layer:4", shape: "ellipse", frame: {x: 100, y: 100, width: 400, height: 400}}` or
`{id, path: {vertices, inTangents?, outTangents?, closed: true}}`, with `mode` (add, subtract,
intersect, lighten, darken, difference, none), `inverted`, `feather` ([x, y] pixels), `opacity`,
`expansion`; it answers the mask's `id`. `mask.set {id: "mask:12", …}` changes it; its outline
animates with prop.set on `masks/#n/path`.

## Recipes

Commands that build a finished piece of motion in one step. Their times and durations are seconds;
the layers they act on are named by id.

| Command | Does |
|---|---|
| `video.storyboard {comp, scenes, theme?, duration?, bpm?, start?, replace?, tag?}` | A beat-timed short video from scenes |
| `video.scene {comp, component, text, …, start?, duration?}` | One scene |
| `video.montage {comp, footage, duration?, pace?, captions?, title?, end?, …}` | A beat-synced edit of footage |
| `footage.analyze {footage}` | Reads a movie's shots and beat (changes nothing) |
| `layer.applyTextPreset {id, preset, start?, unitDuration?, stagger?, …}` | A text animation (`text.presets` lists them) |
| `camera.move {comp, preset, targetLayer?, point?, start?, duration?, …}` | pushHover, craneRise, orbit, parallax |
| `light.spotlight {comp, targetLayer, start?, duration?, …}`, `light.sheen {id, start?, duration?}` | A light that follows a layer; a sheen across one |
| `layer.liftShadow {id, elevation?, to?, start?, duration?, keys?, ease?, …}` (`keys`: the elevation's `[{time, value}]`), `layer.shake {comp, layer \| camera, time?}`, `layer.handheld {comp, layer \| camera, start?, end?}` | Depth and camera feel |
| `layer.hop {comp, layer, to, start?, duration?}`, `layer.gather {comp, layers, start?, duration?, stagger?}` | Arrivals |
| `transition.iris`, `transition.morphRect`, `transition.zoomThrough` | Carries from one scene into the next |

## Previews

`motion_inspect {"path": …, "preview": true, "target": {"id": "comp:1", "time": 2}}` shows the
frame at 2 s; `"target": {"id": "comp:1", "range": {"start": 0, "duration": 4}, "frames":8}` a contact sheet. A
preview never moves anything.

## Example 1: a designed title, exported as MP4

A new project is 1920 × 1080 at 30 fps. Make the background, the title and the subtitle:

```json
motion_run {"path": "Title.kmotion", "steps": [
  {"command": "comp.settings", "params": {"id": "comp:1", "duration": 4}},
  {"command": "layer.add", "params": {"comp": "comp:1", "kind": "solid", "name": "Background", "color": {"rgb": "#141b2d"}}},
  {"command": "layer.add", "params": {"comp": "comp:1", "kind": "text", "text": "Kition", "position": [960, 500], "fontSize": 150, "style": "Bold", "fill": {"rgb": "#ffffff"}}},
  {"command": "layer.add", "params": {"comp": "comp:1", "kind": "text", "text": "Documents your agent can edit", "position": [960, 640], "fontSize": 52, "style": "Medium", "fill": {"rgb": "#c7d2fe"}}}
]}
```

The answers give the layers' ids: `layer:4`, `layer:27`, `layer:66`. Then give the frame depth and
motion:

```json
motion_run {"path": "Title.kmotion", "steps": [
  {"command": "effect.apply", "params": {"id": "layer:4", "effect": {"kind": "gradientRamp", "shape": "radialRamp", "start": [960, 430], "startColor": {"rgb": "#3a4566"}, "end": [2208, 430], "endColor": {"rgb": "#090c14"}}}},
  {"command": "effect.apply", "params": {"id": "layer:27", "effect": {"kind": "glow", "radius": 38}}},
  {"command": "effect.apply", "params": {"id": "layer:66", "effect": {"kind": "dropShadow", "distance": 8, "softness": 24, "opacity": 0.5}}},
  {"command": "layer.applyTextPreset", "params": {"id": "layer:27", "preset": "blurSlide", "start": 0.2}},
  {"command": "layer.applyTextPreset", "params": {"id": "layer:66", "preset": "blurSlide", "variant": "subtitle", "start": 0.8}}
]}
motion_check {"path": "Title.kmotion"}
motion_export {"path": "Title.kmotion", "format": "mp4", "to": "Title.mp4"}
```

## Pitfalls

- **An empty composition:** a new project has one empty composition, so `motion_check` reports
  `motion.empty-comp` until you add a layer.
- **The stack:** layers are listed top first; a new layer goes on top unless `before` names one.
- **Animated properties:** `prop.set {value}` is refused on a property that has keys: give its
  whole `keys` list.
- **Files:** import workspace media with `file.import`; `motion_export` writes the finished movie
  to a new workspace file.

## Checks

`motion_check` lists what is wrong with the project. Each diagnostic has a stable `code`, a
`severity` (`error`, `warning` or `info`), a `message`, a `target` (`comp:1/layer:4`) and, for
some, a `fix`: a step to run as it is. Act on the code, not on the message, and run a fix only
when it is what the person asked for.

| Code | Severity | What to do |
|---|---|---|
| `motion.missing-footage` | error | The footage's file is gone: ask the person for it, or delete the layers that use it (`edit.delete {ids}`) |
| `motion.missing-source` | error | `fix` deletes the layer whose item is gone |
| `motion.missing-parent` | error | `fix` unparents it (`layer.set {ids, parent: null}`) |
| `motion.missing-matte` | error | `fix` drops the matte (`layer.set {ids, trackMatte: null}`) |
| `motion.zero-duration` | warning | `fix` deletes the layer; or give it a `duration` |
| `motion.outside-comp` | warning | Move it into the composition (`layer.set {ids, start}`), or lengthen the composition (`comp.settings {id, duration}`) |
| `motion.clipped-light` | warning | `fix` composites the project at 32 bits a channel, which keeps an EXR's light above white |
| `motion.empty-comp` | info | A new project starts empty; add layers |
| `motion.same-name` | info | An expression that names one of them (`comp("…")`, `footage("…")`) gets the first: give a composition another name (`comp.settings {id, name}`), or have the person rename the footage |
| `motion.flat-background`, `motion.no-depth` | info | The frame looks flat: a radial ramp of the background's colour, or a glow on the key elements |
| `motion.small-title`, `motion.weak-hierarchy`, `motion.thin-type`, `motion.small-text`, `motion.low-contrast` | info | Type that reads small, close in size, faint or low in contrast: `fix` sets the size, weight or colour |
| `motion.static-text` | info | Text that never moves: `fix` gives it a `blurSlide` entrance |
| `motion.text-offscreen`, `motion.text-covered` | warning | Text cut by the frame or covered by another layer at a time when it is seen |
| `motion.missing-font` | info | The font is drawn with a fallback: pick another family |
| `motion.short-read`, `motion.dense-text`, `motion.safe-area` | info | Extend the visible span, split text across scenes, or move the title into the safe area |
| `motion.truncated` | info | More of one code than listed: fix those and check again |

## Others' changes

Pass `basis` (the `revision` of your last answer) with every write. Others (the person, another
agent, another program changing the file) may have changed the project since; `others` in the
answer says what, by the same ids. With `basis`, a write is refused as a whole
(`error.code: "conflict"`, nothing run) when others changed what it acts on or what its result is
computed from; it applies after any other change, and the saved result holds both edits. The
conflict names the object by its id (`layer:4`). Read again and send the write with the new
`revision`.
