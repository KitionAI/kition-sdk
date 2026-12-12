---
name: photo-editing
description: "Create, inspect, edit and check a layered image (PSD, PSB, or .kphoto) with the Kition Photo kit's tools: layers (pixel, text, shape, fill, adjustment, group), their look, masks and layer styles, filters and adjustments on a region, transforms, the canvas and image size. Use when the user asks to make, read, change, review or fix PSD, PSB, or .kphoto files in this project. Use for posters, video covers and thumbnails made from a workspace photo."
---

<!-- Generated from kition-photo agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

This plugin serves one tool set for every kit by default (KITION_KITS_UNIFIED): the
`photo_<action>` tools this guide names are `mcp__kition__kit_<action>`, routed by the file's
extension (`photo_run` is `mcp__kition__kit_run`, `photo_check` is `mcp__kition__kit_check`).
With KITION_KITS_UNIFIED=false they are `mcp__kition__photo_<action>`. Paths are relative to the
workspace folder.

The editable image stays in the workspace. For a requested PNG or JPEG, use `mcp__kition__kit_export` and call `present` with the returned path.

# Photo kit

The Photo kit opens, edits and checks layered images (`.psd`, `.psb`, and its own `.kphoto`). An
agent adds layers of every kind with their content and look in one call, changes them, masks them,
applies filters and adjustments to an area, transforms and restacks them, sets type, changes the
canvas, checks the image and exports a flat PNG, JPEG, TIFF or WebP.

## Make a poster or video cover

1. Create an editable image from a workspace photo with
   `photo_create {"path":"Cover.psd","source":"landscape.png","size":{"width":1920,"height":1080}}`.
2. Give `photo_run` the path, the returned revision as `basis`, `"save":true` and these steps.

```json
[
  {"command":"image.reframe","params":{"aspect":"16:9","layout":"fullBleed"}},
  {"command":"image.applyLook","params":{"style":"cinematic","amount":0.8}},
  {"command":"text.posterLayout","params":{"title":"The Crossing","subtitle":"A summer film"}}
]
```

[`image.reframe`](/kits/photo/commands/image.reframe/) can choose the layout automatically.
Use `band` to leave a strip for type, `fullBleed` to fill the frame or `minimal` for small type near
an edge. [`image.applyLook`](/kits/photo/commands/image.applyLook/) adds editable layers.
Its styles include `cinematic`, `golden-hour`, `japanese-film`, `night-neon` and `mono`.

Revise [`text.posterLayout`](/kits/photo/commands/text.posterLayout/) using the latest revision.
Send only the changes to the title, subtitle, tagline, date or design. To enlarge the title use
`{"command":"text.posterLayout","params":{"emphasis":1.25}}`. To move it to the upper right use
`{"command":"text.posterLayout","params":{"position":"topRight"}}`.
Run `photo_check` and review the subject clearance. Use `photo_export` for a PNG or JPEG.

## Split a picture into layers

[`image.splitLayers`](/kits/photo/commands/image.splitLayers/)
`{id, subjects?: [{name?, frame, include?, exclude?}], names?}` replaces the picture's layer by a
group: a hidden Original, sky, background and foreground masks over one completed plate, one
masked layer per subject. It answers each layer's id, role and area.

For other editing commands and advanced options, read the relevant section of `references/guide.md` in this skill’s base directory.
