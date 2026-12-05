# `KitDrawing 1.0`: drawing objects

For integrators, agent authors, and kit authors whose documents hold drawing
objects: shapes and text boxes on a slide, a sheet, or a page. This set fixes
how such an object is described, which commands insert and edit it, and what
every kit guarantees about undo, collaboration, and saving, so an agent that
can edit a shape in one kit can edit it in all of them.

The key words MUST, MUST NOT, SHOULD, SHOULD NOT, and MAY are to be read as
described in RFC 2119.

| | |
| --- | --- |
| Status | Draft in edition 2026.11; not yet implemented by any kit |
| Builds on | [`KitModel 1.0`](model.md) (transactions, identity, undo), [`KitPointer 1.0`](pointer.md) (gestures and selection), [`KitAgent 1.4`](agent.md) (commands and their schemas) |
| Kit side | DR1 to DR14; DR15 to DR17 for charts (1.1); DR18 to DR20 for ink (1.2); DR26 to DR28 for text warp (1.3); DR21 to DR25 for arrange, groups, gradients, effects and connectors (1.4); DR-S1 to DR-S3 and the stored members of section 10 for stored values and units (1.5) |
| Host side | None: drawing objects are the kit's own |

Minor versions add members for charts (1.1), ink (1.2), text warp for
art text (1.3), arrange, groups, gradients, effects and connectors (1.4), and
stored values (1.5). Version 1.5 also changes the unit of a colour
transform's amount in DR7 from DrawingML's (`75000`) to a fraction (`0.75`),
DR-S2; this breaks 1.0 and is made before any release depends on it.
A kit MAY offer a feature through its own commands until it implements the
version that standardizes it.

## 1. Principles

- **DR-P1 One object, many placements.** A rectangle is described the same
  way in every kit. Where it sits differs: on a slide, floating on or inline
  in a page, or anchored to cells. The description separates the two.
- **DR-P2 The person and the agent use one path.** A pointer gesture and the
  equivalent command make the same change to the document.
- **DR-P3 Editable means editable after saving.** An edit that does not
  survive saving and reopening as editable data is not an edit.

## 2. Describing an object

- **DR1** `drawing.describe` (section 3) MUST return, for each object, a
  `DrawingObject`:

```json
{
  "id": "s-12",
  "kind": "shape",
  "frame": { "x": 72, "y": 144, "w": 216, "h": 108, "rot": 0, "flipH": false, "flipV": false },
  "placement": { "kind": "slide" },
  "geometry": { "preset": "ellipse", "adjust": {} },
  "fill": { "color": { "rgb": "#5645D4" } },
  "stroke": { "color": { "theme": "accent1", "mods": [["lumMod", 0.75]] }, "width": 1 },
  "text": {
    "paragraphs": [{ "align": "center", "runs": [{ "text": "Q3", "size": 18, "bold": true }] }],
    "anchor": "middle",
    "insets": [7.2, 3.6, 7.2, 3.6]
  }
}
```

- **DR2** `id` is the kit's object id as a string. It MUST be the same on
  every replica of the document and stay the same for the object's lifetime
  in it, including across saving and reopening the document with its replica.
  When a file is opened without its replica, a kit whose format keeps object
  ids (DrawingML's `cNvPr`/`docPr` `id`) SHOULD derive the ids from them. A
  copy MUST get a new id (DR12).
- **DR3** `kind` is `shape` or `textBox` in 1.0 (`group` since 1.4, DR22). A kit MAY describe other
  kinds of object it holds (`picture`, `chart`, `group`) with the members it
  supports; an agent ignores kinds it does not know.
- **DR4** `frame` is the object's unrotated box in points, in the
  coordinate space of the slide, the page, or the sheet the object is on, with
  `rot` in degrees clockwise about the box's centre. The frame is what the
  person sees; a kit computes it from its placement when it is not stored.
- **DR5** `placement` says how the frame is kept. `kind` is one of `slide`,
  `float` (a page object positioned relative to the page, a margin, a column,
  or a paragraph), `inline` (a page object in the text flow), or `cell` (an
  object anchored to sheet cells). A kit MAY add kit-specific members, such
  as Word's wrap or Sheet's move-and-size mode; an agent passes them back
  unchanged.
- **DR6** `geometry` is either `{ "preset", "adjust" }`, a DrawingML preset
  shape name (ECMA-376 Part 1, 20.1.10.56) with adjust values by guide name,
  or `{ "paths" }` for custom geometry. A kit MUST accept `rect`,
  `roundRect`, and `ellipse` in 1.0 and SHOULD accept every preset it draws.
- **DR7** A color is `{ "rgb": "#RRGGBB" }` or `{ "theme": slot }`, where
  `slot` is a DrawingML scheme color name (`accent1` to `accent6`, `tx1`,
  `bg1`, `tx2`, `bg2`, `hlink`, `folHlink`), with optional `alpha` (0 to 1)
  and `mods` (DrawingML color transforms in order, each `[name, amount]`
  with the amount a fraction, `["lumMod", 0.75]` for 75%, or degrees for
  `hue` and `hueOff`; `[name]` for `comp`, `inv`, `gray`, `gamma` and
  `invGamma`; DR-S2). `fill` is
  `{ "color" }` or `{ "none": true }`; `stroke` is `{ "color", "width",
  "dash"? }` or `{ "none": true }`. A property inherited from a theme or a
  style and not set on the object is described with `"inherited": true`
  beside its resolved value.
- **DR8** `text` lists paragraphs of runs with their properties (`font`,
  `size` in points, `bold`, `italic`, `underline`, `color`) and the body's
  `anchor` (`top`, `middle`, `bottom`), `insets` (left, top, right, bottom,
  points), `wrap`, and `autofit` (`none`, `shrink`, `resize`).
- **DR29** The `text` that `drawing.insert` and `drawing.text` take is a
  string (a line break starts a paragraph) or the text object
  `drawing.describe` gives (DR8), so an agent can pass back what it read.
  `body` (`{ anchor, insets, wrap, autofit }`) lays the text out;
  `drawing.text` with only `body` or only `warp` keeps the paragraphs.

## 3. Commands

Every command below MUST be in the kit's command list with a parameter
schema (`KitAgent 1.4`). Commands that change the document are one
transaction each (M1), whatever number of objects they touch; a failure
changes nothing.

| Command | Parameters | Result |
| --- | --- | --- |
| `drawing.describe` | `{ ids? }`: the objects, or the person's selection, or every drawing object on the current slide, page, or sheet | `{ objects: DrawingObject[] }` |
| `drawing.insert` | `{ kind, geometry?, frame?, placement?, fill?, stroke?, text? }` | `{ id }` |
| `drawing.delete` | `{ ids }` | `{ deleted: number }` |
| `drawing.transform` | `{ ids, frame? \| dx?, dy?, rotateBy?, flipH?, flipV? }` | `{ frames: Frame[] }` |
| `drawing.format` | `{ ids, fill?, stroke?, geometry? }` | `{}` |
| `drawing.text` | `{ id, text? \| paragraphs?, body?, warp? }` | `{}` |
| `drawing.arrange` (1.4) | `{ ids, order }`: `front`, `back`, `forward`, or `backward` | `{}` |
| `drawing.group` (1.4) | `{ ids }`: two or more objects on one slide, page, or sheet | `{ id }` |
| `drawing.ungroup` (1.4) | `{ ids }`: groups | `{ ids }`: their members |
| `drawing.connect` (1.4) | `{ from, to, fromSite?, toSite?, geometry? }`: a connector preset (`straightConnector1`, `bentConnector3`, `curvedConnector3`) | `{ id }` |
| `drawing.reconnect` (1.4) | `{ id, end: start \| end, to?, site?, point? }`: one end of connector `id` glued to site `site` of `to`, or left free (at `point` when given) | `{}` |

- **DR9** A command MUST NOT depend on the person's selection when it is
  given `ids` (PT-P4). `drawing.describe` without `ids` describes the
  selection so an agent can read what the person points at.
- **DR10** Describing several objects (a selection) MUST report a property
  whose values differ as `{ "mixed": true }`, never one object's value.
- **DR11** A property the kit cannot set on the object (a preset it does not
  draw, a placement member the format cannot store) MUST fail the command
  with error code `unsupported` and the property's name in `data.property`.
  A kit MUST NOT report success without changing the object. Other errors use
  `not-found` (an unknown id), `invalid` (a value outside its range), and
  `read-only` (the document is read-only for this person, UI-K7).

- **DR21** (1.4) `drawing.arrange` MUST move the objects in the stack of the
  slide, page, or sheet they are on as Office's Arrange commands do: `front`
  above every other object, `back` below every other, `forward` above the next
  object over them, `backward` below the next object under them. The moved
  objects keep their order among themselves, the new order MUST be what
  `drawing.describe` lists (bottom to top) and what saving writes, and an
  object the kit cannot place in a stack (Word's inline pictures) fails with
  `unsupported`. kition-sdk's `kition_office_core::arrange` computes the order.

- **DR23** (1.4) A `fill` MAY be `{ "gradient": { "stops", "angle", "path"? } }`:
  two to ten stops `{ pos, color }` in order (`pos` 0 to 1 along the
  gradient), a linear direction `angle` in degrees clockwise from left to
  right, or a `path` (`circle`, `rect`, `shape`) from the centre. A kit that
  draws gradients MUST describe them so and take them in `drawing.format`; one
  that does not fails with `unsupported` (`fill`). A colour transform a kit
  cannot resolve in a stop fails the same way.

- **DR24** (1.4) An object's `effects` are `{ "shadow"?, "glow"? }`: an outer
  shadow `{ color, blur, distance, angle }` (points; `angle` in degrees
  clockwise from right; the colour's `alpha` its opacity) and a glow
  `{ color, size }`. `drawing.format` takes `effects` with either member, a
  value setting it and `null` removing it; a member left out stays. A kit that
  draws neither fails with `unsupported` (`effects`).

- **DR25** (1.4) A connector is a line object whose `connection` names the
  objects its `start` and `end` are glued to, each `{ id, site }` (an index
  into the object's connection sites, its geometry's `cxn` points). When a
  glued object moves, resizes, or turns, the kit MUST move that end of the
  connector to the site in the same transaction; deleting the object leaves
  the end where it was, free. `drawing.connect` makes one between two objects,
  gluing it to the sites named or else to the nearest pair. `drawing.reconnect`
  glues one end of a connector to another site, or frees it; dragging an end
  with the pointer SHOULD snap to a site in reach and run it on release, one
  undo step. kition-sdk's `kition_office_core::connect` computes sites and frames
  (`EndDrag` for the drag).

- **DR22** (1.4) `drawing.group` MUST make one object of kind `group` whose
  `members` are the given objects, bottom to top in the stack they were in,
  placed where the topmost of them was; its frame bounds them. The members
  keep their ids, look and place on the page, and `drawing.describe` of a
  member still describes it. Moving, resizing, or turning the group carries
  its members; deleting it deletes them. `drawing.ungroup` MUST put a group's
  members back in the group's place in the stack, where they appear, and
  answer their ids. An object that cannot be grouped (an inline object in
  Word, a chart in a kit whose groups hold only shapes) fails with
  `unsupported`; each is one transaction.

Kits keep their existing command names as aliases of these commands; an
alias changes the document exactly as the command does.

## 4. Gestures and undo

- **DR12** Duplicating or pasting an object MUST give it a new id and remap
  the references it holds to copied objects (a connector's ends, a group's
  members). Pasting into another kit MUST keep every property the target can
  hold and report the others as `unsupported` properties in the paste's
  result.
- **DR13** A pointer gesture that moves, resizes, rotates, or adjusts objects
  MUST show its preview without changing the document and MUST commit one
  transaction when the pointer is released, so one gesture is one undo step
  (M12). Escape and pointer cancellation MUST discard the preview and leave
  the document unchanged. Selecting MUST NOT change the document.

## 5. Collaboration and saving

- **DR14** A kit MUST keep a drawing object's frame, its text, and its other
  properties in fields of their own, so that a draft that changed one of
  them merges into a document where the person changed another (a merge
  refuses only fields both sides changed) and an undo of one keeps later
  changes to the others (M12): the frame and each text paragraph are
  their own KDM fields, as a text body is in `KitModel 1.0`. Storing a whole
  slide, page, or sheet of objects in one field is not allowed.

The following outcomes are required of concurrent edits to one object:

| Person A | Person B | Merged result |
| --- | --- | --- |
| Types in the text | Changes the fill | Both |
| Moves the object | Changes the outline | Both |
| Moves the object | Moves the object | One frame wins, the same on every replica |
| Deletes the object | Edits it | The object is deleted |
| Undoes their last change | Changed another property meanwhile | A's change is reverted; B's remains |

Saving MUST write every property set through this set's commands in the
kit's file format, and reopening MUST describe the same values (within the
format's precision: EMU for DrawingML lengths, 1/60,000 degree for angles).
Content of the object the kit does not model MUST be kept when the object
survives an edit, and an edited property MUST win over kept content that
covers it (M24).

## 6. Charts (1.1, draft)

`KitDrawing 1.1` adds charts. A chart is a drawing object of `kind`
`chart`: its frame, placement, and DR2 to DR5 apply unchanged, and
`drawing.describe` adds a `chart` member, a `ChartSpec`:

```json
{
  "kind": "column",
  "title": "Sales",
  "categories": ["Q1", "Q2", "Q3"],
  "series": [{ "name": "East", "values": [10, null, 30], "color": { "theme": "accent1" } }],
  "legend": "bottom",
  "dataLabels": false,
  "gridlines": true,
  "xTitle": "Quarter",
  "yTitle": "USD"
}
```

- **DR15** `kind` is one of `column`, `stackedColumn`, `percentColumn`,
  `bar`, `stackedBar`, `percentBar`, `line`, `lineMarkers`, `stackedLine`,
  `area`, `stackedArea`, `pie`, `doughnut`, `scatter`, and `radar`. A chart
  of another type (stock, surface, bubble, 3-D) is described as
  `{ "other": element }` with its DrawingML element name; its data and titles
  edit, its type does not change. A series of a combination chart has its own
  `kind`. A series has one value per category, `null` for a gap; a scatter
  chart's categories are its X values.
- **DR16** `drawing.insert` with `kind: "chart"` takes `chart`, a
  `ChartSpec` (members left out take a sample chart's values).
  `drawing.chart` takes `{ id, kind?, title?, legend?, dataLabels?,
  gridlines?, xTitle?, yTitle?, categories?, series? }` and changes those
  members in one transaction; `null` removes a title or the legend. A kit
  whose chart data are its own cells (a spreadsheet) MUST refuse
  `categories` and `series` with `unsupported` and edit the cells instead.
- **DR16a** A chart also describes its axes' scale and labels, `xAxis` and
  `yAxis` (`{ min?, max?, major?, numberFormat?, hidden? }`, members left out
  automatic), where its data labels sit (`dataLabelPosition`: `bestFit`, `b`,
  `ctr`, `inBase`, `inEnd`, `l`, `outEnd`, `r`, `t`), and each series' look
  (`lineWidth` in points, `marker`, `smooth`). `drawing.chart` takes `xAxis`
  and `yAxis` (a `null` member returns it to automatic), `dataLabelPosition`,
  and `seriesFormat: [{ index, color?, lineWidth?, marker?, smooth? }]`, which
  changes series' looks without their data, so a kit whose data are cells
  takes it.
- **DR16b** A bar, column, line, area or scatter series MAY have a
  `trendline` (`{ kind, order?, period?, forward?, backward? }`, `kind` one of
  `linear`, `exp`, `log`, `poly`, `power`, `movingAvg`) and `errorBars`
  (`{ kind, value? }`, `kind` one of `fixedVal`, `percentage`, `stdDev`,
  `stdErr`, both ways on its values). `seriesFormat` sets them (a kind's name
  alone, or the whole description) and `null` removes them; a pie, doughnut or
  radar series refuses them as `unsupported`. kition-sdk's
  `kition_office_core::chart::trend` fits the curves and measures the bars, so
  every kit draws the same ones; standard deviation bars stand around the
  series' mean, as Office draws them.
- **DR16c** A series of a combination has its own `kind` (a column, bar,
  line, area or scatter type) and MAY be `secondary`: plotted against a value
  axis on the right. `seriesFormat` sets both (`kind: null` returns a series to
  the chart's type); a pie, doughnut or radar series has neither. A kit MUST
  keep series in their order (`c:order`), whatever chart-type elements group
  them, and SHOULD draw a secondary value axis with its own scale.
- **DR17** Saving MUST write a chart as a DrawingML chart part
  (`c:chartSpace`, ECMA-376 Part 1, 21.2). Editing a chart MUST keep what
  the description leaves out: formatting, axes, number formats, cell
  references, and extensions. The shared codec in `kition-office-core`
  (`chart::codec::patch`) changes a part in place to this end. A chart whose
  data were changed, or that was made by the kit, SHOULD be saved with an
  embedded workbook of its data (`chart::workbook`, bound by
  `chart::codec::bind_workbook`), so its data stay editable as cells.

## 7. Ink (1.2, draft)

`KitDrawing 1.2` adds ink. An ink object is a drawing object of `kind`
`ink` with an `ink` member listing its strokes; a kit MAY keep each stroke
as its own object or several in one (a slide's ink layer).

```json
{ "tool": "pen", "color": { "rgb": "#C00000" }, "width": 1.5, "points": [[72, 144, 0.5], [80, 150, 0.6]] }
```

- **DR18** A stroke has a `tool` (`pen`, `pencil`, or `highlighter`), a
  `color`, a `width` in points (0.25 to 72), and `points` as `[x, y,
  pressure]` in the coordinates of its slide, page, or sheet, pressure 0 to 1.
  A highlighter is translucent and drawn behind text.
- **DR19** `drawing.ink` takes `{ strokes: [stroke], placement? }` and adds
  them in one transaction; a member left out takes the kit's current pen.
  `drawing.erase` takes `{ path: [[x, y]], radius? }` (or one point, `x` and
  `y`) and deletes every stroke the swept path touches, in one transaction.
  Both answer what they changed.
- **DR20** Drawing with the pointer previews the stroke and adds it on
  release as one undo step; erasing removes what the drag touched on release
  as one undo step. Escape discards either.

## 8. Text warp (1.3, draft)

`KitDrawing 1.3` adds art text: a shape's or a text box's text bent by a
DrawingML preset text warp (`a:bodyPr/a:prstTxWarp`, ECMA-376 Part 1,
20.1.10.76), its fill, outline and effects the runs' own.

- **DR26** `text.warp` is the preset's name (`textArchUp`, `textWave1`,
  `textInflate`, ...) with its adjust values by guide name, as
  `{ "preset", "adjust" }`; `textPlain` or no `warp` is unbent text. A kit
  MUST keep a warp it reads through saving and reopening, and SHOULD draw
  every preset in `kition_office_core::warp::WARPS`, bending the text's glyph
  outlines with `warp::warp_path` (text laid out flat in its box, then
  mapped), so a warp looks the same in every kit.
- **DR27** `drawing.text` and `drawing.insert` take `warp`; `{ "warp":
  null }` removes it. A preset the kit cannot draw fails with `unsupported`
  (DR11).
- **DR28** Runs MAY carry `outline` (a stroke, DR7) and `fill` (a fill,
  including a gradient, DR23) of their glyphs, and the body MAY carry
  effects (DR24) drawn under the text. A kit that does not draw them MUST
  keep them through saving.

## 9. Stored values (1.5)

- **DR-S2** Units follow `KitModel` M29 in descriptions, command parameters
  and files alike. The amount of a colour transform is a fraction, 1 being
  100% (`["lumMod", 0.75]`, not `75000`), or degrees for `hue` and `hueOff`.
  A transform without an amount (`comp`, `inv`, `gray`, `gamma`, `invGamma`)
  is `[name]`. An amount outside its transform's range fails a command with
  `invalid` and fails reading a file, so a value in a file format's unit is
  refused instead of misread. The ranges: `tint`, `shade`, `lum`, `sat`,
  `red`, `green` and `blue` 0 to 1; the offsets (`lumOff`, `satOff`,
  `alphaOff`, `redOff`, `greenOff`, `blueOff`) -1 to 1; the multipliers
  (`lumMod`, `satMod`, `hueMod`, `alphaMod`, `redMod`, `greenMod`, `blueMod`)
  0 to 10; `hue` 0 to 360 (360 excluded); `hueOff` -360 to 360. A kit
  reading an interchange file clamps a value outside these ranges into them.
- **DR-S3** One colour has one encoding. Its opacity is the `alpha` member,
  written only when it is below 1. A writer never writes an `alpha`
  transform; a command given one reads it into `alpha`, and refuses a colour
  that has both.

## 10. Stored members (1.5)

- **DR-S1** A kit that stores drawing objects stores each value this set
  describes in the JSON this set describes it in: the frame (`x`, `y`, `w`,
  `h`, `rot`, `flipH`, `flipV`), the geometry, colours, the fill, the stroke,
  effects, text. A stored value MAY have members this set does not list for
  `drawing.describe` (the members of this section); it never has another
  shape for a member this set lists. What `drawing.describe` answers for an
  object is therefore a subset of what the file holds for it, member for
  member. Placement stays each kit's own (a slide's placeholder, a page's
  float or inline position, a sheet's cell anchor), as DR5 says.

This section is the format of the values the Office kits (doc, sheet,
slide) store in their `content.json`, as `kition-office-core`'s `stored`
module writes them; the shared type names (`office.Color`, ...) are the
names a schema gives them (`KitModel` M31). The examples show the members in
the order the types write them; in a file the content encoding sorts the
keys and writes whole numbers as integers (`KitModel` C4, C6): `90.0` is
`90` there. The tests in `crates/kition-office-core/src/stored/tests.rs`
hold one exact JSON string per type and are the specification; this section
describes them. What a kit's code calls (the grid, the conversions to the
description) is in [Office stored types](../office-types.md).

These types follow `KitModel` M28 and M29, with these departures, which
keep the shape this set gives `drawing.describe`:

- A fill and a geometry are told apart by the one member that names their
  shape (`{"color":...}`, `{"gradient":...}`, `{"none":true}`;
  `{"preset":...}`, `{"paths":...}`), M28(c); a picture's mode and a line
  end are tagged by `kind`.
- A preset geometry's `adjust` values are DrawingML guide values (the `val`
  of an `a:gd`, in the guide's own units), not points or fractions: an
  exception to M29. `adjust` is always written, `{}` when no guide is set,
  and read as `{}` when left out; a guide left out takes the preset's
  default.
- A shadow's `blur`, `distance` and `angle` are written when they are 0.
- An equation (`office.Math`, `kition_office_core::math`) tags its nodes by
  `t`, not `kind`, because two node kinds (`frac`, `script`) have a member
  named `kind`; its members are lower camel case (`degHide`, `limLoc`,
  `colJc`) and a member not set is left out.
- An ink stroke (section 7) leaves `color` out when the stroke has none of
  its own.

Beside a shared value, a kit MAY keep a member of its own for what a file
format types more finely than the shared type holds and must write back
unchanged (a legacy palette index or the raw tint of a spreadsheet run
colour, a guide formula that is not a plain `val`, whether a gradient's
`scaled` or `rotWithShape` attribute was absent). Such a member is the
kit's own: it is named in the kit's format page, it is never part of the
shared value, and an editor or an agent never reads it.

| Type | Beyond what `drawing.describe` lists |
| --- | --- |
| `office.Color` | `{"preset": "<name>"}`, `{"system": "<name>", "last": "#RRGGBB"}` and `{"auto": true}` bases; every DrawingML transform |
| `office.Fill` | `pattern`, `picture`, `group` and `background` fills; a gradient's focus, scaling, tile rectangle and rotation |
| `office.Line` | fill, dash (preset or custom), cap, join, compound, head and tail ends, pen alignment, miter limit |
| `office.Effects` | inner shadow, soft edge, reflection, bevel, kept 3-D settings; a shadow's scale, skew and alignment |
| `office.Theme` | colour scheme (12 slots), font scheme (major and minor, per script), format scheme; the colour map; shape style references |
| `office.Geom` | custom paths' shading and the kept `a:custGeom` |
| `office.Picture` | crop `[left, top, right, bottom]` as fractions, brightness, contrast, saturation, grayscale, duotone, bi-level, tile or stretch mode |
| `office.Chart`, `office.TextBody` | Not yet stored types (plan step 5) |

### 10.1 Color (`office.Color`)

A colour is a base, an opacity and a list of transforms (`KitDrawing` DR7).

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `rgb` | `"#RRGGBB"` | | | An sRGB colour. |
| `theme` | slot name | | | A theme slot: `dk1`, `lt1`, `dk2`, `lt2`, `accent1` to `accent6`, `hlink`, `folHlink`, `bg1`, `tx1`, `bg2`, `tx2`, `phClr`. |
| `preset` | string | | | A DrawingML preset colour name (`red`, `ltGray`). |
| `system` | string | | | A system colour name (`windowText`). Needs `last`. |
| `last` | `"#RRGGBB"` | | | The system colour's value when the file was saved. Only with `system`. |
| `auto` | `true` | | | The application picks the colour: window text on the window background, or the theme's default (a word processor's or a spreadsheet's automatic colour). Written alone: no `alpha`, no `mods`. |
| `alpha` | number | fraction | left out: opaque | The opacity, 0 (clear) to 1. 1 is not written. |
| `mods` | array of `[name, amount]` or `[name]` | fraction; degrees for `hue`, `hueOff` | `[]`, left out | Transforms, applied in order. |

A colour has exactly one of `rgb`, `theme`, `preset`, `system` and `auto`. `drawing.describe`
has no automatic colour: converted to the description (`TryFrom<&Color> for model::Color`), it
fails with `ConvertError` and the kit leaves the described member out; a line in it is described
without `color`. A transform is `[name,
amount]`, the amount a fraction (`["lumMod", 0.75]` is 75%) or, for `hue` and `hueOff`, degrees.
The transforms without an amount are `[name]`. An amount outside its transform's range is refused,
so a value in DrawingML's unit (`75000`) fails instead of being misread:

| Transforms | Amount |
| --- | --- |
| `tint`, `shade`, `lum`, `sat`, `red`, `green`, `blue` | 0 to 1 |
| `lumOff`, `satOff`, `alphaOff`, `redOff`, `greenOff`, `blueOff` | -1 to 1 |
| `lumMod`, `satMod`, `hueMod`, `alphaMod`, `redMod`, `greenMod`, `blueMod` | 0 to 10 |
| `hue` | 0 to 360 degrees, 360 excluded |
| `hueOff` | -360 to 360 degrees |
| `comp`, `inv`, `gray`, `gamma`, `invGamma` | none: `[name]` |

The amount lies on the grid an Office file holds (1/100,000; 1/60,000 degree). A value read from an
Office file outside a range is clamped into it.

Opacity has one form: the `alpha` member, written only below 1. A transform named `alpha` is
refused.

```json
{"rgb":"#156082"}
{"theme":"accent1","mods":[["lumMod",0.75],["lumOff",0.25]]}
{"theme":"accent1","alpha":0.5,"mods":[["lumMod",0.75]]}
{"theme":"phClr","mods":[["satMod",3.5]]}
{"preset":"red"}
{"system":"windowText","last":"#000000"}
{"auto":true}
{"rgb":"#FF0000","mods":[["comp"],["hueOff",-30.0]]}
```

### 10.2 Fill (`office.Fill`)

A fill is an object with one member, the fill's kind (`KitDrawing` DR7, DR23).

| Member | Value | Meaning |
| --- | --- | --- |
| `none` | `true` | Not filled. |
| `color` | Color | One colour. |
| `gradient` | Gradient (10.2.1) | A gradient. |
| `picture` | PictureFill (10.2.2) | A picture. |
| `pattern` | `{preset, fg, bg}` | A two-colour pattern. `preset` is a DrawingML pattern name (`pct5`, `dkDnDiag`); `fg` and `bg` are colours. |
| `group` | `true` | The fill of the group the shape is in. |
| `background` | `true` | The slide or page background behind the shape. |

```json
{"none":true}
{"color":{"theme":"accent2"}}
{"pattern":{"preset":"dkDnDiag","fg":{"theme":"accent1"},"bg":{"rgb":"#FFFFFF"}}}
```

#### 10.2.1 Gradient

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `stops` | array of `{pos, color}` | `pos`: fraction | required | The colours, in order along the gradient. |
| `angle` | number | degrees | 0, always written | A linear gradient's direction, clockwise from left to right. |
| `path` | `circle`, `rect`, `shape` | | left out: linear | A path gradient's outline. |
| `focus` | `[l, t, r, b]` | fractions | `[0.5,0.5,0.5,0.5]`, the centre | The insets of a path gradient's focus rectangle. |
| `scaled` | boolean | | `false` | A linear gradient's angle follows the shape's aspect ratio. |
| `tileRect` | `[l, t, r, b]` | fractions | left out: the shape's box | The tile rectangle's insets. A negative value grows it past that edge. |
| `rotateWithShape` | boolean | | `true` | The gradient turns with the shape. |

```json
{"gradient":{"stops":[{"pos":0.0,"color":{"rgb":"#FFFFFF"}},{"pos":1.0,"color":{"theme":"accent1"}}],"angle":90.0}}
{"gradient":{"stops":[...],"angle":0.0,"path":"circle","focus":[0.0,0.0,1.0,1.0],"tileRect":[0.0,0.0,-0.5,0.0],"rotateWithShape":false}}
```

#### 10.2.2 Picture fill

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `media` | string | | required | The picture, by the kit's own media id. The kit's media table holds its asset reference (`KitModel` M30). |
| `crop` | `[l, t, r, b]` | fractions | `[0,0,0,0]` | What is cut off each side. A negative value pads. |
| `mode` | object, tagged by `kind` | | `{"kind":"stretch"}` | How the picture fills the box (10.7). |
| `adjust` | PictureAdjust | | all defaults | Corrections and opacity (10.7). |
| `rotateWithShape` | boolean | | `true` | The picture turns with the shape. |
| `ext` | string | | left out | The picture's `a:extLst` as read (an SVG original beside the raster picture), written back unchanged. |
| `extRels` | array of KeptRel | | `[]` | The parts `ext` names (10.7). |

```json
{"picture":{"media":"7"}}
{"picture":{"media":"7","crop":[0.1,0.0,0.1,0.0],"mode":{"kind":"tile","sx":0.5,"sy":0.5,"flip":"xy","align":"ctr"},"adjust":{"brightness":0.2,"contrast":-0.1,"grayscale":true,"alpha":0.5},"rotateWithShape":false,"ext":"<a:extLst/>","extRels":[{"id":"rId3","relType":"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image","media":"8"}]}}
```

### 10.3 Line (`office.Line`)

A line is written as `KitDrawing` writes a stroke (DR7), with the pen's other members added.
Every member is optional. A member left out is inherited (from the theme style, the placeholder,
the default line).

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `none` | boolean | | `false` | No line. |
| `color` | Color | | inherited | A solid line's colour. |
| `fill` | Fill | | inherited | A line painted otherwise: a gradient, a picture, a pattern. Never `none` or a colour, which are the members above. At most one of `none`, `color` and `fill`. |
| `width` | number | points | inherited | The width. |
| `dash` | string or array | | inherited | A preset dash name, or custom `[[dash, gap], ...]` in multiples of the width. |
| `cap` | `flat`, `round`, `square` | | inherited | Line ends. |
| `join` | `round`, `bevel`, `miter` | | inherited | Corners. |
| `compound` | `single`, `double`, `thickThin`, `thinThick`, `triple` | | inherited | Single or several lines. |
| `head` | LineEnd | | inherited | The arrowhead at the start. |
| `tail` | LineEnd | | inherited | The arrowhead at the end. |
| `penAlign` | `ctr`, `in` | | inherited | The pen is centred on the path, or inside it. |
| `miterLimit` | number | multiple of the width | inherited | The miter limit (8 is 800%). |

A preset dash name is one of `solid`, `dot`, `dash`, `lgDash`, `dashDot`, `lgDashDot`,
`lgDashDotDot`, `sysDash`, `sysDot`, `sysDashDot`, `sysDashDotDot`.

A LineEnd is `{"kind": ..., "w": ..., "len": ...}`. `kind` is `none`, `triangle`, `stealth`,
`diamond`, `oval` or `arrow`. `w` and `len` are `sm`, `med` or `lg`; `med` is the default and is
left out.

```json
{"none":true}
{"color":{"theme":"accent1","mods":[["shade",0.5]]},"width":1.5}
{"fill":{"gradient":{"stops":[],"angle":0.0}},"width":0.75,"dash":"sysDot","cap":"round","join":"miter","compound":"double","head":{"kind":"triangle","w":"lg"},"tail":{"kind":"oval","w":"sm","len":"sm"},"penAlign":"in","miterLimit":8.0}
{"dash":[[4.0,3.0],[1.0,3.0]]}
```

### 10.4 Effects (`office.Effects`)

Written as `KitDrawing` writes effects (DR24), with the other effects added. Every member is
optional. A translucent effect has its opacity in its colour's `alpha`.

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `shadow` | Shadow | | none | The outer shadow. |
| `innerShadow` | Shadow | | none | A shadow inside the shape. |
| `glow` | `{color, size}` | `size`: points | none | A soft band of colour around the outline. |
| `softEdge` | number | points | none | The shape fades out over this distance inside its outline. |
| `reflection` | Reflection | | none | A mirror image below the shape. |
| `bevel` | string | | none | A 3-D bevel preset name (`circle`, `relaxedInset`). |
| `raw3d` | string | | none | 3-D settings (`a:scene3d`, `a:sp3d`) as read, written back unchanged. |

A Shadow:

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `color` | Color | | required | The shadow's colour and opacity. |
| `blur` | number | points | required | The blur radius. |
| `distance` | number | points | required | How far the shadow is cast. |
| `angle` | number | degrees, clockwise from right | required | The direction (90 is down). |
| `sx`, `sy` | number | fraction | 1 | Scale, for perspective shadows. |
| `kx`, `ky` | number | degrees | 0 | Skew, for perspective shadows. |
| `align` | rectangle point | | left out: the format's default | The point the shadow is scaled and skewed from: `tl`, `t`, `tr`, `l`, `ctr`, `r`, `bl`, `b`, `br`. |
| `rotateWithShape` | boolean | | `true` | The shadow turns with the shape. |

A Reflection (every member has a default):

| Member | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `blur` | points | 0 | The blur radius. |
| `startAlpha`, `endAlpha` | fraction | 1, 0 | The opacity where the fade starts and ends. |
| `startPos`, `endPos` | fraction of the height | 0, 1 | Where the fade starts and ends. |
| `distance` | points | 0 | The gap between the shape and its reflection. |
| `sx`, `sy` | fraction | 1, -1 | Scale of the mirror image (-1 is a full-height mirror image). |
| `angle`, `fadeAngle` | degrees | 90, 90 | The offset direction, and the direction the fade runs in. |
| `kx`, `ky` | degrees | 0 | Skew. |
| `align` | rectangle point | `bl` | The point the reflection is scaled from. |
| `rotateWithShape` | boolean | `false` | The reflection turns with the shape. |

```json
{"shadow":{"color":{"rgb":"#000000","alpha":0.4},"blur":6.0,"distance":3.0,"angle":90.0,"rotateWithShape":false},"innerShadow":{"color":{"rgb":"#000000"},"blur":2.0,"distance":0.0,"angle":0.0},"glow":{"color":{"theme":"accent1","alpha":0.6},"size":5.0},"softEdge":2.5,"reflection":{"endPos":0.5,"distance":1.0},"bevel":"circle"}
```

### 10.5 Theme, colour map and shape style

#### 10.5.1 Theme (`office.Theme`)

| Member | Type | Default | Meaning |
| --- | --- | --- | --- |
| `name` | string | `""`, left out | The theme's name. |
| `colors` | ColorScheme | Kition's default colours | The twelve theme colours. |
| `fonts` | FontScheme | empty | The heading and body fonts. |
| `format` | FormatScheme | empty, left out | The style matrix. |
| `rawExtra` | string | left out | Theme XML the members above do not hold (object defaults, extra colour lists, extensions), written back unchanged. |
| `systemColors` | array of `{slot, name, last}` | `[]` | Scheme slots the file gave as system colours. A slot is written back as its system colour while it still holds `last`. |

A ColorScheme has `name` (left out when empty) and the twelve colours `dk1`, `lt1`, `dk2`, `lt2`,
`accent1` to `accent6`, `hlink`, `folHlink`, each `"#RRGGBB"`. All twelve are written. A colour
left out when read takes Kition's default colour for that slot.

A FontScheme has `name` (left out when empty), `major` (headings) and `minor` (body). Each is a
FontSet: `latin`, `ea` (East Asian), `cs` (complex script), each left out when empty, and
`scripts`, an array of `{script, typeface}` (an ISO 15924 tag such as `Arab`).

A FormatScheme has `name`, `fills`, `lines`, `effects` and `bgFills`, each left out when empty.
`fills`, `lines` and `effects` hold the subtle, moderate and intense entries (style index 1 to 3);
`bgFills` holds the background fills (index 1001 to 1003). They are painted in `phClr`.

```json
{"name":"Kition","colors":{"name":"Kition","dk1":"#000000","lt1":"#FFFFFF","dk2":"#1E2B3C","lt2":"#EDEBE7","accent1":"#2E6FD8","accent2":"#F26B1D","accent3":"#2EA36F","accent4":"#8A5CD8","accent5":"#D83F6B","accent6":"#E3B21C","hlink":"#2E6FD8","folHlink":"#7A5BA6"},"fonts":{"name":"Kition","major":{"latin":"Inter","ea":"Noto Sans SC"},"minor":{"latin":"Inter","scripts":[{"script":"Arab","typeface":"Noto Naskh Arabic"}]}},"format":{"fills":[{"color":{"theme":"phClr"}}],"lines":[{"color":{"theme":"phClr"},"width":0.75}],"effects":[{}]},"systemColors":[{"slot":"dk1","name":"windowText","last":"#000000"}]}
```

#### 10.5.2 Colour map

The colour map says which scheme colour each mapped slot stands for. It is written as the entries
that differ from the default map. The default map is `bg1` to `lt1`, `tx1` to `dk1`, `bg2` to
`lt2`, `tx2` to `dk2`, and every other slot (`accent1` to `accent6`, `hlink`, `folHlink`) to
itself. A key that is not one of those twelve slots is refused.

```json
{}
{"bg1":"dk1","tx1":"lt1","bg2":"dk2","tx2":"lt2"}
```

#### 10.5.3 Shape style

A shape's references into its theme (`p:style`, `wps:style`, `xdr:style`).

| Member | Type | Meaning |
| --- | --- | --- |
| `lineRef`, `fillRef`, `effectRef` | `{idx, color}` | An entry of the style matrix (`idx` 0 for none, 1 to 3, or 1001 to 1003 for background fills), painted with `color` as its `phClr`. |
| `fontRef` | `{idx, color?}` | The theme font of the shape's text (`major`, `minor` or `none`) and its colour. |

```json
{"lineRef":{"idx":2,"color":{"theme":"accent1","mods":[["shade",0.5]]}},"fillRef":{"idx":1,"color":{"theme":"accent1"}},"effectRef":{"idx":0,"color":{"theme":"accent1"}},"fontRef":{"idx":"minor","color":{"theme":"lt1"}}}
```

### 10.6 Frame and geometry

#### 10.6.1 Frame (`office.Xfrm`)

The frame is `kition_office_core::Xfrm`, the same type the drawing description uses. A kit keeps
its own placement (Doc's floats, Sheet's cell anchors, Slide's placeholders) beside it.

| Member | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `x`, `y` | points | 0 | The offset. |
| `w`, `h` | points | 0 | The size. |
| `rot` | degrees, clockwise | 0, left out | The rotation about the centre. |
| `flipH`, `flipV` | boolean | `false`, left out | Mirrored about the centre. |

```json
{"x":0.5,"y":0.0,"w":10.0,"h":20.0,"rot":30.0,"flipH":true,"flipV":true}
```

#### 10.6.2 Geometry (`office.Geom`)

Written as `KitDrawing` writes geometry (DR6): a preset or custom paths, told apart by their
member.

| Form | Members | Meaning |
| --- | --- | --- |
| Preset | `preset` (a DrawingML preset shape name), `adjust` (an object of values by guide name; always written, `{}` when empty) | A preset outline. A guide not given takes the preset's default. A value is in the guide's own units, as DrawingML's `a:gd` `val` gives it. |
| Custom | `paths` (array of paths), `source` (string, left out) | Custom paths. `source` is the file's `a:custGeom`, written back while `paths` are still what it evaluates to. |

A path is `{w, h, d, filled, stroked, shade?}`: its coordinate space `w` by `h`, stretched over
the shape; SVG path data `d` (`M`, `L`, `C`, `Q`, `Z`, absolute); whether it is filled and
stroked; and how a filled path shades the shape's fill (`lighten`, `lightenLess`, `darken`,
`darkenLess`; left out for the fill as it is).

```json
{"preset":"rect","adjust":{}}
{"preset":"roundRect","adjust":{"adj":16667.0}}
{"paths":[{"w":100.0,"h":50.0,"d":"M 0 0 L 100 0 L 50 50 Z","filled":true,"stroked":true},{"w":100.0,"h":50.0,"d":"M 0 0 L 100 50","filled":true,"stroked":false,"shade":"darkenLess"}],"source":"<a:custGeom/>"}
```

### 10.7 Pictures (`office.Picture`)

A crop is `[left, top, right, bottom]`, the fractions of the picture cut off each side. A
negative value pads that side. No crop is `[0,0,0,0]`.

A PictureAdjust holds a picture's corrections. Every member at its default leaves the picture as
it is.

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `brightness` | number | -1 to 1 | 0 | Brightness. |
| `contrast` | number | -1 to 1 | 0 | Contrast. |
| `saturation` | number | 0 to 4 | left out | Saturation (1 keeps the colours). |
| `grayscale` | boolean | | `false` | Grey scale. |
| `biLevel` | number | 0 to 1 | left out | Black and white at this luminance threshold. |
| `duotone` | `[Color, Color]` | | left out | Recoloured between a dark and a light colour. |
| `clearColor` | `"#RRGGBB"` | | left out | The colour made transparent. |
| `sharpen` | number | -1 to 1 | 0 | Soften (negative) or sharpen. |
| `alpha` | number | fraction | 1 | The picture's opacity. |

A picture's mode is tagged by `kind`:

| `kind` | Members |
| --- | --- |
| `stretch` | `fillRect` (`[l, t, r, b]` insets, fractions; default `[0,0,0,0]`, the whole box) |
| `tile` | `tx`, `ty` (offset, points, default 0), `sx`, `sy` (scale, fraction, default 1), `flip` (`none`, `x`, `y`, `xy`; default `none`), `align` (rectangle point, default `tl`) |

A KeptRel is a relationship that kept XML names: `id` (`rId3`), `relType` (the full URI),
`media` (the target, by the kit's media id) and `rels` (the target's own relationships, left out
when empty).

```json
{"brightness":0.1,"contrast":0.2,"saturation":0.0,"grayscale":true,"biLevel":0.5,"duotone":[{"theme":"tx1"},{"rgb":"#FFFFFF"}],"clearColor":"#FF00FF","sharpen":-0.25,"alpha":0.75}
{"kind":"stretch","fillRect":[0.1,0.1,0.1,0.1]}
{"kind":"tile","tx":2.5,"ty":-1.0,"flip":"y","align":"br"}
```
