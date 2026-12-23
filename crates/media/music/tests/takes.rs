//! Recordings in a score: each sample of a take is one of its sound, at its place, also while it is edited.

mod common;

use std::sync::Arc;

use common::{RATE, make, note, part, score};
use kition_media_music::mixer::{Curve, Graph, Insert, Key, Lane, Strip};
use kition_media_music::synth::{Sound, create_instrument};
use kition_media_music::{Export, Live, Part, Plan, Renderer, Score, ScoreError, Sounds, Take};

/// Numbers that look random, below a half and never 0.
fn noise(seed: u64, frames: usize) -> Arc<Sound> {
    let mut chance = seed;
    let mut side = || {
        let next = |_| {
            chance = chance.wrapping_mul(0x5851_F42D_4C95_7F2D).wrapping_add(0x1405_7B7E_F767_814F);
            ((chance >> 40) as f32 + 1.0) / (1u32 << 25) as f32
        };
        (0..frames).map(next).collect()
    };
    Arc::new(Sound { left: side(), right: side(), ..Sound::default() })
}

/// A tone at half level, another one on each side.
fn tone(hertz: f32, frames: usize) -> Arc<Sound> {
    let side =
        |hertz: f32| (0..frames).map(|n| (0.5 * (std::f64::consts::TAU * f64::from(hertz) * n as f64 / f64::from(RATE)).sin()) as f32).collect();
    Arc::new(Sound { left: side(hertz), right: side(hertz * 1.5), ..Sound::default() })
}

fn take(key: u64, sound: u64, start: u64, end: u64, from: i64) -> Take {
    Take { key, sound, start, end, from }
}

/// A part with recordings only.
fn recorded(strip: usize, takes: Vec<Take>) -> Part {
    Part { strip, takes, ..Part::default() }
}

/// Parts on strips that change nothing.
fn plain(parts: Vec<Part>) -> Score {
    let strips = vec![Strip::default(); parts.iter().map(|part| part.strip).max().unwrap_or(0) + 1];
    Score { sample_rate: RATE, length: 20_000, parts, mix: Graph { strips, master: 0 } }
}

fn plan(score: &Score) -> Plan {
    Plan { score: score.clone(), keys: (0..score.mix.strips.len() as u64).map(|at| 100 + at).collect(), clicks: Vec::new() }
}

fn start(score: &Score, sounds: &Sounds) -> Live {
    let mut live = Live::new();
    sounds.iter().for_each(|(key, sound)| live.set_sound(*key, Some(sound.clone())));
    live.replace(plan(score), &make).unwrap();
    live.play(true);
    live
}

fn play(live: &mut Live, frames: usize, cut: usize) -> [Vec<f32>; 2] {
    let (mut left, mut right) = (vec![9.0; frames], vec![9.0; frames]);
    for (left, right) in left.chunks_mut(cut).zip(right.chunks_mut(cut)) {
        live.process(left, right);
    }
    [left, right]
}

fn render(score: &Score, sounds: &Sounds, from: u64, frames: usize, cut: usize) -> [Vec<f32>; 2] {
    let mut renderer = Renderer::with_sounds(score, &make, sounds).unwrap();
    if from > 0 {
        renderer.seek(from);
    }
    common::play(&mut renderer, frames, cut)
}

/// The largest step from one sample to the next.
fn step(sound: &[f32]) -> f32 {
    sound.windows(2).fold(0.0, |most, pair| most.max((pair[1] - pair[0]).abs()))
}

#[test]
fn a_take_is_its_sound_sample_for_sample() {
    let sound = noise(1, 3_000);
    let sounds = Sounds::from([(7, sound.clone())]);
    // What each sample of the music is by hand: from the sound's 30th on; from before its start to after its end.
    let takes = vec![take(1, 7, 100, 1_100, 30), take(2, 7, 2_000, 6_000, -50), take(3, 8, 6_500, 7_000, 0)];
    let expected = |at: usize, side: &[f32]| match at {
        100..1_100 => side[at - 100 + 30],
        2_050..5_050 => side[at - 2_050],
        _ => 0.0,
    };
    let score = plain(vec![recorded(1, takes)]);
    let [left, right] = render(&score, &sounds, 0, 8_000, 300);
    for at in 0..8_000 {
        assert_eq!([left[at], right[at]], [expected(at, &sound.left), expected(at, &sound.right)], "{at}");
    }
    // An export of the whole of a sound is the sound.
    let whole = Score { length: 0, ..plain(vec![recorded(1, vec![take(1, 7, 0, 3_000, 0)])]) };
    let mut export = Export::with_sounds(&whole, &make, &sounds).unwrap();
    let (mut left, mut right) = (vec![0.0; 9_000], vec![0.0; 9_000]);
    assert_eq!(export.next(&mut left, &mut right), 3_000);
    assert!(left[..3_000] == sound.left && right[..3_000] == sound.right);
    assert_eq!(Export::new(&whole, &make).unwrap().next(&mut left, &mut right), 0, "without its sound it is silent");
}

#[test]
fn takes_add_up_beside_notes_and_follow_the_parts_gain() {
    let sounds = Sounds::from([(1, noise(1, 9_000)), (2, noise(2, 9_000))]);
    let key = |at, value| Key { at, value, curve: Curve::Line };
    let both = Part {
        takes: vec![take(2, 2, 1_000, 5_000, 0), take(1, 1, 0, 4_000, 100)],
        gain: Some(Lane { value: 1.0, keys: vec![key(2_000, 1.0), key(4_000, 0.0)] }),
        ..part(1, "pulse", vec![note(1, 500, 3_000, 60.0)])
    };
    let [left, _] = render(&plain(vec![both.clone()]), &sounds, 0, 6_000, 128);
    for (at, sample) in left.iter().enumerate() {
        let first = if at < 4_000 { sounds[&1].left[at + 100] } else { 0.0 };
        let second = if (1_000..5_000).contains(&at) { sounds[&2].left[at - 1_000] } else { 0.0 };
        let pulse = [(500, 0.8), (3_000, -1.0)].iter().find(|(pulse, _)| *pulse == at).map_or(0.0, |(_, level)| *level);
        let gain = 1.0 - (at.clamp(2_000, 4_000) - 2_000) as f32 / 2_000.0;
        assert!((sample - (first + second + pulse) * gain).abs() < 1e-5, "{at}: {sample}");
    }
    let mut turned = both.clone();
    turned.takes.reverse();
    assert!(render(&plain(vec![turned]), &sounds, 0, 6_000, 128)[0] == left, "in another order");
}

/// The score that uses every part of the mix, with recordings under its notes, one part of takes only and a
/// sampler.
fn full() -> (Score, Sounds) {
    let mut score = score();
    score.parts[0].takes = vec![take(1, 1, 3, 9_000, 77), take(2, 1, 9_000, 22_222, 5), take(3, 2, 4_001, 12_345, -99)];
    score.parts[0].gain =
        Some(Lane { value: 1.0, keys: vec![Key { at: 500, value: 0.2, curve: Curve::Line }, Key { at: 15_000, value: 1.0, curve: Curve::Line }] });
    score.mix.strips.extend(vec![
        Strip { inserts: vec![Insert { effect: "limiter".into(), enabled: true, mix: Lane::fixed(1.0), ..Insert::default() }], ..Strip::default() },
        Strip::default(),
    ]);
    score.parts.push(recorded(4, vec![take(1, 2, 0, 30_000, 0)]));
    let notes = (0..9).map(|n| note(n, n * 2_500 + 11, n * 2_500 + 3_000, 55.0 + n as f32 * 2.0)).collect();
    score.parts.push(Part { sound: Some(3), ..part(5, "sampler", notes) });
    (score, Sounds::from([(1, noise(1, 20_000)), (2, noise(2, 11_000)), (3, tone(261.6, 9_000))]))
}

fn with_sampler(id: &str, rate: f32) -> Option<Box<dyn kition_media_music::synth::Instrument>> {
    make(id, rate).or_else(|| create_instrument(id, rate))
}

#[test]
fn recordings_are_the_same_however_they_are_asked_for() {
    let (score, sounds) = full();
    let rendered = |from: u64, cut: usize| {
        let mut renderer = Renderer::with_sounds(&score, &with_sampler, &sounds).unwrap();
        renderer.seek(from);
        common::play(&mut renderer, 25_000, cut)
    };
    let lived = |from: u64, cut: usize| {
        let mut live = Live::new();
        live.replace(plan(&score), &with_sampler).unwrap();
        // Before anything is heard it does not matter when a sound comes.
        sounds.iter().for_each(|(key, sound)| live.set_sound(*key, Some(sound.clone())));
        live.seek(from);
        live.play(true);
        play(&mut live, 25_000, cut)
    };
    for from in [0, 5_000, 9_001, 12_321] {
        let whole = rendered(from, 25_000);
        assert!(whole[0].iter().any(|sample| sample.abs() > 0.1));
        for cut in [1, 63, 64, 65, 128, 1_000] {
            assert!(rendered(from, cut) == whole, "from {from} in pieces of {cut}");
            assert!(lived(from, cut) == whole, "played from {from} in pieces of {cut}");
        }
    }
    // Recordings have no memory: from the middle they are what they are from the start.
    let only = plain(vec![recorded(1, score.parts[0].takes.clone())]);
    let whole = render(&only, &sounds, 0, 25_000, 128);
    for from in [1usize, 4_000, 4_001, 8_999, 9_000, 20_000] {
        let [left, right] = render(&only, &sounds, from as u64, 25_000 - from, 128);
        assert!(left == whole[0][from..] && right == whole[1][from..], "from {from}");
    }
}

/// While it plays: a take cut in two, moved with its sound or put in place of itself is the take it was.
#[test]
fn an_edit_that_changes_no_sample_changes_nothing() {
    let sounds = Sounds::from([(1, noise(1, 20_000))]);
    let of = |takes: Vec<Take>| plain(vec![recorded(1, takes)]);
    let whole = render(&of(vec![take(1, 1, 100, 15_000, 10)]), &sounds, 0, 20_000, 128);
    for at in [6_000, 6_016, 6_100] {
        let edits = [
            ("itself", vec![take(1, 1, 100, 15_000, 10)]),
            ("cut in two before", vec![take(1, 1, 100, 5_000, 10), take(2, 1, 5_000, 15_000, 4_910)]),
            ("cut in two here", vec![take(1, 1, 100, 6_016, 10), take(2, 1, 6_016, 15_000, 5_926)]),
            ("cut in two after", vec![take(1, 1, 100, 9_000, 10), take(2, 1, 9_000, 15_000, 8_910)]),
            ("cut off on the left", vec![take(1, 1, 3_000, 15_000, 2_910)]),
        ];
        for (name, takes) in edits {
            let mut live = start(&of(vec![take(1, 1, 100, 15_000, 10)]), &sounds);
            let mut sound = play(&mut live, at, 128);
            live.replace(plan(&of(takes)), &make).unwrap();
            for (side, after) in sound.iter_mut().zip(play(&mut live, 20_000 - at, 128)) {
                side.extend(after);
            }
            assert!(sound == whole, "{name} at {at}");
        }
    }
}

/// Every edit in the middle of a tone: no step is larger than the tone's own, and half a thousand samples on
/// it is what a renderer of the edited score gives.
#[test]
fn an_edit_of_a_take_makes_no_click() {
    let sounds = Sounds::from([(1, tone(150.0, 48_000)), (2, tone(100.0, 48_000))]);
    let of = |takes: Vec<Take>| plain(vec![recorded(1, takes)]);
    let before = of(vec![take(1, 1, 0, 40_000, 0)]);
    let own = step(&sounds[&1].right);
    for (name, takes) in [
        ("none", vec![]),
        ("moved", vec![take(1, 1, 777, 40_000, 0)]),
        ("another sound", vec![take(1, 2, 0, 40_000, 0)]),
        ("one more", vec![take(1, 1, 0, 40_000, 0), take(2, 2, 0, 40_000, 5_000)]),
        ("over already", vec![take(1, 1, 0, 9_000, 0)]),
    ] {
        let after = of(takes);
        let mut live = start(&before, &sounds);
        let mut sound = play(&mut live, 10_000, 128);
        live.replace(plan(&after), &make).unwrap();
        for (side, after) in sound.iter_mut().zip(play(&mut live, 10_000, 128)) {
            side.extend(after);
        }
        let expected = render(&after, &sounds, 0, 20_000, 128);
        for (side, expected) in sound.iter().zip(&expected) {
            let (most, theirs) = (step(side), step(expected).max(own));
            assert!(most < 1.2 * theirs, "{name}: a step of {most}, and its own are {theirs}");
            assert!(side[..10_000] != expected[..10_000] || name == "one more" || name == "over already");
            assert!(side[10_512..] == expected[10_512..], "{name}");
        }
    }
}

#[test]
fn a_sound_that_comes_or_goes_while_it_plays_makes_no_click() {
    let (first, second) = (tone(150.0, 48_000), tone(100.0, 48_000));
    let score = plain(vec![recorded(1, vec![take(1, 5, 0, 40_000, 0)])]);
    let own = step(&first.right);
    let mut live = start(&score, &Sounds::new());
    let mut sound = play(&mut live, 5_000, 128);
    assert!(sound[0].iter().all(|sample| *sample == 0.0), "a sound that is not there is silence");
    let mut changes = |to: Option<Arc<Sound>>, frames: usize| {
        live.set_sound(5, to);
        for (side, after) in sound.iter_mut().zip(play(&mut live, frames, 100)) {
            side.extend(after);
        }
    };
    changes(Some(first.clone()), 5_000);
    changes(Some(second.clone()), 5_000);
    // Again before the change is over.
    changes(Some(first.clone()), 200);
    changes(None, 100);
    changes(Some(second.clone()), 4_700);
    changes(None, 5_000);
    for (side, [first, second]) in sound.iter().zip([[&first.left, &second.left], [&first.right, &second.right]]) {
        assert!(side[5_512..10_000] == first[5_512..10_000] && side[10_512..15_000] == second[10_512..15_000]);
        assert!(side[15_812..20_000] == second[15_812..20_000] && side[20_512..].iter().all(|sample| *sample == 0.0));
        assert!(step(side) < 1.2 * own, "a step of {}, and its own are {own}", step(side));
    }
}

/// A sampler's sound comes for its next note, and a plan may give it another one.
#[test]
fn a_sampler_plays_the_sound_of_its_part() {
    let sounds = Sounds::from([(1, noise(1, 900)), (2, noise(2, 900))]);
    let of = |sound: Option<u64>| {
        let notes =
            (0..4).map(|n| note(n, n * 1_000, n * 1_000 + 500, 60.0)).map(|note| kition_media_music::PartNote { velocity: 1.0, ..note }).collect();
        plain(vec![Part { sound, ..part(1, "sampler", notes) }])
    };
    let mut live = Live::new();
    live.set_sound(1, Some(sounds[&1].clone()));
    live.replace(plan(&of(Some(1))), &with_sampler).unwrap();
    live.play(true);
    assert!(play(&mut live, 1_000, 128)[0][..900] == sounds[&1].left);
    live.replace(plan(&of(Some(2))), &with_sampler).unwrap();
    assert!(play(&mut live, 1_000, 128)[0].iter().all(|sample| *sample == 0.0), "it is not there yet");
    live.set_sound(2, Some(sounds[&2].clone()));
    assert!(play(&mut live, 1_000, 128)[0][..900] == sounds[&2].left);
    live.replace(plan(&of(None)), &with_sampler).unwrap();
    assert!(play(&mut live, 1_000, 128)[0].iter().all(|sample| *sample == 0.0));
}

/// A sound that plays to its end can be minutes long: a stop silences it, however it was started and also
/// when the music stands already, and so does going elsewhere. A loop does not.
#[test]
fn a_stop_ends_one_shots() {
    let sound = tone(200.0, 200_000);
    let (own, soon) = (step(&sound.right), RATE as usize / 20);
    let ready = |params: &[(&str, f32)]| {
        let hit = kition_media_music::PartNote { velocity: 1.0, ..note(1, 0, 500, 60.0) };
        let params = params.iter().map(|(id, value)| ((*id).to_owned(), Lane::fixed(*value))).collect();
        let mut live = Live::new();
        live.set_sound(1, Some(sound.clone()));
        live.replace(plan(&plain(vec![Part { sound: Some(1), params, ..part(1, "sampler", vec![hit]) }])), &with_sampler).unwrap();
        play(&mut live, 64, 64);
        live
    };
    let silent = |sound: &[Vec<f32>; 2]| sound.iter().flatten().all(|sample| *sample == 0.0);
    let loud = |sound: &[f32]| sound.iter().any(|sample| sample.abs() > 0.25);
    // What comes after `before` fades, not longer than `within`, and does not break off.
    let ends = |live: &mut Live, before: [Vec<f32>; 2], within: usize, cut: usize| {
        let after = play(live, within, cut);
        assert!(loud(&after[0][..within / 3]), "it does not break off");
        assert!(silent(&play(live, 20_000, cut)), "nothing is left of it");
        for (mut side, after) in before.into_iter().zip(after) {
            side.extend(after);
            side.push(0.0);
            assert!(step(&side) < 1.2 * own, "a step of {}, and its own are {own}", step(&side));
        }
    };
    for (release, within) in [(200.0, soon), (8_000.0, soon), (20.0, 960)] {
        for cut in [64, 128, 1_000] {
            let mut live = ready(&[("release", release)]);
            live.play(true);
            let before = play(&mut live, 10_000, cut);
            assert!(before[0] == sound.left[..10_000], "long after its note has ended");
            live.play(false);
            ends(&mut live, before, within, cut);
        }
    }
    // By hand while the music stands, the key let go of or still down.
    for held in [false, true] {
        let mut live = ready(&[]);
        for _ in 0..2 {
            live.note_on(1, 5, 60.0, 1.0);
            let mut before = play(&mut live, 1_000, 128);
            if !held {
                live.note_off(1, 5);
            }
            let more = play(&mut live, 60_000, 128);
            before.iter_mut().zip(more).for_each(|(before, more)| before.extend(more));
            assert!(before[0] == sound.left[..61_000]);
            live.play(false);
            ends(&mut live, before, soon, 128);
        }
    }
    for playing in [false, true] {
        let mut live = ready(&[]);
        live.play(playing);
        live.note_on(1, 5, 60.0, 0.5);
        play(&mut live, 5_000, 128);
        live.seek(9_000);
        play(&mut live, soon, 128);
        assert!(silent(&play(&mut live, 20_000, 128)), "elsewhere there is nothing of it");
    }
    let mut live = ready(&[]);
    live.set_loop(Some((2_000, 8_000)));
    live.play(true);
    assert!(play(&mut live, 60_000, 128)[0] == sound.left[..60_000], "a loop leaves it alone");
    // A key that is held down on any other note goes on, as it does on every instrument.
    let mut live = ready(&[("oneShot", 0.0)]);
    live.note_on(1, 5, 60.0, 1.0);
    let before = play(&mut live, 1_000, 128);
    live.play(false);
    let after = play(&mut live, 9_000, 128);
    assert!([&before[0][..], &after[0]].concat() == sound.left[..10_000]);
}

/// A strip that an edit brings while the music plays is where the music is, its notes and its takes; one
/// that comes while the music stands is silent.
#[test]
fn a_new_strip_comes_in_where_the_music_is() {
    let sounds = Sounds::from([(1, noise(1, 20_000))]);
    let before = plain(vec![recorded(1, vec![])]);
    let after = plain(vec![
        recorded(1, vec![]),
        recorded(2, vec![take(1, 1, 0, 9_000, 0)]),
        part(3, "pulse", vec![note(1, 10, 500, 60.0), note(2, 9_500, 9_600, 60.0)]),
    ]);
    let mut live = start(&before, &sounds);
    play(&mut live, 5_000, 128);
    live.replace(plan(&after), &make).unwrap();
    let [left, _] = play(&mut live, 5_000, 128);
    assert!(left[512..4_000] == sounds[&1].left[5_512..9_000], "the take from where the music is");
    let pulses: Vec<usize> = (4_000..5_000).filter(|at| left[*at] != 0.0).collect();
    assert_eq!(pulses, [4_500, 4_600], "the notes at their samples");
    let mut live = start(&before, &sounds);
    play(&mut live, 5_000, 128);
    live.play(false);
    play(&mut live, 1_000, 128);
    live.replace(plan(&after), &make).unwrap();
    assert!(play(&mut live, 20_000, 128)[0].iter().all(|sample| *sample == 0.0), "nothing sounds while the music stands");
}

#[test]
fn a_loop_and_a_stop_make_no_click_in_a_take() {
    let sounds = Sounds::from([(1, tone(150.0, 48_000)), (2, noise(2, 3_000))]);
    let score = plain(vec![recorded(1, vec![take(1, 1, 0, 40_000, 0)])]);
    let own = step(&sounds[&1].right);
    let whole = |cut: usize| {
        let mut live = start(&score, &sounds);
        live.set_loop(Some((3_333, 7_001)));
        let mut sound = play(&mut live, 20_000, cut);
        live.play(false);
        let ended = play(&mut live, 2_000, cut);
        live.play(true);
        for (side, more) in sound.iter_mut().zip(ended) {
            assert!(more[200..].iter().all(|sample| *sample == 0.0), "it stops");
            side.extend(more);
        }
        sound
    };
    let sound = whole(20_000);
    for side in &sound {
        assert!(step(side) < 1.5 * own, "a step of {}, and its own are {own}", step(side));
    }
    assert!(sound[0][..7_001] == sounds[&1].left[..7_001] && sound[0][7_001 + 128..10_669] == sounds[&1].left[3_333 + 128..7_001]);
    for cut in [1, 64, 127, 1_000] {
        assert!(whole(cut) == sound, "in pieces of {cut}");
    }
    // One that starts and ends with the loop is whole each time round, to the sample.
    let score = plain(vec![recorded(1, vec![take(1, 2, 1_000, 4_000, 0)])]);
    let mut live = start(&score, &sounds);
    live.set_loop(Some((1_000, 4_000)));
    let [left, _] = play(&mut live, 10_000, 128);
    for round in 0..3 {
        assert!(left[1_000 + round * 3_000..4_000 + round * 3_000] == sounds[&2].left, "round {round}");
    }
}

/// Nothing plays it any more, and the next call gives its memory back.
#[test]
fn a_sound_that_is_forgotten_is_let_go_of() {
    let sound = noise(1, 9_000);
    let (first, second) = (Arc::downgrade(&sound), noise(2, 5_000));
    let score = plain(vec![recorded(1, vec![take(1, 1, 0, 40_000, 0)]), Part { sound: Some(1), ..part(2, "sampler", vec![note(1, 0, 90, 60.0)]) }]);
    let mut live = Live::new();
    live.set_sound(1, Some(sound));
    live.replace(plan(&score), &with_sampler).unwrap();
    live.play(true);
    play(&mut live, 2_000, 128);
    assert_eq!(live.sound_frames(), 9_000);
    live.set_sound(1, Some(second));
    assert_eq!(live.sound_frames(), 14_000, "it still fades");
    play(&mut live, 2_000, 128);
    assert!(first.upgrade().is_some(), "not where sound is computed");
    assert_eq!(live.sound_frames(), 5_000);
    assert!(first.upgrade().is_none());
    live.set_sound(1, None);
    play(&mut live, 2_000, 128);
    assert_eq!(live.sound_frames(), 0);
}

#[test]
fn a_part_with_recordings_that_cannot_be_played_says_why() {
    let refused = |part: Part| Renderer::new(&plain(vec![part]), &make).err();
    assert_eq!(refused(recorded(1, vec![take(1, 9, 5, 6, i64::MIN), take(2, 9, 0, u64::MAX, i64::MAX)])), None);
    for end in [0, 5] {
        assert_eq!(refused(recorded(1, vec![take(1, 9, 0, 1, 0), take(77, 9, 5, end, 0)])), Some(ScoreError::BadTake { part: 0, key: 77 }));
    }
    let set = Part { params: vec![("level".into(), Lane::fixed(1.0))], ..recorded(1, vec![]) };
    assert_eq!(refused(set), Some(ScoreError::UnknownParam { instrument: String::new(), param: "level".into() }));
}

/// A sound that is 0.5 everywhere is 0.5 across a seam, wherever its takes start and end: neither twice as
/// loud nor gone for a moment.
#[test]
fn a_loop_keeps_the_level_at_its_seam() {
    let sounds = Sounds::from([(1, Arc::new(Sound { left: vec![0.5; 50_000], right: vec![-0.5; 50_000], ..Sound::default() }))]);
    // One whose sound has nothing after the loop's end.
    let short = Sounds::from([(1, Arc::new(Sound { left: vec![0.5; 5_000], right: vec![-0.5; 5_000], ..Sound::default() }))]);
    let whole = |start: u64, end: u64| vec![take(1, 1, start, end, start as i64)];
    for (name, takes, sounds, around) in [
        ("in the middle", whole(0, 40_000), &sounds, (1_000, 5_000)),
        ("it starts there", whole(1_000, 40_000), &sounds, (1_000, 5_000)),
        ("it ends there", whole(0, 5_000), &sounds, (1_000, 5_000)),
        ("it ends there, and its sound too", whole(0, 5_000), &short, (1_000, 5_000)),
        ("it ends right after", whole(0, 5_003), &sounds, (1_000, 5_000)),
        ("it starts and ends there", whole(1_000, 5_000), &sounds, (1_000, 5_000)),
        ("one of two starts there", [whole(0, 3_000), whole(3_000, 40_000)].concat(), &sounds, (3_000, 5_000)),
        ("one of two ends there", [whole(0, 3_000), whole(3_000, 5_000)].concat(), &sounds, (1_000, 5_000)),
        ("shorter than its fade", whole(0, 40_000), &sounds, (1_000, 1_100)),
        ("much shorter, and it starts there", whole(1_000, 40_000), &sounds, (1_000, 1_050)),
        ("much shorter, and it ends there", whole(0, 1_050), &sounds, (1_000, 1_050)),
    ] {
        for cut in [1, 64, 1_000] {
            let mut live = start(&plain(vec![recorded(1, takes.clone())]), sounds);
            live.seek(around.0);
            live.set_loop(Some(around));
            let first = play(&mut live, 20_000, cut);
            for (side, level) in first.iter().zip([0.5, -0.5]) {
                let far =
                    side.iter().enumerate().skip(128).map(|(at, sample)| (at, (sample - level).abs())).max_by(|a, b| a.1.total_cmp(&b.1)).unwrap();
                assert!(far.1 < 1e-3, "{name}, in pieces of {cut}: {} off at {}", far.1, far.0);
            }
        }
    }
}

/// What an edit takes from the player is given back without another edit: the plan before it, a strip it took
/// out, and the instrument another one is in the place of.
#[test]
fn a_sound_an_edit_took_out_is_let_go_of() {
    let sampler = |instrument: &str| Part { sound: Some(1), ..part(2, instrument, vec![note(1, 0, 9_000, 60.0)]) };
    let before = plain(vec![recorded(1, vec![take(1, 1, 0, 40_000, 0)]), sampler("sampler")]);
    let without = |parts: Vec<Part>, strips: usize| {
        let mut score = plain(parts);
        score.mix.strips.resize(strips, Strip::default());
        score
    };
    for (name, after) in [
        ("the takes", without(vec![], 3)),
        ("a strip", without(vec![], 2)),
        ("both strips", without(vec![], 1)),
        ("another instrument", without(vec![Part { sound: None, ..sampler("hum") }], 3)),
    ] {
        for playing in [true, false] {
            let sound = noise(1, 9_000);
            let held = Arc::downgrade(&sound);
            let mut live = Live::new();
            live.set_sound(1, Some(sound));
            live.replace(plan(&before), &with_sampler).unwrap();
            live.play(true);
            play(&mut live, 2_000, 128);
            live.play(playing);
            live.replace(plan(&after), &with_sampler).unwrap();
            play(&mut live, 2_000, 128);
            live.set_sound(1, None);
            play(&mut live, 2_000, 128);
            assert_eq!(live.sound_frames(), 0, "{name}");
            assert!(held.upgrade().is_none(), "{name}");
            // What was taken out is not missed.
            play(&mut live, 2_000, 128);
            live.replace(plan(&before), &with_sampler).unwrap();
            play(&mut live, 2_000, 128);
        }
    }
}

/// A note that is held where an edit comes in starts with what the edit says of its sampler, as it does in a
/// renderer that starts there: whether it is a one shot, and where in its sound it begins.
#[test]
fn an_edit_sets_an_instrument_before_its_notes_start() {
    let sounds = Sounds::from([(1, tone(200.0, 200_000))]);
    let of = |params: &[(&str, f32)], notes: Vec<kition_media_music::PartNote>| {
        let params = params.iter().map(|(id, value)| ((*id).to_owned(), Lane::fixed(*value))).collect();
        plain(vec![Part { sound: Some(1), params, ..part(1, "sampler", notes) }])
    };
    for at in [4_800u64, 4_837] {
        for params in [vec![("oneShot", 0.0), ("release", 5.0)], vec![("start", 700.0)], vec![("oneShot", 0.0), ("start", 123.0), ("release", 5.0)]] {
            let after = of(&params, vec![note(1, 0, 9_600, 60.0)]);
            let mut live = Live::new();
            sounds.iter().for_each(|(key, sound)| live.set_sound(*key, Some(sound.clone())));
            live.replace(plan(&of(&[], vec![])), &with_sampler).unwrap();
            live.play(true);
            play(&mut live, at as usize, 128);
            live.replace(plan(&after), &with_sampler).unwrap();
            let sound = play(&mut live, 20_000, 128);
            let mut renderer = Renderer::with_sounds(&after, &with_sampler, &sounds).unwrap();
            renderer.seek(at);
            assert!(sound == common::play(&mut renderer, 20_000, 128), "{params:?} at {at}");
            assert!(sound[0][..4_000].iter().any(|sample| sample.abs() > 0.1));
        }
    }
}

/// A one shot that is silent for a while and sounds again is in an export whole, also when that is heard late
/// through an echo. One that nobody hears is not waited for.
#[test]
fn an_export_waits_for_a_one_shot_that_is_silent_for_a_while() {
    let second = RATE as usize;
    // Something at the start, and something else after a silence of two and a half seconds.
    let mut gap = Sound { left: vec![0.0; 3 * second], right: vec![0.0; 3 * second], ..Sound::default() };
    for side in [&mut gap.left, &mut gap.right] {
        side[..1_000].fill(0.25);
        side[3 * second - 1_000..].fill(-0.25);
    }
    let gap = Arc::new(gap);
    let sounds = Sounds::from([(1, gap.clone())]);
    let hit = kition_media_music::PartNote { velocity: 1.0, ..note(1, 0, 500, 60.0) };
    let score = Score { length: 24_000, ..plain(vec![Part { sound: Some(1), ..part(1, "sampler", vec![hit]) }]) };
    let whole = |score: &Score, sounds: &Sounds, cut: usize| {
        let mut export = Export::with_sounds(score, &with_sampler, sounds).unwrap();
        let (mut left, mut right) = (vec![0.0; cut], vec![0.0; cut]);
        let mut out = Vec::new();
        loop {
            let count = export.next(&mut left, &mut right);
            out.extend_from_slice(&left[..count]);
            if count < cut {
                return (out, export.is_cut());
            }
        }
    };
    for cut in [64, 977, 100_000] {
        let (left, over) = whole(&score, &sounds, cut);
        assert!(left == gap.left && !over, "{} samples in pieces of {cut}", left.len());
    }
    let set = |id: &str, value| (id.to_owned(), Lane::fixed(value));
    let params = vec![set("time", 2_000.0), set("feedback", 0.0), set("mix", 100.0)];
    let mut late = score.clone();
    late.mix.strips[1].inserts.push(Insert { effect: "delay".into(), params, enabled: true, mix: Lane::fixed(1.0) });
    let (left, _) = whole(&late, &sounds, 977);
    assert!((5 * second - 2..=5 * second + 2).contains(&left.len()), "{}", left.len());
    // It says so when it ends before the sound does.
    let long = Sounds::from([(1, Arc::new(Sound { left: vec![0.0; 40 * second], right: vec![0.0; 40 * second], ..Sound::default() }))]);
    assert_eq!(whole(&score, &long, 977), (vec![0.0; 24_000], true));
    let mut muted = score.clone();
    muted.mix.strips[1].muted = Lane::fixed(1.0);
    assert_eq!(whole(&muted, &long, 977), (vec![0.0; 24_000], false));
}
