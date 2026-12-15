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
