//! The timeline-level behaviour of the formats: the caller's ids, the typed fixed properties,
//! effects read through the kit's catalogue, the producer each format names, and the kit's
//! extension values in OpenTimelineIO.

use kition_media_interchange::{ExportOptions, Format, Report, export, import};
use kition_media_source::{AudioStreamInfo, MediaInfo, MediaKind, VideoStreamInfo};
use kition_media_time::{FrameRate, TICKS_PER_SECOND, Tick};
use kition_media_timeline::{
    BlendMode, Catalog, Clip, Effect, EffectKind, FixedEnabled, Interpolation, ItemKind, Keyframe, Label, Media, MediaSource, Param, Point, Producer,
    Property, Sequence, StandardTransition, Timeline, Track, TrackKind, Transform, Transition, TransitionAlign, Value, WipeFrom,
};
use serde_json::json;

const RATE: FrameRate = FrameRate::FPS_25;

fn producer() -> Producer {
    Producer { name: "Test Kit".into(), namespace: "test-kit".into(), version: "1.2.3".into() }
}

fn other_producer() -> Producer {
    Producer { name: "Other Kit".into(), namespace: "other-kit".into(), version: "9".into() }
}

fn param(id: &str, label: &str, v: f64) -> Param {
    Param { id: id.into(), label: label.into(), default: Value::Number(0.0), value: Property::number(v) }
}

fn effect(id: &str, name: &str, kind: EffectKind, params: Vec<Param>) -> Effect {
    Effect { id: id.into(), name: name.into(), category: vec!["Video Effects".into(), "Blur".into()], kind, enabled: true, params, ext: None }
}

/// A kit that knows one effect, `blur`, and a dissolve and a crossfade.
struct TestCatalog;

impl Catalog for TestCatalog {
    fn effect(&self, id: &str) -> Option<Effect> {
        (id == "blur").then(|| effect("blur", "Soft Blur", EffectKind::Video, vec![param("amount", "Amount", 0.0)]))
    }

    fn effect_named(&self, name: &str) -> Option<Effect> {
        match name.to_ascii_lowercase().as_str() {
            "soft blur" => Some(effect("blur", "Soft Blur", EffectKind::Video, vec![param("amount", "Amount", 0.0)])),
            "mix" => Some(self.transition(StandardTransition::CrossDissolve)),
            "fade" => Some(self.transition(StandardTransition::ConstantPower)),
            _ => None,
        }
    }

    fn transition(&self, standard: StandardTransition) -> Effect {
        match standard {
            StandardTransition::ConstantPower | StandardTransition::ConstantGain | StandardTransition::ExponentialFade => {
                effect("fade", "Fade", EffectKind::AudioTransition, vec![])
            }
            _ => effect("mix", "Mix", EffectKind::VideoTransition, vec![]),
        }
    }
}

fn info(name: &str) -> MediaInfo {
    MediaInfo {
        name: name.into(),
        kind: MediaKind::Movie,
        duration: Tick(60 * TICKS_PER_SECOND),
        video: Some(VideoStreamInfo {
            width: 1920,
            height: 1080,
            frame_rate: RATE,
            par: (1, 1),
            codec: String::new(),
            pixel_format: String::new(),
            color: Default::default(),
            has_alpha: false,
            bitrate: None,
            hdr: None,
        }),
        audio_streams: vec![AudioStreamInfo { sample_rate: 48_000, channels: 2, codec: String::new(), bits_per_sample: Some(16) }],
        container: String::new(),
        start_timecode: None,
        file_size: None,
    }
}

/// A sequence (id 100) with a picture clip (300) and its sound (301) on V1 and A1, a second
/// picture clip (302) after it with a dissolve (400) between them. Media is item 200.
fn timeline() -> Timeline {
    let mut t = Timeline::new("Project");
    t.items.insert(
        200,
        kition_media_timeline::Item {
            id: 200,
            name: "shot.mov".into(),
            label: Label::Iris,
            kind: ItemKind::Media(Media::new(MediaSource::File { path: "/media/shot.mov".into() }, info("shot.mov"))),
        },
    );
    let mut seq = Sequence::new(1920, 1080, RATE, false);
    let mut v = Track::new(110, TrackKind::Video, "Video 1".into());
    let s = |f: i64| RATE.tick_of(f);
    let mut a_clip = Clip::new(300, 200, "Shot", Label::Iris, s(0), s(50), s(10));
    a_clip.link = Some(1);
    let b_clip = Clip::new(302, 200, "Shot B", Label::Iris, s(50), s(50), s(200));
    v.clips = vec![a_clip.clone(), b_clip];
    v.transitions.push(Transition {
        id: 400,
        effect: effect("mix", "Mix", EffectKind::VideoTransition, vec![]),
        standard: Some(StandardTransition::CrossDissolve),
        start: s(45),
        duration: s(10),
        from: Some(300),
        to: Some(302),
        align: TransitionAlign::CenterAtCut,
        reverse: false,
        ext: None,
    });
    let mut a = Track::new(120, TrackKind::Audio, "Audio 1".into());
    let mut sound = Clip::new(301, 200, "Shot", Label::Iris, s(0), s(50), s(10));
    sound.link = Some(1);
    a.clips.push(sound);
    seq.video_tracks.push(v);
    seq.audio_tracks.push(a);
    t.items.insert(100, kition_media_timeline::Item { id: 100, name: "Edit".into(), label: Label::Forest, kind: ItemKind::Sequence(Box::new(seq)) });
    t.next_id = 1000;
    t
}

fn exported(t: &Timeline, format: Format) -> (Vec<u8>, Report) {
    export(t, 100, format, &ExportOptions::default(), &producer()).unwrap_or_else(|e| panic!("{format:?}: {e}"))
}

fn utf16(s: &str) -> Vec<u8> {
    s.encode_utf16().flat_map(u16::to_le_bytes).collect()
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

#[test]
fn every_format_names_the_producer_it_is_given() {
    let t = timeline();
    let (aaf, _) = exported(&t, Format::Aaf);
    assert!(contains(&aaf, &utf16("Test Kit")) && contains(&aaf, &utf16("1.2.3")), "AAF identification");
    assert!(contains(&aaf, &utf16("Test Kit Effect")), "AAF keeps the transition's effect id under the producer's tag");
    let (omf, _) = exported(&t, Format::Omf);
    assert!(contains(&omf, b"Test Kit") && contains(&omf, b"1.2.3"), "OMF identification");
    let (otio, _) = exported(&t, Format::Otio);
    let otio = String::from_utf8(otio).unwrap();
    assert!(otio.contains("\"test-kit\""), "OTIO metadata key");
    for (format, bytes) in [(Format::Aaf, aaf.clone()), (Format::Omf, omf), (Format::Otio, otio.into_bytes())] {
        assert!(!contains(&bytes, b"Kition") && !contains(&bytes, &utf16("Kition")), "{format:?} names no other product");
    }
}

#[test]
fn the_callers_ids_are_kept_and_a_reader_counts_its_own() {
    let t = timeline();
    let (otio, _) = exported(&t, Format::Otio);
    let doc: serde_json::Value = serde_json::from_slice(&otio).unwrap();
    assert_eq!(doc["metadata"]["test-kit"]["item"], json!(100), "the sequence's id is written");
    let (read, report) = import(&otio, Format::Otio, None, &producer(), &TestCatalog).unwrap();
    assert!(!report.has_warnings(), "{report}");
    let seq_id = read.sequences[0];
    assert!(seq_id >= 1 && seq_id < read.next_id);
    let mut ids: Vec<u64> = read.items.keys().copied().collect();
    let seq = read.sequence(seq_id).unwrap();
    for t in seq.all_tracks() {
        ids.push(t.id);
        ids.extend(t.clips.iter().map(|c| c.id));
        ids.extend(t.transitions.iter().map(|x| x.id));
    }
    let n = ids.len();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), n, "every id is unique");
    assert!(ids.iter().all(|&i| i >= 1 && i < read.next_id), "ids are counted from 1: {ids:?}, next {}", read.next_id);
    // the linked picture and sound stay linked
    let v = &seq.video_tracks[0].clips[0];
    let a = &seq.audio_tracks[0].clips[0];
    assert!(v.link.is_some() && v.link == a.link);
}

#[test]
fn fixed_properties_are_typed_through_final_cut_pro_7_xml() {
    let mut t = timeline();
    let seq = t.sequence_mut(100).unwrap();
    let c = &mut seq.video_tracks[0].clips[0];
    c.transform.scale = Property::number(0.5);
    c.transform.rotation = Property::number(15.0);
    c.opacity = Property::number(0.25);
    c.blend = BlendMode::Screen;
    let a = &mut seq.audio_tracks[0].clips[0];
    a.volume = Property::number(-6.0);
    let (xml, _) = exported(&t, Format::Fcp7Xml);
    let (read, _) = import(&xml, Format::Fcp7Xml, None, &producer(), &TestCatalog).unwrap();
    let seq = read.sequence(read.sequences[0]).unwrap();
    let c = &seq.video_tracks[0].clips[0];
    assert_eq!(c.transform.scale.value, Value::Number(0.5));
    assert_eq!(c.transform.rotation.value, Value::Number(15.0));
    assert_eq!(c.opacity.value, Value::Number(0.25));
    assert_eq!(c.blend, BlendMode::Screen);
    let a = &seq.audio_tracks[0].clips[0];
    let db = a.volume.value.as_f64().unwrap();
    assert!((db + 6.0).abs() < 1e-6, "{db}");
}

#[test]
fn effects_are_read_through_the_kits_catalogue() {
    let mut t = timeline();
    t.sequence_mut(100).unwrap().video_tracks[0].clips[0].effects.push(effect(
        "blur",
        "Soft Blur",
        EffectKind::Video,
        vec![param("amount", "Amount", 7.0)],
    ));
    let (xml, _) = exported(&t, Format::Fcp7Xml);
    let (read, report) = import(&xml, Format::Fcp7Xml, None, &producer(), &TestCatalog).unwrap();
    let c = &read.sequence(read.sequences[0]).unwrap().video_tracks[0].clips[0];
    assert_eq!(c.effects.len(), 1, "{report}");
    assert_eq!(c.effects[0].id, "blur");
    assert_eq!(c.effects[0].param("amount").map(|p| p.value.value.clone()), Some(Value::Number(7.0)));

    /// A kit without effects.
    struct Bare;
    impl Catalog for Bare {
        fn effect(&self, _: &str) -> Option<Effect> {
            None
        }
        fn effect_named(&self, _: &str) -> Option<Effect> {
            None
        }
        fn transition(&self, standard: StandardTransition) -> Effect {
            TestCatalog.transition(standard)
        }
    }
    let (read, report) = import(&xml, Format::Fcp7Xml, None, &producer(), &Bare).unwrap();
    assert!(read.sequence(read.sequences[0]).unwrap().video_tracks[0].clips[0].effects.is_empty());
    assert!(report.mentions("Soft Blur"), "an effect the kit does not know is reported: {report}");
}

#[test]
fn extension_values_ride_along_in_open_timeline_io_for_their_producer_only() {
    let mut t = timeline();
    t.sequence_mut(100).unwrap().video_tracks[0].clips[0].ext = Some(json!({"custom": 7}));
    let (otio, _) = exported(&t, Format::Otio);
    let (read, _) = import(&otio, Format::Otio, None, &producer(), &TestCatalog).unwrap();
    let c = &read.sequence(read.sequences[0]).unwrap().video_tracks[0].clips[0];
    assert_eq!(c.ext.as_ref().and_then(|e| e.get("custom")), Some(&json!(7)));
    let (read, _) = import(&otio, Format::Otio, None, &other_producer(), &TestCatalog).unwrap();
    let c = &read.sequence(read.sequences[0]).unwrap().video_tracks[0].clips[0];
    assert_eq!(c.ext, None, "another producer's metadata is not read");
}

/// A property animated over the clip: `a` at its start, `b` a second in, through every way a
/// keyframe can leave (the static value is `a`).
fn animated(a: Value, b: Value, interpolation: Interpolation) -> Property {
    let mut k0 = Keyframe::new(Tick(0), a.clone());
    k0.interpolation = interpolation;
    k0.out_influence = 0.6;
    let mut k1 = Keyframe::new(Tick(TICKS_PER_SECOND + 17), b);
    k1.interpolation = Interpolation::Hold;
    k1.in_influence = 0.2;
    Property { value: a, keyframes: vec![k0, k1] }
}

#[test]
fn every_typed_member_round_trips_through_open_timeline_io_without_extension_values() {
    let mut t = timeline();
    let rate = FrameRate::FPS_29_97;
    let seq = t.sequence_mut(100).unwrap();
    seq.width = 1280;
    seq.height = 720;
    seq.frame_rate = rate;
    seq.par = (10, 11);
    seq.sample_rate = 96_000;
    seq.drop_frame = true;
    seq.start_timecode = 107_892;
    seq.extent = Some(Tick(40 * TICKS_PER_SECOND + 3));
    let c = &mut seq.video_tracks[0].clips[0];
    c.transform = Transform {
        enabled: false,
        position: animated(Value::Point(Point::new(100.5, -20.0)), Value::Point(Point::new(640.0, 360.0)), Interpolation::Bezier),
        scale: animated(Value::Number(0.5), Value::Number(1.25), Interpolation::EaseIn),
        scale_width: animated(Value::Number(0.75), Value::Number(2.0), Interpolation::EaseOut),
        uniform_scale: false,
        rotation: animated(Value::Number(-12.5), Value::Number(90.0), Interpolation::AutoBezier),
        origin: animated(Value::Point(Point::new(3.0, 4.0)), Value::Point(Point::new(-8.0, 9.5)), Interpolation::ContinuousBezier),
        anti_flicker: animated(Value::Number(0.1), Value::Number(0.9), Interpolation::Linear),
    };
    c.opacity = animated(Value::Number(0.25), Value::Number(0.8), Interpolation::Hold);
    c.blend = BlendMode::Screen;
    c.time_remap = animated(Value::Number(1.0), Value::Number(0.5), Interpolation::Linear);
    c.volume = animated(Value::Number(-6.0), Value::Number(2.5), Interpolation::Linear);
    c.channel_volume = [
        animated(Value::Number(-3.0), Value::Number(-1.0), Interpolation::Linear),
        animated(Value::Number(1.5), Value::Number(-4.0), Interpolation::Bezier),
    ];
    c.pan = animated(Value::Number(-0.5), Value::Number(0.75), Interpolation::Linear);
    c.gain = 4.5;
    c.scale_to_frame = true;
    c.source_channels = vec![1, 0];
    c.effects.push(Effect {
        id: "glow".into(),
        name: "Glow".into(),
        category: vec!["Video Effects".into(), "Stylize".into()],
        kind: EffectKind::Video,
        enabled: false,
        params: vec![
            Param {
                id: "amount".into(),
                label: "Amount".into(),
                default: Value::Number(0.0),
                value: animated(Value::Number(2.0), Value::Number(7.0), Interpolation::Bezier),
            },
            Param {
                id: "centre".into(),
                label: "Centre".into(),
                default: Value::Point(Point::new(0.0, 0.0)),
                value: Property::new(Value::Point(Point::new(12.0, 34.0))),
            },
            Param {
                id: "tint".into(),
                label: "Tint".into(),
                default: Value::Color([1.0, 1.0, 1.0, 1.0]),
                value: Property::new(Value::Color([0.25, 0.5, 0.125, 1.0])),
            },
            Param { id: "invert".into(), label: "Invert".into(), default: Value::Bool(false), value: Property::new(Value::Bool(true)) },
            Param {
                id: "mode".into(),
                label: "Mode".into(),
                default: Value::Choice { word: "soft".into(), options: vec!["soft".into(), "hard".into()] },
                value: Property::new(Value::Choice { word: "hard".into(), options: vec!["soft".into(), "hard".into()] }),
            },
            Param {
                id: "caption".into(),
                label: "Caption".into(),
                default: Value::Text(String::new()),
                value: Property::new(Value::Text("hello".into())),
            },
            Param {
                id: "curve".into(),
                label: "Curve".into(),
                default: Value::Curve(vec![]),
                value: Property::new(Value::Curve(vec![[0.0, 0.1], [1.0, 0.9]])),
            },
        ],
        ext: None,
    });
    let want_clip = c.clone();
    let x = &mut seq.video_tracks[0].transitions[0];
    x.standard = Some(StandardTransition::Wipe(WipeFrom::North));
    x.effect = effect("edge", "Edge Sweep", EffectKind::VideoTransition, vec![param("feather", "Feather", 0.3)]);
    let want_transition = x.clone();
    let want_seq = seq.clone();

    let (otio, report) = exported(&t, Format::Otio);
    assert!(!report.has_warnings(), "{report}");
    let (read, report) = import(&otio, Format::Otio, None, &producer(), &TestCatalog).unwrap();
    assert!(!report.has_warnings(), "{report}");
    let got = read.sequence(read.sequences[0]).unwrap();
    assert_eq!(
        (got.width, got.height, got.frame_rate, got.par, got.sample_rate, got.drop_frame, got.start_timecode, got.extent),
        (
            want_seq.width,
            want_seq.height,
            want_seq.frame_rate,
            want_seq.par,
            want_seq.sample_rate,
            want_seq.drop_frame,
            want_seq.start_timecode,
            want_seq.extent
        ),
        "sequence settings"
    );
    assert_eq!(got.ext, None);
    let c = &got.video_tracks[0].clips[0];
    let mut want = want_clip;
    (want.id, want.item, want.link) = (c.id, c.item, c.link);
    assert_eq!(c, &want, "every typed member of the clip");
    let x = &got.video_tracks[0].transitions[0];
    let mut want = want_transition;
    (want.id, want.from, want.to) = (x.id, x.from, x.to);
    assert_eq!(x, &want, "the transition's effect and the standard transition it is");

    // A clip left at its defaults stays there: automatic points stay automatic.
    let d = &got.video_tracks[0].clips[1];
    assert!(d.transform.position.value.as_point().is_some_and(Point::is_auto) && d.transform.origin.value.as_point().is_some_and(Point::is_auto));
    let blank = Clip::new(d.id, d.item, &d.name, d.label, d.start, d.duration, d.source_in);
    assert_eq!(format!("{:?}", d), format!("{:?}", Clip { link: d.link, ..blank }));
}

/// What the timeline types is no product's own: a kit reads it from another kit's OpenTimelineIO
/// document. The ids, the effect descriptions and the extension values stay their producer's.
#[test]
fn typed_members_are_read_from_another_producers_open_timeline_io() {
    let mut t = timeline();
    let seq = t.sequence_mut(100).unwrap();
    (seq.width, seq.height, seq.par, seq.sample_rate) = (1280, 720, (10, 11), 96_000);
    seq.ext = Some(json!({"own": 1}));
    seq.markers.push(kition_media_timeline::Marker {
        id: 500,
        start: Tick(3),
        duration: Tick(7),
        name: "Act".into(),
        comment: String::new(),
        kind: kition_media_timeline::MarkerKind::Chapter,
        color: Label::Forest,
    });
    let v = &mut seq.video_tracks[0];
    (v.locked, v.ext) = (true, Some(json!({"own": 2})));
    let c = &mut v.clips[0];
    c.transform.position = animated(Value::Point(Point::new(100.5, -20.0)), Value::Point(Point::new(640.0, 360.0)), Interpolation::Bezier);
    c.transform.scale = Property::number(0.5);
    c.transform.rotation = Property::number(15.0);
    c.opacity = Property::number(0.25);
    c.blend = BlendMode::Screen;
    c.label = Label::Teal;
    c.effects.push(effect("glow", "Glow", EffectKind::Video, vec![param("amount", "Amount", 7.0)]));
    let want = c.clone();
    let x = &mut v.transitions[0];
    x.standard = Some(StandardTransition::Wipe(WipeFrom::North));
    x.effect = effect("edge", "Edge Sweep", EffectKind::VideoTransition, vec![]);
    let a = &mut seq.audio_tracks[0];
    a.volume = -3.0;
    a.clips[0].volume = Property::number(-6.0);
    a.clips[0].gain = 4.5;

    let (otio, _) = exported(&t, Format::Otio);
    let (read, report) = import(&otio, Format::Otio, None, &other_producer(), &TestCatalog).unwrap();
    let got = read.sequence(read.sequences[0]).unwrap();
    assert_eq!((got.width, got.height, got.par, got.sample_rate), (1280, 720, (10, 11), 96_000));
    let m = &got.markers[0];
    assert_eq!((m.start, m.duration, m.kind, m.color), (Tick(3), Tick(7), kition_media_timeline::MarkerKind::Chapter, Label::Forest));
    let v = &got.video_tracks[0];
    assert!(v.locked);
    let c = &v.clips[0];
    assert_eq!((&c.transform.position, &c.transform.scale), (&want.transform.position, &want.transform.scale));
    assert_eq!((&c.transform.rotation, &c.opacity, c.blend, c.label), (&want.transform.rotation, &want.opacity, want.blend, want.label));
    let a = &got.audio_tracks[0];
    assert_eq!((a.volume, a.clips[0].volume.clone(), a.clips[0].gain), (-3.0, Property::number(-6.0), 4.5));
    assert!(c.link.is_some() && c.link == a.clips[0].link, "linked picture and sound stay linked");

    // Only its producer knows an effect by its description; a standard transition is the reader's own.
    assert!(c.effects.is_empty() && report.mentions("glow"), "{report}");
    let x = &v.transitions[0];
    assert_eq!((x.effect.id.as_str(), x.standard), ("mix", Some(StandardTransition::Wipe(WipeFrom::North))));
    assert_eq!((&got.ext, &v.ext, &c.ext), (&None, &None, &None), "another producer's own data is not read");
}

/// Two nested sequences of one name are two sequences for a reader that is not their producer too,
/// and one played twice is one.
#[test]
fn nested_sequences_of_one_name_stay_apart_for_another_producer() {
    let mut t = timeline();
    let mut nested = |id: u64, source: i64| {
        let mut seq = Sequence::new(640, 360, RATE, false);
        let mut v = Track::new(id + 1, TrackKind::Video, "Video 1".into());
        v.clips.push(Clip::new(id + 2, 200, "Shot", Label::Iris, Tick(0), RATE.tick_of(20), RATE.tick_of(source)));
        seq.video_tracks.push(v);
        t.items.insert(id, kition_media_timeline::Item { id, name: "Inner".into(), label: Label::Forest, kind: ItemKind::Sequence(Box::new(seq)) });
    };
    nested(600, 0);
    nested(700, 40);
    let track = &mut t.sequence_mut(100).unwrap().video_tracks[0];
    track.transitions.clear();
    track.clips = [600, 700, 600]
        .into_iter()
        .zip(0i64..)
        .map(|(item, i)| Clip::new(800 + i as u64, item, "Inner", Label::Iris, RATE.tick_of(i * 20), RATE.tick_of(20), Tick(0)))
        .collect();
    let (otio, _) = exported(&t, Format::Otio);
    for reader in [producer(), other_producer()] {
        let (read, _) = import(&otio, Format::Otio, None, &reader, &TestCatalog).unwrap();
        let clips = &read.sequence(read.sequences[0]).unwrap().video_tracks[0].clips;
        assert_eq!(clips[0].item, clips[2].item, "{}", reader.name);
        assert_ne!(clips[0].item, clips[1].item, "{}", reader.name);
        let source = |c: &Clip| read.sequence(c.item).unwrap().video_tracks[0].clips[0].source_in;
        assert_eq!((source(&clips[0]), source(&clips[1])), (Tick(0), RATE.tick_of(40)), "{}", reader.name);
    }
}

/// A muted track and a fixed effect that is switched off stay so for another kit, with the values
/// that do not apply for now.
#[test]
fn a_muted_track_and_switched_off_fixed_effects_are_typed_in_open_timeline_io() {
    let mut t = timeline();
    let seq = t.sequence_mut(100).unwrap();
    seq.audio_tracks[0].muted = true;
    let c = &mut seq.video_tracks[0].clips[0];
    c.opacity = Property::number(0.25);
    c.fixed_enabled = FixedEnabled { opacity: false, time_remap: false, ..Default::default() };
    let a = &mut seq.audio_tracks[0].clips[0];
    a.volume = Property::number(-6.0);
    a.fixed_enabled = FixedEnabled { volume: false, channel_volume: false, pan: false, ..Default::default() };
    let (picture, sound) = (seq.video_tracks[0].clips[0].fixed_enabled, seq.audio_tracks[0].clips[0].fixed_enabled);

    let (otio, _) = exported(&t, Format::Otio);
    let (read, _) = import(&otio, Format::Otio, None, &other_producer(), &TestCatalog).unwrap();
    let got = read.sequence(read.sequences[0]).unwrap();
    assert!(got.audio_tracks[0].muted && !got.video_tracks[0].muted);
    let (c, a) = (&got.video_tracks[0].clips[0], &got.audio_tracks[0].clips[0]);
    assert_eq!((c.fixed_enabled, &c.opacity), (picture, &Property::number(0.25)));
    assert_eq!((a.fixed_enabled, &a.volume), (sound, &Property::number(-6.0)));
    assert_eq!(got.video_tracks[0].clips[1].fixed_enabled, FixedEnabled::default());
}

/// A format never writes a switched-off fixed effect as one that applies.
#[test]
fn a_switched_off_fixed_effect_does_not_apply_in_any_format() {
    let mut t = timeline();
    let seq = t.sequence_mut(100).unwrap();
    let c = &mut seq.video_tracks[0].clips[0];
    (c.opacity, c.fixed_enabled.opacity) = (Property::number(0.25), false);
    let a = &mut seq.audio_tracks[0].clips[0];
    (a.volume, a.fixed_enabled.volume) = (Property::number(-6.0), false);
    for format in [Format::Fcp7Xml, Format::Fcpxml, Format::Aaf, Format::Omf] {
        let (bytes, _) = exported(&t, format);
        let (read, _) = import(&bytes, format, None, &producer(), &TestCatalog).unwrap();
        for c in read.sequences.iter().filter_map(|s| read.sequence(*s)).flat_map(Sequence::all_tracks).flat_map(|t| &t.clips) {
            let c = c.applied();
            assert!((c.opacity.f64_at(Tick::ZERO) - 1.0).abs() < 1e-6, "{format:?}: {:?}", c.opacity);
            assert!(c.volume.f64_at(Tick::ZERO).abs() < 1e-3, "{format:?}: {:?}", c.volume);
        }
    }
}

/// A document whose typed members are under a product's namespace only (the layout before the
/// shared one) is read without them, and says so.
#[test]
fn a_document_of_the_older_open_timeline_io_layout_is_named() {
    let (otio, _) = exported(&timeline(), Format::Otio);
    fn move_back(v: &mut serde_json::Value) {
        match v {
            serde_json::Value::Object(o) => {
                if let Some(m) = o.get_mut("metadata").and_then(|m| m.as_object_mut())
                    && let Some(typed) = m.remove("kition-timeline")
                {
                    m.insert("kition-other".into(), typed);
                }
                o.values_mut().for_each(move_back);
            }
            serde_json::Value::Array(a) => a.iter_mut().for_each(move_back),
            _ => {}
        }
    }
    let (_, report) = import(&otio, Format::Otio, None, &producer(), &TestCatalog).unwrap();
    assert!(!report.mentions("older version"), "{report}");
    let mut v: serde_json::Value = serde_json::from_slice(&otio).unwrap();
    move_back(&mut v);
    let (_, report) = import(v.to_string().as_bytes(), Format::Otio, None, &producer(), &TestCatalog).unwrap();
    assert!(report.has_warnings() && report.mentions("older version"), "{report}");
}

/// A keyframe's time is media time in every format: a clip that starts inside its media, at
/// another speed or in reverse, gives its keyframes back where they were.
#[test]
fn keyframes_are_in_media_time_whatever_the_clips_speed() {
    let sec = |n: f64| Tick((n * TICKS_PER_SECOND as f64) as i64);
    for (speed, reverse) in [(1.0, false), (2.0, false), (2.0, true)] {
        for format in [Format::Otio, Format::Fcp7Xml, Format::Fcpxml] {
            let mut t = timeline();
            let c = &mut t.sequence_mut(100).unwrap().video_tracks[0].clips[0];
            (c.source_in, c.speed, c.reverse) = (sec(1.0), speed, reverse);
            c.opacity = Property {
                value: Value::Number(0.0),
                keyframes: vec![Keyframe::new(sec(1.0), Value::Number(0.0)), Keyframe::new(sec(2.0), Value::Number(1.0))],
            };
            let (bytes, _) = exported(&t, format);
            let (read, _) = import(&bytes, format, None, &producer(), &TestCatalog).unwrap();
            let c = &read.sequence(read.sequences[0]).unwrap().video_tracks[0].clips[0];
            let near = |a: Tick, b: Tick| (a - b).abs() < Tick(TICKS_PER_SECOND / 20);
            let k = &c.opacity.keyframes;
            assert!(k.len() == 2 && near(k[0].time, sec(1.0)) && near(k[1].time, sec(2.0)), "{format:?} at {speed} reverse {reverse}: {k:?}");
            assert!((c.opacity.f64_at(sec(1.5)) - 0.5).abs() < 0.06, "{format:?} at {speed} reverse {reverse}");
        }
    }
}

/// In a reversed clip the element's time runs against the media's: the media's later keyframe is
/// the one that comes first, and a marker is where its media frame plays.
#[test]
fn keyframes_of_a_reversed_clip_are_mirrored_in_final_cut_pro_x_xml() {
    let s = |f: i64| RATE.tick_of(f);
    let mut t = timeline();
    let seq = t.sequence_mut(100).unwrap();
    seq.video_tracks[0].transitions.clear();
    // Plays media frames 60 down to 10 over 50 frames.
    let c = &mut seq.video_tracks[0].clips[0];
    c.reverse = true;
    c.opacity =
        Property { value: Value::Number(0.0), keyframes: vec![Keyframe::new(s(20), Value::Number(0.0)), Keyframe::new(s(50), Value::Number(1.0))] };
    let (bytes, _) = exported(&t, Format::Fcpxml);
    let xml = String::from_utf8(bytes).unwrap();
    let keys: Vec<(&str, &str)> = xml
        .lines()
        .filter(|l| l.contains("<keyframe "))
        .map(|l| {
            let of = |a: &str| l.split(&format!("{a}=\"")).nth(1).unwrap().split('"').next().unwrap();
            (of("time"), of("value"))
        })
        .collect();
    let start = xml.lines().find(|l| l.contains("<asset-clip")).unwrap().split(" start=\"").nth(1).unwrap().split('"').next().unwrap();
    let frames = |v: &str| {
        let v = v.trim_end_matches('s');
        let (n, d) = v.split_once('/').unwrap_or((v, "1"));
        n.parse::<f64>().unwrap() / d.parse::<f64>().unwrap() * 25.0
    };
    let at: Vec<(i64, &str)> = keys.iter().map(|(t, v)| ((frames(t) - frames(start)).round() as i64, *v)).collect();
    assert_eq!(at, [(10, "1"), (40, "0")]);
}
