//! An instrument simple enough to check by hand, and a score that uses every part of the mix.
#![allow(dead_code)]

use kition_media_audio_dsp::{ParamSpec, math};
use kition_media_music::mixer::{Curve, Graph, Insert, Key, Lane, Send, Strip};
use kition_media_music::synth::{GRID, Instrument, Note};
use kition_media_music::{Export, Part, PartNote, Renderer, Score};

pub const RATE: u32 = 48_000;

/// `pulse`: a 1 at the sample a note starts and a −1 at the one it is let go of.
/// `hum`: a sine with a little noise, its level on the grid, fading over 1,000 samples when let go of.
pub struct Toy {
    pulse: bool,
    rate: f32,
    level: f32,
    voices: Vec<Voice>,
    ended: usize,
}

struct Voice {
    note: Note,
    phase: f32,
    chance: u64,
    level: f32,
    /// Samples left once it is let go of.
    fading: Option<u32>,
}

impl Instrument for Toy {
    fn id(&self) -> &'static str {
        if self.pulse { "pulse" } else { "hum" }
    }
    fn params(&self) -> &'static [ParamSpec] {
        &[]
    }
    fn set_param(&mut self, id: &str, value: f32) -> bool {
        if id == "level" {
            self.level = value;
        }
        id == "level"
    }
    fn note_on(&mut self, note: Note) {
        self.voices.push(Voice { note, phase: 0.0, chance: note.key | 1, level: self.level, fading: None });
    }
    fn note_off(&mut self, key: u64) {
        if self.pulse {
            let before = self.voices.len();
            self.voices.retain(|voice| voice.note.key != key);
            self.ended += before - self.voices.len();
        } else if let Some(voice) = self.voices.iter_mut().find(|voice| voice.note.key == key) {
            voice.fading = Some(1_000);
        }
    }
    fn reset(&mut self) {
        self.voices.clear();
        self.ended = 0;
    }
    fn render(&mut self, start: u64, left: &mut [f32], right: &mut [f32]) {
        for (i, (left, right)) in left.iter_mut().zip(right).enumerate() {
            let on_grid = (start + i as u64).is_multiple_of(GRID as u64);
            *left -= std::mem::take(&mut self.ended) as f32;
            for voice in &mut self.voices {
                if self.pulse {
                    *left += if voice.phase == 0.0 { self.level * voice.note.velocity } else { 0.0 };
                    voice.phase = 1.0;
                    continue;
                }
                if on_grid {
                    voice.level = self.level;
                }
                voice.phase = (voice.phase + math::pitch_to_hertz(voice.note.pitch) / self.rate).fract();
                voice.chance = voice.chance.wrapping_mul(0x5851_F42D_4C95_7F2D).wrapping_add(0x1405_7B7E_F767_814F);
                let noise = (voice.chance >> 40) as f32 / (1u32 << 24) as f32 - 0.5;
                let fade = voice.fading.map_or(1.0, |left| left as f32 / 1_000.0);
                let sound = (math::sin(voice.phase * std::f32::consts::TAU) * 0.2 + noise * 0.02) * voice.level * voice.note.velocity * fade;
                *left += sound;
                *right += sound * 0.5;
                voice.fading = voice.fading.map(|left| left.saturating_sub(1));
            }
            self.voices.retain(|voice| voice.fading != Some(0));
        }
    }
    fn active_voices(&self) -> usize {
        self.voices.len()
    }
}

pub fn make(id: &str, rate: f32) -> Option<Box<dyn Instrument>> {
    ["pulse", "hum"]
        .contains(&id)
        .then(|| Box::new(Toy { pulse: id == "pulse", rate, level: 1.0, voices: Vec::new(), ended: 0 }) as Box<dyn Instrument>)
}

pub fn note(key: u64, start: u64, end: u64, pitch: f32) -> PartNote {
    PartNote { key, start, end, pitch, velocity: 0.8 }
}

pub fn part(strip: usize, instrument: &str, notes: Vec<PartNote>) -> Part {
    Part { strip, instrument: instrument.into(), params: Vec::new(), gain: None, notes }
}

/// Two parts, a submix, a send, lanes everywhere and an insert that has no transcendental function
/// of the platform's in it.
pub fn score() -> Score {
    let moving = |from: f32, to: f32| Lane {
        value: from,
        keys: vec![
            Key { at: 0, value: from, curve: Curve::Line },
            Key { at: 9_000, value: to, curve: Curve::Bezier([0.4, 0.0, 0.2, 1.0]) },
            Key { at: 20_000, value: from, curve: Curve::Hold },
        ],
    };
    let mut hum = part(1, "hum", (0..12).map(|n| note(n, n * 2_000 + 13, n * 2_000 + 3_500, 48.0 + n as f32 * 3.0)).collect());
    hum.params.push(("level".into(), moving(0.3, 1.0)));
    let low = part(2, "hum", vec![note(99, 100, 23_000, 36.0), note(98, 100, 23_000, 43.0)]);
    let swap = Insert { effect: "swapChannels".into(), params: Vec::new(), enabled: true, mix: moving(0.0, 1.0) };
    let strips = vec![
        Strip { volume_db: Lane::fixed(-3.0), ..Strip::default() },
        Strip {
            inserts: vec![swap],
            volume_db: moving(-12.0, 0.0),
            pan: moving(-1.0, 1.0),
            sends: vec![Send { to: 3, level_db: moving(-30.0, -6.0), pre_fader: false }],
            ..Strip::default()
        },
        Strip { output: Some(3), pan: Lane::fixed(0.25), ..Strip::default() },
        Strip { volume_db: Lane::fixed(-1.5), ..Strip::default() },
    ];
    Score { sample_rate: RATE, length: 24_000, parts: vec![hum, low], mix: Graph { strips, master: 0 } }
}

/// The samples from `start` on, asked for `cut` at a time.
pub fn play(renderer: &mut Renderer, frames: usize, cut: usize) -> [Vec<f32>; 2] {
    let (mut left, mut right) = (vec![0.0; frames], vec![0.0; frames]);
    for (left, right) in left.chunks_mut(cut).zip(right.chunks_mut(cut)) {
        renderer.process(left, right);
    }
    [left, right]
}

pub fn export(score: &Score, cut: usize) -> [Vec<f32>; 2] {
    let mut export = Export::new(score, &make).unwrap();
    let (mut left, mut right) = (vec![0.0; cut], vec![0.0; cut]);
    let mut out = [Vec::new(), Vec::new()];
    loop {
        let count = export.next(&mut left, &mut right);
        out[0].extend_from_slice(&left[..count]);
        out[1].extend_from_slice(&right[..count]);
        if count < cut {
            assert_eq!(export.next(&mut left, &mut right), 0, "after the end there is nothing");
            return out;
        }
    }
}
