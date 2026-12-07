//! Conversions between the stored types and the description commands take
//! ([`crate::model`], `KitDrawing`). Both are written in the same JSON: a described value reads as
//! the stored type and is written back unchanged. The stored types have more members and kinds,
//! so a stored value converts to the description with what it cannot say left out (a picture
//! fill becomes `Fill::Other("picture")`, an inner shadow is dropped); a description converts to
//! a stored value exactly, or fails with [`ConvertError`] when it names something the stored form
//! has no word for.

use std::fmt;

use kition_kdm::color::{Color, ColorBase, Rgb, SchemeSlot, preset_rgb};

use super::effects::{Effects, Glow, Shadow};
use super::fill::{Fill, Gradient, GradientPath, GradientStop};
use super::geom::{CustomPath, Geom};
use super::line::{Dash, DashPreset, Line};
use crate::model;

/// A value one side names and the other has no form for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConvertError(pub String);

impl fmt::Display for ConvertError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ConvertError {}

fn err<T>(message: String) -> Result<T, ConvertError> {
    Err(ConvertError(message))
}

/// The described colour. Both hold the same transforms; the description has already read an
/// `alpha` transform into its opacity (DR-S3).
impl TryFrom<&model::Color> for Color {
    type Error = ConvertError;
    fn try_from(c: &model::Color) -> Result<Color, ConvertError> {
        let base = match &c.base {
            model::ColorBase::Rgb { rgb } => ColorBase::Rgb(*rgb),
            model::ColorBase::Theme { theme } => match SchemeSlot::parse(theme) {
                Some(slot) => ColorBase::Theme(slot),
                None => return err(format!("`{theme}` is not a theme slot")),
            },
        };
        if c.alpha.is_some_and(|a| !(0.0..=1.0).contains(&a)) {
            return err("a colour's `alpha` is 0 to 1".into());
        }
        Ok(Color { base, alpha: c.alpha.filter(|a| *a < 1.0), mods: c.mods.clone() })
    }
}

/// The stored colour, described: a preset colour as its value, a system colour as its last
/// value, a floating-point colour as the nearest 8-bit one (clamped to 0 to 1, then rounded), a
/// spot colour as its fallback. An automatic, CMYK, Lab, index or by-layer colour has no
/// described value and fails ([`ConvertError`]): the kit leaves
/// the described member out (a line's colour, [`model::Stroke`], is left out by this module).
impl TryFrom<&Color> for model::Color {
    type Error = ConvertError;
    fn try_from(c: &Color) -> Result<model::Color, ConvertError> {
        let base = match &c.base {
            ColorBase::Rgb(rgb) => model::ColorBase::Rgb { rgb: *rgb },
            // KitDrawing and DrawingML (`a:srgbClr`) hold 8 bits a component.
            ColorBase::RgbFloat(rgb) => model::ColorBase::Rgb { rgb: Rgb::from_float(*rgb) },
            ColorBase::Theme(slot) => model::ColorBase::Theme { theme: slot.name().into() },
            ColorBase::Preset(name) => match preset_rgb(name) {
                Some(rgb) => model::ColorBase::Rgb { rgb },
                None => return err(format!("the preset colour `{name}` has no known value")),
            },
            ColorBase::System { last, .. } => model::ColorBase::Rgb { rgb: *last },
            ColorBase::Auto => return err("an automatic colour has no described value; leave the member out".into()),
            // An ink is described as the colour that stands for it.
            ColorBase::Spot { fallback, .. } => {
                let described = model::Color::try_from(fallback.as_ref())?;
                return Ok(model::Color { alpha: c.alpha.filter(|a| *a < 1.0), mods: c.mods.clone(), ..described });
            }
            ColorBase::Cmyk(_) | ColorBase::Gray(_) | ColorBase::Lab(_) | ColorBase::Index(_) | ColorBase::ByLayer | ColorBase::ByBlock => {
                return err("a CMYK, Lab, index or by-layer colour has no described value in KitDrawing; leave the member out".into());
            }
        };
        // The members are public, so a colour built in code may hold an opacity no file holds.
        if c.alpha.is_some_and(|a| !(0.0..=1.0).contains(&a)) {
            return err("a colour's `alpha` is 0 to 1".into());
        }
        Ok(model::Color { base, alpha: c.alpha.filter(|a| *a < 1.0), mods: c.mods.clone() })
    }
}

impl TryFrom<&model::Gradient> for Gradient {
    type Error = ConvertError;
    fn try_from(g: &model::Gradient) -> Result<Gradient, ConvertError> {
        let mut stops = Vec::with_capacity(g.stops.len());
        for s in &g.stops {
            stops.push(GradientStop { pos: s.pos, color: Color::try_from(&s.color)? });
        }
        let path = match g.path.as_deref() {
            None => None,
            Some(name) => match GradientPath::parse(name) {
                Some(path) => Some(path),
                None => return err(format!("`{name}` is not a gradient path")),
            },
        };
        Ok(Gradient { angle: g.angle, path, ..Gradient::linear(stops, 0.0) })
    }
}

/// The stored gradient, described: the focus, the scaling and the tile rectangle are left out.
impl TryFrom<&Gradient> for model::Gradient {
    type Error = ConvertError;
    fn try_from(g: &Gradient) -> Result<model::Gradient, ConvertError> {
        let mut stops = Vec::with_capacity(g.stops.len());
        for s in &g.stops {
            stops.push(model::GradientStop { pos: s.pos, color: model::Color::try_from(&s.color)? });
        }
        Ok(model::Gradient { stops, angle: g.angle, path: g.path.map(|p| p.name().to_string()) })
    }
}

impl TryFrom<&model::Fill> for Fill {
    type Error = ConvertError;
    fn try_from(f: &model::Fill) -> Result<Fill, ConvertError> {
        Ok(match f {
            model::Fill::None => Fill::None,
            model::Fill::Solid(c) => Fill::Solid(Color::try_from(c)?),
            model::Fill::Gradient(g) => Fill::Gradient(Gradient::try_from(g)?),
            model::Fill::Other(kind) => return err(format!("a described `{kind}` fill has no stored value")),
        })
    }
}

/// The stored fill, described: a picture, pattern, group or background fill is
/// `Fill::Other` with its kind.
impl TryFrom<&Fill> for model::Fill {
    type Error = ConvertError;
    fn try_from(f: &Fill) -> Result<model::Fill, ConvertError> {
        Ok(match f {
            Fill::None => model::Fill::None,
            Fill::Solid(color) => model::Fill::Solid(model::Color::try_from(color)?),
            Fill::Gradient(g) => model::Fill::Gradient(model::Gradient::try_from(g)?),
            Fill::Picture(_) => model::Fill::Other("picture".into()),
            Fill::Pattern(_) => model::Fill::Other("pattern".into()),
            Fill::Group => model::Fill::Other("group".into()),
            Fill::Background => model::Fill::Other("background".into()),
        })
    }
}

/// A described outline: `none` is a [`Fill::None`] line, a colour a solid one.
impl TryFrom<&model::Stroke> for Line {
    type Error = ConvertError;
    fn try_from(s: &model::Stroke) -> Result<Line, ConvertError> {
        let fill = if s.none {
            Some(Fill::None)
        } else {
            match &s.color {
                Some(c) => Some(Fill::Solid(Color::try_from(c)?)),
                None => None,
            }
        };
        let dash = match s.dash.as_deref() {
            None => None,
            Some(name) => match DashPreset::parse(name) {
                Some(preset) => Some(Dash::Preset(preset)),
                None => return err(format!("`{name}` is not a preset dash")),
            },
        };
        Ok(Line { fill, width: s.width, dash, ..Default::default() })
    }
}

/// The stored line, described: its colour when it is solid, its dash when it is a preset; the
/// other members are left out.
impl TryFrom<&Line> for model::Stroke {
    type Error = ConvertError;
    fn try_from(l: &Line) -> Result<model::Stroke, ConvertError> {
        let (none, color) = match &l.fill {
            Some(Fill::None) => (true, None),
            Some(Fill::Solid(color)) if color.is_auto() => (false, None),
            Some(Fill::Solid(color)) => (false, Some(model::Color::try_from(color)?)),
            _ => (false, None),
        };
        let dash = match &l.dash {
            Some(Dash::Preset(preset)) => Some(preset.name().to_string()),
            _ => None,
        };
        Ok(model::Stroke { none, color, width: l.width, dash })
    }
}

impl TryFrom<&model::Shadow> for Shadow {
    type Error = ConvertError;
    fn try_from(s: &model::Shadow) -> Result<Shadow, ConvertError> {
        Ok(Shadow { blur: s.blur, distance: s.distance, angle: s.angle, ..Shadow::new(Color::try_from(&s.color)?) })
    }
}

/// The stored shadow, described: its scale, skew, alignment and rotation are left out.
impl TryFrom<&Shadow> for model::Shadow {
    type Error = ConvertError;
    fn try_from(s: &Shadow) -> Result<model::Shadow, ConvertError> {
        Ok(model::Shadow { color: model::Color::try_from(&s.color)?, blur: s.blur, distance: s.distance, angle: s.angle })
    }
}

impl TryFrom<&model::Glow> for Glow {
    type Error = ConvertError;
    fn try_from(g: &model::Glow) -> Result<Glow, ConvertError> {
        Ok(Glow { color: Color::try_from(&g.color)?, size: g.size })
    }
}

impl TryFrom<&Glow> for model::Glow {
    type Error = ConvertError;
    fn try_from(g: &Glow) -> Result<model::Glow, ConvertError> {
        Ok(model::Glow { color: model::Color::try_from(&g.color)?, size: g.size })
    }
}

impl TryFrom<&model::Effects> for Effects {
    type Error = ConvertError;
    fn try_from(e: &model::Effects) -> Result<Effects, ConvertError> {
        Ok(Effects {
            shadow: e.shadow.as_ref().map(Shadow::try_from).transpose()?,
            glow: e.glow.as_ref().map(Glow::try_from).transpose()?,
            ..Default::default()
        })
    }
}

/// The stored effects, described: the outer shadow and the glow; the others are left out.
impl TryFrom<&Effects> for model::Effects {
    type Error = ConvertError;
    fn try_from(e: &Effects) -> Result<model::Effects, ConvertError> {
        Ok(model::Effects {
            shadow: e.shadow.as_ref().map(model::Shadow::try_from).transpose()?,
            glow: e.glow.as_ref().map(model::Glow::try_from).transpose()?,
        })
    }
}

impl From<&model::Geometry> for Geom {
    fn from(g: &model::Geometry) -> Geom {
        match g {
            model::Geometry::Preset { preset, adjust } => Geom::Preset { preset: preset.clone(), adjust: adjust.clone() },
            model::Geometry::Custom { paths } => Geom::Custom {
                paths: paths
                    .iter()
                    .map(|p| CustomPath { width: p.width, height: p.height, d: p.d.clone(), filled: p.filled, stroked: p.stroked, shade: None })
                    .collect(),
                source: None,
            },
        }
    }
}

/// The stored geometry, described: a custom path's shading and the kept `a:custGeom` are left
/// out.
impl From<&Geom> for model::Geometry {
    fn from(g: &Geom) -> model::Geometry {
        match g {
            Geom::Preset { preset, adjust } => model::Geometry::Preset { preset: preset.clone(), adjust: adjust.clone() },
            Geom::Custom { paths, .. } => model::Geometry::Custom {
                paths: paths
                    .iter()
                    .map(|p| model::CustomPath { width: p.width, height: p.height, d: p.d.clone(), filled: p.filled, stroked: p.stroked })
                    .collect(),
            },
        }
    }
}
