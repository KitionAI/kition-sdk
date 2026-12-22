//! Values, keyframes and their evaluation.
//!
//! A [`Property`] is a static [`Value`] or a list of [`Keyframe`]s. A keyframe of a clip's fixed
//! properties and effects is in media time, as the clip's `source_in` is: the value belongs to a
//! frame of the media, so trimming, moving, retiming or reversing the clip leaves its keyframes
//! alone, and a clip is evaluated at the media time it plays. The
//! interpolation of a keyframe governs the segment leaving it: linear, hold, Bézier (with
//! influence handles), automatic Bézier, continuous Bézier, ease in and ease out.

use kition_media_time::Tick;
use serde::{Deserialize, Serialize};

/// A point in pixels. A coordinate that is NaN is automatic: the frame or the source centre,
/// which the reader of the timeline fills in.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    /// Both coordinates automatic.
    pub const AUTO: Point = Point { x: f64::NAN, y: f64::NAN };

    pub const fn new(x: f64, y: f64) -> Point {
        Point { x, y }
    }

    /// Whether both coordinates are automatic.
    pub fn is_auto(self) -> bool {
        self.x.is_nan() && self.y.is_nan()
    }
}

/// A parameter's value.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Number(f64),
    Point(Point),
    /// Linear RGBA.
    Color([f32; 4]),
    Bool(bool),
    /// One of a list of options: the option's word and the list, in the order a format that
    /// numbers the options counts them.
    Choice {
        word: String,
        options: Vec<String>,
    },
    Text(String),
    /// Curve control points (x, y) in 0..1, sorted by x.
    Curve(Vec<[f64; 2]>),
    /// A value of a kind no interchange format carries (a mask path): formats skip it.
    Other,
}

impl Value {
    /// The value as a number: a number, a choice's position in its options, a switch as 0 or 1.
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Value::Number(v) => Some(*v),
            Value::Choice { word, options } => options.iter().position(|o| o == word).map(|i| i as f64),
            Value::Bool(b) => Some(*b as u8 as f64),
            _ => None,
        }
    }

    pub fn as_point(&self) -> Option<Point> {
        match self {
            Value::Point(p) => Some(*p),
            _ => None,
        }
    }

    pub fn as_color(&self) -> Option<[f32; 4]> {
        match self {
            Value::Color(c) => Some(*c),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Value::Bool(b) => Some(*b),
            _ => None,
        }
    }

    pub fn as_text(&self) -> Option<&str> {
        match self {
            Value::Text(t) => Some(t),
            _ => None,
        }
    }

    /// A choice's position in its options.
    pub fn choice_index(&self) -> Option<usize> {
        match self {
            Value::Choice { word, options } => options.iter().position(|o| o == word),
            _ => None,
        }
    }

    /// Whether values of this kind can be interpolated (the others hold).
    pub fn interpolates(&self) -> bool {
        matches!(self, Value::Number(_) | Value::Point(_) | Value::Color(_))
    }

    fn components(&self) -> Vec<f64> {
        match self {
            Value::Number(v) => vec![*v],
            Value::Point(p) => vec![p.x, p.y],
            Value::Color(c) => c.iter().map(|&x| x as f64).collect(),
            _ => vec![],
        }
    }

    fn from_components(like: &Value, c: &[f64]) -> Value {
        match (like, c) {
            (Value::Number(_), [v, ..]) => Value::Number(*v),
            (Value::Point(_), [x, y, ..]) => Value::Point(Point::new(*x, *y)),
            (Value::Color(_), [r, g, b, a, ..]) => Value::Color([*r as f32, *g as f32, *b as f32, *a as f32]),
            (other, _) => other.clone(),
        }
    }
}

/// How a keyframe's value leaves it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Interpolation {
    #[default]
    Linear,
    Hold,
    Bezier,
    AutoBezier,
    ContinuousBezier,
    EaseIn,
    EaseOut,
}

/// The influence of a keyframe's handles when none is given.
pub const DEFAULT_INFLUENCE: f64 = 1.0 / 3.0;

#[derive(Clone, Debug, PartialEq)]
pub struct Keyframe {
    /// Time relative to the clip (the kit's clip time; the formats keep it as they find it).
    pub time: Tick,
    pub value: Value,
    /// Interpolation of the segment leaving this keyframe.
    pub interpolation: Interpolation,
    /// Temporal ease: influence (0..1) of the outgoing and the incoming handle.
    pub out_influence: f64,
    pub in_influence: f64,
}

impl Keyframe {
    /// A keyframe at `time`: linear, or hold for a value that cannot interpolate.
    pub fn new(time: Tick, value: Value) -> Self {
        let interpolation = if value.interpolates() { Interpolation::Linear } else { Interpolation::Hold };
        Self { time, value, interpolation, out_influence: DEFAULT_INFLUENCE, in_influence: DEFAULT_INFLUENCE }
    }
}

/// A value that may be animated: the static value, or keyframes sorted by time.
#[derive(Clone, Debug, PartialEq)]
pub struct Property {
    pub value: Value,
    /// Sorted by time. Empty: static.
    pub keyframes: Vec<Keyframe>,
}

impl Property {
    pub fn new(value: Value) -> Self {
        Self { value, keyframes: Vec::new() }
    }

    pub fn number(v: f64) -> Self {
        Self::new(Value::Number(v))
    }

    pub fn is_animated(&self) -> bool {
        !self.keyframes.is_empty()
    }

    /// Whether the property is animated or its value is not `default`. A point is unchanged while
    /// both its coordinates are automatic.
    pub fn differs_from(&self, default: &Value) -> bool {
        if self.is_animated() {
            return true;
        }
        match (&self.value, default) {
            (Value::Point(v), Value::Point(_)) => !v.is_auto(),
            (v, d) => v != d,
        }
    }

    /// The value at clip time `t`.
    pub fn value_at(&self, t: Tick) -> Value {
        let k = &self.keyframes;
        let (Some(first), Some(last)) = (k.first(), k.last()) else { return self.value.clone() };
        if t <= first.time {
            return first.value.clone();
        }
        if t >= last.time {
            return last.value.clone();
        }
        let i = match k.binary_search_by_key(&t, |kf| kf.time) {
            Ok(i) => return k[i].value.clone(),
            Err(i) => i - 1,
        };
        let (a, b) = (&k[i], &k[i + 1]);
        if a.interpolation == Interpolation::Hold || !a.value.interpolates() {
            return a.value.clone();
        }
        let span = (b.time - a.time).0 as f64;
        let u = (t - a.time).0 as f64 / span;
        let e = ease(a, b, u);
        let ca = a.value.components();
        let cb = b.value.components();
        if ca.len() != cb.len() {
            return a.value.clone();
        }
        let c: Vec<f64> = ca.iter().zip(&cb).map(|(x, y)| x + (y - x) * e).collect();
        Value::from_components(&a.value, &c)
    }

    /// The value at `t` as a number (0 when it is not one).
    pub fn f64_at(&self, t: Tick) -> f64 {
        self.value_at(t).as_f64().unwrap_or(0.0)
    }

    /// The value at `t` as a point (the origin when it is not one).
    pub fn point_at(&self, t: Tick) -> Point {
        self.value_at(t).as_point().unwrap_or_default()
    }
}

/// An effect's parameter: its id and label in the kit's definition, its default, and its value.
#[derive(Clone, Debug, PartialEq)]
pub struct Param {
    pub id: String,
    pub label: String,
    pub default: Value,
    pub value: Property,
}

impl Param {
    /// Whether the parameter is animated or not at its default.
    pub fn is_modified(&self) -> bool {
        self.value.differs_from(&self.default)
    }
}

/// Temporal easing for u in [0, 1] between two keyframes (a 1D cubic Bézier in time and value).
fn ease(a: &Keyframe, b: &Keyframe, u: f64) -> f64 {
    let out_ease =
        matches!(a.interpolation, Interpolation::Bezier | Interpolation::AutoBezier | Interpolation::ContinuousBezier | Interpolation::EaseOut);
    let in_ease =
        matches!(b.interpolation, Interpolation::Bezier | Interpolation::AutoBezier | Interpolation::ContinuousBezier | Interpolation::EaseIn)
            || matches!(a.interpolation, Interpolation::Bezier | Interpolation::ContinuousBezier);
    if !out_ease && !in_ease {
        return u;
    }
    // Control points in normalized (time, value) space; flat handles ease (velocity 0).
    let x1 = if out_ease { a.out_influence.clamp(0.01, 1.0) } else { 1.0 / 3.0 };
    let y1 = if out_ease { 0.0 } else { 1.0 / 3.0 };
    let x2 = if in_ease { 1.0 - b.in_influence.clamp(0.01, 1.0) } else { 2.0 / 3.0 };
    let y2 = if in_ease { 1.0 } else { 2.0 / 3.0 };
    cubic_bezier_y_for_x(x1, y1, x2, y2, u)
}

/// Solve the cubic Bézier (0,0) (x1,y1) (x2,y2) (1,1) for y at x (Newton, then bisection).
pub fn cubic_bezier_y_for_x(x1: f64, y1: f64, x2: f64, y2: f64, x: f64) -> f64 {
    let bx = |s: f64| 3.0 * (1.0 - s) * (1.0 - s) * s * x1 + 3.0 * (1.0 - s) * s * s * x2 + s * s * s;
    let by = |s: f64| 3.0 * (1.0 - s) * (1.0 - s) * s * y1 + 3.0 * (1.0 - s) * s * s * y2 + s * s * s;
    let dbx = |s: f64| 3.0 * (1.0 - s) * (1.0 - s) * x1 + 6.0 * (1.0 - s) * s * (x2 - x1) + 3.0 * s * s * (1.0 - x2);
    let mut s = x;
    for _ in 0..8 {
        let d = dbx(s);
        if d.abs() < 1e-9 {
            break;
        }
        let ns = s - (bx(s) - x) / d;
        if !(0.0..=1.0).contains(&ns) {
            break;
        }
        s = ns;
    }
    if (bx(s) - x).abs() > 1e-7 {
        let (mut lo, mut hi) = (0.0, 1.0);
        for _ in 0..60 {
            s = (lo + hi) / 2.0;
            if bx(s) < x { lo = s } else { hi = s }
        }
    }
    by(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn animated(keys: &[(i64, Value)]) -> Property {
        let mut p = Property::new(keys[0].1.clone());
        p.keyframes = keys.iter().map(|(t, v)| Keyframe::new(Tick(*t), v.clone())).collect();
        p
    }

    #[test]
    fn linear_and_hold() {
        let mut p = animated(&[(0, Value::Number(0.0)), (100, Value::Number(10.0))]);
        assert_eq!(p.f64_at(Tick(50)), 5.0);
        assert_eq!(p.f64_at(Tick(-5)), 0.0);
        assert_eq!(p.f64_at(Tick(500)), 10.0);
        p.keyframes[0].interpolation = Interpolation::Hold;
        assert_eq!(p.f64_at(Tick(99)), 0.0);
    }

    #[test]
    fn bezier_eases() {
        let mut p = animated(&[(0, Value::Point(Point::new(0.0, 0.0))), (1000, Value::Point(Point::new(100.0, 50.0)))]);
        p.keyframes[0].interpolation = Interpolation::Bezier;
        p.keyframes[1].interpolation = Interpolation::Bezier;
        let early = p.point_at(Tick(100)).x;
        let mid = p.point_at(Tick(500)).x;
        assert!(early < 10.0, "a Bézier segment starts slowly: {early}");
        assert!((mid - 50.0).abs() < 1.0, "a symmetric ease passes the middle at half time: {mid}");
        let mut last = -1.0;
        for i in 0..=100 {
            let v = p.point_at(Tick(i * 10)).x;
            assert!(v >= last - 1e-9);
            last = v;
        }
    }

    #[test]
    fn values_that_do_not_interpolate_hold() {
        let options = vec!["a".to_string(), "b".to_string()];
        let p = animated(&[
            (0, Value::Choice { word: "a".into(), options: options.clone() }),
            (100, Value::Choice { word: "b".into(), options: options.clone() }),
        ]);
        assert_eq!(p.keyframes[0].interpolation, Interpolation::Hold);
        assert_eq!(p.f64_at(Tick(99)), 0.0);
        assert_eq!(p.f64_at(Tick(100)), 1.0);
        let t = animated(&[(0, Value::Text("x".into())), (10, Value::Text("y".into()))]);
        assert_eq!(t.value_at(Tick(5)), Value::Text("x".into()));
    }

    #[test]
    fn a_point_with_automatic_coordinates_is_unchanged() {
        let auto = Property::new(Value::Point(Point::AUTO));
        assert!(!auto.differs_from(&Value::Point(Point::AUTO)));
        assert!(Property::new(Value::Point(Point::new(1.0, 2.0))).differs_from(&Value::Point(Point::AUTO)));
        assert!(!Property::number(1.0).differs_from(&Value::Number(1.0)));
        assert!(Property::number(0.5).differs_from(&Value::Number(1.0)));
        assert!(animated(&[(0, Value::Number(1.0))]).differs_from(&Value::Number(1.0)));
    }

    #[test]
    fn colors_interpolate_per_component() {
        let p = animated(&[(0, Value::Color([0.0, 0.0, 0.0, 1.0])), (10, Value::Color([1.0, 0.5, 0.0, 1.0]))]);
        assert_eq!(p.value_at(Tick(5)), Value::Color([0.5, 0.25, 0.0, 1.0]));
    }
}
