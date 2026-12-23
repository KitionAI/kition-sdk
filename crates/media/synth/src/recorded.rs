//! Instruments that play recordings of their own: one [`Zone`] for every few pitches and for soft and hard
//! notes, brought to the pitch of the note. What a player does with a note is not in the recordings but
//! worked out here, from the notes alone, so that it follows the phrase:
//!
//! * **One breath, one bow.** On an instrument that plays one note at a time, a note that begins while the one
//!   before is held, or a moment after it, goes on from it: the finger moves, and the tone does not start
//!   again. Now and then the pitch slides there, from no further than a hand reaches, and never out of a
//!   short note. On the same pitch, or after a longer gap, the tone starts anew.
//! * **A held note lives.** Its vibrato begins late and grows, it opens and closes, and its overtones with it.
//!   How fast and how deep differs a little from note to note.
//! * **How hard it is played** changes the overtones and not only the level.

use std::marker::PhantomData;

use kition_media_audio_dsp::math;

use crate::envelope::{OVER, fall};
use crate::poly::{Given, Poly, Sound, Step, Values};
use crate::reader::{KERNEL, Kernel, Reader};
use crate::wave::{Chance, Glide, sine};
use crate::{Drum, GRID, InstrumentInfo, Note, ParamSpec, Pitches, Preset, Unit, Zone};

const fn brightness() -> ParamSpec {
    ParamSpec::new("brightness", "Brightness", 0.0, 1.0, 0.5, Unit::None)
}
const fn width(default: f32) -> ParamSpec {
    ParamSpec::new("width", "Width", 0.0, 1.0, default, Unit::None)
}
const fn release(default: f32) -> ParamSpec {
    ParamSpec::log("release", "Release", 5.0, 8_000.0, default, Unit::Milliseconds)
}
const fn attack(default: f32) -> ParamSpec {
    ParamSpec::log("attack", "Attack", 0.5, 3_000.0, default, Unit::Milliseconds)
}

/// The parameters of an instrument that sings: how fast, how deep and how late its vibrato is, and how long
/// the widest slide takes.
macro_rules! singing {
    ($rate:expr, $depth:expr, $delay:expr, $slide:expr) => {
        &[
            brightness(),
            ParamSpec::new("vibratoRate", "Vibrato Rate", 0.5, 12.0, $rate, Unit::Hertz),
            ParamSpec::new("vibratoDepth", "Vibrato Depth", 0.0, 1.0, $depth, Unit::Semitones),
            ParamSpec::log("vibratoDelay", "Vibrato Delay", 1.0, 3_000.0, $delay, Unit::Milliseconds),
            ParamSpec::log("slide", "Slide", 1.0, 1_000.0, $slide, Unit::Milliseconds),
            attack(25.0),
            release(180.0),
            width(0.5),
        ]
    };
}

/// A drum kit as it was recorded, on the pitches of the General MIDI percussion map.
static KIT: &[Drum] = &[
    Drum { pitch: 36, id: "kick", name: "Kick" },
    Drum { pitch: 37, id: "sideStick", name: "Side Stick" },
    Drum { pitch: 38, id: "snare", name: "Snare" },
    Drum { pitch: 42, id: "closedHat", name: "Closed Hat" },
    Drum { pitch: 43, id: "lowTom", name: "Low Tom" },
    Drum { pitch: 44, id: "pedalHat", name: "Pedal Hat" },
    Drum { pitch: 46, id: "openHat", name: "Open Hat" },
    Drum { pitch: 48, id: "highTom", name: "High Tom" },
    Drum { pitch: 49, id: "crash", name: "Crash" },
    Drum { pitch: 51, id: "ride", name: "Ride" },
    Drum { pitch: 54, id: "tambourine", name: "Tambourine" },
    Drum { pitch: 82, id: "shaker", name: "Shaker" },
];
/// The hats, of which one sounds at a time.
const HATS: [f32; 3] = [42.0, 44.0, 46.0];

/// How an instrument is played.
pub(crate) struct Style {
    /// One note at a time, and a phrase in one breath.
    sings: bool,
    /// A note plays to its end however it is let go of from this pitch up: a piano has no dampers on its
    /// shortest strings, and a drum none at all.
    rings: f32,
    /// How much of the overtones a note at velocity 0 has, and what one at 1 has more.
    open: (f32, f32),
    /// Where the overtones begin, in hertz.
    over: f32,
}

/// One of them.
pub(crate) trait Kind: 'static {
    const INFO: &'static InstrumentInfo;
    const STYLE: Style;
}

macro_rules! kind {
    ($kind:ident, $info:ident, $style:expr, $id:literal, $name:literal, $voices:literal, $pitches:expr, $params:expr, [$($preset:expr),* $(,)?]) => {
        pub(crate) struct $kind;
        impl Kind for $kind {
            const INFO: &'static InstrumentInfo = &$info;
            const STYLE: Style = $style;
        }
        pub(crate) static $info: InstrumentInfo = InstrumentInfo {
            id: $id,
            name: $name,
            params: $params,
            presets: &[$($preset),*],
            pitches: $pitches,
            voices: $voices,
            recorded: true,
            create: Poly::<Recorded<$kind>>::boxed,
        };
    };
}

const fn preset(id: &'static str, name: &'static str, params: &'static [(&'static str, f32)]) -> Preset {
    Preset { id, name, params }
}

kind!(
    Piano,
    PIANO,
    Style { sings: false, rings: 90.0, open: (0.55, 0.55), over: 1_800.0 },
    "piano",
    "Piano",
    48,
    Pitches::Range(21, 108),
    &[brightness(), release(320.0), width(1.0)],
    [
        preset("grandPiano", "Grand Piano", &[]),
        preset("warmPiano", "Warm Piano", &[("brightness", 0.25), ("release", 450.0)]),
        preset("brightPiano", "Bright Piano", &[("brightness", 0.8)]),
        preset("closePiano", "Close Piano", &[("brightness", 0.35), ("release", 240.0), ("width", 0.4)]),
        preset("shortPiano", "Short Piano", &[("brightness", 0.6), ("release", 90.0), ("width", 0.7)]),
    ]
);
kind!(
    Bass,
    BASS,
    Style { sings: false, rings: 128.0, open: (0.5, 0.6), over: 700.0 },
    "electricBass",
    "Electric Bass",
    8,
    Pitches::Range(28, 60),
    &[brightness(), release(110.0), width(0.0)],
    [
        preset("fingerBass", "Finger Bass", &[]),
        preset("warmBass", "Warm Bass", &[("brightness", 0.2), ("release", 140.0)]),
        preset("openBass", "Open Bass", &[("brightness", 0.8), ("release", 160.0)]),
        preset("shortBass", "Short Bass", &[("brightness", 0.4), ("release", 45.0)]),
    ]
);
kind!(
    Drums,
    DRUMS,
    Style { sings: false, rings: 0.0, open: (0.75, 0.3), over: 2_500.0 },
    "acousticDrums",
    "Acoustic Drums",
    32,
    Pitches::Drums(KIT),
    &[
        ParamSpec::new("tune", "Tune", -12.0, 12.0, 0.0, Unit::Semitones),
        ParamSpec::log("decay", "Decay", 30.0, 20_000.0, 20_000.0, Unit::Milliseconds),
        brightness(),
        width(1.0),
    ],
    [
        preset("acousticKit", "Acoustic Kit", &[]),
        preset("dryKit", "Dry Kit", &[("decay", 420.0), ("brightness", 0.45), ("width", 0.5)]),
        preset("darkKit", "Dark Kit", &[("tune", -2.0), ("brightness", 0.2)]),
        preset("smallKit", "Small Kit", &[("tune", 3.0), ("decay", 600.0), ("width", 0.6)]),
    ]
);
kind!(
    Strings,
    STRINGS,
    Style { sings: false, rings: 128.0, open: (0.45, 0.6), over: 1_600.0 },
    "strings",
    "String Section",
    32,
    Pitches::Range(36, 96),
    &[brightness(), attack(40.0), release(700.0), width(1.0)],
    [
        preset("stringSection", "String Section", &[]),
        preset("slowStrings", "Slow Strings", &[("attack", 600.0), ("release", 1_600.0)]),
        preset("darkStrings", "Dark Strings", &[("brightness", 0.2), ("attack", 160.0), ("release", 1_000.0)]),
        preset("quickStrings", "Quick Strings", &[("brightness", 0.6), ("attack", 2.0), ("release", 260.0)]),
    ]
);
kind!(
    Flute,
    FLUTE,
    Style { sings: true, rings: 128.0, open: (0.45, 0.6), over: 1_900.0 },
    "flute",
    "Flute",
    1,
    Pitches::Range(60, 96),
    singing!(4.9, 0.08, 420.0, 40.0),
    [
        preset("soloFlute", "Solo Flute", &[]),
        preset("plainFlute", "Plain Flute", &[("brightness", 0.4), ("vibratoDepth", 0.0), ("slide", 15.0)]),
        preset("softFlute", "Soft Flute", &[("brightness", 0.2), ("attack", 45.0), ("release", 260.0)]),
        preset("singingFlute", "Singing Flute", &[("brightness", 0.6), ("vibratoDepth", 0.22), ("vibratoDelay", 260.0), ("slide", 90.0)]),
    ]
);
kind!(
    Fiddle,
    FIDDLE,
    Style { sings: true, rings: 128.0, open: (0.45, 0.6), over: 1_900.0 },
    "fiddle",
    "Two-String Fiddle",
    1,
    Pitches::Range(62, 93),
    singing!(5.5, 0.13, 360.0, 60.0),
    [
        preset("soloFiddle", "Solo Fiddle", &[]),
        preset("plainFiddle", "Plain Fiddle", &[("brightness", 0.4), ("vibratoDepth", 0.0), ("slide", 20.0)]),
        preset("softFiddle", "Soft Fiddle", &[("brightness", 0.15), ("attack", 60.0), ("release", 280.0)]),
        preset(
            "cryingFiddle",
            "Crying Fiddle",
            &[("brightness", 0.6), ("vibratoRate", 6.1), ("vibratoDepth", 0.42), ("vibratoDelay", 200.0), ("slide", 150.0)]
        ),
    ]
);
kind!(
    Zither,
    ZITHER,
    Style { sings: false, rings: 128.0, open: (0.5, 0.6), over: 1_800.0 },
    "zither",
    "Zither",
    32,
    Pitches::Range(45, 93),
    &[brightness(), release(2_600.0), width(0.7)],
    [
        preset("openZither", "Open Zither", &[]),
        preset("softZither", "Soft Zither", &[("brightness", 0.2)]),
        preset("brightZither", "Bright Zither", &[("brightness", 0.8)]),
        preset("dampedZither", "Damped Zither", &[("brightness", 0.4), ("release", 180.0)]),
    ]
);

pub(crate) struct Recorded<K>(PhantomData<K>);

/// A note goes on from the one before when it begins at most so long after its end, in milliseconds.
const BREATH: f32 = 45.0;
/// How long the one takes over from the other then, and how far into its recording the new one begins: past
/// the start of the tone.
const CROSS: f32 = 60.0;
const PAST: f32 = 350.0;
/// On the same pitch the tone starts again, and the one before rings into it for so long.
const TURNS: f32 = 120.0;
/// The widest step one breath or one bow takes, in semitones, and the widest slide.
const REACH: f32 = 12.5;
const SLIDES: f32 = 3.0;
/// Out of a note that sounded for less than this, in seconds, nothing slides: fingers that run land at once.
const RUNS: f32 = 0.28;
/// How long a finger takes that lands at once, in seconds.
const LANDS: f32 = 0.012;
/// A drum, or a string without a damper, takes at most this long to fall silent when the music is stopped.
const STOPS: f32 = 50.0;
/// Decays from here on are the recording's own.
const OWN: f32 = 20_000.0;

#[derive(Clone, Copy)]
pub(crate) struct Settings {
    kernel: &'static Kernel,
    open: f32,
    width: f32,
    tune: f32,
    /// What a sample adds to the rise of a note, and what one takes from a note that is let go of.
    rises: f32,
    release: f32,
    decay: f32,
    /// Periods a grid step, semitones and seconds.
    vibrato: (f32, f32, f32),
    /// Seconds the widest slide takes.
    slide: f32,
    /// What a sample moves the filter that parts the overtones from the rest.
    parts: f32,
    stops: u32,
    /// Seconds from one point of the grid to the next.
    apart: f32,
}

pub(crate) struct Voice {
    reader: Reader,
    zone: Zone,
    pitch: f32,
    gain: f32,
    velocity: f32,
    rings: bool,
    /// How long it has sounded, in seconds.
    time: f32,
    /// Whether it went on from another note, and how far from there it still is: semitones, how much of the
    /// way is done, and what a grid step does of it.
    tied: bool,
    from: f32,
    slid: f32,
    slides: f32,
    /// What is this note's own: how fast, how deep and how late its vibrato is beside others, and where in
    /// their periods the vibrato and two slow wanderings are.
    own: [f32; 3],
    turns: [f32; 3],
    rise: f32,
    rises: Option<f32>,
    open: Glide,
    loud: Glide,
    width: Glide,
    low: [f32; 2],
    released: bool,
    let_go: f32,
}

/// The recording for a note: on its own pitch for a drum, on the nearest for others; for its velocity; and by
/// chance one of several.
fn choose(zones: &[Zone], note: &Note, chance: f32) -> Option<Zone> {
    let drum = zones.iter().any(|zone| zone.pitch.is_some());
    let on = |zone: &&Zone| !drum || zone.pitch.is_some_and(|pitch| f32::from(pitch) == note.pitch.round());
    let far = |zone: &Zone| (zone.root - note.pitch).abs();
    let root = zones.iter().filter(on).min_by(|a, b| far(a).total_cmp(&far(b)).then(a.root.total_cmp(&b.root)))?.root;
    let own = || zones.iter().filter(on).filter(|zone| zone.root == root);
    let layers = || own().map(|zone| zone.velocity);
    let layer = layers().filter(|top| *top >= note.velocity).min_by(f32::total_cmp).or_else(|| layers().max_by(f32::total_cmp))?;
    let takes = || own().filter(|zone| zone.velocity == layer);
    let count = takes().count();
    takes().nth(((chance * 0.5 + 0.5) * count as f32) as usize % count.max(1)).copied()
}

/// From 0 to 1 with no corner at either end.
fn smooth(part: f32) -> f32 {
    let part = part.clamp(0.0, 1.0);
    part * part * (3.0 - 2.0 * part)
}

impl Voice {
    /// How far a breath or a bow has opened: it opens in the first half of a second, and tires after one.
    fn pressure(&self) -> f32 {
        let opened = if self.tied { 1.0 - 0.35 * math::exp(-self.time / 0.18) } else { 1.0 - math::exp(-self.time / 0.2) };
        opened - 0.45 * smooth((self.time - 1.0) / 2.6)
    }

    fn loud(&self, style: &Style) -> f32 {
        if style.sings { 0.78 + 0.3 * self.pressure() } else { 1.0 }
    }

    fn open(&self, style: &Style, settings: &Settings) -> f32 {
        let hard = style.open.0 + style.open.1 * self.velocity;
        let alive = if style.sings { 0.7 + 0.4 * self.pressure() } else { 1.0 };
        (hard * alive * settings.open).min(2.5)
    }

    /// The pitch now, moved on by a step of the grid.
    fn bend(&mut self, style: &Style, settings: &Settings) -> f32 {
        if !style.sings {
            return settings.tune;
        }
        let (rate, depth, delay) = settings.vibrato;
        self.slid = (self.slid + self.slides).min(1.0);
        let grown = ((self.time - delay * self.own[2]) / 0.6).clamp(0.0, 1.0);
        let speeds = [rate * self.own[0], 0.43 * settings.apart, 0.87 * settings.apart];
        for (turn, speed) in self.turns.iter_mut().zip(speeds) {
            *turn = (*turn + speed).fract();
        }
        let shake = sine(self.turns[0]) * depth * self.own[1] * smooth(grown) * (1.0 + 0.25 * sine(self.turns[1]));
        let wander = 0.02 * sine(self.turns[1]) + 0.012 * sine(self.turns[2]);
        self.from * (1.0 - smooth(self.slid)) + shake + wander
    }
}

impl<K: Kind> Sound for Recorded<K> {
    const INFO: &'static InstrumentInfo = K::INFO;
    const PLAYS_SOUND: bool = true;
    const SOLO: bool = K::STYLE.sings;
    type Settings = Settings;
    type Voice = Voice;
    type Bus = ();

    fn settings(values: &Values, rate: f32) -> Settings {
        let or = |id: &str, other: f32| values.find(id).unwrap_or(other);
        let decay = or("decay", OWN);
        let apart = GRID as f32 / rate;
        Settings {
            kernel: &KERNEL,
            open: math::exp2((values.get("brightness") - 0.5) * 3.0),
            width: values.get("width"),
            tune: or("tune", 0.0),
            rises: 1.0 / (or("attack", 0.5) * 0.001 * rate).max(1.0),
            release: fall(or("release", STOPS), rate),
            decay: if decay >= OWN { 1.0 } else { fall(decay, rate) },
            vibrato: (or("vibratoRate", 0.0) * apart, or("vibratoDepth", 0.0), or("vibratoDelay", 0.0) * 0.001),
            slide: or("slide", 0.0) * 0.001,
            parts: 1.0 - math::exp(-std::f32::consts::TAU * K::STYLE.over / rate),
            stops: (STOPS * 0.001 * rate).max(1.0) as u32,
            apart,
        }
    }

    fn start(note: &Note, settings: &Settings, _rate: f32, sound: Given) -> Option<Voice> {
        let sound = sound?;
        let mut chance = Chance::new(note.key);
        let whole = [Zone {
            root: 60.0,
            velocity: 1.0,
            start: 0,
            end: u32::try_from(sound.frames()).unwrap_or(u32::MAX),
            again: None,
            gain: 1.0,
            pitch: None,
        }];
        let zones = if sound.zones.is_empty() { &whole[..] } else { &sound.zones[..] };
        let zone = choose(zones, note, chance.next()).filter(|zone| zone.start < zone.end)?;
        let mut own = || chance.next();
        let mut voice = Voice {
            reader: Reader::new(sound, u64::from(zone.start)),
            pitch: if zone.pitch.is_some() { zone.root } else { note.pitch },
            // One that sings is as loud as it is hard; what is struck goes further down.
            gain: note.velocity * if K::STYLE.sings { 1.0 } else { note.velocity.sqrt() },
            velocity: note.velocity,
            rings: note.pitch >= K::STYLE.rings,
            time: 0.0,
            tied: false,
            from: 0.0,
            slid: 1.0,
            slides: 1.0,
            own: [1.0 + 0.09 * own(), 0.9 + 0.3 * own(), 1.15 + 0.35 * own()],
            turns: [0.0, 0.5 + 0.5 * own(), 0.5 + 0.5 * own()],
            rise: 0.0,
            rises: None,
            open: Glide::default(),
            loud: Glide::default(),
            width: Glide::at(settings.width),
            low: [0.0; 2],
            released: false,
            let_go: 1.0,
            zone,
        };
        voice.open = Glide::at(voice.open(&K::STYLE, settings));
        voice.loud = Glide::at(voice.loud(&K::STYLE));
        voice.reader.speed(math::exp2((voice.pitch - zone.root + settings.tune) / 12.0));
        Some(voice)
    }

    fn follow(new: &mut Voice, before: &Voice, since: Option<u32>, settings: &Settings, rate: f32) -> u32 {
        let samples = |ms: f32| (ms * 0.001 * rate) as u32;
        let step = before.pitch - new.pitch;
        if since.is_some_and(|since| since > samples(BREATH)) || step.abs() > REACH {
            return samples(10.0);
        }
        // A phrase stays on the recordings it began on: soft and hard ones side by side sound like two players.
        if new.zone.velocity != before.zone.velocity {
            let like = Note { key: 0, pitch: new.pitch, velocity: before.zone.velocity };
            new.zone = choose(new.reader.zones(), &like, new.turns[1] * 2.0 - 1.0).unwrap_or(new.zone);
        }
        if step == 0.0 {
            new.reader.go(u64::from(new.zone.start));
            return samples(TURNS);
        }
        // Past the start of the tone, but before the part that goes round, and not where nothing is left.
        let held = new.zone.again.map_or(new.zone.start + (new.zone.end - new.zone.start) / 2, |(from, _)| from);
        new.reader.go(u64::from(held.min(new.zone.start.saturating_add(samples(PAST)))));
        new.tied = true;
        let glides = new.own[1] > 0.98 && before.time > RUNS;
        new.from = if glides { step.clamp(-SLIDES, SLIDES) } else { step };
        let seconds = if glides { settings.slide * (0.4 + 0.6 * new.from.abs() / SLIDES) * new.own[2] } else { LANDS };
        new.slid = 0.0;
        new.slides = settings.apart / seconds.max(settings.apart);
        new.rises = Some(1.0 / (CROSS * 0.001 * rate));
        new.open = Glide::at(new.open(&K::STYLE, settings));
        new.loud = Glide::at(new.loud(&K::STYLE));
        new.reader.speed(math::exp2((new.pitch + new.from - new.zone.root) / 12.0));
        samples(CROSS)
    }

    fn release(voice: &mut Voice) {
        voice.released = !voice.rings;
    }

    fn one_shot(voice: &Voice, settings: &Settings) -> Option<u32> {
        voice.rings.then_some(settings.stops)
    }

    fn step(voice: &mut Voice, settings: &Settings, _rate: f32) {
        let bend = voice.bend(&K::STYLE, settings);
        voice.reader.speed(math::exp2((voice.pitch - voice.zone.root + bend) / 12.0));
        voice.open.step(voice.open(&K::STYLE, settings));
        voice.loud.step(voice.loud(&K::STYLE));
        voice.width.step(settings.width);
        voice.time += settings.apart;
    }

    fn render(voice: &mut Voice, settings: &Settings, _rate: f32, offset: usize, count: usize, out: &mut Step) {
        let [left, right] = out;
        let rises = voice.rises.unwrap_or(settings.rises);
        for i in 0..count.min(GRID) {
            let at = offset + i;
            let mut sound = voice.reader.next(settings.kernel);
            if let Some((from, to)) = voice.zone.again
                && voice.reader.at() >= u64::from(to)
            {
                voice.reader.back(u64::from(to - from));
            }
            let open = voice.open.value(at);
            for (sound, low) in sound.iter_mut().zip(&mut voice.low) {
                *low += (*sound - *low) * settings.parts;
                *sound = *low + (*sound - *low) * open;
            }
            voice.rise = (voice.rise + rises).min(1.0);
            voice.let_go *= if voice.released { settings.release } else { 1.0 } * settings.decay;
            let gain = sine(voice.rise * 0.25) * voice.loud.value(at) * voice.let_go * voice.gain * voice.zone.gain;
            let (middle, side) = ((sound[0] + sound[1]) * 0.5, (sound[0] - sound[1]) * 0.5 * voice.width.value(at));
            left[i] = (middle + side) * gain;
            right[i] = (middle - side) * gain;
        }
    }

    /// The recording is taken to have fallen by half each second.
    fn level(voice: &Voice) -> f32 {
        voice.let_go * voice.gain * voice.zone.gain * math::exp2(-voice.time)
    }

    fn over(voice: &Voice, _settings: &Settings) -> bool {
        voice.let_go < OVER || voice.reader.over(u64::from(voice.zone.end))
    }

    /// A string sounds one note at a time, and so does a hat.
    fn damps(new: &Note, sounding: &Note) -> bool {
        if K::STYLE.rings == 0.0 { HATS.contains(&new.pitch) && HATS.contains(&sounding.pitch) } else { new.pitch == sounding.pitch }
    }
}
