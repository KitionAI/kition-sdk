//! What a block of sound may cost where it is played: no memory, and little time.
#![allow(unsafe_code)] // An allocator that counts is an unsafe trait's.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::sync::Arc;
use std::time::{Duration, Instant};

use kition_media_audio_dsp::effects;
use kition_media_music::mixer::{Graph, GraphError, Insert, Lane, MAX_MEMORY, MAX_STRIPS, Mixer, Send, Source, Strip};
use kition_media_music::{Click, Live, MAX_HELD, Part, PartNote, Plan, PlanError, Score, ScoreError, Take, synth::Sound, synth::create_instrument};
use kition_media_music_worklet::{music_sound_begin, music_sound_end, music_sound_input, music_sound_write, music_strips};

thread_local!(static TAKEN: Cell<u64> = const { Cell::new(0) });
// The bytes that were cleared or copied for it.
thread_local!(static TOUCHED: Cell<usize> = const { Cell::new(0) });

// The bytes this thread has now, and the most it has had.
thread_local!(static HELD: Cell<[i64; 2]> = const { Cell::new([0; 2]) });

/// The system's allocator, counting what this thread asks of it.
struct Counting;

fn count(more: usize, less: usize) {
    let _ = TAKEN.try_with(|taken| taken.set(taken.get() + 1));
    let _ = HELD.try_with(|held| {
        let now = held.get()[0] + more as i64 - less as i64;
        held.set([now, held.get()[1].max(now)]);
    });
}

// SAFETY: every call goes to the system's allocator as it came.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count(layout.size(), 0);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        count(0, layout.size());
        unsafe { System.dealloc(at, layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count(layout.size(), 0);
        let _ = TOUCHED.try_with(|touched| touched.set(touched.get() + layout.size()));
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, at: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        count(size, layout.size());
        let _ = TOUCHED.try_with(|touched| touched.set(touched.get() + layout.size()));
        unsafe { System.realloc(at, layout, size) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// A song of `count` notes on eight strips, in no order, with a room, echoes and a limiter.
fn plan(count: u64) -> Plan {
    let insert = |id: &str| Insert { effect: id.into(), params: Vec::new(), enabled: true, mix: Lane::fixed(1.0) };
    let mut strips =
        vec![Strip { inserts: vec![insert("limiter")], ..Strip::default() }, Strip { inserts: vec![insert("reverb")], ..Strip::default() }];
    let mut parts = Vec::new();
    for at in 0..8u64 {
        let send = Send { to: 1, level_db: Lane::fixed(-12.0), pre_fader: false };
        let inserts = if at % 3 == 0 { vec![insert("delay")] } else { Vec::new() };
        strips.push(Strip { inserts, sends: vec![send], volume_db: Lane::fixed(-9.0), ..Strip::default() });
        let notes = (at..count).step_by(8).map(|n| {
            let start = n.wrapping_mul(0x9E37_79B9_7F4A_7C15) % 60_000_000;
            PartNote { key: n, start, end: start + 6_000, pitch: 36.0 + (n % 48) as f32, velocity: 0.7 }
        });
        let instrument = ["drums", "bass", "subtractive", "electricPiano"][at as usize % 4];
        parts.push(Part { strip: at as usize + 2, instrument: instrument.into(), notes: notes.collect(), ..Part::default() });
    }
    let score = Score { sample_rate: 48_000, length: 60_000_000, parts, mix: Graph { strips, master: 0 } };
    let clicks = (0..2_500).map(|n| Click { at: n * 24_000, strong: n % 4 == 0 }).collect();
    Plan { score, keys: (0..10).collect(), clicks }
}

/// One block, and whether it took or gave back memory.
fn block(live: &mut Live) -> Duration {
    let (mut left, mut right) = ([0.0; 128], [0.0; 128]);
    let (taken, from) = (TAKEN.get(), Instant::now());
    live.process(&mut left, &mut right);
    let took = from.elapsed();
    assert_eq!(TAKEN.get(), taken, "a block takes no memory and gives none back");
    took
}

#[test]
fn a_block_takes_no_memory() {
    let mut live = Live::new();
    block(&mut live);
    live.play(true);
    live.set_metronome(0.5);
    let whole = plan(40_000);
    let mut edited = whole.clone();
    // One strip less, an effect less, one more, another instrument, other notes.
    edited.keys.remove(4);
    edited.score.mix.strips.remove(4);
    edited.score.parts.remove(2);
    edited.score.parts.iter_mut().filter(|part| part.strip > 4).for_each(|part| part.strip -= 1);
    edited.score.mix.strips[2].inserts.clear();
    edited.score.mix.strips[3].inserts.push(Insert { effect: "limiter".into(), enabled: true, ..Insert::default() });
    edited.score.parts[1].instrument = "electricPiano".into();
    edited.score.parts[0].notes.truncate(20);
    let mut other = edited.clone();
    other.score.sample_rate = 44_100;
    for (turn, plan) in [&whole, &edited, &whole, &whole, &edited, &other, &whole].into_iter().enumerate() {
        live.replace(plan.clone(), &create_instrument).unwrap();
        block(&mut live);
        live.replace(plan.clone(), &create_instrument).unwrap();
        for at in 0..300 {
            block(&mut live);
            if at % 50 == 0 {
                live.note_on(3, at, 60.0, 0.7);
                live.play(at % 100 == 0);
                live.set_loop((at % 150 == 0).then_some((10_000, 12_345)));
            }
        }
        assert!(!live.is_replacing());
        live.seek(turn as u64 * 1_000);
    }
}

/// Sounds come, change and go under a sampler and takes, with loops, stops and edits between them.
#[test]
fn a_block_takes_no_memory_when_sounds_come_and_go() {
    let sound = |level: f32| Some(Arc::new(Sound { left: vec![level; 40_000], right: vec![-level; 40_000], ..Sound::default() }));
    let mut whole = plan(4_000);
    let takes =
        |sound: u64| (0..200).map(move |n| Take { key: n, sound, start: n * 300, end: n * 300 + 1_000, from: 7 * n as i64 - 90 }).collect::<Vec<_>>();
    let notes = (0..400).map(|n| PartNote { key: n, start: n * 100, end: n * 100 + 5_000, pitch: 40.0 + (n % 40) as f32, velocity: 0.7 });
    whole.score.parts[0] =
        Part { strip: 2, instrument: "sampler".into(), notes: notes.collect(), sound: Some(1), takes: takes(2), ..Part::default() };
    whole.score.parts[1] = Part { strip: 3, takes: takes(1), ..Part::default() };
    let mut edited = whole.clone();
    edited.score.parts[0].sound = Some(2);
    edited.score.parts[1].takes.iter_mut().for_each(|take| (take.sound, take.from) = (2, take.from + 5));
    edited.score.parts[2].takes = takes(1);
    let mut fewer = edited.clone();
    fewer.score.parts[1].takes.clear();
    fewer.score.parts[0].instrument.clear();
    let mut live = Live::new();
    live.play(true);
    for turn in 0..12u64 {
        live.replace([&whole, &edited, &fewer][turn as usize % 3].clone(), &create_instrument).unwrap();
        for at in 0..200u64 {
            block(&mut live);
            match at % 40 {
                3 => live.set_sound(1 + at / 40 % 2, sound(0.1 + at as f32 / 1_000.0)),
                9 => live.set_sound(1 + at / 40 % 2, None),
                // Again before the one before has faded.
                10 => live.set_sound(1, sound(0.3)),
                21 => live.note_on(2, at as u32, 60.0, 0.7),
                25 => live.set_loop((at % 80 < 40).then_some((20_000, 20_000 + [1, 130, 7_000][turn as usize % 3]))),
                33 => live.play(false),
                35 => live.play(true),
                39 => live.seek(turn * 1_000 + at * 50),
                _ => {}
            }
        }
        assert!(live.sound_frames() <= 5 * 40_000);
    }
}

/// Many notes at once have their room before they start, and more than there is room for are refused; the
/// plan before plays on.
#[test]
fn a_chord_has_its_room_or_is_refused() {
    let of = |count: usize, start: fn(u64) -> u64| {
        let notes = (0..count as u64).map(|key| PartNote { key, start: start(key), end: 1_000 + key, pitch: 60.0, velocity: 0.5 });
        let part = Part { strip: 1, instrument: "subtractive".into(), notes: notes.collect(), ..Part::default() };
        let score = Score { sample_rate: 48_000, length: 9_000, parts: vec![part], mix: Graph { strips: vec![Strip::default(); 2], master: 0 } };
        Plan { score, keys: vec![1, 2], clicks: Vec::new() }
    };
    let too_many = Err(PlanError::Score(ScoreError::TooManyNotes { part: 0 }));
    for start in [|_| 0, |key| key / 8] {
        let mut live = Live::new();
        live.replace(of(3, start), &create_instrument).unwrap();
        assert_eq!(live.replace(of(MAX_HELD + 1, start), &create_instrument), too_many);
        live.replace(of(MAX_HELD, start), &create_instrument).unwrap();
        live.set_loop(Some((0, 700)));
        live.play(true);
        (0..100).for_each(|_| _ = block(&mut live));
        // The same chord again, going on, and another one.
        for count in [MAX_HELD, MAX_HELD / 2, MAX_HELD] {
            live.replace(of(count, start), &create_instrument).unwrap();
            (0..100).for_each(|_| _ = block(&mut live));
        }
    }
    // Any number of them may follow one another: one that starts where another ends is not held with it.
    let mut rows = of(5 * MAX_HELD, |_| 0);
    rows.score.parts[0].notes.iter_mut().for_each(|note| {
        let row = note.key / MAX_HELD as u64;
        (note.start, note.end) = (row * 100, row * 100 + 100);
    });
    assert_eq!(Live::new().replace(rows.clone(), &create_instrument), Ok(()));
    rows.score.parts[0].notes[0].end += 1;
    assert_eq!(Live::new().replace(rows, &create_instrument), too_many);
}

/// What `run` takes beside what it had, at most.
fn needed<T>(run: impl FnOnce() -> T) -> (T, u64) {
    let had = HELD.get()[0];
    HELD.set([had; 2]);
    let answer = run();
    (answer, (HELD.get()[1] - had).max(0) as u64)
}

/// The mixer knows about how much memory each effect there is takes, at any sample rate.
#[test]
fn a_mix_says_what_its_effects_take() {
    let of = |effect: Option<&str>| {
        let insert = |id: &str| Insert { effect: id.into(), params: Vec::new(), enabled: true, mix: Lane::fixed(1.0) };
        Graph { strips: vec![Strip { inserts: effect.map(insert).into_iter().collect(), ..Strip::default() }], master: 0 }
    };
    let taken = |graph: &Graph, rate: f32| needed(|| Mixer::<Box<dyn Source>>::following(None, graph, vec![None], rate).map(drop)).1;
    for rate in [8_000.0, 44_100.0, 48_000.0, 96_000.0, 192_000.0, 384_000.0] {
        let plain = taken(&of(None), rate);
        for effect in effects() {
            let graph = of(Some(effect.id));
            // The first of its kind makes tables that stay.
            taken(&graph, rate);
            let (said, is) = (graph.memory(rate), taken(&graph, rate).saturating_sub(plain));
            assert!(is <= said, "{} at {rate}: {is} bytes, and {said} said", effect.id);
            assert!(said <= 6 * is.max(3_000), "{} at {rate}: only {is} bytes, and {said} said", effect.id);
        }
    }
}

/// A plan of a few kilobytes that would take gigabytes is refused before it takes them, and the one before
/// plays on. A big song is far from that.
#[test]
fn a_mix_that_would_take_too_much_is_refused() {
    let insert = |id: &str| Insert { effect: id.into(), params: Vec::new(), enabled: true, mix: Lane::fixed(1.0) };
    let of = |rate: u32, strips: Vec<Strip>| {
        let keys = (0..strips.len() as u64).collect();
        Plan { score: Score { sample_rate: rate, length: 9_000, parts: Vec::new(), mix: Graph { strips, master: 0 } }, keys, clicks: Vec::new() }
    };
    let delays = of(384_000, vec![Strip { inserts: vec![insert("delay"); 400], ..Strip::default() }]);
    // Effects that answer late, one after the other, and very many ways that wait for them.
    let send = Send { to: 1, level_db: Lane::fixed(0.0), pre_fader: false };
    let mut waiting = vec![Strip { sends: vec![send; 40], ..Strip::default() }; MAX_STRIPS];
    waiting[0] = Strip::default();
    waiting[1] = Strip::default();
    waiting[2] = Strip { inserts: vec![insert("clickRemover"); 300], sends: vec![], output: Some(1), ..Strip::default() };
    let mut live = Live::new();
    live.play(true);
    live.replace(plan(100), &create_instrument).unwrap();
    block(&mut live);
    for (plan, most) in [(delays, 4 << 20), (of(48_000, waiting), 64 << 20)] {
        let (answer, taken) = needed(|| live.replace(plan, &create_instrument));
        let Err(PlanError::Score(ScoreError::Mix(GraphError::TooMuchMemory(bytes)))) = answer else { panic!("{answer:?}") };
        assert!(bytes > MAX_MEMORY && taken < most, "{taken} taken, and {bytes} said");
        assert!(!live.is_replacing() && live.strips() == 10);
        block(&mut live);
    }
    let strip = |effects: &[&str]| Strip { inserts: effects.iter().map(|id| insert(id)).collect(), ..Strip::default() };
    let mut song = vec![strip(&["parametricEq", "compressor", "chorusFlanger", "limiter"]); 200];
    song.extend(vec![strip(&["convolutionReverb", "parametricEq"]); 20]);
    song.extend(vec![strip(&["delay", "simpleEq"]); 40]);
    let song = Graph { strips: song, master: 0 };
    assert!(song.memory(48_000.0) < MAX_MEMORY / 2, "{}", song.memory(48_000.0));
}

/// What `run` asks of the allocator: how often, and how many bytes it clears or copies.
fn asked(run: impl FnOnce() -> i32) -> (i32, u64, usize) {
    let (taken, touched) = (TAKEN.get(), TOUCHED.get());
    let answer = run();
    (answer, TAKEN.get() - taken, TOUCHED.get() - touched)
}

/// However long a sound is, its room is not touched before its parts come, and none of them is copied twice.
#[test]
fn a_long_sound_costs_a_call_no_more_than_its_part() {
    let (frames, part) = (1_000_000, 65_536);
    // The first call makes the player.
    assert_eq!(music_strips(), 0);
    assert_eq!(asked(|| music_sound_begin(1, 0, frames)), (0, 2, 0), "room for each side, not cleared");
    for at in (0..frames).step_by(part) {
        let count = part.min(frames - at);
        let room = music_sound_input(count);
        // SAFETY: it is room for that many samples of both sides until the next call.
        unsafe { std::slice::from_raw_parts_mut(room, 2 * count) }.fill(0.25);
        assert_eq!(asked(|| music_sound_write(at, count)), (0, 0, 0), "a part goes where it stays");
    }
    let (answer, taken, touched) = asked(|| music_sound_end());
    assert!(answer == 0 && taken < 10 && touched == 0, "{taken} {touched}");
}

/// The shortest of some times a thing took: a busy machine makes some of them longer.
fn quickest(mut run: impl FnMut() -> Duration) -> Duration {
    (0..20).map(|_| run()).min().unwrap_or_default()
}

/// Going somewhere computes the end of what sounded and what the mix answers late.
#[test]
fn going_somewhere_costs_a_few_blocks() {
    let mut live = Live::new();
    live.replace(plan(5_000), &create_instrument).unwrap();
    live.play(true);
    (0..2_000).for_each(|_| _ = block(&mut live));
    let plain = quickest(|| block(&mut live));
    let seek = quickest(|| {
        (0..20).for_each(|_| _ = block(&mut live));
        let from = Instant::now();
        live.seek(100_000);
        from.elapsed()
    });
    println!("a block {plain:?}, going somewhere {seek:?}");
    if !cfg!(debug_assertions) {
        assert!(seek < 20 * plain + Duration::from_millis(1), "{seek:?}, and a block is {plain:?}");
    }
}

/// A block of 128 samples is heard for 2.67 milliseconds.
#[test]
fn a_plan_of_very_many_notes_costs_no_block_too_much() {
    let whole = plan(200_000);
    let bytes = whole.to_bytes();
    let blocks = 400;
    let mut best = vec![Duration::MAX; blocks + 2];
    let mut plain = Duration::MAX;
    let mut until = 0;
    for _ in 0..5 {
        let mut live = Live::new();
        live.replace(whole.clone(), &create_instrument).unwrap();
        live.play(true);
        while live.is_replacing() {
            block(&mut live);
        }
        (0..200).for_each(|_| _ = block(&mut live));
        // Each block's shortest time of all turns: a busy machine makes some of them longer.
        plain = plain.min((0..200).map(|_| block(&mut live)).max().unwrap_or_default());
        let from = Instant::now();
        let read = Plan::from_bytes(&bytes).unwrap();
        best[0] = best[0].min(from.elapsed());
        let from = Instant::now();
        live.replace(read, &create_instrument).unwrap();
        best[1] = best[1].min(from.elapsed());
        until = 0;
        for time in &mut best[2..] {
            until += usize::from(live.is_replacing());
            *time = (*time).min(block(&mut live));
        }
        assert!(!live.is_replacing(), "it is there after {blocks} blocks");
    }
    let longest = best[2..].iter().max().copied().unwrap_or_default();
    println!(
        "200,000 notes in no order: read {:?}, taken {:?}, then {until} blocks, the longest {longest:?}; without a new plan {plain:?}",
        best[0], best[1]
    );
    // An unoptimized build says nothing about time.
    if !cfg!(debug_assertions) {
        assert!(longest < plain + Duration::from_millis(2), "{longest:?}, and {plain:?} without a new plan");
        assert!(best[0] + best[1] < Duration::from_millis(20), "{:?} {:?}", best[0], best[1]);
    }
}
