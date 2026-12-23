//! A bass: one wave through a low pass that snaps shut, a sine under it that keeps the low end whole,
//! and drive. In the middle, with nothing at the sides.

use kition_media_audio_dsp::math;

use crate::envelope::{Envelope, Stages};
use crate::filter::{Filter, damping, room, steep, steep_low, warp};
use crate::poly::{Given, Poly, Sound, Step, Values};
use crate::wave::{Glide, Phase, Shape, driven, push, sine};
use crate::{GRID, InstrumentInfo, Note, ParamSpec, Pitches, Preset, Unit};

static PARAMS: &[ParamSpec] = &[
    ParamSpec::choice("shape", "Shape", Shape::NAMES, 0),
    ParamSpec::new("sub", "Sub", 0.0, 1.0, 0.5, Unit::None),
    ParamSpec::log("cutoff", "Cutoff", 20.0, 20_000.0, 480.0, Unit::Hertz),
    ParamSpec::new("resonance", "Resonance", 0.0, 1.0, 0.2, Unit::None),
    ParamSpec::new("filterEnvelope", "Filter Envelope", -4.0, 4.0, 2.0, Unit::None),
    ParamSpec::log("attack", "Attack", 0.5, 1_000.0, 2.0, Unit::Milliseconds),
    ParamSpec::log("decay", "Decay", 0.5, 5_000.0, 700.0, Unit::Milliseconds),
    ParamSpec::new("sustain", "Sustain", 0.0, 1.0, 0.6, Unit::None),
    ParamSpec::log("release", "Release", 0.5, 3_000.0, 120.0, Unit::Milliseconds),
    ParamSpec::new("drive", "Drive", 0.0, 1.0, 0.3, Unit::None),
];

static PRESETS: &[Preset] = &[
    Preset { id: "roundBass", name: "Round Bass", params: &[] },
    Preset {
        id: "deepSub",
        name: "Deep Sub",
        params: &[
            ("shape", 2.0),
            ("sub", 1.0),
            ("cutoff", 180.0),
            ("resonance", 0.0),
            ("filterEnvelope", 0.5),
            ("attack", 6.0),
            ("decay", 1_500.0),
            ("sustain", 0.85),
            ("release", 220.0),
            ("drive", 0.05),
        ],
    },
    Preset {
        id: "pickedBass",
        name: "Picked Bass",
        params: &[
            ("shape", 1.0),
            ("sub", 0.35),
            ("cutoff", 600.0),
            ("resonance", 0.1),
            ("filterEnvelope", 2.8),
            ("attack", 1.0),
            ("decay", 1_400.0),
            ("sustain", 0.4),
            ("release", 90.0),
            ("drive", 0.15),
        ],
    },
    Preset {
        id: "squelch",
        name: "Squelch",
        params: &[
            ("sub", 0.3),
            ("cutoff", 260.0),
            ("resonance", 0.8),
            ("filterEnvelope", 3.0),
            ("attack", 1.0),
            ("decay", 800.0),
            ("sustain", 0.4),
            ("release", 70.0),
            ("drive", 0.45),
        ],
    },
    Preset {
        id: "growl",
        name: "Growl",
        params: &[
            ("shape", 1.0),
            ("sub", 0.6),
            ("cutoff", 700.0),
            ("resonance", 0.3),
            ("filterEnvelope", 1.5),
            ("attack", 4.0),
            ("decay", 1_200.0),
            ("sustain", 0.8),
            ("release", 160.0),
            ("drive", 0.75),
        ],
    },
];

pub(crate) static INFO: InstrumentInfo = InstrumentInfo {
    id: "bass",
    name: "Bass",
    params: PARAMS,
    presets: PRESETS,
    pitches: Pitches::Range(24, 67),
    voices: 16,
    recorded: false,
    create: Poly::<Bass>::boxed,
};

struct Bass;

/// How much the cutoff follows the pitch: a part of an octave for each octave, from the E at 82 Hz.
const FOLLOW: f32 = 0.5;
/// How loud one note is.
const LEVEL: f32 = 0.36;

#[derive(Clone, Copy)]
struct Settings {
    shape: Shape,
    sub: f32,
    cutoff: f32,
    opens: f32,
    damping: f32,
    push: f32,
    stages: Stages,
}

#[derive(Clone, Copy)]
struct Voice {
    step: f32,
    phase: Phase,
    under: Phase,
    bright: f32,
    gain: f32,
    envelope: Envelope,
    filter: [Filter; 2],
    cutoff: Glide,
    damping: Glide,
    sub: Glide,
    push: Glide,
}

impl Voice {
    fn cutoff(&self, settings: &Settings, rate: f32) -> f32 {
        warp(settings.cutoff * self.bright * math::exp2(settings.opens * self.envelope.level()), rate)
    }
}

impl Sound for Bass {
    const INFO: &'static InstrumentInfo = &INFO;
    type Settings = Settings;
    type Voice = Voice;
    type Bus = ();

    fn settings(values: &Values, rate: f32) -> Settings {
        Settings {
            shape: Shape::of(values.get("shape")),
            sub: values.get("sub"),
            cutoff: values.get("cutoff"),
            opens: values.get("filterEnvelope"),
            damping: damping(values.get("resonance")),
            push: push(values.get("drive")),
            stages: Stages::new(values.get("attack"), values.get("decay"), values.get("sustain"), values.get("release"), rate),
        }
    }

    fn start(note: &Note, settings: &Settings, rate: f32, _sound: Given) -> Option<Voice> {
        let mut voice = Voice {
            step: math::pitch_to_hertz(note.pitch) / rate,
            // A quarter period on, a saw and a triangle start at or near 0, and the sine with them.
            phase: Phase::at(if settings.shape == Shape::Saw { 0.5 } else { 0.25 }),
            under: Phase::at(0.0),
            bright: math::exp2((note.pitch - 40.0) / 12.0 * FOLLOW + (note.velocity - 0.8) * 1.5),
            gain: note.velocity * note.velocity.sqrt() * LEVEL,
            envelope: Envelope::default(),
            filter: Default::default(),
            cutoff: Glide::default(),
            damping: Glide::at(settings.damping),
            sub: Glide::at(settings.sub),
            push: Glide::at(settings.push),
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
        voice.sub.step(settings.sub);
        voice.push.step(settings.push);
    }

    fn render(voice: &mut Voice, settings: &Settings, _rate: f32, offset: usize, count: usize, out: &mut Step) {
        let step = voice.step;
        let [left, right] = out;
        for i in 0..count.min(GRID) {
            let at = offset + i;
            let wave = settings.shape.wave(voice.phase.next(f64::from(step)), step);
            let damping = voice.damping.value(at);
            let coeffs = steep(voice.cutoff.value(at), damping);
            let level = voice.envelope.next(&settings.stages);
            let filtered = steep_low(&mut voice.filter, &coeffs, wave * room(damping)) * 0.7;
            // The envelope comes before the drive: a note that fades also gets cleaner.
            let driven = driven(filtered * level, voice.push.value(at));
            let under = sine(voice.under.next(f64::from(step))) * voice.sub.value(at) * level * 0.7;
            let sound = (driven + under) * voice.gain;
            left[i] = sound;
            right[i] = sound;
        }
    }

    fn level(voice: &Voice) -> f32 {
        voice.envelope.level() * voice.gain
    }

    fn over(voice: &Voice, settings: &Settings) -> bool {
        voice.envelope.over(&settings.stages)
    }
}
