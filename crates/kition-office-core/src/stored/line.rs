//! T3: a line (an outline, a connector, a border drawn with a pen), in the form `KitDrawing`
//! (DR7) describes a stroke, with the pen's other members added.

use serde::{Deserialize, Serialize};

use super::color::Color;
use super::fill::Fill;

/// A pen. Every member is optional: one left out is inherited (from the theme style, the
/// placeholder, the default line).
///
/// Written as `KitDrawing` writes a stroke: `{"none":true}` for no line, `color` for a solid
/// one, then `width` and `dash`. A line painted otherwise (a gradient, a pattern) has its paint in
/// `fill`, which never holds `none` or a solid colour.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "LineRepr", into = "LineRepr")]
pub struct Line {
    /// What the line is painted with; [`Fill::None`] hides it.
    pub fill: Option<Fill>,
    /// Width, points.
    pub width: Option<f64>,
    pub dash: Option<Dash>,
    pub cap: Option<LineCap>,
    pub join: Option<LineJoin>,
    pub compound: Option<Compound>,
    /// The arrowhead at the line's start.
    pub head: Option<LineEnd>,
    /// The arrowhead at the line's end.
    pub tail: Option<LineEnd>,
    /// Where the pen runs: centred on the path or inside it.
    pub pen_align: Option<PenAlign>,
    /// The miter limit of a [`LineJoin::Miter`] join, as a multiple of the width (8 is 800%).
    pub miter_limit: Option<f64>,
}

/// [`Line`] as written.
#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct LineRepr {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    none: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<Color>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fill: Option<Fill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dash: Option<Dash>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cap: Option<LineCap>,
    #[serde(skip_serializing_if = "Option::is_none")]
    join: Option<LineJoin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    compound: Option<Compound>,
    #[serde(skip_serializing_if = "Option::is_none")]
    head: Option<LineEnd>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tail: Option<LineEnd>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pen_align: Option<PenAlign>,
    #[serde(skip_serializing_if = "Option::is_none")]
    miter_limit: Option<f64>,
}

impl From<Line> for LineRepr {
    fn from(l: Line) -> LineRepr {
        let (none, color, fill) = match l.fill {
            None => (false, None, None),
            Some(Fill::None) => (true, None, None),
            Some(Fill::Solid(c)) => (false, Some(c), None),
            Some(other) => (false, None, Some(other)),
        };
        LineRepr {
            none,
            color,
            fill,
            width: l.width,
            dash: l.dash,
            cap: l.cap,
            join: l.join,
            compound: l.compound,
            head: l.head,
            tail: l.tail,
            pen_align: l.pen_align,
            miter_limit: l.miter_limit,
        }
    }
}

impl TryFrom<LineRepr> for Line {
    type Error = String;
    fn try_from(r: LineRepr) -> Result<Line, String> {
        let fill = match (r.none, r.color, r.fill) {
            (false, None, None) => None,
            (true, None, None) => Some(Fill::None),
            (false, Some(c), None) => Some(Fill::Solid(c)),
            (false, None, Some(Fill::None | Fill::Solid(_))) => {
                return Err("a line with no paint is `\"none\": true`, a solid one has `color`, not `fill`".into());
            }
            (false, None, Some(other)) => Some(other),
            _ => return Err("a line has at most one of `none`, `color` and `fill`".into()),
        };
        Ok(Line {
            fill,
            width: r.width,
            dash: r.dash,
            cap: r.cap,
            join: r.join,
            compound: r.compound,
            head: r.head,
            tail: r.tail,
            pen_align: r.pen_align,
            miter_limit: r.miter_limit,
        })
    }
}

impl Line {
    /// A solid line in `color`, `width` points wide.
    pub fn solid(color: Color, width: f64) -> Line {
        Line { fill: Some(Fill::Solid(color)), width: Some(width), ..Default::default() }
    }
    /// No line.
    pub fn none() -> Line {
        Line { fill: Some(Fill::None), ..Default::default() }
    }
    /// Whether nothing is set.
    pub fn is_empty(&self) -> bool {
        *self == Line::default()
    }
    /// Fills the members not set from `parent`.
    pub fn inherit(&mut self, parent: &Line) {
        if self.fill.is_none() {
            self.fill.clone_from(&parent.fill);
        }
        self.width = self.width.or(parent.width);
        if self.dash.is_none() {
            self.dash.clone_from(&parent.dash);
        }
        self.cap = self.cap.or(parent.cap);
        self.join = self.join.or(parent.join);
        self.compound = self.compound.or(parent.compound);
        self.head = self.head.or(parent.head);
        self.tail = self.tail.or(parent.tail);
        self.pen_align = self.pen_align.or(parent.pen_align);
        self.miter_limit = self.miter_limit.or(parent.miter_limit);
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineCap {
    #[default]
    Flat,
    Round,
    Square,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineJoin {
    #[default]
    Round,
    Bevel,
    Miter,
}

/// Single, double or triple lines (DrawingML `ST_CompoundLine`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Compound {
    #[default]
    Single,
    Double,
    ThickThin,
    ThinThick,
    Triple,
}

/// Where the pen runs (DrawingML `ST_PenAlignment`): `ctr`, centred on the path, or `in`, inside it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PenAlign {
    #[default]
    Ctr,
    In,
}

/// A dash: a preset's name (`"sysDot"`, as `KitDrawing` writes it) or custom dash and gap
/// lengths in multiples of the line's width (`[[4.0,3.0],[1.0,3.0]]`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Dash {
    Preset(DashPreset),
    Custom(Vec<[f64; 2]>),
}

impl Dash {
    /// Dash and gap lengths in multiples of the line's width (empty: solid).
    pub fn pattern(&self) -> Vec<f64> {
        match self {
            Dash::Custom(pattern) => pattern.iter().flat_map(|p| [p[0], p[1]]).collect(),
            Dash::Preset(name) => name.pattern().to_vec(),
        }
    }
}

/// The DrawingML preset dashes (`ST_PresetLineDashVal`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DashPreset {
    #[default]
    Solid,
    Dot,
    Dash,
    LgDash,
    DashDot,
    LgDashDot,
    LgDashDotDot,
    SysDash,
    SysDot,
    SysDashDot,
    SysDashDotDot,
}

impl DashPreset {
    pub const ALL: [DashPreset; 11] = [
        DashPreset::Solid,
        DashPreset::Dot,
        DashPreset::Dash,
        DashPreset::LgDash,
        DashPreset::DashDot,
        DashPreset::LgDashDot,
        DashPreset::LgDashDotDot,
        DashPreset::SysDash,
        DashPreset::SysDot,
        DashPreset::SysDashDot,
        DashPreset::SysDashDotDot,
    ];

    /// Its name, as stored and as DrawingML writes it.
    pub fn name(self) -> &'static str {
        match self {
            DashPreset::Solid => "solid",
            DashPreset::Dot => "dot",
            DashPreset::Dash => "dash",
            DashPreset::LgDash => "lgDash",
            DashPreset::DashDot => "dashDot",
            DashPreset::LgDashDot => "lgDashDot",
            DashPreset::LgDashDotDot => "lgDashDotDot",
            DashPreset::SysDash => "sysDash",
            DashPreset::SysDot => "sysDot",
            DashPreset::SysDashDot => "sysDashDot",
            DashPreset::SysDashDotDot => "sysDashDotDot",
        }
    }

    pub fn parse(name: &str) -> Option<DashPreset> {
        DashPreset::ALL.into_iter().find(|d| d.name() == name)
    }

    /// Dash and gap lengths in multiples of the line's width, as the preset's definition draws
    /// them (empty: solid).
    pub fn pattern(self) -> &'static [f64] {
        match self {
            DashPreset::Solid => &[],
            DashPreset::Dot => &[1.0, 3.0],
            DashPreset::Dash => &[4.0, 3.0],
            DashPreset::LgDash => &[8.0, 3.0],
            DashPreset::DashDot => &[4.0, 3.0, 1.0, 3.0],
            DashPreset::LgDashDot => &[8.0, 3.0, 1.0, 3.0],
            DashPreset::LgDashDotDot => &[8.0, 3.0, 1.0, 3.0, 1.0, 3.0],
            DashPreset::SysDash => &[3.0, 1.0],
            DashPreset::SysDot => &[1.0, 1.0],
            DashPreset::SysDashDot => &[3.0, 1.0, 1.0, 1.0],
            DashPreset::SysDashDotDot => &[3.0, 1.0, 1.0, 1.0, 1.0, 1.0],
        }
    }
}

/// An arrowhead: its kind, width and length (each `sm`, `med` or `lg`; `med` is left out).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineEnd {
    pub kind: LineEndKind,
    #[serde(default, skip_serializing_if = "LineEndSize::is_med")]
    pub w: LineEndSize,
    #[serde(default, skip_serializing_if = "LineEndSize::is_med")]
    pub len: LineEndSize,
}

/// The DrawingML arrowheads (`ST_LineEndType`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineEndKind {
    #[default]
    None,
    Triangle,
    Stealth,
    Diamond,
    Oval,
    Arrow,
}

/// An arrowhead's width or length relative to the line (`ST_LineEndWidth`, `ST_LineEndLength`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineEndSize {
    Sm,
    #[default]
    Med,
    Lg,
}

impl LineEndSize {
    fn is_med(&self) -> bool {
        *self == LineEndSize::Med
    }
}
