---
name: photo-editing
description: "Create, inspect, edit and check a layered image (PSD, PSB, or .kphoto) with the Kition Photo kit's tools: layers, adjustments, filters, selections, transforms, type, and more. Use when the user asks to make, read, change, review or fix PSD, PSB, or .kphoto files in this project. Use for posters, video covers and thumbnails made from a workspace photo."
---

<!-- Generated from kition-photo agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

This plugin serves one tool set for every kit by default (KITION_KITS_UNIFIED): the
`photo_<action>` tools this guide names are `mcp__kition__kit_<action>`, routed by the file's
extension (`photo_run` is `mcp__kition__kit_run`, `photo_check` is `mcp__kition__kit_check`).
With KITION_KITS_UNIFIED=false they are `mcp__kition__photo_<action>`. Paths are relative to the
workspace folder.

The editable image stays in the workspace. For a requested PNG or JPEG, use `mcp__kition__kit_export` and call `present` with the returned path.

# Photo kit

## Make a poster, video cover or thumbnail from a photo

1. Embed the workspace PNG or JPEG at the requested size with `photo_create`, for example `{"path":"Poster.psd","source":"landscape.png","size":{"width":1080,"height":1440}}`. For a 16:9 video cover, use 1920 × 1080. On an existing canvas use `file.placeEmbedded` with `{"path":"landscape.png","cover":true}`.
2. Send one `photo_run` with the created path, its revision as `basis`, `"save":true` and the following three `steps` in order. The saved PSD is the editable deliverable.
   - Frame with `image.reframe`. For a portrait poster use `{"aspect":"3:4"}` and let Photo choose. A wide still can sit in a `band` with an editable mask blending its edges into a gradient sampled from the photo. For a full-bleed video thumbnail use `{"aspect":"16:9","layout":"fullBleed"}`. The `fullBleed` layout fills the frame. Use `minimal` for small type near an edge. Both framing and type accept `layout`. The frame result gives each detected subject in `subjects` and their union in `subject`, in canvas pixels as [x,y,width,height].
   - Grade with `image.applyLook`, for example `{"style":"japanese-film","amount":0.8}`. Other editable looks include cinematic, golden-hour, night-neon and mono.
   - Set editable type with `text.posterLayout`, for example `{"title":"The Crossing","subtitle":"A summer film","date":"August 16"}`. For a cover, keep the title big enough to read at 320 px wide. Use a short title on one line and a smaller supporting line. Photo uses subject clearance and background contrast to choose placement and light or dark type.
3. To revise, send just the changed settings in one saved `photo_run` using the latest revision. For “move the title to the top-right sky” use `{"command":"text.posterLayout","params":{"position":"topRight"}}`. The top-right anchor uses full-bleed. If the subjects leave too little room there, report the placement error. Use `"position":"auto"` when another placement is acceptable. For “make the title bigger” use `{"command":"text.posterLayout","params":{"emphasis":1.25}}`. Emphasis is absolute from a default of 1. Include a new `tagline` in the same step if requested. Omitted copy stays editable and reflows with the title.
4. Run `photo_check` and follow any indicated fix. Use `photo_export` for the requested image, e.g. `{"path":"Cover.psd","format":"jpg","to":"Cover.jpg"}` or `{"path":"Poster.psd","format":"png","to":"Poster.png"}`. Present the returned path. Inspect with `preview:false` when you only need measurements.

## Split a picture into layers

1. `photo_create` with the workspace picture as `source` at its own size, then one saved `photo_run` with `image.splitLayers` on the picture's layer (`photo_inspect` gives its id). It replaces the layer with a group: a hidden `Original`, `Sky`, background and foreground layers (each an editable mask over one completed plate), one masked layer per subject and an overlay of small bright marks (embers, sparkles).
2. Box each subject you can see, front or back, in canvas pixels: `{"subjects":[{"name":"Girl","area":{"x":x,"y":y,"width":w,"height":h}}],"names":{"background":"Buildings","foreground":"Rubble"}}`. Add `include` points on parts that share the background's colour (dark hair against a night sky, a dark sleeve) and `exclude` points on background inside the box. Without `subjects` Photo boxes the salient parts itself, which merges touching subjects.
3. The answer lists each layer's id, name, role and `area`, `edge` scores per subject and any warning codes. Run `photo_check`; for `photo.split-matte-halo` or `photo.split-matte-uncertain` run the split again (undo first) with points on that edge. The fill is classical: plausible for walls, windows and sky, not for faces or text hidden behind a subject.

For other editing commands and advanced options, read the relevant section of `references/guide.md` in this skill’s base directory.
