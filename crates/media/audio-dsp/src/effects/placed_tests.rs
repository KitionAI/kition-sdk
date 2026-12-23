//! Tests of the effects that know where in a sound they are ([`AudioEffect::seek`]), of the two that are
//! made by their type because they hold much sound, and of what they and others can be set to.

use super::special::shape;
use super::*;
use crate::testutil::*;

const SR: f32 = 48_000.0;

fn noise(seed: u64, n: usize) -> Vec<f32> {
    let mut rng = Rng::new(seed);
    (0..n).map(|_| rng.uniform() * 0.5).collect()
}

fn set<E: AudioEffect + ?Sized>(effect: &mut E, params: &[(&str, f32)]) {
    for (id, value) in params {
        assert!(effect.set_param(id, *value), "{}.{id}", effect.id());
    }
    effect.reset();
}

fn run<E: AudioEffect + ?Sized>(effect: &mut E, left: &[f32], right: &[f32]) -> [Vec<f32>; 2] {
    let (mut left, mut right) = (left.to_vec(), right.to_vec());
    effect.process(&mut [&mut left, &mut right]);
    [left, right]
}

fn impulse(n: usize) -> Vec<f32> {
    let mut x = vec![0.0; n];
    x[0] = 1.0;
    x
}

fn largest(x: impl IntoIterator<Item = f32>) -> f32 {
    x.into_iter().fold(0.0, |most, v| most.max(v.abs()))
}

fn by_type() -> [Box<dyn AudioEffect>; 2] {
    [Box::new(LongDelay::new(SR, 2)), Box::new(VoiceChorus::new(SR, 2))]
}

#[test]
fn those_made_by_type_do_as_the_listed_ones_do() {
    let (left, right) = (noise(1, 30_000), noise(2, 30_000));
    for at in 0..by_type().len() {
        let make = || by_type().into_iter().nth(at).unwrap();
        let id = make().id();
        assert!(effect_info(id).is_none(), "{id} is listed: these tests are for those that are not");
        let play = |cut: usize| {
            let mut effect = make();
            let (mut left, mut right) = (left.clone(), right.clone());
            for (n, (left, right)) in left.chunks_mut(cut).zip(right.chunks_mut(cut)).enumerate() {
                // Every setting moves, at the same sample however it is cut.
                if n * cut == 9_000 {
                    for spec in make().params() {
                        assert!(effect.set_param(spec.id, spec.min + (spec.max - spec.min) * 0.37));
                    }
                }
                effect.process(&mut [left, right]);
            }
            [left, right]
        };
        let whole = play(9_000);
        for cut in [1, 250, 3_000] {
            assert!(play(cut) == whole, "{id} in pieces of {cut}");
        }
        for most in [false, true] {
            let mut effect = make();
            for spec in make().params() {
                effect.set_param(spec.id, if most { spec.max } else { spec.min });
            }
            let mut loud = left.clone();
            loud[100] = 1e6;
            let [a, b] = run(effect.as_mut(), &loud, &right);
            assert!(a.iter().chain(&b).all(|v| v.is_finite()), "{id}");
            // Again from the start, and with other numbers of channels.
            effect.reset();
            let first = run(effect.as_mut(), &left, &right);
            effect.reset();
            assert!(run(effect.as_mut(), &left, &right) == first, "{id}: reset leaves something");
            effect.process(&mut []);
            effect.process(&mut [&mut [], &mut []]);
            effect.process(&mut [&mut [0.1; 3]]);
            effect.process(&mut [&mut [0.1; 3], &mut [0.1; 3], &mut [0.1; 3]]);
        }
    }
}

/// A part rendered by itself is what it is in the whole, once the effect has heard what it holds.
#[test]
fn a_part_fits_the_whole() {
    let (left, right) = (noise(3, 96_000), noise(4, 96_000));
    let made = |id: &str| -> Box<dyn AudioEffect> {
        if id == "voiceChorus" { Box::new(VoiceChorus::new(SR, 2)) } else { create_effect(id, SR, 2).unwrap() }
    };
    for (id, params) in [
        ("tremolo", vec![("rate", 7.3)]),
        ("tremolo", vec![("rate", 0.0), ("shape", 1.0)]),
        ("tremolo", vec![("rate", 31.0), ("shape", 1.0), ("depth", 100.0)]),
        ("bitCrusher", vec![("downsample", 7.0)]),
        ("flanger", vec![("feedback", 0.0), ("rate", 6.1), ("mix", 100.0)]),
        ("chorusFlanger", vec![("intensity", 0.0), ("speed", 2.7)]),
        ("voiceChorus", vec![("voices", 5.0), ("separation", 11.0), ("depth", 60.0), ("rate", 1.7), ("phase", 77.0), ("stereo", 1.0)]),
    ] {
        let mut whole = made(id);
        set(whole.as_mut(), &params);
        let whole = run(whole.as_mut(), &left, &right);
        for from in [12_345, 40_000, 70_001] {
            let mut part = made(id);
            set(part.as_mut(), &params);
            part.seek(from as f64 / SR as f64);
            let part = run(part.as_mut(), &left[from..], &right[from..]);
            // The most any of them holds here is 5 × 11 ms and 60 % of that.
            let heard = 5_000;
            let off = (0..2).flat_map(|ch| whole[ch][from + heard..].iter().zip(&part[ch][heard..])).map(|(a, b)| a - b);
            let off = largest(off);
            assert!(off < 1e-4, "{id} from {from}: {off}");
        }
    }
}

#[test]
fn a_long_delay_is_whole_samples() {
    // 10 ms of 10,000 samples a second is 100, though 10 × 0.001 × 10,000 is not in single precision.
    let mut delay = LongDelay::new(10_000.0, 1);
    set(&mut delay, &[("time", 10.0), ("feedback", 50.0), ("mix", 100.0)]);
    assert_eq!(delay.echo(), 100);
    let mut x = impulse(350);
    delay.process(&mut [&mut x]);
    let echoes: Vec<(usize, f32)> = x.iter().copied().enumerate().filter(|(_, v)| *v != 0.0).collect();
    assert_eq!(echoes, [(100, 1.0), (200, 0.5), (300, 0.25)]);
    set(&mut delay, &[("time", 10_000.0), ("feedback", 0.0)]);
    let mut x = impulse(100_001);
    delay.process(&mut [&mut x]);
    assert_eq!((x[100_000], largest(x[..100_000].iter().copied())), (1.0, 0.0), "the longest there is");
}

#[test]
fn voices_stand_where_asked() {
    let still = [("depth", 0.0), ("separation", 10.0), ("mix", 100.0)];
    let mut chorus = VoiceChorus::new(SR, 2);
    set(&mut chorus, &still);
    set(&mut chorus, &[("voices", 4.0)]);
    let [left, right] = run(&mut chorus, &impulse(3_000), &impulse(3_000));
    let at = |x: &[f32]| x.iter().copied().enumerate().filter(|(_, v)| *v != 0.0).collect::<Vec<_>>();
    assert_eq!(at(&left), [(480, 0.25), (960, 0.25), (1_440, 0.25), (1_920, 0.25)]);
    assert_eq!(left, right);
    set(&mut chorus, &[("stereo", 1.0), ("inverted", 1.0)]);
    let [left, right] = run(&mut chorus, &impulse(3_000), &impulse(3_000));
    assert_eq!(at(&left), [(480, -0.5), (1_440, -0.5)]);
    assert_eq!(at(&right), [(960, -0.5), (1_920, -0.5)]);
    // One voice is heard on both sides.
    set(&mut chorus, &[("voices", 1.0)]);
    let [left, right] = run(&mut chorus, &impulse(3_000), &impulse(3_000));
    assert_eq!((at(&left), at(&right)), (vec![(480, -1.0)], vec![(480, -1.0)]));
}

#[test]
fn a_tremolo_goes_between_full_and_its_depth() {
    for shape in [0.0, 1.0] {
        let mut tremolo = Tremolo::new(SR, 2);
        set(&mut tremolo, &[("shape", shape), ("rate", 4.0), ("depth", 60.0)]);
        let [left, right] = run(&mut tremolo, &[1.0; 48_000], &[-1.0; 48_000]);
        let (low, high) = left.iter().fold((1.0f32, 0.0f32), |(low, high), v| (low.min(*v), high.max(*v)));
        assert!((low - 0.4).abs() < 1e-3 && (high - 1.0).abs() < 1e-3, "{low} to {high}");
        assert!(left.iter().zip(&right).all(|(a, b)| *a == -b), "both sides alike");
        let start = if shape == 0.0 { 0.7 } else { 0.4 };
        assert!((left[0] - start).abs() < 1e-3, "{}", left[0]);
    }
}

#[test]
fn a_bit_crusher_has_as_many_levels_as_asked_and_holds_them() {
    let x = noise(5, 9_600);
    let mut crusher = BitCrusher::new(SR, 2);
    set(&mut crusher, &[("bits", 3.0), ("downsample", 1.0)]);
    let [y, _] = run(&mut crusher, &x, &x);
    assert!(y.iter().zip(&x).all(|(y, x)| (y * 4.0).fract() == 0.0 && (y - x).abs() <= 0.125));
    set(&mut crusher, &[("bits", 24.0), ("downsample", 5.0)]);
    let [y, _] = run(&mut crusher, &x, &x);
    assert!(y.chunks(5).zip(x.chunks(5)).all(|(y, x)| y.iter().all(|v| (v - x[0]).abs() < 1e-6)));
    set(&mut crusher, &[("downsample", 1.0)]);
    let [y, _] = run(&mut crusher, &x, &x);
    assert!(y.iter().zip(&x).all(|(y, x)| (y - x).abs() < 1e-6), "24 bits and every sample is the sound itself");
}

#[test]
fn curves_keep_their_slope_and_stay_within_one() {
    for (kind, slope) in [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 3.0].into_iter().enumerate() {
        for sign in [1.0, -1.0] {
            assert!((shape(kind, sign * 1e-3) * sign / 1e-3 - slope).abs() < 0.01, "curve {kind}");
            assert!((0..400).all(|i| shape(kind, sign * i as f32 * 0.05).abs() <= 1.0 + 1e-6), "curve {kind}");
        }
        assert_eq!(shape(kind, 0.0), 0.0);
    }
}

#[test]
fn a_rack_compressor_with_a_knee_and_its_own_release() {
    let mut rack = DynamicsRack::new(SR, 2);
    set(&mut rack, &[("compThreshold", -20.0), ("compRatio", 4.0), ("compKnee", 12.0), ("compMakeup", -3.0)]);
    let out = |rack: &DynamicsRack, level: f32| rack.transfer_db(0, level).unwrap();
    // The knee meets the straight curve at its edges, and is 1.125 dB down in its middle.
    for (level, want) in [(-40.0, -43.0), (-26.0, -29.0), (-20.0, -24.125), (-14.0, -21.5), (0.0, -18.0)] {
        assert!((out(&rack, level) - want).abs() < 1e-3, "{level}: {}", out(&rack, level));
    }
    // A ratio below 1 makes what is over the threshold louder.
    set(&mut rack, &[("compRatio", 0.5), ("compKnee", 0.0), ("compMakeup", 0.0)]);
    assert!(out(&rack, -10.0).abs() < 1e-3 && (out(&rack, -30.0) + 30.0).abs() < 1e-3);

    // How long after a loud part of `long` seconds a quiet tone is back to 1 dB below its level.
    let recovers = |auto: f32, long: f64| {
        let mut rack = DynamicsRack::new(SR, 2);
        set(&mut rack, &[("compThreshold", -20.0), ("compRatio", 8.0), ("compAttack", 1.0), ("compRelease", 4_000.0), ("compAutoRelease", auto)]);
        let loud = (long * SR as f64) as usize;
        let x: Vec<f32> = (0..loud + 5 * SR as usize).map(|i| if i < loud { 1.0 } else { 0.01 }).collect();
        let [y, _] = run(&mut rack, &x, &x);
        y[loud..].iter().position(|v| *v > 0.01 * crate::db_to_gain(-1.0)).unwrap_or(5 * SR as usize) as f32 / SR
    };
    let (burst, passage, by_hand) = (recovers(1.0, 0.005), recovers(1.0, 2.0), recovers(0.0, 0.005));
    assert!(burst < 0.5 && burst * 2.0 < passage && passage < by_hand, "{burst} s, {passage} s and {by_hand} s");
}

#[test]
fn a_gate_that_is_closed_stays_closed() {
    let quiet = vec![0.001; 24_000];
    let params = [("compOn", 0.0), ("gateOn", 1.0), ("gateThreshold", -40.0), ("gateRelease", 4_000.0), ("gateHold", 2_500.0)];
    let mut rack = DynamicsRack::new(SR, 2);
    set(&mut rack, &params);
    assert!(run(&mut rack, &quiet, &quiet)[0][0] > 0.0009, "one starts open");
    rack.reset();
    rack.close_gate();
    let [left, _] = run(&mut rack, &quiet, &quiet);
    assert!(largest(left) < 2e-7);
    // It opens for what is loud.
    let loud = vec![0.5; 24_000];
    assert!((run(&mut rack, &loud, &loud)[0][23_999] - 0.5).abs() < 1e-3);
}

/// What feeds the late field has every frequency as loud as before, so the tail holds as much, spread out.
#[test]
fn diffusion_spreads_a_click_and_takes_nothing() {
    let tail = |diffusion: f32| {
        let mut reverb = SurroundReverb::new(SR, 2);
        set(&mut reverb, &[("decay", 0.5), ("early", 0.0), ("dry", 0.0), ("wet", 100.0), ("damping", 0.0), ("diffusion", diffusion)]);
        let [left, _] = run(&mut reverb, &impulse(144_000), &impulse(144_000));
        left
    };
    let (plain, spread) = (tail(0.0), tail(100.0));
    assert!(db(rms(&plain) / rms(&spread)).abs() < 0.2, "{} dB", db(rms(&plain) / rms(&spread)));
    assert!(largest(spread) < 0.8 * largest(plain));
}
