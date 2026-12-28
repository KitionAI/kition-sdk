---
layer: contract
summary: How every kit describes and edits drawing objects (DR rules): description, commands, gestures and undo, charts, ink, text warp, stored values and members.
read-when: You add or change a shape, chart, ink or text box in a kit, or a stored drawing member such as a fill, line or effect.
deeper: ../office-types.md, ../shared-types.md
---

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
| Kit side | DR1 to DR14; DR15 to DR17 for charts (1.1); DR18 to DR20 for ink (1.2); DR26 to DR28 for text warp (1.3); DR21 to DR25 for arrange, groups, gradients, effects and connectors (1.4); DR-S1 to DR-S3 and the stored members of section 10 (colours to pictures, text, charts) for stored values and units (1.5) |
| Host side | None: drawing objects are the kit's own |

Minor versions add members for charts (1.1), ink (1.2), text warp for
art text (1.3), arrange, groups, gradients, effects and connectors (1.4), and
stored values (1.5). Version 1.5 also changes the unit of a colour
transform's amount in DR7 from DrawingML's (`75000`) to a fraction (`0.75`),
DR-S2; this breaks 1.0 and is made before any release depends on it. It also
describes a 3-D chart by the 2-D type it is drawn from (DR15), as the stored
chart holds it.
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
  "frame": { "x": 72, "y": 144, "width": 216, "height": 108, "rotation": 0, "flipH": false, "flipV": false },
  "placement": { "kind": "slide" },
  "geometry": { "preset": "ellipse", "adjust": {} },
  "fill": { "color": { "rgb": "#5645D4" } },
  "stroke": { "color": { "theme": "accent1", "mods": [{ "kind": "luminanceMultiply", "amount": 0.75 }] }, "width": 1 },
  "text": {
    "paragraphs": [{ "align": "center", "runs": [{ "text": "Q3", "fontSize": 18, "bold": true }] }],
    "verticalAlign": "center",
    "insets": { "left": 7.2, "top": 3.6, "right": 7.2, "bottom": 3.6 }
  }
}
```

- **DR2** `id` is the kit's object id as a string. It MUST be the same on
  every KDM state of the document and stay the same for the object's lifetime
  in it, including across saving and reopening the document with its KDM state.
  When a file is opened without its KDM state, a kit whose format keeps object
  ids (DrawingML's `cNvPr`/`docPr` `id`) SHOULD derive the ids from them. A
  copy MUST get a new id (DR12).
- **DR3** `kind` is `shape` or `textBox` in 1.0 (`group` since 1.4, DR22). A kit MAY describe other
  kinds of object it holds (`picture`, `chart`, `group`) with the members it
  supports; an agent ignores kinds it does not know.
- **DR4** `frame` is the object's unrotated box in points (`x`, `y`,
  `width`, `height`), in the coordinate space of the slide, the page, or the
  sheet the object is on, with `rotation` in degrees clockwise about the box's
  centre. The frame is what the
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
- **DR7** A color is the shared colour `kdm.Color` (section 10.1), kept as it is
  written: `{ "rgb": "#RRGGBB" }`, `{ "theme": slot }`, `{ "rgbFloat": [r, g, b] }`,
  `{ "gray": level }`, `{ "cmyk": [c, m, y, k] }`, `{ "lab": [l, a, b] }`,
  `{ "preset": name }`, `{ "system": name, "last": "#RRGGBB" }`,
  `{ "spot": ink, "fallback": colour }` or `{ "index": n }`, where `slot` is a theme colour slot
  (`accent1` to `accent6`, `text1`, `background1`, `text2`, `background2`, `dark1`, `light1`,
  `dark2`, `light2`, `hyperlink`, `followedHyperlink`), with optional `alpha` (0 to 1)
  and `mods` (colour transforms in order, each `{kind, amount}` with the
  transform's word and the amount a fraction, `{"kind": "luminanceMultiply",
  "amount": 0.75}` for 75%, or degrees for `hue` and `hueOffset`; `{kind}` for
  `complement`, `inverse`, `grayscale`, `gamma` and `inverseGamma`; DR-S2). A drawing stores every one of these and `drawing.describe` gives it back
  unchanged: nothing is rounded to 8 bits or converted to RGB until the drawing is painted.
  A colour the object inherits is left out, so `{ "auto": true }`, `byLayer` and `byBlock` are
  not a drawing's colours. Every colour a command takes is this object, as
  `drawing.describe` gives it: a colour written as a string (`"#FF0000"`,
  `"accent1"`) is refused, and the error names the object it stands for. `fill` is
  `{ "color" }` or `{ "none": true }`; `stroke` is `{ "color", "width",
  "dash"? }` or `{ "none": true }`, `dash` one of `solid`, `dot`, `dash`,
  `longDash`, `dashDot`, `longDashDot`, `longDashDotDot`, `shortDash`,
  `shortDot`, `shortDashDot`, `shortDashDotDot`. A property inherited from a theme or a
  style and not set on the object is described with `"inherited": true`
  beside its resolved value.
- **DR8** `text` lists paragraphs of runs with their properties
  (`fontFamily`, `fontSize` in points, `bold`, `italic`, `underline` (one
  word: `none`, `single`, `double`, `words`, `wavy`…, as stored, 10.8),
  `color`) and the body's `verticalAlign` (`top`, `center`, `bottom`),
  `insets` (`office.Sides`: `{left, top, right, bottom}`, points), `wrap`, and `autofit`, a value
  told apart by `kind`: `{ "kind": "none" }`, `{ "kind": "resize" }` (the box
  takes the text's size), or `{ "kind": "shrink", "fontScale"?,
  "lineSpacingReduction"? }` (the text shrinks to the box; the font size scale,
  0.01 to 1, default 1, and the line spacing reduction, 0 to 1, default 0, are
  ratios, as last laid out). A paragraph's alignment is given as stored (10.8):
  `align` (`auto`, which follows the paragraph's direction, `left`, `center`,
  `right` or `justify`) and, for a justified paragraph, `alignLast` (`left`,
  `center`, `right`, `justify`) and `justifyBy` (`space`, `character`,
  `kashida`), so a paragraph read and written back changes nothing. A member the
  description does not name is refused, not ignored.
- **DR29** The `text` that `drawing.insert` and `drawing.text` take is a
  string (a line break starts a paragraph) or the text object
  `drawing.describe` gives (DR8), so an agent can pass back what it read.
  A text object without `paragraphs` (`{ verticalAlign?, insets?, wrap?,
  autofit?, warp? }`) lays the text out: `drawing.text` with such an object
  or with only `warp` keeps the paragraphs. There is no `body` parameter, and
  neither `drawing.insert` nor `drawing.text` has a `paragraphs` parameter:
  the paragraphs are those of `text`, and a top-level `paragraphs` is refused
  with the same error by both.

## 3. Commands

Every command below MUST be in the kit's command list with a parameter
schema (`KitAgent 1.4`). Commands that change the document are one
transaction each (M1), whatever number of objects they touch; a failure
changes nothing.

| Command | Parameters | Result |
| --- | --- | --- |
| `drawing.describe` | `{ ids? }`: the objects, or the person's selection, or every drawing object on the current slide, page, or sheet | `{ objects: DrawingObject[] }` |
| `drawing.insert` | `{ kind, geometry?, frame?, placement?, fill?, stroke?, effects?, text?, warp? }` | `{ id }` |
| `drawing.delete` | `{ ids }` | `{ deleted: number }` |
| `drawing.transform` | `{ ids, frame? \| dx?, dy?, rotateBy?, flipH?, flipV? }` | `{ frames: Frame[] }` |
| `drawing.format` | `{ ids, fill?, stroke?, geometry? }` | `{}` |
| `drawing.text` | `{ ids, cells? \| cell?, text? \| paragraphs?, warp? }`: the same text on each; with `cells`, rows of texts as `drawing.describe` gives them, all the words of one table in one step, a text for each cell it has, every cell keeping its look; with `cell: {row, column}` a table cell's text, whose `text` takes `paragraphs`, `insets` (the cell's margins), `verticalAlign` and `textDirection` and refuses `wrap`, `autofit`, `warp` and `columns` by name | `{}` |
| `drawing.arrange` (1.4) | `{ ids, order }`: `front`, `back`, `forward`, or `backward` | `{}` |
| `drawing.group` (1.4) | `{ ids }`: two or more objects on one slide, page, or sheet | `{ id }` |
| `drawing.ungroup` (1.4) | `{ ids }`: groups | `{ ids }`: their members |
| `drawing.connect` (1.4) | `{ from, to, fromSite?, toSite?, geometry? }`: a connector preset (`straightConnector1`, `bentConnector3`, `curvedConnector3`) | `{ id }` |
| `drawing.reconnect` (1.4) | `{ ids, end: start \| end, to?, site?, point? }`: `ids` names one connector; one end of it glued to site `site` of `to`, or left free (at `point` when given) | `{}` |

- **DR9** A command MUST NOT depend on the person's selection when it is
  given `ids` (PT-P4). `drawing.describe` without `ids` describes the
  selection so an agent can read what the person points at.
  Every command that acts on existing objects names them in `ids`, a list,
  never `id`; a kit MUST refuse `id` and name the `ids` form.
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
  right, or a `path` (`circle`, `rectangle`, `shape`) from the centre. A kit that
  draws gradients MUST describe them so and take them in `drawing.format`; one
  that does not fails with `unsupported` (`fill`). A colour transform a kit
  cannot resolve in a stop fails the same way.

- **DR24** (1.4) An object's `effects` are `{ "shadow"?, "glow"? }`: an outer
  shadow `{ color, blur, distance, angle }` (points; `angle` in degrees
  clockwise from right; the colour's `alpha` its opacity) and a glow
  `{ color, size }`. `drawing.format` takes `effects` with either member, a
  value setting it and `null` removing it; a member left out stays.
  `drawing.insert` takes the `effects` `drawing.describe` gives, so an object
  described and inserted again has the same effects. A kit that draws neither
  fails with `unsupported` (`effects`).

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
| Moves the object | Moves the object | One frame wins, the same on every KDM state |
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
  "axes": [
    { "id": 1, "kind": "category", "position": "bottom", "title": "Quarter" },
    { "id": 2, "kind": "value", "position": "left", "majorGridlines": {}, "title": "USD" }
  ]
}
```

Every member is the stored chart's member of the same name (10.9, DR-S1): there is no second,
shorter layer. A member the description does not name is refused.

- **DR15** `kind` is one of `column`, `bar`, `line`, `lineMarkers`, `area`,
  `pie`, `doughnut`, `scatter`, and `radar`. A column, bar, line or area chart
  stacks by its `grouping`: `clustered` (left out), `stacked` or
  `percentStacked`; a stacked chart is never a type of its own. A chart
  of another type (stock, surface, bubble) is described as
  `{ "other": element }` with its DrawingML element name (`bubbleChart`,
  `stockChart`, `surfaceChart`; for the chart types of a `cx:chartSpace`, the
  layout: `waterfall`, `funnel`, `treemap`, `sunburst`, `boxWhisker`,
  `clusteredColumn` for a histogram, `paretoLine`); its data and titles
  edit, its type does not change. A chart drawn in 3-D is described by the
  2-D type it is drawn from (1.5; the stored chart's `threeD`, section 10.9). A
  series of a combination chart has its own
  `kind`, and with it its own `grouping`. A series has one value per category, `null` for a gap; a scatter
  chart's categories are its X values.
- **DR16** `drawing.insert` with `kind: "chart"` takes `chart`, a
  `ChartSpec` (members left out take a sample chart's values).
  `drawing.chart` takes `{ ids, kind?, grouping?, title?, legend?, labels?,
  axes?, categories?, series?, seriesFormat?, text? }` and changes those members in
  one transaction; `null` removes a title or the legend. `text`
  (`office.Chart.TextMarks`: `fontSize`, `color`, `fontFamily`, `bold`) is all of
  the chart's text; `drawing.chart` sets the members given and keeps the others,
  a member's `null` or `text: null` gives the kit's own, whose size MUST read at
  the document's scale. A table's `textSize` sizes its cells' text. A kit
  whose chart data are its own cells (a spreadsheet) MUST refuse
  `categories` and `series` with `unsupported` and edit the cells instead.
- **DR16a** A chart with axes describes its two main axes in `axes`, the
  category (or a scatter chart's X) axis and the value axis, each
  `{ id, kind, position, hidden?, min?, max?, major?, numberFormat?,
  majorGridlines?, title? }` (members left out automatic; `majorGridlines` is
  `{}` when the axis has them), its data labels in `labels` (`{ value?,
  position?, numberFormat? }`, `position` one of `bestFit`, `bottom`,
  `center`, `insideBase`, `insideEnd`, `left`, `outsideEnd`, `right`, `top`),
  and each series' look (`lineWidth` in points, `marker`, `smooth`).
  `drawing.chart` takes `axes: [{ id, min?, max?, major?, numberFormat?,
  hidden?, title?, majorGridlines? }]`, each axis named by the `id` the
  description gives (a `null` member returns it to automatic; `majorGridlines`
  `{}` shows them and `null` hides them), `labels`, and
  `seriesFormat: [{ index, color?, lineWidth?, marker?, smooth? }]`, which
  changes series' looks without their data, so a kit whose data are cells
  takes it.
- **DR16b** A bar, column, line, area or scatter series MAY have a
  `trendline` (`{ kind, order?, period?, forward?, backward? }`, `kind` one of
  `linear`, `exponential`, `logarithmic`, `polynomial`, `power`,
  `movingAverage`) and `errorBars` (`{ kind, value? }`, `kind` one of
  `fixedValue`, `percentage`, `standardDeviation`, `standardError`, both ways
  on its values; a `percentage` is a ratio, 0.05 for 5%). `seriesFormat` sets
  them (the whole description) and `null` removes them; a pie, doughnut or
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
- **DR28** Runs MAY carry `stroke` (the glyphs' outline, a stroke as DR7 gives it) and `fill` (a fill,
  including a gradient, DR23) of their glyphs, and the body MAY carry
  effects (DR24) drawn under the text. A kit that does not draw them MUST
  keep them through saving.

## 9. Stored values (1.5)

- **DR-S2** Units follow `KitModel` M29 in descriptions, command parameters
  and files alike. The amount of a colour transform is a fraction, 1 being
  100% (`{"kind": "luminanceMultiply", "amount": 0.75}`, not `75000`), or
  degrees for `hue` and `hueOffset`. A transform without an amount
  (`complement`, `inverse`, `grayscale`, `gamma`, `inverseGamma`) is `{kind}`. An amount outside its transform's range fails a command with
  `invalid` and fails reading a file, so a value in a file format's unit is
  refused instead of misread. The ranges: `tint`, `shade`, `luminance`,
  `saturation`, `red`, `green` and `blue` 0 to 1; the offsets
  (`luminanceOffset`, `saturationOffset`, `opacityOffset`, `redOffset`,
  `greenOffset`, `blueOffset`) -1 to 1; the multipliers (`luminanceMultiply`,
  `saturationMultiply`, `hueMultiply`, `opacityMultiply`, `redMultiply`,
  `greenMultiply`, `blueMultiply`) 0 to 10; `hue` 0 to 360 (360 excluded);
  `hueOffset` -360 to 360. A kit
  reading an interchange file clamps a value outside these ranges into them.
- **DR-S3** One colour has one encoding. Its opacity is the `alpha` member,
  written only when it is below 1. A writer never writes an `alpha`
  transform; a command given one reads it into `alpha`, and refuses a colour
  that has both.

## 10. Stored members (1.5)

- **DR-S1** A kit that stores drawing objects stores each value this set
  describes in the JSON this set describes it in: the frame (`x`, `y`,
  `width`, `height`, `rotation`, `flipH`, `flipV`), the geometry, colours, the fill, the stroke,
  effects, text. A stored value MAY have members this set does not list for
  `drawing.describe` (the members of this section); it never has another
  shape for a member this set lists. What `drawing.describe` answers for an
  object is therefore a subset of what the file holds for it, member for
  member. Placement stays each kit's own (a slide's placeholder, a page's
  float or inline position, a sheet's cell anchor), as DR5 says.

This section is the format of the values the Office kits (doc, sheet,
slide) store in their `content.json`, as `kition-office-core`'s `stored`
module writes them; the shared type names (`office.Fill`, ...) are the
names a schema gives them (`KitModel` M31). Their colours are `kdm.Color`,
the colour every kit stores (`KitModel` M29), which section 10.1 describes. The examples show the members in
the order the types write them; in a file the content encoding sorts the
keys and writes whole numbers as integers (`KitModel` C4, C6): `90.0` is
`90` there. The tests in `crates/kition-office-core/src/stored/tests.rs`
hold one exact JSON string per type and are the specification; this section
describes them. What a kit's code calls (the grid, the conversions to the
description) is in [Office stored types](../office-types.md). Each type's
definition in `KitModel` M31's description language is in
`schemas/shared-types.json` ([shared types](../shared-types.md)), which a
kit's schema names with `type`; a part of a type (`office.Chart.Series`,
`office.Stroke.End`) is named there too.

These types follow `KitModel` M28 and M29, with these departures, which
keep the shape this set gives `drawing.describe`. Every word they hold is a
plain word (`shortDot`, `outsideEnd`, `dark1`), never DrawingML's
abbreviation (`sysDot`, `outEnd`, `dk1`): the readers and writers of Office
files convert at the boundary (each stored enum's `ooxml` and `from_ooxml`,
and `kition_office_core::drawingml` for theme slots and preset colour names).
Pattern presets and numbering styles are plain words too (`darkDownwardDiagonal` for
`dkDnDiag`, `upperRomanPeriod` for `romanUcPeriod`; `kition_office_core::drawingml`'s
`PATTERN_PRESETS` and `NUMBERING_STYLES` hold every pair). Preset shape names (`rtTriangle`,
`snip1Rect`), preset text warps (`textArchUp`) and bevel presets are catalogues an outside standard
defines and keep their names; colour transforms are full words (`luminanceMultiply` for `lumMod`,
`kition_kdm::color::TRANSFORM_WORDS`):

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
- An equation (`office.Math`, `kition_office_core::math`) is aligned by `align`
  (`centerAsGroup`, the default, `center`, `left`, `right`; OMML's `m:jc`) and tags its nodes by
  `kind`; a fraction's and a script's own form is their member `form`; its
  members are lower camel case (`degHide`, `limLoc`) and a member
  not set is left out. Where OMML abbreviates, a member is the whole word:
  `numerator` and `denominator` of a fraction, `character` of an operator, an
  accent and a group character, `columnAlign` of a matrix; a border box's
  `hide` is `{top, bottom, left, right}` and its `strikethrough`
  `{horizontal, vertical, diagonalUp, diagonalDown}`.
- An ink stroke (section 7) leaves `color` out when the stroke has none of
  its own.
- A text body's `paragraphs`, a paragraph's `runs` and a run's `text` are
  written when empty, and a chart's `kind`, `categories` and `series` and a
  series' `name` and `values` are written when empty, as `drawing.describe`
  writes them.
- A run's underline is one word in `underline` (DR8). A text body's `insets` are an
  object of the sides set (`{"left": 7.2}`, `office.Sides`), stored, taken and
  described alike; four sides are never an array.
- A series' inline numbers (`values`, `xValues`, `sizes`, custom error
  amounts) hold `null` for a missing point (DR15): the one place a stored
  value holds `null`.
- A chart whose data are a workbook's cells (a spreadsheet's) stores a
  reference, `{"ref": "Sheet1!$B$2:$B$5"}`, in place of a series' name,
  values, X values, sizes and categories; `drawing.describe` gives the values
  the cells hold (`Chart::resolved`). This is the one member whose stored
  shape is not the described one.
- A text warp's `adjust` values are guide values, as DR26 gives them; a chart's
  `style` is the format's own catalogue number. Every other amount is a
  fraction: a `percentage` error amount is 0.05 for 5%, and DrawingML's
  percent is converted at the boundary.

Beside a shared value, a kit MAY keep a member of its own for what a file
format types more finely than the shared type holds and must write back
unchanged (a legacy palette index or the raw tint of a spreadsheet run
colour, a guide formula that is not a plain `val`, whether a gradient's
`scaled` or `rotWithShape` attribute was absent). Such a member is the
kit's own: it is named in the kit's format page, it is never part of the
shared value, and an editor or an agent never reads it.

| Type | Beyond what `drawing.describe` lists |
| --- | --- |
| `kdm.Color` | `{"auto": true}`, `byLayer`, `byBlock` (a described colour is left out instead); every transform |
| `office.Fill` | `pattern`, `picture`, `group` and `background` fills; a gradient's focus, scaling, tile rectangle and rotation |
| `office.Stroke` | fill, dash (preset or custom), cap, join, compound, head and tail ends, pen alignment, miter limit |
| `office.Effects` | inner shadow, soft edge, reflection, bevel, kept 3-D settings; a shadow's scale, skew and alignment |
| `office.Theme` | colour scheme (12 slots), font scheme (major and minor, per script), format scheme; the colour map; shape style references |
| `office.Geometry` | custom paths' shading and the kept `a:custGeom` |
| `office.Picture` | crop `{left, top, right, bottom}` as fractions, brightness, contrast, saturation, grayscale, duotone, bi-level, tile or stretch mode |
| `office.TextBody`, `office.Paragraph`, `office.Run.Marks`, `office.Hyperlink` | the frame's direction, rotation, columns, upright text, horizontal centring, kept 3-D text and list styles; a shrink's scale; paragraph indents, spacing, bullets, tabs, level, direction; run font families and theme fonts by script, underline colour, strikethrough, baseline, capitals, spacing, kerning, non-solid paint, stroke, highlight, hyperlink, language, effects; fields, breaks and equations |
| `office.Chart` | data as workbook references; X values and sizes; series fills, pens, markers, labels, data points, explosion, more trendlines and error bars; full axes; title, legend, chart and plot area formats; label formats; chart style, palette, gaps, 3-D view, data table, up and down bars; the kept chart part |

### 10.1 Color (`kdm.Color`)

A colour is a base, an opacity and a list of transforms (`KitDrawing` DR7). It is the colour every
kit stores (`KitModel` M29), defined by `kition_kdm::color`; the Office kits use `rgb`, `theme`,
`preset`, `system` and `auto`, the video, photo, print, design and drawing kits the others.

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `rgb` | `"#RRGGBB"` | | | An sRGB colour. |
| `rgbFloat` | `[r, g, b]` | | | Floating-point red, green and blue in the document's working colour space, not put on an 8-bit grid: 1 is nominal white, and a component may be above 1 or below 0 (a high-dynamic-range colour, a 16 or 32 bits-per-channel document). Each is a finite number; it is read and written as given, not clamped. A colour that 8 bits hold is `rgb`. |
| `theme` | slot name | | | A theme slot: `dark1`, `light1`, `dark2`, `light2`, `accent1` to `accent6`, `hyperlink`, `followedHyperlink`, `background1`, `text1`, `background2`, `text2`, `placeholder` (the colour a theme style is applied with). DrawingML writes them `dk1`, `lt1`, `hlink`, `folHlink`, `bg1`, `tx1`, `phClr` (`drawingml::scheme_slot_ooxml`). |
| `preset` | string | | | A named colour (`red`, `lightGray`, `darkBlue`, `mediumOrchid`): DrawingML's preset colour names with `lt`, `dk` and `med` written in full (`drawingml::preset_color_ooxml`). |
| `system` | string | | | A system colour name (`windowText`). Needs `last`. |
| `last` | `"#RRGGBB"` | | | The system colour's value when the file was saved. Only with `system`. |
| `auto` | `true` | | | The application picks the colour: window text on the window background, or the theme's default (a word processor's or a spreadsheet's automatic colour). Written alone: no `alpha`, no `mods`. |
| `cmyk` | `[c, m, y, k]` | fractions | | A process colour, each amount 0 to 1. |
| `gray` | number | fraction | | A grey level, 0 (black) to 1 (white), as a grayscale document or ink stores it. |
| `lab` | `[l, a, b]` | | | CIE L\*a\*b\* (D50): lightness 0 to 100, `a` and `b` -128 to 127. |
| `spot` | string | | | An ink by name (`PANTONE 185 C`). Needs `fallback`; a tint of the ink is the transform `tint`. |
| `fallback` | Color | | | The `rgb`, `cmyk`, `gray` or `lab` colour that stands for a spot colour's ink. Only with `spot`. |
| `index` | integer | | | A colour of a drawing's 255-colour index (ACI), 1 to 255. |
| `byLayer`, `byBlock` | `true` | | | The colour of the object's layer, or of the block it is drawn in. Written alone. |
| `alpha` | number | fraction | left out: opaque | The opacity, 0 (clear) to 1. 1 is not written. |
| `mods` | array of `[name, amount]` or `[name]` | fraction; degrees for `hue`, `hueOff` | `[]`, left out | Transforms, applied in order. |

A colour has exactly one of `rgb`, `rgbFloat`, `theme`, `preset`, `system`, `auto`, `cmyk`, `gray`, `lab`,
`spot`, `index`, `byLayer` and `byBlock`. `drawing.describe` describes a floating-point colour as the
nearest `rgb` (each component clamped to 0 to 1, then rounded to 8 bits; `Rgb::from_float`), as a
DrawingML writer writes it (`a:srgbClr`), and a spot colour by its fallback, and
has no automatic, CMYK, grey, Lab, index or by-layer colour: converted to the description (`TryFrom<&Color> for model::Color`), it
fails with `ConvertError` and the kit leaves the described member out; a line in it is described
without `color`. A transform is `{kind,
amount}`, the amount a fraction (`{"kind": "luminanceMultiply", "amount": 0.75}` is 75%) or, for
`hue` and `hueOffset`, degrees. The transforms without an amount are `{kind}`. An amount outside its transform's range is refused,
so a value in DrawingML's unit (`75000`) fails instead of being misread:

| Transforms | Amount |
| --- | --- |
| `tint`, `shade`, `luminance`, `saturation`, `red`, `green`, `blue` | 0 to 1 |
| `luminanceOffset`, `saturationOffset`, `opacityOffset`, `redOffset`, `greenOffset`, `blueOffset` | -1 to 1 |
| `luminanceMultiply`, `saturationMultiply`, `hueMultiply`, `opacityMultiply`, `redMultiply`, `greenMultiply`, `blueMultiply` | 0 to 10 |
| `hue` | 0 to 360 degrees, 360 excluded |
| `hueOffset` | -360 to 360 degrees |
| `complement`, `inverse`, `grayscale`, `gamma`, `inverseGamma` | none: `{kind}` |

The amount lies on the grid an Office file holds (1/100,000; 1/60,000 degree). A value read from an
Office file outside a range is clamped into it.

Opacity has one form: the `alpha` member, written only below 1. A transform named `alpha` or
`opacity` is refused.

```json
{"rgb":"#156082"}
{"theme":"accent1","mods":[{"kind":"luminanceMultiply","amount":0.75},{"kind":"luminanceOffset","amount":0.25}]}
{"theme":"accent1","alpha":0.5,"mods":[{"kind":"luminanceMultiply","amount":0.75}]}
{"theme":"placeholder","mods":[{"kind":"saturationMultiply","amount":3.5}]}
{"preset":"red"}
{"system":"windowText","last":"#000000"}
{"auto":true}
{"rgbFloat":[4.0,1.0,0.25],"alpha":0.5}
{"cmyk":[0.0,0.5,1.0,0.0]}
{"spot":"PANTONE 185 C","fallback":{"cmyk":[0.0,0.91,0.76,0.0]},"mods":[{"kind":"tint","amount":0.5}]}
{"index":1}
{"byLayer":true}
{"rgb":"#FF0000","mods":[{"kind":"complement"},{"kind":"hueOffset","amount":-30.0}]}
```

### 10.2 Fill (`office.Fill`)

A fill is an object with one member, the fill's kind (`KitDrawing` DR7, DR23).

| Member | Value | Meaning |
| --- | --- | --- |
| `none` | `true` | Not filled. |
| `color` | Color | One colour. |
| `gradient` | Gradient (10.2.1) | A gradient. |
| `picture` | PictureFill (10.2.2) | A picture. |
| `pattern` | `{preset, fg, bg}` | A two-colour pattern. `preset` is the pattern in plain words (`percent5`, `darkDownwardDiagonal`, `smallCheck`; one of `PATTERN_PRESETS`, or `percent12` and `percent6`, a spreadsheet cell's 12.5% and 6.25% grey, which DrawingML writes as `pct10` and `pct5`); `fg` and `bg` are colours. |
| `group` | `true` | The fill of the group the shape is in. |
| `background` | `true` | The slide or page background behind the shape. |

```json
{"none":true}
{"color":{"theme":"accent2"}}
{"pattern":{"preset":"darkDownwardDiagonal","fg":{"theme":"accent1"},"bg":{"rgb":"#FFFFFF"}}}
```

#### 10.2.1 Gradient

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `stops` | array of `{position, color}` | `position`: fraction | required | The colours, in order along the gradient. |
| `angle` | number | degrees | 0, always written | A linear gradient's direction, clockwise from left to right. |
| `path` | `circle`, `rectangle`, `shape` | | left out: linear | A path gradient's outline. DrawingML's `rect` is `rectangle`; `GradientPath::ooxml` and `GradientPath::from_ooxml` convert at that boundary. |
| `focus` | `{left, top, right, bottom}` | fractions, each 0 when left out | all four 0.5, the centre | The insets of a path gradient's focus rectangle. |
| `scaled` | boolean | | `false` | A linear gradient's angle follows the shape's aspect ratio. |
| `tileRect` | `{left, top, right, bottom}` | fractions, each 0 when left out | left out: the shape's box | The tile rectangle's insets. A negative value grows it past that edge. |
| `rotateWithShape` | boolean | | `true` | The gradient turns with the shape. |

```json
{"gradient":{"stops":[{"position":0.0,"color":{"rgb":"#FFFFFF"}},{"position":1.0,"color":{"theme":"accent1"}}],"angle":90.0}}
{"gradient":{"stops":[...],"angle":0.0,"path":"circle","focus":{"right":1.0,"bottom":1.0},"tileRect":{"right":-0.5},"rotateWithShape":false}}
```

#### 10.2.2 Picture fill

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `media` | string | | required | The picture, by the kit's own media id. The kit's media table holds its asset reference (`KitModel` M30). |
| `crop` | `{left, top, right, bottom}` | fractions, each 0 when left out | `{}` | What is cut off each side. A negative value pads. |
| `mode` | object, tagged by `kind` | | `{"kind":"stretch"}` | How the picture fills the box (10.7). |
| `adjust` | PictureAdjust | | all defaults | Corrections and opacity (10.7). |
| `rotateWithShape` | boolean | | `true` | The picture turns with the shape. |
| `ext` | string | | left out | The picture's `a:extLst` as read (an SVG original beside the raster picture), written back unchanged. |
| `extRels` | array of KeptRel | | `[]` | The parts `ext` names (10.7). |

```json
{"picture":{"media":"7"}}
{"picture":{"media":"7","crop":{"left":0.1,"right":0.1},"mode":{"kind":"tile","scaleX":0.5,"scaleY":0.5,"flip":"both","align":"center"},"adjust":{"brightness":0.2,"contrast":-0.1,"grayscale":true,"opacity":0.5},"rotateWithShape":false,"ext":"<a:extLst/>","extRels":[{"id":"rId3","relationshipType":"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image","media":"8"}]}}
```

### 10.3 Line (`office.Stroke`)

A line is written as `KitDrawing` writes a stroke (DR7), with the pen's other members added.
Every member is optional. A member left out is inherited (from the theme style, the placeholder,
the default line).

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `none` | boolean | | `false` | No line. |
| `color` | Color | | inherited | A solid line's colour. |
| `fill` | Fill | | inherited | A line painted otherwise: a gradient, a picture, a pattern. Never `none` or a colour, which are the members above. At most one of `none`, `color` and `fill`. |
| `width` | number | points | inherited | The width. |
| `dash` | string or array | | inherited | A preset dash name, or custom `[{dash, space}, ...]` segments in multiples of the width. |
| `cap` | `flat`, `round`, `square` | | inherited | Line ends. |
| `join` | `round`, `bevel`, `miter` | | inherited | Corners. |
| `compound` | `single`, `double`, `thickThin`, `thinThick`, `triple` | | inherited | Single or several lines. |
| `head` | LineEnd | | inherited | The arrowhead at the start. |
| `tail` | LineEnd | | inherited | The arrowhead at the end. |
| `penAlign` | `center`, `inside` | | inherited | The pen is centred on the path, or inside it. |
| `miterLimit` | number | multiple of the width | inherited | The miter limit (8 is 800%). |

A preset dash name is one of `solid`, `dot`, `dash`, `longDash`, `dashDot`, `longDashDot`,
`longDashDotDot`, `shortDash`, `shortDot`, `shortDashDot`, `shortDashDotDot` (DrawingML's `lgDash`
and `sysDash` families).

A LineEnd is `{"kind": ..., "width": ..., "length": ...}`. `kind` is `none`, `triangle`, `stealth`,
`diamond`, `oval` or `arrow`. `width` and `length` are `small`, `medium` or `large`, relative to the
line; `medium` is the default and is left out.

```json
{"none":true}
{"color":{"theme":"accent1","mods":[{"kind":"shade","amount":0.5}]},"width":1.5}
{"fill":{"gradient":{"stops":[],"angle":0.0}},"width":0.75,"dash":"shortDot","cap":"round","join":"miter","compound":"double","head":{"kind":"triangle","width":"large"},"tail":{"kind":"oval","width":"small","length":"small"},"penAlign":"inside","miterLimit":8.0}
{"dash":[{"dash":4.0,"space":3.0},{"dash":1.0,"space":3.0}]}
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
| `scaleX`, `scaleY` | number | fraction | 1 | Scale, for perspective shadows. |
| `skewX`, `skewY` | number | degrees | 0 | Skew, for perspective shadows. |
| `align` | rectangle point | | left out: the format's default | The point the shadow is scaled and skewed from: `topLeft`, `top`, `topRight`, `left`, `center`, `right`, `bottomLeft`, `bottom`, `bottomRight`. |
| `rotateWithShape` | boolean | | `true` | The shadow turns with the shape. |

A Reflection (every member has a default):

| Member | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `blur` | points | 0 | The blur radius. |
| `startOpacity`, `endOpacity` | fraction | 1, 0 | The opacity where the fade starts and ends. |
| `startPosition`, `endPosition` | fraction of the height | 0, 1 | Where the fade starts and ends. |
| `distance` | points | 0 | The gap between the shape and its reflection. |
| `scaleX`, `scaleY` | fraction | 1, -1 | Scale of the mirror image (-1 is a full-height mirror image). |
| `angle`, `fadeAngle` | degrees | 90, 90 | The offset direction, and the direction the fade runs in. |
| `skewX`, `skewY` | degrees | 0 | Skew. |
| `align` | rectangle point | `bottomLeft` | The point the reflection is scaled from. |
| `rotateWithShape` | boolean | `false` | The reflection turns with the shape. |

```json
{"shadow":{"color":{"rgb":"#000000","alpha":0.4},"blur":6.0,"distance":3.0,"angle":90.0,"rotateWithShape":false},"innerShadow":{"color":{"rgb":"#000000"},"blur":2.0,"distance":0.0,"angle":0.0},"glow":{"color":{"theme":"accent1","alpha":0.6},"size":5.0},"softEdge":2.5,"reflection":{"endPosition":0.5,"distance":1.0},"bevel":"circle"}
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

A ColorScheme has `name` (left out when empty) and the twelve colours `dark1`, `light1`, `dark2`,
`light2`, `accent1` to `accent6`, `hyperlink`, `followedHyperlink`, each a Color kept as written,
with any base, opacity and transforms: `{"rgb":"#2E6FD8"}`, a system colour with the value it had
when the file was saved (`{"system":"windowText","last":"#000000"}`, written back as a system
colour), a CMYK or Lab colour. All twelve are written. A colour left out when read takes Kition's
default colour for that slot. A slot whose colour has no sRGB of its own (`{"auto":true}`, a theme
slot: a scheme colour does not refer to the scheme) is painted in the default colour for that slot.

A FontScheme has `name` (left out when empty), `major` (headings) and `minor` (body). Each is a
FontSet: the font families `latin`, `eastAsian` and `complexScript`, each left out when empty, and
`scripts`, an array of `{script, fontFamily}` (an ISO 15924 tag such as `Arab`).

A FormatScheme has `name`, `fills`, `strokes`, `effects` and `backgroundFills`, each left out when
empty. `fills`, `strokes` and `effects` hold the subtle, moderate and intense entries (style index 1 to 3);
`backgroundFills` holds the background fills (index 1001 to 1003). They are painted in the slot
`placeholder`.

```json
{"name":"Kition","colors":{"name":"Kition","dark1":{"system":"windowText","last":"#000000"},"light1":{"rgb":"#FFFFFF"},"dark2":{"rgb":"#1E2B3C"},"light2":{"rgb":"#EDEBE7"},"accent1":{"rgb":"#2E6FD8"},"accent2":{"rgb":"#F26B1D"},"accent3":{"rgb":"#2EA36F"},"accent4":{"rgb":"#8A5CD8"},"accent5":{"rgb":"#D83F6B"},"accent6":{"rgb":"#E3B21C"},"hyperlink":{"rgb":"#2E6FD8"},"followedHyperlink":{"rgb":"#7A5BA6"}},"fonts":{"name":"Kition","major":{"latin":"Inter","eastAsian":"Noto Sans SC"},"minor":{"latin":"Inter","scripts":[{"script":"Arab","fontFamily":"Noto Naskh Arabic"}]}},"format":{"fills":[{"color":{"theme":"placeholder"}}],"strokes":[{"color":{"theme":"placeholder"},"width":0.75}],"effects":[{}]}}
```

#### 10.5.2 Colour map

The colour map says which scheme colour each mapped slot stands for. It is written as the entries
that differ from the default map. The default map is `background1` to `light1`, `text1` to
`dark1`, `background2` to `light2`, `text2` to `dark2`, and every other slot (`accent1` to
`accent6`, `hyperlink`, `followedHyperlink`) to itself. A key that is not one of those twelve slots is refused.

```json
{}
{"background1":"dark1","text1":"light1","background2":"dark2","text2":"light2"}
```

#### 10.5.3 Shape style

A shape's references into its theme (`p:style`, `wps:style`, `xdr:style`).

| Member | Type | Meaning |
| --- | --- | --- |
| `strokeRef`, `fillRef`, `effectRef` | `{index, color}` | An entry of the style matrix (`index` 0 for none, 1 to 3, or 1001 to 1003 for background fills), painted with `color` as its slot `placeholder`. |
| `fontRef` | `{index, color?}` | The theme font of the shape's text (`major`, `minor` or `none`) and its colour. |

```json
{"strokeRef":{"index":2,"color":{"theme":"accent1","mods":[{"kind":"shade","amount":0.5}]}},"fillRef":{"index":1,"color":{"theme":"accent1"}},"effectRef":{"index":0,"color":{"theme":"accent1"}},"fontRef":{"index":"minor","color":{"theme":"light1"}}}
```

### 10.6 Frame and geometry

#### 10.6.1 Frame (`office.Frame`)

The frame is `kition_office_core::Xfrm`, the same type the drawing description uses. A kit keeps
its own placement (Doc's floats, Sheet's cell anchors, Slide's placeholders) beside it. A member
it does not name (DrawingML's `w`, `rot`) is refused.

| Member | Unit | Default | Meaning |
| --- | --- | --- | --- |
| `x`, `y` | points | 0 | The offset. |
| `width`, `height` | points | 0 | The size. |
| `rotation` | degrees, clockwise | 0, left out | The rotation about the centre. |
| `flipH`, `flipV` | boolean | `false`, left out | Mirrored about the centre. |

```json
{"x":0.5,"y":0.0,"width":10.0,"height":20.0,"rotation":30.0,"flipH":true,"flipV":true}
```

#### 10.6.2 Geometry (`office.Geometry`)

Written as `KitDrawing` writes geometry (DR6): a preset or custom paths, told apart by their
member.

| Form | Members | Meaning |
| --- | --- | --- |
| Preset | `preset` (a DrawingML preset shape name), `adjust` (an object of values by guide name; always written, `{}` when empty) | A preset outline. A guide not given takes the preset's default. A value is in the guide's own units, as DrawingML's `a:gd` `val` gives it. |
| Custom | `paths` (array of paths), `source` (string, left out) | Custom paths. `source` is the file's `a:custGeom`, written back while `paths` are still what it evaluates to. |

A path is `{width, height, d, filled, stroked, shade?}`: its coordinate space `width` by `height`, stretched over
the shape; SVG path data `d` (`M`, `L`, `C`, `Q`, `Z`, absolute); whether it is filled and
stroked; and how a filled path shades the shape's fill (`lighten`, `lightenLess`, `darken`,
`darkenLess`; left out for the fill as it is).

```json
{"preset":"rect","adjust":{}}
{"preset":"roundRect","adjust":{"adj":16667.0}}
{"paths":[{"width":100.0,"height":50.0,"d":"M 0 0 L 100 0 L 50 50 Z","filled":true,"stroked":true},{"width":100.0,"height":50.0,"d":"M 0 0 L 100 50","filled":true,"stroked":false,"shade":"darkenLess"}],"source":"<a:custGeom/>"}
```

### 10.7 Pictures (`office.Picture`)

A crop (`office.Crop`) is `{left, top, right, bottom}`, the fractions of the picture cut off each
side, a side at 0 left out. A negative value pads that side. No crop is `{}`. Four sides are always
named: a crop, a focus, a tile or fill rectangle, a custom dash, a duotone and a table cell are
objects, never arrays whose order a reader must know. A point (`[x, y]`, an ink point
`[x, y, pressure]`) is the one value stored as an array.

A PictureAdjust holds a picture's corrections. Every member at its default leaves the picture as
it is.

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `brightness` | number | -1 to 1 | 0 | Brightness. |
| `contrast` | number | -1 to 1 | 0 | Contrast. |
| `saturation` | number | 0 to 4 | left out | Saturation (1 keeps the colours). |
| `grayscale` | boolean | | `false` | Grey scale. |
| `biLevel` | number | 0 to 1 | left out | Black and white at this luminance threshold. |
| `duotone` | `{dark, light}`, two Colors | | left out | Recoloured between a dark and a light colour. |
| `clearColor` | Color | | left out | The colour made transparent. |
| `sharpen` | number | -1 to 1 | 0 | Soften (negative) or sharpen. |
| `opacity` | number | fraction | 1 | The picture's opacity. |

A picture's mode is tagged by `kind`:

| `kind` | Members |
| --- | --- |
| `stretch` | `fillRect` (`{left, top, right, bottom}` insets, fractions; default `{}`, the whole box) |
| `tile` | `offsetX`, `offsetY` (offset, points, default 0), `scaleX`, `scaleY` (scale, fraction, default 1), `flip` (`none`, `horizontal`, `vertical`, `both`; default `none`), `align` (rectangle point, default `topLeft`) |

A KeptRel is a relationship that kept XML names: `id` (`rId3`), `relationshipType` (the full URI),
`media` (the target, by the kit's media id) and `rels` (the target's own relationships, left out
when empty).

```json
{"brightness":0.1,"contrast":0.2,"saturation":0.0,"grayscale":true,"biLevel":0.5,"duotone":{"dark":{"theme":"text1"},"light":{"rgb":"#FFFFFF"}},"clearColor":{"rgb":"#FF00FF"},"sharpen":-0.25,"opacity":0.75}
{"kind":"stretch","fillRect":{"left":0.1,"top":0.1,"right":0.1,"bottom":0.1}}
{"kind":"tile","offsetX":2.5,"offsetY":-1.0,"flip":"vertical","align":"bottomRight"}
```

### 10.8 Text (`office.TextBody`)

The text of a shape or a text box (`a:txBody`), written as `KitDrawing` writes `text` (DR8, DR26):
`paragraphs`, `verticalAlign`, `insets`, `wrap`, `autofit`, `warp`, then the other members. Every frame
member is optional: one left out is inherited (from the placeholder, the master, the kit's
default), and `drawing.describe` gives its resolved value. A word processor's text box keeps its
story in the document's own paragraphs and uses the frame members only.

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `paragraphs` | array of Paragraph | | `[]`, always written | The paragraphs. |
| `verticalAlign` | `top`, `center`, `bottom`, `justify`, `distributed` | | inherited | Where the text sits up and down. |
| `insets` | `office.Sides`: an object of the sides set (`left`, `top`, `right`, `bottom`) | points | inherited | The margins inside the box. |
| `wrap` | boolean | | inherited | Lines wrap at the box's width. |
| `autofit` | Autofit (below) | | inherited | How the text and its box fit each other. |
| `warp` | `{preset, adjust}` | `adjust`: guide values | none | A preset text warp (DR26). |
| `horizontalCenter` | boolean | | inherited | The text block is centred left to right. |
| `textDirection` | `horizontal`, `vertical`, `vertical270`, `stacked`, `stackedRightToLeft`, `eastAsianVertical`, `mongolianVertical` | | inherited | The way lines run. |
| `rotation` | number | degrees | inherited | Turns the text in its box. |
| `upright` | boolean | | inherited | The text stays upright when the shape turns. |
| `columns`, `columnSpacing`, `rightToLeftColumns` | integer, number, boolean | `columnSpacing`: points | inherited | Columns of text. |
| `listStyle` | ListStyle | | empty | The body's paragraph and run defaults by level. |
| `rawScene3d`, `rawText3d` | string | | none | 3-D text as read (`a:scene3d`; `a:sp3d` or `a:flatTx`), each inherited whole and written back unchanged. |

An Autofit (`office.TextBody.Autofit`) is told apart by `kind` (DR8): `none` (neither changes),
`resize` (the box grows or shrinks to its text), or `shrink` (the text shrinks to the box), whose
members are what the last layout found:

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `fontScale` | number, 0.01 to 1 | ratio | 1 | The font sizes' scale. |
| `lineSpacingReduction` | number, 0 to 1 | ratio | 0 | How much the line spacing is reduced. |

A member of another kind is refused. In DrawingML the kinds are `a:noAutofit`, `a:spAutoFit` and
`a:normAutofit` (`fontScale`, `lnSpcReduction` in thousandths of a percent);
`Autofit::ooxml` and `Autofit::from_ooxml` convert at that boundary.

A Paragraph (`office.Paragraph`) has its properties as its own members, then `level` (0 to 8,
default 0), `runs` (always written) and `endMarks` (the run properties of its end mark, what an
empty paragraph types with). Its properties, each inherited when left out:

| Member | Type | Unit | Meaning |
| --- | --- | --- | --- |
| `align` | `auto`, `left`, `center`, `right`, `justify` | | Alignment; `auto` follows the paragraph's direction. DR8 describes it, `alignLast` and `justifyBy` as stored. |
| `alignLast` | `left`, `center`, `right`, `justify` | | A justified paragraph's last line (CSS `text-align-last`); left out: as the direction starts. |
| `justifyBy` | `space` (default), `character`, `kashida` | | How a justified paragraph's lines are spread (CSS `text-justify`): wider spaces between words, every character spaced alike, or Arabic letters lengthened. |
| `indentLeft`, `indentRight`, `indentFirstLine` | number | points | The paragraph's indents from the left and the right, and the first line's indent from `indentLeft` (negative: hanging). |
| `lineSpacing` | a number, `{"points": n}` or `{"atLeast": n}` | lines (1.25; 1 is single), points for an exact size, or points for a least size (the line is higher when its text needs it) | Line spacing. |
| `spaceBefore`, `spaceAfter` | a number, `{"points": n}` or `{"auto": true}` | lines, points for an exact size, or the application's automatic space | Space before and after the paragraph. DrawingML has no automatic space and writes it as none. |
| `bullet` | tagged by `kind`: `none`, `character` (`character`), `numbered` (`scheme`, a numbering style in plain words such as `arabicPeriod`, `upperRomanPeriod`, `lowerLetterParenRight`, one of `NUMBERING_STYLES`; `startAt`, default 1), `picture` (`media`) | | The bullet. |
| `bulletFontFamily`, `bulletColor`, `bulletSize` | string, Color, number | `bulletSize`: fraction of the text's font size | Left out: the text's. |
| `tabs` | array of `{position, align}` (`left` default, `center`, `right`, `decimal`) | `position`: points | Tab stops; `[]` clears inherited ones. |
| `defaultTab` | number | points | The distance between default stops. |
| `rightToLeft` | boolean | | The paragraph runs right to left. |
| `characterAlign` | `auto`, `top`, `center`, `baseline`, `bottom` | | How characters of different sizes line up on a line. |
| `eastAsianLineBreak`, `latinLineBreak`, `hangingPunctuation` | boolean | | Line breaking rules. |

`align`, `alignLast` and `justifyBy` are one setting: a paragraph that leaves `align` out inherits all
three, and one that sets `align` inherits neither of the others. DrawingML has one word for them,
`algn`: `dist` is `{"align": "justify", "alignLast": "justify", "justifyBy": "character"}`, `justLow`
is `{"align": "justify", "justifyBy": "kashida"}`, and `auto` is written `r` in a right-to-left
paragraph and `l` otherwise; `drawingml::paragraph_align_ooxml` and `paragraph_align_from_ooxml`
convert at that boundary.

A Run has `text` (always written), `kind` (left out for text; `break`, a line break with empty
`text`; `field` with `field`, its type in words such as `slideNumber` or `dateTime`, and its last value as
`text`; `math` with `math`, an `office.Math`, and its linear form as `text`) and its properties as
its own members (`office.Run.Marks`), each inherited when left out. A `dateTime` field's `format`
is a Unicode date pattern (`"MMMM d, yyyy"`, `"M/d/yyyy h:mm a"`); left out, the short date of
the run's `language`. DrawingML names the slide number `slidenum` and its date fields `datetime1`
to `datetime13`, whose patterns depend on the language: `drawingml::field_from_ooxml` reads a code
by the run's `language` (Chinese
for `zh`, US English for every other language) and `drawingml::field_ooxml` writes the code whose
pattern is `format`, or the nearest code when the language has none with that pattern (the field
still updates in the file, but its pattern may change, since DrawingML stores no pattern of its
own). A code is not a field type here: `"field": "datetime4"` and `"field": "slidenum"` are refused.

The run properties:

| Member | Type | Unit | Meaning |
| --- | --- | --- | --- |
| `fontFamily`, `fontFamilyEastAsian`, `fontFamilyComplexScript`, `fontFamilySymbol` | string | | The Latin, East Asian, complex script and symbol font families. |
| `themeFont`, `themeFontEastAsian`, `themeFontComplexScript` | `major`, `minor`; or another script's: `majorLatin`, `minorLatin`, `majorEastAsian`, `minorEastAsian`, `majorComplexScript`, `minorComplexScript` | | The theme's heading or body font for Latin, East Asian and complex script text, in place of the font family of that script (not both). Text of one script may be set in another script's theme font (`themeFontComplexScript: minorEastAsian`, DrawingML's `<a:cs typeface="+mn-ea"/>`); a member's own script is only `major` or `minor` (`themeFontEastAsian` is never `minorEastAsian`). DrawingML writes them `+mj-lt`, `+mn-ea`…, and a kit holds them in memory as those codes in the font family; the stored form never does. |
| `fontSize` | number | points (on the 1/100 point grid) | The font size. |
| `bold`, `italic` | boolean | | |
| `underline` | `none`, `single`, `words`, `double`, `thick`, `dotted`, `dottedThick`, `dashed`, `dashedThick`, `longDashed`, `longDashedThick`, `dotDash`, `dotDashThick`, `dotDotDash`, `dotDotDashThick`, `wavy`, `wavyThick`, `wavyDouble` | | The underline, one word (`none` overrides an inherited one; `words`: the words, not the spaces). |
| `underlineColor` | Color | | |
| `strikethrough` | `none`, `single`, `double` | | |
| `baseline` | number | fraction of the font size | 0.3 superscript, -0.25 subscript. |
| `caps` | `none`, `small`, `all` | | |
| `spacing`, `kerningFrom` | number | points | Space between characters; kerning from this font size up. |
| `color` | Color | | The glyphs in one colour. |
| `fill` | Fill | | The glyphs painted otherwise (a gradient, a picture, a pattern, none); never one colour. At most one of `color` and `fill`. |
| `stroke` | Line | | The glyphs' outline (DR28). |
| `highlight` | Color | | |
| `link` | Hyperlink | | |
| `language` | BCP 47 tag | | The language. |
| `effects` | Effects | | The glyphs' effects; `{}` clears inherited ones. |
| `proofing` | boolean | | Spelling and grammar are checked; `false`: not proofed. |

A file's proofing state and input language (DrawingML's `dirty`, `smtClean`, `altLang`) and a
body's `compatLnSpc` are not stored members: a kit's codec keeps them for itself, if at all.

A Hyperlink (`office.Hyperlink`) is its action, tagged by `kind`, with `tooltip` (left out when
empty) and `highlightClick` (default `false`): `url` (`url`), `slide` (`slide`, the kit's object
id), `page` (`page`, a page of this document by the kit's object id), `place` (`sheet`, a sheet of
this workbook by the kit's object id, and `range`, cells of it such as `B2:C5`, left out for the
sheet itself), `nextSlide`, `previousSlide`, `firstSlide`, `lastSlide`, `endShow`, `lastViewed`,
`customShow` (`name`), `program` (`path`), `playMedia`.

A ListStyle has `levels`, an object of the levels set by their number `"1"` to `"9"`, each
`{paragraph, marks}` (paragraph and run properties, each left out when empty), and `defaultLevel`
(`a:defPPr`).

```json
{"paragraphs":[{"align":"left","indentLeft":18.0,"indentFirstLine":-18.0,"lineSpacing":1.2,"spaceAfter":{"points":6.0},"bullet":{"kind":"character","character":"•"},"runs":[{"text":"Revenue ","fontSize":18.0,"bold":true,"color":{"theme":"accent1"}},{"text":"up 12%","fontSize":18.0,"italic":true,"underline":"double","fill":{"gradient":{"stops":[{"position":0.0,"color":{"rgb":"#FFFFFF"}},{"position":1.0,"color":{"theme":"accent1"}}],"angle":90.0}}}],"endMarks":{"fontSize":18.0}},{"align":"center","level":1,"runs":[{"text":"3","kind":"field","field":"slideNumber"},{"text":"","kind":"break"},{"text":"Q3","link":{"kind":"url","url":"https://kition.ai","tooltip":"Kition"},"language":"en-US"}]}],"verticalAlign":"center","insets":{"left":7.2,"right":7.2},"wrap":true,"autofit":{"kind":"shrink","fontScale":0.9,"lineSpacingReduction":0.1},"warp":{"preset":"textArchUp","adjust":{"adj":10800000.0}},"textDirection":"eastAsianVertical","columns":2,"columnSpacing":9.0}
```

#### 10.8.1 Run marks

A kit that keeps a paragraph's characters as KDM rich text (`KitModel` M4c) stores each run
property as a mark under the member's name, with the member's value as written above
(`kition_office_core::stored::RUN_MARKS`, `RunProps::to_marks`, `RunProps::from_marks`). A link
does not grow (`expand: none`); every other mark grows after. The marks marked shared are the ones
doc, sheet and slide all declare for their text, with these names and values. `RunMark::definition`
gives a mark's definition for a schema (`KitModel` M4c, M31): `expand`, and `type` for a shared
type, `unit` for a number and `values` for a word (`"fontSize": {"expand": "after", "unit": "pt"}`).

| Mark | Value | Shared |
| --- | --- | --- |
| `fontFamily`, `fontFamilyEastAsian`, `fontFamilyComplexScript` | string | yes |
| `themeFont`, `themeFontEastAsian`, `themeFontComplexScript` | `major`, `minor`, or another script's (`minorEastAsian`…) | yes |
| `fontFamilySymbol` | string | |
| `fontSize` | number, points | yes |
| `bold`, `italic` | boolean | yes |
| `underline` | word (above) | yes |
| `underlineColor` | `kdm.Color` | |
| `strikethrough` | `none`, `single`, `double` | yes |
| `baseline` | number, fraction | yes |
| `caps` | `none`, `small`, `all` | |
| `spacing`, `kerningFrom` | number, points | |
| `color`, `highlight` | `kdm.Color` | yes |
| `fill` | `office.Fill` | |
| `stroke` | `office.Stroke` | |
| `link` | `office.Hyperlink` (`expand: none`) | yes |
| `language` | string | yes |
| `effects` | `office.Effects` | |
| `proofing` | boolean | |

### 10.9 Chart (`office.Chart`)

A chart, written as `drawing.describe` writes it (section 6) with the members a chart part holds
added. Its data are inline (a slide's or a page's chart: `categories` and each series' `values`)
or references into a workbook (a spreadsheet's chart: `{"ref": "<formula>"}` for a series'
`name`, `values`, `categories`, `xValues` and `sizes`); a reader of either kit's file reads the
same type. `drawing.describe` gives a chart whose data are references with the values they hold.

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `kind` | a DR15 type, or `{"other": element}` | | `column`, always written | The chart's type. |
| `grouping` | `clustered`, `stacked`, `percentStacked` | | `clustered`, left out | How a column, bar, line or area chart's series stand (DrawingML's `standard` is `clustered`). |
| `title` | string | | none | The title's text. |
| `categories` | array of strings | | `[]`, always written | The categories of a chart with inline data. |
| `series` | array of Series | | `[]`, always written | The series, in order. |
| `legend` | `top`, `bottom`, `left`, `right`, `topRight` | | none: no legend | Where the legend is. |
| `labels` | DataLabels | | empty | The chart's data labels: whether they show the value, where they sit (`bestFit`, `bottom`, `center`, `insideBase`, `insideEnd`, `left`, `outsideEnd`, `right`, `top`), and their look. |
| `titleFormat`, `legendFormat` | ElementFormat | | empty | The title's and the legend's text and box. |
| `legendDeleted` | array of integers | | `[]` | Legend entries deleted, by index. |
| `axes` | array of Axis | | `[]` | Every axis, in full; left out: the type's automatic axes. The main axes are the first category or date axis (or a scatter chart's first horizontal value axis) and the first other value axis (`Chart::main_axes`, `category_axis`, `value_axis`). |
| `style`, `palette` | integer, string | | none | The chart style (1 to 48) and colour palette (`colorful1`). |
| `varyColors` | boolean | | `false` | Each point of a one-series chart takes its own colour. |
| `gapWidth`, `overlap`, `holeSize` | number | fraction | the type's | Bar gaps and overlap (of a bar's width); a doughnut's hole. |
| `firstSliceAngle` | number | degrees | 0 | Where a pie starts. |
| `bubbleScale` | number | fraction | none | |
| `scatterStyle`, `radarStyle` | `marker`, `lineMarker`, `line`, `smooth`, `smoothMarker`, `none`; `standard`, `marker`, `filled` | | none | |
| `ofPie`, `secondPieSize`, `splitType`, `splitPosition` | `pie` or `bar`, fraction, `auto`, `custom`, `percent`, `position`, `value`, number | | none | A pie of a pie or a bar of a pie. |
| `blanksAs` | `gap`, `span`, `zero` | | none | How missing points are drawn. |
| `threeD`, `view3D` | boolean, `{rotationX, rotationY, depth?}` | degrees, `depth` fraction | `false`, none | Drawn in 3-D, and its view. |
| `categoryFormat` | string | | none | The number format of numeric categories. |
| `text` | ChartText | | empty | Every text's defaults. |
| `chartArea`, `plotArea` | `{fill?, stroke?, effects?, layout?}` | | empty | The areas' look; the plot area's layout. |
| `roundedCorners` | boolean | | `false` | |
| `colorScheme` | ColorScheme (10.5.1) | | none | The colours a theme override gives the chart. |
| `dropLines`, `highLowLines`, `seriesLines` | Line | | none | |
| `upDownBars` | `{gapWidth?, up?, down?, upStroke?, downStroke?}` | `gapWidth` fraction | none | A stock chart's up and down bars. |
| `dataTable` | `{horizontal, vertical, border, keys, stroke?, text?}` | | none | A data table under the plot area: its inner and outer borders, legend keys, pen and text. |
| `source`, `byRows` | `{"ref"}`, boolean | | none, `false` | The range a chart made from cells came from, and whether its series are its rows. |
| `kept` | `{xml?, rels?}` | | empty | The chart part as read and the parts it names (style and colour parts, an embedded workbook, as KeptRels), written back only while the part still reads as the chart. An editor or an agent never reads it. |

A scatter, radar and bubble chart's style, a pie of a pie's split and how missing points are drawn
are words from the lists above, refused otherwise; `chart::trendline_ooxml`,
`chart::error_bars_ooxml` and `stored::split_type_ooxml` give DrawingML's codes, and
`chart::error_amount_ooxml` and `chart::error_amount_from_ooxml` convert an error amount.

A Series, with DR15 and DR16a to DR16c's members first:

| Member | Type | Default | Meaning |
| --- | --- | --- | --- |
| `name` | string or `{"ref"}` | `""`, always written | |
| `values` | array of numbers and `null`, or `{"ref"}` | `[]`, always written | One value per category; `null` a missing point. |
| `categories` | `{"ref"}` | none | A reference to the series' categories. |
| `xValues`, `sizes` | as `values` | none | A scatter or bubble series' X values; a bubble series' sizes. |
| `color` | Color | none | Painted in one colour. |
| `fill` | Fill | none | Painted otherwise; never one colour. |
| `kind` | a DR15 type | none | Its own type in a combination. |
| `grouping` | as the chart's | none: clustered | Its own type's grouping; only with `kind`. |
| `lineWidth` | number, points | none | Its line's or outline's width. |
| `stroke` | Line without `width` | none | The rest of its pen. |
| `marker` | `chart::MARKERS` name | none | The marker symbol. |
| `markerSize`, `markerFill`, `markerStroke`, `markerEffects` | points, Fill, Line, Effects | none | The marker's look. |
| `smooth` | boolean | `false` | |
| `trendline` | Trendline | none | `{kind, order?, period?, forward?, backward?}` (DR16b), with `intercept`, `name` and `stroke`. |
| `moreTrendlines` | array of Trendline | `[]` | Trendlines after the first. |
| `errorBars`, `xErrorBars` | ErrorBars | none | Along the values; along X. `{kind, value?}` (DR16b, `kind` also `custom`), with `direction` (`both` default, `plus`, `minus`), `noEndCap`, `stroke`, and `plus`, `minus` (as `values`) for `cust`. |
| `moreErrorBars`, `moreXErrorBars` | array of ErrorBars | `[]` | The sets after the first along the values and along X (a part may give several `c:errBars` in one direction), in the part's order; empty while `errorBars` or `xErrorBars` is none. Not described; their `cust` references resolve like the others. |
| `secondary` | boolean | `false` | On the secondary value axis. |
| `axes` | array of axis ids | `[]` | The axes it is plotted against. |
| `index` | integer | none | Its place in the automatic colour sequence (`c:idx`). |
| `effects` | Effects | empty | |
| `labels` | DataLabels | none | Its data labels. |
| `points` | array of DataPoint | `[]` | Points with their own look: `{index, fill?, stroke?, effects?, marker?, markerSize?, markerFill?, markerStroke?, markerEffects?, explosion?, invertIfNegative?}`. |
| `explosion` | number, fraction of the radius | 0 | Pie slices pulled out. |
| `invertIfNegative` | boolean | `false` | |
| `numberFormat` | string | none | The values' number format. |
| `totals` | array of point indexes | `[]` | A waterfall's total points. |

DataLabels are `value` (boolean), `position` (a word of `labels` above) and a LabelFormat's members.
A LabelFormat has `category`, `series`, `percent`, `bubbleSize`, `legendKey` (booleans: what the
labels show), `numberFormat`, `separator`, `text` (ChartText), `fill`, `stroke`, `layout`, `deleted`
(point indexes) and `points` (each `{index, ...DataLabels}`). A ChartText is run properties
(10.8) with `rotation` (degrees) and `textDirection` (10.8's words; left out: horizontal). An ElementFormat is `{text, fill, stroke, effects,
layout, overlay}`. A ManualLayout is `{inner, x, y, width, height, xEdge, yEdge}`, fractions of
the chart's size.

An Axis has `id`, `kind` (`category`, `value`, `date`, `series`) and `position` (`bottom`,
`left`, `right`, `top`), always written, then `hidden`, `reversed`, `min`, `max`, `major`,
`minor`, `logBase`, `numberFormat`, `majorTick` and `minorTick` (`none`, `in`, `out`, `cross`),
`labelPosition` (`nextTo`, `low`, `high`, `none`), `stroke`, `majorGridlines`, `minorGridlines`,
`text`, `title`, `titleFormat`, `crossAxis` (the id it crosses), `crosses` (`autoZero`, `min`,
`max`), `crossesAt`, `crossBetween` (`between`, `midCategory`), `labelSkip` and `labelOffset`
(fraction).

```json
{"kind":"column","title":"Sales","categories":["Q1","Q2","Q3"],"series":[{"name":"East","values":[10.0,null,30.0],"color":{"theme":"accent1"},"lineWidth":1.5,"labels":{"value":true,"position":"outsideEnd"},"points":[{"index":2,"fill":{"color":{"rgb":"#C00000"}}}]}],"legend":"bottom","axes":[{"id":1,"kind":"category","position":"bottom","title":"Quarter"},{"id":2,"kind":"value","position":"left","min":0.0,"max":40.0,"majorGridlines":{},"title":"USD"}],"style":2,"gapWidth":2.19,"overlap":-0.27}
{"kind":"line","title":"Revenue","categories":[],"series":[{"name":{"ref":"Sheet1!$B$1"},"values":{"ref":"Sheet1!$B$2:$B$5"},"categories":{"ref":"Sheet1!$A$2:$A$5"},"marker":"circle","smooth":true,"trendline":{"kind":"linear","forward":1.0}},{"name":{"ref":"Sheet1!$C$1"},"values":{"ref":"Sheet1!$C$2:$C$5"},"categories":{"ref":"Sheet1!$A$2:$A$5"},"kind":"column","secondary":true}],"legend":"right","axes":[{"id":1,"kind":"category","position":"bottom"},{"id":2,"kind":"value","position":"left","majorGridlines":{}}],"source":{"ref":"Sheet1!$A$1:$C$5"}}
```
