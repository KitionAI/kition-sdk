//! The tests of the kits' copies (kition-board, kition-doc, kition-slide, kition-sheet, kition-cad,
//! kition-film, kition-layout, kition-table), run for each kit's format.

use super::*;

/// The formats of the kits that write a Kition document file today, with their own error codes.
const FORMATS: [Format; 8] = [
    Format {
        media_type: "application/vnd.kition.board+zip",
        name: "kition.board",
        kit: "kit.board",
        product: "Kition Board",
        not_ours: "not-a-board",
        too_new: "newer-version",
    },
    Format {
        media_type: "application/vnd.kition.cad+zip",
        name: "kition.cad",
        kit: "kit.cad",
        product: "Kition CAD",
        not_ours: "not-a-drawing",
        too_new: "newer-version",
    },
    Format {
        media_type: "application/vnd.kition.doc+zip",
        name: "kition.doc",
        kit: "kit.doc",
        product: "Kition Doc",
        not_ours: "not-a-doc",
        too_new: "too-new",
    },
    Format {
        media_type: "application/vnd.kition.film+zip",
        name: "kition.film",
        kit: "kit.film",
        product: "Kition Film",
        not_ours: "not-a-film",
        too_new: "newer-version",
    },
    Format {
        media_type: "application/vnd.kition.layout+zip",
        name: "kition.layout",
        kit: "kit.layout",
        product: "Kition Layout",
        not_ours: "not-a-layout",
        too_new: "too-new",
    },
    Format {
        media_type: "application/vnd.kition.sheet+zip",
        name: "kition.sheet",
        kit: "kit.sheet",
        product: "Kition Sheet",
        not_ours: "not-a-sheet",
        too_new: "newer-version",
    },
    Format {
        media_type: "application/vnd.kition.slide+zip",
        name: "kition.slide",
        kit: "kit.slide",
        product: "Kition Slide",
        not_ours: "not-a-slide",
        too_new: "too-new",
    },
    Format {
        media_type: "application/vnd.kition.table+zip",
        name: "kition.table",
        kit: "kit.table",
        product: "Kition Table",
        not_ours: "not-a-table",
        too_new: "too-new",
    },
];

fn sample() -> Container {
    Container {
        meta: Meta { kdm: 1, schema_version: 1, doc_id: "doc-1".into(), ..Default::default() },
        content: b"content bytes".to_vec(),
        extra: vec![("later/thing.json".into(), b"{}".to_vec())],
    }
}

fn not_ours(result: Result<Container, ContainerError>) -> bool {
    matches!(result, Err(ContainerError::NotOurs { .. }))
}

fn damaged(result: Result<Container, ContainerError>) -> bool {
    matches!(result, Err(ContainerError::Damaged(_)))
}

#[test]
fn every_entry_uses_the_same_creator_system_on_all_platforms() {
    for format in FORMATS {
        let bytes = format.write(&sample()).unwrap();
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        for index in 0..archive.len() {
            let entry = archive.by_index(index).unwrap();
            assert_eq!(entry.system(), zip::System::Unix, "{} entry {index}", format.name);
        }
    }
}

#[test]
fn round_trips_every_part_with_mimetype_first_and_stored() {
    for f in FORMATS {
        let bytes = f.write(&sample()).unwrap();
        assert!(f.is_container(&bytes));
        assert_eq!(&bytes[30..38], b"mimetype");
        assert_eq!(&bytes[38..38 + f.media_type.len()], f.media_type.as_bytes());
        let back = f.read(&bytes).unwrap();
        assert_eq!(back.content, b"content bytes");
        assert_eq!(back.meta.format, f.name);
        assert_eq!(back.meta.format_version, FORMAT_VERSION);
        assert_eq!(back.meta.kit, f.kit);
        assert_eq!(back.extra, sample().extra, "an unknown entry survives");
        assert_eq!(f.write(&back).unwrap(), bytes, "writing what was read gives the same bytes");
        assert_eq!(f.write(&sample()).unwrap(), bytes, "the same parts give the same bytes: no entry carries a time");
    }
}

/// `content.json` is deflated, after `meta.json`, and only entries the file already had follow it
/// (no asset bytes); a file of an earlier layout (a `slide.json` and `media/`) is not read.
#[test]
fn the_content_is_content_json_deflated_and_nothing_else_is_read_as_content() {
    for f in FORMATS {
        let bytes = f.write(&sample()).unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(&bytes)).unwrap();
        let names: Vec<String> = (0..zip.len()).map(|i| zip.by_index(i).unwrap().name().unwrap().into_owned()).collect();
        assert_eq!(names, ["mimetype", "meta.json", "content.json", "later/thing.json"]);
        assert_eq!(zip.by_name("content.json").unwrap().compression(), zip::CompressionMethod::Deflated);
        assert_eq!(zip.by_name("meta.json").unwrap().compression(), zip::CompressionMethod::Deflated);
        let old = zip_of(&[
            ("mimetype", f.media_type.as_bytes(), false),
            ("slide.json", br#"{"format":"kslide","version":1,"slide":{}}"#, true),
            ("media/3", b"png", false),
        ]);
        assert!(damaged(f.read(&old)), "a file with no meta.json or content.json is damaged");
    }
}

/// `meta.json` holds what identifies and describes the content, in M26's order, and nothing a
/// save changes.
#[test]
fn meta_json_names_the_document_and_nothing_a_save_changes() {
    for f in FORMATS {
        let bytes = f.write(&sample()).unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(&bytes)).unwrap();
        let mut json = String::new();
        zip.by_name(META).unwrap().read_to_string(&mut json).unwrap();
        let expected = format!(
            "{{\n  \"format\": \"{}\",\n  \"formatVersion\": 1,\n  \"kit\": \"{}\",\n  \"kdm\": 1,\n  \"schemaVersion\": 1,\n  \"docId\": \"doc-1\"\n}}",
            f.name, f.kit
        );
        assert_eq!(json, expected);
        let names: Vec<String> = zip.file_names().map(|name| name.unwrap().into_owned()).collect();
        assert!(names.iter().all(|name| !name.starts_with("changes/") && name != "snapshot.bin"), "{names:?}");
    }
}

/// A ZIP built entry by entry, for damaged files.
fn zip_of(entries: &[(&str, &[u8], bool)]) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut out);
        for (name, bytes, deflate) in entries {
            let method = if *deflate { zip::CompressionMethod::Deflated } else { zip::CompressionMethod::Stored };
            zip.start_file(*name, zip::write::SimpleFileOptions::default().compression_method(method)).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }
    out.into_inner()
}

fn meta_json(f: &Format) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({ "format": f.name, "formatVersion": 1, "kit": f.kit, "kdm": 1, "schemaVersion": 2, "docId": "d" }))
        .unwrap()
}

#[test]
fn refuses_foreign_files_as_not_ours() {
    for f in FORMATS {
        let meta = meta_json(&f);
        let mime = f.media_type.as_bytes();
        assert!(not_ours(f.read(b"")));
        assert!(not_ours(f.read(b"not a zip")));
        assert!(not_ours(f.read(b"{\"format\":\"kition-board\",\"version\":2}")), "a JSON envelope is not a document");
        assert!(not_ours(f.read(&zip_of(&[("meta.json", &meta, true), ("mimetype", mime, false)]))), "mimetype not first");
        assert!(not_ours(f.read(&zip_of(&[("mimetype", mime, true), ("meta.json", &meta, true)]))), "mimetype compressed");
        assert!(not_ours(f.read(&zip_of(&[("mimetype", b"application/zip", false)]))), "another media type");
        for other in FORMATS.iter().filter(|o| o.name != f.name) {
            assert!(!f.is_container(&other.write(&sample()).unwrap()), "{} is not a {} file", other.name, f.name);
        }
        let other = serde_json::to_vec(&serde_json::json!({ "format": "kition.design", "formatVersion": 1 })).unwrap();
        assert!(
            not_ours(f.read(&zip_of(&[("mimetype", mime, false), ("meta.json", &other, true), ("content.json", b"s", false)]))),
            "another format"
        );
    }
}

#[test]
fn refuses_damaged_files() {
    for f in FORMATS {
        let meta = meta_json(&f);
        let mime = f.media_type.as_bytes();
        assert!(damaged(f.read(&zip_of(&[("mimetype", mime, false), ("content.json", b"s", false)]))), "no meta.json");
        assert!(damaged(f.read(&zip_of(&[("mimetype", mime, false), ("meta.json", &meta, true)]))), "no content");
        assert!(
            damaged(f.read(&zip_of(&[
                ("mimetype", mime, false),
                ("meta.json", &meta, true),
                ("snapshot.bin", b"s", false),
                ("changes/000001.bin", b"c", false)
            ]))),
            "a file with a snapshot and a change log, and no content, is not read"
        );
        assert!(
            damaged(f.read(&zip_of(&[("mimetype", mime, false), ("meta.json", b"{ not json", true), ("content.json", b"s", false)]))),
            "meta.json is not JSON"
        );
        for name in ["../evil", "/abs", "a\\b", "C:/x", "a/../b", "./x"] {
            assert!(
                damaged(f.read(&zip_of(&[
                    ("mimetype", mime, false),
                    ("meta.json", &meta, true),
                    ("content.json", b"s", false),
                    (name, b"x", false)
                ]))),
                "{name}"
            );
        }
        let bomb = serde_json::to_vec(&serde_json::json!({
            "format": f.name, "formatVersion": 1, "kit": f.kit, "kdm": 1, "schemaVersion": 2, "docId": "d", "pad": " ".repeat(200_000)
        }))
        .unwrap();
        assert!(damaged(f.read(&zip_of(&[("mimetype", mime, false), ("meta.json", &bomb, true), ("content.json", b"s", false)]))), "deflate bomb");
        let no_id =
            serde_json::to_vec(&serde_json::json!({ "format": f.name, "formatVersion": 1, "kit": f.kit, "kdm": 1, "schemaVersion": 2 })).unwrap();
        assert!(
            damaged(f.read(&zip_of(&[("mimetype", mime, false), ("meta.json", &no_id, true), ("content.json", b"s", false)]))),
            "meta.json without a docId"
        );
        // Truncated archives never panic.
        let whole = f.write(&sample()).unwrap();
        for cut in [40, 80, whole.len() / 2, whole.len() - 1] {
            assert!(f.read(&whole[..cut]).is_err(), "cut at {cut}");
        }
    }
}

#[test]
fn refuses_a_newer_format_with_its_version() {
    for f in FORMATS {
        let newer = serde_json::to_vec(&serde_json::json!({ "format": f.name, "formatVersion": 9 })).unwrap();
        assert_eq!(
            f.read(&zip_of(&[("mimetype", f.media_type.as_bytes(), false), ("meta.json", &newer, true), ("content.json", b"s", false)])),
            Err(ContainerError::TooNew { code: f.too_new, product: f.product, version: 9 })
        );
    }
}

/// A ZIP64 archive, too many entries and a lying size are refused as damaged, never read and
/// never a panic.
#[test]
fn refuses_zip64_and_archives_past_the_limits() {
    for f in FORMATS {
        let meta = meta_json(&f);
        let mime = f.media_type.as_bytes();
        let mut out = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut out);
            let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            zip.start_file("mimetype", stored).unwrap();
            zip.write_all(mime).unwrap();
            zip.start_file("meta.json", stored.large_file(true)).unwrap();
            zip.write_all(&meta).unwrap();
            zip.start_file("content.json", stored).unwrap();
            zip.write_all(b"s").unwrap();
            zip.finish().unwrap();
        }
        assert!(f.read(&out.into_inner()).is_err(), "a ZIP64 entry");
        // A size in the header that is not the entry's.
        let mut whole = f.write(&sample()).unwrap();
        let at = whole.windows(4).rposition(|w| w == b"PK\x01\x02").unwrap();
        whole[at + 24..at + 28].copy_from_slice(&(u32::MAX - 1).to_le_bytes());
        assert!(damaged(f.read(&whole)), "a lying size");
    }
    let f = FORMATS[6];
    let meta = meta_json(&f);
    let mime = f.media_type.as_bytes();
    let many: Vec<(String, Vec<u8>)> = (0..MAX_ENTRIES + 1).map(|i| (format!("x/{i}"), Vec::new())).collect();
    let mut entries: Vec<(&str, &[u8], bool)> = vec![("mimetype", mime, false), ("meta.json", &meta, true), ("content.json", b"s", false)];
    entries.extend(many.iter().map(|(n, b)| (n.as_str(), b.as_slice(), false)));
    assert!(damaged(f.read(&zip_of(&entries))), "too many entries");
}

/// An entry this build does not know is written back as it was; one with an unsafe name, or
/// one of the three entries the container writes itself, is not written.
#[test]
fn unknown_entries_are_written_back_byte_for_byte() {
    for f in FORMATS {
        let bytes = zip_of(&[
            ("mimetype", f.media_type.as_bytes(), false),
            ("meta.json", &meta_json(&f), true),
            ("content.json", b"content", true),
            ("later/notes.bin", &[0, 1, 2, 254, 255], false),
        ]);
        let back = f.read(&bytes).unwrap();
        assert_eq!(back.extra, vec![("later/notes.bin".to_string(), vec![0, 1, 2, 254, 255])]);
        let again = f.read(&f.write(&back).unwrap()).unwrap();
        assert_eq!(again.extra, back.extra);
        assert_eq!(again.content, b"content");
        let odd = Container { extra: vec![("../x".into(), b"x".to_vec()), ("meta.json".into(), b"{}".to_vec())], ..sample() };
        assert!(f.read(&f.write(&odd).unwrap()).unwrap().extra.is_empty());
    }
}

/// A file with two entries of one name is ambiguous and is not read: a reader that kept the last
/// one would lose the other at the next save.
#[test]
fn a_name_that_appears_twice_is_damaged() {
    for f in FORMATS {
        let mut bytes = zip_of(&[
            ("mimetype", f.media_type.as_bytes(), false),
            ("meta.json", &meta_json(&f), true),
            ("content.json", b"content", true),
            ("later/a.bin", b"first", false),
            ("later/b.bin", b"second", false),
        ]);
        assert!(f.read(&bytes).is_ok(), "two names");
        while let Some(at) = bytes.windows(11).position(|w| w == b"later/b.bin") {
            bytes[at..at + 11].copy_from_slice(b"later/a.bin");
        }
        assert!(damaged(f.read(&bytes)), "one name twice");
    }
}

/// What does not read again is not written: two entries of one name, or parts past the limits.
#[test]
fn a_file_that_would_not_open_again_is_not_written() {
    let f = FORMATS[0];
    let refused = |extra: Vec<(String, Vec<u8>)>| matches!(f.write(&Container { extra, ..sample() }), Err(ContainerError::Damaged(_)));
    assert!(refused(vec![("x/a".into(), b"1".to_vec()), ("x/a".into(), b"2".to_vec())]), "one name twice");
    // With the three entries the container writes itself, 65,535: a ZIP64 archive.
    let many = |count: usize| (0..count).map(|i| (format!("x/{i}"), Vec::new())).collect::<Vec<_>>();
    assert!(refused(many(65_532)), "too many entries");
    assert!(f.read(&f.write(&Container { extra: many(65_531), ..sample() }).unwrap()).is_ok(), "as many as reads again");
    let entry = usize::try_from(MAX_ENTRY_BYTES).unwrap();
    assert!(fits([("a", entry)].into_iter()).is_ok());
    assert!(fits([("a", entry + 1)].into_iter()).is_err(), "one entry too large");
    let names: Vec<String> = (0..=MAX_TOTAL_BYTES / MAX_ENTRY_BYTES).map(|i| i.to_string()).collect();
    assert!(fits(names.iter().map(|name| (name.as_str(), entry))).is_err(), "together too large");
}

#[test]
fn errors_name_their_kind() {
    for f in FORMATS {
        let not = f.read(b"x").unwrap_err().to_string();
        assert!(not.starts_with(&format!("{}:", f.not_ours)), "{not}");
        let newer = ContainerError::TooNew { code: f.too_new, product: f.product, version: 2 }.to_string();
        assert!(newer.starts_with(&format!("{}:", f.too_new)) && newer.contains(f.product), "{newer}");
    }
    assert!(ContainerError::Damaged("x".into()).to_string().starts_with("damaged:"));
}
