---
name: design-editing
description: "Create, inspect, edit and check a design (.kdesign and SVG) with the Kition Design kit's tools: posters, covers, social posts, banners and cards: pages of any size, texts, shapes, pictures, QR codes, frames that lay out their layers, brand colors and text styles; `page.adapt` makes the same design in another size, which follows the first. Use when the user asks to make, read, change, review or fix .kdesign and SVG files in this project."
---

<!-- Generated from kition-design agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

This plugin serves one tool set for every kit by default (KITION_KITS_UNIFIED): the
`design_<action>` tools this guide names are `mcp__kition__kit_<action>`, routed by the file's
extension (`design_run` is `mcp__kition__kit_run`, `design_check` is `mcp__kition__kit_check`).
With KITION_KITS_UNIFIED=false they are `mcp__kition__design_<action>`. Paths are relative to the
workspace folder.

The kit's file is the result: it is written in its own format, so it needs no conversion, Python
script or `office_render` / `office_convert` step. Look at it with
`mcp__kition__kit_inspect` (`preview: true` returns pictures) and check it with
`mcp__kition__kit_check`. Do not call `present` for it: the card at the end of the turn shows the
person the file, its pictures and its state.

# Design kit

The Design kit makes pictures with words in them (`.kdesign`): posters, covers, social posts, banners,
cards. A design has pages of any size; a page holds texts, shapes, pictures, QR codes and frames that lay
out what is in them. The same design can be had in other sizes that follow the first, and written out as
PNG, JPEG, SVG or PDF. An `.svg` file is opened the same way and stays an SVG: it has one page, and only what you
change in it is written.

<!-- agent-start -->
## Start here

Lengths are **pixels** of a picture exported at its own size, counted from the top left corner of what a
layer lies in. Colors are `{"rgb": "#RRGGBB"}`. Later layers lie in front of earlier ones. Name things by
the id you read: `page:…`, `layer:…`, `swatch:…`, `textStyle:…`; a new design's page is `page:page`.

1. `design_create` makes a design with one empty page of `size`, `design_inspect {"path"}` reads one.
2. Write in one `design_run`: `as` names what a step makes, `"$name"` is its id in a later step. A step
   that fails undoes the whole run. Begin with brand colors and text styles, then use them by name.
3. Say who it is for and what must be read first: one heading, at least twice as large as the rest,
   few words, wide margins (80 on 1080), one or two fonts.
4. Leave out a text's `height`, and give `width` for lines that break. Put texts that belong together in a
   frame with a `layout`, so nothing overlaps when words change.
5. `design_check`, mend what it reports, then **look**: `design_inspect` with `"preview": true`.
6. Other sizes: finish one page, then `page.adapt`, and look at each. `design_export` writes the files.

```json
design_create {"path": "Market.kdesign", "size": {"width": 1080, "height": 1440}}
design_run {"path": "Market.kdesign", "steps": [
{"command": "swatch.add", "params": {"name": "Leaf", "color": {"rgb": "#1F5C45"}}, "as": "leaf"},
{"command": "swatch.add", "params": {"name": "Paper", "color": {"rgb": "#F6EFE2"}}, "as": "paper"},
{"command": "swatch.add", "params": {"name": "Sun", "color": {"rgb": "#E8742A"}}, "as": "sun"},
{"command": "style.add", "params": {"name": "Heading", "fontFamily": "Smiley Sans", "fontSize": 230, "lineSpacing": 1.05, "colorSwatch": "$leaf"}, "as": "heading"},
{"command": "style.add", "params": {"name": "Body", "fontFamily": "Screen Sans SC", "fontSize": 44, "lineSpacing": 1.5}, "as": "body"},
{"command": "page.set", "params": {"id": "page:page", "fillSwatch": "$paper"}},
{"command": "shape.add", "params": {"parent": "page:page", "geometry": {"preset": "ellipse"}, "fillSwatch": "$sun", "frame": {"x": 600, "y": -160, "width": 640, "height": 640}}},
{"command": "text.add", "params": {"parent": "page:page", "text": "秋日\n市集", "textStyle": "$heading", "frame": {"x": 80, "y": 380}}},
{"command": "frame.add", "params": {"parent": "page:page", "name": "Facts", "fillSwatch": "$leaf", "frame": {"x": 80, "y": 1040, "width": 920}, "layout": {"direction": "vertical", "gap": 12, "padding": {"left": 48, "top": 48, "right": 48, "bottom": 48}}}, "as": "facts"},
{"command": "text.add", "params": {"parent": "$facts", "text": "10 月 10 日 周六 10:00–18:00", "textStyle": "$body", "color": {"rgb": "#FFFFFF"}}},
{"command": "text.add", "params": {"parent": "$facts", "text": "老码头 3 号仓，免费入场", "textStyle": "$body", "color": {"rgb": "#FFFFFF"}}}
]}
design_check {"path": "Market.kdesign"}
design_export {"path": "Market.kdesign", "to": "Market.png"}
```

### When something is wrong

| You see | Do |
|---|---|
| words cut off or over the edge | leave out `height`, or take a smaller `fontSize` |
| words hard to read on a picture | a half-clear shape between them, or a plain part of the picture |
| a layer in a layout does not move | it has no `x`, `y` there: change `layout`, or its place with `layer.move` |
| a word changed on the first page stays old on another | it was set there too, and is its own since: set it there again |
| the check says `design.missing-font` | take a name of `font.list` |
<!-- /agent-start -->

## Tools

| Tool | Does |
|---|---|
| `design_inspect` | The design: its pages with their layers from back to front, each with its kind, name, box and words, and the brand's colors and text styles; `preview: true` adds a picture, of the page or layer in `target` |
| `design_check` | What is wrong with the design, as diagnostics, many with a `fix` to run as it is |
| `design_query` | Reads objects and their fields |
| `design_commands` | The commands, each with its parameters |
| `design_run` | Runs command steps `{command, params, as?}` in order, all or none; an undo takes back one step, not the run |
| `design_create` | Makes a new design with one empty page |
| `design_export` | Writes `.png`, `.jpg`, `.svg` or `.pdf` |
| `design_draft_ready`, `design_draft_reopen` | Asks the person to review your draft, or takes it back |

Every tool takes `path`, the design's path in the workspace. With `draft: true` your edits go to your
draft of the design; only the person merges or discards a draft.

## Sizes

| For | Size |
|---|---|
| a post in portrait, a poster | 1080 × 1440 |
| a square post | 1080 × 1080 |
| a story, a phone's full screen | 1080 × 1920 |
| a link's picture | 1200 × 630 |
| an article's cover | 900 × 383 |

People see these on a phone, about 390 wide: on a page 1080 wide, words under 34 are hard to read there.

## Layers

- **Text**: `text.add` answers the `frame` it came out with. Without `frame.width` it is as wide as its
  longest line. `ranges` makes a part look otherwise: `[{"start": 0, "end": 2, "color": …}]`, characters
  counted from 0, `end` not in it.
- **Shape**: `geometry` is `{"preset": …}`, a rectangle without it; a line is `{"preset": "line"}` with a
  `stroke` and a height of 0.
- **Picture**: `image.add` with `path`, a file of the workspace. It covers its box and is cut, never
  stretched; `focus` says what stays in sight, `geometry` cuts it to an outline such as an ellipse.
- **QR code**: `code.add`; at least 120 wide on a page of 1080, and nothing on it.
- **Frame**: a box with a look of its own. `layout` puts its layers in a row or a column. In one, `sizing`
  `{"horizontal": "fill"}` takes the room that is left, and `hug` is as large as what is in it.
- **Group**: `arrange.group` puts layers together that move as one.

A `fill` is `{"color": …}`, `{"gradient": {"angle": 90, "stops": [{"position": 0, "color": …}, …]}}` or
`{"none": true}`.

## Other files

`file.import` with `path` brings in an SVG, a PDF, an AI file or a picture. Without `parent` it becomes pages of its
own (`pages` names those of a PDF: `1-3,5`); with `parent` it goes in there as one layer, `frame` says where and how
large. Shapes and words of an SVG can be changed like any others; a page of a PDF is a picture and its words cannot.
`drawnAsPictures`, `missingFonts` and `missingImages` in the answer say what did not come as it was: tell the person.

## Brand

A brand color (`swatch.add`) is used with `fillSwatch`, `strokeSwatch` or `colorSwatch`, a text style
(`style.add`) with `textStyle`. Change it once, with `swatch.set` or `style.set`, and all that uses it
changes. What a text says itself wins over its style; `null` gives it back to the style.

## Other sizes

`page.adapt` makes a page of another size from one that is finished. What is on it follows its original:
a word or a color changed there changes on every size. What you set on the new page is its own and does
not follow any more, so there set places and sizes (`frame`, `sourceScale`), not words or colors.
`needsReview` in the answer says the shape is so different that the arrangement should be looked at.
A word that is on several pages is changed on all of them with `edit.replace {"text", "replacement", "all": true}`;
the rest of the design stays as it is.
A size with room for less gets only some layers: `ids` names those that go along, the others are hidden there.

## What the check says

Errors are to be mended; warnings are looked at; infos are advice on the design. What is meant to be so is
told to the layer: `layer.set {"ids": […], "ignoredChecks": ["design.outside-page"]}`.

## Another example

A cover that is also wanted as a square and as a link's picture:

```json
design_create {"path": "Talk.kdesign", "size": {"width": 1080, "height": 1440}}
design_run {"path": "Talk.kdesign", "steps": [
  {"command": "page.set", "params": {"id": "page:page", "fill": {"color": {"rgb": "#14213D"}}}},
  {"command": "frame.add", "params": {"parent": "page:page", "name": "Words", "frame": {"x": 90, "y": 120, "width": 900}, "layout": {"direction": "vertical", "gap": 48}}, "as": "words"},
  {"command": "text.add", "params": {"parent": "$words", "text": "Design for\nbusy people", "fontFamily": "Bricolage Grotesque", "fontWeight": 700, "fontSize": 160, "lineSpacing": 1.05, "color": {"rgb": "#FFFFFF"}, "sizing": {"horizontal": "fill"}}},
  {"command": "text.add", "params": {"parent": "$words", "text": "A talk in three parts, Thursday at 19:00", "fontFamily": "Inter", "fontSize": 48, "color": {"rgb": "#FCA311"}, "sizing": {"horizontal": "fill"}}},
  {"command": "shape.add", "params": {"parent": "page:page", "geometry": {"preset": "ellipse"}, "fill": {"color": {"rgb": "#FCA311"}}, "frame": {"x": 190, "y": 720, "width": 700, "height": 600}}},
  {"command": "page.adapt", "params": {"id": "page:page", "width": 1080, "height": 1080, "name": "Square"}, "as": "square"},
  {"command": "page.adapt", "params": {"id": "page:page", "width": 1200, "height": 630, "name": "Link"}}
]}
design_inspect {"path": "Talk.kdesign", "preview": true, "target": {"objectId": "page:page"}}
design_export {"path": "Talk.kdesign", "to": "Talk.pdf"}
```
