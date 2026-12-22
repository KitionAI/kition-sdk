//! Notes at their samples, the same sound however it is asked for, and where a file ends.

mod common;

use common::{RATE, export, make, note, part, play, score};
use kition_media_music::mixer::{Curve, Graph, Insert, Key, Lane, Strip};
use kition_media_music::{Export, Part, Renderer, Score, ScoreError};

fn one(instrument: &str, notes: Vec<kition_media_music::PartNote>, length: u64) -> Score {
    Score { sample_rate: RATE, length, parts: vec![part(1, instrument, notes)], mix: Graph { strips: vec![Strip::default(); 2], master: 0 } }
}

#[test]
fn a_note_starts_and_ends_at_its_own_sample() {
    // The second note starts where the first ends: the first is let go of before it.
    let score = one("pulse", vec![note(2, 200, 201, 60.0), note(1, 77, 200, 60.0)], 300);
    for cut in [1, 64, 300] {
        let [left, _] = play(&mut Renderer::new(&score, &make).unwrap(), 300, cut);
        let heard: Vec<(usize, f32)> = left.into_iter().enumerate().filter(|(_, value)| value.abs() > 1e-6).collect();
        assert_eq!(heard.len(), 3, "{heard:?}");
        assert_eq!((heard[0].0, heard[1].0, heard[2].0), (77, 200, 201));
        assert!((heard[0].1 - 0.8).abs() < 1e-6 && (heard[1].1 + 0.2).abs() < 1e-6 && (heard[2].1 + 1.0).abs() < 1e-6, "{heard:?}");
    }
}

/// A part's gain is its own: what else plays into its strip is not touched.
#[test]
fn a_parts_gain_moves_its_sound_and_nothing_else() {
    let pulses = |strip: usize| part(strip, "pulse", (0..5).map(|n| note(n, n * 100, 9_000, 60.0)).collect());
    let key = |at, value| Key { at, value, curve: Curve::Line };
    let faded = Part { gain: Some(Lane { value: 1.0, keys: vec![key(100, 0.0), key(300, 1.0)] }), ..pulses(1) };
    let strips = vec![Strip::default(), Strip::default(), Strip { output: Some(1), ..Strip::default() }];
    let score = |parts| Score { sample_rate: RATE, length: 500, parts, mix: Graph { strips: strips.clone(), master: 0 } };
    let heard = |score: &Score| {
        let [left, _] = play(&mut Renderer::new(score, &make).unwrap(), 500, 7);
        [0, 100, 200, 300, 400].map(|at| (left[at] / 0.8 * 1e4).round() / 1e4)
    };
    assert_eq!(heard(&score(vec![faded.clone()])), [0.0, 0.0, 0.5, 1.0, 1.0]);
    assert_eq!(heard(&score(vec![faded, pulses(2)])), [1.0, 1.0, 1.5, 2.0, 2.0]);
}

#[test]
fn a_score_is_the_same_however_it_is_asked_for() {
    let mut score = score();
    score.parts[0].gain =
        Some(Lane { value: 1.0, keys: vec![Key { at: 1_000, value: 0.2, curve: Curve::Line }, Key { at: 15_000, value: 1.0, curve: Curve::Line }] });
    let whole = play(&mut Renderer::new(&score, &make).unwrap(), 30_000, 30_000);
    assert!(whole[0].iter().any(|value| value.abs() > 0.05));
    for cut in [1, 7, 63, 64, 65, 128, 1_000, 4_096] {
        assert!(play(&mut Renderer::new(&score, &make).unwrap(), 30_000, cut) == whole, "in pieces of {cut}");
    }
    let mut again = Renderer::new(&score, &make).unwrap();
    play(&mut again, 5_555, 128);
    again.seek(0);
    assert!(play(&mut again, 30_000, 480) == whole, "from the start again");
    let mut turned = score.clone();
    turned.parts.reverse();
    turned.parts.iter_mut().for_each(|part| part.notes.reverse());
    assert!(play(&mut Renderer::new(&turned, &make).unwrap(), 30_000, 480) == whole, "its notes and parts in another order");
}

/// Playing from the middle: notes held there are heard, and an effect that answers late does not
/// move the sound.
#[test]
fn seeking_lands_on_the_sample_asked_for() {
    let late = kition_media_audio_dsp::effects()
        .iter()
        .find(|info| kition_media_audio_dsp::create_effect(info.id, 48_000.0, 2).is_some_and(|effect| effect.latency() > 0))
        .unwrap();
    let mut score = one("pulse", vec![note(1, 100, 9_000, 60.0), note(2, 5_010, 9_000, 60.0)], 9_000);
    // The effect's own sound is left out, so what comes back is the pulse, late.
    score.mix.strips[1].inserts.push(Insert { effect: late.id.into(), params: Vec::new(), enabled: true, mix: Lane::fixed(0.0) });
    let mut renderer = Renderer::new(&score, &make).unwrap();
    assert_eq!(play(&mut renderer, 101, 101)[0].iter().position(|value| *value != 0.0), Some(100));
    renderer.seek(5_000);
    assert_eq!(renderer.position(), 5_000);
    let [left, _] = play(&mut renderer, 64, 64);
    let heard: Vec<usize> = left.iter().enumerate().filter(|(_, value)| **value != 0.0).map(|(at, _)| at).collect();
    assert_eq!(heard, [0, 10], "the held note at once, the next at its own sample");
    assert_eq!(renderer.position(), 5_064);
}

#[test]
fn an_export_ends_when_the_sound_has_died_away() {
    let whole = export(&score(), 100_000);
    for cut in [1, 64, 977] {
        assert!(export(&score(), cut) == whole, "in pieces of {cut}");
    }
    // The last notes are let go of at 25,500 and fade for 1,000 samples.
    assert!((26_400..=26_500).contains(&whole[0].len()), "{}", whole[0].len());
    assert_eq!(export(&one("hum", vec![note(1, 0, 100, 60.0)], 10_001), 64)[0].len(), 10_001, "silence before the piece's end is part of it");
    assert_eq!(export(&one("hum", vec![], 0), 64)[0].len(), 0);
    // A silence shorter than half a second does not end it, one that is longer does.
    assert_eq!(export(&one("pulse", vec![note(1, 10, 20_000, 60.0)], 100), 64)[0].len(), 20_001);
    assert_eq!(export(&one("pulse", vec![note(1, 10, 40_000, 60.0)], 100), 64)[0].len(), 100);
}

/// Between a short note and its echo is a longer silence than ends a piece.
#[test]
fn a_late_echo_is_part_of_an_export() {
    let set = |id: &str, value| (id.to_owned(), Lane::fixed(value));
    let delay = Insert {
        effect: "delay".into(),
        params: vec![set("time", 2_000.0), set("feedback", 10.0), set("mix", 30.0)],
        enabled: true,
        mix: Lane::fixed(1.0),
    };
    let mut score = one("pulse", vec![note(1, 10, 2_000, 60.0)], 2_500);
    assert_eq!(export(&score, 64)[0].len(), 2_500);
    score.mix.strips[1].inserts.push(delay);
    // The last echo above -90 dB is the fourth.
    let [left, _] = export(&score, 977);
    assert_eq!(left.len(), 2_000 + 4 * 2 * RATE as usize + 1);
    assert!((left[2_000 + 2 * RATE as usize] + 0.3).abs() < 1e-3, "{}", left[2_000 + 2 * RATE as usize]);
    score.mix.strips[1].inserts[0].enabled = false;
    assert_eq!(export(&score, 64)[0].len(), 2_500, "one that is off is not waited for");
}

#[test]
fn an_export_that_never_dies_away_ends_after_30_seconds() {
    let endless = one("hum", vec![note(1, 0, u64::from(RATE) * 100, 60.0)], 1_000);
    assert_eq!(export(&endless, 4_096)[0].len(), 1_000 + 30 * RATE as usize);
}

/// All that is told of an export: its sound, each strip's, and whether it was cut.
fn listen(score: &Score, cut: usize) -> ([Vec<f32>; 2], Vec<Vec<f32>>, bool) {
    let mut export = Export::new(score, &make).unwrap();
    let mut strips = vec![Vec::new(); score.mix.strips.len()];
    let (mut left, mut right) = (vec![0.0; cut], vec![0.0; cut]);
    let mut out = [Vec::new(), Vec::new()];
    loop {
        let count = export.next_tapped(&mut left, &mut right, &mut |strip, first, left, _| {
            assert_eq!(strips[strip].len() as u64, first, "strip {strip} without a gap");
            strips[strip].extend_from_slice(left);
        });
        out[0].extend_from_slice(&left[..count]);
        out[1].extend_from_slice(&right[..count]);
        if count < cut {
            return (out, strips, export.is_cut());
        }
    }
}

#[test]
fn an_export_tells_its_strips_from_the_first_sample_on() {
    let mut score = score();
    score.parts[0].notes[0].start = 0;
    let (whole, strips, cut) = listen(&score, 977);
    assert!(whole == export(&score, 4_096) && !cut, "telling changes nothing");
    // The effect on the master makes it late, and the strips before it are told from their start.
    let mut late = score.clone();
    late.mix.strips[0].inserts.push(Insert { effect: "limiter".into(), enabled: true, mix: Lane::fixed(1.0), ..Insert::default() });
    assert!(kition_media_audio_dsp::create_effect("limiter", RATE as f32, 2).unwrap().latency() > 0);
    let (_, behind, _) = listen(&late, 977);
    for (at, (strip, behind)) in strips.iter().zip(&behind).enumerate().skip(1) {
        assert!(strip[..24_000] == behind[..24_000] && strip.iter().any(|value| value.abs() > 0.01), "strip {at}");
    }
    // What plays into the master adds up to it, at its volume of -3 dB.
    let gain = kition_media_audio_dsp::math::db_to_gain(-3.0);
    for (at, mix) in whole[0].iter().enumerate() {
        assert!(((strips[1][at] + strips[3][at]) * gain - mix).abs() < 1e-6, "{at}");
    }
    let endless = one("hum", vec![note(1, 0, u64::from(RATE) * 100, 60.0)], 1_000);
    assert!(listen(&endless, 4_096).2, "it still sounds where it stops");
}

#[test]
fn a_score_that_cannot_be_played_says_why() {
    let refused = |change: &dyn Fn(&mut Score)| {
        let mut score = one("hum", vec![note(1, 0, 10, 60.0)], 10);
        change(&mut score);
        Renderer::new(&score, &make).err()
    };
    assert_eq!(refused(&|_| ()), None);
    assert_eq!(refused(&|score| score.parts[0].strip = 2), Some(ScoreError::NoStrip { part: 0, strip: 2 }));
    assert_eq!(refused(&|score| score.parts.push(part(1, "hum", vec![]))), Some(ScoreError::SharedStrip(1)));
    assert_eq!(refused(&|score| score.parts[0].instrument = "organ".into()), Some(ScoreError::UnknownInstrument("organ".into())));
    assert_eq!(
        refused(&|score| score.parts[0].params.push(("warmth".into(), Lane::fixed(1.0)))),
        Some(ScoreError::UnknownParam { instrument: "hum".into(), param: "warmth".into() })
    );
    for (end, pitch, velocity) in [(0, 60.0, 1.0), (10, 128.0, 1.0), (10, f32::NAN, 1.0), (10, 60.0, 0.0), (10, 60.0, 1.1), (10, 60.0, f32::NAN)] {
        let bad = refused(&|score| {
            score.parts[0].notes[0] = kition_media_music::PartNote { key: 7, start: 0, end, pitch, velocity };
        });
        assert_eq!(bad, Some(ScoreError::BadNote { part: 0, key: 7 }), "{end} {pitch} {velocity}");
    }
    assert!(matches!(refused(&|score| score.mix.strips[1].output = Some(1)), Some(ScoreError::Mix(_))));
}
