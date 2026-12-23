//! Drums: a sound of its own on each pitch, on the pitches of the General MIDI percussion map. Each is
//! made of the same few things in other amounts: two tones that bend down as a struck skin does, a
//! plate, noise, and a filter for the plate and the noise.
//!
//! The second tone of a skin lies 1.594 times above the first, as the second mode of a round membrane
//! does, and the plate's six at the first modes of a round plate with a free edge (N. Fletcher,
//! T. Rossing, "The Physics of Musical Instruments").

use kition_media_audio_dsp::math;

use crate::envelope::{OVER, fall};
use crate::filter::{Coeffs, Filter, warp};
use crate::poly::{Given, Poly, Sound, Step, Values};
use crate::wave::{Chance, Glide, Phase, Shape, driven, push, sine};
use crate::{Drum, GRID, InstrumentInfo, Note, ParamSpec, Pitches, Preset, Unit};

static PARAMS: &[ParamSpec] = &[
    ParamSpec::new("tune", "Tune", -12.0, 12.0, 0.0, Unit::Semitones),
    ParamSpec::log("decay", "Decay", 0.25, 4.0, 1.0, Unit::None),
    ParamSpec::new("snap", "Snap", 0.0, 1.0, 0.5, Unit::None),
    ParamSpec::new("drive", "Drive", 0.0, 1.0, 0.1, Unit::None),
];

static PRESETS: &[Preset] = &[
    Preset { id: "studioKit", name: "Studio Kit", params: &[] },
    Preset { id: "tightKit", name: "Tight Kit", params: &[("tune", 1.0), ("decay", 0.6), ("snap", 0.7), ("drive", 0.15)] },
    Preset { id: "deepKit", name: "Deep Kit", params: &[("tune", -3.0), ("decay", 1.5), ("snap", 0.35)] },
    Preset { id: "softKit", name: "Soft Kit", params: &[("tune", -1.0), ("decay", 0.85), ("snap", 0.15), ("drive", 0.0)] },
    Preset { id: "crushedKit", name: "Crushed Kit", params: &[("decay", 0.8), ("snap", 0.8), ("drive", 0.8)] },
];

pub(crate) static INFO: InstrumentInfo = InstrumentInfo {
    id: "drums",
    name: "Drums",
    params: PARAMS,
    presets: PRESETS,
    pitches: Pitches::Drums(&NAMES),
    voices: 32,
    recorded: false,
    create: Poly::<Drums>::boxed,
};

#[derive(Clone, Copy, Default)]
enum Pass {
    #[default]
    High,
    Band,
    Low,
}

/// What a drum is made of. Levels are gains, times are milliseconds until 60 dB are gone.
#[derive(Clone, Copy)]
struct Recipe {
    name: Drum,
    /// Two tones: hertz, level, decay.
    tones: [(f32, f32, f32); 2],
    /// How far above themselves the tones start, as a part of their frequency, and how fast they come
    /// down.
    bends: (f32, f32),
    /// The plate's lowest frequency and its level.
    plate: (f32, f32),
    noise: f32,
    /// How long the plate and the noise take to rise and to fall.
    rises: f32,
    falls: f32,
    /// How often the noise starts again at first, as the hands of a crowd do not clap at once.
    claps: u32,
    pass: Pass,
    /// The filter's hertz and Q.
    filter: (f32, f32),
    pan: f32,
    /// How much the noise differs from left to right.
    width: f32,
    /// Whether `snap` says how loud the noise is next to the tones.
    snaps: bool,
    level: f32,
}

const fn drum(pitch: u8, id: &'static str, name: &'static str, level: f32) -> Recipe {
    Recipe {
        name: Drum { pitch, id, name },
        tones: [(100.0, 0.0, 1.0); 2],
        bends: (0.0, 10.0),
        plate: (400.0, 0.0),
        noise: 0.0,
        rises: 0.3,
        falls: 100.0,
        claps: 0,
        pass: Pass::High,
        filter: (1_000.0, 0.7),
        pan: 0.0,
        width: 0.0,
        snaps: false,
        level,
    }
}

/// A skin struck with a stick: its lower tone, how long that rings, and where it stands.
const fn skin(pitch: u8, id: &'static str, name: &'static str, hertz: f32, rings: f32, pan: f32) -> Recipe {
    Recipe {
        tones: [(hertz, 0.8, rings), (hertz * 1.594, 0.22, rings * 0.45)],
        bends: (0.55, 140.0),
        noise: 0.2,
        falls: 45.0,
        pass: Pass::Low,
        filter: (2_800.0, 0.7),
        pan,
        snaps: true,
        ..drum(pitch, id, name, 0.75)
    }
}

/// A cymbal: its plate, where its filter starts, and how long it rings.
const fn cymbal(pitch: u8, id: &'static str, name: &'static str, plate: f32, from: f32, rings: f32, pan: f32) -> Recipe {
    Recipe { plate: (plate, 0.5), noise: 0.45, rises: 1.5, falls: rings, filter: (from, 0.6), pan, width: 0.6, ..drum(pitch, id, name, 0.42) }
}

const CLOSED_HAT: Recipe = Recipe {
    plate: (520.0, 0.45),
    noise: 0.35,
    falls: 85.0,
    filter: (7_500.0, 0.9),
    pan: 0.22,
    width: 0.2,
    ..drum(42, "closedHat", "Closed Hat", 0.62)
};

const KICK: Recipe = Recipe {
    tones: [(49.0, 1.0, 480.0), (98.0, 0.3, 130.0)],
    bends: (3.4, 75.0),
    noise: 0.5,
    falls: 14.0,
    pass: Pass::Low,
    filter: (4_200.0, 0.7),
    snaps: true,
    ..drum(36, "kick", "Kick", 0.95)
};

const SNARE: Recipe = Recipe {
    tones: [(186.0, 0.5, 190.0), (296.5, 0.28, 120.0)],
    bends: (0.6, 60.0),
    noise: 0.62,
    falls: 260.0,
    filter: (1_500.0, 0.6),
    width: 0.25,
    snaps: true,
    ..drum(38, "snare", "Snare", 0.72)
};

static RECIPES: [Recipe; COUNT] = [
    Recipe {
        tones: [(43.0, 1.0, 620.0), (86.0, 0.12, 120.0)],
        bends: (2.4, 90.0),
        noise: 0.2,
        name: Drum { pitch: 35, id: "softKick", name: "Soft Kick" },
        ..KICK
    },
    KICK,
    Recipe {
        tones: [(1_720.0, 0.5, 40.0), (835.0, 0.4, 45.0)],
        noise: 0.35,
        falls: 22.0,
        pass: Pass::Band,
        filter: (3_200.0, 1.2),
        snaps: true,
        ..drum(37, "sideStick", "Side Stick", 0.6)
    },
    SNARE,
    Recipe { noise: 1.6, falls: 300.0, claps: 3, pass: Pass::Band, filter: (1_250.0, 1.1), width: 0.5, ..drum(39, "clap", "Clap", 0.62) },
    Recipe {
        tones: [(212.0, 0.6, 150.0), (338.0, 0.3, 90.0)],
        falls: 200.0,
        filter: (2_100.0, 0.6),
        name: Drum { pitch: 40, id: "brightSnare", name: "Bright Snare" },
        ..SNARE
    },
    skin(41, "lowFloorTom", "Low Floor Tom", 78.0, 820.0, -0.4),
    CLOSED_HAT,
    skin(43, "highFloorTom", "High Floor Tom", 94.0, 740.0, -0.25),
    Recipe { falls: 55.0, name: Drum { pitch: 44, id: "pedalHat", name: "Pedal Hat" }, level: 0.46, ..CLOSED_HAT },
    skin(45, "lowTom", "Low Tom", 113.0, 660.0, -0.1),
    Recipe { falls: 620.0, name: Drum { pitch: 46, id: "openHat", name: "Open Hat" }, level: 0.5, ..CLOSED_HAT },
    skin(47, "lowMidTom", "Low-Mid Tom", 134.0, 590.0, 0.05),
    skin(48, "highMidTom", "High-Mid Tom", 156.0, 520.0, 0.2),
    cymbal(49, "crash", "Crash", 410.0, 3_400.0, 3_200.0, -0.3),
    skin(50, "highTom", "High Tom", 186.0, 460.0, 0.35),
    Recipe {
        tones: [(3_080.0, 0.2, 420.0), (4_730.0, 0.1, 260.0)],
        noise: 0.16,
        width: 0.4,
        level: 0.55,
        ..cymbal(51, "ride", "Ride", 545.0, 5_200.0, 2_000.0, 0.35)
    },
    cymbal(52, "chinaCymbal", "China Cymbal", 340.0, 2_100.0, 1_700.0, 0.4),
    Recipe {
        tones: [(1_010.0, 0.4, 1_300.0), (2_390.0, 0.25, 900.0)],
        noise: 0.05,
        ..cymbal(53, "rideBell", "Ride Bell", 545.0, 5_200.0, 1_300.0, 0.35)
    },
    Recipe { noise: 0.8, claps: 1, ..cymbal(54, "tambourine", "Tambourine", 920.0, 6_300.0, 220.0, -0.15) },
    cymbal(55, "splash", "Splash", 640.0, 4_300.0, 1_100.0, -0.15),
    Recipe { tones: [(562.0, 0.5, 330.0), (845.0, 0.45, 280.0)], ..drum(56, "cowbell", "Cowbell", 0.45) },
    cymbal(57, "secondCrash", "Second Crash", 365.0, 2_900.0, 3_600.0, 0.3),
    Recipe {
        tones: [(2_740.0, 0.2, 380.0), (4_310.0, 0.1, 240.0)],
        noise: 0.18,
        width: 0.4,
        level: 0.55,
        ..cymbal(59, "secondRide", "Second Ride", 480.0, 4_600.0, 2_300.0, 0.25)
    },
    skin(60, "highBongo", "High Bongo", 415.0, 170.0, 0.2),
    skin(61, "lowBongo", "Low Bongo", 305.0, 220.0, 0.1),
    skin(62, "mutedConga", "Muted Conga", 238.0, 90.0, -0.2),
    skin(63, "openConga", "Open Conga", 224.0, 380.0, -0.2),
    skin(64, "lowConga", "Low Conga", 168.0, 460.0, -0.3),
    Recipe { noise: 1.1, rises: 14.0, falls: 95.0, filter: (5_200.0, 0.8), pan: -0.3, width: 0.2, ..drum(69, "cabasa", "Cabasa", 0.4) },
    Recipe { noise: 1.1, rises: 7.0, falls: 60.0, filter: (6_600.0, 0.8), pan: 0.3, width: 0.2, ..drum(70, "maracas", "Maracas", 0.4) },
    Recipe { tones: [(2_490.0, 0.8, 70.0), (2_620.0, 0.1, 40.0)], pan: 0.15, ..drum(75, "claves", "Claves", 0.5) },
    Recipe { tones: [(905.0, 0.8, 85.0), (2_310.0, 0.2, 40.0)], pan: 0.2, ..drum(76, "highWoodBlock", "High Wood Block", 0.55) },
    Recipe { tones: [(672.0, 0.8, 95.0), (1_730.0, 0.2, 45.0)], pan: 0.1, ..drum(77, "lowWoodBlock", "Low Wood Block", 0.55) },
    Recipe { tones: [(4_120.0, 0.35, 110.0), (6_870.0, 0.25, 80.0)], pan: -0.25, ..drum(80, "mutedTriangle", "Muted Triangle", 0.4) },
    Recipe { tones: [(4_120.0, 0.35, 2_600.0), (6_870.0, 0.25, 1_900.0)], pan: -0.25, ..drum(81, "openTriangle", "Open Triangle", 0.4) },
];

const COUNT: usize = 36;

static NAMES: [Drum; COUNT] = {
    let mut names = [Drum { pitch: 0, id: "", name: "" }; COUNT];
    let mut at = 0;
    while at < COUNT {
        names[at] = RECIPES[at].name;
        at += 1;
    }
    names
};

/// The plate's modes over its lowest one.
const PLATE: [f32; 6] = [1.0, 1.730, 2.328, 3.910, 4.110, 6.300];
/// Milliseconds from one clap to the next.
const CLAP: f32 = 10.5;
/// How loud a drum is.
const LEVEL: f32 = 0.5;

struct Drums;

#[derive(Clone, Copy)]
struct Settings {
    tune: f32,
    decay: f32,
    snap: f32,
    push: f32,
}

#[derive(Clone, Copy, Default)]
struct Tone {
    phase: Phase,
    step: f32,
    level: f32,
    fall: f32,
}

#[derive(Clone, Copy)]
struct Voice {
    recipe: &'static Recipe,
    tones: [Tone; 2],
    /// How far above themselves the tones are now.
    bend: f32,
    bend_fall: f32,
    plate: [(Phase, f32); 6],
    chance: Chance,
    noise: f32,
    /// The level of the plate and the noise, how it falls, and how far it has risen.
    hiss: f32,
    hiss_fall: f32,
    risen: f32,
    rises: f32,
    /// Claps still to come, the samples between two, and the ones until the next.
    claps: u32,
    apart: u32,
    until: u32,
    /// How a clap that is not the last falls.
    clap_fall: f32,
    coeffs: Coeffs,
    filters: [Filter; 2],
    gains: [f32; 2],
    push: Glide,
}

impl Sound for Drums {
    const INFO: &'static InstrumentInfo = &INFO;
    type Settings = Settings;
    type Voice = Voice;
    type Bus = ();

    fn settings(values: &Values, _rate: f32) -> Settings {
        Settings {
            tune: math::exp2(values.get("tune") / 12.0),
            decay: values.get("decay"),
            snap: values.get("snap"),
            push: push(values.get("drive")),
        }
    }

    fn start(note: &Note, settings: &Settings, rate: f32, _sound: Given) -> Option<Voice> {
        let pitch = note.pitch.round();
        let recipe = RECIPES.iter().find(|recipe| f32::from(recipe.name.pitch) == pitch)?;
        // No two strokes are quite alike.
        let mut chance = Chance::new(note.key);
        let louder = 1.0 + 0.05 * chance.next();
        let brighter = 1.0 + 0.04 * chance.next();
        let gain = note.velocity * note.velocity.sqrt() * recipe.level * louder * LEVEL;
        let noise = if recipe.snaps { recipe.noise * 2.0 * settings.snap } else { recipe.noise };
        let (hertz, q) = recipe.filter;
        // Harder strokes are brighter.
        let hertz = hertz * settings.tune * brighter * math::exp2((note.velocity - 0.8) * 0.8);
        let apart = (CLAP * 0.001 * rate) as u32;
        Some(Voice {
            recipe,
            tones: recipe.tones.map(|(hertz, level, ms)| Tone {
                phase: Phase::at(0.0),
                step: (hertz * settings.tune / rate).min(0.4),
                level,
                fall: fall(ms * settings.decay, rate),
            }),
            bend: recipe.bends.0,
            bend_fall: fall(recipe.bends.1, rate),
            plate: PLATE.map(|times| (Phase::at(chance.next()), (recipe.plate.0 * settings.tune * times / rate).min(0.4))),
            chance,
            noise,
            hiss: 1.0,
            hiss_fall: fall(recipe.falls * settings.decay, rate),
            risen: 0.0,
            rises: 1.0 / (recipe.rises * 0.001 * rate).max(1.0),
            claps: recipe.claps,
            apart,
            until: apart,
            clap_fall: fall(CLAP * 2.5, rate),
            coeffs: Coeffs::new(warp(hertz, rate), 1.0 / q),
            filters: Default::default(),
            gains: [gain * (1.0 - recipe.pan).min(1.0), gain * (1.0 + recipe.pan).min(1.0)],
            push: Glide::at(settings.push),
        })
    }

    /// A stroke rings however long its note is.
    fn release(_voice: &mut Voice) {}

    fn step(voice: &mut Voice, settings: &Settings, _rate: f32) {
        voice.push.step(settings.push);
    }

    fn render(voice: &mut Voice, _settings: &Settings, _rate: f32, offset: usize, count: usize, out: &mut Step) {
        let recipe = voice.recipe;
        let plate = recipe.plate.1;
        let [left, right] = out;
        for i in 0..count.min(GRID) {
            let at = offset + i;
            let mut tones = 0.0;
            for tone in &mut voice.tones {
                let step = (tone.step * (1.0 + voice.bend)).min(0.45);
                tones += sine(tone.phase.next(f64::from(step))) * tone.level;
                tone.level *= tone.fall;
            }
            voice.bend *= voice.bend_fall;

            let (mut middle, mut sides) = (voice.chance.next() * voice.noise, 0.0);
            if recipe.width > 0.0 {
                sides = voice.chance.next() * voice.noise * recipe.width;
            }
            if plate > 0.0 {
                for (mode, (phase, step)) in voice.plate.iter_mut().enumerate() {
                    let wave = Shape::Square.wave(phase.next(f64::from(*step)), *step) * plate * 0.4;
                    middle += wave;
                    sides += if mode % 2 == 0 { wave } else { -wave } * recipe.width;
                }
            }
            voice.risen = (voice.risen + voice.rises).min(1.0);
            let level = voice.hiss * voice.risen;
            if voice.claps > 0 {
                voice.hiss *= voice.clap_fall;
                voice.until -= 1;
                if voice.until == 0 {
                    voice.claps -= 1;
                    voice.until = voice.apart;
                    voice.hiss = 1.0;
                }
            } else {
                voice.hiss *= voice.hiss_fall;
            }

            let push = voice.push.value(at);
            for ((filter, sound), (out, gain)) in
                voice.filters.iter_mut().zip([middle + sides, middle - sides]).zip([&mut left[i], &mut right[i]].into_iter().zip(voice.gains))
            {
                let passed = filter.next(&voice.coeffs, sound * level);
                let passed = match recipe.pass {
                    Pass::High => passed.high,
                    Pass::Band => passed.band,
                    Pass::Low => passed.low,
                };
                *out = driven(tones + passed, push) * gain;
            }
        }
    }

    fn level(voice: &Voice) -> f32 {
        let hiss = voice.hiss * (voice.noise + voice.recipe.plate.1);
        voice.tones.iter().fold(hiss, |sum, tone| sum + tone.level) * voice.gains[0].max(voice.gains[1])
    }

    fn over(voice: &Voice, _settings: &Settings) -> bool {
        voice.claps == 0 && voice.hiss < OVER && voice.tones.iter().all(|tone| tone.level < OVER)
    }

    /// A hat that closes ends the one that rings open.
    fn damps(new: &Note, sounding: &Note) -> bool {
        matches!(new.pitch.round() as u8, 42 | 44 | 46) && sounding.pitch.round() as u8 == 46
    }
}
