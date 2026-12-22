//! How the level of a note goes: up in a straight line, then down by the same part every sample.

use kition_media_audio_dsp::math;

/// What a decay multiplies the level by every sample to fall by 60 dB in `ms`.
pub(crate) fn fall(ms: f32, rate: f32) -> f32 {
    // The natural logarithm of a thousand.
    math::exp(-6.907_755_4 / (ms.max(0.1) * 0.001 * rate))
}

/// The stages of an envelope, as what each does every sample.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Stages {
    /// What is added to go from 0 to 1.
    attack: f32,
    decay: f32,
    sustain: f32,
    release: f32,
}

impl Stages {
    /// `attack` is the time from 0 to 1; `decay` the one in which the way to `sustain` is done but for a
    /// thousandth, and `release` the same for the way to 0. Milliseconds.
    pub(crate) fn new(attack: f32, decay: f32, sustain: f32, release: f32, rate: f32) -> Stages {
        Stages { attack: 1.0 / (attack * 0.001 * rate).max(1.0), decay: fall(decay, rate), sustain, release: fall(release, rate) }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Stage {
    #[default]
    Attack,
    Decay,
    Release,
}

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Envelope {
    level: f32,
    stage: Stage,
}

/// −100 dB: a voice below it is over.
pub(crate) const OVER: f32 = 1e-5;

impl Envelope {
    pub(crate) fn release(&mut self) {
        self.stage = Stage::Release;
    }

    pub(crate) fn level(&self) -> f32 {
        self.level
    }

    /// Whether nothing is heard of it any more.
    pub(crate) fn over(&self, stages: &Stages) -> bool {
        self.level < OVER && (self.stage == Stage::Release || self.stage == Stage::Decay && stages.sustain < OVER)
    }

    #[inline]
    pub(crate) fn next(&mut self, stages: &Stages) -> f32 {
        match self.stage {
            Stage::Attack => {
                self.level += stages.attack;
                if self.level >= 1.0 {
                    self.level = 1.0;
                    self.stage = Stage::Decay;
                }
            }
            Stage::Decay => self.level = stages.sustain + (self.level - stages.sustain) * stages.decay,
            Stage::Release => self.level *= stages.release,
        }
        self.level
    }
}
