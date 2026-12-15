//! Embedded movies need the track descriptions only.
use kition_media_isobmff::{Brand, Mp4Writer, SampleEntry, TrackConfig, WriteSample, WriterOptions, open, read_header};
use std::io::Cursor;

#[test]
fn track_headers_skip_untrusted_sample_counts() {
    let mut movie = Mp4Writer::new(Cursor::new(Vec::new()), WriterOptions::new(Brand::Mp4)).unwrap();
    let video = movie.add_track(TrackConfig::new(SampleEntry::jpeg(64, 32), 25)).unwrap();
    let audio = movie.add_track(TrackConfig::new(SampleEntry::aac(vec![0x11, 0x90], 2, 48000), 48000)).unwrap();
    for (track, duration) in [(video, 25), (audio, 48000)] {
        movie.write_sample(track, WriteSample { data: &[1; 16], duration, composition_offset: 0, is_sync: true }).unwrap();
    }
    let mut bytes = movie.finish().unwrap().into_inner();
    let full = open(bytes.as_slice()).unwrap();
    assert_eq!(full.tracks[0].samples.len(), 1);
    // Even a corrupt stsz declaring billions of samples cannot trigger allocation.
    let count = bytes.windows(4).position(|s| s == b"stsz").unwrap() + 12;
    bytes[count..count + 4].copy_from_slice(&u32::MAX.to_be_bytes());
    let header = read_header(bytes.as_slice()).unwrap();
    assert_eq!(header.duration, full.duration);
    assert_eq!(header.timescale, full.timescale);
    assert_eq!(header.tracks.len(), 2);
    assert!(header.tracks.iter().all(|t| t.samples.is_empty()));
    let v = header.tracks[0].video().unwrap();
    assert_eq!((v.width, v.height), (64, 32));
    let a = header.tracks[1].audio().unwrap();
    assert_eq!((a.channels, a.sample_rate), (2, 48000.0));
    assert!(read_header(&bytes[..16]).is_err());
}
