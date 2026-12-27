//! What the instruments that play recordings of their own do with them, measured on recordings made for it.

use std::sync::Arc;

use kition_media_synth::{Instrument, InstrumentInfo, Note, Pitches, Sound, Zone, create_instrument, instrument_info, instruments};

const RATE: f32 = 48_000.0;

fn recorded() -> impl Iterator<Item = &'static InstrumentInfo> {
    instruments().filter(|info| info.recorded)
}

const ZONE: Zone = Zone { root: 60.0, velocity: 1.0, start: 0, end: 0, again: None, gain: 1.0, pitch: None };

/// Recordings one after another, a tenth of a second apart: what each is and its samples.
fn sound(recordings: &[(Zone, Vec<f32>)]) -> Arc<Sound> {
    let (mut left, mut zones) = (Vec::new(), Vec::new());
    for (zone, samples) in recordings {
        let start = left.len() as u32;
        let again = zone.again.map(|(from, to)| (start + from, start + to));
        zones.push(Zone { start, end: start + samples.len() as u32, again, ..*zone });
        left.extend(samples);
        left.resize(left.len() + 4_800, 0.0);
    }
    let sound = Sound { right: left.clone(), left, ..Sound::default() };
    Arc::new(sound.with_zones(zones, 48_000, 48_000).unwrap())
}

fn hertz(pitch: f32) -> f64 {
    440.0 * ((f64::from(pitch) - 69.0) / 12.0).exp2()
}

/// A tone of a level and a pitch; it begins with a click of `click`.
fn tone(pitch: f32, level: f32, seconds: f32, click: f32) -> Vec<f32> {
    let step = std::f64::consts::TAU * hertz(pitch) / f64::from(RATE);
    (0..(seconds * RATE) as usize).map(|n| (step * n as f64).sin() as f32 * level + if n < 40 { click } else { 0.0 }).collect()
}

fn made(id: &str, sound: &Arc<Sound>, params: &[(&str, f32)]) -> Box<dyn Instrument> {
    let mut instrument = create_instrument(id, RATE).unwrap();
    params.iter().for_each(|(param, value)| assert!(instrument.set_param(param, *value), "{id} has no {param}"));
    instrument.set_sound(Some(sound.clone()));
    instrument
}

/// The left side of notes, each from a sample to another.
fn play(instrument: &mut dyn Instrument, notes: &[(usize, usize, f32, f32)], frames: usize) -> Vec<f32> {
    let (mut left, mut right) = (vec![0.0; frames], vec![0.0; frames]);
    let mut events: Vec<usize> = notes.iter().flat_map(|note| [note.0, note.1]).chain([0, frames]).filter(|at| *at <= frames).collect();
    events.sort_unstable();
    events.dedup();
    for pair in events.windows(2) {
        let (from, to) = (pair[0], pair[1]);
        notes.iter().enumerate().filter(|(_, note)| note.1 == from).for_each(|(key, _)| instrument.note_off(key as u64));
        for (key, (_, _, pitch, velocity)) in notes.iter().enumerate().filter(|(_, note)| note.0 == from) {
            instrument.note_on(Note { key: key as u64, pitch: *pitch, velocity: *velocity });
        }
        instrument.render(from as u64, &mut left[from..to], &mut right[from..to]);
    }
    left
}

/// The pitch of a tone, from its rises through 0.
fn pitch(sound: &[f32]) -> f64 {
    let rises: Vec<f64> = sound
        .windows(2)
        .enumerate()
        .filter(|(_, pair)| pair[0] < 0.0 && pair[1] >= 0.0)
        .map(|(at, pair)| at as f64 + f64::from(pair[0] / (pair[0] - pair[1])))
        .collect();
    let hertz = (rises.len() - 1) as f64 * f64::from(RATE) / (rises[rises.len() - 1] - rises[0]);
    69.0 + 12.0 * (hertz / 440.0).log2()
}

fn level(sound: &[f32]) -> f32 {
    (2.0 * sound.iter().map(|sample| sample * sample).sum::<f32>() / sound.len() as f32).sqrt()
}

#[test]
fn a_note_plays_the_nearest_recording_at_its_own_pitch() {
    // Recordings that are a little off, and say so.
    let sound = sound(&[50.1f32, 62.0, 73.9].map(|root| (Zone { root, ..ZONE }, tone(root, 0.5, 2.0, 0.0))));
    for info in recorded().filter(|info| matches!(info.pitches, Pitches::Range(..))) {
        let Pitches::Range(lowest, highest) = info.pitches else { continue };
        let still: Vec<_> = info.params.iter().filter(|param| param.id == "vibratoDepth").map(|param| (param.id, 0.0)).collect();
        for note in [lowest.max(40), 56, 60, 68, highest.min(80)].map(f32::from) {
            let heard = play(&mut *made(info.id, &sound, &still), &[(0, 40_000, note, 0.8)], 24_000);
            let cents = 100.0 * (pitch(&heard[6_000..]) - f64::from(note));
            assert!(cents.abs() < 4.0 && level(&heard[6_000..]) > 0.1, "{} at {note}: {cents} cents off", info.id);
        }
    }
}

#[test]
fn soft_and_hard_notes_have_recordings_of_their_own() {
    let take = |velocity: f32, root: f32| (Zone { root, velocity, ..ZONE }, tone(root + 12.0 * f32::from(velocity > 0.5), 0.5, 1.0, 0.0));
    let sound = sound(&[take(0.5, 60.0), take(0.9, 60.0)]);
    for (velocity, expected) in [(0.1, 60.0), (0.5, 60.0), (0.51, 72.0), (0.9, 72.0), (1.0, 72.0)] {
        let heard = play(&mut *made("piano", &sound, &[]), &[(0, 40_000, 60.0, velocity)], 12_000);
        assert!((pitch(&heard[2_000..]) - expected).abs() < 0.02, "at {velocity}");
    }
}

/// Several takes of a note: which one is chance, and the same for the same note.
#[test]
fn chance_picks_one_of_several_takes() {
    let sound = sound(&[0.0f32, 12.0, 24.0].map(|up| (ZONE, tone(60.0 + up, 0.5, 0.5, 0.0))));
    let take = |key: u64| {
        let mut instrument = made("zither", &sound, &[]);
        let (mut left, mut right) = (vec![0.0; 9_600], vec![0.0; 9_600]);
        instrument.note_on(Note { key, pitch: 60.0, velocity: 0.8 });
        instrument.render(0, &mut left, &mut right);
        ((pitch(&left[1_000..]) - 60.0) / 12.0).round() as usize
    };
    let mut count = [0; 3];
    for key in 0..60 {
        count[take(key)] += 1;
        assert_eq!(take(key), take(key));
    }
    assert!(count.iter().all(|count| *count > 8), "{count:?}");
}

#[test]
fn a_held_note_goes_round_without_a_seam() {
    // 480 Hz: every hundred samples are a period.
    let again = Some((9_600, 24_000));
    let root = 69.0 + 12.0 * (480.0f32 / 440.0).log2();
    let sound = sound(&[(Zone { root, again, ..ZONE }, tone(root, 0.5, 0.6, 0.0))]);
    let heard = play(&mut *made("strings", &sound, &[]), &[(0, 400_000, root, 1.0)], 300_000);
    let mut quarters = heard[10_000..].as_chunks::<10_000>().0.iter().map(|part| level(part));
    let first = quarters.next().unwrap();
    assert!(first > 0.3 && quarters.all(|level| (level / first - 1.0).abs() < 0.002));
    let steepest = |sound: &[f32]| sound.windows(2).fold(0.0f32, |most, pair| most.max((pair[1] - pair[0]).abs()));
    assert!(steepest(&heard[10_000..]) < 1.01 * steepest(&heard[10_000..14_000]));
    // Without a part that goes round it ends with its recording.
    let short = self::sound(&[(ZONE, tone(60.0, 0.5, 0.6, 0.0))]);
    let mut instrument = made("strings", &short, &[]);
    assert!(play(&mut *instrument, &[(0, 400_000, 60.0, 1.0)], 100_000)[30_000..].iter().all(|sample| sample.abs() < 1e-4));
    assert_eq!(instrument.active_voices(), 0);
}

/// How far a sound is from no click: the largest sample in the first half millisecond from `at` on.
fn click(sound: &[f32], at: usize) -> f32 {
    sound[at..at + 60].iter().fold(0.0, |most, sample| sample.abs().max(most))
}

#[test]
fn notes_that_follow_one_another_are_one_breath() {
    // The start of every tone is a click, the rest is soft.
    let again = Some((20_000, 40_000));
    let sound = sound(&[60.0f32, 72.0].map(|root| (Zone { root, again, ..ZONE }, tone(root, 0.05, 1.0, 0.9))));
    for id in ["flute", "fiddle"] {
        let clicks = |gap: i32, next: f32| {
            let second = 24_000;
            let notes = [(0, (second as i32 - gap) as usize, 64.0, 0.8), (second, 60_000, next, 0.8)];
            let mut instrument = made(id, &sound, &[("attack", 0.5)]);
            let heard = play(&mut *instrument, &notes, 48_000);
            assert_eq!(instrument.active_voices(), 1, "one note at a time");
            assert!(click(&heard, 0) > 0.2, "{id}: the first note starts");
            click(&heard, second) > 0.2
        };
        assert!(!clicks(0, 67.0), "{id}: a note right after another goes on from it");
        assert!(!clicks(-3_000, 67.0), "{id}: one that begins before the other ends too");
        assert!(!clicks(1_900, 62.0), "{id}: and one 40 milliseconds later");
        assert!(clicks(2_600, 67.0), "{id}: a breath later it starts anew");
        assert!(clicks(0, 64.0), "{id}: and so does the same pitch");
        assert!(clicks(0, 78.0), "{id}: and one further than an octave");
    }
    // A piano strikes each note, and holds as many as are held.
    let mut piano = made("piano", &sound, &[]);
    let heard = play(&mut *piano, &[(0, 60_000, 64.0, 0.8), (24_000, 60_000, 67.0, 0.8)], 30_000);
    assert!(click(&heard, 24_000) > 0.2 && piano.active_voices() == 2);
}

#[test]
fn a_phrase_stays_on_the_recordings_it_began_on() {
    // The hard recordings are an octave too high, so that one hears which is played.
    let zone = |velocity: f32| Zone { velocity, again: Some((20_000, 40_000)), ..ZONE };
    let sound = sound(&[(zone(0.6), tone(60.0, 0.5, 1.0, 0.0)), (zone(1.0), tone(72.0, 0.5, 1.0, 0.0))]);
    let hard = |first: f32, gap: usize| {
        let params = [("vibratoDepth", 0.0), ("slide", 1.0)];
        let heard = play(&mut *made("fiddle", &sound, &params), &[(0, 24_000 - gap, 60.0, first), (24_000, 60_000, 62.0, 0.9)], 48_000);
        (pitch(&heard[36_000..]) - 62.0).round() == 12.0
    };
    assert!(!hard(0.3, 0), "a hard note in a soft phrase");
    assert!(hard(0.9, 0) && hard(0.3, 9_600), "a hard phrase, and one that starts anew");
}

#[test]
fn a_slide_leaves_from_the_note_before_and_arrives() {
    let again = Some((20_000, 40_000));
    let sound = sound(&[(Zone { again, ..ZONE }, tone(60.0, 0.5, 1.0, 0.0))]);
    let params = [("vibratoDepth", 0.0), ("slide", 400.0)];
    let mut slid = 0;
    for more in 0..12 {
        let mut instrument = made("fiddle", &sound, &params);
        // Which notes slide is chance, and chance is the key's: so many short notes come first.
        let mut notes: Vec<_> = (0..more).map(|n| (n * 200, n * 200 + 100, 90.0, 0.01)).collect();
        notes.extend([(12_000, 36_000, 60.0, 0.8), (36_000, 90_000, 67.0, 0.8)]);
        let heard = play(&mut *instrument, &notes, 84_000);
        assert!((pitch(&heard[66_000..]) - 67.0).abs() < 0.06, "it arrives");
        let on_its_way = pitch(&heard[39_500..41_000]);
        assert!((59.9..67.1).contains(&on_its_way), "{on_its_way}");
        slid += usize::from(on_its_way < 66.0);
    }
    assert!((3..=11).contains(&slid), "some notes slide and some do not: {slid} of 12");
}

#[test]
fn vibrato_comes_late_and_a_held_note_opens_and_closes() {
    let again = Some((20_000, 40_000));
    let sound = sound(&[(Zone { again, ..ZONE }, tone(72.0, 0.5, 1.0, 0.0))].map(|(zone, tone)| (Zone { root: 72.0, ..zone }, tone)));
    let heard = play(&mut *made("fiddle", &sound, &[("vibratoDepth", 0.6), ("vibratoDelay", 400.0)]), &[(0, 400_000, 72.0, 0.8)], 200_000);
    let spread = |from: usize, to: usize| {
        let pitches: Vec<f64> = heard[from..to].as_chunks::<1_200>().0.iter().map(|part| pitch(part)).collect();
        pitches.iter().copied().fold(f64::MIN, f64::max) - pitches.iter().copied().fold(f64::MAX, f64::min)
    };
    let (early, late) = (spread(1_200, 12_000), spread(72_000, 96_000));
    assert!(early < 0.12 && late > 0.4, "{early} {late}");
    let [start, open, tired] = [1_200, 48_000, 190_000].map(|at| level(&heard[at..at + 2_400]));
    assert!(open > 1.1 * start && tired < 0.95 * open, "{start} {open} {tired}");
}

#[test]
fn a_drum_plays_on_its_pitch_to_its_end() {
    let drum = |pitch: u8, level: f32| (Zone { pitch: Some(pitch), ..ZONE }, tone(60.0, level, 0.5, 0.0));
    let sound = sound(&[drum(36, 0.4), drum(42, 0.2), drum(46, 0.6)]);
    let kit = |notes: &[(usize, usize, f32, f32)]| play(&mut *made("acousticDrums", &sound, &[]), notes, 30_000);
    let kick = kit(&[(0, 100, 36.0, 1.0)]);
    assert!((level(&kick[2_000..20_000]) - 0.4).abs() < 0.12, "it does not end with its note");
    assert!(kick[24_100..].iter().all(|sample| sample.abs() < 1e-4));
    assert!((pitch(&kick[2_000..20_000]) - 60.0).abs() < 0.01, "at its own pitch");
    assert!(kit(&[(0, 100, 37.0, 1.0)]).iter().all(|sample| *sample == 0.0), "no recording, no sound");
    let late = |notes: &[(usize, usize, f32, f32)]| level(&kit(notes)[14_000..20_000]);
    let open = late(&[(0, 100, 46.0, 1.0)]);
    assert!(
        late(&[(0, 100, 46.0, 1.0), (9_600, 9_700, 42.0, 0.3)]) < 0.3 * open && late(&[(0, 100, 46.0, 1.0), (9_600, 9_700, 36.0, 0.01)]) > 0.9 * open
    );
}

#[test]
fn a_drum_of_the_recorded_kit_is_called_as_that_of_the_synthesized_one() {
    let drums = |kind: &str| {
        let Some(Pitches::Drums(drums)) = instrument_info(kind).map(|info| info.pitches) else { panic!("{kind} has pitches of its own") };
        drums
    };
    let (recorded, synthesized) = (drums("acousticDrums"), drums("drums"));
    assert!(recorded.windows(2).all(|two| two[0].pitch < two[1].pitch));
    let both = recorded.iter().filter_map(|drum| Some((drum, synthesized.iter().find(|other| other.pitch == drum.pitch)?)));
    assert_eq!(both.map(|(drum, other)| assert_eq!(drum, other)).count(), recorded.len() - 1, "all but the shaker");
    // Six toms, of two recorded ones.
    assert!([41, 43, 45, 47, 48, 50].iter().all(|pitch| recorded.iter().any(|drum| drum.pitch == *pitch)));
}

/// Also on a note too short for vibrato, and with no other to slide from.
#[test]
fn each_preset_is_heard_on_one_short_note() {
    for info in recorded() {
        let pitch = match info.pitches {
            Pitches::Range(lowest, _) => lowest,
            Pitches::Drums(drums) => drums[0].pitch,
        };
        let there = sound(&[(Zone { root: f32::from(pitch), ..ZONE }, tone(f32::from(pitch), 0.3, 0.8, 0.5))]);
        let heard: Vec<Vec<f32>> = info
            .presets
            .iter()
            .map(|preset| play(made(info.id, &there, preset.params).as_mut(), &[(0, 9_600, f32::from(pitch), 0.7)], 24_000))
            .collect();
        for (at, one) in heard.iter().enumerate() {
            for (other, also) in heard.iter().enumerate().skip(at + 1) {
                let differs = one.iter().zip(also).map(|(one, also)| (one - also).abs()).fold(0.0, f32::max);
                assert!(differs > 0.002, "{}: {} and {} differ by {differs}", info.id, info.presets[at].id, info.presets[other].id);
            }
        }
    }
}

#[test]
fn an_instrument_without_its_recordings_is_silent() {
    for info in recorded() {
        let mut instrument = create_instrument(info.id, RATE).unwrap();
        instrument.note_on(Note { key: 1, pitch: 72.0, velocity: 1.0 });
        assert_eq!(instrument.active_voices(), 0, "{}", info.id);
    }
}

#[test]
fn recordings_lie_in_their_sound_at_any_rate() {
    let sound = || Sound { left: vec![0.0; 44_100], right: vec![0.0; 44_100], ..Sound::default() };
    let zone = Zone { start: 4_800, end: 48_000, again: Some((9_600, 38_400)), ..ZONE };
    let there = sound().with_zones(vec![zone], 48_000, 44_100).unwrap();
    assert_eq!(there.zones, [Zone { start: 4_410, end: 44_100, again: Some((8_820, 35_280)), ..ZONE }]);
    for wrong in [
        Zone { end: 48_002, ..zone },
        Zone { start: 48_000, ..zone },
        Zone { again: Some((4_700, 9_600)), ..zone },
        Zone { again: Some((9_600, 9_600)), ..zone },
        Zone { root: f32::NAN, ..zone },
        Zone { gain: f32::INFINITY, ..zone },
    ] {
        assert!(sound().with_zones(vec![wrong], 48_000, 44_100).is_none(), "{wrong:?}");
    }
}
