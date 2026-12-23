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

/// How many samples a gain takes from where it was to where an edit or a jump in the music puts it.
pub const GLIDE: u32 = 512;

/// What is left of a jump in a gain, so that it is not heard as a click.
#[derive(Clone, Copy, Debug, Default)]
pub struct Glide {
    offset: f32,
    left: u32,
}

impl Glide {
    /// The gain would have been `from`, and is `to`. Nothing when they are the same.
    pub fn jump(&mut self, from: f32, to: f32) {
        if from != to {
            *self = Glide { offset: from + self.rest() - to, left: GLIDE };
        }
    }

    pub fn is_over(&self) -> bool {
        self.left == 0
    }

    fn rest(&self) -> f32 {
        self.offset * (self.left as f32 / GLIDE as f32)
    }

    /// The gain at the next sample, on its way to `to`.
    #[inline]
    pub fn next(&mut self, to: f32) -> f32 {
        if self.left == 0 {
            return to;
        }
        self.left -= 1;
        to + self.rest()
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
    fn a_jump_becomes_a_glide() {
        let mut glide = Glide::default();
        glide.jump(0.5, 0.5);
        assert!(glide.is_over() && glide.next(0.5) == 0.5);
        glide.jump(1.0, 0.0);
        let first: Vec<f32> = (0..GLIDE / 2).map(|_| glide.next(0.0)).collect();
        assert_eq!((first[0], first[255]), (511.0 / 512.0, 0.5));
        // Another jump on the way goes on from where it is.
        glide.jump(0.0, 1.0);
        let mut last = 0.5;
        for _ in 0..GLIDE {
            let next = glide.next(1.0);
            assert!(next >= last && next - last < 0.002, "{last} {next}");
            last = next;
        }
        assert!(last == 1.0 && glide.is_over());
    }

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
