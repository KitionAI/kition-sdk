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
2. Use `photo_run` for the design commands. `image.reframe` with `{"aspect":"3:4"}` frames the original embedded pixels and returns the subject and free rectangles as [x,y,width,height]. It also accepts 4:5, 9:16, 1:1 and 16:9. Omit aspect to keep the canvas size.
3. Grade the photo with `image.applyLook`, for example `{"style":"japanese-film","amount":0.8}`. Choose cinematic for cool shadows and warm highlights, night-neon for city lights, japanese-film for softer colour, golden-hour for warmth, or mono for a tonal study. The grade stays editable.
4. Compose the requested copy with `text.posterLayout`, for example `{"title":"The Crossing","subtitle":"A summer film","date":"August 16","style":"cinematic"}`. Use one short subtitle, keep release information quiet, and give the main subject space. The component chooses a type scale, measures the copy and adds contrast where needed. For a revision, pass only changed fields, for example `{"emphasis":1.25,"tagline":"Meet me at dawn"}`. Emphasis is an absolute multiplier (default 1). Omitted copy stays in place.
5. Read `photo_check`, apply the indicated fixes, then `photo_export` with `{"path":"Poster.psd","format":"png","to":"Poster.png"}`. Deliver the exported file. Inspect with `preview:false` when you only need structure or measurements.

For other editing commands and advanced options, read the relevant section of `references/guide.md` in this skill’s base directory.
