---
layer: contract
summary: How a Kition document's data is organized: five layers, the container, content encoding, value rules, shared types, each kit's files and where the code is.
read-when: You add a stored type or field, change a kit file format, or need to know which layer and page owns a piece of document data.
deeper: sets/model.md, data-model.md, shared-types.md, office-types.md, kit-format-page.md
---

# Data architecture

This page says how the data of a Kition document is organized: the layers, where each one is
specified, where its code is, and what each of the 16 kits stores. The rules themselves are in the
sets it links to; this page only connects them.

## 1. The model in one sentence

A Kition document is **one table of objects**: every object has an id, a type and fields, objects
refer to each other by id, and the table is written in one fixed JSON encoding. Every kit uses the
same encoding, the same value rules and the same shared types; what a kit defines itself is which
object types it has and which fields each type has (its schema).

## 2. Five layers

```text
5  the kit's schema    one per kit: object types and fields (Slide, Shape, Paragraph, ...)
4  shared types        general: colour, time (ticks), comment anchor, asset reference, link
                       office (doc, sheet, slide): fill, line, effects, theme, frame,
                       geometry, picture, text, chart, document properties, ink, equation
3  value rules         member names, no null, units
2  content encoding    content.json: how an object table is written
1  container           a ZIP: mimetype, meta.json, content.json
```

A lower layer knows nothing of the layers above it. Each layer has one specification, one place in
the code and tests that pin it.

| Layer | Specified in | Code | Tests |
| --- | --- | --- | --- |
| 1 Container | [`KitModel`](sets/model.md#files) M25 to M27 | `crates/kition-container` | the crate's tests; case `sdk.file.container/layout` |
| 2 Content encoding | [`KitModel`](sets/model.md#content-encoding) C1 to C16 | `crates/kition-kdm` (`KdmState::content_snapshot`, `KdmState::load_content`) | `crates/kition-kdm/tests/content.rs`, `load_content.rs` and the fixtures under `tests/fixtures/content/` |
| 3 Value rules | [`KitModel`](sets/model.md#stored-values) M28, M29 | each type's serde | the exact JSON examples of each shared type |
| 4 Shared types | [`KitModel`](sets/model.md#schema) M29, M30, M23; [`KitDrawing`](sets/drawing.md) section 10; [`KitCommon`](sets/common.md) CM-P1; [`KitLinks`](sets/links.md) LR-S1; definitions in [`schemas/shared-types.json`](../../schemas/shared-types.json) ([reference page](shared-types.md)) | `kition_kdm::asset`, `color`, `comment`, `link`, `tick`; `kition_office_core::stored` | `crates/kition-office-core/src/stored/*tests.rs`, `crates/kition-kdm/tests/conformance.rs` |
| 5 The kit's schema | [`KitModel`](sets/model.md#schema) M4 to M6, M31; the kit's format page ([template](kit-format-page.md)) | the kit's `model/schema.json` (`crates/kdm/kdm-model/model/schema.json` in most kits) | the kit's conformance test (section 7) |

A rule is in a set when two implementations must agree on it to read each other's files. How
Kition's own code is organized (section 9) is not part of any set.

## 3. The container

A kit whose own format embeds its model writes a ZIP with these entries, in this order
([`KitModel`](sets/model.md#files) M25 to M27):

| Entry | Compression | Content |
| --- | --- | --- |
| `mimetype` | stored, first | the format's media type, `application/vnd.kition.<name>+zip` |
| `meta.json` | DEFLATE | `format`, `formatVersion`, `kit`, `kdm`, `schemaVersion`, `docId`: a host recognizes and indexes the file without loading the kit |
| `content.json` | DEFLATE | the document's content (section 4) |

- The file holds no asset bytes in place of a reference: pictures, clips and fonts are asset
  references (section 6). A self-contained file (written where no host keeps attachments: a
  headless run, a fixture) may also carry a copy of the bytes as top-level `assets/<sha256>`
  entries; a copy counts only while its bytes hash to its name (attachment standard K3).
- The file holds no history, no view state, no preview, no save time and no writer name. A
  document saved again unchanged is the same bytes. The writer fixes the ZIP timestamp
  and creator system so neither depends on the machine doing the save.
- An entry the format does not define is kept and written back unchanged.
- A reader refuses the whole file rather than open part of it: a wrong `mimetype`, a missing
  entry, an unsafe entry name, a size over the limits, a newer `formatVersion`.

`kition-container` reads and writes this file for a format. Board, cad, design, doc, film, layout,
motion, scene, sheet, slide (`.kslide`) and table (`.ktable`) use it. Photo (`.kphoto`) and vector
(`.kvector`, a JSON file) have containers of their own.

## 4. The content encoding

`content.json` is a header and the object table, one object per line, in id order:

```text
{"kdm":1,"kit":"kit.slide","docId":"0193a5c4-0000-7000-8000-000000000001","schemaVersion":1,"objects":{
"02ySyoOnP98hlh7rXjzBar":{"$type":"Slide","shapes":["02ySyoOnP98hlh7rXjzBb8"]},
"02ySyoOnP98hlh7rXjzBb8":{"$type":"Paragraph","text":[{"insert":"Ship "},{"attributes":{"bold":true},"insert":"it"}]}
}}
```

An object id the KDM mints is a UUID v7 written in the compact form: 22 base-62 digits (`0-9`,
`A-Z`, `a-z`, in that order), most significant first, padded with `0`. An object a reader names by
content it read (a comment thread by its id in the file) gets a UUID v8 derived from that content,
in the same form, so the same file read again names it the same. It is 14 bytes shorter than the hyphenated
UUID, in every object line and in every list, tree, `ref` and map that names the object. The digits
are in ASCII order and the width is fixed, so ids compare by their bytes as their values do: an
object created later sorts later. A hyphenated UUID is no id the KDM mints (old files are not read
as they were): such text is an id a host chose, with no value. The `docId` and the lineage stay
lowercase hyphenated UUIDs,
as the `fileId` a host names a document's folder after does (`.kition/data/<fileId>/`): base 62
tells `a` from `A`, which a case-insensitive file system does not.

A field is one of these kinds:

| Kind | Holds | Written as |
| --- | --- | --- |
| `string`, `number`, `integer`, `boolean`, `enum`, `json` | one JSON value, replaced whole | the value |
| `blob` | an asset reference | the reference object |
| `ref` | the id of another object | a string |
| `text` | text with marks | a string when no character is marked, else runs `{"insert","attributes"}` |
| `list` | object ids in order | an array |
| `map` | string keys to JSON values | an object |
| `tree` | object ids in order under parents | an array of `[depth, id]` |

- Objects do not nest; they refer to each other by id. Two people editing two objects do not
  touch each other's changes; each key of a `map` and each character of a `text` changes on its
  own. This is why a shape's look is a `map` (fill and line are separate keys), not one JSON value.
- One state has one encoding: keys in byte order, empty fields left out, one way to write each
  number. Whoever saves the same content writes the same bytes.
- Reading is lenient (whitespace, key order, number forms); saving writes the canonical form.
- Fields and types the reader's schema does not declare are kept as they are, so a schema that
  gains a field reads older files unchanged.

The full rules are C1 to C16 in [`KitModel`, "Content encoding"](sets/model.md#content-encoding).

## 5. The value rules

The content encoding fixes how the table is written; the value rules fix the JSON inside a `json`
field, a `map` value and a mark value ([`KitModel`](sets/model.md#stored-values) M28, M29):

| Rule | What it says | Example |
| --- | --- | --- |
| M28(a), (b) | Member names and words are lower camel case plain words, never a file format's abbreviation | `"flipH"`, `"moveAndSize"`, `"shortDot"` (not `"sysDot"`) |
| M28(c) | A value of several shapes is tagged by `kind`, or, where the set says so, by the one member it holds | `{"kind":"tile",...}`, `{"gradient":{...}}` |
| M28(d) | A member that is not set is left out; `null` is never written | `{"width":1.5}` |
| M29 | Lengths in the unit of the kit's standard file format (points for the Office, PDF and layout kits, pixels for most others, metres in scene), angles in degrees from the x axis towards the y axis, ratios as fractions, durations in whole milliseconds (film and motion: `kdm.Tick`; music that follows the tempo: `kdm.Beat`), dates as ISO 8601 UTC, a colour as `kdm.Color`; a name carries no unit | width `1.5`, rotation `90`, opacity `0.4`, duration `500`, colour `{"rgb":"#2E6FD8"}` |

The unit of a length follows the kit's standard file format (the unified vocabulary, section 3);
the pixel size of a bitmap or a render is pixels in every kit, and a value with another natural
unit (a column width in characters in sheet) says so in its format page. No stored value uses a file format's internal unit (EMU, twips, 1/60,000 degree); a kit
converts at the boundary of the interchange format and rounds to the precision that format holds
(`kition_office_core::stored::quant`).

## 6. Shared types

The definitions of every shared type, in the same description language a kit's schema uses for its
values ([`KitModel`](sets/model.md#schema) M31), are published as
[`schemas/shared-types.json`](../../schemas/shared-types.json) and listed on the
[shared types page](shared-types.md). A schema names one with `type` (`"type": "office.Fill"`); a
name with one more segment (`office.Chart.Series`) is a part of a shared type.

### 6.1 General: every kit

| Type | Form | Defined in | Code |
| --- | --- | --- | --- |
| `kdm.Color` | one base (`rgb`, `rgbFloat`, `theme`, `preset`, `system`, `auto`, `cmyk`, `gray`, `lab`, `spot` with `fallback`, `index`, `byLayer`, `byBlock`), `alpha` (0 to 1) and `mods` (`[["lumMod",0.75]]`): `{"theme":"accent1","alpha":0.5}` | `KitModel` M29, `KitDrawing` DR7 and section 10.1 | `kition_kdm::color` |
| `kdm.Tick` | a time or a duration in film and motion, stored as a JSON integer of ticks, 254,016,000,000 a second, within ±2^53 (about 9.85 hours); an agent writes and reads it as a JSON number of seconds, converted exactly at the agent boundary | `KitModel` M29 | `kition_kdm::tick` |
| `kdm.Beat` | a position or a length in music, stored as a JSON integer of beat units, 10,080 a quarter note, within ±65,536 quarter notes; an agent writes and reads it as a JSON number of quarter notes, converted at the agent boundary | `KitModel` M29 | `kition_kdm::beat` |
| `kdm.MusicMap` | `{tempos, meters, sections?}`: `[{start, bpm, ramp?}]`, `[{start, numerator, denominator}]`, `[{name, start, duration}]`, every `start` and `duration` a `kdm.Beat`; gives the time of a beat and the beat at a time | `KitModel` M29 | `kition_kdm::music_map` |
| `kdm.FrameRate`, `kdm.TimeRange`, `kdm.Keys`, `kdm.Easing` | `{numerator, denominator}`; `{start, duration}`; `[{time, value, easing?}]` with `easing` left out (linear), `"hold"` or `[x1, y1, x2, y2]` | `KitModel` M29 | `kition_kdm::time` |
| `kdm.BlendMode`, `kdm.ColorSpace` | one lower-camel word each; a kit declares the subset it draws in `agent.values` | `KitModel` M29 | `kition_kdm::words` |
| `kdm.CommentAnchor` | `{ids?, field?, range?, point?, area?, page?, quote?, label?, time?, node?}`; comment threads and comments are the reserved types `CommentThread` and `Comment` | `KitModel` M23, `KitCommon` CM-C3 | `kition_kdm::comment` |
| `kdm.AssetRef` | `{"asset":"kition-asset:<sha256>","mime":"image/png","name"?,"size"?}` | `KitModel` M30 | `kition_kdm::asset` |
| `kdm.Link` | `{"kind":"link"\|"embed"\|"card"\|"media","target":{"path"?,"name"?,"fileId"?,"url"?},"view"?:{...}}` | `KitLinks` LR-S1 | `kition_kdm::link` |

All sixteen kits declare the comment types in their schema. Board,
design, doc, film, pdf, photo, scene, sheet, slide and vector store asset references in their
content; html and note write the bare `kition-asset:<sha256>` in their text format's own link
syntax, as M30 allows.

### 6.2 Office: doc, sheet and slide

Doc, sheet and slide store their shapes, pictures, charts and the text of shapes with the same
types, `kition_office_core::stored`. A stored value has the form `drawing.describe` gives it
([`KitDrawing`](sets/drawing.md)), with the members a file needs added, so the same value reads
the same in the description and in the file.

| Type | What it holds |
| --- | --- |
| `office.Fill`, `office.Gradient`, `office.Picture`, `office.Picture.Adjust`, `office.Crop` | none, one colour, a gradient, a picture, a pattern, the group's or the background's fill |
| `office.Stroke` | paint, width, dash, cap, join, compound, line ends, pen alignment |
| `office.Effects`, `office.Shadow`, `office.Glow`, `office.Reflection` | outer and inner shadow, glow, soft edge, reflection, bevel |
| `office.Theme`, `office.ColorMap`, `office.ShapeStyle` | colour, font and format schemes; the colour map; a shape's references into its theme |
| `office.Frame`, `office.Geometry` | a frame `{x, y, width, height, rotation?, flipH?, flipV?}`; a preset or custom geometry |
| `office.TextBody`, `office.Paragraph`, `office.Run.Marks`, `office.Hyperlink` | the text of a shape: frame, paragraphs, runs, list styles, links |
| `office.Chart` | a chart, its data inline or as references into a workbook |
| `office.DocProps` | title, author, keywords, dates, custom properties (`KitCommon` CM-P1) |
| `office.InkStroke`, `office.Math` | an ink stroke's points and pressure; an equation's structure |

`kition-office-core` also holds what these objects do: preset outlines, the `drawing.*` commands,
handles and gestures, chart reading and writing. Each kit keeps its own body text and table types
(doc's paragraphs and character properties, sheet's cell formats); the run marks the three share
(`fontFamily`, `themeFont`, `fontSize`, `bold`, `italic`, `underline`, `strikethrough`, `baseline`, `color`,
`highlight`, `link`, `language`) have one name and one value in all three ([`KitDrawing`](sets/drawing.md) 10.8.1).

### 6.3 One colour for every kit

Every kit stores a colour as `kdm.Color` (`kition_kdm::color::Color`): an Office kit's theme colour
(`{"theme":"accent1","mods":[["lumMod",0.75]]}`), a print kit's process, Lab or spot colour
(`{"cmyk":[0,0.5,1,0]}`, `{"lab":[53.2,80.1,67.2]}`,
`{"spot":"PANTONE 185 C","fallback":{"cmyk":[0,0.91,0.76,0]}}`), a drawing's index or layer colour
(`{"index":1}`, `{"byLayer":true}`), and a high-dynamic-range or 16 and 32 bits-per-channel
colour in floating point (`{"rgbFloat":[4.0,1.0,0.25]}`, 1 is nominal white). It lives in
`kition-kdm`, so a kit uses it without depending on Office code. A kit uses the bases its domain
has; a reader refuses a value with none or two of them. A colour that 8 bits hold is `rgb`.
No kit stores a colour as a bare `"#RRGGBB"` string, an `[r, g, b]` array, fractions of 0 to 1 or a
type of its own.

## 7. A kit's files

A kit has up to three kinds of file:

| Kind | What it is | Saving | Document id, object ids |
| --- | --- | --- | --- |
| Kition format | the container of section 3, content not converted | writes `content.json` | both in the file |
| Interchange format | a format defined elsewhere (`.docx`, `.xlsx`, `.pptx`, `.psd`, `.dxf`, `.pdf`) | rewritten from the model each time; what the model does not hold is kept and written back | the host knows the file by its own `fileId` (document-data D17), and the KDM state it keeps for the file holds the internal `docId`; a format with a place for private data may also carry that `docId` (Photo writes it into a private block of `.psd`/`.psb`, and `file.fork` gives a copy a new one), but it is never the file's identity; object ids are not in the file, the host's KDM state matches them |
| Text format | plain text (`.md`, `.html`) | the text is the content | none; objects are a projection of the text |

The formats each kit declares in its `kit.json` (`edit`: opened, edited and saved; `view`: opened
read-only):

| Kit | Kition format | Interchange formats, edit | View only |
| --- | --- | --- | --- |
| board | `.kboard` | | |
| cad | `.kcad` | `.dxf` | |
| design | `.kdesign` | | `.fig`, `.sketch` |
| doc | `.kdoc` | `.docx` | `.html`, `.htm` |
| film | `.kfilm` | | |
| html | | `.html`, `.htm` | |
| layout | `.klayout` | | `.idml` |
| motion | `.kmotion` | | |
| note | | `.md`, `.markdown` | |
| pdf | | `.pdf` | |
| photo | `.kphoto` | `.psd`, `.psb` | |
| scene | `.kscene` | | |
| sheet | `.ksheet` | `.xlsx`, `.xlsm` | `.xltx`, `.xltm`, `.xls`, `.xlt`, `.et`, `.ett`, `.xlsb`, `.ods`, `.csv` |
| slide | `.kslide` | `.pptx` | |
| table | `.ktable` | | |
| vector | `.kvector` | | `.svg`, `.ai`, `.eps` |

Both files of one kit are views of one model. A document opened as `.pptx` is edited and saved
as `.pptx`; the kit does not switch formats.

A kit checks what it stores with a conformance test: it builds a document that uses every feature,
takes its content and asserts that the schema describes every value and that the content conforms
(`kition_kdm::testing::conformance`, [`KitModel`](sets/model.md#schema) M31). The same check runs
on a file with `cargo run -p kition-kdm --example check-schema -- <schema.json> --content
<content.json>`.

## 8. References between documents

A document refers to something outside itself in three ways:

| Reference | Points at | Form | Set |
| --- | --- | --- | --- |
| Asset reference | bytes that never change (a picture, a clip, a font) | `{"asset":"kition-asset:<sha256>","mime",...}` | `KitModel` M30 |
| Link | another file in the workspace, or a place in it | `kdm.Link`: `kind`, `target`, `view` | `KitLinks` LR-S1 |
| Link in text | a link or embed written in a text format (`![[deck.kslide#slide=3]]`) | the text itself; the kit reports it as a link | `KitLinks` |

- A link's `target` names a path or a name, which decides, and the host's `fileId` of the target
  as a hint, so the host that wrote it finds a target it renamed or moved while the linking
  document was closed (`KitLinks` LR4). It never holds a `docId`.
- `view` names a place in the target (`slide`, `page`, `cell`, `time`, `heading`, ...), which the
  target's kit reads.
- A kit that shows another kit's file does not read that file's model: it asks the host for a
  preview. Kits have no code dependency on each other.
- The host keeps a link index and rewrites links when a file is renamed or moved.

## 9. Where the code is and which way dependencies go

```text
kit (doc, sheet, slide) ──► kition-office-core ──► kition-kdm, kurbo, serde, serde_json, zip
kit (every kit)         ──► kition-kit, kition-kdm, kition-container (the kits with the container)
kition (the command line, the gateway)  runs kits it installs from npm; it compiles no kit's code
```

- Dependencies go one way: a kit depends on kition-sdk's crates, through git. kition-sdk depends
  on no kit, and no kit depends on another.
- `kition-office-core` depends on one other kition-sdk crate, `kition-kdm` (for the shared colour,
  `kition_kdm::color`), and knows no kit.
- A change to a shared type reaches a kit when the kit moves to the kition-sdk commit that has it.

Inside most kits the crates follow one layout:

| Crate folder | What it holds |
| --- | --- |
| `crates/engine/` | the engine's own model, its commands, undo and session |
| `crates/kdm/kdm-model` | the bridge between the engine's model and the object table: an import writes it whole, a command writes what it changed, a change from elsewhere rereads only the objects it touched; the kit's `model/schema.json` |
| `crates/formats/` | the readers and writers of the kit's files |
| `crates/render/` | drawing |

## 10. What is stored outside the file

The file holds the content only. The host keeps the rest, by the file's id (`fileId`, which the
host gives: the workspace's index for Kition Desktop, `kition gateway` and headless, the embedding
page's own id, Kition One's server):

| What | Where |
| --- | --- |
| The KDM state: the model with its version, for live editing and for matching object ids of an interchange file | Kition Desktop, `kition gateway` and headless: the workspace's document data, `.kition/data/<fileId>/` (`kition-document-store`); an embedding page: its `storage`; Kition One: its server |
| Asset bytes | the host's asset store, by SHA-256 |
| History and checkpoints | the host ([data model](data-model.md) 7.2) |
| View state (current page, zoom, selection) | the host, per person |
| Presence and leases | passed on by the host, not stored |

## 11. How people and agents change a document

Nobody writes a file's bytes directly, and neither does an agent. A document changes only through
the kit's commands: a command resolves its targets, runs as one transaction that is checked and
then applied, joins the undo history of its author and becomes a change of the document; the file
is written from the object table. An agent uses the same commands and takes the same leases as a
person ([`KitModel`](sets/model.md) M1 to M3, M12a, M21).

What this page and the format pages give an agent is how to read a document: which objects it
holds, what a value means and in which unit, so it can understand what `inspect` answers and pick
the right command and parameters. How to change it is each kit's commands
(`docs/writing-format.md` in the kit).

## 12. How the format evolves

- The container and the content encoding do not change after the first public release.
- A kit's schema may add types, fields and marks: older files keep their bytes, and an older kit
  keeps what it does not know (`KitModel` M5, C9).
- Removing a field or changing a value's shape is breaking: the kit raises `schemaVersion` and, by
  a migration, the document's minimum schema version, so an older kit refuses to open the document
  instead of misreading it (`KitModel` M20).
- Interchange formats follow their own specifications; none of the above applies to them.

## 13. Where the pages are

| Page | What |
| --- | --- |
| This page | the layers, the files, the references, the dependencies |
| [`KitModel`](sets/model.md) | the schema, the container, the content encoding, the value rules, the asset reference, described values |
| [`KitDrawing`](sets/drawing.md) section 10, [`KitCommon`](sets/common.md), [`KitLinks`](sets/links.md) | what the shared types mean |
| [Shared types](shared-types.md) | every shared type's members, generated from `schemas/shared-types.json` |
| [Office stored types](office-types.md) | what a kit's code calls for the Office types |
| [A kit's format page](kit-format-page.md) | the template of each kit's `docs/format.md`, generated from its schema |
