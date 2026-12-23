//! An electric piano: a struck tine before a pickup. The body is a sine that bends the phase of
//! another of the same pitch, which gives the overtones a pickup does and lets them die away first
//! (J. Chowning, "The synthesis of complex audio spectra by means of frequency modulation", J. Audio
//! Eng. Soc. 21, 1973). The stroke itself is heard in the tine's own higher modes, which are those of a
//! bar clamped at one end: 6.267 and 17.55 times the lowest (N. Fletcher, T. Rossing, "The Physics of
//! Musical Instruments").

use kition_media_audio_dsp::math;

use crate::envelope::{OVER, fall};
use crate::poly::{Given, Poly, Sound, Step, Values};
use crate::wave::{Glide, Phase, sine};
use crate::{GRID, InstrumentInfo, Note, ParamSpec, Pitches, Preset, Unit};

static PARAMS: &[ParamSpec] = &[
    ParamSpec::new("brightness", "Brightness", 0.0, 1.0, 0.5, Unit::None),
    ParamSpec::new("tine", "Tine", 0.0, 1.0, 0.4, Unit::None),
    ParamSpec::log("decay", "Decay", 0.5, 20_000.0, 7_000.0, Unit::Milliseconds),
    ParamSpec::log("release", "Release", 0.5, 3_000.0, 350.0, Unit::Milliseconds),
    ParamSpec::new("tremoloRate", "Tremolo Rate", 0.1, 12.0, 4.5, Unit::Hertz),
    ParamSpec::new("tremoloDepth", "Tremolo Depth", 0.0, 1.0, 0.0, Unit::None),
];

static PRESETS: &[Preset] = &[
    Preset { id: "stagePiano", name: "Stage Piano", params: &[] },
    Preset { id: "mellowPiano", name: "Mellow Piano", params: &[("brightness", 0.2), ("tine", 0.15), ("decay", 8_500.0), ("release", 500.0)] },
    Preset {
        id: "swayingPiano",
        name: "Swaying Piano",
        params: &[("brightness", 0.45), ("tine", 0.3), ("release", 450.0), ("tremoloRate", 4.8), ("tremoloDepth", 0.55)],
    },
    Preset { id: "bellPiano", name: "Bell Piano", params: &[("brightness", 0.35), ("tine", 1.0), ("decay", 10_000.0), ("release", 1_400.0)] },
    Preset { id: "bitingPiano", name: "Biting Piano", params: &[("brightness", 0.95), ("tine", 0.5), ("decay", 5_000.0), ("release", 220.0)] },
];

pub(crate) static INFO: InstrumentInfo = InstrumentInfo {
    id: "electricPiano",
    name: "Electric Piano",
    params: PARAMS,
    presets: PRESETS,
    pitches: Pitches::Range(28, 100),
    voices: 48,
    recorded: false,
    create: Poly::<ElectricPiano>::boxed,
};

struct ElectricPiano;

/// The modes of the tine above the lowest: how many times its frequency, how loud, and how long they
/// ring at the middle C in milliseconds.
const MODES: [(f32, f32, f32); 2] = [(6.267, 0.34, 420.0), (17.55, 0.2, 170.0)];
/// The two halves of the sound are this far apart, in octaves, and to the sides.
const APART: f32 = 0.8 / 1_200.0;
const SIDEWAYS: f32 = 0.35;
/// How loud one note is.
const LEVEL: f32 = 0.17;

#[derive(Clone, Copy)]
struct Settings {
    brightness: f32,
    tine: f32,
    decay: f32,
    /// What the level is multiplied by every sample once the note is let go of.
    release: f32,
    tremolo: f32,
    depth: f32,
}

#[derive(Clone, Copy)]
struct Voice {
    pitch: f32,
    velocity: f32,
    gain: f32,
    /// Rises in the first samples, so that the stroke does not click.
    rise: f32,
    rises: f32,
    steps: [f32; 2],
    bodies: [Phase; 2],
    pickup: Phase,
    /// A body that fades quickly and one that rings on, and what each is multiplied by a sample.
    early: f32,
    late: f32,
    falls: [f32; 2],
    /// How far the pickup bends the body, now and what of it is left.
    bend: Glide,
    modes: [Mode; 2],
    tine: Glide,
    released: bool,
    let_go: f32,
}

#[derive(Clone, Copy, Default)]
struct Mode {
    phase: Phase,
    step: f32,
    level: f32,
    fall: f32,
}

impl Voice {
    fn bend(&self, settings: &Settings) -> f32 {
        // Less for high notes, whose overtones would have no room, and for soft ones.
        let room = math::exp2((60.0 - self.pitch) / 26.0).min(2.0);
        let hard = 0.25 + 0.95 * self.velocity * self.velocity;
        let left = 0.25 * self.late + 0.75 * self.early;
        // As parts of a turn.
        (0.15 + 2.6 * settings.brightness * settings.brightness) * room * hard * left / std::f32::consts::TAU
    }

    fn body(&self) -> f32 {
        0.45 * self.early + 0.55 * self.late
    }
}

impl Sound for ElectricPiano {
    const INFO: &'static InstrumentInfo = &INFO;
    type Settings = Settings;
    type Voice = Voice;
    type Bus = (Phase, Option<Glide>);

    fn settings(values: &Values, rate: f32) -> Settings {
        Settings {
            brightness: values.get("brightness"),
            tine: values.get("tine"),
            decay: values.get("decay"),
            release: fall(values.get("release"), rate),
            tremolo: values.get("tremoloRate") / rate,
            depth: values.get("tremoloDepth"),
        }
    }

    fn start(note: &Note, settings: &Settings, rate: f32, _sound: Given) -> Option<Voice> {
        let hertz = math::pitch_to_hertz(note.pitch);
        // High tines are shorter and stop sooner.
        let shorter = math::exp2((60.0 - note.pitch) / 24.0).clamp(0.2, 2.0);
        let modes = MODES.map(|(times, level, ms)| {
            let hertz = hertz * times;
            // Nothing above 0.4 of the sample rate, and less just below it.
            let heard = ((0.4 * rate - hertz) / (0.05 * rate)).clamp(0.0, 1.0);
            let level = level * heard * note.velocity * (0.4 + note.velocity);
            Mode { phase: Phase::at(0.0), step: (hertz / rate).min(0.45), level, fall: fall(ms * shorter, rate) }
        });
        let mut voice = Voice {
            pitch: note.pitch,
            velocity: note.velocity,
            gain: note.velocity * note.velocity.sqrt() * LEVEL,
            rise: 0.0,
            rises: 1.0 / (0.0012 * rate),
            steps: [-1.0, 1.0].map(|side| hertz * math::exp2(side * APART) / rate),
            bodies: [Phase::at(0.0); 2],
            pickup: Phase::at(0.0),
            early: 1.0,
            late: 1.0,
            falls: [0.3, 1.0].map(|part| fall(settings.decay * part * shorter, rate)),
            bend: Glide::default(),
            modes,
            tine: Glide::at(settings.tine),
            released: false,
            let_go: 1.0,
        };
        voice.bend = Glide::at(voice.bend(settings));
        Some(voice)
    }

    fn release(voice: &mut Voice) {
        voice.released = true;
    }

    fn step(voice: &mut Voice, settings: &Settings, _rate: f32) {
        voice.bend.step(voice.bend(settings));
        voice.tine.step(settings.tine);
    }

    fn render(voice: &mut Voice, settings: &Settings, _rate: f32, offset: usize, count: usize, out: &mut Step) {
        let [left, right] = out;
        let pickup = (voice.steps[0] + voice.steps[1]) * 0.5;
        for i in 0..count.min(GRID) {
            let at = offset + i;
            let bend = voice.bend.value(at) * sine(voice.pickup.next(f64::from(pickup)));
            let body = voice.body();
            let [one, two] = &mut voice.bodies;
            let one = sine(one.next(f64::from(voice.steps[0])) + bend) * body;
            let two = sine(two.next(f64::from(voice.steps[1])) + bend) * body;
            let mut stroke = 0.0;
            for mode in &mut voice.modes {
                stroke += sine(mode.phase.next(f64::from(mode.step))) * mode.level;
                mode.level *= mode.fall;
            }
            voice.early *= voice.falls[0];
            voice.late *= voice.falls[1];
            voice.rise = (voice.rise + voice.rises).min(1.0);
            if voice.released {
                voice.let_go *= settings.release;
            }
            let gain = voice.gain * voice.rise * voice.let_go;
            let stroke = stroke * voice.tine.value(at);
            left[i] = (one * (0.5 + SIDEWAYS * 0.5) + two * (0.5 - SIDEWAYS * 0.5) + stroke) * gain;
            right[i] = (one * (0.5 - SIDEWAYS * 0.5) + two * (0.5 + SIDEWAYS * 0.5) + stroke) * gain;
        }
    }

    fn level(voice: &Voice) -> f32 {
        voice.body() * voice.let_go * voice.gain
    }

    fn over(voice: &Voice, _settings: &Settings) -> bool {
        voice.body() * voice.let_go < OVER
    }

    /// The tremolo goes from side to side.
    fn mix((phase, depth): &mut Self::Bus, settings: &Settings, offset: usize, count: usize, sum: &mut Step) {
        let depth = depth.get_or_insert(Glide::at(settings.depth));
        if offset == 0 {
            depth.step(settings.depth);
        }
        let [left, right] = sum;
        for i in 0..count.min(GRID) {
            let sway = sine(phase.next(f64::from(settings.tremolo)));
            let depth = depth.value(offset + i) * 0.5;
            left[i] *= 1.0 - depth * (1.0 - sway);
            right[i] *= 1.0 - depth * (1.0 + sway);
        }
    }
}
