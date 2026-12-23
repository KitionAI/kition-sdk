//! A plan as bytes: all of it comes back, and what is no plan is refused.

mod common;

use common::{make, score};
use kition_media_music::mixer::{Curve, Insert, Key, Lane};
use kition_media_music::{Click, Live, Plan, PlanError, Renderer, ScoreError, Take};

/// A plan with something in every field.
fn plan() -> Plan {
    let mut score = score();
    score.parts[1].gain =
        Some(Lane { value: 0.5, keys: vec![Key { at: u64::MAX, value: -0.0, curve: Curve::Bezier([0.1, f32::MIN_POSITIVE, 1e-45, 1.0]) }] });
    score.parts[0].notes[3].key = u64::MAX;
    score.parts[0].takes =
        vec![Take { key: u64::MAX, sound: 1 << 63, start: 5, end: u64::MAX, from: i64::MIN }, Take { key: 1, sound: 2, start: 0, end: 90, from: -7 }];
    score.parts[1].sound = Some(u64::MAX);
    score.mix.strips[2].solo = true;
    score.mix.strips[3].inserts.push(Insert {
        effect: "reverb".into(),
        params: vec![("mix".into(), Lane::fixed(20.0)), ("Hall größer".into(), Lane::fixed(f32::MAX))],
        enabled: false,
        mix: Lane::fixed(1.0 / 3.0),
    });
    let clicks = (0..5).map(|n| Click { at: n * 1_000, strong: n % 4 == 0 }).collect();
    Plan { score, keys: vec![0, u64::MAX, 1 << 63, 7], clicks }
}

#[test]
fn all_of_a_plan_comes_back() {
    let plan = plan();
    let bytes = plan.to_bytes();
    let back = Plan::from_bytes(&bytes).unwrap();
    assert_eq!(back, plan);
    assert_eq!(back.to_bytes(), bytes, "−0 and the smallest numbers too");
    let gain = back.score.parts[1].gain.as_ref().unwrap();
    assert!(gain.keys[0].value.is_sign_negative() && gain.keys[0].at == u64::MAX);
}

/// Every shorter plan, and every byte changed, is read as another plan or refused; what is read can be
/// written again, and played or refused.
#[test]
fn damaged_bytes_are_refused_or_read_and_never_more() {
    let mut plan = plan();
    plan.score.parts.iter_mut().for_each(|part| part.notes.truncate(2));
    let bytes = plan.to_bytes();
    for end in 0..bytes.len() {
        assert_eq!(Plan::from_bytes(&bytes[..end]), Err(PlanError::Damaged), "cut at {end}");
    }
    assert_eq!(Plan::from_bytes(&[&bytes[..], &[0]].concat()), Err(PlanError::Damaged), "one byte more");
    for at in 0..bytes.len() {
        for change in [0x01, 0x80, 0xFF] {
            let mut other = bytes.clone();
            other[at] ^= change;
            let Ok(read) = Plan::from_bytes(&other) else { continue };
            assert_eq!(read.to_bytes(), other, "byte {at}");
            let mut live = Live::new();
            live.play(true);
            let mut sound = [[0.0; 100]; 2];
            let [left, right] = &mut sound;
            let accepted = live.replace(read.clone(), &make).is_ok();
            live.process(left, right);
            assert_eq!(accepted, Renderer::new(&read.score, &make).is_ok(), "byte {at}");
        }
    }
}

#[test]
fn a_count_there_are_no_bytes_for_takes_no_memory() {
    let bytes = plan().to_bytes();
    // The strips' count is after the magic, the format, the sample rate, the length and the master.
    for count in [u32::MAX, 1 << 31, 1_000_000] {
        let mut many = bytes.clone();
        many[24..28].copy_from_slice(&count.to_le_bytes());
        assert_eq!(Plan::from_bytes(&many), Err(PlanError::Damaged));
    }
}

#[test]
fn a_plan_that_cannot_be_played_says_why() {
    let refused = |change: &dyn Fn(&mut Plan)| {
        let mut plan = plan();
        change(&mut plan);
        let live = Live::new().replace(plan.clone(), &make).err();
        if !matches!(live, Some(PlanError::Score(_))) {
            assert_eq!(Plan::from_bytes(&plan.to_bytes()).err(), live, "its bytes say the same");
        }
        live
    };
    assert_eq!(refused(&|_| ()), None);
    assert_eq!(refused(&|plan| plan.score.sample_rate = 0), Some(PlanError::SampleRate(0)));
    assert_eq!(refused(&|plan| plan.keys.push(1)), Some(PlanError::Keys { strips: 4, keys: 5 }));
    assert_eq!(refused(&|plan| plan.clicks.reverse()), Some(PlanError::Clicks));
    assert_eq!(refused(&|plan| plan.score.mix.strips[1].pan.keys.reverse()), Some(PlanError::Lane));
    assert_eq!(refused(&|plan| plan.score.mix.strips[1].sends[0].level_db = Lane::fixed(f32::NAN)), Some(PlanError::Lane));
    assert_eq!(refused(&|plan| plan.score.parts[0].params[0].1.value = f32::INFINITY), Some(PlanError::Lane));
    let none = ScoreError::UnknownInstrument("organ".into());
    assert_eq!(refused(&|plan| plan.score.parts[0].instrument = "organ".into()), Some(PlanError::Score(none)));
    let mut later = plan().to_bytes();
    later[4] = 3;
    assert_eq!(Plan::from_bytes(&later), Err(PlanError::Format(3)));
    later[4] = 1;
    assert_eq!(Plan::from_bytes(&later), Err(PlanError::Format(1)));
    assert_eq!(Plan::from_bytes(b"RIFF"), Err(PlanError::Damaged));
}
