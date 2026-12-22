---
layer: standard
summary: One name, shape and unit per concept in the 16 kits, for stored fields, command parameters, read outputs, enum values and units.
read-when: You add or rename a stored field, a command parameter, a read output member, an enum value or a unit in a kit or a shared type.
rules: W1-W9, V1-V4
checked-by: tools/vocabulary.mjs; tools/vocabulary-concepts.json; .github/workflows/vocabulary.yml
deeper: vocabulary-lock.md, ../sdk/kca.md#one-vocabulary-in-16-kits, ../platform/sets/model.md#stored-values, ../platform/shared-types.md, ../development.md#the-vocabulary-gate
---

# Vocabulary: one name per concept

This standard binds every kit and every shared type in kition-sdk. It covers five places a name
appears: a stored field (a kit's `model/schema.json`, `schemas/shared-types.json`), a command
parameter, what `<prefix>_inspect`, `describe` and `<prefix>_query` read, the paths in receipts and
diagnostics, and enum values in all of them. The principle: an agent that learned a name in one
kit, or read it from a document, writes it back unchanged in every kit.

The value rules of a stored value (member names, enum words, units, `null`) are KitModel's
[M28 and M29](../platform/sets/model.md#stored-values); this page cites them and adds what the
vocabulary needs beyond them. How the check runs is in
[the vocabulary gate](../development.md#the-vocabulary-gate); what it reports, rule by rule, is in
[the vocabulary lock](vocabulary-lock.md).

## Rules

| # | Rule | Checked by |
| --- | --- | --- |
| W1 | **One name per concept.** A concept has the one name the concept list in `tools/vocabulary-concepts.json` gives it; a name that list bans for the concept appears in no stored field, parameter or read output. | `tools/vocabulary.mjs` (W1 in storage, C2 in commands) |
| W2 | **What is read is what is written.** A name and a value form that `inspect`, `describe`, `query` or a receipt reads are the name and form a command parameter and `set` take. A direct value (one stored or set on the object itself) is written back as it was read, and a text path a receipt names takes its string through `set`. A derived or effective value (computed, or inherited from a style) has a name of its own, such as `effective`, and is read-only. | `tools/vocabulary.mjs` (X1: names, where a catalogue declares read outputs); `crates/kition-kdm/tests/set_text.rs` (receipt paths written back); review: each kit's read-and-write-back tests (Doc's `read_write_back`) |
| W3 | **Lower camel case keys; `null` is not stored.** KitModel M28(a) and M28(d) for stored values: an unset member is left out, and so is a time a file does not give (a comment without a date). Keys of parameters and reads are lower camel case too. A `set` or a receipt uses `null` only where its contract says so: `set` writes `null` to remove a member of a `json` value or a map entry, and a receipt's `before` or `after` is `null` for a value that was absent. | `tools/vocabulary.mjs` (S3: stored `null` defaults; W3: parameter and read keys); `crates/kition-kdm/tests/json_tool_ids.rs` (`null` in `set`); `crates/kition-kdm/src/comment.rs` (no unknown time) |
| W4 | **Enum values are plain words.** KitModel M28(b), for stored values, parameters and reads alike: lower camel case English words (`outsideEnd`, `longDash`), never a file format's abbreviation (`outEnd`, `lgDash`), a label, a capitalised word, an ordinal or a word with `_` or `-`. A file format's spelling appears only in the code that reads and writes that format. | `tools/vocabulary.mjs` (S4, C3: string enum values; a numeric enum is not checked) |
| W5 | **One unit per quantity, declared.** KitModel M29 sets the units: a kit's length is its standard format's unit; an angle is degrees; a ratio is a fraction where 1 is 100% (its bounds are the quantity's: an opacity 0 to 1, a zoom 0.1 to 5); a timeline time is ticks in film and motion and integer milliseconds elsewhere, a position in music that follows the tempo is beat units (`kdm.Beat`), and a wall-clock interval is milliseconds in every kit; a date is ISO 8601; a colour is `kdm.Color`. The units are the same in storage, parameters and reads, and a schema and a command parameter declare each quantity's `unit`. A text position counts Unicode scalar values. A paper size is millimetres in every kit. | `tools/vocabulary.mjs` (S1, S3, C1, C4: recognised units; a missing declaration is mostly not found); `crates/kition-kdm/tests/marks.rs` (text positions); review of the schema for undeclared units |
| W6 | **A tag is `kind`.** A member that names which variant a value is (KitModel M28(c)), an object's sort, or a category string in a read is `kind`, never `type`, `variant` or `tag`. A second-level sort, where `kind` is taken, is `<role>Kind` (V3). JSON Schema's own `type` and KitModel's schema type name are not tags. | `tools/vocabulary.mjs` (W6 in storage, C2 in commands) |
| W7 | **Shared values use the shared types.** A colour, a fill, a stroke, a time and the other shared values use kition-sdk's types (`kdm.Color`, `office.Fill`, `office.Stroke`, `kdm.Tick`, ...); a kit defines no copy of one. | `tools/vocabulary.mjs` (S2) |
| W8 | **A new name goes into kition-sdk first.** A new concept, name, unit or enum word is added to `tools/vocabulary-concepts.json` (and a new shared type to `schemas/shared-types.json`) before a kit uses it. A change to the concept list needs the owner's approval ([the vocabulary gate](../development.md#the-vocabulary-gate)). | review: the kition-sdk pull request that changes `tools/vocabulary-concepts.json`, for the owner's approval |
| W9 | **A name carries no unit.** `duration`, not `durationMs`, `sizePt` or `startSeconds` (KitModel M29); the unit is in the schema's or the parameter's `unit`. | `tools/vocabulary.mjs` (S3, C1: `unitInName`, a fixed pattern of unit suffixes) |
| V1 | **A value with several parts is an object with named members.** The only tuples are a point or a vector (`[x, y]`, `[x, y, z]`), a colour's own components (`cmyk`, `lab`, `rgbFloat`) and a cubic Bezier's two control points (`[x1, y1, x2, y2]`, `kdm.Easing`). Member names are whole words (`column`, not `col`). This is narrower than M28(e). | `tools/vocabulary.mjs` (S5: tuples classified by name, description and shape; S6: a fixed list of abbreviations) |
| V2 | **A film or motion time is ticks in the schema, seconds to the agent.** A kit's command schema declares a composition or sequence time as an integer `"unit": "tick"` (or `x-khp-type` `kdm.Tick`, `kdm.TimeRange`, `kdm.Keys`) and offers no other form (`{seconds}`, `{frames}`, a frame number, a timecode); Kition shows it to an agent as one JSON number of seconds (KitModel M29). A position in music is declared `"unit": "beat"` (or `kdm.Beat`, `kdm.MusicMap`) and is one JSON number of quarter notes to the agent, by the same conversion. The `unit` of a list is that of the numbers in it. The `motion_media` tool converts as a run does. A time is the command's own parameter: an agent's step never sets `at.time`. | `crates/kition-kit-process-protocol/src/seconds.rs` (conversion, other forms refused); `crates/kition-kits/src/tools/context.rs` (`at.time` refused); `tools/vocabulary.mjs` (S3, C1: `time`; C2: a member named `seconds`); `crates/kition-kdm/src/tick.rs`; `crates/kition-kdm/src/beat.rs` |
| V3 | **A second sort is `<role>Kind`.** Where `kind` already names an object's variant, a further sort is named for what it sorts (`lightKind`, `connectorKind`, `shapeKind`), never `type`. | review of the kit's stored model schema and command catalogue for a second sort named `type` |
| V4 | **An exception is registered with its reason.** A standard's code or a catalogue's names (OOXML preset shape names, a codec profile's name, `1900`/`1904`), a member kept only to write a file back, and a unit outside the kit's own are accepted only when `exceptions` in `tools/vocabulary-concepts.json` lists them with the reason. | `tools/vocabulary.mjs` (suppresses a finding its check's registered matcher covers); review for the reason, and for exceptions with no matcher |

## Looking a word up

Before you add or rename a name, ask the tool, from the kition-sdk root with the kits checked out
beside it:

```sh
node tools/vocabulary.mjs --find rect
```

```json
{ "word": "rect",
  "concept": { "name": "frame", "concept": "position and size",
               "banned": ["xfrm", "rect", "box"], "use": "use frame" },
  "uses": {} }
```

For the name to use it answers `"use": "this is the name to use"` and, under `uses`, which kits
use it in storage, parameters and reads, with examples. A few rows of the concept list:

| Concept | Name | Value | Not |
| --- | --- | --- | --- |
| position and size | `frame` | `{x, y, width, height, rotation?, flipH?, flipV?}` | `xfrm`, `rect`, `box` |
| opacity | `opacity` | ratio, 0 to 1 | `transparency`, `alpha` (a colour's own member) |
| stroke (a shape's outline) | `stroke` | `office.Stroke` | `line`, `outline` as the outline's name |
| font family | `fontFamily` | string | `font`, `family`, `typeface` |
| duration | `duration` | the kit's time unit | `dur`, `seconds` |
| object id | `id`, `ids` | a tool id | `object`, `target`, `handle`, `item` as an id parameter |

The whole list is `concepts` in
[`tools/vocabulary-concepts.json`](../../tools/vocabulary-concepts.json); the units per kit are its
`kitUnits` and KitModel [M29](../platform/sets/model.md#stored-values); the shared types are in
[shared types](../platform/shared-types.md).

## Why

**W1, W2.** An agent that reads `fill` in one call and must write `fillColor` in the next fails
once per call, and a model copies every form it has seen; one name, read and written alike, is
learned once for 16 kits.

**W3, W4, W6, V1, V3.** `{x, y, width, height}` says what each number is; `[x, y, w, h]` and
`sysDot` depend on an order or a file format's internal words that a reader must already know.

**W5, W9, V2.** A unit in a name multiplies names, and a unit chosen per command makes the same
number mean two sizes. Ticks keep every frame rate and sample rate exact in storage; one number of
seconds leaves the agent nothing to convert.

**W7, W8, V4.** A copy of a shared type drifts from it, and a name invented in one kit becomes the
second name of a concept. Putting every new word and every exception in one file in kition-sdk
makes each such decision visible once, with its reason.

## Examples

A stored shape (W1, W3, W5, V1):

```json
{ "frame": { "x": 72, "y": 144, "width": 288, "height": 72, "rotation": 15 },
  "opacity": 0.5, "stroke": { "width": 1.5, "color": { "rgb": "#2E6FD8" } } }
```

Wrong: `{ "xfrm": [72, 144, 288, 72], "rot": 15, "transparency": 50, "lineColor": "#2E6FD8", "dash": null }`.

An enum parameter (W4): `"position": "outsideEnd"`, not `"outEnd"`; `"dash": "shortDot"`, not
`"sysDot"`.

A film parameter (V2) declared in the kit's command schema:

```json
{ "start": { "type": "integer", "unit": "tick" } }
```

The agent writes `"start": 1.5` (seconds). Wrong: `"startSeconds"`, `{ "seconds": 1.5 }` as a
second form, `"unit": "s"` in the kit's schema.

## Departures today

| Rule | Where | What it does instead |
| --- | --- | --- |
| W1, W3, W4, W6, W7, V1 (kits) | `tools/vocabulary-known.json` | Each id there is a finding a kit still has, such as Design's `arrange.reorder` parameter `target` and its own `BlendMode`, Slide's stored `kept.tz` and Doc's `ColorKept.val`; `node tools/vocabulary.mjs --kits <kit>` lists a kit's current ones. |
| W5 (Board) | kition-board `crates/kdm/kdm-model/model/schema.json` | Stores `fontSize` with no `unit`. |

## Changes

| Date | Change |
| --- | --- |
| 2026-12-06 | W1 to W9, the units per kit and the concept list. |
| 2026-12-11 | A film or motion time is one JSON number of seconds for an agent; no second form. |
| 2026-12-20 | First version of this page. W2, W3 and W5 state direct and derived values, where `null` is used, and wall-clock and text-position units; V2 states that `at.time` is not an agent's. |
