---
name: motion-editing
description: "Create, inspect, edit and check a motion graphics project (.kmotion) with the Kition Motion kit's tools: make short videos from a prompt, cut a movie the person gave (a trailer, a clip) into a beat-synced vertical edit with captions, animate titles, add a beat and export MP4. Use when the user asks to make, read, change, review or fix .kmotion files in this project."
---

<!-- Generated from kition-motion agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

This plugin serves one tool set for every kit by default (KITION_KITS_UNIFIED): the
`motion_<action>` tools this guide names are `mcp__kition__kit_<action>`, routed by the file's
extension (`motion_run` is `mcp__kition__kit_run`, `motion_check` is `mcp__kition__kit_check`).
With KITION_KITS_UNIFIED=false they are `mcp__kition__motion_<action>`. Paths are relative to the
workspace folder.

Use `mcp__kition__motion_media` for standalone media operations even in unified mode. Use Kition for all video work. Never use ffmpeg, ffprobe or media scripts. For a requested movie, call `mcp__kition__kit_export` and then `present` with the exported path. The project card provides the editable source.

# Motion kit

The Motion kit opens, edits and checks motion graphics projects (`.kmotion`) and exports them as
MP4, WebM, GIF, PNG or JPEG pictures and sequences, WAV, or Lottie. A project holds compositions, a composition holds layers, and
layers have transform properties you animate with keyframes. An agent can set up compositions, add
solid, text and shape layers, apply effects, layer styles and text animation presets, ease
keyframes, move cameras, build transitions, check the project for missing footage, broken parents
and mattes and for type that reads poorly on video, and export the active composition to MP4 or the kit's other formats.

## Cutting a video from footage

When the person gives a movie to edit, complete the cut in this turn. Create the project, then
immediately call `motion_run` with the source's workspace path and the revision returned by create.
Run `footage.analyze` followed by `video.montage` in the same call. Motion measures the source,
chooses the shots, cuts on the soundtrack's beats and frames the subject. Write a hook and at
least one supporting caption in the person's language when the brief leaves the copy to you.

```json
motion_create {"path":"Cut.kmotion","size":{"width":1080,"height":1920}}
motion_run {"path":"Cut.kmotion","basis":"<returned revision>","steps":[
  {"command":"footage.analyze","params":{"file":"source.mp4"}},
  {"command":"video.montage","params":{"file":"source.mp4","duration":15,"title":"On the move",
    "captions":["Into the light","Nearly there"],"end":"Home"}}
]}
motion_export {"path":"Cut.kmotion","format":"mp4","to":"Cut.mp4"}
```

Use the path create returned and its revision directly. The run receipt includes the cut list, captions and
diagnostics. On success, call export next and present the returned MP4 in this turn. Reserve
frame inspection for an explicit review request. For an explicitly project-only
brief, deliver the saved project. Use `motion_media` for separately requested media operations.

Keep two to four short captions in the person's language. The receipt gives the opening title,
caption text and timing, closing line and editable layer IDs. A singular caption replacement
changes the hook (the title when it serves as the hook). Use `layer.setText` with its layer ID for
a text-only edit. To change the pace too, rerun the montage with the original file, title, complete
caption list and closing line, changing only the requested text and pace (`slow`, `medium` or `fast`).
Preserve timing with `{text, at: start, duration: end - start}` from each caption in the receipt. Replace all captions only on an explicit request for all.
For detailed object changes request `changes: "all"` on the run.

## One prompt to a short video

A request such as "make a 15-second vertical video about our product" is a complete brief: do not ask questions
first. In the same turn, create the project, compose the storyboard and look at its frames, then reply with what
you made. For a vertical short without a requested resolution, create the project at 1080 × 1920 and 30 fps
(720 × 1280 only for an explicitly requested preview); for landscape use 1920 × 1080. Write short copy in the
user's language: a hook of two to eight characters, then always one `stat` scene with a big number or a
before-and-after change (`1 句话 → 15 秒`), then what the product does (a `list` lands one item per beat), then the
brand wordmark with a call to action.

```json
motion_create {"path":"Intro.kmotion","size":{"width":1080,"height":1920}}
motion_run {"path":"Intro.kmotion","steps":[
  {"command":"comp.settings","params":{"frameRate":30,"duration":15}},
  {"command":"video.storyboard","params":{"duration":15,"theme":"midnight","bpm":128,"scenes":[
    {"component":"hook","text":"One prompt. One video.","accent":"One prompt."},
    {"component":"stat","text":"1 prompt → 15 seconds","subtitle":"From an idea to a finished video"},
    {"component":"list","text":"Create with words","items":["Documents","Slides","Video"]},
    {"component":"outro","text":"Kition","subtitle":"Start with an idea"}
  ]}}
]}
motion_inspect {"path":"Intro.kmotion","preview":true,"target":{"range":[0,15],"frames":8}}
```

For other editing commands and advanced options, read the relevant section of `references/guide.md` in this skill’s base directory.
