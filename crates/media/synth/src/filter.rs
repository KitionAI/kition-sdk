//! Filters whose coefficients may move while they sound: state-variable filters by the trapezoidal
//! rule (V. Zavalishin, "The Art of VA Filter Design"; A. Simper, "Solving the continuous SVF
//! equations using trapezoidal integration and equivalent currents").

use kition_media_audio_dsp::math;

/// The coefficient of a cutoff in hertz, kept where the filter is stable and the sample rate has room.
pub(crate) fn warp(hertz: f32, rate: f32) -> f32 {
    math::tan(std::f32::consts::PI * hertz.clamp(10.0, rate * 0.45) / rate)
}

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Coeffs {
    damping: f32,
    a: [f32; 3],
}

impl Coeffs {
    /// `cutoff` as [`warp`] gives it; `damping` is 1 over the Q.
    #[inline]
    pub(crate) fn new(cutoff: f32, damping: f32) -> Coeffs {
        let first = 1.0 / (1.0 + cutoff * (cutoff + damping));
        Coeffs { damping, a: [first, cutoff * first, cutoff * cutoff * first] }
    }
}

/// What a filter lets through.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Passed {
    pub low: f32,
    pub band: f32,
    pub high: f32,
}

/// A second-order filter.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Filter([f32; 2]);

impl Filter {
    #[inline]
    pub(crate) fn next(&mut self, coeffs: &Coeffs, sound: f32) -> Passed {
        let [first, second] = self.0;
        let [a, b, c] = coeffs.a;
        let rest = sound - second;
        let band = a * first + b * rest;
        let low = second + b * first + c * rest;
        self.0 = [2.0 * band - first, 2.0 * low - second];
        Passed { low, band: band * coeffs.damping, high: sound - coeffs.damping * band - low }
    }
}

/// The damping of the two halves of a fourth-order Butterworth filter.
const HALVES: [f32; 2] = [1.847_759, 0.765_366_9];

/// The damping of the resonant half for a resonance from 0, none, to 1, just short of a whistle.
pub(crate) fn damping(resonance: f32) -> f32 {
    HALVES[1] * math::pow(0.08, resonance)
}

/// Both halves of a low pass that falls by 24 dB an octave.
#[inline]
pub(crate) fn steep(cutoff: f32, damping: f32) -> [Coeffs; 2] {
    [Coeffs::new(cutoff, HALVES[0]), Coeffs::new(cutoff, damping)]
}

/// What a sound is made softer by before it, so that a strong resonance does not make it much louder.
#[inline]
pub(crate) fn room(damping: f32) -> f32 {
    (damping / HALVES[1]).sqrt()
}

/// One channel of it.
#[inline]
pub(crate) fn steep_low(state: &mut [Filter; 2], coeffs: &[Coeffs; 2], sound: f32) -> f32 {
    let [first, second] = state;
    let half = first.next(&coeffs[0], sound).low;
    second.next(&coeffs[1], half).low
}
