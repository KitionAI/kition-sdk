//! T1: a colour, in the form `KitDrawing` (DR7) describes one, with preset and system colours
//! added.

use serde::de::Error as _;
use serde::ser::SerializeTuple as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use super::quant;
use crate::model::Rgb;

/// The theme colour slots (DrawingML `ST_SchemeColorVal`): the twelve colours of a colour
/// scheme, the four the colour map maps (`bg1`, `tx1`, `bg2`, `tx2`), and `phClr`, the colour a
/// theme style is applied with.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SchemeSlot {
    Dk1,
    Lt1,
    Dk2,
    Lt2,
    Accent1,
    Accent2,
    Accent3,
    Accent4,
    Accent5,
    Accent6,
    Hlink,
    FolHlink,
    Bg1,
    Tx1,
    Bg2,
    Tx2,
    PhClr,
}

impl SchemeSlot {
    /// Every slot.
    pub const ALL: [SchemeSlot; 17] = [
        SchemeSlot::Dk1,
        SchemeSlot::Lt1,
        SchemeSlot::Dk2,
        SchemeSlot::Lt2,
        SchemeSlot::Accent1,
        SchemeSlot::Accent2,
        SchemeSlot::Accent3,
        SchemeSlot::Accent4,
        SchemeSlot::Accent5,
        SchemeSlot::Accent6,
        SchemeSlot::Hlink,
        SchemeSlot::FolHlink,
        SchemeSlot::Bg1,
        SchemeSlot::Tx1,
        SchemeSlot::Bg2,
        SchemeSlot::Tx2,
        SchemeSlot::PhClr,
    ];

    /// The twelve colours a colour scheme holds, in the order of `a:clrScheme`.
    pub const SCHEME: [SchemeSlot; 12] = [
        SchemeSlot::Dk1,
        SchemeSlot::Lt1,
        SchemeSlot::Dk2,
        SchemeSlot::Lt2,
        SchemeSlot::Accent1,
        SchemeSlot::Accent2,
        SchemeSlot::Accent3,
        SchemeSlot::Accent4,
        SchemeSlot::Accent5,
        SchemeSlot::Accent6,
        SchemeSlot::Hlink,
        SchemeSlot::FolHlink,
    ];

    /// Its name, as stored and as DrawingML writes it (`accent1`, `folHlink`).
    pub fn name(self) -> &'static str {
        match self {
            SchemeSlot::Dk1 => "dk1",
            SchemeSlot::Lt1 => "lt1",
            SchemeSlot::Dk2 => "dk2",
            SchemeSlot::Lt2 => "lt2",
            SchemeSlot::Accent1 => "accent1",
            SchemeSlot::Accent2 => "accent2",
            SchemeSlot::Accent3 => "accent3",
            SchemeSlot::Accent4 => "accent4",
            SchemeSlot::Accent5 => "accent5",
            SchemeSlot::Accent6 => "accent6",
            SchemeSlot::Hlink => "hlink",
            SchemeSlot::FolHlink => "folHlink",
            SchemeSlot::Bg1 => "bg1",
            SchemeSlot::Tx1 => "tx1",
            SchemeSlot::Bg2 => "bg2",
            SchemeSlot::Tx2 => "tx2",
            SchemeSlot::PhClr => "phClr",
        }
    }

    /// The slot named `name`.
    pub fn parse(name: &str) -> Option<SchemeSlot> {
        SchemeSlot::ALL.into_iter().find(|s| s.name() == name)
    }
}

/// What a colour starts from, before its transforms.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ColorBase {
    /// `{"rgb":"#RRGGBB"}`.
    Rgb(Rgb),
    /// `{"theme":"accent1"}`: a slot of the document's theme.
    Theme(SchemeSlot),
    /// `{"preset":"red"}`: a DrawingML preset colour name (`ST_PresetColorVal`).
    Preset(String),
    /// `{"system":"windowText","last":"#000000"}`: a system colour, with the value it had when
    /// the file was saved.
    System { name: String, last: Rgb },
    /// `{"auto":true}`: the application picks the colour (window text on the window background,
    /// or the theme's default), as a word processor's or a spreadsheet's automatic colour. It has
    /// no opacity and no transforms.
    Auto,
}

/// What a colour transform's amount is (`KitDrawing` DR-S2, `KitModel` M29).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ModAmount {
    /// No amount: `comp`, `inv`, `gray`, `gamma`, `invGamma`, written `[name]`.
    None,
    /// A ratio, as a fraction from `min` to `max` (1 is 100%).
    Ratio { min: f64, max: f64 },
    /// An angle in degrees, from `min` to `max`.
    Angle { min: f64, max: f64 },
    /// A direction in degrees, 0 to 360 (360 excluded).
    Direction,
}

impl ModAmount {
    /// The amount the transform named `name` takes; `None` for a name that is not a transform.
    /// `alpha` is not one: a colour's opacity is its `alpha` member.
    ///
    /// The ranges: `tint`, `shade` and the absolute `lum`, `sat`, `red`, `green`, `blue` are 0 to
    /// 1; the offsets (`lumOff`, `satOff`, `alphaOff`, `redOff`, `greenOff`, `blueOff`) are -1 to
    /// 1; the multipliers (`lumMod`, `satMod`, `hueMod`, `alphaMod`, `redMod`, `greenMod`,
    /// `blueMod`) are 0 to 10, since themes raise a saturation to 350%; `hue` is 0 to 360
    /// degrees, `hueOff` -360 to 360.
    pub fn of(name: &str) -> Option<ModAmount> {
        const UNIT: ModAmount = ModAmount::Ratio { min: 0.0, max: 1.0 };
        const OFFSET: ModAmount = ModAmount::Ratio { min: -1.0, max: 1.0 };
        const FACTOR: ModAmount = ModAmount::Ratio { min: 0.0, max: 10.0 };
        Some(match name {
            "comp" | "inv" | "gray" | "gamma" | "invGamma" => ModAmount::None,
            "tint" | "shade" | "lum" | "sat" | "red" | "green" | "blue" => UNIT,
            "lumOff" | "satOff" | "alphaOff" | "redOff" | "greenOff" | "blueOff" => OFFSET,
            "lumMod" | "satMod" | "hueMod" | "alphaMod" | "redMod" | "greenMod" | "blueMod" => FACTOR,
            "hue" => ModAmount::Direction,
            "hueOff" => ModAmount::Angle { min: -360.0, max: 360.0 },
            _ => return None,
        })
    }

    /// Whether `amount` lies in the range.
    fn admits(self, amount: f64) -> bool {
        match self {
            ModAmount::None => false,
            ModAmount::Ratio { min, max } => (min..=max).contains(&amount),
            ModAmount::Angle { min, max } => (min..=max).contains(&amount),
            ModAmount::Direction => (0.0..360.0).contains(&amount),
        }
    }

    /// The range in whole file units (1/100,000 or 1/60,000 degree), for clamping a value read
    /// from a file.
    fn unit_range(self) -> (i32, i32) {
        match self {
            ModAmount::None => (0, 0),
            ModAmount::Ratio { min, max } => (quant::to_i32(quant::fraction_units(min)), quant::to_i32(quant::fraction_units(max))),
            ModAmount::Angle { min, max } => (quant::to_i32(quant::angle_offset_units(min)), quant::to_i32(quant::angle_offset_units(max))),
            ModAmount::Direction => (0, 21_599_999),
        }
    }
}

/// One colour transform (`KitDrawing` DR7, DR-S2). Written `[name, amount]` with the amount in
/// `KitModel` M29's units: a ratio as a fraction (`["lumMod", 0.75]` is 75%), an angle in
/// degrees (`["hueOff", -30.0]`). The transforms without an amount are written `[name]`
/// (`["comp"]`). An amount outside its range ([`ModAmount::of`]) is refused, so a value in a
/// file format's unit (`75000`) fails instead of being misread. The opacity is not a
/// transform: it is the colour's `alpha` member (DR-S3).
///
/// A transform holds its amount on the grid an Office file holds it ([`quant`]): whole
/// 1/100,000 for a ratio, whole 1/60,000 degree for an angle. [`ColorMod::units`] is that whole
/// number, [`ColorMod::amount`] the stored amount.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ColorMod {
    /// Towards white: 1 keeps the colour, 0 is white.
    Tint(i32),
    /// Towards black: 1 keeps the colour, 0 is black.
    Shade(i32),
    /// The complement (hue turned 180 degrees).
    Comp,
    /// The inverse.
    Inv,
    /// Grey of the same luminance.
    Gray,
    AlphaOff(i32),
    AlphaMod(i32),
    /// The hue set to an angle; 1/60,000 degree.
    Hue(i32),
    /// The hue turned; 1/60,000 degree.
    HueOff(i32),
    HueMod(i32),
    Sat(i32),
    SatOff(i32),
    SatMod(i32),
    Lum(i32),
    LumOff(i32),
    LumMod(i32),
    Red(i32),
    RedOff(i32),
    RedMod(i32),
    Green(i32),
    GreenOff(i32),
    GreenMod(i32),
    Blue(i32),
    BlueOff(i32),
    BlueMod(i32),
    /// The sRGB gamma applied.
    Gamma,
    /// The sRGB gamma removed.
    InvGamma,
}

impl ColorMod {
    /// Its name, as stored and as DrawingML writes it.
    pub fn name(&self) -> &'static str {
        match self {
            ColorMod::Tint(_) => "tint",
            ColorMod::Shade(_) => "shade",
            ColorMod::Comp => "comp",
            ColorMod::Inv => "inv",
            ColorMod::Gray => "gray",
            ColorMod::AlphaOff(_) => "alphaOff",
            ColorMod::AlphaMod(_) => "alphaMod",
            ColorMod::Hue(_) => "hue",
            ColorMod::HueOff(_) => "hueOff",
            ColorMod::HueMod(_) => "hueMod",
            ColorMod::Sat(_) => "sat",
            ColorMod::SatOff(_) => "satOff",
            ColorMod::SatMod(_) => "satMod",
            ColorMod::Lum(_) => "lum",
            ColorMod::LumOff(_) => "lumOff",
            ColorMod::LumMod(_) => "lumMod",
            ColorMod::Red(_) => "red",
            ColorMod::RedOff(_) => "redOff",
            ColorMod::RedMod(_) => "redMod",
            ColorMod::Green(_) => "green",
            ColorMod::GreenOff(_) => "greenOff",
            ColorMod::GreenMod(_) => "greenMod",
            ColorMod::Blue(_) => "blue",
            ColorMod::BlueOff(_) => "blueOff",
            ColorMod::BlueMod(_) => "blueMod",
            ColorMod::Gamma => "gamma",
            ColorMod::InvGamma => "invGamma",
        }
    }

    /// Its value as DrawingML writes it (`val`: 1/100,000 for a ratio, 1/60,000 degree for an
    /// angle); `None` for the transforms without one.
    pub fn units(&self) -> Option<i32> {
        match *self {
            ColorMod::Tint(v)
            | ColorMod::Shade(v)
            | ColorMod::AlphaOff(v)
            | ColorMod::AlphaMod(v)
            | ColorMod::Hue(v)
            | ColorMod::HueOff(v)
            | ColorMod::HueMod(v)
            | ColorMod::Sat(v)
            | ColorMod::SatOff(v)
            | ColorMod::SatMod(v)
            | ColorMod::Lum(v)
            | ColorMod::LumOff(v)
            | ColorMod::LumMod(v)
            | ColorMod::Red(v)
            | ColorMod::RedOff(v)
            | ColorMod::RedMod(v)
            | ColorMod::Green(v)
            | ColorMod::GreenOff(v)
            | ColorMod::GreenMod(v)
            | ColorMod::Blue(v)
            | ColorMod::BlueOff(v)
            | ColorMod::BlueMod(v) => Some(v),
            ColorMod::Comp | ColorMod::Inv | ColorMod::Gray | ColorMod::Gamma | ColorMod::InvGamma => None,
        }
    }

    /// Its amount as stored: a fraction, or degrees for `hue` and `hueOff`; `None` for the
    /// transforms without one.
    pub fn amount(&self) -> Option<f64> {
        let units = f64::from(self.units()?);
        Some(match self {
            ColorMod::Hue(_) | ColorMod::HueOff(_) => units / 60_000.0,
            _ => units / 100_000.0,
        })
    }

    /// The transform named `name` with `units` as DrawingML writes its `val` (ignored for the
    /// transforms without one), clamped to the transform's range, as a reader of an Office file
    /// takes it. `None` for a name that is not a transform, and for `alpha` (a colour's opacity
    /// is its `alpha` member).
    pub fn from_units(name: &str, units: i32) -> Option<ColorMod> {
        let (lo, hi) = ModAmount::of(name)?.unit_range();
        let v = units.clamp(lo, hi);
        Some(match name {
            "tint" => ColorMod::Tint(v),
            "shade" => ColorMod::Shade(v),
            "comp" => ColorMod::Comp,
            "inv" => ColorMod::Inv,
            "gray" => ColorMod::Gray,
            "alphaOff" => ColorMod::AlphaOff(v),
            "alphaMod" => ColorMod::AlphaMod(v),
            "hue" => ColorMod::Hue(v),
            "hueOff" => ColorMod::HueOff(v),
            "hueMod" => ColorMod::HueMod(v),
            "sat" => ColorMod::Sat(v),
            "satOff" => ColorMod::SatOff(v),
            "satMod" => ColorMod::SatMod(v),
            "lum" => ColorMod::Lum(v),
            "lumOff" => ColorMod::LumOff(v),
            "lumMod" => ColorMod::LumMod(v),
            "red" => ColorMod::Red(v),
            "redOff" => ColorMod::RedOff(v),
            "redMod" => ColorMod::RedMod(v),
            "green" => ColorMod::Green(v),
            "greenOff" => ColorMod::GreenOff(v),
            "greenMod" => ColorMod::GreenMod(v),
            "blue" => ColorMod::Blue(v),
            "blueOff" => ColorMod::BlueOff(v),
            "blueMod" => ColorMod::BlueMod(v),
            "gamma" => ColorMod::Gamma,
            "invGamma" => ColorMod::InvGamma,
            _ => return None,
        })
    }

    /// The transform named `name` with `amount` in M29's units (a fraction; degrees for `hue`
    /// and `hueOff`), as a stored value or a command parameter gives it: `None` for the
    /// transforms without an amount. The amount is put on the file's grid. Refused, with the
    /// reason: a name that is not a transform, `alpha`, a missing or extra amount, an amount
    /// outside the transform's range.
    pub fn parse(name: &str, amount: Option<f64>) -> Result<ColorMod, String> {
        if name == "alpha" {
            return Err("a colour's opacity is its `alpha` member, not a transform".into());
        }
        let Some(kind) = ModAmount::of(name) else { return Err(format!("`{name}` is not a colour transform")) };
        let units = match (kind, amount) {
            (ModAmount::None, None) => 0,
            (ModAmount::None, Some(_)) => return Err(format!("`{name}` takes no amount: write `[\"{name}\"]`")),
            (_, None) => return Err(format!("`{name}` needs an amount: `[\"{name}\", amount]`")),
            (_, Some(a)) if !a.is_finite() || !kind.admits(a) => {
                return Err(match kind {
                    ModAmount::Ratio { min, max } => {
                        format!("`{name}` takes a fraction from {min} to {max} (0.75 is 75%), not {a}")
                    }
                    ModAmount::Angle { min, max } => format!("`{name}` takes degrees from {min} to {max}, not {a}"),
                    ModAmount::Direction => format!("`{name}` takes degrees from 0 to 360 (360 excluded), not {a}"),
                    ModAmount::None => format!("`{name}` takes no amount"),
                });
            }
            (ModAmount::Angle { .. } | ModAmount::Direction, Some(a)) => quant::to_i32(quant::angle_offset_units(a)),
            (_, Some(a)) => quant::to_i32(quant::fraction_units(a)),
        };
        ColorMod::from_units(name, units).ok_or_else(|| format!("`{name}` is not a colour transform"))
    }
}

impl Serialize for ColorMod {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self.amount() {
            Some(amount) => {
                let mut t = s.serialize_tuple(2)?;
                t.serialize_element(self.name())?;
                t.serialize_element(&amount)?;
                t.end()
            }
            None => {
                let mut t = s.serialize_tuple(1)?;
                t.serialize_element(self.name())?;
                t.end()
            }
        }
    }
}

/// A colour transform as written, before its name and amount are checked: `[name]` or
/// `[name, amount]`. The drawing description reads one with this and folds an `alpha`
/// transform into the colour's opacity.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct RawMod {
    pub name: String,
    pub amount: Option<f64>,
}

impl<'de> Deserialize<'de> for RawMod {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let items = Vec::<serde_json::Value>::deserialize(d)?;
        let shape = || D::Error::custom("a colour transform is `[name]` or `[name, amount]`");
        match items.as_slice() {
            [serde_json::Value::String(name)] => Ok(RawMod { name: name.clone(), amount: None }),
            [serde_json::Value::String(name), amount] => Ok(RawMod { name: name.clone(), amount: Some(amount.as_f64().ok_or_else(shape)?) }),
            _ => Err(shape()),
        }
    }
}

impl<'de> Deserialize<'de> for ColorMod {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let raw = RawMod::deserialize(d)?;
        ColorMod::parse(&raw.name, raw.amount).map_err(D::Error::custom)
    }
}

/// `mods` as written, with an `alpha` transform folded into `alpha` (DR-S3: a writer never
/// writes one; the drawing description takes one from a command). Refused: a colour with an
/// `alpha` member and an `alpha` transform, or an opacity outside 0 to 1.
pub(crate) fn fold_alpha(raw: Vec<RawMod>, alpha: &mut Option<f64>) -> Result<Vec<ColorMod>, String> {
    let mut mods = Vec::with_capacity(raw.len());
    for m in raw {
        if m.name == "alpha" {
            let Some(a) = m.amount.filter(|a| (0.0..=1.0).contains(a)) else {
                return Err("an `alpha` transform takes a fraction from 0 to 1".into());
            };
            if alpha.is_some() {
                return Err("a colour with two opacities (`alpha` and an `alpha` transform)".into());
            }
            *alpha = Some(quant::fraction(a));
            continue;
        }
        mods.push(ColorMod::parse(&m.name, m.amount)?);
    }
    Ok(mods)
}

/// A colour: a base, its opacity, and its transforms. Written as the base's key (`rgb`, `theme`,
/// `preset`, or `system` with `last`), then `alpha` when it is below 1, then `mods` when there
/// are any: `{"theme":"accent1","alpha":0.5,"mods":[["lumMod",0.75]]}`. One colour has one
/// encoding (`KitDrawing` DR-S3): an opaque colour has no `alpha` (an `alpha` of 1 reads as
/// none and is not written), and the opacity is never a transform.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "ColorRepr", into = "ColorRepr")]
pub struct Color {
    pub base: ColorBase,
    /// Opacity, 0 (clear) to 1 (opaque, not included); `None` is opaque.
    pub alpha: Option<f64>,
    pub mods: Vec<ColorMod>,
}

impl Color {
    pub fn rgb(rgb: Rgb) -> Color {
        Color { base: ColorBase::Rgb(rgb), alpha: None, mods: Vec::new() }
    }
    pub fn theme(slot: SchemeSlot) -> Color {
        Color { base: ColorBase::Theme(slot), alpha: None, mods: Vec::new() }
    }
    pub fn preset(name: &str) -> Color {
        Color { base: ColorBase::Preset(name.into()), alpha: None, mods: Vec::new() }
    }
    pub fn system(name: &str, last: Rgb) -> Color {
        Color { base: ColorBase::System { name: name.into(), last }, alpha: None, mods: Vec::new() }
    }
    /// The automatic colour, `{"auto":true}`.
    pub fn auto() -> Color {
        Color { base: ColorBase::Auto, alpha: None, mods: Vec::new() }
    }
    /// Whether the application picks the colour.
    pub fn is_auto(&self) -> bool {
        self.base == ColorBase::Auto
    }
    /// The colour with one more transform.
    pub fn with(mut self, m: ColorMod) -> Color {
        self.mods.push(m);
        self
    }
    /// The colour with opacity `alpha`, put on the file's grid (1/100,000); 1 is no `alpha`.
    pub fn with_alpha(mut self, alpha: f64) -> Color {
        self.alpha = Some(quant::fraction(alpha)).filter(|a| *a < 1.0);
        self
    }
    /// Its opacity (1 when not set).
    pub fn opacity(&self) -> f64 {
        self.alpha.unwrap_or(1.0)
    }
}

/// [`Color`] as written.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ColorRepr {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rgb: Option<Rgb>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    theme: Option<SchemeSlot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    preset: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    system: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last: Option<Rgb>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    auto: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alpha: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    mods: Vec<ColorMod>,
}

impl From<Color> for ColorRepr {
    fn from(c: Color) -> ColorRepr {
        let alpha = c.alpha.filter(|a| *a < 1.0);
        let mut r = ColorRepr { rgb: None, theme: None, preset: None, system: None, last: None, auto: None, alpha, mods: c.mods };
        match c.base {
            ColorBase::Rgb(rgb) => r.rgb = Some(rgb),
            ColorBase::Theme(slot) => r.theme = Some(slot),
            ColorBase::Preset(name) => r.preset = Some(name),
            ColorBase::System { name, last } => {
                r.system = Some(name);
                r.last = Some(last);
            }
            // An automatic colour is written alone: it has no opacity and no transforms.
            ColorBase::Auto => {
                r.auto = Some(true);
                r.alpha = None;
                r.mods = Vec::new();
            }
        }
        r
    }
}

impl TryFrom<ColorRepr> for Color {
    type Error = String;
    fn try_from(r: ColorRepr) -> Result<Color, String> {
        let base = match (r.rgb, r.theme, r.preset, r.system, r.last, r.auto) {
            (Some(rgb), None, None, None, None, None) => ColorBase::Rgb(rgb),
            (None, Some(slot), None, None, None, None) => ColorBase::Theme(slot),
            (None, None, Some(name), None, None, None) => ColorBase::Preset(name),
            (None, None, None, Some(name), Some(last), None) => ColorBase::System { name, last },
            (None, None, None, Some(_), None, None) => return Err("a system colour needs `last`".into()),
            (None, None, None, None, None, Some(true)) => {
                if r.alpha.is_some() || !r.mods.is_empty() {
                    return Err("an automatic colour has no `alpha` and no `mods`".into());
                }
                ColorBase::Auto
            }
            (None, None, None, None, None, Some(false)) => return Err("`auto` is only ever `true`; leave it out".into()),
            _ => return Err("a colour has exactly one of `rgb`, `theme`, `preset`, `system` (with `last`) or `auto`".into()),
        };
        if r.alpha.is_some_and(|a| !(0.0..=1.0).contains(&a)) {
            return Err("a colour's `alpha` is 0 to 1".into());
        }
        Ok(Color { base, alpha: r.alpha.filter(|a| *a < 1.0), mods: r.mods })
    }
}

/// The value of a DrawingML preset colour name, for the names this crate knows (the CSS-like
/// basic colours); `None` for the others.
pub fn preset_rgb(name: &str) -> Option<Rgb> {
    let (r, g, b) = match name {
        "black" => (0, 0, 0),
        "white" => (255, 255, 255),
        "red" => (255, 0, 0),
        "green" => (0, 128, 0),
        "lime" => (0, 255, 0),
        "blue" => (0, 0, 255),
        "yellow" => (255, 255, 0),
        "cyan" | "aqua" => (0, 255, 255),
        "magenta" | "fuchsia" => (255, 0, 255),
        "gray" | "grey" => (128, 128, 128),
        "silver" => (192, 192, 192),
        "maroon" => (128, 0, 0),
        "navy" => (0, 0, 128),
        "olive" => (128, 128, 0),
        "purple" => (128, 0, 128),
        "teal" => (0, 128, 128),
        "orange" => (255, 165, 0),
        "pink" => (255, 192, 203),
        "brown" => (165, 42, 42),
        "gold" => (255, 215, 0),
        "ltGray" | "lightGray" => (211, 211, 211),
        "dkGray" | "darkGray" => (169, 169, 169),
        _ => return None,
    };
    Some(Rgb(r, g, b))
}
