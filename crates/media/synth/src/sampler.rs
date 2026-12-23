//! A sampler: plays one sound at the pitch of its notes.
//!
//! The sound is read between its samples with a windowed sine over its argument. For a note above the
//! sound's own pitch the window is made wider and its cutoff lower by as much, so that nothing of the
//! sound is folded back from above half the sample rate; up to three octaves, where a voice takes eight
//! times the work.

use std::sync::{Arc, LazyLock};

use kition_media_audio_dsp::math;

use crate::envelope::{Envelope, Stages};
use crate::filter::{Filter, damping, steep, steep_low, warp};
use crate::poly::{Given, Poly, Step, Values};
use crate::sound::kernel;
use crate::wave::Glide;
use crate::{GRID, InstrumentInfo, Note, ParamSpec, Pitches, Preset, Sound, Unit};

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
    create: Poly::<Sampler>::boxed,
};

struct Sampler;

/// How many lobes of the sine over its argument the reading takes to each side, and how many entries
/// of the table there are for each.
const LOBES: usize = 10;
const FINE: usize = 512;
const ENTRIES: usize = LOBES * FINE;

/// The shape of its window (Kaiser's beta): false tones below 18,000 Hz are 80 dB below the true ones, at
/// 48,000 samples a second.
const SHAPE: f64 = 7.857;

/// How many times faster than recorded a sound is read without anything folded back.
const FASTEST: f32 = 8.0;

/// A one shot takes at most this long to fall silent when the music is stopped, in milliseconds.
const STOPS: f32 = 50.0;

/// The table is read at places with this many bits after the point.
const BITS: u32 = 16;

/// Each entry with the way to the next one.
type Kernel = [[f32; 2]; ENTRIES];

static KERNEL: LazyLock<Kernel> = LazyLock::new(|| {
    let value = |entry: usize| kernel(entry as f64 / FINE as f64, LOBES as f64, SHAPE) as f32;
    std::array::from_fn(|entry| [value(entry), value(entry + 1) - value(entry)])
});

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
    sound: Arc<Sound>,
    pitch: f32,
    /// Plays to the end of its sound, whenever it is let go of, unless the music is stopped.
    one_shot: bool,
    /// The place in the sound read next, with 32 bits after the point, and the way to the one after it.
    place: u64,
    step: u64,
    /// The way through the table from one sample of the sound to the next, at most [`FINE`] entries.
    through: u32,
    /// What makes a wider window as loud as the narrowest.
    share: f32,
    gain: f32,
    envelope: Envelope,
    filters: [[Filter; 2]; 2],
    cutoff: Glide,
    open: Glide,
    level: Glide,
}

impl Voice {
    fn tune(&mut self, settings: &Settings) {
        let faster = math::exp2((self.pitch - settings.root + settings.tune) / 12.0);
        self.share = (1.0 / faster).clamp(1.0 / FASTEST, 1.0);
        self.step = (f64::from(faster) * (1u64 << 32) as f64) as u64;
        self.through = (self.share * (FINE << BITS) as f32) as u32;
    }

    /// The sound at its place.
    #[inline]
    fn read(&self, kernel: &Kernel) -> [f32; 2] {
        let whole = (self.place >> 32) as usize;
        let past = (((self.place & u64::from(u32::MAX)) * u64::from(self.through)) >> 32) as u32;
        let (left, right) = (&self.sound.left[..], &self.sound.right[..]);
        let mut sum = [0.0; 2];
        // The samples from the place on, and the ones before it, the nearest first.
        let after = whole.saturating_add(1);
        let on = left.get(after..).unwrap_or_default().iter().zip(right.get(after..).unwrap_or_default());
        weigh(on, self.through - past, self.through, kernel, &mut sum);
        let last = left.len().min(right.len());
        let skipped = after.saturating_sub(last);
        let back = left.get(..after.min(last)).unwrap_or_default().iter().rev().zip(right.get(..after.min(last)).unwrap_or_default().iter().rev());
        let first = (skipped as u64 * u64::from(self.through) + u64::from(past)).min(u64::from(u32::MAX)) as u32;
        weigh(back, first, self.through, kernel, &mut sum);
        sum.map(|side| side * self.share)
    }
}

/// Adds samples weighted by the table, the first one at `at` in it and each other `through` further on.
#[inline]
fn weigh<'a>(samples: impl Iterator<Item = (&'a f32, &'a f32)>, mut at: u32, through: u32, kernel: &Kernel, sum: &mut [f32; 2]) {
    for (left, right) in samples {
        let Some([value, way]) = kernel.get((at >> BITS) as usize) else { break };
        let weight = value + way * ((at & ((1 << BITS) - 1)) as f32 / (1u32 << BITS) as f32);
        sum[0] += left * weight;
        sum[1] += right * weight;
        at += through;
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
            sound: sound.clone(),
            pitch: note.pitch,
            one_shot: settings.one_shot,
            place: start << 32,
            step: 0,
            through: 0,
            share: 1.0,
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
            let mut sound = voice.read(settings.kernel);
            voice.place = voice.place.saturating_add(voice.step);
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
        // After the last sample the window still reaches back to it.
        let rings = LOBES as u64 * FASTEST as u64;
        voice.envelope.over(&settings.stages) || voice.place >> 32 >= voice.sound.frames() + rings
    }
}
