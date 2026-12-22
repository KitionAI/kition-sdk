//! What a voice is made of: waves without the overtones a sample rate cannot hold, noise, and values
//! that move over the grid.
//!
//! The corners of a wave are rounded with the residuals of a cubic B-spline, once integrated for a
//! step and twice for a bend: V. Välimäki, J. Pekonen, J. Nam, "Perceptually informed synthesis of
//! bandlimited classical waveforms using integrated polynomial interpolation", J. Acoust. Soc. Am.
//! 131 (2012).

use crate::GRID;

/// The sine of a whole turn's part: 0.25 is its top. A Taylor series of the eleventh degree over a
/// quarter turn, off by less than one part in ten million.
#[inline]
pub(crate) fn sine(turns: f32) -> f32 {
    let turn = turns - (turns + 0.5).floor();
    let quarter = if turn > 0.25 {
        0.5 - turn
    } else if turn < -0.25 {
        -0.5 - turn
    } else {
        turn
    };
    let x = quarter * std::f32::consts::TAU;
    let square = x * x;
    x * (1.0 + square * (-1.0 / 6.0 + square * (1.0 / 120.0 + square * (-1.0 / 5_040.0 + square * (1.0 / 362_880.0 - square / 39_916_800.0)))))
}

/// Where a wave is in its period, from 0 to 1.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Phase(f64);

impl Phase {
    pub(crate) fn at(turn: f32) -> Phase {
        Phase(f64::from(turn).rem_euclid(1.0))
    }

    /// Where it is, and moves on by `step`, a part of a period below 1.
    #[inline]
    pub(crate) fn next(&mut self, step: f64) -> f32 {
        let now = self.0;
        self.0 += step;
        if self.0 >= 1.0 {
            self.0 -= 1.0;
        }
        now as f32
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Shape {
    #[default]
    Saw,
    Square,
    Triangle,
}

impl Shape {
    pub(crate) const NAMES: &'static [&'static str] = &["saw", "square", "triangle"];

    pub(crate) fn of(choice: f32) -> Shape {
        match choice as u32 {
            0 => Shape::Saw,
            1 => Shape::Square,
            _ => Shape::Triangle,
        }
    }

    /// The wave at `phase`, about as loud whatever its shape; `step` is how far a sample moves it.
    #[inline]
    pub(crate) fn wave(self, phase: f32, step: f32) -> f32 {
        // In samples: since the last start of the period, and until the next one, below 0.
        let (since, until) = (phase / step, (phase - 1.0) / step);
        let half = (phase - 0.5) / step;
        match self {
            Shape::Saw => 2.0 * phase - 1.0 - 2.0 * (jump(since) + jump(until)),
            Shape::Square => {
                let flat = if phase < 0.5 { 1.0 } else { -1.0 };
                0.6 * (flat + 2.0 * (jump(since) + jump(until) - jump(half)))
            }
            Shape::Triangle => {
                let flat = 1.0 - 4.0 * (phase - 0.5).abs();
                flat + 8.0 * step * (bend(since) + bend(until) - bend(half))
            }
        }
    }
}

/// What to add to a jump by 1 at 0, `x` samples after it, so that it is round.
#[inline]
fn jump(x: f32) -> f32 {
    if x < 0.0 { before(x) } else { -before(-x) }
}

#[inline]
fn before(x: f32) -> f32 {
    if x <= -2.0 {
        0.0
    } else if x < -1.0 {
        let u = x + 2.0;
        u * u * u * u / 24.0
    } else {
        let u = x + 1.0;
        1.0 / 24.0 + u * (1.0 / 6.0 + u * (0.25 + u * (1.0 / 6.0 - u / 8.0)))
    }
}

/// What to add to a line whose slope grows by 1 a sample at 0, `x` samples after it.
#[inline]
fn bend(x: f32) -> f32 {
    let x = -x.abs();
    if x <= -2.0 {
        0.0
    } else if x < -1.0 {
        let u = x + 2.0;
        u * u * u * u * u / 120.0
    } else {
        let u = x + 1.0;
        1.0 / 120.0 + u * (1.0 / 24.0 + u * (1.0 / 12.0 + u * (1.0 / 12.0 + u * (1.0 / 24.0 - u / 40.0))))
    }
}

/// Rounds off what is loud: 1 at 3 and above. A rational approximation of the hyperbolic tangent.
#[inline]
pub(crate) fn soft(x: f32) -> f32 {
    let x = x.clamp(-3.0, 3.0);
    x * (27.0 + x * x) / (27.0 + 9.0 * x * x)
}

/// How far an amount from 0 to 1 pushes a sound into [`driven`].
pub(crate) fn push(amount: f32) -> f32 {
    0.02 + 8.0 * amount
}

/// A sound pushed into [`soft`]; one at half level comes out as loud as it was, however hard.
#[inline]
pub(crate) fn driven(sound: f32, push: f32) -> f32 {
    // The gain back is computed from the push at each sample: two gains that moved on their own
    // would be far too loud together on the way from one amount to another.
    soft(sound * push) * (0.5 / soft(0.5 * push))
}

/// Chance that comes out the same for the same key.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Chance(u64);

impl Chance {
    pub(crate) fn new(key: u64) -> Chance {
        // Keys that differ in one bit start far apart (the finalizer of splitmix64).
        let mut mixed = key.wrapping_add(0x9E37_79B9_7F4A_7C15);
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        Chance(mixed ^ (mixed >> 31))
    }

    /// From −1 up to 1.
    #[inline]
    pub(crate) fn next(&mut self) -> f32 {
        self.0 = self.0.wrapping_mul(0x5851_F42D_4C95_7F2D).wrapping_add(0x1405_7B7E_F767_814F);
        (self.0 >> 40) as f32 / (1u32 << 23) as f32 - 1.0
    }
}

/// A value computed on the grid and heard moving to it in a straight line, one step of the grid late.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Glide {
    from: f32,
    to: f32,
}

impl Glide {
    pub(crate) fn at(value: f32) -> Glide {
        Glide { from: value, to: value }
    }

    /// On the grid: the value it moves to next.
    pub(crate) fn step(&mut self, value: f32) {
        *self = Glide { from: self.to, to: value };
    }

    /// The value `offset` samples after a point of the grid.
    #[inline]
    pub(crate) fn value(&self, offset: usize) -> f32 {
        self.from + (self.to - self.from) * (offset as f32 / GRID as f32)
    }
}
