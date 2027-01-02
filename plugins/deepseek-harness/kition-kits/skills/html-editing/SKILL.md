---
name: html-editing
description: "Create, inspect, edit and check a HTML document (HTML (.html or .htm)) with the Kition HTML kit's tools: HTML source replacement and undo/redo; HTML/CSS rendering and bounded JavaScript with supplied resources. Use when the user asks to make, read, change, review or fix HTML (.html or .htm) files in this project. Export a finished MP4 with kit_export."
---

<!-- Generated from kition-html agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

This plugin serves one tool set for every kit by default (KITION_KITS_UNIFIED): the
`html_<action>` tools this guide names are `mcp__kition__kit_<action>`, routed by the file's
extension (`html_run` is `mcp__kition__kit_run`, `html_check` is `mcp__kition__kit_check`).
With KITION_KITS_UNIFIED=false they are `mcp__kition__html_<action>`. Paths are relative to the
workspace folder.

For a requested movie, call `mcp__kition__kit_export` with the project path and an MP4 destination, then call `present` with the returned path. The project card keeps the editable source.

# HTML kit

The HTML kit opens, edits, renders and checks single HTML pages (`.html`, `.htm`) with their CSS and
a bounded JavaScript runtime. An agent can read a page's source, replace it, click the rendered page
and move its clock forward to see how its scripts react, and check the page for resources the kit
cannot load, script errors and CSS filters the renderer does not draw.

<!-- agent-start -->
## Start here

One rule: a page is its HTML source. `html_inspect` reads it whole as `details.source`, and
`file.setSource {"source"}` writes it whole; no command names an element. Your page is laid
out in 640 × 480 CSS pixels (`html_create` takes no `size`), and your preview shows it to its end.

1. `html_create {"path": "Hours.html"}` for a new page, or `html_inspect {"path": …}` for one
   that exists: its `details.source` and `revision`.
2. Change the source in your own text, keeping every byte you were not asked to change, and send
   it whole in one `html_run` step, with the last `revision` you were given as `basis`. A call
   that succeeds saves the page.
3. `html_check {"path": …}`, and fix what it reports; `"preview": true` on `html_run` or
   `html_inspect` shows the page.

`preview.click {"x", "y"}` (CSS pixels from the preview's top-left) and `preview.advance
{"duration"}` (milliseconds, at most 1000) run the page's scripts in the preview only, never in
the file: put them in the same `html_run` after the write, with `"preview": true` to see them.

```json
html_create {"path": "Hours.html"}
html_run {"path": "Hours.html", "preview": true, "steps": [
  {"command": "file.setSource", "params": {"source": "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Library hours</title>\n<style>body{margin:24px;font:16px/1.5 Inter,sans-serif}#more{position:absolute;left:24px;top:160px;width:160px;height:40px}</style></head>\n<body><h1>Library hours</h1><p id=\"hours\">Monday to Friday, 9:00 to 18:00</p>\n<button id=\"more\">Weekend</button>\n<script>document.getElementById(\"more\").onclick = () => { document.getElementById(\"hours\").textContent = \"Saturday, 10:00 to 14:00\"; };</script></body></html>\n"}},
  {"command": "preview.click", "params": {"x": 100, "y": 180}}
]}
```

Comments are kept beside the page, never in its file: `comment.list {}` reads the threads
(`thread:…`) and their comments (`comment:…`); `comment.add {"anchor": {"page": "page", "point":
{"x", "y"}}, "body"}` starts one at a point of the preview, the anchor as `comment.list` reads it;
`comment.reply {"id", "body"}` and `comment.resolve {"id"}` take a thread's `id`. A thread people
start in the editor can also be on text of the source, `{"ids": ["page"], "field": "source",
"range": {"start", "end"}, "quote"}` (characters of the source, as `edit.find` counts them): it
follows the source's edits, and once all its text is gone `comment.list` says `"orphaned": true`.
A thread at a point may carry the `quote` of the element there.

### When something is wrong

| You see | Do |
|---|---|
| `is the editor's, not an agent's` | use what the message names |
| `conflict` | others changed the page: `html_inspect` again and write from the new source, with the new `revision` |
| `html.resource-unavailable` | put the file in the page (a `data:` URL, `<style>`, `<script>`, inline SVG) or drop the reference |
| `html.javascript-error` | fix the script at the line the message names |
| `preview.click` answers `"changed": false` | the point missed: look at the preview and click inside the element |
| `source must be a string` | send the whole page as one JSON string (escape `"` and newlines) |
<!-- /agent-start -->

## Tools

The kit's prefix is `html`. Its tools are:

| Tool | Does |
|---|---|
| `html_inspect` | The page as JSON (its whole source, the engine, and whether scripts run), with a preview on request |
| `html_query` | The page's stored object, `page`, with its `source`; a comment thread by its id (`thread:…`) |
| `html_commands` | Finds commands by keywords, each with its parameter schema |
| `html_run` | Runs a list of command steps |
| `html_check` | What is wrong with the page, as diagnostics |
| `html_export` | Render an MP4 of the page animation to a new workspace file |
| `html_create` | Makes a new `.html` page (`path` only) |
| `html_draft_ready`, `html_draft_reopen` | Asks the person to review your draft, or takes it back to edit |

Every tool takes `path`, the page's path in the workspace. With `draft: true` your edits go to
your draft of the page and leave the file as it is; only the person merges or discards a draft.
`html_query {path}` reads the page as one stored object, whose `source` is the same text; writes go
through `html_run`, so there is no `html_batch`.

For a movie, use `html_export {"path":"Page.html","to":"Page.mp4","options":{"duration":3000,"fps":24}}`.
Rendering starts at page load. It uses an independent clock, so clicks in the open preview
are not recorded. Duration is in milliseconds (1 to 60000) and fps is 1 to 60. The larger the
page, the shorter its movie may be (640 x 480: a minute at 30 fps; 640 x 2880, the tallest a
movie shows: 13541 ms at 24 fps); a longer one is refused with the longest that fits. The export
keeps the HTML source unchanged.

The first picture is at 0 ms, after the first animation callback. An invalid script file, an uncaught error, an unhandled Promise rejection or
a timer left due at the step limit stops the export. The error gives the time of the first
affected picture, the page time of the failure and its cause. If an animation runs out of
instructions, reduce the work in its callbacks or shorten the movie before retrying.

For music or narration, use an `<audio autoplay>` element with a recording in a data URL.
The movie includes the audio tracks of `<video autoplay>` elements too. Playback starts at
page load and honours `loop` and `muted`. The first nested `<source>` supplies the recording
when the element has no `src`. The editor can also supply local resources. Remote URLs are
never fetched and an unavailable automatic recording stops the export.

## Addressing and coordinates

- A document is one page's **HTML source**. `html_inspect` answers the whole source
  (`details.source`), the same word [`file.setSource`](/kits/html/commands/file.setSource/) takes;
  `preview: true` adds the rendered page, and with `target: {path}` only the element that CSS
  selector names, with a margin, wherever on the page it is: a diagnostic's `target`, or your own
  (`#hours`), also for what a long page's preview leaves out.
- There are no per-element commands and no element ids: you edit the page by writing its whole
  source.
- Your page is always laid out in **640 × 480 CSS pixels** (`100vh` is 480): a page has no size of
  its own. The person's editor shows it whole, scrolling a long one. Your preview is that
  viewport, longer when the page is: to the end of the content, at most 1920 × 2880 pixels of it.
  A preview that leaves some out says the whole page's size in `preview.page`; look at the rest with
  `target: {path}`.
- [`preview.click`](/kits/html/commands/preview.click/) `{x, y}` takes **CSS pixels** on the rendered
  page, from its top-left corner `(0, 0)`, with `x` growing right and `y` growing down.
- [`preview.advance`](/kits/html/commands/preview.advance/) `{duration}` takes a whole number of
  **milliseconds** (at most 1000).

## Workflow

1. `html_inspect {path}`: read the current source and the `revision`.
2. `html_commands` when you need a command other than the ones below. Use the exact id it returns
   and follow its parameter schema; never guess a command id.
3. Change the source in your own text: keep everything you were not asked to change, byte for
   byte. Then `html_run {path, basis, steps: [{command: "file.setSource", params: {source}}]}`,
   with the last `revision` you were given as `basis`. A call that succeeds saves the page
   (`save` defaults to `true`).
4. `html_check {path}`, then fix what it reports.
5. `html_inspect {path, preview: true}` to look at the result.

## Common tasks

| Command | Params | What it does |
|---|---|---|
| [`file.setSource`](/kits/html/commands/file.setSource/) | `{source}` | Replaces the whole page with `source` (one undo step) |
| [`preview.click`](/kits/html/commands/preview.click/) | `{x, y}` | Clicks the preview at those pixels (runs the page's handlers; the source is unchanged) |
| [`preview.advance`](/kits/html/commands/preview.advance/) | `{duration}` | Moves the preview's clock (timers, animations; the source is unchanged) |
| [`edit.undo`](/kits/html/commands/edit.undo/), [`edit.redo`](/kits/html/commands/edit.redo/) | `{}` | Takes back or redoes your own last step |
| [`comment.list`](/kits/html/commands/comment.list/) | `{}` | The comment threads, each with its `id` (`thread:…`) and its comments' `id`s (`comment:…`) |
| [`comment.add`](/kits/html/commands/comment.add/) | `{anchor: {page: "page", point: {x, y}}, body}` | Starts a comment thread at a point of the rendered page (CSS pixels, as `preview.click`), with the anchor as `comment.list` reads it, and answers its `id`; comments are kept with the page's history, never in the HTML file |
| [`comment.reply`](/kits/html/commands/comment.reply/) | `{id, body}` | Replies in the thread `id` and answers the reply's `id` |
| [`comment.edit`](/kits/html/commands/comment.edit/) | `{id, body}` | Changes the text of your comment `id` (`comment:…`) |
| [`comment.resolve`](/kits/html/commands/comment.resolve/) | `{id}` | Marks the thread `id` resolved (`resolved: false` opens it again) |
| [`comment.move`](/kits/html/commands/comment.move/) | `{id, anchor: {page: "page", point: {x, y}}}` | Moves the thread `id` to another point of the page |
| [`comment.delete`](/kits/html/commands/comment.delete/) | `{id}` | Deletes the comment `id` (`comment:…`), or the thread `id` with everything in it |

## Example 1: add a link under the date

```json
html_inspect {"path": "index.html"}
→ details.source: "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Spring concert</title></head>\n<body><h1>Spring concert</h1><div class=\"card\"><p>Saturday 8 pm, Town Hall</p></div></body></html>\n"
html_run {"path": "index.html", "steps": [{"command": "file.setSource", "params": {"source": "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Spring concert</title></head>\n<body><h1>Spring concert</h1><div class=\"card\"><p>Saturday 8 pm, Town Hall</p><p><a href=\"tickets.html\">Tickets</a></p></div></body></html>\n"}}]}
html_check {"path": "index.html"}
→ {"diagnostics": []}
```

## Example 2: fix what the check finds

```json
html_inspect {"path": "poster.html"}
→ details.source: "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Open studio</title></head>\n<body><h1>Open studio</h1><img src=\"images/poster.png\" alt=\"Poster\" width=\"120\"></body></html>\n"
html_check {"path": "poster.html"}
→ {"diagnostics": [{"code": "html.resource-unavailable", "severity": "error", "target": {"path": "html > body > img"}, "message": "The page asks for `images/poster.png`, which the kit cannot load, so it is missing."}]}
```

The kit you run does not load linked files, even ones in the workspace (only the editor's preview
shows files beside the page), so replace the image with a drawn placeholder (or the picture as a
`data:` URL):

```json
html_inspect {"path": "poster.html"}
→ details.source: "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Open studio</title></head>\n<body><h1>Open studio</h1><img src=\"images/poster.png\" alt=\"Poster\" width=\"120\"></body></html>\n"
html_run {"path": "poster.html", "steps": [{"command": "file.setSource", "params": {"source": "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Open studio</title></head>\n<body><h1>Open studio</h1><div style=\"width:120px;height:80px;background:#5645d4\" role=\"img\" aria-label=\"Poster\"></div></body></html>\n"}}]}
html_check {"path": "poster.html"}
→ {"diagnostics": []}
```

A script error names the line:

```json
html_inspect {"path": "title.html"}
→ details.source: "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Spring concert</title></head>\n<body><h1 id=\"title\"></h1>\n<script>document.getElementById(\"title\").textContent = missingTitle;</script></body></html>\n"
html_check {"path": "title.html"}
→ {"diagnostics": [{"code": "html.javascript-error", "severity": "error", "message": "Uncaught JS error in <inline script>: ReferenceError: missingTitle is not defined (unknown at :1:24)."}]}
html_run {"path": "title.html", "steps": [{"command": "file.setSource", "params": {"source": "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Spring concert</title></head>\n<body><h1 id=\"title\"></h1>\n<script>document.getElementById(\"title\").textContent = \"Spring concert 2026\";</script></body></html>\n"}}]}
html_check {"path": "title.html"}
→ {"diagnostics": []}
```

## Example 3: show a picture the host keeps

A picture a person added in another Kition document (a note, a board) is kept by the host and
named by the SHA-256 of its bytes, `kition-asset:<64 lower-case hexadecimal characters>`. Name it
the same way in the page, in `src`, `href` or a CSS `url()`:

```json
html_inspect {"path": "flyer.html"}
→ details.source: "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Flyer</title></head>\n<body><h1>Open studio</h1></body></html>\n"
html_run {"path": "flyer.html", "steps": [{"command": "file.setSource", "params": {"source": "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Flyer</title></head>\n<body><h1>Open studio</h1><img src=\"kition-asset:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08\" alt=\"Poster\" width=\"120\"></body></html>\n"}}]}
html_check {"path": "flyer.html"}
→ {"diagnostics": [{"code": "html.resource-unavailable", "severity": "error", "target": {"path": "html > body > img"}, "message": "The page asks for `kition-asset:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08`, which the kit cannot load, so it is missing."}]}
```

The kit you run holds no asset, so it reports the reference; the person's editor draws the picture
from the host's store. A picture that is a file of the workspace keeps its relative path
(`images/poster.png`); never write a path or a web address as `kition-asset:`.

## Pitfalls

- **The whole page:** [`file.setSource`](/kits/html/commands/file.setSource/) replaces the whole
  page, so always start from the source `html_inspect` gave you, and send it with `basis`: a write
  over a change you have not read is refused (`conflict`) instead of undoing that change.
- **Preview only:** [`preview.click`](/kits/html/commands/preview.click/) and
  [`preview.advance`](/kits/html/commands/preview.advance/) change only the preview, never the saved file.
- **Linked files:** your preview loads no file but the page: not images, stylesheets or scripts it
  links from the workspace (`images/logo.png`, `style.css`, `app.js`), and nothing from the network.
  Each one is reported as `html.resource-unavailable` (a person's editor shows the files of the
  page's folder). Write CSS and scripts in the page, and
  pictures as `data:` URLs or inline SVG.
- **Pictures the host keeps** are named `kition-asset:<sha256>` (Example 3): exactly
  `kition-asset:` and 64 lower-case hexadecimal characters, with no query or fragment; anything
  else is never drawn. You cannot add bytes to the host's store, and your preview reports such a
  reference as `html.resource-unavailable`; a person's editor draws it.
- **Long sources** are fine; send the source as one string (escape quotes and newlines as JSON
  requires).
- **Undo:** your [`edit.undo`](/kits/html/commands/edit.undo/) takes back your own steps only; the
  person's edits stay.
- **Comments you have dealt with** are resolved ([`comment.resolve`](/kits/html/commands/comment.resolve/)),
  not deleted: a deleted thread takes with it what others wrote there.
- **A page that cannot be drawn** is not a diagnostic: `html_inspect` with a preview fails with the
  engine's message, and `html_check` reports nothing. Undo or simplify what you last added.

## Checks

`html_check` lists what is wrong with the page. Each diagnostic has a stable `code`, a
`severity` (`error`, `warning` or `info`), a `message`, a `target` and, for some, a `fix`: a
command step to run as it is. Act on the code, not on the message. A `fix` is a suggestion: run it
only when it is what the person asked for. Every code the kit reports is on the
[checks page](/kits/html/checks/).

| Code | Severity | What to do |
|---|---|---|
| `html.resource-unavailable` | error | The page asks for a file the kit cannot load (`images/poster.png`): put it in the page (a `data:` URL, a `<style>` or `<script>` element, inline SVG) or drop the reference. A `kition-asset:` reference the person asked for stays: their editor draws it from the host's store |
| `html.javascript-error` | error | Fix the script the message names (it gives the error and the line) |
| `html.unsupported-filter` | warning | The renderer does not draw that CSS `filter` chain; use a simpler filter (`blur`, a single colour filter) or none |
| `html.unsupported-backdrop-filter` | warning | `backdrop-filter` is not drawn; use a translucent background instead |
