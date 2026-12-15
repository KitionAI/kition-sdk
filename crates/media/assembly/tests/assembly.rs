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

#[test]
fn captions_gaps_language_and_cover_survive_faststart() {
    use kition_media_assembly::{Captions, Cue};
    let input = shot(raw());
    let mut cover = Vec::new();
    encode_still([255; 12].as_slice(), &mut cover, [2, 2], false, None).unwrap();
    let caption = |at| Captions {
        language: "zho".into(),
        cues: vec![Cue { start_ms: 2, end_ms: 25, text: "第一行\n第二行".into() }, Cue { start_ms: at, end_ms: 99, text: "Another cue".into() }],
    };
    let config = |at| Assembly {
        mix: Some(mix(4800)),
        audio_language: Some("eng".into()),
        captions: Some(caption(at)),
        cover_png: Some(cover.clone()),
        ..Default::default()
    };
    let mut out = Cursor::new(Vec::new());
    assemble(vec![&input], &mut out, config(40)).unwrap();
    let data = out.into_inner();
    let file = mp4::open(&data).unwrap();
    assert_eq!(file.metadata.cover_png, Some(cover.clone()));
    assert_eq!(file.tracks[1].language, "eng");
    assert_eq!(file.tracks[2].kind, mp4::TrackKind::Subtitle);
    assert!(!file.tracks[2].enabled);
    assert_eq!(file.tracks[2].samples.iter().map(|s| s.duration).collect::<Vec<_>>(), [2, 23, 15, 59]);
    let video = samples(&data, SampleOptions::default(), sink()).unwrap();
    assert_eq!(video.captions, Some(caption(40)));
    assert!(assemble(vec![&input], Cursor::new(Vec::new()), config(24)).is_err());
}

#[test]
fn tempo_retains_pitch_and_master_is_sample_aligned() {
    use kition_media_assembly::{Master, master};
    let frames = 48000;
    let data: Vec<_> = (0..frames).flat_map(|i| (0.1 * (std::f32::consts::TAU * 440. * i as f32 / 48000.).sin()).to_le_bytes()).collect();
    for speed in [0.8, 1.2] {
        let mut out = Vec::new();
        let cfg = Master { channels: 1, sample_rate: 48000, tempo: Some(speed), target_lufs: Some(-16.), peak_dbtp: Some(-2.), ..Default::default() };
        let m = master(&*data, &mut out, cfg).unwrap();
        assert_eq!(m.frames, (frames as f64 / speed) as usize);
        assert!((m.integrated_lufs + 16.).abs() < 0.15);
        assert!(m.true_peak_dbtp <= -2.);
        let mut pcm = Vec::new();
        let decoded = recording("out.wav", out.into(), SampleOptions { format: Format::F32le, ..Default::default() }, &mut pcm).unwrap();
        assert_eq!(decoded.frames as usize, m.frames);
        let x: Vec<_> = pcm.as_chunks::<4>().0.iter().copied().map(f32::from_le_bytes).collect();
        let crossings = x.windows(2).filter(|v| v[0] <= 0. && v[1] > 0.).count();
        assert!((crossings as f64 * 48000. / m.frames as f64 - 440.).abs() < 3.);
    }
    let cfg = || Master { channels: 2, sample_rate: 48000, ..Default::default() };
    assert!(master(&data[..5], sink(), cfg()).is_err());
    assert!(master(&[255; 8][..], sink(), cfg()).is_err());
}

#[test]
fn edited_audio_header_must_exactly_account_for_priming() {
    let input = shot(raw());
    let mut out = Cursor::new(Vec::new());
    assemble(vec![&input], &mut out, Assembly { mix: Some(mix(4800)), ..Default::default() }).unwrap();
    let mut file = out.into_inner();
    let offset = file.windows(4).rposition(|s| s == b"mdhd").unwrap() + 20;
    let decode = |data: &[u8]| samples(data, SampleOptions { format: Format::F32le, ..Default::default() }, sink());
    file[offset..offset + 4].copy_from_slice(&4800u32.to_be_bytes());
    assert_eq!(decode(&file).unwrap().frames, 4800);
    file[offset..offset + 4].copy_from_slice(&4799u32.to_be_bytes());
    assert!(decode(&file).is_err());
}

#[test]
fn image_pipe_scales_and_rejects_incomplete_pictures() {
    let mut png = Vec::new();
    encode_still([120; 12].as_slice(), &mut png, [2, 2], false, None).unwrap();
    let packet = [(png.len() as u32).to_be_bytes().as_slice(), png.as_slice()].concat();
    let data = packet.repeat(3);
    let encode = |input: &[u8]| kition_media_assembly::encode_images(input, Cursor::new(Vec::new()), raw());
    let r = encode(&data).unwrap();
    assert_eq!((r.frames, r.width, r.height), (3, 32, 32));
    assert!(encode(&data[..data.len() - 1]).is_err());
    assert!(encode(&packet.repeat(4)).is_err());
}

#[test]
fn black_intervals_are_bounded_by_picture_transitions_and_end_of_movie() {
    use kition_media_assembly::{BlackOptions, black};
    let mut out = Cursor::new(Vec::new());
    let frames: Vec<u8> = [0u8, 0, 225, 0].into_iter().flat_map(|v| [v; 32 * 32 * 3]).collect();
    encode_frames(frames.as_slice(), &mut out, RawFrames { fps: 10, count: 4, ..raw() }).unwrap();
    let bytes = out.into_inner();
    let find = |seconds, threshold| black(&bytes, BlackOptions { seconds, threshold, fraction: None });
    assert_eq!(find(0.1, 0.06).unwrap(), vec![[0., 0.2], [0.3, 0.4]]);
    assert_eq!(find(0.2, 0.06).unwrap(), vec![[0., 0.2]]);
    assert!(find(0., -0.1).is_err());
}

#[test]
fn conversion_preserves_aac_edit_and_rejects_aliased_high_frequencies() {
    let input = shot(raw());
    let pcm: Vec<_> = (0..4800).map(|i| 0.4 * (i as f32 * std::f32::consts::FRAC_PI_2).sin()).collect();
    let wav = write_wav16(&pcm, 1, 48000);
    let mut out = Cursor::new(Vec::new());
    let mix = Mix::Wav { wav: wav.into(), bitrate: None };
    assemble(vec![&input], &mut out, Assembly { mix: Some(mix), ..Default::default() }).unwrap();
    let bytes = out.into_inner();
    let mut pcm = Vec::new();
    let report =
        samples(&bytes, SampleOptions { format: Format::F32le, sample_rate: Some(16000), channels: Some(2), ..Default::default() }, &mut pcm)
            .unwrap();
    assert_eq!((report.sample_rate, report.channels, report.frames), (Some(16000), Some(2), 1600));
    assert_eq!(pcm.len(), 1600 * 8);
    for frame in pcm.as_chunks::<8>().0.iter().skip(150).take(1250) {
        assert_eq!(&frame[..4], &frame[4..]);
        assert!(f32::from_le_bytes(frame[..4].try_into().unwrap()).abs() < 0.015);
    }
}

#[test]
fn timeline_curves_share_the_output_clock_and_reused_sources_decode_once() {
    use kition_media_assembly::{AudioCue, Master, MixPlan, mix};
    let cfg = Master { sample_rate: 8000, channels: 1, bits: Some(16), ..Default::default() };
    let a = AudioCue {
        file: "a".into(),
        at: 0.1,
        offset: 0.1,
        duration: Some(0.4),
        rate: Some(2.),
        fade_in: 0.1,
        fade_out: 0.1,
        envelope: vec![[0., 0.], [0.2, 1.]],
        dips: vec![[0.2, 0.01, 0.5]],
        ..Default::default()
    };
    let b = AudioCue { file: "a".into(), at: 0.25, duration: Some(0.2), offset: 0.1, gain: Some(0.25), ..Default::default() };
    let mut calls = 0;
    let mut wav = Vec::new();
    let report = mix(
        MixPlan { duration: 0.6, cues: vec![a, b] },
        |name, hz, ch| {
            calls += 1;
            assert_eq!((name, hz, ch), ("a", 8000, 1));
            let mut src = vec![0.5; 8000];
            src[..800].fill(0.);
            Ok(src)
        },
        &mut wav,
        cfg,
    )
    .unwrap();
    assert_eq!(calls, 1);
    assert_eq!(report.frames, 4800);
    for (ms, want) in [(0, 0.), (150, 0.0625), (200, 0.25), (300, 0.375), (400, 0.625), (450, 0.25), (500, 0.)] {
        let at = 44 + ms * 8 * 2;
        let value = i16::from_le_bytes([wav[at], wav[at + 1]]) as f32 / 32768.;
        assert!((value - want).abs() < 0.0001, "{ms} ms: {value}");
    }
}

#[test]
fn an_explicit_empty_cue_list_makes_a_timed_silent_stereo_track() {
    use kition_media_assembly::{Master, MixPlan, mix};
    let mut wav = Vec::new();
    let cfg = Master { sample_rate: 48000, channels: 2, ..Default::default() };
    let report = mix(MixPlan { duration: 1. / 30., cues: vec![] }, |_, _, _| panic!("silent timeline has no sources"), &mut wav, cfg).unwrap();
    assert_eq!(report.frames, 1600);
    assert_eq!(wav.len(), 44 + 1600 * 2 * 3);
    assert!(wav[44..].iter().all(|&b| b == 0));
}

#[test]
fn silent_aac_roundtrip_outputs_zero_pcm_bytes() {
    let input = shot(raw());
    let wav = write_wav16(&vec![0.; 9600], 2, 48000);
    let mix = Mix::Wav { wav: wav.into(), bitrate: Some(96000) };
    let mut out = Cursor::new(Vec::new());
    assemble(vec![&input], &mut out, Assembly { mix: Some(mix), ..Default::default() }).unwrap();
    let mut pcm = Vec::new();
    let report = samples(out.into_inner(), SampleOptions { format: Format::F32le, ..Default::default() }, &mut pcm).unwrap();
    assert_eq!(report.frames, 4800);
    assert_eq!(pcm.len(), 9600 * 4);
    assert!(pcm.iter().all(|&v| v == 0));
}

#[test]
fn cut_reorders_ranges_and_keeps_the_picture_clock_across_cards() {
    use kition_media_assembly::{Card, Cut, cut};
    let input = shot(raw());
    let mut png = Vec::new();
    encode_still([255; 32 * 32 * 3].as_slice(), &mut png, [32, 32], false, None).unwrap();
    let spec = Cut {
        sections: Some(vec![[2, 1], [0, 2]]),
        intro: Some(Card { file: "first".into(), frames: 2, fade_in: 2, fade_out: 0 }),
        outro: Some(Card { file: "last".into(), frames: 1, fade_in: 0, fade_out: 1 }),
        ..Default::default()
    };
    let mut file = Cursor::new(Vec::new());
    let report = cut(&input, &mut file, spec, |_| Ok(png.clone())).unwrap();
    assert_eq!(report.frames, 6);
    assert_eq!(report.duration, 0.2);
    let mut images = Vec::new();
    samples(file.into_inner(), SampleOptions { format: Format::Gray8, ..Default::default() }, &mut images).unwrap();
    assert_eq!(images.len(), 6 * 32 * 32);
    for (frame, want) in images.as_chunks::<1024>().0.iter().zip([0, 128, 224, 32, 128, 255]) {
        assert!(frame.iter().all(|v| v.abs_diff(want) < 4), "{}, expected {want}", frame[0]);
    }
    let bad = Cut { sections: Some(vec![[2, 2]]), ..Default::default() };
    assert!(cut(&input, Cursor::new(Vec::new()), bad, |_| Ok(Vec::new())).is_err());
}

#[test]
fn review_grid_honors_order_gaps_and_short_or_partial_raw_input() {
    use kition_media_assembly::{Sheet, raw_sheet, sheet};
    let spec =
        || Sheet { size: Some([8, 6]), cols: 2, rows: 2, padding: 2, margin: 1, background: [20, 30, 40], frames: Some(vec![2, 0, 2]), source: None };
    let input = shot(raw());
    let mut png = Vec::new();
    assert_eq!(sheet(&input, spec(), false, &mut png).unwrap(), [20, 16]);
    let image = image::load_from_memory(&png).unwrap().into_rgb8();
    assert_eq!(image.get_pixel(0, 0).0, [20, 30, 40]);
    assert_eq!(image.get_pixel(9, 3).0, [20, 30, 40]);
    assert_eq!(image.get_pixel(14, 12).0, [20, 30, 40]);
    assert_eq!(image.get_pixel(2, 3), image.get_pixel(2, 11));
    assert!(image.get_pixel(2, 3).0[0] > 200 && image.get_pixel(12, 3).0[0] < 50);
    let raw = || Sheet { source: Some([2, 2]), frames: None, ..spec() };
    let mut jpeg = Vec::new();
    raw_sheet([220; 16].as_slice(), raw(), true, &mut jpeg).unwrap();
    assert_eq!(image::guess_format(&jpeg).unwrap(), image::ImageFormat::Jpeg);
    assert_eq!(image::load_from_memory(&jpeg).unwrap().into_rgb8().dimensions(), (20, 16));
    for n in [0, 15, 17, 80] {
        assert!(raw_sheet(vec![0; n].as_slice(), raw(), false, sink()).is_err());
    }
}

#[test]
fn movie_writer_interleaves_audio_and_checks_the_frame_count() {
    use kition_media_assembly::MovieWriter;
    let spec = RawFrames { rgba: true, ..raw() };
    let mut out = Cursor::new(Vec::new());
    let mut writer = MovieWriter::new(&mut out, &spec, Some(mix(4800))).unwrap();
    assert!(writer.push(&[0; 4]).is_err());
    for luma in [32, 128, 224] {
        writer.push(&[luma; 32 * 32 * 4]).unwrap();
    }
    assert!(writer.push(&[0; 32 * 32 * 4]).is_err());
    let report = writer.finish().unwrap();
    assert_eq!((report.frames, report.audio_frames), (3, 4800));
    let data = out.into_inner();
    let audio = samples(&data, SampleOptions { format: Format::F32le, ..Default::default() }, sink()).unwrap();
    assert_eq!((audio.frames, audio.track_count), (4800, 2));
    assert!(audio.true_peak_dbtp.unwrap() > -15.);
    let mut short = MovieWriter::new(Cursor::new(Vec::new()), &spec, None).unwrap();
    short.push(&[0; 32 * 32 * 4]).unwrap();
    assert!(short.finish().is_err());
    assert!(MovieWriter::new(Cursor::new(Vec::new()), &spec, Some(mix(4799))).is_err());
}

#[test]
fn soundtrack_tracks_source_and_repeating_cues_on_the_movie_clock() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use kition_media_assembly::{AudioCue, MovieWriter, Soundtrack, clip_sound};
    use serde_json::json;
    let Mix::Wav { wav, .. } = mix(1200) else { unreachable!() };
    let data = STANDARD.encode(wav);
    let mut track = Soundtrack::new(3, 30, &json!({"audio":[{"data":data, "at":0.025,"gain":0.5,"duration":0.05,"loop":true}]})).unwrap();
    assert!(track.source_audio());
    let decoded = |wav| {
        let mut out = Vec::new();
        recording("cue.wav", wav, SampleOptions { format: Format::F32le, ..Default::default() }, &mut out).unwrap();
        out.as_chunks::<4>().0.iter().copied().map(f32::from_le_bytes).collect::<Vec<_>>()
    };
    let Mix::Wav { wav, .. } = track.finish().unwrap().unwrap() else { unreachable!() };
    let pcm = decoded(wav.clone());
    assert_eq!(pcm.len(), 9600);
    let peak = |s: &[f32]| s.iter().map(|v| v.abs()).fold(0f32, f32::max);
    assert!(peak(&pcm[..2400]) < 0.001 && peak(&pcm[7200..]) < 0.001);
    for block in pcm[2400..7200].as_chunks::<2400>().0 {
        // Centre-panned mono preserves power across the two output channels.
        assert!((peak(block) * std::f32::consts::SQRT_2 - 0.2).abs() < 0.0001);
    }
    let mut out = Cursor::new(Vec::new());
    let mut writer = MovieWriter::new(&mut out, &raw(), Some(Mix::Wav { wav, bitrate: None })).unwrap();
    for n in [12, 56, 126] {
        writer.push(&[n; 32 * 32 * 3]).unwrap();
    }
    assert_eq!(writer.finish().unwrap().audio_frames, 4800);
    let sound = clip_sound("clip.mp4", out.into_inner().into(), 0.1).unwrap();
    track = Soundtrack::new(1, 29, &json!({})).unwrap();
    track.add("clip.wav", sound, AudioCue { offset: 0.03, ..Default::default() }, false).unwrap();
    let Mix::Wav { wav, .. } = track.finish().unwrap().unwrap() else { unreachable!() };
    let pcm = decoded(wav);
    assert_eq!(pcm.len(), 1655 * 2);
    assert!(peak(&pcm) > 0.08);
    let muted = Soundtrack::new(3, 30, &json!({"sourceAudio":false})).unwrap();
    assert!(!muted.source_audio());
    assert!(muted.finish().unwrap().is_none());
    for cue in [
        json!({"data":data,"gain":10}),
        json!({"data":data,"offset":-1}),
        json!({"data":data,"at":0.2}),
        json!({"data":data,"bogus":true}),
        json!({"path":"a.wav"}),
        json!({"data":"AA=="}),
    ] {
        assert!(Soundtrack::new(3, 30, &json!({"audio":[cue]})).and_then(Soundtrack::finish).is_err());
    }
}

#[test]
fn soundtrack_frame_cues_retain_loop_phase_and_gain_in_an_excerpt() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use kition_media_assembly::Soundtrack;
    use serde_json::json;
    let Mix::Wav { wav, .. } = mix(1321) else { unreachable!() };
    let data = STANDARD.encode(wav);
    let options = json!({"audio":[
        {"frame":10,"data":data,"name":"a.wav","offset":0.005,"duration":0.25,"fadeIn":0.1,"fadeOut":0.14,"loop":true},
        {"frame":13,"wav":data,"gain":0.25},
        {"frame":30,"wav":data}
    ]});
    let render = |first, count| {
        let track = Soundtrack::from_frames(count, 24, first, &options).unwrap();
        let Mix::Wav { wav, .. } = track.finish().unwrap().unwrap() else { unreachable!() };
        let mut out = Vec::new();
        recording("cue.wav", wav, SampleOptions { format: Format::F32le, ..Default::default() }, &mut out).unwrap();
        out.as_chunks::<4>().0.iter().copied().map(f32::from_le_bytes).collect::<Vec<_>>()
    };
    let full = render(9, 9);
    let slice = render(11, 4);
    assert_eq!(slice.len(), 16000);
    assert!(slice.iter().any(|s| s.abs() > 0.2));
    assert!(slice.iter().zip(&full[8000..24000]).all(|(a, b)| (a - b).abs() < 0.0001));
    assert!(Soundtrack::from_frames(2, 24, 17, &json!({"audio":[{"frame":10,"wav":data,"duration":0.1}]})).unwrap().finish().unwrap().is_none());
    for cue in [
        json!({"frame":1,"wav":data,"data":data}),
        json!({"frame":1,"wav":"AQID"}),
        json!({"frame":0.5,"wav":data}),
        json!({"frame":1,"at":0.1,"wav":data}),
        json!({"data":data}),
        json!({"frame":7,"wav":data,"duration":-1}),
    ] {
        assert!(Soundtrack::from_frames(3, 24, 1, &json!({"audio":[cue]})).and_then(Soundtrack::finish).is_err());
    }
}
