//! What every instrument keeps to, measured on its sound.

use kition_media_synth::{GRID, Instrument, Note, Pitches, create_instrument, instrument_info, instruments};

const RATE: f32 = 48_000.0;

#[derive(Clone, Copy)]
struct Played {
    note: Note,
    start: usize,
    end: usize,
}

fn played(key: u64, pitch: f32, velocity: f32, start: usize, end: usize) -> Played {
    Played { note: Note { key, pitch, velocity }, start, end }
}

/// The sound of notes, asked for at most `cut` samples at a time.
fn perform(instrument: &mut dyn Instrument, notes: &[Played], frames: usize, cut: usize) -> [Vec<f32>; 2] {
    let mut out = [vec![0.0; frames], vec![0.0; frames]];
    let mut at = 0;
    while at < frames {
        notes.iter().filter(|played| played.end == at).for_each(|played| instrument.note_off(played.note.key));
        notes.iter().filter(|played| played.start == at).for_each(|played| instrument.note_on(played.note));
        let event = notes.iter().flat_map(|played| [played.start, played.end]).filter(|event| *event > at).min().unwrap_or(frames);
        let until = event.min(at + cut).min(frames);
        let [left, right] = &mut out;
        instrument.render(at as u64, &mut left[at..until], &mut right[at..until]);
        at = until;
    }
    out
}

fn made(id: &str, params: &[(&str, f32)]) -> Box<dyn Instrument> {
    let mut instrument = create_instrument(id, RATE).unwrap();
    for (param, value) in params {
        assert!(instrument.set_param(param, *value), "{id} has no {param}");
    }
    instrument
}

/// Numbers that look random and are the same every time.
struct Dice(u64);
impl Dice {
    fn roll(&mut self) -> f32 {
        self.0 = self.0.wrapping_mul(0x5851_F42D_4C95_7F2D).wrapping_add(0x1405_7B7E_F767_814F);
        (self.0 >> 40) as f32 / (1u32 << 24) as f32
    }
    fn pitch(&mut self, id: &str) -> f32 {
        match instrument_info(id).unwrap().pitches {
            Pitches::Range(lowest, highest) => (f32::from(lowest) + self.roll() * f32::from(highest - lowest)).round(),
            Pitches::Drums(drums) => f32::from(drums[(self.roll() * drums.len() as f32) as usize].pitch),
        }
    }
}

/// The part of `sound` at `hertz`: how strong it is, and its phase in turns.
fn tone(sound: &[f32], hertz: f64) -> (f64, f64) {
    let (mut re, mut im, mut sum) = (0.0, 0.0, 0.0);
    for (i, sample) in sound.iter().enumerate() {
        let window = 0.5 - 0.5 * (std::f64::consts::TAU * (i as f64 + 0.5) / sound.len() as f64).cos();
        let (sin, cos) = (std::f64::consts::TAU * hertz * i as f64 / f64::from(RATE)).sin_cos();
        re += f64::from(*sample) * window * cos;
        im -= f64::from(*sample) * window * sin;
        sum += window;
    }
    (2.0 * re.hypot(im) / sum, im.atan2(re) / std::f64::consts::TAU)
}

fn decibels(level: f64) -> f64 {
    20.0 * level.log10()
}

/// How far the lowest tone of a note is from its pitch, from how its phase moves between two windows.
#[test]
fn notes_are_in_tune() {
    let plain = [("detune", 0.0), ("sub", 0.0)];
    let shapes = |id, more: &[(&'static str, f32)]| (0..3).map(|shape| (id, [more, &[("shape", shape as f32)]].concat())).collect::<Vec<_>>();
    let sounds = [shapes("subtractive", &plain), shapes("bass", &[("sub", 0.0)]), vec![("electricPiano", vec![])]].concat();
    for (id, params) in sounds {
        let Pitches::Range(lowest, highest) = instrument_info(id).unwrap().pitches else { panic!("{id}") };
        for pitch in [lowest, lowest + 7, 60, highest] {
            let hertz = 440.0 * ((f64::from(pitch) - 69.0) / 12.0).exp2();
            let [sound, _] = perform(&mut *made(id, &params), &[played(1, f32::from(pitch), 0.8, 0, 90_000)], 40_000, 4_096);
            let (from, apart, window) = (12_000, 512, 16_384);
            let (level, before) = tone(&sound[from..from + window], hertz);
            let (_, after) = tone(&sound[from + apart..from + apart + window], hertz);
            let moved = after - before - hertz * apart as f64 / f64::from(RATE);
            let off = (moved - moved.round()) * f64::from(RATE) / apart as f64;
            let cents = 1_200.0 * ((hertz + off) / hertz).log2();
            assert!(level > 0.002 && cents.abs() < 1.0, "{id} {params:?} at {pitch}: {cents} cents off, level {level}");
        }
    }
}

/// A saw two octaves above the middle C, its overtones exactly on multiples of 2,100 Hz: whatever is
/// at other multiples of 300 Hz was folded back from above half the sample rate.
#[test]
fn high_notes_have_no_false_overtones() {
    let pitch = 69.0 + 12.0 * (2_100.0f32 / 440.0).log2();
    for shape in 0..3 {
        let params = [("shape", shape as f32), ("detune", 0.0), ("sub", 0.0), ("cutoff", 20_000.0), ("filterEnvelope", 0.0), ("resonance", 0.0)];
        let [sound, _] = perform(&mut *made("subtractive", &params), &[played(1, pitch, 0.8, 0, 90_000)], 24_000, 4_096);
        let own = tone(&sound[8_000..17_600], 2_100.0).0;
        let folded = (1..50).filter(|n| n % 7 != 0).map(|n| tone(&sound[8_000..17_600], 300.0 * f64::from(n)).0).fold(0.0, f64::max);
        let below = decibels(folded / own);
        assert!(below < -55.0, "shape {shape}: {below} dB");
    }
}

/// The peak of each millisecond, over the highest of them.
fn outline(sound: &[f32]) -> Vec<f64> {
    let peaks: Vec<f64> = sound.chunks(48).map(|piece| piece.iter().fold(0.0f64, |most, sample| most.max(f64::from(sample.abs())))).collect();
    let most = peaks.iter().fold(0.0f64, |most, peak| most.max(*peak));
    peaks.iter().map(|peak| peak / most).collect()
}

#[test]
fn envelopes_take_the_time_they_say() {
    for id in ["subtractive", "bass"] {
        // A high note through an open filter: a millisecond holds a whole period of it.
        let mut params = vec![("shape", 1.0), ("sub", 0.0), ("cutoff", 20_000.0), ("filterEnvelope", 0.0), ("resonance", 0.0)];
        params.extend(if id == "bass" { [("drive", 0.0)] } else { [("detune", 0.0)] });
        let timed = |attack: f32, decay: f32, sustain: f32, release: f32| {
            let mut params = params.clone();
            params.extend([("attack", attack), ("decay", decay), ("sustain", sustain), ("release", release)]);
            outline(&perform(&mut *made(id, &params), &[played(1, 96.0, 0.8, 0, 24_000)], 48_000, 4_096)[0])
        };
        let first =
            |outline: &[f64], from: usize, is: &dyn Fn(f64) -> bool| (from + outline[from..].iter().position(|level| is(*level)).unwrap()) as f64;
        let near = |found: f64, expected: f64, what: &str| assert!((found - expected).abs() <= 2.0, "{id}, {what}: {found} ms for {expected}");
        let up = timed(200.0, 400.0, 1.0, 300.0);
        near(first(&up, 0, &|level| level >= 0.5), 100.0, "half of a rise of 200 ms");
        near(first(&up, 0, &|level| level >= 0.98), 196.0, "a rise of 200 ms");
        // Half the way of 60 dB in half the time.
        let half = 10f64.powf(-30.0 / 20.0);
        near(first(&up, 500, &|level| level <= half), 650.0, "half of a release of 300 ms");
        let down = timed(1.0, 400.0, 0.0, 300.0);
        near(first(&down, 2, &|level| level <= half), 201.0, "half of a decay of 400 ms");
        let held = timed(1.0, 400.0, 0.5, 300.0);
        assert!((held[450] - 0.5).abs() < 0.01, "{id} holds at {}", held[450]);
    }
}

/// Twelve notes that overlap, start and end anywhere, and parameters that move.
fn phrase(id: &str, seed: u64) -> Vec<Played> {
    let mut dice = Dice(seed);
    (0..12)
        .map(|key| {
            let start = (dice.roll() * 9_000.0) as usize;
            played(key + 1, dice.pitch(id), 0.2 + 0.8 * dice.roll(), start, start + 1 + (dice.roll() * 5_000.0) as usize)
        })
        .collect()
}

#[test]
fn the_sound_is_the_same_in_pieces_of_any_size() {
    for info in instruments() {
        for (seed, preset) in info.presets.iter().enumerate() {
            let notes = phrase(info.id, seed as u64);
            let whole = perform(&mut *made(info.id, preset.params), &notes, 16_000, 16_000);
            assert!(whole.iter().flatten().any(|sample| sample.abs() > 0.01), "{} {} is silent", info.id, preset.id);
            for cut in [1, GRID, 97, 1_024] {
                assert!(perform(&mut *made(info.id, preset.params), &notes, 16_000, cut) == whole, "{} {} in pieces of {cut}", info.id, preset.id);
            }
        }
    }
}

#[test]
fn a_reset_instrument_is_as_new() {
    for info in instruments() {
        let notes = phrase(info.id, 7);
        let mut instrument = made(info.id, &[]);
        let first = perform(&mut *instrument, &notes, 6_000, 512);
        instrument.reset();
        assert_eq!(instrument.active_voices(), 0);
        assert!(perform(&mut *instrument, &notes, 6_000, 512) == first, "{}", info.id);
    }
}

/// Any value for any parameter at any time, numbers that are none among them.
#[test]
fn no_parameters_break_an_instrument() {
    for info in instruments() {
        let mut dice = Dice(99);
        let mut instrument = made(info.id, &[]);
        assert!(!instrument.set_param("noSuchParameter", 1.0));
        let (mut most, mut keys) = (0.0f32, 0);
        for step in 0..6_000u64 {
            if step % 3 == 0 {
                let param = &info.params[(dice.roll() * info.params.len() as f32) as usize];
                let value = match (dice.roll() * 12.0) as u32 {
                    0 => f32::NAN,
                    1 => f32::INFINITY,
                    2 => f32::NEG_INFINITY,
                    3 => param.min,
                    4 => param.max,
                    _ => param.min + (param.max - param.min) * dice.roll(),
                };
                assert!(instrument.set_param(param.id, value));
            }
            if step % 5 == 0 {
                keys += 1;
                instrument.note_on(Note { key: keys, pitch: dice.roll() * 127.0, velocity: dice.roll().max(0.001) });
                instrument.note_off(keys.saturating_sub((dice.roll() * 9.0) as u64));
            }
            let (mut left, mut right) = ([0.0; GRID], [0.0; GRID]);
            instrument.render(step * GRID as u64, &mut left, &mut right);
            for sample in left.iter().chain(&right) {
                assert!(sample.is_finite(), "{} at step {step}", info.id);
                most = most.max(sample.abs());
            }
        }
        // As loud as all of its voices together at the most.
        assert!(most > 0.05 && most < 2.0 * info.voices as f32, "{}: {most}", info.id);
    }
}

/// A parameter that jumps while a note sounds moves there without a burst.
#[test]
fn a_jump_of_the_drive_does_not_burst() {
    for (id, pitch) in [("bass", 40.0), ("drums", 41.0)] {
        for (from, to) in [(0.0, 1.0), (1.0, 0.0)] {
            let most = |sound: &[f32]| sound.iter().fold(0.0f32, |most, sample| most.max(sample.abs()));
            let steady =
                [from, to].map(|drive| most(&perform(&mut *made(id, &[("drive", drive)]), &[played(1, pitch, 0.8, 0, 9_000)], 9_600, 512)[0]));
            let mut instrument = made(id, &[("drive", from)]);
            instrument.note_on(Note { key: 1, pitch, velocity: 0.8 });
            let (mut left, mut right) = (vec![0.0; 9_600], vec![0.0; 9_600]);
            instrument.render(0, &mut left[..4_800], &mut right[..4_800]);
            instrument.set_param("drive", to);
            instrument.render(4_800, &mut left[4_800..], &mut right[4_800..]);
            assert!(most(&left) <= 1.2 * steady[0].max(steady[1]), "{id} from {from} to {to}: {} beside {steady:?}", most(&left));
        }
    }
}

/// How strong each of some pitches is in the last of the sound.
fn heard(instrument: &mut dyn Instrument, from: u64, pitches: &[f32]) -> Vec<f64> {
    let (mut left, mut right) = (vec![0.0; 9_600], vec![0.0; 9_600]);
    instrument.render(from, &mut left, &mut right);
    pitches.iter().map(|pitch| tone(&left[1_600..], 440.0 * ((f64::from(*pitch) - 69.0) / 12.0).exp2()).0).collect()
}

#[test]
fn one_note_too_many_ends_the_one_let_go_of_first_or_the_softest() {
    let info = instrument_info("bass").unwrap();
    let params = [
        ("shape", 2.0),
        ("sub", 1.0),
        ("cutoff", 60.0),
        ("filterEnvelope", 0.0),
        ("decay", 5_000.0),
        ("sustain", 1.0),
        ("release", 3_000.0),
        ("drive", 0.0),
    ];
    // Three semitones apart, so that each is heard for itself; the fifth is the softest.
    let pitches: Vec<f32> = (0..info.voices + 1).map(|at| 45.0 + 3.0 * at as f32).collect();
    let fill = |released: &[u64]| {
        let mut instrument = made("bass", &params);
        for (key, pitch) in pitches[..info.voices].iter().enumerate() {
            instrument.note_on(Note { key: key as u64, pitch: *pitch, velocity: if key == 4 { 0.5 } else { 0.8 } });
        }
        let before = heard(&mut *instrument, 0, &pitches);
        released.iter().for_each(|key| instrument.note_off(*key));
        instrument.note_on(Note { key: 99, pitch: pitches[info.voices], velocity: 0.8 });
        assert_eq!(instrument.active_voices(), info.voices);
        let after = heard(&mut *instrument, 9_600, &pitches);
        let gone = |at: &usize| after[*at] < before[*at] * 0.02;
        (0..info.voices).filter(gone).collect::<Vec<_>>()
    };
    assert_eq!(fill(&[]), [4], "the softest goes");
    assert_eq!(fill(&[9, 2]), [9], "the one let go of first goes");
}

fn energy(sound: &[f32]) -> f64 {
    sound.iter().map(|sample| f64::from(*sample).powi(2)).sum::<f64>() / sound.len() as f64
}

#[test]
fn a_closed_hat_ends_an_open_one() {
    let open = played(1, 46.0, 0.8, 0, 100);
    let late = |notes: &[Played]| energy(&perform(&mut *made("drums", &[]), notes, 14_400, 512)[0][12_000..]);
    let alone = late(&[open]);
    let closed = late(&[open, played(2, 42.0, 0.8, 4_800, 4_900)]);
    let kick = late(&[open, played(2, 37.0, 0.8, 4_800, 4_900)]);
    assert!(closed < alone * 0.01 && kick > alone * 0.5, "alone {alone}, closed {closed}, with another drum {kick}");
}

#[test]
fn every_drum_has_a_sound_and_no_other_pitch_does() {
    let Pitches::Drums(drums) = instrument_info("drums").unwrap().pitches else { panic!("drums have pitches of their own") };
    assert!(drums.windows(2).all(|pair| pair[0].pitch < pair[1].pitch), "in order, each once");
    for pitch in 0..=127u8 {
        let mut instrument = made("drums", &[]);
        let sound = perform(&mut *instrument, &[played(1, f32::from(pitch), 0.8, 0, 10)], 9_600, 512);
        let most = sound.iter().flatten().fold(0.0f32, |most, sample| most.max(sample.abs()));
        match drums.iter().find(|drum| drum.pitch == pitch) {
            Some(drum) => assert!((0.04..0.95).contains(&most), "{} peaks at {most}", drum.id),
            None => assert_eq!(most, 0.0, "pitch {pitch}"),
        }
    }
}

/// Chance is a note's own: the same note is the same sound, another one is not.
#[test]
fn chance_comes_from_the_key() {
    for (id, pitch) in [("subtractive", 60.0), ("drums", 38.0)] {
        let sound = |key: u64| perform(&mut *made(id, &[]), &[played(key, pitch, 0.8, 0, 4_000)], 4_800, 512);
        assert!(sound(5) == sound(5) && sound(5) != sound(6), "{id}");
    }
}

#[test]
fn presets_are_ones_the_instrument_can_take() {
    let mut ids = Vec::new();
    for info in instruments() {
        assert!(info.presets.len() >= 4 && info.presets[0].params.is_empty(), "{}", info.id);
        for preset in info.presets {
            ids.push(preset.id);
            for (id, value) in preset.params {
                let param = info.params.iter().find(|param| param.id == *id).unwrap_or_else(|| panic!("{} {} has no {id}", info.id, preset.id));
                assert!(param.sanitize(*value) == *value && *value != param.default, "{} {} {id}", info.id, preset.id);
            }
        }
    }
    let count = ids.len();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), count, "a preset's name is its own");
}
