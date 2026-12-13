use super::*;

#[test]
fn a_tick_is_the_shared_kdm_tick() {
    use serde_json::json;
    assert_eq!(serde_json::to_value(Tick(TICKS_PER_SECOND)).ok(), Some(json!(254_016_000_000_i64)));
    assert_eq!(serde_json::from_value::<Tick>(json!(42)).ok(), Some(Tick(42)));
    assert!(serde_json::to_value(Tick(Tick::MAX.0 + 1)).is_err(), "a tick beyond 2^53 is not written");
    for refused in [json!("42"), json!(1.5), json!({ "seconds": 1 }), json!(Tick::MAX.0 + 1)] {
        assert!(serde_json::from_value::<Tick>(refused.clone()).is_err(), "{refused}");
    }
    assert_eq!(Tick::from_param(&json!({ "seconds": 1.5 })), Ok(Tick(381_024_000_000)));
    assert_eq!(Tick::from_param(&json!(7)), Ok(Tick(7)));
    assert!(Tick::from_param(&json!(1.5)).is_err(), "a plain number of seconds is not a time");
}

#[test]
fn frame_rate_constructors_accept_extreme_numbers() {
    assert_eq!(FrameRate::new(i64::MIN, 1), FrameRate { num: i64::MIN, den: 1 });
    assert_eq!(FrameRate::new(i64::MIN, i64::MIN), FrameRate { num: -1, den: -1 });
    assert_eq!(FrameRate::new(0, i64::MIN), FrameRate { num: 0, den: -1 });
    assert_eq!(FrameRate::new(i64::MIN, 0), FrameRate { num: -1, den: 0 });
    assert_eq!(FrameRate::new(0, 0), FrameRate { num: 0, den: 0 });
    assert_eq!(FrameRate::from_f64(f64::NAN), FrameRate { num: 0, den: 1 });
    for fps in [f64::NEG_INFINITY, -1e308, -9.2e18, f64::INFINITY, 1e308] {
        assert_eq!(FrameRate::from_f64(fps), FrameRate::new((fps * 1000.0).round() as i64, 1000));
    }
}

#[test]
fn hostile_numbers_never_overflow() {
    // `layer.timing {"delta": -1e308}` from an agent overflowed `snap_nearest`;
    // a timecode field holding `99999999999999:00:00:00` overflowed the parser.
    let r = FrameRate::FPS_29_97;
    for s in [1e308, -1e308, f64::INFINITY, f64::NEG_INFINITY, f64::NAN, 9.2e18] {
        let t = Tick::from_seconds_f64(s);
        assert!(t >= Tick::MIN && t <= Tick::MAX);
        let _ = r.snap_nearest(t) + t - t;
        let _ = format_time(t, r, true, TimeDisplay::Timecode, 48_000);
        let _ = format_time(t, r, false, TimeDisplay::Feet16, 48_000);
    }
    assert_eq!(Tick::from_seconds_f64(f64::NAN), Tick::ZERO);
    assert_eq!(Tick(i64::MAX) + Tick(1), Tick(i64::MAX));
    assert_eq!(-Tick(i64::MIN), Tick(i64::MAX));
    let _ = format_timecode_frames(i64::MIN, r, true);
    let _ = format_feet_frames(i64::MIN, 16);
    assert!(parse_timecode("99999999999999:00:00:00", r, false, 0).is_err());
    assert!(parse_timecode("9223372036854775807:59:59:29", r, true, 0).is_err());
    assert!(parse_timecode("+9223372036854775807", r, false, i64::MAX).is_ok());
    assert!(parse_feet_frames("9223372036854775807+1", 16, 0).is_err());
    assert!(parse_feet_frames("+9223372036854775807", 16, 1).is_ok());
    // A zero rate or timebase (from a damaged file) doesn't divide by zero.
    let z = FrameRate { num: 0, den: 0 };
    let _ = (z.frame_duration(), z.frame_at(Tick(5)), z.tick_of(3), z.snap_nearest(Tick(7)), z.timecode_base());
    let _ = (Tick::from_units(5, 0), Tick::from_rational(1, 1, 0), Tick(5).to_rational_floor(0, 1), Tick(5).mul_ratio(1, 0));
    let huge = FrameRate { num: i64::MAX, den: 1 };
    let _ = format_timecode_frames(i64::MAX, huge, false);
}
#[test]
fn hostile_rates_format_and_parse_without_panicking() {
    for rate in [
        FrameRate::new(i64::MIN, -1),
        FrameRate { num: 1, den: i64::MIN },
        FrameRate::new(i64::MIN, i64::MIN),
        FrameRate { num: 0, den: 0 },
        FrameRate { num: -30, den: 1 },
    ] {
        assert_eq!(rate.timecode_base(), 1);
        assert_eq!(format_timecode_frames(0, rate, false), "00:00:00:00");
        assert_eq!(parse_timecode("0:0:0:0", rate, false, 0).unwrap(), 0);
    }
    for rate in [FrameRate { num: i64::MAX, den: 1 }, FrameRate { num: i64::MAX, den: 1001 }] {
        let expected = ((i128::from(rate.num) + i128::from(rate.den) - 1) / i128::from(rate.den)) as i64;
        assert_eq!(rate.timecode_base(), expected);
    }
}

#[test]
fn negative_relative_min_field_saturates_in_the_requested_direction() {
    assert_eq!(parse_timecode("-0:0:0:-9223372036854775808", FrameRate::FPS_30, false, 0).unwrap(), i64::MAX);
    assert_eq!(parse_timecode("+0:0:0:-9223372036854775808", FrameRate::FPS_30, false, 0).unwrap(), i64::MIN);
    assert_eq!(parse_timecode("-1", FrameRate::FPS_30, false, i64::MIN).unwrap(), i64::MIN);
}

#[test]
fn common_rate_timecode_roundtrips_keep_their_existing_behavior() {
    for rate in FrameRate::COMMON {
        for frame in [-10_000, -1, 0, 1, 10_000] {
            let text = format_timecode_frames(frame, rate, false);
            assert_eq!(parse_timecode(&text, rate, false, 0).unwrap(), frame, "{rate}: {text}");
        }
    }
}

use proptest::prelude::*;

#[test]
fn every_common_rate_is_exact() {
    for r in FrameRate::COMMON {
        let d = r.frame_duration();
        assert_eq!(d.0 as i128 * r.num as i128, TICKS_PER_SECOND as i128 * r.den as i128, "{r}");
    }
    for sr in SAMPLE_RATES.iter().chain(&[8000, 11025, 16000, 22050, 176_400]) {
        assert_eq!(TICKS_PER_SECOND % sr, 0, "{sr}");
    }
}

#[test]
fn fractional_tick_frame_boundaries_belong_to_the_requested_frame() {
    let rate = FrameRate::from_f64(12.345);
    assert_eq!(rate, FrameRate::new(2469, 200));
    assert_eq!(rate.tick_of(1), Tick(20_576_427_704));
    assert_eq!(rate.tick_of(-1), Tick(-20_576_427_703));
    for frame in [-10_000, -2, -1, 0, 1, 2, 10_000] {
        let start = rate.tick_of(frame);
        assert_eq!(rate.frame_at(start), frame);
        assert_eq!(rate.frame_at(start - Tick(1)), frame - 1);
        assert_eq!(rate.snap(start), start);
        assert_eq!(rate.snap_nearest(start), start);
        let next = rate.tick_of(frame + 1);
        assert_eq!(rate.frame_at(next - Tick(1)), frame);
    }
}

#[test]
fn common_rate_boundaries_keep_their_exact_ticks() {
    for rate in FrameRate::COMMON {
        for frame in [-10_000, -1, 0, 1, 10_000] {
            let expected = frame as i128 * TICKS_PER_SECOND as i128 * rate.den as i128 / rate.num as i128;
            assert_eq!(rate.tick_of(frame), Tick(expected as i64), "{rate}, frame {frame}");
            assert_eq!(rate.frame_at(rate.tick_of(frame) - Tick(1)), frame - 1);
        }
    }
}

#[test]
fn extreme_frame_boundaries_saturate_without_overflowing() {
    for rate in [
        FrameRate { num: 1, den: i64::MAX },
        FrameRate { num: -1, den: i64::MAX },
        FrameRate { num: i64::MAX, den: i64::MAX },
        FrameRate { num: 0, den: i64::MAX },
    ] {
        for frame in [i64::MIN, i64::MAX] {
            let _ = rate.tick_of(frame);
        }
    }
    assert_eq!(FrameRate { num: 1, den: i64::MAX }.tick_of(i64::MAX), Tick(i64::MAX));
    assert_eq!(FrameRate { num: 1, den: i64::MAX }.tick_of(i64::MIN), Tick(i64::MIN));
}

#[test]
fn drop_frame_known_values() {
    let r = FrameRate::FPS_29_97;
    assert_eq!(format_timecode_frames(0, r, true), "00;00;00;00");
    assert_eq!(format_timecode_frames(1799, r, true), "00;00;59;29");
    assert_eq!(format_timecode_frames(1800, r, true), "00;01;00;02");
    assert_eq!(format_timecode_frames(17982, r, true), "00;10;00;00");
    assert_eq!(format_timecode_frames(107892, r, true), "01;00;00;00");
    assert_eq!(format_timecode_frames(1800, r, false), "00:01:00:00");
    let r60 = FrameRate::FPS_59_94;
    assert_eq!(format_timecode_frames(3600, r60, true), "00;01;00;04");
}

#[test]
fn parse_forms() {
    let r = FrameRate::FPS_25;
    assert_eq!(parse_timecode("00:00:10:00", r, false, 0).unwrap(), 250);
    assert_eq!(parse_timecode("1000", r, false, 0).unwrap(), 250);
    assert_eq!(parse_timecode("1.00", r, false, 0).unwrap(), 25);
    assert_eq!(parse_timecode("+15", r, false, 100).unwrap(), 115);
    assert_eq!(parse_timecode("-1.00", r, false, 100).unwrap(), 75);
    assert_eq!(parse_timecode("00;01;00;02", FrameRate::FPS_29_97, true, 0).unwrap(), 1800);
    assert!(parse_timecode("abc", r, false, 0).is_err());
}

#[test]
fn display_modes() {
    let r = FrameRate::FPS_24;
    let t = r.tick_of(40);
    assert_eq!(format_time(t, r, false, TimeDisplay::Feet35, 48000), "2+08");
    assert_eq!(format_time(t, r, false, TimeDisplay::Feet16, 48000), "1+00");
    assert_eq!(format_time(t, r, false, TimeDisplay::Frames, 48000), "40");
    assert_eq!(format_time(Tick::from_units(48_001, 48_000), r, false, TimeDisplay::AudioSamples, 48000), "00:00:01:00001");
}

#[test]
fn rational_conversions() {
    // 90 kHz MPEG timebase
    let t = Tick::from_rational(90_000, 1, 90_000);
    assert_eq!(t.0, TICKS_PER_SECOND);
    assert_eq!(t.to_rational_floor(1, 90_000), 90_000);
    assert_eq!(FrameRate::from_f64(29.97), FrameRate::FPS_29_97);
    assert_eq!(FrameRate::FPS_23_976.label(), "23.976");
}

proptest! {
    #[test]
    fn frame_rate_normalization_preserves_exact_ratio(num in any::<i64>(), den in any::<i64>()) {
        let rate = FrameRate::new(num, den);
        prop_assert_eq!(num as i128 * rate.den as i128, den as i128 * rate.num as i128);
        prop_assert_eq!(FrameRate::new(rate.num, rate.den), rate);
    }

    #[test]
    fn frame_tick_roundtrip(f in -1_000_000i64..10_000_000, ri in 0usize..11) {
        let r = FrameRate::COMMON[ri];
        prop_assert_eq!(r.frame_at(r.tick_of(f)), f);
        prop_assert_eq!(r.frame_at(r.tick_of(f) + r.frame_duration() - Tick(1)), f);
    }

    #[test]
    fn arbitrary_frame_boundaries_roundtrip_and_interior_ticks_stay_in_their_frame(
        frame in -1_000_000i64..1_000_000,
        milli_fps in 1_000i64..1_000_000,
        phase in 1i64..1_000,
    ) {
        let rate = FrameRate::new(milli_fps, 1000);
        let start = rate.tick_of(frame);
        let next = rate.tick_of(frame + 1);
        prop_assert_eq!(rate.frame_at(start), frame);
        prop_assert_eq!(rate.frame_at(start - Tick(1)), frame - 1);
        prop_assert_eq!(rate.frame_at(next - Tick(1)), frame);
        let interior = start + (next - start).mul_ratio(phase, 1000);
        prop_assert!(interior > start && interior < next);
        prop_assert_eq!(rate.frame_at(interior), frame);
        prop_assert_eq!(rate.snap(interior), start);
    }

    #[test]
    fn drop_frame_bijection(f in 0i64..(24 * 107_892)) {
        let r = FrameRate::FPS_29_97;
        let (_, h, m, s, fr) = frames_to_fields(f, r, true);
        // dropped labels never appear
        prop_assert!(!(s == 0 && fr < 2 && m % 10 != 0));
        prop_assert_eq!(fields_to_frames(h, m, s, fr, r, true), f);
        let txt = format_timecode_frames(f, r, true);
        prop_assert_eq!(parse_timecode(&txt, r, true, 0).unwrap(), f);
    }

    #[test]
    fn ndf_parse_roundtrip(f in 0i64..10_000_000, ri in 0usize..11) {
        let r = FrameRate::COMMON[ri];
        let txt = format_timecode_frames(f, r, false);
        prop_assert_eq!(parse_timecode(&txt, r, false, 0).unwrap(), f);
    }
}

#[test]
fn feet_and_frames() {
    // 35 mm: 16 frames per foot; 16 mm: 40.
    assert_eq!(format_feet_frames(0, 16), "0000+00");
    assert_eq!(format_feet_frames(16 * 12 + 7, 16), "0012+07");
    assert_eq!(format_feet_frames(95, 40), "0002+15");
    assert_eq!(format_feet_frames(-20, 16), "-0001+04");
    assert_eq!(parse_feet_frames("12+07", 16, 0), Ok(199));
    assert_eq!(parse_feet_frames("0012+07", 16, 0), Ok(199));
    assert_eq!(parse_feet_frames("2+15", 40, 0), Ok(95));
    assert_eq!(parse_feet_frames("-1+04", 16, 0), Ok(-20));
    assert_eq!(parse_feet_frames("1+20", 16, 0), Ok(36), "frames may overflow a foot");
    assert_eq!(parse_feet_frames("250", 16, 0), Ok(250));
    assert_eq!(parse_feet_frames("+10", 16, 100), Ok(110));
    assert_eq!(parse_feet_frames("-10", 16, 100), Ok(90));
    assert_eq!(parse_feet_frames("+", 16, 5), Ok(5));
    assert!(parse_feet_frames("1:2", 16, 0).is_err());
    assert!(parse_feet_frames("", 16, 0).is_err());
    for f in [0, 1, 15, 16, 17, 1234, 99_999] {
        for pf in [16, 40] {
            assert_eq!(parse_feet_frames(&format_feet_frames(f, pf), pf, 0), Ok(f));
        }
    }
}
