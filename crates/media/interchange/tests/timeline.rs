//! The timeline-level behaviour of the formats: the caller's ids, the typed fixed properties,
//! effects read through the kit's catalogue, the producer each format names, and the kit's
//! extension values in OpenTimelineIO.

use kition_media_interchange::{ExportOptions, Format, Report, export, import};
use kition_media_source::{AudioStreamInfo, MediaInfo, MediaKind, VideoStreamInfo};
use kition_media_time::{FrameRate, TICKS_PER_SECOND, Tick};
use kition_media_timeline::{
    BlendMode, Catalog, Clip, Effect, EffectKind, ItemKind, Label, Media, MediaSource, Param, Producer, Property, Sequence, StandardTransition,
    Timeline, Track, TrackKind, Transition, TransitionAlign, Value,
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
