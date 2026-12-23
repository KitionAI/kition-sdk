//! A metronome: short clicks after the mix.

use kition_media_audio_dsp::math;
use kition_media_mixer::{Mixer, Source};

use crate::Click;

/// How many clicks sound at once; one is over long before the next beat.
const VOICES: usize = 4;

/// How long one is, in seconds.
const LENGTH: f32 = 0.05;

/// The pitch and the level of a strong click and of a weak one, in semitones and next to the gain.
const STRONG: (f32, f32) = (96.0, 0.8);
const WEAK: (f32, f32) = (89.0, 0.4);

#[derive(Clone, Copy, Debug, Default)]
struct Voice {
    /// Samples until it starts.
    wait: usize,
    /// How much of it is left, from 1 to 0.
    left: f32,
    phase: f32,
    step: f32,
    gain: f32,
}

#[derive(Debug, Default)]
pub(crate) struct Metronome {
    /// 0 is off.
    pub(crate) gain: f32,
    voices: [Voice; VOICES],
    next: usize,
}

impl Metronome {
    pub(crate) fn silence(&mut self) {
        self.voices = Default::default();
    }

    /// Adds the clicks of the music that `mixer` gave from its sample with number `clock` on.
    pub(crate) fn sound<S: Source>(&mut self, clicks: &[Click], mixer: &Mixer<S>, clock: u64, rate: f32, left: &mut [f32], right: &mut [f32]) {
        let frames = left.len();
        let mut done = 0;
        while done < frames && self.gain > 0.0 {
            let heard = mixer.heard(clock + done as u64);
            let count = heard.length.min((frames - done) as u64) as usize;
            let first = clicks.partition_point(|click| click.at < heard.sample);
            let here = clicks.iter().skip(first).take_while(|click| click.at < heard.sample + count as u64);
            for click in here.filter(|_| heard.moving) {
                self.start(click.strong, done + (click.at - heard.sample) as usize, rate);
            }
            done += count;
        }
        for voice in self.voices.iter_mut().filter(|voice| voice.left > 0.0) {
            for (left, right) in left.iter_mut().zip(right.iter_mut()).skip(voice.wait) {
                if voice.left <= 0.0 {
                    break;
                }
                voice.phase = (voice.phase + voice.step).fract();
                // It dies away faster than in a line, and to nothing.
                let level = voice.left * voice.left * voice.left * voice.left;
                let sound = math::sin(voice.phase * std::f32::consts::TAU) * level * voice.gain;
                *left += sound;
                *right += sound;
                voice.left -= 1.0 / (LENGTH * rate);
            }
            voice.wait = voice.wait.saturating_sub(frames);
        }
    }

    fn start(&mut self, strong: bool, wait: usize, rate: f32) {
        let (pitch, level) = if strong { STRONG } else { WEAK };
        let voice = Voice { wait, left: 1.0, phase: 0.0, step: math::pitch_to_hertz(pitch) / rate, gain: self.gain * level };
        self.next = (self.next + 1) % VOICES;
        if let Some(slot) = self.voices.get_mut(self.next) {
            *slot = voice;
        }
    }
}
