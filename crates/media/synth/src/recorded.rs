//! Instruments that play recordings of their own: one [`Zone`] for every few pitches and for soft and hard
//! notes, brought to the pitch of the note. What a player does with a note is not in the recordings but
//! worked out here, from the notes alone, so that it follows the phrase:
//!
//! * **One breath, one bow.** On an instrument that plays one note at a time, a note that begins while the one
//!   before is held, or a moment after it, goes on from it: the finger moves, and the tone does not start
//!   again. Now and then the pitch slides there, from no further than a hand reaches, and never out of a
//!   short note. On the same pitch, or after a longer gap, the tone starts anew.
//! * **A held note lives.** Its vibrato begins late, grows and quickens, and no two notes shake alike: some of
//!   the short ones not at all. The tone opens and closes, and its overtones with it.
//! * **Hair and breath are heard.** A soft noise lies in the tone: most where a stroke begins, and more of it
//!   high up, where the tone has few overtones of its own.
//! * **How hard it is played** changes the overtones and not only the level, and how sudden the start is.
//! * **No two strikes are alike**: tone, level, pitch and start differ a little from one to the next.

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
            ParamSpec::new("noise", "Noise", 0.0, 1.0, 0.5, Unit::None),
            attack(25.0),
            release(240.0),
            width(0.5),
        ]
    };
}

/// A drum kit as it was recorded, on the pitches of the General MIDI percussion map, each called what the
/// synthesized kit calls it.
static KIT: &[Drum] = &[
    Drum { pitch: 36, id: "kick", name: "Kick" },
    Drum { pitch: 37, id: "sideStick", name: "Side Stick" },
    Drum { pitch: 38, id: "snare", name: "Snare" },
    Drum { pitch: 41, id: "lowFloorTom", name: "Low Floor Tom" },
    Drum { pitch: 42, id: "closedHat", name: "Closed Hat" },
    Drum { pitch: 43, id: "highFloorTom", name: "High Floor Tom" },
    Drum { pitch: 44, id: "pedalHat", name: "Pedal Hat" },
    Drum { pitch: 45, id: "lowTom", name: "Low Tom" },
    Drum { pitch: 46, id: "openHat", name: "Open Hat" },
    Drum { pitch: 47, id: "lowMidTom", name: "Low-Mid Tom" },
    Drum { pitch: 48, id: "highMidTom", name: "High-Mid Tom" },
    Drum { pitch: 49, id: "crash", name: "Crash" },
    Drum { pitch: 50, id: "highTom", name: "High Tom" },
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
    /// How far one strike is from the next at most, either way: parts of its overtones, parts of its level, and
    /// semitones.
    differs: [f32; 3],
    /// So many semitones from the note a recording may lie that some notes are played on instead of the nearest one,
    /// and how much harder or softer than the note at most: a note said again is not the same sound again.
    strays: (f32, f32),
    /// What a soft strike has less of at its start: the milliseconds the softest takes to rise, and how much of
    /// its first overtones it lacks.
    soft: (f32, f32),
    /// The noise of the hair on the string or of the breath: how loud it is in a held tone, how much louder where
    /// a stroke begins, and the hertz between which it lies.
    hiss: Option<(f32, f32, [f32; 2])>,
}

impl Style {
    const STRUCK: Style =
        Style { sings: false, rings: 128.0, open: (0.5, 0.6), over: 1_800.0, differs: [0.0; 3], strays: (0.0, 0.0), soft: (0.0, 0.0), hiss: None };
    const SUNG: Style = Style { sings: true, open: (0.45, 0.6), over: 1_900.0, ..Style::STRUCK };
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
    Style { rings: 90.0, open: (0.55, 0.55), differs: [0.05, 0.03, 0.0], ..Style::STRUCK },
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
    Style { over: 700.0, differs: [0.1, 0.05, 0.015], soft: (9.0, 0.4), ..Style::STRUCK },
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
    Style { rings: 0.0, open: (0.3, 0.8), over: 2_500.0, differs: [0.2, 0.12, 0.0], strays: (0.0, 0.09), ..Style::STRUCK },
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
    Style { open: (0.45, 0.6), over: 1_600.0, differs: [0.06, 0.03, 0.02], ..Style::STRUCK },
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
    Style { hiss: Some((0.03, 2.5, [1_500.0, 7_000.0])), ..Style::SUNG },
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
    Style { hiss: Some((0.026, 4.5, [2_200.0, 8_500.0])), ..Style::SUNG },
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
    Style { differs: [0.2, 0.1, 0.03], strays: (2.6, 0.06), soft: (14.0, 0.7), ..Style::STRUCK },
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

kind!(
    Guitar,
    GUITAR,
    Style { open: (0.8, 0.9), over: 1_200.0, differs: [0.2, 0.1, 0.025], strays: (2.1, 0.0), soft: (8.0, 0.5), ..Style::STRUCK },
    "guitar",
    "Classical Guitar",
    24,
    Pitches::Range(40, 84),
    &[brightness(), ParamSpec::log("decay", "Decay", 30.0, 20_000.0, 20_000.0, Unit::Milliseconds), release(500.0)],
    [
        preset("classicalGuitar", "Classical Guitar", &[]),
        preset("mutedGuitar", "Muted Guitar", &[("brightness", 0.3), ("decay", 650.0), ("release", 90.0)]),
        preset("strummedGuitar", "Strummed Guitar", &[("brightness", 0.72), ("release", 1_100.0)]),
        preset("warmGuitar", "Warm Guitar", &[("brightness", 0.28), ("release", 700.0)]),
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
/// How long a finger takes that lands at once, in seconds, from the quickest to the slowest.
const LANDS: (f32, f32) = (0.012, 0.04);
/// From how far below, in semitones, some strokes that begin anew come up to their note.
const BELOW: f32 = 0.3;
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
    /// How loud the noise of the hair or the breath is, and what a sample moves the two filters it lies between.
    hiss: f32,
    band: [f32; 2],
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
    /// Further: how much later still its vibrato comes, how long that takes to grow, and how far the vibrato is
    /// from its middle now, in semitones; before that how fast and how deep this one shake is beside the others.
    later: f32,
    grows: f32,
    shake: [f32; 2],
    shaken: f32,
    /// How much more or less than others it has of its overtones, and what a soft strike lacks of its first ones.
    tone: f32,
    dull: f32,
    /// The noise in the tone, and the filters it lies between.
    noise: Chance,
    hiss: Glide,
    hissing: [[f32; 2]; 2],
    rise: f32,
    rises: Option<f32>,
    open: Glide,
    loud: Glide,
    width: Glide,
    low: [f32; 2],
    released: bool,
    let_go: f32,
}

/// The recording for a note: on its own pitch for a drum, for others on the nearest, or by chance on the next but
/// one if that is not further than `strays` semitones away; for its velocity; and by chance one of several.
fn choose(zones: &[Zone], note: &Note, chance: f32, strays: f32) -> Option<Zone> {
    let drum = zones.iter().any(|zone| zone.pitch.is_some());
    let on = |zone: &&Zone| !drum || zone.pitch.is_some_and(|pitch| f32::from(pitch) == note.pitch.round());
    let far = |zone: &Zone| (zone.root - note.pitch).abs();
    let nearest =
        |but: f32| zones.iter().filter(on).filter(|zone| zone.root != but).min_by(|a, b| far(a).total_cmp(&far(b)).then(a.root.total_cmp(&b.root)));
    let first = nearest(f32::NAN)?.root;
    // The digits of the chance that do not choose the take.
    let other = (chance * 64.0).rem_euclid(1.0) > 0.6;
    let root = nearest(first).filter(|zone| other && far(zone) <= strays).map_or(first, |zone| zone.root);
    let own = || zones.iter().filter(on).filter(|zone| zone.root == root);
    let layers = || own().map(|zone| zone.velocity);
    let layer = layers().filter(|top| *top >= note.velocity).min_by(f32::total_cmp).or_else(|| layers().max_by(f32::total_cmp))?;
    let takes = || own().filter(|zone| zone.velocity == layer);
    let count = takes().count();
    takes().nth(((chance * 0.5 + 0.5) * count as f32) as usize % count.max(1)).copied()
}

/// What a sample moves a filter that follows what is slower than so many hertz.
fn follows(hertz: f32, rate: f32) -> f32 {
    1.0 - math::exp(-std::f32::consts::TAU * hertz / rate)
}

/// From 0 to 1 with no corner at either end.
fn smooth(part: f32) -> f32 {
    let part = part.clamp(0.0, 1.0);
    part * part * (3.0 - 2.0 * part)
}

impl Voice {
    /// How far a breath or a bow has opened: it opens in the first half of a second, is never quite still, and
    /// tires after one.
    fn pressure(&self) -> f32 {
        let opened = if self.tied { 1.0 - 0.35 * math::exp(-self.time / 0.18) } else { 1.0 - math::exp(-self.time / 0.2) };
        opened + 0.09 * sine(self.turns[2]) * smooth(self.time / 0.4) - 0.45 * smooth((self.time - 1.0) / 2.6)
    }

    fn loud(&self, style: &Style) -> f32 {
        if !style.sings {
            return 1.0;
        }
        // A finger that comes down takes a little from the tone.
        let falls = if self.tied { 0.16 * math::exp(-self.time / 0.035) } else { 0.0 };
        0.78 + 0.3 * self.pressure() + 0.12 * self.shaken.clamp(-0.2, 0.2) - falls
    }

    fn open(&self, style: &Style, settings: &Settings) -> f32 {
        let hard = style.open.0 + style.open.1 * self.velocity;
        // The body of an instrument answers each pitch otherwise, so the tone shakes with the vibrato; and a
        // stroke that ends takes its overtones away first.
        let alive =
            if style.sings { (0.7 + 0.4 * self.pressure()) * (1.0 + self.shaken.clamp(-0.2, 0.2)) * (0.35 + 0.65 * self.let_go) } else { 1.0 };
        let dull = if self.dull > 0.0 { 1.0 - self.dull * math::exp(-self.time / 0.03) } else { 1.0 };
        (hard * alive * dull * self.tone * settings.open).min(2.5)
    }

    /// How loud the noise in the tone is beside it.
    fn hiss(&self, style: &Style, settings: &Settings) -> f32 {
        let Some((held, begins, _)) = style.hiss else { return 0.0 };
        let new = if self.tied { 0.25 * math::exp(-self.time / 0.04) } else { math::exp(-self.time / 0.07) };
        let high = 1.0 + ((self.pitch - 74.0) / 12.0).clamp(0.0, 1.5);
        settings.hiss * held * high * (1.0 + begins * new)
    }

    /// The pitch now, moved on by a step of the grid.
    fn bend(&mut self, style: &Style, settings: &Settings) -> f32 {
        if !style.sings {
            return settings.tune;
        }
        let (rate, depth, delay) = settings.vibrato;
        self.slid = (self.slid + self.slides).min(1.0);
        let grown = ((self.time - delay * self.own[2] - self.later) / self.grows).clamp(0.0, 1.0);
        // A hand begins slowly, quickens, and does not keep to a clock.
        let quick = 0.82 + 0.24 * smooth(self.time / 1.4) + 0.1 * sine(self.turns[2]) + 0.05 * sine(self.turns[1] * 3.0);
        let speeds = [rate * self.own[0] * quick * self.shake[0], 0.43 * settings.apart, 0.87 * settings.apart];
        for (turn, speed) in self.turns.iter_mut().zip(speeds) {
            *turn = (*turn + speed).fract();
        }
        // Each shake has a length and a depth of its own, from the moment the pitch passes its middle.
        if self.turns[0] < speeds[0] {
            self.shake = [1.0 + 0.13 * self.noise.next(), 1.0 + 0.32 * self.noise.next()];
        }
        let deep =
            depth * self.own[1] * self.shake[1] * (0.55 + 0.6 * self.velocity) * (1.0 + 0.32 * sine(self.turns[1]) + 0.2 * sine(self.turns[2] + 0.3));
        self.shaken = sine(self.turns[0]) * deep * smooth(grown);
        let wander = 0.02 * sine(self.turns[1]) + 0.012 * sine(self.turns[2]);
        // A finger lingers, and arrives quickly; a bow that is lifted lets the string sink.
        let way = 0.4 * self.slid + 0.6 * self.slid * self.slid;
        self.from * (1.0 - smooth(way)) + self.shaken + wander - 0.12 * (1.0 - self.let_go)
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
            width: or("width", 1.0),
            tune: or("tune", 0.0),
            rises: 1.0 / (or("attack", 0.5) * 0.001 * rate).max(1.0),
            release: fall(or("release", STOPS), rate),
            decay: if decay >= OWN { 1.0 } else { fall(decay, rate) },
            vibrato: (or("vibratoRate", 0.0) * apart, or("vibratoDepth", 0.0), or("vibratoDelay", 0.0) * 0.001),
            slide: or("slide", 0.0) * 0.001,
            parts: follows(K::STYLE.over, rate),
            hiss: 2.0 * or("noise", 0.0),
            band: K::STYLE.hiss.map_or([0.0; 2], |(_, _, band)| band.map(|hertz| follows(hertz, rate))),
            stops: (STOPS * 0.001 * rate).max(1.0) as u32,
            apart,
        }
    }

    fn start(note: &Note, settings: &Settings, rate: f32, sound: Given) -> Option<Voice> {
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
        let (chosen, harder) = (chance.next(), chance.next() * K::STYLE.strays.1);
        let like = Note { velocity: (note.velocity + harder).clamp(0.0, 1.0), ..*note };
        let zone = choose(zones, &like, chosen, K::STYLE.strays.0).filter(|zone| zone.start < zone.end)?;
        let mut own = || chance.next();
        let style = K::STYLE;
        let (tone, level, sharp) = (1.0 + style.differs[0] * own(), 1.0 + style.differs[1] * own(), style.differs[2] * own());
        let soft = (1.0 - note.velocity) * (1.0 - note.velocity);
        // Not every strike begins at once: up to half a millisecond before the tone is left out.
        // A bow takes hold of the string sooner or later instead.
        let (skipped, holds) = (0.5 + 0.5 * own(), 0.5 + 0.5 * own());
        let skipped = if style.sings { 0.0 } else { skipped * 0.0005 * rate };
        let mut voice = Voice {
            reader: Reader::new(sound, u64::from(zone.start) + skipped as u64),
            pitch: if zone.pitch.is_some() { zone.root } else { note.pitch + sharp },
            // One that sings is as loud as it is hard; what is struck goes further down.
            gain: note.velocity * level * if style.sings { 1.0 } else { note.velocity.sqrt() },
            velocity: note.velocity,
            rings: note.pitch >= K::STYLE.rings,
            time: 0.0,
            tied: false,
            from: 0.0,
            slid: 1.0,
            slides: 1.0,
            own: [1.0 + 0.09 * own(), 0.9 + 0.3 * own(), 1.15 + 0.35 * own()],
            turns: [0.0, 0.5 + 0.5 * own(), 0.5 + 0.5 * own()],
            later: 0.55 * f32::from(own() > 0.45),
            grows: 0.62 + 0.3 * own(),
            shake: [1.0; 2],
            shaken: 0.0,
            tone,
            dull: style.soft.1 * soft,
            noise: Chance::new(note.key ^ 0x5EED),
            hiss: Glide::default(),
            hissing: [[0.0; 2]; 2],
            rise: 0.0,
            // A soft strike rises more slowly.
            rises: if style.sings {
                Some(settings.rises / (0.6 + 1.6 * holds * (1.3 - note.velocity)))
            } else {
                (style.soft.0 > 0.0).then(|| 1.0 / (style.soft.0 * soft * 0.001 * rate).max(1.0 / settings.rises))
            },
            open: Glide::default(),
            loud: Glide::default(),
            width: Glide::at(settings.width),
            low: [0.0; 2],
            released: false,
            let_go: 1.0,
            zone,
        };
        // Some strokes come up to their note from just below.
        if style.sings && own() > 0.6 {
            voice.from = -BELOW * (0.65 + 0.35 * own());
            voice.slid = 0.0;
            voice.slides = settings.apart / (1.4 * settings.slide).max(settings.apart);
        }
        voice.open = Glide::at(voice.open(&style, settings));
        voice.loud = Glide::at(voice.loud(&style));
        voice.hiss = Glide::at(voice.hiss(&style, settings));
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
            new.zone = choose(new.reader.zones(), &like, new.turns[1] * 2.0 - 1.0, 0.0).unwrap_or(new.zone);
        }
        if step == 0.0 {
            new.reader.go(u64::from(new.zone.start));
            return samples(TURNS);
        }
        // Past the start of the tone, but before the part that goes round, and not where nothing is left.
        let held = new.zone.again.map_or(new.zone.start + (new.zone.end - new.zone.start) / 2, |(from, _)| from);
        new.reader.go(u64::from(held.min(new.zone.start.saturating_add(samples(PAST)))));
        new.tied = true;
        // A step to a finger beside slides more often than a leap.
        let glides = new.own[1] > if step.abs() <= SLIDES { 0.94 } else { 0.98 } && before.time > RUNS;
        new.from = if glides { step.clamp(-SLIDES, SLIDES) } else { step };
        let seconds = if glides {
            settings.slide * (0.4 + 0.6 * new.from.abs() / SLIDES) * new.own[2]
        } else {
            LANDS.0 + (LANDS.1 - LANDS.0) * (0.5 + 0.5 * new.turns[2].fract())
        };
        new.slid = 0.0;
        new.slides = settings.apart / seconds.max(settings.apart);
        new.rises = Some(1.0 / (CROSS * 0.001 * rate));
        new.open = Glide::at(new.open(&K::STYLE, settings));
        new.loud = Glide::at(new.loud(&K::STYLE));
        new.hiss = Glide::at(new.hiss(&K::STYLE, settings));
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
        voice.hiss.step(voice.hiss(&K::STYLE, settings));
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
            if K::STYLE.hiss.is_some() {
                // The hair slips once in each period, so the noise comes and goes with every wave.
                let loud = (sound[0] + sound[1]).max(0.0) * 2.0 * voice.hiss.value(at);
                for (sound, [slow, fast]) in sound.iter_mut().zip(&mut voice.hissing) {
                    let noise = voice.noise.next() * loud;
                    *fast += (noise - *fast) * settings.band[1];
                    *slow += (*fast - *slow) * settings.band[0];
                    *sound += *fast - *slow;
                }
            }
            voice.rise = (voice.rise + rises).min(1.0);
            voice.let_go *= if voice.released { settings.release } else { 1.0 } * settings.decay;
            // A bow leaves the string in a curve, a finger falls on it.
            let left_of_it = if K::STYLE.sings { voice.let_go * (2.0 - voice.let_go) } else { voice.let_go };
            let gain = sine(voice.rise * 0.25) * voice.loud.value(at) * left_of_it * voice.gain * voice.zone.gain;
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
