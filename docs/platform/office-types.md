# Office stored types

Kition Doc, Kition Sheet and Kition Slide store some values the same way: colours, fills, lines,
effects, themes, frames, geometry, pictures and document properties. This page is the format of
those values. The types are in `kition-office-core` (`kition_office_core::stored`). The asset
reference, which every kit uses, is in `kition-kdm` (`kition_kdm::asset`).

Each kit stores these values inside its `content.json` (data model, [section 7.4](data-model.md#74-the-content-encoding)).
The examples below show the JSON in the order the types write it. In a file, the KDM sorts the keys
(C4) and writes whole numbers as integers (C6): `90.0` is `90` there.

The tests in `crates/kition-office-core/src/stored/tests.rs` and `crates/kition-kdm/src/asset.rs`
hold one exact JSON string per type, and check that every value `drawing.describe` gives reads as
the stored type and is written back unchanged. They are the specification; this page describes
them.

## 1. Rules

The drawing description of [`KitDrawing`](sets/drawing.md) comes first. Wherever that set names a
member (a colour, a fill, a stroke, effects, geometry, a frame), the stored type uses the same
name, value shape and unit, so a value `drawing.describe` gives reads as the stored type and is
written back unchanged. The stored types add members and kinds the set does not have (preset and
system colours, picture and pattern fills, line ends, the inner shadow, the reflection, themes).
What the set does not name follows three rules:

| Rule | What it says |
| --- | --- |
| N1 | Keys are lower camel case. A value of a unit enum is a lower camel case string (`"sysDot"`). An enum that carries data is an object tagged by `kind` (`{"kind":"tile",...}`). |
| N2 | A member that is not set is left out. No member is ever `null`. A member equal to the default given in its table is left out too, so one state has one encoding. Reading, a member left out takes its default. |
| N3 | Lengths are points. Angles are degrees, clockwise. Ratios are fractions, 1 being 100% (opacity, gradient stop positions, crops, colour transform amounts). The file has no EMU, no 1/60,000 degree and no 1/1,000 percent. |

`KitDrawing` departs from N1 to N3 in three places, which the stored types keep: a fill and a
geometry are told apart by their member (`{"color":...}`, `{"preset":...}`), not by `kind`; a
geometry's `adjust` is written when it is empty; and a shadow's `blur`, `distance` and `angle` are
written when they are 0. A colour transform's amount follows N3 (`KitDrawing` DR-S2): a fraction,
degrees for `hue` and `hueOff`.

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
| `Color` | `model::Color` | A preset colour becomes its RGB value; an unknown preset name fails. A system colour becomes its `last` value. |
| `Fill` | `model::Fill` | A picture, pattern, group or background fill becomes `Other("<kind>")`. |
| `Gradient` | `model::Gradient` | The focus, `scaled`, the tile rectangle and `rotateWithShape`. |
| `Line` | `model::Stroke` | Everything but `none`, a solid colour, the width and a preset dash. |
| `Effects`, `Shadow`, `Glow` | `model::Effects`, `model::Shadow`, `model::Glow` | The inner shadow, soft edges, reflection, bevel, and a shadow's scale, skew, alignment and rotation. |
| `Geom` | `model::Geometry` | A custom path's shading and the kept `a:custGeom`. |

A description converts to a stored value without loss. Both hold the same transforms
(`ColorMod`); the description reads an `alpha` transform a command gives into its `alpha`. A conversion fails (`ConvertError`) when the
description names something the stored form has no word for, such as an unknown theme slot.

## 2. Color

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

## 3. Fill

A fill is an object with one member, the fill's kind (`KitDrawing` DR7, DR23).

| Member | Value | Meaning |
| --- | --- | --- |
| `none` | `true` | Not filled. |
| `color` | Color | One colour. |
| `gradient` | Gradient (3.1) | A gradient. |
| `picture` | PictureFill (3.2) | A picture. |
| `pattern` | `{preset, fg, bg}` | A two-colour pattern. `preset` is a DrawingML pattern name (`pct5`, `dkDnDiag`); `fg` and `bg` are colours. |
| `group` | `true` | The fill of the group the shape is in. |
| `background` | `true` | The slide or page background behind the shape. |

```json
{"none":true}
{"color":{"theme":"accent2"}}
{"pattern":{"preset":"dkDnDiag","fg":{"theme":"accent1"},"bg":{"rgb":"#FFFFFF"}}}
```

### 3.1 Gradient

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

### 3.2 Picture fill

| Member | Type | Unit | Default | Meaning |
| --- | --- | --- | --- | --- |
| `media` | string | | required | The picture, by the kit's own media id. The kit's media table holds its asset reference (section 9). |
| `crop` | `[l, t, r, b]` | fractions | `[0,0,0,0]` | What is cut off each side. A negative value pads. |
| `mode` | object, tagged by `kind` | | `{"kind":"stretch"}` | How the picture fills the box (section 8). |
| `adjust` | PictureAdjust | | all defaults | Corrections and opacity (section 8). |
| `rotateWithShape` | boolean | | `true` | The picture turns with the shape. |
| `ext` | string | | left out | The picture's `a:extLst` as read (an SVG original beside the raster picture), written back unchanged. |
| `extRels` | array of KeptRel | | `[]` | The parts `ext` names (section 8). |

```json
{"picture":{"media":"7"}}
{"picture":{"media":"7","crop":[0.1,0.0,0.1,0.0],"mode":{"kind":"tile","sx":0.5,"sy":0.5,"flip":"xy","align":"ctr"},"adjust":{"brightness":0.2,"contrast":-0.1,"grayscale":true,"alpha":0.5},"rotateWithShape":false,"ext":"<a:extLst/>","extRels":[{"id":"rId3","relType":"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image","media":"8"}]}}
```

## 4. Line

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

## 5. Effects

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

## 6. Theme, colour map and shape style

### 6.1 Theme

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

### 6.2 Colour map

The colour map says which scheme colour each mapped slot stands for. It is written as the entries
that differ from the default map. The default map is `bg1` to `lt1`, `tx1` to `dk1`, `bg2` to
`lt2`, `tx2` to `dk2`, and every other slot (`accent1` to `accent6`, `hlink`, `folHlink`) to
itself. A key that is not one of those twelve slots is refused.

```json
{}
{"bg1":"dk1","tx1":"lt1","bg2":"dk2","tx2":"lt2"}
```

### 6.3 Shape style

A shape's references into its theme (`p:style`, `wps:style`, `xdr:style`).

| Member | Type | Meaning |
| --- | --- | --- |
| `lineRef`, `fillRef`, `effectRef` | `{idx, color}` | An entry of the style matrix (`idx` 0 for none, 1 to 3, or 1001 to 1003 for background fills), painted with `color` as its `phClr`. |
| `fontRef` | `{idx, color?}` | The theme font of the shape's text (`major`, `minor` or `none`) and its colour. |

```json
{"lineRef":{"idx":2,"color":{"theme":"accent1","mods":[["shade",0.5]]}},"fillRef":{"idx":1,"color":{"theme":"accent1"}},"effectRef":{"idx":0,"color":{"theme":"accent1"}},"fontRef":{"idx":"minor","color":{"theme":"lt1"}}}
```

## 7. Frame and geometry

### 7.1 Frame (`Xfrm`)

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

### 7.2 Geometry (`Geom`)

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

## 8. Pictures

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

## 9. Asset reference (`kition_kdm::asset::AssetRef`)

Bytes the host keeps beside a document (Kit UI protocol section 7k, `asset.put` and `asset.get`).
Every kit stores such a reference the same way, so the type is in `kition-kdm`, not in
`kition-office-core`.

| Member | Type | Default | Meaning |
| --- | --- | --- | --- |
| `asset` | string | required | `kition-asset:` and the SHA-256 of the bytes, 64 lower-case hexadecimal characters. |
| `mime` | string | required | The bytes' MIME type. |
| `name` | string | left out | The name of the file the bytes came from. |
| `size` | integer | left out | The size of the bytes. |

`ASSET_REF_PREFIX`, `is_asset_hash`, `asset_ref`, `asset_hash_of` and `sha256_hex` build and check
the address; `AssetRef::new(hash, mime)`, `AssetRef::of_bytes(bytes, mime)`, `with_name` and
`with_size` build a reference.

```json
{"asset":"kition-asset:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08","mime":"image/png","name":"photo.png","size":48213}
```

## 10. Document properties (`DocProps`)

The form of `KitCommon` CM-P1. Every member is optional; text members left empty, a `revision` of
0 and an empty `custom` are left out. Times are ISO 8601 UTC (`2026-12-05T09:30:00Z`).

| Member | Type | Meaning |
| --- | --- | --- |
| `title`, `subject`, `keywords`, `category` | string | The properties of those names. |
| `author` | string | The author (OOXML `dc:creator`). |
| `description` | string | The description or comments (OOXML `dc:description`). |
| `company` | string | The company. |
| `lastModifiedBy` | string | Who saved it last. |
| `created`, `modified` | string | When the document was made and last saved. |
| `revision` | integer | The revision number. |
| `custom` | object | Custom properties by name. A value is a string, a number, a boolean, or `{"date": "<ISO 8601 UTC>"}` (`PropValue`). |

What a file format types more finely (OOXML's `filetime` beside `lpwstr`, a vector or a blob) is the
kit's own kept member.

```json
{"title":"Q3 review","subject":"Sales","author":"Ada","keywords":"q3, sales","description":"Draft","category":"Report","company":"Kition","lastModifiedBy":"Grace","created":"2026-12-01T09:00:00Z","modified":"2026-12-05T10:30:00Z","revision":3,"custom":{"Approved":true,"Budget":1250.5,"Client":"Acme","Due":{"date":"2026-12-15T00:00:00Z"}}}
```
