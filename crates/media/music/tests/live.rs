//! A score that is played while it is edited: the same as a renderer's until something is done to it, and
//! then no gap, no click and nothing lost that is still there.

mod common;

use common::{RATE, note, part, play as render, score};
use kition_media_audio_dsp::create_effect;
use kition_media_music::mixer::{Curve, Graph, Insert, Key, Lane, Send, Strip};
use kition_media_music::synth::{Instrument, create_instrument};
use kition_media_music::{Click, Live, Part, PartNote, Plan, Renderer, Score};

fn make(id: &str, rate: f32) -> Option<Box<dyn Instrument>> {
    common::make(id, rate).or_else(|| create_instrument(id, rate))
}

fn effect(id: &str, params: &[(&str, f32)]) -> Insert {
    let params = params.iter().map(|(id, value)| ((*id).to_owned(), Lane::fixed(*value))).collect();
    Insert { effect: id.into(), params, enabled: true, mix: Lane::fixed(1.0) }
}

fn plan(score: Score) -> Plan {
    let keys = (0..score.mix.strips.len() as u64).map(|at| 100 + at).collect();
    Plan { score, keys, clicks: Vec::new() }
}

/// Pulses on strip 1.
fn pulses(notes: Vec<PartNote>) -> Plan {
    plan(Score {
        sample_rate: RATE,
        length: 9_000,
        parts: vec![part(1, "pulse", notes)],
        mix: Graph { strips: vec![Strip::default(); 2], master: 0 },
    })
}

/// A song with what songs have: chords, a bass and drums, a room, an echo and a limiter that answers late.
fn song() -> Plan {
    let beat = 12_000;
    let chords =
        (0..24).map(|n| note(n, n / 3 * 2 * beat + 7, n / 3 * 2 * beat + 21_000, [60.0, 64.0, 67.0][n as usize % 3] - (n / 3 % 2) as f32 * 3.0));
    let bass = (0..32).map(|n| note(n, n * beat / 2, n * beat / 2 + 5_000, 36.0 + (n % 3) as f32));
    let drums = (0..64).map(|n| note(n, n * beat / 4, n * beat / 4 + 500, [36.0, 42.0, 38.0, 42.0][n as usize % 4]));
    let mut keys = part(1, "electricPiano", chords.collect());
    keys.gain =
        Some(Lane { value: 1.0, keys: vec![Key { at: 0, value: 0.3, curve: Curve::Line }, Key { at: 40_000, value: 1.0, curve: Curve::Hold }] });
    let mut low = part(2, "subtractive", bass.collect());
    low.params.push((
        "cutoff".into(),
        Lane { value: 0.0, keys: vec![Key { at: 0, value: 200.0, curve: Curve::Line }, Key { at: 90_000, value: 3_000.0, curve: Curve::Line }] },
    ));
    let swell = Lane { value: 0.0, keys: vec![Key { at: 0, value: -20.0, curve: Curve::Line }, Key { at: 50_000, value: -4.0, curve: Curve::Line }] };
    let to_room = |db| Send { to: 4, level_db: Lane::fixed(db), pre_fader: false };
    let strips = vec![
        Strip { inserts: vec![effect("limiter", &[("inputGain", 3.0)])], ..Strip::default() },
        Strip {
            inserts: vec![effect("chorusFlanger", &[]), effect("delay", &[("time", 310.0)])],
            volume_db: swell,
            sends: vec![to_room(-9.0)],
            ..Strip::default()
        },
        Strip { inserts: vec![effect("compressor", &[])], pan: Lane::fixed(-0.3), sends: vec![to_room(-20.0)], ..Strip::default() },
        Strip { volume_db: Lane::fixed(-3.0), sends: vec![to_room(-14.0)], ..Strip::default() },
        Strip { inserts: vec![effect("reverb", &[("mix", 100.0)])], ..Strip::default() },
    ];
    let parts = vec![keys, low, part(3, "drums", drums.collect())];
    plan(Score { sample_rate: RATE, length: 16 * beat, parts, mix: Graph { strips, master: 0 } })
}

fn start(plan: &Plan) -> Live {
    let mut live = Live::new();
    live.replace(plan.clone(), &make).unwrap();
    live.play(true);
    live
}

/// The samples from here on, asked for `cut` at a time.
fn play(live: &mut Live, frames: usize, cut: usize) -> [Vec<f32>; 2] {
    let (mut left, mut right) = (vec![9.0; frames], vec![9.0; frames]);
    for (left, right) in left.chunks_mut(cut).zip(right.chunks_mut(cut)) {
        live.process(left, right);
    }
    [left, right]
}

/// The samples there is something at.
fn heard(sound: &[f32]) -> Vec<usize> {
    sound.iter().enumerate().filter(|(_, sample)| sample.abs() > 1e-4).map(|(at, _)| at).collect()
}

fn loudest(sound: &[f32]) -> f32 {
    sound.iter().fold(0.0, |most, sample| most.max(sample.abs()))
}

/// The largest step from one sample to the next.
fn step(sound: &[f32]) -> f32 {
    sound.windows(2).fold(0.0, |most, pair| most.max((pair[1] - pair[0]).abs()))
}

#[test]
fn a_plan_that_is_not_edited_sounds_as_a_renderer_gives_it() {
    for plan in [plan(score()), song()] {
        let mut renderer = Renderer::new(&plan.score, &make).unwrap();
        let whole = render(&mut renderer, 60_000, 4_096);
        for cut in [1, 128, 1_000] {
            let mut live = start(&plan);
            assert!(play(&mut live, 60_000, cut) == whole, "in pieces of {cut}");
            assert_eq!(live.position(), 60_000);
        }
        // From the middle, also when it stood there first.
        let mut live = start(&plan);
        play(&mut live, 3_000, 128);
        live.play(false);
        play(&mut live, 90_000, 128);
        live.seek(21_111);
        play(&mut live, 50_000, 128);
        assert_eq!(live.position(), 21_111);
        live.play(true);
        renderer.seek(21_111);
        assert!(play(&mut live, 40_000, 128) == render(&mut renderer, 40_000, 128), "from the middle");
    }
}

#[test]
fn a_plan_put_in_place_of_itself_changes_nothing() {
    let mut song = song();
    for soloed in [false, true] {
        song.score.mix.strips[2].solo = soloed;
        let around = Some((5_003, 41_777));
        let mut live = start(&song);
        live.set_loop(around);
        let whole = play(&mut live, 100_000, 128);
        let mut live = start(&song);
        live.set_loop(around);
        let mut out = [Vec::new(), Vec::new()];
        for block in 0..100 {
            let [left, right] = play(&mut live, 1_000, 128);
            out[0].extend(left);
            out[1].extend(right);
            if block % 7 == 0 {
                live.replace(song.clone(), &make).unwrap();
            }
        }
        assert_eq!(out[0].iter().zip(&whole[0]).position(|(a, b)| a != b), None);
        assert!(out == whole);
    }
}

/// After any edit, going somewhere gives what a renderer of the edited score gives: nothing is left behind.
#[test]
fn nothing_of_an_edit_is_left_after_going_somewhere() {
    let mut live = start(&song());
    for (name, edited) in edits() {
        play(&mut live, 5_000, 128);
        live.replace(edited.clone(), &make).unwrap();
        play(&mut live, 5_000, 128);
        live.seek(30_005);
        play(&mut live, 256, 128);
        live.seek(30_005);
        let sound = play(&mut live, 20_000, 128);
        let mut renderer = Renderer::new(&edited.score, &make).unwrap();
        renderer.seek(30_005);
        let whole = render(&mut renderer, 20_000, 128);
        // The end of what sounded before is under the first of it.
        assert!(sound[0][256..] == whole[0][256..] && sound[1][256..] == whole[1][256..], "{name}");
    }
}

#[test]
fn a_loop_is_exact_in_pieces_of_any_size() {
    // A pulse of 0.8 where the note starts, and one of −1 where it is let go of.
    let mut plan = pulses(vec![note(1, 100, 350, 60.0), note(2, 60, 9_000, 60.0)]);
    for late in [false, true] {
        if late {
            plan.score.mix.strips[1].inserts = vec![Insert { mix: Lane::fixed(0.0), ..effect("limiter", &[]) }];
        }
        let whole = |cut| {
            let mut live = start(&plan);
            live.set_loop(Some((80, 301)));
            play(&mut live, 1_000, cut)
        };
        let [left, _] = whole(1_000);
        // From 80 the held note starts again; at 301 both are let go of, a pulse of −2, and one of 0.8 with it.
        assert_eq!(heard(&left), [60, 100, 301, 321, 522, 542, 743, 763, 964, 984], "late {late}");
        assert!((left[301] + 1.2).abs() < 1e-5, "{}", left[301]);
        for cut in [1, 7, 63, 64, 128, 221] {
            assert!(whole(cut)[0] == left, "in pieces of {cut}");
        }
        let mut live = start(&plan);
        live.set_loop(Some((80, 301)));
        play(&mut live, 300, 128);
        assert_eq!(live.position(), 300);
        play(&mut live, 1, 1);
        assert_eq!(live.position(), 80);
        // One sample again and again is a loop too, and where the end is passed there is none.
        live.set_loop(Some((90, 91)));
        play(&mut live, 500, 128);
        assert_eq!(live.position(), 90);
        live.set_loop(Some((5, 5)));
        play(&mut live, 1_000, 128);
        let latency = if late { create_effect("limiter", RATE as f32, 2).unwrap().latency() as u64 } else { 0 };
        assert_eq!(live.position(), 1_090 - latency);
    }
    let song = song();
    let whole = |cut| {
        let mut live = start(&song);
        live.set_loop(Some((3_001, 30_010)));
        play(&mut live, 90_000, cut)
    };
    let first = whole(90_000);
    for cut in [37, 128, 1_024] {
        assert!(whole(cut) == first, "the song in pieces of {cut}");
    }
}

#[test]
fn effects_ring_across_a_loop_and_an_edit() {
    // One pulse, a second and a half of room.
    let mut plan = pulses(vec![note(1, 10, 20, 60.0)]);
    plan.score.mix.strips[1].inserts = vec![effect("reverb", &[("mix", 100.0)])];
    let mut live = start(&plan);
    let whole = play(&mut live, 40_000, 128);
    assert!(loudest(&whole[0][20_000..]) > 1e-4);
    // The loop starts after the pulse, so all that is heard is what rings on.
    let mut live = start(&plan);
    live.set_loop(Some((5_000, 10_000)));
    assert!(play(&mut live, 40_000, 128) == whole);
    // An edit elsewhere: a new strip with a part, silent so far, and another name for the part's note.
    let mut edited = plan.clone();
    edited.keys.push(5);
    edited.score.mix.strips.push(Strip { inserts: vec![effect("delay", &[])], ..Strip::default() });
    edited.score.parts.push(part(2, "bass", vec![note(1, 100_000, 100_100, 40.0)]));
    let mut live = start(&plan);
    let mut sound = play(&mut live, 12_800, 128);
    live.replace(edited, &make).unwrap();
    let [left, right] = play(&mut live, 27_200, 128);
    sound[0].extend(left);
    sound[1].extend(right);
    assert!(sound == whole);
}

/// Edits of the song, each from the one before.
fn edits() -> Vec<(&'static str, Plan)> {
    let mut all = Vec::new();
    let mut plan = song();
    let mut edit = |name, change: &dyn Fn(&mut Plan)| {
        change(&mut plan);
        all.push((name, plan.clone()));
    };
    edit("a volume", &|plan| plan.score.mix.strips[1].volume_db = Lane::fixed(-1.0));
    edit("a pan", &|plan| plan.score.mix.strips[2].pan = Lane::fixed(1.0));
    edit("a mute", &|plan| plan.score.mix.strips[2].muted = Lane::fixed(1.0));
    edit("no mute", &|plan| plan.score.mix.strips[2].muted = Lane::default());
    edit("a solo", &|plan| plan.score.mix.strips[2].solo = true);
    edit("no solo", &|plan| plan.score.mix.strips[2].solo = false);
    edit("an effect that answers late", &|plan| plan.score.mix.strips[1].inserts.insert(1, effect("limiter", &[("ceiling", -9.0)])));
    edit("an effect off", &|plan| plan.score.mix.strips[1].inserts[0].enabled = false);
    edit("effects the other way round", &|plan| plan.score.mix.strips[1].inserts.reverse());
    edit("no effects", &|plan| plan.score.mix.strips[1].inserts.clear());
    edit("a parameter at its default", &|plan| plan.score.parts[1].params.clear());
    edit("a clip's level", &|plan| plan.score.parts[0].gain = Some(Lane::fixed(0.2)));
    edit("a send", &|plan| plan.score.mix.strips[1].sends[0].level_db = Lane::fixed(0.0));
    edit("no send", &|plan| plan.score.mix.strips[1].sends.clear());
    edit("a submix", &|plan| {
        plan.keys.push(1);
        plan.score.mix.strips.push(Strip { volume_db: Lane::fixed(-6.0), ..Strip::default() });
        plan.score.mix.strips[1].output = Some(5);
        plan.score.mix.strips[2].output = Some(5);
    });
    edit("another instrument", &|plan| plan.score.parts[0].instrument = "subtractive".into());
    edit("a strip less and the others in another place", &|plan| {
        plan.keys.remove(2);
        plan.score.mix.strips.remove(2);
        plan.score.mix.strips[1].output = Some(4);
        plan.score.mix.strips[1].sends.clear();
        plan.score.mix.strips[2].sends[0].to = 3;
        plan.score.parts.remove(1);
        plan.score.parts[1].strip = 2;
    });
    edit("no submix", &|plan| {
        plan.keys.remove(4);
        plan.score.mix.strips.remove(4);
        plan.score.mix.strips[1].output = None;
    });
    edit("no limiter on the whole", &|plan| plan.score.mix.strips[0].inserts.clear());
    edit("other notes", &|plan| plan.score.parts[0].notes.iter_mut().for_each(|note| note.pitch += 1.0));
    edit("no notes", &|plan| plan.score.parts.iter_mut().for_each(|part| part.notes.clear()));
    all
}

/// Every edit in the middle of a held chord: no step from sample to sample is much larger than the ones
/// the music makes before it and after it, and none is a gap.
#[test]
fn an_edit_makes_no_click_and_no_gap() {
    // Low held notes, so that the music itself moves slowly; no drums, whose starts are steps.
    let calm = |mut plan: Plan| {
        for part in &mut plan.score.parts {
            let notes = if part.notes.is_empty() { 0 } else { 3 };
            part.notes = (0..notes).map(|n| note(n, 0, 2_000_000, part.notes[0].pitch - 24.0 + n as f32 * 7.0)).collect();
            if part.instrument == "drums" {
                part.notes.clear();
            }
        }
        plan
    };
    let mut before = calm(song());
    for (name, edited) in edits() {
        let edited = calm(edited);
        // What the music's own steps are there, without an edit and with it from the start.
        let own = [&before, &edited].map(|plan| {
            let mut live = start(plan);
            play(&mut live, 48_000, 128);
            play(&mut live, 28_800, 128).each_ref().map(|side| step(side)).into_iter().fold(0.0, f32::max)
        });
        let own = own[0].max(own[1]);
        let mut live = start(&before);
        play(&mut live, 48_000, 128);
        let mut sound = play(&mut live, 9_600, 128);
        live.replace(edited.clone(), &make).unwrap();
        let after = play(&mut live, 19_200, 128);
        for (side, after) in sound.iter_mut().zip(&after) {
            side.extend(after);
            let most = step(side);
            assert!(most < own * 1.5 + 0.002, "{name}: a step of {most}, and the music's own are {own}");
        }
        if name != "no notes" {
            for (at, part) in sound[0].chunks(1_200).enumerate() {
                assert!(loudest(part) > 0.003, "{name}: silent at {}", at * 1_200);
            }
        }
        before = edited;
    }
}

#[test]
fn an_edit_right_after_an_edit_makes_no_click() {
    let mut plan = pulses(Vec::new());
    plan.score.parts = vec![part(1, "electricPiano", vec![note(1, 0, 900_000, 45.0)])];
    let mut live = start(&plan);
    play(&mut live, 20_000, 128);
    let mut sound = play(&mut live, 5_000, 128)[0].clone();
    let own = step(&sound);
    for n in 0..60 {
        let strip = &mut plan.score.mix.strips[1];
        strip.inserts = if n % 2 == 0 { vec![effect("limiter", &[("ceiling", -20.0)])] } else { Vec::new() };
        strip.volume_db = Lane::fixed((n % 5) as f32 * -4.0);
        strip.solo = n % 3 == 0;
        for _ in 0..n % 3 {
            live.replace(plan.clone(), &make).unwrap();
        }
        sound.extend(&play(&mut live, 128 * (1 + n % 7), 128)[0]);
    }
    assert!(step(&sound) < own * 1.5, "{} {own}", step(&sound));
}

/// Which notes start and which are let go of when a plan is edited: a pulse of 0.8 for one that starts, of
/// −1 for one that is let go of.
#[test]
fn an_edit_starts_and_ends_only_the_notes_it_changes() {
    let old = pulses(vec![note(1, 0, 9_000, 60.0), note(2, 0, 9_000, 62.0), note(3, 0, 9_000, 64.0), note(4, 5_000, 9_000, 65.0)]);
    let with = |notes: Vec<PartNote>| {
        let mut live = start(&old);
        assert_eq!(heard(&play(&mut live, 1_000, 128)[0]), [0]);
        live.replace(pulses(notes), &make).unwrap();
        let [left, _] = play(&mut live, 8_100, 128);
        heard(&left).into_iter().map(|at| (at as u64 + 1_000, (left[at] * 10.0).round() / 10.0)).collect::<Vec<_>>()
    };
    assert_eq!(with(old.score.parts[0].notes.clone()), [(5_000, 0.8), (9_000, -4.0)]);
    // One is gone, one has moved to where it does not sound, one ends earlier, a new one is held, one is later.
    let edited = vec![note(2, 0, 2_000, 62.0), note(3, 3_000, 9_000, 64.0), note(9, 500, 9_000, 70.0), note(4, 6_000, 9_000, 65.0)];
    assert_eq!(with(edited), [(1_000, -1.2), (2_000, -1.0), (3_000, 0.8), (6_000, 0.8), (9_000, -3.0)]);
    // One that started somewhere else is the same note, one at another pitch is not.
    assert_eq!(with(vec![note(1, 900, 4_000, 60.0), note(2, 0, 9_000, 63.0)]), [(1_000, -1.2), (4_000, -1.0), (9_000, -1.0)]);
}

#[test]
fn stopping_lets_go_and_rings_on_and_starting_goes_on() {
    let mut plan = pulses(vec![note(1, 100, 5_000, 60.0), note(2, 3_000, 4_000, 60.0)]);
    for late in [false, true] {
        if late {
            plan.score.mix.strips[0].inserts = vec![Insert { mix: Lane::fixed(0.0), ..effect("limiter", &[]) }];
        }
        let mut live = start(&plan);
        play(&mut live, 1_000, 128);
        live.play(false);
        let [left, _] = play(&mut live, 2_000, 128);
        assert_eq!(heard(&left).len(), 1);
        assert!((left[heard(&left)[0]] + 1.0).abs() < 1e-5, "let go of at once, or as late as the mix is");
        assert_eq!(live.position(), 1_000);
        live.play(true);
        let mut sound = Vec::new();
        while live.position() < 3_500 {
            sound.extend(play(&mut live, 1, 1)[0].clone());
        }
        let first = heard(&sound);
        assert_eq!(first.len(), 2, "the held note and the next one");
        assert_eq!(first[1] - first[0], 2_000, "in the time of the music");
        assert_eq!(sound.len() - first[0], 2_500);
    }
    // What rings on: a room.
    plan.score.mix.strips[1].inserts = vec![effect("reverb", &[])];
    let mut live = start(&plan);
    play(&mut live, 1_000, 128);
    live.play(false);
    assert!(loudest(&play(&mut live, 20_000, 128)[0][5_000..]) > 1e-4);
    assert_eq!(live.position(), 1_000);
}

#[test]
fn going_elsewhere_makes_no_click_and_leaves_nothing_behind() {
    let mut plan = pulses(Vec::new());
    plan.score.parts = vec![part(1, "electricPiano", vec![note(1, 0, 40_000, 45.0), note(2, 0, 40_000, 52.0)])];
    plan.score.mix.strips[1].inserts = vec![effect("reverb", &[]), effect("delay", &[])];
    let mut live = start(&plan);
    let mut sound = play(&mut live, 20_000, 128)[0].clone();
    let own = step(&sound);
    live.seek(50_000);
    assert_eq!(live.position(), 50_000);
    let after = play(&mut live, 9_600, 128)[0].clone();
    assert!(after[256..].iter().all(|sample| *sample == 0.0), "no tail of a room or an echo");
    sound.extend(after);
    assert!(step(&sound) < own * 1.2, "{} {own}", step(&sound));
    live.seek(u64::MAX);
    play(&mut live, 1_000, 128);
}

#[test]
fn live_notes_are_heard_through_their_strip() {
    // The strip's volume follows the music, 0 dB at its start and −20 at 10,000.
    let mut plan = pulses(vec![note(7, 500, 2_000, 60.0)]);
    let falls = |at, value| Key { at, value, curve: Curve::Line };
    plan.score.mix.strips[1].volume_db = Lane { value: 0.0, keys: vec![falls(0, 0.0), falls(10_000, -20.0)] };
    let mut live = Live::new();
    live.replace(plan.clone(), &make).unwrap();
    live.note_on(1, 7, 60.0, 0.5);
    play(&mut live, 100, 100);
    live.seek(10_000);
    live.note_on(1, 7, 60.0, 0.5);
    let [left, _] = play(&mut live, 1_000, 128);
    assert!((left[0] - 0.05).abs() < 1e-6 && heard(&left) == [0], "stopped, at the volume of where it stands: {}", left[0]);
    live.note_off(1, 7);
    live.note_off(1, 7);
    assert!((play(&mut live, 100, 100)[0][0] + 0.1).abs() < 1e-6);
    // The score's note has the same key, and neither ends the other.
    live.seek(400);
    live.play(true);
    play(&mut live, 1, 1);
    live.note_on(1, 7, 60.0, 1.0);
    let [left, _] = play(&mut live, 999, 128);
    assert_eq!(heard(&left), [0, 99]);
    live.note_off(1, 7);
    let [left, _] = play(&mut live, 1_000, 128);
    assert_eq!(heard(&left), [0, 600]);
    // A loop and an edit leave a live note alone.
    live.note_on(1, 8, 60.0, 1.0);
    live.set_loop(Some((2_500, 2_600)));
    live.replace(plan.clone(), &make).unwrap();
    assert_eq!(heard(&play(&mut live, 2_000, 128)[0]), [0]);
    live.note_off(1, 8);
    assert_eq!(heard(&play(&mut live, 2_000, 128)[0]), [0]);
    // What there is no strip or no sound for is nothing.
    live.note_on(9, 1, 60.0, 1.0);
    live.note_on(0, 1, 60.0, 1.0);
    live.note_on(1, 1, f32::NAN, 1.0);
    live.note_on(1, 1, 60.0, 0.0);
    live.note_off(9, 1);
    assert_eq!(heard(&play(&mut live, 1_000, 128)[0]), []);
}

#[test]
fn a_metronome_clicks_on_its_samples_beside_the_mix() {
    let mut plan = pulses(Vec::new());
    plan.clicks = vec![Click { at: 500, strong: true }, Click { at: 6_000, strong: false }, Click { at: 11_500, strong: false }];
    plan.score.mix.strips[0].inserts = vec![effect("limiter", &[])];
    // Where a click starts: something after nothing.
    let starts = |sound: &[f32]| {
        (0..sound.len()).filter(|at| sound[*at] != 0.0 && (*at < 9 || sound[at - 9..*at].iter().all(|s| *s == 0.0))).collect::<Vec<_>>()
    };
    for cut in [1, 128, 777] {
        let mut live = start(&plan);
        assert_eq!(starts(&play(&mut live, 12_000, cut)[0]), []);
        live.seek(0);
        live.set_metronome(0.5);
        live.set_loop(Some((400, 9_000)));
        let [left, right] = play(&mut live, 20_000, cut);
        assert_eq!(starts(&left), [500, 6_000, 9_100, 14_600, 17_700], "in pieces of {cut}");
        assert!(left == right);
        assert!(loudest(&left[500..3_000]) > 1.5 * loudest(&left[6_000..8_500]) && loudest(&left) < 0.5);
        assert!(live.take_peaks().iter().all(|peak| *peak == [0.0; 2]), "on no strip");
        // Not while the music stands, and not once it is off.
        live.play(false);
        play(&mut live, 5_000, cut);
        assert_eq!(starts(&play(&mut live, 5_000, cut)[0]), []);
    }
}

#[test]
fn peaks_are_those_of_the_newest_plans_strips() {
    let mut plan = pulses(vec![note(1, 10, 9_000, 60.0)]);
    let mut live = start(&plan);
    play(&mut live, 128, 128);
    assert_eq!((live.strips(), live.take_peaks()), (2, &[[0.8; 2], [0.8, 0.0]].map(|peak| [peak[0], 0.0])[..]));
    assert_eq!(live.take_peaks(), [[0.0; 2]; 2]);
    // A strip more before it: its number is another one from now on, though the old plan still plays.
    plan.keys.insert(1, 5);
    plan.score.mix.strips.insert(1, Strip::default());
    plan.score.parts[0].strip = 2;
    plan.score.parts[0].notes.push(note(2, 200, 9_000, 60.0));
    live.replace(plan, &make).unwrap();
    assert_eq!((live.strips(), live.is_replacing()), (3, true));
    live.note_on(2, 1, 60.0, 0.5);
    play(&mut live, 40, 40);
    assert!(!live.is_replacing());
    assert_eq!(live.take_peaks(), [[0.5, 0.0], [0.0; 2], [0.5, 0.0]]);
    play(&mut live, 40, 40);
    assert_eq!(live.take_peaks()[2], [0.8, 0.0]);
}

#[test]
fn a_plan_at_another_sample_rate_starts_afresh() {
    let mut live = start(&pulses(vec![note(1, 0, 9_000, 60.0)]));
    play(&mut live, 1_000, 128);
    let mut other = pulses(vec![note(1, 0, 9_000, 60.0), note(2, 1_100, 9_000, 60.0)]);
    other.score.sample_rate = 44_100;
    live.replace(other, &make).unwrap();
    assert_eq!(heard(&play(&mut live, 500, 128)[0]), [0, 100]);
    assert_eq!(live.position(), 1_500);
}

/// A part's notes in any order, many of them: the old plan plays on until the new one is ready.
#[test]
fn a_big_plan_comes_a_little_later() {
    let mut plan = pulses(vec![note(1, 0, 900_000, 60.0)]);
    let mut live = start(&plan);
    play(&mut live, 1_000, 128);
    let far = |n: u64| 1_000_000 + n.wrapping_mul(0x9E37_79B9) % 1_000_000;
    let Some(Part { notes, .. }) = plan.score.parts.first_mut() else { return };
    notes.extend((0..100_000).map(|n| note(n + 10, far(n), far(n) + 100, 60.0)));
    notes.push(note(2, 0, 900_000, 60.0));
    live.replace(plan.clone(), &make).unwrap();
    // One edit more on its way: the newest is the one that stays.
    plan.score.parts[0].notes.push(note(3, 0, 900_000, 60.0));
    live.replace(plan.clone(), &make).unwrap();
    live.replace(plan, &make).unwrap();
    let mut started = Vec::new();
    let mut calls = 0;
    while live.is_replacing() {
        started.extend(heard(&play(&mut live, 128, 128)[0]).into_iter().map(|at| calls * 128 + at));
        calls += 1;
        assert!(calls < 1_000);
    }
    assert!(calls > 10, "{calls}");
    assert_eq!(started.len(), 2, "each new note starts once: {started:?}");
    live.seek(1_500_000);
    let mut renderer_like = 0;
    renderer_like += heard(&play(&mut live, 1_000, 128)[0]).len();
    assert!(renderer_like > 50);
}
