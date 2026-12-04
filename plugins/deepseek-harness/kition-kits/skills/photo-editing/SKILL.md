---
name: photo-editing
description: "Create, inspect, edit and check a layered image (PSD, PSB, or .kphoto) with the Kition Photo kit's tools: layers, adjustments, filters, selections, transforms, type, and more. Use when the user asks to make, read, change, review or fix PSD, PSB, or .kphoto files in this project. Use for posters and covers made from a workspace photo."
---

<!-- Generated from kition-photo agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

This plugin serves one tool set for every kit by default (KITION_KITS_UNIFIED): the
`photo_<action>` tools this guide names are `mcp__kition__kit_<action>`, routed by the file's
extension (`photo_run` is `mcp__kition__kit_run`, `photo_check` is `mcp__kition__kit_check`).
With KITION_KITS_UNIFIED=false they are `mcp__kition__photo_<action>`. Paths are relative to the
workspace folder.

The editable image stays in the workspace. For a requested PNG or JPEG, use `mcp__kition__kit_export` and call `present` with the returned path.

# Photo kit

## Make a poster or cover from a photo

Start with the person's workspace PNG or JPEG and the requested canvas size. Use Photo to decide the crop, grade and type placement. Keep the title, supporting copy and date editable in the PSD.

1. Create the document with `photo_create`, for example `{"path":"Poster.psd","size":{"width":1080,"height":1440},"source":"landscape.png"}`. The source is embedded and scaled to cover. For an existing canvas, use `file.placeEmbedded` with `{"path":"landscape.png","cover":true}`. Use the created path and revision as your next write's basis.
2. In `photo_run`, use `image.reframe` with `{"aspect":"3:4"}` to frame the embedded photo. Read its chosen layout and its subject and free rectangles, given in canvas pixels as [x,y,width,height]. Other aspects are 4:5, 9:16, 1:1 and 16:9. Omit `aspect` to keep the canvas size. Let Photo choose the layout unless the person requests a particular composition. A wide still on a tall poster usually gets a `band`, with the photo across the canvas and the title on a separate field. For `full-bleed`, the photo fills the canvas and the type sits in a calm area with a soft gradient where needed. Use `minimal` for small type near an edge. Both `image.reframe` and `text.posterLayout` accept an optional `layout` with those three values.
3. Grade the photo with `image.applyLook`, for example `{"style":"japanese-film","amount":0.8}`. Choose cinematic for cool shadows and warm highlights, night-neon for city lights, japanese-film for softer colour, golden-hour for warmth, or mono for a tonal study. The grade stays editable.
4. Compose editable type with `text.posterLayout`, for example `{"title":"The Crossing","subtitle":"A summer film","date":"August 16","style":"cinematic"}`. Enter a short title as one line. Let Photo fit its display type, set the subtitle below it in the type scale, accent the date and keep credits small.
5. For “make the title bigger,” use one `photo_run` call with the latest revision as `basis` and the single step `{"command":"text.posterLayout","params":{"emphasis":1.25}}`. Include any requested copy changes in the same step, for example `"tagline":"Meet me at dawn"`. Emphasis is an absolute multiplier from the default of 1. The component retains omitted copy and reflows the supporting lines.
6. Read `photo_check`, apply the indicated fixes, then `photo_export` with `{"path":"Poster.psd","format":"png","to":"Poster.png"}`. Deliver the exported file. Inspect with `preview:false` when you only need structure or measurements.

For other editing commands and advanced options, read the relevant section of `references/guide.md` in this skill’s base directory.
