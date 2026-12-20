---
layer: reference
summary: The stored types Kition Doc, Sheet and Slide share in kition-office-core: their N rules, the grid, descriptions, text marks and what stays a kit's own.
read-when: You add or change an office stored type (fill, line, chart, theme, text body) in kition-office-core or in the doc, sheet or slide kit.
rules: N1-N3
deeper: sets/drawing.md#10-stored-members-15, shared-types.md
---

# Office stored types

Kition Doc, Kition Sheet and Kition Slide store some values the same way: colours, fills, lines,
effects, themes, frames, geometry, pictures, the text of shapes, charts and document properties,
inside their `content.json`
([`KitModel`, "Content encoding"](sets/model.md#content-encoding)). The types are in
`kition-office-core` (`kition_office_core::stored`). The asset reference and the colour, which every
kit uses, are in `kition-kdm` (`kition_kdm::asset`, `kition_kdm::color`: `Color`, `ColorBase`,
`ColorMod`, `SchemeSlot`, `Rgb`).

The format of each value (its members, units, defaults and examples) is in one place,
[`KitDrawing`, section 10 "Stored members"](sets/drawing.md#10-stored-members-15); the asset
reference is [`KitModel` M30](sets/model.md#schema) and the document properties are
[`KitCommon` CM-P1](sets/common.md). This page is what a kit's code calls: the rules the types
follow, the grid values lie on, and the conversions to the description commands take. The tests in
`crates/kition-office-core/src/stored/tests.rs`, `text_tests.rs`, `chart_tests.rs` and
`crates/kition-kdm/src/asset.rs` hold one exact JSON string per type; they are the specification.

## 1. Rules

The drawing description of [`KitDrawing`](sets/drawing.md) comes first. Wherever that set names a
member (a colour, a fill, a stroke, effects, geometry, a frame), the stored type uses the same
name, value shape and unit, so a value `drawing.describe` gives reads as the stored type and is
written back unchanged. The stored types add members and kinds the set does not have (preset and
system colours, picture and pattern fills, line ends, the inner shadow, the reflection, themes).
What the set does not name follows three rules, which are `KitModel` M28 and M29:

| Rule | What it says |
| --- | --- |
| N1 | Keys are lower camel case. A value of a unit enum is a plain word in lower camel case (`"shortDot"`, never DrawingML's `"sysDot"`). An enum that carries data is an object tagged by `kind` (`{"kind":"tile",...}`). |
| N2 | A member that is not set is left out. No member is ever `null`. A member equal to the default given in its table is left out too, so one state has one encoding. Reading, a member left out takes its default. |
| N3 | Lengths are points. Angles are degrees, clockwise. Ratios are fractions, 1 being 100% (opacity, gradient stop positions, crops, colour transform amounts). The file has no EMU, no 1/60,000 degree and no 1/1,000 percent. |

`KitDrawing` departs from N1 to N3 in three places, which the stored types keep: a fill and a
geometry are told apart by their member (`{"color":...}`, `{"preset":...}`), not by `kind`; a
geometry's `adjust` is written when it is empty; and a shadow's `blur`, `distance` and `angle` are
written when they are 0. A colour transform's amount follows N3 (`KitDrawing` DR-S2): a fraction,
degrees for `hue` and `hueOff`.

### 1.0 DrawingML words

A stored word is a plain word; DrawingML's spelling is converted where an Office file is read and
written, both ways. Each stored enum that has a DrawingML word gives it with `ooxml()` and reads
it with `from_ooxml(&str)`: `DashPreset` (`shortDot` is `sysDot`), `LineEndSize` (`small` is `sm`),
`PenAlign`, `LineCap`, `Compound`, `RectAlign` (`topLeft` is `tl`), `TileFlip` (`both` is `xy`),
`LabelPos` (`outsideEnd` is `outEnd`), `VerticalAlign` (a body's `anchor`: `center` is `ctr`),
`Align`, `FontAlign`, `TextDirection`, `Underline` (`double` is `dbl`) and `Strikethrough`.
`kition_office_core::drawingml` converts the colour words `kition_kdm::color` cannot know:
`scheme_slot_ooxml` and `scheme_slot_from_ooxml` (`dark1` is `dk1`, `placeholder` is `phClr`),
`preset_color_ooxml` and `preset_color_from_ooxml` (`lightGray` is `ltGray`). Its tests hold every
pair, and so does the conversion of pattern presets and numbering styles (`pattern_preset_ooxml`,
`numbering_style_ooxml` and their `from_ooxml`: `percent50` is `pct50`, `upperRomanPeriod` is
`romanUcPeriod`). Preset shape names, preset text warps, bevel names and colour transform names
keep DrawingML's names.

### 1.1 The grid

An Office file holds lengths in whole EMU (12,700 per point), angles in 1/60,000 degree, and
fractions in 1/100,000. A kit puts a value on that grid before it stores it, so the value it holds
is the value the Office file reads back. `kition_office_core::stored::quant` does this:

| Function | Value | Grid |
| --- | --- | --- |
| `length(pt)` | A length, points | Whole EMU, within `ST_Coordinate` |
| `extent(pt)` | A size or width, never negative | Whole EMU |
| `angle(deg)` | A direction | 1/60,000 degree, in 0 to 360 |
| `angle_offset(deg)` | A signed angle (hue offset, skew) | 1/60,000 degree |
| `fraction(v)` | A ratio | 1/100,000 |

The `*_units` functions return the whole number an Office file writes. `Color::with_alpha` puts an
opacity on the grid. `ColorMod::parse(name, amount)` makes a transform from a stored amount (a
fraction, or degrees) and refuses one outside its range; `ColorMod::from_units(name, val)` makes
one from the `val` an Office file writes, clamped to the range; `units()` and `amount()` answer
the two forms.

### 1.2 The description

`kition_office_core::model` is the description that commands take. Its JSON does not change.
`TryFrom` converts between it and the stored types:

| Stored | Described | Lost when described |
| --- | --- | --- |
| `Color` (`kition_kdm::color`) | `model::Color` | A preset colour becomes its RGB value; an unknown preset name fails. A system colour becomes its `last` value, a floating-point (`rgbFloat`) colour the nearest 8-bit one (clamped to 0 to 1, then rounded), a spot colour its `fallback`. An automatic, CMYK, Lab, index or by-layer colour fails; a line in it is described without `color`. |
| `Fill` | `model::Fill` | A picture, pattern, group or background fill becomes `Other("<kind>")`. |
| `Gradient` | `model::Gradient` | The focus, `scaled`, the tile rectangle and `rotateWithShape`. |
| `Line` | `model::Stroke` | Everything but `none`, a solid colour, the width and a preset dash. |
| `Effects`, `Shadow`, `Glow` | `model::Effects`, `model::Shadow`, `model::Glow` | The inner shadow, soft edges, reflection, bevel, and a shadow's scale, skew, alignment and rotation. |
| `Geom` | `model::Geometry` | A custom path's shading and the kept `a:custGeom`. |
| `TextBody` | `model::TextBody` | A frame member not set takes DrawingML's default (top, 7.2 and 3.6 point insets, wrapped, no autofit); a justified or distributed vertical alignment is `top`; a paragraph keeps its `align`, `alignLast` and `justifyBy` as stored (`model::Align`, `AlignLast` and `JustifyBy` are the stored types). A run keeps its text (a break as `U+000B`), Latin font family, font size, bold, italic, underline, and its colour when its paint is one colour other than the automatic one. Everything else. |
| `Chart` | `chart::ChartSpec` | A series' colour when its paint is not one colour (or is the automatic one); trendlines after the first; error bars that are custom, one-sided or along X, and every set after the first; axes other than the two main ones; every member the description does not name. A chart whose data are references fails: describe `Chart::resolved(&mut cells)`, which reads the references through the kit's `Cells`. A scatter chart without categories is described with its first series' X values. |

A description converts to a stored value without loss. Both hold the same transforms
(`ColorMod`); the description reads an `alpha` transform a command gives into its `alpha`. A conversion fails (`ConvertError`) when the
description names something the stored form has no word for, such as an unknown theme slot.

### 1.3 Text marks

A kit that keeps a paragraph's characters as KDM rich text stores its runs' properties as marks:
`RunProps::to_marks` gives a run's marks (each member written is one mark, under its name, with
its stored value), `RunProps::from_marks` reads them back (marks that are not run properties, a
kit's own, are ignored; a run property's mark that does not read fails, naming it), and
`RUN_MARKS` lists each mark with its value (`MarkValue`), how it grows (`Expand`) and whether doc,
sheet and slide all declare it (`shared`); `RunMark::definition` is its entry in a schema's
`marks` (`expand`, and `type`, `unit` or `values`), and `RunMark::complete_definition` adds the
`kind` of a boolean or string mark, so a schema built from it describes every mark (`KitModel`
M31). The table is [`KitDrawing` 10.8.1](sets/drawing.md#1081-run-marks).

### 1.5 Definitions

`stored::shared_type_definitions()` gives every `office.*` type and its parts in the description
language of `KitModel` M31; `cargo run -p kition-office-core --example shared-types` writes them,
with the KDM's own (`kdm.AssetRef`, `kdm.Color`, `kdm.CommentAnchor`, `kdm.Link`, `kdm.Tick`), to `schemas/shared-types.json`, which `node tools/format-page.mjs
--shared-types` renders as the [shared types page](shared-types.md). The types' serde stays the
authority: the tests check every exact JSON example of the stored types against its definition
(`stored::definition_tests`), and every value a type refuses against its definition where the
language can state the rule. The refusals it cannot state are listed in
`rules_the_definitions_do_not_state`: a font family beside a theme font of the same script, a
font family written as a theme font's code (`+mj-lt`), a text body's `insets` object with no side set, a space before a paragraph as `{atLeast}`, and a
`hue` transform of exactly 360.

### 1.4 What stays the kit's own

The kits' own readers and writers of DrawingML text bodies and chart parts stay in the kits until
the shared DrawingML readers (fills, lines, effects) exist; `chart::codec` remains the shared
reader and patcher of a chart part. A kit keeps beside a stored text body or chart what only it
needs (a slide's saved autofit result, a spreadsheet's anchor and chart id); such a member is the
kit's own (`KitDrawing` section 10).
