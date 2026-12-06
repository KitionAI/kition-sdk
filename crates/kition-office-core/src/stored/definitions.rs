//! The shared types' definitions (`KitModel` M31, `KitDrawing` section 10): what each stored type
//! of this module holds, in the description language a kit's schema uses for its `json`, `map`
//! and mark values, so one validator reads a kit's schema and the shared types alike
//! (`kition_kdm::describe`). `schemas/shared-types.json` publishes them with the KDM's own
//! (`kdm.AssetRef`, `kdm.CommentAnchor`, `kdm.Link`); the tests check every exact JSON example of
//! this module against its definition and refused values against the rules a definition can
//! state. The types' serde stays the authority for what they read and write.
//!
//! A name of [`kition_kdm::SHARED_TYPES`]-style (`office.Chart`) is a shared type a schema may
//! name; a name with one more segment (`office.Chart.Series`) is a part of one, defined here so
//! the definitions do not repeat it.

use serde_json::{Map, Value, json};

use super::color::{ModAmount, SchemeSlot};
use super::text::Underline;

/// Every `office.*` shared type and part, by name.
pub fn shared_type_definitions() -> Map<String, Value> {
    let mut out = Map::new();
    let mut put = |name: &str, def: Value| {
        out.insert(name.to_owned(), def);
    };
    colour(&mut put);
    fills(&mut put);
    lines(&mut put);
    effects(&mut put);
    theme(&mut put);
    frame_and_geometry(&mut put);
    pictures(&mut put);
    text(&mut put);
    charts(&mut put);
    other(&mut put);
    out
}

// ---------------------------------------------------------------------------------------------
// Helpers: one member each.

fn described(mut def: Value, description: &str) -> Value {
    if let Some(map) = def.as_object_mut() {
        map.insert("description".into(), Value::from(description));
    }
    def
}

fn optional(mut def: Value) -> Value {
    if let Some(map) = def.as_object_mut() {
        map.insert("optional".into(), Value::Bool(true));
    }
    def
}

fn defaulting(mut def: Value, default: Value) -> Value {
    if let Some(map) = def.as_object_mut() {
        map.insert("default".into(), default);
    }
    def
}

fn typed(name: &str) -> Value {
    json!({ "type": name })
}

fn string() -> Value {
    json!({ "kind": "string" })
}

fn boolean() -> Value {
    json!({ "kind": "boolean" })
}

fn number() -> Value {
    json!({ "kind": "number" })
}

fn unit(unit: &str) -> Value {
    json!({ "kind": "number", "unit": unit })
}

fn whole(minimum: u64, maximum: u64) -> Value {
    json!({ "kind": "integer", "minimum": minimum, "maximum": maximum })
}

/// A `u32`.
fn count() -> Value {
    whole(0, u64::from(u32::MAX))
}

/// A `usize`: a whole number from 0, within ±2^53.
fn index() -> Value {
    json!({ "kind": "integer", "minimum": 0 })
}

fn words(words: &[&str]) -> Value {
    json!({ "values": words })
}

fn rgb() -> Value {
    json!({ "format": "rgb" })
}

fn array_of(item: Value) -> Value {
    json!({ "items": item })
}

fn object(members: Value) -> Value {
    json!({ "members": members })
}

fn flag(default: bool, description: &str) -> Value {
    described(defaulting(boolean(), Value::Bool(default)), description)
}

/// An optional string.
fn text_member(description: &str) -> Value {
    described(optional(string()), description)
}

const RECT_ALIGN: [&str; 9] = ["tl", "t", "tr", "l", "ctr", "r", "bl", "b", "br"];

fn slots() -> Vec<&'static str> {
    SchemeSlot::ALL.iter().map(|slot| slot.name()).collect()
}

/// `[left, top, right, bottom]`, fractions.
fn sides(description: &str) -> Value {
    described(json!({ "tuple": [unit("ratio"), unit("ratio"), unit("ratio"), unit("ratio")] }), description)
}

// ---------------------------------------------------------------------------------------------

/// The transforms a colour takes (`ColorMod::name`), in `KitDrawing` DR7's order.
const TRANSFORMS: [&str; 27] = [
    "tint", "shade", "comp", "inv", "gray", "alphaOff", "alphaMod", "hue", "hueOff", "hueMod", "sat", "satOff", "satMod", "lum", "lumOff", "lumMod",
    "red", "redOff", "redMod", "green", "greenOff", "greenMod", "blue", "blueOff", "blueMod", "gamma", "invGamma",
];

fn colour(put: &mut impl FnMut(&str, Value)) {
    let alpha = described(
        optional(json!({ "kind": "number", "unit": "ratio", "minimum": 0, "maximum": 1 })),
        "The opacity, 0 (clear) to 1; left out: opaque (1 is not written).",
    );
    let mods = described(optional(array_of(typed("office.Color.Mod"))), "Transforms, applied in order; left out: none.");
    let base = |name: &str, def: Value, extra: Option<(&str, Value)>| {
        let mut members = Map::new();
        members.insert(name.into(), def);
        if let Some((key, value)) = extra {
            members.insert(key.into(), value);
        }
        members.insert("alpha".into(), alpha.clone());
        members.insert("mods".into(), mods.clone());
        json!({ "members": members })
    };
    put(
        "office.Color",
        json!({
            "description": "A colour: a base, its opacity and its transforms (KitDrawing DR7, section 10.1). It has exactly one base member.",
            "variants": {
                "rgb": base("rgb", described(rgb(), "An sRGB colour, `#RRGGBB`."), None),
                "theme": base("theme", described(words(&slots()), "A slot of the document's theme."), None),
                "preset": base("preset", described(string(), "A DrawingML preset colour name (`red`, `ltGray`)."), None),
                "system": base(
                    "system",
                    described(string(), "A system colour name (`windowText`)."),
                    Some(("last", described(rgb(), "The system colour's value when the file was saved."))),
                ),
                "auto": { "members": { "auto": described(json!({ "const": true }), "The application picks the colour; written alone, without `alpha` or `mods`.") } }
            }
        }),
    );
    let mut variants = Map::new();
    for name in TRANSFORMS {
        let mut items = vec![json!({ "const": name })];
        match ModAmount::of(name) {
            Some(ModAmount::Ratio { min, max }) => items.push(json!({ "kind": "number", "unit": "ratio", "minimum": min, "maximum": max })),
            Some(ModAmount::Angle { min, max }) => items.push(json!({ "kind": "number", "unit": "deg", "minimum": min, "maximum": max })),
            Some(ModAmount::Direction) => items.push(json!({ "kind": "number", "unit": "deg", "minimum": 0, "maximum": 360 })),
            Some(ModAmount::None) | None => {}
        }
        variants.insert(name.into(), json!({ "tuple": items }));
    }
    put(
        "office.Color.Mod",
        json!({
            "kind": "array",
            "description": "One colour transform, `[name, amount]` or `[name]`, told apart by its name: a ratio as a fraction (`[\"lumMod\", 0.75]`), `hue` and `hueOff` in degrees (DR-S2). `hue` takes 0 to 360 with 360 excluded.",
            "variants": variants
        }),
    );
}

fn fill_variants(skip: &[&str]) -> Map<String, Value> {
    let all = [
        ("none", json!({ "members": { "none": described(json!({ "const": true }), "No paint.") } })),
        ("color", json!({ "members": { "color": described(typed("office.Color"), "One colour.") } })),
        ("gradient", json!({ "members": { "gradient": typed("office.Gradient") } })),
        ("picture", json!({ "members": { "picture": typed("office.Picture") } })),
        ("pattern", json!({ "members": { "pattern": typed("office.Fill.Pattern") } })),
        ("group", json!({ "members": { "group": described(json!({ "const": true }), "The group's fill.") } })),
        ("background", json!({ "members": { "background": described(json!({ "const": true }), "The slide's or page's background.") } })),
    ];
    all.into_iter().filter(|(name, _)| !skip.contains(name)).map(|(name, def)| (name.to_owned(), def)).collect()
}

fn fills(put: &mut impl FnMut(&str, Value)) {
    put(
        "office.Fill",
        json!({
            "description": "A paint, told apart by the one member that names its shape (section 10.2).",
            "variants": fill_variants(&[])
        }),
    );
    put(
        "office.Fill.Other",
        json!({
            "description": "A fill other than one colour, where `color` holds the one colour beside it (a run's, a series' `fill`).",
            "variants": fill_variants(&["color"])
        }),
    );
    put(
        "office.Fill.Pattern",
        object(json!({
            "preset": described(string(), "A DrawingML pattern name (`dkDnDiag`)."),
            "fg": described(typed("office.Color"), "The foreground colour."),
            "bg": described(typed("office.Color"), "The background colour."),
        })),
    );
    put(
        "office.Gradient",
        object(json!({
            "stops": described(array_of(object(json!({
                "pos": described(unit("ratio"), "Where the stop is along the gradient."),
                "color": typed("office.Color"),
            }))), "The colour stops, in order."),
            "angle": described(defaulting(unit("deg"), json!(0)), "The direction of a linear gradient."),
            "path": described(optional(words(&["circle", "rect", "shape"])), "A path gradient's shape; left out: linear."),
            "focus": described(defaulting(json!({ "tuple": [unit("ratio"), unit("ratio"), unit("ratio"), unit("ratio")] }), json!([0.5, 0.5, 0.5, 0.5])), "A path gradient's focus rectangle `[l, t, r, b]`."),
            "scaled": flag(false, "A linear gradient scales with the shape."),
            "tileRect": described(optional(json!({ "tuple": [unit("ratio"), unit("ratio"), unit("ratio"), unit("ratio")] })), "The tile rectangle `[l, t, r, b]`."),
            "rotateWithShape": flag(true, "The gradient turns with the shape."),
        })),
    );
}

fn line_members() -> Map<String, Value> {
    let end = || optional(typed("office.Line.End"));
    let members = json!({
        "width": described(optional(unit("pt")), "The stroke width."),
        "dash": described(optional(typed("office.Line.Dash")), "The dash pattern."),
        "cap": optional(words(&["flat", "round", "square"])),
        "join": optional(words(&["round", "bevel", "miter"])),
        "compound": optional(words(&["single", "double", "thickThin", "thinThick", "triple"])),
        "head": described(end(), "The line end at the start."),
        "tail": described(end(), "The line end at the end."),
        "penAlign": described(optional(words(&["ctr", "in"])), "Where the pen sits on the outline."),
        "miterLimit": optional(number()),
    });
    members.as_object().cloned().unwrap_or_default()
}

fn line_variants() -> Value {
    json!({
        "none": { "members": { "none": described(json!({ "const": true }), "No stroke.") } },
        "color": { "members": { "color": described(typed("office.Color"), "One colour.") } },
        "fill": { "members": { "fill": described(typed("office.Line.Fill"), "A paint other than one colour.") } },
        "*": {}
    })
}

fn lines(put: &mut impl FnMut(&str, Value)) {
    put(
        "office.Line",
        json!({
            "description": "A stroke (section 10.3): at most one of `none`, `color` and `fill`, and the pen. Every member is optional; one left out is inherited.",
            "members": line_members(),
            "variants": line_variants()
        }),
    );
    let mut pen = line_members();
    pen.remove("width");
    put(
        "office.Line.Pen",
        json!({
            "description": "A line without `width`: a chart series' pen, whose width is the series' `lineWidth`.",
            "members": pen,
            "variants": line_variants()
        }),
    );
    put(
        "office.Line.Fill",
        json!({ "description": "A stroke's paint other than none or one colour.", "variants": fill_variants(&["none", "color"]) }),
    );
    put(
        "office.Line.Dash",
        json!({
            "description": "A preset dash, or custom `[dash, space]` pairs in multiples of the line width.",
            "oneOf": [
                words(&["solid", "dot", "dash", "lgDash", "dashDot", "lgDashDot", "lgDashDotDot", "sysDash", "sysDot", "sysDashDot", "sysDashDotDot"]),
                array_of(json!({ "tuple": [number(), number()] }))
            ]
        }),
    );
    let size = || defaulting(words(&["sm", "med", "lg"]), json!("med"));
    put(
        "office.Line.End",
        object(json!({
            "kind": words(&["none", "triangle", "stealth", "diamond", "oval", "arrow"]),
            "w": described(size(), "The end's width."),
            "len": described(size(), "The end's length."),
        })),
    );
}

fn effects(put: &mut impl FnMut(&str, Value)) {
    put(
        "office.Effects",
        described(
            object(json!({
                "shadow": described(optional(typed("office.Shadow")), "The outer shadow."),
                "innerShadow": described(optional(typed("office.Shadow")), "The inner shadow."),
                "glow": optional(typed("office.Glow")),
                "softEdge": described(optional(unit("pt")), "The soft edge's radius."),
                "reflection": optional(typed("office.Reflection")),
                "bevel": described(optional(string()), "A bevel preset name."),
                "raw3d": described(optional(string()), "3-D settings as read, written back unchanged."),
            })),
            "A shape's effects (section 10.4); `{}` clears inherited ones.",
        ),
    );
    let align = |default: Option<&str>| match default {
        Some(word) => described(defaulting(words(&RECT_ALIGN), json!(word)), "The point it is scaled and skewed from."),
        None => described(optional(words(&RECT_ALIGN)), "The point it is scaled and skewed from; left out: the format's default."),
    };
    put(
        "office.Shadow",
        object(json!({
            "color": described(typed("office.Color"), "The shadow's colour and opacity."),
            "blur": described(unit("pt"), "The blur radius."),
            "distance": described(unit("pt"), "How far the shadow is cast."),
            "angle": described(unit("deg"), "The direction, clockwise from right (90 is down)."),
            "sx": described(defaulting(unit("ratio"), json!(1)), "Horizontal scale."),
            "sy": described(defaulting(unit("ratio"), json!(1)), "Vertical scale."),
            "kx": described(defaulting(unit("deg"), json!(0)), "Horizontal skew."),
            "ky": described(defaulting(unit("deg"), json!(0)), "Vertical skew."),
            "align": align(None),
            "rotateWithShape": flag(true, "The shadow turns with the shape."),
        })),
    );
    put(
        "office.Glow",
        object(json!({
            "color": typed("office.Color"),
            "size": described(unit("pt"), "The glow's radius."),
        })),
    );
    put(
        "office.Reflection",
        object(json!({
            "blur": described(defaulting(unit("pt"), json!(0)), "The blur radius."),
            "startAlpha": described(defaulting(unit("ratio"), json!(1)), "The opacity where the fade starts."),
            "startPos": described(defaulting(unit("ratio"), json!(0)), "Where the fade starts, a fraction of the height."),
            "endAlpha": described(defaulting(unit("ratio"), json!(0)), "The opacity where the fade ends."),
            "endPos": described(defaulting(unit("ratio"), json!(1)), "Where the fade ends, a fraction of the height."),
            "distance": described(defaulting(unit("pt"), json!(0)), "The gap between the shape and its reflection."),
            "sx": described(defaulting(unit("ratio"), json!(1)), "Horizontal scale."),
            "sy": described(defaulting(unit("ratio"), json!(-1)), "Vertical scale (-1 is a full-height mirror image)."),
            "angle": described(defaulting(unit("deg"), json!(90)), "The offset direction."),
            "fadeAngle": described(defaulting(unit("deg"), json!(90)), "The direction the fade runs in."),
            "kx": described(defaulting(unit("deg"), json!(0)), "Horizontal skew."),
            "ky": described(defaulting(unit("deg"), json!(0)), "Vertical skew."),
            "align": align(Some("bl")),
            "rotateWithShape": flag(false, "The reflection turns with the shape."),
        })),
    );
}

fn theme(put: &mut impl FnMut(&str, Value)) {
    put(
        "office.Theme",
        described(
            object(json!({
                "name": described(defaulting(string(), json!("")), "The theme's name."),
                "colors": described(optional(typed("office.Theme.ColorScheme")), "The twelve theme colours; left out: Kition's default colours."),
                "fonts": described(optional(typed("office.Theme.FontScheme")), "The heading and body fonts."),
                "format": described(optional(typed("office.Theme.FormatScheme")), "The style matrix."),
                "rawExtra": text_member("Theme XML the members above do not hold, written back unchanged."),
                "systemColors": described(optional(array_of(object(json!({
                    "slot": words(&slots()),
                    "name": described(string(), "The system colour's name."),
                    "last": described(rgb(), "The value it had when the file was saved."),
                })))), "Scheme slots the file gave as system colours."),
            })),
            "A document's theme (section 10.5.1).",
        ),
    );
    let mut scheme = Map::new();
    scheme.insert("name".into(), described(defaulting(string(), json!("")), "The colour scheme's name."));
    for slot in SchemeSlot::SCHEME {
        scheme.insert(slot.name().into(), described(optional(rgb()), "Left out when read: Kition's default colour for the slot."));
    }
    put("office.Theme.ColorScheme", described(json!({ "members": scheme }), "The twelve colours of a theme; all twelve are written."));
    put(
        "office.Theme.FontScheme",
        object(json!({
            "name": defaulting(string(), json!("")),
            "major": described(optional(typed("office.Theme.FontSet")), "The heading fonts."),
            "minor": described(optional(typed("office.Theme.FontSet")), "The body fonts."),
        })),
    );
    put(
        "office.Theme.FontSet",
        object(json!({
            "latin": defaulting(string(), json!("")),
            "ea": described(defaulting(string(), json!("")), "East Asian."),
            "cs": described(defaulting(string(), json!("")), "Complex script."),
            "scripts": described(optional(array_of(object(json!({
                "script": described(string(), "An ISO 15924 tag (`Arab`)."),
                "typeface": string(),
            })))), "Typefaces by script."),
        })),
    );
    put(
        "office.Theme.FormatScheme",
        described(
            object(json!({
                "name": defaulting(string(), json!("")),
                "fills": optional(array_of(typed("office.Fill"))),
                "lines": optional(array_of(typed("office.Line"))),
                "effects": optional(array_of(typed("office.Effects"))),
                "bgFills": described(optional(array_of(typed("office.Fill"))), "The background fills (style index 1001 to 1003)."),
            })),
            "The style matrix: subtle, moderate and intense entries, painted in `phClr`.",
        ),
    );
    let mut map = Map::new();
    for slot in SchemeSlot::ALL {
        if matches!(slot, SchemeSlot::Dk1 | SchemeSlot::Lt1 | SchemeSlot::Dk2 | SchemeSlot::Lt2 | SchemeSlot::PhClr) {
            continue;
        }
        map.insert(slot.name().into(), optional(words(&slots())));
    }
    put(
        "office.ColorMap",
        described(
            json!({ "members": map }),
            "Which scheme colour each mapped slot stands for, as the entries that differ from the default map (section 10.5.2).",
        ),
    );
    put(
        "office.ShapeStyle",
        described(
            object(json!({
                "lineRef": typed("office.ShapeStyle.Ref"),
                "fillRef": typed("office.ShapeStyle.Ref"),
                "effectRef": typed("office.ShapeStyle.Ref"),
                "fontRef": typed("office.ShapeStyle.FontRef"),
            })),
            "A shape's references into its theme (section 10.5.3).",
        ),
    );
    put(
        "office.ShapeStyle.Ref",
        object(json!({
            "idx": described(count(), "The style matrix entry: 0 for none, 1 to 3, or 1001 to 1003 for background fills."),
            "color": described(typed("office.Color"), "The entry's `phClr`."),
        })),
    );
    put(
        "office.ShapeStyle.FontRef",
        object(json!({
            "idx": described(words(&["major", "minor", "none"]), "The theme font."),
            "color": optional(typed("office.Color")),
        })),
    );
}

fn frame_and_geometry(put: &mut impl FnMut(&str, Value)) {
    put(
        "office.Xfrm",
        described(
            object(json!({
                "x": defaulting(unit("pt"), json!(0)),
                "y": defaulting(unit("pt"), json!(0)),
                "w": described(defaulting(unit("pt"), json!(0)), "The width."),
                "h": described(defaulting(unit("pt"), json!(0)), "The height."),
                "rot": described(defaulting(unit("deg"), json!(0)), "The rotation about the centre, clockwise."),
                "flipH": flag(false, "Mirrored left to right."),
                "flipV": flag(false, "Mirrored top to bottom."),
            })),
            "A shape's frame (section 10.6.1).",
        ),
    );
    put(
        "office.Geom",
        json!({
            "description": "A shape's outline: a preset or custom paths, told apart by their member (section 10.6.2).",
            "variants": {
                "preset": object(json!({
                    "preset": described(string(), "A DrawingML preset shape name."),
                    "adjust": described(defaulting(json!({ "members": { "*": number() } }), json!({})), "Guide values by guide name, in the guide's own units (DrawingML `a:gd` `val`)."),
                })),
                "paths": object(json!({
                    "paths": array_of(typed("office.Geom.Path")),
                    "source": text_member("The file's `a:custGeom`, written back while `paths` are what it evaluates to."),
                }))
            }
        }),
    );
    put(
        "office.Geom.Path",
        object(json!({
            "w": described(defaulting(number(), json!(0)), "The width of the path's coordinate space."),
            "h": described(defaulting(number(), json!(0)), "The height of the path's coordinate space."),
            "d": described(defaulting(string(), json!("")), "SVG path data (`M`, `L`, `C`, `Q`, `Z`, absolute)."),
            "filled": flag(false, "The path is filled."),
            "stroked": flag(false, "The path is stroked."),
            "shade": described(optional(words(&["lighten", "lightenLess", "darken", "darkenLess"])), "How a filled path shades the fill."),
        })),
    );
}

fn pictures(put: &mut impl FnMut(&str, Value)) {
    put("office.Crop", sides("`[left, top, right, bottom]`, the fractions of the picture cut off each side; a negative value pads."));
    put(
        "office.PictureAdjust",
        described(
            object(json!({
                "brightness": described(defaulting(number(), json!(0)), "-1 to 1."),
                "contrast": described(defaulting(number(), json!(0)), "-1 to 1."),
                "saturation": described(optional(number()), "0 to 4; 1 keeps the colours."),
                "grayscale": flag(false, "Grey scale."),
                "biLevel": described(optional(number()), "Black and white at this luminance threshold, 0 to 1."),
                "duotone": described(optional(json!({ "tuple": [typed("office.Color"), typed("office.Color")] })), "Recoloured between a dark and a light colour."),
                "clearColor": described(optional(rgb()), "The colour made transparent."),
                "sharpen": described(defaulting(number(), json!(0)), "Soften (negative) or sharpen, -1 to 1."),
                "alpha": described(defaulting(unit("ratio"), json!(1)), "The picture's opacity."),
            })),
            "A picture's corrections (section 10.7); every member at its default leaves the picture as it is.",
        ),
    );
    put(
        "office.Picture",
        described(
            object(json!({
                "media": described(string(), "The picture, by the kit's media id."),
                "crop": defaulting(typed("office.Crop"), json!([0, 0, 0, 0])),
                "mode": described(optional(typed("office.Picture.Mode")), "Stretched or tiled; left out: stretched over the whole box."),
                "adjust": optional(typed("office.PictureAdjust")),
                "rotateWithShape": flag(true, "The picture turns with the shape."),
                "ext": text_member("The fill's extensions as read, written back unchanged."),
                "extRels": described(optional(array_of(typed("office.Picture.KeptRel"))), "The relationships the kept extensions name."),
            })),
            "A picture fill (section 10.7).",
        ),
    );
    put(
        "office.Picture.Mode",
        json!({
            "tag": "kind",
            "variants": {
                "stretch": object(json!({ "fillRect": defaulting(sides("Insets of the stretched picture."), json!([0, 0, 0, 0])) })),
                "tile": object(json!({
                    "tx": described(defaulting(unit("pt"), json!(0)), "Horizontal offset."),
                    "ty": described(defaulting(unit("pt"), json!(0)), "Vertical offset."),
                    "sx": described(defaulting(unit("ratio"), json!(1)), "Horizontal scale."),
                    "sy": described(defaulting(unit("ratio"), json!(1)), "Vertical scale."),
                    "flip": defaulting(words(&["none", "x", "y", "xy"]), json!("none")),
                    "align": defaulting(words(&RECT_ALIGN), json!("tl")),
                }))
            }
        }),
    );
    put(
        "office.Picture.KeptRel",
        described(
            object(json!({
                "id": described(string(), "The relationship id (`rId3`)."),
                "relType": described(string(), "The relationship type URI."),
                "media": described(string(), "The target, by the kit's media id."),
                "rels": described(optional(array_of(typed("office.Picture.KeptRel"))), "The target's own relationships."),
            })),
            "A relationship that kept XML names.",
        ),
    );
}

fn run_props_members() -> Value {
    let underline_styles: Vec<&str> = Underline::STYLES.to_vec();
    json!({
        "font": text_member("The Latin typeface; a theme font is `+mj-lt`, `+mn-lt`."),
        "fontEa": text_member("The East Asian typeface."),
        "fontCs": text_member("The complex script typeface."),
        "fontSym": text_member("The symbol typeface."),
        "size": described(optional(unit("pt")), "The size, on the 1/100 point grid."),
        "bold": optional(boolean()),
        "italic": optional(boolean()),
        "underline": described(optional(boolean()), "Underlined (`false` overrides an inherited underline)."),
        "underlineStyle": described(optional(words(&underline_styles)), "A line other than a single one; only with `\"underline\": true`."),
        "underlineColor": optional(typed("office.Color")),
        "strike": optional(words(&["none", "single", "double"])),
        "baseline": described(optional(unit("ratio")), "Raised or lowered by this fraction of the size (0.3 superscript, -0.25 subscript)."),
        "caps": optional(words(&["none", "small", "all"])),
        "spacing": described(optional(unit("pt")), "Space between characters."),
        "kern": described(optional(unit("pt")), "Kerning from this size up."),
        "outline": described(optional(typed("office.Line")), "The glyphs' outline."),
        "highlight": optional(typed("office.Color")),
        "link": optional(typed("office.Hyperlink")),
        "lang": text_member("The language, a BCP 47 tag."),
        "altLang": text_member("The input language the file keeps."),
        "effects": described(optional(typed("office.Effects")), "The glyphs' effects; `{}` clears inherited ones."),
        "noProof": optional(boolean()),
        "dirty": optional(boolean()),
        "smtClean": optional(boolean()),
    })
}

fn paint_variants() -> Value {
    json!({
        "color": { "members": { "color": described(typed("office.Color"), "One colour.") } },
        "fill": { "members": { "fill": described(typed("office.Fill.Other"), "A paint other than one colour.") } },
        "*": {}
    })
}

fn text(put: &mut impl FnMut(&str, Value)) {
    put(
        "office.RunProps",
        json!({
            "description": "Run properties (section 10.8), each inherited when left out: at most one of `color` and `fill`.",
            "members": run_props_members(),
            "variants": paint_variants()
        }),
    );
    put(
        "office.Hyperlink",
        json!({
            "description": "A hyperlink's action, tagged by `kind` (section 10.8).",
            "tag": "kind",
            "members": {
                "tooltip": described(defaulting(string(), json!("")), "The tooltip."),
                "highlightClick": flag(false, "Highlighted when clicked."),
            },
            "variants": {
                "url": object(json!({ "url": string() })),
                "slide": object(json!({ "slide": described(string(), "The slide, by the kit's object id.") })),
                "nextSlide": {},
                "previousSlide": {},
                "firstSlide": {},
                "lastSlide": {},
                "endShow": {},
                "lastViewed": {},
                "customShow": object(json!({ "name": string() })),
                "program": object(json!({ "path": string() })),
                "playMedia": {}
            }
        }),
    );
    let spacing = || optional(typed("office.Paragraph.Spacing"));
    put(
        "office.Paragraph.Props",
        described(
            object(json!({
                "align": optional(words(&["left", "center", "right", "justify", "justLow", "distributed"])),
                "marginLeft": optional(unit("pt")),
                "marginRight": optional(unit("pt")),
                "indent": described(optional(unit("pt")), "The first line's indent from the left margin (negative: hanging)."),
                "lineSpacing": spacing(),
                "spaceBefore": spacing(),
                "spaceAfter": spacing(),
                "bullet": optional(typed("office.Paragraph.Bullet")),
                "bulletFont": text_member("Left out: the text's."),
                "bulletColor": described(optional(typed("office.Color")), "Left out: the text's."),
                "bulletSize": described(optional(unit("ratio")), "A fraction of the text's size; left out: the text's."),
                "tabs": described(optional(array_of(typed("office.Paragraph.Tab"))), "Tab stops; `[]` clears inherited ones."),
                "defaultTab": described(optional(unit("pt")), "The distance between default stops."),
                "rtl": described(optional(boolean()), "Right to left."),
                "fontAlign": text_member("How characters of different sizes line up: `auto`, `t`, `ctr`, `base`, `b`."),
                "eastAsianLineBreak": optional(boolean()),
                "latinLineBreak": optional(boolean()),
                "hangingPunct": optional(boolean()),
            })),
            "Paragraph properties, each inherited when left out.",
        ),
    );
    put(
        "office.Paragraph",
        json!({
            "description": "A paragraph: its properties as its own members, its level, runs and end mark (section 10.8).",
            "type": "office.Paragraph.Props",
            "members": {
                "level": described(defaulting(whole(0, 255), json!(0)), "The outline level."),
                "runs": described(defaulting(array_of(typed("office.Paragraph.Run")), json!([])), "The runs; always written."),
                "endProps": described(optional(typed("office.RunProps")), "The run properties of the end mark."),
            }
        }),
    );
    put(
        "office.Paragraph.Run",
        json!({
            "description": "A run: its text, its kind (left out for text) and its properties as its own members.",
            "type": "office.RunProps",
            "tag": "kind",
            "members": { "text": described(defaulting(string(), json!("")), "The text; always written.") },
            "variants": {
                "*": {},
                "text": {},
                "break": described(json!({}), "A line break; `text` is empty."),
                "field": object(json!({ "field": described(string(), "The field's type (`slidenum`); `text` is its last value.") })),
                "math": object(json!({ "math": described(typed("office.Math"), "The equation; `text` is its linear form.") }))
            }
        }),
    );
    put(
        "office.Paragraph.Spacing",
        json!({
            "tag": "kind",
            "variants": {
                "lines": object(json!({ "value": described(number(), "Lines (1 is single).") })),
                "points": object(json!({ "value": unit("pt") }))
            }
        }),
    );
    put(
        "office.Paragraph.Bullet",
        json!({
            "tag": "kind",
            "variants": {
                "none": {},
                "char": object(json!({ "char": string() })),
                "autoNum": object(json!({ "scheme": described(string(), "The numbering scheme (`arabicPeriod`)."), "startAt": defaulting(count(), json!(1)) })),
                "picture": object(json!({ "media": described(string(), "The picture, by the kit's media id.") }))
            }
        }),
    );
    put(
        "office.Paragraph.Tab",
        object(json!({
            "pos": unit("pt"),
            "align": defaulting(words(&["left", "center", "right", "decimal"]), json!("left")),
        })),
    );
    put(
        "office.TextBody",
        json!({
            "description": "The text of a shape or a text box (section 10.8). Every frame member is optional: one left out is inherited.",
            "tag": "autofit",
            "members": {
                "paragraphs": described(defaulting(array_of(typed("office.Paragraph")), json!([])), "The paragraphs; always written."),
                "anchor": optional(words(&["top", "middle", "bottom", "justified", "distributed"])),
                "insets": described(optional(json!({ "oneOf": [
                    { "tuple": [unit("pt"), unit("pt"), unit("pt"), unit("pt")] },
                    object(json!({ "left": optional(unit("pt")), "top": optional(unit("pt")), "right": optional(unit("pt")), "bottom": optional(unit("pt")) }))
                ] })), "The margins inside the box: `[l, t, r, b]`, or an object of the sides set."),
                "wrap": described(optional(boolean()), "Lines wrap at the box's width."),
                "warp": described(optional(typed("office.TextBody.Warp")), "A preset text warp."),
                "anchorCenter": optional(boolean()),
                "direction": optional(words(&["horizontal", "vertical", "vertical270", "stacked", "stackedRtl", "eaVertical", "mongolianVertical"])),
                "rotation": described(optional(unit("deg")), "Turns the text in its box."),
                "upright": optional(boolean()),
                "columns": optional(count()),
                "columnSpacing": optional(unit("pt")),
                "rtlColumns": optional(boolean()),
                "compatLineSpacing": optional(boolean()),
                "listStyle": optional(typed("office.TextBody.ListStyle")),
                "rawScene3d": text_member("3-D text as read (`a:scene3d`), written back unchanged."),
                "rawText3d": text_member("3-D text as read (`a:sp3d` or `a:flatTx`), written back unchanged."),
            },
            "variants": {
                "*": {},
                "none": {},
                "resize": {},
                "shrink": object(json!({
                    "fontScale": described(defaulting(unit("ratio"), json!(1)), "The size scale as last laid out."),
                    "lineReduction": described(defaulting(unit("ratio"), json!(0)), "The line spacing reduction as last laid out."),
                }))
            }
        }),
    );
    put(
        "office.TextBody.Warp",
        object(json!({
            "preset": described(string(), "A DrawingML preset text warp name."),
            "adjust": described(optional(json!({ "members": { "*": number() } })), "Guide values by guide name."),
        })),
    );
    let mut levels = Map::new();
    for level in 1..=9 {
        levels.insert(level.to_string(), optional(typed("office.TextBody.Level")));
    }
    put(
        "office.TextBody.ListStyle",
        object(json!({
            "levels": described(optional(json!({ "members": levels })), "The levels set, by their number `\"1\"` to `\"9\"`."),
            "defaultLevel": optional(typed("office.TextBody.Level")),
        })),
    );
    put(
        "office.TextBody.Level",
        object(json!({
            "para": optional(typed("office.Paragraph.Props")),
            "run": optional(typed("office.RunProps")),
        })),
    );
}

const CHART_KINDS: [&str; 15] = [
    "column",
    "stackedColumn",
    "percentColumn",
    "bar",
    "stackedBar",
    "percentBar",
    "line",
    "lineMarkers",
    "stackedLine",
    "area",
    "stackedArea",
    "pie",
    "doughnut",
    "scatter",
    "radar",
];

const LABEL_POSITIONS: [&str; 9] = ["bestFit", "b", "ctr", "inBase", "inEnd", "l", "outEnd", "r", "t"];

fn charts(put: &mut impl FnMut(&str, Value)) {
    let line = || optional(typed("office.Line"));
    let fill = || optional(typed("office.Fill"));
    let chart_text = || optional(typed("office.Chart.Text"));
    let mut members = json!({
                "kind": described(defaulting(typed("office.Chart.Kind"), json!("column")), "The chart's type; always written."),
                "title": text_member("The title's text."),
                "categories": described(defaulting(array_of(string()), json!([])), "The categories of a chart with inline data; always written."),
                "series": described(defaulting(array_of(typed("office.Chart.Series")), json!([])), "The series, in order; always written."),
                "legend": described(optional(words(&["top", "bottom", "left", "right", "topRight"])), "Where the legend is; left out: no legend."),
                "dataLabels": flag(false, "The data labels show the values; always written."),
                "gridlines": flag(false, "The value axis has major gridlines; always written."),
                "xTitle": text_member("The category axis title."),
                "yTitle": text_member("The value axis title."),
                "xAxis": optional(typed("office.Chart.AxisScale")),
                "yAxis": optional(typed("office.Chart.AxisScale")),
                "dataLabelPosition": optional(words(&LABEL_POSITIONS)),
                "labels": optional(typed("office.Chart.LabelFormat")),
                "titleFormat": optional(typed("office.Chart.ElementFormat")),
                "legendFormat": optional(typed("office.Chart.ElementFormat")),
                "legendDeleted": described(optional(array_of(index())), "Legend entries deleted, by index."),
                "axes": described(optional(array_of(typed("office.Chart.Axis"))), "Every axis, in full, when the file gives them."),
                "style": described(optional(count()), "The chart style, 1 to 48."),
                "palette": text_member("The colour palette (`colorful1`)."),
                "varyColors": flag(false, "Each point of a one-series chart takes its own colour."),
                "percentStacked": flag(false, "Its stacked line and stacked area plots are stacked to 100%."),
    });
    let more = json!({
                "gapWidth": described(optional(unit("ratio")), "The gap between bars, a fraction of a bar's width."),
                "overlap": described(optional(unit("ratio")), "Bar overlap, a fraction of a bar's width."),
                "holeSize": described(optional(unit("ratio")), "A doughnut's hole."),
                "firstSliceAngle": described(defaulting(unit("deg"), json!(0)), "Where a pie starts."),
                "bubbleScale": optional(unit("ratio")),
                "scatterStyle": text_member("`marker`, `lineMarker`, `line`, `smooth`, `smoothMarker` or `none`."),
                "radarStyle": text_member("`standard`, `marker` or `filled`."),
                "ofPie": text_member("`pie` or `bar`: a pie of a pie or a bar of a pie."),
                "secondPieSize": optional(unit("ratio")),
                "splitType": text_member("`auto`, `cust`, `percent`, `pos` or `val`."),
                "splitPos": optional(number()),
                "blanksAs": text_member("How missing points are drawn: `gap`, `span` or `zero`."),
                "threeD": flag(false, "Drawn in 3-D."),
                "view3d": optional(typed("office.Chart.View3d")),
                "categoryFormat": text_member("The number format of numeric categories."),
                "text": described(chart_text(), "Every text's defaults."),
                "chartArea": optional(typed("office.Chart.Area")),
                "plotArea": optional(typed("office.Chart.Area")),
                "roundedCorners": flag(false, "The chart area has rounded corners."),
                "colorScheme": described(optional(typed("office.Theme.ColorScheme")), "The colours a theme override gives the chart."),
                "dropLines": line(),
                "hiLowLines": line(),
                "seriesLines": line(),
                "upDownBars": optional(typed("office.Chart.UpDownBars")),
                "dataTable": optional(typed("office.Chart.DataTable")),
                "source": described(optional(typed("office.Chart.CellRef")), "The range a chart made from cells came from."),
                "byRows": flag(false, "Its series are the source's rows."),
                "kept": described(optional(typed("office.Chart.Kept")), "The chart part as read; an editor or an agent never reads it."),
    });
    if let (Some(members), Some(more)) = (members.as_object_mut(), more.as_object()) {
        members.extend(more.clone());
    }
    put("office.Chart", json!({ "description": "A chart (section 10.9): its data inline or as references into a workbook.", "members": members }));
    put(
        "office.Chart.Kind",
        json!({
            "description": "A KitDrawing DR15 chart type, or `{\"other\": element}` for a type that is kept as read.",
            "oneOf": [words(&CHART_KINDS), object(json!({ "other": described(string(), "The chart element's name.") }))]
        }),
    );
    put(
        "office.Chart.CellRef",
        described(object(json!({ "ref": described(string(), "A formula naming cells (`Sheet1!$B$2:$B$5`).") })), "A reference into a workbook."),
    );
    put(
        "office.Chart.Numbers",
        json!({
            "description": "Inline numbers, `null` a missing point, or a reference into a workbook.",
            "oneOf": [array_of(json!({ "kind": "number", "nullable": true })), typed("office.Chart.CellRef")]
        }),
    );
    put(
        "office.Chart.AxisScale",
        object(json!({
            "min": optional(number()),
            "max": optional(number()),
            "major": described(optional(number()), "The major unit."),
            "numberFormat": text_member("The labels' number format."),
            "hidden": flag(false, "The axis is hidden."),
        })),
    );
    put(
        "office.Chart.Text",
        json!({
            "description": "A chart text's run properties, its rotation and whether it runs vertically.",
            "type": "office.RunProps",
            "members": { "rotation": optional(unit("deg")), "vertical": flag(false, "The text runs vertically.") }
        }),
    );
    put(
        "office.Chart.Layout",
        described(
            object(json!({
                "inner": flag(false, "The layout is the plot area's inner box."),
                "x": optional(unit("ratio")),
                "y": optional(unit("ratio")),
                "w": optional(unit("ratio")),
                "h": optional(unit("ratio")),
                "xEdge": flag(false, "`x` is the left edge, not a factor."),
                "yEdge": flag(false, "`y` is the top edge, not a factor."),
            })),
            "A manual layout, in fractions of the chart's size.",
        ),
    );
    put(
        "office.Chart.ElementFormat",
        object(json!({
            "text": chart_text(),
            "fill": fill(),
            "line": line(),
            "effects": optional(typed("office.Effects")),
            "layout": optional(typed("office.Chart.Layout")),
            "overlay": flag(false, "The element overlays the plot area."),
        })),
    );
    put(
        "office.Chart.Area",
        object(json!({
            "fill": fill(),
            "line": line(),
            "effects": optional(typed("office.Effects")),
            "layout": optional(typed("office.Chart.Layout")),
        })),
    );
    put(
        "office.Chart.LabelFormat",
        object(json!({
            "category": flag(false, "The labels show the category."),
            "series": flag(false, "The labels show the series name."),
            "percent": flag(false, "The labels show the percentage."),
            "bubbleSize": flag(false, "The labels show the bubble size."),
            "legendKey": flag(false, "The labels show the legend key."),
            "numberFormat": optional(string()),
            "separator": optional(string()),
            "text": chart_text(),
            "fill": fill(),
            "line": line(),
            "layout": optional(typed("office.Chart.Layout")),
            "deleted": described(optional(array_of(index())), "Labels deleted, by point index."),
            "points": described(optional(array_of(typed("office.Chart.PointLabels"))), "Labels of single points."),
        })),
    );
    put(
        "office.Chart.DataLabels",
        json!({
            "type": "office.Chart.LabelFormat",
            "members": { "value": flag(false, "The labels show the value."), "position": optional(words(&LABEL_POSITIONS)) }
        }),
    );
    put("office.Chart.PointLabels", json!({ "type": "office.Chart.DataLabels", "members": { "index": index() } }));
    put(
        "office.Chart.Trendline",
        object(json!({
            "kind": described(defaulting(string(), json!("")), "`linear`, `exp`, `log`, `poly`, `power` or `movingAvg`."),
            "order": optional(count()),
            "period": optional(count()),
            "forward": optional(number()),
            "backward": optional(number()),
            "intercept": optional(number()),
            "name": optional(string()),
            "line": line(),
        })),
    );
    put(
        "office.Chart.ErrorBars",
        object(json!({
            "kind": described(defaulting(string(), json!("")), "`fixedVal`, `percentage` (5 is 5%), `stdDev`, `stdErr` or `cust`."),
            "value": optional(number()),
            "barType": defaulting(words(&["both", "plus", "minus"]), json!("both")),
            "noEndCap": flag(false, "The bars have no end caps."),
            "line": line(),
            "plus": described(optional(typed("office.Chart.Numbers")), "Custom amounts above."),
            "minus": described(optional(typed("office.Chart.Numbers")), "Custom amounts below."),
        })),
    );
    let marker_members = || {
        json!({
            "marker": text_member("A marker symbol: `none`, `auto`, `circle`, `dash`, `diamond`, `dot`, `plus`, `square`, `star`, `triangle`, `x`."),
            "markerSize": optional(unit("pt")),
            "markerFill": fill(),
            "markerLine": line(),
            "markerEffects": optional(typed("office.Effects")),
        })
    };
    let mut point = object(json!({
        "index": defaulting(index(), json!(0)),
        "fill": fill(),
        "line": line(),
        "effects": optional(typed("office.Effects")),
        "explosion": optional(unit("ratio")),
        "invertIfNegative": optional(boolean()),
    }));
    if let (Some(members), Some(more)) = (point.get_mut("members").and_then(Value::as_object_mut), marker_members().as_object()) {
        members.extend(more.clone());
    }
    put("office.Chart.DataPoint", described(point, "A point with its own look."));
    let mut series = json!({
        "name": described(defaulting(json!({ "oneOf": [string(), typed("office.Chart.CellRef")] }), json!("")), "The series' name; always written."),
        "values": described(defaulting(typed("office.Chart.Numbers"), json!([])), "One value per category; always written."),
        "categories": described(optional(typed("office.Chart.CellRef")), "A reference to the series' categories."),
        "xValues": described(optional(typed("office.Chart.Numbers")), "A scatter or bubble series' X values."),
        "sizes": described(optional(typed("office.Chart.Numbers")), "A bubble series' sizes."),
        "kind": described(optional(typed("office.Chart.Kind")), "Its own type in a combination."),
        "lineWidth": described(optional(unit("pt")), "Its line's or outline's width."),
        "line": described(optional(typed("office.Line.Pen")), "The rest of its pen."),
        "smooth": flag(false, "The line is smoothed."),
        "trendline": optional(typed("office.Chart.Trendline")),
        "moreTrendlines": optional(array_of(typed("office.Chart.Trendline"))),
        "errorBars": optional(typed("office.Chart.ErrorBars")),
        "xErrorBars": optional(typed("office.Chart.ErrorBars")),
        "moreErrorBars": optional(array_of(typed("office.Chart.ErrorBars"))),
        "moreXErrorBars": optional(array_of(typed("office.Chart.ErrorBars"))),
        "secondary": flag(false, "On the secondary value axis."),
        "axes": described(optional(array_of(count())), "The axes it is plotted against, by id."),
        "index": described(optional(count()), "Its place in the automatic colour sequence."),
        "effects": optional(typed("office.Effects")),
        "labels": optional(typed("office.Chart.DataLabels")),
        "points": optional(array_of(typed("office.Chart.DataPoint"))),
        "explosion": described(defaulting(unit("ratio"), json!(0)), "Pie slices pulled out, a fraction of the radius."),
        "invertIfNegative": flag(false, "A negative bar is drawn inverted."),
        "numberFormat": optional(string()),
        "totals": described(optional(array_of(index())), "A waterfall's total points."),
    });
    if let (Some(members), Some(more)) = (series.as_object_mut(), marker_members().as_object()) {
        members.extend(more.clone());
    }
    put(
        "office.Chart.Series",
        json!({
            "description": "A series: its data, its paint (at most one of `color` and `fill`) and its look.",
            "members": series,
            "variants": paint_variants()
        }),
    );
    let tick = || optional(words(&["none", "in", "out", "cross"]));
    put(
        "office.Chart.Axis",
        object(json!({
            "id": defaulting(count(), json!(0)),
            "kind": defaulting(words(&["category", "value", "date", "series"]), json!("category")),
            "position": defaulting(words(&["bottom", "left", "right", "top"]), json!("bottom")),
            "hidden": flag(false, "The axis is hidden."),
            "reversed": flag(false, "The axis runs from its maximum."),
            "min": optional(number()),
            "max": optional(number()),
            "major": optional(number()),
            "minor": optional(number()),
            "logBase": optional(number()),
            "numberFormat": optional(string()),
            "majorTick": tick(),
            "minorTick": tick(),
            "labelPosition": optional(words(&["nextTo", "low", "high", "none"])),
            "line": line(),
            "majorGridlines": line(),
            "minorGridlines": line(),
            "text": chart_text(),
            "title": optional(string()),
            "titleFormat": optional(typed("office.Chart.ElementFormat")),
            "crossAxis": described(defaulting(count(), json!(0)), "The id of the axis it crosses."),
            "crosses": optional(words(&["autoZero", "min", "max"])),
            "crossesAt": optional(number()),
            "crossBetween": optional(words(&["between", "midCat"])),
            "labelSkip": optional(count()),
            "labelOffset": optional(unit("ratio")),
        })),
    );
    put(
        "office.Chart.UpDownBars",
        object(json!({
            "gapWidth": optional(unit("ratio")),
            "up": fill(),
            "down": fill(),
            "upLine": line(),
            "downLine": line(),
        })),
    );
    put(
        "office.Chart.DataTable",
        object(json!({
            "horizontal": flag(false, "Horizontal borders."),
            "vertical": flag(false, "Vertical borders."),
            "outline": flag(false, "An outline."),
            "keys": flag(false, "Legend keys."),
            "line": line(),
            "text": chart_text(),
        })),
    );
    put(
        "office.Chart.View3d",
        object(json!({
            "rotX": defaulting(unit("deg"), json!(0)),
            "rotY": defaulting(unit("deg"), json!(0)),
            "depth": described(optional(unit("ratio")), "The depth, a fraction of the width."),
        })),
    );
    put(
        "office.Chart.Kept",
        object(json!({
            "xml": text_member("The chart part as read."),
            "rels": described(optional(array_of(typed("office.Picture.KeptRel"))), "The parts it names."),
        })),
    );
}

fn other(put: &mut impl FnMut(&str, Value)) {
    let date = || described(defaulting(string(), json!("")), "ISO 8601 UTC.");
    put(
        "office.DocProps",
        described(
            object(json!({
                "title": defaulting(string(), json!("")),
                "subject": defaulting(string(), json!("")),
                "author": defaulting(string(), json!("")),
                "keywords": defaulting(string(), json!("")),
                "description": defaulting(string(), json!("")),
                "category": defaulting(string(), json!("")),
                "company": defaulting(string(), json!("")),
                "lastModifiedBy": defaulting(string(), json!("")),
                "created": date(),
                "modified": date(),
                "revision": defaulting(count(), json!(0)),
                "custom": described(optional(json!({ "members": { "*": { "oneOf": [string(), number(), boolean(), object(json!({ "date": described(string(), "ISO 8601 UTC.") }))] } } })), "Custom properties by name."),
            })),
            "A document's properties (KitCommon CM-P1).",
        ),
    );
    put(
        "office.InkStroke",
        described(
            object(json!({
                "tool": defaulting(words(&["pen", "pencil", "highlighter"]), json!("pen")),
                "color": described(optional(typed("office.Color")), "Left out: the stroke has no colour of its own."),
                "width": defaulting(unit("pt"), json!(0)),
                "points": described(defaulting(array_of(json!({ "tuple": [unit("pt"), unit("pt"), unit("ratio")] })), json!([])), "`[x, y, pressure]`, in the kit's coordinates."),
            })),
            "One ink stroke (section 7).",
        ),
    );
    let arg = || array_of(typed("office.Math.Node"));
    let arg_default = || defaulting(arg(), json!([]));
    let char_member = || json!({ "format": "char" });
    put(
        "office.Math",
        described(
            object(json!({
                "nodes": defaulting(arg(), json!([])),
                "omml": described(defaulting(string(), json!("")), "The source `m:oMath`, written back unchanged."),
                "jc": defaulting(words(&["centerGroup", "center", "left", "right"]), json!("centerGroup")),
                "linear": flag(false, "Shown as its linear form."),
            })),
            "An equation (section 9): its nodes, tagged by `t`.",
        ),
    );
    let flagged = |default: bool| defaulting(boolean(), Value::Bool(default));
    put(
        "office.Math.Node",
        json!({
            "tag": "t",
            "variants": {
                "run": object(json!({
                    "text": string(),
                    "sty": optional(words(&["plain", "bold", "italic", "boldItalic"])),
                    "scr": defaulting(words(&["roman", "script", "fraktur", "doubleStruck", "sansSerif", "monospace"]), json!("roman")),
                    "nor": flagged(false),
                    "lit": flagged(false),
                    "size": optional(unit("pt")),
                    "color": optional(rgb()),
                    "font": optional(string()),
                    "brk": optional(whole(0, 255)),
                })),
                "frac": object(json!({ "kind": defaulting(words(&["bar", "skewed", "linear", "noBar"]), json!("bar")), "num": arg(), "den": arg() })),
                "script": object(json!({ "kind": words(&["sup", "sub", "subSup", "pre"]), "base": arg(), "sub": arg_default(), "sup": arg_default() })),
                "rad": object(json!({ "deg": arg_default(), "degHide": flagged(false), "e": arg() })),
                "nary": object(json!({
                    "chr": char_member(),
                    "limLoc": optional(words(&["undOvr", "subSup"])),
                    "grow": flagged(false),
                    "subHide": flagged(false),
                    "supHide": flagged(false),
                    "sub": arg_default(),
                    "sup": arg_default(),
                    "e": arg(),
                })),
                "delim": object(json!({
                    "beg": optional(char_member()),
                    "end": optional(char_member()),
                    "sep": optional(char_member()),
                    "grow": flagged(true),
                    "shpMatch": flagged(false),
                    "elems": array_of(arg()),
                })),
                "func": object(json!({ "name": arg(), "e": arg() })),
                "lim": object(json!({ "upper": boolean(), "e": arg(), "lim": arg() })),
                "acc": object(json!({ "chr": char_member(), "e": arg() })),
                "bar": object(json!({ "top": boolean(), "e": arg() })),
                "borderBox": object(json!({
                    "hide": defaulting(json!({ "tuple": [boolean(), boolean(), boolean(), boolean()] }), json!([false, false, false, false])),
                    "strike": defaulting(json!({ "tuple": [boolean(), boolean(), boolean(), boolean()] }), json!([false, false, false, false])),
                    "e": arg(),
                })),
                "boxed": object(json!({ "e": arg() })),
                "groupChr": object(json!({ "chr": char_member(), "top": boolean(), "e": arg() })),
                "eqArr": object(json!({ "rows": array_of(arg()) })),
                "matrix": object(json!({ "rows": array_of(array_of(arg())), "colJc": defaulting(array_of(words(&["center", "left", "right"])), json!([])) })),
                "phant": object(json!({ "show": flagged(true), "zeroWid": flagged(false), "zeroAsc": flagged(false), "zeroDesc": flagged(false), "e": arg() }))
            }
        }),
    );
}
