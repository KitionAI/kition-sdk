//! T5: themes, colour maps, and a shape's references into its theme.

use std::collections::BTreeMap;

use serde::de::Error as _;
use serde::ser::SerializeMap as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use super::color::{Color, SchemeSlot};
use super::effects::Effects;
use super::fill::Fill;
use super::line::Line;
use crate::model::Rgb;

/// A theme: its colours, fonts and format scheme.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Theme {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub name: String,
    pub colors: ColorScheme,
    pub fonts: FontScheme,
    #[serde(skip_serializing_if = "FormatScheme::is_empty")]
    pub format: FormatScheme,
    /// Theme XML the members above do not hold (object defaults, extra colour lists,
    /// extensions), kept as read and written back unchanged.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_extra: Option<String>,
    /// Scheme colours the file gave as system colours (`a:sysClr`). A slot is written back as its
    /// system colour while it still holds the colour saved with it (`last`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub system_colors: Vec<SystemColor>,
}

impl Theme {
    /// The system colour a scheme slot is written as: its [`SystemColor`] while the slot still
    /// holds the colour saved with it.
    pub fn system_color(&self, slot: SchemeSlot) -> Option<&SystemColor> {
        self.system_colors.iter().find(|c| c.slot == slot && Some(c.last) == self.colors.get(slot))
    }
}

/// A scheme colour that names a system colour (`a:sysClr`), see [`Theme::system_colors`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemColor {
    pub slot: SchemeSlot,
    /// The system colour (`windowText`, `window`…).
    pub name: String,
    /// The colour it had when the file was saved.
    pub last: Rgb,
}

/// The twelve colours of a theme, by slot. All twelve are written; one left out when read takes
/// the default scheme's colour.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ColorScheme {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub name: String,
    pub dk1: Rgb,
    pub lt1: Rgb,
    pub dk2: Rgb,
    pub lt2: Rgb,
    pub accent1: Rgb,
    pub accent2: Rgb,
    pub accent3: Rgb,
    pub accent4: Rgb,
    pub accent5: Rgb,
    pub accent6: Rgb,
    pub hlink: Rgb,
    pub fol_hlink: Rgb,
}

impl Default for ColorScheme {
    /// Kition's own default colours.
    fn default() -> Self {
        ColorScheme {
            name: String::new(),
            dk1: Rgb(0x00, 0x00, 0x00),
            lt1: Rgb(0xFF, 0xFF, 0xFF),
            dk2: Rgb(0x1E, 0x2B, 0x3C),
            lt2: Rgb(0xED, 0xEB, 0xE7),
            accent1: Rgb(0x2E, 0x6F, 0xD8),
            accent2: Rgb(0xF2, 0x6B, 0x1D),
            accent3: Rgb(0x2E, 0xA3, 0x6F),
            accent4: Rgb(0x8A, 0x5C, 0xD8),
            accent5: Rgb(0xD8, 0x3F, 0x6B),
            accent6: Rgb(0xE3, 0xB2, 0x1C),
            hlink: Rgb(0x2E, 0x6F, 0xD8),
            fol_hlink: Rgb(0x7A, 0x5B, 0xA6),
        }
    }
}

impl ColorScheme {
    /// The colour of one of the twelve scheme slots; `None` for the mapped slots (`bg1`, `tx1`…)
    /// and `phClr`, which [`ColorScheme::resolve`] resolves.
    pub fn get(&self, slot: SchemeSlot) -> Option<Rgb> {
        Some(match slot {
            SchemeSlot::Dk1 => self.dk1,
            SchemeSlot::Lt1 => self.lt1,
            SchemeSlot::Dk2 => self.dk2,
            SchemeSlot::Lt2 => self.lt2,
            SchemeSlot::Accent1 => self.accent1,
            SchemeSlot::Accent2 => self.accent2,
            SchemeSlot::Accent3 => self.accent3,
            SchemeSlot::Accent4 => self.accent4,
            SchemeSlot::Accent5 => self.accent5,
            SchemeSlot::Accent6 => self.accent6,
            SchemeSlot::Hlink => self.hlink,
            SchemeSlot::FolHlink => self.fol_hlink,
            SchemeSlot::Bg1 | SchemeSlot::Tx1 | SchemeSlot::Bg2 | SchemeSlot::Tx2 | SchemeSlot::PhClr => return None,
        })
    }
    /// Sets one of the twelve scheme slots; the others are ignored.
    pub fn set(&mut self, slot: SchemeSlot, c: Rgb) {
        let field = match slot {
            SchemeSlot::Dk1 => &mut self.dk1,
            SchemeSlot::Lt1 => &mut self.lt1,
            SchemeSlot::Dk2 => &mut self.dk2,
            SchemeSlot::Lt2 => &mut self.lt2,
            SchemeSlot::Accent1 => &mut self.accent1,
            SchemeSlot::Accent2 => &mut self.accent2,
            SchemeSlot::Accent3 => &mut self.accent3,
            SchemeSlot::Accent4 => &mut self.accent4,
            SchemeSlot::Accent5 => &mut self.accent5,
            SchemeSlot::Accent6 => &mut self.accent6,
            SchemeSlot::Hlink => &mut self.hlink,
            SchemeSlot::FolHlink => &mut self.fol_hlink,
            SchemeSlot::Bg1 | SchemeSlot::Tx1 | SchemeSlot::Bg2 | SchemeSlot::Tx2 | SchemeSlot::PhClr => return,
        };
        *field = c;
    }
    /// The colour a slot stands for under `map`; `phClr` is `placeholder` (the colour a theme
    /// style is applied with), accent 1 without one.
    pub fn resolve(&self, slot: SchemeSlot, map: &ColorMap, placeholder: Option<Rgb>) -> Rgb {
        let slot = match slot {
            SchemeSlot::PhClr => return placeholder.unwrap_or(self.accent1),
            other => map.map(other),
        };
        self.get(slot).unwrap_or(self.dk1)
    }
}

/// The colour map (`p:clrMap`, `w:clrSchemeMapping`): which scheme colour each mapped slot and
/// each scheme slot stands for. Written as the entries that differ from the default map
/// (`bg1` → `lt1`, `tx1` → `dk1`, `bg2` → `lt2`, `tx2` → `dk2`, every other slot itself):
/// `{"bg1":"dk1","tx1":"lt1"}` for a dark background.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ColorMap {
    pub bg1: SchemeSlot,
    pub tx1: SchemeSlot,
    pub bg2: SchemeSlot,
    pub tx2: SchemeSlot,
    pub accent1: SchemeSlot,
    pub accent2: SchemeSlot,
    pub accent3: SchemeSlot,
    pub accent4: SchemeSlot,
    pub accent5: SchemeSlot,
    pub accent6: SchemeSlot,
    pub hlink: SchemeSlot,
    pub fol_hlink: SchemeSlot,
}

impl Default for ColorMap {
    fn default() -> Self {
        ColorMap {
            bg1: SchemeSlot::Lt1,
            tx1: SchemeSlot::Dk1,
            bg2: SchemeSlot::Lt2,
            tx2: SchemeSlot::Dk2,
            accent1: SchemeSlot::Accent1,
            accent2: SchemeSlot::Accent2,
            accent3: SchemeSlot::Accent3,
            accent4: SchemeSlot::Accent4,
            accent5: SchemeSlot::Accent5,
            accent6: SchemeSlot::Accent6,
            hlink: SchemeSlot::Hlink,
            fol_hlink: SchemeSlot::FolHlink,
        }
    }
}

impl ColorMap {
    /// The map's entries: the slot mapped, and what it maps to.
    pub fn entries(&self) -> [(SchemeSlot, SchemeSlot); 12] {
        [
            (SchemeSlot::Bg1, self.bg1),
            (SchemeSlot::Tx1, self.tx1),
            (SchemeSlot::Bg2, self.bg2),
            (SchemeSlot::Tx2, self.tx2),
            (SchemeSlot::Accent1, self.accent1),
            (SchemeSlot::Accent2, self.accent2),
            (SchemeSlot::Accent3, self.accent3),
            (SchemeSlot::Accent4, self.accent4),
            (SchemeSlot::Accent5, self.accent5),
            (SchemeSlot::Accent6, self.accent6),
            (SchemeSlot::Hlink, self.hlink),
            (SchemeSlot::FolHlink, self.fol_hlink),
        ]
    }

    fn entry_mut(&mut self, slot: SchemeSlot) -> Option<&mut SchemeSlot> {
        Some(match slot {
            SchemeSlot::Bg1 => &mut self.bg1,
            SchemeSlot::Tx1 => &mut self.tx1,
            SchemeSlot::Bg2 => &mut self.bg2,
            SchemeSlot::Tx2 => &mut self.tx2,
            SchemeSlot::Accent1 => &mut self.accent1,
            SchemeSlot::Accent2 => &mut self.accent2,
            SchemeSlot::Accent3 => &mut self.accent3,
            SchemeSlot::Accent4 => &mut self.accent4,
            SchemeSlot::Accent5 => &mut self.accent5,
            SchemeSlot::Accent6 => &mut self.accent6,
            SchemeSlot::Hlink => &mut self.hlink,
            SchemeSlot::FolHlink => &mut self.fol_hlink,
            SchemeSlot::Dk1 | SchemeSlot::Lt1 | SchemeSlot::Dk2 | SchemeSlot::Lt2 | SchemeSlot::PhClr => return None,
        })
    }

    /// The scheme slot `slot` stands for (`dk1` … `folHlink`, and `phClr` as itself).
    pub fn map(&self, slot: SchemeSlot) -> SchemeSlot {
        self.entries().into_iter().find(|(from, _)| *from == slot).map_or(slot, |(_, to)| to)
    }

    /// Whether it is the default map.
    pub fn is_default(&self) -> bool {
        *self == ColorMap::default()
    }
}

impl Serialize for ColorMap {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let default = ColorMap::default().entries();
        let changed: Vec<(SchemeSlot, SchemeSlot)> = self.entries().into_iter().zip(default).filter(|(e, d)| e != d).map(|(e, _)| e).collect();
        let mut map = s.serialize_map(Some(changed.len()))?;
        for (from, to) in changed {
            map.serialize_entry(from.name(), &to)?;
        }
        map.end()
    }
}

impl<'de> Deserialize<'de> for ColorMap {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let entries = BTreeMap::<String, SchemeSlot>::deserialize(d)?;
        let mut map = ColorMap::default();
        for (key, to) in entries {
            let entry = SchemeSlot::parse(&key).and_then(|from| map.entry_mut(from));
            let Some(entry) = entry else { return Err(D::Error::custom(format!("`{key}` is not a slot a colour map maps"))) };
            *entry = to;
        }
        Ok(map)
    }
}

/// A theme's fonts: for headings (`major`) and body text (`minor`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FontScheme {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub name: String,
    pub major: FontSet,
    pub minor: FontSet,
}

/// One set of theme fonts: Latin, East Asian (`ea`), complex script (`cs`), and per-script
/// fonts, in the theme's order. Empty names are left out.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FontSet {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub latin: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub ea: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub cs: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub scripts: Vec<ScriptFont>,
}

impl FontSet {
    /// The typeface the theme gives `script` (`"Arab"`), if any.
    pub fn script(&self, script: &str) -> Option<&str> {
        self.scripts.iter().find(|f| f.script.eq_ignore_ascii_case(script) && !f.typeface.is_empty()).map(|f| f.typeface.as_str())
    }
}

/// A theme font for one script (an ISO 15924 tag such as `Arab`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptFont {
    pub script: String,
    pub typeface: String,
}

/// The theme's style matrix: three fills, lines and effects (subtle, moderate, intense; style
/// index 1 to 3) and three background fills (index 1001 to 1003).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FormatScheme {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub fills: Vec<Fill>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub lines: Vec<Line>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub effects: Vec<Effects>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub bg_fills: Vec<Fill>,
}

impl FormatScheme {
    pub fn is_empty(&self) -> bool {
        *self == FormatScheme::default()
    }
}

/// A shape's references into its theme's style matrix and fonts (`p:style`, `wps:style`,
/// `xdr:style`): which fill, line and effect to use, in which colour, and the theme font and
/// colour of its text.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShapeStyle {
    pub line_ref: StyleRef,
    pub fill_ref: StyleRef,
    pub effect_ref: StyleRef,
    pub font_ref: FontRef,
}

/// An entry of the style matrix (`idx`: 0 none, 1 to 3, or 1001 to 1003 for background fills)
/// applied with `color` as its `phClr`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleRef {
    pub idx: u32,
    pub color: Color,
}

/// The theme font of a shape's text and, when given, its colour.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontRef {
    pub idx: FontCollection,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<Color>,
}

/// Which theme fonts (`ST_FontCollectionIndex`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FontCollection {
    Major,
    #[default]
    Minor,
    None,
}
