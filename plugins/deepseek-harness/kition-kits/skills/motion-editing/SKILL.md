---
name: motion-editing
description: "Create, inspect, edit and check a motion graphics project (.kmotion) with the Kition Motion kit's tools: make short videos from a prompt, cut a movie the person gave (a trailer, a clip) into a beat-synced vertical edit with captions, animate titles, add a beat and export MP4. Use when the user asks to make, read, change, review or fix .kmotion files in this project. Export a finished MP4 with kit_export."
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

For other editing commands and advanced options, read the relevant section of `references/guide.md` in this skill’s base directory.
