#![allow(clippy::unwrap_used)]
use kition_media_assembly::{MovieWriter, RawFrames};
use kition_media_playback::VideoClock;
use std::io::Cursor;

#[test]
fn playback_clock_holds_advances_and_seeks() {
    let mut file = Cursor::new(Vec::new());
    let raw = RawFrames { size: [32, 24], fps: 2, count: 4, rgba: false, quality: 12 };
    let mut writer = MovieWriter::new(&mut file, &raw, None).unwrap();
    for value in [20, 80, 145, 220] {
        writer.push(&vec![value; 32 * 24 * 3]).unwrap();
    }
    writer.finish().unwrap();
    let mut clock = VideoClock::open(file.into_inner().into()).unwrap();
    assert_eq!(clock.duration(), 2.);
    for (time, expected, next) in [
        (0.0, 20, Some(0.5)),
        (0.499, 20, Some(0.5)),
        (0.5, 80, Some(1.0)),
        (1.25, 145, Some(1.5)),
        (2.5, 220, None),
        (0.1, 20, Some(0.5)),
        (1.85, 220, None),
        (0.75, 80, Some(1.0)),
    ] {
        let frame = clock.at(time).unwrap();
        assert!(frame.rgba.first().is_some_and(|c| c.abs_diff(expected) <= 3));
        assert_eq!(clock.next_time(), next);
    }
    assert!(clock.at(-0.5).is_err());
    assert!(clock.at(f64::NAN).is_err());
    assert!(VideoClock::open(vec![0; 32].into()).is_err());
}

#[test]
fn presentation_clock_excludes_aac_priming_and_padding() {
    use kition_media_assembly::{Master, Mix, master};
    use kition_media_playback::{Bytes, audio, probe};
    let tone: Vec<u8> = (0..48000).flat_map(|i| (if i < 4500 { 0.4 * (i as f32 * 0.13).sin() } else { 0_f32 }).to_le_bytes()).collect();
    let mut wav = Vec::new();
    master(tone.as_slice(), &mut wav, Master { channels: 1, sample_rate: 48000, bits: Some(16), ..Default::default() }).unwrap();
    let mut file = Cursor::new(Vec::new());
    let raw = RawFrames { size: [32, 24], fps: 2, count: 2, rgba: false, quality: 10 };
    let mut writer = MovieWriter::new(&mut file, &raw, Some(Mix::Wav { wav: wav.into(), bitrate: None })).unwrap();
    for v in [210, 25] {
        writer.push(&[v; 32 * 24 * 3]).unwrap();
    }
    writer.finish().unwrap();
    let bytes: Bytes = file.into_inner().into();
    let pcm = audio::decode(&bytes).unwrap();
    assert_eq!(pcm.duration(), 1.);
    assert!(pcm.samples.iter().take(500).any(|s| s.abs() > 0.2));
    assert_eq!(probe(&bytes).unwrap().duration_ms, 1000);
    let mut clock = VideoClock::open(bytes).unwrap();
    assert_eq!(clock.duration(), 1.);
    assert!(clock.at(0.7).unwrap().rgba.first().is_some_and(|v| *v < 50));
    assert!(clock.at(0.1).unwrap().rgba.first().is_some_and(|v| *v > 180));
}
