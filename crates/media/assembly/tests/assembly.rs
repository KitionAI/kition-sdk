use kition_media_assembly::{Assembly, Format, Mix, RawFrames, SampleOptions, assemble, encode_frames, encode_still, recording, samples, texture};
use kition_media_isobmff::{self as mp4, Brand, Edit, Mp4Writer, TrackConfig, WriteSample, WriterOptions};
use kition_media_source::wav::write_wav16;
use std::io::{Cursor, sink};

fn raw() -> RawFrames {
    RawFrames { size: [32, 32], fps: 30, count: 3, rgba: false, quality: 14 }
}

fn shot(spec: RawFrames) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    let frame = (spec.size[0] * spec.size[1]) as usize * 3;
    let bytes = [vec![32; frame], vec![128; frame], vec![224; frame]].concat();
    let result = encode_frames(bytes.as_slice(), &mut out, spec).unwrap();
    assert_eq!(result.frames, 3);
    out.into_inner()
}

fn mix(n: usize) -> Mix {
    let pcm: Vec<f32> = (0..n).map(|i| 0.4 * (i as f32 * 0.13).sin()).collect();
    Mix::Wav { wav: write_wav16(&pcm, 1, 48000).into(), bitrate: None }
}

#[test]
fn replace_mix_and_preserve_every_video_sample() {
    let input = shot(raw());
    let hashes = || SampleOptions { hashes: true, ..Default::default() };
    let original = samples(&input, hashes(), sink()).unwrap();
    let mut out = Cursor::new(Vec::new());
    let report = assemble(vec![&input, &input], &mut out, Assembly { mix: Some(mix(9600)), ..Default::default() }).unwrap();
    assert!(report.copied_video);
    assert_eq!((report.frames, report.audio_frames), (6, 9600));
    let data = out.into_inner();
    let video = samples(&data, hashes(), sink()).unwrap();
    assert_eq!(video.track_count, 2);
    assert_eq!(video.packets.len(), 6);
    for (i, p) in video.packets.iter().enumerate() {
        assert_eq!(p.sha256, original.packets[i % 3].sha256);
        assert_eq!(p.pts, i as i64);
    }
    let mut pcm = Vec::new();
    let audio = samples(&data, SampleOptions { format: Format::F32le, ..Default::default() }, &mut pcm).unwrap();
    assert_eq!((audio.sample_rate, audio.channels, audio.frames), (Some(48000), Some(1), 9600));
    assert_eq!(pcm.len(), 9600 * 4);
    assert!(audio.true_peak_dbtp.unwrap() > -15.);
    let wave: Vec<_> = pcm.as_chunks::<4>().0.iter().copied().map(f32::from_le_bytes).collect();
    let error = wave.iter().enumerate().map(|(i, s)| (s - 0.4 * (i as f32 * 0.13).sin()).abs()).sum::<f32>() / 9600.;
    assert!(error < 0.05, "decoded mix shifted or distorted: {error}");
}

// An independent sample table exercises reordered presentation times with
// a two-frame edit. Only the timing is under test, the payload is opaque.
fn table(order: [i32; 3]) -> Vec<u8> {
    let movie = mp4::open(shot(raw())).unwrap();
    let mut config = TrackConfig::new(movie.tracks[0].entries[0].clone(), 15360);
    config.edits.push(Edit { segment_duration: 1536, media_time: 1024, media_rate: 65536 });
    let mut opts = WriterOptions::new(Brand::Mp4);
    opts.movie_timescale = 15360;
    let mut out = Cursor::new(Vec::new());
    let mut mux = Mp4Writer::new(&mut out, opts).unwrap();
    let track = mux.add_track(config).unwrap();
    for (i, frame) in order.into_iter().enumerate() {
        mux.write_sample(
            track,
            WriteSample { data: &[10 + i as u8], duration: 512, composition_offset: (2 + frame - i as i32) * 512, is_sync: i == 0 },
        )
        .unwrap();
    }
    mux.finish_faststart().unwrap();
    out.into_inner()
}

#[test]
fn normalize_different_clocks_and_edit_origins() {
    let a = shot(raw());
    let b = table([0, 2, 1]);
    for (inputs, expected) in [(vec![&a, &b], [0, 1, 2, 3, 5, 4]), (vec![&b, &a], [0, 2, 1, 3, 4, 5])] {
        let mut out = Cursor::new(Vec::new());
        assemble(inputs, &mut out, Assembly::default()).unwrap();
        let r = samples(out.into_inner(), SampleOptions { hashes: true, ..Default::default() }, sink()).unwrap();
        let step = i64::from(r.frame_duration.unwrap());
        assert_eq!(r.packets.iter().map(|p| p.pts).collect::<Vec<_>>(), expected.map(|v| v * step));
    }
}

#[test]
fn reject_clock_gaps_bad_formats_and_incomplete_input() {
    let a = shot(raw());
    for bad in [shot(RawFrames { fps: 24, ..raw() }), shot(RawFrames { size: [48, 32], ..raw() }), table([0, 1, 1]), table([0, 1, 3])] {
        assert!(assemble(vec![&a, &bad], Cursor::new(Vec::new()), Assembly::default()).is_err());
    }
    assert!(assemble(vec![&a], Cursor::new(Vec::new()), Assembly { mix: Some(mix(4799)), ..Default::default() }).is_err());
    for len in [32 * 32 * 9 - 1, 32 * 32 * 9 + 1] {
        assert!(encode_frames(vec![1; len].as_slice(), Cursor::new(Vec::new()), raw()).is_err());
    }
    for spec in [RawFrames { fps: 0, ..raw() }, RawFrames { size: [31, 32], ..raw() }] {
        assert!(encode_frames(&[][..], Cursor::new(Vec::new()), spec).is_err());
    }
}

#[test]
fn scaled_preview_and_frame_selection_use_display_order() {
    let a = shot(raw());
    let mut out = Cursor::new(Vec::new());
    let report = assemble(vec![a], &mut out, Assembly { size: Some([16, 16]), ..Default::default() }).unwrap();
    assert!(!report.copied_video);
    let mut gray = vec![];
    let opts =
        SampleOptions { format: Format::Gray8, start_frame: 1, count: Some(1), crop: Some([1, 1, 12, 12]), size: Some([8, 8]), ..Default::default() };
    let r = samples(out.into_inner(), opts, &mut gray).unwrap();
    assert_eq!(r.size, Some([16, 16]));
    assert_eq!(gray.len(), 64);
    assert!(gray.iter().all(|v| v.abs_diff(128) < 5));
}

#[test]
fn still_alpha_and_recording_resampling() {
    let mut png = vec![];
    let pixels = [12, 34, 56, 78].repeat(8);
    encode_still(pixels.as_slice(), &mut png, [2, 4], true, None).unwrap();
    let mut decoded = vec![];
    texture(&png, SampleOptions { format: Format::Rgba, ..Default::default() }, &mut decoded).unwrap();
    assert_eq!(decoded, pixels);
    let wav = write_wav16(&[0.5; 441], 1, 44100);
    let mut pcm = vec![];
    let opts = SampleOptions { format: Format::F32le, channels: Some(2), sample_rate: Some(48000), ..Default::default() };
    let report = recording("tone.wav", wav.into(), opts, &mut pcm).unwrap();
    assert_eq!(report.frames, 480);
    assert_eq!(pcm.len(), 480 * 8);
    assert!(pcm.as_chunks::<4>().0.iter().all(|&b| (f32::from_le_bytes(b) - 0.35355).abs() < 0.0001));
}

#[test]
fn keep_aac_payloads_and_priming_across_picture_versions() {
    let source = shot(raw());
    let mut first = Cursor::new(Vec::new());
    assemble(vec![&source], &mut first, Assembly { mix: Some(mix(4800)), ..Default::default() }).unwrap();
    let first = first.into_inner();
    let audio = || Some(Mix::Aac(Box::new(first.clone())));
    let mut second = Cursor::new(Vec::new());
    let opts = Assembly { mix: audio(), size: Some([16, 16]), metadata: vec![("©cmt".into(), "credits".into())], ..Default::default() };
    assemble(vec![&source], &mut second, opts).unwrap();
    let second = second.into_inner();
    let picture = samples(&second, SampleOptions::default(), sink()).unwrap();
    assert_eq!(picture.comment.as_deref(), Some("credits"));
    assert_eq!(picture.matrix, Some(1));
    assert_eq!(picture.pixel_format, Some("yuv420p"));
    let audible = |data: &Vec<u8>| {
        let mut pcm = Vec::new();
        let r = samples(data, SampleOptions { format: Format::F32le, hashes: true, ..Default::default() }, &mut pcm).unwrap();
        (r.packets.into_iter().map(|p| (p.pts, p.sha256)).collect::<Vec<_>>(), pcm)
    };
    assert_eq!(audible(&first), audible(&second));
    assert!(assemble(vec![&source, &source], Cursor::new(Vec::new()), Assembly { mix: audio(), ..Default::default() }).is_err());
}

#[test]
fn resize_filter_selects_the_requested_luma_kernel() {
    use kition_media_assembly::Filter;
    let pixels: Vec<u8> = (0..32 * 32).flat_map(|i| [if (i % 32) < 16 { 48 } else { 192 }; 3]).collect();
    let mut out = Cursor::new(Vec::new());
    encode_frames(pixels.as_slice(), &mut out, RawFrames { count: 1, ..raw() }).unwrap();
    let video = out.into_inner();
    let decode = |filter, size| {
        let opts = SampleOptions { format: Format::Gray8, filter, size, ..Default::default() };
        let mut data = vec![];
        samples(&video, opts, &mut data).map(|_| data)
    };
    let size = Some([8, 8]);
    let linear = decode(Some(Filter::Bilinear), size).unwrap();
    assert_eq!(linear, decode(None, size).unwrap());
    let cubic = decode(Some(Filter::Bicubic), size).unwrap();
    assert!(cubic[3] < linear[3] && cubic[4] > linear[4]);
    assert!(decode(Some(Filter::Bicubic), None).is_err());
}
