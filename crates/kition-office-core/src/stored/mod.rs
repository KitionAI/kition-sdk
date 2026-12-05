//! The values doc, sheet and slide store in their files (`content.json`): colours, fills, lines,
//! effects, themes, frames, geometry, pictures and document properties. Each
//! type here is the one stored form of its value in all three kits; the kits keep their own
//! placement, text and table types and use these for the rest.
//!
//! The JSON follows the drawing description of the `KitDrawing` set wherever that set names a
//! member (`docs/platform/sets/drawing.md`): a colour, a fill, a stroke, effects, geometry and a
//! frame are written as `drawing.describe` gives them, so a described value reads as the stored
//! type and is written back unchanged. What the set does not name follows three rules
//! (`docs/platform/office-types.md`):
//!
//! - **N1** Keys are lower camel case; a unit enum is a lower camel case string; an enum that
//!   carries data is tagged by `kind` (`{"kind":"tile",…}`).
//! - **N2** A member that is not set is left out, never `null`; a member equal to its default is
//!   left out where its type says so. Reading, a member left out takes its default.
//! - **N3** Lengths are points, angles degrees clockwise, ratios fractions (0 to 1). A value is
//!   stored on the grid [`quant`] gives (whole EMU, 1/60,000 degree, 1/100,000), so a value read
//!   from an Office file and the same value written back are equal.
//!
//! [`model`](crate::model) is the description commands take; the conversions between the two are
//! in this module ([`ConvertError`]).

mod color;
mod convert;
mod effects;
mod fill;
mod geom;
mod line;
mod picture;
mod props;
pub mod quant;
mod theme;

#[cfg(test)]
mod tests;

pub use color::{Color, ColorBase, ColorMod, ModAmount, SchemeSlot, preset_rgb};
pub(crate) use color::{RawMod, fold_alpha};
pub use convert::ConvertError;
pub use effects::{Effects, Glow, RectAlign, Reflection, Shadow};
pub use fill::{CENTRE, Fill, Gradient, GradientPath, GradientStop, PatternFill};
pub use geom::{CustomPath, Geom, PathShade};
pub use line::{Compound, Dash, DashPreset, Line, LineCap, LineEnd, LineEndKind, LineEndSize, LineJoin, PenAlign};
pub use picture::{Crop, KeptRel, NO_CROP, PictureAdjust, PictureFill, PictureMode, TileFlip};
pub use props::{CustomProp, DocProps};
pub use theme::{
    ColorMap, ColorScheme, FontCollection, FontRef, FontScheme, FontSet, FormatScheme, ScriptFont, ShapeStyle, StyleRef, SystemColor, Theme,
};

/// A shape's frame (offset, size, rotation, flips): the same type the drawing description uses.
pub use crate::geom::Xfrm;
/// `#RRGGBB`.
pub use crate::model::Rgb;

// serde helpers shared by the files of this module.

fn is_zero(v: &f64) -> bool {
    *v == 0.0
}

fn is_one(v: &f64) -> bool {
    *v == 1.0
}

fn is_true(v: &bool) -> bool {
    *v
}

fn is_false(v: &bool) -> bool {
    !*v
}

fn yes() -> bool {
    true
}

fn one() -> f64 {
    1.0
}
