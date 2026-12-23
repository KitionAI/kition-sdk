//! Decoded sound: its channels, and its way to another sample rate, beside tones worked out at that rate.

use std::f64::consts::TAU;

use kition_media_synth::Sound;

fn tone(hertz: f64, rate: u32, frames: usize) -> Vec<f32> {
    (0..frames).map(|n| (0.5 * (TAU * hertz * n as f64 / f64::from(rate)).sin()) as f32).collect()
}

fn decibels(level: f64) -> f64 {
    20.0 * level.max(1e-12).log10()
}

/// The largest difference between two sounds away from their ends, next to a tone's level of a half.
fn off(sound: &[f32], expected: &[f32], edge: usize) -> f64 {
    assert!(sound.len().min(expected.len()) > 4 * edge);
    let pairs = sound.iter().zip(expected).skip(edge).take(sound.len().min(expected.len()) - 2 * edge);
    decibels(pairs.fold(0.0f64, |most, (a, b)| most.max((f64::from(*a) - f64::from(*b)).abs())) / 0.5)
}

/// Tones up to nine tenths of what the lower rate holds, beside the same tones sampled at the other rate.
#[test]
fn a_tone_at_another_rate_is_that_tone() {
    let rates = [(44_100, 48_000), (48_000, 44_100), (96_000, 44_100), (22_050, 48_000), (8_000, 48_000), (44_100, 192_000), (44_056, 47_999)];
    for (from, to) in rates {
        let most = f64::from(from.min(to)) * 0.45;
        for part in [0.005, 0.1, 0.35, 0.7, 0.9, 1.0] {
            let hertz = most * part;
            let sound = Sound::of(&tone(hertz, from, 20_000), 1, from, to).unwrap();
            let error = off(&sound.left, &tone(hertz, to, sound.left.len()), (40 * to as usize / from.min(to) as usize).max(100));
            println!("{from} to {to}, {hertz:.0} Hz: {error:.1} dB");
            assert!(error < -100.0, "{from} to {to}, {hertz} Hz: {error} dB");
        }
    }
}

#[test]
fn there_and_back_a_tone_is_as_before() {
    for hertz in [50.0, 997.0, 9_000.0, 15_000.0, 17_990.0] {
        for (from, over) in [(44_100, 48_000), (48_000, 44_100)] {
            let first = tone(hertz, from, 30_000);
            let there = Sound::of(&first, 1, from, over).unwrap();
            let back = Sound::of(&there.left, 1, over, from).unwrap();
            assert!((30_000..=30_001).contains(&back.left.len()));
            let error = off(&back.left, &first, 100);
            println!("{from} over {over} and back, {hertz} Hz: {error:.1} dB");
            assert!(error < -96.0, "{hertz} Hz over {over}: {error} dB");
        }
    }
}

/// What the lower rate cannot hold is not folded back into what it can.
#[test]
fn a_tone_too_high_for_the_rate_is_gone() {
    for (from, to, hertz) in [(96_000, 44_100, 25_000.0), (96_000, 44_100, 40_000.0), (192_000, 48_000, 47_000.0), (48_000, 8_000, 9_000.0)] {
        let sound = Sound::of(&tone(hertz, from, 40_000), 1, from, to).unwrap();
        let error = off(&sound.left, &vec![0.0; sound.left.len()], 100);
        println!("{from} to {to}, {hertz} Hz: {error:.1} dB");
        assert!(error < -100.0, "{from} to {to}, {hertz} Hz: {error} dB");
    }
}

/// One sample is a sine over its argument at the other rate, highest where it is; the first sample stays
/// the first, however many are taken at a time.
#[test]
fn a_sample_stays_in_its_place() {
    for at in [0usize, 147, 4_095 / 147 * 147, 4_116, 8_232] {
        let mut one = vec![0.0; 10_000];
        one[at] = 1.0;
        let sound = Sound::of(&one, 1, 44_100, 48_000).unwrap();
        let place = at / 147 * 160;
        assert!((sound.left[place] - 1.0).abs() < 2e-3, "{at}: {}", sound.left[place]);
        for n in 1..5usize {
            // The window is flat near its middle.
            let turn = std::f64::consts::PI * n as f64 * 147.0 / 160.0;
            assert!((f64::from(sound.left[place + n]) - turn.sin() / turn).abs() < 0.02, "{at} and {n} on");
            assert!(place == 0 || (sound.left[place - n] - sound.left[place + n]).abs() < 1e-6);
        }
    }
    let flat = Sound::of(&[0.25; 9_000], 1, 44_100, 47_999).unwrap();
    assert!(flat.left[100..9_600].iter().all(|sample| (sample - 0.25).abs() < 1e-6));
}

#[test]
fn channels_become_two() {
    let same = |samples: &[f32], channels: usize| Sound::of(samples, channels, 48_000, 48_000).unwrap();
    assert_eq!(same(&[0.1, -0.2, 0.3], 1), Sound { left: vec![0.1, -0.2, 0.3], right: vec![0.1, -0.2, 0.3], ..Sound::default() });
    assert_eq!(
        same(&[0.1, -0.2, 0.3, 0.4, 0.9], 2),
        Sound { left: vec![0.1, 0.3], right: vec![-0.2, 0.4], ..Sound::default() },
        "half a frame is none"
    );
    // Left, right, centre, low, the two behind: the centre and the ones behind 3 dB down.
    let half = std::f32::consts::FRAC_1_SQRT_2;
    let six = same(&[0.1, 0.2, 0.3, 0.9, 0.4, 0.5], 6);
    assert!((six.left[0] - (0.1 + half * 0.3 + half * 0.4)).abs() < 1e-6 && (six.right[0] - (0.2 + half * 0.3 + half * 0.5)).abs() < 1e-6);
    // Left, right, the two behind.
    let four = Sound { left: vec![0.1 + half * 0.3, 0.5 + half * 0.7], right: vec![0.2 + half * 0.4, 0.6 + half * 0.8], ..Sound::default() };
    assert_eq!(same(&[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8], 4), four);
    // The sides are converted each for itself.
    let both: Vec<f32> = tone(300.0, 44_100, 9_000).into_iter().zip(tone(5_000.0, 44_100, 9_000)).flat_map(|(left, right)| [left, right]).collect();
    let sound = Sound::of(&both, 2, 44_100, 48_000).unwrap();
    assert_eq!(sound.left, Sound::of(&tone(300.0, 44_100, 9_000), 1, 44_100, 48_000).unwrap().left);
    assert_eq!(sound.right, Sound::of(&tone(5_000.0, 44_100, 9_000), 1, 44_100, 48_000).unwrap().left);
}

/// Files have their channels in the order of WAV: left, right, centre, low, behind, at the sides. Every one of
/// them but the low one is heard, those beside the front ones 3 dB down.
#[test]
fn no_channel_is_lost() {
    let half = std::f32::consts::FRAC_1_SQRT_2;
    let (left, right, both, none) = ([half, 0.0], [0.0, half], [half, half], [0.0, 0.0]);
    let front = [[1.0, 0.0], [0.0, 1.0]];
    for more in [
        vec![both],
        vec![left, right],
        vec![both, left, right],
        vec![both, none, left, right],
        vec![both, none, both, left, right],
        vec![both, none, left, right, left, right],
    ] {
        let heard = [&front[..], &more].concat();
        for (channel, sides) in heard.iter().enumerate() {
            let mut frames = vec![0.0; 3 * heard.len()];
            frames[heard.len() + channel] = 1.0;
            let sound = Sound::of(&frames, heard.len(), 48_000, 48_000).unwrap();
            assert_eq!([sound.left, sound.right], sides.map(|side| vec![0.0, side, 0.0]), "channel {channel} of {}", heard.len());
        }
    }
}

#[test]
fn whatever_a_file_holds_a_sound_has_numbers() {
    let strange = [f32::NAN, 0.5, f32::INFINITY, f32::MIN, 1e-45, -0.0];
    assert_eq!(Sound::of(&strange, 1, 48_000, 48_000).unwrap().left, [0.0, 0.5, 1_000.0, -1_000.0, 1e-45, 0.0]);
    let many: Vec<f32> = strange.iter().copied().cycle().take(10_000).collect();
    for channels in [1, 2, 3, 6, 9] {
        let sound = Sound::of(&many, channels, 48_000, 44_100).unwrap();
        assert!(sound.left.iter().chain(&sound.right).all(|sample| sample.is_finite()));
    }
    assert_eq!(Sound::of(&[], 2, 44_100, 48_000), Some(Sound::default()));
    assert_eq!(Sound::of(&[0.5; 147], 1, 44_100, 48_000).map(|sound| sound.frames()), Some(160));
    assert_eq!(Sound::of(&[0.5; 1], 1, 8_000, 48_000).map(|sound| sound.frames()), Some(6));
    for (channels, from, to) in [(0, 48_000, 48_000), (1, 0, 48_000), (1, 48_000, 0), (1, 999, 48_000), (1, 48_000, 768_001)] {
        assert_eq!(Sound::of(&[0.5; 10], channels, from, to), None);
    }
    assert!(Sound::of(&[0.5; 4_000], 1, 767_999, 1_000).is_some() && Sound::of(&[0.5; 100], 1, 1_000, 767_999).is_some());
}
