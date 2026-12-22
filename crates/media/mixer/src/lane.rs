//! A control's value over time.

/// How a value moves from one key to the next.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Curve {
    #[default]
    Line,
    Hold,
    /// A CSS cubic bezier `[x1, y1, x2, y2]`.
    Bezier([f32; 4]),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Key {
    /// The sample the value is reached at.
    pub at: u64,
    pub value: f32,
    /// How it moves on to the next key.
    pub curve: Curve,
}

/// A control: `value` where it has no keys; with keys, the first one's value before it and the last
/// one's after it. Keys are in increasing time.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Lane {
    pub value: f32,
    pub keys: Vec<Key>,
}

impl Lane {
    /// A control that does not move.
    pub fn fixed(value: f32) -> Lane {
        Lane { value, keys: Vec::new() }
    }

    /// Whether the control has one value throughout.
    pub fn is_fixed(&self) -> bool {
        self.keys.is_empty()
    }

    /// The value at `sample`.
    pub fn at(&self, sample: u64) -> f32 {
        let after = self.keys.partition_point(|key| key.at <= sample);
        let Some(from) = after.checked_sub(1).and_then(|before| self.keys.get(before)) else {
            return self.keys.first().map_or(self.value, |key| key.value);
        };
        let Some(to) = self.keys.get(after) else { return from.value };
        let passed = (sample - from.at) as f64 / (to.at - from.at) as f64;
        let moved = match from.curve {
            Curve::Hold => return from.value,
            Curve::Line => passed,
            Curve::Bezier(bezier) => ease(bezier, passed),
        };
        (f64::from(from.value) + (f64::from(to.value) - f64::from(from.value)) * moved) as f32
    }
}

/// The bezier's y where its x is `x`: x grows along the curve, so halving finds it.
fn ease([x1, y1, x2, y2]: [f32; 4], x: f64) -> f64 {
    let along = |a: f32, b: f32, t: f64| {
        let (a, b, u) = (f64::from(a), f64::from(b), 1.0 - t);
        3.0 * u * u * t * a + 3.0 * u * t * t * b + t * t * t
    };
    let (mut low, mut high) = (0.0, 1.0);
    for _ in 0..30 {
        let middle = (low + high) / 2.0;
        if along(x1, x2, middle) < x { low = middle } else { high = middle }
    }
    along(y1, y2, (low + high) / 2.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lane_moves_between_its_keys() {
        let key = |at, value, curve| Key { at, value, curve };
        let lane = Lane {
            value: 9.0,
            keys: vec![
                key(100, 0.0, Curve::Line),
                key(200, 10.0, Curve::Hold),
                key(300, 20.0, Curve::Bezier([0.42, 0.0, 0.58, 1.0])),
                key(400, 0.0, Curve::Line),
            ],
        };
        for (sample, value) in [(0, 0.0), (100, 0.0), (125, 2.5), (199, 9.9), (200, 10.0), (299, 10.0), (300, 20.0), (400, 0.0), (9999, 0.0)] {
            assert!((lane.at(sample) - value).abs() < 1e-5, "{sample}: {}", lane.at(sample));
        }
        assert!((lane.at(350) - 10.0).abs() < 1e-3, "ease in and out crosses its middle halfway");
        assert!(lane.at(310) > 19.0 && lane.at(390) < 1.0, "and is slow at both ends");
        assert_eq!(Lane::fixed(-6.0).at(5), -6.0);
    }
}
