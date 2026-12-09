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

First call `mcp__kition__motion_media` with `{"command":"analyze","file":"source.mp4"}` for
native `footage.analyze`. Read the timed visual cues before writing any copy. Choose one hook
and one or two short supporting lines in the user's language. Anchor each in a reported image,
palette or contrast between shots, or in story details supplied by the user. A cool sky giving
way to a warm face can become a line about looking for someone under that sky. Skip generic
pacing and promotional copy. A lettering flag identifies visible markings. Only quote words or
dialogue when their text is actually supplied.

```json
motion_create {"path":"Cut.kmotion","size":{"width":1080,"height":1920}}
motion_run {"path":"Cut.kmotion","basis":"<returned revision>","steps":[
  {"command":"video.montage","params":{"file":"source.mp4","duration":{"seconds":15},"title":"<hook>","captions":["<line drawn from the visual cues>"]}}
]}
motion_export {"path":"Cut.kmotion","format":"mp4","to":"Cut.mp4"}
```

Use the returned path and revision immediately for the montage. Its receipt supplies the visual checks. On success, call export next and present the returned MP4 in this turn. Request images only for an explicit visual review.
For an explicitly project-only brief, deliver the saved project. The receipt gives the opening title,
caption text and timing, closing line and editable layer IDs. A singular caption replacement
changes the hook (the title when it serves as the hook). Use `layer.setText` with its layer ID for
a text-only edit. To change the pace too, rerun the montage with the original file, title, complete
caption list and closing line, changing only the requested text and pace (`slow`, `medium` or `fast`).
Preserve timing with `{text, at: start, duration: end - start}` (ticks, as the receipt gives them) from each caption in the receipt. Replace all captions only on an explicit request for all.
For detailed object changes request `changes: "all"` on the run.

## One prompt to a short video

A request such as "make a 15-second vertical video about our product" is a complete brief: do not ask questions
first. In the same turn, create the project, compose the storyboard and check its scene receipt. For a movie,
export and present the returned path. For a vertical short without a requested resolution, create the project at 1080 × 1920 and 30 fps
(720 × 1280 only for an explicitly requested preview); for landscape use 1920 × 1080. Write short copy in the
user's language: a hook of two to eight characters, then always one `stat` scene with a big number or a
before-and-after change (`1 句话 → 15 秒`), then what the product does (a `list` lands one item per beat), then the
brand wordmark with a call to action.

```json
motion_create {"path":"Intro.kmotion","size":{"width":1080,"height":1920}}
motion_run {"path":"Intro.kmotion","steps":[
  {"command":"comp.settings","params":{"frameRate":30,"duration":{"seconds":15}}},
  {"command":"video.storyboard","params":{"duration":{"seconds":15},"theme":"midnight","bpm":128,"scenes":[
    {"component":"hook","text":"One prompt. One video.","accent":"One prompt."},
    {"component":"stat","text":"1 prompt → 15 seconds","subtitle":"From an idea to a finished video"},
    {"component":"list","text":"Create with words","items":["Documents","Slides","Video"]},
    {"component":"outro","text":"Kition","subtitle":"Start with an idea"}
  ]}}
]}
motion_export {"path":"Intro.kmotion","format":"mp4","to":"Intro.mp4"}
```

For an explicit frame review, request `motion_inspect` with `preview: true` and `target: {"range":[{"seconds":0},{"seconds":15}],"frames":8}`.

For other editing commands and advanced options, read the relevant section of `references/guide.md` in this skill’s base directory.
