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
}

/// One colour transform, with its value as DrawingML writes it (`KitDrawing` DR7): a
/// percentage in thousandths (`["lumMod", 75000]` is 75%), and 1/60,000 degree for `hueOff`.
/// Written `[name, value]`; the transforms without a value (`comp`, `inv`, `gray`) are written
/// with 0. The opacity is not a transform: it is the colour's `alpha` member.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ColorMod {
    /// Towards white: 100000 keeps the colour, 0 is white.
    Tint(i32),
    /// Towards black: 100000 keeps the colour, 0 is black.
    Shade(i32),
    LumMod(i32),
    LumOff(i32),
    SatMod(i32),
    SatOff(i32),
    HueMod(i32),
    /// 1/60,000 degree.
    HueOff(i32),
    AlphaMod(i32),
    AlphaOff(i32),
    /// The complement (hue turned 180 degrees).
    Comp,
    /// The inverse.
    Inv,
    /// Grey of the same luminance.
    Gray,
    RedMod(i32),
    GreenMod(i32),
    BlueMod(i32),
}

impl ColorMod {
    /// Its name, as stored and as DrawingML writes it.
    pub fn name(&self) -> &'static str {
        match self {
            ColorMod::Tint(_) => "tint",
            ColorMod::Shade(_) => "shade",
            ColorMod::LumMod(_) => "lumMod",
            ColorMod::LumOff(_) => "lumOff",
            ColorMod::SatMod(_) => "satMod",
            ColorMod::SatOff(_) => "satOff",
            ColorMod::HueMod(_) => "hueMod",
            ColorMod::HueOff(_) => "hueOff",
            ColorMod::AlphaMod(_) => "alphaMod",
            ColorMod::AlphaOff(_) => "alphaOff",
            ColorMod::Comp => "comp",
            ColorMod::Inv => "inv",
            ColorMod::Gray => "gray",
            ColorMod::RedMod(_) => "redMod",
            ColorMod::GreenMod(_) => "greenMod",
            ColorMod::BlueMod(_) => "blueMod",
        }
    }

    /// Its value as written (0 for the transforms without one).
    pub fn value(&self) -> i32 {
        match *self {
            ColorMod::Tint(v)
            | ColorMod::Shade(v)
            | ColorMod::LumMod(v)
            | ColorMod::LumOff(v)
            | ColorMod::SatMod(v)
            | ColorMod::SatOff(v)
            | ColorMod::HueMod(v)
            | ColorMod::HueOff(v)
            | ColorMod::AlphaMod(v)
            | ColorMod::AlphaOff(v)
            | ColorMod::RedMod(v)
            | ColorMod::GreenMod(v)
            | ColorMod::BlueMod(v) => v,
            ColorMod::Comp | ColorMod::Inv | ColorMod::Gray => 0,
        }
    }

    /// The transform named `name` with value `value` as DrawingML writes it; `None` for a name
    /// that is not a transform, and for `alpha` (a colour's opacity is its `alpha` member).
    pub fn named(name: &str, value: i32) -> Option<ColorMod> {
        Some(match name {
            "tint" => ColorMod::Tint(value),
            "shade" => ColorMod::Shade(value),
            "lumMod" => ColorMod::LumMod(value),
            "lumOff" => ColorMod::LumOff(value),
            "satMod" => ColorMod::SatMod(value),
            "satOff" => ColorMod::SatOff(value),
            "hueMod" => ColorMod::HueMod(value),
            "hueOff" => ColorMod::HueOff(value),
            "alphaMod" => ColorMod::AlphaMod(value),
            "alphaOff" => ColorMod::AlphaOff(value),
            "comp" => ColorMod::Comp,
            "inv" => ColorMod::Inv,
            "gray" => ColorMod::Gray,
            "redMod" => ColorMod::RedMod(value),
            "greenMod" => ColorMod::GreenMod(value),
            "blueMod" => ColorMod::BlueMod(value),
            _ => return None,
        })
    }

    /// The transform named `name` with an amount in N3's units: a fraction (0.75 for 75%), or
    /// degrees for `hueOff`. The value is put on the file's grid.
    pub fn from_amount(name: &str, amount: f64) -> Option<ColorMod> {
        let units = if name == "hueOff" { quant::angle_offset_units(amount) } else { quant::fraction_units(amount) };
        ColorMod::named(name, quant::to_i32(units))
    }

    /// Its amount in N3's units: a fraction, or degrees for `hueOff` (0 for the transforms
    /// without a value).
    pub fn amount(&self) -> f64 {
        match self {
            ColorMod::HueOff(v) => f64::from(*v) / 60_000.0,
            other => f64::from(other.value()) / 100_000.0,
        }
    }
}

impl Serialize for ColorMod {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut t = s.serialize_tuple(2)?;
        t.serialize_element(self.name())?;
        t.serialize_element(&self.value())?;
        t.end()
    }
}

impl<'de> Deserialize<'de> for ColorMod {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let (name, value) = <(String, i32)>::deserialize(d)?;
        if name == "alpha" {
            return Err(D::Error::custom("a colour's opacity is its `alpha` member, not a transform"));
        }
        ColorMod::named(&name, value).ok_or_else(|| D::Error::custom(format!("`{name}` is not a colour transform")))
    }
}

/// A colour: a base, its opacity, and its transforms. Written as the base's key (`rgb`, `theme`,
/// `preset`, or `system` with `last`), then `alpha` when it is set, then `mods` when there are
/// any: `{"theme":"accent1","alpha":0.5,"mods":[["lumMod",75000]]}`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "ColorRepr", into = "ColorRepr")]
pub struct Color {
    pub base: ColorBase,
    /// Opacity, 0 (clear) to 1 (opaque); `None` is opaque.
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
    /// The colour with one more transform.
    pub fn with(mut self, m: ColorMod) -> Color {
        self.mods.push(m);
        self
    }
    /// The colour with opacity `alpha`, put on the file's grid (1/100,000).
    pub fn with_alpha(mut self, alpha: f64) -> Color {
        self.alpha = Some(quant::fraction(alpha));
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
    alpha: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    mods: Vec<ColorMod>,
}

impl From<Color> for ColorRepr {
    fn from(c: Color) -> ColorRepr {
        let mut r = ColorRepr { rgb: None, theme: None, preset: None, system: None, last: None, alpha: c.alpha, mods: c.mods };
        match c.base {
            ColorBase::Rgb(rgb) => r.rgb = Some(rgb),
            ColorBase::Theme(slot) => r.theme = Some(slot),
            ColorBase::Preset(name) => r.preset = Some(name),
            ColorBase::System { name, last } => {
                r.system = Some(name);
                r.last = Some(last);
            }
        }
        r
    }
}

impl TryFrom<ColorRepr> for Color {
    type Error = String;
    fn try_from(r: ColorRepr) -> Result<Color, String> {
        let base = match (r.rgb, r.theme, r.preset, r.system, r.last) {
            (Some(rgb), None, None, None, None) => ColorBase::Rgb(rgb),
            (None, Some(slot), None, None, None) => ColorBase::Theme(slot),
            (None, None, Some(name), None, None) => ColorBase::Preset(name),
            (None, None, None, Some(name), Some(last)) => ColorBase::System { name, last },
            (None, None, None, Some(_), None) => return Err("a system colour needs `last`".into()),
            _ => return Err("a colour has exactly one of `rgb`, `theme`, `preset` or `system` (with `last`)".into()),
        };
        if r.alpha.is_some_and(|a| !(0.0..=1.0).contains(&a)) {
            return Err("a colour's `alpha` is 0 to 1".into());
        }
        Ok(Color { base, alpha: r.alpha, mods: r.mods })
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
