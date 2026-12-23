//! A sampler: plays one sound at the pitch of its notes.

use kition_media_audio_dsp::math;

use crate::envelope::{Envelope, Stages};
use crate::filter::{Filter, damping, steep, steep_low, warp};
use crate::poly::{Given, Poly, Step, Values};
use crate::reader::{KERNEL, Kernel, Reader};
use crate::wave::Glide;
use crate::{GRID, InstrumentInfo, Note, ParamSpec, Pitches, Preset, Unit};

/// A cutoff here is none.
const OPEN: f32 = 20_000.0;

static PARAMS: &[ParamSpec] = &[
    ParamSpec::new("root", "Root", 0.0, 127.0, 60.0, Unit::Semitones),
    ParamSpec::new("tune", "Tune", -12.0, 12.0, 0.0, Unit::Semitones),
    ParamSpec::new("start", "Start", 0.0, 10_000.0, 0.0, Unit::Milliseconds),
    // The shortest is within one sample: the sound begins as it was recorded.
    ParamSpec::log("attack", "Attack", 0.01, 5_000.0, 0.01, Unit::Milliseconds),
    ParamSpec::log("decay", "Decay", 0.5, 20_000.0, 1_000.0, Unit::Milliseconds),
    ParamSpec::new("sustain", "Sustain", 0.0, 1.0, 1.0, Unit::None),
    ParamSpec::log("release", "Release", 0.5, 8_000.0, 200.0, Unit::Milliseconds),
    ParamSpec::log("cutoff", "Cutoff", 20.0, OPEN, OPEN, Unit::Hertz),
    ParamSpec::toggle("oneShot", "One Shot", true),
    ParamSpec::new("level", "Level", 0.0, 2.0, 1.0, Unit::None),
];

static PRESETS: &[Preset] = &[
    Preset { id: "oneShot", name: "One Shot", params: &[] },
    Preset {
        id: "keys",
        name: "Keys",
        params: &[("oneShot", 0.0), ("attack", 1.0), ("decay", 4_000.0), ("sustain", 0.8), ("release", 350.0), ("level", 0.6)],
    },
    Preset {
        id: "softPad",
        name: "Soft Pad",
        params: &[
            ("oneShot", 0.0),
            ("cutoff", 2_500.0),
            ("attack", 400.0),
            ("decay", 3_000.0),
            ("sustain", 0.85),
            ("release", 1_800.0),
            ("level", 0.6),
        ],
    },
    Preset {
        id: "stab",
        name: "Stab",
        params: &[("oneShot", 0.0), ("attack", 0.5), ("decay", 260.0), ("sustain", 0.0), ("release", 60.0), ("level", 0.8)],
    },
];

pub(crate) static INFO: InstrumentInfo = InstrumentInfo {
    id: "sampler",
    name: "Sampler",
    params: PARAMS,
    presets: PRESETS,
    pitches: Pitches::Range(24, 96),
    voices: 32,
    recorded: false,
    create: Poly::<Sampler>::boxed,
};

struct Sampler;

/// A one shot takes at most this long to fall silent when the music is stopped, in milliseconds.
const STOPS: f32 = 50.0;

#[derive(Clone, Copy)]
struct Settings {
    kernel: &'static Kernel,
    /// The pitch the sound was recorded at, in semitones.
    root: f32,
    tune: f32,
    /// The sample a note starts with.
    start: f32,
    one_shot: bool,
    /// How many samples a one shot takes to fall silent when the music is stopped.
    stops: u32,
    cutoff: f32,
    /// 1 when the filter is out of the way.
    open: f32,
    damping: f32,
    stages: Stages,
    level: f32,
}

struct Voice {
    reader: Reader,
    /// How many samples its sound has.
    frames: u64,
    pitch: f32,
    /// Plays to the end of its sound, whenever it is let go of, unless the music is stopped.
    one_shot: bool,
    gain: f32,
    envelope: Envelope,
    filters: [[Filter; 2]; 2],
    cutoff: Glide,
    open: Glide,
    level: Glide,
}

impl Voice {
    fn tune(&mut self, settings: &Settings) {
        self.reader.speed(math::exp2((self.pitch - settings.root + settings.tune) / 12.0));
    }
}

impl crate::poly::Sound for Sampler {
    const INFO: &'static InstrumentInfo = &INFO;
    const PLAYS_SOUND: bool = true;
    type Settings = Settings;
    type Voice = Voice;
    type Bus = ();

    fn settings(values: &Values, rate: f32) -> Settings {
        let cutoff = values.get("cutoff");
        Settings {
            kernel: &KERNEL,
            root: values.get("root"),
            tune: values.get("tune"),
            start: values.get("start") * 0.001 * rate,
            one_shot: values.get("oneShot") >= 0.5,
            stops: (values.get("release").min(STOPS) * 0.001 * rate).max(1.0) as u32,
            cutoff: warp(cutoff, rate),
            open: if cutoff >= OPEN { 1.0 } else { 0.0 },
            damping: damping(0.0),
            stages: Stages::new(values.get("attack"), values.get("decay"), values.get("sustain"), values.get("release"), rate),
            level: values.get("level"),
        }
    }

    fn start(note: &Note, settings: &Settings, _rate: f32, sound: Given) -> Option<Voice> {
        let start = settings.start.round() as u64;
        let sound = sound.filter(|sound| start < sound.frames())?;
        let mut voice = Voice {
            reader: Reader::new(sound, start),
            frames: sound.frames(),
            pitch: note.pitch,
            one_shot: settings.one_shot,
            gain: note.velocity * note.velocity.sqrt(),
            envelope: Envelope::default(),
            filters: Default::default(),
            cutoff: Glide::at(settings.cutoff),
            open: Glide::at(settings.open),
            level: Glide::at(settings.level),
        };
        voice.tune(settings);
        Some(voice)
    }

    fn release(voice: &mut Voice) {
        if !voice.one_shot {
            voice.envelope.release();
        }
    }

    fn one_shot(voice: &Voice, settings: &Settings) -> Option<u32> {
        voice.one_shot.then_some(settings.stops)
    }

    fn step(voice: &mut Voice, settings: &Settings, _rate: f32) {
        voice.tune(settings);
        voice.cutoff.step(settings.cutoff);
        voice.open.step(settings.open);
        voice.level.step(settings.level);
    }

    fn render(voice: &mut Voice, settings: &Settings, _rate: f32, offset: usize, count: usize, out: &mut Step) {
        let [left, right] = out;
        for i in 0..count.min(GRID) {
            let at = offset + i;
            let mut sound = voice.reader.next(settings.kernel);
            let open = voice.open.value(at);
            if open < 1.0 {
                let coeffs = steep(voice.cutoff.value(at), settings.damping);
                for (sound, filter) in sound.iter_mut().zip(&mut voice.filters) {
                    let low = steep_low(filter, &coeffs, *sound);
                    *sound = low + (*sound - low) * open;
                }
            }
            let gain = voice.envelope.next(&settings.stages) * voice.gain * voice.level.value(at);
            left[i] = sound[0] * gain;
            right[i] = sound[1] * gain;
        }
    }

    fn level(voice: &Voice) -> f32 {
        voice.envelope.level() * voice.gain
    }

    fn over(voice: &Voice, settings: &Settings) -> bool {
        voice.envelope.over(&settings.stages) || voice.reader.over(voice.frames)
    }
}
