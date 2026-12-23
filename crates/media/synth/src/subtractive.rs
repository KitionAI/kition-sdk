//! A subtractive synthesizer: five detuned waves and one an octave below, through a low pass that
//! opens with the envelope. Leads, pads, plucks and strings.

use kition_media_audio_dsp::math;

use crate::envelope::{Envelope, Stages};
use crate::filter::{Filter, damping, room, steep, steep_low, warp};
use crate::poly::{Given, Poly, Sound, Step, Values};
use crate::wave::{Chance, Glide, Phase, Shape, sine};
use crate::{GRID, InstrumentInfo, Note, ParamSpec, Pitches, Preset, Unit};

static PARAMS: &[ParamSpec] = &[
    ParamSpec::choice("shape", "Shape", Shape::NAMES, 0),
    ParamSpec::new("detune", "Detune", 0.0, 50.0, 8.0, Unit::None),
    ParamSpec::new("sub", "Sub", 0.0, 1.0, 0.2, Unit::None),
    ParamSpec::log("cutoff", "Cutoff", 20.0, 20_000.0, 4_000.0, Unit::Hertz),
    ParamSpec::new("resonance", "Resonance", 0.0, 1.0, 0.15, Unit::None),
    ParamSpec::new("filterEnvelope", "Filter Envelope", -4.0, 4.0, 1.0, Unit::None),
    ParamSpec::log("attack", "Attack", 0.5, 5_000.0, 5.0, Unit::Milliseconds),
    ParamSpec::log("decay", "Decay", 0.5, 5_000.0, 600.0, Unit::Milliseconds),
    ParamSpec::new("sustain", "Sustain", 0.0, 1.0, 0.7, Unit::None),
    ParamSpec::log("release", "Release", 0.5, 8_000.0, 400.0, Unit::Milliseconds),
    ParamSpec::new("width", "Width", 0.0, 1.0, 0.5, Unit::None),
];

static PRESETS: &[Preset] = &[
    Preset { id: "clearLead", name: "Clear Lead", params: &[] },
    Preset {
        id: "warmPad",
        name: "Warm Pad",
        params: &[
            ("detune", 14.0),
            ("sub", 0.3),
            ("cutoff", 900.0),
            ("resonance", 0.1),
            ("filterEnvelope", 1.2),
            ("attack", 700.0),
            ("decay", 3_000.0),
            ("sustain", 0.8),
            ("release", 2_800.0),
            ("width", 0.9),
        ],
    },
    Preset {
        id: "softStrings",
        name: "Soft Strings",
        params: &[
            ("detune", 18.0),
            ("sub", 0.0),
            ("cutoff", 2_200.0),
            ("resonance", 0.0),
            ("filterEnvelope", 0.6),
            ("attack", 260.0),
            ("decay", 2_000.0),
            ("sustain", 0.85),
            ("release", 1_300.0),
            ("width", 0.8),
        ],
    },
    Preset {
        id: "pluck",
        name: "Pluck",
        params: &[
            ("detune", 6.0),
            ("sub", 0.25),
            ("cutoff", 500.0),
            ("resonance", 0.25),
            ("filterEnvelope", 3.2),
            ("attack", 1.0),
            ("decay", 700.0),
            ("sustain", 0.0),
            ("release", 500.0),
            ("width", 0.45),
        ],
    },
    Preset {
        id: "glassKeys",
        name: "Glass Keys",
        params: &[
            ("shape", 1.0),
            ("detune", 5.0),
            ("sub", 0.0),
            ("cutoff", 2_400.0),
            ("resonance", 0.3),
            ("filterEnvelope", 2.4),
            ("attack", 1.0),
            ("decay", 2_600.0),
            ("sustain", 0.25),
            ("release", 1_100.0),
            ("width", 0.7),
        ],
    },
    Preset {
        id: "hollowReed",
        name: "Hollow Reed",
        params: &[
            ("shape", 1.0),
            ("detune", 3.0),
            ("sub", 0.0),
            ("cutoff", 1_800.0),
            ("resonance", 0.2),
            ("filterEnvelope", 0.8),
            ("attack", 45.0),
            ("decay", 900.0),
            ("sustain", 0.75),
            ("release", 260.0),
            ("width", 0.25),
        ],
    },
];

pub(crate) static INFO: InstrumentInfo = InstrumentInfo {
    id: "subtractive",
    name: "Subtractive Synth",
    params: PARAMS,
    presets: PRESETS,
    pitches: Pitches::Range(24, 108),
    voices: 32,
    recorded: false,
    create: Poly::<Subtractive>::boxed,
};

struct Subtractive;

/// The waves beside the middle one: how far each is detuned and to the side, as parts of the most.
const SIDES: [(f32, f32); 4] = [(-1.0, -1.0), (1.0, 1.0), (-0.55, 0.6), (0.55, -0.6)];
/// The level of one of them next to the middle one.
const SIDE: f32 = 0.55;
/// How much the cutoff follows the pitch: a part of an octave for each octave.
const FOLLOW: f32 = 0.4;
/// How loud one note is.
const LEVEL: f32 = 0.13;

#[derive(Clone, Copy)]
struct Settings {
    shape: Shape,
    /// What each side wave's frequency is multiplied by.
    ratios: [f32; 4],
    /// The level of the middle wave and of each at the sides, the sum about as loud for any detune.
    levels: [f32; 2],
    /// The gains to the left and the right of each side wave.
    pans: [[f32; 2]; 4],
    sub: f32,
    cutoff: f32,
    /// Octaves the envelope opens the filter by.
    opens: f32,
    damping: f32,
    stages: Stages,
}

#[derive(Clone, Copy)]
struct Voice {
    hertz: f32,
    phases: [Phase; 5],
    sub: Phase,
    /// What the pitch and the velocity multiply the cutoff by.
    bright: f32,
    gain: f32,
    envelope: Envelope,
    filters: [[Filter; 2]; 2],
    cutoff: Glide,
    damping: Glide,
    sub_level: Glide,
}

impl Voice {
    fn cutoff(&self, settings: &Settings, rate: f32) -> f32 {
        warp(settings.cutoff * self.bright * math::exp2(settings.opens * self.envelope.level()), rate)
    }
}

impl Sound for Subtractive {
    const INFO: &'static InstrumentInfo = &INFO;
    type Settings = Settings;
    type Voice = Voice;
    type Bus = ();

    fn settings(values: &Values, rate: f32) -> Settings {
        let detune = values.get("detune");
        // Waves on one pitch would only add up or cancel by chance: at no detune the middle one is alone.
        let side = SIDE * (detune / 3.0).min(1.0);
        let middle = 1.0 / (1.0 + 4.0 * side * side).sqrt();
        let width = values.get("width");
        Settings {
            shape: Shape::of(values.get("shape")),
            ratios: SIDES.map(|(part, _)| math::exp2(part * detune / 1_200.0)),
            levels: [middle, side * middle],
            pans: SIDES.map(|(_, to)| [(1.0 - to * width).sqrt(), (1.0 + to * width).sqrt()]),
            sub: values.get("sub"),
            cutoff: values.get("cutoff"),
            opens: values.get("filterEnvelope"),
            damping: damping(values.get("resonance")),
            stages: Stages::new(values.get("attack"), values.get("decay"), values.get("sustain"), values.get("release"), rate),
        }
    }

    fn start(note: &Note, settings: &Settings, rate: f32, _sound: Given) -> Option<Voice> {
        let mut chance = Chance::new(note.key);
        let mut voice = Voice {
            hertz: math::pitch_to_hertz(note.pitch),
            // The middle wave always starts the same way, so that notes have the same attack.
            phases: std::array::from_fn(|at| Phase::at(if at == 0 { 0.25 } else { chance.next() })),
            sub: Phase::at(0.0),
            bright: math::exp2((note.pitch - 60.0) / 12.0 * FOLLOW + (note.velocity - 0.8) * 1.5),
            gain: note.velocity * note.velocity.sqrt() * LEVEL,
            envelope: Envelope::default(),
            filters: Default::default(),
            cutoff: Glide::default(),
            damping: Glide::at(settings.damping),
            sub_level: Glide::at(settings.sub),
        };
        voice.cutoff = Glide::at(voice.cutoff(settings, rate));
        Some(voice)
    }

    fn release(voice: &mut Voice) {
        voice.envelope.release();
    }

    fn step(voice: &mut Voice, settings: &Settings, rate: f32) {
        voice.cutoff.step(voice.cutoff(settings, rate));
        voice.damping.step(settings.damping);
        voice.sub_level.step(settings.sub);
    }

    fn render(voice: &mut Voice, settings: &Settings, rate: f32, offset: usize, count: usize, out: &mut Step) {
        let step = voice.hertz / rate;
        let steps: [f32; 4] = settings.ratios.map(|ratio| step * ratio);
        let [middle_level, side_level] = settings.levels;
        let [left, right] = out;
        for i in 0..count.min(GRID) {
            let [middle, sides @ ..] = &mut voice.phases;
            let middle = settings.shape.wave(middle.next(f64::from(step)), step) * middle_level;
            let mut sound = [middle, middle];
            for ((phase, step), pans) in sides.iter_mut().zip(steps).zip(&settings.pans) {
                let side = settings.shape.wave(phase.next(f64::from(step)), step) * side_level;
                sound[0] += side * pans[0];
                sound[1] += side * pans[1];
            }
            let at = offset + i;
            let below = sine(voice.sub.next(f64::from(step) * 0.5)) * voice.sub_level.value(at);
            let damping = voice.damping.value(at);
            let coeffs = steep(voice.cutoff.value(at), damping);
            let gain = voice.envelope.next(&settings.stages) * voice.gain * room(damping);
            let [first, second] = &mut voice.filters;
            left[i] = steep_low(first, &coeffs, sound[0] + below) * gain;
            right[i] = steep_low(second, &coeffs, sound[1] + below) * gain;
        }
    }

    fn level(voice: &Voice) -> f32 {
        voice.envelope.level() * voice.gain
    }

    fn over(voice: &Voice, settings: &Settings) -> bool {
        voice.envelope.over(&settings.stages)
    }
}
